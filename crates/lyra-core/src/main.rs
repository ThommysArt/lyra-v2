use lyra_core::{model::Config, Engine};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
fn main() -> anyhow::Result<()> {
    let workers = std::thread::available_parallelism().map_or(1, |count| count.get().min(4));
    tokio::runtime::Builder::new_multi_thread()
        .worker_threads(workers)
        .enable_all()
        .build()?
        .block_on(run())
}

async fn run() -> anyhow::Result<()> {
    let stdin = io::stdin();
    let mut lines = stdin.lock().lines();
    let init: Value = serde_json::from_str(
        &lines
            .next()
            .ok_or_else(|| anyhow::anyhow!("Expected initialization JSON on stdin"))??,
    )?;
    let config: Config = serde_json::from_value(init["config"].clone())?;
    let engine = Engine::start(
        config,
        init["masterKey"]
            .as_str()
            .ok_or_else(|| anyhow::anyhow!("Missing identity protection key"))?,
    )
    .await?;
    let snapshot = if init["deviceOnly"].as_bool() == Some(true) {
        json!({"device":engine.current_device()})
    } else {
        engine.snapshot()
    };
    println!("{}", json!({"ready":true,"snapshot":snapshot}));
    io::stdout().flush()?;
    let readers = std::sync::Arc::new(tokio::sync::Semaphore::new(8));
    for line in lines {
        let request: Value = match serde_json::from_str(&line?) {
            Ok(v) => v,
            Err(e) => {
                println!("{}", json!({"error":e.to_string()}));
                continue;
            }
        };
        let id = request["requestId"].clone();
        // Long polls and reachability checks must not head-of-line block
        // Cancel or the notifications worker. Mutations retain input order.
        if matches!(
            request["action"].as_str(),
            Some(
                "backgroundSnapshot"
                    | "checkPeerConnection"
                    | "peerCapabilities"
                    | "listRemoteFiles"
                    | "fetchRemoteFile"
            )
        ) {
            let Ok(permit) = readers.clone().try_acquire_owned() else {
                println!(
                    "{}",
                    json!({"requestId":id,"error":"Too many concurrent reads"})
                );
                continue;
            };
            let e = engine.clone();
            tokio::spawn(async move {
                let _permit = permit;
                reply(&e, request).await
            });
        } else {
            reply(&engine, request).await
        }
    }
    engine.stop();
    Ok(())
}
async fn reply(engine: &std::sync::Arc<Engine>, request: Value) {
    let id = request["requestId"].clone();
    let result = engine.command(request).await;
    println!(
        "{}",
        match result {
            Ok(v) => json!({"requestId":id,"result":v}),
            Err(e) => json!({"requestId":id,"error":e.to_string()}),
        }
    );
    let _ = io::stdout().flush();
}
