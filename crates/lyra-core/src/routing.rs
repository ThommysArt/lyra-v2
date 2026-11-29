//! Route choice is based on pinned TLS reachability, never an SSID or discovery order.
use crate::{model::Device, wire::validate_address, Engine};
use anyhow::{bail, Result};
use std::{net::IpAddr, time::Duration};

pub struct LocalRoute {
    pub address: String,
    pub fingerprint: String,
    pub preferred: String,
    pub verified: std::time::Instant,
}

// The engine currently listens on IPv4. Do not advertise unusable IPv6 targets.
pub fn overlay_ip(ip: IpAddr) -> bool {
    matches!(ip, IpAddr::V4(ip) if ip.octets()[0] == 100 && (64..128).contains(&ip.octets()[1]))
}
pub fn overlay(address: &str) -> bool {
    reqwest::Url::parse(address)
        .ok()
        .and_then(|u| u.host_str()?.parse().ok())
        .is_some_and(overlay_ip)
}
impl Engine {
    pub(crate) fn confirm_local_route(&self, device: &Device, address: &str) {
        if !overlay(address) {
            self.local_routes.lock().unwrap().insert(
                device.id.clone(),
                LocalRoute {
                    address: address.into(),
                    fingerprint: device.fingerprint.clone(),
                    preferred: device.address.clone(),
                    verified: std::time::Instant::now(),
                },
            );
        }
    }
    pub(crate) fn forget_local_route(&self, id: &str, address: &str) {
        let mut temporary = self.temporary_routes.lock().unwrap();
        if temporary.get(id).is_some_and(|a| a == address) {
            temporary.remove(id);
        }
        drop(temporary);
        let mut routes = self.local_routes.lock().unwrap();
        if routes
            .get(id)
            .is_some_and(|cached| cached.address == address)
        {
            routes.remove(id);
        }
    }
    pub fn local_endpoints(&self) -> Vec<String> {
        let port = reqwest::Url::parse(&self.device.address)
            .ok()
            .and_then(|u| u.port())
            .unwrap_or(0);
        if_addrs::get_if_addrs()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|iface| {
                let IpAddr::V4(ip) = iface.ip() else {
                    return None;
                };
                if ip.is_loopback() {
                    return None;
                }
                let address = format!("https://{ip}:{port}");
                validate_address(&address).ok().map(|_| address)
            })
            .take(16)
            .collect()
    }
    pub fn learn_device(&self, device: &Device) {
        let changed = {
            let mut j = self.journal.lock().unwrap();
            if let Some(peer) = j.peers.get_mut(&device.id) {
                if peer.device.key != device.key || peer.device.fingerprint != device.fingerprint {
                    return;
                }
                let mut endpoints = device
                    .endpoints
                    .iter()
                    .chain(std::iter::once(&device.address))
                    .filter(|a| validate_address(a).is_ok())
                    .take(16)
                    .cloned()
                    .collect::<Vec<_>>();
                endpoints.sort();
                endpoints.dedup();
                if endpoints == peer.device.endpoints {
                    false
                } else {
                    peer.device.endpoints = endpoints;
                    true
                }
            } else {
                false
            }
        };
        if changed {
            self.local_routes.lock().unwrap().remove(&device.id);
            let _ = self.save();
        }
    }
    pub fn allows_overlay(&self, id: &str) -> bool {
        self.journal
            .lock()
            .unwrap()
            .peer_networks
            .get(id)
            .is_some_and(|p| p.allow_tailscale)
    }
    pub fn check_source(&self, id: &str, ip: IpAddr) -> Result<()> {
        if overlay_ip(ip) && !self.allows_overlay(id) {
            bail!("Tailscale is disabled for this device. Enable it in Settings on both devices.");
        }
        Ok(())
    }
    pub async fn route(&self, device: &Device) -> Result<String> {
        if let Some(address) = self
            .temporary_routes
            .lock()
            .unwrap()
            .get(&device.id)
            .cloned()
        {
            return Ok(address);
        }
        self.network_route(device).await
    }
    pub async fn network_route(&self, device: &Device) -> Result<String> {
        let policy = self
            .journal
            .lock()
            .unwrap()
            .peer_networks
            .get(&device.id)
            .cloned()
            .unwrap_or_default();
        let saved = self
            .journal
            .lock()
            .unwrap()
            .peers
            .get(&device.id)
            .map(|p| p.device.clone())
            .unwrap_or_else(|| device.clone());
        let nearby = self
            .nearby
            .lock()
            .unwrap()
            .get(&device.id)
            .filter(|d| d.binding() == device.binding())
            .cloned();
        let mut addresses = vec![saved.address.clone(), device.address.clone()];
        addresses.extend(saved.endpoints);
        addresses.extend(device.endpoints.clone());
        addresses.extend(policy.endpoints);
        if let Some(d) = nearby {
            addresses.push(d.address);
            addresses.extend(d.endpoints);
        }
        addresses.retain(|a| validate_address(a).is_ok());
        addresses.sort();
        addresses.dedup();
        addresses.truncate(32);
        // Reuse recent pinned TLS success. Probing before every chunk adds
        // queueing delays to a busy link and can incorrectly abandon a working route.
        if let Some(cached) = self.local_routes.lock().unwrap().get(&device.id) {
            if cached.verified.elapsed() < Duration::from_secs(30)
                && cached.fingerprint == device.fingerprint
                && cached.preferred == device.address
                && addresses.contains(&cached.address)
            {
                return Ok(cached.address.clone());
            }
        }
        let client = {
            let mut clients = self.clients.lock().unwrap();
            if let Some(client) = clients.get(&device.fingerprint) {
                client.clone()
            } else {
                let client = crate::security::client(&device.fingerprint)?;
                clients.insert(device.fingerprint.clone(), client.clone());
                client
            }
        };
        // Prefer an explicitly refreshed local endpoint before stale learned addresses.
        if validate_address(&device.address).is_ok()
            && !overlay(&device.address)
            && client
                .get(format!("{}/", device.address))
                .timeout(Duration::from_millis(300))
                .send()
                .await
                .is_ok()
        {
            self.confirm_local_route(device, &device.address);
            return Ok(device.address.clone());
        }
        // TLS plus the HTTP probe needs several round trips. A busy Wi-Fi link
        // can exceed 1.2s even though it is reachable. Keep each tier bounded
        // independently of the number of stale interfaces.
        for is_overlay in [false, true] {
            if is_overlay && !policy.allow_tailscale {
                break;
            }
            let mut probes = tokio::task::JoinSet::new();
            for address in addresses.iter().filter(|a| overlay(a) == is_overlay) {
                let address = address.clone();
                let client = client.clone();
                probes.spawn(async move {
                    client
                        .get(format!("{address}/"))
                        .timeout(Duration::from_secs(4))
                        .send()
                        .await
                        .ok()
                        .map(|_| address)
                });
            }
            while let Some(result) = probes.join_next().await {
                if let Ok(Some(address)) = result {
                    self.confirm_local_route(device, &address);
                    return Ok(address);
                }
            }
        }
        bail!("No reachable permitted endpoint. Check Wi-Fi reachability, peer address, Tailscale connection and access rules in Settings.")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn overlay_range_is_exact_and_legacy_policy_defaults_to_local() {
        for ip in ["100.64.0.0", "100.127.255.255"] {
            assert!(overlay_ip(ip.parse().unwrap()));
        }
        for ip in ["100.63.255.255", "100.128.0.0", "10.6.27.26", "8.8.8.8"] {
            assert!(!overlay_ip(ip.parse().unwrap()));
        }
        let j: crate::model::Journal =
            serde_json::from_value(serde_json::json!({"peers":{},"pairings":{},"transfers":{}}))
                .unwrap();
        assert!(j.peer_networks.is_empty());
        assert!(validate_address("https://100.83.145.32:53328").is_ok());
        assert!(validate_address("https://8.8.8.8:53328").is_err());
        assert!(validate_address("https://100.83.145.32:53328/rpc").is_err());
    }
}
