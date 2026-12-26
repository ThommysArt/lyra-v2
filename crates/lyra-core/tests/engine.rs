use lyra_core::{
    model::Config,
    security::{self, Signed},
    Engine,
};
use serde_json::json;
use std::sync::Arc;
async fn engine(d: &tempfile::TempDir, name: &str, key: &str) -> Arc<Engine> {
    Engine::start(
        Config {
            root: d.path().join("state").to_string_lossy().into(),
            downloads: d.path().join("files").to_string_lossy().into(),
            name: name.into(),
            platform: "test".into(),
            port: 0,
            advertised_host: Some("127.0.0.1".into()),
            disable_discovery: true,
        },
        key,
    )
    .await
    .unwrap()
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn actual_tls_pair_transfer_restart_and_rejection() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let ka = security::random_key();
    let kb = security::random_key();
    let a = engine(&da, "A", &ka).await;
    let b = engine(&db, "B", &kb).await;
    assert!(a.rpc(&b.device, "ping", json!({})).await.is_err());
    let pair = a
        .command(json!({"action":"pair","device":b.device}))
        .await
        .unwrap();
    let id = pair["id"].as_str().unwrap();
    let pending = a.journal.lock().unwrap().pairings[id].clone();
    assert!(a.finish_pair(pending).await.unwrap()["waiting"] == true);
    b.command(json!({"action":"approvePair","id":id}))
        .await
        .unwrap();
    let p = a.journal.lock().unwrap().pairings[id].clone();
    a.finish_pair(p).await.unwrap();
    assert!(a.rpc(&b.device, "ping", json!({})).await.is_ok());
    let signed = Signed::for_peer(&a.signing, &b.device.id, "ping", json!({}));
    assert!(b.verify(&signed, "ping", true).is_ok());
    assert!(b.verify(&signed, "ping", true).is_err());
    b.command(json!({"action":"setAutoAccept","enabled":true}))
        .await
        .unwrap();
    let source = da.path().join("source.bin");
    let bytes: Vec<u8> = (0..(2 * lyra_core::CHUNK + 17))
        .map(|i| (i % 251) as u8)
        .collect();
    std::fs::write(&source, &bytes).unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    a.send_file(
        b.device.clone(),
        source.to_string_lossy().into(),
        Some("received.bin".into()),
        id.clone(),
    )
    .await
    .unwrap();
    let t = b.journal.lock().unwrap().transfers[&id].clone();
    assert_eq!(t.state, "complete");
    assert_eq!(std::fs::read(t.destination.unwrap()).unwrap(), bytes);
    assert!(a.rpc(&b.device,"offer",json!({"id":uuid::Uuid::new_v4().to_string(),"name":"../escape","size":1,"hash":"0".repeat(64)})).await.is_err());
    let original = b.device.id.clone();
    b.stop();
    let b2 = engine(&db, "B", &kb).await;
    assert_eq!(original, b2.device.id);
    assert!(b2.journal.lock().unwrap().peers.contains_key(&a.device.id));
    let mut changed = b2.device.clone();
    changed.fingerprint = "0".repeat(64);
    assert!(a.rpc(&changed, "ping", json!({})).await.is_err());
    a.stop();
    b2.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn interrupted_receive_resumes_from_durable_prefix() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "A", &security::random_key()).await;
    let key = security::random_key();
    let b = engine(&db, "B", &key).await;
    let pair = a
        .command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    b.command(json!({"action":"approvePair","id":pair["id"]}))
        .await
        .unwrap();
    let p = a.journal.lock().unwrap().pairings[pair["id"].as_str().unwrap()].clone();
    a.finish_pair(p).await.unwrap();
    b.command(json!({"action":"setAutoAccept","enabled":true}))
        .await
        .unwrap();
    let bytes = vec![137u8; 5 * 1024 * 1024];
    let hash = security::digest(&bytes);
    let id = uuid::Uuid::new_v4().to_string();
    a.rpc(
        &b.device,
        "offer",
        json!({"id":id,"name":"resume.bin","size":bytes.len(),"hash":hash}),
    )
    .await
    .unwrap();
    b.receive_chunk(&a.device.id, &id, 0, &bytes[..1024 * 1024])
        .await
        .unwrap();
    b.stop();
    let b = engine(&db, "B", &key).await;
    assert_eq!(b.journal.lock().unwrap().transfers[&id].offset, 1024 * 1024);
    let path = da.path().join("source");
    std::fs::write(&path, &bytes).unwrap();
    a.send_file(
        b.device.clone(),
        path.to_string_lossy().into(),
        Some("resume.bin".into()),
        id.clone(),
    )
    .await
    .unwrap();
    let dest = b.journal.lock().unwrap().transfers[&id]
        .destination
        .clone()
        .unwrap();
    assert_eq!(std::fs::read(dest).unwrap(), bytes);
    // Revocation invalidates old pairing transactions as well as the peer record.
    b.command(json!({"action":"unpair","peerId":a.device.id}))
        .await
        .unwrap();
    assert!(a
        .rpc(&b.device, "pairCommit", json!({"id":pair["id"]}))
        .await
        .is_err());
    assert!(!b.journal.lock().unwrap().peers.contains_key(&a.device.id));
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn android_completion_waits_for_platform_destination() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "A", &security::random_key()).await;
    let b = Engine::start(
        Config {
            root: db.path().join("state").to_string_lossy().into(),
            downloads: db.path().join("files").to_string_lossy().into(),
            name: "Android save contract".into(),
            platform: "android".into(),
            port: 0,
            advertised_host: Some("127.0.0.1".into()),
            disable_discovery: true,
        },
        &security::random_key(),
    )
    .await
    .unwrap();
    let pair = a
        .command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    b.command(json!({"action":"approvePair","id":pair["id"]}))
        .await
        .unwrap();
    let p = a.journal.lock().unwrap().pairings[pair["id"].as_str().unwrap()].clone();
    a.finish_pair(p).await.unwrap();
    b.command(json!({"action":"setAutoAccept","enabled":true}))
        .await
        .unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    a.rpc(
        &b.device,
        "offer",
        json!({"id":id,"name":"empty.bin","size":0,"hash":security::digest([])}),
    )
    .await
    .unwrap();
    let sender = a.clone();
    let remote = b.device.clone();
    let tid = id.clone();
    let task =
        tokio::spawn(async move { sender.rpc(&remote, "complete", json!({"id":tid})).await });
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            if b.journal.lock().unwrap().transfers[&id].state == "finalizing" {
                break;
            }
            assert!(
                !task.is_finished(),
                "Completion returned before platform save"
            );
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .expect("Receiver did not reach platform save");
    assert!(!task.is_finished());
    let staging = b.journal.lock().unwrap().transfers[&id]
        .destination
        .clone()
        .unwrap();
    assert!(staging.ends_with(".part"));
    assert!(std::path::Path::new(&staging).exists());
    b.command(json!({"action":"finalizeReceive","id":id,"destination":"content://downloads/test"}))
        .await
        .unwrap();
    assert!(task.await.unwrap().is_ok());
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn repeated_pair_restart_and_duplicate_commit_preserve_identity() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "A", &security::random_key()).await;
    let kb = security::random_key();
    let mut b = engine(&db, "B", &kb).await;
    let identity = b.device.id.clone();
    for _ in 0..100 {
        let pair = a
            .command(json!({"action":"pair","invite":b.invite()}))
            .await
            .unwrap();
        let id = pair["id"].as_str().unwrap();
        let p = a.journal.lock().unwrap().pairings[id].clone();
        b.command(json!({"action":"approvePair","id":id}))
            .await
            .unwrap();
        a.finish_pair(p.clone()).await.unwrap();
        // The receiver can commit and restart before its acknowledgement reaches the sender.
        b.stop();
        b = engine(&db, "B", &kb).await;
        assert_eq!(b.device.id, identity);
        assert!(b.journal.lock().unwrap().peers[&a.device.id].confirmed);
        a.rpc(&b.device, "pairCommit", json!({"id":id}))
            .await
            .unwrap();
        a.command(json!({"action":"unpair","peerId":b.device.id}))
            .await
            .unwrap();
        b.command(json!({"action":"unpair","peerId":a.device.id}))
            .await
            .unwrap();
        assert!(a.finish_pair(p).await.is_err());
        assert!(a.journal.lock().unwrap().peers.is_empty());
    }
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn native_viewer_capabilities_require_pairing_and_are_single_use() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "sender", &security::random_key()).await;
    let b = engine(&db, "viewer", &security::random_key()).await;
    let session = uuid::Uuid::new_v4().to_string();
    assert!(b.prepare_screen(&a.device.id, &session).is_err());
    let request = a
        .command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    b.command(json!({"action":"approvePair","id":request["id"]}))
        .await
        .unwrap();
    for _ in 0..100 {
        if b.journal
            .lock()
            .unwrap()
            .peers
            .get(&a.device.id)
            .is_some_and(|p| p.confirmed)
        {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    // An explicit USB screen choice must not fall back to the reachable network.
    let screen_target = json!({"fingerprint": b.device.fingerprint,
        "url": format!("{}/screen-upload/{}", b.device.address, "a".repeat(64)), "connection":"usb"});
    assert!(a
        .command(
            json!({"action":"resolveScreenTarget", "peerId":b.device.id, "target":screen_target})
        )
        .await
        .is_err());
    a.temporary_routes
        .lock()
        .unwrap()
        .insert(b.device.id.clone(), "https://127.0.0.1:1".into());
    let usb = a
        .command(
            json!({"action":"resolveScreenTarget", "peerId":b.device.id, "target":screen_target}),
        )
        .await
        .unwrap();
    assert!(usb["url"]
        .as_str()
        .unwrap()
        .starts_with("https://127.0.0.1:1/screen-upload/"));
    let mut network_target = screen_target.clone();
    network_target["connection"] = json!("network");
    let network = a
        .command(
            json!({"action":"resolveScreenTarget", "peerId":b.device.id, "target":network_target}),
        )
        .await
        .unwrap();
    assert!(network["url"]
        .as_str()
        .unwrap()
        .starts_with(&format!("{}/screen-upload/", b.device.address)));
    a.temporary_routes.lock().unwrap().remove(&b.device.id);
    let target = b.prepare_screen(&a.device.id, &session).unwrap();
    let client = security::client(&b.device.fingerprint).unwrap();
    let invalid = format!("{}/screen-view/invalid", b.current_device().address);
    assert_eq!(client.get(invalid).send().await.unwrap().status(), 403);
    let view = target["viewUrl"].as_str().unwrap();
    let first = client.get(view).send().await.unwrap();
    assert!(first.status().is_success());
    assert_eq!(client.get(view).send().await.unwrap().status(), 403);
    b.close_screen(&session);
    drop(first);
    assert_eq!(
        client
            .post(target["url"].as_str().unwrap())
            .body("frame")
            .send()
            .await
            .unwrap()
            .status(),
        403
    );
    a.stop();
    b.stop();
}

#[cfg(unix)]
#[tokio::test(flavor = "current_thread")]
async fn owns_granted_source_before_returning_to_the_platform() {
    use std::io::Write;
    use std::os::fd::AsRawFd;
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "source", &security::random_key()).await;
    let b = engine(&db, "destination", &security::random_key()).await;
    let request = a
        .command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    let id = request["id"].as_str().unwrap();
    b.command(json!({"action":"approvePair","id":id}))
        .await
        .unwrap();
    let pair = a.journal.lock().unwrap().pairings[id].clone();
    a.finish_pair(pair).await.unwrap();
    b.command(json!({"action":"setAutoAccept","enabled":true}))
        .await
        .unwrap();
    let mut source = tempfile::tempfile().unwrap();
    let bytes = vec![0x5a; 1024 * 1024];
    source.write_all(&bytes).unwrap();
    let path = format!("/proc/self/fd/{}", source.as_raw_fd());
    let sent = a
        .command(json!({"action":"send","peerId":b.device.id,"path":path,"name":"granted.bin"}))
        .await
        .unwrap();
    drop(source);
    let id = sent["id"].as_str().unwrap();
    for _ in 0..200 {
        if a.journal
            .lock()
            .unwrap()
            .transfers
            .get(id)
            .is_some_and(|t| t.state == "complete")
        {
            break;
        }
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
    }
    assert_eq!(a.journal.lock().unwrap().transfers[id].state, "complete");
    let destination = b.journal.lock().unwrap().transfers[id]
        .destination
        .clone()
        .unwrap();
    assert_eq!(std::fs::read(destination).unwrap(), bytes);
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn qr_pairs_without_code_and_remote_revocation_is_delivered() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "A", &security::random_key()).await;
    let b = engine(&db, "B", &security::random_key()).await;
    let pair = a
        .command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    let p = a.journal.lock().unwrap().pairings[pair["id"].as_str().unwrap()].clone();
    assert!(b.journal.lock().unwrap().pairings[&p.id].approved);
    a.finish_pair(p).await.unwrap();
    assert!(a.snapshot()["pairings"].as_array().unwrap().is_empty());
    assert!(b.snapshot()["pairings"].as_array().unwrap().is_empty());
    a.command(json!({"action":"unpair","peerId":b.device.id}))
        .await
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            if b.snapshot()["peers"].as_array().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert!(b.rpc(&a.device, "ping", json!({})).await.is_err());
    a.stop();
    b.stop();
}
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rejected_discovery_request_clears_both_devices() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "A", &security::random_key()).await;
    let b = engine(&db, "B", &security::random_key()).await;
    let pair = a
        .command(json!({"action":"pair","device":b.device}))
        .await
        .unwrap();
    let id = pair["id"].as_str().unwrap();
    assert!(!b.journal.lock().unwrap().pairings[id].approved);
    b.command(json!({"action":"rejectPair","id":id}))
        .await
        .unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        loop {
            if a.snapshot()["pairings"].as_array().unwrap().is_empty() {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        }
    })
    .await
    .unwrap();
    assert!(a.snapshot()["peers"].as_array().unwrap().is_empty());
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn custom_download_folder_survives_restart() {
    let root = tempfile::tempdir().unwrap();
    let key = security::random_key();
    let a = engine(&root, "A", &key).await;
    let folder = root.path().join("chosen");
    a.command(json!({"action":"setDownloads","path":folder}))
        .await
        .unwrap();
    assert_eq!(a.snapshot()["downloads"], folder.to_string_lossy().as_ref());
    a.stop();
    let restarted = engine(&root, "A", &key).await;
    assert_eq!(restarted.download_dir(), folder.to_string_lossy());
    restarted.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn stopped_engine_cannot_overwrite_its_replacement() {
    let root = tempfile::tempdir().unwrap();
    let key = security::random_key();
    let previous = engine(&root, "A", &key).await;
    previous.stop();
    let replacement = engine(&root, "A", &key).await;
    replacement
        .command(json!({"action":"setAutoAccept","enabled":true}))
        .await
        .unwrap();
    previous.journal.lock().unwrap().auto_accept = false;
    assert!(previous.save().is_err());
    replacement.stop();
    let restarted = engine(&root, "A", &key).await;
    assert_eq!(restarted.snapshot()["autoAccept"], true);
    assert_eq!(restarted.device.id, previous.device.id);
    restarted.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn declined_transfer_reaches_the_sender_and_stays_cancelled() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "A", &security::random_key()).await;
    let b = engine(&db, "B", &security::random_key()).await;
    a.command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    let source = da.path().join("offered.bin");
    std::fs::write(&source, vec![7_u8; 128 * 1024]).unwrap();
    let result = a
        .command(json!({"action":"send","peerId":b.device.id,"path":source}))
        .await
        .unwrap();
    let id = result["id"].as_str().unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while b.snapshot()["transfers"].as_array().unwrap().is_empty() {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    b.command(json!({"action":"cancel","id":id})).await.unwrap();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while a.journal.lock().unwrap().transfers[id].state != "cancelled" {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    tokio::time::sleep(std::time::Duration::from_millis(600)).await;
    assert_eq!(a.journal.lock().unwrap().transfers[id].state, "cancelled");
    assert_eq!(b.journal.lock().unwrap().transfers[id].state, "cancelled");
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn duplicate_chunk_is_idempotent_and_text_kind_is_preserved() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "A", &security::random_key()).await;
    let b = engine(&db, "B", &security::random_key()).await;
    a.command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    let bytes = b"Some shared text";
    let id = uuid::Uuid::new_v4().to_string();
    b.command(json!({"action":"setAutoAccept","enabled":true}))
        .await
        .unwrap();
    a.rpc(&b.device,"offer",json!({"id":id,"name":"Text.txt","kind":"text","size":bytes.len(),"hash":security::digest(bytes)})).await.unwrap();
    let first = b.receive_chunk(&a.device.id, &id, 0, bytes).await.unwrap();
    let duplicate = b.receive_chunk(&a.device.id, &id, 0, bytes).await.unwrap();
    assert_eq!(first["offset"], duplicate["offset"]);
    assert_eq!(duplicate["duplicate"], true);
    assert!(b
        .receive_chunk(&a.device.id, &id, 0, b"Different text!!")
        .await
        .is_err());
    b.complete_receive(&a.device.id, &id).await.unwrap();
    let t = b.journal.lock().unwrap().transfers[&id].clone();
    assert_eq!(t.kind, "text");
    assert_eq!(std::fs::read(t.destination.unwrap()).unwrap(), bytes);
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn network_policy_persists_and_alternate_local_endpoint_reconnects() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let ka = security::random_key();
    let kb = security::random_key();
    let a = engine(&da, "A", &ka).await;
    let b = engine(&db, "B", &kb).await;
    a.command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    assert!(!a.allows_overlay(&b.device.id));
    assert!(a
        .check_source(&b.device.id, "100.83.145.32".parse().unwrap())
        .is_err());
    assert!(!a.journal.lock().unwrap().peers[&b.device.id].auto_approve_screen);
    a.command(json!({"action":"setScreenApproval","peerId":b.device.id,"enabled":true}))
        .await
        .unwrap();
    let original = a.device.id.clone();
    a.command(json!({"action":"setPeerNetwork","peerId":b.device.id,"allowTailscale":true,"endpoints":[b.device.address]})).await.unwrap();
    assert!(a
        .check_source(&b.device.id, "100.83.145.32".parse().unwrap())
        .is_ok());
    a.command(
        json!({"action":"setPeerAddress","peerId":b.device.id,"address":"https://127.0.0.1:1"}),
    )
    .await
    .unwrap();
    assert!(!a
        .route(&a.peer(&b.device.id).unwrap())
        .await
        .unwrap()
        .starts_with("https://100."));
    assert!(a
        .rpc(&a.peer(&b.device.id).unwrap(), "ping", json!({}))
        .await
        .is_ok());
    // Malformed/public endpoints cannot change the saved policy.
    assert!(a.command(json!({"action":"setPeerNetwork","peerId":b.device.id,"allowTailscale":false,"endpoints":["https://8.8.8.8:443"]})).await.is_err());
    a.stop();
    let a2 = engine(&da, "A", &ka).await;
    assert_eq!(a2.device.id, original);
    assert!(a2.allows_overlay(&b.device.id));
    assert!(a2.journal.lock().unwrap().peers[&b.device.id].auto_approve_screen);
    assert_eq!(
        a2.journal.lock().unwrap().peer_networks[&b.device.id].endpoints,
        vec![b.device.address.clone()]
    );
    assert!(!a2
        .route(&a2.peer(&b.device.id).unwrap())
        .await
        .unwrap()
        .starts_with("https://100."));
    a2.command(json!({"action":"setPeerNetwork","peerId":b.device.id,"allowTailscale":false,"endpoints":["https://100.83.145.32:1"]})).await.unwrap();
    a2.command(
        json!({"action":"setPeerAddress","peerId":b.device.id,"address":"https://127.0.0.1:1"}),
    )
    .await
    .unwrap();
    // Learned local endpoints still win; stale/unreachable overlays never displace them.
    assert!(!a2
        .route(&a2.peer(&b.device.id).unwrap())
        .await
        .unwrap()
        .starts_with("https://100."));
    let mut wrong = b.device.clone();
    wrong.fingerprint = "0".repeat(64);
    assert!(a2.route(&wrong).await.is_err());
    a2.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn disabled_overlay_is_never_probed_and_enabled_failure_is_bounded() {
    let dir = tempfile::tempdir().unwrap();
    let a = engine(&dir, "A", &security::random_key()).await;
    let mut unreachable = a.device.clone();
    unreachable.id = "unreachable-test-peer".into();
    unreachable.address = "https://100.64.0.1:9".into();
    unreachable.endpoints.clear();
    let start = std::time::Instant::now();
    assert!(a.route(&unreachable).await.is_err());
    assert!(start.elapsed() < std::time::Duration::from_millis(250));
    a.journal.lock().unwrap().peer_networks.insert(
        unreachable.id.clone(),
        lyra_core::model::PeerNetwork {
            allow_tailscale: true,
            endpoints: vec![],
        },
    );
    let start = std::time::Instant::now();
    assert!(a.route(&unreachable).await.is_err());
    assert!(start.elapsed() < std::time::Duration::from_secs(5));
    a.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn network_route_accepts_slow_pinned_tls_without_using_usb() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "A", &security::random_key()).await;
    let b = engine(&db, "B", &security::random_key()).await;
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("https://{}", listener.local_addr().unwrap());
    let upstream = b.device.address.trim_start_matches("https://").to_owned();
    let proxy = tokio::spawn(async move {
        loop {
            let (mut incoming, _) = listener.accept().await.unwrap();
            let upstream = upstream.clone();
            tokio::spawn(async move {
                tokio::time::sleep(std::time::Duration::from_millis(1500)).await;
                if let Ok(mut outgoing) = tokio::net::TcpStream::connect(upstream).await {
                    let _ = tokio::io::copy_bidirectional(&mut incoming, &mut outgoing).await;
                }
            });
        }
    });
    let mut peer = b.device.clone();
    peer.address = address.clone();
    peer.endpoints.clear();
    a.temporary_routes
        .lock()
        .unwrap()
        .insert(peer.id.clone(), b.device.address.clone());
    assert_eq!(a.network_route(&peer).await.unwrap(), address);
    // A longer deadline must not bypass the paired certificate pin.
    peer.fingerprint = "0".repeat(64);
    assert!(a.network_route(&peer).await.is_err());
    proxy.abort();
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn playback_original_ranges_approval_control_and_revocation() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "Source", &security::random_key()).await;
    let b = engine(&db, "Player", &security::random_key()).await;
    let pair = a
        .command(json!({"action":"pair","device":b.device}))
        .await
        .unwrap();
    let pair_id = pair["id"].as_str().unwrap();
    b.command(json!({"action":"approvePair","id":pair_id}))
        .await
        .unwrap();
    let p = a.journal.lock().unwrap().pairings[pair_id].clone();
    a.finish_pair(p).await.unwrap();
    let path = da.path().join("movie.mp4");
    let original: Vec<u8> = (0..200000).map(|i| (i % 251) as u8).collect();
    std::fs::write(&path, &original).unwrap();
    let offer=a.command(json!({"action":"playbackStart","peerId":b.device.id,"title":"movie.mp4","source":{"kind":"peer-media","path":path}})).await.unwrap();
    let id = offer["id"].as_str().unwrap();
    let pending = b.snapshot();
    assert_eq!(pending["playback"][0]["status"], "incoming");
    assert!(pending["playback"][0]["url"].is_null());
    assert!(pending["playback"][0]["source"].is_null());
    assert!(b
        .command(json!({"action":"playbackControl","id":id,"command":"play"}))
        .await
        .is_err());
    b.command(json!({"action":"playbackAccept","id":id}))
        .await
        .unwrap();
    let ready = b.snapshot();
    let url = ready["playback"][0]["url"].as_str().unwrap();
    let client = reqwest::Client::new();
    let response = client
        .get(url)
        .header("Range", "bytes=123-9999")
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), 206);
    assert_eq!(response.headers()["content-range"], "bytes 123-9999/200000");
    assert_eq!(
        response.bytes().await.unwrap().as_ref(),
        &original[123..10000]
    );
    let response = client.head(url).send().await.unwrap();
    assert_eq!(
        response.headers()["content-length"],
        original.len().to_string()
    );
    assert_eq!(
        client
            .get(url)
            .header("Range", "bytes=200000-")
            .send()
            .await
            .unwrap()
            .status(),
        416
    );
    a.command(json!({"action":"playbackControl","id":id,"command":"seek","position":42}))
        .await
        .unwrap();
    let state = b.snapshot();
    assert_eq!(state["playback"][0]["position"], 42.0);
    assert_eq!(state["playback"][0]["command"], "seek");
    assert!(
        b.command(
            json!({"action":"playbackReport","id":id,"status":"playing","position":0,"revision":1})
        )
        .await
        .unwrap()["stale"]
            == true
    );
    let revision = state["playback"][0]["revision"].clone();
    b.command(json!({"action":"playbackReport","id":id,"status":"playing","position":42,"duration":120,"revision":revision})).await.unwrap();
    assert_eq!(a.snapshot()["playback"][0]["status"], "playing");
    a.command(json!({"action":"playbackControl","id":id,"command":"volume","volume":0.3}))
        .await
        .unwrap();
    assert_eq!(b.snapshot()["playback"][0]["volume"], 0.3);
    b.revoke(&a.device.id, false);
    assert_eq!(client.get(url).send().await.unwrap().status(), 403);
    assert!(b.snapshot()["playback"].as_array().unwrap().is_empty());
    a.stop();
    b.stop();
}

