//! Route choice is based on pinned TLS reachability, never an SSID or discovery order.
use crate::{model::Device, recovery::Unreachable, wire::validate_address, Engine};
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
        if !overlay(address)
            && !self
                .temporary_routes
                .lock()
                .unwrap()
                .get(&device.id)
                .is_some_and(|a| a == address)
        {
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
        self.route_failures
            .lock()
            .unwrap()
            .insert((id.into(), address.into()), std::time::Instant::now());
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
                // Keep one last authenticated overlay hint when a peer turns its VPN off.
                if !endpoints.iter().any(|a| overlay(a)) {
                    if let Some(last) = peer.device.endpoints.iter().find(|a| overlay(a)) {
                        endpoints.push(last.clone());
                    }
                }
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
            self.network_changed.notify_waiters();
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
        // Share route selection across simultaneous chunk uploads. Re-read
        // policy and the winning cache entry after acquiring the peer lock.
        let search = self
            .route_searches
            .lock()
            .unwrap()
            .entry(device.id.clone())
            .or_default()
            .clone();
        let _guard = search.lock().await;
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
        let mut seen = std::collections::BTreeSet::new();
        addresses.retain(|a| seen.insert(a.clone()) && (!overlay(a) || policy.allow_tailscale));
        let failures = {
            let mut failed = self.route_failures.lock().unwrap();
            // Keep ordering information beyond the short cooldown. Otherwise a
            // long retry delay repeatedly puts the same dead interfaces first.
            failed.retain(|_, when| when.elapsed() < Duration::from_secs(1800));
            failed
                .iter()
                .filter(|((id, _), _)| id == &device.id)
                .map(|((_, addr), &when)| (addr.clone(), when))
                .collect::<std::collections::BTreeMap<_, _>>()
        };
        addresses.sort_by_key(|a| (failures.get(a).copied(), a != &device.address));
        let cooling = |a: &str| {
            failures
                .get(a)
                .is_some_and(|when| when.elapsed() < Duration::from_secs(8))
        };
        // Reuse recent pinned TLS success. Probing before every chunk adds
        // queueing delays to a busy link and can incorrectly abandon a working route.
        if let Some(cached) = self.local_routes.lock().unwrap().get(&device.id) {
            if cached.verified.elapsed() < Duration::from_secs(30)
                && cached.fingerprint == device.fingerprint
                && cached.preferred == device.address
                && addresses.contains(&cached.address)
                && !cooling(&cached.address)
                && (policy.allow_tailscale || !overlay(&cached.address))
            {
                return Ok(cached.address.clone());
            }
        }
        let client = self.peer_client(device)?;
        // Stagger the other local addresses and the overlay, without waiting
        // for every unreachable LAN interface to time out. Bound fan-out and
        // give each transport its own slots so a long list cannot starve it.
        use futures_util::{stream, StreamExt};
        let has_local = addresses.iter().any(|a| !overlay(a) && !cooling(a));
        let has_good = addresses.iter().any(|a| !cooling(a));
        let probe = |address: String| {
            let client = client.clone();
            let delay = if has_good && cooling(&address) {
                800
            } else if overlay(&address) && has_local {
                450
            } else if !overlay(&address) && address != device.address && has_local {
                150
            } else {
                0
            };
            async move {
                if delay > 0 {
                    tokio::time::sleep(Duration::from_millis(delay)).await
                }
                let _permit = self.probes.acquire().await.ok()?;
                if overlay(&address) && !self.allows_overlay(&device.id) {
                    return None;
                }
                match client
                    .get(format!("{address}/"))
                    .timeout(Duration::from_secs(4))
                    .send()
                    .await
                {
                    Ok(_) => Some(address),
                    Err(_) => {
                        self.route_failures
                            .lock()
                            .unwrap()
                            .insert((device.id.clone(), address), std::time::Instant::now());
                        None
                    }
                }
            }
        };
        let (vpn, lan): (Vec<_>, Vec<_>) = addresses.into_iter().partition(|a| overlay(a));
        let local = stream::iter(lan.into_iter().map(probe)).buffer_unordered(4);
        let remote = stream::iter(vpn.into_iter().map(probe)).buffer_unordered(2);
        let mut results = stream::select(local, remote);
        let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
        while let Ok(Some(found)) = tokio::time::timeout_at(deadline, results.next()).await {
            if let Some(address) = found {
                if overlay(&address) && !self.allows_overlay(&device.id) {
                    continue;
                }
                self.route_failures
                    .lock()
                    .unwrap()
                    .remove(&(device.id.clone(), address.clone()));
                if channel.is_none() {
                    self.local_routes.lock().unwrap().insert(
                        device.id.clone(),
                        LocalRoute {
                            address: address.clone(),
                            fingerprint: device.fingerprint.clone(),
                            preferred: device.address.clone(),
                            verified: std::time::Instant::now(),
                        },
                    );
                }
                return Ok(address);
            }
        }
        if channel == Some(Channel::Tailscale) {
            return Err(Unreachable("This device is unreachable over Tailscale. Check both VPN connections and the device address in Settings.").into());
        }
        Err(Unreachable("No reachable permitted endpoint. Check Wi-Fi reachability, peer address, Tailscale connection and access rules in Settings.").into())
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
