#!/usr/bin/env python3
"""Trinn 10: beskjæring, retting av horisont og flertråding (OpenMP) i LibRaw.

Kjøres fra prosjektroten (etter at trinn 10-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn10.py

Forutsetter trinn 6, 7 og 9. Trygt å kjøre flere ganger – det som allerede er gjort, hoppes over.
Lager sikkerhetskopi (*.for-trinn10) av hver fil som endres.
"""
import json
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn10")
    if not b.exists():
        shutil.copy2(path, b)


def patch(rel, edits):
    """edits: (markør som viser at endringen er gjort, gammel tekst, ny tekst)"""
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
# Del 1: Flertråding i LibRaw (OpenMP, Linux/GCC)
# =====================================================================

patch("src-tauri/build.rs", [(
    "KORNROM_NO_OPENMP",
    '    build.compile("kornrom_libraw");\n',
    '''    // Trinn 10: flertråding (OpenMP) i LibRaw. Foreløpig Linux med GCC; slå av med KORNROM_NO_OPENMP=1.
    println!("cargo:rerun-if-env-changed=KORNROM_NO_OPENMP");
    let openmp = target_os == "linux" && env::var_os("KORNROM_NO_OPENMP").is_none() && {
        let compiler = build.get_compiler();
        compiler.is_like_gnu() && !compiler.is_like_clang()
    };
    if openmp {
        build.flag("-fopenmp");
    }

    build.compile("kornrom_libraw");

    if openmp {
        println!("cargo:rustc-link-lib=gomp");
    }
''',
)])

patch("src-tauri/src/raw/kornrom_libraw_shim.cpp", [
    (
        "#include <omp.h>",
        "#include <new>\n",
        "#include <new>\n\n#ifdef _OPENMP\n#include <omp.h>\n#endif\n",
    ),
    (
        "kr_set_threads",
        "const char *kr_version() { return LibRaw::version(); }",
        '''// Trinn 10: antall OpenMP-tråder for tråden som kaller (OpenMP har innstillingen per tråd).
void kr_set_threads(int n) {
#ifdef _OPENMP
    if (n > 0) omp_set_num_threads(n);
#else
    (void)n;
#endif
}

int kr_max_threads() {
#ifdef _OPENMP
    return omp_get_max_threads();
#else
    return 1;
#endif
}

const char *kr_version() { return LibRaw::version(); }''',
    ),
])

patch("src-tauri/src/raw/ffi.rs", [(
    "fn kr_set_threads",
    "    fn kr_version() -> *const c_char;\n}",
    "    fn kr_version() -> *const c_char;\n    fn kr_set_threads(n: c_int);\n    fn kr_max_threads() -> c_int;\n}",
)])
append("src-tauri/src/raw/ffi.rs", "pub(super) fn set_threads", '''
/// Antall OpenMP-tråder LibRaw kan bruke i tråden som kaller (gjelder bare denne tråden).
pub(super) fn set_threads(n: i32) {
    // SAFETY: setter bare en OpenMP-innstilling; ingen pekere.
    unsafe { kr_set_threads(n) }
}

pub(super) fn max_threads() -> i32 {
    // SAFETY: ren spørring.
    unsafe { kr_max_threads() }
}
''')

append("src-tauri/src/raw/mod.rs", "pub fn libraw_threads", '''
/// Antall tråder LibRaw kan bruke (1 = bygget uten OpenMP).
pub fn libraw_threads() -> i32 {
    ffi::max_threads().max(1)
}

/// Begrenser LibRaws OpenMP-tråder for tråden som kaller. Brukes i miniatyr-poolene,
/// som allerede kjører mange bilder parallelt.
pub fn limit_threads_for_current_thread(n: i32) {
    ffi::set_threads(n);
}
''')

patch("src-tauri/src/thumbs/mod.rs", [(
    "limit_threads_for_current_thread",
    "fn decode_raw_small(path: &Path) -> Result<DynamicImage, ThumbError> {\n",
    "fn decode_raw_small(path: &Path) -> Result<DynamicImage, ThumbError> {\n"
    "    // Miniatyrer lages allerede parallelt – ikke la hver av dem starte en full OpenMP-gruppe.\n"
    "    raw::limit_threads_for_current_thread(1);\n",
)])

