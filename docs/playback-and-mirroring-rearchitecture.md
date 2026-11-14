# Playback, mirroring, and USB rearchitecture

Investigation date: 2026-11-13. Original status: proposal based on the checkout and primary platform documentation. Implementation followed in dev0.0.12; see [release verification](dev0.0.12-verification.md). Descriptions of the old pipeline below record the investigation baseline. Physical latency measurement remains pending.

## Recommendation

Give Lyra two explicit operations: **Play on device** and **Mirror screen**. Let either use an available connection. Preserve the existing Rust identity, pairing, transfer engine, and user profiles.

For playback, send a media source and playback commands. The receiver owns decoding, audio, seeking, and presentation. For mirroring, capture and encode a live display with a strict freshness budget. USB changes the connection; it does not turn display capture into content playback.

Build direct playback for selected local media and accessible media URLs first. Evaluate USB with the existing Android capture backend and an opt-in ADB tunnel. Compare it against scrcpy on the same Pixel and laptop before replacing another video backend. Fix fullscreen and investigate mobile appearance independently of that work.

## What the current code actually does

The older design notes are historical. In particular, the root README still describes dev0.0.5 and makes statements about missing AirPlay and folders that later source contradicts. This proposal uses current code as its baseline.

### Android to Lyra desktop

The implemented path is:

`MediaProjection → MediaCodec input surface → H.264 packets → HTTPS upload → Rust relay → loopback fetch → WebCodecs → canvas`

[NativeCapture.kt](../apps/native/modules/lyra-engine/android/src/main/java/expo/modules/lyraengine/NativeCapture.kt) selects a hardware H.264 encoder on physical devices. It caps the long edge at 1920 pixels, requests 30 fps and 12 Mbps, disallows B frames, and requests a keyframe interval of 0.5 seconds. It has a four-packet sender queue and requests a keyframe after overflow. The native sender uses a TCP socket with TLS certificate pinning and HTTP chunked transfer.

This is live encoded capture. It creates no recording file. But for an already playing online video, the phone still downloads and decodes the original, composites it onto its display, and encodes the resulting screen again. The laptop then decodes that second stream. That extra work and generation loss are real even with a fast encoder.

[screen.rs](../crates/lyra-core/src/screen.rs) relays HTTP body chunks through a four-item channel. Those items are arbitrary byte chunks, not complete video frames. Waiting on the channel applies backpressure. It does not discard obsolete frames. TCP and HTTP buffering can contain additional old video outside that channel.

[NativeVideo.tsx](../apps/desktop/renderer/components/NativeVideo.tsx) parses packets, prefers hardware decode, keeps only the latest decoded output for painting, and draws on the next animation frame. It also waits up to 100 ms when the decoder queue has at least four entries, and only enters keyframe recovery above twelve queued decodes. These are candidate sources of accumulated age. They do not establish the cause of the user's observed delay.

Sender stats count transmitted frames and bytes. They report the encoder name but set encode time to `-1`. Canvas counters prove decoding/presentation occurred; neither gives glass-to-glass latency. Existing synthetic tests cannot establish Pixel capture performance.

### Other directions and AirPlay

[The shared screen controller](../packages/protocol/src/screen.ts) handles approvals, WebRTC signaling, and the native H.264 alternative in one class. Android supplies a native sender; desktop supplies a native receiver. Desktop-to-Android remains WebRTC. The native option currently describes the encoding path as its transport, which will become ambiguous when adding USB.

Android AirPlay sending reuses MediaProjection/MediaCodec and passes packets to its AirPlay sender. Desktop AirPlay sending uses a separate helper to capture and encode the desktop. Selecting AirPlay therefore does not currently add content handoff.

