#!/usr/bin/env bash
# Electron against the app's Vite dev server; start it first: pnpm --filter lesefluss dev.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$(dirname "$SCRIPT_DIR")"

node scripts/build-main.mjs
node scripts/build-main.mjs --watch &
WATCH_PID=$!
trap 'kill $WATCH_PID 2>/dev/null || true' EXIT

LESEFLUSS_DEV_URL="${LESEFLUSS_DEV_URL:-http://localhost:3001}" pnpm exec electron . "$@"
