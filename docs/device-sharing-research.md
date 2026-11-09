# Lyra device sharing research

Research date: 2026-11-02. This is a source and development-history review, not a comparative performance benchmark. No app was installed or benchmarked during this investigation.

The agreed v1 devices are Ubuntu, Windows, and Pixel 9 running Android 17. Files and screen video must work in both directions. Screen sharing is view only. Expo and Electron remain the intended interfaces.

My recommendation is to retain Expo and Electron, introduce a shared native connection and transfer engine, and use an existing WebRTC media implementation. The biggest improvement comes from moving service ownership, trust, and bulk data out of React state and the JavaScript bridge. Changing the UI framework would not address the failures I found.

## What the earlier project actually shows

The current `lyra-v2` is an initial UI scaffold. I reviewed the earlier workspace at `/home/thommysart/Works/scraps/lyra-sync-app`. Its Git HEAD is `5f35acf`, but the inspected workspace also contains substantial modified and untracked Link v6 code. Findings about v6 describe that working directory, not a reproducible committed release. I left it untouched.

I read selected T3 sessions, including Grok sessions, and checked their claims against the source and local reports. The standalone Grok session summaries I searched did not identify additional Lyra records. The T3 history supplied relevant Grok conversations.

### Pairing failed for several independent reasons

The TCP migration left old callers active. One session records `Invalid frame length: 1195725856`. That integer is hexadecimal `47455420`, the ASCII bytes `GET `. An HTTP discovery request reached a binary length-prefixed frame parser. Subsequent logs show `pair_request` still using `POST /lyra/message`, while the server replied that its HTTP fallback only supported `/lyra/info`. This is direct evidence of incompatible paths within the migration.

Discovery and trusted identity were entangled. Addresses, cached sessions, renderer state, desktop main-process trust, and persistent records could disagree. The source even contains a 60-second grace period to avoid unpairing a recently paired device while desktop trust synchronizes. Grace periods hide a race; they do not establish durable agreement.

The inspected `wireVerifyPairTrust` still treats several authentication error strings as evidence that trust has been removed. `recheckPairedTrust` then calls `unpairDevice`. A failed connection or a wrong cached endpoint should affect reachability, never erase the user's trust decision. An identity mismatch should block the connection and ask for verification without silently deleting the saved pair.

Evidence:

