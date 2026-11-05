# Local desktop workflow

After changing desktop behavior, UI, engine integration, or branding, build and update the user's local installation with `./scripts/build-desktop.sh`. This stages the labeled release, replaces the local AppImage, updates the pinned launcher and icons, and restarts Lyra with the existing profile. The user explicitly requested installation updates with every desktop change.

Verify the installed application and current release label. An isolated QA process or a successful package build does not prove that the user's running installation is updated. Preserve `~/.config/Lyra`, identity, and pairing records. Do not reset the profile to resolve an installation problem.

For packaging-only CI or explicit requests to avoid touching the local installation, use `LYRA_SKIP_LOCAL_INSTALL=1`. Installer-only changes can be applied with `pnpm install:desktop` using the already-built matching release.
