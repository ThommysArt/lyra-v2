use crate::{
    model::*,
    security::{self, digest, now, Signed},
    storage, Engine, CHUNK,
};
use anyhow::{bail, Context, Result};
use serde_json::{json, Value};
use std::{
    io::{Read, Seek, SeekFrom, Write},
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::{
    fs::{self, File, OpenOptions},
    io::{AsyncReadExt, AsyncSeekExt},
};

// Parallel requests may arrive out of order. A later request's byte offset is
// not a count of bytes transmitted. Count each chunk's unique bytes once.
pub(crate) fn progress_position(
    chunks: &mut std::collections::BTreeMap<u64, u64>,
    committed: u64,
    size: u64,
) -> u64 {
    chunks.retain(|start, length| start.saturating_add(*length) > committed);
    chunks
        .iter()
        .fold(committed, |position, (start, length)| {
            position.saturating_add(
                start
                    .saturating_add(*length)
                    .saturating_sub((*start).max(committed)),
            )
        })
        .min(size)
}

pub(crate) fn open_source(path: &Path) -> Result<std::fs::File> {
    #[cfg(unix)]
    if let Some(fd) = path
        .to_str()
        .and_then(|p| p.strip_prefix("/proc/self/fd/"))
        .and_then(|p| p.parse::<i32>().ok())
    {
        use std::os::fd::{BorrowedFd, FromRawFd, IntoRawFd};
        if fd < 0 {
            bail!("Invalid source descriptor");
        }
        // SAF grants access to the descriptor, not to reopening its backing inode.
        let owned = unsafe { BorrowedFd::borrow_raw(fd) }.try_clone_to_owned()?;
        return Ok(unsafe { std::fs::File::from_raw_fd(owned.into_raw_fd()) });
    }
    Ok(std::fs::File::open(path)?)
}
fn hash_file(path: &Path) -> Result<(u64, String)> {
    hash_reader(std::fs::File::open(path)?)
}
fn hash_reader(mut f: std::fs::File) -> Result<(u64, String)> {
    f.seek(SeekFrom::Start(0))?;
    let mut h = ring::digest::Context::new(&ring::digest::SHA256);
    let mut b = vec![0; 1024 * 1024];
    let mut size = 0;
    loop {
        let n = f.read(&mut b)?;
        if n == 0 {
            break;
        }
        h.update(&b[..n]);
        size += n as u64;
    }
    Ok((size, hex::encode(h.finish().as_ref())))
}
impl Engine {
    pub(crate) fn record_metrics(&self, id: &str, values: &[(&str, f64)]) {
        if let Some(t) = self.journal.lock().unwrap().transfers.get_mut(id) {
            for (key, value) in values {
                let slot = t.metrics.entry((*key).into()).or_default();
                if key.starts_with("max") {
                    *slot = slot.max(*value);
                } else {
                    *slot += value;
                }
            }
        }
    }

    fn partial(&self, id: &str) -> Result<PathBuf> {
        uuid::Uuid::parse_str(id)?;
        Ok(PathBuf::from(&self.download_dir()).join(format!(".lyra-{id}.part")))
    }
    pub async fn send_file(
        self: &Arc<Self>,
        peer: Device,
        path: String,
        name: Option<String>,
        id: String,
    ) -> Result<()> {
        let source =
            open_source(Path::new(&path)).context("Cannot read the selected source file")?;
        self.send_source(peer, path, name, id, source, "file".into())
            .await
    }
    pub(crate) async fn send_source(
        self: &Arc<Self>,
        peer: Device,
        path: String,
        name: Option<String>,
        id: String,
        source: std::fs::File,
        kind: String,
    ) -> Result<()> {
        let p = PathBuf::from(&path);
        let name = storage::safe_name(&name.unwrap_or_else(|| {
            p.file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string()
        }))?;
        {
            let mut j = self.journal.lock().unwrap();
            if !j.transfers.contains_key(&id) {
                j.transfers.insert(
                    id.clone(),
                    Transfer {
                        kind: kind.clone(),
                        id: id.clone(),
                        peer_id: peer.id.clone(),
                        name: name.clone(),
                        size: source.metadata()?.len(),
                        hash: String::new(),
                        offset: 0,
                        state: "queued".into(),
                        direction: "send".into(),
                        source: Some(path.clone()),
                        destination: None,
                        error: None,
                        started_at: now(),
                        bytes_per_second: 0.0,
                        metrics: Default::default(),
                        channel: None,
                    },
                );
            }
        }
        self.save()?;
        let slot = self.send_slots.clone().acquire_owned().await?;
        self.check_cancel(&id)?;
        let initial_hash_started = std::time::Instant::now();
        let hash_source = source.try_clone()?;
        let (size, hash) = tokio::task::spawn_blocking(move || hash_reader(hash_source)).await??;
        self.check_cancel(&id)?;
        {
            let mut j = self.journal.lock().unwrap();
            if let Some(old) = j.transfers.get(&id) {
                if old.state == "cancelled" {
                    bail!("Transfer cancelled")
                }
                if (!old.hash.is_empty() && (old.hash != hash || old.size != size))
                    || old.peer_id != peer.id
                {
                    bail!("Source changed; start a new transfer");
                }
            }
            let previous = j.transfers.get(&id).map_or(0, |t| t.offset);
            j.transfers.insert(
                id.clone(),
                Transfer {
                    kind: kind.clone(),
                    id: id.clone(),
                    peer_id: peer.id.clone(),
                    name: name.clone(),
                    size,
                    hash: hash.clone(),
                    offset: previous,
                    state: "offering".into(),
                    direction: "send".into(),
                    source: Some(path),
                    destination: None,
                    error: None,
                    started_at: now(),
                    bytes_per_second: 0.0,
                    metrics: Default::default(),
                    channel: None,
                },
            );
        }
        self.save()?;
        self.record_metrics(
            &id,
            &[(
                "initialHashMs",
                initial_hash_started.elapsed().as_secs_f64() * 1000.0,
            )],
        );
        drop(slot);
        // Keep the original open descriptor across route changes, including SAF
        // sources. A retry seeks to the receiver prefix and never re-opens a path.
        let source = Arc::new(std::sync::Mutex::new(source));
        let offer = json!({"id":id,"name":name,"size":size,"hash":hash,"kind":kind});
        let mut round = 0;
        let mut approval_deadline = None;
        loop {
            self.check_cancel(&id)?;
            let slot = self.send_slots.clone().acquire_owned().await?;
            let result = self
                .send_attempt(
                    peer.clone(),
                    id.clone(),
                    source.clone(),
                    &offer,
                    &mut approval_deadline,
                )
                .await;
            drop(slot);
            if !result.as_ref().is_err_and(transient) {
                return result;
            }
            self.check_cancel(&id)?;
            if self.peer(&peer.id)?.binding() != peer.binding() {
                bail!("Pairing changed")
            }
            {
                let mut j = self.journal.lock().unwrap();
                let t = j.transfers.get_mut(&id).context("Unknown transfer")?;
                if t.state == "cancelled" {
                    bail!("Transfer cancelled")
                }
                t.state = "waiting".into();
                t.bytes_per_second = 0.;
            }
            self.progress.lock().unwrap().remove(&id);
            self.transfer_rates.lock().unwrap().remove(&id);
            self.record_metrics(&id, &[("reconnections", 1.)]);
            self.save()?;
            if round == 0 {
                self.request_overlay(&peer)
            }
            self.retry_delay(&id, round).await?;
            round = round.saturating_add(1);
        }
    }

    async fn send_attempt(
        self: &Arc<Self>,
        peer: Device,
        id: String,
        source: Arc<std::sync::Mutex<std::fs::File>>,
        offer: &Value,
        approval_deadline: &mut Option<tokio::time::Instant>,
    ) -> Result<()> {
        self.check_cancel(&id)?;
        let size = offer["size"].as_u64().context("Missing size")?;
        let name = &offer["name"];
        let mut remote = self
            .transfer_rpc(&peer, &id, "offer", offer.clone())
            .await?;
        while remote["state"] == "offered" {
            let limit = approval_deadline.get_or_insert_with(|| {
                tokio::time::Instant::now() + std::time::Duration::from_secs(300)
            });
            if tokio::time::Instant::now() >= *limit {
                bail!("Transfer approval timed out")
            }
            self.check_cancel(&id)?;
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            remote = self
                .transfer_rpc(&peer, &id, "status", json!({"id":id}))
                .await?;
        }
        if remote["state"] == "cancelled" || remote["state"] == "offered" {
            bail!("Transfer declined or acceptance timed out");
        }
        if remote["id"] != id || remote["hash"] != offer["hash"] || remote["size"] != size {
            bail!("Transfer identity mismatch");
        }
        let mut offset = remote["offset"]
            .as_u64()
            .context("Invalid receiver checkpoint")?;
        if offset > size {
            bail!("Invalid resume offset");
        }
        let client = self
            .clients
            .lock()
            .unwrap()
            .get(&peer.fingerprint)
            .cloned()
            .map(Ok)
            .unwrap_or_else(|| security::client(&peer.fingerprint))?;
        let data_started = std::time::Instant::now();
        let starting_offset = offset;
        {
            let mut j = self.journal.lock().unwrap();
            let t = j.transfers.get_mut(&id).context("Unknown transfer")?;
            if t.state == "cancelled" {
                bail!("Transfer cancelled");
            }
            t.offset = offset;
            t.state = "sending".into();
        }
        // Persist acceptance before the first potentially slow chunk. A restart
        // can then distinguish an active send from a pending approval.
        self.save()?;
        // Use smaller requests after repeated interruptions. Keep the fast
        // path and receiver limits unchanged for healthy links.
        let recovering = self.journal.lock().unwrap().transfers[&id]
            .metrics
            .contains_key("reconnections");
        let chunk_size = remote["maxChunkSize"]
            .as_u64()
            .unwrap_or(4 * 1024 * 1024)
            .min(CHUNK as u64)
            .clamp(
                1,
                if recovering {
                    1024 * 1024
                } else {
                    8 * 1024 * 1024
                },
            ) as usize;
        let mut saved_at = std::time::Instant::now();
        // Prepare exactly one chunk ahead while the previous chunk is crossing
        // the network. Reserve capacity before allocating to bound memory.
        let (prepared, mut chunks) = tokio::sync::mpsc::channel::<Result<(Vec<u8>, String)>>(1);
        let reader_engine = self.clone();
        let reader_id = id.clone();
        let reader_runtime = tokio::runtime::Handle::current();
        tokio::task::spawn_blocking(move || {
            let mut file = source.lock().unwrap();
            if let Err(error) = file.seek(SeekFrom::Start(starting_offset)) {
                let _ = prepared.blocking_send(Err(error.into()));
                return;
            }
            let mut position = starting_offset;
            while position < size {
                let Ok(permit) = reader_runtime.block_on(prepared.reserve()) else {
                    return;
                };
                let want = chunk_size.min((size - position) as usize);
                let mut buffer = vec![0; want];
                let read_started = std::time::Instant::now();
                if let Err(error) = file.read_exact(&mut buffer) {
                    permit.send(Err(error.into()));
                    return;
                }
                let read_ms = read_started.elapsed().as_secs_f64() * 1000.0;
                let hash_started = std::time::Instant::now();
                let hash = digest(&buffer);
                reader_engine.record_metrics(
                    &reader_id,
                    &[
                        ("sourceReadMs", read_ms),
                        (
                            "sourceHashMs",
                            hash_started.elapsed().as_secs_f64() * 1000.0,
                        ),
                    ],
                );
                permit.send(Ok((buffer, hash)));
                position += want as u64;
            }
        });
        use futures_util::{stream::FuturesOrdered, StreamExt};
        struct Uploads(Vec<tokio::task::AbortHandle>);
        impl Drop for Uploads {
            fn drop(&mut self) {
                for task in &self.0 {
                    task.abort();
                }
            }
        }
        let mut upload_tasks = Uploads(Vec::new());
        let window = remote["pipeline"]
            .as_u64()
            .unwrap_or(1)
            .clamp(1, if recovering { 2 } else { 4 }) as usize;
        let mut uploads = FuturesOrdered::new();
        // Requests belong to one ordered stream. A later chunk waiting for
        // its predecessor must observe that predecessor making progress too.
        let upload_progress = Arc::new(std::sync::atomic::AtomicU64::new(0));
        let mut queued = offset;
        while offset < size {
            while queued < size && uploads.len() < window {
                self.check_cancel(&id)?;
                let want = chunk_size.min((size - queued) as usize);
                let upload_offset = queued;
                queued += want as u64;
                let (buffer, hash) = chunks.recv().await.context("Source reader stopped")??;
                let engine = self.clone();
                let client = client.clone();
                let upload_peer = peer.clone();
                let upload_id = id.clone();
                let progress = upload_progress.clone();
                let task = tokio::spawn(async move {
                    let upload_started = std::time::Instant::now();
                    let metrics_engine = engine.clone();
                    let payload = axum::body::Bytes::from(buffer);
                    let mut recovered = false;
                    let mut result = Value::Null;
                    for attempt in 0..3 {
                        engine.check_cancel(&upload_id)?;
                        let stream_progress = progress.clone();
                        let progress_engine = engine.clone();
                        let progress_id = upload_id.clone();
                        let mut remaining = payload.clone();
                        let mut last_sample = None;
                        let body = futures_util::stream::poll_fn(move |_| {
                            if remaining.is_empty() {
                                return std::task::Poll::Ready(None);
                            }
                            let bytes = remaining.split_to(remaining.len().min(64 * 1024));
                            stream_progress.fetch_add(
                                bytes.len() as u64,
                                std::sync::atomic::Ordering::Relaxed,
                            );
                            let now = std::time::Instant::now();
                            if remaining.is_empty()
                                || last_sample.is_none_or(|last| {
                                    now - last >= std::time::Duration::from_millis(40)
                                })
                            {
                                last_sample = Some(now);
                                progress_engine.track_progress(
                                    &progress_id,
                                    upload_offset,
                                    (want - remaining.len()) as u64,
                                );
                            }
                            std::task::Poll::Ready(Some(Ok::<_, std::io::Error>(bytes)))
                        });
                        let auth = Signed::for_peer(
                            &engine.signing,
                            &upload_peer.id,
                            "chunk",
                            json!({"id":upload_id,"offset":upload_offset,"hash":hash}),
                        );
                        let mut attempted = None;
                        let request = async {
                            let (address, channel) =
                                engine.transfer_route(&upload_peer, None).await?;
                            attempted = Some(address.clone());
                            let response = client
                                .put(format!("{}/chunk/{}/{}", address, upload_id, upload_offset))
                                .timeout(std::time::Duration::from_secs(3600))
                                .header("x-lyra-auth", security::encode(serde_json::to_vec(&auth)?))
                                .header(reqwest::header::CONTENT_LENGTH, want)
                                .body(reqwest::Body::wrap_stream(body))
                                .send()
                                .await;
                            let response = match response {
                                Ok(response) => response,
                                Err(error) => {
                                    engine.forget_local_route(&upload_peer.id, &address);
                                    return Err(error.into());
                                }
                            };

                            let status = response.status();
                            let value: Value = response.json().await?;
                            if status.as_u16() == 503 && value["code"] == "busy" {
                                return Err(crate::recovery::Busy.into());
                            }
                            if !status.is_success() {
                                bail!(
                                    "{}",
                                    value["error"].as_str().unwrap_or("Receiver write failed")
                                );
                            }
                            engine.confirm_local_route(&upload_peer, &address);
                            engine.record_transfer_channel(
                                &upload_id,
                                &upload_peer.id,
                                "send",
                                channel,
                            );
                            Ok::<_, anyhow::Error>(value)
                        };
                        match await_upload(
                            request,
                            progress.clone(),
                            || engine.check_cancel(&upload_id),
                            std::time::Duration::from_secs(30),
                        )
                        .await
                        {
                            Ok(value) => {
                                result = value;
                                break;
                            }
                            Err(error) => {
                                if transient(&error) && !error.is::<crate::recovery::Busy>() {
                                    if let Some(address) = attempted {
                                        engine.forget_local_route(&upload_peer.id, &address);
                                    }
                                }
                                if !transient(&error) || attempt == 2 {
                                    return Err(error);
                                }
                                engine.record_metrics(&upload_id, &[("retries", 1.0)]);
                                // An acknowledgement can be lost after the bytes were synced.
                                if let Ok(status) = engine
                                    .rpc(&upload_peer, "status", json!({"id":upload_id}))
                                    .await
                                {
                                    if status["state"] == "cancelled" {
                                        bail!("Transfer cancelled by the other device");
                                    }
                                    if status["offset"].as_u64().unwrap_or(0)
                                        >= upload_offset + want as u64
                                    {
                                        result = json!({"offset":upload_offset+want as u64});
                                        recovered = true;
                                        break;
                                    }
                                }
                                tokio::time::sleep(std::time::Duration::from_millis(
                                    250 * (attempt + 1),
                                ))
                                .await;
                            }
                        }
                    }
                    if recovered {
                        engine.record_metrics(&upload_id, &[("recoveredAcknowledgements", 1.0)]);
                    }
                    let checkpoint = result["offset"]
                        .as_u64()
                        .context("Missing receiver checkpoint")?;
                    if checkpoint != upload_offset + want as u64 {
                        bail!("Invalid receiver checkpoint");
                    }
                    let upload_ms = upload_started.elapsed().as_secs_f64() * 1000.0;
                    metrics_engine.record_metrics(
                        &upload_id,
                        &[
                            ("chunks", 1.0),
                            ("uploadMs", upload_ms),
                            ("maxUploadMs", upload_ms),
                            ("receiverReadMs", result["rxReadMs"].as_f64().unwrap_or(0.0)),
                            ("receiverHashMs", result["rxHashMs"].as_f64().unwrap_or(0.0)),
                            (
                                "receiverWriteMs",
                                result["rxWriteMs"].as_f64().unwrap_or(0.0),
                            ),
                            ("receiverSyncMs", result["rxSyncMs"].as_f64().unwrap_or(0.0)),
                            (
                                "receiverJournalMs",
                                result["rxJournalMs"].as_f64().unwrap_or(0.0),
                            ),
                        ],
                    );
                    Ok::<u64, anyhow::Error>(checkpoint)
                });
                upload_tasks.0.retain(|task| !task.is_finished());
                upload_tasks.0.push(task.abort_handle());
                uploads.push_back(task);
            }
            offset = uploads.next().await.context("Upload pipeline ended")???;
            {
                let mut j = self.journal.lock().unwrap();
                let t = j.transfers.get_mut(&id).unwrap();
                if t.state == "cancelled" {
                    bail!("Transfer cancelled");
                }
                t.offset = offset;
                t.state = "sending".into();
            }
            // Receiver offsets are authoritative on resume. Sender progress need
            // not force a second durable journal transaction for every packet.
            if saved_at.elapsed() >= std::time::Duration::from_secs(1) {
                self.save()?;
                saved_at = std::time::Instant::now();
            }
        }
        if remote["state"] != "complete" {
            self.transfer_rpc(&peer, &id, "complete", json!({"id":id}))
                .await?;
        }
        {
            let mut j = self.journal.lock().unwrap();
            let t = j.transfers.get_mut(&id).unwrap();
            if t.state == "cancelled" {
                bail!("Transfer cancelled")
            }
            t.metrics.insert(
                "dataWallMs".into(),
                data_started.elapsed().as_secs_f64() * 1000.0,
            );
            t.offset = size;
            t.bytes_per_second = size.saturating_sub(starting_offset) as f64
                / data_started.elapsed().as_secs_f64().max(0.000001);
            t.state = "complete".into();
        }
        self.save()?;
        self.event(
            "transferComplete",
            json!({"id":id,"direction":"send","name":name}),
        );
        Ok(())
    }
    pub(crate) fn check_cancel(&self, id: &str) -> Result<()> {
        if *self.shutdown.borrow() {
            bail!("Background availability was stopped");
        }
        if self
            .journal
            .lock()
            .unwrap()
            .transfers
            .get(id)
            .map(|t| t.state == "cancelled")
            .unwrap_or(true)
        {
            bail!("Transfer cancelled");
        }
        Ok(())
    }
    pub(crate) fn record_transfer_channel(
        &self,
        id: &str,
        peer: &str,
        direction: &str,
        channel: crate::routing::Channel,
    ) {
        if let Some(transfer) = self.journal.lock().unwrap().transfers.get_mut(id) {
            if transfer.peer_id == peer && transfer.direction == direction {
                transfer.channel = Some(channel);
            }
        }
    }

    pub async fn receive_offer(
        &self,
        peer: &str,
        v: Value,
        channel: crate::routing::Channel,
    ) -> Result<Value> {
        let id = v["id"].as_str().context("Missing transfer ID")?.to_string();
        let part = self.partial(&id)?;
        let kind = v["kind"].as_str().unwrap_or("file").to_string();
        if !matches!(kind.as_str(), "file" | "text" | "media" | "folder" | "app") {
            bail!("Unknown content type");
        }
        let name = storage::safe_name(v["name"].as_str().context("Missing filename")?)?;
        let size = v["size"].as_u64().context("Missing file size")?;
        let hash = v["hash"].as_str().context("Missing digest")?.to_string();
        if hash.len() != 64 || hex::decode(&hash).is_err() {
            bail!("Invalid digest");
        }
        if let Some(t) = self.journal.lock().unwrap().transfers.get(&id).cloned() {
            if t.peer_id != peer
                || t.hash != hash
                || t.size != size
                || t.kind != kind
                || t.name != name
                || t.direction != "receive"
            {
                bail!("Transfer identity mismatch");
            }
            let mut value = serde_json::to_value(t)?;
            value["maxChunkSize"] = json!(CHUNK);
            value["pipeline"] = json!(4);
            return Ok(value);
        }
        let t = {
            let j = self.journal.lock().unwrap();
            if j.transfers
                .values()
                .filter(|t| {
                    t.direction == "receive" && t.state != "complete" && t.state != "cancelled"
                })
                .count()
                >= 32
            {
                bail!("Too many pending transfers");
            }
            Transfer {
                kind,
                id: id.clone(),
                peer_id: peer.into(),
                name: name.clone(),
                size,
                hash,
                offset: 0,
                state: if j.auto_accept { "accepted" } else { "offered" }.into(),
                direction: "receive".into(),
                source: None,
                destination: None,
                error: None,
                started_at: now(),
                bytes_per_second: 0.0,
                metrics: Default::default(),
                channel: Some(channel),
            }
        };
        OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(part)
            .await?
            .sync_all()
            .await?;
        self.journal
            .lock()
            .unwrap()
            .transfers
            .insert(id.clone(), t.clone());
        self.save()?;
        self.event("transferOffer", json!({"id":id,"name":name,"size":size}));
        {
            let mut value = serde_json::to_value(t)?;
            value["maxChunkSize"] = json!(CHUNK);
            value["pipeline"] = json!(4);
            Ok(value)
        }
    }
    pub async fn receive_chunk(
        &self,
        peer: &str,
        id: &str,
        offset: u64,
        bytes: &[u8],
    ) -> Result<Value> {
        self.receive_owned_chunk(peer, id, offset, axum::body::Bytes::copy_from_slice(bytes))
            .await
    }

    pub(crate) async fn receive_owned_chunk(
        &self,
        peer: &str,
        id: &str,
        offset: u64,
        bytes: axum::body::Bytes,
    ) -> Result<Value> {
        if bytes.is_empty() || bytes.len() > CHUNK {
            bail!("Invalid chunk size");
        }
        // The next authenticated body can arrive while the previous body is being
        // written. Commit only contiguous offsets and never acknowledge before sync.
        let waiting_started = tokio::time::Instant::now();
        let mut shutdown = self.shutdown.subscribe();
        loop {
            let changed = self.transfer_changed.notified();
            let ready = {
                let j = self.journal.lock().unwrap();
                let t = j.transfers.get(id).context("Unknown transfer")?;
                t.offset >= offset || t.state == "cancelled"
            };
            if ready {
                break;
            }
            let activity = self
                .receive_activity
                .lock()
                .unwrap()
                .get(id)
                .copied()
                .unwrap_or(waiting_started);
            if activity.elapsed() >= std::time::Duration::from_secs(30) {
                return Err(crate::recovery::Busy.into());
            }
            if *shutdown.borrow() {
                bail!("Background availability was stopped");
            }
            tokio::select! {
                _ = changed => {},
                _ = tokio::time::sleep_until(activity + std::time::Duration::from_secs(30)) => {},
                _ = shutdown.changed() => bail!("Background availability was stopped"),
            }
        }
        let lock = {
            self.receiving
                .lock()
                .unwrap()
                .entry(id.into())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let guard = lock.lock_owned().await;
        let t = self
            .journal
            .lock()
            .unwrap()
            .transfers
            .get(id)
            .cloned()
            .context("Unknown transfer")?;
        if t.peer_id != peer
            || t.direction != "receive"
            || !matches!(t.state.as_str(), "accepted" | "receiving")
        {
            bail!("Transfer not accepted");
        }
        if offset < t.offset
            && offset
                .checked_add(bytes.len() as u64)
                .is_some_and(|end| end <= t.offset)
        {
            let mut file = File::open(self.partial(id)?).await?;
            file.seek(std::io::SeekFrom::Start(offset)).await?;
            let mut saved = vec![0; bytes.len()];
            file.read_exact(&mut saved).await?;
            if saved.as_slice() != bytes.as_ref() {
                bail!("Retried chunk differs from committed data");
            }
            return Ok(json!({"offset":offset+bytes.len() as u64,"duplicate":true}));
        }
        if offset != t.offset
            || offset
                .checked_add(bytes.len() as u64)
                .filter(|n| *n <= t.size)
                .is_none()
        {
            bail!("Incorrect chunk offset");
        }
        self.transfer_started
            .lock()
            .unwrap()
            .entry(id.into())
            .or_insert((offset, std::time::Instant::now()));
        let path = self.partial(id)?;
        let next_offset = offset + bytes.len() as u64;
        let checkpoint = PathBuf::from(&self.config.root).join(format!("prefix-{id}.json"));
        let checkpoint_data = serde_json::to_vec(&(&t.hash, next_offset))?;
        let (_guard, write_ms, sync_ms, journal_ms) =
            tokio::task::spawn_blocking(move || -> Result<_> {
                let write_started = std::time::Instant::now();
                let mut file = std::fs::OpenOptions::new().write(true).open(path)?;
                file.set_len(offset)?;
                file.seek(SeekFrom::Start(offset))?;
                file.write_all(&bytes)?;
                let write_ms = write_started.elapsed().as_secs_f64() * 1000.0;
                let sync_started = std::time::Instant::now();
                file.sync_data()?;
                let sync_ms = sync_started.elapsed().as_secs_f64() * 1000.;
                let journal_started = std::time::Instant::now();
                storage::atomic_write(&checkpoint, &checkpoint_data)?;
                Ok((
                    guard,
                    write_ms,
                    sync_ms,
                    journal_started.elapsed().as_secs_f64() * 1000.,
                ))
            })
            .await??;
        {
            let mut j = self.journal.lock().unwrap();
            let t = j.transfers.get_mut(id).unwrap();
            if t.state == "cancelled" {
                bail!("Transfer cancelled");
            }
            t.offset = next_offset;
            t.state = "receiving".into();
        }
        self.mark_changed();
        Ok(
            json!({"offset":next_offset,"rxWriteMs":write_ms,"rxSyncMs":sync_ms,"rxJournalMs":journal_ms}),
        )
    }
    pub(crate) fn release_receive(&self, id: &str) {
        self.progress.lock().unwrap().remove(id);
        self.receive_activity.lock().unwrap().remove(id);
        self.transfer_rates.lock().unwrap().remove(id);
        self.transfer_started.lock().unwrap().remove(id);
        self.receiving.lock().unwrap().remove(id);
        if uuid::Uuid::parse_str(id).is_ok() {
            let _ = std::fs::remove_file(
                PathBuf::from(&self.config.root).join(format!("prefix-{id}.json")),
            );
        }
    }

    pub async fn complete_receive(&self, peer: &str, id: &str) -> Result<Value> {
        let lock = {
            self.receiving
                .lock()
                .unwrap()
                .entry(id.into())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        let _guard = lock.lock().await;
        let t = self
            .journal
            .lock()
            .unwrap()
            .transfers
            .get(id)
            .cloned()
            .context("Unknown transfer")?;
        if t.peer_id != peer || t.direction != "receive" {
            bail!("Transfer owner mismatch");
        }
        if t.state == "complete" {
            return Ok(json!({"ok":true,"destination":t.destination}));
        }
        if !matches!(
            t.state.as_str(),
            "accepted" | "receiving" | "finalizing" | "saveFailed"
        ) || t.offset != t.size
        {
            bail!("Transfer is not complete");
        }
        if t.state == "saveFailed" {
            self.journal
                .lock()
                .unwrap()
                .transfers
                .get_mut(id)
                .unwrap()
                .state = "finalizing".into();
            self.save()?;
        }
        if t.state == "finalizing" || t.state == "saveFailed" {
            return self.await_final_save(id).await;
        }
        let partial = self.partial(id)?;
        let path = if partial.exists() {
            partial
        } else {
            t.destination
                .as_ref()
                .map(PathBuf::from)
                .filter(|p| p.exists())
                .context("Transfer data is missing")?
        };
        let hp = path.clone();
        let (size, hash) = tokio::task::spawn_blocking(move || hash_file(&hp)).await??;
        if size != t.size || hash != t.hash {
            bail!("File integrity verification failed");
        }
        self.check_cancel(id)?;
        if self.config.platform == "android" {
            // Android app storage may forbid hard links. The verified staging
            // file stays private until the platform publishes it to Downloads.
            #[cfg(unix)]
            {
                let parent = PathBuf::from(&self.download_dir());
                tokio::task::spawn_blocking(move || std::fs::File::open(parent)?.sync_all())
                    .await??;
            }
            {
                let mut j = self.journal.lock().unwrap();
                let t = j.transfers.get_mut(id).unwrap();
                t.state = "finalizing".into();
                t.destination = Some(path.to_string_lossy().into());
            }
            self.save()?;
            return self.await_final_save(id).await;
        }
        let dest = if let Some(existing) = &t.destination {
            PathBuf::from(existing)
        } else {
            storage::destination(Path::new(&self.download_dir()), &t.name, id)?
        };
        {
            let mut j = self.journal.lock().unwrap();
            j.transfers.get_mut(id).unwrap().destination = Some(dest.to_string_lossy().into());
        }
        self.save()?;
        // Create a hard link without replacing any existing file. Same directory keeps this atomic.
        if path != dest {
            if !dest.exists() {
                fs::hard_link(&path, &dest)
                    .await
                    .context("Cannot finalize destination file")?;
            } else {
                let check = dest.clone();
                let (n, h) = tokio::task::spawn_blocking(move || hash_file(&check)).await??;
                if n != t.size || h != t.hash {
                    bail!("Destination collision");
                }
            }
        }
        #[cfg(unix)]
        {
            let parent = PathBuf::from(&self.download_dir());
            tokio::task::spawn_blocking(move || std::fs::File::open(parent)?.sync_all()).await??;
        }
        {
            let mut j = self.journal.lock().unwrap();
            let t = j.transfers.get_mut(id).unwrap();
            t.bytes_per_second = self.finish_transfer_rate(id, t.size);
            t.state = if self.config.platform == "android" {
                "finalizing"
            } else {
                "complete"
            }
            .into();
            t.destination = Some(dest.to_string_lossy().into());
        }
        self.save()?;
        self.release_receive(id);
        if path != dest {
            fs::remove_file(&path).await?;
        }
        if self.config.platform == "android" {
            return self.await_final_save(id).await;
        }
        self.event(
            "transferComplete",
            json!({"id":id,"name":t.name,"direction":"receive"}),
        );
        Ok(json!({"ok":true,"destination":dest}))
    }
    pub(crate) fn finish_transfer_rate(&self, id: &str, size: u64) -> f64 {
        self.transfer_started
            .lock()
            .unwrap()
            .remove(id)
            .map(|(offset, start)| {
                size.saturating_sub(offset) as f64 / start.elapsed().as_secs_f64().max(0.000001)
            })
            .unwrap_or(0.0)
    }

    async fn await_final_save(&self, id: &str) -> Result<Value> {
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(3600);
        let mut shutdown = self.shutdown.subscribe();
        loop {
            let changed = self.transfer_changed.notified();
            let t = self
                .journal
                .lock()
                .unwrap()
                .transfers
                .get(id)
                .cloned()
                .context("Missing transfer")?;
            if t.state == "complete" {
                return Ok(json!({"ok":true,"destination":t.destination}));
            }
            if t.state != "finalizing" {
                bail!(
                    "{}",
                    t.error.unwrap_or_else(|| "Saving was interrupted".into())
                );
            }
            if *shutdown.borrow() {
                bail!("Background availability was stopped");
            }
            tokio::select! {
                _ = changed => {},
                _ = tokio::time::sleep_until(deadline) => bail!("Destination save timed out"),
                _ = shutdown.changed() => bail!("Background availability was stopped"),
            }
        }
    }
}

#[cfg(all(test, unix))]
mod source_tests {
    use super::*;
    use std::os::fd::AsRawFd;
    #[test]
    fn reads_a_granted_descriptor_without_reopening_its_inode() {
        let mut source = tempfile::tempfile().unwrap();
        use std::io::{Seek, SeekFrom, Write};
        source.write_all(b"descriptor grant").unwrap();
        let path = PathBuf::from(format!("/proc/self/fd/{}", source.as_raw_fd()));
        source.seek(SeekFrom::Start(3)).unwrap();
        let mut duplicate = open_source(&path).unwrap();
        assert_eq!(duplicate.stream_position().unwrap(), 3);
        drop(source);
        let (size, hash) = hash_reader(duplicate).unwrap();
        assert_eq!(size, 16);
        assert_eq!(hash, digest(b"descriptor grant"));
    }
}

#[derive(Debug)]
struct UploadStalled;
impl std::fmt::Display for UploadStalled {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "No upload progress for 30 seconds")
    }
}
impl std::error::Error for UploadStalled {}
fn transient(error: &anyhow::Error) -> bool {
    error.is::<UploadStalled>() || crate::recovery::transient(error)
}
pub(crate) fn user_error(error: &anyhow::Error) -> String {
    if transient(error) {
        "Connection interrupted after automatic recovery attempts. Verified progress is saved; Resume will continue from there.".into()
    } else {
        format!("{error:#}")
    }
}
async fn await_upload<T>(
    request: impl std::future::Future<Output = Result<T>>,
    progress: Arc<std::sync::atomic::AtomicU64>,
    check: impl Fn() -> Result<()>,
    idle: std::time::Duration,
) -> Result<T> {
    tokio::pin!(request);
    let mut tick = tokio::time::interval(std::time::Duration::from_millis(250));
    let mut previous = progress.load(std::sync::atomic::Ordering::Relaxed);
    let mut changed = tokio::time::Instant::now();
    loop {
        tokio::select! {
            result = &mut request => return result,
            _ = tick.tick() => {
                check()?;
                let current = progress.load(std::sync::atomic::Ordering::Relaxed);
                if current != previous {
                    previous = current;
                    changed = tokio::time::Instant::now();
                }
                if changed.elapsed() >= idle {
                    return Err(UploadStalled.into());
                }
            }
        }
    }
}
#[cfg(test)]
mod upload_timeout_tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    #[test]
    fn parallel_progress_counts_received_bytes_not_future_offsets() {
        let mut chunks = [(0, 2), (16, 3)].into_iter().collect();
        assert_eq!(progress_position(&mut chunks, 0, 32), 5);
        chunks.insert(0, 16);
        assert_eq!(progress_position(&mut chunks, 16, 32), 19);
        assert!(!chunks.contains_key(&0));
        // A replay updates the same chunk instead of counting it a second time.
        chunks.insert(16, 3);
        assert_eq!(progress_position(&mut chunks, 16, 32), 19);
        chunks.insert(16, 20);
        assert_eq!(progress_position(&mut chunks, 16, 32), 32);
    }
    #[tokio::test(start_paused = true)]
    async fn progressing_upload_can_exceed_thirty_seconds() {
        let progress = Arc::new(AtomicU64::new(0));
        let updates = progress.clone();
        let request = async move {
            for _ in 0..5 {
                tokio::time::sleep(std::time::Duration::from_secs(10)).await;
                updates.fetch_add(1, Ordering::Relaxed);
            }
            Ok(())
        };
        await_upload(
            request,
            progress,
            || Ok(()),
            std::time::Duration::from_secs(30),
        )
        .await
        .unwrap();
    }
    #[tokio::test(start_paused = true)]
    async fn idle_upload_times_out() {
        let error = await_upload(
            std::future::pending::<Result<()>>(),
            Arc::new(AtomicU64::new(0)),
            || Ok(()),
            std::time::Duration::from_secs(30),
        )
        .await
        .unwrap_err();
        assert!(error.is::<UploadStalled>());
    }
    #[tokio::test(start_paused = true)]
    async fn stalled_request_remains_cancellable() {
        let start = tokio::time::Instant::now();
        let error = await_upload(
            std::future::pending::<Result<()>>(),
            Arc::new(AtomicU64::new(0)),
            || {
                if start.elapsed() >= std::time::Duration::from_secs(1) {
                    bail!("Transfer cancelled");
                }
                Ok(())
            },
            std::time::Duration::from_secs(30),
        )
        .await
        .unwrap_err();
        assert_eq!(error.to_string(), "Transfer cancelled");
    }
}
