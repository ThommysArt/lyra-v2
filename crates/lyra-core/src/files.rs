use crate::{
    model::FileShare,
    routing::Channel,
    security::{digest, Signed},
    Engine,
};
use anyhow::{bail, Context, Result};
use axum::{
    body::{Body, Bytes},
    extract::{ConnectInfo, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cap_std::{ambient_authority, fs::Dir};
use futures_util::{stream, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    net::{IpAddr, SocketAddr},
    path::Path,
    sync::Arc,
    time::Duration,
};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const PAGE_SIZE: usize = 100;
const IMAGE_LIMIT: u64 = 25 * 1024 * 1024;

#[derive(Serialize)]
struct Entry {
    name: String,
    directory: bool,
    size: u64,
}

fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && !name.starts_with('.')
        && !name.ends_with(['.', ' '])
        && !name.contains(['/', '\\', ':'])
        && !name.chars().any(char::is_control)
}

fn components(value: &Value) -> Result<Vec<String>> {
    let names: Vec<String> = serde_json::from_value(value.clone()).context("Invalid file path")?;
    if names.len() > 64 || names.iter().any(|name| !valid_name(name)) {
        bail!("Invalid file path");
    }
    Ok(names)
}

fn open_folder(share: &FileShare, names: &[String]) -> Result<Dir> {
    let mut dir = Dir::open_ambient_dir(&share.path, ambient_authority())?;
    for name in names {
        if !dir.symlink_metadata(name)?.is_dir() {
            bail!("Not a shared folder");
        }
        dir = dir.open_dir(name)?;
    }
    Ok(dir)
}

impl Engine {
    pub(crate) fn set_file_share(&self, cmd: &Value) -> Result<Value> {
        let id = cmd["peerId"].as_str().context("Missing peer")?;
        if self.config.platform == "android" {
            bail!("Choose the shared folder in Lyra on your computer");
        }
        let share = if let Some(path) = cmd["path"].as_str() {
            let canonical = std::fs::canonicalize(path).context("Cannot open the shared folder")?;
            if !canonical.is_dir() || canonical.parent().is_none() {
                bail!("Choose a folder to share");
            }
            Some(FileShare {
                path: canonical
                    .to_str()
                    .context("Unsupported folder name")?
                    .into(),
                grant: uuid::Uuid::new_v4().to_string(),
            })
        } else if cmd.get("path").is_some_and(Value::is_null) {
            None
        } else {
            bail!("Missing shared folder");
        };
        {
            let mut journal = self.journal.lock().unwrap();
            if !journal.peers.get(id).is_some_and(|peer| peer.confirmed) {
                bail!("Confirm this device first");
            }
            if let Some(share) = share {
                journal.file_shares.insert(id.into(), share);
            } else {
                journal.file_shares.remove(id);
            }
        }
        self.save()?;
        Ok(json!({"ok":true}))
    }

    fn file_share(&self, peer: &str, source: IpAddr) -> Result<FileShare> {
        let journal = self.journal.lock().unwrap();
        if !journal.peers.get(peer).is_some_and(|p| p.confirmed) {
            bail!("Confirm this device first");
        }
        if crate::routing::overlay_ip(source)
            && !journal
                .peer_networks
                .get(peer)
                .is_some_and(|p| p.allow_tailscale)
        {
            bail!("Tailscale is disabled for this device. Enable it in Settings on both devices.");
        }
        journal.file_shares.get(peer).cloned().context(
            "On your computer, open Lyra Settings and choose a folder to share with this phone.",
        )
    }

    pub(crate) async fn shared_files(
        &self,
        peer: &str,
        source: IpAddr,
        request: &Value,
    ) -> Result<Value> {
        let names = components(&request["path"])?;
        let after = request["after"].as_str().map(str::to_owned);
        if after.as_deref().is_some_and(|name| !valid_name(name)) {
            bail!("Invalid file page");
        }
        let share = self.file_share(peer, source)?;
        if !request["grant"].is_null() && request["grant"] != share.grant {
            bail!("The shared folder changed. Open it again.");
        }
        let permit = self
            .file_slots
            .clone()
            .try_acquire_owned()
            .context("The computer is busy reading files")?;
        let grant = share.grant.clone();
        let page = tokio::task::spawn_blocking(move || -> Result<Value> {
            let _permit = permit;
            let dir = open_folder(&share, &names).context("Cannot open this shared folder")?;
            let mut entries = BTreeMap::new();
            for item in dir.entries()? {
                let Ok(item) = item else { continue };
                let Ok(name) = item.file_name().into_string() else { continue };
                if !valid_name(&name) || after.as_ref().is_some_and(|after| name <= *after) {
                    continue;
                }
                let Ok(meta) = dir.symlink_metadata(&name) else { continue };
                if meta.is_dir() || meta.is_file() {
                    entries.insert(name.clone(), Entry { name, directory: meta.is_dir(), size: meta.len() });
                    if entries.len() > PAGE_SIZE + 1 {
                        entries.pop_last();
                    }
                }
            }
            let next = if entries.len() > PAGE_SIZE {
                entries.pop_last();
                entries.last_key_value().map(|(name, _)| name.clone())
            } else { None };
            let root = Path::new(&share.path).file_name().and_then(|name| name.to_str()).unwrap_or("Shared folder");
            Ok(json!({"entries":entries.into_values().collect::<Vec<_>>(),"next":next,"root":root,"grant":share.grant}))
        }).await??;
        if self.file_share(peer, source)?.grant != grant {
            bail!("The shared folder changed. Open it again.");
        }
        Ok(page)
    }

    pub(crate) async fn list_remote_files(&self, cmd: &Value) -> Result<Value> {
        let peer = self.peer(cmd["peerId"].as_str().context("Missing peer")?)?;
        let requested = Channel::requested(&cmd["channel"])?;
        let (address, channel) = self.transfer_route(&peer, requested).await?;
        let mut page = self
            .rpc_at(
                &peer,
                &address,
                "filesList",
                json!({
                    "path":components(&cmd["path"])?,"after":cmd["after"],"grant":cmd["grant"]
                }),
            )
            .await
            .map_err(|error| {
                if error.to_string() == "Unknown protocol action" {
                    anyhow::anyhow!("Update Lyra on your computer to browse its files.")
                } else {
                    error
                }
            })?;
        page["channel"] = json!(channel);
        Ok(page)
    }

    pub(crate) async fn fetch_remote_file(&self, cmd: &Value) -> Result<Value> {
        let peer = self.peer(cmd["peerId"].as_str().context("Missing peer")?)?;
        let names = components(&cmd["path"])?;
        let name = names.last().context("Choose a file")?;
        let max = if cmd["image"] == true {
            IMAGE_LIMIT
        } else {
            u64::MAX
        };
        let destination = cmd["destination"]
            .as_str()
            .context("Missing download destination")?;
        let (address, channel) = self
            .transfer_route(&peer, Channel::requested(&cmd["channel"])?)
            .await?;
        let request = Signed::for_peer(
            &self.signing,
            &peer.id,
            "filesRead",
            json!({
                "path":names, "grant":cmd["grant"], "max":max
            }),
        );
        let response = tokio::time::timeout(
            Duration::from_secs(30),
            self.peer_client(&peer)?
                .post(format!("{address}/files/read"))
                .json(&request)
                .send(),
        )
        .await
        .context("The computer did not open the file in time")
        .and_then(|response| Ok(response?));
        let response = match response {
            Ok(response) => response,
            Err(error) => {
                self.forget_local_route(&peer.id, &address);
                return Err(error);
            }
        };
        if !response.status().is_success() {
            let error: Value = tokio::time::timeout(Duration::from_secs(10), response.json())
                .await
                .ok()
                .and_then(Result::ok)
                .unwrap_or_default();
            bail!(
                "{}",
                error["error"]
                    .as_str()
                    .unwrap_or("The computer could not open this file")
            );
        }
        let length = response.content_length().context("Missing file size")?;
        if length > max {
            bail!("Images larger than 25 MB can be downloaded");
        }
        let mut output = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)
            .await?;
        let result = async {
            let mut total = 0u64;
            let mut stream = response.bytes_stream();
            while let Some(chunk) = tokio::time::timeout(Duration::from_secs(30), stream.next())
                .await
                .context("The file download stopped responding")?
            {
                let chunk = chunk?;
                total += chunk.len() as u64;
                if total > length {
                    bail!("The file size changed during download");
                }
                output.write_all(&chunk).await?;
            }
            if total != length {
                bail!("The file download was interrupted");
            }
            output.sync_all().await?;
            Ok(json!({"name":name,"channel":channel}))
        }
        .await;
        drop(output);
        if result.is_err() {
            let _ = tokio::fs::remove_file(destination).await;
        }
        result
    }
}

