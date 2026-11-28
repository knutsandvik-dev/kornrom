#!/usr/bin/env bash
# Henter LibRaw-kildekoden til src-tauri/vendor/LibRaw (bygges av build.rs).
set -euo pipefail

LIBRAW_VERSION="${LIBRAW_VERSION:-0.21.4}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$SCRIPT_DIR/../src-tauri/vendor/LibRaw"

if [ -f "$DEST/libraw/libraw.h" ]; then
  echo "LibRaw finnes allerede i $DEST (slett mappen for å hente på nytt)."
  exit 0
fi

mkdir -p "$(dirname "$DEST")"
echo "Henter LibRaw $LIBRAW_VERSION …"
git clone --depth 1 --branch "$LIBRAW_VERSION" https://github.com/LibRaw/LibRaw.git "$DEST"
rm -rf "$DEST/.git"
echo "Ferdig: $DEST"
