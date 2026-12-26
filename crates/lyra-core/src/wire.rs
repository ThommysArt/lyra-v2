use crate::{
    model::*,
    security::{self, digest, now, Signed},
    Engine, CHUNK,
};
use anyhow::{bail, Context, Result};
use axum::{
    body::Body,
    extract::{ConnectInfo, DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode},
    routing::{get, post, put},
    Json, Router,
};
use serde_json::{json, Value};
use std::{
    net::{IpAddr, SocketAddr, TcpListener},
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
        IpAddr::V4(a) => {
            a.is_private() || a.is_loopback() || a.is_link_local() || crate::routing::overlay_ip(ip)
        }
        IpAddr::V6(a) => a.is_loopback() || a.is_unique_local() || a.is_unicast_link_local(),
    };
    if !local {
        bail!("Only local or Tailscale IPv4 endpoints are supported");
    }
    Ok(())
}
fn reply(r: Result<Value>) -> (StatusCode, Json<Value>) {
    match r {
        Ok(v) => (StatusCode::OK, Json(v)),
        Err(e) if e.is::<crate::recovery::Busy>() => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({"code":"busy","error":e.to_string()})),
        ),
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
        .route(
            "/files/read",
            post(crate::files::read).layer(DefaultBodyLimit::max(256 * 1024)),
        )
        .route("/media/{token}", get(crate::playback::resource))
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
            .serve(app.into_make_service_with_connect_info::<SocketAddr>())
            .await
        {
            e.event("fatal", json!({"error":error.to_string()}));
        }
    });
    Ok(())
}
async fn rpc(
    State(e): State<Arc<Engine>>,
    ConnectInfo(source): ConnectInfo<SocketAddr>,
    Json(s): Json<Signed>,
) -> (StatusCode, Json<Value>) {
    reply(
        async {
            e.check_source(&digest(&s.key), source.ip())?;
            dispatch(&e, s, source.ip()).await
        }
        .await,
    )
}
async fn dispatch(e: &Arc<Engine>, s: Signed, source: IpAddr) -> Result<Value> {
    let unpaired = matches!(
        s.action.as_str(),
        "pairRequest" | "pairStatus" | "pairCommit" | "pairReject" | "pairApproved" | "unpair"
    );
    e.verify(&s, &s.action, !unpaired)?;
    if serde_json::to_vec(&s)?.len() > 256 * 1024 {
        bail!("Control message too large");
    }
    let id = digest(&s.key);
    match s.action.as_str() {
        "routeTunnel" => {
            let peer = e.peer(&id)?;
            if let Some(address) = s.body["address"].as_str() {
                validate_address(address)?;
                let url = reqwest::Url::parse(address)?;
                if url.host_str() != Some("127.0.0.1") {
                    bail!("Tunnel endpoint must be loopback");
                }
                let response = security::client(&peer.fingerprint)?
                    .get(format!("{address}/"))
                    .timeout(std::time::Duration::from_secs(3))
                    .send()
                    .await?;
                drop(response);
                e.temporary_routes
                    .lock()
                    .unwrap()
                    .insert(id.clone(), address.into());
            } else {
                e.temporary_routes.lock().unwrap().remove(&id);
            }
            e.local_routes.lock().unwrap().remove(&id);
            e.network_changed.notify_waiters();
            Ok(json!({"ok":true}))
        }
        "playbackOffer" => {
            let result = e.playback_offer(&id, s.body).await;
            e.transfer_changed.notify_waiters();
            result
        }
        "playbackControl" => e.playback_remote_control(&id, &s.body),
        "playbackState" => e.playback_state(&id, &s.body),
        "pairRequest" => {
            if !s.body["pairToken"].is_null()
                && s.body["pairToken"].as_str() != Some(e.qr_token.as_str())
            {
                bail!("This pairing QR expired. Scan the current code.");
            }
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
                            approved: s.body["pairToken"].as_str() == Some(e.qr_token.as_str()),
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
                j.peer_sessions.insert(id.clone(), pair_id.into());
                j.notices
                    .retain(|n| n.device.id != id || n.action != "unpair");
                j.peers.insert(
                    id.clone(),
                    Peer {
                        auto_approve_screen: false,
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
        "pairApproved" => {
            let pair = s.body["id"].as_str().context("Missing pairing")?;
            let p = e.journal.lock().unwrap().pairings.get(pair).cloned();
            if let Some(p) = p {
                if p.device.key != s.key || !p.outbound {
                    bail!("Pairing owner mismatch");
                }
                e.finish_pair(p).await?;
            }
            Ok(json!({"ok":true}))
        }
        "pairReject" => {
            let pair = s.body["id"].as_str().context("Missing pairing ID")?;
            let mut j = e.journal.lock().unwrap();
            if let Some(p) = j.pairings.get(pair) {
                if p.device.key != s.key {
                    bail!("Pairing owner mismatch");
                }
            }
            let removed = j.pairings.remove(pair).is_some();
            drop(j);
            e.save()?;
            if removed {
                e.event("pairRejected", json!({"peerId":id}));
            }
            Ok(json!({"ok":true}))
        }
        "unpair" => {
            let current = e.journal.lock().unwrap().peer_sessions.get(&id).cloned();
            if current.as_deref() != s.body["sessionId"].as_str() {
                return Ok(json!({"ok":true,"stale":true}));
            }
            e.revoke(&id, true);
            e.save()?;
            Ok(json!({"ok":true}))
        }
        "cancelTransfer" => {
            let transfer = s.body["id"].as_str().context("Missing transfer")?;
            let mut j = e.journal.lock().unwrap();
            if let Some(t) = j.transfers.get_mut(transfer) {
                if t.peer_id != id {
                    bail!("Transfer owner mismatch");
                }
                if t.state != "complete" {
                    t.state = "cancelled".into();
                }
            }
            drop(j);
            e.save()?;
            e.release_receive(transfer);
            e.event("transferCancelled", json!({"id":transfer}));
            Ok(json!({"ok":true}))
        }
        "ping" => {
            if let Some(device) = serde_json::from_value::<Device>(s.body["device"].clone())
                .ok()
                .filter(|device| device.id == id && device.key == s.key)
            {
                e.learn_device(&device);
            }
            e.online.lock().unwrap().insert(id, now());
            Ok(
                json!({"protocol":1,"capabilities":{"playback":1,"nativeFeedback":1},"device":e.current_device()}),
            )
        }
        "filesList" => e.shared_files(&id, source, &s.body).await,
        "offer" => {
            e.receive_offer(&id, s.body, e.source_channel(&id, source))
                .await
        }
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
                value["pipeline"] = json!(4);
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
    ConnectInfo(source): ConnectInfo<SocketAddr>,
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
            e.check_source(&peer, source.ip())?;
            {
                let journal = e.journal.lock().unwrap();
                let transfer = journal.transfers.get(&id).context("Unknown transfer")?;
                if !matches!(transfer.state.as_str(), "accepted" | "receiving") {
                    bail!("Transfer not accepted")
                }
                if transfer.peer_id != peer || transfer.direction != "receive" {
                    bail!("Transfer owner mismatch");
                }
            }
            if s.body["id"] != id || s.body["offset"] != offset {
                bail!("Chunk authentication mismatch")
            }
            let _slot = e
                .incoming_chunks
                .try_acquire()
                .map_err(|_| crate::recovery::Busy)?;
            e.transfer_started
                .lock()
                .unwrap()
                .entry(id.clone())
                .or_insert((offset, std::time::Instant::now()));
            use futures_util::StreamExt;
            let read_started = std::time::Instant::now();
            let mut stream = body.into_data_stream();
            let length = headers
                .get(axum::http::header::CONTENT_LENGTH)
                .and_then(|h| h.to_str().ok())
                .and_then(|s| s.parse::<usize>().ok());
            if length.is_some_and(|n| n > CHUNK) {
                bail!("Chunk too large");
            }
            let mut body = Vec::with_capacity(length.unwrap_or(64 * 1024));
            let mut last_sample = None;
            while let Some(bytes) =
                tokio::time::timeout(std::time::Duration::from_secs(30), stream.next())
                    .await
                    .map_err(|_| crate::recovery::Busy)?
            {
                let bytes = bytes?;
                if body.len() + bytes.len() > CHUNK {
                    bail!("Chunk too large");
                }
                body.extend_from_slice(&bytes);
                let now = tokio::time::Instant::now();
                if last_sample.is_none_or(|last| now - last >= std::time::Duration::from_millis(40))
                {
                    last_sample = Some(now);
                    e.receive_activity.lock().unwrap().insert(id.clone(), now);
                    e.track_progress(&id, offset, body.len() as u64);
                }
            }
            e.track_progress(&id, offset, body.len() as u64);

            let read_ms = read_started.elapsed().as_secs_f64() * 1000.0;
            let hash_started = std::time::Instant::now();
            let hash = digest(&body);
            let hash_ms = hash_started.elapsed().as_secs_f64() * 1000.0;
            if s.body["id"] != id || s.body["offset"] != offset || s.body["hash"] != hash {
                bail!("Chunk authentication mismatch");
            }
            e.record_transfer_channel(&id, &peer, "receive", e.source_channel(&peer, source.ip()));
            let mut result = e
                .receive_owned_chunk(&peer, &id, offset, body.into())
                .await?;
            result["rxReadMs"] = json!(read_ms);
            result["rxHashMs"] = json!(hash_ms);
            Ok(result)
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
                    endpoints: vec![],
                };
                if d.id != digest(&d.key) || d.fingerprint.len() != 64 {
                    continue;
                }
                let mut d = d;
                d.endpoints = addresses
                    .iter()
                    .map(|ip| format!("https://{ip}:{}", info.get_port()))
                    .filter(|a| validate_address(a).is_ok())
                    .take(16)
                    .collect();
                let port = info.get_port();
                let engine = e.clone();
                runtime.spawn(async move {
                    // A device may advertise Docker, VPN and Wi-Fi addresses. Only
                    // remember an endpoint after it proves possession of its TLS key.
                    let Ok(client) = security::client(&d.fingerprint) else {
                        return;
                    };
                    let mut probes = tokio::task::JoinSet::new();
                    for ip in addresses
                        .into_iter()
                        .filter(|ip| !crate::routing::overlay_ip(IpAddr::V4(*ip)))
                        .take(16)
                    {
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
                                let mut notices_changed = false;
                                for n in &mut j.notices {
                                    if n.device.id == d.id
                                        && n.device.key == d.key
                                        && n.device.fingerprint == d.fingerprint
                                        && n.device.address != d.address
                                    {
                                        n.device.address = d.address.clone();
                                        notices_changed = true;
                                    }
                                }
                                if let Some(p) = j.peers.get_mut(&d.id) {
                                    if p.device.key == d.key
                                        && p.device.fingerprint == d.fingerprint
                                        && p.device.address != d.address
                                    {
                                        p.device.address = d.address.clone();
                                        true
                                    } else {
                                        false
                                    }
                                } else {
                                    notices_changed
                                }
                            };
                            if changed {
                                engine.network_changed.notify_waiters();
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

// Only bearer-scoped playback reads are exposed without TLS, and only on loopback.
pub async fn serve_local_media(e: Arc<Engine>, listener: TcpListener) -> Result<()> {
    let router = Router::new()
        .route("/playback-media/{token}", get(crate::playback::local_media))
        .with_state(e.clone());
    let listener = tokio::net::TcpListener::from_std(listener)?;
    tokio::spawn(async move {
        let mut stop = e.shutdown.subscribe();
        let _ = axum::serve(listener, router)
            .with_graceful_shutdown(async move {
                let _ = stop.changed().await;
            })
            .await;
    });
    Ok(())
}
