# dev0.0.3 verification

Date: 2026-11-05. Source is a modified working tree. Physical Pixel and Windows acceptance remain with the user.

## Exact tabs package and appearance

Mobile now imports `NativeCompactTabBar` and `createCompactTabBarController` from `expo-native-compact-tabs` 0.2.1. Expo Router remains the navigator with its system tab bar hidden. The shared controller drives compact-on-scroll, drag selection, destination resets, and active-tab scroll-to-top. Icons are rendered from the existing Material Icons font. This replaces the previous use of Expo Router's visible native tab bar.

Android app appearance is automatic. React Native styles, Expo UI hosts, status bars, compact tabs, and the desktop interface follow system appearance. Error colors and selection icons also have readable light-mode values. Video playback and camera surfaces retain their purpose-specific dark backgrounds.

## File transfer correction

Android SAF grants access to a file descriptor. Reopening its backing inode through `/proc/self/fd` may be denied. Rust now duplicates that granted descriptor and owns it before the JNI send command returns. Metadata, initial hashing, and file reads use the owned handle. Kotlin synchronizes descriptor handoff with cleanup. Tests verify a shared descriptor offset and successful transfer after immediately closing the platform's original descriptor.

The desktop Downloads directory passed a write probe. The supplied terminal excerpt contained WebRTC activity but no file-transfer failure. The descriptor fix addresses the concrete source-access defect found in code; physical SAF acceptance remains necessary.

Both Transfers pages can initiate a new transfer. Incoming offers sort before active work and completed history. Active rows show measured bytes per second; new completed transfers retain an average rate across restarts. Human acceptance time and initial source hashing are excluded from the in-app average. The benchmark below measures the whole send operation.

## Throughput changes

The file engine uses optimized ring SHA-256, one bounded chunk of native read-ahead, pooled TLS connections, and negotiated chunks up to 16 MiB. Older receivers fall back to 4 MiB chunks. Sender journal checkpoints are batched; receiver data and journal checkpoints remain durable before acknowledgement. Signed per-chunk hashes, full-file verification, strict offsets, and resume behavior are retained.

A hash microbenchmark on this i5-7300U measured 199.1 MiB/s with the prior SHA implementation and 361.0 MiB/s with ring. Compatibility tests cover identical digest output. The final six-transfer run reached a median **86.24 MiB/s** over loopback versus the historical 44.58 MiB/s. All six 128 MiB incompressible transfers passed full SHA-256 verification. Larger buffers/read-ahead increased native process peak RSS to about **156–158 MiB** in this run. These are host observations, not physical Wi-Fi or Pixel measurements. `artifacts/dev003-transfer-benchmark.json` identifies the exact binary hash (`48c8ac7c…89df880`) and environment.

## New phone-to-desktop architecture

Android sends through MediaProjection into a hardware MediaCodec H.264 surface encoder, then streams encoded packets directly over certificate-pinned TLS. The desktop engine relays opaque bytes through a bounded channel to WebCodecs and canvas. This direction creates no WebRTC peer and writes no recording file. Desktop-to-phone viewing continues to use WebRTC.

The sender targets a 1920-pixel long edge, 60 fps, 12 Mbps, no B frames, and one-second keyframe intervals. Available hardware and content determine actual output. Real Android devices require a hardware encoder; software is allowed for emulator testing. The sender queue holds three packets and requests a keyframe after overload. The decoder drops stale deltas when its queue grows and resumes from a keyframe. Capture dimensions reconfigure the encoder and virtual-display surface while retaining the TLS session.

App consent and Android's screen-capture prompt are required. Paired signed signaling distributes a one-use upload capability. The private viewer capability stays local to the desktop. Uploads require an approved paired session and stop after revocation. The local viewer validates the engine certificate. Source code is in `NativeCapture.kt`, `crates/lyra-core/src/screen.rs`, and `NativeVideo.tsx`.

The wire format is a 24-byte big-endian header followed by an Annex B H.264 payload: payload length u32, presentation timestamp in microseconds u64, flags u32, width u32, height u32. Flag 1 marks a keyframe; flag 2 supplies codec configuration. Frames are limited to 4 MiB at the decoder. SPS/PPS configure WebCodecs and accompany recovery keyframes.

## Verification

- Rust tests and Clippy pass. Checks include descriptor ownership across JNI handoff, interrupted durable receive/resume, exact bytes, authentication/replay rejection, and one-use viewer capabilities.
- Seven screen-session tests pass, including native consent in both initiation directions, no WebRTC construction in the native path, local-only viewer credentials, and cancellation during capture approval.
- Transfer ordering and speed-label tests pass. The RN raw-text guard passes.
- A real native TLS/encoded-H.264/WebCodecs test passed landscape and portrait decoding, pixel checks, stopping, Transfers sending controls, and emulated light appearance. Its source encoder is ffmpeg, not Android MediaProjection. See `artifacts/native-screen-smoke.json`.
- Android Kotlin compilation and the combined standalone/development build passed. Each APK passes ELF and ZIP alignment validation for all 64 native libraries. Both APKs have label `dev0.0.3`, version code 4, and the same certificate as dev0.0.2, allowing an upgrade without uninstalling.
- The final packaged desktop smoke test passes with its exact `.deb` hash recorded. The reverse WebRTC path still passes its two-direction synthetic media test.
- The actual local AppImage installation was replaced and restarted at `dev0.0.3`. Its existing identity and paired device were preserved. Installed verification reports no renderer errors; the installation record is `~/.local/state/lyra/installation.json`.

No physical Android capture, floating-tab gesture, Wi-Fi rate, or glass-to-glass latency result is claimed. These require the Pixel. In particular, protocol and decoder tests do not prove that the Pixel's encoder configuration succeeds or that the user-reported latency is resolved.

## Pixel acceptance

Upgrade the APK without uninstalling. Send a Downloads/SAF file from Transfers, accept the incoming request on desktop, and verify bytes, live speeds, completed average, and ordering. Repeat with a large file and after restarting the app. Verify expanded/compact tabs, dragging, reselect-to-top, and light/dark appearance.

Share the phone screen and inspect Stream details for codec, actual encoder, dimensions, fps, and bitrate. Switch tabs, open another app, rotate twice, stop from each device, and stop with Android's screen-sharing indicator. Compare scrolling text and video against the earlier build on the same Wi-Fi. Check desktop-to-phone viewing separately.
