# dev0.0.13 stress verification

Baseline `5c204fb` contains the physically validated dev0.0.12 rearchitecture. This pass attacks command ordering, session churn, transport failure, malformed USB traffic, renderer lifecycle, and physical Pixel capture. It preserves the existing desktop profile and Android application data.

## Defects patched

- Polling players previously applied only the last command. A fast seek/pause/volume burst could lose the seek or pause. The receiver now retains desired play state and a separately revised seek target, and both players apply the complete state.
- One global remote sequence discarded unrelated controls arriving out of order. Sequence checks now distinguish transport, seek, volume, and stop. Invalid controls do not advance the sequence. Player-state validation commits atomically under the session lock; stale reports cannot resurrect a stopped session.
- Completed sessions occupied the eight-session admission limit until expiry. New sessions now reclaim stopped records. Stop is idempotent.
- Stopping an unreachable receiver previously failed before revoking the source resource. Local revocation now precedes remote notification. A reconnecting receiver also learns when its source stopped or forgot the session and closes its player.
- Revoking a receiver's approval blocked new media requests but left an existing response readable. The receiver now checks its pairing and active approval before forwarding every upstream chunk. A 64 MiB regression reproduced the leak and verifies that revocation interrupts the response.
- An early malformed USB frame could cause an unhandled handshake rejection and race the local listener startup. Polling starts after the listener is ready, early rejection is handled, malformed control frames are rejected, and detach during pin verification cannot publish a connected route.
- Concurrent USB mutations could interleave tunnel ownership and backend changes. A bounded queue serializes them and rejects excess work instead of growing indefinitely.
- The audio presentation allowance could starve a steady 30 fps video stream by replacing the next scheduled frame before its deadline. A two-frame presentation queue now retains the due frame and bounds the newest pending frame. A paced 120-frame regression test reproduced the failure and now passes.
- Normal native-stream EOF previously appeared as a connection failure. It now ends the session cleanly. Viewer callbacks also check their source URL so an old viewer cannot stop a replacement session.
- Asynchronous quit cleanup could leave the close-to-tray handler active during shutdown. Quit state is now set before cleanup, and the final quit runs outside the first quit callback.
- Physical high-resolution capture froze after 634 video frames while PCM continued, with no codec error. Feedback no longer sends redundant bitrate changes to the hardware encoder. A watchdog retries a stalled encoder, falls back to responsive resolution after a second stall, and ends the session explicitly after repeated failure. Stopping capture closes the stream immediately, before codec cleanup.
- An unreachable phone could hold desktop shutdown past the installer's ten-second deadline. USB cleanup now runs concurrently with a three-second deadline before quitting.
- A temporary USB write stall ended capture after two seconds. Capture now drops queued stale frames, reduces bitrate and requests a keyframe while allowing up to eight seconds for the blocked write to finish. Repeated stalls also reduce capture resolution. Queues remain bounded during recovery.
- HLS playback reached the phone but Media3 tried to parse its manifest as a progressive media file. Android now normalizes the standard HLS MIME aliases to Media3's expected value before creating its media item.

## Local stress evidence

- Rust passes 13 unit and 19 integration tests. Clippy passes with warnings denied.
- 100 playback start/accept/stop cycles run against actual paired TLS engines. Each revoked media endpoint returns HTTP 403. Ten cycles each issue 32 concurrent 256 KiB ranges and verify the exact returned bytes, for 320 checked requests and 80 MiB of verified payload.
- 100 deliberately reordered control bursts exercise 400 controls. Invalid negative values and an extreme revision cannot partially mutate state or poison subsequent sequence handling. Offline source stop revokes resources, and the receiver stops after reconnecting even if the source has discarded its old record.
- 100,000 synthetic native packets exercise bounded queue growth, slow-reader recovery, and close wakeups.
- Ten USB tests include 112 malformed handshake/control cases, detach during pin verification, cancellation before interface release, 200 queued mutation attempts, and 100 reconnect operations without leaked owned mappings. Shutdown also removes owned ADB mappings when its engine stops replying. Excess queue requests fail explicitly; a failed request does not poison the queue.
- The actual Electron media element passes 150 rapid controls in 25 seek/pause/volume and seek/play/volume bursts, plus normal control, fullscreen, and revocation checks.
- Twelve isolated Electron start/quit cycles pass. The final run observes graceful shutdown in 53–477 ms. No test helper processes remain afterward.
- Native-viewer tests pass decoded-pixel checks, four geometries, burst recovery, fullscreen/bounds restoration, and source EOF without a false connection-error banner. The isolated paced audio-timing retest presents 93 of 120 input frames. One run during concurrent builds fell below its 60-frame threshold, so this is not a throughput guarantee under host load.
- Desktop and mobile type checks, ten screen-session tests, and the native text guard pass.

