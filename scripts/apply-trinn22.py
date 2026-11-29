#!/usr/bin/env python3
"""Trinn 22: histogram og klippevarsel.

Kjøres fra prosjektroten (etter at trinn 22-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn22.py

Forutsetter trinn 7 og 20. Trygt å kjøre flere ganger. Sikkerhetskopi: *.for-trinn22.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn22")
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
    "clipWarn?: boolean;",
    "  maskView?: number;\n}",
    "  maskView?: number;\n  /** Trinn 22: klippevarsel i visningen (J). */\n  clipWarn?: boolean;\n}",
)])

E = "src/develop/editor.ts"
patch(E, [
    (
        'from "../gl/passes/clipWarn";',
        'import { maskViewPass } from "../gl/passes/maskView";\n',
        'import { maskViewPass } from "../gl/passes/maskView";\nimport { clipWarnPass } from "../gl/passes/clipWarn";\n',
    ),
    (
        'from "./histogram";',
        'import { Viewport } from "./viewport";\n',
        'import { Viewport } from "./viewport";\nimport { Histogram } from "./histogram";\n',
    ),
    (
        "maskViewPass, clipWarnPass]",
        "grainPass, maskViewPass]",
        "grainPass, maskViewPass, clipWarnPass]",
    ),
    (
        "private histo!: Histogram;",
        "  private _active = false;\n",
        "  private _active = false;\n"
        "  /** Trinn 22: histogram og klippevarsel. */\n"
        "  private histo!: Histogram;\n"
        "  private clipWarn = false;\n",
    ),
    (
        "this.histo = new Histogram(",
        "    mountHslTabs(this.panel.hslSlot);\n",
        "    mountHslTabs(this.panel.hslSlot);\n"
        '    const histoHost = document.createElement("div");\n'
        "    el.panel.prepend(histoHost);\n"
        "    this.histo = new Histogram(histoHost, () => this.pipeline, () => this.toggleClipWarn());\n",
    ),
    (
        "clipWarn: this.clipWarn,",
        "        maskView: this.local?.maskViewIndex() ?? -1,\n",
        "        maskView: this.local?.maskViewIndex() ?? -1,\n        clipWarn: this.clipWarn,\n",
    ),
    (
        "this.histo?.schedule(input, this.bypass);",
        "      this.pipeline?.render(this.viewport, input, this.bypass);",
        "      this.pipeline?.render(this.viewport, input, this.bypass);\n      this.histo?.schedule(input, this.bypass);",
    ),
    (
        "this.toggleClipWarn();\n        return;",
        '      case "o":\n      case "O":\n',
        '      case "j":\n      case "J":\n        ev.preventDefault();\n        this.toggleClipWarn();\n        return;\n'
        '      case "o":\n      case "O":\n',
    ),
    (
        "private toggleClipWarn(): void",
        "  // ---------- Lagring ----------",
        """  // ---------- Klippevarsel (trinn 22) ----------

  private toggleClipWarn(): void {
    this.clipWarn = !this.clipWarn;
    this.histo?.setClipWarn(this.clipWarn);
    this.requestRender();
    this.cb.onStatus(
      this.clipWarn ? "Klippevarsel på: rødt = utbrente høylys, blått = tette skygger (J slår av)" : "Klippevarsel av",
    );
  }

  // ---------- Lagring ----------""",
    ),
])

patch("src/develop/panel.ts", [(
    "J – klippevarsel",
    '      "O – vis maskeområde i rødt<br>" +\n',
    '      "O – vis maskeområde i rødt<br>" +\n      "J – klippevarsel (rødt høylys / blå skygger)<br>" +\n',
)])

for rel in ("src/develop/histogram.ts", "src/develop/histogram.css", "src/gl/passes/clipWarn.ts"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 22-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 22 er koblet inn. Sikkerhetskopier ligger som *.for-trinn22.")
