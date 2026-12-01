#!/usr/bin/env python3
"""Integrate negative settings copy/paste with the real Kornrom v4 UI and library selection."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
p=root/'src/negative/negativeConverter.ts'; m=root/'src/main.ts'
if not (root/'src/negative/negativeBatch.ts').is_file():sys.exit('FEIL: negativeBatch.ts mangler')
if not p.is_file() or not m.is_file():sys.exit('FEIL: negativeConverter.ts eller main.ts mangler')
try:s=p.read_text(encoding='utf-8');main=m.read_text(encoding='utf-8')
except UnicodeDecodeError:sys.exit('AVBRUTT: Ugyldig UTF-8. Ingen filer endret.')
if 'getNegativeSettings(raw.fileId)' in s and 'pasteNegativeSettings' in main:print('Batch er allerede installert');sys.exit(0)
changes=[
("import { adjustRgbMidtones, type RGBShift } from './negativeCurves';", "import { adjustRgbMidtones, type RGBShift } from './negativeCurves';\nimport { copyNegativeSettings, getNegativeSettings, type NegativeSettings } from './negativeBatch';"),
("  const geometry: Geometry = { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 };", """  const geometry: Geometry = { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 };
  const rgbInputs = [...rgbGroup.querySelectorAll<HTMLInputElement>('input[type=range]')];"""),
("  actions.append(reset, exportButton, saveCopy, close);", """  const copyAll = document.createElement('button'); copyAll.type = 'button';
  copyAll.textContent = 'Kopier negativinnstillinger';
  actions.append(reset, exportButton, saveCopy, copyAll, close);"""),
("  let base: RGB = [255, 255, 255];", """  let base: RGB = [255, 255, 255];
  const snapshot = (): NegativeSettings => ({
    filmBase: [...base] as RGB,
    exposure: Number(exposure.value), gamma: Number(gamma.value),
    autoBalance: Number(balanceStrength.value),
    rgbMidtones: [...rgbShifts] as RGBShift,
    quarterTurns: geometry.quarterTurns, mirrorX: geometry.mirrorX,
    mirrorY: geometry.mirrorY, straighten: geometry.straighten,
    crop: cropMode === 'visual' && visualRect ? { ...visualRect } : null,
  });
  copyAll.addEventListener('click', () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    copyNegativeSettings(snapshot());
    status.textContent = 'Negativinnstillinger kopiert. Velg bilder i biblioteket og trykk «Lim inn negativ». ';
  });
  const applySettings = (v: NegativeSettings): void => {
    base = [...v.filmBase] as RGB;
    baseText.textContent = `Filmbase RGB: ${base.join(' / ')}`;
    exposure.value = String(v.exposure); gamma.value = String(v.gamma);
    balanceStrength.value = String(v.autoBalance);
    controls.querySelectorAll<HTMLInputElement>('input[type=range]').forEach(input => {
      const output = input.nextElementSibling;
      if (output) output.textContent = input.value;
    });
    for (let i = 0; i < 3; i++) {
      rgbShifts[i] = v.rgbMidtones[i];
      if (rgbInputs[i]) {
        rgbInputs[i].value = String(Math.round(v.rgbMidtones[i] * 100));
        const out = rgbInputs[i].nextElementSibling;
        if (out) out.textContent = rgbInputs[i].value;
      }
    }
    geometry.quarterTurns = v.quarterTurns; geometry.mirrorX = v.mirrorX;
    geometry.mirrorY = v.mirrorY; geometry.straighten = v.straighten;
    straighten.value = String(v.straighten);
    straightenOut.textContent = `${v.straighten.toFixed(1)}°`;
    visualRect = v.crop ? { ...v.crop } : null;
    cropMode = visualRect ? 'visual' : 'none';
    schedule();
  };"""),
("        exportButton.disabled = false; saveCopy.disabled = false;", """        exportButton.disabled = false; saveCopy.disabled = false;
          const stored = getNegativeSettings(raw.fileId);
          if (stored) applySettings(stored);"""),
]
mainchanges=[
("import { openNegativeConverter } from \"./negative/negativeConverter\";", "import { openNegativeConverter } from \"./negative/negativeConverter\";\nimport { pasteNegativeSettings } from './negative/negativeBatch';"),
("el('library-view').querySelector('.toolbar')?.append(negativeButton);", """el('library-view').querySelector('.toolbar')?.append(negativeButton);
// Paste negative settings to selected photos, or all visible photos after confirmation.
const pasteNegativeButton = document.createElement('button');
pasteNegativeButton.type = 'button'; pasteNegativeButton.className = 'small';
pasteNegativeButton.textContent = 'Lim inn negativ';
pasteNegativeButton.addEventListener('click', () => {
  const selected = selectedFiles();
  const targets = selected.length ? selected : (state.selectedFile ? [state.selectedFile] : []);
  if (!targets.length) { setStatus('Velg ett eller flere negativer først.', true); return; }
  const arw = targets.filter(f => /\\.arw$/i.test(f.fileName));
  if (!arw.length) { setStatus('Ingen Sony ARW-filer i utvalget.', true); return; }
  if (!window.confirm(`Kopiere negativinnstillinger til ${arw.length} ARW-bilder?`)) return;
  try { const n = pasteNegativeSettings(arw.map(f => f.id));
    setStatus(`Negativinnstillinger lagret for ${n} bilder. Åpne et negativ for å se resultatet.`);
  } catch (err) { setStatus(`Kunne ikke lime inn: ${errorText(err)}`, true); }
});
const pasteAllNegativeButton = document.createElement('button');
pasteAllNegativeButton.type = 'button'; pasteAllNegativeButton.className = 'small';
pasteAllNegativeButton.textContent = 'Til alle negativer';
pasteAllNegativeButton.title = 'Bruk på alle ARW-bilder i gjeldende bibliotekvisning';
pasteAllNegativeButton.addEventListener('click', () => {
  const files = state.allFiles.filter(f => /\\.arw$/i.test(f.fileName));
  if (!files.length) { setStatus('Ingen ARW-filer i gjeldende visning.', true); return; }
  if (!window.confirm(`Bruke kopierte negativinnstillinger på alle ${files.length} ARW-bildene i denne visningen?`)) return;
  try { const n = pasteNegativeSettings(files.map(f => f.id));
    setStatus(`Negativinnstillinger lagret for ${n} ARW-bilder.`);
  } catch (err) { setStatus(`Kunne ikke lime inn: ${errorText(err)}`, true); }
});
el('library-view').querySelector('.toolbar')?.append(pasteNegativeButton, pasteAllNegativeButton);"""),
]
updates={}
for path,text,edits in [(p,s,changes),(m,main,mainchanges)]:
 for a,b in edits:
  if text.count(a)!=1:sys.exit(f'AVBRUTT: {path.name}: {text.count(a)} treff for {a[:70]}. Ingen filer endret.')
  text=text.replace(a,b,1)
 updates[path]=text
for path,text in updates.items():
 backup=path.with_name(path.name+'.for-negativ-batch')
 if not backup.exists():shutil.copy2(path,backup)
 path.write_text(text,encoding='utf-8')
 print('Oppdatert',path.relative_to(root))
