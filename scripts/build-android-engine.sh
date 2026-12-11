#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export ANDROID_NDK_HOME="${ANDROID_NDK_HOME:-${ANDROID_HOME:-$HOME/Android/Sdk}/ndk/27.1.12297006}"
export PATH="$HOME/.cargo/bin:$PATH"
cargo ndk -t arm64-v8a -t x86_64 -P 26 -o apps/native/modules/lyra-engine/android/src/main/jniLibs rustc --release --locked -p lyra-core --lib -j 2 -- -C link-arg=-Wl,-z,max-page-size=16384
