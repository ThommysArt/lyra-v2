//! Recovery belongs to a transfer, not to an individual TCP connection.
//! Only replay operations that the receiver deduplicates by ID and metadata.
use crate::{model::Device, security::now, Engine};
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::time::Duration;

#[derive(Debug)]
pub(crate) struct Unreachable(pub &'static str);
impl std::fmt::Display for Unreachable {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Unreachable {}

#[derive(Debug)]
pub(crate) struct Busy;
impl std::fmt::Display for Busy {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("Receiver busy. Waiting for the preceding data.")
    }
}
impl std::error::Error for Busy {}

pub(crate) fn transient(error: &anyhow::Error) -> bool {
    error.is::<Unreachable>()
        || error.is::<Busy>()
        || error
            .downcast_ref::<reqwest::Error>()
            .is_some_and(|e| e.is_timeout() || e.is_connect() || e.is_body() || e.is_request())
}

impl Engine {
    pub(crate) fn request_overlay(&self, peer: &Device) {
        let j = self.journal.lock().unwrap();
        let Some(policy) = j.peer_networks.get(&peer.id) else {
            return;
        };
        if !j.auto_tailscale || !policy.allow_tailscale {
            return;
        }
        let Some(p) = j
            .peers
            .get(&peer.id)
            .filter(|p| p.confirmed && p.device.binding() == peer.binding())
        else {
            return;
        };
        if !policy
            .endpoints
            .iter()
            .chain(&p.device.endpoints)
            .chain(std::iter::once(&p.device.address))
            .any(|a| crate::routing::overlay(a))
        {
            return;
        }
        let mut last = self.overlay_request.lock().unwrap();
        if last.is_some_and(|t| t.elapsed() < Duration::from_secs(60)) {
            return;
        }
        *last = Some(std::time::Instant::now());
        self.event("connectTailscale", json!({"peerId":peer.id,"at":now()}));
    }

    pub(crate) async fn retry_delay(&self, id: &str, round: u32) -> Result<()> {
        self.check_cancel(id)?;
        let limit = (500u64 << round.min(7)).min(60000);
        let delay = Duration::from_millis(limit / 2 + rand::random::<u64>() % (limit / 2));
        let wake = self.network_changed.notified();
        let mut stop = self.shutdown.subscribe();
        tokio::pin!(wake);
        let deadline = tokio::time::sleep(delay);
        tokio::pin!(deadline);
        loop {
            let changed = self.transfer_changed.notified();
            self.check_cancel(id)?;
            tokio::select! {
                _=&mut deadline=>break,
                _=&mut wake=>break,
                _=changed=>{},
                _=stop.changed()=>break
            }
        }
        self.check_cancel(id)
    }

    pub(crate) async fn transfer_rpc(
        &self,
        peer: &Device,
        id: &str,
        action: &str,
        body: Value,
    ) -> Result<Value> {
        debug_assert!(matches!(action, "offer" | "status" | "complete"));
        let mut attempt = 0;
        loop {
            self.check_cancel(id)?;
            let mut stop = self.shutdown.subscribe();
            let request = self.rpc(peer, action, body.clone());
            tokio::pin!(request);
            // Keep a slow legitimate save alive, but detect half-open sockets
            // independently of the completion request's long deadline.
            let watchdog = tokio::time::sleep(Duration::from_secs(15));
            tokio::pin!(watchdog);
            let result = loop {
                let changed = self.transfer_changed.notified();
                self.check_cancel(id)?;
                tokio::select! {
                    result=&mut request=>break result,
                    _=&mut watchdog, if action=="complete"=>{
                        match self.rpc(peer,"status",json!({"id":id})).await {
                            Ok(status) if status["state"]=="complete"=>return Ok(status),
                            Ok(status) if status["state"]=="cancelled"=>bail!("Transfer cancelled by the other device"),
                            Ok(status) if status["state"]=="saveFailed"=>bail!("The other device could not save the file. Check its storage and resume."),
                            Ok(_)=>watchdog.as_mut().reset(tokio::time::Instant::now()+Duration::from_secs(15)),
                            Err(error)=>break Err(error)
                        }
                    },
                    _=changed=>{},
                    _=stop.changed()=>bail!("Background availability was stopped"),
                }
            };
            match result {
                // No route means an entire search was exhausted. Return the
                // slot immediately instead of running three searches in series.
                Err(err) if err.is::<Unreachable>() => return Err(err),
                Err(err) if transient(&err) && attempt < 2 => {
                    self.record_metrics(id, &[("controlRetries", 1.)]);
                    if attempt > 0 {
                        self.retry_delay(id, 0).await?
                    }
                    attempt += 1;
                    if action == "complete" {
                        // A lost response may follow a successful publication.
                        if let Ok(status) = self.rpc(peer, "status", json!({"id":id})).await {
                            if status["state"] == "complete" {
                                return Ok(status);
                            }
                            if status["state"] == "cancelled" {
                                bail!("Transfer cancelled by the other device")
                            }
                        }
                    }
                }
                result => return result,
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{model::Config, security::random_key};
    #[tokio::test]
    async fn activation_requires_both_settings_and_is_rate_limited() {
        let dir = tempfile::tempdir().unwrap();
        let config = |name: &str| Config {
            root: dir.path().join(name).to_string_lossy().into(),
            downloads: dir.path().join("downloads").to_string_lossy().into(),
            name: name.into(),
            platform: "test".into(),
            port: 0,
            advertised_host: None,
            disable_discovery: true,
        };
        let a = Engine::start(config("a"), &random_key()).await.unwrap();
        let b = Engine::start(config("b"), &random_key()).await.unwrap();
        a.command(json!({"action":"pair","invite":b.invite()}))
            .await
            .unwrap();
        let count = || {
            a.snapshot()["events"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|v| v["kind"] == "connectTailscale")
                .count()
        };
        let policy = |allowed: bool| json!({"action":"setPeerNetwork","peerId":b.device.id,"allowTailscale":allowed,"endpoints":["https://100.64.10.1:53328"]});
        a.command(policy(true)).await.unwrap();
        a.request_overlay(&b.device);
        assert_eq!(count(), 0);
        a.command(policy(false)).await.unwrap();
        a.command(json!({"action":"setAutoTailscale","enabled":true}))
            .await
            .unwrap();
        a.request_overlay(&b.device);
        assert_eq!(count(), 0);
        a.command(policy(true)).await.unwrap();
        a.request_overlay(&b.device);
        a.request_overlay(&b.device);
        assert_eq!(count(), 1);
        a.stop();
        b.stop();
    }
}
