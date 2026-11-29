#!/usr/bin/env python3
"""Trinn 9: rask åpning av bilder (innebygd JPEG som plassholder, forhåndslasting,
én fillesing for RAW og tidsmåling). Kjøres fra prosjektroten:

    python3 scripts/apply-trinn9.py

Trygt å kjøre flere ganger. Lager sikkerhetskopi (*.for-trinn9) av filer som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn9")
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
            errors.append(f"{rel}: fant ikke stedet for «{marker[:60]}»")
            continue
        text = text.replace(old, new, 1)
    if text != original:
        backup(path)
        path.write_text(text, encoding="utf-8")
        changed.append(rel)


def replace_region(rel, marker, start, end, new):
    """Bytter ut alt fra `start` (inkl.) til `end` (ekskl.)."""
    path = ROOT / rel
    if not path.exists():
        errors.append(f"{rel}: finnes ikke")
        return
    text = path.read_text(encoding="utf-8")
    if marker in text:
        return
    i = text.find(start)
    j = text.find(end, i + 1) if i >= 0 else -1
    if i < 0 or j < 0:
        errors.append(f"{rel}: fant ikke området «{start.strip()[:50]}» … «{end.strip()[:30]}»")
        return
    backup(path)
    path.write_text(text[:i] + new + text[j:], encoding="utf-8")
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
    changed.append(rel)


# ---------- Rust ----------

cargo = ROOT / "src-tauri/Cargo.toml"
if cargo.exists() and "\n[profile.dev]\n" not in "\n" + cargo.read_text(encoding="utf-8"):
    append("src-tauri/Cargo.toml", "\n[profile.dev]\nopt-level", """
