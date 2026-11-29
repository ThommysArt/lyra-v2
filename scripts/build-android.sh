#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Android/Sdk}"
pnpm release:prepare
./scripts/build-android-engine.sh
pnpm --filter native exec expo prebuild --platform android --no-install --no-clean
cd apps/native/android
if [[ -z "${LYRA_ANDROID_SDK_TARGET:-}" && ! -d "$ANDROID_HOME/platforms/android-37.0" && ! -d "$ANDROID_HOME/platforms/android-37" && -d "$ANDROID_HOME/platforms/android-37.2" ]]; then
  export LYRA_ANDROID_SDK_TARGET=android-37.2
fi
lyra_tasks=(:app:assembleRelease)
lyra_development=0
for lyra_arg in "$@"; do
  case "$lyra_arg" in
    --tests) lyra_tasks+=(:app:assembleReleaseAndroidTest) ;;
    --development) lyra_tasks=(:app:assembleDebug); lyra_development=1 ;;
    --with-development) lyra_tasks+=(:app:assembleDebug); lyra_development=2 ;;
    *) echo "Unknown option: $lyra_arg" >&2; exit 1 ;;
  esac
done
"${LYRA_GRADLE:-./gradlew}" "${lyra_tasks[@]}" --no-daemon --max-workers=2 -Dorg.gradle.jvmargs=-Xmx2048m

if [[ "$lyra_development" != "1" ]]; then node ../../../scripts/release.mjs collect android --from-build; fi
if [[ "$lyra_development" != "0" ]]; then node ../../../scripts/release.mjs collect android --development --from-build; fi
