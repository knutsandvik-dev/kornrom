/**
 * Fysikk v2 (Method G — hybrid fysisk negativkonvertering i ren float32).
 * Fase 2 (gratisvariant):
 *  1. Ingen 8-bit mellomsteg eller dobbel LUT-kvantisering.
 *  2. Full DOMMatrix LinearAnalysisRegion (utsnitt + rotasjon + speiling + oppretting).
 *  3. Valgfri flattbilde-korreksjon (flat-field grid) før Beer-Lambert tetthet D = -log10(I / B_lin).
 *  4. Filmspesifikk, nøytralbevarende 3x3 fargestoff-avblandingsmatrise (radsum = 1)
 *     beregnet fra CC BY 4.0 spektrale fargestoffkurver (OwlMightyCh/film-scan-calibration)
 *     med 5200K bredbåndet hvit LED og generisk Gaussisk Bayer-modell.
 *     MERK: Modellbasert spektral tilnærming — ikke en påstått kameraspesifikk ΔE2000-måling.
 *  5. Valgfri 2-punkts nøytralkalibrering (mørk + lys grå) som løser eksakte kanalhellinger
 *     og offset i analytisk CMY-tetthet for å fjerne fargekryss (grønn skygge / lilla høylys).
 *  6. Valgfri D-logE-kurve (CC BY 4.0-datablad) etter avblanding.
 *  7. Midttone-ankret kontrastkurve (relH=0.50 -> ~18% grått / ~120 sRGB), myk skyggetå (0.0008)
 *     og høylysskulder (0.70), ekte additiv EV i log-H og lineær gamma FØR eksakt sRGB OETF.
 */

import { lookupLogExposure, lookupLogExposureFlat, type FilmProfileData } from './filmProfileEngine';
import type { LinearAnalysisRegion, LinearRgb } from './negativeLinear';
import { analyzeSceneZones, type ZoneAnalysisResult } from './negativeZones';

const D_MAX = 4.0;
const NEG_INV_LN10 = -Math.LOG10E;
const SQRT10 = Math.sqrt(10); // -log10(sqrt(10)) === -0.5

export const BLACK_TOE = 0.0008;
const SHOULDER = 0.70;
const SHOULDER_SPAN = 1 - SHOULDER;
const LOG_SPAN = 0.96;
const INV_SPAN_DEN = 1 / (Math.pow(10, LOG_SPAN) - 1);
const MID_TARGET_LIN = 0.215;
const MID_RAW = (Math.pow(10, 0.5 * LOG_SPAN) - 1) * INV_SPAN_DEN;
const ANCHOR_POW = Math.log(MID_TARGET_LIN) / Math.log(MID_RAW);

  /** Normalisert flattbilde-rutenett (f.eks. 16x12) fra et tomt bilde av lyskilden. */
export interface FlatFieldGrid {
  width: number;
  height: number;
  /** Interleaved RGB normaliseringsfaktorer (center/peak ≈ 1.0, klemmet til [0.25, 2.0]). */
  rgb: readonly number[];
  /** Absolutt senter-kromatisitet / referanse-RGB fra lyskilden (bevarer fargetemperatur). */
  refRgb?: readonly [number, number, number];
}

/** 2-punkts nøytrale referanseprøver målt i rå lineær RGB (fra negativet før invertering). */
export interface NeutralPointPair {
  darkLinear: readonly [number, number, number];
  lightLinear: readonly [number, number, number];
}

/** Låste svart-/hvitpunkter i analytisk CMY-tetthet for konsistent eksponering over hele filmrullen. */
export interface LockedDensityAnchors {
  loC: readonly [number, number, number];
  hiC: readonly [number, number, number];
}

export type PhysicsBaseSource = 'sampled' | 'auto' | 'none';

export interface PhysicsConversionOptions {
  /** Filmbase i lineær float32 (0..∞). Hvis utelatt brukes sRGB `filmBaseSrgb`. */
  filmBaseLinear?: readonly [number, number, number];
  /** Fallback sRGB 0..255 dersom `filmBaseLinear` ikke finnes. */
  filmBaseSrgb?: readonly [number, number, number];
  /** Eksplisitt kilde for filmbase så klare/S&H-baser aldri overskrives av auto-p99.5. */
  baseSource?: PhysicsBaseSource;
  /** Eksponering i ekte log-eksponeringssteg (EV). */
  exposure?: number;
  /** Gamma i lineært lys (1.0 = uendret). */
  gamma?: number;
  /** Styrke på 3x3 fargestoff-avblanding (0 = ren 1D-tetthet, 1 = maks dempet spektralinvers). */
  unmixStrength?: number;
  /** Kanalbalanse mellom felles (0) og individuell (1) tetthetsnormalisering. */
  channelBalance?: number;
  /** Valgfri D-logE-profil (anvendes etter 3x3-avblanding; leverer også filmspesifikk 3x3-matrise). */
  profile?: FilmProfileData | null;
  /** Valgfritt flattbilde-rutenett for å fjerne vignettering og LED-fargegradienter. */
  flatField?: FlatFieldGrid | null;
  /** Valgfritt mørkt + lyst nøytralpunkt for å løse eksakt kanalhelling/offset. */
  neutralPair?: NeutralPointPair | null;
  /** Valgfrie låste svart-/hvitpunkter fra en referanserute på rullen. */
  lockedAnchors?: LockedDensityAnchors | null;
  /** Styrke (0..1) på mild Shades-of-Gray (Minkowski p=6) hvitbalanse i lineært lys (deaktiveres hvis soneanalyse er aktiv). */
  shadesOfGrayStrength?: number;
  /** Valgfri kameraspesifikk 3x3-matrise løst fra 24-felts ColorChecker. */
  colorCheckerMatrix?: Matrix3x3 | null;
  /** Styrke (0..1) på soneanalyse (fargekast vs. scenefarge + motlys-løft). */
  zoneStrength?: number;
  /** Soneoppløsning: '5x4' (standard) eller '8x6'. */
  zoneGrid?: '5x4' | '8x6';
  /** Beregn soneanalyse-data selv om styrken er 0 (brukes av «Vis soner»-overlegget). */
  computeZones?: boolean;
  /** Valgfri RGB-mellomtonejustering (-1..1 per kanal), matchende adjustRgbMidtones. */
  rgbMidtones?: readonly [number, number, number];
  /** Eksakt geometri- og utsnittsregion (sirkler rundt speiling/oppretting). */
  region?: LinearAnalysisRegion;
  /** Normalisert akserett ROI `[x, y, w, h]` i 0..1 (brukes når `region` ikke er gitt, speiler Rust `region`). */
  regionNorm?: readonly [number, number, number, number];
  /** Kilde-/arbeidsfargerom for lineær RAW-input: `'srgb'` (standard) eller `'rec2020'` (myk gamut-komprimering til lineær sRGB). */
  outputColor?: 'srgb' | 'rec2020';
  /** Valgfri callback for å fange lineær float32 RGB før `colorCheckerMatrix`, `finishLinearRgb`, `invGamma`, `BLACK_TOE` og `linearToSrgb`. */
  capturePreFinishLinear?: (rgb: Float32Array, width: number, height: number) => void;
}

export type Matrix3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

const srgbToLinear = (v: number): number => {
  const x = Math.max(0, Math.min(1, v));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
};

// Module-level 8192-entry linearly-interpolated Float32Array LUT above exact 12.92 * c toe (<= 0.0031308).
// Max error vs Math.pow across [0, 1] is ~0.0011 / 255 (< 0.05 / 255).
const SRGB_TOE = 0.0031308;
const SRGB_LUT_N = 8192;
const SRGB_INV_SPAN = (SRGB_LUT_N - 1) / (1 - SRGB_TOE);
const SRGB_OETF_LUT: Float32Array = (() => {
  const lut = new Float32Array(SRGB_LUT_N);
  const denom = SRGB_LUT_N - 1;
  const span = 1 - SRGB_TOE;
  for (let i = 0; i < SRGB_LUT_N; i++) {
    const x = SRGB_TOE + (i / denom) * span;
    lut[i] = 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  }
  return lut;
})();

export function linearToSrgb(v: number): number {
  if (!(v > 0)) return 0;
  if (v <= SRGB_TOE) return v * 12.92;
  if (v >= 1) return 1;
  const pos = (v - SRGB_TOE) * SRGB_INV_SPAN;
  const idx = pos | 0;
  const frac = pos - idx;
  const v0 = SRGB_OETF_LUT[idx]!;
  return v0 + (SRGB_OETF_LUT[idx + 1]! - v0) * frac;
}

/**
 * Eksakt 3x3-matrise fra lineær ITU-R BT.2020 (D65) RGB til lineær sRGB / BT.709 (D65).
 * Speiler `linear_rec2020_to_srgb_matrix` i `src-tauri/src/raw/mod.rs`.
 */
