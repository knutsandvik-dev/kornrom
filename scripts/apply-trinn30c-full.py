#!/usr/bin/env python3
"""Kornrom 30C: RAW-parametre gjennom editor, backend, cache og eksport.
Alle erstatninger valideres for alle filer før noe skrives. Lager .for-trinn30c-full.
"""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
edits={}
def change(path, old, new):
    edits.setdefault(path,[]).append((old,new))

change('src/api.ts','  loadPreview: async (fileId: number, maxSize: number): Promise<ArrayBuffer> =>\n    toArrayBuffer(await invoke<unknown>("load_preview", { fileId, maxSize })),', '''  loadPreview: async (fileId: number, maxSize: number, rawHighlight = 0, rawWhiteBalance = 0): Promise<ArrayBuffer> =>
    toArrayBuffer(await invoke<unknown>("load_preview", { fileId, maxSize, rawHighlight, rawWhiteBalance })),''')
change('src/api.ts','  loadExportSource: async (fileId: number, maxSize: number): Promise<ArrayBuffer> =>\n    toArrayBuffer(await invoke<unknown>("load_export_source", { fileId, maxSize })),', '''  loadExportSource: async (fileId: number, maxSize: number, rawHighlight = 0, rawWhiteBalance = 0): Promise<ArrayBuffer> =>
    toArrayBuffer(await invoke<unknown>("load_export_source", { fileId, maxSize, rawHighlight, rawWhiteBalance })),''')
change('src/develop/editor.ts','        this.settings[key] = value;\n        this.commit();','''        this.settings[key] = value;
        this.commit();
          if (key === "rawHighlight" || key === "rawWhiteBalance") void this.reloadRawPreview();''')
change('src/develop/editor.ts','    // Forhåndsvisning og redigeringer hentes samtidig.','    // RAW-sidecar leses før dekoding, slik at hvitbalanse/høylys blir korrekt.')
change('src/develop/editor.ts','      const buf = await api.loadPreview(file.id, maxSize);\n      const edits = await editsPromise;\n      if (token !== this.loadToken) return;\n\n      const img = parsePreview(buf);\n      this.applyEdits(file, edits.ok ? edits.json : null, edits.ok ? null : edits.err);', '''      const edits = await editsPromise;
      if (token !== this.loadToken) return;
      this.applyEdits(file, edits.ok ? edits.json : null, edits.ok ? null : edits.err);
      const buf = await api.loadPreview(file.id, maxSize, this.settings.rawHighlight, this.settings.rawWhiteBalance);
      if (token !== this.loadToken) return;
      const img = parsePreview(buf);''')
change('src/develop/editor.ts','  /** Gir editoren tilgang til neste/forrige bilde (for forhåndslasting). */','''  /** Re-decode when RAW settings change. Tokens prevent stale results overwriting new ones. */
  private async reloadRawPreview(): Promise<void> {
    const file = this.file;
    const pipeline = this.pipeline;
    if (!file || !pipeline || !this.sourceIsRaw || this.editsLocked) return;
    const token = ++this.loadToken;
    const maxSize = Math.min(PREVIEW_SIZE, pipeline.maxTextureSize);
    this.el.loading.hidden = false;
    try {
      const buf = await api.loadPreview(file.id, maxSize, this.settings.rawHighlight, this.settings.rawWhiteBalance);
      if (token !== this.loadToken || this.file?.id !== file.id) return;
      const img = parsePreview(buf);
      this.preview = img;
      if (!this.grainTest) this.showImage(img, pipeline);
      this.cb.onStatus("RAW-fremkalling oppdatert");
    } catch (err) {
      if (token === this.loadToken) this.cb.onStatus(`RAW-dekoding feilet: ${errorText(err)}`, true);
    } finally {
      if (token === this.loadToken) this.el.loading.hidden = true;
    }
  }

  /** Gir editoren tilgang til neste/forrige bilde (for forhåndslasting). */''')
change('src/develop/editor.ts','const img = parsePreview(await api.loadExportSource(file.id, maxSize));','const img = parsePreview(await api.loadExportSource(file.id, maxSize, settings.rawHighlight, settings.rawWhiteBalance));')
change('src/develop/editor.ts','    this.requestRender();\n    this.scheduleSave();\n  }','''    this.requestRender();
    this.scheduleSave();
  }''')
