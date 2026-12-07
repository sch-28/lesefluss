#!/usr/bin/env bash
# Builds the app for the desktop window into dist/, which app:// serves. Not the
# website's /app build (base "/", no service worker, the desktop boot marker), and
# straight here: apps/capacitor/dist is what cap sync ships to Android.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$(dirname "$SCRIPT_DIR")"
CAP_DIR="$APP_DIR/../capacitor"

cd "$CAP_DIR"
DESKTOP_BUILD=1 \
	VITE_SYNC_URL="${LESEFLUSS_SYNC_URL:-https://lesefluss.app}" \
	VITE_CATALOG_URL="${LESEFLUSS_CATALOG_URL:-https://catalog.lesefluss.app}" \
	pnpm exec vite build --outDir "$APP_DIR/dist" --emptyOutDir
echo "[build-capacitor-embed] dist/ written"
