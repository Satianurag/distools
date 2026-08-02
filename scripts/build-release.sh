#!/usr/bin/env bash
# Build Chrome Web Store upload zip (extension files only).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
VERSION="$(node -p "require('$ROOT/manifest.json').version")"
OUT="$ROOT/distools-${VERSION}.zip"
cd "$ROOT"
rm -f "$OUT"
zip -r "$OUT" \
  manifest.json background.js consent.js prefs.js formats.js markdown.js \
  attachments.js package-parser.js popup.js sidepanel.html popup.html panel.css \
  export.html export.js import.html import.js privacy-policy.html icons \
  -x "*.zip"
echo "Created $OUT ($(wc -c < "$OUT") bytes)"
