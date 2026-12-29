// Fysisk fundert D-logE filmprofil-motor (CC BY 4.0-data fra OwlMightyCh/film-scan-calibration).
// Kartlegger skannens faktiske nettotetthet (1–99 % fra markert filmrute) inn på filmens aktive
// D-logE-kurveområde i stedet for den flate tåen, slik at kontrasten, svartpunktet og fargemetningen
// blir ren og naturlig — også på kameraskann med hvit LED-lyskilde.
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
    dMax?: { r: number; g: number; b: number };
  };
  /** Schema v2: row-normalized 3x3 spectral dye unmixing matrix (CC BY 4.0 spectra). */
  schemaVersion?: number;
  unmixMatrix?: readonly [
    number, number, number,
    number, number, number,
    number, number, number,
  ];
  unmixMeta?: {
    method: string;
    illuminant: string;
    cameraModel: string;
    sourceFile: string;
    license: string;
    conditionNumber: number;
    forwardCrossTalk?: readonly [
      readonly [number, number, number],
      readonly [number, number, number],
      readonly [number, number, number],
    ];
    note: string;
  };
}

export interface NormalizedRoi {
  x: number;
  y: number;
  w: number;
  h: number;
}

function attachCurveDMax(raw: FilmProfileData): FilmProfileData {
  return {
    ...raw,
    invDLogE: {
      ...raw.invDLogE,
      dMax: { r: raw.dMax.r, g: raw.dMax.g, b: raw.dMax.b },
    },
  };
}

export const VERIFIED_FILM_PROFILES: readonly FilmProfileData[] = [
  attachCurveDMax(ultramax400 as unknown as FilmProfileData),
  attachCurveDMax(portra400 as unknown as FilmProfileData),
  attachCurveDMax(portra160 as unknown as FilmProfileData),
  attachCurveDMax(portra800 as unknown as FilmProfileData),
  attachCurveDMax(gold200 as unknown as FilmProfileData),
  attachCurveDMax(ektar100 as unknown as FilmProfileData),
  attachCurveDMax(superia400 as unknown as FilmProfileData),
  attachCurveDMax(vision3_250d as unknown as FilmProfileData),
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
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curve[mid]![0] <= netDensity) lo = mid;
    else hi = mid;
  }
  const p0 = curve[lo]!;
  const p1 = curve[hi]!;
  const dx = p1[0] - p0[0];
  const t = dx > 1e-6 ? Math.max(0, Math.min(1, (netDensity - p0[0]) / dx)) : 0;
  return p0[1] + (p1[1] - p0[1]) * t;
}

/** Allokeringsfri Float32Array-variant av `lookupLogExposure` for tette pikselløkker (eksakt samme matematikk). */
export function lookupLogExposureFlat(curveD: Float32Array, curveH: Float32Array, netDensity: number): number {
  const n = curveD.length;
  if (n === 0) return netDensity > 0 ? netDensity : 0;
  const dFirst = curveD[0]!;
  if (netDensity <= dFirst) return curveH[0]!;
  const dLast = curveD[n - 1]!;
  const hLast = curveH[n - 1]!;
  if (netDensity >= dLast) {
    if (n >= 2) {
      const dx = dLast - curveD[n - 2]!;
      const slope = dx > 1e-5 ? (hLast - curveH[n - 2]!) / dx : 1;
      const clampedSlope = slope < 0.5 ? 0.5 : slope > 4 ? 4 : slope;
      const extra = (netDensity - dLast) * clampedSlope;
      return hLast + (extra < 1.5 ? extra : 1.5);
    }
    return hLast;
  }
  let lo = 0;
  let hi = n - 1;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (curveD[mid]! <= netDensity) lo = mid;
    else hi = mid;
  }
  const d0 = curveD[lo]!;
  const h0 = curveH[lo]!;
  const dx = curveD[hi]! - d0;
  let t = 0;
  if (dx > 1e-6) {
    t = (netDensity - d0) / dx;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;
  }
  return h0 + (curveH[hi]! - h0) * t;
}

function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))));
  return sorted[idx]!;
}

