#!/usr/bin/env python3
"""Trinn 19: lokale justeringer – gradert og radielt filter.

Kjøres fra prosjektroten (etter at trinn 19-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn19.py

Forutsetter trinn 10, 14, 15, 16 og 18. Trygt å kjøre flere ganger.
Lager sikkerhetskopi (*.for-trinn19) av hver fil som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn19")
    if not b.exists():
        shutil.copy2(path, b)


def patch(rel, edits, replace_all=False):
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
        text = text.replace(old, new) if replace_all else text.replace(old, new, 1)
    if text != original:
        backup(path)
        path.write_text(text, encoding="utf-8")
        if rel not in changed:
            changed.append(rel)


# ---------- Innstillinger ----------
S = "src/develop/settings.ts"
patch(S, [
    (
        'from "./localMasks";',
        'import { sanitizeGeometry } from "./geometry";\n',
        'import { sanitizeGeometry } from "./geometry";\n'
        'import { cloneMasks, masksEqual, sanitizeMasks, type LocalMask } from "./localMasks";\n',
    ),
    (
        "  masks: LocalMask[];",
        "  flipH: number;\n}",
        "  flipH: number;\n  /** Trinn 19: lokale justeringer (gradert/radielt filter). */\n  masks: LocalMask[];\n}",
    ),
    (
        "  masks: [],",
        "  ...HSL_DEFAULTS,\n});",
        "  ...HSL_DEFAULTS,\n  masks: [],\n});",
    ),
    (
        "masks: cloneMasks(s.masks)",
        "  return { ...s, curve: s.curve.map((p): CurvePoint => [p[0], p[1]]) };",
        "  return { ...s, curve: s.curve.map((p): CurvePoint => [p[0], p[1]]), masks: cloneMasks(s.masks) };",
    ),
    (
        'if (key === "masks") return masksEqual',
        '  if (key === "curve") return curvesEqual(a.curve, b.curve);\n',
        '  if (key === "curve") return curvesEqual(a.curve, b.curve);\n'
        '  if (key === "masks") return masksEqual(a.masks, b.masks);\n',
    ),
    (
        "result.masks = sanitizeMasks(src.masks);",
        "  sanitizeGeometry(result);\n",
        "  result.masks = sanitizeMasks(src.masks);\n  sanitizeGeometry(result);\n",
    ),
    (
        '| "hsl" | "local"',
        '"curve" | "lut" | "crop" | "hsl"',
        '"curve" | "lut" | "crop" | "hsl" | "local"',
    ),
    (
        'title: "Lokale justeringer"',
        '  { title: "HSL-farger", extra: "hsl", sliders: HSL_SLIDERS },\n',
        '  { title: "HSL-farger", extra: "hsl", sliders: HSL_SLIDERS },\n'
        '  { title: "Lokale justeringer", extra: "local", sliders: [] },\n',
    ),
])

# ---------- Panel ----------
patch("src/develop/panel.ts", [
    (
        "readonly localSlot",
        '  readonly hslSlot: HTMLDivElement = document.createElement("div");\n',
        '  readonly hslSlot: HTMLDivElement = document.createElement("div");\n'
        "  /** Trinn 19: lokale justeringer. */\n"
        '  readonly localSlot: HTMLDivElement = document.createElement("div");\n',
    ),
    (
        'group.extra === "local"',
        '      } else if (group.extra === "hsl") {\n        s.append(this.hslSlot);\n      }',
        '      } else if (group.extra === "hsl") {\n        s.append(this.hslSlot);\n'
        '      } else if (group.extra === "local") {\n        s.append(this.localSlot);\n      }',
    ),
    (
        "M – vis/skjul masker",
        '      "G – korntest på grå gradient<br>" +\n',
        '      "G – korntest på grå gradient<br>" +\n      "M – vis/skjul masker, Delete – slett valgt maske<br>" +\n',
    ),
])

# ---------- Editor ----------
E = "src/develop/editor.ts"
patch(E, [
    (
        'from "../gl/passes/local";',
        'import { hslPass } from "../gl/passes/hsl";\n',
        'import { hslPass } from "../gl/passes/hsl";\nimport { localDisplayPass, localLinearPass } from "../gl/passes/local";\n',
    ),
    (
        'from "./localTool";',
        'import { Viewport } from "./viewport";\n',
        'import { Viewport } from "./viewport";\nimport { LocalTool } from "./localTool";\n',
    ),
    (
        "highlightsShadowsPass, localLinearPass]",
        "linear: [whiteBalancePass, exposurePass, highlightsShadowsPass],",
        "linear: [whiteBalancePass, exposurePass, highlightsShadowsPass, localLinearPass],",
    ),
    (
        "hslPass, localDisplayPass,",
        "saturationPass, hslPass,",
        "saturationPass, hslPass, localDisplayPass,",
    ),
    (
        "private local!: LocalTool;",
        "  private _active = false;\n",
        "  private _active = false;\n  /** Trinn 19: lokale justeringer. */\n  private local!: LocalTool;\n",
    ),
    (
        "this.local = new LocalTool(",
        "    mountHslTabs(this.panel.hslSlot);\n",
        """    mountHslTabs(this.panel.hslSlot);
    this.local = new LocalTool(el.stage, this.panel.localSlot, {
      settings: () => this.settings,
      source: () => (this.preview && !this.grainTest ? { w: this.preview.width, h: this.preview.height } : null),
      geometry: () => this.currentGeometry(),
      view: () => ({
        scale: this.viewport.scale,
        offsetX: this.viewport.offsetX,
        offsetY: this.viewport.offsetY,
        dpr: this.dpr(),
      }),
      locked: () => this.editsLocked || !this.pipeline?.hasImage,
      cropActive: () => this.crop?.active ?? false,
      update: (patch) => {
        this.hoverSettings = null;
        Object.assign(this.settings, patch);
        this.commit();
      },
      status: (text, isError) => this.cb.onStatus(text, isError),
    });
""",
    ),
    (
        "this.local.toggleShow();",
        '      case "y":\n      case "Y":\n',
        '      case "m":\n      case "M":\n        ev.preventDefault();\n        this.local.toggleShow();\n        return;\n'
        '      case "Delete":\n        if (this.local.deleteSelected()) ev.preventDefault();\n        return;\n'
        '      case "y":\n      case "Y":\n',
    ),
])
# Samme kall flere steder: hold maskene i takt med beskjæringsverktøyet.
patch(E, [("this.local?.sync();", "    this.crop?.sync();\n", "    this.crop?.sync();\n    this.local?.sync();\n")], replace_all=True)
patch(E, [("this.local?.layout();", "    this.crop?.layout();\n", "    this.crop?.layout();\n    this.local?.layout();\n")], replace_all=True)
patch(E, [("this.local?.reset();", "    this.crop?.reset();\n", "    this.crop?.reset();\n    this.local?.reset();\n")], replace_all=True)

# ---------- Kopier/lim inn: egen gruppe (av som standard – masker hører til motivet) ----------
patch("src/develop/settingsClipboard.ts", [(
    'id: "local"',
    '  {\n    id: "geometry",',
    '  { id: "local", label: "Lokale justeringer", keys: ["masks"], defaultOn: false },\n  {\n    id: "geometry",',
)])

for rel in ("src/develop/localMasks.ts", "src/develop/localTool.ts", "src/develop/localTool.css", "src/gl/passes/local.ts"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 19-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 19 er koblet inn. Sikkerhetskopier ligger som *.for-trinn19.")
