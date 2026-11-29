#!/usr/bin/env python3
"""Trinn 23: pensel for lokale justeringer.

Kjøres fra prosjektroten (etter at trinn 23-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn23.py

Forutsetter trinn 19–22. Zip-filen ERSTATTER localTool.ts, localTool.css, localMasks.ts og
gl/passes/local.ts (nye versjoner med pensel). Trygt å kjøre flere ganger. Sikkerhetskopi: *.for-trinn23.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn23")
    if not b.exists():
        shutil.copy2(path, b)


def patch(rel, edits):
    path = ROOT / rel
    if not path.exists():
        errors.append(f"{rel}: finnes ikke")
        return
    text = path.read_text(encoding="utf-8")
    original = text
    for marker, old, new in edits:
        if marker in text:
            continue
        if old not in text:
            errors.append(f"{rel}: fant ikke stedet for «{marker.strip()[:60]}»")
            continue
        text = text.replace(old, new, 1)
    if text != original:
        backup(path)
        path.write_text(text, encoding="utf-8")
        if rel not in changed:
            changed.append(rel)


# ---------- Rust: penselstrøk gjør sidecar-filene større ----------
patch("src-tauri/src/develop/sidecar.rs", [(
    "MAX_SIDECAR_BYTES: usize = 2 * 1024 * 1024",
    "pub const MAX_SIDECAR_BYTES: usize = 64 * 1024;",
    "pub const MAX_SIDECAR_BYTES: usize = 2 * 1024 * 1024; // trinn 23: penselstrøk",
)])
if (ROOT / "src-tauri/src/edited_thumbs.rs").exists():
    patch("src-tauri/src/edited_thumbs.rs", [(
        "MAX_HEADER_BYTES: usize = 4 * 1024 * 1024",
        "const MAX_HEADER_BYTES: usize = 128 * 1024;",
        "const MAX_HEADER_BYTES: usize = 4 * 1024 * 1024; // trinn 23: redigeringer med penselstrøk",
    )])

# ---------- Editor: taster ----------
patch("src/develop/editor.ts", [
    (
        "this.local.stopPainting()",
        "        if (this.crop.active) this.crop.exit();\n        else this.close();",
        "        if (this.local.stopPainting()) return;\n"
        "        if (this.crop.active) this.crop.exit();\n        else this.close();",
    ),
    (
        "this.local.togglePaint();",
        '      case "o":\n      case "O":\n',
        '      case "b":\n      case "B":\n        ev.preventDefault();\n        this.local.togglePaint();\n        return;\n'
        '      case "[":\n        ev.preventDefault();\n        this.local.adjustBrushSize(-1);\n        return;\n'
        '      case "]":\n        ev.preventDefault();\n        this.local.adjustBrushSize(1);\n        return;\n'
        '      case "o":\n      case "O":\n',
    ),
])

patch("src/develop/panel.ts", [(
    "B – pensel",
    '      "O – vis maskeområde i rødt<br>" +\n',
    '      "O – vis maskeområde i rødt<br>" +\n'
    '      "B – pensel (Alt = visk ut, [ ] = størrelse)<br>" +\n',
)])

for rel, needle in (
    ("src/develop/localTool.ts", "togglePaint"),
    ("src/develop/localMasks.ts", "BrushStroke"),
    ("src/develop/brushRaster.ts", "rasterizeBrush"),
    ("src/gl/passes/local.ts", "sampler2DArray"),
):
    p = ROOT / rel
    if not p.exists() or needle not in p.read_text(encoding="utf-8"):
        errors.append(f"{rel}: mangler eller gammel versjon – pakk ut trinn 23-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 23 er koblet inn. Sikkerhetskopier ligger som *.for-trinn23.")
