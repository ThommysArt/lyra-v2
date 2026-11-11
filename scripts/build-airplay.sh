#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Keep the sender independently replaceable and ship its exact corresponding source.
revision=5e2f1cbe3e1070bcefec8e549c7baf884727bc00
cache="$PWD/.cache/airplay/$revision"
output="$PWD/apps/desktop/engine"
mkdir -p "$cache" "$output"
if [[ ! -f "$cache/source/go.mod" ]]; then
  git clone https://github.com/omarroth/doubletake.git "$cache/source"
fi
git -C "$cache/source" checkout --detach "$revision"
[[ "$(git -C "$cache/source" rev-parse HEAD)" == "$revision" ]]
if [[ -n "$(git -C "$cache/source" status --porcelain)" ]]; then
  echo 'AirPlay dependency checkout has local changes; refusing to package it.' >&2
  exit 1
fi
(cd "$cache/source" && CGO_ENABLED=0 "${GO:-go}" build -trimpath -o "$output/doubletake" ./cmd/doubletake)
git -C "$cache/source" archive --format=tar.gz -o "$output/doubletake-source.tar.gz" "$revision"
cp "$cache/source/LICENSE" "$output/doubletake-LICENSE"
cp "$cache/source/COPYING.GPL" "$output/doubletake-COPYING.GPL"
printf 'Doubletake\nhttps://github.com/omarroth/doubletake\nRevision: %s\nBuild: CGO_ENABLED=0 go build -trimpath ./cmd/doubletake\nRuntime: GStreamer with x264/OpenH264 and PipeWire or X11.\n' "$revision" > "$output/doubletake-NOTICE"
