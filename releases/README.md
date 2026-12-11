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

## Distribute a binary

Use a clean commit and record its SHA with the checksums. Before making an
installer or APK downloadable, inventory its exact contents and include the
required third-party license texts, copyright notices and corresponding source.
Check the Rust engine, JavaScript dependencies, Android AARs and native
libraries, fonts, runtimes and bundled helpers. Review the
[third-party inventory](../THIRD_PARTY.md) and each component's actual terms.

- Desktop packages carry the Lyra notices in their resources, the renderer's
  generated notices in its build output, and separate AirPlay notices and
  sources in the engine resources. Inspect the final package. Keep Electron
  and Chromium notices and the matching sources for the copyleft helpers and
  Windows runtime with the package.
- Android APKs carry Lyra's notices and Kite's source and license texts in
  their assets. Offer the exact Lyra source and build instructions alongside
  the APK so recipients can rebuild it with a modified Kite. From that source,
  replace the Kite library in
  `apps/native/modules/lyra-engine/third_party/kite`, then build using the
  [Android instructions](../README.md#build). A rebuild with a different
  signing key needs a separate Android package ID to install alongside the
  official app. Android requires the original signing key for in-place updates.
- Review dependency advisories, platform signing and distribution requirements
  for the intended channel. Publish the exact tested artifacts and matching
  source links together.

GitHub verification builds packages on pushes and pull requests. A maintainer
can opt in to downloadable Actions artifacts by manually running the workflow
on `main` after completing these checks.
