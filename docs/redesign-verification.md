# dev0.0.1 verification

Updated 2026-11-04. Packages are staged in `releases/dev/0.0.1/`. Their manifest identifies source revision, modified working tree, package hashes, and any matching test report. These are local development packages.

## Implemented

Desktop and Android use a neutral grayscale theme, row layouts, and fewer explanatory labels. Android has a custom Expo Router bottom tab bar animated with Reanimated. Scrolling down hides it; scrolling up reveals it. Incoming pairing and screen requests appear above the navigator, including while Settings is open.

Phone pairing starts with the camera scanner. Showing its code is secondary. Manual links and copying live under Advanced pairing in Settings. Both apps render the same rounded QR matrix with a quiet zone and custom finder shapes.

Desktop uses frameless windows, OS-dependent control placement, no application menu, rounded edges, and styled scrollbars. Received streams open in a separate window. Android peers receive a device frame. Video dimensions drive window sizing and rotation, with a brief presentation transition. Resizing keeps the existing WebRTC connection. The viewer reads the existing MediaStream from its parent, so it introduces no second encoding stage.

Android receives video in a full-width player with pause-view, fit/fill, stream statistics, stop, and landscape fullscreen controls. Pausing the view leaves the live transport connected. Screen consent remains explicit.

The repository contains a provisional vector mark and generated launcher, adaptive, monochrome, splash, tray, Linux, and Windows icons. `pnpm icons:generate` recreates the raster exports. Release metadata and the in-app version label come from `release.json`.

## Android sender changes

The installed react-native-webrtc source called `changeCaptureFormat` on orientation sensor callbacks even when display dimensions had not changed. The pnpm patch now reconfigures only after the dimensions change. This removes unnecessary capture resets while moving the phone. It is a plausible contributor to the reported phone-to-desktop problem, but the Pixel result has not been measured.

Senders retain native capture resolution, request up to 30 fps and 12 Mbps, and prefer retaining resolution under encoder adaptation. Available bandwidth and hardware still determine actual output. Sender parameters are applied after negotiation in both offer directions. Stats include dimensions, frame rate, bitrate, and encoder limitation when provided by WebRTC.

## Current checks

| Check | Result | Scope |
| --- | --- | --- |
| Desktop and Android TypeScript | Passed | Redesigned app interfaces |
| Screen controller | Passed, 4 tests | Consent/session handling, serialized signaling, sender parameter configuration |
| Custom QR decoding | Passed at 280, 360, and 720 px | Actual desktop-rendered long pairing invite decoded with ZXing |
| Packaged Ubuntu smoke | Passed | Native identity, keyring, Devices, pairing dialog, Settings, rejected unselected file path, background engine after close, no renderer errors |
| Detached WebRTC viewer | Passed in both directions | Two Electron processes, real native TLS signaling, synthetic canvas capture; 640×360 video and 360×640 rotation with resized child window |
| Android release build | Passed | Bundled Hermes app and release instrumentation APK |
| Android 16 KB compatibility | Passed | All 62 packaged native libraries checked for ELF and zip alignment |
| Android version metadata | Passed | APK embeds `dev0.0.1`, version code 2; stale APK collection was rejected |
| Installed Android redesign | Blocked | APK installation succeeded, but Device panel driver timed out repeatedly before app UI inspection |

Evidence is in `artifacts/desktop-packaged-smoke.json`, `screen-smoke.json`, `android-apk-validation.json`, and `redesign-desktop-*.png`. The packaged smoke identifies the exact Debian package hash. Other Linux formats share the packaged application but have not each been launched separately.

### Local installation correction

The user's pinned launcher was still starting the previous `~/AppImages/lyra.appimage` process, even though `/opt/lyra` already contained the redesign. The AppImage and pinned launcher are now updated, its icons replaced, and the old process stopped. The current AppImage was verified using the user's real `~/.config/Lyra` profile, then restarted normally. Verification checked the visible `dev0.0.1` Settings label, packaged execution, removed application menu, zero renderer errors, and retention of the existing Pixel pairing. Encrypted identity and protection-key hashes stayed unchanged. The screenshot is `artifacts/installed-desktop.png`.

That installation check applies to the current AppImage iteration. The earlier Debian smoke result above belongs to the preceding package hash. `~/.local/state/lyra/installation.json` records the current installed hash and runtime verification; release checksums identify the rebuilt packages.

`pnpm build:desktop` and `./scripts/build-desktop.sh` now install, verify, and restart the local app automatically outside CI. `pnpm install:desktop` performs the same steps for an already-staged release. Root `AGENTS.md` requires this workflow after desktop changes. Profile backups are private and remain outside the repository.

The Android driver returned `adb timed out after 10000ms`. Restarting ADB as advised and retrying produced the same failure. The Android 17 emulator also repeatedly crashed its UWB HAL and generated heavy disk I/O. Device testing stopped after the failed retry. The test emulator is now shut down. No passing installed UI or MediaProjection result is claimed for this APK.

## Remaining acceptance

On Pixel 9, verify scanner permissions and pairing, tab hiding, incoming consent from every tab, phone capture readability and frame rate, rotation in both directions, fullscreen controls, stopping, and service availability after closing the UI. Compare phone-to-desktop quality with the previous APK using the same Wi-Fi and screen content. Check that upgrades preserve paired identity.

Windows needs its own build and runtime acceptance. Physical Wi-Fi throughput, hardware encoding, glass-to-glass latency, and battery behavior remain unmeasured. The previous native transfer instrumentation and loopback benchmark are recorded in [verification](verification.md), with their original scope.

See [release workflow](../releases/README.md) for dev, preview, and prod labeling, package collection, checksums, and overwrite rules. Channel selection never marks an untested package as passed.
