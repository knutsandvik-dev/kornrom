#!/usr/bin/env bash
# Henter LibRaw-kildekoden til src-tauri/vendor/LibRaw (bygges av build.rs).
set -euo pipefail

LIBRAW_VERSION="${LIBRAW_VERSION:-0.21.4}"
LIBRAW_COMMIT="${LIBRAW_COMMIT:-9646d776c7c61976080a8f2be67928df0750493e}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$SCRIPT_DIR/../src-tauri/vendor/LibRaw"

if [ -f "$DEST/libraw/libraw.h" ]; then
  echo "LibRaw finnes allerede i $DEST (slett mappen for å hente på nytt)."
  exit 0
fi

mkdir -p "$(dirname "$DEST")"
echo "Henter LibRaw $LIBRAW_VERSION …"
git clone --depth 1 --branch "$LIBRAW_VERSION" https://github.com/LibRaw/LibRaw.git "$DEST"
if [ "$LIBRAW_VERSION" = "0.21.4" ]; then
  ACTUAL_COMMIT="$(git -C "$DEST" rev-parse HEAD)"
  if [ "$ACTUAL_COMMIT" != "$LIBRAW_COMMIT" ]; then
    echo "FEIL: Uventet LibRaw-commit $ACTUAL_COMMIT (forventet $LIBRAW_COMMIT)" >&2
    rm -rf "$DEST"
    exit 1
  fi
fi
rm -rf "$DEST/.git"
echo "Ferdig: $DEST"
