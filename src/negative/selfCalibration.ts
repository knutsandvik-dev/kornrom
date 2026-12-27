/**
 * Egenkalibrering: samler brukerens egne, godkjente referansebilder (gjerne fra ulike filmprofiler)
 * og beregner målbare standardinnstillinger (EV, gamma, RGB-balanse og kontrast) fra dem.
 * Alt lagres lokalt (localStorage + kataloginnstillinger). Ingen skyopplasting.
 */
import { onCatalogSettingsSynced, persistCatalogSetting } from '../util/catalogSettings';

export interface CalibrationSample {
  id: string;
  name: string;
  filmLabel: string;
  exposure: number;
  gamma: number;
  rgbMidtones: [number, number, number];
  /** Normaliserte 0..1 måleverdier fra referansebildet */
  blackPt: number;
  midLum: number;
  whitePt: number;
  contrast: number;
  /** Grønnstikk: G_mid - (R_mid + B_mid)/2 (positiv = grønnere) */
  greenBias: number;
  /** Varme: R_mid - B_mid (positiv = varmere) */
  warmthBias: number;
  addedAt: number;
}

export interface SelfCalibrationSummary {
  count: number;
  confidence: 'none' | 'low' | 'medium' | 'high';
  suggestedExposure: number;
  suggestedGamma: number;
  suggestedRgbMidtones: [number, number, number];
  avgContrast: number;
  avgMidLum: number;
  avgGreenBias: number;
  avgWarmthBias: number;
  byFilm: Array<{ label: string; count: number }>;
}

const STORAGE_KEY = 'kornrom.negative.selfCalibration.v1';
const CATALOG_KEY = 'negative_self_calibration';
const MAX_SAMPLES = 60;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
const round2 = (v: number): number => Math.round(v * 100) / 100;

function pct(hist: Uint32Array, total: number, frac: number): number {
  const target = Math.max(1, Math.ceil(total * frac));
  let sum = 0;
  for (let i = 0; i < 256; i++) {
    sum += hist[i]!;
    if (sum >= target) return i / 255;
  }
  return 1;
}

