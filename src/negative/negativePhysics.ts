/**
 * Fysikk v2 (Method G — hybrid fysisk negativkonvertering i ren float32).
 * Utviklet etter den tekniske revisjonen av SKIMRE v0.3.0-beta.103:
 *  1. Ingen 8-bit mellomsteg eller dobbel LUT-kvantisering.
 *  2. Full DOMMatrix LinearAnalysisRegion (utsnitt + rotasjon + speiling + oppretting).
 *  3. Eksakt lineær float32-filmbase -> Beer-Lambert tetthet D = -log10(I / B_lin).
 *  4. Konservativ, nøytralbevarende 3x3 fargestoff-avblandingsmatrise (row-sum = 1)
 *     for å dempe CMY-krysstale under bredbåndet hvit LED.
 *     MERK: Dette er en fysisk motivert tilnærming inntil IT8/ColorChecker-spektralmatriser
 *     er målt — ikke et påstått ΔE2000-kalibrert profilsystem.
 *  5. Valgfri D-logE-kurve fra CC BY 4.0-datablad (anvendt ETTER avblanding).
 *  6. Ekte additiv EV i log-eksponeringsrom (+0.30103 * EV) og lineær gamma FØR eksakt sRGB OETF.
 */

import { lookupLogExposure, type FilmProfileData } from './filmProfileEngine';
import type { LinearAnalysisRegion, LinearRgb } from './negativeLinear';

const D_MAX = 4.0;
const NEG_INV_LN10 = -Math.LOG10E;
const LOG10_2 = Math.LOG10E * Math.LN2; // ≈ 0.3010299956639812

export interface PhysicsConversionOptions {
  /** Filmbase i lineær float32 (0..∞). Hvis utelatt brukes sRGB `filmBaseSrgb`. */
  filmBaseLinear?: readonly [number, number, number];
  /** Fallback sRGB 0..255 dersom `filmBaseLinear` ikke finnes. */
  filmBaseSrgb?: readonly [number, number, number];
  /** Eksponering i ekte log-eksponeringssteg (EV). */
  exposure?: number;
  /** Gamma i lineært lys (1.0 = uendret). */
  gamma?: number;
  /** Styrke på 3x3 fargestoff-avblanding (0 = ren 1D-tetthet, 1 = full C-41 LED-avblanding). */
  unmixStrength?: number;
  /** Kanalbalanse mellom felles (0) og individuell (1) tetthetsnormalisering. */
  channelBalance?: number;
  /** Valgfri D-logE-profil (anvendes etter 3x3-avblanding). */
  profile?: FilmProfileData | null;
  /** Eksakt geometri- og utsnittsregion (sirkler rundt speiling/oppretting). */
  region?: LinearAnalysisRegion;
}

const srgbToLinear = (v: number): number => {
  const x = Math.max(0, Math.min(1, v));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};

const linearToSrgb = (v: number): number => {
  const x = Math.max(0, Math.min(1, v));
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
};

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[idx]!;
}

/**
 * Bygger en nøytralbevarende (radsum = 1.0) 3x3 avblandingsmatrise for C-41 CMY-fargestoffer
 * under bredbåndet hvit LED. Ved `strength = 0` returneres eksakt identitetsmatrise.
 */
export function buildUnmixMatrix(strength: number): readonly [
  number, number, number,
  number, number, number,
  number, number, number,
] {
  const s = clamp(Number.isFinite(strength) ? strength : 0.55, 0, 1);
  // Moderat krysstale-kompensasjon (cyan->grønn/blå, magenta->blå, gul->grønn).
  // Rød/grønn/blå radsum er eksakt 1.0 så gråskala aldri får fargestikk!
  const m01 = -0.10 * s;
  const m02 = -0.02 * s;
  const m00 = 1.0 - m01 - m02;

  const m10 = -0.06 * s;
  const m12 = -0.08 * s;
  const m11 = 1.0 - m10 - m12;

  const m20 = -0.03 * s;
  const m21 = -0.12 * s;
  const m22 = 1.0 - m20 - m21;

  return [m00, m01, m02, m10, m11, m12, m20, m21, m22];
}

