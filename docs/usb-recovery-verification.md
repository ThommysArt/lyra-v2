# Screen connection choice and USB recovery

Screen sharing now asks for a connection as part of the screen action. On desktop, choose a paired phone's **View screen**, then **USB cable** or **Wi-Fi / network**. On Android, choose the computer's **Share screen**, then the same connection choice in a bottom drawer. The desktop USB setup is inside that chooser, bound to the phone being viewed. It is no longer a separate panel below the device list.

USB currently carries the Android phone's screen to the computer. Either app can initiate that session. Computer-to-phone viewing still uses network WebRTC; its chooser explicitly explains that USB is unavailable for that direction.

An explicit USB selection requires the paired peer's temporary USB route. It fails if that route is missing and never resolves the video upload to a network address instead. An explicit network selection bypasses the temporary USB route. Legacy automatic routing remains available to existing internal callers that omit a connection. Peers must acknowledge an explicit choice; an older app that ignores it is rejected with an update message before capture starts. The choice is carried through consent, native capture, and the active screen labels.

For the recommended USB-debugging path, enable USB debugging, authorize the computer on Android, and keep Lyra open on both devices. The desktop discovers authorized physical USB phones every three seconds and verifies the already-paired identity before establishing a route. Discovery never starts screen capture. Choose Share via USB on the phone or View via USB on the desktop; neither button requires a pre-existing route. The phone shows Connecting USB while waiting up to 30 seconds for the desktop, keeps cancellation available, and displays setup instructions on failure. The desktop also attempts discovery immediately when View via USB is pressed and keeps errors in the chooser. Neither path falls back to the network.

Manual Disconnect USB suspends automatic reconnect for that peer until the cable is unplugged. Explicitly connecting again or choosing View via USB on the desktop resumes it. Unauthorized devices, emulators and unpaired identities are excluded from automatic setup. Experimental accessory USB remains available in desktop setup and requires Android's accessory approval.

The desktop also checks that the authorized ADB device and both tunnel mappings remain present. Lost routes and their remaining owned mappings are cleared. Active status refreshes every five seconds. Failed ADB queries retain the previous state until a later successful query. Accessory status and approval progress are visible, and readable device names replace raw IDs. The standalone scrcpy viewer is under Advanced.

## Validation

Run `pnpm test:screen`, `pnpm test:usb`, both app type checks, and the Rust engine tests. Coverage includes both initiation paths, consent preserving USB/network selection, rejecting peers that ignore selection, USB failure without network fallback, network resolution while a temporary USB route exists, missing ADB devices or mappings, reconnecting, and temporary ADB errors.

`node scripts/with-qa-display.mjs node scripts/screen-smoke.mjs` tests the explicit network choice with two real Electron instances, native TLS signaling, bidirectional synthetic video, orientation changes, and session teardown.

For physical recovery validation, start `scripts/start-pixel-qa.mjs` through `scripts/with-qa-display.mjs`. Set `ANDROID_SERIAL` to the authorized physical phone and `LYRA_PEER_ID` to its existing paired identity, then run:

```sh
node scripts/with-qa-display.mjs node scripts/usb-recovery-smoke.mjs
```

Launch that recovery-only QA process with `LYRA_DISABLE_USB_AUTOCONNECT=1` to inspect stale routes before automatic discovery repairs them. The smoke test requires no existing USB routes. It connects through the installed application's IPC, opens the phone's screen connection chooser, removes each owned ADB tunnel mapping in turn, waits for the UI to clear the connection, and verifies reconnecting. It writes `artifacts/usb-pixel-recovery.json` and cleans up its routes. Profiles and pairing records are preserved.

Physical Pixel 6 accessory setup and short moving-pattern tests passed before the screen chooser change, including pending approval, connection status, disconnect status, and approximately 30 fps. The device panel must be closed for video measurements: its simultaneous scrcpy capture caused hardware encoder stalls. These short functional tests do not establish sustained performance or glass-to-glass latency.

## Historical November 22 acceptance and build provenance

