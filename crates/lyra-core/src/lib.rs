#[cfg(target_os = "android")]
mod android;
mod files;
pub mod model;
mod playback;
mod recovery;
mod routing;
mod screen;
pub mod security;
pub mod storage;
mod transfer;
mod wire;
use anyhow::{bail, Context, Result};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use ed25519_dalek::SigningKey;
use model::*;
use security::{digest, now, Secrets, Signed};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, VecDeque},
    fs,
    path::PathBuf,
    sync::{
        atomic::{AtomicU64, Ordering},
        Arc, Mutex,
    },
};

pub const CHUNK: usize = 16 * 1024 * 1024;
pub struct Engine {
    pub qr_token: String,
    pub progress: Mutex<BTreeMap<String, BTreeMap<u64, u64>>>,
    pub config: Config,
    pub device: Device,
    pub address: Mutex<String>,
    endpoint_cache: Mutex<Option<(std::time::Instant, Vec<String>)>>,
    pub signing: SigningKey,
    pub secrets: Secrets,
    pub journal: Mutex<Journal>,
    instance: String,
    journal_revision: AtomicU64,
    transfer_changed: tokio::sync::Notify,
    pub nearby: Mutex<BTreeMap<String, Device>>,
    pub online: Mutex<BTreeMap<String, u64>>,
    pub events: Mutex<VecDeque<Event>>,
    pub sequence: AtomicU64,
    pub replay: Mutex<BTreeMap<String, u64>>,
    pub clients: Mutex<BTreeMap<String, reqwest::Client>>,
    network_changed: tokio::sync::Notify,
    overlay_request: Mutex<Option<std::time::Instant>>,
    incoming_chunks: tokio::sync::Semaphore,
    route_searches: Mutex<BTreeMap<String, Arc<tokio::sync::Mutex<()>>>>,
    route_failures: Mutex<BTreeMap<(String, String), std::time::Instant>>,
    probes: tokio::sync::Semaphore,
    active_sends: Mutex<std::collections::BTreeSet<String>>,
    pub local_routes: Mutex<BTreeMap<String, routing::LocalRoute>>,
    pub receive_activity: Mutex<BTreeMap<String, tokio::time::Instant>>,
    pub transfer_started: Mutex<BTreeMap<String, (u64, std::time::Instant)>>,
    pub transfer_rates: Mutex<BTreeMap<String, (u64, std::time::Instant, f64)>>,
    pub playback: Mutex<playback::Playback>,
    pub local_media_address: String,
    pub temporary_routes: Mutex<BTreeMap<String, String>>,
    pub screen_relays: Mutex<BTreeMap<String, screen::Relay>>,
    pub send_slots: Arc<tokio::sync::Semaphore>,
    file_slots: Arc<tokio::sync::Semaphore>,
    pub shutdown: tokio::sync::watch::Sender<bool>,
    pub receiving: Mutex<BTreeMap<String, Arc<tokio::sync::Mutex<()>>>>,
    pub discovery: Mutex<Option<mdns_sd::ServiceDaemon>>,
}
impl Engine {
    pub async fn start(config: Config, master: &str) -> Result<Arc<Self>> {
        let _ = rustls::crypto::ring::default_provider().install_default();
        let root = PathBuf::from(&config.root);
        fs::create_dir_all(&root)?;
        fs::create_dir_all(&config.downloads)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&root, fs::Permissions::from_mode(0o700))?;
        }
        let secrets = Secrets::load(&root, master)?;
        let signing = secrets.signing_key()?;
        let key = security::encode(signing.verifying_key().to_bytes());
        let listener = std::net::TcpListener::bind(("0.0.0.0", config.port))?;
        listener.set_nonblocking(true)?;
        let port = listener.local_addr()?.port();
        let host = config
            .advertised_host
            .clone()
            .unwrap_or_else(|| "127.0.0.1".into());
        let device = Device {
            id: digest(&key),
            key,
            name: config.name.clone(),
            fingerprint: digest(security::decode(&secrets.certificate)?),
            address: format!("https://{host}:{port}"),
            platform: config.platform.clone(),
            endpoints: vec![],
        };
        let journal_path = root.join("journal.json");
        // A durable replacement left by a crash wins over the old journal.
        let recovery = root.join("journal.new");
        let recovering = recovery.exists();
        let existing = journal_path.exists();
        let mut journal_changed = recovering || !existing;
        let mut journal = if recovering {
            match serde_json::from_slice::<Journal>(&fs::read(&recovery)?) {
                Ok(new) => new,
                Err(_) if existing => {
                    // A crash mid-write can leave a truncated temporary file.
                    // Never overwrite either copy until the committed one parses.
                    let old = serde_json::from_slice::<Journal>(&fs::read(&journal_path)?)?;
                    fs::rename(
                        &recovery,
                        root.join(format!("journal-{}.damaged", uuid::Uuid::new_v4())),
                    )?;
                    old
                }
                Err(error) => return Err(error.into()),
            }
        } else if existing {
            serde_json::from_slice::<Journal>(&fs::read(&journal_path)?)?
        } else {
            Journal::default()
        };
        if journal.downloads.is_none() && config.platform != "android" {
            let dir = PathBuf::from(&config.downloads);
            if dir.file_name().is_some_and(|n| n == "lyra") {
                if let Some(parent) = dir.parent() {
                    for t in journal.transfers.values().filter(|t| {
                        t.direction == "receive"
                            && !matches!(t.state.as_str(), "complete" | "cancelled")
                    }) {
                        uuid::Uuid::parse_str(&t.id)?;
                        let name = format!(".lyra-{}.part", t.id);
                        let old = parent.join(&name);
                        let new = dir.join(&name);
                        if old.exists() && !new.exists() {
                            fs::rename(old, new)?;
                        }
                    }
                }
            }
        }
        let mut interrupted = Vec::new();
        let downloads = journal.downloads.as_ref().unwrap_or(&config.downloads);
        for t in journal.transfers.values_mut() {
            if t.direction == "receive" && matches!(t.state.as_str(), "accepted" | "receiving") {
                storage::restore_prefix(&root, std::path::Path::new(downloads), t)?;
            }
            if t.direction == "send" && !matches!(t.state.as_str(), "complete" | "cancelled") {
                const INTERRUPTED: &str =
                    "Transfer interrupted. Resume when the device is available.";
                if matches!(t.state.as_str(), "sending" | "waiting") && !t.hash.is_empty() {
                    interrupted.push(t.id.clone());
                }
                if t.state != "paused" {
                    t.state = "paused".into();
                    t.error = Some(INTERRUPTED.into());
                    journal_changed = true;
                }
            }
        }
        let media_listener = std::net::TcpListener::bind(("127.0.0.1", 0))?;
        media_listener.set_nonblocking(true)?;
        let local_media_address =
            format!("http://127.0.0.1:{}", media_listener.local_addr()?.port());
        let (shutdown, _) = tokio::sync::watch::channel(false);
        if let Some(dir) = &journal.downloads {
            fs::create_dir_all(dir)?;
        }
        let engine = Arc::new(Self {
            qr_token: uuid::Uuid::new_v4().to_string(),
            progress: Mutex::new(BTreeMap::new()),
            address: Mutex::new(device.address.clone()),
            endpoint_cache: Mutex::new(None),
            config,
            device,
            signing,
            secrets,
            journal: Mutex::new(journal),
            instance: uuid::Uuid::new_v4().to_string(),
            journal_revision: AtomicU64::new(0),
            transfer_changed: tokio::sync::Notify::new(),
            nearby: Mutex::new(BTreeMap::new()),
            online: Mutex::new(BTreeMap::new()),
            events: Mutex::new(VecDeque::new()),
            sequence: AtomicU64::new(0),
            replay: Mutex::new(BTreeMap::new()),
            clients: Mutex::new(BTreeMap::new()),
            network_changed: tokio::sync::Notify::new(),
            overlay_request: Mutex::new(None),
            incoming_chunks: tokio::sync::Semaphore::new(8),
            route_searches: Default::default(),
            route_failures: Default::default(),
            probes: tokio::sync::Semaphore::new(12),
            active_sends: Default::default(),
            local_routes: Mutex::new(BTreeMap::new()),
            transfer_rates: Mutex::new(BTreeMap::new()),
            receive_activity: Mutex::new(BTreeMap::new()),
            transfer_started: Mutex::new(BTreeMap::new()),
            screen_relays: Mutex::new(BTreeMap::new()),
            playback: Mutex::new(playback::Playback::default()),
            temporary_routes: Mutex::new(BTreeMap::new()),
            local_media_address,
            send_slots: Arc::new(tokio::sync::Semaphore::new(2)),
            file_slots: Arc::new(tokio::sync::Semaphore::new(4)),
            shutdown,
            receiving: Mutex::new(BTreeMap::new()),
            discovery: Mutex::new(None),
        });
        if journal_changed {
            engine.save()?;
        }
        wire::serve(engine.clone(), listener).await?;
        wire::serve_local_media(engine.clone(), media_listener).await?;
        if !engine.config.disable_discovery {
            if let Err(e) = wire::discovery(engine.clone(), port) {
                engine.event(
                    "warning",
                    json!({"message":format!("Discovery unavailable: {e}. Use the pairing link.")}),
                );
            }
        }
        let e = engine.clone();
        tokio::spawn(async move {
            let mut stop = e.shutdown.subscribe();
            let mut heartbeats = BTreeMap::new();
            loop {
                tokio::select! {
                    _=stop.changed()=>break,
                    _=e.network_changed.notified()=>{heartbeats.clear();},
                    _=tokio::time::sleep(std::time::Duration::from_secs(3))=>{}
                }
                let notices = e.journal.lock().unwrap().notices.clone();

                let pending: Vec<_> = e
                    .journal
                    .lock()
                    .unwrap()
                    .pairings
                    .values()
                    .filter(|p| p.outbound && !p.committed && p.expires >= now())
                    .cloned()
                    .collect();
                let mut work = tokio::task::JoinSet::new();
                for notice in notices {
                    let e = e.clone();
                    work.spawn(async move {
                        let _ = e.deliver_notice(notice).await;
                    });
                }
                for p in pending {
                    let e = e.clone();
                    work.spawn(async move {
                        if let Err(error) = e.finish_pair(p).await {
                            e.event("pairProgress", json!({"error":error.to_string()}));
                        }
                    });
                }
                let peers: Vec<_> = e.journal.lock().unwrap().peers.values().cloned().collect();
                for p in peers {
                    let next = heartbeats
                        .entry(p.device.id.clone())
                        .or_insert((0u64, 0u32));
                    if now() < next.0 {
                        continue;
                    }
                    let seen = e
                        .online
                        .lock()
                        .unwrap()
                        .get(&p.device.id)
                        .copied()
                        .unwrap_or(0);
                    if next.0 != 0 && now().saturating_sub(seen) < 40 {
                        next.0 = seen + 45 + rand::random::<u64>() % 11;
                        continue;
                    }
                    next.1 = if now().saturating_sub(seen) < 75 {
                        0
                    } else {
                        (next.1 + 1).min(7)
                    };
                    next.0 = now()
                        + if next.1 == 0 {
                            45 + rand::random::<u64>() % 11
                        } else {
                            (3u64 << next.1).min(240)
                        };
                    let e = e.clone();
                    work.spawn(async move {
                        if e.rpc(&p.device, "ping", json!({})).await.is_ok() {
                            e.online.lock().unwrap().insert(p.device.id.clone(), now());
                        }
                    });
                }
                while work.join_next().await.is_some() {}
            }
        });
        // The Android host must reopen SAF URIs. Never reuse persisted fd numbers.
        for id in interrupted {
            if engine.config.platform == "android" {
                engine.event("resumeSource", json!({"id":id}));
            } else if let Err(error) = engine.command(json!({"action":"resume","id":id})).await {
                engine.transfer_error(&id, &error.to_string());
            }
        }
        Ok(engine)
    }
    pub fn stop(&self) {
        // Finish an in-progress journal write before a replacement engine starts.
        // Any older background task that resumes afterwards must not save.
        {
            let _journal = self.journal.lock().unwrap();
            let _ = self.shutdown.send(true);
        }
        if let Some(d) = self.discovery.lock().unwrap().take() {
            let _ = d.shutdown();
        }
    }
    pub fn save(&self) -> Result<()> {
        let j = self.journal.lock().unwrap();
        if *self.shutdown.borrow() {
            bail!("Engine has stopped");
        }
        storage::atomic_write(
            &PathBuf::from(&self.config.root).join("journal.json"),
            &serde_json::to_vec(&*j)?,
        )?;
        self.mark_changed();
        Ok(())
    }
    fn mark_changed(&self) {
        self.journal_revision.fetch_add(1, Ordering::Relaxed);
        self.transfer_changed.notify_waiters();
    }
    pub fn event(&self, kind: &str, data: Value) {
        let mut events = self.events.lock().unwrap();
        let seq = self.sequence.fetch_add(1, Ordering::Relaxed) + 1;
        if events.len() >= 100 {
            events.pop_front();
        }
        events.push_back(Event {
            seq,
            kind: kind.into(),
            data,
        });
        self.transfer_changed.notify_waiters();
    }

    fn track_progress(&self, id: &str, offset: u64, sent: u64) {
        let mut progress = self.progress.lock().unwrap();
        let chunk = progress
            .entry(id.into())
            .or_default()
            .entry(offset)
            .or_default();
        *chunk = (*chunk).max(sent);
    }
    pub fn snapshot(&self) -> Value {
        self.dashboard(&Value::Null)
    }

    fn events_since(&self, request: &Value) -> Vec<Event> {
        let after = if request["instance"].as_str() == Some(self.instance.as_str()) {
            request["afterEvent"].as_u64().unwrap_or(0)
        } else {
            0
        };
        self.events
            .lock()
            .unwrap()
            .iter()
            .filter(|event| event.seq > after)
            .cloned()
            .collect()
    }

    fn transfer_views<'a>(&self, transfers: impl IntoIterator<Item = &'a Transfer>) -> Vec<Value> {
        let mut rates = self.transfer_rates.lock().unwrap();
        let mut progress = self.progress.lock().unwrap();
        transfers
            .into_iter()
            .map(|t| {
                let mut view = serde_json::to_value(t).unwrap();
                if !matches!(t.state.as_str(), "sending" | "receiving") {
                    rates.remove(&t.id);
                    return view;
                }
                let sample =
                    rates
                        .entry(t.id.clone())
                        .or_insert((t.offset, std::time::Instant::now(), 0.0));
                let elapsed = sample.1.elapsed().as_secs_f64();
                if elapsed >= 0.2 {
                    let position = progress
                        .get_mut(&t.id)
                        .map(|chunks| transfer::progress_position(chunks, t.offset, t.size))
                        .unwrap_or(t.offset)
                        .max(t.offset);
                    let current = position.saturating_sub(sample.0) as f64 / elapsed;
                    let weight = (-elapsed / 3.0).exp();
                    sample.2 = if sample.2 == 0.0 {
                        current
                    } else {
                        sample.2 * weight + current * (1.0 - weight)
                    };
                    sample.0 = position;
                    sample.1 = std::time::Instant::now();
                }
                view["bytesPerSecond"] = json!(sample.2);
                view
            })
            .collect()
    }

    fn transfer_history(&self, request: &Value) -> Value {
        let journal = self.journal.lock().unwrap();
        let revision = self.journal_revision.load(Ordering::Relaxed);
        let unchanged = request["instance"].as_str() == Some(self.instance.as_str())
            && request["revision"].as_u64() == Some(revision)
            && !journal
                .transfers
                .values()
                .any(|t| matches!(t.state.as_str(), "sending" | "receiving"));
        if unchanged {
            return Value::Null;
        }
        let total = journal.transfers.len();
        let limit = request["limit"]
            .as_u64()
            .unwrap_or(total as u64)
            .min(total as u64) as usize;
        let mut transfers: Vec<_> = journal.transfers.values().collect();
        let rank = |t: &Transfer| match (t.direction.as_str(), t.state.as_str()) {
            ("receive", "offered") => 0,
            (_, "complete" | "cancelled") => 2,
            _ => 1,
        };
        let compare = |a: &&Transfer, b: &&Transfer| {
            rank(a)
                .cmp(&rank(b))
                .then_with(|| b.started_at.cmp(&a.started_at))
                .then_with(|| b.id.cmp(&a.id))
        };
        if limit < total {
            transfers.select_nth_unstable_by(limit, compare);
            transfers.truncate(limit);
        }
        transfers.sort_unstable_by(compare);
        json!({"instance":self.instance,"revision":revision,"total":total,"transfers":self.transfer_views(transfers)})
    }

    fn background_snapshot(&self, request: &Value) -> Value {
        let journal = self.journal.lock().unwrap();
        let revision = self.journal_revision.load(Ordering::Relaxed);
        let mut result = json!({"instance":self.instance,"revision":revision,
            "events":self.events_since(request),"playback":self.playback_snapshot()});
        if self.config.platform == "android" {
            let mut transfers: Vec<_> = journal
                .transfers
                .values()
                .filter(|t| {
                    matches!(
                        t.state.as_str(),
                        "queued"
                            | "waiting"
                            | "offering"
                            | "offered"
                            | "accepted"
                            | "sending"
                            | "receiving"
                            | "finalizing"
                    )
                })
                .collect();
            if let Some(ids) = request["watchTransfers"].as_array() {
                transfers.extend(
                    ids.iter()
                        .filter_map(|id| journal.transfers.get(id.as_str()?))
                        .filter(|t| {
                            matches!(t.state.as_str(), "complete" | "cancelled" | "paused")
                        }),
                );
            }
            result["transfers"] = json!(transfers);
        } else if request["revision"].as_u64() != Some(revision) {
            let sources = PathBuf::from(&self.config.root).with_file_name("sources");
            let mut finished = BTreeMap::new();
            for t in journal.transfers.values() {
                if let Some(source) = t.source.as_ref().filter(|source| {
                    std::path::Path::new(source).parent() == Some(sources.as_path())
                }) {
                    *finished.entry(source).or_insert(true) &=
                        matches!(t.state.as_str(), "complete" | "cancelled");
                }
            }
            result["finishedSources"] = json!(finished
                .into_iter()
                .filter_map(|(source, done)| done.then_some(source))
                .collect::<Vec<_>>());
        }
        result
    }

    fn dashboard(&self, request: &Value) -> Value {
        let device = self.current_device();
        let invite = self.invite_for(&device);
        let journal = self.journal.lock().unwrap();
        let online = self.online.lock().unwrap();
        let mut view = json!({"protocol":1,"playback":self.playback_snapshot(),"capabilities":{"playback":1},"device":device,"invite":invite,"peers":journal.peers.values().map(|p|json!({"device":p.device,"confirmed":p.confirmed,"autoApproveScreen":p.auto_approve_screen,"network":journal.peer_networks.get(&p.device.id).cloned().unwrap_or_default(),"filesAccess":!journal.files_disabled.contains(&p.device.id),"online":online.get(&p.device.id).map(|t|now().saturating_sub(*t)<90).unwrap_or(false)})).collect::<Vec<_>>(),"nearby":self.nearby.lock().unwrap().values().collect::<Vec<_>>(),"pairings":journal.pairings.values().filter(|p|!p.committed&&p.expires>now()).map(|p|json!({"id":p.id,"device":p.device,"outbound":p.outbound,"approved":p.approved,"code":security::verification(&self.device.binding(),&p.device.binding())})).collect::<Vec<_>>(),"downloads":journal.downloads.as_ref().unwrap_or(&self.config.downloads),"usbPeers": self.temporary_routes.lock().unwrap().keys().cloned().collect::<Vec<_>>(),
            "autoTailscale":journal.auto_tailscale,"autoAccept":journal.auto_accept,"events":self.events_since(request)});
        if request.is_null() {
            view["transfers"] = json!(self.transfer_views(journal.transfers.values()));
        } else {
            view["instance"] = json!(self.instance);
        }
        view
    }
    pub fn current_device(&self) -> Device {
        let mut d = self.device.clone();
        d.address = self.address.lock().unwrap().clone();
        d.endpoints = self.local_endpoints();
        d
    }
    pub fn invite(&self) -> String {
        self.invite_for(&self.current_device())
    }
    fn invite_for(&self, device: &Device) -> String {
        let mut invite = serde_json::to_value(device).unwrap();
        invite["pairToken"] = json!(self.qr_token);
        format!(
            "lyra://pair/{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(&invite).unwrap())
        )
    }
    pub fn download_dir(&self) -> String {
        self.journal
            .lock()
            .unwrap()
            .downloads
            .clone()
            .unwrap_or_else(|| self.config.downloads.clone())
    }
    pub fn revoke(&self, id: &str, remote: bool) {
        self.revoke_playback(id);
        self.temporary_routes.lock().unwrap().remove(id);
        self.local_routes.lock().unwrap().remove(id);
        self.route_searches.lock().unwrap().remove(id);
        self.route_failures
            .lock()
            .unwrap()
            .retain(|(peer, _), _| peer != id);
        let mut j = self.journal.lock().unwrap();
        let existed = j.peers.remove(id).is_some();
        j.peer_sessions.remove(id);
        j.files_disabled.remove(id);

        j.pairings.retain(|_, p| p.device.id != id);
        for t in j
            .transfers
            .values_mut()
            .filter(|t| t.peer_id == id && !matches!(t.state.as_str(), "complete" | "cancelled"))
        {
            t.state = "cancelled".into();
            t.error = Some("Device unpaired".into());
        }
        drop(j);
        self.screen_relays
            .lock()
            .unwrap()
            .retain(|_, r| r.peer != id);
        if existed {
            self.event("unpaired", json!({"peerId":id,"remote":remote}));
        }
    }
    async fn deliver_notice(&self, notice: Notice) -> Result<()> {
        self.rpc(&notice.device, &notice.action, notice.body.clone())
            .await?;
        self.journal
            .lock()
            .unwrap()
            .notices
            .retain(|n| n.id != notice.id);
        if !self
            .journal
            .lock()
            .unwrap()
            .peers
            .contains_key(&notice.device.id)
        {
            self.journal
                .lock()
                .unwrap()
                .peer_networks
                .remove(&notice.device.id);
        }
        self.save()?;
        Ok(())
    }
    async fn notify(self: &Arc<Self>, device: Device, action: &str, body: Value) -> Result<()> {
        let notice = Notice {
            id: uuid::Uuid::new_v4().to_string(),
            device,
            action: action.into(),
            body,
        };
        self.journal.lock().unwrap().notices.push(notice.clone());
        self.save()?;
        let e = self.clone();
        tokio::spawn(async move {
            if let Err(error) = e.deliver_notice(notice).await {
                e.event(
                    "noticePending",
                    json!({"message":format!("Waiting for the other device: {error}")}),
                );
            }
        });
        Ok(())
    }
    pub fn verify(&self, s: &Signed, action: &str, paired: bool) -> Result<()> {
        s.verify(action)?;
        if s.recipient != self.device.id {
            bail!("Request is addressed to another device");
        }
        if paired {
            let id = digest(&s.key);
            if !self
                .journal
                .lock()
                .unwrap()
                .peers
                .get(&id)
                .map(|p| p.device.key == s.key && p.confirmed)
                .unwrap_or(false)
            {
                bail!("Pairing required");
            }
        }
        let mut r = self.replay.lock().unwrap();
        r.retain(|_, t| now().saturating_sub(*t) < 125);
        if r.len() > 10_000 {
            bail!("Too many requests");
        }
        if r.insert(format!("{}:{}", s.key, s.nonce), now()).is_some() {
            bail!("Replay rejected");
        }
        Ok(())
    }
    pub fn peer(&self, id: &str) -> Result<Device> {
        self.journal
            .lock()
            .unwrap()
            .peers
            .get(id)
            .map(|p| p.device.clone())
            .context("Unknown paired device")
    }
    pub async fn rpc(&self, d: &Device, action: &str, body: Value) -> Result<Value> {
        let (address, channel) = self.transfer_route(d, None).await?;
        if action == "offer" {
            if let Some(id) = body["id"].as_str() {
                self.record_transfer_channel(id, &d.id, "send", channel);
            }
        }
        self.rpc_at(d, &address, action, body).await
    }
    fn peer_client(&self, d: &Device) -> Result<reqwest::Client> {
        Ok({
            let mut cache = self.clients.lock().unwrap();
            if let Some(client) = cache.get(&d.fingerprint) {
                client.clone()
            } else {
                let client = security::client(&d.fingerprint)?;
                cache.insert(d.fingerprint.clone(), client.clone());
                client
            }
        })
    }
    async fn rpc_at(&self, d: &Device, address: &str, action: &str, body: Value) -> Result<Value> {
        let client = self.peer_client(d)?;
        let body = if action == "ping" {
            json!({"device":self.current_device()})
        } else {
            body
        };
        let signed = Signed::for_peer(&self.signing, &d.id, action, body);
        let response = client
            .post(format!("{address}/rpc"))
            .timeout(std::time::Duration::from_secs(if action == "complete" {
                3600
            } else if action == "ping" || action == "pairStatus" {
                2
            } else {
                10
            }))
            .json(&signed)
            .send()
            .await;
        let response = match response {
            Ok(response) => response,
            Err(error) => {
                self.forget_local_route(&d.id, address);
                return Err(error.into());
            }
        };
        let status = response.status();
        let body: Value = match response.json().await {
            Ok(body) => body,
            Err(error) => {
                self.forget_local_route(&d.id, address);
                return Err(error.into());
            }
        };
        if status.as_u16() == 503 && body["code"] == "busy" {
            return Err(recovery::Busy.into());
        }
        if !status.is_success() {
            bail!(
                "{}",
                body["error"].as_str().unwrap_or("Peer rejected request")
            );
        }
        self.confirm_local_route(d, address);
        self.online.lock().unwrap().insert(d.id.clone(), now());
        if action == "ping" {
            if let Ok(device) = serde_json::from_value::<Device>(body["device"].clone()) {
                self.learn_device(&device);
            }
        }
        Ok(body)
    }
    pub async fn finish_pair(&self, p: Pairing) -> Result<Value> {
        {
            let j = self.journal.lock().unwrap();
            let current = j.pairings.get(&p.id).context("Pairing was cancelled")?;
            if current.committed {
                return Ok(json!({"paired":true}));
            }
            if current.expires < now()
                && !j
                    .peers
                    .get(&p.device.id)
                    .map(|peer| !peer.confirmed)
                    .unwrap_or(false)
            {
                return Ok(json!({"expired":true}));
            }
        }
        let status = self
            .rpc(&p.device, "pairStatus", json!({"id":p.id}))
            .await?;
        if status["approved"] != true {
            return Ok(json!({"waiting":true}));
        }
        {
            let mut j = self.journal.lock().unwrap();
            if !j.pairings.contains_key(&p.id) {
                bail!("Pairing was cancelled");
            }
            j.peer_sessions.insert(p.device.id.clone(), p.id.clone());
            j.notices
                .retain(|n| n.device.id != p.device.id || n.action != "unpair");
            j.peers.insert(
                p.device.id.clone(),
                Peer {
                    auto_approve_screen: false,
                    device: p.device.clone(),
                    paired_at: now(),
                    confirmed: false,
                },
            );
        }
        self.save()?;
        self.rpc(&p.device, "pairCommit", json!({"id":p.id}))
            .await?;
        {
            let mut j = self.journal.lock().unwrap();
            if !j.pairings.contains_key(&p.id) {
                bail!("Pairing was cancelled");
            }
            if let Some(p) = j.pairings.get_mut(&p.id) {
                p.committed = true;
            }
            if let Some(peer) = j.peers.get_mut(&p.device.id) {
                peer.confirmed = true;
            }
        }
        self.save()?;
        self.event("paired", json!({"device":p.device}));
        Ok(json!({"paired":true}))
    }
    pub async fn command(self: &Arc<Self>, cmd: Value) -> Result<Value> {
        match cmd["action"].as_str().context("Missing command action")? {
            "setFileAccess" => self.set_file_access(&cmd),
            "listRemoteFiles" => self.list_remote_files(&cmd).await,
            "fetchRemoteFile" => self.fetch_remote_file(&cmd).await,
            "playbackStart" => self.playback_start(&cmd).await,
            "playbackAccept" | "playbackControl" | "playbackReport" => {
                self.playback_command(&cmd).await
            }
            "setTemporaryRoute" => {
                let id = cmd["peerId"].as_str().context("Missing peer")?;
                let peer = self.peer(id)?;
                if let Some(address) = cmd["address"].as_str() {
                    wire::validate_address(address)?;
                    if reqwest::Url::parse(address)?.host_str() != Some("127.0.0.1") {
                        bail!("Tunnel endpoint must be loopback")
                    }
                    let response = security::client(&peer.fingerprint)?
                        .get(format!("{address}/"))
                        .timeout(std::time::Duration::from_secs(3))
                        .send()
                        .await?;
                    drop(response);
                    self.temporary_routes
                        .lock()
                        .unwrap()
                        .insert(id.into(), address.into());
                } else {
                    self.temporary_routes.lock().unwrap().remove(id);
                }
                self.local_routes.lock().unwrap().remove(id);
                self.network_changed.notify_waiters();
                Ok(json!({"ok":true}))
            }
            "tunnelPeerRoute" => {
                let peer = self.peer(cmd["peerId"].as_str().context("Missing peer")?)?;
                self.rpc(&peer, "routeTunnel", json!({"address":cmd["address"]}))
                    .await
            }
            "peerCapabilities" => {
                let peer = self.peer(cmd["peerId"].as_str().context("Missing peer")?)?;
                self.rpc(&peer, "ping", json!({})).await
            }
            "screenReceive" => self.prepare_screen(
                cmd["peerId"].as_str().context("Missing peer")?,
                cmd["sessionId"].as_str().context("Missing session")?,
            ),
            "screenClose" => {
                self.close_screen(cmd["sessionId"].as_str().context("Missing session")?);
                Ok(json!({"ok":true}))
            }
            "snapshot" => Ok(self.snapshot()),
            "dashboard" => Ok(self.dashboard(&cmd)),
            "transferHistory" => Ok(self.transfer_history(&cmd)),
            "backgroundSnapshot" => {
                let changed = self.transfer_changed.notified();
                let mut stop = self.shutdown.subscribe();
                let ms = cmd["waitMs"].as_u64().unwrap_or(0).min(20000);
                if ms != 0
                    && cmd["instance"] == self.instance
                    && cmd["revision"] == self.journal_revision.load(Ordering::Relaxed)
                    && cmd["afterEvent"] == self.sequence.load(Ordering::Relaxed)
                {
                    tokio::select! {
                        _=changed=>{},
                        _=stop.changed()=>bail!("Background availability was stopped"),
                        _=tokio::time::sleep(std::time::Duration::from_millis(ms))=>{},
                    }
                }
                Ok(self.background_snapshot(&cmd))
            }
            "playbackSnapshot" => Ok(json!(self.playback_snapshot())),
            "transferDetails" => {
                let journal = self.journal.lock().unwrap();
                Ok(json!(journal
                    .transfers
                    .get(cmd["id"].as_str().unwrap_or(""))))
            }
            "checkPeerConnection" => {
                let device = self.peer(cmd["peerId"].as_str().context("Missing peer")?)?;
                self.rpc(&device, "ping", json!({})).await?;
                Ok(json!({"ok":true,"address":self.route(&device).await?}))
            }
            "setScreenApproval" => {
                let id = cmd["peerId"].as_str().context("Missing peer")?;
                let enabled = cmd["enabled"]
                    .as_bool()
                    .context("Missing approval setting")?;
                {
                    let mut j = self.journal.lock().unwrap();
                    let peer = j.peers.get_mut(id).context("Unknown paired device")?;
                    if !peer.confirmed {
                        bail!("Confirm this device first");
                    }
                    peer.auto_approve_screen = enabled;
                }
                self.save()?;
                Ok(json!({"ok":true}))
            }
            "setPeerNetwork" => {
                let id = cmd["peerId"].as_str().context("Missing device")?;
                self.peer(id)?;
                let allow = cmd["allowTailscale"]
                    .as_bool()
                    .context("Missing network policy")?;
                let addresses: Vec<String> = serde_json::from_value(cmd["endpoints"].clone())?;
                if addresses.len() > 16 {
                    bail!("Too many endpoints");
                }
                for address in &addresses {
                    wire::validate_address(address)?;
                }
                self.journal.lock().unwrap().peer_networks.insert(
                    id.into(),
                    PeerNetwork {
                        allow_tailscale: allow,
                        endpoints: addresses,
                    },
                );
                self.online.lock().unwrap().remove(id);
                self.local_routes.lock().unwrap().remove(id);
                self.network_changed.notify_waiters();
                self.screen_relays
                    .lock()
                    .unwrap()
                    .retain(|_, r| r.peer != id);
                self.save()?;
                Ok(json!({"ok":true}))
            }
            "resolveScreenTarget" => {
                let id = cmd["peerId"].as_str().context("Missing peer")?;
                let peer = self.peer(id)?;
                if cmd["target"]["fingerprint"] != peer.fingerprint {
                    bail!("Screen certificate mismatch");
                }
                let url = reqwest::Url::parse(
                    cmd["target"]["url"]
                        .as_str()
                        .context("Missing screen URL")?,
                )?;
                let token = url
                    .path()
                    .strip_prefix("/screen-upload/")
                    .context("Invalid screen upload")?;
                if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
                    bail!("Invalid screen token");
                }
                let address = match cmd["target"]["connection"].as_str() {
                    Some("usb") => self.temporary_routes.lock().unwrap().get(id).cloned()
                        .context("USB is not connected to this paired device. Connect the cable in Lyra on the computer first.")?,
                    Some("network") => self.network_route(&peer).await?,
                    None => self.route(&peer).await?,
                    _ => bail!("Invalid screen connection"),
                };
                Ok(json!({"url":format!("{address}/screen-upload/{token}")}))
            }
            "setPeerAddress" => {
                let id = cmd["peerId"].as_str().context("Missing device")?;
                let address = cmd["address"].as_str().context("Missing address")?;
                wire::validate_address(address)?;
                {
                    let mut j = self.journal.lock().unwrap();
                    let known =
                        j.peers.contains_key(id) || j.pairings.values().any(|p| p.device.id == id);
                    if !known {
                        bail!("Unknown device");
                    }
                    if let Some(p) = j.peers.get_mut(id) {
                        p.device.address = address.into();
                    }
                    for p in j.pairings.values_mut().filter(|p| p.device.id == id) {
                        p.device.address = address.into();
                    }
                }
                // Publish the new endpoint before waking route selection.
                self.local_routes.lock().unwrap().remove(id);
                self.network_changed.notify_waiters();
                self.save()?;
                Ok(json!({"ok":true}))
            }
            "setAddress" => {
                let host = cmd["host"].as_str().context("Missing local address")?;
                let old = reqwest::Url::parse(&self.address.lock().unwrap())?;
                let address = format!("https://{}:{}", host, old.port().context("Missing port")?);
                wire::validate_address(&address)?;
                *self.address.lock().unwrap() = address;
                *self.endpoint_cache.lock().unwrap() = None;
                self.local_routes.lock().unwrap().clear();
                self.route_failures.lock().unwrap().clear();
                self.network_changed.notify_waiters();
                Ok(json!({"ok":true}))
            }
            "finalizeReceive" => {
                let id = cmd["id"].as_str().context("Missing transfer")?;
                {
                    let mut j = self.journal.lock().unwrap();
                    let t = j.transfers.get_mut(id).context("Unknown transfer")?;
                    if t.state != "finalizing" {
                        bail!("Transfer not awaiting destination save");
                    }
                    if let Some(error) = cmd["error"].as_str() {
                        t.state = "saveFailed".into();
                        t.error = Some(error.into());
                    } else {
                        t.destination = Some(
                            cmd["destination"]
                                .as_str()
                                .context("Missing destination")?
                                .into(),
                        );
                        t.state = "complete".into();
                        t.bytes_per_second = self.finish_transfer_rate(id, t.size);
                    }
                }
                self.save()?;
                if !cmd["error"].is_string() {
                    self.release_receive(id);
                }
                self.event(
                    if cmd["error"].is_string() {
                        "transferError"
                    } else {
                        "transferComplete"
                    },
                    json!({"id":id,"direction":"receive","error":cmd["error"]}),
                );
                Ok(json!({"ok":true}))
            }
            "invite" => Ok(json!({"invite":self.invite()})),
            "pair" => {
                let mut pair_token = Value::Null;
                let d: Device = if let Some(s) = cmd["invite"].as_str() {
                    let value: Value = serde_json::from_slice(
                        &URL_SAFE_NO_PAD.decode(
                            s.trim()
                                .strip_prefix("lyra://pair/")
                                .context("Invalid pairing link")?,
                        )?,
                    )?;
                    pair_token = value["pairToken"].clone();
                    serde_json::from_value(value)?
                } else {
                    serde_json::from_value(cmd["device"].clone())?
                };
                if d.id != digest(&d.key) || d.fingerprint.len() != 64 || d.id == self.device.id {
                    bail!("Invalid device identity");
                }
                wire::validate_address(&d.address)?;
                let p = Pairing {
                    id: uuid::Uuid::new_v4().to_string(),
                    device: d.clone(),
                    expires: now() + 300,
                    approved: !pair_token.is_null(),
                    outbound: true,
                    committed: false,
                };
                self.rpc(
                    &d,
                    "pairRequest",
                    json!({"id":p.id,"device":self.current_device(),"pairToken":pair_token}),
                )
                .await?;
                self.journal
                    .lock()
                    .unwrap()
                    .pairings
                    .insert(p.id.clone(), p.clone());
                self.save()?;
                if !pair_token.is_null() {
                    self.finish_pair(p.clone()).await?;
                }
                Ok(
                    json!({"id":p.id,"code":security::verification(&self.device.binding(),&d.binding())}),
                )
            }
            "approvePair" => {
                let id = cmd["id"].as_str().context("Missing pairing ID")?;
                {
                    let mut j = self.journal.lock().unwrap();
                    let p = j.pairings.get_mut(id).context("Pairing expired")?;
                    if p.outbound || p.expires < now() {
                        bail!("Invalid pairing state");
                    }
                    p.approved = true;
                }
                self.save()?;
                let peer = self
                    .journal
                    .lock()
                    .unwrap()
                    .pairings
                    .get(id)
                    .map(|p| p.device.clone());
                if let Some(peer) = peer {
                    self.notify(peer, "pairApproved", json!({"id":id})).await?;
                }
                Ok(json!({"ok":true}))
            }
            "rejectPair" => {
                let id = cmd["id"].as_str().context("Missing pairing")?;
                let p = self.journal.lock().unwrap().pairings.remove(id);
                self.save()?;
                if let Some(p) = p {
                    self.notify(p.device, "pairReject", json!({"id":id}))
                        .await?;
                }
                Ok(json!({"ok":true}))
            }
            "unpair" => {
                let id = cmd["peerId"].as_str().context("Missing device")?;
                let Ok(device) = self.peer(id) else {
                    return Ok(json!({"ok":true}));
                };
                let session = self.journal.lock().unwrap().peer_sessions.get(id).cloned();
                self.revoke(id, false);
                self.save()?;
                self.notify(device, "unpair", json!({"sessionId":session}))
                    .await?;
                Ok(json!({"ok":true}))
            }
            "setDownloads" => {
                let dir = cmd["path"].as_str().context("Missing folder")?;
                if self.journal.lock().unwrap().transfers.values().any(|t| {
                    t.direction == "receive"
                        && !matches!(t.state.as_str(), "complete" | "cancelled")
                }) {
                    bail!("Finish or cancel incoming transfers before changing the folder");
                }
                let path = std::path::Path::new(dir);
                if !path.is_absolute() {
                    bail!("Choose an absolute folder");
                }
                fs::create_dir_all(path)?;
                let probe = path.join(format!(".lyra-write-{}", uuid::Uuid::new_v4()));
                fs::write(&probe, [])?;
                fs::remove_file(probe)?;
                self.journal.lock().unwrap().downloads = Some(dir.into());
                self.save()?;
                Ok(json!({"ok":true}))
            }
            "setAutoTailscale" => {
                let enabled = cmd["enabled"]
                    .as_bool()
                    .context("Missing connection setting")?;
                self.journal.lock().unwrap().auto_tailscale = enabled;
                self.save()?;
                Ok(json!({"ok":true}))
            }
            "setAutoAccept" => {
                self.journal.lock().unwrap().auto_accept = cmd["enabled"] == true;
                self.save()?;
                Ok(json!({"ok":true}))
            }
            "send" => {
                let peer = self.peer(cmd["peerId"].as_str().context("Missing device")?)?;
                let path = cmd["path"]
                    .as_str()
                    .context("Missing native file")?
                    .to_string();
                let name = cmd["name"].as_str().map(str::to_string);
                let kind = cmd["kind"].as_str().unwrap_or("file").to_string();
                if !matches!(kind.as_str(), "file" | "text" | "media" | "folder" | "app") {
                    bail!("Unknown content type");
                }
                // Own SAF descriptors before returning to Java; its original
                // descriptor may be closed as soon as this command completes.
                let source = transfer::open_source(std::path::Path::new(&path))?;
                let id = cmd["id"]
                    .as_str()
                    .map(str::to_string)
                    .unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
                uuid::Uuid::parse_str(&id)?;
                {
                    let mut active = self.active_sends.lock().unwrap();
                    if active.len() >= 256 {
                        bail!("Send queue full. Wait for a transfer to finish.")
                    }
                    if active.contains(&id) {
                        bail!("Transfer already active")
                    }
                    let mut j = self.journal.lock().unwrap();
                    if !j
                        .peers
                        .get(&peer.id)
                        .is_some_and(|p| p.confirmed && p.device.binding() == peer.binding())
                    {
                        bail!("Pairing required")
                    }
                    if let Some(t) = j.transfers.get_mut(&id) {
                        if t.direction != "send" || t.peer_id != peer.id || t.state != "paused" {
                            bail!("Only a paused outgoing transfer can resume")
                        }
                        t.state = "queued".into();
                        t.error = None;
                    } else {
                        let filename = storage::safe_name(&name.clone().unwrap_or_else(|| {
                            std::path::Path::new(&path)
                                .file_name()
                                .unwrap_or_default()
                                .to_string_lossy()
                                .into()
                        }))?;
                        j.transfers.insert(
                            id.clone(),
                            Transfer {
                                kind: kind.clone(),
                                id: id.clone(),
                                peer_id: peer.id.clone(),
                                name: filename,
                                size: source.metadata()?.len(),
                                hash: String::new(),
                                offset: 0,
                                state: "queued".into(),
                                direction: "send".into(),
                                source: Some(path.clone()),
                                destination: None,
                                error: None,
                                started_at: now(),
                                bytes_per_second: 0.,
                                metrics: Default::default(),
                                channel: None,
                            },
                        );
                    }
                    active.insert(id.clone());
                }
                self.progress.lock().unwrap().remove(&id);
                self.transfer_rates.lock().unwrap().remove(&id);
                let e = self.clone();
                let transfer_id = id.clone();
                tokio::spawn(async move {
                    if let Err(error) = e
                        .send_source(peer, path, name, transfer_id.clone(), source, kind)
                        .await
                    {
                        e.transfer_error(&transfer_id, &transfer::user_error(&error));
                    }
                    e.progress.lock().unwrap().remove(&transfer_id);
                    e.transfer_rates.lock().unwrap().remove(&transfer_id);
                    e.active_sends.lock().unwrap().remove(&transfer_id);
                });
                Ok(json!({"id":id}))
            }
            "retryNow" => {
                self.route_failures.lock().unwrap().clear();
                self.network_changed.notify_waiters();
                Ok(json!({"ok":true}))
            }
            "resume" => {
                let t = self
                    .journal
                    .lock()
                    .unwrap()
                    .transfers
                    .get(cmd["id"].as_str().unwrap_or(""))
                    .cloned()
                    .context("Unknown transfer")?;
                if t.direction != "send" || t.state != "paused" {
                    bail!("Only a paused outgoing transfer can resume")
                }
                if self.config.platform == "android"
                    && t.source
                        .as_deref()
                        .is_some_and(|p| p.starts_with("/proc/self/fd/"))
                {
                    bail!("Select the source again to restore file access")
                }
                Box::pin(self.command(json!({"action":"send","id":t.id,"path":t.source,"name":t.name,"kind":t.kind,"peerId":t.peer_id}))).await
            }
            "acceptTransfer" => {
                let id = cmd["id"].as_str().context("Missing transfer")?;
                let mut j = self.journal.lock().unwrap();
                let t = j.transfers.get_mut(id).context("Unknown transfer")?;
                if t.state == "offered" {
                    t.state = "accepted".into();
                }
                drop(j);
                self.save()?;
                Ok(json!({"ok":true}))
            }
            "cancel" => {
                let id = cmd["id"].as_str().context("Missing transfer")?;
                let peer_id = {
                    let mut j = self.journal.lock().unwrap();
                    let t = j.transfers.get_mut(id).context("Unknown transfer")?;
                    if t.state == "complete" {
                        bail!("Transfer already completed");
                    }
                    t.state = "cancelled".into();
                    t.peer_id.clone()
                };
                self.save()?;
                self.release_receive(id);
                if let Ok(peer) = self.peer(&peer_id) {
                    self.notify(peer, "cancelTransfer", json!({"id":id}))
                        .await?;
                }
                Ok(json!({"ok":true}))
            }
            "signal" => {
                let d = self.peer(cmd["peerId"].as_str().context("Missing device")?)?;
                if matches!(cmd["message"]["type"].as_str(), Some("stop" | "reject")) {
                    self.notify(d, "signal", cmd["message"].clone()).await?;
                    Ok(json!({"ok":true}))
                } else {
                    self.rpc(&d, "signal", cmd["message"].clone()).await
                }
            }
            _ => bail!("Unknown command"),
        }
    }
    pub fn transfer_error(&self, id: &str, error: &str) {
        if let Some(t) = self.journal.lock().unwrap().transfers.get_mut(id) {
            if !matches!(t.state.as_str(), "cancelled" | "complete") {
                t.state = "paused".into();
                t.error = Some(error.into());
            }
        }
        let _ = self.save();
        self.event("transferError", json!({"id":id,"error":error}));
    }
}
