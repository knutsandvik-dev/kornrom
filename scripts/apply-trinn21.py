#!/usr/bin/env python3
"""Trinn 21: skarphet og støyreduksjon.

Kjøres fra prosjektroten (etter at trinn 21-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn21.py

Forutsetter trinn 14 og 19. Trygt å kjøre flere ganger. Sikkerhetskopi: *.for-trinn21.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn21")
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
        "  sharpAmount: number;",
        "  masks: LocalMask[];\n}",
        "  masks: LocalMask[];\n"
        "  /** Trinn 21: skarphet (0–150), radius i px (0,5–3), maske (0–100). */\n"
        "  sharpAmount: number;\n  sharpRadius: number;\n  sharpMasking: number;\n"
        "  /** Støyreduksjon: lysstyrke og farge (0–100). */\n"
        "  noiseLuma: number;\n  noiseColor: number;\n}",
    ),
    (
        "  sharpAmount: 0,",
        "  masks: [],\n});",
        "  masks: [],\n  sharpAmount: 0,\n  sharpRadius: 1,\n  sharpMasking: 0,\n  noiseLuma: 0,\n  noiseColor: 0,\n});",
    ),
    (
        'title: "Detalj"',
        '  { title: "Lokale justeringer", extra: "local", sliders: [] },\n',
        '  { title: "Lokale justeringer", extra: "local", sliders: [] },\n'
        "  {\n"
        '    title: "Detalj",\n'
        "    sliders: [\n"
        '      { key: "sharpAmount", label: "Skarphet", min: 0, max: 150, step: 1, format: (v) => plain(v, 0) },\n'
        '      { key: "sharpRadius", label: "Radius", min: 0.5, max: 3, step: 0.1, format: (v) => `${plain(v, 1)} px` },\n'
        '      { key: "sharpMasking", label: "Maske (bare kanter)", min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },\n'
        '      { key: "noiseLuma", label: "Støy – lysstyrke", min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },\n'
        '      { key: "noiseColor", label: "Støy – farge", min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },\n'
        "    ],\n"
        "  },\n",
    ),
])

# ---------- Editor: passet først i fargepipelinen ----------
patch("src/develop/editor.ts", [
    (
        'from "../gl/passes/detail";',
        'import { curvePass } from "../gl/passes/curve";\n',
        'import { curvePass } from "../gl/passes/curve";\nimport { detailPass } from "../gl/passes/detail";\n',
    ),
    (
        "linear: [detailPass, whiteBalancePass,",
        "linear: [whiteBalancePass,",
        "linear: [detailPass, whiteBalancePass,",
    ),
])

# ---------- Kopier/lim inn ----------
patch("src/develop/settingsClipboard.ts", [(
    'id: "detail"',
    '  { id: "grain", label: "Korn",',
    '  {\n    id: "detail",\n    label: "Skarphet og støyreduksjon",\n'
    '    keys: ["sharpAmount", "sharpRadius", "sharpMasking", "noiseLuma", "noiseColor"],\n'
    "    defaultOn: true,\n  },\n"
    '  { id: "grain", label: "Korn",',
)])

if not (ROOT / "src/gl/passes/detail.ts").exists():
    errors.append("src/gl/passes/detail.ts: mangler – pakk ut trinn 21-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 21 er koblet inn. Sikkerhetskopier ligger som *.for-trinn21.")