The current screen chooser passed on the physical Pixel 6 with Wi-Fi disabled, using the authorized ADB USB tunnel. Both the phone's Share screen → USB cable and the desktop's View screen → USB cable started native capture, passed consent, and delivered frames to a viewer labeled USB. The phone's existing paired identity was retained. These are functional route tests, not a glass-to-glass latency comparison.

Accessory reconnect testing exposed stale close frames before the next hello. The desktop now drains valid old close frames without accepting any streams before the new handshake, with regression coverage. Its approval timeout is extended from 15 to 45 seconds, with a cable reconnect instruction on timeout. However, retries after an expired accessory session still failed the TLS reachability probe in the final physical test. Accessory mode remains experimental; final Wi-Fi-off acceptance applies to the USB-debugging path only.

The full Android Gradle build did not complete: disk pressure stopped its daemon, then the cleared Gradle distribution cache could not be restored because downloads timed out. For the installed standalone test APK, the native base was read from the Pixel and matched the recorded release SHA-256 `764ac72838831e2dbe7cbe0fa760eee47df655c8be4599b4b64971c2195e79a6`. Android Java/Kotlin and dependencies were unchanged by this work. The current Expo Hermes bundle and freshly compiled arm64/x86_64 Rust engine libraries replaced their three APK entries. All 68 exported resource names existed in the base resources, the Hermes bytecode version matched, signing identity matched, and signature and 16 KB ELF/ZIP alignment checks passed. The APK installed with `adb install -r` as dev0.0.13, versionCode 14. A clean full Gradle build remains unverified.

The desktop was rebuilt and installed with all three pairings and the existing identity preserved. After tool-cache removal prevented rebuilding the unchanged AirPlay helpers, final packaging reused their previously built matching binaries and the local matching Electron distribution. The current desktop source, renderer bundle, and Rust engine are included in that installed AppImage.

## Historical disabled-button regression

The previous acceptance test prepared a USB route manually before opening the sharing chooser. It missed the user's initial state: a connected cable with no route yet, which disabled Share via USB indefinitely. Both primary actions now remain available while disconnected and perform connection setup or wait for it.

The physical Pixel 6 regression check starts with Wi-Fi off, the desktop closed, and no Lyra ADB mappings. Share via USB is enabled on the phone. Pressing it displays Connecting USB; starting the installed desktop discovers the paired phone and reaches Android's capture approval without manual USB setup. The USB viewer then receives video. Cancellation while waiting is also checked before opening the desktop. Desktop acceptance starts from Disconnect USB, verifies View via USB remains enabled, and uses that action to reconnect and request phone capture. Video is measured with the Device panel closed to avoid simultaneous hardware capture.

Unit coverage checks pinned identity selection, excluding unauthorized devices and emulators, avoiding repeated probes once connected, disconnect suspension, explicit resume, cable reconnection and lost-mapping repair. Local checks include 14 USB/accessory tests, 15 screen protocol tests, native text validation and both app type checks. Installation reports verify dev0.0.13 and preservation of the existing desktop identity and three pairings; Android upgrades use install -r and retain the phone pairing.

## November 29 installation and audio validation

Current validation keeps Wi-Fi enabled and the USB cable connected. Phone-initiated USB and desktop-initiated network sharing deliver moving video and nonzero app audio on the physical Pixel 6. The receiver schedules audio output, and sustained TCP upload counters verify the chosen transport independently of its label. Normal receiver stop returns the phone to idle without a socket failure. USB discovery repairs lost engine routes even when ADB mappings survive. The delayed network probe regression covers a busy but reachable Wi-Fi link.

The current standalone APK uses a full Gradle build of the Java/Kotlin module, Rust libraries and Hermes bundle. The standard build script succeeds incrementally. The desktop build freshly compiles the Go and CMake helpers, updates the local installation and verifies its release hash. Both installations retain their original identities and pairing records. The desktop dev launcher also passes an actual isolated, sandboxed startup test. The earlier APK repack and reused-helper limitations above are historical; accessory reconnect remains experimental. See [startup and screen audio](startup-and-screen-audio.md) for the fixes, test scope and remaining audio limitations.
