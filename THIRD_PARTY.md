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
| shadcn/ui | The [component templates](https://github.com/shadcn-ui/ui) copied into Lyra use the MIT terms below. |
| Better T Stack | The [starter templates](https://github.com/AmanVarshney01/create-better-t-stack) use the MIT terms below. |
| React Native WebRTC and Expo Native Compact Tabs | The [WebRTC package](https://github.com/react-native-webrtc/react-native-webrtc) and [compact tabs package](https://github.com/Kellytomi/expo-native-compact-tabs) use the MIT terms below. Lyra applies patches to both packages. The WebRTC binaries can carry additional upstream terms. |

Apply Lyra's changes to third-party code under the terms recorded with that
component. In particular, [the UxPlay patch](patches/uxplay-session-events.patch)
uses GPL 3.0 and [the Doubletake patch](patches/doubletake-windows.patch) uses
LGPL 3.0. See the [release instructions](releases/README.md) before distributing
a package.

## MIT license

- Copyright (c) 2023 shadcn
- Copyright (c) 2025 Better T Stack
- Copyright (c) 2017-present React Native WebRTC Community
- Copyright (c) 2015-2017 Howard Yang
- Copyright (c) 2026 Etoma-etoto Odi

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
