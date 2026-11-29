#!/usr/bin/env python3
"""Trinn 18: HSL-fargemikser (fargetone, metning og lysstyrke for åtte farger).

Kjøres fra prosjektroten (etter at trinn 18-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn18.py

Forutsetter trinn 10, 14 og 17. Trygt å kjøre flere ganger.
Lager sikkerhetskopi (*.for-trinn18) av hver fil som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn18")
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


# ---------- Innstillinger ----------
patch("src/develop/settings.ts", [
    (
        'from "./hsl";',
        'import { sanitizeGeometry } from "./geometry";\n',
        'import { sanitizeGeometry } from "./geometry";\n'
        'import { HSL_DEFAULTS, HSL_SLIDERS, type HslSettings } from "./hsl";\n',
    ),
    (
        "export interface DevelopSettings extends HslSettings {",
        "export interface DevelopSettings {",
        "export interface DevelopSettings extends HslSettings {",
    ),
    (
        "  ...HSL_DEFAULTS,",
        "  flipH: 0,\n});",
        "  flipH: 0,\n  ...HSL_DEFAULTS,\n});",
    ),
    (
        '| "crop" | "hsl"',
        '"curve" | "lut" | "crop"',
        '"curve" | "lut" | "crop" | "hsl"',
    ),
    (
        'title: "HSL-farger"',
        '      { key: "saturation", label: "Metning", min: -100, max: 100, step: 1, format: pct },\n    ],\n  },\n',
        '      { key: "saturation", label: "Metning", min: -100, max: 100, step: 1, format: pct },\n    ],\n  },\n'
        '  { title: "HSL-farger", extra: "hsl", sliders: HSL_SLIDERS },\n',
    ),
])

# ---------- Panel ----------
patch("src/develop/panel.ts", [
    (
        "readonly hslSlot",
        '  readonly cropSlot: HTMLDivElement = document.createElement("div");\n',
        '  readonly cropSlot: HTMLDivElement = document.createElement("div");\n'
        "  /** Trinn 18: faneknapper for HSL-gliderne. */\n"
        '  readonly hslSlot: HTMLDivElement = document.createElement("div");\n',
    ),
    (
        'group.extra === "hsl"',
        '      } else if (group.extra === "crop") {\n        s.append(this.cropSlot);\n      }',
        '      } else if (group.extra === "crop") {\n        s.append(this.cropSlot);\n'
        '      } else if (group.extra === "hsl") {\n        s.append(this.hslSlot);\n      }',
    ),
])

# ---------- Editor: shader og faner ----------
patch("src/develop/editor.ts", [
    (
        'from "../gl/passes/hsl";',
        'import { curvePass } from "../gl/passes/curve";\n',
        'import { curvePass } from "../gl/passes/curve";\nimport { hslPass } from "../gl/passes/hsl";\n',
    ),
    (
        'import { mountHslTabs } from "./hsl";',
        'import { Viewport } from "./viewport";\n',
        'import { Viewport } from "./viewport";\nimport { mountHslTabs } from "./hsl";\nimport "./hsl.css";\n',
    ),
    (
        "saturationPass, hslPass,",
        "saturationPass, splitTonePass,",
        "saturationPass, hslPass, splitTonePass,",
    ),
    (
        "mountHslTabs(this.panel.hslSlot);",
        "    new ResizeObserver(() => this.resize()).observe(el.stage);\n",
        "    new ResizeObserver(() => this.resize()).observe(el.stage);\n    mountHslTabs(this.panel.hslSlot);\n",
    ),
])

# ---------- Kopier/lim inn: egen gruppe ----------
patch("src/develop/settingsClipboard.ts", [
    (
        'from "./hsl";',
        'import { cropRect, fitInside, frameSize, isInside, rectToCrop } from "./geometry";\n',
        'import { cropRect, fitInside, frameSize, isInside, rectToCrop } from "./geometry";\n'
        'import { HSL_KEYS } from "./hsl";\n',
    ),
    (
        'id: "hsl", label: "HSL-farger"',
        '  {\n    id: "split",',
        '  { id: "hsl", label: "HSL-farger", keys: HSL_KEYS, defaultOn: true },\n  {\n    id: "split",',
    ),
])

for rel in ("src/develop/hsl.ts", "src/develop/hsl.css", "src/gl/passes/hsl.ts"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 18-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 18 er koblet inn. Sikkerhetskopier ligger som *.for-trinn18.")
