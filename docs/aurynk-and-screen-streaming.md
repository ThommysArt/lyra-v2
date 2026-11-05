# Aurynk and Android screen streaming

Research date: 2026-11-04. Aurynk source inspected at commit `9dd27151875142dce11f6628a9bac5868cea4a5e`.

## What Aurynk does

Aurynk is open source under GPL-3.0-or-later. Its GTK interface manages ADB pairing and launches scrcpy as a separate process. The [scrcpy runner](https://github.com/IshuSinghSE/aurynk/blob/9dd27151875142dce11f6628a9bac5868cea4a5e/aurynk/core/scrcpy_runner.py) selects codec, encoder, bitrate, frame-rate limit, and optional recording. Defaults include H.264 and 8 Mbps. Recording is a separate disabled-by-default option. Android's Wireless Debugging QR grants ADB access; it is a different pairing mechanism from Lyra's app-level trust.

## Why that path can be faster

[scrcpy's architecture](https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md) runs a server under Android's shell identity, encodes the display, and sends compressed video through sockets carried over ADB. Its client presents frames without an added video buffer by default. Capture privileges come from the debug connection. It still captures and encodes live video.

Through dev0.0.2, Lyra used MediaProjection and native WebRTC tracks for phone-to-desktop sharing. No recording file, screenshot loop, JavaScript pixel copying, or segment-upload pipeline carried the screen. The desktop viewer used the received MediaStream directly. Poor results can still come from encoder choice, excessive pixel rate, Wi-Fi loss, decoder load, and receiver buffering. We have no current Pixel measurements that distinguish these causes.

## Changes in dev0.0.2

The Android sender prefers offered H.264 capabilities before creating its offer, retaining supported alternatives as negotiation fallbacks. This prefers a hardware-friendly codec, but does not prove a hardware encoder was selected. Capture is limited to a 1920-pixel long edge to reduce encoder and decoder load. It keeps the existing 30 fps and 12 Mbps bounds. Stream details report actual codec, dimensions, fps, bitrate, encoder implementation, average encode time, and quality limitation when WebRTC supplies them.

These changes need a Pixel retest. The previous sensor patch removed redundant capture reconfiguration; it did not establish that encoding or latency had been fixed.

The installed `react-native-webrtc` 124.0.8 source is relevant here. Its Android [`H264AndSoftwareVideoEncoderFactory`](https://github.com/react-native-webrtc/react-native-webrtc/blob/124.0.8/android/src/main/java/com/oney/WebRTCModule/webrtcutils/H264AndSoftwareVideoEncoderFactory.java) dispatches H.264 to the hardware encoder factory and other codecs to software. It uses that factory when an EGL context is available, otherwise a software-only factory. This is source evidence for checking codec negotiation, not evidence of which codec the Pixel previously negotiated. The actual negotiated codec and encoder must be measured on that phone.

## Options considered after dev0.0.2

Keep app pairing, transfers, and desktop-to-phone viewing independent of debugging access. Add an opt-in Android-to-desktop backend using scrcpy over Wireless Debugging. Begin with an unmodified scrcpy process in view-only mode, with audio and control disabled. Measure it on this Pixel and laptop before integrating its stream into Lyra's framed viewer. Pin matching client/server versions and manage their lifecycle explicitly.

For a mode without Developer Options, evaluate MediaProjection directly into a MediaCodec input surface, then send encoded frames to a bounded desktop decoder queue. This requires native work and a real comparison; replacing transport alone cannot guarantee better quality. Reuse the app's paired authentication for that mode. Do not silently enable debugging or equate ADB authorization with Lyra pairing.

Compare Lyra and scrcpy using identical screen content, Wi-Fi, 1920-pixel capture, and bitrate. Record actual encoder, delivered fps, encode time, dropped frames, desktop decode load, and glass-to-glass latency. Test native resolution separately. The debugging backend is researched and proposed here; it is not implemented in dev0.0.2.

## Implemented in dev0.0.3

The new backend takes the direct MediaProjection/MediaCodec path described above. Android encodes into a hardware H.264 surface, streams encoded packets over pinned TLS, and Electron decodes them through WebCodecs. Bounded queues discard stale work and recover at a keyframe. App pairing and Android's capture approval authorize the session; Developer Options and ADB pairing are unnecessary. Desktop-to-phone viewing retains WebRTC.

This is implemented and passes a TLS-to-WebCodecs test with real synthetic H.264. Android APKs compile, but Pixel capture quality and latency still need physical acceptance. No scrcpy/ADB backend is shipped. See [dev0.0.3 verification](dev0.0.3-verification.md) for the protocol, limits, and acceptance steps.
