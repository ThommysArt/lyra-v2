# AirPlay sending and laptop reception in Lyra

Lyra's Android and Linux apps discover AirPlay receivers by name. On Linux, open
Devices and select a receiver's name to start sharing. On Android, open
**Choose AirPlay receiver** and tap the receiver in the destination drawer.
IP entry is hidden under **Advanced connection** and is optional.
Enter the code displayed by the receiver or its configured
AirPlay password when prompted. Wayland uses the system screen-sharing portal.
Use **Stop** to end the session. This integration currently sends video only.

## Implementation and protocol

The sender is [Doubletake](https://github.com/omarroth/doubletake), pinned to
`5e2f1cbe3e1070bcefec8e549c7baf884727bc00`. Lyra starts it as a separate process
and communicates using newline-delimited JSON over a private Unix socket.
The helper is built from source with CGO disabled. No Apple executable or firmware
is downloaded by Lyra's build.

The useful milestones are observable protocol transitions:

1. Browse `_airplay._tcp` using mDNS and retain the advertised port. An audio-only
   `_raop._tcp` service does not establish screen-mirroring support.
2. Read receiver information and select an authentication strategy from its
   advertised capabilities. Discovery alone does not prove compatibility.
3. Perform the receiver's pairing flow and save the resulting sender credentials.
   Later sessions use pair verification. On-screen PIN and configured-password
   authentication are separate cases.
4. Negotiate the encrypted control connection, FairPlay where selected by the
   receiver profile, timing, event and video channels through RTSP SETUP.
5. Capture the desktop through PipeWire/xdg-desktop-portal or X11, encode H.264,
   frame/encrypt the access units, and transmit them with presentation timestamps.
6. Tear down the session and release capture when the user stops or Lyra exits.

Doubletake handles those receiver-specific protocol decisions. Lyra owns process
lifecycle, controls, validation and packaging. The socket client never puts the
pairing code in process arguments or writes protocol output to Lyra's log.
Credentials are stored by the helper in `~/.config/Lyra/airplay/credentials.json`
with its restricted file permissions. Existing Lyra identity and pairing files
are left intact. That credential file is separate from Lyra's encrypted identity.

## Build

Install Go 1.25 or later, GStreamer, a H.264 encoder plugin, and the PipeWire
screen-sharing portal or X11 capture plugin. On Debian/Ubuntu the runtime packages
are `gstreamer1.0-tools`, `gstreamer1.0-plugins-base`,
`gstreamer1.0-plugins-good`, `gstreamer1.0-plugins-bad`,
`gstreamer1.0-plugins-ugly` and `gstreamer1.0-libav`.

Run `./scripts/build-desktop.sh`. The normal desktop build now also builds the
pinned helper. Set `GO=/absolute/path/to/go` if Go is outside PATH. Downloaded
source is cached under `.cache/airplay/<revision>/source`; packaging refuses a
modified dependency checkout. The packaged engine directory includes the helper,
its exact source archive, revision/build notice, LGPL and GPL license texts. The
helper can be replaced independently. To rebuild it alone, run
`./scripts/build-airplay.sh`.

## Verification

Run the control client tests and renderer type check:

```sh
node --test apps/desktop/src/airplay.test.cjs
pnpm --filter desktop check-types
```

Build the test receiver from the pinned source:

```sh
cd .cache/airplay/5e2f1cbe3e1070bcefec8e549c7baf884727bc00/source
go test ./...
go build -o /tmp/lyra-airplay-test-receiver ./cmd/doubletake-test-receiver
```

From the Lyra repository root:

```sh
LYRA_AIRPLAY_TEST_RECEIVER=/tmp/lyra-airplay-test-receiver node scripts/airplay-smoke.mjs
```

This uses synthetic video and a loopback test receiver with a fixture PIN. It
requires a PIN prompt, submits the PIN through Lyra's actual socket client,
checks that the receiver counted video packets, then verifies a clean disconnect.
Set `LYRA_AIRPLAY_TEST_PROFILE=modern` to test a different negotiation profile.
Results are written to `artifacts/airplay-smoke-<profile>.json`.

Installed-app verification also checks the AirPlay controls, starts the packaged
helper, verifies idle status, and records discovered receivers. It retains the
existing checks for the running release label and paired-device preservation.
These checks do not establish visible playback on a physical TV.

## Remaining validation

The local receiver test shares protocol implementation with the sender. A TV
must independently confirm pairing, visible moving frames, aspect ratio, capture
permission handling and reconnect after stop. Record the TV model, firmware,
advertised capabilities and first failing protocol transition when a test fails.
Do not mistake a successful SETUP or sender `streaming` state for visible video.

Windows sending and reception were added in dev0.0.11. Native Windows capture/playback still need hardware validation. macOS integration is not implemented. Android sending and
laptop reception were added in dev0.0.8, as described below. [Kite](https://github.com/itsHenry35/Kite) is an Android
sender reference with MediaProjection and Kotlin protocol code.
[UxPlay](https://github.com/FDH2/UxPlay) is a receiver reference.
[pyatv](https://github.com/postlund/pyatv) is useful for discovery, pairing and
media playback, but URL playback is not a substitute for desktop mirroring.

The requested t3dotgg hill-climbing skill was absent from installed skills, T3's
available tools, and the public t3dotgg/tstack main tree inspected for this task.
The work therefore uses explicit milestones and measured receiver results; it
does not claim to have run that skill.

## TV compatibility target

The user's priority is broad TV compatibility, especially TVs running VIDAA.
VIDAA is a separate TV operating system from Android TV. Treat the receiver's
advertised AirPlay capabilities as the compatibility boundary, rather than its
brand or OS name. Do not restrict discovery to Apple TV hardware or require a
model allowlist.

Hisense's [VIDAA U8.5 manual](https://www.hisense.com.my/wp-content/uploads/2025/08/A-91730_9618VIDAA_U85_eng_2024.07%E5%AE%8C%E6%95%B4%E6%9F%A5%E7%9C%8B%E7%89%88-1.pdf)
directs users to Settings > Connection > AirPlay and HomeKit and explicitly says
some models may not support AirPlay. A VIDAA or Android TV without an AirPlay
receiver cannot receive this sender's screen stream through AirPlay alone.
Supporting those TVs would require another supported receiver protocol or an
available AirPlay receiver application. Do not advertise universal TV support.

Prioritize physical validation on an AirPlay-enabled VIDAA TV. The current local
receiver results prove protocol flow but do not establish VIDAA firmware
compatibility. The user's TV model and firmware remain unknown.

## Android sender and laptop viewer, dev0.0.8

The Android Devices screen now has an AirPlay destination drawer. Discovery uses
Android NSD, and manual IP/port entry is available when multicast is unavailable.
The phone captures through the existing foreground MediaProjection service and
hardware H.264 encoder. The user must grant Android's capture permission for each
new session. Receiver PIN/password requests appear in Lyra. Pairing credentials
are stored separately from Lyra device pairings and encrypted with an Android
Keystore key. Video only is supported by this integration.

The protocol implementation is vendored from
[Kite](https://github.com/itsHenry35/Kite), revision
`df4162ef47bf12b788c3a1cad692745eb9e0d9f6`, under
`apps/native/modules/lyra-engine/third_party/kite`. Original headers, license and
tests are retained; the unused upstream discovery/Bluetooth classes are omitted.
The APK includes the library source and license as assets.

On the laptop, **Receive AirPlay in viewer** starts a separate
[UxPlay](https://github.com/FDH2/UxPlay) process, revision
`05b0275cb1b726592700e47a6e0307544b3d3a52`. It opens Lyra's transparent viewer
with its own title/control strip, pause, fit/fill, fullscreen and stop controls.
The receiver advertises as `Lyra <hostname>`. Its temporary AirPlay password is
shown in that viewer. Selecting the laptop in the phone's AirPlay drawer starts
phone-to-laptop transmission; this is separate from ordinary Lyra screen sharing.
Closing the viewer stops the receiver. The receiver is opt-in and is not started
at application launch. Its AirPlay control port is 7101; UxPlay also uses TCP/UDP
7100 through 7102. Host firewall and enterprise network rules still apply.

UxPlay decrypts incoming H.264 and forwards RTP over a private loopback TCP
connection. Lyra depacketizes RFC 4571/RFC 6184 into the same framed H.264 format
used by its native screen viewer. The renderer derives codec/geometry from the
bitstream and uses the existing WebCodecs canvas renderer. No screen recording
file is created. The loopback HTTP endpoint has an unguessable token and is
closed when reception stops.

Linux receiver builds need CMake, pkg-config, OpenSSL, libplist and GStreamer
base development packages in addition to the runtime plugins described above.
Set `CMAKE` to a CMake executable or compatible wrapper when using a user-local
build toolchain. UxPlay remains an independently replaceable executable; its
source archive, license and build notice are included with the desktop package.
Lyra applies `patches/uxplay-session-events.patch` to emit and flush a session-ended
event on mirroring teardown or final control-connection closure. This lets the
viewer discard the previous decoder/frame without relying on buffered diagnostics
or a video-idle timeout. The included source archive contains this modification.

`node --test apps/desktop/src/airplay-rtp.test.cjs` checks fragmented RTP and H.264
reassembly. `node scripts/airplay-receiver-smoke.mjs` checks password-authenticated
encrypted transmission from Doubletake through UxPlay into Lyra's framed viewer
stream. `node scripts/airplay-viewer-smoke.mjs` checks actual decoded/presented
frames in a separate Electron viewer using an isolated QA profile. These tests
use synthetic video; physical Pixel capture and TV firmware compatibility must
be reported separately.

### Local validation of dev0.0.8

The final Linux viewer test received password-authenticated, encrypted AirPlay
video through Doubletake and UxPlay and presented 1920×1080 frames. Its controls
sit above the device frame. Stop shuts down reception. The AppImage was installed
as the user's running dev0.0.8 release with the existing identity, profile and
paired devices retained.

The standalone Android release APK also passed compilation and release lint.
Its package metadata is dev0.0.8, version code 9, and its APK signature verifies.
It was installed over the existing Android 17 emulator app without resetting its
data; Android reported the matching version and retained first-install timestamp.
The AirPlay controls rendered, but an Android System UI ANR blocked the capture
test, and the device-support recovery failed. The physical Pixel was disconnected.
Neither result establishes successful Android screen capture or TV playback.

The Windows x64 NSIS installer is staged alongside the Linux AppImage in
`releases/dev/0.0.8`, with SHA-256 checksums. Its engine was cross-compiled from
the current Rust source. Windows installation/runtime testing remains pending;
AirPlay integration is currently supported on Linux and Android only.

The desktop pairing smoke test uses two isolated Electron applications with real
TLS engines on the same Linux host. It verifies mutual discovery, approval and
rejection, manual invites, forged-token rejection, and persistence of each peer's
screen-approval setting across a renderer reload. It does not establish network
reachability between two physical desktops or across an enterprise access point.

AirPlay-enabled VIDAA playback and Tailscale media delivery remain separate
hardware/network checks. No universal Android TV or
VIDAA compatibility claim follows from the local protocol tests.

### Viewer and code-entry updates in dev0.0.10

The viewer fits decoded display dimensions inside the measured frame borders and
controls. Tests cover 640×360, 360×640, 360×800 and 768×1024 streams, rotation, and
free window resizing. The phone frame has no drop shadow. The AirPlay code is
large and centered while waiting, disappears during sharing, and returns when the
sender stops. X11 window classes/icons and the Wayland viewer app ID match the
installed `lyra.desktop` launcher. The Debian package uses that same desktop ID.

On receivers advertising password protection, Android collects the password before
opening RTSP. This avoids starting the receiver's feedback deadline while the user
is still reading the code. Missing status flags do not imply password protection;
hexadecimal-prefixed flags are supported. Local JVM tests verify these cases and
that no control connection opens while the password dialog waits.

The standalone dev0.0.10 APK (version code 11) was installed and tested on the
USB-connected Pixel 6 running Android 17. Its installed APK SHA-256 matches the
staged release. Named discovery, a deliberate 20-second wait before entering the
code, authentication, and live 864×1920 capture over local Wi-Fi passed against
the installed Linux receiver. The image filled the frame without a drop shadow,
and the code was hidden during video. Stopping AirPlay on the phone cleared the
desktop frame and restored the code within the six-second test limit. The
observed upper bound was 2.116 seconds, including device-tool UI settling.
This validates this phone/laptop combination; TV and VIDAA firmware validation
is still separate.

## Automatic approval for paired Lyra devices

Desktop and Android Settings offer **Automatically approve screen sharing** for
each confirmed peer, off by default. The engine persists this preference with the
pairing. When enabled, that peer's incoming share/view requests skip Lyra's
approval prompt. The normal capture/stream setup still runs, system capture
permissions remain mandatory, and unknown peers do not inherit the preference.
Removing the pairing removes the preference. AirPlay receiver authentication is
independent and is not disabled by this setting.

## Named receiver discovery, dev0.0.9

The normal picker shows receiver names and connects to the discovered address and
advertised port when tapped. Android's **Search again** starts a fresh search.
Linux's helper continuously browses Bonjour in the background; the renderer reads
that live list. Manual IP/port fields are available only under Advanced connection.

Android 14 and later use
[continuous service-info callbacks](https://developer.android.com/reference/android/net/nsd/NsdManager#registerServiceInfoCallback(android.net.nsd.NsdServiceInfo,java.util.concurrent.Executor,android.net.nsd.NsdManager.ServiceInfoCallback)).
This lets addresses and TXT records arrive in later updates and avoids concurrent
one-shot resolution failures. Older Android versions serialize resolution and
retry failures. Stop unregisters callbacks and releases the multicast lock;
callbacks from a stopped search cannot repopulate the list. Capability parsing
combines legacy `features` and the little-endian `fex` capability vector, so a
receiver advertising only extended mirroring capabilities is not discarded.

The physical Pixel passed two instrumentation tests: capability parsing and
discovery of all three temporary Bonjour receivers by name, including one with
only `fex`. No receiver IP was supplied and no screen capture started. The Android
discovery check also passed three stop/restart cycles. The desktop test passed
real Bonjour discovery, hidden manual fields and mapping a named
selection to its advertised endpoint. Its connect IPC was stubbed after discovery
to avoid starting capture. These checks establish discovery and selection;
physical TV playback and phone capture remain separate tests.

Build and run the fixtures and tests with:

```sh
cargo build --release --example airplay-discovery-fixture
node scripts/airplay-discovery-smoke.mjs
# Requires the matching release and instrumentation APKs on the authorized device.
ANDROID_SERIAL=<serial> node scripts/airplay-android-discovery.mjs
```

Discovery uses AirPlay's Bonjour advertisements. This does not add AirPlay to a TV
without a receiver, bypass receiver authentication, or overcome network isolation.
Android, Linux, and Windows sending are implemented. Windows reception is also available. macOS integration is not implemented.


## Windows support in dev0.0.11

The x64 Windows installer includes native Go AirPlay sender and receiver helpers.
The sender uses GStreamer's D3D11 desktop capture source and the existing H.264
pipeline. The receiver authenticates using the displayed code, decrypts legacy
AirPlay video, and feeds the existing separate viewer window. Discovery uses
Bonjour service advertisements. Windows Firewall may require allowing the helper
on private networks when receiving; Lyra does not change firewall rules silently.

The sender's control interface binds an ephemeral IPv4 loopback port. Lyra gets
that port from the child process's stdout and authenticates each request with a
random per-launch token supplied through the environment. Closing the parent's
stdin pipe requests graceful shutdown; a Windows job object terminates capture
children if the helper exits unexpectedly. Receiver shutdown also withdraws its
mDNS advertisement. This does not extend screen sharing over Tailscale.

`patches/doubletake-windows.patch` records changes against Doubletake revision
`5e2f1cbe3e1070bcefec8e549c7baf884727bc00`. The build includes matching modified
source and licenses. `scripts/windows-gstreamer-lock.json` pins the required
MSYS2 binary and source archives by SHA-256. The staging script follows PE import
dependencies and includes only the required plugins and DLLs, plus license texts
and matching source archives. The runtime remains independently replaceable.

Build from Git Bash with Go installed, then stage the capture runtime with Node
24 or newer:

```sh
./scripts/build-windows-airplay.sh
node scripts/stage-windows-gstreamer.mjs
```

On Linux, the build also produces a native test receiver. Run
`node scripts/windows-airplay-receiver-smoke.mjs` to authenticate a synthetic
AirPlay stream, decrypt it, decode H.264 with ffmpeg, and verify stop detection.
The Android JVM interoperability test exercises Lyra's actual sender library
against this receiver, including its legacy setup order, code authentication,
and encrypted codec/frame packets. This is protocol validation on Linux, not
proof of native Windows desktop capture or Windows viewer playback. No Windows
machine or VM was available; the attempted Wine environment could not initialize.