/** Analyserer et ferdig konvertert / eksportert referansebilde og lagrer en kompakt måleprofil. */
export function analyzeReferenceImage(
  img: { width: number; height: number; data: Uint8ClampedArray },
  name: string,
  opts?: { filmLabel?: string; exposure?: number; gamma?: number; rgbMidtones?: readonly [number, number, number] },
): CalibrationSample {
  const { width, height, data } = img;
  const hR = new Uint32Array(256);
  const hG = new Uint32Array(256);
  const hB = new Uint32Array(256);
  const hL = new Uint32Array(256);
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 18000)));
  let total = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      const i = (y * width + x) * 4;
      if (data[i + 3]! < 128) continue;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const l = Math.min(255, Math.max(0, Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)));
      hR[r]++; hG[g]++; hB[b]++; hL[l]++;
      total++;
    }
  }
  const safeTotal = Math.max(1, total);
  const blackPt = pct(hL, safeTotal, 0.02);
  const midLum = pct(hL, safeTotal, 0.5);
  const whitePt = pct(hL, safeTotal, 0.98);
  const rMid = pct(hR, safeTotal, 0.5);
  const gMid = pct(hG, safeTotal, 0.5);
  const bMid = pct(hB, safeTotal, 0.5);
  const rgb = opts?.rgbMidtones ?? [0, 0, 0];

  return {
    id: `ref-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    name: name.trim().slice(0, 80) || 'Referanse',
    filmLabel: (opts?.filmLabel ?? 'Ukjent').trim().slice(0, 48) || 'Ukjent',
    exposure: clamp(opts?.exposure ?? 0, -3, 3),
    gamma: clamp(opts?.gamma ?? 1, 0.4, 2.5),
    rgbMidtones: [clamp(rgb[0], -1, 1), clamp(rgb[1], -1, 1), clamp(rgb[2], -1, 1)],
    blackPt: round2(blackPt),
    midLum: round2(midLum),
    whitePt: round2(whitePt),
    contrast: round2(Math.max(0, whitePt - blackPt)),
    greenBias: Math.round((gMid - (rMid + bMid) / 2) * 1000) / 1000,
    warmthBias: Math.round((rMid - bMid) * 1000) / 1000,
    addedAt: Date.now(),
  };
}

/** Beregner felles anbefalte standardinnstillinger fra alle valgte referansebilder. */
export function computeSelfCalibrationSummary(samples: readonly CalibrationSample[]): SelfCalibrationSummary {
  const n = samples.length;
  if (n === 0) {
    return {
      count: 0,
      confidence: 'none',
      suggestedExposure: 0,
      suggestedGamma: 1,
      suggestedRgbMidtones: [0, 0, 0],
      avgContrast: 0,
      avgMidLum: 0,
      avgGreenBias: 0,
      avgWarmthBias: 0,
      byFilm: [],
    };
  }
  const avg = (fn: (s: CalibrationSample) => number): number =>
    samples.reduce((acc, s) => acc + fn(s), 0) / n;

  const avgMidLum = avg((s) => s.midLum);
  const avgContrast = avg((s) => s.contrast);
  const avgGreenBias = avg((s) => s.greenBias);
  const avgWarmthBias = avg((s) => s.warmthBias);
  const avgExp = avg((s) => s.exposure);
  const avgGam = avg((s) => s.gamma);
  const avgRgb: [number, number, number] = [
    avg((s) => s.rgbMidtones[0]),
    avg((s) => s.rgbMidtones[1]),
    avg((s) => s.rgbMidtones[2]),
  ];

  // Kompenser mildt for målbar lyshets- og fargeavvikelse rundt nøytral filmstandard (mid ~0.48, kontrast ~0.88).
  const evNudge = clamp((avgMidLum - 0.48) * 1.4, -0.6, 0.6);
  const gammaNudge = clamp((avgContrast - 0.88) * -0.45, -0.25, 0.25);
  const suggestedExposure = Math.round(clamp(avgExp + evNudge, -3, 3) * 10) / 10;
  const suggestedGamma = Math.round(clamp(avgGam + gammaNudge, 0.4, 2.5) * 20) / 20;

  // Ikke kompenser grønt løvverk/himmel fra 1–2 enkeltbilder! Bruk bare forsiktig
  // gjennomsnittlig drift når minst 3 ulike scener er lagt til (maks ±0.05).
  const greenCorr = n >= 3 ? clamp(avgGreenBias * 0.25, -0.05, 0.05) : 0;
  const warmthCorr = n >= 3 ? clamp(avgWarmthBias * 0.2, -0.05, 0.05) : 0;
  const suggestedRgbMidtones: [number, number, number] = [
    round2(clamp(avgRgb[0] + warmthCorr * 0.5, -1, 1)),
    round2(clamp(avgRgb[1] - greenCorr, -1, 1)),
    round2(clamp(avgRgb[2] - warmthCorr * 0.5, -1, 1)),
  ];

  const filmCounts = new Map<string, number>();
  for (const s of samples) {
    filmCounts.set(s.filmLabel, (filmCounts.get(s.filmLabel) ?? 0) + 1);
  }
  const byFilm = Array.from(filmCounts.entries())
    .map(([label, count]) => ({ label, count }))
    .sort((a, b) => b.count - a.count);

  const confidence: SelfCalibrationSummary['confidence'] = n >= 5 ? 'high' : n >= 3 ? 'medium' : 'low';

  return {
    count: n,
    confidence,
    suggestedExposure,
    suggestedGamma,
    suggestedRgbMidtones,
    avgContrast: round2(avgContrast),
    avgMidLum: round2(avgMidLum),
    avgGreenBias: Math.round(avgGreenBias * 1000) / 1000,
    avgWarmthBias: Math.round(avgWarmthBias * 1000) / 1000,
    byFilm,
  };
}

let cachedSamples: CalibrationSample[] = [];

function loadSamples(): void {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '[]') as unknown;
    if (!Array.isArray(raw)) { cachedSamples = []; return; }
    cachedSamples = raw
      .filter((x): x is CalibrationSample => Boolean(x && typeof x === 'object' && typeof (x as CalibrationSample).id === 'string'))
      .slice(0, MAX_SAMPLES);
  } catch {
    cachedSamples = [];
  }
}

function saveSamples(): void {
  try {
    const json = JSON.stringify(cachedSamples);
    localStorage.setItem(STORAGE_KEY, json);
    persistCatalogSetting(CATALOG_KEY, json);
  } catch { /* best effort */ }
}

loadSamples();
onCatalogSettingsSynced(loadSamples);

export function getSelfCalibrationSamples(): readonly CalibrationSample[] {
  return cachedSamples;
}

export function addSelfCalibrationSample(sample: CalibrationSample): readonly CalibrationSample[] {
  cachedSamples = [sample, ...cachedSamples].slice(0, MAX_SAMPLES);
  saveSamples();
  return cachedSamples;
}

export function removeSelfCalibrationSample(id: string): readonly CalibrationSample[] {
  cachedSamples = cachedSamples.filter((s) => s.id !== id);
  saveSamples();
  return cachedSamples;
}

export function clearSelfCalibrationSamples(): void {
  cachedSamples = [];
  try {
    localStorage.removeItem(STORAGE_KEY);
    persistCatalogSetting(CATALOG_KEY, '[]');
  } catch { /* best effort */ }
}
