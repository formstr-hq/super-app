#!/usr/bin/env bash
# Local end-to-end test of the home node: build it, run it with a throwaway
# config on its own ports (so it doesn't clash with a running Karm app), then
# run e2e-pair.mts against it (admin token, home relay, pairing, Claude).
#
#   pnpm --filter @formstr/home-node test:local
#
# DESKTOP=1 tests what the desktop app runs instead: the compiled home node and
# the bundled Claude (from packages/app/src-tauri/binaries; run build:sidecar
# first), with a near-empty PATH like an app started from a menu, and no agent
# named in the config.
set -euo pipefail
cd "$(dirname "$0")/.."

ADMIN_PORT=${ADMIN_PORT:-14577}
RELAY_PORT=${RELAY_PORT:-14578}
WORK=$(mktemp -d)
CONFIG="$WORK/home-node.json"
LOG="$WORK/home-node.log"
trap 'kill "$NODE_PID" 2>/dev/null || true; rm -rf "$WORK"' EXIT

pnpm --silent exec tsup > /dev/null

node --input-type=module -e "
import { generateSecretKey, nip19 } from 'nostr-tools';
import { writeFileSync } from 'node:fs';
writeFileSync('$CONFIG', JSON.stringify({
  nsec: nip19.nsecEncode(generateSecretKey()),
  relays: process.env.NODE_RELAYS ? process.env.NODE_RELAYS.split(',') : ['ws://127.0.0.1:$RELAY_PORT'],
  whitelist: [],
  cwd: process.env.NODE_CWD || process.cwd(),
  ...(process.env.DESKTOP ? {} : { harness: { command: 'claude-agent-acp', args: [] } }),
  admin: { port: $ADMIN_PORT, host: '127.0.0.1' },
  relay: { port: $RELAY_PORT, host: '127.0.0.1' },
}, null, 2), { mode: 0o600 });
"

if [ -n "${DESKTOP:-}" ]; then
  BIN="$PWD/../app/src-tauri/binaries"
  TRIPLE=$(rustc -vV | sed -n 's/^host: //p')
  env -i HOME="$HOME" PATH=/usr/bin:/bin KARM_CLAUDE_BIN="$BIN/karm-claude-$TRIPLE" \
    "$BIN/karm-home-node-$TRIPLE" "$CONFIG" > "$LOG" 2>&1 &
else
  PATH="$PWD/node_modules/.bin:$PATH" node dist/index.js "$CONFIG" > "$LOG" 2>&1 &
fi
NODE_PID=$!
for _ in $(seq 1 50); do
  curl -s -o /dev/null "http://127.0.0.1:$ADMIN_PORT/" && break
  sleep 0.2
done

if ! pnpm --silent exec tsx e2e-pair.mts "$CONFIG"; then
  echo "--- home node log ---"
  sed 's/nsec1[a-z0-9]*/nsec…/' "$LOG" | tail -30
  exit 1
fi
