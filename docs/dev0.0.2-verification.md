# dev0.0.2 verification

Date: 2026-11-04. Physical Pixel and Windows acceptance remain with the user.

## Changes

The mobile tab navigator now uses `expo-router/native-tabs`. iOS 26 supplies its native pill interactions and scroll minimization. Android supplies native Material navigation; Expo does not promise iOS tab physics on a Pixel. The custom Reanimated tab bar and its manual scroll hiding are removed.

Shared action buttons, switches, the pairing-link input, and Android transfer progress use Expo UI. Android renders native Material controls, with fully rounded buttons. React Native remains responsible for surrounding layout and the camera/video surfaces. Native tab icons use the existing vector-font integration, avoiding an undeclared Expo Symbols dependency.

Transfers with existing history contained explicit space strings directly inside each row's React Native View, a real render exception matching the reported tab-switch trigger. Those strings are removed. A source regression guard rejects raw strings inside common RN containers, and a route error boundary lets this page recover from render errors. The screen controller remains in the provider above the tabs. This source fix has not yet been exercised on the physical Pixel while capturing.

QR finder patterns and modules are retained. The mobile and desktop outer frames are plain rounded rectangles without rotation.

Android sender changes prefer supported H.264 codecs before offer creation and limit capture to a 1920-pixel long edge. Existing 30 fps and 12 Mbps sender bounds remain. Stream details expose available codec, encoder, bitrate, frame rate, dimensions, encode time, and quality limitation. These are changes to investigate the reported poor stream, not measured proof of improved Pixel performance. See [Aurynk research and architecture](aurynk-and-screen-streaming.md).

## Verification

| Check | Result |
| --- | --- |
| Mobile and desktop TypeScript | Passed |
| RN raw-text regression guard | Passed; also added to CI |
| Screen controller | Passed, 4 tests, including preparation before offer creation |
| Metro development bundle | Passed, HTTP 200 with current Android source; temporary server stopped after verification |
| Styled QR decoding | Passed at 280, 360, and 720 px |
| Bidirectional Electron video and rotation | Passed with real TLS signaling and synthetic capture |
| Packaged desktop smoke | Passed; current Debian package hash in report |
| User's installed desktop | Updated and running dev0.0.2; real profile, visible label, no menu, no renderer errors, Pixel pairing and encrypted identity retained |
| Android standalone APK | Built and signed; all 64 native libraries passed 16 KB checks; embedded dev0.0.2 / version code 3 |
| Android development client APK | Built and signed; all 64 native libraries passed 16 KB checks; signing identity matches the standalone APK |

Reports remain in `artifacts/`; installed application verification is also recorded in `~/.local/state/lyra/installation.json`. Native control rendering, tab transitions during MediaProjection, hardware encoding, physical Wi-Fi quality, and latency require Pixel acceptance. No new emulator UI result is claimed after the previous device-driver failure.

## Faster iteration

The development APK includes the native modules and loads JavaScript from Metro. It is distinct from the standalone bundled APK. See [development workflow](development.md) for installation, Fast Refresh, and the changes that require a native rebuild. Expo Go cannot load Lyra's custom engine and WebRTC implementation.

## Pixel retest

Upgrade to the current standalone APK, share the phone screen, and open Stream details. Record codec, encoder, dimensions, fps, Mbps, encode time, and limitation. Switch to Transfers and Settings while sharing, then return to Devices. Rotate twice and check that the desktop viewer follows orientation without losing the session. Repeat with scrolling content on the same Wi-Fi used for the previous APK. This verifies the reported crash path and gives evidence for the next streaming decision.

The server restart interrupted the combined build during debug C++ compilation. It resumed directly through Gradle using the generated project and completed successfully in 11m 11s, with 1368 tasks up to date. Both variants are collected under `releases/dev/0.0.2/`. The release and development validation reports are `artifacts/android-release-dev002-validation.json` and `artifacts/android-development-dev002-validation.json`. The desktop app was also relaunched and verified again after the restart.
