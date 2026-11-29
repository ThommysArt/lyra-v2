#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
revision=05b0275cb1b726592700e47a6e0307544b3d3a52
cache="$PWD/.cache/airplay-receiver/$revision"
output="$PWD/apps/desktop/engine"
mkdir -p "$cache" "$output"
if [[ ! -f "$cache/source/CMakeLists.txt" ]]; then
 git clone https://github.com/FDH2/UxPlay.git "$cache/source"
fi
git -C "$cache/source" checkout --detach "$revision"
[[ "$(git -C "$cache/source" rev-parse HEAD)" == "$revision" ]]
if [[ -n "$(git -C "$cache/source" status --porcelain)" ]]; then
 echo 'AirPlay receiver source has local changes; refusing to package it.' >&2
 exit 1
fi
patch="$PWD/patches/uxplay-session-events.patch"
git -C "$cache/source" apply --check "$patch"
git -C "$cache/source" apply "$patch"
trap 'git -C "$cache/source" apply --reverse "$patch"' EXIT
"${CMAKE:-cmake}" --fresh -S "$cache/source" -B "$cache/build" -DNO_X11_DEPS=ON -DCMAKE_SKIP_RPATH=ON
"${CMAKE:-cmake}" --build "$cache/build" -j 2
cp "$cache/build/uxplay" "$output/.uxplay-next-$$"
mv "$output/.uxplay-next-$$" "$output/uxplay"
git -C "$cache/source" ls-files -z | tar -C "$cache/source" --null -T - -czf "$output/uxplay-source.tar.gz"
cp "$patch" "$output/uxplay-session-events.patch"
cp "$cache/source/LICENSE" "$output/uxplay-LICENSE"
printf 'UxPlay\nhttps://github.com/FDH2/UxPlay\nRevision: %s\nLyra patch: uxplay-session-events.patch emits flushed shutdown events.\nBuild: cmake -DNO_X11_DEPS=ON -DCMAKE_SKIP_RPATH=ON; cmake --build .\nGPL-3.0 receiver, separate process; matching modified source archive included.\n' "$revision" > "$output/uxplay-NOTICE"
