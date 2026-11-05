use lyra_core::{model::Config, Engine};
use serde_json::{json, Value};
use std::io::{self, BufRead, Write};
#[tokio::main]
async fn main() -> anyhow::Result<()> {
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
    println!("{}", json!({"ready":true,"snapshot":engine.snapshot()}));
    io::stdout().flush()?;
    for line in lines {
        let request: Value = match serde_json::from_str(&line?) {
            Ok(v) => v,
            Err(e) => {
                println!("{}", json!({"error":e.to_string()}));
                continue;
            }
        };
        let id = request["requestId"].clone();
        let result = engine.command(request).await;
        println!(
            "{}",
            match result {
                Ok(v) => json!({"requestId":id,"result":v}),
                Err(e) => json!({"requestId":id,"error":e.to_string()}),
            }
        );
        io::stdout().flush()?;
    }
    engine.stop();
    Ok(())
}
