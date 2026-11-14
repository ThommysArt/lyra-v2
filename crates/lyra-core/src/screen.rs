//! Frame-aware encoded media relay. Never drop bytes inside an access unit.
use crate::Engine;
use anyhow::{bail, Context, Result};
use axum::{
    body::{Body, Bytes},
    extract::{ConnectInfo, Path, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::StreamExt;
use serde_json::{json, Value};
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Instant,
};
use tokio::sync::Notify;
#[derive(Default)]
struct Frames {
    queue: VecDeque<Bytes>,
    config: Option<Bytes>,
    waiting: bool,
    dropped: u64,
}
#[derive(Default)]
struct FrameQueue {
    frames: Mutex<Frames>,
    ready: Notify,
    closed: AtomicBool,
    closing: Notify,
}
impl FrameQueue {
    fn push(&self, packet: Bytes) {
        let flags = u32::from_be_bytes(packet[12..16].try_into().unwrap());
        let mut f = self.frames.lock().unwrap();
        if flags & 2 != 0 {
            f.config = Some(packet.clone());
            f.queue.clear();
            f.waiting = true;
            f.queue.push_back(packet);
        } else {
            if f.queue.len() >= 6 {
                if flags & 256 != 0 {
                    f.dropped += 1;
                    return;
                }
                f.dropped += f.queue.len() as u64;
                f.queue.clear();
                f.waiting = true;
            }
            if f.waiting {
                if flags & 1 == 0 {
                    f.dropped += 1;
                    return;
                }
                if let Some(config) = f.config.clone() {
                    f.queue.push_back(config);
                }
                f.waiting = false;
            }
            f.queue.push_back(packet);
        }
        drop(f);
        self.ready.notify_one();
    }
    async fn next(&self) -> Option<Bytes> {
        loop {
            let ready = self.ready.notified();
            if let Some(packet) = self.frames.lock().unwrap().queue.pop_front() {
                return Some(packet);
            }
            if self.closed.load(Ordering::Relaxed) {
                return None;
            }
            ready.await;
        }
    }
    fn close(&self) {
        self.closed.store(true, Ordering::Relaxed);
        self.ready.notify_one();
        self.closing.notify_waiters();
    }
    async fn finished(&self) {
        let notified = self.closing.notified();
        if !self.closed.load(Ordering::Relaxed) {
            notified.await;
        }
    }
}
pub struct Relay {
    pub(crate) peer: String,
    upload: String,
    view: String,
    created: Instant,
    uploading: bool,
    viewing: bool,
    queue: Arc<FrameQueue>,
}
impl Drop for Relay {
    fn drop(&mut self) {
        self.queue.close();
    }
}
impl Engine {
    pub fn prepare_screen(&self, peer: &str, session: &str) -> Result<Value> {
        uuid::Uuid::parse_str(session)?;
        if !self
            .journal
            .lock()
            .unwrap()
            .peers
            .get(peer)
            .is_some_and(|p| p.confirmed)
        {
            bail!("Pair the device before viewing its screen");
        }
        let mut relays = self.screen_relays.lock().unwrap();
        relays.retain(|_, r| r.created.elapsed().as_secs() < 120 || r.uploading);
        if relays.len() >= 2 || relays.contains_key(session) {
            bail!("Stop the current native viewer first");
        }
        let upload = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let view = format!(
            "{}{}",
            uuid::Uuid::new_v4().simple(),
            uuid::Uuid::new_v4().simple()
        );
        let address = self.current_device().address;
        let port = reqwest::Url::parse(&address)?
            .port()
            .context("Missing local engine port")?;
        let target = json!({"url":format!("{address}/screen-upload/{upload}"),"fingerprint":self.device.fingerprint,"viewUrl":format!("https://127.0.0.1:{port}/screen-view/{view}"),"protocol":2,"audio":true});
        relays.insert(
            session.into(),
            Relay {
                peer: peer.into(),
                upload,
                view,
                created: Instant::now(),
                uploading: false,
                viewing: false,
                queue: Arc::new(FrameQueue::default()),
            },
        );
        Ok(target)
    }
    pub fn close_screen(&self, session: &str) {
        self.screen_relays.lock().unwrap().remove(session);
    }
}
fn denied() -> Response {
    (
        StatusCode::FORBIDDEN,
        "Screen session is not approved or has expired",
    )
        .into_response()
}
pub async fn upload(
    State(e): State<Arc<Engine>>,
    Path(token): Path<String>,
    ConnectInfo(source): ConnectInfo<std::net::SocketAddr>,
    body: Body,
) -> Response {
    let found = {
        let mut relays = e.screen_relays.lock().unwrap();
        relays
            .iter_mut()
            .find(|(_, r)| r.upload == token && !r.uploading && r.created.elapsed().as_secs() < 120)
            .map(|(id, r)| {
                r.uploading = true;
                (id.clone(), r.peer.clone(), r.queue.clone())
            })
    };
    let Some((id, peer, queue)) = found else {
        return denied();
    };
    if e.check_source(&peer, source.ip()).is_err() {
        e.close_screen(&id);
        return denied();
    }
    let mut input = body.into_data_stream();
    let mut pending = Vec::new();
    let mut feedback = Instant::now();
    let mut baseline: Option<(u64, Instant)> = None;
    loop {
        let chunk = tokio::select! {chunk=input.next()=>chunk,_=queue.finished()=>break};
        let Some(Ok(bytes)) = chunk else {
            break;
        };
        if !e
            .journal
            .lock()
            .unwrap()
            .peers
            .get(&peer)
            .is_some_and(|p| p.confirmed)
            || !e.screen_relays.lock().unwrap().contains_key(&id)
            || e.check_source(&peer, source.ip()).is_err()
        {
            break;
        }
        pending.extend_from_slice(&bytes);
        let mut offset = 0;
        let mut invalid = false;
        while pending.len() - offset >= 24 {
            let header = &pending[offset..offset + 24];
            let len = u32::from_be_bytes(header[..4].try_into().unwrap()) as usize;
            if len > 4 * 1024 * 1024 {
                invalid = true;
                break;
            }
            if pending.len() - offset < 24 + len {
                break;
            }
            let flags = u32::from_be_bytes(header[12..16].try_into().unwrap());
            let pts = u64::from_be_bytes(header[4..12].try_into().unwrap());
            if flags & 2 == 0 && flags & 256 == 0 {
                let base = baseline.get_or_insert((pts, Instant::now()));
                let behind = base.1.elapsed().as_micros() as i128 - (pts as i128 - base.0 as i128);
                // Rebase after an idle static screen or source timestamp reset. Only sustained backlog triggers recovery.
                if behind > 200_000 && feedback.elapsed().as_secs_f64() > 0.75 {
                    e.event("screenFeedback",json!({"peerId":peer,"sessionId":id,"keyframe":true,"congested":true,"relayLagMs":behind/1000}));
                    feedback = Instant::now();
                    baseline = Some((pts, Instant::now()));
                    let mut f = queue.frames.lock().unwrap();
                    f.dropped += f.queue.len() as u64;
                    f.queue.clear();
                    f.waiting = true;
                } else if behind < -200_000 {
                    baseline = Some((pts, Instant::now()));
                }
            }
            queue.push(Bytes::copy_from_slice(&pending[offset..offset + 24 + len]));
            offset += 24 + len;
        }
        if invalid {
            break;
        }
        pending.drain(..offset);
        if pending.len() > 4 * 1024 * 1024 + 24 {
            break;
        }
    }
    queue.close();
    e.close_screen(&id);
    StatusCode::OK.into_response()
}
pub async fn view(State(e): State<Arc<Engine>>, Path(token): Path<String>) -> Response {
    let queue = {
        let mut relays = e.screen_relays.lock().unwrap();
        relays
            .values_mut()
            .find(|r| r.view == token && !r.viewing)
            .map(|r| {
                r.viewing = true;
                r.queue.clone()
            })
    };
    let Some(queue) = queue else {
        return denied();
    };
    let stream = futures_util::stream::unfold(queue, |queue| async {
        queue
            .next()
            .await
            .map(|packet| (Ok::<_, std::io::Error>(packet), queue))
    });
    let mut response = Response::new(Body::from_stream(stream));
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        "application/octet-stream".parse().unwrap(),
    );
    headers.insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".parse().unwrap());
    headers.insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}
