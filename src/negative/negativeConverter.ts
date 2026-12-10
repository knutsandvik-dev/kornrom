import { installNegativeRoll } from './negativeRoll';
// Kornrom: experimental color negative conversion MVP.
// Standalone dialog for scanned JPEG/PNG/WebP negatives. Non-destructive.
import './negativeConverter.css';
import './negativeNumericInputs'; // NEGATIVLAB8M-NUMERIC
import { balancePositive, drawGeometry, estimateBalance, estimateStraighten, type Geometry } from './negativeV2';
import './negativeV2.css';
import './negativeCrop.css';
import './negativeCrop31.css';
import { installNegativeLabLayout } from './negativeLabLayout';
import { invoke } from '@tauri-apps/api/core';
import { adjustRgbMidtones, type RGBShift } from './negativeCurves';
import { naturalPositive } from './negativeNatural'; // NEGATIVLAB6-NATURAL
import { convertDensityNegative } from './negativeDensity'; // NEGATIVLAB6B-DENSITY
import { tuneDensityColor } from './negativeColor6D'; // NEGATIVLAB6D-COLOR
import { applyRollProfile } from './negativeRollProfile'; // NEGATIVLAB8E-ROLL
import { clearReferenceProfile, convertLinearNegativeToneBalanced, hasReferenceProfile, isReferenceProfileEnabled, referenceProfileCount, requestReferenceLearning, setReferenceProfileEnabled, type LinearRgb } from './negativeLinear'; // NEGATIVLAB7B-LINEAR + 7D
import { copyNegativeSettings, getNegativeSettings, sanitizeNegativeSettings, type NegativeSettings } from './negativeBatch';
import { cropCanvas, detectFrame, insetRect, type CropRect } from './negativeCrop';
import { analyzeFilmFrame } from './negativeFrame'; // NEGATIVLAB8L-V4

/** Convert IEEE 754 binary16 bit pattern from KRP1 to a JavaScript number. */
function float16ToNumber(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 0x1f;
  const fraction = bits & 0x03ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

import { api } from '../api';
import { parsePreview } from '../develop/previewData';

type RGB = [number, number, number];
const clamp = (v: number, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));

export function sampleBase(data: Uint8ClampedArray, width: number, height: number, x: number, y: number): RGB {
  const values: number[][] = [[], [], []];
  const radius = 4;
  for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius); yy++) {
    for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx++) {
      const k = (yy * width + xx) * 4;
      if (data[k + 3] < 128) continue;
      for (let c = 0; c < 3; c++) values[c].push(data[k + c]);
    }
  }
  return values.map(v => {
    v.sort((a, b) => a - b);
    return v.length ? Math.max(8, v[Math.floor(v.length / 2)]) : 255;
  }) as RGB;
}

export function convertNegative(src: ImageData, base: RGB, exposure = 0, gamma = 1, black = 0.01, white = 0.99): ImageData {
  const n = src.data.length / 4;
  const corrected = new Float32Array(n * 3);
  const luminances = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    for (let c = 0; c < 3; c++) {
      // Divide by film-base transmission before inversion. Gamma-domain approximation.
      corrected[i * 3 + c] = clamp(1 - src.data[k + c] / Math.max(8, base[c]));
    }
    luminances[i] = 0.2126 * corrected[i * 3] + 0.7152 * corrected[i * 3 + 1] + 0.0722 * corrected[i * 3 + 2];
  }
  // Sample quantiles using a fixed 256-bin luminance histogram; robust to outliers.
  const bins = new Uint32Array(256);
  for (let i = 0; i < n; i++) if (src.data[i * 4 + 3] >= 128) bins[Math.min(255, Math.floor(luminances[i] * 255))]++;
  const total = bins.reduce((a, b) => a + b, 0);
  const percentile = (p: number): number => {
    if (!total) return p;
    const target = Math.max(1, Math.ceil(total * p));
    let count = 0;
    for (let i = 0; i < 256; i++) { count += bins[i]; if (count >= target) return i / 255; }
    return 1;
  };
  const lo = percentile(black), hi = Math.max(lo + 0.05, percentile(white));
  const gain = Math.pow(2, clamp(exposure, -3, 3));
  const invGamma = 1 / clamp(gamma, 0.3, 3);
  const output = new Uint8ClampedArray(src.data.length);
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      const v = clamp(((corrected[i * 3 + c] - lo) / (hi - lo)) * gain);
      output[i * 4 + c] = Math.round(255 * Math.pow(v, invGamma));
    }
    output[i * 4 + 3] = src.data[i * 4 + 3];
  }
  return new ImageData(output, src.width, src.height);
}

export function openNegativeConverterFromArw(fileId: number, fileName: string): void {
  openNegativeConverter({ fileId, fileName });
}

