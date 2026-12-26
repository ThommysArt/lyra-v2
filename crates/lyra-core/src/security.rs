use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::STANDARD as B64, Engine};
use chacha20poly1305::{
    aead::{Aead, KeyInit},
    XChaCha20Poly1305, XNonce,
};
use ed25519_dalek::{Signature, Signer, SigningKey, Verifier, VerifyingKey};
use rand::{rngs::OsRng, RngCore};
use rustls::{
    client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier},
    pki_types::{CertificateDer, ServerName, UnixTime},
    DigitallySignedStruct, SignatureScheme,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    fmt, fs,
    path::Path,
    sync::Arc,
    time::{SystemTime, UNIX_EPOCH},
};

pub fn digest(data: impl AsRef<[u8]>) -> String {
    hex::encode(ring::digest::digest(&ring::digest::SHA256, data.as_ref()).as_ref())
}
pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs()
}
pub fn encode(data: impl AsRef<[u8]>) -> String {
    B64.encode(data)
}
pub fn decode(data: &str) -> Result<Vec<u8>> {
    Ok(B64.decode(data)?)
}
fn random_bytes<const N: usize>() -> [u8; N] {
    let mut bytes = [0; N];
    OsRng.fill_bytes(&mut bytes);
    bytes
}
pub fn random_key() -> String {
    encode(random_bytes::<32>())
}

