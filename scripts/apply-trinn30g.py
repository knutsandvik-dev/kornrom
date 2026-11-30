#!/usr/bin/env python3
"""Trinn 30G: automatisk RAW-detaljlasting med bevart utsnitt.
Krever 30E; støtter 30F. Validerer før skriving, sikkerhetskopi og idempotens.
"""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src/develop/editor.ts'
if not p.is_file(): sys.exit('FEIL: src/develop/editor.ts mangler')
s=p.read_text(encoding='utf-8')
if 'TRINN30G_AUTO_DETAIL' in s:
 print('Trinn 30G er allerede installert.');sys.exit(0)
old='''    this.el.canvas.classList.toggle("can-pan", this.viewport.canPan);
    this.requestRender();
  }

  private updateZoomLabel(): void {'''
new='''    this.el.canvas.classList.toggle("can-pan", this.viewport.canPan);
    this.requestRender();
    this.scheduleAutoRawDetail(); // TRINN30G_AUTO_DETAIL
  }

  /** Hent detaljkilde bare når brukeren faktisk zoomer inn, ikke ved tilpasset visning. */
  private autoDetailTimer: ReturnType<typeof setTimeout> | null = null;
  private scheduleAutoRawDetail(): void {
    if (this.autoDetailTimer !== null) clearTimeout(this.autoDetailTimer);
    if (!this.sourceIsRaw || !this.preview || this.viewport.fit || this.grainTest) return;
    if (Math.max(this.preview.width, this.preview.height) >= 4096) return;
    if (this.viewport.scale < this.viewport.fitScale() * 1.5) return;
    this.autoDetailTimer = setTimeout(() => {
      this.autoDetailTimer = null;
      void this.loadRawDetail();
    }, 250);
  }

  private updateZoomLabel(): void {'''
old2='''      this.preview = img;
      this.showImage(img, pipeline);
      this.viewport.zoom100();
      this.afterViewChange();'''
new2='''      // Bevar det samme motivpunktet i midten og samme visuelle forstørrelse.
      const old = this.preview;
      const canvas = this.el.canvas;
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      const oldScale = this.viewport.scale;
      const centerX = old ? (cx - this.viewport.offsetX) / Math.max(oldScale * old.width, 1) : 0.5;
      const centerY = old ? (cy - this.viewport.offsetY) / Math.max(oldScale * old.height, 1) : 0.5;
      const scale = old ? oldScale * old.width / img.width : 1;
      this.preview = img;
      this.showImage(img, pipeline);
      this.viewport.zoomTo(scale, cx, cy);
      this.viewport.panBy(cx - centerX * img.width * this.viewport.scale - this.viewport.offsetX,
                          cy - centerY * img.height * this.viewport.scale - this.viewport.offsetY);
      this.afterViewChange();'''
if s.count(old)!=1 or s.count(old2)!=1:
 sys.exit('AVBRUTT: editor.ts matcher ikke trinn 30E/30F. Ingen filer endret.')
s=s.replace(old,new,1).replace(old2,new2,1)
# In 30F, Z triggers detail even on return-to-fit; replace that behavior if present.
needle='''        // TRINN30F_Z_DETAIL: Z requests the same detailed RAW preview as 100% button.
        void this.loadRawDetail();'''
if needle in s: s=s.replace(needle,'''        // 30G: detaljlasting styres av faktisk zoom via afterViewChange().''',1)
b=p.with_name(p.name+'.for-trinn30g')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/develop/editor.ts; sikkerhetskopi:',b.name)
