# Privacy in Lyra

Lyra file transfer and screen sharing use connections between your devices.
Lyra has no account service or hosted relay. Device discovery advertises
connection information on the local network while discovery is active.
Pairing exchanges device names, network addresses and public keys.

The app stores settings, device identity, paired device records and transfer
history on the device. It also keeps the file references needed to resume
transfers. Desktop stores app data in its profile. Android stores app data in
app storage and uses Android Keystore to protect its identity. Received files
stay in the configured receive folder.

Files and shared screens, including permitted audio, go to the peer you choose.
When you play a URL on a device, that device contacts the media host. Optional
Tailscale connections use your own Tailscale network. With **Connect Tailscale
when needed** enabled, a send or Files operation to a permitted peer can
connect the device's existing VPN profile. This can affect DNS and routing
for other apps. Lyra leaves the VPN connected until you disconnect it.
Lyra stores known peer addresses locally to help it reconnect. AirPlay exchanges data
with the AirPlay device you use.

Remove a paired device in Lyra to revoke its pairing. Remove saved files through
your device's file manager. If you send a diagnostic report to the project,
review its logs and screenshots for private data first.
