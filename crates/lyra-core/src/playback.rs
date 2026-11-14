//! Paired, versioned original-media playback. Sessions and read capabilities are ephemeral.
use crate::{security::now, Engine};
use anyhow::{bail, Context, Result};
use axum::{
    body::Body,
    extract::{ConnectInfo, Path, State},
    http::{header, HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{collections::BTreeMap, sync::Arc};
use tokio::io::{AsyncReadExt, AsyncSeekExt};

#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub id: String,
    pub peer_id: String,
    pub direction: String,
    pub title: String,
    pub status: String,
    pub source: Value,
    pub position: f64,
    pub duration: f64,
    pub volume: f64,
    pub revision: u64,
    pub command: String,
    pub play_when_ready: bool,
    pub seek_revision: u64,
    pub seek_position: f64,
    #[serde(skip)]
    pub control_seqs: BTreeMap<String, u64>,
    pub updated: u64,
    pub error: String,
    pub token: String,
    pub client_seq: u64,
}
#[derive(Default)]
pub struct Playback {
    pub sessions: BTreeMap<String, Session>,
    pub resources: BTreeMap<String, Resource>,
}
#[derive(Clone)]
pub struct Resource {
    pub peer: String,
    pub session: String,
    pub path: String,
    pub mime: String,
}
impl Engine {
    pub fn playback_snapshot(&self) -> Vec<Value> {
        {
            let mut playback = self.playback.lock().unwrap();
            prune(&mut playback);
        }
        self.playback
            .lock()
            .unwrap()
            .sessions
            .values()
            .map(|s| {
                let mut v = serde_json::to_value(s).unwrap();
                v.as_object_mut().unwrap().remove("token");
                v.as_object_mut().unwrap().remove("source");
                if s.direction == "receive" && !matches!(s.status.as_str(), "incoming" | "stopped")
                {
                    v["url"] = if s.source["kind"] == "remote-media" {
                        s.source["url"].clone()
                    } else {
                        json!(format!(
                            "{}/playback-media/{}",
                            self.local_media_address, s.token
                        ))
                    };
                    v["mime"] = s.source["mime"].clone();
                }
                v
            })
            .collect()
    }
    pub fn revoke_playback(&self, peer: &str) {
        let mut p = self.playback.lock().unwrap();
        p.resources.retain(|_, r| r.peer != peer);
        p.sessions.retain(|_, s| s.peer_id != peer);
    }
    pub async fn playback_start(&self, cmd: &Value) -> Result<Value> {
        let peer = self.peer(cmd["peerId"].as_str().context("Missing peer")?)?;
        let caps = self.rpc(&peer, "ping", json!({})).await?;
        if caps["capabilities"]["playback"] != 1 {
            bail!("Update the receiving device to support playback");
        }
        {
            let mut p = self.playback.lock().unwrap();
            prune(&mut p);
        }
        let id = uuid::Uuid::new_v4().to_string();
        let source = &cmd["source"];
        let title = cmd["title"]
            .as_str()
            .unwrap_or("Media")
            .chars()
            .take(200)
            .collect::<String>();
        let source = match source["kind"].as_str() {
            Some("peer-media") => {
                let path = source["path"].as_str().context("Missing selected source")?;
                let metadata = std::fs::metadata(path)?;
                if !metadata.is_file() {
                    bail!("Select a media file");
                }
                let token = format!(
                    "{}{}",
                    uuid::Uuid::new_v4().simple(),
                    uuid::Uuid::new_v4().simple()
                );
                let mime = media_mime(source["mime"].as_str(), &title)?;
                self.playback.lock().unwrap().resources.insert(
                    token.clone(),
                    Resource {
                        peer: peer.id.clone(),
                        session: id.clone(),
                        path: path.into(),
                        mime: mime.clone(),
                    },
                );
                json!({"kind":"peer-media","resourceId":token,"mime":mime})
            }
            Some("remote-media") => {
                validate_remote(source["url"].as_str().context("Missing media URL")?).await?;
                json!({"kind":"remote-media","url":source["url"],"mime":media_mime(source["mime"].as_str(),source["url"].as_str().unwrap_or(""))?})
            }
            _ => bail!("Unsupported playback source"),
        };
        let session = Session {
            id: id.clone(),
            peer_id: peer.id.clone(),
            direction: "send".into(),
            title: title.clone(),
            status: "offered".into(),
            source: source.clone(),
            position: finite(cmd["position"].as_f64().unwrap_or(0.0), 0.0, 864000.0)?,
            duration: 0.0,
            volume: 1.0,
            revision: 0,
            command: "load".into(),
            play_when_ready: true,
            seek_revision: 0,
            seek_position: 0.0,
            control_seqs: BTreeMap::new(),
            updated: now(),
            error: String::new(),
            token: String::new(),
            client_seq: 0,
        };
        {
            let mut p = self.playback.lock().unwrap();
            p.sessions.retain(|_, s| s.status != "stopped");
            if p.sessions.len() >= 8 {
                p.resources.retain(|_, r| r.session != id);
                bail!("Stop an existing playback session first");
            }
            p.sessions.insert(id.clone(), session.clone());
        }
        let result=self.rpc(&peer,"playbackOffer",json!({"version":1,"sessionId":id,"title":title,"source":source,"position":session.position})).await;
        if let Err(e) = result {
            let mut p = self.playback.lock().unwrap();
            p.sessions.remove(&id);
            p.resources.retain(|_, r| r.session != id);
            return Err(e);
        }
        Ok(json!({"id":id}))
    }
    pub async fn playback_offer(&self, peer: &str, body: Value) -> Result<Value> {
        if body["version"] != 1 {
            bail!("Unsupported playback protocol");
        }
        let id = body["sessionId"].as_str().context("Missing session")?;
        uuid::Uuid::parse_str(id)?;
        let source = body["source"].clone();
        match source["kind"].as_str() {
            Some("remote-media") => {
                validate_remote(source["url"].as_str().context("Missing URL")?).await?
            }
            Some("peer-media") => {
                let token = source["resourceId"].as_str().context("Missing resource")?;
                if token.len() != 64 || !token.bytes().all(|b| b.is_ascii_hexdigit()) {
                    bail!("Invalid media capability");
                }
            }
            _ => bail!("Unknown media source"),
        }
        media_mime(source["mime"].as_str(), "")?;
        let mut p = self.playback.lock().unwrap();
        prune(&mut p);
        p.sessions.retain(|_, s| s.status != "stopped");
        if p.sessions.len() >= 8 || p.sessions.contains_key(id) {
            bail!("Playback session limit reached");
        }
        p.sessions.insert(
            id.into(),
            Session {
                id: id.into(),
                peer_id: peer.into(),
                direction: "receive".into(),
                title: body["title"]
                    .as_str()
                    .unwrap_or("Media")
                    .chars()
                    .take(200)
                    .collect(),
                status: "incoming".into(),
                source,
                position: finite(body["position"].as_f64().unwrap_or(0.0), 0.0, 864000.0)?,
                duration: 0.0,
                volume: 1.0,
                revision: 0,
                command: "load".into(),
                play_when_ready: true,
                seek_revision: 0,
                seek_position: 0.0,
                control_seqs: BTreeMap::new(),
                updated: now(),
                error: String::new(),
                token: format!(
                    "{}{}",
                    uuid::Uuid::new_v4().simple(),
                    uuid::Uuid::new_v4().simple()
                ),
                client_seq: 0,
            },
        );
        Ok(json!({"ok":true}))
    }
    pub async fn playback_command(&self, cmd: &Value) -> Result<Value> {
        let id = cmd["id"].as_str().context("Missing playback session")?;
        let s = self
            .playback
            .lock()
            .unwrap()
            .sessions
            .get(id)
            .cloned()
            .context("Playback session ended")?;
        self.peer(&s.peer_id)?;
        match cmd["action"].as_str().unwrap_or("") {
            "playbackAccept" => {
                if s.direction != "receive" || s.status != "incoming" {
                    bail!("No incoming playback offer");
                }
                let mut p = self.playback.lock().unwrap();
                let s = p.sessions.get_mut(id).context("Session ended")?;
                if s.direction != "receive" || s.status != "incoming" {
                    bail!("No incoming playback offer");
                }
                s.status = "loading".into();
                s.updated = now();
                s.revision += 1;
                Ok(json!({"ok":true}))
            }
            "playbackReport" => {
                if s.direction != "receive" || matches!(s.status.as_str(), "incoming" | "stopped") {
                    bail!("Playback is not active");
                }
                let status = cmd["status"].as_str().context("Missing playback state")?;
                if ![
                    "loading",
                    "playing",
                    "paused",
                    "buffering",
                    "ended",
                    "error",
                ]
                .contains(&status)
                {
                    bail!("Invalid playback state");
                }
                let position = finite(
                    cmd["position"].as_f64().unwrap_or(s.position),
                    0.0,
                    864000.0,
                )?;
                let duration = finite(cmd["duration"].as_f64().unwrap_or(0.0), 0.0, 864000.0)?;
                let volume = finite(cmd["volume"].as_f64().unwrap_or(s.volume), 0.0, 1.0)?;
                let error = cmd["error"]
                    .as_str()
                    .unwrap_or("")
                    .chars()
                    .take(240)
                    .collect::<String>();
                {
                    let mut p = self.playback.lock().unwrap();
                    let current = p.sessions.get_mut(id).context("Session ended")?;
                    if matches!(current.status.as_str(), "incoming" | "stopped")
                        || cmd["revision"].as_u64() != Some(current.revision)
                    {
                        return Ok(json!({"stale":true}));
                    }
                    if status == "playing" {
                        current.play_when_ready = true;
                    } else if status == "paused" {
                        current.play_when_ready = false;
                    }
                    current.status = status.into();
                    current.position = position;
                    current.duration = duration;
                    current.volume = volume;
                    current.error = error.clone();
                    current.updated = now();
                }
                let reply=self.rpc(&self.peer(&s.peer_id)?,"playbackState",json!({"sessionId":id,"revision":s.revision,"status":status,"position":position,"duration":duration,"volume":volume,"error":error})).await;
                if reply.is_ok_and(|value| value["stopped"] == true) {
                    self.stop_playback(id);
                }
                Ok(json!({"ok":true}))
            }
            "playbackControl" => {
                if s.direction == "send" {
                    let seq = {
                        let mut p = self.playback.lock().unwrap();
                        let current = p.sessions.get_mut(id).context("Session ended")?;
                        current.client_seq += 1;
                        current.client_seq
                    };
                    let mut body = cmd.clone();
                    body["sessionId"] = json!(id);
                    body["seq"] = json!(seq);
                    let stopping = cmd["command"] == "stop";
                    if stopping {
                        self.stop_playback(id);
                    }
                    let result = self
                        .rpc(&self.peer(&s.peer_id)?, "playbackControl", body)
                        .await;
                    if stopping {
                        return Ok(
                            result.unwrap_or_else(|_| json!({"ok":true,"remoteNotified":false}))
                        );
                    }
                    result
                } else {
                    self.apply_playback_control(id, cmd)?;
                    if cmd["command"] == "stop" {
                        let _ = self
                            .rpc(
                                &self.peer(&s.peer_id)?,
                                "playbackState",
                                json!({"sessionId":id,"status":"stopped","revision":s.revision+1}),
                            )
                            .await;
                    }
                    Ok(json!({"ok":true}))
                }
            }
            _ => bail!("Unknown playback command"),
        }
    }
    fn stop_playback(&self, id: &str) {
        let mut p = self.playback.lock().unwrap();
        if let Some(s) = p.sessions.get_mut(id) {
            s.status = "stopped".into();
            s.command = "stop".into();
            s.updated = now();
            s.revision = s.revision.saturating_add(1);
        }
        p.resources.retain(|_, r| r.session != id);
    }
    pub fn apply_playback_control(&self, id: &str, cmd: &Value) -> Result<()> {
        let mut p = self.playback.lock().unwrap();
        let s = p.sessions.get_mut(id).context("Session ended")?;
        apply_control(s, cmd)?;
        if cmd["command"] == "stop" {
            p.resources.retain(|_, r| r.session != id);
        }
        Ok(())
    }
    pub fn playback_remote_control(&self, peer: &str, body: &Value) -> Result<Value> {
        let id = body["sessionId"].as_str().context("Missing session")?;
        let mut p = self.playback.lock().unwrap();
        let s = p.sessions.get_mut(id).context("Session ended")?;
        if s.peer_id != peer || s.direction != "receive" {
            bail!("Playback owner mismatch");
        }
        let seq = body["seq"].as_u64().context("Missing sequence")?;
        let family = control_family(body)?;
        if seq <= *s.control_seqs.get(family).unwrap_or(&0) {
            return Ok(json!({"stale":true}));
        }
        apply_control(s, body)?;
        s.control_seqs.insert(family.into(), seq);
        s.client_seq = s.client_seq.max(seq);
        if body["command"] == "stop" {
            p.resources.retain(|_, r| r.session != id);
        }
        Ok(json!({"ok":true}))
    }
    pub fn playback_state(&self, peer: &str, body: &Value) -> Result<Value> {
        let id = body["sessionId"].as_str().context("Missing session")?;
        let mut p = self.playback.lock().unwrap();
        let Some(s) = p.sessions.get_mut(id) else {
            return Ok(json!({"stopped":true}));
        };
        if s.peer_id != peer || s.direction != "send" {
            bail!("Playback owner mismatch");
        }
        let revision = body["revision"].as_u64().context("Missing revision")?;
        if revision == u64::MAX {
            bail!("Invalid playback revision");
        }
        if s.status == "stopped" {
            return Ok(json!({"stale":true,"stopped":true}));
        }
        if revision < s.revision {
            return Ok(json!({"stale":true}));
        }
        let status = body["status"].as_str().context("Missing state")?;
        if ![
            "loading",
            "playing",
            "paused",
            "buffering",
            "ended",
            "error",
            "stopped",
        ]
        .contains(&status)
        {
            bail!("Invalid playback state");
        }
        let position = finite(
            body["position"].as_f64().unwrap_or(s.position),
            0.0,
            864000.0,
        )?;
        let duration = finite(
            body["duration"].as_f64().unwrap_or(s.duration),
            0.0,
            864000.0,
        )?;
        let volume = finite(body["volume"].as_f64().unwrap_or(s.volume), 0.0, 1.0)?;
        s.revision = revision;
        s.status = status.into();
        s.position = position;
        s.duration = duration;
        s.volume = volume;
        s.error = body["error"]
            .as_str()
            .unwrap_or("")
            .chars()
            .take(240)
            .collect();
        s.updated = now();
        if status == "stopped" {
            p.resources.retain(|_, r| r.session != id);
        }
        Ok(json!({"ok":true}))
    }
}
fn control_family(cmd: &Value) -> Result<&'static str> {
    match cmd["command"].as_str() {
        Some("play" | "pause") => Ok("transport"),
        Some("seek") => Ok("seek"),
        Some("volume") => Ok("volume"),
        Some("stop") => Ok("stop"),
        _ => bail!("Unknown playback command"),
    }
}
fn apply_control(s: &mut Session, cmd: &Value) -> Result<()> {
    if s.status == "stopped" && cmd["command"] == "stop" {
        return Ok(());
    }
    if s.direction != "receive" || s.status == "stopped" {
        bail!("Playback is not active");
    }
    let command = cmd["command"]
        .as_str()
        .context("Missing playback command")?;
    if s.status == "incoming" && command != "stop" {
        bail!("Approve playback first");
    }
    match command {
        "play" => s.play_when_ready = true,
        "pause" => s.play_when_ready = false,
        "seek" => {
            let position = finite(
                cmd["position"].as_f64().context("Missing position")?,
                0.0,
                864000.0,
            )?;
            s.position = position;
            s.seek_position = position;
            s.seek_revision = s.revision + 1;
        }
        "volume" => s.volume = finite(cmd["volume"].as_f64().context("Missing volume")?, 0.0, 1.0)?,
        "stop" => s.status = "stopped".into(),
        _ => bail!("Unknown playback command"),
    }
    s.command = command.into();
    s.revision += 1;
    s.updated = now();
    Ok(())
}
fn prune(p: &mut Playback) {
    p.sessions.retain(|_, s| {
        now().saturating_sub(s.updated)
            < if s.status == "stopped" {
                15
            } else if matches!(s.status.as_str(), "incoming" | "offered") {
                120
            } else {
                7200
            }
    });
    p.resources
        .retain(|_, r| p.sessions.contains_key(&r.session));
}
fn finite(v: f64, min: f64, max: f64) -> Result<f64> {
    if !v.is_finite() || v < min || v > max {
        bail!("Invalid playback value");
    }
    Ok(v)
}
fn media_mime(explicit: Option<&str>, name: &str) -> Result<String> {
    let mime = explicit.filter(|s| !s.is_empty()).unwrap_or_else(|| {
        match name
            .split('?')
            .next()
            .unwrap_or(name)
            .rsplit('.')
            .next()
            .unwrap_or("")
            .to_lowercase()
            .as_str()
        {
            "mp4" | "m4v" => "video/mp4",
            "webm" => "video/webm",
            "mkv" => "video/x-matroska",
            "mov" => "video/quicktime",
            "mp3" => "audio/mpeg",
            "m4a" => "audio/mp4",
            "ogg" => "audio/ogg",
            "flac" => "audio/flac",
            "wav" => "audio/wav",
            "m3u8" => "application/vnd.apple.mpegurl",
            "mpd" => "application/dash+xml",
            _ => "application/octet-stream",
        }
    });
    if mime.len() > 100
        || !mime
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"/-+.".contains(&b))
    {
        bail!("Invalid media type");
    }
    Ok(mime.into())
}
async fn validate_remote(value: &str) -> Result<()> {
    let u = reqwest::Url::parse(value)?;
    if u.scheme() != "https"
        || !u.username().is_empty()
        || u.password().is_some()
        || value.len() > 8192
    {
        bail!("Use a direct HTTPS media URL without embedded credentials");
    }
    let host = u.host_str().context("Missing media host")?;
    let ips = tokio::net::lookup_host((host, u.port_or_known_default().unwrap_or(443))).await?;
    let mut count = 0;
    for ip in ips {
        count += 1;
        let blocked = match ip.ip() {
            std::net::IpAddr::V4(a) => {
                a.is_private()
                    || a.is_loopback()
                    || a.is_link_local()
                    || a.is_unspecified()
                    || a.is_multicast()
                    || a.is_broadcast()
                    || a.octets()[0] == 0
            }
            std::net::IpAddr::V6(a) => {
                a.is_loopback()
                    || a.is_unique_local()
                    || a.is_unicast_link_local()
                    || a.is_unspecified()
                    || a.is_multicast()
                    || a.to_ipv4_mapped().is_some()
            }
        };
        if blocked {
            bail!("Use peer media for private-network files");
        }
    }
    if count == 0 {
        bail!("Media host has no addresses");
    }
    Ok(())
}
fn failure(status: StatusCode, message: &str) -> Response {
    (status, message.to_owned()).into_response()
}
// End-exclusive range; malformed/multiple/out-of-bounds ranges are rejected.
fn range(value: Option<&str>, size: u64) -> Result<(u64, u64, bool)> {
    let Some(value) = value else {
        return Ok((0, size, false));
    };
    let value = value.strip_prefix("bytes=").context("Invalid range")?;
    let (start, end) = value.split_once('-').context("Invalid range")?;
    if size == 0 || value.contains(',') {
        bail!("Unsatisfiable range");
    }
    let (start, end) = if start.is_empty() {
        let length = end.parse::<u64>()?.min(size);
        if length == 0 {
            bail!("Unsatisfiable range");
        }
        (size - length, size)
    } else {
        let start = start.parse::<u64>()?;
        let end = if end.is_empty() {
            size
        } else {
            end.parse::<u64>()?.saturating_add(1).min(size)
        };
        (start, end)
    };
    if start >= end || start >= size {
        bail!("Unsatisfiable range");
    }
    Ok((start, end, true))
}
pub async fn resource(
    State(e): State<Arc<Engine>>,
    Path(token): Path<String>,
    ConnectInfo(source): ConnectInfo<std::net::SocketAddr>,
    headers: HeaderMap,
) -> Response {
    let resource = e.playback.lock().unwrap().resources.get(&token).cloned();
    let Some(r) = resource else {
        return failure(StatusCode::NOT_FOUND, "Media capability expired");
    };
    if e.peer(&r.peer).is_err() || e.check_source(&r.peer, source.ip()).is_err() {
        return failure(StatusCode::FORBIDDEN, "Pairing revoked");
    }
    let mut file = match tokio::fs::File::open(&r.path).await {
        Ok(f) => f,
        Err(_) => return failure(StatusCode::NOT_FOUND, "Source is no longer available"),
    };
    let size = match file.metadata().await {
        Ok(m) => m.len(),
        Err(_) => return failure(StatusCode::NOT_FOUND, "Source unavailable"),
    };
    let (start, end, partial) = match range(
        headers.get(header::RANGE).and_then(|h| h.to_str().ok()),
        size,
    ) {
        Ok(r) => r,
        Err(_) => {
            let mut response = failure(StatusCode::RANGE_NOT_SATISFIABLE, "Unsatisfiable range");
            response.headers_mut().insert(
                header::CONTENT_RANGE,
                format!("bytes */{size}").parse().unwrap(),
            );
            return response;
        }
    };
    if file.seek(std::io::SeekFrom::Start(start)).await.is_err() {
        return failure(StatusCode::BAD_REQUEST, "Source cannot seek");
    }
    let engine = e.clone();
    let peer = r.peer.clone();
    let session = r.session.clone();
    let stream = futures_util::stream::unfold((file, end - start), move |(mut file, left)| {
        let e = engine.clone();
        let peer = peer.clone();
        let session = session.clone();
        async move {
            if left == 0
                || e.peer(&peer).is_err()
                || !e
                    .playback
                    .lock()
                    .unwrap()
                    .sessions
                    .get(&session)
                    .is_some_and(|s| s.status != "stopped")
            {
                return None;
            }
            let mut bytes = vec![0u8; left.min(64 * 1024) as usize];
            match file.read(&mut bytes).await {
                Ok(0) => None,
                Ok(n) => {
                    bytes.truncate(n);
                    Some((Ok::<_, std::io::Error>(bytes), (file, left - n as u64)))
                }
                Err(err) => Some((Err(err), (file, 0))),
            }
        }
    });
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = if partial {
        StatusCode::PARTIAL_CONTENT
    } else {
        StatusCode::OK
    };
    let h = response.headers_mut();
    h.insert(header::CONTENT_TYPE, r.mime.parse().unwrap());
    h.insert(
        header::CONTENT_LENGTH,
        (end - start).to_string().parse().unwrap(),
    );
    h.insert(header::ACCEPT_RANGES, "bytes".parse().unwrap());
    h.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    if partial {
        h.insert(
            header::CONTENT_RANGE,
            format!("bytes {start}-{}/{size}", end - 1).parse().unwrap(),
        );
    }
    response
}
pub async fn local_media(
    State(e): State<Arc<Engine>>,
    Path(token): Path<String>,
    headers: HeaderMap,
) -> Response {
    let s = e
        .playback
        .lock()
        .unwrap()
        .sessions
        .values()
        .find(|s| {
            s.token == token
                && s.direction == "receive"
                && !matches!(s.status.as_str(), "incoming" | "stopped")
        })
        .cloned();
    let Some(s) = s else {
        return failure(StatusCode::FORBIDDEN, "Playback is not approved");
    };
    let peer = match e.peer(&s.peer_id) {
        Ok(p) => p,
        Err(_) => return failure(StatusCode::FORBIDDEN, "Pairing revoked"),
    };
    // Remote URLs are loaded by the platform player. Never proxy arbitrary web hosts here.
    if s.source["kind"] == "remote-media" {
        return failure(StatusCode::BAD_REQUEST, "Use the direct media URL");
    }
    let address = match e.route(&peer).await {
        Ok(a) => a,
        Err(_) => return failure(StatusCode::BAD_GATEWAY, "Source device unavailable"),
    };
    let client = match crate::security::client(&peer.fingerprint) {
        Ok(c) => c,
        Err(_) => return failure(StatusCode::BAD_GATEWAY, "Source certificate unavailable"),
    };
    let mut request = client
        .get(format!(
            "{address}/media/{}",
            s.source["resourceId"].as_str().unwrap_or("")
        ))
        .timeout(std::time::Duration::from_secs(3600));
    if let Some(range) = headers.get(header::RANGE) {
        request = request.header(header::RANGE, range);
    }
    let remote = match request.send().await {
        Ok(r) => r,
        Err(_) => return failure(StatusCode::BAD_GATEWAY, "Cannot read source media"),
    };
    let status = remote.status();
    let rh = remote.headers().clone();
    let session_id = s.id.clone();
    let peer_id = s.peer_id.clone();
    let stream = remote.bytes_stream().take_while(move |_| {
        let approved = e.peer(&peer_id).is_ok()
            && e.playback
                .lock()
                .unwrap()
                .sessions
                .get(&session_id)
                .is_some_and(|s| !matches!(s.status.as_str(), "incoming" | "stopped"));
        futures_util::future::ready(approved)
    });
    let mut response = Response::new(Body::from_stream(stream));
    *response.status_mut() = status;
    for name in [
        header::CONTENT_TYPE,
        header::CONTENT_LENGTH,
        header::CONTENT_RANGE,
        header::ACCEPT_RANGES,
        header::CACHE_CONTROL,
    ] {
        if let Some(value) = rh.get(&name) {
            response.headers_mut().insert(name, value.clone());
        }
    }
    response
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ranges() {
        assert_eq!(range(Some("bytes=3-5"), 10).unwrap(), (3, 6, true));
        assert_eq!(range(Some("bytes=-4"), 10).unwrap(), (6, 10, true));
        assert_eq!(range(Some("bytes=8-"), 10).unwrap(), (8, 10, true));
        for value in ["bytes=10-", "bytes=4-2", "bytes=0-1,3-4", "bytes=-0"] {
            assert!(range(Some(value), 10).is_err());
        }
    }
}
