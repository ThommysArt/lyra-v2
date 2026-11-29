use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Device {
    pub id: String,
    pub name: String,
    pub key: String,
    pub fingerprint: String,
    pub address: String,
    pub platform: String,
    #[serde(default)]
    pub endpoints: Vec<String>,
}
impl Device {
    pub fn binding(&self) -> String {
        format!("{}:{}", self.fingerprint, self.key)
    }
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Peer {
    pub device: Device,
    pub paired_at: u64,
    pub confirmed: bool,
    #[serde(default)]
    pub auto_approve_screen: bool,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Pairing {
    pub id: String,
    pub device: Device,
    pub expires: u64,
    pub approved: bool,
    pub outbound: bool,
    pub committed: bool,
}
#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Transfer {
    #[serde(default = "file_kind")]
    pub kind: String,
    pub id: String,
    pub peer_id: String,
    pub name: String,
    pub size: u64,
    pub hash: String,
    pub offset: u64,
    pub state: String,
    pub direction: String,
    pub source: Option<String>,
    pub destination: Option<String>,
    pub error: Option<String>,
    pub started_at: u64,
    #[serde(default)]
    pub bytes_per_second: f64,
    #[serde(default)]
    pub metrics: BTreeMap<String, f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub channel: Option<crate::routing::Channel>,
}
#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Journal {
    #[serde(default)]
    pub peer_sessions: BTreeMap<String, String>,
    #[serde(default)]
    pub downloads: Option<String>,
    #[serde(default)]
    pub notices: Vec<Notice>,
    pub peers: BTreeMap<String, Peer>,
    pub pairings: BTreeMap<String, Pairing>,
    pub transfers: BTreeMap<String, Transfer>,
    #[serde(default)]
    pub auto_accept: bool,
    #[serde(default)]
    pub peer_networks: BTreeMap<String, PeerNetwork>,
    #[serde(default)]
    pub file_shares: BTreeMap<String, FileShare>,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct FileShare {
    pub path: String,
    pub grant: String,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Event {
    pub seq: u64,
    pub kind: String,
    pub data: Value,
}
#[derive(Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Config {
    pub root: String,
    pub downloads: String,
    pub name: String,
    pub platform: String,
    #[serde(default)]
    pub port: u16,
    pub advertised_host: Option<String>,
    #[serde(default)]
    pub disable_discovery: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Notice {
    pub id: String,
    pub device: Device,
    pub action: String,
    pub body: Value,
}

fn file_kind() -> String {
    "file".into()
}

#[derive(Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PeerNetwork {
    #[serde(default)]
    pub allow_tailscale: bool,
    #[serde(default)]
    pub endpoints: Vec<String>,
}
