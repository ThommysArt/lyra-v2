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

#[derive(Clone, Copy, PartialEq, Eq, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Channel {
    Wifi,
    Usb,
    Tailscale,
}

impl Channel {
    pub fn requested(value: &serde_json::Value) -> Result<Option<Self>> {
        Ok(match value.as_str() {
            None if value.is_null() => None,
            Some("auto") => None,
            Some("wifi") => Some(Self::Wifi),
            Some("usb") => Some(Self::Usb),
            Some("tailscale") => Some(Self::Tailscale),
            _ => bail!("Invalid transfer channel"),
        })
    }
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
        let mut cache = self.endpoint_cache.lock().unwrap();
        if let Some((checked, endpoints)) = cache.as_ref() {
            if checked.elapsed() < Duration::from_secs(2) {
                return endpoints.clone();
            }
        }
        let port = reqwest::Url::parse(&self.device.address)
            .ok()
            .and_then(|u| u.port())
            .unwrap_or(0);
        let endpoints: Vec<_> = if_addrs::get_if_addrs()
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
            .collect();
        *cache = Some((std::time::Instant::now(), endpoints.clone()));
        endpoints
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
        Ok(self.transfer_route(device, None).await?.0)
    }
    pub async fn transfer_route(
        &self,
        device: &Device,
        channel: Option<Channel>,
    ) -> Result<(String, Channel)> {
        if channel.is_none() || channel == Some(Channel::Usb) {
            if let Some(address) = self
                .temporary_routes
                .lock()
                .unwrap()
                .get(&device.id)
                .cloned()
            {
                return Ok((address, Channel::Usb));
            }
            if channel == Some(Channel::Usb) {
                bail!("USB is not connected to this device. Connect it in Lyra on your computer.");
            }
        }
        let address = self.select_network_route(device, channel).await?;
        let channel = if overlay(&address) {
            Channel::Tailscale
        } else {
            Channel::Wifi
        };
        Ok((address, channel))
    }
    pub fn source_channel(&self, peer: &str, ip: IpAddr) -> Channel {
        if overlay_ip(ip) {
            Channel::Tailscale
        } else if ip.is_loopback() && self.temporary_routes.lock().unwrap().contains_key(peer) {
            Channel::Usb
        } else {
            Channel::Wifi
        }
    }
    pub async fn network_route(&self, device: &Device) -> Result<String> {
        self.select_network_route(device, None).await
    }
    async fn select_network_route(
        &self,
        device: &Device,
        channel: Option<Channel>,
    ) -> Result<String> {
        let policy = self
            .journal
            .lock()
            .unwrap()
            .peer_networks
            .get(&device.id)
            .cloned()
            .unwrap_or_default();
        if channel == Some(Channel::Tailscale) && !policy.allow_tailscale {
            bail!("Enable Tailscale for this device in Settings on both devices.");
        }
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
        addresses.retain(|a| {
            validate_address(a).is_ok()
                && match channel {
                    Some(Channel::Wifi) => !overlay(a),
                    Some(Channel::Tailscale) => overlay(a),
                    _ => true,
                }
        });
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
                && (policy.allow_tailscale || !overlay(&cached.address))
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
        if channel != Some(Channel::Tailscale)
            && validate_address(&device.address).is_ok()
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
            if is_overlay && (!policy.allow_tailscale || channel == Some(Channel::Wifi)) {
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
                    if is_overlay && channel.is_none() {
                        self.local_routes.lock().unwrap().insert(
                            device.id.clone(),
                            LocalRoute {
                                address: address.clone(),
                                fingerprint: device.fingerprint.clone(),
                                preferred: device.address.clone(),
                                verified: std::time::Instant::now(),
                            },
                        );
                    } else {
                        self.confirm_local_route(device, &address);
                    }
                    return Ok(address);
                }
            }
        }
        if channel == Some(Channel::Tailscale) {
            bail!("This device is unreachable over Tailscale. Check both VPN connections and the device address in Settings.");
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
