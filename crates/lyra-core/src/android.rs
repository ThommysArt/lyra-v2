use crate::{model::Config, Engine};
use jni::{
    objects::{JClass, JString},
    sys::jstring,
    JNIEnv,
};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex, OnceLock};
static RUNTIME: OnceLock<tokio::runtime::Runtime> = OnceLock::new();
static ENGINE: OnceLock<Mutex<Option<Arc<Engine>>>> = OnceLock::new();
fn runtime() -> &'static tokio::runtime::Runtime {
    RUNTIME.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .worker_threads(2)
            .enable_all()
            .build()
            .unwrap()
    })
}
fn output(env: &JNIEnv, result: anyhow::Result<Value>) -> jstring {
    let value = match result {
        Ok(v) => json!({"result":v}),
        Err(e) => json!({"error":e.to_string()}),
    };
    env.new_string(value.to_string()).unwrap().into_raw()
}
#[no_mangle]
pub extern "system" fn Java_expo_modules_lyraengine_NativeBridge_start(
    mut env: JNIEnv,
    _: JClass,
    config: JString,
    key: JString,
) -> jstring {
    let result = (|| {
        let mut current = ENGINE.get_or_init(|| Mutex::new(None)).lock().unwrap();
        if let Some(e) = current.as_ref() {
            return Ok(e.snapshot());
        }
        let config: String = env.get_string(&config)?.into();
        let key: String = env.get_string(&key)?.into();
        let config: Config = serde_json::from_str(&config)?;
        let e = runtime().block_on(Engine::start(config, &key))?;
        let snapshot = e.snapshot();
        *current = Some(e);
        Ok(snapshot)
    })();
    output(&env, result)
}
#[no_mangle]
pub extern "system" fn Java_expo_modules_lyraengine_NativeBridge_command(
    mut env: JNIEnv,
    _: JClass,
    command: JString,
) -> jstring {
    let result = (|| {
        let c: String = env.get_string(&command)?.into();
        let e = ENGINE
            .get_or_init(|| Mutex::new(None))
            .lock()
            .unwrap()
            .clone()
            .ok_or_else(|| anyhow::anyhow!("Start the background service first"))?;
        runtime().block_on(e.command(serde_json::from_str(&c)?))
    })();
    output(&env, result)
}
#[no_mangle]
pub extern "system" fn Java_expo_modules_lyraengine_NativeBridge_stop(_: JNIEnv, _: JClass) {
    if let Some(e) = ENGINE
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap()
        .take()
    {
        e.stop();
    }
}
