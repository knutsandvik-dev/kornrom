import { getNegativeRoll, getNegativeRollMeta, installNegativeRoll } from './negativeRoll';
import { applyLookToRollSidecars } from './negativeSidecarBatch';
import { getAppConfig } from '../api';
import { t } from '../i18n';
import { applyHealSpots } from './negativeHeal';
import { createHealPanel } from './negativeHealUi';
import { renderNegativeHistoryList } from './negativeHistoryUi';
import { convertBwNegative, convertSlidePositive } from './negativeToneModes';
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
import { copyRollFilmBase, getRollFilmBase } from './negativeRollFilmBase';
import { ask } from '@tauri-apps/plugin-dialog';
import { darkPrompt } from '../ui/darkDialogs';
import { copyNegativeSettings, getCopiedNegativeSettings, getNegativeSettings, sanitizeNegativeSettings, type NegativeColorMode, type NegativeSettings } from './negativeBatch';
import {
  BUILTIN_FILM_PRESETS,
  deleteUserFilmPreset,
  extractPresetValues,
  getAllFilmPresets,
  loadUserFilmPresets,
  saveUserFilmPreset,
  type FilmPresetValues,
} from './negativePresets';
import { cropCanvas, detectFrame, insetRect, type CropRect } from './negativeCrop';
import { CROP_ASPECTS, fitAspectInRect, populateAspectSelect } from '../develop/cropAspects';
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
import { EditHistory } from '../develop/history';
import { parsePreview } from '../develop/previewData';
import { parseQuick } from '../develop/quickPreview';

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
  const data = src.data;
  const n = data.length / 4;
  // Build per-channel 256-entry inversion LUTs (eliminates Float32Array(n*3) and per-pixel pow).
  const corrLuts = [0, 1, 2].map(c => {
    const invBase = 1 / Math.max(8, base[c]);
    const lut = new Float32Array(256);
    for (let v = 0; v < 256; v++) lut[v] = clamp(1 - v * invBase);
    return lut;
  });
  const cR = corrLuts[0], cG = corrLuts[1], cB = corrLuts[2];
  // 256-bin luminance histogram directly from source bytes.
  const bins = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    if (data[k + 3] < 128) continue;
    const lum = 0.2126 * cR[data[k]] + 0.7152 * cG[data[k + 1]] + 0.0722 * cB[data[k + 2]];
    bins[Math.min(255, Math.floor(lum * 255))]++;
    total++;
  }
  const percentile = (p: number): number => {
    if (!total) return p;
    const target = Math.max(1, Math.ceil(total * p));
    let count = 0;
    for (let i = 0; i < 256; i++) { count += bins[i]; if (count >= target) return i / 255; }
    return 1;
  };
  const lo = percentile(black), hi = Math.max(lo + 0.05, percentile(white));
  const invRange = 1 / (hi - lo);
  const gain = Math.pow(2, clamp(exposure, -3, 3));
  const invGamma = 1 / clamp(gamma, 0.3, 3);
  const outLuts = [0, 1, 2].map(c => {
    const corr = corrLuts[c];
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const x = clamp((corr[v] - lo) * invRange * gain);
      lut[v] = Math.round(255 * Math.pow(x, invGamma));
    }
    return lut;
  });
  const oR = outLuts[0], oG = outLuts[1], oB = outLuts[2];
  const output = new Uint8ClampedArray(data.length);
  for (let k = 0; k < data.length; k += 4) {
    output[k] = oR[data[k]];
    output[k + 1] = oG[data[k + 1]];
    output[k + 2] = oB[data[k + 2]];
    output[k + 3] = data[k + 3];
  }
  return new ImageData(output, src.width, src.height);
}

export interface NegativeOpenOptions {
  /** Forvalgt modus når bildet ikke har lagrede sidecar-innstillinger ennå (arvet fra filmrull). */
  initialMode?: NegativeColorMode;
}

export function openNegativeConverterFromArw(fileId: number, fileName: string, opts?: NegativeOpenOptions): void {
  openNegativeConverter({ fileId, fileName }, opts);
}

export function closeNegativeConverter(): void {
  const existing = document.getElementById('kr-negative-dialog') as HTMLDialogElement | null;
  if (existing?.open) existing.close();
}

