// Fysisk fundert D-logE filmprofil-motor (CC BY 4.0-data fra OwlMightyCh/film-scan-calibration).
// Inverterer filmens ekte R/G/B D-logE-kurve, og bruker deretter samme stramme svart-/hvitpunkt,
// mellomtoneforankring og myke høylys-skulder som RAW lineær (Auto), slik at resultatet blir
// rikt og ferdig balansert i stedet for flatt og log-aktig.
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

const D_MAX = 3.5;
const LUT_N = 1024;
const NEG_INV_LN10 = -1 / Math.LN10;

const srgbToLin = (v: number): number => {
  const s = Math.max(0, Math.min(1, v / 255));
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
};

/** Stykkevis lineær interpolering av nettotetthet ΔD → relativ log-eksponering (log H). */
export function lookupLogExposure(curve: readonly [number, number][], netDensity: number): number {
  const n = curve.length;
  if (n === 0) return Math.max(0, netDensity);
  if (netDensity <= curve[0]![0]) return curve[0]![1];
  const last = curve[n - 1]!;
  if (netDensity >= last[0]) {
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
 * Konverterer et lineært RAW-negativ via filmens virkelige R/G/B D-logE-kurve (CC BY 4.0)
 * med samme kontrast-, svart-/hvitpunkt- og mellomtoneforankring som RAW lineær (Auto).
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
  const invBase = [1 / baseLin[0], 1 / baseLin[1], 1 / baseLin[2]] as const;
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
  const sAll: number[] = [];
  for (let y = ry0; y < ry1; y += step) {
    for (let x = rx0; x < rx1; x += step) {
      const k = (y * width + x) * 3;
      const tR = (data[k] ?? 0) * invBase[0];
      const tG = (data[k + 1] ?? 0) * invBase[1];
      const tB = (data[k + 2] ?? 0) * invBase[2];
      const dR = tR <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tR) * NEG_INV_LN10));
      const dG = tG <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tG) * NEG_INV_LN10));
      const dB = tB <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tB) * NEG_INV_LN10));
      const hR = lookupLogExposure(curves[0], dR);
      const hG = lookupLogExposure(curves[1], dG);
      const hB = lookupLogExposure(curves[2], dB);
      sR.push(hR);
      sG.push(hG);
      sB.push(hB);
      sAll.push((hR + hG + hB) / 3);
    }
  }
  sR.sort((a, b) => a - b);
  sG.sort((a, b) => a - b);
  sB.sort((a, b) => a - b);
  sAll.sort((a, b) => a - b);

  // Bruk strammere persentiler når markert filmrute er aktiv (samme prinsipp som negativeLinear.ts).
  const pBlack = opts.roi ? 0.01 : 0.005;
  const pWhite = opts.roi ? 0.99 : 0.995;
  const sharedLo = percentile(sAll, pBlack);
  const sharedHi = Math.max(sharedLo + 0.08, percentile(sAll, pWhite));
  const sharedMid = percentile(sAll, 0.5);

  const bal = Math.max(0, Math.min(1, opts.channelBalance ?? 0.85));
  const loC = [
    sharedLo + bal * (percentile(sR, pBlack) - sharedLo),
    sharedLo + bal * (percentile(sG, pBlack) - sharedLo),
    sharedLo + bal * (percentile(sB, pBlack) - sharedLo),
  ];
  const hiC = [
    Math.max(loC[0]! + 0.08, sharedHi + bal * (percentile(sR, pWhite) - sharedHi)),
    Math.max(loC[1]! + 0.08, sharedHi + bal * (percentile(sG, pWhite) - sharedHi)),
    Math.max(loC[2]! + 0.08, sharedHi + bal * (percentile(sB, pWhite) - sharedHi)),
  ];

  // Mellomtoneforankring (løfter skygger/mellomtoner til naturlig balanse ≈ 0.45 som i Auto).
  const midNorm = Math.max(0.15, Math.min(0.85, (sharedMid - sharedLo) / (sharedHi - sharedLo)));
  const toneP = Math.max(0.55, Math.min(1.65, Math.log(0.45) / Math.log(midNorm)));
  const gain = Math.pow(2, Math.max(-3, Math.min(3, opts.exposure ?? 0)));
  const invGamma = 1 / Math.max(0.4, Math.min(2.5, opts.gamma ?? 1));

  // Rask 1024-trinns LUT per kanal (nettotetthet ΔD -> 8-bit skjermpositiv).
  const dScale = (LUT_N - 1) / D_MAX;
  const luts = [0, 1, 2].map((c) => {
    const lut = new Uint8Array(LUT_N);
    const lo = loC[c]!;
    const invRange = 1 / (hiC[c]! - lo);
    for (let k = 0; k < LUT_N; k++) {
      const d = (k / (LUT_N - 1)) * D_MAX;
      const logH = lookupLogExposure(curves[c]!, d);
      let x = Math.max(0, (logH - lo) * invRange * gain);
      x = Math.pow(x, toneP);
      // Myk høylys-skulder (0.7 → 1.0) identisk med RAW lineær (Auto)
      if (x > 0.7) {
        x = 0.7 + 0.3 * (1 - Math.exp(-(x - 0.7) / 0.3));
      }
      // Subtil filmkontrast (S-kurve) så svartpunkt sitter og mellomtoner får dybde
      const cVal = Math.min(1, x);
      const sCurve = cVal * cVal * (3 - 2 * cVal);
      const blended = cVal * 0.8 + sCurve * 0.2;
      lut[k] = Math.round(255 * Math.pow(blended, invGamma));
    }
    return lut;
  });

  const lR = luts[0]!, lG = luts[1]!, lB = luts[2]!;
  const ibR = invBase[0], ibG = invBase[1], ibB = invBase[2];
  const out = new Uint8ClampedArray(nPx * 4);
  for (let i = 0; i < nPx; i++) {
    const s = i * 3;
    const o = i * 4;
    const tR = data[s]! * ibR;
    const tG = data[s + 1]! * ibG;
    const tB = data[s + 2]! * ibB;
    const dR = tR <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tR) * NEG_INV_LN10));
    const dG = tG <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tG) * NEG_INV_LN10));
    const dB = tB <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tB) * NEG_INV_LN10));
    out[o] = lR[(dR * dScale + 0.5) | 0]!;
    out[o + 1] = lG[(dG * dScale + 0.5) | 0]!;
    out[o + 2] = lB[(dB * dScale + 0.5) | 0]!;
    out[o + 3] = 255;
  }
  return new ImageData(out, width, height);
}
