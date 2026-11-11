# Pairing two computers

Open **Add device** on either desktop. If the other computer appears under Nearby devices, choose **Request access**. Compare the verification code on both computers, then approve on the receiving computer. Cancel rejects the request without granting trust.

If discovery does not find the other computer, open **Add device** there, copy **This device's pairing link**, and paste it into **Other device pairing link** on the first computer. A full `lyra://pair/…` invite includes the device identity, pinned certificate fingerprint, addresses and QR authorization token. Exchanging it uses the existing QR consent mechanism. Share it only with the intended device. The verification code alone cannot locate a computer and cannot be used as an invite.

Manual invites do not require multicast. They still require a reachable local address and Lyra running on both computers. Allow Lyra through the firewall on both ends. If the network blocks device-to-device traffic, use a network that permits it. An invite does not bypass network access rules or enable Tailscale pairing by itself.

The implementation already advertises and browses `_lyra._tcp.local.` without a platform filter. It checks advertised endpoints against the pinned TLS fingerprint before listing a device. Nearby pairing uses signed requests and explicit receiving-device approval. The previous Add device dialog only offered phone scanning, while manual invite entry was hidden in Settings. This follow-up exposes the existing desktop pairing paths without changing authentication or approval rules.

Run `pnpm test:desktop-pairing` after building the renderer and `cargo build --bin lyra-engine`. It launches two Electron desktops with distinct temporary profiles and ephemeral ports. It records multicast discovery separately from request approval/rejection, invalid input, and valid/forged invite checks in `artifacts/desktop-pairing-smoke.json`. Same-host discovery is not proof that multicast or TCP works between two physical computers.