- [Migration session, including incompatible protocol logs](<t3-thread://v2/830359b9-af67-4f65-95ff-b509499be7e7/6971743e-c602-4994-8925-5d5163919042>)
- [Grok pairing investigation](<t3-thread://v2/830359b9-af67-4f65-95ff-b509499be7e7/0d41284a-51e7-4202-b4a1-3a7b02c34323>)
- [Trust classification in peer-ops.ts](/home/thommysart/Works/scraps/lyra-sync-app/packages/core/src/peer-ops.ts:1451)
- [Automatic unpairing in store.ts](/home/thommysart/Works/scraps/lyra-sync-app/packages/core/src/store.ts:1806)

### The cryptography needs replacement

`seal.ts` says it prefers AES-GCM, but `hasSubtle()` unconditionally returns false. The normal path is therefore a custom SHA-256 based XOR stream with no authentication tag. The decoder also accepts a legacy `v0` payload whose body is simply decoded as plaintext.

`deriveMutualAuthSecret` hashes the pairing token and both devices' public fingerprints and public keys. Those inputs appear in discovery or first-contact messages, and the Link socket factory uses plain `node:net`. A passive observer who captures the relevant pairing traffic can therefore reconstruct this supposed secret. This is a source-level conclusion about the inspected path, not a claim that every earlier release used the same path.

First-contact authentication also permits a proof computed from public information. Such a proof cannot establish possession of a private key. Together, these choices make the existing trust implementation unsuitable as the starting point for v2.

Evidence:

- [Forced encryption fallback](/home/thommysart/Works/scraps/lyra-sync-app/packages/net/src/seal.ts:32)
- [Mutual secret derivation](/home/thommysart/Works/scraps/lyra-sync-app/packages/net/src/auth.ts:239)
- [Public discovery fields](/home/thommysart/Works/scraps/lyra-sync-app/packages/net/src/link/discovery.ts:12)
- [First-contact pairing message](/home/thommysart/Works/scraps/lyra-sync-app/packages/net/src/link/pairing.ts:35)
- [Plain TCP socket factory](/home/thommysart/Works/scraps/lyra-sync-app/packages/net/src/link/socket-node.ts:4)

### The data paths imposed avoidable work

The old native socket bridge sends binary through base64. Other paths decode, slice, re-encode, and copy file data. Earlier local reports also document binary corruption from text encoding, whole-file memory pressure, save failures, and acknowledgements that waited out a fixed timeout. A new transport name does not remove these costs.

Screen capture draws a display stream into a canvas and emits JPEG base64 frames, by default at a maximum edge of 720 and 12 frames per second, with audio disabled. Each image then travels through the message system. This can demonstrate a remote picture, but it discards the video pipeline's inter-frame compression, rate adaptation, and direct rendering benefits.

- [Socket bridge description](/home/thommysart/Works/scraps/lyra-sync-app/apps/native/lib/tcp-native-socket.ts:45)
- [Capture implementation](/home/thommysart/Works/scraps/lyra-sync-app/apps/web/src/lib/screen-capture.ts:72)
- [Recorded failures and emulator findings](/home/thommysart/Works/scraps/lyra-sync-app/docs/LINK-ARCHITECTURE.md:1)

### The tests supported narrower claims than the reports made

The test called mobile-to-desktop interoperability creates two Node servers on loopback and labels one identity `android`. It usefully tests the shared protocol, but cannot test Android socket delivery, file providers, screen capture, lifecycle, or permissions. The loopback benchmark likewise uses Node and in-memory receives.

A later session reports approximately 150 MB/s loopback performance and initially claims end-to-end completion. When the user requests Android testing, a subsequent answer admits about 1.8 MB/s host-to-phone performance with a failing save, plus an unresolved pairing mismatch. Those are historical agent reports, not measurements I reproduced. Their contradiction explains why passing checks did not translate into a usable app.

Several later ideas were sound, including binary framing, backpressure, resumable transfers, and explicit connection state. The mistake was treating successful shared-code tests as proof of the installed product. HTTP itself did not cause pairing records to disappear. The migration and state ownership errors did.

- [Actual test implementation](/home/thommysart/Works/scraps/lyra-sync-app/packages/net/src/link/mesh.test.ts:1)
- [Actual benchmark implementation](/home/thommysart/Works/scraps/lyra-sync-app/scripts/link-bench.ts:1)
- [Completion claims and subsequent Android findings](<t3-thread://v2/830359b9-af67-4f65-95ff-b509499be7e7/78005a7a-2d48-463e-9a9c-0fa11fe0b4f1>)

## What the open source projects teach us

### LocalSend

Its documented v2.2 protocol discovers peers through UDP multicast, with registration and HTTP discovery alternatives. A metadata request precedes an accepted binary upload; file tokens scope the upload. Multiple uploads may run in parallel. It also defines a reverse download mode. This is a small, understandable protocol worth learning from. [Protocol](https://github.com/localsend/protocol/blob/main/README.md)

The claim that LocalSend necessarily needs its desktop window opened is too broad. Its source includes autostart, a hidden-start flag, and tray operation. Those settings may not deliver the complete workflow you want, but the mechanisms already exist. [Autostart](https://github.com/localsend/localsend/blob/92e133aa43869e94d394fd04fa70c50a0f796a64/app/lib/util/native/autostart_helper.dart), [tray](https://github.com/localsend/localsend/blob/92e133aa43869e94d394fd04fa70c50a0f796a64/app/lib/util/native/tray_helper.dart)

The inspected development tree also calls Rust HTTP and hashing APIs. It would be inaccurate to explain its performance simply as a Flutter or Dart problem. We need a release-build comparison on the same devices, network, files, and destination storage. [Send implementation](https://github.com/localsend/localsend/blob/92e133aa43869e94d394fd04fa70c50a0f796a64/app/lib/provider/network/send_provider.dart)

Take its direct binary transfer and small protocol. Add durable personal-device trust, a native background service, and more OS entry points. Screen streaming needs a separate implementation.

### Sefirah

Its strongest contribution is integration: share-sheet transfers, Android Quick Settings actions, persistent notifications, desktop tray behavior, and storage integration. Screen mirroring delegates to scrcpy. This is a useful example of assembling proven components. It is not a symmetric screen sender and receiver for every device. [Project documentation](https://github.com/shrimqy/Sefirah/blob/master/README.md)

The inspected source uses TLS, certificate matching for paired peers, and a verification code derived from both public keys. Its Android connection logic lives in a native service. File transfers use dedicated TLS connections rather than putting every file inside the control messages. These are specific designs worth carrying forward. This was not a full security audit. [TLS helper](https://github.com/shrimqy/Sefirah/blob/6db524a6ac3bc9d5d06cdd2cc22a682fe9c020dd/src/Sefirah/Helpers/SslHelper.cs), [Android service](https://github.com/shrimqy/Sefirah-Android/blob/6596ffc4df97305282f4b55a5c5517382430b2e5/core/network/src/main/java/sefirah/network/NetworkService.kt), [file sender](https://github.com/shrimqy/Sefirah/blob/6db524a6ac3bc9d5d06cdd2cc22a682fe9c020dd/src/Sefirah/Services/Transfer/SendFileHandler.cs)

### KDE Connect

KDE Connect is particularly relevant to Ubuntu. Its LAN backend combines discovery methods, encrypted links, remembered identities, and network-change handling. Pairing has its own state machine, and file sharing is a plugin using payload transfer jobs. This separation is more instructive than copying its full feature set. [LAN backend](https://github.com/KDE/kdeconnect-kde/blob/e667e3b5688c1bb246e2a72793eb75ec0f5ee62d/core/backends/lan/lanlinkprovider.cpp), [pairing](https://github.com/KDE/kdeconnect-kde/blob/e667e3b5688c1bb246e2a72793eb75ec0f5ee62d/core/backends/pairinghandler.cpp), [sharing](https://github.com/KDE/kdeconnect-kde/blob/e667e3b5688c1bb246e2a72793eb75ec0f5ee62d/plugins/share/shareplugin.cpp)

Take its separation between connection handling, saved trust, and features, plus its attention to desktop services. A file-and-video focused app can keep a much smaller scope.

### scrcpy and Sunshine/Moonlight

scrcpy sends encoded video and audio on separate sockets, with a separate control socket. The receiver displays video promptly instead of building a growing buffer. Its server runs with Android shell privileges, normally through ADB. Its performance techniques are valuable, but its privilege model is unsuitable for the default experience of an ordinary installed phone app. [Developer documentation](https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md)

Sunshine demonstrates desktop capture and hardware encoding for Moonlight receivers. It is a useful performance reference for the desktop sender. Its host/client arrangement does not automatically provide Android-as-sender or a unified personal-device pairing model. [Sunshine](https://github.com/LizardByte/Sunshine)

Take encoded video, hardware acceleration, short queues, and separate media handling. Do not reproduce a JPEG screenshot pipeline.

### UxPlay, rQuickShare, Magic Wormhole, and iroh

UxPlay implements an AirPlay receiver using GStreamer. It is interesting if we later want Apple devices to use their native screen-mirroring menu, but it does not supply arbitrary two-way casting. Apple protocol compatibility would be a separate feature. [UxPlay](https://github.com/FDH2/UxPlay)

rQuickShare integrates with Android's existing Quick Share flow, but its README states a Wi-Fi LAN limitation. Native menu compatibility can be valuable without reproducing every transport or availability property of the original ecosystem. [rQuickShare](https://github.com/Martichou/rquickshare)

Magic Wormhole illustrates the correct use of a password authenticated key exchange for short human codes. A hash of a short code is not an adequate substitute. [Pairing design](https://github.com/magic-wormhole/magic-wormhole/blob/master/docs/welcome.rst)

iroh provides key-addressed QUIC connections, concurrent streams, NAT traversal, and relay support. It deserves evaluation if we add remote networking. It does not solve Android service lifetime, storage, consent, or the product's pairing workflow. Introducing it solely to claim faster LAN transfers would be premature. [iroh](https://github.com/n0-computer/iroh)

## Platform limits that affect the promised experience

Apple documents AirDrop's use of BLE and Apple peer-to-peer Wi-Fi. A program using an ordinary home LAN does not inherit that radio path. Faster transfer may require a better network path as well as efficient software. We should measure before attributing all slowness to application code. [AirDrop architecture](https://support.apple.com/en-ca/guide/security/sec2261183f4/web)

On the Pixel, Android 17 local network permission is a first-class onboarding requirement when targeting API 37. It covers sockets and discovery, including native libraries. We must distinguish permission denial from an absent peer, and handle revocation. Lower target SDK behavior differs; targeting older SDKs is not the long-term design. [Android local network permission](https://developer.android.com/privacy-and-security/local-network-permission)

The old foreground service declares `dataSync`. Apps targeting Android 15 or later face a six-hour background limit per 24 hours for that type. For ongoing external-device connectivity, evaluate and correctly implement `connectedDevice` with its prerequisites. Screen capture separately needs `mediaProjection`. A foreground service and Wi-Fi lock are not a universal guarantee against Doze, user stop, or process death. The native service must recreate its engine and reconnect after an allowed restart. [Service types](https://developer.android.com/develop/background-work/services/fgs/service-types), [timeouts](https://developer.android.com/develop/background-work/services/fgs/timeout), [Doze](https://developer.android.com/training/monitoring-device-state/doze-standby)

Android requires consent for each MediaProjection session. Pairing can eliminate repeated file-acceptance prompts under a user-selected policy, but it cannot grant permanent permission to start phone screen capture silently. [Screen capture consent](https://developer.android.com/media/grow/media-projection)

Ubuntu Wayland screen capture must respect the portal and PipeWire flow. Electron already exposes desktop capture, so it is a reasonable first implementation. Actual hardware encoding and latency still need verification on the user's GPU and packaged Electron version. [Electron capture](https://www.electronjs.org/docs/latest/api/desktop-capturer), [screen portal](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.ScreenCast.html)

Wi-Fi Aware is a promising later direct-connection option, with hardware and availability checks. Android and newer Apple systems expose APIs, but we have not established Pixel-to-Ubuntu/Windows interoperability. It should be a targeted experiment after the LAN version works. [Android Wi-Fi Aware](https://developer.android.com/develop/connectivity/wifi/wifi-aware), [Apple Wi-Fi API overview](https://developer.apple.com/documentation/technotes/tn3111-ios-wifi-api-overview)

## Architecture I intend to build

Keep Expo for mobile and Electron for desktop. Implement a Rust library for identity, trust records, discovery coordination, authenticated connections, file streaming, and transfer journals. An Android Kotlin service owns that engine, exposed to Expo through a local module. On desktop, a per-user background process owns it and communicates with Electron over restricted local IPC. File bytes never pass through the renderer or JavaScript bridge. Expo explicitly supports local native modules. [Expo native modules](https://docs.expo.dev/workflow/customizing/)

Use established TLS 1.3 libraries for the initial control and bulk connections. Separate the persistent control connection from bulk file connections so sending a large file does not queue every control message behind it. Start with TCP/TLS because it is sufficient for high LAN throughput and easy to diagnose. Consider QUIC only after a real-device experiment demonstrates a useful gain in throughput, recovery, or concurrent-stream behavior. The old failure does not justify rebuilding transport again without measurements.

Pair using a QR-pinned public key and proof of private-key possession over TLS. Provide a matching verification code flow; if a short typed secret becomes an authentication mechanism, use an established PAKE implementation. Store trust with explicit pending and confirmed states, recover lost confirmations idempotently, and keep IP addresses as replaceable endpoint hints. A network timeout cannot unpair a device.

Discover through native mDNS and bounded last-known endpoint attempts, with a QR/manual endpoint fallback. Validate advertised endpoints through authentication. Listen for network changes; do not continually scan whole subnets. Show saved devices independently of whether they are currently reachable. Choose one authenticated control connection deterministically if both devices dial simultaneously.

Stream files between native file handles and encrypted sockets with bounded queues. On Android, use content-provider descriptors and MediaStore or user-approved storage rather than assuming a share URI is a filesystem path. Track durable resume offsets, verify integrity, then finalize the destination before reporting success. Support many small files and directories without a round trip for every small chunk. Apply transfer concurrency and rate limits so screen video remains responsive.

Use WebRTC for screen media, with signaling exchanged over the authenticated control connection and bound to the selected paired identity. Same-LAN operation must work offline with local ICE candidates. External STUN/TURN services are unnecessary for that baseline. Android uses MediaProjection and native capture/codec/rendering components; Electron uses display capture and its media pipeline first. Hardware support is measured, never assumed. Video bytes stay in media components, outside JSON and React state. [WebRTC signaling](https://webrtc.org/getting-started/peer-connections)

Each device advertises capabilities such as file send/receive and screen send/receive. Sender and receiver are session roles, so the same pairing supports Pixel-to-desktop, desktop-to-Pixel, and desktop-to-desktop. View-only v1 does not need accessibility access, input injection, or ADB.

Native integration is part of the core delivery: Android share targets, direct-share shortcuts where supported, Quick Settings tiles, and notification actions; Ubuntu login startup, tray/menu access, file-manager actions, and notifications; Windows login startup, tray, Explorer send actions, notifications, and scoped firewall setup. Closing a window must leave the user-enabled background engine running. Explicit Quit/Stop must remain meaningful.

The build order and measurable completion criteria are recorded in [implementation-plan.md](./implementation-plan.md). The first deliverable is an installed background pairing-and-transfer slice on the actual Pixel and Ubuntu machine, with Windows compatibility built and exercised early. A polished screen should follow that proof.