change('src-tauri/src/decode/mod.rs','    pub target_long_side: Option<u32>,','''    pub target_long_side: Option<u32>,
    pub raw_highlight: i32,
    pub raw_white_balance: i32,''')
change('src-tauri/src/decode/rawfile.rs','use crate::raw::{self, Demosaic};','use crate::raw::{self, DecodeOptions, Demosaic, HighlightMode, WhiteBalanceMode};')
change('src-tauri/src/decode/rawfile.rs','let img = raw::decode_buffer_for_target(buf, hints.target_long_side, Demosaic::default())?;', '''let img = raw::decode_buffer_for_target_with_options(buf, hints.target_long_side, DecodeOptions {
            half_size: false,
            demosaic: Demosaic::default(),
            highlight: match hints.raw_highlight { 1 => HighlightMode::Blend, 3 => HighlightMode::Reconstruct, _ => HighlightMode::Off },
            white_balance: if hints.raw_white_balance == 1 { WhiteBalanceMode::Auto } else { WhiteBalanceMode::Camera },
        })?;''')
for path in ['src-tauri/src/develop/preview.rs','src-tauri/src/develop/loader.rs']:
    change(path,'DecodeHints { target_long_side: Some(max) }','DecodeHints { target_long_side: Some(max), ..Default::default() }')
change('src-tauri/src/develop/preview.rs','    pub max: u32,','''    pub max: u32,
    pub raw_highlight: i32,
    pub raw_white_balance: i32,''')
change('src-tauri/src/develop/preview.rs','pub fn build_preview(path: &Path, kind: FileKind, max: u32) -> Result<Vec<u8>, DecodeError> {','''pub fn build_preview(path: &Path, kind: FileKind, max: u32) -> Result<Vec<u8>, DecodeError> {
    build_preview_with_raw(path, kind, max, 0, 0)
}
pub fn build_preview_with_raw(path: &Path, kind: FileKind, max: u32, raw_highlight: i32, raw_white_balance: i32) -> Result<Vec<u8>, DecodeError> {''')
change('src-tauri/src/develop/preview.rs','DecodeHints { target_long_side: Some(max), ..Default::default() }','DecodeHints { target_long_side: Some(max), raw_highlight, raw_white_balance }')
change('src-tauri/src/develop/preview.rs','PreviewKey { file_id: id, size: 1, mtime: 1, max: 2560 }','PreviewKey { file_id: id, size: 1, mtime: 1, max: 2560, raw_highlight: 0, raw_white_balance: 0 }')
change('src-tauri/src/develop/loader.rs','build(path, kind, key.max)','build(path, kind, key.max, key.raw_highlight, key.raw_white_balance)')
change('src-tauri/src/develop/loader.rs','fn build(path: &Path, kind: FileKind, max: u32) -> Result<Vec<u8>, String> {','fn build(path: &Path, kind: FileKind, max: u32, raw_highlight: i32, raw_white_balance: i32) -> Result<Vec<u8>, String> {')
change('src-tauri/src/develop/loader.rs','DecodeHints { target_long_side: Some(max), ..Default::default() }','DecodeHints { target_long_side: Some(max), raw_highlight, raw_white_balance }')
change('src-tauri/src/develop/loader.rs','PreviewKey { file_id: 1, size: 1, mtime: 1, max: 2560 }','PreviewKey { file_id: 1, size: 1, mtime: 1, max: 2560, raw_highlight: 0, raw_white_balance: 0 }')
change('src-tauri/src/develop/loader.rs','PreviewKey { file_id: 2, size: 1, mtime: 1, max: 2560 }','PreviewKey { file_id: 2, size: 1, mtime: 1, max: 2560, raw_highlight: 0, raw_white_balance: 0 }')
change('src-tauri/src/develop/loader.rs','PreviewKey { file_id: id, size: 1, mtime: 1, max: 256 }','PreviewKey { file_id: id, size: 1, mtime: 1, max: 256, raw_highlight: 0, raw_white_balance: 0 }')
change('src-tauri/src/develop/loader.rs','PreviewKey { file_id: 0, size: 1, mtime: 1, max: 256 }','PreviewKey { file_id: 0, size: 1, mtime: 1, max: 256, raw_highlight: 0, raw_white_balance: 0 }')
change('src-tauri/src/develop/loader.rs','PreviewKey { file_id: 7, size: 1, mtime: 1, max: 256 }','PreviewKey { file_id: 7, size: 1, mtime: 1, max: 256, raw_highlight: 0, raw_white_balance: 0 }')
change('src-tauri/src/develop/commands.rs','    max_size: Option<u32>,\n) -> Result<std::sync::Arc<Vec<u8>>, String> {','''    max_size: Option<u32>,
    raw_highlight: Option<i32>,
    raw_white_balance: Option<i32>,
) -> Result<std::sync::Arc<Vec<u8>>, String> {''')
change('src-tauri/src/develop/commands.rs','    let key = PreviewKey { file_id, size: location.size, mtime: location.mtime, max };','''    let raw_highlight = if location.kind == FileKind::Raw { match raw_highlight.unwrap_or(0) { 1 => 1, 3 => 3, _ => 0 } } else { 0 };
    let raw_white_balance = if location.kind == FileKind::Raw && raw_white_balance == Some(1) { 1 } else { 0 };
    let key = PreviewKey { file_id, size: location.size, mtime: location.mtime, max, raw_highlight, raw_white_balance };''')