async fn playback_stress_pair() -> (
    tempfile::TempDir,
    tempfile::TempDir,
    Arc<Engine>,
    Arc<Engine>,
) {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "Stress source", &security::random_key()).await;
    let b = engine(&db, "Stress player", &security::random_key()).await;
    let pair = a
        .command(json!({"action":"pair","device":b.device}))
        .await
        .unwrap();
    let id = pair["id"].as_str().unwrap();
    b.command(json!({"action":"approvePair","id":id}))
        .await
        .unwrap();
    let pending = a.journal.lock().unwrap().pairings[id].clone();
    a.finish_pair(pending).await.unwrap();
    (da, db, a, b)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn playback_stress_reordered_controls_and_atomic_validation() {
    let (da, _db, a, b) = playback_stress_pair().await;
    let path = da.path().join("stress.mp4");
    std::fs::write(&path, b"original media").unwrap();
    let offer=a.command(json!({"action":"playbackStart","peerId":b.device.id,"source":{"kind":"peer-media","path":path}})).await.unwrap();
    let id = offer["id"].as_str().unwrap();
    b.command(json!({"action":"playbackAccept","id":id}))
        .await
        .unwrap();
    for burst in 0..100 {
        let seq = 10 * burst + 10;
        b.playback_remote_control(
            &a.device.id,
            &json!({"sessionId":id,"seq":seq,"command":"play"}),
        )
        .unwrap();
        b.playback_remote_control(
            &a.device.id,
            &json!({"sessionId":id,"seq":seq-1,"command":"seek","position":burst as f64}),
        )
        .unwrap();
        b.playback_remote_control(
            &a.device.id,
            &json!({"sessionId":id,"seq":seq-2,"command":"volume","volume":0.25}),
        )
        .unwrap();
        b.playback_remote_control(
            &a.device.id,
            &json!({"sessionId":id,"seq":seq-3,"command":"pause"}),
        )
        .unwrap();
        let s = b.snapshot()["playback"][0].clone();
        assert_eq!(s["position"], burst as f64, "Reordered seek was lost");
        assert_eq!(s["volume"], 0.25, "Reordered volume was lost");
        assert_eq!(s["playWhenReady"], true, "Older pause undid newer play");
        assert_eq!(s["seekPosition"], burst as f64);
        assert!(s["seekRevision"].as_u64().unwrap() > 0);
    }
    assert!(b
        .playback_remote_control(
            &a.device.id,
            &json!({"sessionId":id,"seq":9999,"command":"seek","position":-1})
        )
        .is_err());
    b.playback_remote_control(
        &a.device.id,
        &json!({"sessionId":id,"seq":1001,"command":"pause"}),
    )
    .unwrap();
    assert_eq!(
        b.snapshot()["playback"][0]["playWhenReady"],
        false,
        "Invalid control poisoned sequence tracking"
    );
    let before = a.snapshot()["playback"][0].clone();
    assert!(a
        .playback_state(
            &b.device.id,
            &json!({"sessionId":id,"revision":9999,"status":"playing","position":-1})
        )
        .is_err());
    assert_eq!(
        a.snapshot()["playback"][0],
        before,
        "Invalid player state partially mutated a session"
    );
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn playback_stress_session_churn_and_parallel_ranges() {
    let (da, _db, a, b) = playback_stress_pair().await;
    let path = da.path().join("stress.mp4");
    let data: Vec<u8> = (0..4 * 1024 * 1024).map(|i| (i % 251) as u8).collect();
    std::fs::write(&path, &data).unwrap();
    let client = reqwest::Client::new();
    for cycle in 0..100 {
        let offer=a.command(json!({"action":"playbackStart","peerId":b.device.id,"source":{"kind":"peer-media","path":path}})).await.unwrap_or_else(|e|panic!("Start failed after {cycle} completed sessions: {e}"));
        let id = offer["id"].as_str().unwrap();
        b.command(json!({"action":"playbackAccept","id":id}))
            .await
            .unwrap();
        let url = b.snapshot()["playback"]
            .as_array()
            .unwrap()
            .iter()
            .find(|s| s["id"] == id)
            .unwrap()["url"]
            .as_str()
            .unwrap()
            .to_owned();
        if cycle % 10 == 0 {
            let mut tasks = tokio::task::JoinSet::new();
            for n in 0..32 {
                let c = client.clone();
                let u = url.clone();
                tasks.spawn(async move {
                    let start = n * 8192;
                    let r = c
                        .get(u)
                        .header("Range", format!("bytes={start}-{}", start + 262143))
                        .send()
                        .await
                        .unwrap();
                    assert_eq!(r.status(), 206);
                    (start, r.bytes().await.unwrap())
                });
            }
            while let Some(result) = tasks.join_next().await {
                let (start, bytes) = result.unwrap();
                assert_eq!(&bytes[..], &data[start..start + 262144]);
            }
        }
        b.command(json!({"action":"playbackControl","id":id,"command":"stop"}))
            .await
            .unwrap();
        assert_eq!(client.get(&url).send().await.unwrap().status(), 403);
        b.command(json!({"action":"playbackControl","id":id,"command":"stop"}))
            .await
            .unwrap();
    }
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn playback_stress_offline_stop_revokes_resources_and_extreme_revision_is_rejected() {
    let (da, _db, a, b) = playback_stress_pair().await;
    let path = da.path().join("stress.mp4");
    std::fs::write(&path, b"private media").unwrap();
    let offer=a.command(json!({"action":"playbackStart","peerId":b.device.id,"source":{"kind":"peer-media","path":path}})).await.unwrap();
    let id = offer["id"].as_str().unwrap();
    b.command(json!({"action":"playbackAccept","id":id}))
        .await
        .unwrap();
    assert!(a
        .playback_state(
            &b.device.id,
            &json!({"sessionId":id,"revision":u64::MAX,"status":"playing"})
        )
        .is_err());
    assert_eq!(a.playback.lock().unwrap().resources.len(), 1);
    let port = reqwest::Url::parse(&b.device.address)
        .unwrap()
        .port()
        .unwrap();
    b.stop();
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while tokio::net::TcpStream::connect(("127.0.0.1", port))
            .await
            .is_ok()
        {
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
    })
    .await
    .unwrap();
    a.command(json!({"action":"playbackControl","id":id,"command":"stop"}))
        .await
        .unwrap();
    assert!(a.playback.lock().unwrap().resources.is_empty());
    assert!(a.snapshot()["playback"]
        .as_array()
        .unwrap()
        .iter()
        .all(|s| s["status"] == "stopped"));
    // A receiver that reconnects after the source discarded its stopped session
    // must learn that playback was revoked, rather than continue from cached data.
    a.playback.lock().unwrap().sessions.clear();
    let revision = b.snapshot()["playback"][0]["revision"].clone();
    b.command(json!({"action":"playbackReport","id":id,"status":"playing","position":1,"duration":30,"revision":revision})).await.unwrap();
    assert_eq!(b.snapshot()["playback"][0]["status"], "stopped");
    a.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn playback_stress_revocation_interrupts_an_existing_media_response() {
    let (da, _db, a, b) = playback_stress_pair().await;
    let path = da.path().join("large.mp4");
    std::fs::File::create(&path)
        .unwrap()
        .set_len(64 * 1024 * 1024)
        .unwrap();
    let offer=a.command(json!({"action":"playbackStart","peerId":b.device.id,"source":{"kind":"peer-media","path":path}})).await.unwrap();
    let id = offer["id"].as_str().unwrap();
    b.command(json!({"action":"playbackAccept","id":id}))
        .await
        .unwrap();
    let url = b.snapshot()["playback"][0]["url"]
        .as_str()
        .unwrap()
        .to_owned();
    let client = reqwest::Client::new();
    let mut response = client.get(&url).send().await.unwrap();
    assert_eq!(response.status(), 200);
    let mut received = response.chunk().await.unwrap().unwrap().len();
    b.revoke(&a.device.id, false);
    tokio::time::timeout(std::time::Duration::from_secs(5), async {
        while let Ok(Some(chunk)) = response.chunk().await {
            received += chunk.len();
        }
    })
    .await
    .unwrap();
    assert!(
        received < 64 * 1024 * 1024,
        "Revoked receiver consumed the entire existing response: {received} bytes"
    );
    assert_eq!(client.get(url).send().await.unwrap().status(), 403);
    a.stop();
    b.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn remote_files_browse_by_default_and_enforce_path_and_peer_access() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let dc = tempfile::tempdir().unwrap();
    let phone = engine(&da, "Phone", &security::random_key()).await;
    let desktop_key = security::random_key();
    let desktop = engine(&db, "Desktop", &desktop_key).await;
    let other = engine(&dc, "Other", &security::random_key()).await;
    for client in [&phone, &other] {
        client
            .command(json!({"action":"pair","invite":desktop.invite()}))
            .await
            .unwrap();
    }
    let list = |device: &Engine| {
        json!({
            "action":"listRemoteFiles","peerId":device.device.id,"path":[],"channel":"wifi"
        })
    };
    assert!(phone.command(list(&desktop)).await.is_ok());
    let root = db.path().join("Shared");
    let nested = root.join("Images");
    std::fs::create_dir_all(&nested).unwrap();
    let image = vec![123; 200 * 1024];
    std::fs::write(nested.join("photo.png"), &image).unwrap();
    let private = db.path().join("outside.txt");
    std::fs::write(&private, "private").unwrap();
    std::fs::write(root.join(".hidden"), "hidden").unwrap();
    #[cfg(unix)]
    std::os::unix::fs::symlink(&private, root.join("outside.txt")).unwrap();
    for index in 0..100 {
        std::fs::write(root.join(format!("file-{index:03}")), "test").unwrap();
    }
    std::fs::create_dir(db.path().join("etc")).unwrap();
    std::fs::write(db.path().join("etc/private.txt"), b"protected").unwrap();
    let top = phone.command(list(&desktop)).await.unwrap();
    let names = top["entries"].as_array().unwrap();
    assert!(names.iter().any(|entry| entry["name"] == "Shared"));
    assert!(!names.iter().any(|entry| entry["name"] == "etc"));
    let grant = top["grant"].clone();
    assert!(other.command(list(&desktop)).await.is_ok());
    let mut folder = list(&desktop);
    folder["path"] = json!(["Shared"]);
    folder["grant"] = grant.clone();
    let page = phone.command(folder.clone()).await.unwrap();
    assert_eq!(page["channel"], "wifi");
    assert_eq!(page["entries"].as_array().unwrap().len(), 100);
    assert_eq!(page["entries"][0]["name"], "Images");
    let mut next = folder;
    next["after"] = page["next"].clone();
    next["grant"] = grant.clone();
    let last = phone.command(next).await.unwrap();
    assert_eq!(last["entries"].as_array().unwrap().len(), 1);
    assert_eq!(last["entries"][0]["name"], "file-099");
    assert!(last["next"].is_null());

    let download = da.path().join("photo.png");
    let mut fetch = json!({
        "action":"fetchRemoteFile","peerId":desktop.device.id,"path":["Shared","Images","photo.png"],
        "grant":grant,"destination":download,"channel":"wifi","image":true,
    });
    assert_eq!(
        phone.command(fetch.clone()).await.unwrap()["channel"],
        "wifi"
    );
    assert_eq!(std::fs::read(&download).unwrap(), image);
    std::fs::remove_file(&download).unwrap();

    let client = security::client(&desktop.device.fingerprint).unwrap();
    for invalid in [
        json!(["..", "outside.txt"]),
        json!(["Shared", "outside.txt"]),
        json!(["Shared", ".hidden"]),
        json!(["etc", "private.txt"]),
    ] {
        let signed = Signed::for_peer(
            &phone.signing,
            &desktop.device.id,
            "filesRead",
            json!({"path":invalid,"grant":grant,"max":u64::MAX}),
        );
        let response = client
            .post(format!("{}/files/read", desktop.device.address))
            .json(&signed)
            .send()
            .await
            .unwrap();
        assert!(!response.status().is_success());
    }
    fetch["channel"] = json!("usb");
    assert!(phone.command(fetch.clone()).await.is_err());
    fetch["channel"] = json!("tailscale");
    assert!(phone
        .command(fetch.clone())
        .await
        .unwrap_err()
        .to_string()
        .contains("Enable Tailscale"));

    if let Ok(ip) = std::env::var("LYRA_TEST_TAILSCALE_IPV4") {
        let port = reqwest::Url::parse(&desktop.device.address)
            .unwrap()
            .port()
            .unwrap();
        desktop.command(json!({
            "action":"setPeerNetwork","peerId":phone.device.id,"allowTailscale":true,"endpoints":[]
        })).await.unwrap();
        phone
            .command(json!({
                "action":"setPeerNetwork","peerId":desktop.device.id,"allowTailscale":true,
                "endpoints":[format!("https://{ip}:{port}")]
            }))
            .await
            .unwrap();
        let mut over_overlay = list(&desktop);
        over_overlay["channel"] = json!("tailscale");
        assert_eq!(
            phone.command(over_overlay.clone()).await.unwrap()["channel"],
            "tailscale"
        );
        assert_eq!(
            phone.command(fetch.clone()).await.unwrap()["channel"],
            "tailscale"
        );
        assert_eq!(std::fs::read(&download).unwrap(), image);
        std::fs::remove_file(&download).unwrap();
        desktop.command(json!({
            "action":"setPeerNetwork","peerId":phone.device.id,"allowTailscale":false,"endpoints":[]
        })).await.unwrap();
        assert!(phone
            .command(over_overlay)
            .await
            .unwrap_err()
            .to_string()
            .contains("Tailscale is disabled"));
    }

    desktop.stop();
    let restarted = engine(&db, "Desktop", &desktop_key).await;
    phone
        .command(json!({
            "action":"setPeerAddress","peerId":desktop.device.id,"address":restarted.device.address
        }))
        .await
        .unwrap();
    assert_eq!(
        phone.command(list(&restarted)).await.unwrap()["grant"],
        grant
    );
    restarted
        .command(json!({
            "action":"setFileAccess","peerId":phone.device.id,"enabled":false
        }))
        .await
        .unwrap();
    assert!(phone.command(list(&restarted)).await.is_err());
    other
        .command(json!({
            "action":"setPeerAddress","peerId":desktop.device.id,"address":restarted.device.address
        }))
        .await
        .unwrap();
    let mut other_request = list(&restarted);
    other_request["grant"] = grant.clone();
    assert!(other.command(other_request).await.is_err());
    fetch["channel"] = json!("wifi");
    assert!(phone.command(fetch).await.is_err());
    assert!(!download.exists());
    restarted
        .command(json!({
            "action":"setFileAccess","peerId":phone.device.id,"enabled":true
        }))
        .await
        .unwrap();
    assert!(phone.command(list(&restarted)).await.is_ok());
    phone.stop();
    restarted.stop();
    other.stop();
}

#[tokio::test]
async fn dashboard_and_history_keep_independent_cursors() {
    let dir = tempfile::tempdir().unwrap();
    let key = security::random_key();
    let local = engine(&dir, "Local", &key).await;
    for (number, state, direction) in [
        (1, "offered", "receive"),
        (2, "paused", "send"),
        (3, "complete", "receive"),
    ] {
        let id = uuid::Uuid::new_v4().to_string();
        let transfer = serde_json::from_value(json!({
            "id":id,"peerId":"fixture","name":format!("File {number}"),"size":1,
            "hash":"","offset":0,"state":state,"direction":direction,"startedAt":number,
            "bytesPerSecond":0,"metrics":{}
        }))
        .unwrap();
        local.journal.lock().unwrap().transfers.insert(id, transfer);
    }
    local.save().unwrap();
    local.event("first", json!({}));
    let dashboard = local.command(json!({"action":"dashboard"})).await.unwrap();
    assert!(dashboard.get("transfers").is_none());
    assert_eq!(dashboard["events"][0]["kind"], "first");
    let history = local
        .command(json!({"action":"transferHistory","limit":2}))
        .await
        .unwrap();
    assert_eq!(history["total"], 3);
    assert_eq!(history["transfers"].as_array().unwrap().len(), 2);
    assert_eq!(history["transfers"][0]["state"], "offered");
    assert_eq!(history["transfers"][1]["state"], "paused");
    assert!(local.command(json!({
        "action":"transferHistory","limit":2,"instance":history["instance"],"revision":history["revision"]
    })).await.unwrap().is_null());
    local.event("second", json!({}));
    let request = json!({
        "action":"dashboard","instance":dashboard["instance"],"afterEvent":dashboard["events"][0]["seq"]
    });
    let dashboard_delta = local.command(request.clone()).await.unwrap();
    assert_eq!(dashboard_delta["events"].as_array().unwrap().len(), 1);
    assert_eq!(dashboard_delta["events"][0]["kind"], "second");
    assert_eq!(local.snapshot()["transfers"].as_array().unwrap().len(), 3);
    local.stop();
    let restarted = engine(&dir, "Local", &key).await;
    restarted.event("after restart", json!({}));
    let dashboard = restarted.command(request).await.unwrap();
    assert_eq!(dashboard["events"][0]["kind"], "after restart");
    restarted.stop();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn offline_send_wakes_on_endpoint_change_and_has_one_owner() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let key = security::random_key();
    let a = engine(&da, "Phone", &key).await;
    let desktop_key = security::random_key();
    let b = engine(&db, "Desktop", &desktop_key).await;
    a.command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    b.command(json!({"action":"setAutoAccept","enabled":true}))
        .await
        .unwrap();
    let path = da.path().join("offline.bin");
    std::fs::write(&path, b"survives reconnection").unwrap();
    let change =
        |address: &str| json!({"action":"setPeerAddress","peerId":b.device.id,"address":address});
    // Stop the real receiver so an authenticated heartbeat cannot teach the
    // sender a working address during the simulated outage. Accept and close
    // loopback connections to avoid platform-specific closed-port backoff.
    b.stop();
    let offline = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = format!("https://{}", offline.local_addr().unwrap());
    let reject = tokio::spawn(async move {
        while let Ok((socket, _)) = offline.accept().await {
            drop(socket);
        }
    });
    a.command(change(&address)).await.unwrap();
    a.journal
        .lock()
        .unwrap()
        .peers
        .get_mut(&b.device.id)
        .unwrap()
        .device
        .endpoints
        .clear();
    let send = json!({"action":"send","peerId":b.device.id,"path":path});
    let id = a.command(send.clone()).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    let wait = |engine: Arc<Engine>, id: String, state: &'static str| async move {
        tokio::time::timeout(std::time::Duration::from_secs(8), async {
            loop {
                if engine.journal.lock().unwrap().transfers[&id].state == state {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(10)).await;
            }
        })
        .await
        .unwrap_or_else(|_| {
            let journal = engine.journal.lock().unwrap();
            let t = &journal.transfers[&id];
            panic!("expected {state}, got {} with error {:?}", t.state, t.error);
        })
    };
    wait(a.clone(), id.clone(), "waiting").await;
    assert!(a.command(json!({"action":"resume","id":id})).await.is_err());
    assert_eq!(a.send_slots.available_permits(), 2);
    let cancelled = a.command(send).await.unwrap()["id"]
        .as_str()
        .unwrap()
        .to_string();
    wait(a.clone(), cancelled.clone(), "waiting").await;
    a.command(json!({"action":"cancel","id":cancelled}))
        .await
        .unwrap();
    a.stop();
    let a = engine(&da, "Phone", &key).await;
    wait(a.clone(), id.clone(), "waiting").await;
    let b = engine(&db, "Desktop", &desktop_key).await;
    a.command(change(&b.device.address)).await.unwrap();
    wait(a.clone(), id.clone(), "complete").await;
    assert_eq!(
        a.journal.lock().unwrap().transfers[&cancelled].state,
        "cancelled"
    );
    let t = b.journal.lock().unwrap().transfers[&id].clone();
    assert_eq!(
        std::fs::read(t.destination.unwrap()).unwrap(),
        b"survives reconnection"
    );
    assert_eq!(b.journal.lock().unwrap().transfers.len(), 1);
    assert!(a.command(json!({"action":"resume","id":id})).await.is_err());
    a.stop();
    b.stop();
    reject.abort();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn background_wait_wakes_for_event_or_shutdown() {
    let dir = tempfile::tempdir().unwrap();
    let e = engine(&dir, "Test", &security::random_key()).await;
    let s = e
        .command(json!({"action":"backgroundSnapshot"}))
        .await
        .unwrap();
    let cmd = json!({"action":"backgroundSnapshot","revision":s["revision"],"instance":s["instance"],"afterEvent":0,"waitMs":15000});
    let request = e.command(cmd.clone());
    tokio::pin!(request);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(30), &mut request)
            .await
            .is_err()
    );
    e.event("wake", json!({}));
    let v = tokio::time::timeout(std::time::Duration::from_secs(1), request)
        .await
        .unwrap()
        .unwrap();
    assert_eq!(v["events"][0]["kind"], "wake");
    let mut cmd = cmd;
    cmd["afterEvent"] = json!(1);
    let request = e.command(cmd);
    tokio::pin!(request);
    assert!(
        tokio::time::timeout(std::time::Duration::from_millis(30), &mut request)
            .await
            .is_err()
    );
    e.stop();
    assert!(
        tokio::time::timeout(std::time::Duration::from_secs(1), request)
            .await
            .unwrap()
            .is_err()
    );
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn files_range_rejects_an_edited_prefix_even_at_same_size() {
    let da = tempfile::tempdir().unwrap();
    let db = tempfile::tempdir().unwrap();
    let a = engine(&da, "Phone", &security::random_key()).await;
    let b = engine(&db, "Desktop", &security::random_key()).await;
    a.command(json!({"action":"pair","invite":b.invite()}))
        .await
        .unwrap();
    let file = db.path().join("range.bin");
    std::fs::write(&file, b"abcdefgh").unwrap();
    let page = a
        .command(json!({"action":"listRemoteFiles","peerId":b.device.id,"path":[]}))
        .await
        .unwrap();
    let read = || {
        let request = Signed::for_peer(
            &a.signing,
            &b.device.id,
            "filesRead",
            json!({
                "path":["range.bin"],"max":8,"size":8,"offset":4,"grant":page["grant"],"prefix":security::digest(b"abcd")
            }),
        );
        security::client(&b.device.fingerprint)
            .unwrap()
            .post(format!("{}/files/read", b.device.address))
            .json(&request)
            .send()
    };
    let response = read().await.unwrap();
    assert_eq!(response.headers()["x-lyra-offset"], "4");
    assert_eq!(response.bytes().await.unwrap().as_ref(), b"efgh");
    std::fs::write(file, b"12345678").unwrap();
    assert!(!read().await.unwrap().status().is_success());
    a.stop();
    b.stop();
}
