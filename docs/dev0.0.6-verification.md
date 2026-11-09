# dev0.0.6 verification

This release adds content selection and addresses the chunk timeout shown during a Pixel-to-desktop upload. The screenshot shows a paused transfer, not evidence that the Android process crashed.

## Content selection

Both apps can select files, media, clipboard content and text, plus folders packaged as ZIP archives. Android uses the system photo picker for photos/videos on API 33+, a document picker for audio, and the Storage Access Framework for folder trees. It does not request broad photo-library or all-files access. Its App selector lists launchable applications and exports their APKs; split applications travel in an `.apks` ZIP containing the base and split APKs. App data is excluded. Desktop's App package selector chooses existing installer/package files. Archives are received as files and are never automatically extracted or installed.

Text messages carry a content-kind field alongside the existing resumable file protocol. They are saved as UTF-8 `.txt` files and have a received-text preview and Copy action. Text input and preview are limited to 256 KiB. Missing kind fields default to `file`, preserving existing journals and compatibility with older file-only peers. Clipboard reads happen only after pressing Paste. Prepared archives stream from storage instead of loading a whole folder into JavaScript memory. Keep enough local space for the archive. Android releases staged sources after completion/cancellation; desktop removes its generated sources once every referencing transfer has completed/cancelled, retaining paused sources for resume.

The mobile composer is mounted at the app root in a React Native modal with its own gesture root, backdrop, scrolling sheet and bottom safe-area padding. The exact native compact-tabs bar is hidden while this modal is open. This removes the old screen-local sheet/native-tab stacking conflict. Failed sends retain unsent draft items; successfully queued items are removed individually.

## Timeout and recovery

The upload client previously inherited a 30-second total request timeout. Later pipelined chunks also had a fixed 15-second wait for their predecessor. Either limit could expire while a slower transfer was still progressing; the screenshot alone does not establish which condition occurred on the Pixel.

Chunk requests now have a 30-second idle-progress watchdog, shared by their ordered upload window, with a separate one-hour upper bound. Cancellation remains checked while awaiting the response. Receiver ordering waits observe incoming activity rather than a fixed total delay. Transient transport failures get up to three attempts with a new signed nonce, status/checkpoint recovery and short backoff. An identical retransmitted committed range is acknowledged after checking the saved bytes; conflicting bytes are rejected. Durable checkpoints, file syncing and the final SHA-256 verification are retained. Exhausted transport recovery displays a readable saved-progress/Resume message instead of a raw request URL.

## Local evidence

- Rust unit tests cover uploads progressing beyond 30 seconds, idle timeout and cancellation during a stalled request. Integration coverage checks repeated committed chunks, conflicting retries and preserved text metadata.
- `pnpm test:slow-transfer` runs two actual native TLS engines behind a bounded TCP relay. A 16 MiB + 64 KiB transfer crossed a 0.375 MiB/s shared direction budget in about 44 seconds with zero retries and matching saved-file SHA-256. A second case deliberately drops connections during the first chunk; automatic retries complete with matching SHA-256 and no manual Resume. These are correctness tests, not Wi-Fi throughput benchmarks.
- `pnpm test:selection` checks UTF-8 byte limits, staged text, nested ZIP entries, empty directories and symlink exclusion. `pnpm test:selection-ui` drives an isolated real Electron app and second native engine through Paste, text send, native folder selection, ZIP transfer, incoming text preview and Copy. Clipboard mocks affect only that isolated process.

Physical Android photo/folder/app pickers, modal gestures and Pixel Wi-Fi throughput require acceptance on the phone. A successful Android build does not prove those interactions or fix the reported ~2 MB/s result. Windows runtime acceptance remains separate.

Final local checks pass: 8 Rust unit tests, 12 integration tests, Clippy with warnings denied, rustfmt, both TypeScript checks, 7 screen-session tests, 3 transfer-format/privacy tests, 2 selection unit tests and the native-text guard. The packaged Electron selection test passes all five cases, including media bytes and staging cleanup. The packaged smoke test confirms the font, folder picker, unselected-path rejection and background engine.

Standalone and development APKs both build with `dev0.0.6` / versionCode 7. Both verify with the same signing certificate as dev0.0.5. All 64 native libraries in each APK pass ELF/ZIP 16 KB alignment checks, and both ABIs contain the refreshed native engine code. All five staged package checksums pass. The actual running desktop installation matches the final AppImage checksum and preserves the existing identity and one pairing. Sanitized results and package hashes are in [benchmarks/dev0.0.6.json](benchmarks/dev0.0.6.json).
