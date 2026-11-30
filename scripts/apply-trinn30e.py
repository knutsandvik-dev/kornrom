#!/usr/bin/env python3
"""Kornrom 30E: on-demand high-resolution RAW preview when pressing 100% zoom.
Does not change normal 2048px fast preview or export. Safe/idempotent patch.
"""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src/develop/editor.ts'
if not p.exists():sys.exit('FEIL: src/develop/editor.ts finnes ikke')
s=p.read_text(encoding='utf-8')
if 'TRINN30E_DETAIL' in s:
 print('Trinn 30E allerede installert');sys.exit(0)
old='''    el.zoom100.addEventListener("click", () => {
      this.viewport.zoom100();
      this.afterViewChange();
    });'''
new='''    el.zoom100.addEventListener("click", () => {
      this.viewport.zoom100();
      this.afterViewChange();
      void this.loadRawDetail(); // TRINN30E_DETAIL
    });'''
anchor='''  /** Gir editoren tilgang til neste/forrige bilde (for forhåndslasting). */'''
method='''  /** Load a sharper RAW preview on demand. Never used by normal browsing/export. */
  private async loadRawDetail(): Promise<void> {
    const file = this.file;
    const pipeline = this.pipeline;
    if (!file || !pipeline || !this.sourceIsRaw || this.grainTest || this.editsLocked) return;
    if (this.preview && Math.max(this.preview.width, this.preview.height) >= 4096) return;
    const token = ++this.loadToken;
    const maxSize = Math.min(4096, pipeline.maxTextureSize);
    if (maxSize <= 2048) return;
    this.cb.onStatus("Laster detaljvisning for RAW …");
    try {
      const buf = await api.loadPreview(file.id, maxSize, this.settings.rawHighlight, this.settings.rawWhiteBalance);
      if (token !== this.loadToken || this.file?.id !== file.id) return;
      const img = parsePreview(buf);
      this.preview = img;
      this.showImage(img, pipeline);
      this.viewport.zoom100();
      this.afterViewChange();
      this.cb.onStatus(`Detaljvisning: ${img.width} × ${img.height} (ikke full sensoroppløsning)`);
    } catch (err) {
      if (token === this.loadToken) this.cb.onStatus(`Kunne ikke laste detaljvisning: ${errorText(err)}`, true);
    }
  }

'''
if old not in s or anchor not in s:
 sys.exit('AVBRUTT: editor.ts har en annen struktur. Ingen filer endret.')
s=s.replace(old,new,1).replace(anchor,method+anchor,1)
b=p.with_name(p.name+'.for-trinn30e')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/develop/editor.ts; sikkerhetskopi:',b.name)
