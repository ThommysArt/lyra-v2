#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
revision=5e2f1cbe3e1070bcefec8e549c7baf884727bc00
source="$PWD/.cache/airplay/$revision/source"
patch="$PWD/patches/doubletake-windows.patch"
build="$PWD/.cache/airplay-windows/source"
output="$PWD/artifacts/windows-engine"
mkdir -p "$build" "$output"
# The Linux helper build fetches and verifies this pinned checkout.
if [[ ! -f "$source/go.mod" ]]; then mkdir -p "$(dirname "$source")"; git clone https://github.com/omarroth/doubletake.git "$source"; git -C "$source" checkout --detach "$revision"; fi
[[ "$(git -C "$source" rev-parse HEAD)" == "$revision" ]]
[[ -z "$(git -C "$source" status --porcelain)" ]]
rm -rf "$build"
mkdir -p "$build"
git -C "$source" archive "$revision" | tar -x -C "$build"
(cd "$build" && git apply "$patch")
(cd "$build" && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 "${GO:-go}" build -trimpath -o "$output/doubletake.exe" ./cmd/doubletake && GOOS=windows GOARCH=amd64 CGO_ENABLED=0 "${GO:-go}" build -trimpath -o "$output/lyra-airplay-receiver.exe" ./cmd/lyra-receiver)
(cd "$build" && tar -czf "$output/doubletake-source.tar.gz" .)
cp "$build/LICENSE" "$output/doubletake-LICENSE"
cp "$build/COPYING.GPL" "$output/doubletake-COPYING.GPL"
printf 'Doubletake revision %s with Lyra Windows capture, private control and receiver patches.\nMatching modified source included in doubletake-source.tar.gz.\n' "$revision" > "$output/doubletake-NOTICE"
if [[ "$("${GO:-go}" env GOOS)" != "windows" ]]; then
 (cd "$build" && "${GO:-go}" build -o "$PWD/../lyra-receiver-native" ./cmd/lyra-receiver)
fi
