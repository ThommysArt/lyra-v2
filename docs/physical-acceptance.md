# Physical acceptance and benchmarking

Use the same build on all devices. Record Git revision, package SHA-256, OS version, device model, access point, Wi-Fi band, link rate, and power state. Keep emulator and native-loopback results separate.

## Pixel 9 and Ubuntu

1. Install the release APK. Enable Lyra and grant notifications and local network access. Pair with Ubuntu using its QR code; this should finish without a code-match prompt. Separately test nearby-device discovery with code confirmation, reject once, pair again, then restart both apps and check the identity remains unchanged.
2. Close the Ubuntu window and send a photo through Android's normal share sheet. Check the file and notification. Send from Ubuntu while Android's main screen is closed. Repeat with automatic acceptance off and on.
3. Add Lyra's Quick Settings tile. Stop/start availability with the tile and notification. Repeat after reboot. Test screen-off reception and overnight idle, recording battery usage and any power settings required.
4. Send an empty file, photo, 1 GiB random file, larger file within available storage, and 1,000 small files. Verify final SHA-256 values. Test duplicate names, Unicode names, cloud-provider sources, and revoked permissions.
5. Interrupt Wi-Fi and restart the sender during a large transfer. Resume and verify the result. Check rejection, cancel, insufficient storage, and destination-save failure. A failed save must not appear as a successful send.
6. From New transfer, test File, Media, Audio, Paste, Text, Folder and App. Check that the drawer covers the native tab bar, respects the bottom gesture area and keyboard, and restores navigation after closing. Test an empty clipboard, picker cancellation, nested/empty folders and a split-APK app. Received text must preview/copy correctly in both directions. Confirm an interrupted file retries automatically; for a sustained disconnect, Resume must continue from a verified checkpoint.
7. Share Pixel's screen to Ubuntu, then reverse the direction. Deny capture once. Rotate Pixel, resize the viewer, stop through Android's system capture control, lock/unlock, sleep/wake, and reconnect. Only the approved device should receive video. Audio and remote control are outside v1.

## Windows

Build/package on Windows or use its CI artifact once that job has actually succeeded. Install as the normal user.

- Allow the Lyra engine through Windows Firewall for the private LAN profile when prompted. Keep the firewall enabled. Try a pairing link if multicast is blocked and record that condition.
- Repeat pairing, bidirectional transfer, restart, resume, and both screen directions with Pixel and Ubuntu.
- Test Explorer's **Send with Lyra**, tray, close-to-background, start at login, uninstall, and reinstall without unexpected identity loss.
- Record Windows version, GPU, driver, WebRTC codec, and hardware acceleration. A Linux build is not Windows runtime acceptance.

## Throughput and memory

Use release builds on AC power. Stop builds, cloud sync, and other heavy work. Keep the devices at the same positions on the same access point. Record at least three runs per direction after a warm-up.

Use the same incompressible corpus and actual Downloads destination for Lyra and LocalSend. Include source hashing and destination save in user-visible elapsed time. Record pairing/setup separately. Calculate MiB/s as `bytes / 1048576 / elapsed_seconds`. Report every run and the median.

Measure a native TLS transfer-and-storage baseline on those devices before claiming a percentage of capacity. An iperf number can diagnose the radio but excludes encryption, hashing, storage, and Android's final save. This repository's loopback benchmark is not a physical-device baseline.

Record idle and peak RSS during 128 MiB, 1 GiB, and larger transfers. Memory should follow buffer/concurrency limits rather than file size. Record CPU and thermal throttling. Repeat a transfer during screen sharing and watch latency and dropped frames.

## Screen latency

Display a millisecond timer or changing frame counter on the sender. Film sender and receiver together with a high-frame-rate camera. Measure their frame difference over at least 100 samples, reporting median and p95. JavaScript round trips and WebRTC packet statistics do not measure capture-to-display latency.

Record resolution, delivered fps, codec, encoder, CPU/GPU load, startup time, dropped frames, and a one-hour session. The plan's 1080p30 and sub-100 ms median are targets awaiting physical measurement.

For every case save build hash, devices, network, direction, foreground/background state, bytes, elapsed time, both file hashes, outcome, and logs. Preserve failures alongside the automated evidence in [verification](verification.md).
