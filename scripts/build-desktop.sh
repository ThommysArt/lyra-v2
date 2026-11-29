#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
# Optional workspace-local toolchain overrides; CI and standard installs need none.
if [[ -f .cache/build-tools.env ]]; then source .cache/build-tools.env; fi
export PATH="$HOME/.cargo/bin:$PATH"
if [[ "${1:-}" == "--check-tools" ]]; then
  cargo --version
  pnpm --version
  "${GO:-go}" version
  "${CMAKE:-cmake}" --version
  pkg-config --exists openssl libplist-2.0 gstreamer-1.0 gstreamer-sdp-1.0 gstreamer-video-1.0 gstreamer-app-1.0
  exit 0
fi
pnpm release:prepare
cargo build --release --locked -j 2
pnpm --filter desktop package --publish never
if [[ "${CI:-}" != "true" && "${LYRA_SKIP_LOCAL_INSTALL:-0}" != "1" ]]; then
  node scripts/install-desktop.mjs --verify
fi