export function linearRec2020ToSrgbMatrix(r: number, g: number, b: number): [number, number, number] {
  return [
    1.660491002 * r - 0.587641139 * g - 0.072849863 * b,
    -0.124550475 * r + 1.132899897 * g - 0.008349423 * b,
    -0.018150763 * r - 0.100578898 * g + 1.118729661 * b,
  ];
}

function rec2020SoftGamutInto(
  r: number,
  g: number,
  b: number,
  out: Float64Array | [number, number, number],
): void {
  const sr = 1.660491002 * r - 0.587641139 * g - 0.072849863 * b;
  const sg = -0.124550475 * r + 1.132899897 * g - 0.008349423 * b;
  const sb = -0.018150763 * r - 0.100578898 * g + 1.118729661 * b;
  if (!Number.isFinite(sr) || !Number.isFinite(sg) || !Number.isFinite(sb)) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return;
  }
  const minC = Math.min(sr, sg, sb);
  if (minC >= 0) {
    out[0] = sr;
    out[1] = sg;
    out[2] = sb;
    return;
  }
  const y = Math.max(0, 0.2126 * sr + 0.7152 * sg + 0.0722 * sb);
  if (y <= 1e-6) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    return;
  }
  const t = Math.min(1, Math.max(0, y / (y - minC)));
  out[0] = Math.max(0, y + t * (sr - y));
  out[1] = Math.max(0, y + t * (sg - y));
  out[2] = Math.max(0, y + t * (sb - y));
}

/**
 * Konverterer lineær Rec.2020 (D65) RGB til lineær sRGB (D65) med luminansbevarende
 * myk gamut-komprimering så verdier utenfor sRGB-gamut ikke hard-klippes til 0.
 * Speiler `rec2020_linear_to_srgb_soft_gamut` i `src-tauri/src/develop/negative_engine.rs`.
 */
export function rec2020LinearToSrgbSoftGamut(r: number, g: number, b: number): [number, number, number] {
  const out: [number, number, number] = [0, 0, 0];
  rec2020SoftGamutInto(r, g, b, out);
  return out;
}

// Fast, IEEE-754 float32 mantissa LUT for -log10(t) clamped to [-0.5, D_MAX] (~1.8e-8 max density error).
// Guarded strictly to finite normal positive t in (1e-4, sqrt(10)) where -log10(t) lies inside (-0.5, 4.0).
const LOG10_2 = Math.LOG10E * Math.LN2;
const LOG_MANT_BITS = 11;
const LOG_MANT_SHIFT = 23 - LOG_MANT_BITS;
const LOG_MANT_MASK = (1 << LOG_MANT_SHIFT) - 1;
const LOG_MANT_INV = 1 / (1 << LOG_MANT_SHIFT);
const LOG10_MANT_LUT: Float32Array = (() => {
  const n = (1 << LOG_MANT_BITS) + 1;
  const lut = new Float32Array(n);
  const denom = 1 << LOG_MANT_BITS;
  for (let i = 0; i < n; i++) {
    lut[i] = Math.log10(1 + i / denom);
  }
  return lut;
})();
const LOG_F32_BUF = new Float32Array(1);
const LOG_I32_BUF = new Int32Array(LOG_F32_BUF.buffer);

function fastDensityNegLog10(t: number): number {
  if (!(t > 1e-4)) return D_MAX;
  if (t >= SQRT10) return -0.5;
  LOG_F32_BUF[0] = t;
  const bits = LOG_I32_BUF[0]!;
  const exp = ((bits >>> 23) & 0xff) - 127;
  const mant = bits & 0x7fffff;
  const idx = mant >>> LOG_MANT_SHIFT;
  const frac = (mant & LOG_MANT_MASK) * LOG_MANT_INV;
  const m0 = LOG10_MANT_LUT[idx]!;
  const d = -(exp * LOG10_2 + m0 + (LOG10_MANT_LUT[idx + 1]! - m0) * frac);
  return d < -0.5 ? -0.5 : d > D_MAX ? D_MAX : d;
}

// Module-level 8192-entry linearly-interpolated Float32Array LUT for ((10^u - 1) * INV_SPAN_DEN)^ANCHOR_POW
// on u in [0, 2.2] (~2.3e-6 max linear error), eliminating two Math.pow calls per channel per pixel.
const TONE_U_MAX = 2.2;
const TONE_LUT_N = 8192;
const TONE_INV_STEP = (TONE_LUT_N - 1) / TONE_U_MAX;
const TONE_ANCHORED_LUT: Float32Array = (() => {
  const lut = new Float32Array(TONE_LUT_N);
  const denom = TONE_LUT_N - 1;
  for (let i = 0; i < TONE_LUT_N; i++) {
    const u = (i / denom) * TONE_U_MAX;
    const raw = (Math.pow(10, u) - 1) * INV_SPAN_DEN;
    lut[i] = raw <= 0 ? 0 : Math.pow(raw, ANCHOR_POW);
  }
  return lut;
})();

function evalToneAnchoredFromU(u: number): number {
  if (!(u > 0)) return 0;
  if (u >= TONE_U_MAX) return TONE_ANCHORED_LUT[TONE_LUT_N - 1]!;
  const pos = u * TONE_INV_STEP;
  const idx = pos | 0;
  const frac = pos - idx;
  const v0 = TONE_ANCHORED_LUT[idx]!;
  return v0 + (TONE_ANCHORED_LUT[idx + 1]! - v0) * frac;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[idx]!;
}

/**
 * Bygger et kompakt flattbilde-rutenett (16x12) fra et lineært bilde av selve lyskilden.
 * Returnerer null hvis bildet er ugyldig eller for mørkt.
 */
export function buildFlatFieldGrid(src: LinearRgb, gridW = 16, gridH = 12): FlatFieldGrid | null {
  if (src.width < 4 || src.height < 4 || src.data.length < src.width * src.height * 3) return null;
  const gw = Math.max(4, Math.min(32, Math.round(gridW)));
  const gh = Math.max(4, Math.min(32, Math.round(gridH)));
  const sums = new Float64Array(gw * gh * 3);
  const counts = new Uint32Array(gw * gh);

  const stepX = Math.max(1, Math.floor(src.width / (gw * 12)));
  const stepY = Math.max(1, Math.floor(src.height / (gh * 12)));
  for (let y = 0; y < src.height; y += stepY) {
    const gy = Math.min(gh - 1, Math.floor((y / src.height) * gh));
    for (let x = 0; x < src.width; x += stepX) {
      const gx = Math.min(gw - 1, Math.floor((x / src.width) * gw));
      const si = (y * src.width + x) * 3;
      const gi = gy * gw + gx;
      sums[gi * 3] += Math.max(0, src.data[si]!);
      sums[gi * 3 + 1] += Math.max(0, src.data[si + 1]!);
      sums[gi * 3 + 2] += Math.max(0, src.data[si + 2]!);
      counts[gi] += 1;
    }
  }

  const avg = new Float32Array(gw * gh * 3);
  const centerR: number[] = [];
  const centerG: number[] = [];
  const centerB: number[] = [];
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const gi = gy * gw + gx;
      const cnt = Math.max(1, counts[gi]!);
      const r = sums[gi * 3]! / cnt;
      const g = sums[gi * 3 + 1]! / cnt;
      const b = sums[gi * 3 + 2]! / cnt;
      avg[gi * 3] = r;
      avg[gi * 3 + 1] = g;
      avg[gi * 3 + 2] = b;
      const isCenter = gx >= Math.floor(gw * 0.25) && gx < Math.ceil(gw * 0.75) && gy >= Math.floor(gh * 0.25) && gy < Math.ceil(gh * 0.75);
      if (isCenter) {
        centerR.push(r);
        centerG.push(g);
        centerB.push(b);
      }
    }
  }
  const mean = (arr: number[]): number => arr.reduce((a, b) => a + b, 0) / Math.max(1, arr.length);
  const refR = mean(centerR);
  const refG = mean(centerG);
  const refB = mean(centerB);
  if (!Number.isFinite(refR) || !Number.isFinite(refG) || !Number.isFinite(refB) || Math.min(refR, refG, refB) < 1e-4) {
    return null;
  }

  const rgb: number[] = new Array(gw * gh * 3);
  for (let i = 0; i < gw * gh; i++) {
    // Lagre relativ respons (1.0 i midten, < 1.0 i mørkere hjørner) — deles på ved korreksjon.
    rgb[i * 3] = Number(clamp(avg[i * 3]! / refR, 0.3, 2.0).toFixed(4));
    rgb[i * 3 + 1] = Number(clamp(avg[i * 3 + 1]! / refG, 0.3, 2.0).toFixed(4));
    rgb[i * 3 + 2] = Number(clamp(avg[i * 3 + 2]! / refB, 0.3, 2.0).toFixed(4));
  }
  return { width: gw, height: gh, rgb, refRgb: [refR, refG, refB] };
}

