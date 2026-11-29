#!/usr/bin/env python3
"""Trinn 17: redigerbar tonekurve.

Kjøres fra prosjektroten (etter at trinn 17-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn17.py

Forutsetter trinn 6, 10 og 15. Trygt å kjøre flere ganger.
Lager sikkerhetskopi (*.for-trinn17) av hver fil som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn17")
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


# ---------- Panel: plass til kurveeditoren ----------
patch("src/develop/panel.ts", [
    (
        "isIdentityCurve, sampleCurve, type CurvePoint }",
        'import { isIdentityCurve, sampleCurve } from "./curve";',
        'import { isIdentityCurve, sampleCurve, type CurvePoint } from "./curve";',
    ),
    (
        "readonly curveHost",
        "  private current: DevelopSettings = { ...DEFAULT_SETTINGS };\n",
        "  private current: DevelopSettings = { ...DEFAULT_SETTINGS };\n"
        "  /** Trinn 17: her monteres den redigerbare kurven. */\n"
        '  readonly curveHost: HTMLDivElement = document.createElement("div");\n'
        "  curveSync: ((curve: CurvePoint[]) => void) | null = null;\n"
        "  curveEnable: ((on: boolean) => void) | null = null;\n",
    ),
    (
        "row.append(this.curveHost, side);",
        "        row.append(svg, side);\n",
        "        this.curveHost.append(svg);\n        row.append(this.curveHost, side);\n",
    ),
    (
        "this.curveSync?.(settings.curve);",
        "    this.renderCurve(settings);\n",
        "    this.renderCurve(settings);\n    this.curveSync?.(settings.curve);\n",
    ),
    (
        "this.curveEnable?.(enabled);",
        "    for (const parts of this.sliders.values()) parts.input.disabled = !enabled;\n",
        "    for (const parts of this.sliders.values()) parts.input.disabled = !enabled;\n"
        "    this.curveEnable?.(enabled);\n",
    ),
    (
        "Kurve: klikk",
        '      "G – korntest på grå gradient<br>" +\n',
        '      "G – korntest på grå gradient<br>" +\n'
        '      "Kurve: klikk = punkt, dra = flytt, dobbeltklikk = fjern<br>" +\n',
    ),
])

# ---------- Editor: koble kurven til innstillingene ----------
patch("src/develop/editor.ts", [
    (
        'from "./curveEditor";',
        'import { Viewport } from "./viewport";\n',
        'import { Viewport } from "./viewport";\nimport { CurveEditor } from "./curveEditor";\n',
    ),
    (
        "private curveEditor!: CurveEditor;",
        "  private _active = false;\n",
        "  private _active = false;\n  /** Trinn 17: redigerbar tonekurve. */\n  private curveEditor!: CurveEditor;\n",
    ),
    (
        "this.curveEditor = new CurveEditor(",
        "    this.crop = new CropTool(el.stage, this.panel.cropSlot, {\n",
        """    this.curveEditor = new CurveEditor(this.panel.curveHost, (curve) => {
      if (this.editsLocked) return;
      this.hoverSettings = null;
      this.settings.curve = curve;
      this.commit();
    });
    this.panel.curveSync = (curve) => this.curveEditor.set(curve);
    this.panel.curveEnable = (on) => this.curveEditor.setEnabled(on);
    this.crop = new CropTool(el.stage, this.panel.cropSlot, {
""",
    ),
])

if not (ROOT / "src/develop/curveEditor.ts").exists():
    errors.append("src/develop/curveEditor.ts: mangler – pakk ut trinn 17-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 17 er koblet inn. Sikkerhetskopier ligger som *.for-trinn17.")
