#!/usr/bin/env bash
# Local end-to-end test of the home node: build it, run it with a throwaway
# config on its own ports (so it doesn't clash with a running Karm app), then
# run e2e-pair.mts against it (admin token, home relay, pairing, Claude).
#
#   pnpm --filter @formstr/home-node test:local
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
  relays: ['ws://127.0.0.1:$RELAY_PORT'],
  whitelist: [],
  cwd: process.cwd(),
  harness: { command: 'claude-agent-acp', args: [] },
  admin: { port: $ADMIN_PORT, host: '127.0.0.1' },
  relay: { port: $RELAY_PORT, host: '127.0.0.1' },
}, null, 2), { mode: 0o600 });
"

PATH="$PWD/node_modules/.bin:$PATH" node dist/index.js "$CONFIG" > "$LOG" 2>&1 &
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