export function openNegativeConverter(raw?: { fileId: number; fileName: string }): void {
  const old = document.getElementById('kr-negative-dialog') as HTMLDialogElement | null;
  if (old) { old.remove(); }
  const dialog = document.createElement('dialog'); dialog.id = 'kr-negative-dialog';
  const heading = document.createElement('h2'); heading.textContent = 'Negativkonvertering · Beta';
  const info = document.createElement('p'); info.textContent = 'Åpne en skannet negativfil, klikk på en ubelyst filmkant, juster og eksporter positiv PNG.';
  const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/jpeg,image/png,image/webp';
  input.setAttribute('aria-label', 'Velg negativbilde');
  const canvas = document.createElement('canvas'); canvas.title = 'Klikk på ubelyst filmkant for å måle filmbasen';
  const status = document.createElement('p'); status.setAttribute('aria-live', 'polite'); status.className = 'kr-negative-status';
// NEG-DIAGNOSTIC-BALANCE: visible value used in the last completed render.
const balanceDiagnostic = document.createElement('output');
balanceDiagnostic.className = 'kr-negative-balance-diagnostic';
balanceDiagnostic.setAttribute('role', 'status');
balanceDiagnostic.style.cssText = 'display:block;padding:6px 10px;margin:5px 0;border:1px solid #777;border-radius:4px;font:12px system-ui;color:inherit;';
balanceDiagnostic.textContent = 'Fargebalanse: venter på rendering';
  const baseText = document.createElement('output'); baseText.textContent = 'Filmbase: ikke målt (nøytral)';
  const controls = document.createElement('div'); controls.className = 'kr-negative-controls';
  const slider = (name: string, min: string, max: string, step: string, value: string) => {
    const label = document.createElement('label'); label.textContent = name;
    const range = document.createElement('input'); range.type = 'range'; range.min = min; range.max = max; range.step = step; range.value = value;
    const out = document.createElement('output'); out.textContent = value;
    range.addEventListener('input', () => { out.textContent = range.value; schedule(); });
    label.append(range, out); controls.append(label); return range;
  };
  const exposure = slider('Eksponering (EV)', '-3', '3', '0.1', '0');
  const gamma = slider('Gamma', '0.4', '2.5', '0.05', '1');
  const balanceStrength = slider('Automatisk fargebalanse', '0', '100', '5', '35');
const modeLabel = document.createElement('label'); modeLabel.textContent = 'Fargebehandling ';
const colorMode = document.createElement('select');
for (const [value, name] of [['classic', 'Klassisk'], ['natural', 'Naturlig (test)'], ['density', 'Tetthet (test)'], ['rawlinear', 'RAW lineær (test)']]) {
  const option = document.createElement('option'); option.value = value; option.textContent = name;
  colorMode.append(option);
}
colorMode.value = 'classic';
// NEGATIVLAB7C-ROI: off preserves original 7B output exactly.
const rawRoiLabel = document.createElement('label');
const rawRoiCheck = document.createElement('input'); rawRoiCheck.type = 'checkbox';
rawRoiLabel.append(rawRoiCheck, document.createTextNode(' RAW lineær: normaliser fra markert filmrute (test)'));
rawRoiCheck.checked = false;
rawRoiCheck.addEventListener('change', () => schedule());
controls.append(rawRoiLabel);
// NEGATIVLAB7D-TONE: av = samme resultat som 7C.
const rawToneLabel = document.createElement('label');
const rawToneCheck = document.createElement('input'); rawToneCheck.type = 'checkbox';
rawToneCheck.checked = false;
rawToneLabel.append(rawToneCheck, document.createTextNode(' RAW lineær: naturlig tonekurve (test)'));
rawToneLabel.title = 'Løfter mellomtonene automatisk ut fra motivet og gir mykere høylys. Gjelder bare RAW lineær.';
rawToneCheck.addEventListener('change', () => schedule());
controls.append(rawToneLabel);
// NEGATIVLAB7E-TONESTRENGTH: 0% = 7C, 100% = 7D. Default 50%.
const rawToneStrength = slider('Styrke naturlig tonekurve (%)', '0', '100', '5', '50');
const rawChannelBalance = slider('RAW line\u00e6r: kanalbalanse i tetthet (%)', '0', '100', '5', '0'); // NEGATIVLAB7F-CHANNEL
// NEGATIVLAB7G-REFERENCE: learn per-channel curves from a reference positive (e.g. an NLP export).
const refRow = document.createElement('div'); refRow.className = 'kr-negative-reference';
const refInput = document.createElement('input');
refInput.type = 'file'; refInput.accept = 'image/jpeg,image/png,image/webp'; refInput.hidden = true;
const refButton = document.createElement('button'); refButton.type = 'button';
refButton.textContent = 'Legg til referansebilde i profil (test)\u2026'; // NEGATIVLAB7H-MULTI
refButton.title = 'Velg en ferdig positiv av samme bilde (f.eks. Negative Lab Pro-eksport). Kurvene kan brukes p\u00e5 resten av rullen.';
const refLabel = document.createElement('label');
const refCheck = document.createElement('input'); refCheck.type = 'checkbox';
refCheck.checked = isReferenceProfileEnabled(); refCheck.disabled = !hasReferenceProfile();
refLabel.append(refCheck, document.createTextNode(' RAW line\u00e6r: bruk l\u00e6rt referanseprofil (test)'));
refButton.addEventListener('click', () => refInput.click());
refInput.addEventListener('change', async () => {
  const file = refInput.files?.[0];
  refInput.value = '';
  if (file && raw) {
    const stem = raw.fileName.replace(/\.[^.]+$/, '').toLowerCase();
    if (!file.name.toLowerCase().startsWith(stem)
      && !window.confirm(`${file.name} ser ikke ut til \u00e5 h\u00f8re til ${raw.fileName}. Legge den til i profilen likevel?`)) return;
  }
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const refCanvas = document.createElement('canvas');
    refCanvas.width = Math.max(1, Math.round(bmp.width * scale));
    refCanvas.height = Math.max(1, Math.round(bmp.height * scale));
    const refCtx = refCanvas.getContext('2d');
    if (!refCtx) throw new Error('Canvas er ikke tilgjengelig');
    refCtx.drawImage(bmp, 0, 0, refCanvas.width, refCanvas.height);
    bmp.close();
    requestReferenceLearning(refCtx.getImageData(0, 0, refCanvas.width, refCanvas.height), () => {
      refCheck.disabled = false;
      refCheck.checked = true;
      const count = referenceProfileCount();
      status.textContent = `Referanseprofil oppdatert: ${count} bilde${count === 1 ? '' : 'r'}.`;
    });
    if (colorMode.value !== 'rawlinear') {
      colorMode.value = 'rawlinear';
      colorMode.dispatchEvent(new Event('change'));
    }
    status.textContent = `L\u00e6rer profil fra ${file.name} \u2026`;
    schedule();
  } catch (err) {
    status.textContent = `Kunne ikke lese referansebildet: ${String(err)}`;
  }
});
refCheck.addEventListener('change', () => { setReferenceProfileEnabled(refCheck.checked); schedule(); });
const refReset = document.createElement('button'); refReset.type = 'button';
refReset.textContent = 'Nullstill profil';
refReset.addEventListener('click', () => {
  if (!hasReferenceProfile()) return;
  if (!window.confirm(`Fjerne referanseprofilen (${referenceProfileCount()} bilder)?`)) return;
  clearReferenceProfile();
  refCheck.checked = false; refCheck.disabled = true;
  status.textContent = 'Referanseprofilen er fjernet.';
  schedule();
});
refRow.append(refButton, refReset, refLabel, refInput);
controls.append(refRow);
// NEGATIVLAB8E-ROLL: fixed UltraMax roll curve with per-frame balance (RAW lineaer only).
const rollLabel = document.createElement('label');
const rollCheck = document.createElement('input'); rollCheck.type = 'checkbox'; rollCheck.checked = false;
rollLabel.append(rollCheck, document.createTextNode(' RAW line\u00e6r: UltraMax-rullprofil (test)'));
rollLabel.title = 'Bruk sammen med: normaliser fra markert filmrute p\u00e5, tonekurve av, kanalbalanse 0, auto-fargebalanse 0, referanseprofil av.';
// NEGATIVLAB8F-PRESET: unchecking the roll profile also forgets the preset for the next negatives.
rollCheck.addEventListener('change', () => {
  // NEGATIVLAB8G-RESET: the checkbox and the button are now the same action.
    if (rollCheck.checked) { applyUltramaxPreset(); return; }
    try { localStorage.removeItem('kornrom.negative.ultramaxPreset'); } catch { /* ignore */ }
  schedule();
});
controls.append(rollLabel);
// NEGATIVLAB8F-PRESET: one click sets every option the roll profile was learned with.
const applyUltramaxPreset = (): void => {
  const setRange = (r: HTMLInputElement, v: string): void => { r.value = v; r.dispatchEvent(new Event('input')); };
  const setCheck = (c: HTMLInputElement, v: boolean): void => {
    if (c.checked !== v && !c.disabled) { c.checked = v; c.dispatchEvent(new Event('change')); }
  };
  if (colorMode.value !== 'rawlinear') { colorMode.value = 'rawlinear'; colorMode.dispatchEvent(new Event('change')); }
  setRange(exposure, '0'); setRange(gamma, '1'); setRange(balanceStrength, '0'); setRange(rawChannelBalance, '0');
  setCheck(rawRoiCheck, true); setCheck(useMotifBox, true); setCheck(rawToneCheck, false); setCheck(refCheck, false);
  rollCheck.checked = true;
  try { localStorage.setItem('kornrom.negative.ultramaxPreset', '1'); } catch { /* ignore */ }
  status.textContent = visualRect
    ? 'UltraMax-oppsett brukt.'
    : 'UltraMax-oppsett brukt. M\u00e5l filmbasen og marker filmruta.';
  schedule();
};
const rollPreset = document.createElement('button'); rollPreset.type = 'button';
rollPreset.textContent = 'UltraMax-oppsett';
rollPreset.title = 'Setter RAW line\u00e6r, EV 0, gamma 1, auto-fargebalanse 0, kanalbalanse 0, normalisering fra filmrute p\u00e5, tonekurve og referanseprofil av, rullprofil p\u00e5. Huskes for neste negativ.';
rollPreset.addEventListener('click', applyUltramaxPreset);
controls.append(rollPreset);
try {
  if (localStorage.getItem('kornrom.negative.ultramaxPreset') === '1') queueMicrotask(applyUltramaxPreset);
} catch { /* ignore */ }
rawToneStrength.parentElement!.hidden = false;
colorMode.title = 'Klassisk beholder tidligere resultat. Naturlig demper fargemetning og beskytter lyse partier.';
colorMode.addEventListener('change', () => schedule());
modeLabel.append(colorMode); controls.append(modeLabel);
// NEGATIVLAB6C-CONTROLS: only enabled in experimental density mode.
const densityControls = document.createElement('div');
const densityStrength = slider('Tetthetsstyrke (%)', '0', '100', '5', '100');
const densityHighlights = slider('Høylysbeskyttelse (%)', '0', '100', '5', '100');
const densityColor = slider('Demp grønt/cyan (%)', '0', '100', '5', '0'); // NEGATIVLAB6D-COLOR
densityControls.append(densityStrength.parentElement!, densityHighlights.parentElement!, densityColor.parentElement!);
controls.append(densityControls);
const updateDensityControls = () => { densityControls.hidden = colorMode.value !== 'density'; };
colorMode.addEventListener('change', updateDensityControls);
updateDensityControls();
controls.append(balanceDiagnostic);
  // NEGATIVLAB5-RESET-BALANCE: optional analysis exclusion, no change to film-base sampling.
  const excludeTop = document.createElement('label');
  const excludeTopBox = document.createElement('input'); excludeTopBox.type = 'checkbox';
  excludeTopBox.checked = false;
  excludeTop.append(excludeTopBox, document.createTextNode(' Utelat øverste 12 % fra automatisk fargeanalyse'));
  excludeTop.title = 'Utelater filmkant øverst fra automatisk RGB-balanse. Av bruker tidligere metode.';
  excludeTopBox.addEventListener('change', () => schedule());
  controls.append(excludeTop);
  // NEGATIVLAB5B-ROI: compare original balancing with motif-only analysis.
  const useMotif = document.createElement('label');
  const useMotifBox = document.createElement('input'); useMotifBox.type = 'checkbox';
  useMotifBox.checked = false;
  useMotif.append(useMotifBox, document.createTextNode(' Analyser bare markert filmrute'));
  useMotif.title = 'Krever bekreftet visuell beskjæring. Av bruker den tidligere metoden.';
  useMotifBox.addEventListener('change', () => schedule());
  controls.append(useMotif);
  const rgbShifts: RGBShift = [0, 0, 0];
  const rgbGroup = document.createElement('fieldset');
  rgbGroup.className = 'kr-negative-rgb';
  const legend = document.createElement('legend'); legend.textContent = 'RGB-mellomtoner';
  rgbGroup.append(legend);
  (['Rød', 'Grønn', 'Blå'] as const).forEach((name, i) => {
    const label = document.createElement('label'); label.textContent = name;
    const input = document.createElement('input'); input.type = 'range';
    input.min = '-100'; input.max = '100'; input.step = '1'; input.value = '0';
    const output = document.createElement('output'); output.textContent = '0';
    input.addEventListener('input', () => {
      rgbShifts[i] = Number(input.value) / 100;
      output.textContent = input.value; schedule();
    });
    label.append(input, output); rgbGroup.append(label);
  });
  const geometry: Geometry = { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 };
  const rgbInputs = [...rgbGroup.querySelectorAll<HTMLInputElement>('input[type=range]')];
  const geomControls = document.createElement('div'); geomControls.className = 'kr-negative-geometry';
  const geoButton = (text: string, action: () => void) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
    b.addEventListener('click', () => { action(); schedule(); }); geomControls.append(b); return b;
  };
