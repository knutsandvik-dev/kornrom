// Fysisk fundert D-logE filmprofil-motor (CC BY 4.0-data fra OwlMightyCh/film-scan-calibration).
// Skiller nøytral negativkonvertering (base + D-logE) fra valgfri kreativ filmlook (alternativ C).
import type { LinearRgb } from './negativeLinear';
import ultramax400 from './profiles/kodak-ultramax-400.json';
import portra160 from './profiles/kodak-portra-160.json';
import portra400 from './profiles/kodak-portra-400.json';
import portra800 from './profiles/kodak-portra-800.json';
import gold200 from './profiles/kodak-gold-200.json';
import ektar100 from './profiles/kodak-ektar-100.json';
import superia400 from './profiles/fujifilm-superia-400.json';
import vision3_250d from './profiles/kodak-vision3-250d.json';

export interface FilmProfileData {
  id: string;
  presetId: string;
  brand: string;
  name: string;
  process: string;
  source: string;
  license: string;
  attributionUrl: string;
  verified: boolean;
  dMin: { r: number; g: number; b: number };
  dMax: { r: number; g: number; b: number };
  logHSpan: { r: number; g: number; b: number };
  invDLogE: {
    r: [number, number][];
    g: [number, number][];
    b: [number, number][];
  };
}

export interface NormalizedRoi {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const VERIFIED_FILM_PROFILES: readonly FilmProfileData[] = [
  ultramax400 as unknown as FilmProfileData,
  portra400 as unknown as FilmProfileData,
  portra160 as unknown as FilmProfileData,
  portra800 as unknown as FilmProfileData,
  gold200 as unknown as FilmProfileData,
  ektar100 as unknown as FilmProfileData,
  superia400 as unknown as FilmProfileData,
  vision3_250d as unknown as FilmProfileData,
];

const PROFILE_BY_PRESET = new Map<string, FilmProfileData>(
  VERIFIED_FILM_PROFILES.map((p) => [p.presetId, p]),
);

const PROFILE_BY_ID = new Map<string, FilmProfileData>(
  VERIFIED_FILM_PROFILES.map((p) => [p.id, p]),
);

export function getFilmProfileForPreset(presetId: string): FilmProfileData | null {
  return PROFILE_BY_PRESET.get(presetId) ?? null;
}

export function getFilmProfileById(id: string): FilmProfileData | null {
  return PROFILE_BY_ID.get(id) ?? null;
}

const srgbToLin = (v: number): number => {
  const s = Math.max(0, Math.min(1, v / 255));
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};

const linToSrgbByte = (v: number): number => {
  const c = Math.max(0, Math.min(1, v));
  const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(s * 255)));
};

/** Stykkevis lineær interpolering av nettotetthet ΔD → relativ log-eksponering (log H). */
export function lookupLogExposure(curve: readonly [number, number][], netDensity: number): number {
  const n = curve.length;
  if (n === 0) return Math.max(0, netDensity);
  if (netDensity <= curve[0]![0]) return curve[0]![1];
  const last = curve[n - 1]!;
  if (netDensity >= last[0]) {
    // Myk ekstrapolering med siste segmentets helling hvis svært tett høylys
    if (n >= 2) {
      const prev = curve[n - 2]!;
      const dx = last[0] - prev[0];
      const slope = dx > 1e-5 ? (last[1] - prev[1]) / dx : 1;
      return last[1] + Math.min(1.5, (netDensity - last[0]) * Math.min(4, Math.max(0.5, slope)));
    }
    return last[1];
  }
  const step = last[0] / (n - 1);
  if (step > 0) {
    const idx = Math.min(n - 2, Math.max(0, Math.floor(netDensity / step)));
    const p0 = curve[idx]!;
    const p1 = curve[idx + 1]!;
    const dx = p1[0] - p0[0];
    const t = dx > 1e-6 ? Math.max(0, Math.min(1, (netDensity - p0[0]) / dx)) : 0;
    return p0[1] + (p1[1] - p0[1]) * t;
  }
  return curve[0]![1];
}

function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))));
  return sorted[idx]!;
}

/**
 * Konverterer et lineært RAW-negativ til en nøytral, scene-proporsjonal positiv ved å
 * invertere filmens virkelige R/G/B D-logE-kurve (CC BY 4.0) og normalisere fra markert filmrute.
 */
