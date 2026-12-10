use crate::{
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
use cap_fs_ext::{DirExt, FollowSymlinks, OpenOptionsFollowExt};
use cap_std::{ambient_authority, fs::Dir};
use futures_util::{stream, StreamExt};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    net::{IpAddr, SocketAddr},
    path::{Path, PathBuf},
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

fn browse_name(name: &str, at_root: bool) -> bool {
    const SYSTEM_ROOTS: &[&str] = &[
        "bin",
        "boot",
        "dev",
        "etc",
        "lib",
        "lib32",
        "lib64",
        "libx32",
        "lost+found",
        "nix",
        "proc",
        "root",
        "run",
        "sbin",
        "snap",
        "sys",
        "tmp",
        "usr",
        "var",
        "share",
        "private",
        "System",
        "Library",
        "Windows",
        "Program Files",
        "Program Files (x86)",
        "ProgramData",
        "System Volume Information",
        "$Recycle.Bin",
        "swapfile",
        "swap.img",
        "pagefile.sys",
        "hiberfil.sys",
        "swapfile.sys",
    ];
    valid_name(name)
        && !name.eq_ignore_ascii_case("AppData")
        && !name.eq_ignore_ascii_case("Library")
        && (!at_root
            || !SYSTEM_ROOTS
                .iter()
                .any(|entry| name.eq_ignore_ascii_case(entry)))
}

fn components(value: &Value) -> Result<Vec<String>> {
    let names: Vec<String> = serde_json::from_value(value.clone()).context("Invalid file path")?;
    if names.len() > 64
        || names
            .iter()
            .enumerate()
            .any(|(i, name)| !browse_name(name, i == 0))
    {
        bail!("This path is unavailable for remote browsing.");
    }
    Ok(names)
}

// Windows also accepts 8.3 aliases. Only accept the spelling returned by enumeration
// so an alias cannot bypass the name filters.
#[cfg(windows)]
fn require_listed_name(dir: &Dir, name: &str) -> Result<()> {
    if !dir
        .entries()?
        .filter_map(Result::ok)
        .any(|entry| entry.file_name() == name)
    {
        bail!("This path is unavailable for remote browsing.");
    }
    Ok(())
}

fn open_folder(root: &Path, names: &[String]) -> Result<Dir> {
    let mut dir = Dir::open_ambient_dir(root, ambient_authority())?;
    for name in names {
        #[cfg(windows)]
        require_listed_name(&dir, name)?;
        dir = dir.open_dir_nofollow(name)?;
    }
    Ok(dir)
}

impl Engine {
    fn files_root(&self) -> Result<PathBuf> {
        if self.config.platform == "android" {
            bail!("Remote browsing is available on computers.");
        }
        let state = Path::new(&self.config.root);
        // Integration engines use a temporary filesystem tree.
        if self.config.platform == "test" {
            return Ok(state
                .parent()
                .context("Missing test filesystem root")?
                .into());
        }
        if cfg!(windows) {
            let path = std::fs::canonicalize(state)?;
            return Ok(path
                .ancestors()
                .last()
                .context("Missing drive root")?
                .into());
        }
        Ok(PathBuf::from("/"))
    }

    pub(crate) fn set_file_access(&self, cmd: &Value) -> Result<Value> {
        self.files_root()?;
        let id = cmd["peerId"].as_str().context("Missing peer")?;
        let enabled = cmd["enabled"]
            .as_bool()
            .context("Missing Files access setting")?;
        {
            let mut journal = self.journal.lock().unwrap();
            if !journal.peers.get(id).is_some_and(|peer| peer.confirmed) {
                bail!("Confirm this device first");
            }
            if enabled {
                journal.files_disabled.remove(id);
            } else {
                journal.files_disabled.insert(id.into());
            }
        }
        self.save()?;
        Ok(json!({"ok":true}))
    }

    fn file_grant(&self, peer: &str, source: IpAddr) -> Result<String> {
        let journal = self.journal.lock().unwrap();
        let pairing = journal
            .peers
            .get(peer)
            .filter(|p| p.confirmed)
            .context("Confirm this device first")?;
        if crate::routing::overlay_ip(source)
            && !journal
                .peer_networks
                .get(peer)
                .is_some_and(|p| p.allow_tailscale)
        {
            bail!("Tailscale is disabled for this device. Enable it in Settings on both devices.");
        }
        if journal.files_disabled.contains(peer) {
            bail!("Files access is disabled for this device in Lyra on your computer.");
        }
        let session = journal
            .peer_sessions
            .get(peer)
            .map(String::as_str)
            .unwrap_or_default();
        Ok(digest(format!(
            "files:v2:{peer}:{}:{session}",
            pairing.paired_at
        )))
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
        let grant = self.file_grant(peer, source)?;
        let root = self.files_root()?;
        if !request["grant"].is_null() && request["grant"] != grant {
            bail!("Files access changed. Open the computer again.");
        }
        let permit = self
            .file_slots
            .clone()
            .try_acquire_owned()
            .context("The computer is busy reading files")?;
        let page_grant = grant.clone();
        let page = tokio::task::spawn_blocking(move || -> Result<Value> {
            let _permit = permit;
            let dir = open_folder(&root, &names).context("Cannot open this folder")?;
            let mut entries = BTreeMap::new();
            for item in dir.entries()? {
                let Ok(item) = item else { continue };
                let Ok(name) = item.file_name().into_string() else { continue };
                if !browse_name(&name, names.is_empty()) || after.as_ref().is_some_and(|after| name <= *after) {
                    continue;
                }
                // Once the page is full, a later name cannot change this page or its cursor.
                if entries.len() > PAGE_SIZE
                    && entries.last_key_value().is_some_and(|(last, _)| &name >= last)
                {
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
            Ok(json!({"entries":entries.into_values().collect::<Vec<_>>(),"next":next,"root":"Computer","grant":page_grant}))
        }).await??;
        if self.file_grant(peer, source)? != grant {
            bail!("Files access changed. Open the computer again.");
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
        let output = tokio::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(destination)
            .await?;
        let mut output = tokio::io::BufWriter::with_capacity(256 * 1024, output);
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
            output.flush().await?;
            output.get_ref().sync_all().await?;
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
    let grant = engine.file_grant(&peer, source)?;
    let root = engine.files_root()?;
    if request.body["grant"] != grant {
        bail!("Files access changed. Open the computer again.");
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
    let (file, size) = tokio::task::spawn_blocking(move || -> Result<_> {
        let dir = open_folder(&root, &names)?;
        #[cfg(windows)]
        require_listed_name(&dir, &name)?;
        if !dir.symlink_metadata(&name)?.is_file() {
            bail!("Choose a regular file");
        }
        let mut options = cap_std::fs::OpenOptions::new();
        options.read(true).follow(FollowSymlinks::No);
        #[cfg(unix)]
        {
            use cap_std::fs::OpenOptionsExt;
            options.custom_flags(libc::O_NONBLOCK);
        }
        let file = dir.open_with(&name, &options)?.into_std();
        let meta = file.metadata()?;
        if !meta.is_file() {
            bail!("Choose a regular file");
        }
        Ok((file, meta.len()))
    })
    .await?
    .context("Cannot open this file")?;
    if size > max {
        bail!("Images larger than 25 MB can be downloaded");
    }
    if engine.file_grant(&peer, source)? != grant {
        bail!("Files access changed. Open the computer again.");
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
                if engine.file_grant(&peer, source)? != grant {
                    bail!("File sharing was revoked");
                }
                let mut buffer = vec![0; 256 * 1024];
                let n = file.read(&mut buffer).await?;
                if n == 0 {
                    bail!("The file changed during download");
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