// UI3D-NEGATIVE-KEYS: same button actions for pointer and keyboard.
const rotateLeft = geoButton('↶ Roter venstre', () => { geometry.quarterTurns = (geometry.quarterTurns + 3) % 4; });
const rotateRight = geoButton('↷ Roter høyre', () => { geometry.quarterTurns = (geometry.quarterTurns + 1) % 4; });
const flipHorizontal = geoButton('⇆ Speil vannrett', () => { geometry.mirrorX = !geometry.mirrorX; });
const flipVertical = geoButton('⇅ Speil loddrett', () => { geometry.mirrorY = !geometry.mirrorY; });
const shortcuts: Array<[HTMLButtonElement, string, string]> = [
  [rotateLeft, 'Ctrl+Alt+J', 'Control+Alt+J'],
  [rotateRight, 'Ctrl+Alt+L', 'Control+Alt+L'],
  [flipHorizontal, 'Ctrl+Shift+H', 'Control+Shift+H'],
  [flipVertical, 'Ctrl+Shift+V', 'Control+Shift+V'],
];
for (const [button, label, aria] of shortcuts) {
  button.title = `${button.textContent} (${label})`;
  button.setAttribute('aria-keyshortcuts', aria);
}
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
    const frame = analyzeFilmFrame(source); // NEGATIVLAB8L-V4
      const estimate = frame && frame.confidence >= 0.3
        ? { angle: Math.round(frame.angle * (geometry.mirrorX !== geometry.mirrorY ? -1 : 1) * 10) / 10, confidence: frame.confidence }
        : estimateStraighten(source);
    if (estimate.confidence < 0.24) {
      status.textContent = 'Fant ingen tydelig filmkant. Bruk manuell retting.';
      return;
    }
    geometry.straighten = estimate.angle;
    straighten.value = String(estimate.angle);
    straightenOut.textContent = `${estimate.angle.toFixed(1)}°`;
    status.textContent = `Foreslått oppretting ${estimate.angle.toFixed(1)}° (kontroller resultatet).`;
  });
  auto.title = 'Finner filmruta og estimerer skjevhet fra kantene. Kontroller resultatet manuelt.'; // NEGATIVLAB8L-V4
  geoButton('Nullstill geometri', () => {
    geometry.quarterTurns = 0; geometry.mirrorX = geometry.mirrorY = false;
    geometry.straighten = 0; straighten.value = '0'; straightenOut.textContent = '0°';
  });
  // v3: Crop is applied after geometry, before preview/export.
  let cropMode: 'none' | 'auto' | 'manual' | 'visual' = 'none';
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
  // Interactive crop is drawn over the FULL image. Export only changes on confirmation.
  const cropWrap = document.createElement('div'); cropWrap.className = 'kr-visual-crop-wrap';
  const overlay = document.createElement('div'); overlay.className = 'kr-visual-crop-overlay';
  overlay.hidden = true;
  cropWrap.append(canvas, overlay);
  let drawing = false;
  let dragMode: 'draw' | 'move' | 'resize' = 'draw';
    let dragHandle = ''; // NEGATIVLAB8H-CROP: nw n ne e se s sw w
  let dragStart = { x: 0, y: 0 };
  let dragRect: CropRect = { x: 0, y: 0, w: 0, h: 0 };
  let visualRect: CropRect | null = null;
  let cropEditing = false;
  const selection = document.createElement('div'); selection.className = 'kr-visual-crop-selection';
  const handle = document.createElement('span'); handle.className = 'kr-visual-crop-handle';
  handle.setAttribute('aria-label', 'Dra hjørnet for å endre utsnitt');
  // NEGATIVLAB8H-CROP: four corner handles and four draggable edges.
    handle.classList.add('kr-crop-h'); handle.dataset.h = 'se';
    const cropHandles: HTMLElement[] = [handle];
    for (const h of ['nw', 'n', 'ne', 'e', 's', 'sw', 'w']) {
      const el = document.createElement('span');
      el.className = 'kr-visual-crop-handle kr-crop-h'; el.dataset.h = h;
      el.setAttribute('aria-hidden', 'true');
      cropHandles.push(el);
    }
    selection.append(...cropHandles); overlay.append(selection);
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
    // NEGATIVLAB8H-BASE: show the whole negative while measuring the film base, then restore the crop.
    let measuringBase = false;
    let modeBeforeMeasure: 'none' | 'auto' | 'manual' | 'visual' = 'none';
    const measureBaseButton = document.createElement('button'); measureBaseButton.type = 'button';
    measureBaseButton.textContent = 'M\u00e5l filmbase';
    measureBaseButton.title = 'Viser hele negativet. Klikk deretter p\u00e5 den oransje, ueksponerte filmkanten. Utsnittet beholdes.';
    const endMeasure = (): void => {
      if (!measuringBase) return;
      measuringBase = false; cropMode = modeBeforeMeasure;
      canvas.style.cursor = ''; measureBaseButton.textContent = 'M\u00e5l filmbase';
    };
    measureBaseButton.addEventListener('click', () => {
      if (!source) return;
      if (measuringBase) { endMeasure(); status.textContent = 'M\u00e5ling avbrutt.'; render(); return; }
      if (cropEditing) { if (visualRect && visualRect.w >= .02 && visualRect.h >= .02) confirmVisual(); else cancelVisual(); }
      modeBeforeMeasure = cropMode; cropMode = 'none'; measuringBase = true;
      canvas.style.cursor = 'crosshair'; measureBaseButton.textContent = 'Avbryt m\u00e5ling';
      status.textContent = 'Klikk p\u00e5 den oransje, ueksponerte filmkanten.';
      render();
    });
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
    const handleEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-h]');
      dragHandle = handleEl?.dataset.h ?? '';
      dragMode = dragHandle ? 'resize' : ev.target === selection ? 'move' : 'draw';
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
      // NEGATIVLAB8H-CROP: resize from whichever corner or edge was grabbed.
        const ddx = p.x - dragStart.x, ddy = p.y - dragStart.y, MIN = .02;
        let x0 = dragRect.x, y0 = dragRect.y, x1 = dragRect.x + dragRect.w, y1 = dragRect.y + dragRect.h;
        if (dragHandle.includes('w')) x0 = Math.max(0, Math.min(x1 - MIN, x0 + ddx));
        if (dragHandle.includes('e')) x1 = Math.min(1, Math.max(x0 + MIN, x1 + ddx));
        if (dragHandle.includes('n')) y0 = Math.max(0, Math.min(y1 - MIN, y0 + ddy));
        if (dragHandle.includes('s')) y1 = Math.min(1, Math.max(y0 + MIN, y1 + ddy));
        visualRect.x = x0; visualRect.y = y0; visualRect.w = x1 - x0; visualRect.h = y1 - y0;
      // (8H: height handled above)
    }
    showSelection();
  });
  const endDraw = () => { drawing = false; };
  overlay.addEventListener('pointerup', endDraw);
  overlay.addEventListener('pointercancel', endDraw);
