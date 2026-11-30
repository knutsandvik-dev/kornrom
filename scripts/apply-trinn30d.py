#!/usr/bin/env python3
"""Kornrom 30D: faster RAF editing with half-size previews + debounced RAW changes.
Atomic and repeatable. Does not alter full-resolution export.
"""
from pathlib import Path
import shutil, sys
root=Path(__file__).resolve().parent.parent
p=root/'src/develop/editor.ts'
if not p.is_file(): sys.exit('FEIL: src/develop/editor.ts mangler')
s=p.read_text(encoding='utf-8')
if 'TRINN30D_FAST_RAW' in s:
    print('Trinn 30D er allerede installert.');sys.exit(0)
# In existing load path the target maxSize is used for preview only, not export.
old='const maxSize = Math.min(PREVIEW_SIZE, pipeline.maxTextureSize);'
if s.count(old)<2:
    sys.exit(f'AVBRUTT: forventet to preview-steder, fant {s.count(old)}. Ingen filer endret.')
# Avoid assuming field name of current FileEntry: use existing local sourceIsRaw for reload.
# First occurrence is normal open, second is RAW reload. Both choose half-res.
s=s.replace(old,'''// TRINN30D_FAST_RAW: 2048px target enables LibRaw half_size on 4934px RAF files.
    // Export still uses the original full-resolution path.
    const maxSize = Math.min(2048, pipeline.maxTextureSize);''',2)
# debounce RAW slider changes (reduces many 6s decodes while dragging)
marker='if (key === "rawHighlight" || key === "rawWhiteBalance") void this.reloadRawPreview();'
if marker not in s:
    sys.exit('AVBRUTT: finner ikke RAW onChange-koblingen. Ingen filer endret.')
s=s.replace(marker,'if (key === "rawHighlight" || key === "rawWhiteBalance") this.queueRawPreview();',1)
# Add a timer and method immediately before existing reload method.
anchor='  private async reloadRawPreview(): Promise<void> {'
if anchor not in s: sys.exit('AVBRUTT: reloadRawPreview finnes ikke. Ingen filer endret.')
s=s.replace(anchor,'''  private rawReloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** Wait until user stops dragging before launching expensive LibRaw work. */
  private queueRawPreview(): void {
    if (this.rawReloadTimer !== null) clearTimeout(this.rawReloadTimer);
    this.rawReloadTimer = setTimeout(() => {
      this.rawReloadTimer = null;
      void this.reloadRawPreview();
    }, 350);
  }

'''+anchor,1)
# When opening another file, ensure pending slider decode doesn't start on new file.
anchor='    const token = ++this.loadToken;'
if anchor not in s: sys.exit('AVBRUTT: loadToken ikke funnet. Ingen filer endret.')
s=s.replace(anchor,'''    if (this.rawReloadTimer !== null) {
      clearTimeout(this.rawReloadTimer);
      this.rawReloadTimer = null;
    }
'''+anchor,1)
backup=p.with_name(p.name+'.for-trinn30d')
if not backup.exists(): shutil.copy2(p,backup)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/develop/editor.ts; sikkerhetskopi:',backup.name)
print('RAW-forhåndsvisning: 2048 px, 350 ms pause før ny dekoding. Eksport uendret.')