patch("src-tauri/src/lib.rs", [(
    "raw::libraw_threads()",
    "        libraw: raw::libraw_version(),\n",
    "        libraw: {\n"
    "            let n = raw::libraw_threads();\n"
    "            format!(\"{} · {} {}\", raw::libraw_version(), n, if n == 1 { \"tråd\" } else { \"tråder\" })\n"
    "        },\n",
)])

# .deb/.rpm trenger OpenMP-kjøretidsbiblioteket
conf_path = ROOT / "src-tauri/tauri.conf.json"
if conf_path.exists():
    conf = json.loads(conf_path.read_text(encoding="utf-8"))
    before = json.dumps(conf, sort_keys=True)
    linux = conf.setdefault("bundle", {}).setdefault("linux", {})
    deb = linux.setdefault("deb", {}).setdefault("depends", [])
    if "libgomp1" not in deb:
        deb.append("libgomp1")
    rpm = linux.setdefault("rpm", {}).setdefault("depends", [])
    if "libgomp" not in rpm:
        rpm.append("libgomp")
    if json.dumps(conf, sort_keys=True) != before:
        backup(conf_path)
        conf_path.write_text(json.dumps(conf, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
        changed.append("src-tauri/tauri.conf.json")
else:
    errors.append("src-tauri/tauri.conf.json: finnes ikke")

# =====================================================================
# Del 2: Beskjæring og retting av horisont
# =====================================================================

# ---------- Innstillinger ----------
S = "src/develop/settings.ts"
patch(S, [
    (
        'from "./geometry";',
        'import { IDENTITY_CURVE, curvesEqual, normalizeCurve, type CurvePoint } from "./curve";\n',
        'import { IDENTITY_CURVE, curvesEqual, normalizeCurve, type CurvePoint } from "./curve";\n'
        'import { sanitizeGeometry } from "./geometry";\n',
    ),
    (
        "  cropLeft: number;",
        "  /** 0 = monokromt korn, 1 = uavhengig per kanal. */\n  grainColor: number;\n}",
        "  /** 0 = monokromt korn, 1 = uavhengig per kanal. */\n  grainColor: number;\n"
        "  /** Beskjæring (trinn 10): utsnitt i rammen etter 90°-rotasjon, normalisert 0–1. */\n"
        "  cropLeft: number;\n  cropTop: number;\n  cropWidth: number;\n  cropHeight: number;\n"
        "  /** Finvinkel i grader (−45…45), positiv = med klokka. */\n  angle: number;\n"
        "  /** Kvarte omdreininger med klokka (0–3). */\n  rotation: number;\n"
        "  /** 1 = speilvendt vannrett. */\n  flipH: number;\n}",
    ),
    (
        "  cropLeft: 0,",
        "  grainColor: 0,\n});",
        "  grainColor: 0,\n  cropLeft: 0,\n  cropTop: 0,\n  cropWidth: 1,\n  cropHeight: 1,\n"
        "  angle: 0,\n  rotation: 0,\n  flipH: 0,\n});",
    ),
    (
        '"curve" | "lut" | "crop"',
        'export type GroupExtra = "curve" | "lut";',
        'export type GroupExtra = "curve" | "lut" | "crop";',
    ),
    (
        'title: "Beskjær og rett opp"',
        "export const SLIDER_GROUPS: SliderGroup[] = [\n",
        'export const SLIDER_GROUPS: SliderGroup[] = [\n  { title: "Beskjær og rett opp", extra: "crop", sliders: [] },\n',
    ),
    (
        "sanitizeGeometry(result);",
        "  if (src.lut !== undefined) result.lut = sanitizeLutId(src.lut);\n  return result;\n}",
        "  if (src.lut !== undefined) result.lut = sanitizeLutId(src.lut);\n  sanitizeGeometry(result);\n  return result;\n}",
    ),
])

# ---------- Panel ----------
patch("src/develop/panel.ts", [
    (
        "readonly cropSlot",
        "  private current: DevelopSettings = { ...DEFAULT_SETTINGS };\n",
        "  private current: DevelopSettings = { ...DEFAULT_SETTINGS };\n"
        "  /** Plass for beskjæringskontrollene (fylles av CropTool). */\n"
        "  readonly cropSlot: HTMLDivElement = document.createElement(\"div\");\n",
    ),
    (
        'group.extra === "crop"',
        "        row.append(this.lutSelect, this.lutImport);\n        s.append(row);\n      }",
        "        row.append(this.lutSelect, this.lutImport);\n        s.append(row);\n"
        '      } else if (group.extra === "crop") {\n        s.append(this.cropSlot);\n      }',
    ),
    (
        "R – beskjær",
        '      "G – korntest på grå gradient<br>" +\n',
        '      "G – korntest på grå gradient<br>" +\n      "R – beskjær og rett opp, Enter – ferdig<br>" +\n',
    ),
])

# ---------- Pipeline og shadere ----------
patch("src/gl/pass.ts", [
    (
        'from "../develop/geometry";',
        'import type { DevelopSettings } from "../develop/settings";\n',
        'import type { Geometry } from "../develop/geometry";\nimport type { DevelopSettings } from "../develop/settings";\n',
    ),
    (
        "geometry?: Geometry;",
        "  pixelScale: number;\n}",
        "  pixelScale: number;\n"
        "  /** Beskjæring/rotasjon (utdata → kilde). Mangler = hele bildet uendret (f.eks. korntest). */\n"
        "  geometry?: Geometry;\n}",
    ),
])

patch("src/gl/pipeline.ts", [
    (
        "uniform vec3 uGeomX;",
        "uniform vec3 uBackground;\n",
        "uniform vec3 uBackground;\n"
        "uniform vec2 uOutSize;   // utsnittets størrelse (utdata-piksler)\n"
        "uniform vec3 uGeomX;     // utdata -> kilde, x = dot(uGeomX, (x, y, 1))\n"
        "uniform vec3 uGeomY;\n",
    ),
    (
        "vec2 gSrcPx;",
        "vec2 gImgPx;      // posisjon i forhåndsvisningens bildepiksler\n",
        "vec2 gImgPx;      // posisjon i forhåndsvisningens bildepiksler\n"
        "vec2 gSrcPx;      // samme punkt i kildebildet (etter beskjæring/rotasjon)\n",
    ),
    (
        "dot(uGeomX, hp)",
        "  vec2 imgPx = (frag - uOffset) / uScale;\n"
        "  if (any(lessThan(imgPx, vec2(0.0))) || any(greaterThanEqual(imgPx, uTexSize))) {\n"
        "    outColor = vec4(uBackground, 1.0);\n"
        "    return;\n"
        "  }\n"
        "  gImgPx = imgPx;\n"
        "  gImgScale = uScale;\n"
        "  vec3 c = sampleImage(imgPx);\n",
        "  vec2 imgPx = (frag - uOffset) / uScale;\n"
        "  if (any(lessThan(imgPx, vec2(0.0))) || any(greaterThanEqual(imgPx, uOutSize))) {\n"
        "    outColor = vec4(uBackground, 1.0);\n"
        "    return;\n"
        "  }\n"
        "  // Utsnitt/rotasjon: utdata-piksel -> kildepiksel (affin avbildning fra geometry.ts).\n"
        "  vec3 hp = vec3(imgPx, 1.0);\n"
        "  vec2 srcPx = vec2(dot(uGeomX, hp), dot(uGeomY, hp));\n"
        "  if (any(lessThan(srcPx, vec2(0.0))) || any(greaterThanEqual(srcPx, uTexSize))) {\n"
        "    outColor = vec4(uBackground * 0.6, 1.0);\n"
        "    return;\n"
        "  }\n"
        "  gImgPx = imgPx;\n"
        "  gSrcPx = srcPx;\n"
        "  gImgScale = uScale;\n"
        "  vec3 c = sampleImage(srcPx);\n",
    ),
    (
        'this.loc("uOutSize")',
        '    gl.uniform2f(this.loc("uTexSize"), this.image.width, this.image.height);\n',
        '    gl.uniform2f(this.loc("uTexSize"), this.image.width, this.image.height);\n'
        "    const geo = input.geometry;\n"
        '    gl.uniform2f(this.loc("uOutSize"), geo ? geo.outW : this.image.width, geo ? geo.outH : this.image.height);\n'
        "    const gm: readonly number[] = geo ? geo.m : [1, 0, 0, 0, 1, 0];\n"
        '    gl.uniform3f(this.loc("uGeomX"), gm[0] ?? 1, gm[1] ?? 0, gm[2] ?? 0);\n'
        '    gl.uniform3f(this.loc("uGeomY"), gm[3] ?? 0, gm[4] ?? 1, gm[5] ?? 0);\n',
    ),
])

# Halation ligger i kildebildets koordinater, vignetten i utsnittets, kornet følger motivet.
patch("src/gl/passes/halation.ts", [(
    "gSrcPx / uTexSize",
    "texture(uHalationTex, gImgPx / uTexSize)",
    "texture(uHalationTex, gSrcPx / uTexSize)",
)])
patch("src/gl/passes/vignette.ts", [(
    "gImgPx / uOutSize",
    "vec2 v = (gImgPx / uTexSize - 0.5) * 2.0;",
    "vec2 v = (gImgPx / uOutSize - 0.5) * 2.0;",
)])
patch("src/gl/passes/grain.ts", [(
    "floor(gSrcPx)",
    "vec2 px = gImgScale >= 1.0 ? floor(gImgPx) + 0.5 : gImgPx;",
    "vec2 px = gImgScale >= 1.0 ? floor(gSrcPx) + 0.5 : gSrcPx;",
)])

# ---------- Eksport ----------
patch("src/develop/exporter.ts", [(
    "input.geometry?.outW",
    "    const W = img.width;\n    const H = img.height;",
    "    const W = input.geometry?.outW ?? img.width;\n    const H = input.geometry?.outH ?? img.height;",
)])

# ---------- Editor ----------
E = "src/develop/editor.ts"
patch(E, [
    (
        'from "./cropTool";',
        'import { Viewport } from "./viewport";\n',
        'import { Viewport } from "./viewport";\n'
        'import { CropTool } from "./cropTool";\n'
        'import { geometryFor, type Geometry } from "./geometry";\n',
    ),
    (
        "private crop!: CropTool;",
        "  private _active = false;\n",
        "  private _active = false;\n  private crop!: CropTool;\n  private geomKey = \"\";\n",
    ),
    (
        "this.crop = new CropTool(",
        "    new ResizeObserver(() => this.resize()).observe(el.stage);\n",
        """    new ResizeObserver(() => this.resize()).observe(el.stage);
    this.crop = new CropTool(el.stage, this.panel.cropSlot, {
      settings: () => this.settings,
      source: () => (this.preview && !this.grainTest ? { w: this.preview.width, h: this.preview.height } : null),
      view: () => ({
        scale: this.viewport.scale,
        offsetX: this.viewport.offsetX,
        offsetY: this.viewport.offsetY,
        dpr: this.dpr(),
      }),
      locked: () => this.editsLocked || !this.pipeline?.hasImage,
      update: (patch) => {
        this.hoverSettings = null;
        Object.assign(this.settings, patch);
        this.commit();
      },
      modeChanged: () => {
        this.geomKey = "";
        this.requestRender();
      },
      status: (text, isError) => this.cb.onStatus(text, isError),
    });
""",
    ),
    (
        "if (this.crop.active) this.crop.exit();\n        else this.close();",
        '      case "Escape":\n        ev.preventDefault();\n        this.close();\n        return;\n',
        '      case "Escape":\n        ev.preventDefault();\n'
        "        if (this.crop.active) this.crop.exit();\n        else this.close();\n        return;\n",
    ),
    (
        "this.crop.toggle();",
        '      case "g":\n      case "G":\n',
        '      case "r":\n      case "R":\n        ev.preventDefault();\n        this.crop.toggle();\n        return;\n'
        '      case "Enter":\n        if (this.crop.active) {\n          ev.preventDefault();\n          this.crop.exit();\n          return;\n        }\n        break;\n'
        '      case "g":\n      case "G":\n',
    ),
    (
        "this.setGrainTest(false);\n    this.crop?.reset();",
        "    this.preview = null;\n    this.setGrainTest(false);\n",
        "    this.preview = null;\n    this.setGrainTest(false);\n    this.crop?.reset();\n",
    ),
    (
        "this.el.view.hidden = true;\n    this.crop?.reset();",
        "    this.el.view.hidden = true;\n",
        "    this.el.view.hidden = true;\n    this.crop?.reset();\n",
    ),
    (
        "this.viewport.setImage(img.width, img.height);\n    this.geomKey",
        "    this.viewport.setImage(img.width, img.height);\n",
        "    this.viewport.setImage(img.width, img.height);\n    this.geomKey = \"\";\n",
    ),
    (
        "this.syncGeometryView();",
        "      this.frame = 0;\n      const input: RenderInput = {\n",
        "      this.frame = 0;\n      this.syncGeometryView();\n      const input: RenderInput = {\n",
    ),
    (
        "geometry: this.currentGeometry(),",
        "        pixelScale: 1,\n      };",
        "        pixelScale: 1,\n        geometry: this.currentGeometry(),\n      };",
    ),
    (
        "geometry: geometryFor(settings, img.width, img.height),",
        "      grainCoordScale: 1 / pixelScale,\n      pixelScale,\n    };",
        "      grainCoordScale: 1 / pixelScale,\n      pixelScale,\n"
        "      geometry: geometryFor(settings, img.width, img.height),\n    };",
    ),
    (
        "if (updatePanel) this.panel.setValues(this.settings);\n    this.crop?.sync();",
        "    if (updatePanel) this.panel.setValues(this.settings);\n",
        "    if (updatePanel) this.panel.setValues(this.settings);\n    this.crop?.sync();\n",
    ),
    (
        "this.ensureLut(this.settings.lut);\n    this.crop?.sync();",
        "    this.panel.setValues(this.settings);\n    this.ensureLut(this.settings.lut);\n",
        "    this.panel.setValues(this.settings);\n    this.ensureLut(this.settings.lut);\n    this.crop?.sync();\n",
    ),
    (
        "this.updateZoomLabel();\n    this.crop?.layout();",
        "  private afterViewChange(): void {\n    this.updateZoomLabel();\n",
        "  private afterViewChange(): void {\n    this.updateZoomLabel();\n    this.crop?.layout();\n",
    ),
    (
        "private syncGeometryView(): void",
        "  // ---------- Lagring ----------",
        """  // ---------- Geometri (beskjæring og rett opp) ----------

  /** Geometrien som tegnes nå. I beskjæringsmodus vises hele rammen med det roterte bildet. */
  private currentGeometry(): Geometry | undefined {
    const img = this.preview;
    if (!img || this.grainTest) return undefined;
    return geometryFor(this.hoverSettings ?? this.settings, img.width, img.height, this.crop?.active ?? false);
  }

  /** Tilpasser visningen når utsnittet får ny størrelse (beskjæring, 90°, inn/ut av beskjæringsmodus). */
  private syncGeometryView(): void {
    const g = this.currentGeometry();
    if (!g) return;
    const key = `${g.outW}x${g.outH}|${this.crop?.active ? 1 : 0}`;
    if (key === this.geomKey) return;
    this.geomKey = key;
    this.viewport.setImage(g.outW, g.outH);
    this.updateZoomLabel();
    this.el.canvas.classList.toggle("can-pan", this.viewport.canPan);
    this.el.size.textContent = this.crop?.active
      ? "Beskjæring – hele rammen"
      : `${g.outW} × ${g.outH}${this.sourceIsRaw ? " · RAW" : ""}`;
    this.crop?.layout();
  }

  // ---------- Lagring ----------""",
    ),
])

# ---------- Resultat ----------
for rel in ("src/develop/geometry.ts", "src/develop/cropTool.ts", "src/develop/cropTool.css"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 10-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 10 er koblet inn. Sikkerhetskopier ligger som *.for-trinn10.")
