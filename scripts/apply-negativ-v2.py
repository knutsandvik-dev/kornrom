#!/usr/bin/env python3
"""Negativ v2: color balance, rotation, mirrors and conservative auto straighten.
Works on installed v1.2 ARW module. Preflight and backup before changes.
"""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeConverter.ts'
if not p.exists():sys.exit('FEIL: src/negative/negativeConverter.ts mangler')
if not (root/'src/negative/negativeV2.ts').exists():sys.exit('FEIL: negativeV2.ts mangler')
try:s=p.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: ugyldig UTF-8, ingen filer endret')
if 'balancePositive' in s and 'drawGeometry' in s:print('Negativ v2 allerede installert');sys.exit(0)
changes=[
("import './negativeConverter.css';", "import './negativeConverter.css';\nimport { balancePositive, drawGeometry, estimateStraighten, type Geometry } from './negativeV2';\nimport './negativeV2.css';"),
("  const actions = document.createElement('div'); actions.className = 'kr-negative-actions';", """  const balanceStrength = slider('Automatisk fargebalanse', '0', '100', '5', '35');
  const geometry: Geometry = { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 };
  const geomControls = document.createElement('div'); geomControls.className = 'kr-negative-geometry';
  const geoButton = (text: string, action: () => void) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
    b.addEventListener('click', () => { action(); schedule(); }); geomControls.append(b); return b;
  };
  geoButton('↶ Roter venstre', () => { geometry.quarterTurns = (geometry.quarterTurns + 3) % 4; });
  geoButton('↷ Roter høyre', () => { geometry.quarterTurns = (geometry.quarterTurns + 1) % 4; });
  geoButton('⇆ Speil vannrett', () => { geometry.mirrorX = !geometry.mirrorX; });
  geoButton('⇅ Speil loddrett', () => { geometry.mirrorY = !geometry.mirrorY; });
  const straighten = document.createElement('input'); straighten.type = 'range';
  straighten.min = '-8'; straighten.max = '8'; straighten.step = '0.1'; straighten.value = '0';
  straighten.setAttribute('aria-label', 'Rett opp skjevt bilde i grader');
  const straightenOut = document.createElement('output'); straightenOut.textContent = '0°';
  const straightenLabel = document.createElement('label'); straightenLabel.textContent = 'Rett opp';
  straightenLabel.append(straighten, straightenOut); geomControls.append(straightenLabel);
  straighten.addEventListener('input', () => {
    geometry.straighten = Number(straighten.value);
    straightenOut.textContent = `${geometry.straighten.toFixed(1)}°`; schedule();
  });
  const auto = geoButton('Auto rett opp', () => {
    if (!source) return;
    const estimate = estimateStraighten(source);
    if (estimate.confidence < 0.24) {
      status.textContent = 'Fant ingen tydelig filmkant. Bruk manuell retting.';
      return;
    }
    geometry.straighten = estimate.angle;
    straighten.value = String(estimate.angle);
    straightenOut.textContent = `${estimate.angle.toFixed(1)}°`;
    status.textContent = `Foreslått oppretting ${estimate.angle.toFixed(1)}° (kontroller resultatet).`;
  });
  auto.title = 'Estimer skjevhet fra tydelige kanter. Kontroller resultatet manuelt.';
  geoButton('Nullstill geometri', () => {
    geometry.quarterTurns = 0; geometry.mirrorX = geometry.mirrorY = false;
    geometry.straighten = 0; straighten.value = '0'; straightenOut.textContent = '0°';
  });
  const actions = document.createElement('div'); actions.className = 'kr-negative-actions';"""),
("  dialog.append(heading, info, input, baseText, controls, canvas, status, actions);", "  dialog.append(heading, info, input, baseText, controls, geomControls, canvas, status, actions);"),
("  let job = 0;", """  let job = 0;
  let imageTransform = new DOMMatrix();
  const scratch = document.createElement('canvas');"""),
("      ctx.putImageData(convertNegative(source, base, Number(exposure.value), Number(gamma.value)), 0, 0);", """      const converted = convertNegative(source, base, Number(exposure.value), Number(gamma.value));
      const balanced = balancePositive(converted, Number(balanceStrength.value) / 100);
      scratch.width = source.width; scratch.height = source.height;
      const scratchCtx = scratch.getContext('2d');
      if (!scratchCtx) throw new Error('Canvas er ikke tilgjengelig');
      scratchCtx.putImageData(balanced, 0, 0);
      imageTransform = drawGeometry(ctx, scratch, geometry);"""),
("    const x = Math.max(0, Math.min(canvas.width - 1, Math.floor((ev.clientX - rect.left) * canvas.width / rect.width)));\n    const y = Math.max(0, Math.min(canvas.height - 1, Math.floor((ev.clientY - rect.top) * canvas.height / rect.height)));", """    const px = (ev.clientX - rect.left) * canvas.width / rect.width;
    const py = (ev.clientY - rect.top) * canvas.height / rect.height;
    const original = new DOMPoint(px, py).matrixTransform(imageTransform.inverse());
    const x = Math.max(0, Math.min(source.width - 1, Math.floor(original.x + source.width / 2)));
    const y = Math.max(0, Math.min(source.height - 1, Math.floor(original.y + source.height / 2)));"""),
]
errors=[]
for old,new in changes:
 if s.count(old)!=1:errors.append(f'Fant {s.count(old)} forekomster av: {old[:90]}')
 else:s=s.replace(old,new,1)
if errors:
 print('AVBRUTT: ingen filer endret');print('\n'.join(errors));sys.exit(1)
b=p.with_name(p.name+'.for-negativ-v2')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src/negative/negativeConverter.ts; backup:',b.name)
