# Releases

`release.json` is the source of truth for the channel, version, and monotonically increasing Android version code.

- `dev`: development builds, for example `dev0.0.1`.
- `preview`: candidate builds for hardware acceptance, for example `preview0.1.0`.
- `prod`: production builds, for example `prod1.0.0`.

Set a release with `pnpm release:set dev 0.0.2`. This updates desktop package metadata, Android app metadata, and the in-app release label. Changing the channel or version increments Android's version code; moving between channels must never decrease it.

Build using `./scripts/build-desktop.sh` and `./scripts/build-android.sh`. These prepare metadata and collect their packages automatically. Windows can run `pnpm release:prepare`, `cargo build --release`, `pnpm --filter desktop package`, and `pnpm release:collect windows`.

Local Linux desktop builds also install, verify, and restart the user's AppImage. The existing pinned launcher and profile are retained. Identity and pairing files are backed up under `~/.local/state/lyra/installation-backups/`; the last installation result and runtime verification are in `~/.local/state/lyra/installation.json`. Use `pnpm install:desktop` to install an already-staged release, or `LYRA_SKIP_LOCAL_INSTALL=1` for packaging only. The root-owned Debian installation is separate; its launcher is hidden in the user's menu to avoid duplicate Lyra entries.

To collect already-built packages, run `pnpm release:collect android`, `linux`, `windows`, or `all`. The collector checks embedded Android metadata and desktop package hashes. It refuses to relabel stale packages. It refuses to overwrite different bytes under the same release name. Automatic dev builds may replace the current dev iteration; preview and prod builds require a new version or an explicit `--replace`. Bump the version, or use `--replace` for an intentional local rebuild.

Example:

```
releases/dev/0.0.1/
  Lyra-dev0.0.1-android-universal.apk
  Lyra-dev0.0.1-linux-x64.AppImage
  Lyra-dev0.0.1-linux-x64.deb
  Lyra-dev0.0.1-linux-x64.tar.gz
  manifest.json
  SHA256SUMS
```

The manifest records platform, size, SHA-256, source revision, working-tree state, and verification. A result is marked passed only when the test report identifies the exact package hash. A channel label does not by itself imply validation. Collection stages local artifacts and does not publish them.

Binaries are ignored by Git. Release manifests, checksums, and this documentation can be tracked. Android preview signing is for local testing; production distribution needs your signing configuration.

Android development clients are built with `./scripts/build-android.sh --development`, or alongside the standalone APK with `--with-development`. The collector stages them as `Lyra-<label>-android-universal-development.apk` after checking their embedded version. They load current source from Metro; see [development workflow](../docs/development.md).
