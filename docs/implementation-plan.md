# Lyra v1 implementation plan

Status: v1 preview implemented and built for Ubuntu and Android, 2026-11-04. Physical acceptance and the Windows build/runtime checks remain outstanding. This document preserves the design and acceptance targets. See [verification](verification.md) for actual results and [physical acceptance](physical-acceptance.md) for the Pixel and Windows checks assigned to the user.

Scope: Ubuntu, Windows, Pixel 9 on Android 17. File transfer and view-only screen sharing in either direction. Expo mobile UI and Electron desktop UI. Local network operation without an account or external server. Actual AirDrop/AirPlay protocol interoperability, remote control, and internet relays are later decisions.

## 1. Prove the native service boundary

Create a shared Rust engine and a small command-line runner. Connect it to a Kotlin service and a local Expo module. Keep native implementation in ordinary source files, not long generated Kotlin strings inside config plugins. Config plugins should wire permissions and build configuration.

Add an Electron app with a narrow preload API and a per-user engine process. Use a Unix socket on Ubuntu and a named pipe with user access restrictions on Windows. The engine is the only owner of trust and transfer records. React shows snapshots and receives bounded progress events.

Start the Android engine directly from native service entry points. Recreating the service must initialize the engine without launching the activity or React runtime. Provide one explicit background-availability switch and a tile to start/stop it. Respect Android start restrictions and user stops.

Handle API 37 local-network permission before discovery or sockets. Use the appropriate connected-device foreground-service type and prerequisites, with a separate media-projection lifecycle. Give distinct states for permission denied, service stopped, unreachable peer, and incompatible version.

Run a small media feasibility experiment at this stage too: capture and display a real screen in both directions between Pixel and Ubuntu Wayland, record the selected codec and whether hardware acceleration is active, and check Windows capture on an actual Windows host. This experiment identifies media-library or driver problems before the full screen-sharing workflow is built in stage 5.

Completion evidence: packaged Android and desktop apps exchange a native ping while their primary windows are closed or backgrounded. Capture service/process logs and build identifiers. Windows builds in CI immediately; Windows runtime acceptance remains required before claiming support.

## 2. Make pairing durable

Use TLS 1.3, an OS-protected identity key, QR public-key pinning, and explicit first-contact verification. Private keys and trust records never travel through renderer state. Store Android keys using Keystore protection and use the platform's secure storage on desktop. Record the exact key-storage threat model during implementation.

Define independent state machines for discovery, trust, connection, transfer, and screen sessions. Pairing has an expiring transaction ID, local consent, pending persisted state, confirmation, and recovery for a lost acknowledgement. Duplicate messages cannot create duplicate peers. Confirmed pairing survives restart. Key changes block access and request verification.

Discover using native mDNS, network-change callbacks, and bounded attempts at known endpoints. QR/manual endpoints also work when multicast is blocked but unicast remains reachable. Both peers may initiate; deterministic connection selection avoids duplicate-control races.

Completion evidence: 100 repeated pair/restart/reconnect cycles on Ubuntu and Pixel with no spontaneous trust loss. Exercise simultaneous pairing, rejection, expiry, lost acceptance, crash during commit, changed IP, permission revocation, and blocked multicast. Check wrong-key and replay rejection. Repeat core interoperability on a Windows host. These are proposed test gates, not existing results.

## 3. Stream files directly to storage

Use separate authenticated bulk connections and a shared transfer format. Pass file descriptors or opaque native handles into the engine. UI APIs accept selections and transfer IDs, never file contents. Add backpressure, progress, cancel, durable checkpoints, integrity verification, and safe destination finalization.

Treat incoming names as untrusted. Handle duplicate names, path traversal, disk full, unavailable providers, revoked URI grants, empty files, directory trees, and files that change while being read. A resume checkpoint must refer to a recoverable stored prefix, not merely bytes accepted into memory. Report success only after a verified file exists in its intended destination.

Benchmark release packages on the physical Pixel, Ubuntu, and Windows. Run the same files and save destinations through LocalSend as a comparison. Establish a native encrypted socket-and-storage baseline first so we know whether the radio, disk, codec, crypto, or app limits performance. Log setup, transfer, hashing, and final-save time separately.

Proposed gates on a healthy test LAN:

