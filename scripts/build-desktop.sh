#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
export PATH="$HOME/.cargo/bin:$PATH"
pnpm release:prepare
cargo build --release --locked -j 2
pnpm --filter desktop package --publish never
if [[ "${CI:-}" != "true" && "${LYRA_SKIP_LOCAL_INSTALL:-0}" != "1" ]]; then
  node scripts/install-desktop.mjs --verify
fi
