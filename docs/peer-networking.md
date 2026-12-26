# Peer networking

## Browse a computer from Android

1. In Lyra on Android, open **Files** and select a paired computer. The browser opens at the filesystem root. On Windows it opens at the root of the drive where Lyra stores its app data.
2. **Automatic** tries an active Lyra USB connection, then Wi-Fi / LAN, then Tailscale if enabled. Choose **Tailscale** to use it directly.
3. Choose a file to download to **Downloads / lyra**. Supported images up to 25 MB also have **Copy image**.

Browsing uses the desktop user's file permissions. It skips common operating-system directories, hidden items, symbolic links, and special files. To revoke access for a device, turn off **Allow read-only file browsing** under **Settings → Paired devices** on the computer.

For remote access, enable **Allow Tailscale** for the pairing on both devices. Keep Tailscale connected on the phone and the computer, and leave Lyra running on the computer. If Lyra has yet to learn the computer's Tailscale endpoint, copy it from the computer's Lyra Settings into the phone's alternate endpoints.

## Route policy

Each paired device defaults to **Local only**. Settings on desktop and Android can enable **Local first, Tailscale fallback** independently for that peer. Enable it on both devices. The policy and manually entered endpoints persist in the engine journal; identity, pairing sessions, signatures and TLS certificate pins stay intact.

Settings lists the device's current IPv4 endpoints. Copy an endpoint to the other device's paired-device settings when discovery is unavailable. Enter complete HTTPS IP addresses with the engine port, separated by commas. Saving an address does not replace trust or pair a new device. Initial pairing still needs a reachable local endpoint and the existing pairing link/QR or approval flow. Overlay-only initial pairing is not supported by this change.

The engine advertises interface endpoints in pairing links and authenticated pings. It retains a previously learned Tailscale address when a paired device stops advertising one. Discovery supplies hints. The engine checks the peer's TLS certificate and signs requests. Probes disable proxies and redirects.

Automatic selection tries the current USB mapping first. A failed mapping is discarded. Network selection reuses a verified route for up to 30 seconds. Otherwise the preferred local address gets a head start of about 150 ms over other local addresses. Permitted Tailscale probes can start after 450 ms while LAN probes are pending. A search has a five-second budget, with at most four LAN and two Tailscale probes per peer and twelve probes globally. Later searches favor untried addresses over recent failures. Explicit channel choices stay on the selected transport.

### Connect Tailscale when needed

1. Install Tailscale, sign in and complete device and VPN approval on each device. Check that the devices can reach each other and that Lyra is running on the receiver.
2. Enable **Allow Tailscale** for the paired device at both ends. Check the peer's Tailscale address in Lyra or save the alternate endpoint manually.
3. Enable **Connect Tailscale when needed** on the device initiating a send or Files operation. Lyra can request a local connection after a failed attempt. Background heartbeats never request activation. Requests are limited to one per minute across peers.

On Ubuntu and Windows, Lyra checks the installed CLI's backend status and runs `tailscale up` without flags for a stopped profile. The user must have permission to control the service. On Android, Lyra uses Tailscale's explicit connection intent when available and skips activation if a VPN is already active. Android background restrictions and Tailscale versions can require opening Tailscale manually.

Lyra leaves the VPN connected. The local profile can affect other apps, DNS and exit-node routing. Lyra cannot switch on a remote device, sign in, approve a VPN prompt or change firewall and tailnet rules. If the receiver is offline, reconnect it and use **Retry now** on the sender.

### Other connections

Control, pairing reconnection, transfer chunks and resume use this route selection. A stalled transfer retains its normal durable resume behavior. Android's native H.264 upload resolves the receiver through the engine and keeps the paired certificate pin and per-session upload token. Both incoming control and chunks reject Tailscale sources unless allowed for that peer; native uploads enforce the same policy. Changing the policy closes the active screen session through Settings.

WebRTC media remains managed by the platform ICE implementation, with no TURN service. Successful control signaling does not establish WebRTC media reachability or prove a local media path. This change does not promise WebRTC fallback over Tailscale. AirPlay uses its own receiver discovery and media transport and does not gain overlay support. Only IPv4 overlay endpoints are supported; the engine listener is IPv4.

Tailscale must be installed, connected on both devices, include Lyra in Android VPN routing, and permit the engine port in its access rules. Tailscale uses `100.64.0.0/10`; another CGNAT network can conflict with that range. Lyra recognizes the range but does not authenticate a Tailscale account or install/configure a VPN. Use addresses assigned to your actual peers.

Official references: [Tailscale addresses](https://tailscale.com/docs/concepts/tailscale-ip-addresses), [Android app routing](https://tailscale.com/docs/features/client/android-app-split-tunneling), [CGNAT conflicts](https://tailscale.com/docs/reference/troubleshooting/network-configuration/cgnat-conflicts).

## OMNES observation, 10 November 2026

The desktop had Wi-Fi IPv4 `10.6.26.69/20`; the authorized Pixel 9 had `10.6.27.26/20`. Lyra's saved phone endpoint was `https://192.168.1.143:53328`, which timed out in a bounded TCP check. TCP to `10.6.27.26:53328` connected in about 100 ms and its TLS certificate digest matched the existing paired fingerprint. This demonstrates local peer reachability for that connection and a stale saved endpoint. It does not establish AP isolation, multicast filtering, or the behavior of all enterprise Wi-Fi segments.

The desktop Tailscale daemon reported a logged-in identity, but its interface had no assigned IPv4 address or table-52 routes. The Pixel had no active VPN IPv4 interface. The only Tailscale peer listed was an old Pixel 6 last seen 63 days earlier, not this Pixel 9. Real overlay transfer, native video and WebRTC tests therefore remain unvalidated.

Installed desktop validation passed for `dev0.0.7` using the real `~/.config/Lyra` profile: the packaged release label, identity and one paired Pixel were preserved, with no renderer errors. A Settings test saved `https://10.6.27.26:53328`, toggled Tailscale on and off, reloaded and checked the journal. An authenticated `checkPeerConnection` then succeeded at that local endpoint. The installation was restarted with Local only saved for the Pixel.

Automated validation: 9 Rust unit tests, 14 engine integration tests, 7 screen-controller tests, all workspace type checks and the native text check passed. Coverage includes old-journal defaults, persistent per-peer permission and endpoints, bounded failure, disabled-overlay rejection, local endpoint recovery, certificate mismatch, pairing/restart, transfer/resume and screen capability handling. Real overlay success is still an environmental validation gap.

Final-source builds used code revision `fb427e43ffd87fcdd3b7dfed024faf55d51cdb40`. The desktop build/install script passed again, and the running installation checksum matched the staged AppImage. The standalone Android release build succeeded and the staged universal APK was installed with `adb -s 46170DLAQ0012D install -r`. Package verification reported `dev0.0.7`, version code 8, the same app UID 10419 and the original first-install timestamp of 4 November. No uninstall, data clear or identity reset was used.

The Pixel was locked after upgrade and its connection service was stopped. Bringing the app forward did not unlock it; a bounded post-upgrade connection check was refused. Android's post-upgrade runtime identity/pairing and native Settings interaction remain to be checked after unlocking and starting connections. The successful authenticated local reconnection above was verified before the Android upgrade. Desktop Settings persistence and paired-device retention were reverified on the final installation.
