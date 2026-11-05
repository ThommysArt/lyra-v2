use crate::{
    model::*,
    security::{self, digest, now, Signed},
    Engine, CHUNK,
};
use anyhow::{bail, Context, Result};
use axum::{
    body::{to_bytes, Body},
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    net::{IpAddr, TcpListener},
    sync::Arc,
};

pub fn validate_address(address: &str) -> Result<()> {
    let u = reqwest::Url::parse(address)?;
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || u.path() != "/"
        || u.query().is_some()
        || u.fragment().is_some()
    {
        bail!("Expected an HTTPS device address");
    }
    let ip: IpAddr = u
        .host_str()
        .context("Missing device IP")?
        .trim_matches(['[', ']'])
        .parse()
        .context("Device address must contain an IP")?;
    let local = match ip {
        IpAddr::V4(a) => a.is_private() || a.is_loopback() || a.is_link_local(),
        IpAddr::V6(a) => a.is_loopback() || a.is_unique_local() || a.is_unicast_link_local(),
    };
    if !local {
        bail!("Only local-network endpoints are supported in v1");
    }
    Ok(())
}
fn reply(r: Result<Value>) -> (StatusCode, Json<Value>) {
    match r {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":e.to_string()})),
        ),
    }
}
pub async fn serve(e: Arc<Engine>, listener: TcpListener) -> Result<()> {
    let cert = rustls::pki_types::CertificateDer::from(security::decode(&e.secrets.certificate)?);
    let key = rustls::pki_types::PrivateKeyDer::Pkcs8(rustls::pki_types::PrivatePkcs8KeyDer::from(
        security::decode(&e.secrets.tls_key)?,
    ));
    let config = rustls::ServerConfig::builder_with_protocol_versions(&[&rustls::version::TLS13])
        .with_no_client_auth()
        .with_single_cert(vec![cert], key)?;
    let tls = axum_server::tls_rustls::RustlsConfig::from_config(Arc::new(config));
    let app = Router::new()
        .route("/rpc", post(rpc))
        .route("/screen-upload/{token}", post(crate::screen::upload))
        .route("/screen-view/{token}", get(crate::screen::view))
        .route("/chunk/{id}/{offset}", put(chunk))
        .layer(DefaultBodyLimit::max(CHUNK + 256 * 1024))
        .with_state(e.clone());
    let handle = axum_server::Handle::new();
    let h = handle.clone();
    let mut stop = e.shutdown.subscribe();
    tokio::spawn(async move {
        let _ = stop.changed().await;
        h.graceful_shutdown(Some(std::time::Duration::from_secs(2)));
    });
    tokio::spawn(async move {
        if let Err(error) = axum_server::from_tcp_rustls(listener, tls)
            .handle(handle)
            .serve(app.into_make_service())
            .await
        {
            e.event("fatal", json!({"error":error.to_string()}));
        }
    });
    Ok(())
}
async fn rpc(State(e): State<Arc<Engine>>, Json(s): Json<Signed>) -> (StatusCode, Json<Value>) {
    reply(dispatch(&e, s).await)
}
async fn dispatch(e: &Arc<Engine>, s: Signed) -> Result<Value> {
    let unpaired = matches!(
        s.action.as_str(),
        "pairRequest" | "pairStatus" | "pairCommit"
    );
    e.verify(&s, &s.action, !unpaired)?;
    if serde_json::to_vec(&s)?.len() > 256 * 1024 {
        bail!("Control message too large");
    }
    let id = digest(&s.key);
    match s.action.as_str() {
        "pairRequest" => {
            let mut d: Device = serde_json::from_value(s.body["device"].clone())?;
            if d.key != s.key || d.id != id || d.fingerprint.len() != 64 || d.id == e.device.id {
                bail!("Invalid device identity");
            }
            validate_address(&d.address)?;
            d.name = d.name.chars().take(80).collect();
            let pair_id = s.body["id"]
                .as_str()
                .context("Missing pair ID")?
                .to_string();
            uuid::Uuid::parse_str(&pair_id)?;
            {
                let mut j = e.journal.lock().unwrap();
                j.pairings.retain(|_, p| p.expires > now() || p.committed);
                if j.pairings.len() > 64 {
                    bail!("Too many pairing requests");
                }
                if let Some(p) = j.pairings.get(&pair_id) {
                    if p.device.key != s.key {
                        bail!("Pairing owner mismatch");
                    }
                } else {
                    j.pairings.insert(
                        pair_id.clone(),
                        Pairing {
                            id: pair_id.clone(),
                            device: d.clone(),
                            expires: now() + 300,
                            approved: false,
                            outbound: false,
                            committed: false,
                        },
                    );
                }
            }
            e.save()?;
            e.event("pairRequest", json!({"id":pair_id,"device":d}));
            Ok(json!({"ok":true}))
        }
        "pairStatus" | "pairCommit" => {
            let pair_id = s.body["id"].as_str().context("Missing pair ID")?;
            let p = e
                .journal
                .lock()
                .unwrap()
                .pairings
                .get(pair_id)
                .cloned()
                .context("Pairing rejected or expired")?;
            if p.device.key != s.key || p.outbound || (!p.committed && p.expires < now()) {
                bail!("Invalid pairing transaction");
            }
            if s.action == "pairStatus" {
                return Ok(json!({"approved":p.approved}));
            }
            if !p.approved {
                bail!("Local approval required");
            }
            if p.committed {
                if e.journal.lock().unwrap().peers.contains_key(&id) {
                    return Ok(json!({"ok":true}));
                }
                bail!("Pairing was revoked");
            }
            {
                let mut j = e.journal.lock().unwrap();
                if !j.pairings.contains_key(pair_id) {
                    bail!("Pairing was revoked");
                }
                j.peers.insert(
                    id.clone(),
                    Peer {
                        device: p.device.clone(),
                        confirmed: true,
                        paired_at: now(),
                    },
                );
                j.pairings.get_mut(pair_id).unwrap().committed = true;
            }
            e.save()?;
            e.event("paired", json!({"device":p.device}));
            Ok(json!({"ok":true}))
        }
        "ping" => {
            e.online.lock().unwrap().insert(id, now());
            Ok(json!({"protocol":1,"device":e.current_device()}))
        }
        "offer" => e.receive_offer(&id, s.body).await,
        "status" => {
            let transfer_id = s.body["id"].as_str().context("Missing transfer ID")?;
            let j = e.journal.lock().unwrap();
            let t = j.transfers.get(transfer_id).context("Unknown transfer")?;
            if t.peer_id != id || t.direction != "receive" {
                bail!("Transfer owner mismatch");
            }
            {
                let mut value = serde_json::to_value(t)?;
                value["maxChunkSize"] = json!(CHUNK);
                Ok(value)
            }
        }
        "complete" => {
            e.complete_receive(&id, s.body["id"].as_str().context("Missing transfer ID")?)
                .await
        }
        "signal" => {
            if s.body["sessionId"]
                .as_str()
                .filter(|s| uuid::Uuid::parse_str(s).is_ok())
                .is_none()
            {
                bail!("Invalid screen session");
            }
            e.event("signal", json!({"peerId":id,"message":s.body}));
            Ok(json!({"ok":true}))
        }
        _ => bail!("Unknown protocol action"),
    }
}
async fn chunk(
    State(e): State<Arc<Engine>>,
    Path((id, offset)): Path<(String, u64)>,
    headers: HeaderMap,
    body: Body,
) -> (StatusCode, Json<Value>) {
    reply(
        async {
            let signature = headers
                .get("x-lyra-auth")
                .context("Authentication required")?
                .to_str()?;
            let s: Signed = serde_json::from_slice(&security::decode(signature)?)?;
            e.verify(&s, "chunk", true)?;
            let peer = digest(&s.key);
            {
                let journal = e.journal.lock().unwrap();
                let transfer = journal.transfers.get(&id).context("Unknown transfer")?;
                if transfer.peer_id != peer || transfer.direction != "receive" {
                    bail!("Transfer owner mismatch");
                }
            }
            e.transfer_started
                .lock()
                .unwrap()
                .entry(id.clone())
                .or_insert((offset, std::time::Instant::now()));
            let body = to_bytes(body, CHUNK).await?;
            if s.body["id"] != id || s.body["offset"] != offset || s.body["hash"] != digest(&body) {
                bail!("Chunk authentication mismatch");
            }
            e.receive_chunk(&peer, &id, offset, &body).await
        }
        .await,
    )
}

