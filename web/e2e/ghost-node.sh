#!/usr/bin/env bash
# A fresh `blockula dev --ghost` chain (Ghost Mode on from block 1, a faucet) on a real node whose
# binary has the wallet built in, for e2e/ghost.spec.ts (playwright.config.ts starts it when
# E2E_GHOST=1). Its home is a temporary directory, never ~/.blockula, and `dev` listens on
# 127.0.0.1 with a p2p port the OS picks. Build the binary first:
#   npm run build:wallet && cargo build --release --locked --manifest-path node/Cargo.toml
#   usage: e2e/ghost-node.sh <port>     BLOCKULA_BIN overrides the binary
set -euo pipefail
port=${1:?usage: e2e/ghost-node.sh <port>}
case "$port" in 7070|3000|30300) echo "port $port is left alone: pick another" >&2; exit 1;; esac
bin=${BLOCKULA_BIN:-$(cd "$(dirname "$0")/../.." && pwd)/node/target/release/blockula}
[ -x "$bin" ] || { echo "no blockula binary at $bin: build it with the wallet first (npm run build:wallet, then cargo build --release)" >&2; exit 1; }
home=$(mktemp -d "${TMPDIR:-/tmp}/blockula-ghost-e2e.XXXXXX")
export BLOCKULA_HOME=$home
exec "$bin" dev --ghost --port "$port"
