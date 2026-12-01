#!/usr/bin/env python3
"""Visual crop for negative v3. Transactional patch with backups."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeConverter.ts'
if not p.is_file():sys.exit('FEIL: negativmodulen mangler')
s=p.read_text(encoding='utf-8')
if 'kr-visual-crop-overlay' in s:print('v3.1 er allerede installert');sys.exit(0)
edits=[
("import './negativeCrop.css';", "import './negativeCrop.css';\nimport './negativeCrop31.css';"),
("  let cropMode: 'none' | 'auto' | 'manual' = 'none';", "  let cropMode: 'none' | 'auto' | 'manual' | 'visual' = 'none';"),
("  const actions = document.createElement('div'); actions.className = 'kr-negative-actions';", """  // Interactive crop is drawn over the FULL image. Export only changes on confirmation.
  const cropWrap = document.createElement('div'); cropWrap.className = 'kr-visual-crop-wrap';
  const overlay = document.createElement('div'); overlay.className = 'kr-visual-crop-overlay';
  overlay.hidden = true;
  cropWrap.append(canvas, overlay);
  let drawing = false;
  let dragMode: 'draw' | 'move' | 'resize' = 'draw';
  let dragStart = { x: 0, y: 0 };
  let dragRect: CropRect = { x: 0, y: 0, w: 0, h: 0 };
  let visualRect: CropRect | null = null;
  let cropEditing = false;
  const selection = document.createElement('div'); selection.className = 'kr-visual-crop-selection';
  const handle = document.createElement('span'); handle.className = 'kr-visual-crop-handle';
  handle.setAttribute('aria-label', 'Dra hjørnet for å endre utsnitt');
  selection.append(handle); overlay.append(selection);
  const clampN = (v: number) => Math.max(0, Math.min(1, v));
  const pointer = (ev: PointerEvent) => {
    const r = overlay.getBoundingClientRect();
    return { x: clampN((ev.clientX - r.left) / Math.max(1, r.width)),
             y: clampN((ev.clientY - r.top) / Math.max(1, r.height)) };
  };
  const showSelection = () => {
    overlay.hidden = !cropEditing;
    if (!visualRect) return;
    selection.style.left = `${visualRect.x * 100}%`;
    selection.style.top = `${visualRect.y * 100}%`;
    selection.style.width = `${visualRect.w * 100}%`;
    selection.style.height = `${visualRect.h * 100}%`;
  };
  const startVisual = () => {
    cropEditing = true; cropMode = 'none';
    visualRect = visualRect ?? { x: .08, y: .08, w: .84, h: .84 };
    schedule(); showSelection();
    cropInfo.textContent = 'Dra på bildet for nytt utsnitt, inne i rammen for å flytte, hjørnet for størrelse. Enter bekrefter, Esc avbryter.';
  };
  cropButton('Tegn utsnitt', startVisual);
  const confirmVisual = () => {
    if (!cropEditing || !visualRect || visualRect.w < .02 || visualRect.h < .02) return;
    cropEditing = false; cropMode = 'visual'; overlay.hidden = true; schedule();
  };
  cropButton('Bruk utsnitt', confirmVisual);
  const cancelVisual = () => {
    if (!cropEditing) return;
    cropEditing = false; overlay.hidden = true; visualRect = null;
    cropMode = 'none'; schedule();
  };
  overlay.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return;
    ev.preventDefault(); ev.stopPropagation();
    const p = pointer(ev);
    dragStart = p; dragRect = { ...(visualRect ?? { x: 0, y: 0, w: 0, h: 0 }) };
    dragMode = ev.target === handle ? 'resize' : ev.target === selection ? 'move' : 'draw';
    if (dragMode === 'draw') visualRect = { x: p.x, y: p.y, w: .001, h: .001 };
    drawing = true; overlay.setPointerCapture(ev.pointerId); showSelection();
  });
  overlay.addEventListener('pointermove', ev => {
    if (!drawing || !visualRect) return;
    const p = pointer(ev);
    if (dragMode === 'draw') {
      visualRect = { x: Math.min(p.x, dragStart.x), y: Math.min(p.y, dragStart.y),
        w: Math.abs(p.x - dragStart.x), h: Math.abs(p.y - dragStart.y) };
    } else if (dragMode === 'move') {
      visualRect.x = Math.max(0, Math.min(1 - dragRect.w, dragRect.x + p.x - dragStart.x));
      visualRect.y = Math.max(0, Math.min(1 - dragRect.h, dragRect.y + p.y - dragStart.y));
    } else {
      visualRect.w = Math.max(.02, Math.min(1 - dragRect.x, dragRect.w + p.x - dragStart.x));
      visualRect.h = Math.max(.02, Math.min(1 - dragRect.y, dragRect.h + p.y - dragStart.y));
    }
    showSelection();
  });
  const endDraw = () => { drawing = false; };
  overlay.addEventListener('pointerup', endDraw);
  overlay.addEventListener('pointercancel', endDraw);
  dialog.addEventListener('keydown', ev => {
    if (!cropEditing || ev.target instanceof HTMLInputElement) return;
    if (ev.key === 'Enter') { ev.preventDefault(); confirmVisual(); }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelVisual(); }
  });
  const actions = document.createElement('div'); actions.className = 'kr-negative-actions';"""),
("geomControls, cropBar, canvas, status, actions", "geomControls, cropBar, cropWrap, status, actions"),
("      activeCrop = null;", "      activeCrop = null;"),
("      } else if (cropMode === 'manual') activeCrop = insetRect(full.width, full.height, Number(inset.value) / 100);", """      } else if (cropMode === 'manual') activeCrop = insetRect(full.width, full.height, Number(inset.value) / 100);
      else if (cropMode === 'visual' && visualRect) {
        const x = Math.floor(visualRect.x * full.width), y = Math.floor(visualRect.y * full.height);
        activeCrop = { x, y, w: Math.max(1, Math.min(full.width - x, Math.round(visualRect.w * full.width))),
          h: Math.max(1, Math.min(full.height - y, Math.round(visualRect.h * full.height))) };
      }"""),
("      status.textContent = `Konvertert ${source.width} × ${source.height} piksler`;", "      showSelection();\n      status.textContent = `Konvertert ${source.width} × ${source.height} piksler`;"),
("    if (!source) return;\n    const rect = canvas.getBoundingClientRect();", "    if (!source || cropEditing) return;\n    const rect = canvas.getBoundingClientRect();"),
]
errors=[]
for a,b in edits:
 n=s.count(a)
 if n!=1:errors.append(f'{n} treff for {a[:80]}')
 else:s=s.replace(a,b,1)
if errors:sys.exit('AVBRUTT uten endringer:\n'+'\n'.join(errors))
b=p.with_name(p.name+'.for-negativ-v3-1')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/negative/negativeConverter.ts')
