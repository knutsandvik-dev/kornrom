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
 *  7. Midttone-ankret kontrastkurve (relH=0.50 -> ~18% grått / ~120 sRGB), myk skyggetå (0.008)
 *     og høylysskulder (0.70), ekte additiv EV i log-H og lineær gamma FØR eksakt sRGB OETF.
 */

import { lookupLogExposure, type FilmProfileData } from './filmProfileEngine';
import type { LinearAnalysisRegion, LinearRgb } from './negativeLinear';
import { analyzeSceneZones, type ZoneAnalysisResult } from './negativeZones';

const D_MAX = 4.0;
const NEG_INV_LN10 = -Math.LOG10E;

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

/** Bilineær oppslag i flattbilde-rutenettet for normalisert posisjon (u, v) ∈ [0, 1] (celle-sentrert). */
function sampleFlatField(grid: FlatFieldGrid, u: number, v: number): [number, number, number] {
  if (grid.width < 2 || grid.height < 2 || grid.rgb.length < grid.width * grid.height * 3) {
    return [1, 1, 1];
  }
  const fx = clamp(u * grid.width - 0.5, 0, grid.width - 1);
  const fy = clamp(v * grid.height - 0.5, 0, grid.height - 1);
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const x1 = Math.min(grid.width - 1, x0 + 1);
  const y1 = Math.min(grid.height - 1, y0 + 1);
  const tx = fx - x0;
  const ty = fy - y0;
  const i00 = (y0 * grid.width + x0) * 3;
  const i10 = (y0 * grid.width + x1) * 3;
  const i01 = (y1 * grid.width + x0) * 3;
  const i11 = (y1 * grid.width + x1) * 3;
  const g = grid.rgb;
  const r = (g[i00]! * (1 - tx) + g[i10]! * tx) * (1 - ty) + (g[i01]! * (1 - tx) + g[i11]! * tx) * ty;
  const gr = (g[i00 + 1]! * (1 - tx) + g[i10 + 1]! * tx) * (1 - ty) + (g[i01 + 1]! * (1 - tx) + g[i11 + 1]! * tx) * ty;
  const b = (g[i00 + 2]! * (1 - tx) + g[i10 + 2]! * tx) * (1 - ty) + (g[i01 + 2]! * (1 - tx) + g[i11 + 2]! * tx) * ty;
  return [
    Number.isFinite(r) ? Math.max(0.25, r) : 1,
    Number.isFinite(gr) ? Math.max(0.25, gr) : 1,
    Number.isFinite(b) ? Math.max(0.25, b) : 1,
  ];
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
      if (rv > 1e-4 && gv > 1e-4 && bv > 1e-4 && Number.isFinite(rv) && Number.isFinite(gv) && Number.isFinite(bv)) {
        rs.push(rv);
        gs.push(gv);
        bs.push(bv);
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

  const readAnalytical = (x: number, y: number, idx3: number): [number, number, number] => {
    let fR = 1;
    let fG = 1;
    let fB = 1;
    if (flatField) {
      const ff = sampleFlatField(flatField, x / wDenom, y / hDenom);
      fR = ff[0];
      fG = ff[1];
      fB = ff[2];
    }
    const safeVal = (v: number): number => (Number.isFinite(v) ? v : 0);
    const rawR = clamp(Math.log(Math.max(1e-5, (safeVal(data[idx3]!) / fR) * invBase[0])) * NEG_INV_LN10, -0.5, D_MAX);
    const rawG = clamp(Math.log(Math.max(1e-5, (safeVal(data[idx3 + 1]!) / fG) * invBase[1])) * NEG_INV_LN10, -0.5, D_MAX);
    const rawB = clamp(Math.log(Math.max(1e-5, (safeVal(data[idx3 + 2]!) / fB) * invBase[2])) * NEG_INV_LN10, -0.5, D_MAX);

    // Keep signed analytical density through unmix & neutralFit to preserve saturated hues near Dmin.
    let aR = unmix[0] * rawR + unmix[1] * rawG + unmix[2] * rawB;
    let aG = unmix[3] * rawR + unmix[4] * rawG + unmix[5] * rawB;
    let aB = unmix[6] * rawR + unmix[7] * rawG + unmix[8] * rawB;

    if (neutralFit) {
      aR = neutralFit.slope[0] * aR + neutralFit.offset[0];
      aG = neutralFit.slope[1] * aG + neutralFit.offset[1];
      aB = neutralFit.slope[2] * aB + neutralFit.offset[2];
    }
    return [aR, aG, aB];
  };

  // Steg 1: sample ren, avblandet analytisk tetthet (C, M, Y) strengt inne i aktiv filmrute.
  const step = Math.max(1, Math.floor(Math.sqrt(nPx / 18000)));
  const dSamples: [number[], number[], number[]] = [[], [], []];
  const dLuma: number[] = [];

  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (!inRegion(x, y)) continue;
      const [aR, aG, aB] = readAnalytical(x, y, (y * width + x) * 3);
      dSamples[0].push(aR);
      dSamples[1].push(aG);
      dSamples[2].push(aB);
      // Equal-weight mean in optical density space (Rec.709 weights are for linear radiance).
      dLuma.push((aR + aG + aB) / 3);
    }
  }

  // Fallback hvis ROI var for liten (f.eks. ekstremt lite testutsnitt)
  if (dLuma.length < 16) {
    for (let y = 0; y < height; y += step) {
      for (let x = 0; x < width; x += step) {
        const [aR, aG, aB] = readAnalytical(x, y, (y * width + x) * 3);
        dSamples[0].push(aR);
        dSamples[1].push(aG);
        dSamples[2].push(aB);
        dLuma.push((aR + aG + aB) / 3);
      }
    }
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
  const safeBal = neutralFit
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
  // Use full per-channel balance on shadow floor (removes orange-mask bias),
  // but half strength on highlights so blue skies don't pull clouds green/yellow.
  const hiBal = safeBal * 0.50;
  const loC: [number, number, number] = locked
    ? [locked.loC[0], locked.loC[1], locked.loC[2]]
    : ([0, 1, 2].map((c) => sharedLo + safeBal * (rawLoC[c]! - sharedLo)) as [number, number, number]);
  const hiC: [number, number, number] = locked
    ? [Math.max(locked.loC[0] + 0.08, locked.hiC[0]), Math.max(locked.loC[1] + 0.08, locked.hiC[1]), Math.max(locked.loC[2] + 0.08, locked.hiC[2])]
    : ([0, 1, 2].map((c) => Math.max(loC[c]! + 0.08, sharedHi + hiBal * (robustHi(dSamples[c]!) - sharedHi))) as [number, number, number]);

  // Steg 2: beregn felles log-H arbeidsområde hvis D-logE-profil er aktiv.
  const curves = prof ? ([prof.invDLogE.r, prof.invDLogE.g, prof.invDLogE.b] as const) : null;
  const dMaxProf: [number, number, number] = curves
    ? [
        Number.isFinite(prof!.dMax.r) && prof!.dMax.r > 0 ? prof!.dMax.r : curves[0][curves[0].length - 1]![0],
        Number.isFinite(prof!.dMax.g) && prof!.dMax.g > 0 ? prof!.dMax.g : curves[1][curves[1].length - 1]![0],
        Number.isFinite(prof!.dMax.b) && prof!.dMax.b > 0 ? prof!.dMax.b : curves[2][curves[2].length - 1]![0],
      ]
    : [1.8, 1.8, 1.8];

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

  // Steg 3: midttone-ankret kontrastkurve (relH = 0.50 -> 0.215 lineært / ~129 sRGB med BLACK_TOE=0.008)
  // så lavere kontrast ALDRI uønsket lysner bar hud eller gress!
  // EV (`2^ev`) og `invGamma` påføres UTENFOR ANCHOR_POW og FØR BLACK_TOE så svartpunktet ikke løftes!
  const LOG_SPAN = 0.96;
  const INV_SPAN_DEN = 1 / (Math.pow(10, LOG_SPAN) - 1);
  const MID_TARGET_LIN = 0.215;
  const MID_RAW = (Math.pow(10, 0.5 * LOG_SPAN) - 1) * INV_SPAN_DEN;
  const ANCHOR_POW = Math.log(MID_TARGET_LIN) / Math.log(MID_RAW);
  const BLACK_TOE = 0.008;
  const SHOULDER = 0.70;
  const SHOULDER_SPAN = 1 - SHOULDER;

  const applyToneAnchored = (x: number): number => (x <= 0 ? 0 : Math.pow(x, ANCHOR_POW));

  // Steg 3b: Luminans-bevarende høylysrull + myk desaturering + diskret skygge-krominansdemping.
  const finishLinearRgb = (rIn: number, gIn: number, bIn: number): [number, number, number] => {
    let r = Number.isFinite(rIn) ? rIn : 0;
    let g = Number.isFinite(gIn) ? gIn : 0;
    let b = Number.isFinite(bIn) ? bIn : 0;
    const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if (y > SHOULDER) {
      const rolledY = SHOULDER + SHOULDER_SPAN * (1 - Math.exp(-(y - SHOULDER) / SHOULDER_SPAN));
      const scale = rolledY / Math.max(1e-6, y);
      r *= scale;
      g *= scale;
      b *= scale;
      // Myk RA-4-aktig metningskompresjon mot hvitt i ekstreme høylys
      const hiT = clamp((y - SHOULDER) / 0.85, 0, 1);
      const desat = hiT * hiT * 0.42;
      r = r + (rolledY - r) * desat;
      g = g + (rolledY - g) * desat;
      b = b + (rolledY - b) * desat;
    } else if (y < 0.09) {
      // Roligere blå/magenta fargestøy i de dypeste skyggene
      const t = clamp(y / 0.09, 0, 1);
      const smooth = t * t * (3 - 2 * t);
      const damp = (1 - smooth) * 0.38;
      r = r + (y - r) * damp;
      g = g + (y - g) * damp;
      b = b + (y - b) * damp;
    }
    return [clamp(r, 0, 1), clamp(g, 0, 1), clamp(b, 0, 1)];
  };

  // Steg 4: kjør én sammenhengende float32-pipeline -> WB (Zone eller SoG) -> ColorChecker -> finish -> gamma -> BLACK_TOE -> sRGB!
  const out = new Uint8ClampedArray(nPx * 4);
  const invSpanLin: [number, number, number] = [
    1 / Math.max(0.08, hiC[0] - loC[0]),
    1 / Math.max(0.08, hiC[1] - loC[1]),
    1 / Math.max(0.08, hiC[2] - loC[2]),
  ];
  const linGain = Math.pow(2, ev);
  const mapPixel = (aR: number, aG: number, aB: number): [number, number, number] => {
    if (curves && hBounds) {
      const mapProf = (a: number, c: number): number => {
        const span = Math.max(0.08, hiC[c]! - loC[c]!);
        const mappedD = clamp(0.10 * dMaxProf[c]! + ((a - loC[c]!) / span) * (0.76 * dMaxProf[c]!), 0, dMaxProf[c]!);
        const h = lookupLogExposure(curves[c]!, mappedD);
        const relH = (h - hBounds.lo[c]!) * hBounds.invSpan[c]!;
        const rawLin = Math.max(0, (Math.pow(10, clamp(relH * LOG_SPAN, -2.5, 2.2)) - 1) * INV_SPAN_DEN);
        return applyToneAnchored(rawLin) * linGain;
      };
      return [mapProf(aR, 0), mapProf(aG, 1), mapProf(aB, 2)];
    }
    const mapLin = (a: number, c: number): number => {
      const normD = clamp((a - loC[c]!) * invSpanLin[c]!, 0, 1.35);
      const scene = Math.max(0, (Math.pow(10, normD * LOG_SPAN) - 1) * INV_SPAN_DEN);
      return applyToneAnchored(scene) * linGain;
    };
    return [mapLin(aR, 0), mapLin(aG, 1), mapLin(aB, 2)];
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
        const [aR, aG, aB] = readAnalytical(x, y, (y * width + x) * 3);
        const [r, g, b] = mapPixel(aR, aG, aB);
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
      const [aR, aG, aB] = readAnalytical(cx, cy, (cy * width + cx) * 3);
      return mapPixel(aR, aG, aB);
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

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const o = i * 4;
      const [aR, aG, aB] = readAnalytical(x, y, i * 3);
      let [linR, linG, linB] = mapPixel(aR, aG, aB);

      if (sogStrength > 1e-4) {
        linR *= wbGain[0];
        linG *= wbGain[1];
        linB *= wbGain[2];
      }
      if (zoneStrength > 1e-4) {
        linR *= zoneWb[0] * zoneEvMul;
        linG *= zoneWb[1] * zoneEvMul;
        linB *= zoneWb[2] * zoneEvMul;
      }
      if (preFinishBuf) {
        const p = i * 3;
        preFinishBuf[p] = linR;
        preFinishBuf[p + 1] = linG;
        preFinishBuf[p + 2] = linB;
      }
      if (cc) {
        const r0 = linR, g0 = linG, b0 = linB;
        linR = Math.max(0, cc[0] * r0 + cc[1] * g0 + cc[2] * b0);
        linG = Math.max(0, cc[3] * r0 + cc[4] * g0 + cc[5] * b0);
        linB = Math.max(0, cc[6] * r0 + cc[7] * g0 + cc[8] * b0);
      }

      const [fR, fG, fB] = finishLinearRgb(linR, linG, linB);
      // Apply invGamma BEFORE BLACK_TOE so gamma > 1 never lifts black to milky gray.
      const gR = BLACK_TOE + (1 - BLACK_TOE) * (fR <= 0 ? 0 : Math.pow(fR, invGamma));
      const gG = BLACK_TOE + (1 - BLACK_TOE) * (fG <= 0 ? 0 : Math.pow(fG, invGamma));
      const gB = BLACK_TOE + (1 - BLACK_TOE) * (fB <= 0 ? 0 : Math.pow(fB, invGamma));
      let sR = linearToSrgb(gR);
      let sG = linearToSrgb(gG);
      let sB = linearToSrgb(gB);
      if (hasMidGamma && midGamma) {
        sR = Math.pow(sR, midGamma[0]);
        sG = Math.pow(sG, midGamma[1]);
        sB = Math.pow(sB, midGamma[2]);
      }

      out[o] = Math.round(255 * sR);
      out[o + 1] = Math.round(255 * sG);
      out[o + 2] = Math.round(255 * sB);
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
    ...(neutralFit ? ['2-pkt nøytral'] : [`bal. ${Math.round(safeBal * 100)} %`]),
    'f32',
  ];
  const info = ` · ${label} (${tags.join(', ')})`;
  return { image: new ImageData(out, width, height), info, anchors: { loC, hiC }, zoneAnalysis };
}