/** Allokeringsfritt bilineært oppslag i flattbilde-rutenettet for normalisert posisjon (u, v) ∈ [0, 1] (celle-sentrert). */
function sampleFlatFieldInto(grid: FlatFieldGrid, u: number, v: number, dst: Float64Array): void {
  if (grid.width < 2 || grid.height < 2 || grid.rgb.length < grid.width * grid.height * 3) {
    dst[0] = 1;
    dst[1] = 1;
    dst[2] = 1;
    return;
  }
  const fx = clamp(u * grid.width - 0.5, 0, grid.width - 1);
  const fy = clamp(v * grid.height - 0.5, 0, grid.height - 1);
  const x0 = fx | 0;
  const y0 = fy | 0;
  const x1 = x0 + 1 < grid.width ? x0 + 1 : grid.width - 1;
  const y1 = y0 + 1 < grid.height ? y0 + 1 : grid.height - 1;
  const tx = fx - x0;
  const ty = fy - y0;
  const omtX = 1 - tx;
  const omtY = 1 - ty;
  const i00 = (y0 * grid.width + x0) * 3;
  const i10 = (y0 * grid.width + x1) * 3;
  const i01 = (y1 * grid.width + x0) * 3;
  const i11 = (y1 * grid.width + x1) * 3;
  const g = grid.rgb;
  const r = (g[i00]! * omtX + g[i10]! * tx) * omtY + (g[i01]! * omtX + g[i11]! * tx) * ty;
  const gr = (g[i00 + 1]! * omtX + g[i10 + 1]! * tx) * omtY + (g[i01 + 1]! * omtX + g[i11 + 1]! * tx) * ty;
  const b = (g[i00 + 2]! * omtX + g[i10 + 2]! * tx) * omtY + (g[i01 + 2]! * omtX + g[i11 + 2]! * tx) * ty;
  dst[0] = Number.isFinite(r) ? (r > 0.25 ? r : 0.25) : 1;
  dst[1] = Number.isFinite(gr) ? (gr > 0.25 ? gr : 0.25) : 1;
  dst[2] = Number.isFinite(b) ? (b > 0.25 ? b : 0.25) : 1;
}

/**
 * Bygger en nøytralbevarende (radsum = 1.0) 3x3 avblandingsmatrise.
 * Hvis en filmspesifikk CC BY 4.0 spektralmatrise (`stockUnmix`) gis, blandes denne
 * konservativt inn med identitetsmatrisen (`eff = strength * 0.48`) for å unngå støyforsterkning.
 * Ved `strength = 0` returneres eksakt identitetsmatrise.
 */
export function buildUnmixMatrix(strength: number, stockUnmix?: Matrix3x3 | null): Matrix3x3 {
  const s = clamp(Number.isFinite(strength) ? strength : 0.5, 0, 1);
  if (s <= 1e-6) return [1, 0, 0, 0, 1, 0, 0, 0, 1];

  if (stockUnmix && stockUnmix.length === 9 && stockUnmix.every((v) => Number.isFinite(v))) {
    // Dempet blanding (maks ~48%) gir tydelig filmspesifikk separasjon uten å blåse opp støy/høylyskant.
    const w = s * 0.48;
    const out = [0, 0, 0, 0, 0, 0, 0, 0, 0];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const id = r === c ? 1 : 0;
        out[r * 3 + c] = id * (1 - w) + stockUnmix[r * 3 + c]! * w;
      }
      // Eksakt radsum = 1.0
      const sum = out[r * 3]! + out[r * 3 + 1]! + out[r * 3 + 2]!;
      if (Math.abs(sum) > 1e-6) {
        out[r * 3] /= sum;
        out[r * 3 + 1] /= sum;
        out[r * 3 + 2] /= sum;
      }
    }
    return out as unknown as Matrix3x3;
  }

  // Fallback for «Nøytral» (generisk konservativ CMY-krysstale-kompensasjon)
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
  const ch = (v: number): number => {
    const n = Number(v);
    return Number.isFinite(n) ? clamp(n, 0, 255) : 255;
  };
  return [
    Math.max(1e-4, srgbToLinear(ch(s[0]) / 255)),
    Math.max(1e-4, srgbToLinear(ch(s[1]) / 255)),
    Math.max(1e-4, srgbToLinear(ch(s[2]) / 255)),
  ];
}

/**
 * Løser eksakt 2-punkts affin kanalkorreksjon `a' = slope[c] * a + offset[c]`
 * i signert analytisk CMY-tetthet slik at både mørk og lys nøytralprøve får R = G = B.
 */
function solveTwoPointNeutral(
  pair: NeutralPointPair | null | undefined,
  invBase: readonly [number, number, number],
  unmix: Matrix3x3,
): { slope: [number, number, number]; offset: [number, number, number] } | null {
  if (!pair) return null;
  const toA = (rgb: readonly [number, number, number]): [number, number, number] => {
    const s = (v: number, ib: number): number => {
      const n = Number.isFinite(v) ? v : 0;
      return clamp(Math.log(Math.max(1e-5, n * ib)) * NEG_INV_LN10, -0.5, D_MAX);
    };
    const r = s(rgb[0], invBase[0]);
    const g = s(rgb[1], invBase[1]);
    const b = s(rgb[2], invBase[2]);
    // Keep signed analytical density (no premature max(0, ...) clip).
    return [
      unmix[0] * r + unmix[1] * g + unmix[2] * b,
      unmix[3] * r + unmix[4] * g + unmix[5] * b,
      unmix[6] * r + unmix[7] * g + unmix[8] * b,
    ];
  };
  const d1 = toA(pair.darkLinear);
  const d2 = toA(pair.lightLinear);
  // Equal-weight mean in optical density space (Rec.709 weights are for linear radiance, not log D).
  const ref1 = (d1[0] + d1[1] + d1[2]) / 3;
  const ref2 = (d2[0] + d2[1] + d2[2]) / 3;
  const refSpan = ref2 - ref1;
  if (!Number.isFinite(refSpan) || Math.abs(refSpan) < 0.08) return null;

  const slope: [number, number, number] = [1, 1, 1];
  const offset: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const chSpan = d2[c]! - d1[c]!;
    if (!Number.isFinite(chSpan) || Math.abs(chSpan) < 0.04) return null;
    slope[c] = clamp(refSpan / chSpan, 0.65, 1.5);
    offset[c] = clamp(ref1 - slope[c]! * d1[c]!, -0.5, 0.5);
  }
  return { slope, offset };
}

/**
 * Konverterer lineær float32 RAW-negativ til positiv sRGB-ImageData med én enkel
 * slutt-kvantisering (ingen 8-bit mellomsteg).
 */
function isUnmeasuredBase(base: readonly [number, number, number]): boolean {
  const maxC = Math.max(base[0], base[1], base[2]);
  const minC = Math.min(base[0], base[1], base[2]);
  const neutralNearWhite = maxC > 0.85 && maxC - minC < 0.04;
  const invalidDark = maxC < 0.02 || !Number.isFinite(maxC) || !Number.isFinite(minC);
  return neutralNearWhite || invalidDark;
}

/**
 * Når filmbasen er umålt (nøytral [255,255,255]), estimer per-kanal Dmin (99.5 % persentil)
 * fra bildet selv slik at C-41-oransjemasken ikke slår ut som neonturkis/grønn.
 */
function estimateAutoLinearBase(
  src: LinearRgb,
  region?: LinearAnalysisRegion,
  regionNorm?: readonly [number, number, number, number],
): [number, number, number] | null {
  const { width, height, data } = src;
  const nPx = width * height;
  if (nPx < 16 || data.length < nPx * 3) return null;
  const mat = region?.matrix;
  const hw = width * 0.5;
  const hh = height * 0.5;
  const wDenom = Math.max(1, width - 1);
  const hDenom = Math.max(1, height - 1);
  const step = Math.max(1, Math.floor(Math.sqrt(nPx / 12000)));
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (region && mat) {
        const dx = x - hw;
        const dy = y - hh;
        const u = (mat.a * dx + mat.c * dy + mat.e) / region.outputWidth;
        const v = (mat.b * dx + mat.d * dy + mat.f) / region.outputHeight;
        const r = region.rect;
        if (u < r.x || u >= r.x + r.w || v < r.y || v >= r.y + r.h) continue;
      } else if (regionNorm) {
        const u = x / wDenom;
        const v = y / hDenom;
        if (u < regionNorm[0] || u >= regionNorm[0] + regionNorm[2] || v < regionNorm[1] || v >= regionNorm[1] + regionNorm[3]) continue;
      }
      const k = (y * width + x) * 3;
      const rv = data[k]!;
      const gv = data[k + 1]!;
      const bv = data[k + 2]!;
      if (Number.isFinite(rv) && Number.isFinite(gv) && Number.isFinite(bv) && rv >= 0 && gv >= 0 && bv >= 0) {
        const maxC = Math.max(rv, gv, bv);
        const minC = Math.min(rv, gv, bv);
        // Skip dead black holder borders and neutral bare-backlight white sprocket leaks.
        if (maxC <= 0.008) continue;
        if (minC > 0.90 && maxC - minC < 0.10) continue;
        rs.push(Math.max(1e-4, rv));
        gs.push(Math.max(1e-4, gv));
        bs.push(Math.max(1e-4, bv));
      }
    }
  }
  if (rs.length < 16) return null;
  rs.sort((a, b) => a - b);
  gs.sort((a, b) => a - b);
  bs.sort((a, b) => a - b);
  const br = percentile(rs, 0.995);
  const bg = percentile(gs, 0.995);
  const bb = percentile(bs, 0.995);
  // Bruk auto-base når bildet faktisk har synlig fargemaske / avvik fra nøytral (unngår å ødelegge S/H).
  const maxB = Math.max(br, bg, bb);
  const minB = Math.min(br, bg, bb);
  if (maxB < 0.02 || maxB - minB < 0.03) return null;
  return [Math.max(1e-4, br), Math.max(1e-4, bg), Math.max(1e-4, bb)];
}

