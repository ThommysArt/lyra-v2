# Peer networking

Each paired device defaults to **Local only**. Settings on desktop and Android can enable **Local first, Tailscale fallback** independently for that peer. Enable it on both devices. The policy and manually entered endpoints persist in the engine journal; identity, pairing sessions, signatures and TLS certificate pins stay intact.

Settings lists the device's current IPv4 endpoints. Copy an endpoint to the other device's paired-device settings when discovery is unavailable. Enter complete HTTPS IP addresses with the engine port, separated by commas. Saving an address does not replace trust or pair a new device. Initial pairing still needs a reachable local endpoint and the existing pairing link/QR or approval flow. Overlay-only initial pairing is not supported by this change.

The engine advertises interface endpoints in pairing links and authenticated pings. It learns alternatives from trusted pings and mDNS and checks TLS certificate possession before using an endpoint. It tries the explicit local endpoint for up to 300 ms, then probes local alternatives concurrently for up to 1.2 seconds, then permitted Tailscale IPv4 alternatives for up to 1.2 seconds. All probes disable proxies and redirects. An SSID match never establishes reachability. There is no subnet scan, public relay, automatic Tailscale login or access-rule change.

Control, pairing reconnection, transfer chunks and resume use this route selection. A stalled transfer retains its normal durable resume behavior. Android's native H.264 upload resolves the receiver through the engine and keeps the paired certificate pin and per-session upload token. Both incoming control and chunks reject Tailscale sources unless allowed for that peer; native uploads enforce the same policy. Changing the policy closes the active screen session through Settings.

WebRTC media remains managed by the platform ICE implementation, with no TURN service. Successful control signaling does not establish WebRTC media reachability or prove a local media path. This change does not promise WebRTC fallback over Tailscale. AirPlay uses its own receiver discovery and media transport and does not gain overlay support. Only IPv4 overlay endpoints are supported; the engine listener is IPv4.

Tailscale must be installed, connected on both devices, include Lyra in Android VPN routing, and permit the engine port in its access rules. Tailscale uses `100.64.0.0/10`; another CGNAT network can conflict with that range. Lyra recognizes the range but does not authenticate a Tailscale account or install/configure a VPN. Use addresses assigned to your actual peers.

Official references: [Tailscale addresses](https://tailscale.com/docs/concepts/tailscale-ip-addresses), [Android app routing](https://tailscale.com/docs/features/client/android-app-split-tunneling), [CGNAT conflicts](https://tailscale.com/docs/reference/troubleshooting/network-configuration/cgnat-conflicts).

## OMNES observation, 10 November 2026

The desktop had Wi-Fi IPv4 `10.6.26.69/20`; the authorized Pixel 9 had `10.6.27.26/20`. Lyra's saved phone endpoint was `https://192.168.1.143:53328`, which timed out in a bounded TCP check. TCP to `10.6.27.26:53328` connected in about 100 ms and its TLS certificate digest matched the existing paired fingerprint. This demonstrates local peer reachability for that connection and a stale saved endpoint. It does not establish AP isolation, multicast filtering, or the behavior of all enterprise Wi-Fi segments.

The desktop Tailscale daemon reported a logged-in identity, but its interface had no assigned IPv4 address or table-52 routes. The Pixel had no active VPN IPv4 interface. The only Tailscale peer listed was an old Pixel 6 last seen 63 days earlier, not this Pixel 9. Real overlay transfer, native video and WebRTC tests therefore remain unvalidated.

Installed desktop validation passed for `dev0.0.7` using the real `~/.config/Lyra` profile: the packaged release label, identity and one paired Pixel were preserved, with no renderer errors. A Settings test saved `https://10.6.27.26:53328`, toggled Tailscale on and off, reloaded and checked the journal. An authenticated `checkPeerConnection` then succeeded at that local endpoint. The installation was restarted with Local only saved for the Pixel.

Automated validation: 9 Rust unit tests, 14 engine integration tests, 7 screen-controller tests, all workspace type checks and the native text check passed. Coverage includes old-journal defaults, persistent per-peer permission and endpoints, bounded failure, disabled-overlay rejection, local endpoint recovery, certificate mismatch, pairing/restart, transfer/resume and screen capability handling. Real overlay success is still an environmental validation gap.
