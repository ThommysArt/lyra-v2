//! Opaque encoded-video relay. Approval and capabilities stay in the paired control plane.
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
use std::{sync::Arc, time::Instant};
use tokio::sync::mpsc;
type Packet = Result<Bytes, std::io::Error>;
pub struct Relay {
    pub(crate) peer: String,
    upload: String,
    view: String,
    created: Instant,
    uploading: bool,
    tx: mpsc::Sender<Packet>,
    rx: Option<mpsc::Receiver<Packet>>,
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
        let target = json!({"url":format!("{address}/screen-upload/{upload}"),"fingerprint":self.device.fingerprint,"viewUrl":format!("https://127.0.0.1:{port}/screen-view/{view}")});
        let (tx, rx) = mpsc::channel(4);
        relays.insert(
            session.into(),
            Relay {
                peer: peer.into(),
                upload,
                view,
                created: Instant::now(),
                uploading: false,
                tx,
                rx: Some(rx),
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
                (id.clone(), r.peer.clone(), r.tx.clone())
            })
    };
    let Some((id, peer, tx)) = found else {
        return denied();
    };
    if e.check_source(&peer, source.ip()).is_err() {
        e.close_screen(&id);
        return denied();
    }
    let mut input = body.into_data_stream();
    loop {
        let chunk = tokio::select! {chunk=input.next()=>chunk,_=tx.closed()=>break};
        let Some(chunk) = chunk else { break };
        if !e
            .journal
            .lock()
            .unwrap()
            .peers
            .get(&peer)
            .is_some_and(|p| p.confirmed)
            || !e.screen_relays.lock().unwrap().contains_key(&id)
        {
            break;
        }
        if e.check_source(&peer, source.ip()).is_err() {
            break;
        }
        match chunk {
            Ok(bytes) => {
                if tx.send(Ok(bytes)).await.is_err() {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    e.close_screen(&id);
    StatusCode::OK.into_response()
}
pub async fn view(State(e): State<Arc<Engine>>, Path(token): Path<String>) -> Response {
    let rx = {
        let mut relays = e.screen_relays.lock().unwrap();
        relays
            .values_mut()
            .find(|r| r.view == token)
            .and_then(|r| r.rx.take())
    };
    let Some(rx) = rx else { return denied() };
    let stream = futures_util::stream::unfold(rx, |mut rx| async {
        rx.recv().await.map(|packet| (packet, rx))
    });
    let mut response = Response::new(Body::from_stream(stream));
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        "application/octet-stream".parse().unwrap(),
    );
    response
        .headers_mut()
        .insert(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*".parse().unwrap());
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, "no-store".parse().unwrap());
    response
}