# Trinn 9: optimaliser også egen kode under utvikling (bildebehandling er tregt i debug)
[profile.dev]
opt-level = 2
""")

append("src-tauri/src/raw/mod.rs", "decode_buffer_for_target", '''
/// Dekoder fra én buffer (filen leses bare én gang). Halv oppløsning velges automatisk når
/// den fortsatt gir minst `target_long_side` piksler på lengste side.
pub fn decode_buffer_for_target(
    buf: Vec<u8>,
    target_long_side: Option<u32>,
    demosaic: Demosaic,
) -> Result<RawImage, RawError> {
    let mut processor = ffi::Processor::open(buf)?;
    let metadata = convert_meta(&processor.metadata()?);
    let half_size = target_long_side.is_some_and(|target| {
        let long = metadata.width.max(metadata.height);
        long > 0 && long / 2 >= target
    });
    let info = processor.process(half_size, demosaic.libraw_quality())?;
    let data = processor.copy_rgb16(&info)?;
    Ok(RawImage { width: info.width, height: info.height, data, metadata })
}
''')

patch("src-tauri/src/lib.rs", [
    (
        "develop::loader::PreviewLoader",
        "app.manage(develop::preview::PreviewCache::default());",
        "app.manage(develop::loader::PreviewLoader::default());",
    ),
    (
        "develop::commands::prefetch_preview",
        "            develop::commands::load_preview,\n",
        "            develop::commands::load_preview,\n"
        "            develop::commands::prefetch_preview,\n"
        "            develop::commands::load_quick_preview,\n",
    ),
])

# ---------- Frontend ----------

patch("src/api.ts", [(
    'invoke<unknown>("load_quick_preview"',
    '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n',
    '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n'
    '  /** Kameraets innebygde JPEG for RAW («KRQ1»), tomt svar = ingen. Bare plassholder. */\n'
    '  loadQuickPreview: async (fileId: number): Promise<ArrayBuffer> =>\n'
    '    toArrayBuffer(await invoke<unknown>("load_quick_preview", { fileId })),\n'
    '  /** Lager forhåndsvisningen i bakgrunnen (neste/forrige bilde). */\n'
    '  prefetchPreview: (fileId: number, maxSize: number) => invoke<void>("prefetch_preview", { fileId, maxSize }),\n',
)])

E = "src/develop/editor.ts"
patch(E, [
    (
        'from "./quickPreview";',
        'import { api, type FileEntry } from "../api";',
        'import { api, thumbUrl, type FileEntry } from "../api";\n'
        'import { Placeholder, parseQuick } from "./quickPreview";',
    ),
    (
        "private readonly placeholder: Placeholder;",
        "  private _active = false;\n",
        "  private _active = false;\n"
        "  private readonly placeholder: Placeholder;\n"
        "  private neighborProvider: ((file: FileEntry) => FileEntry[]) | null = null;\n",
    ),
    (
        "this.placeholder = new Placeholder(",
        "    new ResizeObserver(() => this.resize()).observe(el.stage);\n",
        "    new ResizeObserver(() => this.resize()).observe(el.stage);\n"
        "    this.placeholder = new Placeholder(el.stage, el.canvas);\n",
    ),
    (
        "this.placeholder.clear();\n    this.cb.onClose();",
        "    this.el.loading.hidden = true;\n    this.cb.onClose();",
        "    this.el.loading.hidden = true;\n    this.placeholder.clear();\n    this.cb.onClose();",
    ),
])

replace_region(E, "prefetchNeighbors", "  private async load(file: FileEntry, pipeline: Pipeline): Promise<void> {",
               "  private showImage(", '''  private async load(file: FileEntry, pipeline: Pipeline): Promise<void> {
    const token = ++this.loadToken;
    this.el.loading.hidden = false;
    const t0 = performance.now();
    const maxSize = Math.min(PREVIEW_SIZE, pipeline.maxTextureSize);

    // Plassholder: miniatyr med en gang, deretter kameraets innebygde JPEG (RAW).
    this.placeholder.clear();
    this.placeholder.show(thumbUrl(file), 0, false);
    let quickMs: number | null = null;
    api
      .loadQuickPreview(file.id)
      .then((buf) => {
        if (token !== this.loadToken || this.el.loading.hidden) return;
        const quick = parseQuick(buf);
        if (!quick) return;
        quickMs = Math.round(performance.now() - t0);
        this.placeholder.show(URL.createObjectURL(quick.blob), quick.flip, true);
      })
      .catch(() => {
        /* bare en plassholder – den ekte forhåndsvisningen kommer uansett */
      });

    // Forhåndsvisning og redigeringer hentes samtidig.
    const editsPromise = api.loadEdits(file.id).then(
      (json) => ({ ok: true as const, json }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    try {
      const buf = await api.loadPreview(file.id, maxSize);
      const edits = await editsPromise;
      if (token !== this.loadToken) return;

      const img = parsePreview(buf);
      this.applyEdits(file, edits.ok ? edits.json : null, edits.ok ? null : edits.err);
      this.preview = img;
      this.showImage(img, pipeline);
      this.placeholder.clear();
      const ms = Math.round(performance.now() - t0);
      if (edits.ok) {
        const parts = [file.fileName, `${img.width}×${img.height}`];
        if (quickMs !== null) parts.push(`kamerabilde etter ${quickMs} ms`);
        parts.push(`klar for redigering etter ${ms} ms`);
        this.cb.onStatus(parts.join(" · "));
      }
      void this.prefetchNeighbors(file, maxSize, token);
    } catch (err) {
      if (token !== this.loadToken) return;
      this.placeholder.clear();
      this.showError(`Kunne ikke åpne bildet:\\n${errorText(err)}`);
      this.cb.onStatus(`Kunne ikke åpne ${file.fileName}`, true);
    } finally {
      if (token === this.loadToken) this.el.loading.hidden = true;
    }
  }

  /** Gir editoren tilgang til neste/forrige bilde (for forhåndslasting). */
  setNeighborProvider(provider: (file: FileEntry) => FileEntry[]): void {
    this.neighborProvider = provider;
  }

  /** Lager forhåndsvisning av nabobildene i bakgrunnen, så ← / → går raskt. */
  private async prefetchNeighbors(file: FileEntry, maxSize: number, token: number): Promise<void> {
    const neighbors = this.neighborProvider?.(file) ?? [];
    for (const next of neighbors) {
      if (token !== this.loadToken) return;
      try {
        await api.prefetchPreview(next.id, maxSize);
      } catch {
        /* forhåndslasting er bare en bonus */
      }
    }
  }

''')

patch("src/main.ts", [(
    "editor.setNeighborProvider(",
    "const scanStatus = new ScanStatus(",
    """editor.setNeighborProvider((file) => {
  const i = state.files.findIndex((f) => f.id === file.id);
  if (i < 0) return [];
  return [state.files[i + 1], state.files[i - 1]].filter((f): f is FileEntry => f !== undefined);
});

const scanStatus = new ScanStatus(""",
)])

# ---------- Resultat ----------
for rel in ("src-tauri/src/develop/loader.rs", "src-tauri/src/develop/quick.rs", "src/develop/quickPreview.ts"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 9-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 9 er koblet inn. Sikkerhetskopier ligger som *.for-trinn9.")