export function openNegativeConverter(raw?: { fileId: number; fileName: string }, opts?: NegativeOpenOptions): void {
  const old = document.getElementById('kr-negative-dialog') as HTMLDialogElement | null;
  if (old) {
    if (old.open) old.close();
    old.remove();
  }
  const dialog = document.createElement('dialog');
  dialog.id = 'kr-negative-dialog';
  dialog.tabIndex = -1;
  const heading = document.createElement('h2');
  const rollMeta = getNegativeRollMeta();
  heading.textContent = rollMeta ? `Negativkonvertering · ${rollMeta}` : 'Negativkonvertering · Beta';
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
for (const [value, name] of [['classic', 'Klassisk'], ['natural', 'Naturlig'], ['density', 'Tetthet'], ['rawlinear', 'RAW lineær'], ['bw', 'Svart-hvitt'], ['slide', 'Dias / Positiv']]) {
  const option = document.createElement('option'); option.value = value; option.textContent = name;
  colorMode.append(option);
}
colorMode.value = 'classic';
// NEGATIVLAB7C-ROI: off preserves original 7B output exactly.
const rawRoiLabel = document.createElement('label');
const rawRoiCheck = document.createElement('input'); rawRoiCheck.type = 'checkbox';
rawRoiLabel.append(rawRoiCheck, document.createTextNode(' RAW lineær: normaliser fra markert filmrute'));
rawRoiCheck.checked = false;
rawRoiCheck.addEventListener('change', () => schedule());
controls.append(rawRoiLabel);
// NEGATIVLAB7D-TONE: av = samme resultat som 7C.
const rawToneLabel = document.createElement('label');
const rawToneCheck = document.createElement('input'); rawToneCheck.type = 'checkbox';
rawToneCheck.checked = false;
rawToneLabel.append(rawToneCheck, document.createTextNode(' RAW lineær: naturlig tonekurve'));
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
refButton.textContent = 'Legg til referansebilde i profil\u2026'; // NEGATIVLAB7H-MULTI
refButton.title = 'Velg en ferdig positiv av samme bilde (f.eks. Negative Lab Pro-eksport). Kurvene kan brukes p\u00e5 resten av rullen.';
const refLabel = document.createElement('label');
const refCheck = document.createElement('input'); refCheck.type = 'checkbox';
refCheck.checked = isReferenceProfileEnabled(); refCheck.disabled = !hasReferenceProfile();
refLabel.append(refCheck, document.createTextNode(' RAW line\u00e6r: bruk l\u00e6rt referanseprofil'));
refButton.addEventListener('click', () => refInput.click());
refInput.addEventListener('change', async () => {
  const file = refInput.files?.[0];
  refInput.value = '';
  if (file && raw) {
    const stem = raw.fileName.replace(/\.[^.]+$/, '').toLowerCase();
    if (!file.name.toLowerCase().startsWith(stem)
      && !(await ask(`${file.name} ser ikke ut til å høre til ${raw.fileName}. Legge den til i profilen likevel?`, { title: 'Referansebilde', kind: 'warning' }))) return;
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
refReset.addEventListener('click', async () => {
  if (!hasReferenceProfile()) return;
  if (!(await ask(`Fjerne referanseprofilen (${referenceProfileCount()} bilder)?`, { title: 'Nullstill referanseprofil', kind: 'warning' }))) return;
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
rollLabel.append(rollCheck, document.createTextNode(' RAW line\u00e6r: UltraMax-rullprofil'));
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
colorMode.title = 'Klassisk beholder tidligere resultat. Naturlig demper fargemetning og beskytter lyse partier. Dias / Positiv hopper over invertering.';
let lastColorMotor: 'classic' | 'natural' | 'density' | 'rawlinear' = 'classic';
const negTypeBar = document.createElement('div');
negTypeBar.className = 'kr-mode-switch kr-neg-mode-switch';
negTypeBar.setAttribute('role', 'group');
negTypeBar.setAttribute('aria-label', 'Filmtype');
const negTypeButtons: Array<[string, HTMLButtonElement]> = [];
for (const [id, label, tip] of [
  ['color', 'Farge', 'Fargenegativ (C-41 / ECN-2)'],
  ['bw', 'S/H', 'Svart-hvitt-negativ (ren luminans)'],
  ['slide', 'Dias', 'Positiv diasfilm (E-6 / ingen invertering)'],
] as const) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.title = tip;
  b.addEventListener('click', () => {
    if (id === 'color') {
      colorMode.value = lastColorMotor;
    } else {
      if (colorMode.value !== 'bw' && colorMode.value !== 'slide') {
        lastColorMotor = colorMode.value as typeof lastColorMotor;
      }
      colorMode.value = id;
    }
    syncNegTypeBar();
    updateDensityControls();
    schedule();
  });
  negTypeButtons.push([id, b]);
  negTypeBar.append(b);
}
const syncNegTypeBar = () => {
  const v = colorMode.value;
  if (v !== 'bw' && v !== 'slide') lastColorMotor = v as typeof lastColorMotor;
  const active = v === 'bw' ? 'bw' : v === 'slide' ? 'slide' : 'color';
  for (const [id, b] of negTypeButtons) b.setAttribute('aria-pressed', String(id === active));
};
syncNegTypeBar();
controls.prepend(negTypeBar);
colorMode.addEventListener('change', () => { syncNegTypeBar(); schedule(); });
modeLabel.append(colorMode); controls.append(modeLabel);
// NEGATIVLAB6C-CONTROLS: only enabled in experimental density mode.
const densityControls = document.createElement('div');
const densityStrength = slider('Tetthetsstyrke (%)', '0', '100', '5', '100');
const densityHighlights = slider('Høylysbeskyttelse (%)', '0', '100', '5', '100');
const densityColor = slider('Demp grønt/cyan (%)', '0', '100', '5', '0'); // NEGATIVLAB6D-COLOR
densityControls.append(densityStrength.parentElement!, densityHighlights.parentElement!, densityColor.parentElement!);
controls.append(densityControls);
const updateDensityControls = () => { densityControls.hidden = colorMode.value !== 'density'; syncNegTypeBar(); };
colorMode.addEventListener('change', updateDensityControls);
updateDensityControls();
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
    b.addEventListener('click', () => {
      const oldGeometry = { ...geometry };
      action();
      // KR-MIRROR-ANGLE-FIX-V1: Mirroring reverses the straighten angle.
      // Apply before remapping the crop so both use the same new transform.
      if (oldGeometry.mirrorX !== geometry.mirrorX || oldGeometry.mirrorY !== geometry.mirrorY) {
        geometry.straighten = -geometry.straighten;
        straighten.value = String(geometry.straighten);
        straightenOut.textContent = `${geometry.straighten.toFixed(1)}°`;
      }
      if (source && visualRect && cropMode === 'visual') {
        const moved = remapCropAfterGeometry(visualRect, oldGeometry, geometry, source.width, source.height);
        if (moved) visualRect = moved;
        else status.textContent = 'Kunne ikke flytte utsnitt sikkert. Kontroller beskjæringen.';
      }
      schedule();
    }); geomControls.append(b); return b;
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
  cropButton('Auto beskjær', () => { cropMode = 'auto'; autoCrop = null; cropBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free'; schedule(); });
  // KR-FINE-CROP-V2: Fine trim is an explicit one-time action on a valid visual crop.
  // The legacy percentage slider is only for full-frame manual crop.
  cropButton('Manuell kant', () => { cropMode = 'manual'; cropBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free'; schedule(); });
  cropButton('Finjuster utsnitt', async () => {
    if (cropMode !== 'visual' || !visualRect) {
      cropInfo.textContent = 'Ingen aktiv filmrute. Kjør Smart konvertering først.';
      return;
    }
    const input = await darkPrompt('Finjuster utsnitt', 'Ekstra beskjæring i prosent av eksisterende filmrute (0–10):', '1', { maxLength: 10 });
    if (input === null) return;
    const pct = Number(input.replace(',', '.'));
    if (!Number.isFinite(pct) || pct < 0 || pct > 10) {
      cropInfo.textContent = 'Skriv et tall mellom 0 og 10.';
      return;
    }
    const before = { ...visualRect };
    const f = pct / 100;
    const next = {
      x: before.x + before.w * f,
      y: before.y + before.h * f,
      w: before.w * (1 - 2 * f),
      h: before.h * (1 - 2 * f),
    };
    if (next.w <= 0 || next.h <= 0 || next.x < 0 || next.y < 0 ||
        next.x + next.w > 1.00001 || next.y + next.h > 1.00001) {
      cropInfo.textContent = 'Ugyldig utsnitt. Ingen endring.';
      return;
    }
    visualRect = next;
    cropBaseRect = null;
    cropMode = 'visual';
    cropInfo.textContent = `${pct} % ekstra beskjæring av filmruten`;
    schedule();
  });
  cropButton('Vis hele', () => { cropMode = 'none'; cropBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free'; schedule(); });
  // Delte sideforhold med Rediger (inkl. XPan, 4×5, 8×10)
  let cropAspectRatio: number | null = null;
  let cropBaseRect: CropRect | null = null;
  const cropAspectRow = document.createElement('div');
  cropAspectRow.className = 'kr-negative-crop-aspect';
  const cropAspectSelect = document.createElement('select');
  cropAspectSelect.setAttribute('aria-label', 'Sideforhold for beskjæring');
  cropAspectSelect.title = 'Velg standard sideforhold (inkl. XPan, 4×5 og 8×10)';
  populateAspectSelect(cropAspectSelect);
  const cropSwapBtn = document.createElement('button');
  cropSwapBtn.type = 'button';
  cropSwapBtn.textContent = '⇄';
  cropSwapBtn.title = 'Bytt mellom liggende og stående';
  cropSwapBtn.setAttribute('aria-label', 'Bytt mellom liggende og stående');
  const getRotatedFrameSize = (): { w: number; h: number } | null => {
    if (!source) return null;
    const odd = geometry.quarterTurns % 2 === 1;
    return { w: odd ? source.height : source.width, h: odd ? source.width : source.height };
  };
  const applyCropAspect = (ratio: number, label?: string): void => {
    const f = getRotatedFrameSize();
    if (!f) return;
    if (!cropBaseRect) {
      cropBaseRect = (cropMode === 'visual' && visualRect) ? { ...visualRect } : { x: 0, y: 0, w: 1, h: 1 };
    }
    visualRect = fitAspectInRect(cropBaseRect, f.w, f.h, ratio);
    cropAspectRatio = ratio;
    if (!cropEditing) cropMode = 'visual';
    if (cropEditing) showSelection();
    if (label) cropInfo.textContent = `${label} · ${Math.round(visualRect.w * f.w)} × ${Math.round(visualRect.h * f.h)}`;
    schedule();
  };
  cropAspectSelect.addEventListener('change', () => {
    const f = getRotatedFrameSize();
    const def = CROP_ASPECTS.find(a => a.id === cropAspectSelect.value);
    if (!f || !def) return;
    if (def.ratio === null) {
      cropAspectRatio = null;
      cropBaseRect = null;
      return;
    }
    const base = cropBaseRect ?? ((cropMode === 'visual' && visualRect) ? visualRect : { x: 0, y: 0, w: 1, h: 1 });
    const bw = base.w * f.w;
    const bh = base.h * f.h;
    let ratio = def.ratio === 'original' ? f.w / Math.max(1, f.h) : def.ratio;
    const portrait = bh > bw;
    if ((portrait && ratio > 1) || (!portrait && ratio < 1)) ratio = 1 / ratio;
    applyCropAspect(ratio, def.label);
  });
  cropSwapBtn.addEventListener('click', () => {
    const f = getRotatedFrameSize();
    if (!f) return;
    const base = cropBaseRect ?? { x: 0, y: 0, w: 1, h: 1 };
    const curRect = visualRect ?? base;
    const nextRatio = cropAspectRatio ? 1 / cropAspectRatio : (curRect.h * f.h) / Math.max(1, curRect.w * f.w);
    cropBaseRect = base;
    visualRect = fitAspectInRect(base, f.w, f.h, nextRatio);
    cropAspectRatio = nextRatio;
    if (!cropEditing) cropMode = 'visual';
    if (cropEditing) showSelection();
    cropInfo.textContent = `Orientering byttet · ${Math.round(visualRect.w * f.w)} × ${Math.round(visualRect.h * f.h)}`;
    schedule();
  });
  cropAspectRow.append(cropAspectSelect, cropSwapBtn);
  cropBar.append(cropAspectRow);
  inset.addEventListener('input', () => {
    cropMode = 'manual';
    insetText.textContent = `${inset.value} % av hele bildet`;
    schedule();
  });
  cropBar.append(inset, insetText, cropInfo);
  // Interactive crop is drawn over the FULL image. Export only changes on confirmation.
  const cropWrap = document.createElement('div'); cropWrap.className = 'kr-visual-crop-wrap';
  const healOverlay = document.createElement('div');
  healOverlay.className = 'kr-neg-heal-overlay';
  healOverlay.setAttribute('aria-hidden', 'true');
  healOverlay.hidden = true;
  const overlay = document.createElement('div'); overlay.className = 'kr-visual-crop-overlay';
  overlay.hidden = true;
  cropWrap.append(canvas, overlay);
  let drawing = false;
  let dragMode: 'draw' | 'move' | 'resize' = 'draw';
    let dragHandle = ''; // NEGATIVLAB8H-CROP: nw n ne e se s sw w
  let dragStart = { x: 0, y: 0 };
  let dragRect: CropRect = { x: 0, y: 0, w: 0, h: 0 };
  let visualRect: CropRect | null = null;
  // KR-GEOMETRY-CROP-FIX-V1: transform the stored crop from old output axes to new output axes.
  const remapCropAfterGeometry = (
    rect: CropRect, before: Geometry, after: Geometry, w: number, h: number,
  ): CropRect | null => {
    const dummy = document.createElement('canvas'); dummy.width = w; dummy.height = h;
    const oldOut = document.createElement('canvas'), newOut = document.createElement('canvas');
    const oldCtx = oldOut.getContext('2d'), newCtx = newOut.getContext('2d');
    if (!oldCtx || !newCtx) return null;
    const oldMatrix = drawGeometry(oldCtx, dummy, before);
    const newMatrix = drawGeometry(newCtx, dummy, after);
    const corners = [
      [rect.x, rect.y], [rect.x + rect.w, rect.y],
      [rect.x, rect.y + rect.h], [rect.x + rect.w, rect.y + rect.h],
    ];
    const points = corners.map(([x, y]) => {
      const sourcePoint = new DOMPoint(x * oldOut.width, y * oldOut.height)
        .matrixTransform(oldMatrix.inverse());
      const p = sourcePoint.matrixTransform(newMatrix);
      return [p.x / newOut.width, p.y / newOut.height];
    });
    const x0 = Math.max(0, Math.min(...points.map(p => p[0])));
    const y0 = Math.max(0, Math.min(...points.map(p => p[1])));
    const x1 = Math.min(1, Math.max(...points.map(p => p[0])));
    const y1 = Math.min(1, Math.max(...points.map(p => p[1])));
    if (![x0,y0,x1,y1].every(Number.isFinite) || x1 - x0 < .02 || y1 - y0 < .02) return null;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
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
    cropEditing = true; cropMode = 'none'; cropBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free';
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
    cropBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free';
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
  if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    if (healPanel.isActive()) {
      ev.preventDefault();
      ev.stopPropagation();
      healPanel.setActive(false);
      return;
    }
    const tag = (ev.target as HTMLElement | null)?.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !document.querySelector('dialog:modal')) {
      ev.preventDefault();
      dialog.close();
      return;
    }
  }
  if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && (ev.key === '[' || ev.key === ']') && healPanel.isActive()) {
    ev.preventDefault();
    const size = healPanel.adjustRadius(ev.key === ']' ? 0.002 : -0.002);
    status.textContent = `Støvfjerning størrelse: ${size}`;
    return;
  }
  if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key === '\\') {
    ev.preventDefault();
    negativeViewButton.click();
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
    const k = ev.key.toLowerCase();
    if (k === 'z' && !ev.shiftKey) {
      ev.preventDefault();
      const prev = negHistory.undo();
      if (prev) {
        applyingHistory = true;
        try { applySettings(prev); } finally { applyingHistory = false; }
        status.textContent = 'Angret siste endring.';
      }
      return;
    }
    if ((k === 'z' && ev.shiftKey) || (k === 'y' && !ev.shiftKey)) {
      ev.preventDefault();
      const next = negHistory.redo();
      if (next) {
        applyingHistory = true;
        try { applySettings(next); } finally { applyingHistory = false; }
        status.textContent = 'Gjorde om endring.';
      }
      return;
    }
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
  const openInEditorBtn = document.createElement('button');
  openInEditorBtn.type = 'button';
  openInEditorBtn.textContent = 'Åpne i Rediger';
  openInEditorBtn.title = 'Lagre positiv PNG-kopi uten å røre originalen og åpne den rett i Rediger.';
  openInEditorBtn.disabled = true;
  let sidecarTimer = 0;
  let applyingStored = false;
  let sidecarEnabled = false;
  const sidecarStatus = document.createElement('output');
  sidecarStatus.setAttribute('aria-live', 'polite');
  sidecarStatus.textContent = 'Innstillinger: ikke lagret';
  const copyAll = document.createElement('button'); copyAll.type = 'button';
  copyAll.textContent = 'Kopier negativinnstillinger';
  const negativeViewButton = document.createElement('button');
  negativeViewButton.type = 'button';
  negativeViewButton.textContent = 'Vis originalnegativ';
  // KR-CONVERT-POSITIVE-V1: Explicit conversion action; keep existing settings and crop.
  const convertPositiveButton = document.createElement('button');
  convertPositiveButton.type = 'button';
  convertPositiveButton.textContent = 'Konverter til positiv';
  convertPositiveButton.title = 'Vis positiv med gjeldende filmbase, fargeinnstillinger, oppretting og beskjæring.';
  // KR-SMARTBASE-V4-DIAG: Diagnostic only, never silently changes film base.
  // KR-SMARTBASE-V6: propose robust film-base from both long film windows.
  const autoBaseV6Button = document.createElement('button');
  autoBaseV6Button.type = 'button';
  autoBaseV6Button.textContent = 'Automatisk filmbase';
  const diagnoseBaseButton = document.createElement('button');
  diagnoseBaseButton.type = 'button';
  diagnoseBaseButton.textContent = 'Diagnose filmbase';
  const negativeResetButton = document.createElement('button');
  negativeResetButton.type = 'button';
  negativeResetButton.textContent = 'Nullstill til negativ';
  const averageButton = document.createElement('button');
  averageButton.type = 'button';
  averageButton.textContent = 'Gjennomsnittsmåling';
  const resetAll = document.createElement('button'); resetAll.type = 'button';
  resetAll.textContent = 'Nullstill alle justeringer';
  resetAll.title = 'Nullstill alt: fargebehandling, RAW-valg, referanseprofil, UltraMax-oppsett, eksponering, gamma, RGB, filmbase, geometri og beskjæring. Kan angres.';
  // KORNROM-RESET-KEEP-BASE-V1
  const resetAdjustments = document.createElement('button');
  resetAdjustments.type = 'button';
  resetAdjustments.textContent = 'Nullstill justeringer (behold filmbase)';
  resetAdjustments.title = 'Nullstill eksponering, gamma, automatisk fargebalanse og RGB-mellomtoner. Behold filmbase, oppretting og beskjæring.';
  const undoReset = document.createElement('button'); undoReset.type = 'button';
  undoReset.textContent = 'Angre nullstilling'; undoReset.disabled = true;
  // KR-SMART-CONVERT-V1: one transaction; V6 + frame geometry + UltraMax.
  const smartConvertButton = document.createElement('button');
  smartConvertButton.type = 'button';
  smartConvertButton.textContent = 'Smart konvertering';
  smartConvertButton.title = 'Automatisk filmbase, oppretting, beskjæring og UltraMax. Krever godkjenning.';
  // KR-V7-CONFIDENCE-FIX: base RGB consistency checks unchanged; low confidence requires review.
smartConvertButton.addEventListener('click', async () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    const proposeBase = (): RGB | null => {
    const img = source!;
    const frame = analyzeFilmFrame(img);
    if (!frame || frame.confidence < 0.30) {
      status.textContent = 'V6: Usikker filmramme. Ingen filmbase endret.';
      return null;
    }
    type Patch = { rgb: RGB; spread: number };
    const upper: Patch[] = [], lower: Patch[] = [];
    const w = img.width, h = img.height;
    for (const t of [0.25, 0.375, 0.5, 0.625, 0.75]) {
      for (const d of [0.115, 0.135, 0.155, 0.175]) {
        for (const side of [0, 1]) {
          const x = Math.round(frame.x + frame.w * t);
          const y = Math.round(side === 0 ? frame.y - h * d : frame.y + frame.h + h * d);
          if (x < 5 || y < 5 || x >= w - 5 || y >= h - 5) continue;
          const values: number[][] = [[], [], []];
          for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
            const i = ((y + dy) * w + x + dx) * 4;
            if (img.data[i + 3] < 128) continue;
            for (let c = 0; c < 3; c++) values[c].push(img.data[i + c]);
          }
          if (values.some(v => v.length < 60)) continue;
          const spread = Math.max(...values.map(v => {
            const a = [...v].sort((a,b) => a-b);
            return a[Math.floor(a.length * 0.9)] - a[Math.floor(a.length * 0.1)];
          }));
          if (spread > 8) continue;
          const rgb = sampleBase(img.data, w, h, x, y);
          // Exclude black holder, pale reflections and clearly non-orange samples.
          if (rgb[0] < 55 || rgb[0] > 235 || rgb[1] < 30 || rgb[2] < 20 ||
              rgb[0] < rgb[1] + 15 || rgb[1] < rgb[2] + 3) continue;
          (side === 0 ? upper : lower).push({ rgb, spread });
        }
      }
    }
    const median = (v: number[]): number => {
      const a = [...v].sort((a,b) => a-b);
      return a[Math.floor(a.length / 2)];
    };
    const summarize = (arr: Patch[]): RGB | null => {
      if (arr.length < 4) return null;
      const center = [0,1,2].map(c => median(arr.map(p => p.rgb[c]))) as RGB;
      const consistent = arr.filter(p => p.rgb.every((v,c) => Math.abs(v - center[c]) <= 9));
      if (consistent.length < 4 || consistent.length < Math.ceil(arr.length * 0.6)) return null;
      return [0,1,2].map(c => median(consistent.map(p => p.rgb[c]))) as RGB;
    };
    const top = summarize(upper), bottom = summarize(lower);
    if (!top || !bottom || top.some((v,c) => Math.abs(v - bottom[c]) > 9)) {
      status.textContent = `V6: Ingen sikker felles filmbase (øvre ${upper.length}, nedre ${lower.length} prøver). Bruk manuell måling.`;
      return null;
    }
    const proposed = [0,1,2].map(c => Math.round((top[c] + bottom[c]) / 2)) as RGB;
      return proposed;
    };
    const rollBase = getRollFilmBase();
    const proposedBase = rollBase ?? proposeBase();
    if (!proposedBase) return;
    // KR-GEOMETRY-V2: detect the frame in untouched source pixels, never in rotated canvas.
    // KR-SMART-AUTOCROP-FIX-V2: Same crop path as the working Auto beskjær button.
const frame = analyzeFilmFrame(source!);
if (!frame || frame.confidence < 0.30) {
  status.textContent = 'Usikker filmramme i originalnegativet. Ingen endring.';
  return;
}
const proposedAngle = Math.round(frame.angle * (geometry.mirrorX !== geometry.mirrorY ? -1 : 1) * 10) / 10;
if (!Number.isFinite(proposedAngle) || Math.abs(proposedAngle) > 8) return;

    if (!(await ask(`Smart konvertering foreslår filmbase RGB ${proposedBase.join(' / ')}, oppretting ${proposedAngle.toFixed(1)} grader og beskjæring. Bruke UltraMax og vise positiv?`, { title: 'Smart konvertering', kind: 'info' }))) return;
    // Commit only after all independent analyses succeed and user accepts.
    base = proposedBase;
    baseText.textContent = `Filmbase RGB: ${base.join(' / ')} (Smart konvertering)`;
    geometry.straighten = proposedAngle;
straighten.value = String(geometry.straighten);
straightenOut.textContent = `${geometry.straighten.toFixed(1)}°`;
visualRect = null;
cropBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free';
autoCrop = null;
cropMode = 'auto';
    showOriginalNegative = false;
    negativeViewButton.textContent = 'Vis originalnegativ';
    applyUltramaxPreset();
    schedule();
    status.textContent = 'Smart konvertering brukt. Kontroller farger og utsnitt.';
  });
  actions.append(negativeViewButton, smartConvertButton, convertPositiveButton, measureBaseButton, resetAdjustments, resetAll, undoReset, exportButton, saveCopy, openInEditorBtn, copyAll, sidecarStatus, close);

  // Filmtype-presets + enkel kopier/lim inn for det åpne negativet (bevarer alltid filmbase, utsnitt og geometri).
  const applyPresetValues = (v: FilmPresetValues): void => {
    colorMode.value = v.colorMode;
    updateDensityControls();
    exposure.value = String(v.exposure);
    gamma.value = String(v.gamma);
    balanceStrength.value = String(v.autoBalance);
    densityStrength.value = String(v.densityStrength);
    densityHighlights.value = String(v.densityHighlights);
    densityColor.value = String(v.densityColor);
    rawRoiCheck.checked = v.rawRoiCheck;
    rawToneCheck.checked = v.rawToneCheck;
    rawToneStrength.value = String(v.rawToneStrength);
    rawChannelBalance.value = String(v.rawChannelBalance);
    useMotifBox.checked = v.useMotifBox;
    excludeTopBox.checked = v.excludeTopBox;
    rollCheck.checked = v.rollCheck;
    controls.querySelectorAll<HTMLInputElement>('input[type=range]').forEach(inputEl => {
      const output = inputEl.parentElement?.querySelector('output');
      if (output) output.textContent = inputEl.value;
    });
    for (let i = 0; i < 3; i++) {
      rgbShifts[i] = v.rgbMidtones[i];
      if (rgbInputs[i]) {
        rgbInputs[i].value = String(Math.round(v.rgbMidtones[i] * 100));
        const out = rgbInputs[i].nextElementSibling;
        if (out) out.textContent = rgbInputs[i].value;
      }
    }
    try {
      if (v.rollCheck) localStorage.setItem('kornrom.negative.ultramaxPreset', '1');
      else localStorage.removeItem('kornrom.negative.ultramaxPreset');
    } catch { /* ignore */ }
    schedule();
  };

  const presetBox = document.createElement('div');
  presetBox.className = 'kr-neg-presets';
  const presetSelect = document.createElement('select');
  presetSelect.setAttribute('aria-label', 'Filmtype eller preset');
  const presetDesc = document.createElement('p');
  presetDesc.className = 'kr-neg-preset-desc';

  const presetActions = document.createElement('div');
  presetActions.className = 'kr-neg-preset-row';
  const presetApplyBtn = document.createElement('button');
  presetApplyBtn.type = 'button';
  presetApplyBtn.className = 'is-primary';
  presetApplyBtn.textContent = 'Bruk';
  const presetSaveBtn = document.createElement('button');
  presetSaveBtn.type = 'button';
  presetSaveBtn.textContent = 'Lagre som …';
  const presetDeleteBtn = document.createElement('button');
  presetDeleteBtn.type = 'button';
  presetDeleteBtn.textContent = 'Slett';
  presetActions.append(presetApplyBtn, presetSaveBtn, presetDeleteBtn);

  const clipRow = document.createElement('div');
  clipRow.className = 'kr-neg-preset-row';
  const quickCopyBtn = document.createElement('button');
  quickCopyBtn.type = 'button';
  quickCopyBtn.textContent = t('neg.copyLook');
  quickCopyBtn.title = 'Kopierer lys-, farge- og filmtypeinnstillinger uten å endre filmbase eller beskjæring ved innliming.';
  const quickPasteBtn = document.createElement('button');
  quickPasteBtn.type = 'button';
  quickPasteBtn.textContent = t('neg.pasteLook');
  quickPasteBtn.title = 'Limer inn kopierte innstillinger på dette negativet og beholder filmbase, utsnitt og geometri.';
  quickPasteBtn.disabled = !getCopiedNegativeSettings();
  const applyRollBtn = document.createElement('button');
  applyRollBtn.type = 'button';
  applyRollBtn.textContent = t('neg.applyRoll');
  applyRollBtn.title = 'Bruker gjeldende lys-, farge- og filmtypeinnstillinger på resten av bildene i rullen. Filmbase, utsnitt og støvfjerning beholdes.';
  applyRollBtn.disabled = !raw || getNegativeRoll().filter(f => f.id !== raw.fileId).length === 0;
  clipRow.append(quickCopyBtn, quickPasteBtn, applyRollBtn);

  const updatePresetUi = (selectId?: string): void => {
    const prevId = selectId ?? presetSelect.value;
    presetSelect.replaceChildren();
    const builtGroup = document.createElement('optgroup');
    builtGroup.label = 'Innebygde filmtyper';
    for (const p of BUILTIN_FILM_PRESETS) {
      const opt = new Option(p.name, p.id);
      builtGroup.append(opt);
    }
    presetSelect.append(builtGroup);
    const userPresets = loadUserFilmPresets();
    if (userPresets.length > 0) {
      const userGroup = document.createElement('optgroup');
      userGroup.label = 'Mine presets';
      for (const p of userPresets) {
        userGroup.append(new Option(p.name, p.id));
      }
      presetSelect.append(userGroup);
    }
    const all = [...BUILTIN_FILM_PRESETS, ...userPresets];
    const chosen = all.find(p => p.id === prevId) ?? BUILTIN_FILM_PRESETS[0];
    presetSelect.value = chosen.id;
    presetDesc.textContent = chosen.description;
    presetDeleteBtn.disabled = chosen.builtin;
  };
  updatePresetUi();

  presetSelect.addEventListener('change', () => {
    const chosen = getAllFilmPresets().find(p => p.id === presetSelect.value);
    presetDesc.textContent = chosen?.description ?? '';
    presetDeleteBtn.disabled = !chosen || chosen.builtin;
  });

  presetApplyBtn.addEventListener('click', () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    const chosen = getAllFilmPresets().find(p => p.id === presetSelect.value);
    if (!chosen) return;
    if (chosen.id === 'builtin:ultramax-400') {
      applyUltramaxPreset();
    } else {
      applyPresetValues(chosen.values);
    }
    status.textContent = `Preset «${chosen.name}» brukt. Filmbase og utsnitt beholdes.`;
  });

  presetSaveBtn.addEventListener('click', () => {
    const modal = document.createElement('dialog');
    modal.className = 'kr-neg-preset-dialog';
    modal.setAttribute('aria-label', 'Lagre filmtype-preset');
    const heading = document.createElement('h3');
    heading.textContent = 'Lagre som egen preset';
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 60;
    nameInput.placeholder = 'F.eks. Portra 400 · sommer';
    const row = document.createElement('div');
    row.className = 'kr-neg-preset-row';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = 'Avbryt';
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'is-primary';
    okBtn.textContent = 'Lagre';
    const modalError = document.createElement('p');
    modalError.className = 'kr-neg-preset-desc';
    modalError.style.color = '#e07a6a';
    modalError.hidden = true;
    cancelBtn.addEventListener('click', () => modal.close());
    const commit = () => {
      try {
        const saved = saveUserFilmPreset(nameInput.value, extractPresetValues(snapshot()));
        updatePresetUi(saved.id);
        status.textContent = `Lagret preset «${saved.name}».`;
        modal.close();
      } catch (err) {
        modalError.textContent = String(err);
        modalError.hidden = false;
      }
    };
    okBtn.addEventListener('click', commit);
    nameInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
    });
    modal.addEventListener('close', () => modal.remove(), { once: true });
    row.append(cancelBtn, okBtn);
    modal.append(heading, nameInput, modalError, row);
    document.body.append(modal);
    modal.showModal();
    nameInput.focus();
  });

  presetDeleteBtn.addEventListener('click', async () => {
    const chosen = getAllFilmPresets().find(p => p.id === presetSelect.value);
    if (!chosen || chosen.builtin) return;
    const confirmed = await ask(`Vil du slette preseten «${chosen.name}»?`, {
      title: 'Slett preset',
      kind: 'warning',
    });
    if (!confirmed) return;
    if (deleteUserFilmPreset(chosen.id)) {
      updatePresetUi('builtin:classic');
      status.textContent = `Preset «${chosen.name}» slettet.`;
    }
  });

  quickCopyBtn.addEventListener('click', () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    copyNegativeSettings(snapshot());
    quickPasteBtn.disabled = false;
    status.textContent = 'Innstillinger kopiert. Bruk «Lim inn look» på neste negativ.';
  });

  quickPasteBtn.addEventListener('click', () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    const copied = getCopiedNegativeSettings();
    if (!copied) {
      quickPasteBtn.disabled = true;
      status.textContent = 'Ingen kopierte innstillinger ennå.';
      return;
    }
    applyPresetValues(extractPresetValues(copied));
    status.textContent = 'Kopierte innstillinger limt inn. Filmbase, utsnitt og geometri beholdes.';
  });

  applyRollBtn.addEventListener('click', async () => {
    if (!source || !raw) { status.textContent = 'Åpne et bilde fra en filmrull først.'; return; }
    const targets = getNegativeRoll().filter(f => f.id !== raw.fileId);
    if (targets.length === 0) {
      status.textContent = 'Ingen andre bilder i den åpne filmrullen.';
      return;
    }
    const ok = await ask(
      `Bruke nåværende look (lys, farge og filmtype) på ${targets.length} andre bilde${targets.length === 1 ? '' : 'r'} i filmrullen?\n\nFilmbase, utsnitt, geometri og støvfjerning beholdes på hvert bilde.`,
      { title: 'Bruk look på resten av rullen', kind: 'info' },
    );
    if (!ok) return;
    applyRollBtn.disabled = true;
    const look = extractPresetValues(snapshot());
    try {
      const res = await applyLookToRollSidecars(
        targets.map(f => f.id),
        look,
        (done, total) => { status.textContent = `Oppdaterer filmrull ${done}/${total}…`; },
      );
      status.textContent = res.failed === 0
        ? `Look brukt på ${res.saved} andre bilde${res.saved === 1 ? '' : 'r'} i rullen. Filmbase, utsnitt og støvfjerning beholdes.`
        : `Look lagret på ${res.saved} bilder, ${res.failed} feilet.`;
    } catch (err) {
      status.textContent = `Kunne ikke oppdatere filmrullen: ${String(err)}`;
    } finally {
      applyRollBtn.disabled = false;
    }
  });

  presetBox.append(presetSelect, presetDesc, presetActions, clipRow);

  // UX-4.1: Ikke-destruktiv støv- og flekkfjerning
  const renderHealOverlay = (): void => {
    const spots = healPanel.getSpots();
    if (!healPanel.isActive() || !source || spots.length === 0 || !canvas.width || !canvas.height) {
      healOverlay.hidden = true;
      healOverlay.replaceChildren();
      return;
    }
    const long = Math.max(source.width, source.height);
    const cropX = activeCrop?.x ?? 0;
    const cropY = activeCrop?.y ?? 0;
    const nodes: HTMLSpanElement[] = [];
    for (const s of spots) {
      const pt = new DOMPoint(s.x * source.width - source.width / 2, s.y * source.height - source.height / 2)
        .matrixTransform(imageTransform);
      const px = pt.x - cropX;
      const py = pt.y - cropY;
      if (px < -10 || py < -10 || px > canvas.width + 10 || py > canvas.height + 10) continue;
      const d = Math.max(4, s.r * long * 2);
      const marker = document.createElement('span');
      marker.className = 'kr-neg-heal-marker';
      marker.style.left = `${(px / canvas.width) * 100}%`;
      marker.style.top = `${(py / canvas.height) * 100}%`;
      marker.style.width = `${(d / canvas.width) * 100}%`;
      marker.style.height = `${(d / canvas.height) * 100}%`;
      nodes.push(marker);
    }
    healOverlay.replaceChildren(...nodes);
    healOverlay.hidden = nodes.length === 0;
  };
  const healPanel = createHealPanel({
    onBeforeActivate: () => { if (measuringBase) endMeasure(); },
    onSpotsChange: () => { renderHealOverlay(); schedule(); },
    onStatus: (text) => { status.textContent = text; },
  });
  healPanel.onActiveChange = () => renderHealOverlay();
  cropWrap.append(healOverlay);

  // UX-4.3: Klikkbart redigeringshistorikk-panel i Negativlab
  const historyList = document.createElement('div');
  historyList.className = 'kr-neg-history-list';
  historyList.setAttribute('aria-label', 'Redigeringshistorikk');
  let renderNegHistory: () => void = () => {};

  dialog.append(heading, info, input, baseText, controls, rgbGroup, geomControls, cropBar, cropWrap, status, actions);
  installNegativeLabLayout(dialog, {
    presets: presetBox,
    controls, rgb: rgbGroup, geometry: geomControls, crop: cropBar, heal: healPanel.root, history: historyList,
    actions, image: cropWrap,
    advanced: [autoBaseV6Button, diagnoseBaseButton, averageButton, negativeResetButton, reset, balanceDiagnostic],
  });
  document.body.append(dialog);
  installNegativeRoll(dialog, raw?.fileId, flushNegativeSidecarBeforeNavigate);
  // KR-NEG-VIEW-AVG-V1: View state is not stored in sidecars.
  // KR-ALL-NEGATIVE-VIEW-V1: Persistent default viewing mode across all negatives.
// Does not delete or rewrite any existing sidecars or image adjustments.
const defaultNegativeKey = 'kornrom.negative.defaultOriginalView.v1';
let showOriginalNegative = localStorage.getItem(defaultNegativeKey) === '1';
negativeViewButton.textContent = showOriginalNegative ? 'Vis positiv' : 'Vis originalnegativ';
  let source: ImageData | null = null;
  let rawLinear: LinearRgb | null = null; // NEGATIVLAB7B-LINEAR: uklippet lineær RAW-kopi
  let linearInfo = '';
  let base: RGB = [255, 255, 255];
  // SMARTANALYSE-TEST-1: Explicit, non-destructive geometry suggestion.
 // Never guesses film base and never runs during library scanning.
 const smartAnalyse = geoButton('Smart analyse (test)', () => {
   if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
   const frame = analyzeFilmFrame(source);
   if (!frame || frame.confidence < 0.65) {
     status.textContent = 'Usikker filmramme. Ingen automatisk endring.';
     return;
   }
   const proposedAngle = Math.round(frame.angle * (geometry.mirrorX !== geometry.mirrorY ? -1 : 1) * 10) / 10;
   if (!Number.isFinite(proposedAngle) || Math.abs(proposedAngle) > 8) {
     status.textContent = 'Ugyldig vinkel. Ingen endring.';
     return;
   }
   // Measure crop in the same transformed coordinate system as export.
   const srcCanvas = document.createElement('canvas');
   srcCanvas.width = source.width; srcCanvas.height = source.height;
   const srcCtx = srcCanvas.getContext('2d');
   const geoCanvas = document.createElement('canvas');
   const geoCtx = geoCanvas.getContext('2d', { willReadFrequently: true });
   if (!srcCtx || !geoCtx) { status.textContent = 'Canvas utilgjengelig.'; return; }
   srcCtx.putImageData(source, 0, 0);
   const proposedGeometry = { ...geometry, straighten: proposedAngle };
   drawGeometry(geoCtx, srcCanvas, proposedGeometry);
   const cropFrame = analyzeFilmFrame(geoCtx.getImageData(0, 0, geoCanvas.width, geoCanvas.height));
   if (!cropFrame || cropFrame.confidence < 0.65) {
     status.textContent = 'Oppretting beregnet, men beskjæring usikker. Ingen endring.';
     return;
   }
   const proposedCrop = {
     x: cropFrame.x / geoCanvas.width, y: cropFrame.y / geoCanvas.height,
     w: cropFrame.w / geoCanvas.width, h: cropFrame.h / geoCanvas.height,
   };
   if (proposedCrop.x < 0 || proposedCrop.y < 0 || proposedCrop.w < 0.55 ||
       proposedCrop.h < 0.55 || proposedCrop.x + proposedCrop.w > 1 ||
       proposedCrop.y + proposedCrop.h > 1) {
     status.textContent = 'Utrygt utsnitt. Ingen endring.';
     return;
   }
   // SMARTANALYSE-BASE-3: Test top/bottom unexposed film border in ORIGINAL pixels.
   // Use the identical 9x9 median sampler as manual "Mål filmbase".
   const img = source;
   const candidates: RGB[] = [];
   const width = img.width, height = img.height;
   const radius = 4;
   const tryPatch = (cx: number, cy: number) => {
     const x = Math.round(cx), y = Math.round(cy);
     if (x < radius + 1 || y < radius + 1 || x >= width - radius - 1 || y >= height - radius - 1) return;
     const vals: number[][] = [[], [], []];
     for (let yy = y - radius; yy <= y + radius; yy++) {
       for (let xx = x - radius; xx <= x + radius; xx++) {
         const i = (yy * width + xx) * 4;
         if (img.data[i + 3] < 128) return;
         for (let c = 0; c < 3; c++) vals[c].push(img.data[i + c]);
       }
     }
     const spread = Math.max(...vals.map(v => {
       const sorted = [...v].sort((a,b) => a-b);
       return sorted[72] - sorted[8];
     }));
     if (spread > 10) return;
     const rgb = sampleBase(img.data, width, height, x, y);
     if (Math.min(...rgb) <= 8 || Math.max(...rgb) >= 252) return;
     candidates.push(rgb);
   };
   // Sample strips just outside the detected frame, away from corners.
   for (const t of [0.25, 0.375, 0.5, 0.625, 0.75]) {
     for (const d of [0.115, 0.135, 0.155, 0.175]) { // KR-SMARTBASE-V5
       tryPatch(frame.x + frame.w * t, frame.y - height * d);
       tryPatch(frame.x + frame.w * t, frame.y + frame.h + height * d);
     }
   }
   let proposedBase: RGB | null = null;
   if (candidates.length >= 5) {
     const med = (v: number[]) => {
       const a = [...v].sort((x,y) => x-y);
       return a[Math.floor(a.length / 2)];
     };
     const center = [0,1,2].map(c => med(candidates.map(v => v[c]))) as RGB;
     const accepted = candidates.filter(v => Math.max(...v.map((n,c) => Math.abs(n - center[c]))) <= 10);
     if (accepted.length >= 5 && accepted.length >= Math.ceil(candidates.length * 0.6)) {
       proposedBase = [0,1,2].map(c => med(accepted.map(v => v[c]))) as RGB;
     }
   }
   const message = proposedBase
     ? `Bruke oppretting, beskjæring og målt filmbase RGB ${proposedBase.join(' / ')}? Sammenlign med manuell måling.`
     : 'Bruke oppretting og beskjæring? Ingen sikker filmbase funnet; filmbasen beholdes uendret.';
   void (async () => {
     if (!(await ask(message, { title: 'Smart analyse', kind: 'info' }))) return;
     if (proposedBase) {
       base = [...proposedBase] as RGB;
       baseText.textContent = `Filmbase RGB: ${base.join(' / ')} (automatisk)`;
     }
     geometry.straighten = proposedAngle;
     straighten.value = String(proposedAngle);
     straightenOut.textContent = `${proposedAngle.toFixed(1)}°`;
     visualRect = proposedCrop;
     cropMode = 'visual';
     status.textContent = `Smart analyse: ${proposedAngle.toFixed(1)}° og utsnitt foreslått. Kontroller resultatet.`;
     schedule();
   })();
 });
 smartAnalyse.title = 'Test: finner filmramme, retter opp og beskjærer. Endrer ikke filmbase.';
  // KORNROM-AUTO-OPEN-V1: Conservative film-base measurement before first positive render.
  // Uses the same 9x9 sampleBase() as manual measurement. No guessing from scene colors.
  const measureInitialBase = (img: ImageData): RGB | null => {
    const frame = analyzeFilmFrame(img);
    if (!frame || frame.confidence < 0.65) return null;
    const candidates: RGB[] = [];
    const radius = 4;
    const w = img.width, h = img.height;
    const tryPatch = (cx: number, cy: number): void => {
      const x = Math.round(cx), y = Math.round(cy);
      if (x < radius + 1 || y < radius + 1 || x >= w - radius - 1 || y >= h - radius - 1) return;
      const vals: number[][] = [[], [], []];
      for (let yy = y - radius; yy <= y + radius; yy++) {
        for (let xx = x - radius; xx <= x + radius; xx++) {
          const i = (yy * w + xx) * 4;
          if (img.data[i + 3] < 128) return;
          for (let c = 0; c < 3; c++) vals[c].push(img.data[i + c]);
        }
      }
      const spread = Math.max(...vals.map(v => {
        const sorted = [...v].sort((a,b) => a-b);
        return sorted[72] - sorted[8];
      }));
      if (spread > 10) return;
      const rgb = sampleBase(img.data, w, h, x, y);
      if (Math.min(...rgb) <= 8 || Math.max(...rgb) >= 252) return;
      candidates.push(rgb);
    };
    for (const t of [0.25, 0.375, 0.5, 0.625, 0.75]) {
      for (const d of [0.115, 0.135, 0.155, 0.175]) { // KR-SMARTBASE-V5
        tryPatch(frame.x + frame.w * t, frame.y - h * d);
        tryPatch(frame.x + frame.w * t, frame.y + frame.h + h * d);
      }
    }
    if (candidates.length < 5) return null;
    const med = (v: number[]): number => {
      const a = [...v].sort((x,y) => x-y);
      return a[Math.floor(a.length / 2)];
    };
    const center = [0,1,2].map(c => med(candidates.map(v => v[c]))) as RGB;
    const accepted = candidates.filter(v => Math.max(...v.map((n,c) => Math.abs(n - center[c]))) <= 10);
    if (accepted.length < 5 || accepted.length < Math.ceil(candidates.length * 0.6)) return null;
    return [0,1,2].map(c => med(accepted.map(v => v[c]))) as RGB;
  };
 const snapshot = (): NegativeSettings => ({
    filmBase: [...base] as RGB,
    exposure: Number(exposure.value), gamma: Number(gamma.value),
    autoBalance: Number(balanceStrength.value),
    rgbMidtones: [...rgbShifts] as RGBShift,
    quarterTurns: geometry.quarterTurns, mirrorX: geometry.mirrorX,
    mirrorY: geometry.mirrorY, straighten: geometry.straighten,
    crop: (cropMode === 'visual' || (measuringBase && modeBeforeMeasure === 'visual')) && visualRect ? { ...visualRect } : null, // 8H
    colorMode: (colorMode.value as NegativeSettings['colorMode']) ?? 'classic',
    densityStrength: Number(densityStrength.value),
    densityHighlights: Number(densityHighlights.value),
    densityColor: Number(densityColor.value),
    rawRoiCheck: rawRoiCheck.checked,
    rawToneCheck: rawToneCheck.checked,
    rawToneStrength: Number(rawToneStrength.value),
    rawChannelBalance: Number(rawChannelBalance.value),
    useMotifBox: useMotifBox.checked,
    excludeTopBox: excludeTopBox.checked,
    rollCheck: rollCheck.checked,
    ...(healPanel.getSpots().length > 0 ? { healSpots: healPanel.getSpots() } : {}),
  });
  // KR-ROLL-BASE-V1: Separate from copying all negative settings.
  const copyBaseOnly = document.createElement('button');
  copyBaseOnly.type = 'button'; copyBaseOnly.textContent = 'Kopier filmbase for filmrull';
  copyBaseOnly.addEventListener('click', () => {
    if (!source || base.every(v => v === 255)) { status.textContent = 'Mål filmbasen manuelt først.'; return; }
    copyRollFilmBase([...base] as RGB);
    status.textContent = `Filmbase RGB ${base.join(' / ')} kopiert. Velg RAW-bilder i biblioteket.`;
  });
  actions.append(copyBaseOnly);
  copyAll.addEventListener('click', () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    copyNegativeSettings(snapshot());
    quickPasteBtn.disabled = false;
    status.textContent = 'Negativinnstillinger kopiert. Velg bilder i biblioteket og trykk «Lim inn negativ». ';
  });
  const applySettings = (v: NegativeSettings): void => {
    base = [...v.filmBase] as RGB;
    baseText.textContent = `Filmbase RGB: ${base.join(' / ')}`;
    exposure.value = String(v.exposure); gamma.value = String(v.gamma);
    balanceStrength.value = String(v.autoBalance);
    if (v.colorMode !== undefined) {
      colorMode.value = v.colorMode;
      updateDensityControls();
    }
    if (v.densityStrength !== undefined) densityStrength.value = String(v.densityStrength);
    if (v.densityHighlights !== undefined) densityHighlights.value = String(v.densityHighlights);
    if (v.densityColor !== undefined) densityColor.value = String(v.densityColor);
    if (v.rawRoiCheck !== undefined) rawRoiCheck.checked = v.rawRoiCheck;
    if (v.rawToneCheck !== undefined) rawToneCheck.checked = v.rawToneCheck;
    if (v.rawToneStrength !== undefined) rawToneStrength.value = String(v.rawToneStrength);
    if (v.rawChannelBalance !== undefined) rawChannelBalance.value = String(v.rawChannelBalance);
    if (v.useMotifBox !== undefined) useMotifBox.checked = v.useMotifBox;
    if (v.excludeTopBox !== undefined) excludeTopBox.checked = v.excludeTopBox;
    if (v.rollCheck !== undefined) rollCheck.checked = v.rollCheck;
    healPanel.setSpots(v.healSpots);
    controls.querySelectorAll<HTMLInputElement>('input[type=range]').forEach(input => {
      const output = input.parentElement?.querySelector('output');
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
  let applyingHistory = false;
  const negHistory = new EditHistory<NegativeSettings>(
    () => snapshot(),
    (s) => sanitizeNegativeSettings(JSON.parse(JSON.stringify(s))),
    350,
    50,
  );
  renderNegHistory = () => {
    renderNegativeHistoryList(
      historyList,
      negHistory,
      (target) => {
        applyingHistory = true;
        try { applySettings(target); } finally { applyingHistory = false; }
      },
      (text) => { status.textContent = text; },
    );
  };
  negHistory.onChange = renderNegHistory;
  let imageTransform = new DOMMatrix();
  let activeCrop: CropRect | null = null;
  const scratch = document.createElement('canvas');
  const render = () => {
    if (showOriginalNegative && source) {
      // KR-NEG-GEOMETRY-FIX-1: Apply the same geometry and crop in negative view.
      const negSource = document.createElement('canvas');
      negSource.width = source.width; negSource.height = source.height;
      const srcCtx = negSource.getContext('2d');
      const negCtx = canvas.getContext('2d');
      if (!srcCtx || !negCtx) return;
      srcCtx.putImageData(source, 0, 0);
      imageTransform = drawGeometry(negCtx, negSource, geometry);
      const fullW = canvas.width, fullH = canvas.height;
      activeCrop = null;
      if (cropMode === 'auto') {
        const found = detectFrame(negCtx.getImageData(0, 0, fullW, fullH));
        if (found) {
          visualRect = { x: found.x / fullW, y: found.y / fullH,
            w: found.w / fullW, h: found.h / fullH };
          cropMode = 'visual';
        } else cropInfo.textContent = 'Ingen sikker filmramme funnet.';
      }
      if (cropMode === 'manual') activeCrop = insetRect(fullW, fullH, Number(inset.value) / 100);
      else if (cropMode === 'visual' && visualRect) {
        const x = Math.max(0, Math.min(fullW - 1, Math.floor(visualRect.x * fullW)));
        const y = Math.max(0, Math.min(fullH - 1, Math.floor(visualRect.y * fullH)));
        activeCrop = { x, y,
          w: Math.max(1, Math.min(fullW - x, Math.round(visualRect.w * fullW))),
          h: Math.max(1, Math.min(fullH - y, Math.round(visualRect.h * fullH))) };
      }
      if (activeCrop) {
        const full = document.createElement('canvas');
        full.width = fullW; full.height = fullH;
        const fullCtx = full.getContext('2d');
        if (!fullCtx) return;
        fullCtx.drawImage(canvas, 0, 0);
        const cut = cropCanvas(full, activeCrop);
        canvas.width = cut.width; canvas.height = cut.height;
        negCtx.drawImage(cut, 0, 0);
        cropInfo.textContent = `Utsnitt ${cut.width} × ${cut.height}`;
      } else if (cropMode === 'none') cropInfo.textContent = 'Beskjæring av';
      showSelection();
      status.textContent = 'Viser negativ med oppretting og beskjæring.';
      return;
    }
    if (!source) return;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    try {
      // NEGATIVLAB6C-CONTROLS: blend two conversions before existing color balance.
// NEGATIVLAB7B-LINEAR
let linearResult: { image: ImageData; info: string } | null = null;
const isBwMode = colorMode.value === 'bw';
const isSlideMode = colorMode.value === 'slide';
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
} else linearInfo = isBwMode ? ' · Svart-hvitt luminansmodus (ingen fargestikk)' : isSlideMode ? ' · Dias / Positiv-modus (ingen invertering)' : '';
const classicConverted = isBwMode
  ? convertBwNegative(source, rawLinear, Number(exposure.value), Number(gamma.value))
  : isSlideMode
    ? convertSlidePositive(source, rawLinear, Number(exposure.value), Number(gamma.value))
    : linearResult
      ? linearResult.image
      : convertNegative(source, base, Number(exposure.value), Number(gamma.value));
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
const usedBalance = (isBwMode || (isSlideMode && Number(balanceStrength.value) === 0) || (rollCheck.checked && colorMode.value === 'rawlinear')) ? 0 : Number(balanceStrength.value) / 100;
const autoBalanced = isBwMode ? converted : balancePositive(converted, usedBalance, excludeTopBox.checked ? 0.12 : 0.03, motifSample);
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
const balanced = isBwMode ? rollInput : adjustRgbMidtones(rollInput, rgbShifts);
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
      const spots = healPanel.getSpots();
      const healed = spots.length > 0 ? applyHealSpots(balanced, spots) : balanced;
      scratchCtx.putImageData(healed, 0, 0);
      imageTransform = drawGeometry(ctx, scratch, geometry);
      // Keep original geometry transform for film-base sampling, and track crop offset.
      // Only duplicate the rendered canvas when a crop actually needs to cut from it.
      const fullW = canvas.width, fullH = canvas.height;
      activeCrop = null;
      if (cropMode === 'auto') {
  // KR-AUTOCROP-ORIGINAL-V3-FIX: Detect frame in original negative, not color-converted positive.
  // Map its corners through the same transform used for the rendered positive.
  const frame = analyzeFilmFrame(source);
  autoCrop = null;
  if (frame && frame.confidence >= 0.6) {
    const corners = [
      [frame.x, frame.y], [frame.x + frame.w, frame.y],
      [frame.x, frame.y + frame.h], [frame.x + frame.w, frame.y + frame.h],
    ].map(([x,y]) => new DOMPoint(x - source!.width / 2, y - source!.height / 2)
      .matrixTransform(imageTransform));
    const xs = corners.map(p => p.x), ys = corners.map(p => p.y);
    const minX = Math.max(0, Math.min(...xs)), maxX = Math.min(fullW, Math.max(...xs));
    const minY = Math.max(0, Math.min(...ys)), maxY = Math.min(fullH, Math.max(...ys));
    // Conservative inset, no assumptions about color after conversion.
    const marginX = (maxX - minX) * 0.015, marginY = (maxY - minY) * 0.015;
    const x = Math.ceil(minX + marginX), y = Math.ceil(minY + marginY);
    const right = Math.floor(maxX - marginX), bottom = Math.floor(maxY - marginY);
    if ([x,y,right,bottom].every(Number.isFinite) && right > x && bottom > y &&
        right - x >= fullW * 0.2 && bottom - y >= fullH * 0.2) {
      autoCrop = { x, y, w: right - x, h: bottom - y };
    }
  }
        if (!autoCrop) {
          cropInfo.textContent = 'Ingen sikker filmramme funnet. Bruk Manuell kant.';
        } else {
            activeCrop = autoCrop;
            visualRect = { x: autoCrop.x / fullW, y: autoCrop.y / fullH,
              w: autoCrop.w / fullW, h: autoCrop.h / fullH };
            cropMode = 'visual'; // NEGATIVLAB8L-V4: editable crop
// KR-ULTRAMAX-AFTER-CROP-FIX-V1: Only re-render when ROI/roll/motif analysis actually depends on visualRect.
if (rawRoiCheck.checked || rollCheck.checked || useMotifBox.checked) {
  window.setTimeout(() => {
    if (cropMode === 'visual' && visualRect && source) schedule();
  }, 0);
}
          }
      } else if (cropMode === 'manual') activeCrop = insetRect(fullW, fullH, Number(inset.value) / 100);
      else if (cropMode === 'visual' && visualRect) {
        const x = Math.floor(visualRect.x * fullW), y = Math.floor(visualRect.y * fullH);
        activeCrop = { x, y, w: Math.max(1, Math.min(fullW - x, Math.round(visualRect.w * fullW))),
          h: Math.max(1, Math.min(fullH - y, Math.round(visualRect.h * fullH))) };
      }
      if (activeCrop) {
        const full = document.createElement('canvas');
        full.width = fullW; full.height = fullH;
        const fullCtx = full.getContext('2d');
        if (!fullCtx) throw new Error('Canvas er ikke tilgjengelig');
        fullCtx.drawImage(canvas, 0, 0);
        const cropped = cropCanvas(full, activeCrop);
        canvas.width = cropped.width; canvas.height = cropped.height;
        ctx.drawImage(cropped, 0, 0);
        cropInfo.textContent = `Utsnitt ${canvas.width} × ${canvas.height}`;
      } else if (cropMode === 'none') cropInfo.textContent = 'Beskjæring av';
      showSelection();
      status.textContent = `Konvertert ${source.width} × ${source.height} piksler`;
balanceDiagnostic.textContent = diagnosticText + linearInfo;
renderHealOverlay();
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
    window.clearTimeout(job); job = window.setTimeout(render, 35);
    if (source && !applyingStored && !applyingHistory) {
      negHistory.touched();
    }
    if (raw && sidecarEnabled && !applyingStored) {
      window.clearTimeout(sidecarTimer);
      sidecarStatus.textContent = 'Innstillinger: venter på lagring…';
      sidecarTimer = window.setTimeout(() => { void writeSidecar().catch(() => {}); }, 900);
    }
  }
  // RAW uses LUMORA's LibRaw decoder; show embedded camera JPEG immediately while decoding full linear RAW.
  if (raw) {
    input.hidden = true;
    status.textContent = `Åpner ${raw.fileName} …`;
    let quickDone = false;
    const t0 = performance.now();
    api.loadQuickPreview(raw.fileId)
      .then(async (buf) => {
        if (!dialog.open || source) return;
        const quick = parseQuick(buf);
        if (!quick) return;
        const bmp = await createImageBitmap(quick.blob);
        try {
          if (!dialog.open || source) return;
          const qCtx = canvas.getContext('2d');
          if (!qCtx) return;
          const rotated = quick.flip === 5 || quick.flip === 6;
          canvas.width = rotated ? bmp.height : bmp.width;
          canvas.height = rotated ? bmp.width : bmp.height;
          qCtx.save();
          if (quick.flip === 3) {
            qCtx.translate(canvas.width, canvas.height);
            qCtx.rotate(Math.PI);
          } else if (quick.flip === 5) {
            qCtx.translate(0, canvas.height);
            qCtx.rotate(-Math.PI / 2);
          } else if (quick.flip === 6) {
            qCtx.translate(canvas.width, 0);
            qCtx.rotate(Math.PI / 2);
          }
          qCtx.drawImage(bmp, 0, 0);
          qCtx.restore();
          quickDone = true;
          const quickMs = Math.round(performance.now() - t0);
          status.textContent = `Viser kamerabilde (${quickMs} ms) – dekoder ${raw.fileName} …`;
        } finally {
          bmp.close();
        }
      })
      .catch(() => { /* bare plassholder – full RAW kommer uansett */ });

    void (async () => {
      try {
        // 2400 px lets LibRaw use half-size decoding for 16 MP Fujifilm RAF (4934 -> 2467), Canon 60D (5184 -> 2592), 5D II (5634 -> 2817), and 24+ MP RAWs (~20x faster on RAF).
        const decoded = parsePreview(await api.loadPreview(raw.fileId, 2400));
        if (!dialog.open) return;
        const width = decoded.width, height = decoded.height;
        if (width < 1 || height < 1 || width * height > 12000000) throw new Error('Ugyldig bildestørrelse');
        // Single pass: decode each half-float once into both linear Float32 RGB and 8-bit sRGB (via LUT).
        const pixels = decoded.data;
        const n = width * height;
        const lin = new Float32Array(n * 3);
        const bytes = new Uint8ClampedArray(n * 4);
        const SRGB_N = 4096;
        const srgbLut = new Uint8Array(SRGB_N);
        for (let k = 0; k < SRGB_N; k++) {
          const linear = k / (SRGB_N - 1);
          const srgb = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
          srgbLut[k] = Math.round(srgb * 255);
        }
        for (let i = 0; i < n; i++) {
          const si = i * 4, li = i * 3;
          for (let c = 0; c < 3; c++) {
            const v = float16ToNumber(pixels[si + c]);
            if (Number.isFinite(v) && v > 0) {
              lin[li + c] = v;
              bytes[si + c] = srgbLut[v >= 1 ? SRGB_N - 1 : (v * (SRGB_N - 1) + 0.5) | 0];
            } else {
              lin[li + c] = 0;
              bytes[si + c] = 0;
            }
          }
          bytes[si + 3] = 255;
        }
        rawLinear = { width, height, data: lin };
        canvas.width = width; canvas.height = height;
        source = new ImageData(bytes, width, height);
        base = [255, 255, 255];
        baseText.textContent = 'Filmbase: nøytral. Klikk på ubelyst filmkant.';
        exportButton.disabled = false; saveCopy.disabled = false; openInEditorBtn.disabled = false;
          applyingStored = true;
          try {
            const sidecar = await invoke<string | null>('load_negative_sidecar', { fileId: raw.fileId });
            const stored = sidecar
              ? sanitizeNegativeSettings((JSON.parse(sidecar) as { settings: unknown }).settings)
              : getNegativeSettings(raw.fileId);
            if (stored) applySettings(stored);
            else if (source) {
              let effectiveInitialMode = opts?.initialMode;
              if (!effectiveInitialMode) {
                try {
                  const cfg = await getAppConfig();
                  if (cfg.defaultNegativeMode === 'bw' || cfg.defaultNegativeMode === 'slide') {
                    effectiveInitialMode = cfg.defaultNegativeMode;
                  }
                } catch { /* fallback til standard */ }
              }
              if (effectiveInitialMode) {
                colorMode.value = effectiveInitialMode;
                updateDensityControls();
              }
              const autoBase = measureInitialBase(source);
              if (autoBase && effectiveInitialMode !== 'slide') {
                base = autoBase;
                baseText.textContent = `Filmbase RGB: ${base.join(' / ')} (automatisk ved åpning)`;
                status.textContent = effectiveInitialMode === 'bw'
                  ? (opts?.initialMode === 'bw' ? 'Svart-hvitt-modus arvet fra filmrull. Kontroller eksponering og kontrast.' : 'Svart-hvitt-modus (fra Innstillinger). Kontroller eksponering og kontrast.')
                  : 'Automatisk filmbase foreslått. Kontroller mot manuell måling.';
              } else if (effectiveInitialMode === 'slide') {
                baseText.textContent = 'Filmbase: ikke brukt i Dias / Positiv-modus';
                status.textContent = opts?.initialMode === 'slide' ? 'Dias / Positiv-modus arvet fra filmrull.' : 'Dias / Positiv-modus (fra Innstillinger).';
              } else {
                baseText.textContent = 'Filmbase: nøytral (ingen sikker automatisk måling).';
              }
            }
              // NEGATIVLAB8G-RESET: stored EV/gamma must not override a remembered UltraMax preset (men ikke overstyr arvet S/H eller Dias fra filmrull).
              try {
                if (!opts?.initialMode && colorMode.value !== 'bw' && colorMode.value !== 'slide' && localStorage.getItem('kornrom.negative.ultramaxPreset') === '1') applyUltramaxPreset();
              } catch { /* ignore */ }
            sidecarStatus.textContent = sidecar ? 'Innstillinger: lastet' : 'Innstillinger: klar (lokale innstillinger beholdt)';
            sidecarEnabled = true;
          } catch (err) {
            sidecarStatus.textContent = `Innstillinger: lesefeil (${String(err)}). Redigering kan fortsette.`;
            const local = getNegativeSettings(raw.fileId);
            if (local) applySettings(local);
            sidecarEnabled = false; // do not overwrite a damaged sidecar
          } finally { applyingStored = false; }
          if (!dialog.open) return;
          negHistory.reset(snapshot());
          render();
          if (quickDone) {
            const totalMs = Math.round(performance.now() - t0);
            status.textContent = `${status.textContent} (${totalMs} ms)`;
          }
      } catch (err) { status.textContent = `Kunne ikke dekode RAW: ${String(err)}`; }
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
      exportButton.disabled = false; negHistory.reset(snapshot()); render();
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
  if (showOriginalNegative && source && measuringBase) {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const x = Math.max(0, Math.min(source.width - 1, Math.floor((ev.clientX - r.left) * source.width / r.width)));
    const y = Math.max(0, Math.min(source.height - 1, Math.floor((ev.clientY - r.top) * source.height / r.height)));
    base = sampleBase(source.data, source.width, source.height, x, y);
    baseText.textContent = `Filmbase RGB: ${base.join(' / ')} (manuell)`;
    endMeasure();
    render();
    return;
  }
    if (!source || cropEditing) return;
    const rect = canvas.getBoundingClientRect();
    const px = (ev.clientX - rect.left) * canvas.width / rect.width;
    const py = (ev.clientY - rect.top) * canvas.height / rect.height;
    const original = new DOMPoint(px + (activeCrop?.x ?? 0), py + (activeCrop?.y ?? 0)).matrixTransform(imageTransform.inverse());
    const x = Math.max(0, Math.min(source.width - 1, Math.floor(original.x + source.width / 2)));
    const y = Math.max(0, Math.min(source.height - 1, Math.floor(original.y + source.height / 2)));
    if (healPanel.isActive() && !measuringBase) {
      const count = healPanel.addSpotAt(x / source.width, y / source.height);
      status.textContent = `Flekk fjernet (${count} totalt).`;
      return;
    }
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
  resetAdjustments.addEventListener('click', async () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    if (!(await ask('Nullstille eksponering, gamma og fargejusteringer, men beholde filmbase, oppretting og beskjæring?', { title: 'Nullstill justeringer', kind: 'warning' }))) return;
    beforeReset = snapshot();
    beforeExcludeTop = excludeTopBox.checked;
    beforeUi = uiState();
    applySettings({ ...beforeReset, exposure: 0, gamma: 1, autoBalance: 35, rgbMidtones: [0, 0, 0] });
    undoReset.disabled = false;
    status.textContent = 'Justeringer nullstilt. Filmbase og geometri beholdt.';
  });
  autoBaseV6Button.addEventListener('click', async () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    const img = source;
    const frame = analyzeFilmFrame(img);
    if (!frame || frame.confidence < 0.6) {
      status.textContent = 'V6: Usikker filmramme. Ingen filmbase endret.';
      return;
    }
    type Patch = { rgb: RGB; spread: number };
    const upper: Patch[] = [], lower: Patch[] = [];
    const w = img.width, h = img.height;
    for (const t of [0.25, 0.375, 0.5, 0.625, 0.75]) {
      for (const d of [0.115, 0.135, 0.155, 0.175]) {
        for (const side of [0, 1]) {
          const x = Math.round(frame.x + frame.w * t);
          const y = Math.round(side === 0 ? frame.y - h * d : frame.y + frame.h + h * d);
          if (x < 5 || y < 5 || x >= w - 5 || y >= h - 5) continue;
          const values: number[][] = [[], [], []];
          for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
            const i = ((y + dy) * w + x + dx) * 4;
            if (img.data[i + 3] < 128) continue;
            for (let c = 0; c < 3; c++) values[c].push(img.data[i + c]);
          }
          if (values.some(v => v.length < 60)) continue;
          const spread = Math.max(...values.map(v => {
            const a = [...v].sort((a,b) => a-b);
            return a[Math.floor(a.length * 0.9)] - a[Math.floor(a.length * 0.1)];
          }));
          if (spread > 8) continue;
          const rgb = sampleBase(img.data, w, h, x, y);
          // Exclude black holder, pale reflections and clearly non-orange samples.
          if (rgb[0] < 55 || rgb[0] > 235 || rgb[1] < 30 || rgb[2] < 20 ||
              rgb[0] < rgb[1] + 15 || rgb[1] < rgb[2] + 3) continue;
          (side === 0 ? upper : lower).push({ rgb, spread });
        }
      }
    }
    const median = (v: number[]): number => {
      const a = [...v].sort((a,b) => a-b);
      return a[Math.floor(a.length / 2)];
    };
    const summarize = (arr: Patch[]): RGB | null => {
      if (arr.length < 4) return null;
      const center = [0,1,2].map(c => median(arr.map(p => p.rgb[c]))) as RGB;
      const consistent = arr.filter(p => p.rgb.every((v,c) => Math.abs(v - center[c]) <= 9));
      if (consistent.length < 4 || consistent.length < Math.ceil(arr.length * 0.6)) return null;
      return [0,1,2].map(c => median(consistent.map(p => p.rgb[c]))) as RGB;
    };
    const top = summarize(upper), bottom = summarize(lower);
    if (!top || !bottom || top.some((v,c) => Math.abs(v - bottom[c]) > 9)) {
      status.textContent = `V6: Ingen sikker felles filmbase (øvre ${upper.length}, nedre ${lower.length} prøver). Bruk manuell måling.`;
      return;
    }
    const proposed = [0,1,2].map(c => Math.round((top[c] + bottom[c]) / 2)) as RGB;
    if (!(await ask(`V6 foreslår filmbase RGB ${proposed.join(' / ')}. Øvre: ${top.join(' / ')}, nedre: ${bottom.join(' / ')}. Bruke målingen og vise positiv?`, { title: 'Auto filmbase V6', kind: 'info' }))) return;
    base = proposed;
    baseText.textContent = `Filmbase RGB: ${base.join(' / ')} (Auto V6)`;
    showOriginalNegative = false;
    negativeViewButton.textContent = 'Vis originalnegativ';
    schedule();
  });
  diagnoseBaseButton.addEventListener('click', () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    const img = source;
    const frame = analyzeFilmFrame(img);
    if (!frame) { status.textContent = 'Ingen sikker filmramme funnet. Bruk manuell filmbasemåling.'; return; }
    const points: { x: number; y: number; rgb: RGB; spread: number }[] = [];
    for (const t of [0.25, 0.375, 0.5, 0.625, 0.75]) {
      for (const d of [0.115, 0.135, 0.155, 0.175]) { // KR-SMARTBASE-V5
        for (const yy of [frame.y - img.height * d, frame.y + frame.h + img.height * d]) {
          const x = Math.round(frame.x + frame.w * t), y = Math.round(yy);
          if (x < 5 || y < 5 || x >= img.width - 5 || y >= img.height - 5) continue;
          const rgb = sampleBase(img.data, img.width, img.height, x, y);
          const lum: number[] = [];
          for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
            const i = ((y + dy) * img.width + x + dx) * 4;
            lum.push((img.data[i] + img.data[i+1] + img.data[i+2]) / 3);
          }
          lum.sort((a,b) => a-b);
          points.push({ x, y, rgb, spread: Math.round(lum[72] - lum[8]) });
        }
      }
    }
    const modal = document.createElement('dialog');
    modal.style.cssText = 'max-width:min(95vw,960px);max-height:90vh;overflow:auto;background:#222;color:#fff;border:1px solid #777;padding:16px';
    const title = document.createElement('h3'); title.textContent = 'Diagnose filmbase V5';
    const explanation = document.createElement('p');
    explanation.textContent = `Ramme: ${frame.confidence.toFixed(2)} sikkerhet. Punktene ligger nå lenger ut, mot de avlange filmåpningene. Klikk på et punkt for RGB. Velg Bruk punkt for å bruke samme måling som Mål filmbase.`;
    const preview = document.createElement('canvas');
    const scale = Math.min(1, 850 / Math.max(img.width, img.height));
    preview.width = Math.max(1, Math.round(img.width * scale));
    preview.height = Math.max(1, Math.round(img.height * scale));
    preview.style.cssText = 'display:block;max-width:100%;height:auto;cursor:crosshair';
    const rawCanvas = document.createElement('canvas'); rawCanvas.width = img.width; rawCanvas.height = img.height;
    const rawCtx = rawCanvas.getContext('2d'); const pctx = preview.getContext('2d');
    if (!rawCtx || !pctx) return;
    rawCtx.putImageData(img, 0, 0);
    pctx.drawImage(rawCanvas, 0, 0, preview.width, preview.height);
    pctx.strokeStyle = '#00ffff'; pctx.lineWidth = 1;
    pctx.strokeRect(frame.x * scale, frame.y * scale, frame.w * scale, frame.h * scale);
    for (const p of points) {
      pctx.beginPath(); pctx.arc(p.x * scale, p.y * scale, 3, 0, Math.PI * 2);
      pctx.fillStyle = p.spread <= 10 ? '#00baff' : '#ffb000'; pctx.fill();
    }
    const info = document.createElement('p'); info.setAttribute('aria-live','polite');
    info.textContent = `${points.length} punkter. Turkis: jevnt område. Gult: ujevnt område.`;
    let chosen: RGB | null = null;
    preview.addEventListener('click', ev => {
      const r = preview.getBoundingClientRect();
      const x = (ev.clientX-r.left) * img.width / r.width;
      const y = (ev.clientY-r.top) * img.height / r.height;
      const nearest = points.reduce<typeof points[number] | null>((best,p) =>
        !best || (p.x-x)**2+(p.y-y)**2 < (best.x-x)**2+(best.y-y)**2 ? p : best, null);
      if (!nearest) return;
      chosen = nearest.rgb;
      info.textContent = `Punkt (${nearest.x}, ${nearest.y}): RGB ${chosen.join(' / ')}, variasjon ${nearest.spread}. Manuell referanse for testbildet: 144 / 87 / 71.`;
    });
    const use = document.createElement('button'); use.type = 'button'; use.textContent = 'Bruk valgt punkt';
    use.addEventListener('click', () => {
      if (!chosen) { info.textContent = 'Velg først et målepunkt i bildet.'; return; }
      base = [...chosen] as RGB;
      baseText.textContent = `Filmbase RGB: ${base.join(' / ')} (V4 valgt punkt)`;
      modal.close(); modal.remove(); schedule();
    });
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Lukk uten endring';
    close.addEventListener('click', () => { modal.close(); modal.remove(); });
    modal.append(title, explanation, preview, info, use, close);
    document.body.append(modal); modal.showModal();
  });
  convertPositiveButton.addEventListener('click', () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    showOriginalNegative = false;
    negativeViewButton.textContent = 'Vis originalnegativ';
    schedule();
  });
  const allNegativeButton = document.createElement('button');
allNegativeButton.type = 'button';
const updateDefaultViewLabel = () => {
  allNegativeButton.textContent = localStorage.getItem(defaultNegativeKey) === '1'
    ? 'Alle bilder: åpne som positiv'
    : 'Alle bilder: åpne som negativ';
};
updateDefaultViewLabel();
allNegativeButton.addEventListener('click', () => {
  const newNegativeDefault = localStorage.getItem(defaultNegativeKey) !== '1';
  localStorage.setItem(defaultNegativeKey, newNegativeDefault ? '1' : '0');
  showOriginalNegative = newNegativeDefault;
  negativeViewButton.textContent = showOriginalNegative ? 'Vis positiv' : 'Vis originalnegativ';
  updateDefaultViewLabel();
  render();
});
actions.append(allNegativeButton);
negativeViewButton.addEventListener('click', () => {
    if (!source) return;
    showOriginalNegative = !showOriginalNegative;
    negativeViewButton.textContent = showOriginalNegative ? 'Vis positiv' : 'Vis originalnegativ';
    render();
  });
  negativeResetButton.addEventListener('click', async () => {
    if (!source) return;
    if (!(await ask('Nullstill alle justeringer og vis originalnegativ? Du kan angre nullstillingen.', { title: 'Nullstill til negativ', kind: 'warning' }))) return;
    beforeReset = snapshot();
    beforeExcludeTop = excludeTopBox.checked;
    beforeUi = uiState();
    applySettings({ filmBase: [255,255,255], exposure: 0, gamma: 1, autoBalance: 35,
      rgbMidtones: [0,0,0], quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0, crop: null });
    excludeTopBox.checked = false;
    restoreUi(DEFAULT_UI);
    undoReset.disabled = false;
    showOriginalNegative = true;
    negativeViewButton.textContent = 'Vis positiv';
    baseText.textContent = 'Filmbase: nøytral';
    window.clearTimeout(job);
    render();
  });
  averageButton.addEventListener('click', async () => {
    if (!source) return;
    // This is an experimental whole-frame average, NOT a film-base measurement.
    const sums = [0,0,0]; let count = 0;
    const step = Math.max(1, Math.floor(Math.sqrt(source.width * source.height / 60000)));
    for (let y = 0; y < source.height; y += step) for (let x = 0; x < source.width; x += step) {
      const i = (y * source.width + x) * 4;
      if (source.data[i + 3] < 128) continue;
      for (let c = 0; c < 3; c++) sums[c] += source.data[i + c];
      count++;
    }
    if (!count) { status.textContent = 'Ingen piksler å måle.'; return; }
    const avg = sums.map(v => Math.round(v / count)) as RGB;
    if (!(await ask(`Gjennomsnitt RGB ${avg.join(' / ')}. Dette er ikke filmbase. Bruke som eksperimentell referanse?`, { title: 'Gjennomsnittsmåling', kind: 'warning' }))) return;
    base = avg.map(v => Math.max(8, v)) as RGB;
    baseText.textContent = `RGB gjennomsnitt: ${base.join(' / ')} (test, ikke filmbase)`;
    showOriginalNegative = false;
    negativeViewButton.textContent = 'Vis originalnegativ';
    schedule();
  });
  resetAll.addEventListener('click', async () => {
    if (!source) { status.textContent = 'Åpne et negativ først.'; return; }
    if (!(await ask('Nullstille alle justeringer for dette negativet? Du kan angre i denne økten.', { title: 'Nullstill alle justeringer', kind: 'warning' }))) return;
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
  const canvasToPngBlob = (c: HTMLCanvasElement): Promise<Blob> =>
    new Promise<Blob>((resolve, reject) =>
      c.toBlob(b => b ? resolve(b) : reject(new Error('PNG-koding feilet')), 'image/png'));

  // UX-4.6: Full-oppløsnings eksport/kopi for RAW-negativer (forhåndsvisning forblir rask på 2400 px).
  const renderFullResPngBlob = async (): Promise<{ blob: Blob; width: number; height: number; fullRes: boolean }> => {
    if (!source || raw?.fileId == null) {
      return { blob: await canvasToPngBlob(canvas), width: canvas.width, height: canvas.height, fullRes: false };
    }
    try {
      const decoded = parsePreview(await api.loadExportSource(raw.fileId, 8192));
      const width = decoded.width, height = decoded.height;
      if (width < 1 || height < 1 || width * height > 60_000_000) {
        throw new Error('Ugyldig eksportstørrelse');
      }
      if (width <= source.width && height <= source.height) {
        return { blob: await canvasToPngBlob(canvas), width: canvas.width, height: canvas.height, fullRes: true };
      }
      const n = width * height;
      const pixels = decoded.data;
      const fullLinData = new Float32Array(n * 3);
      const fullBytes = new Uint8ClampedArray(n * 4);
      const SRGB_N = 4096;
      const srgbLut = new Uint8Array(SRGB_N);
      for (let k = 0; k < SRGB_N; k++) {
        const linear = k / (SRGB_N - 1);
        const srgb = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
        srgbLut[k] = Math.round(srgb * 255);
      }
      for (let i = 0; i < n; i++) {
        const si = i * 4, li = i * 3;
        for (let c = 0; c < 3; c++) {
          const v = float16ToNumber(pixels[si + c]);
          if (Number.isFinite(v) && v > 0) {
            fullLinData[li + c] = v;
            fullBytes[si + c] = srgbLut[v >= 1 ? SRGB_N - 1 : (v * (SRGB_N - 1) + 0.5) | 0];
          }
        }
        fullBytes[si + 3] = 255;
      }
      const fullSrc = new ImageData(fullBytes, width, height);
      const fullLin: LinearRgb = { width, height, data: fullLinData };
      const isBw = colorMode.value === 'bw';
      const isSlide = colorMode.value === 'slide';
      const ev = Number(exposure.value);
      const gam = Number(gamma.value);
      const linearRes = (!isBw && !isSlide && colorMode.value === 'rawlinear')
        ? convertLinearNegativeToneBalanced(
            Number(rawChannelBalance.value) / 100,
            rawToneCheck.checked ? Number(rawToneStrength.value) / 100 : 0,
            fullLin,
            base,
            ev,
            gam,
          )
        : null;
      const basePos = isBw
        ? convertBwNegative(fullSrc, fullLin, ev, gam)
        : isSlide
          ? convertSlidePositive(fullSrc, fullLin, ev, gam)
          : linearRes
            ? linearRes.image
            : convertNegative(fullSrc, base, ev, gam);
      let conv = basePos;
      if (colorMode.value === 'density') {
        const dens = convertDensityNegative(fullSrc, base, ev, gam, Number(densityHighlights.value) / 100);
        const mix = Number(densityStrength.value) / 100;
        if (mix >= 1) conv = dens;
        else if (mix > 0) {
          const px = new Uint8ClampedArray(basePos.data);
          for (let i = 0; i < px.length; i += 4) {
            for (let c = 0; c < 3; c++) px[i + c] = Math.round(basePos.data[i + c] * (1 - mix) + dens.data[i + c] * mix);
          }
          conv = new ImageData(px, width, height);
        }
      }
      const usedBal = (isBw || (rollCheck.checked && colorMode.value === 'rawlinear')) ? 0 : Number(balanceStrength.value) / 100;
      const autoBal = isBw ? conv : balancePositive(conv, usedBal, excludeTopBox.checked ? 0.12 : 0.03);
      const toned = colorMode.value === 'natural' ? naturalPositive(autoBal) : autoBal;
      const tuned = colorMode.value === 'density' ? tuneDensityColor(toned, Number(densityColor.value) / 100) : toned;
      const bal = isBw ? tuned : adjustRgbMidtones(tuned, rgbShifts);
      const spots = healPanel.getSpots();
      const healed = spots.length > 0 ? applyHealSpots(bal, spots) : bal;

      const srcC = document.createElement('canvas');
      srcC.width = width; srcC.height = height;
      const srcCtx = srcC.getContext('2d');
      if (!srcCtx) throw new Error('Canvas utilgjengelig');
      srcCtx.putImageData(healed, 0, 0);

      const geoC = document.createElement('canvas');
      const geoCtx = geoC.getContext('2d');
      if (!geoCtx) throw new Error('Canvas utilgjengelig');
      drawGeometry(geoCtx, srcC, geometry);

      let outC = geoC;
      const fW = geoC.width, fH = geoC.height;
      let cropRect: CropRect | null = null;
      if (cropMode === 'manual') cropRect = insetRect(fW, fH, Number(inset.value) / 100);
      else if (cropMode === 'visual' && visualRect) {
        const x = Math.floor(visualRect.x * fW), y = Math.floor(visualRect.y * fH);
        cropRect = {
          x,
          y,
          w: Math.max(1, Math.min(fW - x, Math.round(visualRect.w * fW))),
          h: Math.max(1, Math.min(fH - y, Math.round(visualRect.h * fH))),
        };
      }
      if (cropRect) outC = cropCanvas(geoC, cropRect);
      const blob = await canvasToPngBlob(outC);
      return { blob, width: outC.width, height: outC.height, fullRes: true };
    } catch {
      return { blob: await canvasToPngBlob(canvas), width: canvas.width, height: canvas.height, fullRes: false };
    }
  };

exportButton.addEventListener('click', async () => {
  if (!source || exportButton.disabled) return;
  exportButton.disabled = true;
  exportButton.textContent = raw?.fileId != null ? 'Eksporterer full oppl. …' : 'Forbereder PNG …';
  status.textContent = raw?.fileId != null ? 'Dekoder og konverterer i full oppløsning …' : 'Forbereder PNG …';
  try {
    const { blob, width, height, fullRes } = await renderFullResPngBlob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = (raw?.fileName ?? input.files?.[0]?.name ?? 'negativ').replace(/\.[^.]+$/, '') + '-positiv.png';
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
    status.textContent = `PNG eksportert (${width} × ${height}${fullRes ? ', full oppløsning' : ''}).`;
    exportButton.textContent = 'Nedlasting startet ✓';
  } catch (err) {
    status.textContent = `Kunne ikke starte PNG-nedlasting: ${String(err)}`;
    exportButton.textContent = 'Eksport feilet';
  } finally {
    window.setTimeout(() => { exportButton.textContent = 'Eksporter PNG'; exportButton.disabled = !source; }, 1500);
  }
});
saveCopy.addEventListener('click', async () => {
    if (!source || raw?.fileId == null) {
      status.textContent = 'Velg først et bilde fra LUMORA-biblioteket.';
      return;
    }
    saveCopy.disabled = true;
    status.textContent = 'Konverterer og lagrer i full oppløsning …';
    try {
      const { blob, width, height } = await renderFullResPngBlob();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const path = await invoke<string>('save_negative_copy', bytes, {
        headers: { 'x-file-id': String(raw.fileId) },
      });
      window.dispatchEvent(new CustomEvent('kornrom:negative-copy-saved', { detail: { path } }));
      status.textContent = `Kopi lagret (${width} × ${height}): ${path}. Biblioteket oppdateres automatisk.`;
    } catch (err) { status.textContent = `Kunne ikke lagre kopi: ${String(err)}`; }
    finally { saveCopy.disabled = false; }
  });
  openInEditorBtn.addEventListener('click', async () => {
    if (!source || raw?.fileId == null) {
      status.textContent = 'Velg først et bilde fra LUMORA-biblioteket.';
      return;
    }
    openInEditorBtn.disabled = true;
    status.textContent = 'Konverterer i full oppløsning og åpner i Rediger …';
    try {
      const { blob } = await renderFullResPngBlob();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const path = await invoke<string>('save_negative_copy', bytes, {
        headers: { 'x-file-id': String(raw.fileId) },
      });
      const entry = await invoke<Record<string, unknown>>('register_negative_copy', { path });
      dialog.close();
      window.dispatchEvent(new CustomEvent('kornrom:open-in-editor', { detail: { file: entry } }));
    } catch (err) {
      status.textContent = `Kunne ikke åpne i Rediger: ${String(err)}`;
    } finally {
      openInEditorBtn.disabled = !source || raw?.fileId == null;
    }
  });
  dialog.addEventListener('close', () => {
    document.body.classList.remove('kr-negative-mode');
    window.dispatchEvent(new CustomEvent('kornrom:negative-closed'));
    dialog.remove();
  }, { once: true });
  document.body.classList.add('kr-negative-mode');
  window.dispatchEvent(new CustomEvent('kornrom:negative-opened'));
  dialog.show();
  dialog.focus({ preventScroll: true });
}
