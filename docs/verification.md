# Verification record

Updated: 2026-11-04. Local host: Ubuntu, Intel i5-7300U, two physical cores, approximately 15 GiB RAM. Source is an uncommitted working tree on `t3/analyze-device-sharing-projects`. JSON reports include binary hashes where applicable.

The table below records the original v1 acceptance run. See [redesign verification](redesign-verification.md) for the current `dev0.0.1` packages, new UI, capture changes, and the blocked Android UI retest. The earlier Android instrumentation result does not validate the new APK.

| Check | Result | Evidence scope |
| --- | --- | --- |
| Rust tests | Passed, 7 tests | Encrypted identity, signatures, safe names, real TLS pairing/transfer, restart/resume, replay/certificate rejection, revocation, Android destination acknowledgement, 100 pairing/restart/duplicate-commit cycles |
| Rust clippy | Passed with warnings denied | Host engine and tests |
| Desktop and Android TypeScript | Passed | UI and shared interfaces |
| Screen controller | Passed, 3 tests | Approval, selected peer/session, SDP serialization across Electron IPC |
| Ubuntu Electron smoke, development and packaged | Passed | Native engine, desktop keyring, renderer/settings, rejection of unselected paths, background response after close |
| Ubuntu packages | Built | AppImage, portable archive, and Debian package; native engine and root-owned sandbox helper verified in Debian payload |
| Electron WebRTC in both directions | Passed | Real signaling and received 640×360 video with synthetic canvas capture |
| Android native module | Kotlin compilation passed | Module/JNI/service source integration |

## Installed Android and release artifacts

The release APK and instrumentation APK built successfully. APK signing verification passed. All 62 arm64/x86_64 native libraries passed ELF and APK zip alignment checks for 16 KB pages. Reports and package hashes are in `artifacts/android-apk-validation.json`, `artifacts/android-SHA256SUMS`, and `artifacts/desktop-SHA256SUMS`.

The release app was installed in the Android 17 16 KB emulator through the Device panel. Its interface, nearby-device and notification permission prompts, and native foreground availability were exercised. The installed instrumentation test passed in 22.68 seconds. It paired with a separate Ubuntu engine process, transferred 20 MiB in each direction, verified the saved Android MediaStore Downloads file and the host's received bytes, then restarted the Android service and checked identity and trust retention. This uses emulator NAT and adb forwarding, rather than physical Wi-Fi.

Two concrete failures were fixed during installed testing. Release shrinking removed shared AndroidX/Kotlin classes needed by instrumentation; the preview now disables Java/Kotlin shrinking while retaining release Rust and Hermes compilation. Android also rejected hard-link finalization in private app storage. Android now keeps its verified staging file until the native service publishes Downloads and durably records completion. Desktop hard-link finalization is unchanged. A native regression test checks the Android staging-file contract.

The Device panel initially failed to connect and later recovered. The initial runner failure is retained in `artifacts/android-runner-initial-failure.txt`; the current `artifacts/android-interop.json` records the passing run.

## Host benchmark

`artifacts/release-benchmark.json` records six 128 MiB incompressible transfers, three in each direction, between native release processes on the Ubuntu host. Every saved file matched its SHA-256. Median throughput was 44.58 MiB/s. Peak process RSS was 46.44 MiB and 39.92 MiB. Heavy builds and the emulator were stopped during this run. The report identifies the tested binary hash, CPU, environment, and each result.

This measures the desktop engine over loopback. It does not measure physical Wi-Fi, full Electron/Android app memory, or a performance advantage over LocalSend.

## Remaining acceptance

Windows source integration and a Windows CI build job are present, but no Windows installer was built or executed on this Ubuntu host. Build/package on Windows or run the workflow before Windows acceptance. Android MediaProjection delivery, Ubuntu Wayland/X11 capture, hardware encoding, and end-to-end screen latency still need real-device checks. The two-Electron video test uses synthetic capture.

Reports and screenshots are in the ignored `artifacts/` directory. Unit tests do not replace installed Android tests. Synthetic video does not replace MediaProjection, the Wayland portal, hardware-codec checks, or latency measurement.

The user will perform Pixel 9 Android 17 and Windows runtime acceptance. Wi-Fi throughput, LocalSend comparison, hardware codecs, glass-to-glass latency, overnight availability, and battery use have not been measured. See [physical acceptance](physical-acceptance.md).

## Changes from the proposal

The desktop engine uses inherited stdin/stdout pipes owned by Electron. This replaces the proposed Unix socket/named-pipe wrapper. The renderer has no direct filesystem or engine-process access.

Transfers use standard HTTPS/TLS 1.3 with raw 4 MiB chunks. The receiver checkpoints data before acknowledging offsets and verifies the final file. Android acknowledges completion after its MediaStore save succeeds. WebRTC carries video; paired HTTPS carries signaling.

Discovery checks advertised endpoints against their TLS certificate before remembering an address, including hosts with Docker or VPN interfaces. Offline devices retain their trust records.

The original plan's physical-device gates remain acceptance work. Their presence in the plan does not mean they passed.