/**
 * Konverterer et lineært RAW-negativ via filmens virkelige R/G/B D-logE-kurve (CC BY 4.0):
 * 1) Mål kameraets faktiske tetthetsomfang (1–99 %) fra markert filmrute.
 * 2) Skaler hver kanal inn på filmens aktive D-logE-område (unngår flat tå/grønnskjær fra hvit LED).
 * 3) Nøytraliser svart-/hvitpunkt, forankre mellomtoner og legg på subtil krysstale-kompensering.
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
  const dMaxProf = [profile.dMax.r, profile.dMax.g, profile.dMax.b] as const;

  // Hvis ingen ROI er sendt inn, bruk sikker innermargin (6 %) så sort filmkant/perforering ikke kveler hvitpunktet.
  const effRoi: NormalizedRoi = opts.roi ?? { x: 0.06, y: 0.06, w: 0.88, h: 0.88 };
  const rx0 = Math.max(0, Math.min(width - 1, Math.floor(effRoi.x * width)));
  const ry0 = Math.max(0, Math.min(height - 1, Math.floor(effRoi.y * height)));
  const rx1 = Math.max(rx0 + 1, Math.min(width, Math.ceil((effRoi.x + effRoi.w) * width)));
  const ry1 = Math.max(ry0 + 1, Math.min(height, Math.ceil((effRoi.y + effRoi.h) * height)));
  const roiW = rx1 - rx0;
  const roiH = ry1 - ry0;
  const step = Math.max(1, Math.floor(Math.sqrt((roiW * roiH) / 14000)));

  // Steg 1: mål ren kameratetthet (ΔD) per kanal fra markert filmrute
  const dSamples: [number[], number[], number[]] = [[], [], []];
  const dAll: number[] = [];
  for (let y = ry0; y < ry1; y += step) {
    for (let x = rx0; x < rx1; x += step) {
      const k = (y * width + x) * 3;
      const tR = (data[k] ?? 0) * invBase[0];
      const tG = (data[k + 1] ?? 0) * invBase[1];
      const tB = (data[k + 2] ?? 0) * invBase[2];
      const dR = tR <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tR) * NEG_INV_LN10));
      const dG = tG <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tG) * NEG_INV_LN10));
      const dB = tB <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tB) * NEG_INV_LN10));
      dSamples[0].push(dR);
      dSamples[1].push(dG);
      dSamples[2].push(dB);
      dAll.push((dR + dG + dB) / 3);
    }
  }
  dSamples[0].sort((a, b) => a - b);
  dSamples[1].sort((a, b) => a - b);
  dSamples[2].sort((a, b) => a - b);
  dAll.sort((a, b) => a - b);

  // Ignorer isolerte sorte støvkorn/filmkant-spiker i toppen (f.eks. 1.5–4 % med D >> 1.8)
  // som ellers drar himmelen og hele bildet ned til ~100/255.
  const robustWhite = (sorted: readonly number[]): number => {
    const p94 = percentile(sorted, 0.94);
    const p96 = percentile(sorted, 0.96);
    const p985 = percentile(sorted, 0.985);
    const p99 = percentile(sorted, 0.99);
    // Hvis halen hopper bratt over 96 %, er den trolig sort filmkant/støv i negativet.
    if (p99 - p96 > 0.35 || p985 - p94 > 0.5) return Math.min(p985, p96 + 0.08);
    return p985;
  };
  const pBlack = 0.01;
  const sharedDLo = percentile(dAll, pBlack);
  const sharedDHi = Math.max(sharedDLo + 0.08, robustWhite(dAll));
  const sharedDMid = percentile(dAll, 0.5);

  const bal = Math.max(0, Math.min(1, opts.channelBalance ?? 0.92));
  const dLoC = [0, 1, 2].map((c) => sharedDLo + bal * (percentile(dSamples[c]!, pBlack) - sharedDLo));
  const dHiC = [0, 1, 2].map((c) => Math.max(dLoC[c]! + 0.08, sharedDHi + bal * (robustWhite(dSamples[c]!) - sharedDHi)));

  // Steg 2: skaler skannens 1–99 % inn på filmkurvens aktive område (12 % .. 88 % av D-max)
  // slik at filmens ekte kontrastform brukes uten å havne i den flate tåen.
  const activeLoFrac = 0.12;
  const activeHiFrac = 0.88;
  const midDNorm = Math.max(0.15, Math.min(0.85, (sharedDMid - sharedDLo) / (sharedDHi - sharedDLo)));
  // Balansert mellomtone-mål (0.50) — mellom lys 0.56 og mørk 0.46 — for jevn glød på både lyse enger og overskyede motiver.
  const toneP = Math.max(0.55, Math.min(1.4, Math.log(0.50) / Math.log(midDNorm)));
  const gain = Math.pow(2, Math.max(-3, Math.min(3, opts.exposure ?? 0)));
  const invGamma = 1 / Math.max(0.4, Math.min(2.5, opts.gamma ?? 1));

  // Rask 1024-trinns LUT per kanal (nettotetthet ΔD -> 8-bit lineær-balansert filmpositiv)
  const dScale = (LUT_N - 1) / D_MAX;
  const luts = [0, 1, 2].map((c) => {
    const lut = new Uint8Array(LUT_N);
    const dLo = dLoC[c]!;
    const invDRange = 1 / (dHiC[c]! - dLo);
    const profMax = dMaxProf[c]!;
    const pStart = activeLoFrac * profMax;
    const pEnd = activeHiFrac * profMax;
    const hStart = lookupLogExposure(curves[c]!, pStart);
    const hEnd = Math.max(hStart + 0.1, lookupLogExposure(curves[c]!, pEnd));
    const invHSpan = 1 / (hEnd - hStart);

    for (let k = 0; k < LUT_N; k++) {
      const d = (k / (LUT_N - 1)) * D_MAX;
      // Normalisert kameratetthet 0..1 → filmkurvens aktive D-område
      const normD = (d - dLo) * invDRange;
      const mappedD = Math.max(0, Math.min(profMax, pStart + normD * (pEnd - pStart)));
      // Ekte D-logE-kurve gir filmtypens relative mellomtone- og skulderrespons
      const h = lookupLogExposure(curves[c]!, mappedD);
      const xProf = Math.max(0, (h - hStart) * invHSpan);
      // Bland filmkurve (60 %) med ren lineær tetthet (40 %) for stabil fargebalanse under hvit LED
      let x = Math.max(0, (xProf * 0.6 + Math.max(0, normD) * 0.4) * gain);
      x = Math.pow(x, toneP);
      // Ren høylys-skulder (0.86 → 1.0) så både overskyet himmel og solbelyst gress beholder farge og tegning
      if (x > 0.86) {
        x = 0.86 + 0.14 * (1 - Math.exp(-(x - 0.86) / 0.14));
      }
      // Balansert film-S-kurve (0.74/0.26) for frisk kontrast uten harde skygger
      const cVal = Math.min(1, x);
      const sCurve = cVal * cVal * (3 - 2 * cVal);
      const contrasted = cVal * 0.74 + sCurve * 0.26;
      lut[k] = Math.round(255 * Math.pow(contrasted, invGamma));
    }
    return lut;
  });

  // Steg 3: kjør LUT-oppslag før fargeforankring (uten tidlig metningsboost som ellers forsterkes av steg 4)
  // Kombinerer -1/ln(10) og (LUT_N - 1)/D_MAX i én konstant for færre operasjoner per piksel.
  const logToLut = NEG_INV_LN10 * dScale;
  const maxLutIdx = LUT_N - 1;
  const lR = luts[0]!, lG = luts[1]!, lB = luts[2]!;
  const ibR = invBase[0], ibG = invBase[1], ibB = invBase[2];
  const out = new Uint8ClampedArray(nPx * 4);
  for (let i = 0; i < nPx; i++) {
    const s = i * 3;
    const o = i * 4;
    const tR = data[s]! * ibR;
    const tG = data[s + 1]! * ibG;
    const tB = data[s + 2]! * ibB;
    const iR = tR <= 1e-5 ? maxLutIdx : Math.min(maxLutIdx, Math.max(0, (Math.log(tR) * logToLut + 0.5) | 0));
    const iG = tG <= 1e-5 ? maxLutIdx : Math.min(maxLutIdx, Math.max(0, (Math.log(tG) * logToLut + 0.5) | 0));
    const iB = tB <= 1e-5 ? maxLutIdx : Math.min(maxLutIdx, Math.max(0, (Math.log(tB) * logToLut + 0.5) | 0));
    out[o] = lR[iR]!;
    out[o + 1] = lG[iG]!;
    out[o + 2] = lB[iB]!;
    out[o + 3] = 255;
  }

  // Steg 4: forankre svart-/hvitpunkt (2–98 % -> 0..250) OG demp grønnskjær i mellomtoner (p50)
  // strengt inne i markert filmrute (effRoi). Bredbåndet hvit LED + C-41 D-logE gir ellers en
  // systematisk for høy grønn mellomtone sammenlignet med rød og blå.
  const outHist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const hR = outHist[0]!, hG = outHist[1]!, hB = outHist[2]!;
  let hCount = 0;
  for (let y = ry0; y < ry1; y += step) {
    for (let x = rx0; x < rx1; x += step) {
      const o = (y * width + x) * 4;
      hR[out[o]!]++;
      hG[out[o + 1]!]++;
      hB[out[o + 2]!]++;
      hCount++;
    }
  }
  const histPct = (h: Uint32Array, frac: number): number => {
    const target = Math.max(1, Math.ceil(hCount * frac));
    let sum = 0;
    for (let v = 0; v < 256; v++) {
      sum += h[v]!;
      if (sum >= target) return v;
    }
    return 255;
  };
  const chLo = [0, 1, 2].map((c) => (hCount > 16 ? histPct(outHist[c]!, 0.015) : 0));
  const chHi = [0, 1, 2].map((c) => (hCount > 16 ? Math.max(chLo[c]! + 32, histPct(outHist[c]!, 0.98)) : 255));
  const chMidN = [0, 1, 2].map((c) => {
    const m = hCount > 16 ? histPct(outHist[c]!, 0.5) : 128;
    return Math.max(0.12, Math.min(0.88, (m - chLo[c]!) / (chHi[c]! - chLo[c]!)));
  });
  // Skånsom luminansvektet mellomtonebalanse (0.22, maks ±10 % gamma): unngår både grønn- og lillaskjær.
  const midTarget = Math.max(0.25, Math.min(0.75, 0.2126 * chMidN[0]! + 0.7152 * chMidN[1]! + 0.0722 * chMidN[2]!));
  const MID_STRENGTH = 0.22;
  const outLuts = [0, 1, 2].map((c) => {
    const lo = chLo[c]!;
    const hi = chHi[c]!;
    const invSpan = 1 / (hi - lo);
    const tgt = chMidN[c]! + (midTarget - chMidN[c]!) * MID_STRENGTH;
    const chGamma = Math.max(0.90, Math.min(1.10, Math.log(tgt) / Math.log(chMidN[c]!)));
    const u8 = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const t = Math.max(0, Math.min(1, (v - lo) * invSpan));
      u8[v] = Math.max(0, Math.min(255, Math.round(2 + 248 * Math.pow(t, chGamma))));
    }
    return u8;
  });
  // Steg 5: naturlig filmmetning (1.18) ETTER kanalforankring — verken blass (1.00) eller neon (1.45).
  const satBoost = 1.18;
  const fR = outLuts[0]!, fG = outLuts[1]!, fB = outLuts[2]!;
  for (let o = 0; o < out.length; o += 4) {
    const r = fR[out[o]!]!;
    const g = fG[out[o + 1]!]!;
    const b = fB[out[o + 2]!]!;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    out[o] = Math.max(0, Math.min(255, (lum + (r - lum) * satBoost + 0.5) | 0));
    out[o + 1] = Math.max(0, Math.min(255, (lum + (g - lum) * satBoost + 0.5) | 0));
    out[o + 2] = Math.max(0, Math.min(255, (lum + (b - lum) * satBoost + 0.5) | 0));
  }
  return new ImageData(out, width, height);
}
