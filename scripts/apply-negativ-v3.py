#!/usr/bin/env python3
"""Add conservative auto crop to negative v2; preflight all anchors before writing."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeConverter.ts'
if not p.is_file():sys.exit('FEIL: negativmodulen mangler')
if not (root/'src/negative/negativeCrop.ts').is_file():sys.exit('FEIL: negativeCrop.ts mangler')
try:s=p.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: filen er ikke UTF-8')
if "from './negativeCrop'" in s:print('Negativ v3 er allerede installert');sys.exit(0)
changes=[
("import './negativeV2.css';", "import './negativeV2.css';\nimport './negativeCrop.css';\nimport { cropCanvas, detectFrame, insetRect, type CropRect } from './negativeCrop';"),
("  const actions = document.createElement('div'); actions.className = 'kr-negative-actions';", """  // v3: Crop is applied after geometry, before preview/export.
  let cropMode: 'none' | 'auto' | 'manual' = 'none';
  let autoCrop: CropRect | null = null;
  const cropBar = document.createElement('div'); cropBar.className = 'kr-negative-crop';
  const cropInfo = document.createElement('span'); cropInfo.textContent = 'Beskjæring av';
  const inset = document.createElement('input'); inset.type = 'range';
  inset.min = '0'; inset.max = '30'; inset.step = '0.5'; inset.value = '4';
  inset.setAttribute('aria-label', 'Beskjær kant i prosent');
  const insetText = document.createElement('output'); insetText.textContent = '4 %';
  const cropButton = (name: string, handler: () => void) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
    b.addEventListener('click', handler); cropBar.append(b);
  };
  cropButton('Auto beskjær', () => { cropMode = 'auto'; autoCrop = null; schedule(); });
  cropButton('Manuell kant', () => { cropMode = 'manual'; schedule(); });
  cropButton('Vis hele', () => { cropMode = 'none'; schedule(); });
  inset.addEventListener('input', () => {
    cropMode = 'manual'; insetText.textContent = `${inset.value} %`; schedule();
  });
  cropBar.append(inset, insetText, cropInfo);
  const actions = document.createElement('div'); actions.className = 'kr-negative-actions';"""),
("  dialog.append(heading, info, input, baseText, controls, geomControls, canvas, status, actions);", "  dialog.append(heading, info, input, baseText, controls, geomControls, cropBar, canvas, status, actions);"),
("  let imageTransform = new DOMMatrix();", "  let imageTransform = new DOMMatrix();\n  let activeCrop: CropRect | null = null;"),
("      imageTransform = drawGeometry(ctx, scratch, geometry);", """      imageTransform = drawGeometry(ctx, scratch, geometry);
      // Keep original geometry transform for film-base sampling, and track crop offset.
      const full = document.createElement('canvas');
      full.width = canvas.width; full.height = canvas.height;
      const fullCtx = full.getContext('2d');
      if (!fullCtx) throw new Error('Canvas er ikke tilgjengelig');
      fullCtx.drawImage(canvas, 0, 0);
      activeCrop = null;
      if (cropMode === 'auto') {
        autoCrop = detectFrame(fullCtx.getImageData(0, 0, full.width, full.height));
        if (!autoCrop) {
          cropInfo.textContent = 'Ingen sikker filmramme funnet. Bruk Manuell kant.';
        } else activeCrop = autoCrop;
      } else if (cropMode === 'manual') activeCrop = insetRect(full.width, full.height, Number(inset.value) / 100);
      if (activeCrop) {
        const cropped = cropCanvas(full, activeCrop);
        canvas.width = cropped.width; canvas.height = cropped.height;
        ctx.drawImage(cropped, 0, 0);
        cropInfo.textContent = `Utsnitt ${canvas.width} × ${canvas.height}`;
      } else if (cropMode === 'none') cropInfo.textContent = 'Beskjæring av';"""),
("    const original = new DOMPoint(px, py).matrixTransform(imageTransform.inverse());", "    const original = new DOMPoint(px + (activeCrop?.x ?? 0), py + (activeCrop?.y ?? 0)).matrixTransform(imageTransform.inverse());"),
]
errors=[]
for a,b in changes:
 if s.count(a)!=1:errors.append(f'Forventet én forekomst, fant {s.count(a)}: {a[:70]}')
 else:s=s.replace(a,b,1)
if errors:sys.exit('AVBRUTT: ingen filer endret\n'+'\n'.join(errors))
b=p.with_name(p.name+'.for-negativ-v3')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/negative/negativeConverter.ts; backup:',b.name)