The [Linux AirPlay receiver](../apps/desktop/src/airplay-receiver.cjs) launches UxPlay with a video RTP output pipeline into the same canvas renderer and an audio `fakesink`. It has no integrated content-playback state or HLS player bridge. Upstream UxPlay documents some HLS playback support, particularly YouTube, and explicitly documents DRM restrictions. That is a useful bounded experiment, not evidence that Lyra already supports it or that all AirPlay applications will work. The Windows helper is a different implementation and needs its own assessment. [Upstream UxPlay documentation](https://github.com/FDH2/UxPlay)

### Missing audio and content semantics

The native packet format contains only video. Desktop capture explicitly disables audio, and Android currently blocks `RECORD_AUDIO` in its Expo configuration. A movie-playing product needs audio, volume, subtitles, duration, seeking, playback state, and errors. The current viewer's Pause freezes local presentation while reception continues. It does not pause the movie on the phone.

[LyraShareActivity.kt](../apps/native/modules/lyra-engine/android/src/main/java/expo/modules/lyraengine/LyraShareActivity.kt) already receives Android shared files and text. It sends them through the transfer system. A shared URL becomes a text file. A shared video becomes a file transfer. Neither starts remote playback. This is a good entry point for a new Play action.

## The AirPlay-like experience and its limits

Apple exposes AirPlay through applications' media players and route controls. Android remote playback similarly requires the sending app to use a supported route and send playback requests. That cooperation is why content handoff can avoid screen capture. [Apple AirPlay integration](https://developer.apple.com/documentation/avfoundation/supporting-airplay-in-your-app.md), [Android remote playback example](https://developer.android.com/reference/androidx/mediarouter/media/MediaRouter)

The achievable experiences differ by source:

| Source | Proposed Lyra behavior | Boundary |
| --- | --- | --- |
| Local video shared from a file manager or gallery | Serve its original bytes to the paired laptop; phone controls playback | URI permission, source lifetime, seekability, supported codecs |
| Direct MP4, HLS, or DASH media URL | Laptop fetches and plays the source | Authentication, expiring URLs, codecs, live-stream seek window |
| Ordinary webpage or YouTube share link | Offer Open on laptop; use a supported provider integration if one exists | A webpage URL is not a media URL; exact time and remote controls require cooperation |
| Video already playing inside Lyra | Transfer source, current position, and play state | Pause the phone only after the receiver confirms readiness |
| Video inside an unrelated third-party player | Use its Share action or supported media route | Lyra cannot promise access to that player's stream, credentials, or exact position |
| Protected subscription playback | Use the provider's supported receiver or authorized web playback | Receiver licensing and DRM remain necessary |
| Arbitrary app UI | Mirror screen | Secure windows may be excluded; capture permissions still apply |

Android MediaController exposes transport controls and app-provided metadata; that is not a guarantee of a transferable source URL. A custom MediaRouteProvider could make Lyra usable by compatible remote-playback apps, but it cannot force every Cast-only app to use it. Google describes its Web Receiver SDK as running on receiver devices such as Chromecast. Loading a page in Electron is not evidence of a compatible Google Cast receiver. [MediaController API](https://developer.android.com/reference/android/media/session/MediaController), [MediaRouter overview](https://developer.android.com/media/routing/mediarouter), [Cast receiver overview](https://developers.google.com/cast/docs/web_receiver)

Android's secure-window flag prevents protected window content from appearing in screenshots or on nonsecure displays. Audio playback capture also depends on the source application's capture policy. Changing the network or USB connection does not remove these constraints. [FLAG_SECURE](https://developer.android.com/reference/android/view/WindowManager.LayoutParams#FLAG_SECURE), [audio playback capture](https://developer.android.com/media/platform/av-capture)

## Proposed ownership and protocol

Keep the paired Rust control channel as the authority for Lyra sessions. Introduce a versioned capability exchange before offering actions. Older peers should continue using the existing screen and file protocols.

Separate these responsibilities:

- A session manager owns peer identity, consent, state transitions, cancellation, reconnect policy, and revocation.
- A playback session owns a source descriptor and authoritative receiver playback state.
- A mirror session owns capture, encoded video/audio, feedback, and keyframe recovery.
- A connection manager selects a verified LAN, USB tunnel, USB network, or later accessory route. It does not change the paired identity.
- Platform adapters own Android capture/content URI access, desktop playback/decoding, and external AirPlay helpers.
- A common viewer shell owns windowed and fullscreen presentation for either session type.

Keep AirPlay credentials and receiver authorization separate from Lyra pairing. AirPlay adapters should translate the capabilities they actually implement, rather than impersonate a full Lyra peer.

An illustrative playback protocol would include:

```ts
type PlaybackSource =
  | { kind: "remote-media"; url: string; mime: string }
  | { kind: "peer-media"; resourceId: string; mime: string; seekable: boolean }
  | { kind: "provider"; provider: string; contentId: string };

type PlaybackOffer = {
  version: 1;
  sessionId: string;
  source: PlaybackSource;
  positionMs: number;
  playWhenReady: boolean;
};
```

This is a proposal, not a schema already accepted by the engine. Add request IDs and ordered command revisions for load, play, pause, seek, volume, and stop. Receiver state should include loading/playing/paused/buffering/ended/error, effective position, duration or live window, and supported commands. Use a fresh session generation to reject delayed commands after reconnect or source replacement.

Handoff should prepare the receiver, seek, and acknowledge readiness before pausing a Lyra-owned local player. If loading fails, keep local playback available. Returning playback to the phone follows the same handshake. Shared third-party content cannot guarantee this automatic local pause.

For peer media, add an authenticated, session-scoped, range-capable read service. Resolve opaque resource IDs to native file descriptors or Android content URIs. Support HEAD and byte-range responses where the source permits seeking. Some content providers expose nonseekable streams; stage those to disk with explicit lifetime and space limits or report the limitation. Do not require a complete transfer before starting a seekable original file. The current resumable upload protocol remains useful for Save a copy.

For desktop playback, start with an HTML media element in the common viewer for supported files, then evaluate an HLS/DASH library or native playback adapter against real target formats. Do not assume Electron's packaged codec coverage. Preserve original encoded bytes by default. Negotiate a supported alternate format or explicitly transcode only when needed.

URL playback needs policy, not a generic unrestricted URL fetcher. Authorize the offer from the paired peer; validate schemes and redirect targets; scope local-resource access; keep credentials out of logs. Use the receiver's own provider login when required. Do not copy unrelated app cookies. A phone-proxy mode is a separate opt-in fallback because it retains phone bandwidth and availability dependencies.

## USB plan

### First experiment: carry the existing stream over ADB

On an explicitly selected, USB-connected, authorized Android device, an ADB reverse mapping can carry the phone's connection to the desktop engine. Retain TLS pinning and Lyra session approval. Android documents reverse port forwarding independently of any video implementation. [Android ADB reverse example](https://developer.android.com/develop/ui/views/layout/webapps/access-local-server)

This is not a command-only feature in the current app. `prepare_screen` embeds the desktop's advertised address into its response. Add a session-bound route override for a negotiated tunnel endpoint, and a way to bootstrap/control the session with Wi-Fi disabled. Do not replace the peer's persistent advertised address with loopback. Manage serial selection, mapping creation, disconnect, and cleanup in the desktop connection adapter. Remove only mappings Lyra owns.

Compare the same MediaCodec capture over LAN and USB, then compare scrcpy over USB and wireless. This isolates connection effects from capture and renderer effects. scrcpy already separates video, audio, and control sockets and presents video without an added buffer by default. It runs its capture server under Android's shell identity, which differs from an ordinary app's permissions. Pin matching client/server builds if it becomes an optional backend. [scrcpy architecture](https://github.com/Genymobile/scrcpy/blob/master/doc/develop.md)

Start a scrcpy comparison in its own view-only window. Integrate its stream into Lyra only if its measured advantage justifies owning that extra protocol and lifecycle. Its published latency figures are upstream claims, not predictions for this Pixel.

### Consumer connection without USB debugging

USB tethering can expose an IP route and reuse the paired network stack. It depends on the phone's tethering UI, desktop interface setup, and firewall behavior. Test loss of the prior Wi-Fi route and route identity before offering it as a supported path.

Android Open Accessory is another candidate. The laptop acts as USB host and the Android app opens an accessory stream after permission. This needs desktop USB integration, framing, authentication, hotplug handling, Linux permissions, and Windows driver validation. Hardware support is not universal. Prototype it on the Pixel and both desktop platforms before committing to a consumer promise. [Android USB accessory documentation](https://developer.android.com/develop/connectivity/usb/accessory)

A cable removes Wi-Fi contention only when media actually follows the USB route. It does not eliminate capture, encoding, decoding, or display delay, and it does not make compressed video lossless.

## Mirroring latency work

Retain the current backend while collecting evidence. The most useful first changes are timestamped diagnostics, receiver feedback, and congestion adaptation.

Record session generation, frame sequence, encoder output time, sender queue age, write duration, relay queue age, receiver arrival, decoder submission/output, and presentation submission. Use monotonic clocks. Estimate clock offset and uncertainty before comparing timestamps across devices; presentation timestamps alone do not measure network delay. Renderer submission is not proof the pixels have appeared on the panel.

Measure actual glass-to-glass delay with a visible changing counter and high-speed filming of both displays. Compare idle UI, scrolling, and moving video. Record median, tail delay, frame drops, freeze duration, CPU/GPU load, thermal state, actual bitrate, and A/V drift when audio exists. Run simultaneous file transfers to expose congestion.

Replace arbitrary-chunk backpressure with complete-frame parsing and a bounded *age* budget where stale work can safely be abandoned. Never drop arbitrary bytes from an H.264 stream. When abandoning a dependent frame sequence, discard through a fresh decoder configuration/keyframe boundary and request a new keyframe. The existing sender can request a keyframe for its own overflow; it needs receiver-triggered recovery too.

Add bitrate/resolution/fps feedback before increasing quality. On a stalled reliable byte stream, a new connection and session generation may be necessary to discard already queued bytes. Evaluate WebRTC's native hardware encoder integration and congestion control against an instrumented TLS baseline before choosing a production wireless transport. Reliable QUIC streams also preserve ordering; naming QUIC alone does not solve stale-video accumulation. Datagrams would require loss recovery, packetization, and congestion-control work that Lyra currently does not own.

For mirror audio, add permitted Android playback capture, an audio codec, a timestamped track, and clock synchronization. Design the drift policy before displaying a Play audio switch. Avoid unintentionally capturing the microphone. Protected source audio may remain unavailable.

## UI findings and required behavior

### Desktop fullscreen

Both [Viewer.tsx](../apps/desktop/renderer/components/Viewer.tsx) and [AirPlayViewer.tsx](../apps/desktop/renderer/components/AirPlayViewer.tsx) request fullscreen on `document.documentElement`. The rules in [style.css](../apps/desktop/renderer/style.css) target `.viewer-shell:fullscreen`, so the rules that hide the chrome do not match. Fullscreen also needs explicit removal of the device frame border, canvas rounding, camera cutout, stage padding, and windowed sizing.

Use one viewer fullscreen controller for native window state and HTML fullscreen events. Handle F11 as a toggle and Escape as exit. Fn+F11 reaches the app as F11 only when the keyboard emits that key. Avoid a global shortcut that captures keys while another app is active. Check DOM-initiated fullscreen and native fullscreen independently.

Fullscreen acceptance means an opaque black background, square video edges, no title bar or window controls, and transient playback controls that hide when idle. Preserve aspect ratio by default; a portrait phone image may have black side bars. Fill is an explicit crop choice. Fullscreen must use the whole display while preserving the content aspect ratio.

The [viewer-size IPC handler](../apps/desktop/src/main.cjs) currently recomputes window bounds from stream geometry. Guard it during fullscreen/maximized states, and restore the prior windowed bounds on exit. Rotation must not shrink or move a fullscreen window. Keep the transparent outer background and separate control strip in windowed mode.

### Mobile appearance

The active UI uses `useColorScheme()` in [features/ui.tsx](../apps/native/features/ui.tsx), and Expo configuration specifies automatic appearance. The separate Uniwind [theme context](../apps/native/contexts/app-theme-context.tsx) and [toggle](../apps/native/components/theme-toggle.tsx) are not mounted by the current app root. Wiring that toggle alone would leave the active screens using a different theme authority.

There are also native Compose Hosts, native compact tabs, system bars, and hardcoded colors. The exported Android share activity explicitly uses `Theme.Material.Light.Dialog.Alert`, so that dialog cannot follow dark appearance as configured. This is a confirmed inconsistency; the exact cause of the reported whole-app switching failure needs reproduction on the phone. Do not claim it is fixed from a source audit.

Use one resolved system appearance for app tokens, Expo/native Hosts, navigation, modal roots, and system bars. Retain DM Sans and the exact compact-tabs package. If a manual override is later desired, store System/Light/Dark in one place and derive all layers from it. Test switching while the app is visible, while backgrounded, with a drawer open, during playback, and through the external Android share target. Inspect the generated native configuration and native component theme invalidation as well as React rerenders.

## Implementation order and evidence gates

1. Fix fullscreen and reproduce/fix system appearance as a small release. Verify both native and AirPlay viewers, keyboard exit, rotation, fit/fill, native controls, dialogs, and live system theme changes.
2. Add playback capabilities and the common session lifecycle. Ship Play on laptop for a selected seekable local video and a direct unprotected URL, with sound, seek, volume, stop, and phone-side controls. First physical proof: the phone can leave the movie UI while the laptop continues playing original media.
3. Add the native media read service and Android Share entry points. Keep Send a copy and Play on device distinct. Test temporary URI grants, source removal, seek ranges, interrupted connections, receiver codec rejection, session revocation, and receiver readiness failure.
4. Instrument mirroring, then run the LAN/USB/scrcpy comparisons. Agree a measured latency and quality target on this hardware before selecting a replacement wireless backend. Synthetic TLS tests remain regression coverage only.
5. Ship an opt-in USB debugging mode if the tunnel or scrcpy experiment succeeds. Validate Wi-Fi-off startup and teardown, multiple attached devices, unauthorized devices, reconnect, and cleanup.
6. Evaluate accessory USB and cooperative Android media routes. Add bounded provider/AirPlay content integrations only against named apps and real receivers. Expand supported capabilities as acceptance evidence exists.

For every desktop behavior change, run `./scripts/build-desktop.sh` and verify the running local installation and release label. Preserve `~/.config/Lyra`, identity, and pairings. For Android changes, build the standalone APK, check `adb devices -l`, install with an explicit authorized physical Pixel serial if available, and verify its package version. Never uninstall or clear app data to make an upgrade succeed. These steps apply to implementation releases; this investigation changes documentation only.
