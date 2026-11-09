# dev0.0.5 verification

This revision follows the report of about 3 MB/s from Pixel to desktop with screen sharing off. The phone's exact file provider, sustained transfer time, and Wi-Fi conditions were not captured, so the cause is not established from a host benchmark alone.

## Upload changes

The sender now spawns owned, cancellable upload tasks. In dev0.0.4, upload futures were only polled while waiting for the next acknowledgement; preparing the next source buffer could leave a second upload idle. Two requests can now make progress independently of source reading. Dropping the transfer aborts the outstanding requests.

The negotiated maximum chunk is restored to 16 MiB. This reduces per-file request and durable-checkpoint counts compared with dev0.0.4's 2 MiB chunks. Requests carry Content-Length and the authenticated receiver reserves the body buffer once. Progressive byte counters and smoothed speeds remain independent of the larger durable checkpoints. Data sync, atomic journal replacement, ordered offsets and full-file checksums are retained. The larger buffers increase memory usage; both peers need the new build to negotiate larger chunks.

Settings → Advanced → Copy transfer diagnostics exports per-transfer read, hash, upload, receiver-write, file-sync and journal timings. It omits invites, pairing credentials, file names, paths and contents. Durations are cumulative across concurrent chunks and must not be added together as if they were serial; dataWallMs is elapsed data-transfer time. A missing receiver timing on an older peer is not proof of zero receiver cost.

The benchmark supports LYRA_BENCH_RTT_MS and LYRA_BENCH_LINK_MIB through a bounded TLS-transparent TCP relay. These are synthetic propagation/rate settings, with Node/OS scheduling overhead, not measurements or a reproduction of the Pixel's Wi-Fi. Baseline and revised binaries can be run through the same relay, and every saved file is checksum-verified.

## Screen latency

Desktop decoding keeps its bounded codec queue but presents only the newest decoded frame at the next animation tick. Superseded decoded frames are closed immediately, avoiding repeated canvas drawing of stale frames in a burst. The synthetic video test verifies that all 120 frames decode and the latest presentation timestamp reaches the canvas in both orientations.

Android requests an advertised constrained-baseline/baseline H.264 profile when available, keeping the existing resolution, 30 fps cap, bitrate, no B frames and hardware requirement. The capture service holds a Wi-Fi low-latency lock only for the capture lifetime and releases it on stop. Android limits this lock to supported, foreground/screen-on conditions, and documents possible throughput/battery tradeoffs. It is not enabled for file-only transfers. See [Android WifiManager](https://developer.android.com/reference/android/net/wifi/WifiManager#WIFI_MODE_FULL_LOW_LATENCY).

Pixel glass-to-glass latency and encoder acceptance must be retested physically. Synthetic H.264 playback does not verify MediaProjection or the Pixel hardware encoder.

## Viewer geometry

The device radius follows the shorter frame dimension, bounded between 48 and 80 CSS pixels. One radius variable controls the frame and its inner video/canvas radius, subtracting the actual border thickness. The border is aligned to physical pixels when the window is resized, avoiding the fractional-scale mismatch where a requested 7 px border rendered as 6.75 px. Landscape and portrait checks assert finite, concentric radii. The title strip remains separate, and the surrounding background stays transparent.

## Delivery

The repository's original baseline is published as main. The application commits and this revision are submitted together in a PR against main. Desktop builds update and verify the installed AppImage with its existing profile. Android upgrade APKs are staged under releases/dev/0.0.5. Physical Pixel and Windows acceptance remain separate from local automated checks.

Final local validation passes: five Rust unit tests, eleven integration tests including a three-chunk real TLS transfer, Clippy with warnings denied, both TypeScript checks, seven screen-session tests, three transfer/diagnostic privacy tests, and the native-text guard.

Both Android APK variants build with versionCode 6 and dev0.0.5. Signing matches dev0.0.4. All 64 native libraries in each APK pass 16 KB ELF/ZIP checks. All five staged package checksums pass. The installed desktop release is dev0.0.5, with identity and one pairing preserved, and packaged folder-picker/font checks pass. Native H.264 tests decode all 120 burst frames, present the latest timestamp, and verify concentric frame geometry in both orientations. Reverse WebRTC synthetic tests pass.

Quiet sequential host measurements used the same bounded relay with 20 ms nominal RTT and a shared 25 MiB/s per-direction budget. OS/Node scheduling overhead means the setting is not a certification of link capacity.

| Native engine | Shaped median, MiB/s | Peak native RSS, MiB |
| --- | ---: | ---: |
| dev0.0.4 baseline | 14.38 | 42.8 |
| dev0.0.5 revised | 18.27 | 191.5 |

The revised loopback median is 87.20 MiB/s. Each configuration transfers six 128 MiB incompressible files with saved-file SHA-256 verification. The larger request buffers increase memory use substantially. The raw results, including per-chunk aggregate timing evidence, are committed in [benchmarks/dev0.0.5.json](benchmarks/dev0.0.5.json). These tests do not reproduce or establish a fix for the Pixel's reported 3 MB/s speed. Retest a completed file on the Pixel and copy its diagnostics if it remains slow.

Hardware screen latency, Android codec/radio behavior, native gesture acceptance and Windows runtime acceptance remain unverified locally.