Reproduce with `cargo test -p lyra-core -j 2`, `cargo clippy -p lyra-core --all-targets -- -D warnings`, `pnpm test:usb`, `pnpm test:playback`, `pnpm test:native-video`, and `node scripts/stress-lifecycle.mjs`. The Electron tests require a built renderer and matching staged engine.

## Physical Pixel pass

With Wi-Fi disabled, the physical Pixel 6 passed 30 ADB USB reconnects, 12 separate Media3 playback sessions, and 384 rapid controls against the installed desktop. A separate pass completed 20 accessory USB connect/disconnect cycles without changing identity or pairing records. The final sustained run passed 309,345 ms at 864 × 1920, with 9,136 decoded frames and 5,548 presented frames. It recovered after hiding/restoring the viewer and two 3.5-second host pauses. A separate 6.5-second pause also recovered. PCM scheduling continued, and Android reported thermal status zero. The frozen-engine shutdown test finished in 2,145 ms and removed its owned ADB mappings. HLS and DASH each passed actual playback, seek to 15 seconds, pause, resume, and stop.

The physical runners are `scripts/stress-pixel-controls.mjs`, `scripts/stress-pixel-accessory.mjs`, and `scripts/stress-pixel-capture.mjs`. They require the existing paired identity and explicit device selection. The control runner uses a synthetic selected MP4. Accessory testing requires the exact bound CLI returned by `device_open` and the selected accessory ID. Capture testing requires an active synthetic moving screen, the physical serial, and an inspector port belonging to the isolated desktop. It checks sustained video and PCM scheduling, hide/restore recovery, and Android thermal status. It does not measure audible quality or glass-to-glass latency.

`scripts/stress-pixel-remote-playback.mjs` checks the actual Android HLS and DASH player. `scripts/stress-pixel-shutdown.mjs` freezes only the isolated desktop's engine, then verifies bounded shutdown and removal of owned ADB mappings. These scenarios intentionally interrupt the QA application.

Start a packaged physical-test desktop with `LYRA_QA_MEDIA_FILE=/absolute/path/test.mp4 node scripts/start-pixel-qa.mjs` after closing the previous Lyra instance. This uses the installed release and existing profile on the isolated display. It substitutes only the selected file dialog result; transports, certificate checks, player code, and engine calls remain the packaged implementations. It prints the inspector port for the capture and shutdown runners. Supply the physical serial in `ANDROID_SERIAL`, the existing peer identity in `LYRA_PEER_ID`, and the exact device-bound CLI in `LYRA_DEVICE_CLI` where required.

For capture, serve `scripts/fixtures/native-capture.html` from a localhost HTTP server and reverse only that fixture port to the selected physical device. Open the fixture through its bound device CLI, then approve screen capture normally. Product screen data travels through accessory USB. The capture runner hides/restores the viewer and pauses the isolated USB host twice for 3.5 seconds to exercise write recovery. Remove the fixture mapping afterward, restore Wi-Fi and permission/preferences changed for testing, and restart the user's desktop app with `--hidden`.

## Limits

One final-package run with the live phone preview active exhausted all three hardware encoder recovery attempts. Lyra ended that session with an explicit error. The sustained passing run used this thread's phone preview closed, although Android still listed a second idle codec instance. The recording interaction is not resolved or established as the sole cause. Concurrent physical screen recording remains an acceptance limit.

These scenarios cannot establish that every defect is gone. Synthetic queue/fuzz tests are distinct from physical throughput. Receiver-relative lag is not glass-to-glass latency. Windows runtime behavior, provider DRM, and arbitrary third-party remote-playback applications require separate acceptance.

## Desktop isolation

GUI stress scripts on Linux automatically use `scripts/with-qa-display.mjs`. It runs a separate authenticated Xvfb display and Openbox, removes access to the user Wayland socket, and mutes test-app audio. Install Xvfb, xauth, and Openbox or unpack them under `.cache/ui-display/root`. Packaged installation checks also run on the isolated display. Desktop tests must not create or focus windows in the user workspace.
