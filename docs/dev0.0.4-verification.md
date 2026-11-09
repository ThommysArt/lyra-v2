# dev0.0.4 verification

This revision addresses the Pixel feedback on dev0.0.3. Physical Pixel latency, Android folder-picker behavior, tab gestures, and Windows runtime acceptance remain unverified on this host.

## Video

The previous receiver treated a decode queue larger than two as a reason to discard deltas until the next keyframe. Coalesced network reads triggered this during otherwise valid bursts. Repeated identical H.264 configuration packets also reset the decoder while frames remained queued. The receiver now gives the decoder time to drain a burst and ignores identical configurations. A synthetic test sends two complete 60-frame GOP bursts through pinned TLS and requires all 120 frames to decode, in landscape and portrait.

Android retains a 1920-pixel long edge and 12 Mbps target, with a 30 fps cap, no B frames, and half-second keyframe intervals. The new native TLS writer uses a TCP socket with TCP_NODELAY and a 64 KiB send buffer instead of the HTTP library's upload buffering. It streams HTTP chunks directly. A blocked write lasting two seconds stops the session with an error instead of leaving a frozen screen indefinitely. Encoder output remains bounded to four packets. These changes require a Pixel retest; compilation and synthetic decoding do not establish physical latency.

The viewer has a transparent outer background, an independent title/control strip, and the device frame beneath it. Playback controls overlay the screen on hover or keyboard focus. Transparent window behavior needs Windows acceptance.

## Transfers

The engine negotiates two uploads in flight and 2 MiB chunks. Native read-ahead prepares the next chunk. The receiver may buffer the next authenticated body while writing the preceding one, but commits only contiguous offsets. File data and journal checkpoints remain durable before acknowledgement; checksums and full-file verification are retained. Older receivers use one upload at a time.

Live speed samples use bytes crossing the request body, with a three-second exponential average, rather than decaying to zero between 16 MiB checkpoint updates. Displayed file offsets remain durable checkpoints. A speed reading is local transport throughput, not proof the other device has finished saving. Completion still waits for the final destination and checksum validation.

Both platforms default to Downloads/lyra. Desktop folder selection validates write access, persists across restart, and requires pending receives to finish or be cancelled before changing directories. Existing completed destinations remain untouched; unfinished files in the old default are migrated. Android uses the system document-tree picker and persists its access grant. Its private staging area remains separate from the chosen final destination, with crash-safe publication checkpoints and save acknowledgement.

## Pairing and lifecycle

QR invites contain an ephemeral secret in addition to the pinned device identity. Presenting that secret approves pairing without comparing codes. Discovery-only requests still require verification. Expired QR secrets fail with a request to scan the current code. QR pairing commits immediately; manual approval sends a notification that prompts immediate completion. Approved incoming rows no longer retain an actionable Pair button.

Unpair, pairing rejection, transfer cancellation, and terminal screen messages enter a persistent retry queue. Verified discovery updates queued destinations after an address change. Unpair messages identify the exact pairing transaction, preventing an old notification from removing a new pairing. Revocation cancels unfinished transfers and the matching screen session. Unknown and duplicate revocations do not display notifications. Screen requests have a 45-second approval timeout, and native capture approval no longer blocks snapshot/event polling.

## UI

Desktop components were generated with shadcn's named Luma preset, recorded as base-luma in components.json. Buttons, device selection, switches, inputs, and progress use generated components. The desktop follows system light/dark appearance. DM Sans is bundled locally for desktop and mobile, including native Compose button labels and Android compact-tab labels.

Mobile retains the exact expo-native-compact-tabs 0.2.1 package, with new outline icons and a narrower bar. Transfers choose a destination in a bottom sheet. Spacing is reduced across both apps. System-owned permission prompts and document pickers retain system typography.

## Verification and artifacts

Automated checks and final package results are recorded in artifacts/ and releases/dev/0.0.4/. The installed desktop must be verified separately in ~/.local/state/lyra/installation.json; isolated Electron tests alone do not establish that the user's app was updated.

Upgrade the Android APK without uninstalling to preserve identity and pairings. Update both devices for the pipeline and lifecycle changes. The development client requires a rebuild for the new native modules and compact-tab font patch; subsequent JS styling edits can use Metro.

The restart stress test exposed an old engine saving after its replacement had started. Shutdown now waits for any current journal write, and saves from a stopped engine fail. A regression test verifies that the old instance cannot overwrite the replacement's settings or identity. Final Rust validation passes five unit tests and eleven integration tests, including 100 pairing/restart cycles; Clippy denies warnings.

Cancellation propagation is checked over real TLS, including a declined offer remaining cancelled at both ends. The sender also preserves cancellation if an earlier chunk acknowledgement arrives late.

## Physical acceptance for this build

Upgrade both devices. On the Pixel, install as an upgrade without uninstalling. Scan a fresh desktop pairing QR and verify that it pairs without code confirmation. Check the narrower outline-icon tab bar, drag selection, compact scrolling, and the Transfers destination drawer in light and dark appearance.

Choose a receive folder on each device, restart, and receive a file there. On Android, also switch back to Downloads/lyra. Send a large file in both directions and check the saved bytes, sustained speed, and final average. Decline an offer, cancel an active transfer, decline screen sharing, and remove a pairing. Check that both devices reflect the outcome; repeat unpairing with the other device temporarily offline, then reconnect it.

For phone-to-desktop video, compare scrolling text and video on the same Wi-Fi against dev0.0.3. Record encoder name, dimensions, delivered fps, bitrate, visible stalls, and glass-to-glass latency. Switch mobile tabs, rotate twice, stop from either app, and stop through Android's capture indicator. The viewer should show only the independent title strip and device frame with transparent surroundings. Windows rendering, transparency, and installer acceptance remain separate checks.

## Final build results, 2026-11-09

- Desktop dev0.0.4 with base-luma and DM Sans is installed and running. Its profile identity and one paired device are preserved. Packaged smoke tests pass, including the folder picker and typography. The installed engine matches the tested release binary, SHA-256 `88056b10075de57c84e77e0bfbe122790dcc04a1e7adce4ee0f2ec3c8de1eb1b`.
- Standalone and development APKs both built successfully with version name dev0.0.4 and version code 5. Both share the dev0.0.3 signing certificate and pass ELF/ZIP 16 KB alignment checks for all 64 native libraries. Embedded engine text and read-only data sections match the refreshed source libraries for ARM64 and x86_64.
- All five staged release package checksums pass. APK static validation is distinct from physical Android runtime acceptance. No Android instrumentation or Pixel capture result is claimed for this revision.
- Rust: five unit tests and eleven integration tests pass; Clippy denies warnings. Desktop/native TypeScript checks, seven screen-session tests, transfer helpers, and the RN text guard pass.
- Synthetic native H.264 playback decodes all 120 burst frames through pinned TLS, including repeated configuration packets, orientation, transparency, light mode, device selection, and stopping. Reverse WebRTC synthetic media checks pass.
- Final quiet benchmark: median **95.49 MiB/s**, six 128 MiB incompressible transfers over loopback, all saved-file SHA-256 checks pass. Native peak RSS is 49.3 and 45.7 MiB. Pairing takes 3.83 ms on loopback. These are measurements on one host, not Pixel Wi-Fi performance or physical screen latency. Full report: artifacts/dev004-transfer-benchmark.json. The preliminary run that overlapped package checksum reads is retained separately and is not the final result.
