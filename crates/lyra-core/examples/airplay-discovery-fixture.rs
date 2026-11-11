//! Temporary Bonjour advertisements for discovery tests. No server accepts connections.
use anyhow::Result;
use mdns_sd::{ServiceDaemon, ServiceInfo};
use std::io::{self, BufRead};

fn main() -> Result<()> {
    let daemon = ServiceDaemon::new()?;
    for (index, name) in ["Lyra discovery A", "Lyra discovery B", "Lyra discovery C"]
        .iter()
        .enumerate()
    {
        let mut properties = std::collections::HashMap::new();
        properties.insert("model", "Lyra test receiver");
        if index == 2 {
            properties.insert("fex", "gAAAAAAAAAA=");
        } else {
            properties.insert("features", "0x80");
        }
        let service = ServiceInfo::new(
            "_airplay._tcp.local.",
            name,
            &format!("lyra-discovery-{index}.local."),
            "",
            17100 + index as u16,
            properties
                .into_iter()
                .map(|(key, value)| (key.to_string(), value.to_string()))
                .collect::<std::collections::HashMap<_, _>>(),
        )?
        .enable_addr_auto();
        daemon.register(service)?;
    }
    println!("Bonjour fixtures ready");
    // EOF or a line from the test runner unregisters every advertisement.
    let _ = io::stdin().lock().lines().next();
    let stopped = daemon.shutdown()?;
    let _ = stopped.recv_timeout(std::time::Duration::from_secs(3));
    Ok(())
}
