# USB tunnel recovery

Lyra previously retained its in-memory USB connection after an ADB forward or reverse mapping disappeared. Refreshing USB devices still reported that connection. This was reproduced with the paired physical Pixel 6 by removing Lyra's forward mapping while keeping the phone connected and authorized.

The desktop now checks both mappings and the phone's authorization before reporting an active USB route. It removes stale routes and their remaining owned mapping. The USB panel checks active connections every five seconds and reads existing connections when mounted. A failed ADB query leaves the last known state intact until a later successful query.

Validation includes unit coverage for a missing device, forward mapping, or reverse mapping; reconnecting after each failure; temporary ADB errors; and preserving unrelated mappings. Run `pnpm test:usb` and `pnpm --filter desktop check-types`.

The physical Pixel 6 recovery test passed against the rebuilt installed `dev0.0.13` application. Both forward- and reverse-mapping loss cleared automatically in the UI, and reconnecting succeeded after each. Installed-app verification retained all three paired devices and the existing identity.

For physical validation, start `scripts/start-pixel-qa.mjs` through `scripts/with-qa-display.mjs`. Set `ANDROID_SERIAL` to the authorized physical phone and `LYRA_PEER_ID` to its existing paired identity, then run:

```sh
node scripts/with-qa-display.mjs node scripts/usb-recovery-smoke.mjs
```

The smoke test requires no existing USB routes. It connects through the installed application's IPC, removes each of its own tunnel mappings in turn, waits for the UI to clear the connection, and verifies reconnecting. It writes `artifacts/usb-pixel-recovery.json` and removes its routes on completion. It preserves the profile and pairing records.

For video testing, the Pixel's moving `scripts/fixtures/native-capture.html` pattern delivered approximately 30 fps with the device panel closed. Keeping the device panel's simultaneous scrcpy capture running caused the hardware encoder to stall. Treat that as test interference; this change does not claim a video-quality or latency improvement. Close the device panel after approving capture before measuring Lyra's video.

## USB setup UX

The panel now has its own paired-phone selector, independent of the transfer destination. A single authorized ADB device is selected automatically. USB debugging is labeled as recommended when already enabled; accessory mode is explicitly experimental and explains how to approve it on Android, including the Settings fallback when no prompt appears. A pending connection shows that it is waiting for Android approval. Active accessory connections display the paired phone's name and a disconnect button even when the instructions are collapsed. Device selectors show readable names, and the optional standalone scrcpy viewer is under Advanced.

On the physical Pixel 6, the accessory setup flow showed the waiting indicator, connected after Android's “Only this time” approval, displayed the paired phone's name, and cleared its status after disconnecting.

The final installed build also streamed the moving capture pattern over accessory USB. Across a 10.052-second sample it decoded 302 frames and presented 301, approximately 30 fps. The accessory connection was active and no Lyra ADB forward/reverse tunnel was present; the only TCP reverse mapping served the synthetic source page. The device panel was closed during the measurement. This is a short functional test, not a sustained-performance or glass-to-glass latency measurement.
