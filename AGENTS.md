# Local desktop workflow

After changing desktop behavior, UI, engine integration, or branding, build and update the user's local installation with `./scripts/build-desktop.sh`. This stages the labeled release, replaces the local AppImage, updates the pinned launcher and icons, and restarts Lyra with the existing profile. The user explicitly requested installation updates with every desktop change.

Verify the installed application and current release label. An isolated QA process or a successful package build does not prove that the user's running installation is updated. Preserve `~/.config/Lyra`, identity, and pairing records. Do not reset the profile to resolve an installation problem.

For packaging-only CI or explicit requests to avoid touching the local installation, use `LYRA_SKIP_LOCAL_INSTALL=1`. Installer-only changes can be applied with `pnpm install:desktop` using the already-built matching release.

# UI conventions

Use DM Sans for app-owned text on desktop and mobile. Follow system light/dark appearance.
The desktop uses shadcn's **Luma** preset (`base-luma`), with generated components preferred for app controls. Lyra is the app name, not the requested preset.
Keep layouts compact. Mobile navigation uses the exact `expo-native-compact-tabs` package, and destination selection uses a bottom drawer.
The desktop screen viewer has a separate title/control strip above the device frame and a transparent outer background.
