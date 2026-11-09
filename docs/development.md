# Android development without repeated builds

Expo Go cannot run Lyra's Rust/JNI engine, service, share target, tile, and patched WebRTC capture. Use a development client containing those modules. See Expo's [development builds documentation](https://docs.expo.dev/develop/development-builds/introduction/).

Build the client once after native dependencies change:

```sh
./scripts/build-android.sh --development
```

Install `releases/dev/0.0.6/Lyra-dev0.0.6-android-universal-development.apk` on the Pixel, then start Metro on the laptop:

```sh
pnpm --filter native dev
```

Open the development client and select the Metro server, or scan the development server QR. Both devices should be on the same reachable LAN. This QR launches the development environment; the pairing QR inside Lyra connects devices for file and screen sharing.

JavaScript, TypeScript, layout, styling, tab configuration, and most Expo UI component changes use Fast Refresh. Editing Rust/JNI, Kotlin, manifests, config plugins, native dependencies, or native patches requires rebuilding. Adding Expo UI requires a new client now; later changes to its buttons do not.

The debug and standalone APKs share the application ID and current local signing configuration. Installing one replaces the other. Install as an upgrade and retain app data. Do not uninstall to switch modes, because that removes identity and pairings. A development client needs Metro for the latest source. The standalone APK contains its bundle and runs independently.

`./scripts/build-android.sh --with-development` builds both variants. Development packages are explicitly named `-development.apk` and collected with embedded version validation.

`dev0.0.6` adds native media/folder/app selection, text previews and transfer recovery. Install its new development APK before testing with Metro; refreshing JavaScript in an older client does not replace its native implementation.
