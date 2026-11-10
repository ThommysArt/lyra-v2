# AirPlay sender in Lyra

Lyra's Linux desktop can now start an AirPlay mirroring sender. Open Devices,
use **Find TVs**, select a receiver or enter its IP and advertised port, then
press **Share screen**. Enter the code displayed by the receiver or its configured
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

Windows and macOS sender integration and Android capture/transport integration
are not implemented here. [Kite](https://github.com/itsHenry35/Kite) is an Android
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