- At least 70% of the measured native encrypted socket-and-storage baseline for large incompressible files. Set an absolute MB/s target only after measuring that baseline.
- No corruption over files up to 10 GB and a batch of 1,000 small files, subject to available storage.
- Memory stays within a fixed transfer buffer budget as file size grows.
- Cancel and interactive control remain responsive while bulk traffic saturates the available connection.
- Wi-Fi interruption, process restart, and resume produce the expected final digest and no false success notification.

## 4. Complete the everyday file workflow

Android: handle single/multiple share intents and content URIs, publish paired-device shortcuts where available, and provide notifications and tile actions. Incoming transfers follow a user-selected policy for paired devices and save to an understandable location.

Ubuntu: login startup, GNOME-compatible tray/menu access with a fallback where tray support is absent, notifications, drag/drop, and Nautilus send actions. Test Wayland and X11 separately.

Windows: per-user startup, tray, Explorer send actions, notifications, installer/update behavior, and an application-scoped firewall rule for the intended network profile.

Completion evidence: send a photo through Android's normal share sheet while the desktop window is closed; send a file through each desktop file manager while the phone UI is closed. Receive a verified file and notification in each direction. Repeat after reboot and after an overnight idle test. Record battery impact against an idle control run. Force-stop is an explicit unavailable state, not a promise of automatic resurrection.

## 5. Add view-only screen sessions

Add native WebRTC media components on Android and use Electron's display-capture/WebRTC pipeline on desktop. Exchange signaling through the paired TLS control connection. Authenticate and authorize the media request, bind the WebRTC fingerprint to that exchange, and require local screen-capture consent. Restrict session traffic to the selected peer's authorized connection paths.

Begin with 1080p at 30 fps, then evaluate 60 fps and higher resolutions. Verify actual hardware codec use and measure capture-to-display latency. On Ubuntu, test PipeWire and the desktop portal on Wayland. On Windows, verify capture and hardware encoding on the supported GPU/driver matrix. If Electron's media path is the measured bottleneck, add a native capture/encode helper while preserving the Electron interface.

Use short queues and drop obsolete frames instead of accumulating delay. Coordinate bulk transfer rates with media load. Handle rotation, resizing, display disconnect, sleep, screen lock, capture denial, and the system stop action. Protected content follows OS capture restrictions. Audio capture needs a separate platform verification pass, especially on Linux and for Android apps that disallow audio capture; do not equate video completion with full AirPlay audio behavior.

Proposed target: under 100 ms median glass-to-glass latency at 1080p on the agreed healthy LAN and hardware. Record p95 latency, dropped frames, startup time, CPU/GPU use, and concurrent-transfer behavior. This is an engineering target, not a promise or a measured result.

Completion evidence: Pixel-to-Ubuntu, Ubuntu-to-Pixel, Pixel-to-Windows, Windows-to-Pixel, and Ubuntu-to-Windows/Windows-to-Ubuntu sessions. Pairings remain unchanged when switching roles. Android requests fresh MediaProjection consent when the OS requires it. Complete a one-hour session and interruption/reconnect tests on the real devices.

## 6. Optimize only measured limitations

Evaluate QUIC against the working TCP/TLS engine if stream concurrency, loss recovery, or reconnection justifies it. Keep the same trust model and transfer semantics. Document CPU, battery, UDP-blocked behavior, and deployment costs before selecting it.

Separately prototype Wi-Fi Aware or another supported direct link on the Pixel and actual desktop adapters. A direct path may improve speed or remove the router requirement, but hardware and OS interoperability must be demonstrated. Do not silently use a relay while displaying a local/direct connection.

## How completion is reported

Every acceptance result identifies the source revision, installed build, OS, physical device, network setup, file corpus, destination, and whether the app was foregrounded. Unit, Node integration, Android emulator, physical Pixel, Ubuntu, and Windows results are reported separately.

Each change must pass relevant checks before moving to the next stage. For protocol changes, run installed cross-platform compatibility tests, not only a compiler or bundle check. Preserve failing logs and add a regression test at the layer where the failure occurred. Keep UI demos separate from acceptance evidence.

We should not repeat the earlier pattern of calling a full migration complete while old transports remain active or the phone save path still fails. A stage is complete when its installed-device gate passes; unsupported or unavailable hardware remains explicitly unverified.
