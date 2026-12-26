# Lyra

File transfer, original-media playback, and view-only screen mirroring for paired Ubuntu, Windows, and Android devices. Expo renders the Android interface, Electron renders the desktop interface, and the same Rust engine handles pairing and file transfer on both.

The current release is `dev0.0.16`. See [stress verification](docs/dev0.0.13-stress-verification.md), [Pixel baseline verification](docs/dev0.0.12-verification.md), [verification](docs/verification.md), and [redesign verification](docs/redesign-verification.md) for measured results and remaining acceptance. Physical Pixel 6 and Windows runtime acceptance remain separate from local tests.

## Use the app

1. Connect both devices to the same local network. Guest Wi-Fi isolation can block connections.
2. Enable Lyra on Android and allow notifications and local network access. Keep the desktop app running in the tray. Closing the window keeps the service available.
3. Open **Add device** on desktop and **Scan QR code** on your phone. Compare the verification code on both screens and approve on the receiving device. Manual links are under **Settings → Advanced pairing**.
4. Choose a paired device and send files. Android provides a **Send with Lyra** share target and a Quick Settings tile. Desktop provides a login-startup switch; Windows adds an Explorer file action.
5. Choose **Share screen** or **View screen**. The other device approves the request. The sender approves the operating system's capture prompt. Desktop receives in a separate window that follows screen orientation. Android has a video player with landscape fullscreen. Either side can stop.

Received files save in Downloads on desktop and Downloads/Lyra on Android. If a connection drops, Lyra retries the send from the receiver's checkpoint. Use **Retry now** after changing networks or **Cancel** to stop waiting. A source that changed, disappeared, or lost its Android URI permission must be selected again.

For several small files, **Send as one ZIP** can save time on high-latency links. The sender needs temporary space and the recipient gets a single archive to extract. See [transfer recovery and benchmarks](docs/transfer-recovery.md).