export function convertNegativePhysics(
  src: LinearRgb,
  opts: PhysicsConversionOptions = {},
): { image: ImageData; info: string; anchors: LockedDensityAnchors; zoneAnalysis: ZoneAnalysisResult | null } {
  const { width, height, data } = src;
  const nPx = width * height;
  if (nPx === 0 || data.length < nPx * 3) {
    throw new Error('Ugyldig lineær bildebuffer.');
  }

  let baseLin = resolveLinearBase(opts);
  let usedAutoBase = false;
  if (opts.baseSource === 'none') {
    baseLin = [1, 1, 1];
  } else if (opts.baseSource === 'auto' || (opts.baseSource === undefined && isUnmeasuredBase(baseLin))) {
    const auto = estimateAutoLinearBase(src, opts.region, opts.regionNorm);
    if (auto) {
      baseLin = auto;
      usedAutoBase = true;
    }
  }
  const invBase: [number, number, number] = [1 / baseLin[0], 1 / baseLin[1], 1 / baseLin[2]];
  const prof = opts.profile ?? null;
  const unmix = buildUnmixMatrix(opts.unmixStrength ?? 0.38, prof?.unmixMatrix ?? null);
  const neutralFit = solveTwoPointNeutral(opts.neutralPair, invBase, unmix);
  // Hvis 2-punkts nøytral er aktiv, reduser individuell auto-strekk så vi ikke ødelegger løsningen!
  const requestedBal = neutralFit ? 0.0 : clamp(opts.channelBalance ?? 0.55, 0, 1);
  const ev = clamp(Number.isFinite(opts.exposure ?? 0) ? (opts.exposure ?? 0) : 0, -4, 4);
  const gamma = clamp(Number.isFinite(opts.gamma ?? 1) ? (opts.gamma ?? 1) : 1, 0.4, 2.5);
  const invGamma = 1 / gamma;
  const useRec2020 = opts.outputColor === 'rec2020';
  const flatField = opts.flatField ?? null;
  const region = opts.region;
  const regionNorm = opts.regionNorm && opts.regionNorm.length === 4 && opts.regionNorm.every((v) => Number.isFinite(v))
    ? opts.regionNorm
    : undefined;
  const mat = region?.matrix;
  const hw = width * 0.5;
  const hh = height * 0.5;
  const wDenom = Math.max(1, width - 1);
  const hDenom = Math.max(1, height - 1);
  const inRegion = (x: number, y: number): boolean => {
    if (region && mat) {
      const dx = x - hw;
      const dy = y - hh;
      const u = (mat.a * dx + mat.c * dy + mat.e) / region.outputWidth;
      const v = (mat.b * dx + mat.d * dy + mat.f) / region.outputHeight;
      const r = region.rect;
      return u >= r.x && u < r.x + r.w && v >= r.y && v < r.y + r.h;
    }
    if (regionNorm) {
      const u = x / wDenom;
      const v = y / hDenom;
      return u >= regionNorm[0] && u < regionNorm[0] + regionNorm[2] && v >= regionNorm[1] && v < regionNorm[1] + regionNorm[3];
    }
    return true;
  };

  const ib0 = invBase[0];
  const ib1 = invBase[1];
  const ib2 = invBase[2];
  const u00 = unmix[0], u01 = unmix[1], u02 = unmix[2];
  const u10 = unmix[3], u11 = unmix[4], u12 = unmix[5];
  const u20 = unmix[6], u21 = unmix[7], u22 = unmix[8];
  const hasNeutralFit = neutralFit !== null;
  const nfS0 = neutralFit ? neutralFit.slope[0] : 1;
  const nfS1 = neutralFit ? neutralFit.slope[1] : 1;
  const nfS2 = neutralFit ? neutralFit.slope[2] : 1;
  const nfO0 = neutralFit ? neutralFit.offset[0] : 0;
  const nfO1 = neutralFit ? neutralFit.offset[1] : 0;
  const nfO2 = neutralFit ? neutralFit.offset[2] : 0;

  // Scratch buffers allocated ONCE per call so subsampling & pixel loops perform 0 heap allocations.
  const ffScratch = new Float64Array(3);
  const aScratch = new Float64Array(3);

  const tFloor: [number, number, number] = [0, 0, 0];
  let hasTFloor = false;

  const readAnalyticalInto = (x: number, y: number, idx3: number, dst: Float64Array): void => {
    const v0 = data[idx3]!;
    const v1 = data[idx3 + 1]!;
    const v2 = data[idx3 + 2]!;
    const s0 = v0 > 0 && v0 < Infinity ? v0 : 0;
    const s1 = v1 > 0 && v1 < Infinity ? v1 : 0;
    const s2 = v2 > 0 && v2 < Infinity ? v2 : 0;
    let t0 = s0 * ib0;
    let t1 = s1 * ib1;
    let t2 = s2 * ib2;
    if (flatField) {
      sampleFlatFieldInto(flatField, x / wDenom, y / hDenom, ffScratch);
      t0 = (s0 / ffScratch[0]!) * ib0;
      t1 = (s1 / ffScratch[1]!) * ib1;
      t2 = (s2 / ffScratch[2]!) * ib2;
    }
    if (hasTFloor) {
      if (t0 < tFloor[0]) t0 = tFloor[0];
      if (t1 < tFloor[1]) t1 = tFloor[1];
      if (t2 < tFloor[2]) t2 = tFloor[2];
    }
    const rawR = fastDensityNegLog10(t0);
    const rawG = fastDensityNegLog10(t1);
    const rawB = fastDensityNegLog10(t2);

    // Keep signed analytical density through unmix & neutralFit to preserve saturated hues near Dmin.
    let aR = u00 * rawR + u01 * rawG + u02 * rawB;
    let aG = u10 * rawR + u11 * rawG + u12 * rawB;
    let aB = u20 * rawR + u21 * rawG + u22 * rawB;

    if (hasNeutralFit) {
      aR = nfS0 * aR + nfO0;
      aG = nfS1 * aG + nfO1;
      aB = nfS2 * aB + nfO2;
    }
    dst[0] = aR;
    dst[1] = aG;
    dst[2] = aB;
  };

  // Steg 1: sample ren, avblandet analytisk tetthet (C, M, Y) strengt inne i aktiv filmrute.
  const step = Math.max(1, Math.floor(Math.sqrt(nPx / 18000)));
  const roiCoords: number[] = [];
  const posT: [number[], number[], number[]] = [[], [], []];
  const zeroCnt: [number, number, number] = [0, 0, 0];
  let roiSampleTotal = 0;

  const collectRoi = (ignoreRegion: boolean): void => {
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        if (!ignoreRegion && !inRegion(x, y)) continue;
        const idx3 = (y * width + x) * 3;
        roiCoords.push(x, y, idx3);
        roiSampleTotal++;
        const v0 = data[idx3]!;
        const v1 = data[idx3 + 1]!;
        const v2 = data[idx3 + 2]!;
        const s0 = v0 > 0 && v0 < Infinity ? v0 : 0;
        const s1 = v1 > 0 && v1 < Infinity ? v1 : 0;
        const s2 = v2 > 0 && v2 < Infinity ? v2 : 0;
        let t0 = s0 * ib0, t1 = s1 * ib1, t2 = s2 * ib2;
        if (flatField) {
          sampleFlatFieldInto(flatField, x / wDenom, y / hDenom, ffScratch);
          t0 = (s0 / ffScratch[0]!) * ib0;
          t1 = (s1 / ffScratch[1]!) * ib1;
          t2 = (s2 / ffScratch[2]!) * ib2;
        }
        if (t0 <= 5e-4) zeroCnt[0]++; else posT[0].push(t0);
        if (t1 <= 5e-4) zeroCnt[1]++; else posT[1].push(t1);
        if (t2 <= 5e-4) zeroCnt[2]++; else posT[2].push(t2);
      }
    }
  };
  collectRoi(false);
  if (roiSampleTotal < 16) {
    roiCoords.length = 0;
    roiSampleTotal = 0;
    zeroCnt[0] = zeroCnt[1] = zeroCnt[2] = 0;
    posT[0].length = posT[1].length = posT[2].length = 0;
    collectRoi(true);
  }

  // Per-channel sensor black-floor clipping recovery (prevents 0.0 -> D_MAX spikes causing neon electric blue shadows).
  const collapsedCh: [boolean, boolean, boolean] = [false, false, false];
  const severeCollapsed: [boolean, boolean, boolean] = [false, false, false];
  if (roiSampleTotal >= 32) {
    for (let c = 0; c < 3; c++) {
      const zeroFrac = zeroCnt[c]! / roiSampleTotal;
      if (zeroFrac >= 0.40) {
        // Severely starved channel (e.g. DSCF0134.RAF where >=40..100% of Blue clips <= 5e-4):
        // cap tFloor tightly and prevent cyan/blue haze even if <16 positive samples exist.
        if (posT[c]!.length >= 16) {
          posT[c]!.sort((a, b) => a - b);
          tFloor[c] = clamp(percentile(posT[c]!, 0.02) * 0.72, 1e-4, 0.008);
        } else {
          tFloor[c] = 0.003;
        }
        hasTFloor = true;
        collapsedCh[c] = true;
        severeCollapsed[c] = true;
      } else if (zeroFrac >= 0.015 && posT[c]!.length >= 16) {
        posT[c]!.sort((a, b) => a - b);
        const p02 = percentile(posT[c]!, 0.02);
        const tf = clamp(p02 * 0.72, 1e-4, 0.04);
        if (tf > 1.2e-4) {
          tFloor[c] = tf;
          hasTFloor = true;
        }
        collapsedCh[c] = true;
      }
    }
  }

  const dSamples: [number[], number[], number[]] = [[], [], []];
  const dLuma: number[] = [];
  for (let i = 0; i < roiCoords.length; i += 3) {
    readAnalyticalInto(roiCoords[i]!, roiCoords[i + 1]!, roiCoords[i + 2]!, aScratch);
    const aR = aScratch[0]!;
    const aG = aScratch[1]!;
    const aB = aScratch[2]!;
    dSamples[0].push(aR);
    dSamples[1].push(aG);
    dSamples[2].push(aB);
    // Equal-weight mean in optical density space (Rec.709 weights are for linear radiance).
    dLuma.push((aR + aG + aB) / 3);
  }

  dSamples[0].sort((a, b) => a - b);
  dSamples[1].sort((a, b) => a - b);
  dSamples[2].sort((a, b) => a - b);
  dLuma.sort((a, b) => a - b);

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
  const rawLoC: [number, number, number] = [
    percentile(dSamples[0], 0.01),
    percentile(dSamples[1], 0.01),
    percentile(dSamples[2], 0.01),
  ];
  // Sikkerhetsnett mot kollaps av én kanal (neonturkis/grønn) hvis filmbase mangler eller bommer på masken.
  const floorSpread = Math.max(...rawLoC) - Math.min(...rawLoC);
  let safeBal = neutralFit
    ? 0.0
    : floorSpread > 0.25
      ? Math.max(requestedBal, clamp((floorSpread - 0.25) / 0.30, 0, 1) * 0.92)
      : requestedBal;
  const lockedValid = opts.lockedAnchors
    && opts.lockedAnchors.loC.every((v) => Number.isFinite(v))
    && opts.lockedAnchors.hiC.every((v) => Number.isFinite(v))
    ? opts.lockedAnchors
    : null;
  const locked = lockedValid;
  // Proportional per-channel highlight balance matching shadow balance, plus highlight-spread safety floor
  // and black-floor-starvation span clamp so collapsed Blue/Red does not blow up into neon spikes.
  const rawHiArr: [number, number, number] = [
    robustHi(dSamples[0]!),
    robustHi(dSamples[1]!),
    robustHi(dSamples[2]!),
  ];
  if (hasTFloor) {
    const healthySpans: number[] = [];
    for (let c = 0; c < 3; c++) {
      if (!collapsedCh[c]) healthySpans.push(Math.max(0.08, rawHiArr[c]! - rawLoC[c]!));
    }
    if (healthySpans.length >= 1) {
      healthySpans.sort((a, b) => a - b);
      const medSpan = healthySpans[healthySpans.length >> 1]!;
      for (let c = 0; c < 3; c++) {
        if (collapsedCh[c]) {
          rawHiArr[c] = Math.min(rawHiArr[c]!, rawLoC[c]! + medSpan * (severeCollapsed[c] ? 1.12 : 1.25));
        }
      }
    }
  }
  const hiSpread = Math.max(...rawHiArr) - Math.min(...rawHiArr);
  const hiFloor = safeBal > 0.05 && hiSpread > 0.35
    ? clamp((hiSpread - 0.35) / 0.45, 0, 1) * 0.96
    : 0;
  // When film base is unmeasured (`baseSource === 'none'`) and auto balance is active, align channels only
  // proportionally above spread > 0.35 so well-balanced borderless negatives aren't forced to 0.85..0.98.
  const maxSpread = Math.max(floorSpread, hiSpread);
  const unmeasuredBoost = !neutralFit && opts.baseSource === 'none' && requestedBal >= 0.45 && maxSpread > 0.35
    ? Math.max(requestedBal, clamp((maxSpread - 0.35) / 0.45, 0, 1) * 0.92)
    : 0;
  // Detect severely compressed/faded dye layers (e.g. aged BlueNeg 0.20 dex vs 0.63 dex, spanRatio >= 1.50)
  // so neutral white clouds don't stay stuck 1+ stop too yellow/green when D-min base is neutral.
  const span0 = Math.max(0.08, rawHiArr[0]! - rawLoC[0]!);
  const span1 = Math.max(0.08, rawHiArr[1]! - rawLoC[1]!);
  const span2 = Math.max(0.08, rawHiArr[2]! - rawLoC[2]!);
  const spanRatio = Math.max(span0, span1, span2) / Math.min(span0, span1, span2);
  const spanBoost = !neutralFit && requestedBal > 0.05 && spanRatio > 1.50
    ? clamp((spanRatio - 1.50) / 0.55, 0, 1) * 0.94
    : 0;
  safeBal = neutralFit ? 0.0 : Math.max(safeBal, unmeasuredBoost, spanBoost);
  const hiBal = neutralFit ? 0.0 : Math.max(safeBal * 0.92, hiFloor, unmeasuredBoost, spanBoost);
  const loC: [number, number, number] = locked
    ? [locked.loC[0], locked.loC[1], locked.loC[2]]
    : ([0, 1, 2].map((c) => sharedLo + safeBal * (rawLoC[c]! - sharedLo)) as [number, number, number]);
  const hiC: [number, number, number] = locked
    ? [Math.max(locked.loC[0] + 0.08, locked.hiC[0]), Math.max(locked.loC[1] + 0.08, locked.hiC[1]), Math.max(locked.loC[2] + 0.08, locked.hiC[2])]
    : ([0, 1, 2].map((c) => Math.max(loC[c]! + 0.08, sharedHi + hiBal * (rawHiArr[c]! - sharedHi))) as [number, number, number]);

  // Steg 2: beregn felles log-H arbeidsområde hvis D-logE-profil er aktiv.
  const curves = prof
    && prof.invDLogE.r.length >= 2
    && prof.invDLogE.g.length >= 2
    && prof.invDLogE.b.length >= 2
    ? ([prof.invDLogE.r, prof.invDLogE.g, prof.invDLogE.b] as const)
    : null;
  const rawDMax = prof?.invDLogE.dMax ?? prof?.dMax;
  const pickDMax = (explicit: number | undefined, curve: readonly [number, number][]): number =>
    typeof explicit === 'number' && Number.isFinite(explicit) && explicit > 0
      ? explicit
      : curve[curve.length - 1]![0];
  const dMaxProf: [number, number, number] = curves
    ? [
        pickDMax(rawDMax?.r, curves[0]),
        pickDMax(rawDMax?.g, curves[1]),
        pickDMax(rawDMax?.b, curves[2]),
      ]
    : [1.8, 1.8, 1.8];

  // Flatten active curves once into contiguous Float32Arrays to avoid tuple array pointer chasing in hot loops.
  const flatCurves: readonly [
    { d: Float32Array; h: Float32Array },
    { d: Float32Array; h: Float32Array },
    { d: Float32Array; h: Float32Array },
  ] | null = curves
    ? ([0, 1, 2].map((c) => {
        const srcC = curves[c]!;
        const dArr = new Float32Array(srcC.length);
        const hArr = new Float32Array(srcC.length);
        for (let k = 0; k < srcC.length; k++) {
          dArr[k] = srcC[k]![0];
          hArr[k] = srcC[k]![1];
        }
        return { d: dArr, h: hArr };
      }) as unknown as [
        { d: Float32Array; h: Float32Array },
        { d: Float32Array; h: Float32Array },
        { d: Float32Array; h: Float32Array },
      ])
    : null;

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

  // Steg 3: midttone-ankret kontrastkurve (relH = 0.50 -> 0.215 lineært) med dyp BLACK_TOE=0.0008.
  // EV (`2^ev`) og `invGamma` påføres UTENFOR ANCHOR_POW og FØR BLACK_TOE så svartpunktet ikke løftes!
  // Steg 4: kjør én sammenhengende float32-pipeline (0 heap-allokeringer inne i pikselløkkene!) -> WB -> ColorChecker -> finish -> gamma -> BLACK_TOE -> sRGB!
  const out = new Uint8ClampedArray(nPx * 4);
  const lo0 = loC[0], lo1 = loC[1], lo2 = loC[2];
  const invSpanLin0 = 1 / Math.max(0.08, hiC[0] - lo0);
  const invSpanLin1 = 1 / Math.max(0.08, hiC[1] - lo1);
  const invSpanLin2 = 1 / Math.max(0.08, hiC[2] - lo2);
  const linGain = Math.pow(2, ev);

  const hasProfileCurves = flatCurves !== null && hBounds !== null;
  const fc0D = flatCurves ? flatCurves[0].d : null;
  const fc0H = flatCurves ? flatCurves[0].h : null;
  const fc1D = flatCurves ? flatCurves[1].d : null;
  const fc1H = flatCurves ? flatCurves[1].h : null;
  const fc2D = flatCurves ? flatCurves[2].d : null;
  const fc2H = flatCurves ? flatCurves[2].h : null;
  const dm0 = dMaxProf[0], dm1 = dMaxProf[1], dm2 = dMaxProf[2];
  const pBase0 = 0.10 * dm0, pBase1 = 0.10 * dm1, pBase2 = 0.10 * dm2;
  const pScale0 = 0.76 * dm0 * invSpanLin0;
  const pScale1 = 0.76 * dm1 * invSpanLin1;
  const pScale2 = 0.76 * dm2 * invSpanLin2;
  const hLo0 = hBounds ? hBounds.lo[0] : 0;
  const hLo1 = hBounds ? hBounds.lo[1] : 0;
  const hLo2 = hBounds ? hBounds.lo[2] : 0;
  const hInv0 = hBounds ? hBounds.invSpan[0] : 1;
  const hInv1 = hBounds ? hBounds.invSpan[1] : 1;
  const hInv2 = hBounds ? hBounds.invSpan[2] : 1;

  // Build 4096-entry linearly-interpolated Float32Array LUTs per channel when a D-logE profile is active
  // (~0.25 ms setup, < 3e-6 error, eliminates 11.5M binary-search + closure calls at 2400x1600).
  const PROF_LUT_N = 4096;
  const PROF_LUT_MAX_IDX = PROF_LUT_N - 1;
  const buildProfChannelLut = (
    fcD: Float32Array,
    fcH: Float32Array,
    dm: number,
    hLo: number,
    hInv: number,
  ): Float32Array => {
    const lut = new Float32Array(PROF_LUT_N);
    for (let k = 0; k < PROF_LUT_N; k++) {
      const mappedD = (k / PROF_LUT_MAX_IDX) * dm;
      const h = lookupLogExposureFlat(fcD, fcH, mappedD);
      const u = (h - hLo) * hInv * LOG_SPAN;
      lut[k] = evalToneAnchoredFromU(u) * linGain;
    }
    return lut;
  };
  const profLut0 = hasProfileCurves ? buildProfChannelLut(fc0D!, fc0H!, dm0, hLo0, hInv0) : null;
  const profLut1 = hasProfileCurves ? buildProfChannelLut(fc1D!, fc1H!, dm1, hLo1, hInv1) : null;
  const profLut2 = hasProfileCurves ? buildProfChannelLut(fc2D!, fc2H!, dm2, hLo2, hInv2) : null;
  const profInvDm0 = hasProfileCurves ? PROF_LUT_MAX_IDX / dm0 : 0;
  const profInvDm1 = hasProfileCurves ? PROF_LUT_MAX_IDX / dm1 : 0;
  const profInvDm2 = hasProfileCurves ? PROF_LUT_MAX_IDX / dm2 : 0;

  const evalProfLut = (lut: Float32Array, mappedD: number, dm: number, invDm: number): number => {
    if (mappedD <= 0) return lut[0]!;
    if (mappedD >= dm) return lut[PROF_LUT_MAX_IDX]!;
    const pos = mappedD * invDm;
    const idx = pos | 0;
    const v0 = lut[idx]!;
    return v0 + (lut[idx + 1]! - v0) * (pos - idx);
  };

  const mapCh0 = (a: number): number => {
    if (hasProfileCurves) {
      return evalProfLut(profLut0!, pBase0 + (a - lo0) * pScale0, dm0, profInvDm0);
    }
    let normD = (a - lo0) * invSpanLin0;
    if (normD <= 0) return 0;
    if (normD > 1.35) normD = 1.35;
    return evalToneAnchoredFromU(normD * LOG_SPAN) * linGain;
  };
  const mapCh1 = (a: number): number => {
    if (hasProfileCurves) {
      return evalProfLut(profLut1!, pBase1 + (a - lo1) * pScale1, dm1, profInvDm1);
    }
    let normD = (a - lo1) * invSpanLin1;
    if (normD <= 0) return 0;
    if (normD > 1.35) normD = 1.35;
    return evalToneAnchoredFromU(normD * LOG_SPAN) * linGain;
  };
  const mapCh2 = (a: number): number => {
    if (hasProfileCurves) {
      return evalProfLut(profLut2!, pBase2 + (a - lo2) * pScale2, dm2, profInvDm2);
    }
    let normD = (a - lo2) * invSpanLin2;
    if (normD <= 0) return 0;
    if (normD > 1.35) normD = 1.35;
    return evalToneAnchoredFromU(normD * LOG_SPAN) * linGain;
  };
  const linScratch = new Float64Array(3);
  const mapPixelInto = (a0: number, a1: number, a2: number, dst: Float64Array | [number, number, number]): void => {
    const lr = mapCh0(a0);
    const lg = mapCh1(a1);
    const lb = mapCh2(a2);
    if (useRec2020) {
      rec2020SoftGamutInto(lr, lg, lb, dst);
    } else {
      dst[0] = lr;
      dst[1] = lg;
      dst[2] = lb;
    }
  };

  // Multi-zone scene analysis & Shades of Gray are mutually exclusive (Zone wins when > 0) to prevent double WB!
  const zoneStrength = Number.isFinite(opts.zoneStrength)
    ? clamp(opts.zoneStrength!, 0, 1)
    : 0;
  const sogStrength = zoneStrength > 1e-4
    ? 0
    : Number.isFinite(opts.shadesOfGrayStrength)
      ? clamp(opts.shadesOfGrayStrength!, 0, 1)
      : 0;
  let wbGain: [number, number, number] = [1, 1, 1];
  if (sogStrength > 1e-4) {
    let sR = 0, sG = 0, sB = 0, cnt = 0;
    const pStep = Math.max(1, Math.floor(Math.sqrt(nPx / 12000)));
    for (let y = 0; y < height; y += pStep) {
      for (let x = 0; x < width; x += pStep) {
        if (!inRegion(x, y)) continue;
        readAnalyticalInto(x, y, (y * width + x) * 3, aScratch);
        mapPixelInto(aScratch[0]!, aScratch[1]!, aScratch[2]!, linScratch);
        const r = linScratch[0]!;
        const g = linScratch[1]!;
        const b = linScratch[2]!;
        const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if (lum < 0.06 || lum > 0.88) continue;
        const r2 = r * r; const g2 = g * g; const b2 = b * b;
        sR += r2 * r2 * r2;
        sG += g2 * g2 * g2;
        sB += b2 * b2 * b2;
        cnt += 1;
      }
    }
    if (cnt >= 16) {
      const mR = Math.pow(sR / cnt, 1 / 6);
      const mG = Math.pow(sG / cnt, 1 / 6);
      const mB = Math.pow(sB / cnt, 1 / 6);
      const avg = (mR + mG + mB) / 3;
      if (avg > 1e-4 && mR > 1e-4 && mG > 1e-4 && mB > 1e-4) {
        const rawG: [number, number, number] = [
          clamp(avg / mR, 0.82, 1.22),
          clamp(avg / mG, 0.82, 1.22),
          clamp(avg / mB, 0.82, 1.22),
        ];
        wbGain = [
          1 + (rawG[0] - 1) * sogStrength,
          1 + (rawG[1] - 1) * sogStrength,
          1 + (rawG[2] - 1) * sogStrength,
        ];
      }
    }
  }
  const cc = opts.colorCheckerMatrix && opts.colorCheckerMatrix.length === 9
    && opts.colorCheckerMatrix.every((v) => Number.isFinite(v))
    ? opts.colorCheckerMatrix
    : null;

  // Multi-zone scene analysis (runs only when enabled or when overlay is shown)
  let zoneAnalysis: ZoneAnalysisResult | null = null;
  let zoneWb: [number, number, number] = [1, 1, 1];
  let zoneEvMul = 1;
  if (zoneStrength > 1e-4 || opts.computeZones) {
    const r = opts.region;
    const invMat = r ? r.matrix.inverse() : null;
    const zCols = opts.zoneGrid === '8x6' ? 8 : 5;
    const zRows = opts.zoneGrid === '8x6' ? 6 : 4;
    const zoneSampleTuple: [number, number, number] = [0, 0, 0];
    zoneAnalysis = analyzeSceneZones((u, v) => {
      let px: number;
      let py: number;
      if (r && invMat) {
        const tx = (r.rect.x + u * r.rect.w) * r.outputWidth;
        const ty = (r.rect.y + v * r.rect.h) * r.outputHeight;
        px = Math.round(invMat.a * tx + invMat.c * ty + invMat.e + hw);
        py = Math.round(invMat.b * tx + invMat.d * ty + invMat.f + hh);
      } else if (regionNorm) {
        px = Math.round((regionNorm[0] + u * regionNorm[2]) * wDenom);
        py = Math.round((regionNorm[1] + v * regionNorm[3]) * hDenom);
      } else {
        px = Math.round(u * wDenom);
        py = Math.round(v * hDenom);
      }
      const cx = clamp(px, 0, width - 1);
      const cy = clamp(py, 0, height - 1);
      readAnalyticalInto(cx, cy, (cy * width + cx) * 3, aScratch);
      mapPixelInto(aScratch[0]!, aScratch[1]!, aScratch[2]!, zoneSampleTuple);
      return zoneSampleTuple;
    }, 6, zCols, zRows);
    if (zoneStrength > 1e-4) {
      zoneWb = [
        1 + (zoneAnalysis.wbGain[0] - 1) * zoneStrength,
        1 + (zoneAnalysis.wbGain[1] - 1) * zoneStrength,
        1 + (zoneAnalysis.wbGain[2] - 1) * zoneStrength,
      ];
      if (!locked) {
        zoneEvMul = Math.pow(2, zoneAnalysis.evAdjust * zoneStrength);
      }
    }
  }

  const midGamma = opts.rgbMidtones && opts.rgbMidtones.length === 3 && opts.rgbMidtones.every((v) => Number.isFinite(v))
    ? opts.rgbMidtones.map((v) => Math.pow(2, -clamp(v, -1, 1))) as [number, number, number]
    : null;
  const hasMidGamma = midGamma !== null && (Math.abs(midGamma[0] - 1) > 1e-6 || Math.abs(midGamma[1] - 1) > 1e-6 || Math.abs(midGamma[2] - 1) > 1e-6);

  const preFinishBuf = typeof opts.capturePreFinishLinear === 'function'
    ? new Float32Array(nPx * 3)
    : null;

  // Hoist all loop-invariant scalars into registers for zero-allocation Pass 2.
  const bypassGamma = Math.abs(invGamma - 1) < 1e-6;
  const GAMMA_TOE = 0.008;
  const GAMMA_LUT_N = 4096;
  const GAMMA_INV_SPAN = (GAMMA_LUT_N - 1) / (1 - GAMMA_TOE);
  const gammaPowLut: Float32Array | null = bypassGamma
    ? null
    : (() => {
        const lut = new Float32Array(GAMMA_LUT_N);
        const span = 1 - GAMMA_TOE;
        const denom = GAMMA_LUT_N - 1;
        for (let k = 0; k < GAMMA_LUT_N; k++) {
          lut[k] = Math.pow(GAMMA_TOE + (k / denom) * span, invGamma);
        }
        return lut;
      })();
  const oneMinusToe = 1 - BLACK_TOE;
  const hasWbMul = sogStrength > 1e-4 || zoneStrength > 1e-4;
  const wbMul0 = (sogStrength > 1e-4 ? wbGain[0] : 1) * (zoneStrength > 1e-4 ? zoneWb[0] * zoneEvMul : 1);
  const wbMul1 = (sogStrength > 1e-4 ? wbGain[1] : 1) * (zoneStrength > 1e-4 ? zoneWb[1] * zoneEvMul : 1);
  const wbMul2 = (sogStrength > 1e-4 ? wbGain[2] : 1) * (zoneStrength > 1e-4 ? zoneWb[2] * zoneEvMul : 1);
  const hasCc = cc !== null;
  const cc0 = cc ? cc[0] : 1, cc1 = cc ? cc[1] : 0, cc2 = cc ? cc[2] : 0;
  const cc3 = cc ? cc[3] : 0, cc4 = cc ? cc[4] : 1, cc5 = cc ? cc[5] : 0;
  const cc6 = cc ? cc[6] : 0, cc7 = cc ? cc[7] : 0, cc8 = cc ? cc[8] : 1;
  const mg0 = midGamma ? midGamma[0] : 1;
  const mg1 = midGamma ? midGamma[1] : 1;
  const mg2 = midGamma ? midGamma[2] : 1;
  const hasMid0 = hasMidGamma && Math.abs(mg0 - 1) > 1e-6;
  const hasMid1 = hasMidGamma && Math.abs(mg1 - 1) > 1e-6;
  const hasMid2 = hasMidGamma && Math.abs(mg2 - 1) > 1e-6;
  const invWDenom = 1 / wDenom;
  const invHDenom = 1 / hDenom;

  for (let y = 0; y < height; y++) {
    const vNorm = y * invHDenom;
    const rowBase = y * width;
    for (let x = 0; x < width; x++) {
      const i = rowBase + x;
      const idx3 = i * 3;
      const o = i * 4;

      const v0 = data[idx3]!;
      const v1 = data[idx3 + 1]!;
      const v2 = data[idx3 + 2]!;
      const s0 = v0 > 0 && v0 < Infinity ? v0 : 0;
      const s1 = v1 > 0 && v1 < Infinity ? v1 : 0;
      const s2 = v2 > 0 && v2 < Infinity ? v2 : 0;

      let t0 = s0 * ib0;
      let t1 = s1 * ib1;
      let t2 = s2 * ib2;
      if (flatField) {
        sampleFlatFieldInto(flatField, x * invWDenom, vNorm, ffScratch);
        t0 = (s0 / ffScratch[0]!) * ib0;
        t1 = (s1 / ffScratch[1]!) * ib1;
        t2 = (s2 / ffScratch[2]!) * ib2;
      }
      if (hasTFloor) {
        if (t0 < tFloor[0]) t0 = tFloor[0];
        if (t1 < tFloor[1]) t1 = tFloor[1];
        if (t2 < tFloor[2]) t2 = tFloor[2];
      }
      const rawR = fastDensityNegLog10(t0);
      const rawG = fastDensityNegLog10(t1);
      const rawB = fastDensityNegLog10(t2);

      let aR = u00 * rawR + u01 * rawG + u02 * rawB;
      let aG = u10 * rawR + u11 * rawG + u12 * rawB;
      let aB = u20 * rawR + u21 * rawG + u22 * rawB;
      if (hasNeutralFit) {
        aR = nfS0 * aR + nfO0;
        aG = nfS1 * aG + nfO1;
        aB = nfS2 * aB + nfO2;
      }

      let linR: number;
      let linG: number;
      let linB: number;
      if (hasProfileCurves) {
        const md0 = pBase0 + (aR - lo0) * pScale0;
        if (md0 <= 0) linR = profLut0![0]!;
        else if (md0 >= dm0) linR = profLut0![PROF_LUT_MAX_IDX]!;
        else {
          const p0 = md0 * profInvDm0;
          const k0 = p0 | 0;
          const l0 = profLut0![k0]!;
          linR = l0 + (profLut0![k0 + 1]! - l0) * (p0 - k0);
        }

        const md1 = pBase1 + (aG - lo1) * pScale1;
        if (md1 <= 0) linG = profLut1![0]!;
        else if (md1 >= dm1) linG = profLut1![PROF_LUT_MAX_IDX]!;
        else {
          const p1 = md1 * profInvDm1;
          const k1 = p1 | 0;
          const l1 = profLut1![k1]!;
          linG = l1 + (profLut1![k1 + 1]! - l1) * (p1 - k1);
        }

        const md2 = pBase2 + (aB - lo2) * pScale2;
        if (md2 <= 0) linB = profLut2![0]!;
        else if (md2 >= dm2) linB = profLut2![PROF_LUT_MAX_IDX]!;
        else {
          const p2 = md2 * profInvDm2;
          const k2 = p2 | 0;
          const l2 = profLut2![k2]!;
          linB = l2 + (profLut2![k2 + 1]! - l2) * (p2 - k2);
        }
      } else {
        let nd0 = (aR - lo0) * invSpanLin0;
        if (nd0 <= 0) linR = 0;
        else {
          if (nd0 > 1.35) nd0 = 1.35;
          linR = evalToneAnchoredFromU(nd0 * LOG_SPAN) * linGain;
        }
        let nd1 = (aG - lo1) * invSpanLin1;
        if (nd1 <= 0) linG = 0;
        else {
          if (nd1 > 1.35) nd1 = 1.35;
          linG = evalToneAnchoredFromU(nd1 * LOG_SPAN) * linGain;
        }
        let nd2 = (aB - lo2) * invSpanLin2;
        if (nd2 <= 0) linB = 0;
        else {
          if (nd2 > 1.35) nd2 = 1.35;
          linB = evalToneAnchoredFromU(nd2 * LOG_SPAN) * linGain;
        }
      }

      if (hasTFloor) {
        if (collapsedCh[0] && (severeCollapsed[0] || t0 <= tFloor[0] * 1.05) && (!collapsedCh[1] || !collapsedCh[2])) {
          const maxH = Math.max(collapsedCh[1] ? 0 : linG, collapsedCh[2] ? 0 : linB);
          const cap = severeCollapsed[0] ? maxH * 1.15 + 0.015 : maxH * 1.45 + 0.04;
          if (linR > cap) linR = cap;
        }
        if (collapsedCh[1] && (severeCollapsed[1] || t1 <= tFloor[1] * 1.05) && (!collapsedCh[0] || !collapsedCh[2])) {
          const maxH = Math.max(collapsedCh[0] ? 0 : linR, collapsedCh[2] ? 0 : linB);
          const cap = severeCollapsed[1] ? maxH * 1.15 + 0.015 : maxH * 1.45 + 0.04;
          if (linG > cap) linG = cap;
        }
        if (collapsedCh[2] && (severeCollapsed[2] || t2 <= tFloor[2] * 1.05) && (!collapsedCh[0] || !collapsedCh[1])) {
          const maxH = Math.max(collapsedCh[0] ? 0 : linR, collapsedCh[1] ? 0 : linG);
          const cap = severeCollapsed[2] ? maxH * 1.15 + 0.015 : maxH * 1.45 + 0.04;
          if (linB > cap) linB = cap;
        }
      }

      if (useRec2020) {
        rec2020SoftGamutInto(linR, linG, linB, linScratch);
        linR = linScratch[0]!;
        linG = linScratch[1]!;
        linB = linScratch[2]!;
      }

      if (hasWbMul) {
        linR *= wbMul0;
        linG *= wbMul1;
        linB *= wbMul2;
      }
      if (preFinishBuf) {
        preFinishBuf[idx3] = linR;
        preFinishBuf[idx3 + 1] = linG;
        preFinishBuf[idx3 + 2] = linB;
      }
      if (hasCc) {
        const r0 = linR, g0 = linG, b0 = linB;
        const nr = cc0 * r0 + cc1 * g0 + cc2 * b0;
        const ng = cc3 * r0 + cc4 * g0 + cc5 * b0;
        const nb = cc6 * r0 + cc7 * g0 + cc8 * b0;
        linR = nr > 0 ? nr : 0;
        linG = ng > 0 ? ng : 0;
        linB = nb > 0 ? nb : 0;
      }

      // Inlined finishLinearRgb (luminance-preserving highlight roll-off + soft desat + shadow chroma damping)
      let fR = linR > 0 && linR < Infinity ? linR : linR === Infinity ? 1 : 0;
      let fG = linG > 0 && linG < Infinity ? linG : linG === Infinity ? 1 : 0;
      let fB = linB > 0 && linB < Infinity ? linB : linB === Infinity ? 1 : 0;
      const lum = 0.2126 * fR + 0.7152 * fG + 0.0722 * fB;
      if (lum > SHOULDER) {
        const rolledY = SHOULDER + SHOULDER_SPAN * (1 - Math.exp(-(lum - SHOULDER) / SHOULDER_SPAN));
        const scale = rolledY / (lum > 1e-6 ? lum : 1e-6);
        fR *= scale;
        fG *= scale;
        fB *= scale;
        let hiT = (lum - SHOULDER) / 0.85;
        if (hiT < 0) hiT = 0;
        else if (hiT > 1) hiT = 1;
        const desat = hiT * hiT * 0.42;
        fR += (rolledY - fR) * desat;
        fG += (rolledY - fG) * desat;
        fB += (rolledY - fB) * desat;
      } else if (lum < 0.09) {
        let t = lum / 0.09;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const smooth = t * t * (3 - 2 * t);
        const damp = (1 - smooth) * 0.38;
        fR += (lum - fR) * damp;
        fG += (lum - fG) * damp;
        fB += (lum - fB) * damp;
      }
      if (fR < 0) fR = 0; else if (fR > 1) fR = 1;
      if (fG < 0) fG = 0; else if (fG > 1) fG = 1;
      if (fB < 0) fB = 0; else if (fB > 1) fB = 1;

      // Apply invGamma BEFORE BLACK_TOE (bypassing Math.pow when |invGamma - 1| < 1e-6,
      // and using linearly-interpolated Float32Array LUT above dark toe when gamma != 1).
      let pR: number;
      let pG: number;
      let pB: number;
      if (bypassGamma) {
        pR = fR;
        pG = fG;
        pB = fB;
      } else {
        if (fR <= 0) pR = 0;
        else if (fR < GAMMA_TOE) pR = Math.pow(fR, invGamma);
        else if (fR >= 1) pR = 1;
        else {
          const gp = (fR - GAMMA_TOE) * GAMMA_INV_SPAN;
          const gi = gp | 0;
          const g0 = gammaPowLut![gi]!;
          pR = g0 + (gammaPowLut![gi + 1]! - g0) * (gp - gi);
        }

        if (fG <= 0) pG = 0;
        else if (fG < GAMMA_TOE) pG = Math.pow(fG, invGamma);
        else if (fG >= 1) pG = 1;
        else {
          const gp = (fG - GAMMA_TOE) * GAMMA_INV_SPAN;
          const gi = gp | 0;
          const g0 = gammaPowLut![gi]!;
          pG = g0 + (gammaPowLut![gi + 1]! - g0) * (gp - gi);
        }

        if (fB <= 0) pB = 0;
        else if (fB < GAMMA_TOE) pB = Math.pow(fB, invGamma);
        else if (fB >= 1) pB = 1;
        else {
          const gp = (fB - GAMMA_TOE) * GAMMA_INV_SPAN;
          const gi = gp | 0;
          const g0 = gammaPowLut![gi]!;
          pB = g0 + (gammaPowLut![gi + 1]! - g0) * (gp - gi);
        }
      }

      let sR = linearToSrgb(BLACK_TOE + oneMinusToe * pR);
      let sG = linearToSrgb(BLACK_TOE + oneMinusToe * pG);
      let sB = linearToSrgb(BLACK_TOE + oneMinusToe * pB);
      if (hasMidGamma) {
        if (hasMid0) sR = Math.pow(sR, mg0);
        if (hasMid1) sG = Math.pow(sG, mg1);
        if (hasMid2) sB = Math.pow(sB, mg2);
      }

      out[o] = (255 * sR + 0.5) | 0;
      out[o + 1] = (255 * sG + 0.5) | 0;
      out[o + 2] = (255 * sB + 0.5) | 0;
      out[o + 3] = 255;
    }
  }

  if (preFinishBuf && opts.capturePreFinishLinear) {
    opts.capturePreFinishLinear(preFinishBuf, width, height);
  }

  const label = prof ? `Fysikk v2 · ${prof.brand} ${prof.name}` : 'Fysikk v2 · Hybrid tetthet';
  const tags = [
    prof?.unmixMatrix ? `spektral 3×3` : `3×3 avbl.`,
    ...(usedAutoBase ? ['auto-filmbase'] : []),
    ...(locked ? ['låst rull'] : []),
    ...(flatField ? ['flattbilde'] : []),
    ...(sogStrength > 1e-4 ? [`SoG ${Math.round(sogStrength * 100)} %`] : []),
    ...(zoneStrength > 1e-4 ? [`soner ${Math.round(zoneStrength * 100)} %`] : []),
    ...(cc ? ['ColorChecker'] : []),
    ...(useRec2020 ? ['Rec.2020'] : []),
    ...(neutralFit ? ['2-pkt nøytral'] : [`bal. ${Math.round(safeBal * 100)} %`]),
    'f32',
  ];
  const info = ` · ${label} (${tags.join(', ')})`;
  return { image: new ImageData(out, width, height), info, anchors: { loC, hiC }, zoneAnalysis };
}