change('src-tauri/src/develop/commands.rs','    let bytes = preview_bytes(&library, &loader, file_id, max_size).await?;','    let bytes = preview_bytes(&library, &loader, file_id, max_size, raw_highlight, raw_white_balance).await?;')
change('src-tauri/src/develop/commands.rs','    let _ = preview_bytes(&library, &loader, file_id, max_size).await;','    let _ = preview_bytes(&library, &loader, file_id, max_size, None, None).await;')
# add args in both commands via exact context
for fn in ['load_preview','load_export_source']:
    change('src-tauri/src/develop/commands.rs',f'pub async fn {fn}(\n',f'pub async fn {fn}(\n') if False else None
change('src-tauri/src/develop/commands.rs','''    loader: State<'_, PreviewLoader>,
    file_id: i64,
    max_size: Option<u32>,
) -> Result<Response, String> {''','''    loader: State<'_, PreviewLoader>,
    file_id: i64,
    max_size: Option<u32>,
    raw_highlight: Option<i32>,
    raw_white_balance: Option<i32>,
) -> Result<Response, String> {''')
change('src-tauri/src/develop/commands.rs','''pub async fn load_export_source(
    library: State<'_, LibraryState>,
    file_id: i64,
    max_size: Option<u32>,
) -> Result<Response, String> {''','''pub async fn load_export_source(
    library: State<'_, LibraryState>,
    file_id: i64,
    max_size: Option<u32>,
    raw_highlight: Option<i32>,
    raw_white_balance: Option<i32>,
) -> Result<Response, String> {''')
change('src-tauri/src/develop/commands.rs','''    let bytes = tauri::async_runtime::spawn_blocking(move || preview::build_preview(&path, kind, max))''','''    let h = if kind == FileKind::Raw { match raw_highlight.unwrap_or(0) { 1 => 1, 3 => 3, _ => 0 } } else { 0 };
    let wb = if kind == FileKind::Raw && raw_white_balance == Some(1) { 1 } else { 0 };
    let bytes = tauri::async_runtime::spawn_blocking(move || preview::build_preview_with_raw(&path, kind, max, h, wb))''')

# Avoid stale cached images replacing selected RAW mode.
change('src-tauri/src/develop/loader.rs','cache.retain(|(k, _)| k.file_id != key.file_id || k.max != key.max);','cache.retain(|(k, _)| *k != key);')

errors=[]; outputs={}
for rel, pairs in edits.items():
 p=root/rel
 if not p.is_file(): errors.append(rel+' mangler'); continue
 text=p.read_text(encoding='utf-8')
 for old,new in pairs:
  if new in text: continue
  if old not in text: errors.append(rel+' mangler markør '+repr(old[:65])); continue
  text=text.replace(old,new,1)
 outputs[p]=text
if errors:
 print('AVBRUTT, ingen filer endret:')
 for e in errors: print(' -',e)
 sys.exit(1)
for p,text in outputs.items():
 if text!=p.read_text(encoding='utf-8'):
  backup=p.with_name(p.name+'.for-trinn30c-full')
  if not backup.exists(): shutil.copy2(p,backup)
  p.write_text(text,encoding='utf-8')
  print('Oppdatert',p.relative_to(root))
print('Kjør npm.cmd run build og cargo check før app-test.')

