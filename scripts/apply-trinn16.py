#!/usr/bin/env python3
"""Trinn 16: HEIC-støtte (Linux) og delt før/etter-visning.

Først (én gang):  sudo apt install libheif-dev libheif-plugin-libde265
Kjøres fra prosjektroten:  python3 scripts/apply-trinn16.py

Forutsetter trinn 10–15. Trygt å kjøre flere ganger.
Lager sikkerhetskopi (*.for-trinn16) av hver fil som endres.
"""
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn16")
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


def append(rel, marker, block):
    path = ROOT / rel
    if not path.exists():
        errors.append(f"{rel}: finnes ikke")
        return
    text = path.read_text(encoding="utf-8")
    if marker in text:
        return
    backup(path)
    path.write_text(text.rstrip("\n") + "\n" + block, encoding="utf-8")
    if rel not in changed:
        changed.append(rel)


# =====================================================================
# Del 1: HEIC
# =====================================================================

append("src-tauri/Cargo.toml", "libheif-rs", """
# Trinn 16: HEIC/HEIF (iPhone). Systembibliotek: libheif-dev + libheif-plugin-libde265.
[target.'cfg(target_os = "linux")'.dependencies]
libheif-rs = "1"
""")

patch("src-tauri/src/lib.rs", [("pub mod heif;", "pub mod formats;\n", "pub mod formats;\npub mod heif;\n")])

patch("src-tauri/src/formats.rs", [(
    "crate::heif::SUPPORTED",
    "pub fn kind_for_ext(ext: &str) -> Option<FileKind> {\n",
    "pub fn kind_for_ext(ext: &str) -> Option<FileKind> {\n"
    "    // Trinn 16: HEIC behandles som rasterbilde (dekodes med libheif).\n"
    "    if crate::heif::SUPPORTED && crate::heif::EXTENSIONS.contains(&ext) {\n"
    "        return Some(FileKind::Raster);\n"
    "    }\n",
)])

patch("src-tauri/src/thumbs/mod.rs", [(
    "crate::heif::is_heif(path)",
    "fn load_raster(path: &Path) -> Result<(DynamicImage, ImageMeta), ThumbError> {\n",
    "fn load_raster(path: &Path) -> Result<(DynamicImage, ImageMeta), ThumbError> {\n"
    "    if crate::heif::is_heif(path) {\n"
    "        let img = crate::heif::decode(path).map_err(|e| ThumbError::Io(std::io::Error::other(e)))?;\n"
    "        let exif = read_exif(path);\n"
    "        let meta = ImageMeta {\n"
    "            width: Some(img.width()),\n"
    "            height: Some(img.height()),\n"
    "            captured_at: exif.captured_at,\n"
    "            camera: exif.camera,\n"
    "            lens: exif.lens,\n"
    "        };\n"
    "        return Ok((img, meta));\n"
    "    }\n",
)])

patch("src-tauri/src/decode/raster.rs", [(
    "crate::heif::is_heif(path)",
    "    fn decode(&self, path: &Path, _hints: &DecodeHints) -> Result<LinearImage, DecodeError> {\n",
    "    fn decode(&self, path: &Path, _hints: &DecodeHints) -> Result<LinearImage, DecodeError> {\n"
    "        if crate::heif::is_heif(path) {\n"
    "            let img = crate::heif::decode(path).map_err(|e| DecodeError::Io(std::io::Error::other(e)))?;\n"
    "            return Ok(to_linear(&img));\n"
    "        }\n",
)])

# GitHub Actions (Linux-bygg) trenger libheif
wf = ROOT / ".github/workflows/release.yml"
if wf.exists():
    patch(".github/workflows/release.yml", [(
        "libheif-dev",
        "librsvg2-dev patchelf libxdo-dev",
        "librsvg2-dev patchelf libxdo-dev libheif-dev",
    )], replace_all=True)