export function convertWithFilmProfile(
  lin: LinearRgb,
  filmBaseSrgb: readonly [number, number, number],
  profile: FilmProfileData,
  opts: {
    exposure?: number;
    gamma?: number;
    channelBalance?: number;
    roi?: NormalizedRoi | null;
  } = {},
): ImageData {
  const { width, height, data } = lin;
  const nPx = width * height;
  const baseLin = [
    Math.max(1e-4, srgbToLin(filmBaseSrgb[0])),
    Math.max(1e-4, srgbToLin(filmBaseSrgb[1])),
    Math.max(1e-4, srgbToLin(filmBaseSrgb[2])),
  ] as const;
  const curves = [profile.invDLogE.r, profile.invDLogE.g, profile.invDLogE.b] as const;

  const rx0 = opts.roi ? Math.max(0, Math.min(width - 1, Math.floor(opts.roi.x * width))) : 0;
  const ry0 = opts.roi ? Math.max(0, Math.min(height - 1, Math.floor(opts.roi.y * height))) : 0;
  const rx1 = opts.roi ? Math.max(rx0 + 1, Math.min(width, Math.ceil((opts.roi.x + opts.roi.w) * width))) : width;
  const ry1 = opts.roi ? Math.max(ry0 + 1, Math.min(height, Math.ceil((opts.roi.y + opts.roi.h) * height))) : height;
  const roiW = rx1 - rx0;
  const roiH = ry1 - ry0;
  const step = Math.max(1, Math.floor(Math.sqrt((roiW * roiH) / 14000)));

  const sR: number[] = [];
  const sG: number[] = [];
  const sB: number[] = [];
  for (let y = ry0; y < ry1; y += step) {
    for (let x = rx0; x < rx1; x += step) {
      const k = (y * width + x) * 3;
      const dR = Math.max(0, -Math.log10(Math.max(1e-5, (data[k] ?? 0) / baseLin[0])));
      const dG = Math.max(0, -Math.log10(Math.max(1e-5, (data[k + 1] ?? 0) / baseLin[1])));
      const dB = Math.max(0, -Math.log10(Math.max(1e-5, (data[k + 2] ?? 0) / baseLin[2])));
      sR.push(lookupLogExposure(curves[0], dR));
      sG.push(lookupLogExposure(curves[1], dG));
      sB.push(lookupLogExposure(curves[2], dB));
    }
  }
  sR.sort((a, b) => a - b);
  sG.sort((a, b) => a - b);
  sB.sort((a, b) => a - b);

  const pLo = [percentile(sR, 0.005), percentile(sG, 0.005), percentile(sB, 0.005)];
  const pMid = [percentile(sR, 0.5), percentile(sG, 0.5), percentile(sB, 0.5)];
  const pHi = [percentile(sR, 0.995), percentile(sG, 0.995), percentile(sB, 0.995)];
  const sharedLo = (pLo[0] + pLo[1] + pLo[2]) / 3;
  const sharedHi = Math.max(sharedLo + 0.35, (pHi[0] + pHi[1] + pHi[2]) / 3);
  const bal = Math.max(0, Math.min(1, opts.channelBalance ?? 0.6));

  const lo = pLo.map((v) => sharedLo * (1 - bal) + v * bal);
  const hi = pHi.map((v, i) => Math.max(lo[i]! + 0.35, sharedHi * (1 - bal) + v * bal));
  const invSpan = hi.map((v, i) => 1 / (v - lo[i]!));

  // Myk mellomtoneforankring ut fra grønn referanse (bevarer naturlig filmkontrast)
  const evGain = Math.pow(2, Math.max(-3, Math.min(3, opts.exposure ?? 0)));
  const invGamma = 1 / Math.max(0.4, Math.min(2.5, opts.gamma ?? 1));
  const midNormG = Math.max(0.15, Math.min(0.85, (pMid[1]! - lo[1]!) * invSpan[1]!));
  const autoMidGamma = Math.log(0.46) / Math.log(midNormG);
  const effGamma = Math.max(0.45, Math.min(2.2, autoMidGamma * 0.55 + 1.0 * 0.45)) * invGamma;

  const out = new Uint8ClampedArray(nPx * 4);
  for (let i = 0; i < nPx; i++) {
    const k = i * 3;
    const o = i * 4;
    for (let c = 0; c < 3; c++) {
      const v = Math.max(1e-5, (data[k + c] ?? 0) / baseLin[c]!);
      const netD = Math.max(0, -Math.log10(v));
      const logH = lookupLogExposure(curves[c]!, netD);
      let norm = (logH - lo[c]!) * invSpan[c]!;
      norm = Math.max(0, norm);
      // Myk høylys-avrulling over 0.92 for å bevare skannens eksponeringsomfang
      if (norm > 0.92) {
        const over = norm - 0.92;
        norm = 0.92 + (over / (over + 0.16)) * 0.08;
      }
      const exposed = Math.max(0, Math.min(1, Math.pow(Math.min(1, norm), effGamma) * evGain));
      // Konverter tilbake via sRGB for riktig skjermvisning
      out[o + c] = linToSrgbByte(Math.pow(exposed, 2.2));
    }
    out[o + 3] = 255;
  }
  return new ImageData(out, width, height);
}