#[cfg(test)]
mod tests {
    use super::*;
    fn frame(flags: u32) -> Bytes {
        let mut p = vec![0u8; 25];
        p[..4].copy_from_slice(&1u32.to_be_bytes());
        p[12..16].copy_from_slice(&flags.to_be_bytes());
        Bytes::from(p)
    }
    #[tokio::test]
    async fn overflow_recovers_at_keyframe() {
        let queue = FrameQueue::default();
        queue.push(frame(2));
        queue.push(frame(1));
        for _ in 0..10 {
            queue.push(frame(0));
        }
        assert!(queue.frames.lock().unwrap().waiting);
        queue.push(frame(1));
        let config = queue.next().await.unwrap();
        assert_eq!(config[15], 2);
        assert_eq!(queue.next().await.unwrap()[15], 1);
        queue.close();
        assert!(queue.next().await.is_none());
    }
    #[tokio::test]
    async fn stress_slow_viewer_queue_and_close_wakeup() {
        for _ in 0..100 {
            let queue = Arc::new(FrameQueue::default());
            queue.push(frame(2));
            queue.push(frame(1));
            for i in 0..1000 {
                queue.push(frame(if i % 60 == 0 {
                    1
                } else if i % 3 == 0 {
                    256
                } else {
                    0
                }));
                assert!(queue.frames.lock().unwrap().queue.len() <= 7);
            }
            let reader = queue.clone();
            let task = tokio::spawn(async move { while reader.next().await.is_some() {} });
            queue.close();
            tokio::time::timeout(std::time::Duration::from_secs(1), task)
                .await
                .unwrap()
                .unwrap();
        }
    }
}