# .deb/.rpm-avhengigheter
conf_path = ROOT / "src-tauri/tauri.conf.json"
if conf_path.exists():
    conf = json.loads(conf_path.read_text(encoding="utf-8"))
    before = json.dumps(conf, sort_keys=True)
    linux = conf.setdefault("bundle", {}).setdefault("linux", {})
    deb = linux.setdefault("deb", {}).setdefault("depends", [])
    for d in ("libheif1", "libheif-plugin-libde265"):
        if d not in deb:
            deb.append(d)
    rpm = linux.setdefault("rpm", {}).setdefault("depends", [])
    if "libheif" not in rpm:
        rpm.append("libheif")
    if json.dumps(conf, sort_keys=True) != before:
        backup(conf_path)
        conf_path.write_text(json.dumps(conf, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        changed.append("src-tauri/tauri.conf.json")
else:
    errors.append("src-tauri/tauri.conf.json: finnes ikke")

# =====================================================================
# Del 2: delt før/etter
# =====================================================================

patch("src/gl/pass.ts", [(
    "splitX?: number;",
    "  geometry?: Geometry;\n}",
    "  geometry?: Geometry;\n"
    "  /** Trinn 16: delt før/etter – x-posisjon i enhetspiksler (venstre = før). Mangler/negativ = av. */\n"
    "  splitX?: number;\n}",
)])

patch("src/gl/pipeline.ts", [
    (
        "uniform float uSplitX;",
        "uniform bool uBypass;\n",
        "uniform bool uBypass;\nuniform float uSplitX;   // delt for/etter: x i enhetspiksler, < 0 = av\n",
    ),
    (
        "uBypass || (uSplitX >= 0.0",
        "  if (uBypass) {\n",
        "  if (uBypass || (uSplitX >= 0.0 && frag.x < uSplitX)) {\n",
    ),
    (
        'this.loc("uSplitX")',
        '    gl.uniform1i(this.loc("uBypass"), bypass ? 1 : 0);\n',
        '    gl.uniform1i(this.loc("uBypass"), bypass ? 1 : 0);\n'
        '    gl.uniform1f(this.loc("uSplitX"), target ? -1 : (input.splitX ?? -1));\n',
    ),
])

E = "src/develop/editor.ts"
patch(E, [
    (
        'from "./compare";',
        'import { Viewport } from "./viewport";\n',
        'import { Viewport } from "./viewport";\nimport { CompareSplit } from "./compare";\n',
    ),
    (
        "private compare!: CompareSplit;",
        "  private _active = false;\n",
        "  private _active = false;\n  /** Trinn 16: delt før/etter. */\n  private compare!: CompareSplit;\n",
    ),
    (
        "this.compare = new CompareSplit(",
        "    new ResizeObserver(() => this.resize()).observe(el.stage);\n",
        "    new ResizeObserver(() => this.resize()).observe(el.stage);\n"
        "    this.compare = new CompareSplit(el.stage, el.before, () => this.requestRender());\n",
    ),
    (
        "splitX: this.compare?.active",
        "        geometry: this.currentGeometry(),\n",
        "        geometry: this.currentGeometry(),\n"
        "        splitX: this.compare?.active ? this.compare.fraction * this.el.canvas.width : -1,\n",
    ),
    (
        "this.compare.toggle();",
        '      case "r":\n      case "R":\n',
        '      case "y":\n      case "Y":\n        ev.preventDefault();\n        this.compare.toggle();\n        return;\n'
        '      case "r":\n      case "R":\n',
    ),
])

patch("src/develop/panel.ts", [(
    "Y – før | etter",
    '      "G – korntest på grå gradient<br>" +\n',
    '      "G – korntest på grå gradient<br>" +\n      "Y – før | etter delt (dra i skillet)<br>" +\n',
)])

# ---------- Resultat ----------
for rel in ("src-tauri/src/heif.rs", "src/develop/compare.ts", "src/develop/compare.css"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 16-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 16 er koblet inn. Sikkerhetskopier ligger som *.for-trinn16.")
print("Husk: sudo apt install libheif-dev libheif-plugin-libde265")