#[derive(Serialize, Deserialize)]
pub struct Secrets {
    pub signing: String,
    pub certificate: String,
    pub tls_key: String,
}
impl Secrets {
    pub fn load(root: &Path, master: &str) -> Result<Self> {
        let cipher = XChaCha20Poly1305::new_from_slice(&decode(master)?)
            .map_err(|_| anyhow::anyhow!("Invalid protection key"))?;
        let path = root.join("identity.enc");
        if path.exists() {
            let data = fs::read(path)?;
            if data.len() < 24 {
                bail!("Invalid identity file");
            }
            let clear = cipher
                .decrypt(XNonce::from_slice(&data[..24]), &data[24..])
                .map_err(|_| anyhow::anyhow!("Cannot unlock identity"))?;
            return Ok(serde_json::from_slice(&clear)?);
        }
        let cert = rcgen::generate_simple_self_signed(vec!["lyra.local".into()])?;
        let secrets = Self {
            signing: random_key(),
            certificate: encode(cert.cert.der()),
            tls_key: encode(cert.key_pair.serialize_der()),
        };
        let nonce = random_bytes::<24>();
        let mut data = nonce.to_vec();
        data.extend(
            cipher
                .encrypt(
                    XNonce::from_slice(&nonce),
                    serde_json::to_vec(&secrets)?.as_ref(),
                )
                .map_err(|_| anyhow::anyhow!("Identity protection failed"))?,
        );
        crate::storage::atomic_write(&path, &data)?;
        Ok(secrets)
    }
    pub fn signing_key(&self) -> Result<SigningKey> {
        Ok(SigningKey::from_bytes(
            &decode(&self.signing)?
                .try_into()
                .map_err(|_| anyhow::anyhow!("Invalid signing key"))?,
        ))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Signed {
    #[serde(default)]
    pub recipient: String,
    pub key: String,
    pub time: u64,
    pub nonce: String,
    pub action: String,
    pub body: Value,
    pub signature: String,
}
impl Signed {
    fn message(&self) -> Vec<u8> {
        serde_json::to_vec(&(
            &self.recipient,
            &self.key,
            self.time,
            &self.nonce,
            &self.action,
            &self.body,
        ))
        .unwrap()
    }
    pub fn new(key: &SigningKey, action: &str, body: Value) -> Self {
        let mut s = Self {
            recipient: String::new(),
            key: encode(key.verifying_key().to_bytes()),
            time: now(),
            nonce: uuid::Uuid::new_v4().to_string(),
            action: action.into(),
            body,
            signature: String::new(),
        };
        s.signature = encode(key.sign(&s.message()).to_bytes());
        s
    }
    pub fn for_peer(key: &SigningKey, recipient: &str, action: &str, body: Value) -> Self {
        let mut s = Self::new(key, action, body);
        s.recipient = recipient.into();
        s.signature = encode(key.sign(&s.message()).to_bytes());
        s
    }
    pub fn verify(&self, action: &str) -> Result<()> {
        if self.action != action || now().abs_diff(self.time) > 120 {
            bail!("Expired or misrouted request");
        }
        let public: [u8; 32] = decode(&self.key)?
            .try_into()
            .map_err(|_| anyhow::anyhow!("Invalid public key"))?;
        let sig = Signature::from_slice(&decode(&self.signature)?)?;
        VerifyingKey::from_bytes(&public)?
            .verify(&self.message(), &sig)
            .context("Invalid signature")
    }
}

struct Pin {
    fingerprint: String,
    provider: Arc<rustls::crypto::CryptoProvider>,
}
impl fmt::Debug for Pin {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Pinned device certificate")
    }
}
impl ServerCertVerifier for Pin {
    fn verify_server_cert(
        &self,
        cert: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        if digest(cert.as_ref()) != self.fingerprint {
            return Err(rustls::Error::General("Device certificate changed".into()));
        }
        Ok(ServerCertVerified::assertion())
    }
    fn verify_tls12_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        s: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(
            m,
            c,
            s,
            &self.provider.signature_verification_algorithms,
        )
    }
    fn verify_tls13_signature(
        &self,
        m: &[u8],
        c: &CertificateDer<'_>,
        s: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(
            m,
            c,
            s,
            &self.provider.signature_verification_algorithms,
        )
    }
    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.provider
            .signature_verification_algorithms
            .supported_schemes()
    }
}
pub fn client(fp: &str) -> Result<reqwest::Client> {
    Ok(pinned_client(fp)?
        .timeout(std::time::Duration::from_secs(30))
        .build()?)
}
pub(crate) fn pinned_client(fp: &str) -> Result<reqwest::ClientBuilder> {
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let tls = rustls::ClientConfig::builder_with_provider(provider.clone())
        .with_protocol_versions(&[&rustls::version::TLS13])?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(Pin {
            fingerprint: fp.into(),
            provider,
        }))
        .with_no_client_auth();
    Ok(reqwest::Client::builder()
        .use_preconfigured_tls(tls)
        .connect_timeout(std::time::Duration::from_secs(4))
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none()))
}
pub fn verification(a: &str, b: &str) -> String {
    let mut v = [a, b];
    v.sort();
    let h = digest(v.join(":"));
    format!("{} {} {}", &h[0..4], &h[4..8], &h[8..12])
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn signature_binds_action_and_body() {
        let key = SigningKey::from_bytes(&random_bytes());
        let mut s = Signed::new(&key, "pair", serde_json::json!({"a":1}));
        assert!(s.verify("pair").is_ok());
        assert!(s.verify("commit").is_err());
        s.body = serde_json::json!({"a":2});
        assert!(s.verify("pair").is_err());
    }
    #[test]
    fn encrypted_identity_requires_correct_key() {
        let d = tempfile::tempdir().unwrap();
        let k = random_key();
        let s = Secrets::load(d.path(), &k).unwrap();
        assert_eq!(s.signing, Secrets::load(d.path(), &k).unwrap().signing);
        assert!(Secrets::load(d.path(), &random_key()).is_err());
    }
}

#[cfg(test)]
mod sha256_compatibility {
    #[test]
    fn optimized_hash_preserves_existing_identity_and_file_digests() {
        use sha2::{Digest, Sha256};
        for length in [0, 1, 63, 64, 65, 4096, 1024 * 1024] {
            let data = vec![0x9f; length];
            assert_eq!(super::digest(&data), hex::encode(Sha256::digest(&data)));
        }
    }
}
