# Third-party software and assets

The Apache 2.0 license covers Lyra's original work. The components below retain
their upstream licenses and copyright notices. The build also uses dependencies
recorded in `Cargo.lock`, `pnpm-lock.yaml` and the Android Gradle files.

| Component | Terms and source |
| --- | --- |
| Kite | LGPL 3.0. Android compiles the modified library from [the vendored source](apps/native/modules/lyra-engine/third_party/kite). Its notice records the upstream revision and Lyra's changes. |
| Doubletake | LGPL 3.0, with the accompanying GPL 3.0 text. Desktop runs it as a separate executable. The build ships the source at the pinned revision, with Lyra's Windows changes where applicable. |
| UxPlay | GPL 3.0. Linux runs it as a separate executable. The build ships the matching patched source, license and build notice. |
| Windows GStreamer and helper libraries | Terms vary by component. The [package lock](scripts/windows-gstreamer-lock.json) records license identifiers and matching source archives. The staging script includes package notices and source archives. |
| Node USB and libusb | MIT and LGPL. The desktop engine resources include the matching source, license texts and rebuild instructions. |
| DM Sans | SIL Open Font License 1.1. Desktop and Android ship the font copyright and license from their own font packages. |
| Electron and Chromium | Electron ships its license and Chromium's third-party notices alongside the runtime. The desktop renderer also generates a notice for its bundled dependencies. |

Apply Lyra's changes to third-party code under the terms recorded with that
component. In particular, [the UxPlay patch](patches/uxplay-session-events.patch)
uses GPL 3.0 and [the Doubletake patch](patches/doubletake-windows.patch) uses
LGPL 3.0. See the [release instructions](releases/README.md) before distributing
a package.
