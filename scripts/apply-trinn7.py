#!/usr/bin/env python3
"""Trinn 7: kobler eksport inn i eksisterende filer (trinn 1–6).

Kjøres fra prosjektroten:  python3 scripts/apply-trinn7.py
Trygt å kjøre flere ganger – endringer som allerede er gjort, hoppes over.
Lager sikkerhetskopi (*.for-trinn7) av hver fil som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors = []
changed = []


def patch(rel, edits):
    path = ROOT / rel
    if not path.exists():
        errors.append(f"{rel}: finnes ikke")
        return
    text = path.read_text(encoding="utf-8")
    original = text
    for marker, old, new in edits:
        if marker in text:
            continue  # allerede gjort
        if old not in text:
            errors.append(f"{rel}: fant ikke stedet for «{marker[:50]}»")
            continue
        text = text.replace(old, new, 1)
    if text != original:
        backup = path.with_name(path.name + ".for-trinn7")
        if not backup.exists():
            shutil.copy2(path, backup)
        path.write_text(text, encoding="utf-8")
        changed.append(rel)


def append(rel, marker, block):
    path = ROOT / rel
    if not path.exists():
        errors.append(f"{rel}: finnes ikke")
        return
    text = path.read_text(encoding="utf-8")
    if marker in text:
        return
    backup = path.with_name(path.name + ".for-trinn7")
    if not backup.exists():
        shutil.copy2(path, backup)
    path.write_text(text.rstrip("\n") + "\n" + block, encoding="utf-8")
    changed.append(rel)


# ---------- Rust ----------

patch("src-tauri/Cargo.toml", [(
    'tiff = "0.9"\n\n[dev-dependencies]',
    'half = "2"\n',
    'half = "2"\n# Trinn 7: 16-bit TIFF-eksport\ntiff = "0.9"\n',
)])
# Rydd bort duplikat i dev-dependencies (tiff ligger nå i [dependencies]).
p = ROOT / "src-tauri/Cargo.toml"
if p.exists():
    t = p.read_text(encoding="utf-8")
    t2 = t.replace('[dev-dependencies]\ntiff = "0.9"\n', "[dev-dependencies]\n")
    if t2 != t:
        p.write_text(t2, encoding="utf-8")

patch("src-tauri/src/lib.rs", [
    ("pub mod export;", "pub mod develop;\n", "pub mod develop;\npub mod export;\n"),
    (
        "export::export_write",
        "            presets::save_user_presets,\n",
        "            presets::save_user_presets,\n"
        "            develop::commands::load_export_source,\n"
        "            export::export_write,\n"
        "            export::get_export_options,\n"
        "            export::set_export_options,\n",
    ),
])

append("src-tauri/src/develop/preview.rs", "MAX_EXPORT_SIZE", '''
/// Største lengste side ved eksport (begrenses i tillegg av GPU-ens maks teksturstørrelse).
pub const MAX_EXPORT_SIZE: u32 = 16_384;

pub fn clamp_export_size(requested: Option<u32>) -> u32 {
    requested.unwrap_or(MAX_EXPORT_SIZE).clamp(MIN_PREVIEW_SIZE, MAX_EXPORT_SIZE)
}
''')

append("src-tauri/src/develop/commands.rs", "load_export_source", '''
/// Bildet i (nesten) full oppløsning for eksport – lengste side ≤ `max_size`. Ikke bufret.
#[tauri::command]
pub async fn load_export_source(
    library: State<'_, LibraryState>,
    file_id: i64,
    max_size: Option<u32>,
) -> Result<Response, String> {
    let max = preview::clamp_export_size(max_size);
    let location = locate(&library, file_id)?;
    if !location.abs_path.is_file() {
        return Err("Filen er ikke tilgjengelig – er disken frakoblet?".into());
    }
    let path = location.abs_path.clone();
    let kind = location.kind;
    let bytes = tauri::async_runtime::spawn_blocking(move || preview::build_preview(&path, kind, max))
        .await
        .map_err(|e| format!("Dekodingen ble avbrutt: {e}"))?
        .map_err(|e| format!("Kunne ikke dekode {}: {e}", location.abs_path.display()))?;
    Ok(Response::new(bytes))
}
''')

# ---------- Frontend: GL ----------

patch("src/gl/pass.ts", [(
    "pixelScale: number;",
    "  grainCoordScale: number;\n}",
    "  grainCoordScale: number;\n"
    "  /** Rendrede bildepiksler per forhåndsvisningspiksel (1 i visning, f.eks. 2,4 ved eksport). */\n"
    "  pixelScale: number;\n}",
)])

patch("src/gl/halation.ts", [
    (
        "pixelScale = 1,",
        "  update(image: WebGLTexture, imageW: number, imageH: number, imageId: number, s: DevelopSettings): boolean {\n"
        "    if (s.halationAmount <= 0) return false;\n"
        "    const gl = this.gl;\n"
        "    const w = Math.max(1, Math.ceil(imageW / DOWNSCALE));\n"
        "    const h = Math.max(1, Math.ceil(imageH / DOWNSCALE));",
        "  update(\n"
        "    image: WebGLTexture,\n"
        "    imageW: number,\n"
        "    imageH: number,\n"
        "    imageId: number,\n"
        "    s: DevelopSettings,\n"
        "    pixelScale = 1,\n"
        "  ): boolean {\n"
        "    if (s.halationAmount <= 0) return false;\n"
        "    const gl = this.gl;\n"
        "    // Ved eksport i høyere oppløsning skaleres nedskaleringen med, så gløden blir lik som i visningen.\n"
        "    const downscale = Math.max(DOWNSCALE, Math.round(DOWNSCALE * pixelScale));\n"
        "    const w = Math.max(1, Math.ceil(imageW / downscale));\n"
        "    const h = Math.max(1, Math.ceil(imageH / downscale));",
    ),
    (
        "* pixelScale) / downscale",
        "    const sigma = halationSigma(s.halationRadius) / DOWNSCALE;",
        "    const sigma = (halationSigma(s.halationRadius) * pixelScale) / downscale;",
    ),
])

patch("src/gl/pipeline.ts", [
    (
        "export interface RenderTarget",
        "export interface ViewTransform {",
        "/** Tegn til en egen framebuffer (eksport) i stedet for lerretet. */\n"
        "export interface RenderTarget {\n"
        "  framebuffer: WebGLFramebuffer;\n"
        "  width: number;\n"
        "  height: number;\n"
        "}\n\n"
        "export interface ViewTransform {",
    ),
    (
        "target?: RenderTarget): void",
        "  render(view: ViewTransform, input: RenderInput, bypass: boolean): void {\n"
        "    const gl = this.gl;\n"
        "    if (gl.isContextLost()) return;\n"
        "\n"
        "    if (!this.image || !this.texture) {\n"
        "      gl.bindFramebuffer(gl.FRAMEBUFFER, null);\n"
        "      gl.viewport(0, 0, this.canvas.width, this.canvas.height);",
        "  render(view: ViewTransform, input: RenderInput, bypass: boolean, target?: RenderTarget): void {\n"
        "    const gl = this.gl;\n"
        "    if (gl.isContextLost()) return;\n"
        "    const outW = target ? target.width : this.canvas.width;\n"
        "    const outH = target ? target.height : this.canvas.height;\n"
        "    const outFbo = target ? target.framebuffer : null;\n"
        "\n"
        "    if (!this.image || !this.texture) {\n"
        "      gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);\n"
        "      gl.viewport(0, 0, outW, outH);",
    ),
    (
        "input.settings, input.pixelScale)",
        "input.settings);\n\n"
        "    gl.bindFramebuffer(gl.FRAMEBUFFER, null);\n"
        "    gl.viewport(0, 0, this.canvas.width, this.canvas.height);",
        "input.settings, input.pixelScale);\n\n"
        "    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);\n"
        "    gl.viewport(0, 0, outW, outH);",
    ),
    (
        'this.loc("uCanvasSize"), outW, outH',
        'gl.uniform2f(this.loc("uCanvasSize"), this.canvas.width, this.canvas.height);',
        'gl.uniform2f(this.loc("uCanvasSize"), outW, outH);',
    ),
])

# ---------- Frontend: editor, api, main, html ----------

patch("src/develop/editor.ts", [
    (
        "pixelScale: 1,",
        "        grainCoordScale: 1,\n      };",
        "        grainCoordScale: 1,\n        pixelScale: 1,\n      };",
    ),
    (
        'from "./exporter";',
        'import { Viewport } from "./viewport";',
        'import { Viewport } from "./viewport";\n'
        'import { ExportCancelled, MAX_EXPORT_SIZE, renderToBody, type ExportOptions } from "./exporter";\n'
        'import type { ExportWriteResult } from "../api";',
    ),
    (
        "async exportCurrent(",
        "  // ---------- Lagring ----------",
        '''  // ---------- Eksport ----------

  /** Kan gjeldende bilde eksporteres nå? */
  get canExport(): boolean {
    return this._active && this.file !== null && this.preview !== null && !this.grainTest && this.el.loading.hidden;
  }

  /**
   * Eksporterer gjeldende bilde med nøyaktig samme shadere som visningen.
   * `maxSize` = lengste side (0 = full oppløsning, begrenset av GPU-en).
   */
  async exportCurrent(
    options: ExportOptions,
    onProgress: (text: string, fraction: number) => void,
    isCancelled: () => boolean,
  ): Promise<ExportWriteResult & { width: number; height: number; bits: 8 | 16 }> {
    const file = this.file;
    const preview = this.preview;
    const pipeline = this.pipeline;
    if (!file || !preview || !pipeline) throw new Error("Ingen bilde å eksportere");
    await this.flushSave();
    const settings = cloneSettings(this.settings);
    const grainSeed = this.grainSeed;

    const limit = Math.min(MAX_EXPORT_SIZE, pipeline.maxTextureSize);
    const maxSize = options.maxSize > 0 ? Math.min(options.maxSize, limit) : limit;
    onProgress("Dekoder originalen …", 0.02);
    const img = parsePreview(await api.loadExportSource(file.id, maxSize));
    if (isCancelled()) throw new ExportCancelled();

    let lut: { id: string; data: Awaited<ReturnType<LutStore["get"]>> } | null = null;
    if (settings.lut) {
      try {
        lut = { id: settings.lut, data: await this.luts.get(settings.lut) };
      } catch (err) {
        throw new Error(`Fargeprofilen «${this.luts.name(settings.lut)}» kunne ikke lastes: ${errorText(err)}`);
      }
    }
    // Korn og halation er definert i forhåndsvisningens piksler – skaler til eksportstørrelsen.
    const pixelScale = Math.max(img.width, img.height) / Math.max(preview.width, preview.height);
    const input: RenderInput = {
      settings,
      sourceIsRaw: img.sourceIsRaw,
      grainSeed,
      grainCoordScale: 1 / pixelScale,
      pixelScale,
    };
    const rendered = await renderToBody(STAGES, img, input, {
      header: { fileId: file.id, dir: options.dir, format: options.format, quality: options.quality },
      wantBits: options.format === "tiff" ? 16 : 8,
      lut,
      onProgress: (done, total) => onProgress(`Rendrer flis ${done} av ${total} …`, 0.1 + (0.7 * done) / total),
      isCancelled,
    });
    onProgress(options.format === "jpeg" ? "Koder og lagrer JPEG …" : "Skriver TIFF …", 0.85);
    const result = await api.exportWrite(rendered.body);
    return { ...result, width: rendered.width, height: rendered.height, bits: rendered.bits };
  }

  // ---------- Lagring ----------''',
    ),
])

patch("src/api.ts", [
    (
        'invoke<ExportWriteResult>("export_write"',
        '  saveUserPresets: (json: string) => invoke<void>("save_user_presets", { json }),\n};',
        '  saveUserPresets: (json: string) => invoke<void>("save_user_presets", { json }),\n'
        '  /** Bildet i full oppløsning (lengste side ≤ maxSize) – samme binærformat som forhåndsvisningen. */\n'
        '  loadExportSource: async (fileId: number, maxSize: number): Promise<ArrayBuffer> =>\n'
        '    toArrayBuffer(await invoke<unknown>("load_export_source", { fileId, maxSize })),\n'
        '  /** Sender ferdig rendrede piksler (binært) – backend koder og skriver filen. */\n'
        '  exportWrite: (body: Uint8Array) => invoke<ExportWriteResult>("export_write", body),\n'
        '  getExportOptions: () => invoke<string | null>("get_export_options"),\n'
        '  setExportOptions: (json: string) => invoke<void>("set_export_options", { json }),\n'
        '};\n\n'
        'export interface ExportWriteResult {\n'
        '  path: string;\n'
        '  fileName: string;\n'
        '  bytes: number;\n'
        '  exif: boolean;\n'
        '}',
    ),
])

patch("src/main.ts", [
    (
        'from "./develop/exportDialog";',
        'import { Editor } from "./develop/editor";',
        'import { Editor } from "./develop/editor";\nimport { ExportDialog } from "./develop/exportDialog";',
    ),
    (
        "const exportDialog = new ExportDialog(",
        "async function init(): Promise<void> {",
        "async function init(): Promise<void> {\n"
        "  const exportDialog = new ExportDialog(editor, setStatus);\n"
        '  el("editor-export").addEventListener("click", () => void exportDialog.open());',
    ),
    (
        "exportDialog.isOpen) return;",
        '  document.addEventListener("keydown", (ev) => {\n'
        '    if (state.mode === "develop") editor.handleKey(ev);\n'
        "  });",
        '  document.addEventListener("keydown", (ev) => {\n'
        "    if (exportDialog.isOpen) return;\n"
        '    if (state.mode === "develop" && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "e") {\n'
        "      ev.preventDefault();\n"
        "      void exportDialog.open();\n"
        "      return;\n"
        "    }\n"
        '    if (state.mode === "develop") editor.handleKey(ev);\n'
        "  });",
    ),
])

patch("index.html", [
    (
        'id="editor-export"',
        'title="Vis kornet på en grå gradient (G)">Korntest</button>',
        'title="Vis kornet på en grå gradient (G)">Korntest</button>\n'
        '            <button id="editor-export" type="button" class="small" title="Eksporter (Ctrl+E)">Eksporter…</button>',
    ),
    (
        'id="export-dialog"',
        '    <script type="module" src="/src/main.ts"></script>',
        '''    <dialog id="export-dialog" class="export-dialog" aria-labelledby="export-title">
      <form id="export-form" novalidate>
        <h2 id="export-title">Eksporter bilde</h2>
        <p id="export-file" class="muted"></p>
        <fieldset id="export-fields">
          <div class="export-field">
            <label for="export-format">Format</label>
            <select id="export-format">
              <option value="jpeg">JPEG (8 bit)</option>
              <option value="tiff">TIFF (16 bit)</option>
            </select>
          </div>
          <div class="export-field" id="export-quality-row">
            <label for="export-quality">JPEG-kvalitet</label>
            <output id="export-quality-out" for="export-quality"></output>
            <input type="range" id="export-quality" min="50" max="100" step="1" />
          </div>
          <div class="export-field">
            <label for="export-size">Størrelse</label>
            <select id="export-size">
              <option value="0">Full oppløsning</option>
              <option value="3840">Lengste side 3840 px</option>
              <option value="2560">Lengste side 2560 px</option>
              <option value="2048">Lengste side 2048 px</option>
              <option value="1080">Lengste side 1080 px</option>
            </select>
          </div>
          <div class="export-field">
            <span class="label">Mappe</span>
            <div class="folder-row">
              <span id="export-dir" class="folder-path empty">Ingen mappe valgt</span>
              <button type="button" id="export-pick" class="small">Velg…</button>
            </div>
          </div>
        </fieldset>
        <div id="export-progress" class="export-progress" hidden>
          <div class="progress"><div id="export-bar" class="bar"></div></div>
          <span id="export-progress-text" aria-live="polite"></span>
        </div>
        <p id="export-error" class="export-error" role="alert" hidden></p>
        <div class="export-actions">
          <button type="button" id="export-cancel" class="small">Lukk</button>
          <button type="submit" id="export-go" class="go">Eksporter</button>
        </div>
      </form>
    </dialog>
    <script type="module" src="/src/main.ts"></script>''',
    ),
])

# ---------- Resultat ----------
if changed:
    print("Oppdatert:")
    for c in changed:
        print("  ", c)
else:
    print("Ingen endringer (alt var allerede oppdatert).")
if errors:
    print("\nFEIL – disse stedene ble ikke funnet:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 7 er koblet inn. Sikkerhetskopier ligger som *.for-trinn7.")