function resolveLinearBase(opts: PhysicsConversionOptions): [number, number, number] {
  if (opts.filmBaseLinear) {
    return [
      Math.max(1e-4, Number.isFinite(opts.filmBaseLinear[0]) ? opts.filmBaseLinear[0] : 1),
      Math.max(1e-4, Number.isFinite(opts.filmBaseLinear[1]) ? opts.filmBaseLinear[1] : 1),
      Math.max(1e-4, Number.isFinite(opts.filmBaseLinear[2]) ? opts.filmBaseLinear[2] : 1),
    ];
  }
  const s = opts.filmBaseSrgb ?? [255, 255, 255];
  return [
    Math.max(1e-4, srgbToLinear((Number(s[0]) || 255) / 255)),
    Math.max(1e-4, srgbToLinear((Number(s[1]) || 255) / 255)),
    Math.max(1e-4, srgbToLinear((Number(s[2]) || 255) / 255)),
  ];
}

/**
 * Konverterer lineær float32 RAW-negativ til positiv sRGB-ImageData med én enkel
 * slutt-kvantisering (ingen 8-bit mellomsteg).
 */
export function convertNegativePhysics(
  src: LinearRgb,
  opts: PhysicsConversionOptions = {},
): { image: ImageData; info: string } {
  const { width, height, data } = src;
  const nPx = width * height;
  if (nPx === 0 || data.length < nPx * 3) {
    throw new Error('Ugyldig lineær bildebuffer.');
  }

  const baseLin = resolveLinearBase(opts);
  const invBase: [number, number, number] = [1 / baseLin[0], 1 / baseLin[1], 1 / baseLin[2]];
  const unmix = buildUnmixMatrix(opts.unmixStrength ?? 0.55);
  const bal = clamp(opts.channelBalance ?? 0.65, 0, 1);
  const ev = clamp(Number.isFinite(opts.exposure ?? 0) ? (opts.exposure ?? 0) : 0, -4, 4);
  const gamma = clamp(Number.isFinite(opts.gamma ?? 1) ? (opts.gamma ?? 1) : 1, 0.4, 2.5);
  const invGamma = 1 / gamma;
  const prof = opts.profile ?? null;
  const region = opts.region;
  const mat = region?.matrix;
  const hw = width * 0.5;
  const hh = height * 0.5;

  // Steg 1: sample ren, avblandet analytisk tetthet (C, M, Y) strengt inne i aktiv filmrute.
  const step = Math.max(1, Math.floor(Math.sqrt(nPx / 18000)));
  const dSamples: [number[], number[], number[]] = [[], [], []];
  const dLuma: number[] = [];

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (region && mat) {
        const dx = x - hw;
        const dy = y - hh;
        const u = (mat.a * dx + mat.c * dy + mat.e) / region.outputWidth;
        const v = (mat.b * dx + mat.d * dy + mat.f) / region.outputHeight;
        const r = region.rect;
        if (u < r.x || u >= r.x + r.w || v < r.y || v >= r.y + r.h) continue;
      }
      const k = (y * width + x) * 3;
      const tR = Math.max(1e-5, data[k]! * invBase[0]);
      const tG = Math.max(1e-5, data[k + 1]! * invBase[1]);
      const tB = Math.max(1e-5, data[k + 2]! * invBase[2]);
      const rawR = Math.max(0, Math.min(D_MAX, Math.log(tR) * NEG_INV_LN10));
      const rawG = Math.max(0, Math.min(D_MAX, Math.log(tG) * NEG_INV_LN10));
      const rawB = Math.max(0, Math.min(D_MAX, Math.log(tB) * NEG_INV_LN10));
      const aR = Math.max(0, unmix[0] * rawR + unmix[1] * rawG + unmix[2] * rawB);
      const aG = Math.max(0, unmix[3] * rawR + unmix[4] * rawG + unmix[5] * rawB);
      const aB = Math.max(0, unmix[6] * rawR + unmix[7] * rawG + unmix[8] * rawB);
      dSamples[0].push(aR);
      dSamples[1].push(aG);
      dSamples[2].push(aB);
      dLuma.push(0.2126 * aR + 0.7152 * aG + 0.0722 * aB);
    }
  }

  // Fallback hvis ROI var for liten (f.eks. ekstremt lite testutsnitt)
  if (dLuma.length < 16) {
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const k = (y * width + x) * 3;
        const rawR = Math.max(0, Math.min(D_MAX, Math.log(Math.max(1e-5, data[k]! * invBase[0])) * NEG_INV_LN10));
        const rawG = Math.max(0, Math.min(D_MAX, Math.log(Math.max(1e-5, data[k + 1]! * invBase[1])) * NEG_INV_LN10));
        const rawB = Math.max(0, Math.min(D_MAX, Math.log(Math.max(1e-5, data[k + 2]! * invBase[2])) * NEG_INV_LN10));
        const aR = Math.max(0, unmix[0] * rawR + unmix[1] * rawG + unmix[2] * rawB);
        const aG = Math.max(0, unmix[3] * rawR + unmix[4] * rawG + unmix[5] * rawB);
        const aB = Math.max(0, unmix[6] * rawR + unmix[7] * rawG + unmix[8] * rawB);
        dSamples[0].push(aR);
        dSamples[1].push(aG);
        dSamples[2].push(aB);
        dLuma.push(0.2126 * aR + 0.7152 * aG + 0.0722 * aB);
      }
    }
  }

  dSamples[0].sort((a, b) => a - b);
  dSamples[1].sort((a, b) => a - b);
  dSamples[2].sort((a, b) => a - b);
  dLuma.sort((a, b) => a - b);

  // Robust hvitpunkt mot isolerte støvkorn/filmkantspiker (som i filmProfileEngine)
  const robustHi = (sorted: readonly number[]): number => {
    const p94 = percentile(sorted, 0.94);
    const p96 = percentile(sorted, 0.96);
    const p985 = percentile(sorted, 0.985);
    const p99 = percentile(sorted, 0.99);
    if (p99 - p96 > 0.35 || p985 - p94 > 0.5) return Math.min(p985, p96 + 0.08);
    return p985;
  };

  const sharedLo = percentile(dLuma, 0.01);
  const sharedHi = Math.max(sharedLo + 0.08, robustHi(dLuma));
  const loC: [number, number, number] = [0, 1, 2].map(
    (c) => sharedLo + bal * (percentile(dSamples[c]!, 0.01) - sharedLo),
  ) as [number, number, number];
  const hiC: [number, number, number] = [0, 1, 2].map(
    (c) => Math.max(loC[c]! + 0.08, sharedHi + bal * (robustHi(dSamples[c]!) - sharedHi)),
  ) as [number, number, number];

  // Steg 2: beregn felles log-H arbeidsområde hvis D-logE-profil er aktiv.
  const curves = prof ? ([prof.invDLogE.r, prof.invDLogE.g, prof.invDLogE.b] as const) : null;
  const dMaxProf: [number, number, number] = curves
    ? [
        curves[0][curves[0].length - 1]![0],
        curves[1][curves[1].length - 1]![0],
        curves[2][curves[2].length - 1]![0],
      ]
    : [1.8, 1.8, 1.8];

  // Ekte additiv log-eksponeringsskift for EV-slideren (+0.30103 log10 per steg).
  const evLogShift = ev * LOG10_2;

  // Beregn log-H-ankerpunkter for profilmodus (bevarer relative kanalskråninger).
  const hBounds: { lo: [number, number, number]; invSpan: [number, number, number] } | null = curves
    ? (() => {
        const lo: [number, number, number] = [0, 0, 0];
        const invSpan: [number, number, number] = [1, 1, 1];
        for (let c = 0; c < 3; c++) {
          const span = Math.max(0.08, hiC[c]! - loC[c]!);
          const scaleToProf = (0.76 * dMaxProf[c]!) / span;
          const hLo = lookupLogExposure(curves[c]!, 0.10 * dMaxProf[c]!);
          const hHi = Math.max(hLo + 0.15, lookupLogExposure(curves[c]!, 0.10 * dMaxProf[c]! + span * scaleToProf));
          lo[c] = hLo;
          invSpan[c] = 1 / (hHi - hLo);
        }
        return { lo, invSpan };
      })()
    : null;

  // Steg 3: kjør én sammenhengende float32-pipeline -> kun ÉN kvantisering til 8-bit Canvas!
  const out = new Uint8ClampedArray(nPx * 4);
  const invSpanLin: [number, number, number] = [
    1 / Math.max(0.08, hiC[0] - loC[0]),
    1 / Math.max(0.08, hiC[1] - loC[1]),
    1 / Math.max(0.08, hiC[2] - loC[2]),
  ];
  const linGain = Math.pow(2, ev);

  // Soft shadow toe in scene-linear light (~25/255 sRGB, keeps deep foliage open instead of pitch black)
  const BLACK_TOE = 0.010;
  // Soft shoulder in scene-linear light (smoothly compresses highlights above 0.72 without hard clip)
  const softShoulder = (x: number): number => {
    if (x <= 0.72) return Math.max(0, x);
    return 0.72 + 0.28 * (1 - Math.exp(-(x - 0.72) / 0.28));
  };
  const applyDisplayToeShoulder = (x: number): number => BLACK_TOE + (1 - BLACK_TOE) * softShoulder(x);

  for (let i = 0; i < nPx; i++) {
    const s = i * 3;
    const o = i * 4;
    const rawR = Math.max(0, Math.min(D_MAX, Math.log(Math.max(1e-5, data[s]! * invBase[0])) * NEG_INV_LN10));
    const rawG = Math.max(0, Math.min(D_MAX, Math.log(Math.max(1e-5, data[s + 1]! * invBase[1])) * NEG_INV_LN10));
    const rawB = Math.max(0, Math.min(D_MAX, Math.log(Math.max(1e-5, data[s + 2]! * invBase[2])) * NEG_INV_LN10));

    // Analytisk CMY-tetthet etter 3x3-avblanding
    const aR = Math.max(0, unmix[0] * rawR + unmix[1] * rawG + unmix[2] * rawB);
    const aG = Math.max(0, unmix[3] * rawR + unmix[4] * rawG + unmix[5] * rawB);
    const aB = Math.max(0, unmix[6] * rawR + unmix[7] * rawG + unmix[8] * rawB);

    let linR: number;
    let linG: number;
    let linB: number;

    if (curves && hBounds) {
      // Profilmodus: D-logE -> ekte additiv log-H EV -> scene-lineært lys (10^logH)
      // 0.80 log10 gir mykere, luftigere filmkontrast (~½ steg snillere enn 1.15).
      const LOG_SPAN = 0.80;
      const INV_SPAN_DEN = 1 / (Math.pow(10, LOG_SPAN) - 1);
      const mapProf = (a: number, c: number): number => {
        const span = Math.max(0.08, hiC[c]! - loC[c]!);
        const mappedD = clamp(0.10 * dMaxProf[c]! + ((a - loC[c]!) / span) * (0.76 * dMaxProf[c]!), 0, dMaxProf[c]!);
        const h = lookupLogExposure(curves[c]!, mappedD);
        // Normalisert relativ log-eksponering (0..1) + additiv EV-forskyvning
        const relH = (h - hBounds.lo[c]!) * hBounds.invSpan[c]! + evLogShift * hBounds.invSpan[c]!;
        const linear = Math.max(0, (Math.pow(10, clamp(relH * LOG_SPAN, -2.5, 2.2)) - 1) * INV_SPAN_DEN);
        return applyDisplayToeShoulder(linear);
      };
      linR = mapProf(aR, 0);
      linG = mapProf(aG, 1);
      linB = mapProf(aB, 2);
    } else {
      // Ren tetthet -> transmittans (eksp. i lineært lys) -> ekte EV-multiplikasjon i scene-lineært lys
      const LOG_SPAN = 0.80;
      const INV_SPAN_DEN = 1 / (Math.pow(10, LOG_SPAN) - 1);
      const mapLin = (a: number, c: number): number => {
        const normD = clamp((a - loC[c]!) * invSpanLin[c]!, 0, 1.35);
        const scene = Math.max(0, (Math.pow(10, normD * LOG_SPAN) - 1) * INV_SPAN_DEN);
        return applyDisplayToeShoulder(scene * linGain);
      };
      linR = mapLin(aR, 0);
      linG = mapLin(aG, 1);
      linB = mapLin(aB, 2);
    }

    // Lineær gamma FØR eksakt sRGB OETF (riktig domenerekkefølge!)
    const gR = Math.pow(Math.max(0, Math.min(1, linR)), invGamma);
    const gG = Math.pow(Math.max(0, Math.min(1, linG)), invGamma);
    const gB = Math.pow(Math.max(0, Math.min(1, linB)), invGamma);

    out[o] = Math.round(255 * linearToSrgb(gR));
    out[o + 1] = Math.round(255 * linearToSrgb(gG));
    out[o + 2] = Math.round(255 * linearToSrgb(gB));
    out[o + 3] = 255;
  }

  const label = prof ? `Fysikk v2 · ${prof.brand} ${prof.name}` : 'Fysikk v2 · Hybrid tetthet';
  const info = ` · ${label} (3×3 avbl. ${Math.round((opts.unmixStrength ?? 0.55) * 100)} %, bal. ${Math.round(bal * 100)} %, f32)`;
  return { image: new ImageData(out, width, height), info };
}