pub(crate) async fn read(
    State(engine): State<Arc<Engine>>,
    ConnectInfo(source): ConnectInfo<SocketAddr>,
    Json(request): Json<Signed>,
) -> Response {
    match read_file(engine, source.ip(), request).await {
        Ok(response) => response,
        Err(error) => (
            StatusCode::BAD_REQUEST,
            Json(json!({"error":error.to_string()})),
        )
            .into_response(),
    }
}

async fn read_file(engine: Arc<Engine>, source: IpAddr, request: Signed) -> Result<Response> {
    engine.verify(&request, "filesRead", true)?;
    let peer = digest(&request.key);
    let share = engine.file_share(&peer, source)?;
    if request.body["grant"] != share.grant {
        bail!("The shared folder changed. Open it again.");
    }
    let mut names = components(&request.body["path"])?;
    let name = names.pop().context("Choose a file")?;
    let max = request.body["max"]
        .as_u64()
        .context("Missing download limit")?;
    let permit = engine
        .file_slots
        .clone()
        .try_acquire_owned()
        .context("The computer is busy reading files")?;
    let grant = share.grant.clone();
    let (file, size) = tokio::task::spawn_blocking(move || -> Result<_> {
        let dir = open_folder(&share, &names)?;
        if !dir.symlink_metadata(&name)?.is_file() {
            bail!("Choose a regular file");
        }
        let mut options = cap_std::fs::OpenOptions::new();
        options.read(true);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NONBLOCK | libc::O_NOFOLLOW);
        }
        let file = dir.open_with(&name, &options)?.into_std();
        let meta = file.metadata()?;
        if !meta.is_file() {
            bail!("Choose a regular file");
        }
        Ok((file, meta.len()))
    })
    .await?
    .context("Cannot open this shared file")?;
    if size > max {
        bail!("Images larger than 25 MB can be downloaded");
    }
    if engine.file_share(&peer, source)?.grant != grant {
        bail!("The shared folder changed. Open it again.");
    }
    let body = stream::try_unfold(
        (tokio::fs::File::from_std(file).take(size), permit),
        move |(mut file, permit)| {
            let engine = engine.clone();
            let peer = peer.clone();
            let grant = grant.clone();
            async move {
                if file.limit() == 0 {
                    return Ok(None);
                }
                if engine.file_share(&peer, source)?.grant != grant {
                    bail!("File sharing was revoked");
                }
                let mut buffer = vec![0; 64 * 1024];
                let n = file.read(&mut buffer).await?;
                if n == 0 {
                    bail!("The shared file changed during download");
                }
                buffer.truncate(n);
                Ok::<_, anyhow::Error>(Some((Bytes::from(buffer), (file, permit))))
            }
        },
    );
    Ok(Response::builder()
        .header(header::CONTENT_TYPE, "application/octet-stream")
        .header(header::CONTENT_LENGTH, size)
        .body(Body::from_stream(body))?)
}
