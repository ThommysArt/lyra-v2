# Local desktop workflow

After changing desktop behavior, UI, engine integration, or branding, build and update the user's local installation with `./scripts/build-desktop.sh`. This stages the labeled release, replaces the local AppImage, updates the pinned launcher and icons, and restarts Lyra with the existing profile. The user explicitly requested installation updates with every desktop change.

Verify the installed application and current release label. An isolated QA process or a successful package build does not prove that the user's running installation is updated. Preserve `~/.config/Lyra`, identity, and pairing records. Do not reset the profile to resolve an installation problem.

Keep desktop GUI tests, installation verification, and test viewers off the user's workspace. On Linux, run them through `node scripts/with-qa-display.mjs <command> [args...]`, which uses a separate virtual display. Run desktop builds through this wrapper too, since they install and verify the application. Never focus test windows on the user's desktop or move them between the user's workspaces. When restoring the user's normal application after testing, launch it with `--hidden`.

For packaging-only CI or explicit requests to avoid touching the local installation, use `LYRA_SKIP_LOCAL_INSTALL=1`. Installer-only changes can be applied with `pnpm install:desktop` using the already-built matching release.

# UI conventions

Use DM Sans for app-owned text on desktop and mobile. Follow system light/dark appearance.
The desktop uses shadcn's **Luma** preset (`base-luma`), with generated components preferred for app controls. Lyra is the app name, not the requested preset.
Keep layouts compact. Mobile navigation uses the exact `expo-native-compact-tabs` package, and destination selection uses a bottom drawer.
The desktop screen viewer has a separate title/control strip above the device frame and a transparent outer background.

# Local Android workflow

After Android changes, build the current standalone APK and always check `adb devices -l` for the user's physical Pixel. If it is connected and authorized, install the matching staged release with `adb -s <serial> install -r <apk>` so it is ready for testing without Metro. Use an explicit serial to avoid installing on an emulator or another device. Preserve app data, identity and pairing records: never uninstall or clear data to make an upgrade work. Verify the installed package version and report whether installation succeeded. If the phone is unavailable or unauthorized, report that clearly and leave the APK ready for installation. Install a development client instead only when the task calls for Metro/development testing.

# Local validation preference

Use relevant local tests and builds as the validation gate. Do not wait for GitHub CI before a user-authorized merge when local checks have passed. Merge authorization is still required unless already given for that PR. Keep desktop and Android installation updates and profile-preservation checks above.