pub fn discovery(e: Arc<Engine>, port: u16) -> Result<()> {
    use mdns_sd::{ServiceDaemon, ServiceEvent, ServiceInfo};
    let daemon = ServiceDaemon::new()?;
    let mut props = std::collections::HashMap::new();
    props.insert("id", e.device.id.as_str());
    props.insert("key", e.device.key.as_str());
    props.insert("fp", e.device.fingerprint.as_str());
    props.insert("name", e.device.name.as_str());
    props.insert("platform", e.device.platform.as_str());
    props.insert("v", "1");
    let info = ServiceInfo::new(
        "_lyra._tcp.local.",
        &format!("Lyra-{}", &e.device.id[..12]),
        &format!("lyra-{}.local.", &e.device.id[..12]),
        "",
        port,
        Some(
            props
                .into_iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<std::collections::HashMap<String, String>>(),
        ),
    )?
    .enable_addr_auto();
    daemon.register(info)?;
    let receiver = daemon.browse("_lyra._tcp.local.")?;
    *e.discovery.lock().unwrap() = Some(daemon);
    let runtime = tokio::runtime::Handle::current();
    std::thread::spawn(move || {
        while !*e.shutdown.borrow() {
            if let Ok(ServiceEvent::ServiceResolved(info)) =
                receiver.recv_timeout(std::time::Duration::from_secs(1))
            {
                let get = |k: &str| info.get_property_val_str(k).unwrap_or("").to_string();
                if get("v") != "1" || get("id") == e.device.id {
                    continue;
                }
                let mut addresses: Vec<_> = info
                    .get_addresses()
                    .iter()
                    .filter_map(|a| match a {
                        IpAddr::V4(v) if !v.is_loopback() => Some(*v),
                        _ => None,
                    })
                    .collect();
                addresses.sort();
                let d = Device {
                    id: get("id"),
                    key: get("key"),
                    fingerprint: get("fp"),
                    name: get("name").chars().take(80).collect(),
                    platform: get("platform"),
                    address: String::new(),
                };
                if d.id != digest(&d.key) || d.fingerprint.len() != 64 {
                    continue;
                }
                let port = info.get_port();
                let engine = e.clone();
                runtime.spawn(async move {
                    // A device may advertise Docker, VPN and Wi-Fi addresses. Only
                    // remember an endpoint after it proves possession of its TLS key.
                    let Ok(client) = security::client(&d.fingerprint) else {
                        return;
                    };
                    let mut probes = tokio::task::JoinSet::new();
                    for ip in addresses.into_iter().take(16) {
                        let address = format!("https://{ip}:{port}");
                        if validate_address(&address).is_err() {
                            continue;
                        }
                        let client = client.clone();
                        probes.spawn(async move {
                            client
                                .get(format!("{address}/"))
                                .timeout(std::time::Duration::from_secs(2))
                                .send()
                                .await
                                .ok()
                                .map(|_| address)
                        });
                    }
                    while let Some(result) = probes.join_next().await {
                        if let Ok(Some(address)) = result {
                            let mut d = d.clone();
                            d.address = address;
                            engine
                                .nearby
                                .lock()
                                .unwrap()
                                .insert(d.id.clone(), d.clone());
                            let changed = {
                                let mut j = engine.journal.lock().unwrap();
                                if let Some(p) = j.peers.get_mut(&d.id) {
                                    if p.device.key == d.key
                                        && p.device.fingerprint == d.fingerprint
                                        && p.device.address != d.address
                                    {
                                        p.device.address = d.address;
                                        true
                                    } else {
                                        false
                                    }
                                } else {
                                    false
                                }
                            };
                            if changed {
                                let _ = engine.save();
                            }
                            break;
                        }
                    }
                });
            }
        }
    });
    Ok(())
}