dialog.addEventListener('keydown', ev => {
  if (ev.defaultPrevented || ev.repeat) return;
  const target = ev.target;
  if (target instanceof HTMLElement && (target.closest('input, textarea, select, [contenteditable="true"]'))) return;
  if (cropEditing) {
    if (ev.key === 'Enter') { ev.preventDefault(); confirmVisual(); }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelVisual(); }
    return;
  }
  if (!ev.ctrlKey || ev.metaKey) return;
  let button: HTMLButtonElement | undefined;
  if (!ev.shiftKey && ev.altKey && ev.code === 'KeyJ') button = rotateLeft;
  else if (!ev.shiftKey && ev.altKey && ev.code === 'KeyL') button = rotateRight;
  else if (ev.shiftKey && !ev.altKey && ev.code === 'KeyH') button = flipHorizontal;
  else if (ev.shiftKey && !ev.altKey && ev.code === 'KeyV') button = flipVertical;
  if (button && !button.disabled) { ev.preventDefault(); ev.stopPropagation(); button.click(); }
});
const actions = document.createElement('div'); actions.className = 'kr-negative-actions';
  const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = 'Nøytral filmbase';
  const exportButton = document.createElement('button'); exportButton.type = 'button'; exportButton.textContent = 'Eksporter PNG'; exportButton.disabled = true;
  const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Lukk'; close.addEventListener('click', () => dialog.close());
  const saveCopy = document.createElement('button');
  saveCopy.type = 'button'; saveCopy.textContent = 'Lagre kopi i bibliotek';
  saveCopy.disabled = true;
  let sidecarTimer = 0;
  let applyingStored = false;
  let sidecarEnabled = false;
  const sidecarStatus = document.createElement('output');
  sidecarStatus.setAttribute('aria-live', 'polite');
  sidecarStatus.textContent = 'Innstillinger: ikke lagret';
  const copyAll = document.createElement('button'); copyAll.type = 'button';
  copyAll.textContent = 'Kopier negativinnstillinger';
  const resetAll = document.createElement('button'); resetAll.type = 'button';
  resetAll.textContent = 'Nullstill alle justeringer';
  resetAll.title = 'Nullstill alt: fargebehandling, RAW-valg, referanseprofil, UltraMax-oppsett, eksponering, gamma, RGB, filmbase, geometri og beskjæring. Kan angres.';
  const undoReset = document.createElement('button'); undoReset.type = 'button';
  undoReset.textContent = 'Angre nullstilling'; undoReset.disabled = true;
  actions.append(measureBaseButton, reset, resetAll, undoReset, exportButton, saveCopy, copyAll, sidecarStatus, close);
  dialog.append(heading, info, input, baseText, controls, rgbGroup, geomControls, cropBar, cropWrap, status, actions);
  installNegativeLabLayout(dialog, {
    controls, rgb: rgbGroup, geometry: geomControls, crop: cropBar,
    actions, image: cropWrap,
  });
  document.body.append(dialog);
  installNegativeRoll(dialog, raw?.fileId, flushNegativeSidecarBeforeNavigate);
  let source: ImageData | null = null;
  let rawLinear: LinearRgb | null = null; // NEGATIVLAB7B-LINEAR: uklippet lineær RAW-kopi
  let linearInfo = '';
  let base: RGB = [255, 255, 255];
  const snapshot = (): NegativeSettings => ({
    filmBase: [...base] as RGB,
    exposure: Number(exposure.value), gamma: Number(gamma.value),
    autoBalance: Number(balanceStrength.value),
    rgbMidtones: [...rgbShifts] as RGBShift,
    quarterTurns: geometry.quarterTurns, mirrorX: geometry.mirrorX,
    mirrorY: geometry.mirrorY, straighten: geometry.straighten,
    crop: (cropMode === 'visual' || (measuringBase && modeBeforeMeasure === 'visual')) && visualRect ? { ...visualRect } : null, // 8H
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
  };
  let job = 0;
  let imageTransform = new DOMMatrix();
  let activeCrop: CropRect | null = null;
  const scratch = document.createElement('canvas');
  const render = () => {
    if (!source) return;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    try {
      // NEGATIVLAB6C-CONTROLS: blend two conversions before existing color balance.
// NEGATIVLAB7B-LINEAR
let linearResult: { image: ImageData; info: string } | null = null;
if (colorMode.value === 'rawlinear') {
  linearResult = rawLinear && rawLinear.width === source.width && rawLinear.height === source.height
    ? convertLinearNegativeToneBalanced(Number(rawChannelBalance.value) / 100, rawToneCheck.checked ? Number(rawToneStrength.value) / 100 : 0, rawLinear, base, Number(exposure.value), Number(gamma.value),
        rawRoiCheck.checked && visualRect && visualRect.w > .02 && visualRect.h > .02
          ? (() => {
              const scratchRoi = document.createElement('canvas');
              scratchRoi.width = rawLinear.width; scratchRoi.height = rawLinear.height;
              const transformed = document.createElement('canvas');
              const roiCtx = transformed.getContext('2d');
              if (!roiCtx) return undefined;
              const matrix = drawGeometry(roiCtx, scratchRoi, geometry);
              return { rect: { ...visualRect }, matrix,
                outputWidth: transformed.width, outputHeight: transformed.height };
            })()
          : undefined)
    : null;
  linearInfo = linearResult ? linearResult.info : ' · RAW lineær: ikke tilgjengelig for dette bildet – viser Klassisk';
} else linearInfo = '';
const classicConverted = linearResult ? linearResult.image : convertNegative(source, base, Number(exposure.value), Number(gamma.value));
let converted = classicConverted;
if (colorMode.value === 'density') {
  const densityConverted = convertDensityNegative(source, base, Number(exposure.value), Number(gamma.value), Number(densityHighlights.value) / 100);
  const mix = Number(densityStrength.value) / 100;
  if (mix >= 1) converted = densityConverted;
  else if (mix > 0) {
    const pixels = new Uint8ClampedArray(classicConverted.data);
    for (let i = 0; i < pixels.length; i += 4) {
      for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(classicConverted.data[i + c] * (1 - mix) + densityConverted.data[i + c] * mix);
    }
    converted = new ImageData(pixels, source.width, source.height);
  }
}
      // NEGATIVLAB5B-ROI: sample the *rotated* motif, then apply its RGB balance to all pixels.
      // Crop coordinates belong to the full rotated image, not the original RAW axes.
      let motifSample: ImageData | undefined;
      if (useMotifBox.checked && visualRect && visualRect.w >= .02 && visualRect.h >= .02 /* NEGATIVLAB5D-ROI: analysis selection independent of export crop */) {
        const analysisCanvas = document.createElement('canvas');
        const analysisCtx = analysisCanvas.getContext('2d', { willReadFrequently: true });
        if (!analysisCtx) throw new Error('Analyse-canvas er ikke tilgjengelig');
        const inputCanvas = document.createElement('canvas');
        inputCanvas.width = converted.width; inputCanvas.height = converted.height;
        const inputCtx = inputCanvas.getContext('2d');
        if (!inputCtx) throw new Error('Analyse-canvas er ikke tilgjengelig');
        inputCtx.putImageData(converted, 0, 0);
        drawGeometry(analysisCtx, inputCanvas, geometry);
        const x = Math.max(0, Math.floor(visualRect.x * analysisCanvas.width));
        const y = Math.max(0, Math.floor(visualRect.y * analysisCanvas.height));
        const w = Math.max(1, Math.min(analysisCanvas.width - x, Math.floor(visualRect.w * analysisCanvas.width)));
        const h = Math.max(1, Math.min(analysisCanvas.height - y, Math.floor(visualRect.h * analysisCanvas.height)));
        motifSample = analysisCtx.getImageData(x, y, w, h);
      }
      // NEGATIVLAB8F-PRESET: the roll profile was learned without auto balance; stored values must not leak in.
const usedBalance = (rollCheck.checked && colorMode.value === 'rawlinear') ? 0 : Number(balanceStrength.value) / 100;
const autoBalanced = balancePositive(converted, usedBalance, excludeTopBox.checked ? 0.12 : 0.03, motifSample);
const toned = colorMode.value === 'natural' ? naturalPositive(autoBalanced) : autoBalanced;
const colorTuned = colorMode.value === 'density' ? tuneDensityColor(toned, Number(densityColor.value) / 100) : toned;
// NEGATIVLAB8E-ROLL: statistics from the marked frame, applied before RGB midtones.
let rollInput = colorTuned;
if (rollCheck.checked && colorMode.value === 'rawlinear' && linearResult) {
  if (visualRect && visualRect.w >= .02 && visualRect.h >= .02) {
    const rollSrc = document.createElement('canvas');
    rollSrc.width = colorTuned.width; rollSrc.height = colorTuned.height;
    const rollSrcCtx = rollSrc.getContext('2d');
    const rollGeo = document.createElement('canvas');
    const rollGeoCtx = rollGeo.getContext('2d', { willReadFrequently: true });
    if (rollSrcCtx && rollGeoCtx) {
      rollSrcCtx.putImageData(colorTuned, 0, 0);
      drawGeometry(rollGeoCtx, rollSrc, geometry);
      const rx = Math.max(0, Math.floor(visualRect.x * rollGeo.width));
      const ry = Math.max(0, Math.floor(visualRect.y * rollGeo.height));
      const rw = Math.max(1, Math.min(rollGeo.width - rx, Math.floor(visualRect.w * rollGeo.width)));
      const rh = Math.max(1, Math.min(rollGeo.height - ry, Math.floor(visualRect.h * rollGeo.height)));
      const rolled = applyRollProfile(colorTuned, rollGeoCtx.getImageData(rx, ry, rw, rh));
      rollInput = rolled.image;
      linearInfo += rolled.info;
    }
  } else linearInfo += ' \u00b7 rullprofil: marker filmruta f\u00f8rst';
}
const balanced = adjustRgbMidtones(rollInput, rgbShifts);
// Sample channel differences before RGB midtone controls, without modifying image pixels.
let changedChannels = 0;
let maxDelta = 0;
const stride = Math.max(4, Math.floor(converted.data.length / 40000 / 4) * 4);
for (let k = 0; k < converted.data.length; k += stride) {
  for (let c = 0; c < 3; c++) {
    const delta = Math.abs(autoBalanced.data[k + c] - converted.data[k + c]);
    if (delta > 0) changedChannels++;
    if (delta > maxDelta) maxDelta = delta;
  }
}
// NEGATIVLAB5C-RGB-DIAG: report the actual histogram endpoints and ROI state.
const analysisImage = motifSample ?? converted;
const bounds = estimateBalance(analysisImage.data, analysisImage.width, analysisImage.height, 0.01, 0.99, motifSample ? 0.03 : excludeTopBox.checked ? 0.12 : 0.03);
const roiState = useMotifBox.checked
  ? (motifSample ? 'markert filmrute' : `ikke aktiv (cropMode=${cropMode}, markering=${visualRect ? 'ja' : 'nei'})`)
  : 'av';
const diagnosticText = `Brukt fargebalanse: ${Math.round(usedBalance * 100)} % · Analyse: ${motifSample ? 'markert filmrute' : excludeTopBox.checked ? 'uten øverste 12 %' : 'hele bildet'} · Motivvalg: ${roiState} · Skygge RGB: ${bounds.shadows.join('/')} · Høylys RGB: ${bounds.highlights.join('/')} · Endrede kanaler i prøve: ${changedChannels} · Maks endring: ${maxDelta}`;
      scratch.width = source.width; scratch.height = source.height;
      const scratchCtx = scratch.getContext('2d');
      if (!scratchCtx) throw new Error('Canvas er ikke tilgjengelig');
      scratchCtx.putImageData(balanced, 0, 0);
      imageTransform = drawGeometry(ctx, scratch, geometry);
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
        } else {
            activeCrop = autoCrop;
            visualRect = { x: autoCrop.x / full.width, y: autoCrop.y / full.height,
              w: autoCrop.w / full.width, h: autoCrop.h / full.height };
            cropMode = 'visual'; // NEGATIVLAB8L-V4: editable crop
          }
      } else if (cropMode === 'manual') activeCrop = insetRect(full.width, full.height, Number(inset.value) / 100);
      else if (cropMode === 'visual' && visualRect) {
        const x = Math.floor(visualRect.x * full.width), y = Math.floor(visualRect.y * full.height);
        activeCrop = { x, y, w: Math.max(1, Math.min(full.width - x, Math.round(visualRect.w * full.width))),
          h: Math.max(1, Math.min(full.height - y, Math.round(visualRect.h * full.height))) };
      }
      if (activeCrop) {
        const cropped = cropCanvas(full, activeCrop);
        canvas.width = cropped.width; canvas.height = cropped.height;
        ctx.drawImage(cropped, 0, 0);
        cropInfo.textContent = `Utsnitt ${canvas.width} × ${canvas.height}`;
      } else if (cropMode === 'none') cropInfo.textContent = 'Beskjæring av';
      showSelection();
      status.textContent = `Konvertert ${source.width} × ${source.height} piksler`;
balanceDiagnostic.textContent = diagnosticText + linearInfo;
    } catch (err) { status.textContent = `Feil under konvertering: ${String(err)}`; }
  };
  // Serialize writes so an older autosave cannot overwrite a newer snapshot.
  let sidecarQueue: Promise<void> = Promise.resolve();
  let sidecarError: unknown = null;
  function writeSidecar(): Promise<void> {
    if (!raw || !source || !sidecarEnabled || applyingStored) return Promise.resolve();
    const fileId = raw.fileId;
    const json = JSON.stringify({ version: 1, settings: snapshot() });
    sidecarStatus.textContent = 'Innstillinger: lagrer…';
    const job = sidecarQueue.catch(() => {}).then(async () => {
      await invoke<void>('save_negative_sidecar', { fileId, json });
      sidecarError = null;
      sidecarStatus.textContent = 'Innstillinger: lagret';
    }).catch((err: unknown) => {
      sidecarError = err;
      sidecarStatus.textContent = `Innstillinger: lagring feilet (${String(err)})`;
      throw err;
    });
    sidecarQueue = job;
    return job;
  }
  async function flushNegativeSidecarBeforeNavigate(): Promise<boolean> {
    window.clearTimeout(sidecarTimer);
    if (!raw || !source || !sidecarEnabled || applyingStored) {
      sidecarStatus.textContent = 'Innstillinger: kan ikke lagre – bildebytte stoppet';
      return false;
    }
    try {
      // Snapshot taken now; queued behind any earlier write.
      await writeSidecar();
      return sidecarError === null;
    } catch { return false; }
  }
  function schedule() {
    window.clearTimeout(job); job = window.setTimeout(render, 120);
    if (raw && sidecarEnabled && !applyingStored) {
      window.clearTimeout(sidecarTimer);
      sidecarStatus.textContent = 'Innstillinger: venter på lagring…';
      sidecarTimer = window.setTimeout(() => { void writeSidecar().catch(() => {}); }, 900);
    }
  }
  // ARW uses Kornrom's LibRaw decoder, not the browser file input.
  if (raw) {
    input.hidden = true;
    status.textContent = `Dekoder ${raw.fileName} med LibRaw …`;
    void (async () => {
      try {
        // NEGATIVLAB8I-FAST: 2800 lets LibRaw use half-size decoding for 5D Mark II CR2 (5634 px -> 2817).
          const decoded = parsePreview(await api.loadPreview(raw.fileId, 2800));
        const width = decoded.width, height = decoded.height;
        if (width < 1 || height < 1 || width * height > 12000000) throw new Error('Ugyldig bildestørrelse');
        // The existing preview is linear RGBA16F decoded by parsePreview.
        const pixels = decoded.data;
        { // NEGATIVLAB7B-LINEAR: behold lineære verdier før 8-bits konvertering
          const lin = new Float32Array(width * height * 3);
          for (let i = 0; i < width * height; i++) {
            for (let c = 0; c < 3; c++) {
              const v = float16ToNumber(pixels[i * 4 + c]);
              lin[i * 3 + c] = Number.isFinite(v) && v > 0 ? v : 0;
            }
          }
          rawLinear = { width, height, data: lin };
        }
        const bytes = new Uint8ClampedArray(width * height * 4);
        for (let i = 0; i < width * height; i++) {
          for (let c = 0; c < 3; c++) {
            const value = float16ToNumber(pixels[i * 4 + c]);
            const linear = Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
            const srgb = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
            bytes[i * 4 + c] = Math.round(srgb * 255);
          }
          bytes[i * 4 + 3] = 255;
        }
        canvas.width = width; canvas.height = height;
        source = new ImageData(bytes, width, height);
        base = [255, 255, 255];
        baseText.textContent = 'Filmbase: nøytral. Klikk på ubelyst filmkant.';
        exportButton.disabled = false; saveCopy.disabled = false;
          applyingStored = true;
          try {
            const sidecar = await invoke<string | null>('load_negative_sidecar', { fileId: raw.fileId });
            const stored = sidecar
              ? sanitizeNegativeSettings((JSON.parse(sidecar) as { settings: unknown }).settings)
              : getNegativeSettings(raw.fileId);
            if (stored) applySettings(stored);
              // NEGATIVLAB8G-RESET: stored EV/gamma must not override a remembered UltraMax preset.
              try { if (localStorage.getItem('kornrom.negative.ultramaxPreset') === '1') applyUltramaxPreset(); } catch { /* ignore */ }
            sidecarStatus.textContent = sidecar ? 'Innstillinger: lastet' : 'Innstillinger: klar (lokale innstillinger beholdt)';
            sidecarEnabled = true;
          } catch (err) {
            sidecarStatus.textContent = `Innstillinger: lesefeil (${String(err)}). Redigering kan fortsette.`;
            const local = getNegativeSettings(raw.fileId);
            if (local) applySettings(local);
            sidecarEnabled = false; // do not overwrite a damaged sidecar
          } finally { applyingStored = false; }
          render();
        render();
      } catch (err) { status.textContent = `Kunne ikke dekode ARW: ${String(err)}`; }
    })();
  }
  input.addEventListener('change', async () => {
    const file = input.files?.[0]; if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { status.textContent = 'Bruk JPEG, PNG eller WebP.'; return; }
    try {
      const bitmap = await createImageBitmap(file);
      const max = 3000; const ratio = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * ratio)); canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) throw new Error('Canvas er ikke tilgjengelig');
      ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
      source = ctx.getImageData(0, 0, canvas.width, canvas.height);
        rawLinear = null; // NEGATIVLAB7B-LINEAR: JPEG/PNG har ingen RAW-data
    updateDropHint();
      base = [255, 255, 255]; baseText.textContent = 'Filmbase: nøytral. Klikk på filmkanten.';
      exportButton.disabled = false; render();
    } catch (err) { status.textContent = `Kunne ikke lese bildet: ${String(err)}`; }
  });
    // UI3-NEGATIVE-DROP: empty state and drag/drop reuse existing file input handler.
  const dropHint = document.createElement('button');
  dropHint.type = 'button';
  dropHint.className = 'kr-negative-drop-hint';
  dropHint.textContent = 'Dra JPEG, PNG eller WebP hit, eller velg fil';
  dropHint.setAttribute('aria-label', 'Velg negativbilde');
  dropHint.addEventListener('click', () => input.click());
  cropWrap.prepend(dropHint);
  const updateDropHint = () => { dropHint.hidden = Boolean(source) || Boolean(raw); };
  updateDropHint();
  cropWrap.addEventListener('dragover', (event) => {
    if (raw || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    cropWrap.classList.add('kr-negative-dragging');
  });
  cropWrap.addEventListener('dragleave', (event) => {
    if (!cropWrap.contains(event.relatedTarget as Node | null)) cropWrap.classList.remove('kr-negative-dragging');
  });
  cropWrap.addEventListener('drop', (event) => {
    if (raw) return;
    event.preventDefault();
    cropWrap.classList.remove('kr-negative-dragging');
    const files = event.dataTransfer?.files;
    if (!files || files.length !== 1 || !['image/jpeg', 'image/png', 'image/webp'].includes(files[0].type)) {
      status.textContent = 'Velg én JPEG-, PNG- eller WebP-fil.';
      return;
    }
    const transfer = new DataTransfer();
    transfer.items.add(files[0]);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
canvas.addEventListener('click', ev => {
    if (!source || cropEditing) return;
    const rect = canvas.getBoundingClientRect();
    const px = (ev.clientX - rect.left) * canvas.width / rect.width;
    const py = (ev.clientY - rect.top) * canvas.height / rect.height;
    const original = new DOMPoint(px + (activeCrop?.x ?? 0), py + (activeCrop?.y ?? 0)).matrixTransform(imageTransform.inverse());
    const x = Math.max(0, Math.min(source.width - 1, Math.floor(original.x + source.width / 2)));
    const y = Math.max(0, Math.min(source.height - 1, Math.floor(original.y + source.height / 2)));
    // Sample from ORIGINAL, not the already-converted canvas.
    base = sampleBase(source.data, source.width, source.height, x, y);
    baseText.textContent = `Filmbase RGB: ${base.join(' / ')}`;
      if (measuringBase) { endMeasure(); status.textContent = 'Filmbase m\u00e5lt.'; } // NEGATIVLAB8H-BASE
      render();
  });
  // NEGATIVLAB5-RESET-BALANCE: reset only in-memory adjustments, never original pixels.
  let beforeReset: NegativeSettings | null = null;
  let beforeExcludeTop = false;
    // NEGATIVLAB8G-RESET: everything outside NegativeSettings, so "Nullstill alle" really resets all.
    interface ExtraUi { mode: string; ranges: string[]; checks: boolean[]; ref: boolean; preset: boolean }
    const extraRanges = [rawToneStrength, rawChannelBalance, densityStrength, densityHighlights, densityColor];
    const extraChecks = [rawRoiCheck, rawToneCheck, rollCheck, useMotifBox, excludeTopBox];
    const PRESET_KEY = 'kornrom.negative.ultramaxPreset';
    const DEFAULT_UI: ExtraUi = { mode: 'classic', ranges: ['50', '0', '100', '100', '0'], checks: [false, false, false, false, false], ref: false, preset: false };
    const readPreset = (): boolean => { try { return localStorage.getItem(PRESET_KEY) === '1'; } catch { return false; } };
    const uiState = (): ExtraUi => ({
      mode: colorMode.value,
      ranges: extraRanges.map((r) => r.value),
      checks: extraChecks.map((c) => c.checked),
      ref: isReferenceProfileEnabled(),
      preset: readPreset(),
    });
    const restoreUi = (s: ExtraUi): void => {
      extraRanges.forEach((r, i) => {
        r.value = s.ranges[i] ?? r.value;
        const out = r.nextElementSibling;
        if (out) out.textContent = r.value;
      });
      extraChecks.forEach((c, i) => { c.checked = s.checks[i] ?? false; });
      setReferenceProfileEnabled(s.ref);
      refCheck.checked = isReferenceProfileEnabled();
      try { if (s.preset) localStorage.setItem(PRESET_KEY, '1'); else localStorage.removeItem(PRESET_KEY); } catch { /* ignore */ }
      colorMode.value = s.mode;
      updateDensityControls();
    };
    let beforeUi: ExtraUi | null = null;
  resetAll.addEventListener('click', () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    if (!window.confirm('Nullstille alle justeringer for dette negativet? Du kan angre i denne økten.')) return;
    beforeReset = snapshot();
    beforeExcludeTop = excludeTopBox.checked;
      beforeUi = uiState();
    applySettings({ filmBase: [255, 255, 255], exposure: 0, gamma: 1,
      autoBalance: 35, rgbMidtones: [0, 0, 0], quarterTurns: 0,
      mirrorX: false, mirrorY: false, straighten: 0, crop: null });
    excludeTopBox.checked = false;
    restoreUi(DEFAULT_UI); // NEGATIVLAB8G-RESET
      undoReset.disabled = false;
    baseText.textContent = 'Filmbase: nøytral';
    cropInfo.textContent = 'Beskjæring av';
    status.textContent = 'Alle justeringer nullstilt. Originalfilen er urørt.';
    schedule();
  });
  undoReset.addEventListener('click', () => {
    if (!beforeReset) return;
    applySettings(beforeReset);
    excludeTopBox.checked = beforeExcludeTop;
      if (beforeUi) restoreUi(beforeUi); // NEGATIVLAB8G-RESET
      beforeUi = null;
    beforeReset = null;
    undoReset.disabled = true;
    status.textContent = 'Nullstillingen er angret.';
    schedule();
  });
  reset.addEventListener('click', () => { base = [255, 255, 255]; baseText.textContent = 'Filmbase: nøytral'; render(); });
  // UI3B-BUTTON-FEEDBACK: report download initiation, not disk-write confirmation.
exportButton.addEventListener('click', () => {
if (!source || exportButton.disabled) return;
exportButton.disabled = true;
exportButton.textContent = 'Forbereder PNG …';
status.textContent = 'Forbereder PNG …';
try {
canvas.toBlob(blob => {
try {
if (!blob) throw new Error('PNG-koding feilet');
const url = URL.createObjectURL(blob); const a = document.createElement('a');
a.href = url; a.download = (raw?.fileName ?? input.files?.[0]?.name ?? 'negativ') /* NEGATIVLAB8E-FILENAME */.replace(/\.[^.]+$/, '') + '-positiv.png';
a.click(); window.setTimeout(() => URL.revokeObjectURL(url), 30000);
status.textContent = 'PNG er klargjort for nedlasting. Kontroller at filen ble lagret.';
exportButton.textContent = 'Nedlasting startet ✓';
} catch (err) {
status.textContent = `Kunne ikke starte PNG-nedlasting: ${String(err)}`;
exportButton.textContent = 'Eksport feilet';
} finally {
window.setTimeout(() => { exportButton.textContent = 'Eksporter PNG'; exportButton.disabled = !source; }, 1500);
}
}, 'image/png');
} catch (err) {
status.textContent = `PNG-eksport feilet: ${String(err)}`;
exportButton.textContent = 'Eksporter PNG'; exportButton.disabled = !source;
}
});
saveCopy.addEventListener('click', async () => {
    if (!source || raw?.fileId == null) {
      status.textContent = 'Velg først et bilde fra Kornrom-biblioteket.';
      return;
    }
    saveCopy.disabled = true;
    try {
      const blob = await new Promise<Blob>((resolve, reject) =>
        canvas.toBlob(b => b ? resolve(b) : reject(new Error('PNG-koding feilet')), 'image/png'));
      const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
      const path = await invoke<string>('save_negative_copy', { fileId: raw.fileId, bytes });
      status.textContent = `Kopi lagret: ${path}. Skann mappen på nytt i biblioteket for å vise bildet.`;
    } catch (err) { status.textContent = `Kunne ikke lagre kopi: ${String(err)}`; }
    finally { saveCopy.disabled = false; }
  });
  dialog.showModal();
}