Remote transfers can use your existing Tailscale network. To let Lyra reconnect the local VPN, follow [Tailscale setup](docs/peer-networking.md#connect-tailscale-when-needed). Automatic connection is off by default.

Choose **Play on device** for a selected local video/audio file or a direct HTTPS media URL. The destination approves playback and plays the original media, with pause, seek, volume, and stop controls on the source. Desktop supports progressive files and unprotected HLS/DASH through its media player; Android uses Media3. A webpage link is not necessarily a media URL. Protected subscription playback requires the provider's supported receiver and authorization.

**Mirror screen** remains available for arbitrary app UI. Android has responsive and higher-resolution profiles, receiver congestion feedback, and optional permitted app audio. Fullscreen removes the phone frame and window controls; Escape and F11 exit/toggle fullscreen. Android follows system appearance across app UI, native controls, and share dialogs.

**USB connection** carries phone-to-computer mirroring and permitted app audio. Enable USB debugging and authorize the computer; Lyra automatically connects the already-paired physical phone. Start from Share screen on the phone or View screen on the computer, then choose USB cable or Wi-Fi / network. Both choices remain available with the cable connected. An experimental Android Open Accessory mode is available without debugging, subject to hardware support and OS USB permissions/drivers. USB tethering can also provide a network route. An optional scrcpy comparison mirror requires the official scrcpy distribution on PATH. Existing identities and pairings remain in use.

AirPlay sending and Linux/Windows reception are described in [the AirPlay guide](docs/airplay/README.md). They remain separate adapters with their own compatibility boundaries. There is no account, public relay, or remote control. Folder selections are packaged as ZIP archives. Background availability follows Android's power and service rules. Force-stopping the app makes it unavailable until you start it again.

## Send files from desktop

Drag one or more local files onto Lyra, or use **Send with Lyra** in Windows Explorer or GNOME Files → **Scripts**. Review the queue, remove unwanted files, select a paired destination and press **Send**. Repeated paths appear once. Dropping files or using the file action never starts a transfer by itself. Use **Folder** for directories.

The Linux local installer registers the Files script and installs `~/.local/bin/lyra-cli`. The Debian package installs `/usr/bin/lyra-cli` and an **Open With** entry. To add the per-user GNOME Files action after installing the Debian package, run `bash /opt/lyra/install-nautilus-action.sh /opt/lyra/lyra`. With a standalone AppImage, run `bash scripts/install-nautilus-action.sh /absolute/path/to/Lyra.AppImage` from the checkout. The script handles local selections only.

### Linux terminal

Start Lyra once and leave it running in the tray. Use Python 3 and the same desktop account. If the command is outside your PATH, use `~/.local/bin/lyra-cli` or `./scripts/lyra-cli` from the checkout.

```sh
lyra-cli devices
# Copy the full confirmed device ID from the first column.
lyra-cli send --to DEVICE_ID "Quarterly report.docx" notes.txt
# Use -- before a filename beginning with a dash.
lyra-cli send --to DEVICE_ID -- -draft.docx
```

Discovery status reflects recent contact. An offline peer may still be reachable. Names and partial IDs are never used for routing. The send command immediately queues the named files through the running desktop's authenticated engine. Normal receiver approval applies. It prints transfer IDs, state and acknowledged bytes, then waits for every file. Ctrl+C stops monitoring. Check **Transfers** to cancel or resume before retrying.

| Exit | Meaning |
| --- | --- |
| 0 | Listed devices or all files completed |
| 1 | Desktop unavailable, monitoring interrupted or connection lost |
| 2 | Invalid arguments or unreadable local file |
| 3 | Unknown or unconfirmed device ID |
| 4 | At least one transfer failed, paused or was cancelled |

### Android transfer controls

Enable **Background connections** and allow notifications when prompted. Under **Settings → Transfer notifications**, toggle progress and completion alerts independently, or open Android notification settings to restore permission. Declining notifications leaves in-app transfers available. The connection service keeps its required notification while running.

During transfers, pull down the shade for progress. Tap to open **Transfers** or use **Cancel transfer** for the displayed file. Incoming offers require review unless you enabled automatic acceptance. With several transfers, Lyra shows one and counts the others. On Android 16 or newer, opt into **Live updates for sends** to request a status chip during active uploads. Android and device settings determine placement.

Long-press the home screen, choose **Widgets → Lyra transfers** and place the widget. It shows connection availability or the current transfer and progress without displaying filenames. Tap it to open **Transfers**.

## Build

Install Node 24, pnpm 10.33.2, and stable Rust. Android also requires Java 17, SDK platform `android-37.0` or `android-37.2`, build tools `37.0.0`, and NDK `27.1.12297006`. The build includes arm64 and x86_64, with Android 10 as the minimum OS.

```sh
pnpm install --frozen-lockfile
./scripts/build-desktop.sh
```

Desktop builds are collected into `releases/<channel>/<version>/` with labeled filenames, checksums, and a manifest. Set the channel/version with `pnpm release:set dev 0.0.1`; see [release workflow](releases/README.md). `apps/desktop/release/` remains the packaging workspace. Build Windows on Windows using `cargo build --release` and `pnpm --filter desktop package --publish never`. The GitHub workflow defines Linux, Windows, and Android jobs; the workflow file alone is not evidence those jobs ran.

On this Ubuntu workstation, `./scripts/build-desktop.sh` and `pnpm build:desktop` also update `~/AppImages/lyra.appimage`, the pinned launcher, and icons, verify the installed app using the existing profile, and restart it. Pairing data stays in `~/.config/Lyra`. Use `pnpm install:desktop` to apply an already-built release. `LYRA_SKIP_LOCAL_INSTALL=1 ./scripts/build-desktop.sh` builds packages without changing the local installation. CI skips local installation automatically.

```sh
rustup target add aarch64-linux-android x86_64-linux-android
cargo install cargo-ndk --locked
export ANDROID_HOME="$HOME/Android/Sdk"
./scripts/build-android.sh
```

APKs are collected into `releases/<channel>/<version>/`. Raw build outputs remain under `apps/native/android/app/build/outputs/apk/`. Local release APKs use Expo's development signing configuration for acceptance testing. Java/Kotlin shrinking is disabled in this preview so the release instrumentation runner can use shared Kotlin and AndroidX classes. Rust and Hermes still use release compilation. Distribution requires your own signing key. Native projects and engine libraries are generated and ignored. Expo Go cannot load the native engine or WebRTC module.

For desktop development, run `pnpm dev:desktop`. On Linux, the launcher reuses the installed root-owned sandbox helper when Electron’s local helper is unconfigured. Development uses a separate profile and engine port, preserving the installed identity and pairing records.

For Android development, build once with `./scripts/build-android.sh --development`, install the development APK, then run `pnpm --filter native dev` for Metro and Fast Refresh. See [development workflow](docs/development.md). UI changes do not require another native build. Standalone release APKs contain their JavaScript bundle and run without Metro.

## Verify

```sh
cargo test -j 2
cargo clippy --all-targets -- -D warnings
pnpm --filter desktop check-types
pnpm --filter native check-types
pnpm test:screen
pnpm test:transfers
cargo build -j 2
pnpm --filter desktop build
pnpm test:interop
pnpm test:desktop
pnpm test:media
pnpm test:native-video
```

The Electron media test uses generated canvas capture with real WebRTC and native authenticated signaling in both directions. The native-video test requires ffmpeg and feeds real synthetic H.264 through the pinned TLS relay into Electron WebCodecs, checking pixels and orientation changes. Neither test verifies the desktop portal, Android MediaProjection, Pixel hardware encoding, or physical screen latency.

Run `LYRA_ENGINE_BINARY=target/release/lyra-engine node scripts/transfer-status-smoke.mjs` to check active offers and cancellation with two isolated engines. Run `node scripts/with-qa-display.mjs pnpm test:selection-ui` after a debug engine and desktop build to exercise file drops, explicit CLI targeting, rejection and byte delivery. Set `LYRA_DESKTOP_EXECUTABLE` to the absolute path of the unpacked executable to include the Nautilus action.

The Android instrumentation test uses the installed JNI engine, service, Keystore, and MediaStore Downloads. Build test APKs with `./scripts/build-android.sh --tests`. Install the release APK and release androidTest APK on the emulator opened in the Device panel, then run `ANDROID_SERIAL=emulator-5554 pnpm test:android`. Emulator NAT and adb forwarding do not measure physical Wi-Fi performance.

For a release-engine benchmark, stop heavy builds, run `pnpm engine:build`, then `node scripts/benchmark.mjs`. Reports are in `artifacts/`. The default transfers a 128 MiB random corpus three times in each direction, verifies saved files, and samples native RSS on Linux. `LYRA_BENCH_MB` and `LYRA_BENCH_RUNS` change the workload. See [physical acceptance](docs/physical-acceptance.md) for Pixel, Windows, and comparative LocalSend measurements.

Desktop development uses a separate profile and available Vite/engine ports, so `pnpm dev:desktop` can run alongside the installed app. Run `pnpm test:desktop-dev` for the real launcher regression check and `pnpm test:identity` for identity-preservation checks. See [startup and screen audio](docs/startup-and-screen-audio.md) for keyring recovery, Linux build dependencies, and audio capture limits.

## Implementation

- `crates/lyra-core`: TLS 1.3, certificate pinning, signed requests, pairing journal, discovery, resumable raw-byte transfer, JNI, and desktop runner.
- `apps/native/modules/lyra-engine`: service, Keystore, file descriptors, MediaStore, share target, and tile.
- `apps/desktop`: Electron host, isolated preload, file selection, tray, startup, and capture.
- `packages/protocol`: shared types and view-only screen-session controller.
- `docs/device-sharing-research.md`: OSS source findings and earlier failure analysis.

The encrypted identity uses Android Keystore or Electron safeStorage protection. Desktop startup fails if no secure keyring is available. Pairing links contain public keys and addresses. Requests bind sender, recipient, action, payload, timestamp, and nonce. File bytes stay outside JavaScript. Android-to-desktop video uses native MediaProjection, hardware MediaCodec H.264, pinned TLS, and WebCodecs. Desktop-to-Android video uses WebRTC. Both use paired authenticated signaling.

Desktop GUI stress tests use an isolated Linux display. Install Xvfb, xauth, and Openbox, then run `pnpm test:playback`, `pnpm test:native-video`, or `node scripts/stress-lifecycle.mjs`. To isolate another GUI command or an installed-app verification, use `node scripts/with-qa-display.mjs <command> [args...]`.

## License and contributions

Lyra's original work is licensed under [Apache 2.0](LICENSE).
See [third-party notices](THIRD_PARTY.md) for bundled components and fonts,
the [contribution guide](CONTRIBUTING.md) for pull requests, and the
[security policy](SECURITY.md) for private vulnerability reports.
The [privacy notes](docs/privacy.md) describe what the desktop and Android
apps store and send.
