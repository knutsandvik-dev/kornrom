#!/usr/bin/env python3
"""Trinn 20: maskevisning (rødt overlegg for lokale justeringer).

Kjøres fra prosjektroten (etter at trinn 20-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn20.py

Forutsetter trinn 16 og 19. Zip-filen erstatter localTool.ts (inkluderer også rettelsen for
grå knapper fra trinn 19). Trygt å kjøre flere ganger. Sikkerhetskopi: *.for-trinn20.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn20")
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


patch("src/gl/pass.ts", [(
    "maskView?: number;",
    "  splitX?: number;\n}",
    "  splitX?: number;\n"
    "  /** Trinn 20: indeks for lokal maske som vises i rødt (bare i visningen). Mangler/−1 = av. */\n"
    "  maskView?: number;\n}",
)])

E = "src/develop/editor.ts"
patch(E, [
    (
        'from "../gl/passes/maskView";',
        'import { localDisplayPass, localLinearPass } from "../gl/passes/local";\n',
        'import { localDisplayPass, localLinearPass } from "../gl/passes/local";\n'
        'import { maskViewPass } from "../gl/passes/maskView";\n',
    ),
    (
        "grainPass, maskViewPass]",
        "vignettePass, grainPass]",
        "vignettePass, grainPass, maskViewPass]",
    ),
    (
        "maskView: this.local?.maskViewIndex()",
        "        splitX: this.compare?.active ? this.compare.fraction * this.el.canvas.width : -1,\n",
        "        splitX: this.compare?.active ? this.compare.fraction * this.el.canvas.width : -1,\n"
        "        maskView: this.local?.maskViewIndex() ?? -1,\n",
    ),
    (
        "redraw: () => this.requestRender(),",
        "      cropActive: () => this.crop?.active ?? false,\n",
        "      cropActive: () => this.crop?.active ?? false,\n      redraw: () => this.requestRender(),\n",
    ),
    (
        "this.local.toggleOverlay();",
        '      case "m":\n      case "M":\n',
        '      case "o":\n      case "O":\n        ev.preventDefault();\n        this.local.toggleOverlay();\n        return;\n'
        '      case "m":\n      case "M":\n',
    ),
])

patch("src/develop/panel.ts", [(
    "O – vis maskeområde",
    '      "M – vis/skjul masker, Delete – slett valgt maske<br>" +\n',
    '      "M – vis/skjul masker, Delete – slett valgt maske<br>" +\n'
    '      "O – vis maskeområde i rødt<br>" +\n',
)])

for rel, needle in (("src/develop/localTool.ts", "maskViewIndex"), ("src/gl/passes/maskView.ts", "mask_view")):
    p = ROOT / rel
    if not p.exists() or needle not in p.read_text(encoding="utf-8"):
        errors.append(f"{rel}: mangler eller gammel versjon – pakk ut trinn 20-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 20 er koblet inn. Sikkerhetskopier ligger som *.for-trinn20.")
