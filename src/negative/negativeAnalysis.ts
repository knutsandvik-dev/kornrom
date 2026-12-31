/**
 * Unified, deterministic, confidence-aware decision pipeline for negative conversion.
 *
 * Design principles:
 * - Zero fake probability scores, zero unnecessary ML dependencies.
 * - Exposes raw measurable evidence enums & metrics (no silent orange-mask assumptions).
 * - Preserves intentional scene lighting (golden hour, blue hour, sunset, tungsten, neon, snow, night).
 * - Shares ONE analysis contract across Automatic, Assisted, and Advanced UI modes.
 */

import { inferColorModeFromFileName, inferColorModeFromRoll, inferFilmStockFromMeta } from './negativeRollMode';
import { isLikelyAlreadyPositive, isPositiveFilename } from './negativeSafety';
import {
  classifyFilmBase,
  computeRelativeDensity,
  estimateFilmBaseFromRebate,
  type BorderPresence as CanonicalBorderPresence,
  type FilmBaseClass,
  type FilmBaseSource,
} from './baseClassifier';

export type BaseClass = FilmBaseClass;

export type BaseEvidenceSource = FilmBaseSource;

export type BorderPresence = CanonicalBorderPresence;

export type LightingGuard =
  | 'normal'
  | 'warm-dominant'
  | 'cool-dominant'
  | 'lowkey'
  | 'high-chroma-stage'
  | 'high-key-snow';

export type ReviewReason =
  | 'NO_BASE'
  | 'BASE_SPREAD_HIGH'
  | 'BASE_CLASS_CONFLICT'
  | 'FRAME_WEAK'
  | 'POSSIBLE_POSITIVE'
  | 'UNKNOWN_STOCK'
  | 'EXTREME_EXPOSURE'
  | 'LIGHTING_CAST_AMBIGUOUS'
  | 'ROTATION_UNCERTAIN';

export type AnalysisMode = 'auto' | 'assisted' | 'advanced';

export interface LinearImageLike {
  width: number;
  height: number;
  /** Interleaved float32 RGB in linear light (length = width * height * 3). */
  data: Float32Array;
}

export interface SrgbImageLike {
  width: number;
  height: number;
  /** Interleaved RGBA uint8 bytes (length = width * height * 4). */
  data: Uint8ClampedArray;
}

/** Accepts both legacy FrameResult and CV FrameAnalysisResult without tight coupling. */
export interface FrameEvidenceLike {
  x: number;
  y: number;
  w: number;
  h: number;
  angle?: number;
  angleDeg?: number;
  confidence?: number;
  borderSides?: number;
  perspectiveSkewDeg?: number;
  quality?: 'good' | 'weak' | 'none';
  reasons?: readonly string[];
}

export interface FilmBaseEvidence {
  measurable: boolean;
  baseClass: BaseClass;
  /** Linear RGB sample in the working decode space, or null when unmeasured. */
  sampleLinear: [number, number, number] | null;
  /** Relative log-density [-log10(R/Y), -log10(G/Y), -log10(B/Y)]. */
  relativeDeltaD: [number, number, number] | null;
  patchCount: number;
  sideAgreementD: number | null;
  spreadD: number | null;
  sprocketRejected: number;
  illuminantSeparated: boolean;
  source: BaseEvidenceSource;
}

export interface NegativeAnalysisMeta {
  fileName?: string;
  rollStock?: string | null;
  rollDevMethod?: string | null;
  keywords?: readonly string[] | null;
  exifOrientationKnown?: boolean;
}

export interface RollCalibrationContext {
  rollId?: string | null;
  baseLinear?: readonly [number, number, number] | null;
  baseClass?: BaseClass | null;
  hasLockedAnchors?: boolean;
}

export interface ProfileHint {
  available: boolean;
  kind: 'measured' | 'heuristic' | 'none';
  id?: string;
  source: 'meta' | 'ocr' | 'user' | 'none';
}

export interface NegativeAnalysisInput {
  source: SrgbImageLike;
  rawLinear?: LinearImageLike | null;
  meta?: NegativeAnalysisMeta;
  /** Precomputed frame evidence (pass once to avoid duplicate CV passes). */
  frame?: FrameEvidenceLike | null;
  /** Explicitly picked linear film base from user action. */
  manualBaseLinear?: readonly [number, number, number] | null;
  /** Scoped roll calibration (never blindly applied across incompatible base classes). */
  rollContext?: RollCalibrationContext | null;
  /** Optional un-normalized backlight reference RGB from flat-field calibration. */
  flatFieldRefRgb?: readonly [number, number, number] | null;
  /** Optional explicit/selected film profile metadata. */
  profile?: ProfileHint | null;
  /** Optional positive-space sampler for scene lighting guard (normalized u, v in [0, 1]). */
  samplePositiveLinear?: (u: number, v: number) => readonly [number, number, number];
}

export interface NegativeAnalysisSummary {
  polarity: 'negative' | 'positive' | 'uncertain';
  chromaticity: 'color' | 'bw' | 'uncertain';
  borderPresence: BorderPresence;
  filmBase: FilmBaseEvidence;
  frame: {
    rect: { x: number; y: number; w: number; h: number } | null;
    angleDeg: number;
    perspectiveSkewDetected: boolean;
    quality: 'good' | 'weak' | 'none';
  };
  geometryNeeded: boolean;
  orientationConfident: 'high' | 'low' | 'unknown';
  lightingGuard: LightingGuard;
  profile: ProfileHint;
  rollCalibration: {
    available: boolean;
    rollId: string | null;
    hasBase: boolean;
    hasLockedAnchors: boolean;
    compatibleWithCurrentFrame: boolean;
  };
  needsReview: boolean;
  reasons: ReviewReason[];
  recommendedPipeline: {
    colorMode: 'rawlinear' | 'bw' | 'slide';
    allowAutoWb: boolean;
    /** Cap on single-frame auto-WB blend (0..1) respecting lightingGuard. */
    wbCap: number;
    deskewDeg: number;
    applyCrop: boolean;
    needsManualBase: boolean;
  };
}

export interface AutomationTierBehavior {
  tier: AnalysisMode;
  autoApplySafeFixes: boolean;
  allowBlockingConfirmDialogs: boolean;
  showInlineReviewChips: boolean;
  showAdvancedControls: boolean;
  useUnifiedEngine: true;
}

const EPS = 1e-5;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const luma709 = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

function srgbByteToLinear(v: number): number {
  const x = clamp(v / 255, 0, 1);
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1)]!;
}

/** Exposure-invariant relative log-density ΔD = [-log10(R/Y), -log10(G/Y), -log10(B/Y)]. */
export function computeRelativeDeltaD(
  rgbLinear: readonly [number, number, number],
  flatFieldRefRgb?: readonly [number, number, number] | null,
): { deltaD: [number, number, number]; illuminantSeparated: boolean } {
  const res = computeRelativeDensity(rgbLinear, flatFieldRefRgb);
  const illuminantSeparated = Boolean(
    flatFieldRefRgb && flatFieldRefRgb.every((v) => Number.isFinite(v) && v > EPS),
  );
  return {
    deltaD: res ?? [0, 0, 0],
    illuminantSeparated,
  };
}

/** Non-orange-assuming base class determination delegating to canonical baseClassifier.ts. */
export function classifyFilmBaseDeltaD(
  deltaD: readonly [number, number, number],
  hint?: { isBw?: boolean; isSlide?: boolean },
): BaseClass {
  if (hint?.isSlide) return 'slide-positive';
  if (!deltaD.every((v) => Number.isFinite(v))) return 'unknown';
  // Reconstruct relative linear transmittance from ΔD so thresholds stay single-source in baseClassifier.ts.
  const lin: [number, number, number] = [
    Math.pow(10, -deltaD[0]),
    Math.pow(10, -deltaD[1]),
    Math.pow(10, -deltaD[2]),
  ];
  const forceMode = hint?.isBw ? 'bw' : undefined;
  return classifyFilmBase(lin, { forceMode }).baseClass;
}

function sourceToLinearRgb(source: SrgbImageLike): LinearImageLike {
  const n = source.width * source.height;
  const out = new Float32Array(n * 3);
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) lut[i] = srgbByteToLinear(i);
  const d = source.data;
  for (let i = 0, o = 0; i < n; i++, o += 3) {
    const s = i * 4;
    out[o] = lut[d[s]!]!;
    out[o + 1] = lut[d[s + 1]!]!;
    out[o + 2] = lut[d[s + 2]!]!;
  }
  return { width: source.width, height: source.height, data: out };
}

/**
 * Single unified, linear-first, non-orange-assuming border film-base sampler.
 * Delegates directly to canonical `baseClassifier.ts::estimateFilmBaseFromRebate`
 * (zero duplicate sampling logic, supports oriented angle & sprocket rejection).
 */
export function sampleBorderFilmBase(
  source: SrgbImageLike,
  rawLinear: LinearImageLike | null | undefined,
  frame: FrameEvidenceLike | null | undefined,
  opts?: {
    flatFieldRefRgb?: readonly [number, number, number] | null;
    isBw?: boolean;
    isSlide?: boolean;
  },
): { evidence: FilmBaseEvidence; borderPresence: BorderPresence } {
  const lin = rawLinear && rawLinear.width === source.width && rawLinear.height === source.height
    ? rawLinear
    : sourceToLinearRgb(source);
  const rebateFrame = frame
    ? {
        x: frame.x,
        y: frame.y,
        w: frame.w,
        h: frame.h,
        angle: frame.angleDeg ?? frame.angle ?? 0,
      }
    : null;
  const forceMode = opts?.isSlide ? 'slide' : opts?.isBw ? 'bw' : undefined;
  const res = estimateFilmBaseFromRebate(lin, rebateFrame, {
    illuminantRef: opts?.flatFieldRefRgb,
    forceMode,
  });
  return {
    evidence: {
      measurable: res.measurable,
      baseClass: res.baseClass,
      sampleLinear: res.sampleLinear,
      relativeDeltaD: res.relativeDensity,
      patchCount: res.patchCount,
      sideAgreementD: res.sideAgreementD,
      spreadD: res.spreadD,
      sprocketRejected: res.sprocketRejected,
      illuminantSeparated: res.illuminantSeparated,
      source: res.source,
    },
    borderPresence: res.borderPresence,
  };
}

function inferBorderPresence(w: number, h: number, frame: FrameEvidenceLike): BorderPresence {
  if (typeof frame.borderSides === 'number') {
    if (frame.borderSides >= 4) return '4-side';
    if (frame.borderSides >= 2) return '2-side';
    if (frame.borderSides >= 1) return '1-side';
    return 'none';
  }
  const c =
    (frame.y / h >= 0.03 ? 1 : 0) +
    ((h - (frame.y + frame.h)) / h >= 0.03 ? 1 : 0) +
    (frame.x / w >= 0.03 ? 1 : 0) +
    ((w - (frame.x + frame.w)) / w >= 0.03 ? 1 : 0);
  if (c >= 4) return '4-side';
  if (c >= 2) return '2-side';
  if (c >= 1) return '1-side';
  return 'none';
}

/**
 * Deterministic scene lighting classifier protecting intentional lighting casts:
 * golden hour, sunset, tungsten, blue hour, neon/stage, snow, and low-key night.
 */
export function classifyLightingGuard(
  sampleAt: (u: number, v: number) => readonly [number, number, number],
  cols = 5,
  rows = 4,
): LightingGuard {
  const margin = 0.04;
  const span = 1 - margin * 2;
  const lumas: number[] = [];
  let valid = 0;
  let warmCells = 0;
  let coolCells = 0;
  let highSatCells = 0;
  const hueAngles: number[] = [];

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const u = margin + ((col + 0.5) / cols) * span;
      const v = margin + ((row + 0.5) / rows) * span;
      const [rr, gg, bb] = sampleAt(u, v);
      if (!Number.isFinite(rr) || !Number.isFinite(gg) || !Number.isFinite(bb)) continue;
      const r = Math.max(EPS, rr);
      const g = Math.max(EPS, gg);
      const b = Math.max(EPS, bb);
      const y = luma709(r, g, b);
      lumas.push(y);
      if (y < 0.03 || y > 0.94) continue;
      valid++;
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const sat = (maxC - minC) / maxC;
      if (sat > 0.55) {
        highSatCells++;
        hueAngles.push(Math.atan2(Math.sqrt(3) * (g - b), 2 * r - g - b));
      }
      const logRG = Math.log(r / g);
      const logRB = Math.log(r / b);
      const logBG = Math.log(b / g);
      if (logRG > 0.08 && logRB > 0.18) warmCells++;
      if (-logRB > 0.14 && logBG > 0.04) coolCells++;
    }
  }

  if (!lumas.length) return 'normal';
  const sorted = [...lumas].sort((a, b) => a - b);
  const medY = percentile(sorted, 0.5);
  const p75Y = percentile(sorted, 0.75);

  if (medY < 0.14) return 'lowkey';
  if (valid >= 4 && highSatCells / valid >= 0.3 && hueAngles.length >= 2) {
    // Circular spread check distinguishes multi-color neon/stage from a single warm sky.
    let sumCos = 0;
    let sumSin = 0;
    for (const h of hueAngles) {
      sumCos += Math.cos(h);
      sumSin += Math.sin(h);
    }
    const resultant = Math.hypot(sumCos, sumSin) / hueAngles.length;
    if (resultant < 0.82) return 'high-chroma-stage';
  }
  if (p75Y > 0.68 && medY > 0.45 && (valid === 0 || highSatCells / valid < 0.12)) {
    return 'high-key-snow';
  }
  if (valid >= 4 && warmCells / valid >= 0.7) return 'warm-dominant';
  if (valid >= 4 && coolCells / valid >= 0.7) return 'cool-dominant';
  return 'normal';
}

/** Caps auto white-balance strength so intentional scene lighting is preserved. */
export function effectiveWbStrength(requested: number, guard: LightingGuard): number {
  const req = clamp(Number.isFinite(requested) ? requested : 0, 0, 1);
  if (req <= 0) return 0;
  switch (guard) {
    case 'normal':
      return req;
    case 'high-key-snow':
      return Math.min(req, 0.45);
    case 'warm-dominant':
    case 'cool-dominant':
      return Math.min(req, 0.25);
    case 'lowkey':
      return Math.min(req, 0.15);
    case 'high-chroma-stage':
      return 0;
  }
}

/** Shared mode behavior map so Automatic, Assisted, and Advanced run ONE underlying engine. */
export function resolveAutomationTier(tier: AnalysisMode): AutomationTierBehavior {
  return {
    tier,
    autoApplySafeFixes: tier === 'auto' || tier === 'assisted',
    allowBlockingConfirmDialogs: false,
    showInlineReviewChips: tier === 'assisted',
    showAdvancedControls: tier === 'advanced',
    useUnifiedEngine: true,
  };
}

const linToSrgbByte = (x: number): number => {
  const c = clamp(x, 0, 1);
  return Math.round(255 * (c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
};

/**
 * Luminance-binned 1D monochrome residual (90th percentile of stabilized chromatic deviation
 * from per-luminance median tint). Handles silver B&W, chromogenic C-41 (BW400CN/XP2),
 * and toned collodion/paper negatives without getting fooled by dark shadow noise.
 */
export function measureMonochromeResidual90(
  source: SrgbImageLike,
  rawLinear?: LinearImageLike | null,
  frame?: FrameEvidenceLike | null,
): number | null {
  const useLin = Boolean(rawLinear && rawLinear.width === source.width && rawLinear.height === source.height);
  const x0 = frame ? clamp(Math.floor(frame.x + frame.w * 0.08), 0, source.width - 1) : Math.floor(source.width * 0.14);
  const x1 = frame ? clamp(Math.ceil(frame.x + frame.w * 0.92), x0 + 1, source.width) : Math.ceil(source.width * 0.86);
  const y0 = frame ? clamp(Math.floor(frame.y + frame.h * 0.08), 0, source.height - 1) : Math.floor(source.height * 0.14);
  const y1 = frame ? clamp(Math.ceil(frame.y + frame.h * 0.92), y0 + 1, source.height) : Math.ceil(source.height * 0.86);
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 3000)));

  const BINS = 8;
  const binRG: number[][] = Array.from({ length: BINS }, () => []);
  const binBG: number[][] = Array.from({ length: BINS }, () => []);
  const pts: Array<[number, number, number]> = [];
  const srcData = source.data;

  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      let sr: number;
      let sg: number;
      let sb: number;
      if (srcData.length >= (y * source.width + x) * 4 + 4) {
        const k = (y * source.width + x) * 4;
        if (srcData[k + 3]! < 128) continue;
        sr = srcData[k]!;
        sg = srcData[k + 1]!;
        sb = srcData[k + 2]!;
      } else if (useLin && rawLinear) {
        const k = (y * source.width + x) * 3;
        sr = linToSrgbByte(rawLinear.data[k]!);
        sg = linToSrgbByte(rawLinear.data[k + 1]!);
        sb = linToSrgbByte(rawLinear.data[k + 2]!);
      } else {
        continue;
      }
      const yL = 0.2126 * sr + 0.7152 * sg + 0.0722 * sb;
      if (yL < 18 || yL > 248) continue;
      const denom = yL + 14;
      const rg = (sr - sg) / denom;
      const bg = (sb - sg) / denom;
      const bi = Math.min(BINS - 1, Math.floor((yL / 256) * BINS));
      binRG[bi]!.push(rg);
      binBG[bi]!.push(bg);
      pts.push([bi, rg, bg]);
    }
  }
  if (pts.length < 24) return null;

  const globalRG = pts.map((p) => p[1]).sort((a, b) => a - b);
  const globalBG = pts.map((p) => p[2]).sort((a, b) => a - b);
  const fallbackRG = percentile(globalRG, 0.5);
  const fallbackBG = percentile(globalBG, 0.5);

  const medRG = binRG.map((arr) => {
    if (arr.length < 3) return fallbackRG;
    arr.sort((a, b) => a - b);
    return percentile(arr, 0.5);
  });
  const medBG = binBG.map((arr) => {
    if (arr.length < 3) return fallbackBG;
    arr.sort((a, b) => a - b);
    return percentile(arr, 0.5);
  });

  const residuals: number[] = [];
  for (const [bi, rg, bg] of pts) {
    residuals.push(Math.hypot(rg - medRG[bi]!, bg - medBG[bi]!));
  }
  residuals.sort((a, b) => a - b);
  return percentile(residuals, 0.9);
}

function estimateChromaticity(
  source: SrgbImageLike,
  rawLinear?: LinearImageLike | null,
  frame?: FrameEvidenceLike | null,
): 'color' | 'bw' | 'uncertain' {
  const monoRes90 = measureMonochromeResidual90(source, rawLinear, frame);
  if (monoRes90 === null) return 'uncertain';
  if (monoRes90 < 0.062) return 'bw';
  if (monoRes90 <= 0.078) return 'uncertain';
  return 'color';
}

function estimateExposureExtreme(
  source: SrgbImageLike,
  rawLinear?: LinearImageLike | null,
  frame?: FrameEvidenceLike | null,
): boolean {
  const useLin = Boolean(rawLinear && rawLinear.width === source.width && rawLinear.height === source.height);
  const x0 = frame ? clamp(Math.floor(frame.x + frame.w * 0.1), 0, source.width - 1) : 0;
  const x1 = frame ? clamp(Math.ceil(frame.x + frame.w * 0.9), x0 + 1, source.width) : source.width;
  const y0 = frame ? clamp(Math.floor(frame.y + frame.h * 0.1), 0, source.height - 1) : 0;
  const y1 = frame ? clamp(Math.ceil(frame.y + frame.h * 0.9), y0 + 1, source.height) : source.height;
  const step = Math.max(1, Math.floor(Math.sqrt(((x1 - x0) * (y1 - y0)) / 1500)));
  const lumas: number[] = [];
  for (let y = y0; y < y1; y += step) {
    for (let x = x0; x < x1; x += step) {
      let yv: number;
      if (useLin && rawLinear) {
        const k = (y * source.width + x) * 3;
        yv = luma709(rawLinear.data[k]!, rawLinear.data[k + 1]!, rawLinear.data[k + 2]!);
      } else {
        const k = (y * source.width + x) * 4;
        if (source.data[k + 3]! < 128) continue;
        yv = luma709(srgbByteToLinear(source.data[k]!), srgbByteToLinear(source.data[k + 1]!), srgbByteToLinear(source.data[k + 2]!));
      }
      if (Number.isFinite(yv)) lumas.push(yv);
    }
  }
  if (lumas.length < 30) return false;
  lumas.sort((a, b) => a - b);
  const med = percentile(lumas, 0.5);
  return med < 0.01 || med > 0.88;
}

/**
 * Unified confidence-aware input analyzer for SKIMRE's Negative Lab.
 * Produces structured evidence, review reasons, and safe defaults WITHOUT
 * inventing probabilities, without assuming an orange mask, and without
 * defaulting unknown stocks to UltraMax 400.
 */
export function analyzeNegativeInput(input: NegativeAnalysisInput): NegativeAnalysisSummary {
  const { source, rawLinear, meta, frame, manualBaseLinear, rollContext, flatFieldRefRgb } = input;
  const reasons: ReviewReason[] = [];

  // 1) Stock & roll-mode metadata (fallback to inferColorModeFromRoll / filename stock tokens).
  const rollModeHint = inferColorModeFromRoll(meta?.rollDevMethod, meta?.rollStock);
  const fileModeHint = rollModeHint ? null : inferColorModeFromFileName(meta?.fileName);
  const stockMeta = inferFilmStockFromMeta({
    rollStock: meta?.rollStock,
    rollDevMethod: meta?.rollDevMethod,
    keywords: meta?.keywords,
  });

  const isSlideMeta = rollModeHint === 'slide' || fileModeHint === 'slide' || stockMeta?.match.stock.colorMode === 'slide';
  const isBwMeta = rollModeHint === 'bw' || fileModeHint === 'bw' || stockMeta?.match.stock.colorMode === 'bw';

  // 2) Frame evidence (do NOT rerun CV here — caller passes memoized frame).
  const frameQuality: 'good' | 'weak' | 'none' = !frame
    ? 'none'
    : frame.quality
      ? frame.quality
      : (frame.confidence ?? 0) >= 0.65
        ? 'good'
        : (frame.confidence ?? 0) > 0
          ? 'weak'
          : 'none';
  const angleDeg = frame ? (frame.angleDeg ?? frame.angle ?? 0) : 0;
  const skewDetected = Boolean(frame && typeof frame.perspectiveSkewDeg === 'number' && frame.perspectiveSkewDeg > 1.5);
  const geometryNeeded = Boolean(frame && frameQuality !== 'none' && (Math.abs(angleDeg) > 0.35 || skewDetected));
  if (frameQuality !== 'good') reasons.push('FRAME_WEAK');

  // 3) Film base evidence (manual > measured rebate > compatible roll-scoped base > none).
  const borderResult = sampleBorderFilmBase(source, rawLinear, frame, {
    flatFieldRefRgb,
    isBw: isBwMeta,
    isSlide: isSlideMeta,
  });
  let filmBase = borderResult.evidence;
  const borderPresence = frame ? inferBorderPresence(source.width, source.height, frame) : borderResult.borderPresence;

  if (manualBaseLinear && manualBaseLinear.every((v) => Number.isFinite(v) && v > EPS)) {
    const { deltaD, illuminantSeparated } = computeRelativeDeltaD(manualBaseLinear, flatFieldRefRgb);
    filmBase = {
      measurable: true,
      baseClass: classifyFilmBaseDeltaD(deltaD, { isBw: isBwMeta, isSlide: isSlideMeta }),
      sampleLinear: [manualBaseLinear[0], manualBaseLinear[1], manualBaseLinear[2]],
      relativeDeltaD: deltaD,
      patchCount: 1,
      sideAgreementD: null,
      spreadD: null,
      sprocketRejected: borderResult.evidence.sprocketRejected,
      illuminantSeparated,
      source: 'manual-linear',
    };
  }

  // Scoped roll calibration compatibility (never stamp an orange C-41 base onto B&W or clear-base!).
  const rollHasBase = Boolean(rollContext?.baseLinear && rollContext.baseLinear.every((v) => Number.isFinite(v) && v > EPS));
  const rollCompatible = Boolean(
    rollContext &&
    (!rollContext.baseClass ||
      !filmBase.measurable ||
      filmBase.baseClass === 'unknown' ||
      rollContext.baseClass === filmBase.baseClass),
  );
  if (!filmBase.measurable && rollHasBase && rollCompatible && !isSlideMeta) {
    const rb = rollContext!.baseLinear!;
    const { deltaD, illuminantSeparated } = computeRelativeDeltaD(rb, flatFieldRefRgb);
    filmBase = {
      measurable: true,
      baseClass: rollContext!.baseClass ?? classifyFilmBaseDeltaD(deltaD, { isBw: isBwMeta }),
      sampleLinear: [rb[0], rb[1], rb[2]],
      relativeDeltaD: deltaD,
      patchCount: 0,
      sideAgreementD: null,
      spreadD: null,
      sprocketRejected: borderResult.evidence.sprocketRejected,
      illuminantSeparated,
      source: 'roll-inherited',
    };
  } else if (filmBase.measurable && rollHasBase && rollContext?.baseClass && filmBase.baseClass !== rollContext.baseClass) {
    reasons.push('BASE_CLASS_CONFLICT');
  }

  if (!isSlideMeta && !filmBase.measurable) {
    reasons.push('NO_BASE');
  } else if (filmBase.spreadD !== null && filmBase.spreadD > 0.045) {
    reasons.push('BASE_SPREAD_HIGH');
  } else if (filmBase.sideAgreementD !== null && filmBase.sideAgreementD > 0.06) {
    reasons.push('BASE_SPREAD_HIGH');
  }

  // 4) Chromaticity (meta wins; otherwise luminance-binned 1D monochrome residual).
  const chromaticity: 'color' | 'bw' | 'uncertain' = isBwMeta
    ? 'bw'
    : estimateChromaticity(source, rawLinear, frame);

  // 5) Polarity (explicit metadata / filename / measured orange rebate / strong positive slide signature).
  const posCheck = !isBwMeta && !isSlideMeta && source.data.length >= source.width * source.height * 4
    ? isLikelyAlreadyPositive(meta?.fileName ?? '', { width: source.width, height: source.height, data: source.data }, { baseClass: filmBase.baseClass })
    : { likely: false, reason: null };
  let polarity: 'negative' | 'positive' | 'uncertain' = 'negative';
  if (isSlideMeta || (meta?.fileName && isPositiveFilename(meta.fileName))) {
    polarity = 'positive';
    if (!isSlideMeta) reasons.push('POSSIBLE_POSITIVE');
  } else if (filmBase.baseClass === 'orange-mask' || filmBase.baseClass === 'bw-neutral') {
    polarity = 'negative';
  } else if (posCheck.likely) {
    polarity = 'positive';
    reasons.push('POSSIBLE_POSITIVE');
  } else if (borderPresence === 'none' && !filmBase.measurable) {
    polarity = 'uncertain';
  }

  // 6) Profile availability — NEVER silently default unknown RAWs to UltraMax 400!
  const profile: ProfileHint = input.profile
    ? input.profile
    : stockMeta
      ? {
          available: true,
          kind: stockMeta.match.stock.hasSensitometry ? 'measured' : 'heuristic',
          id: stockMeta.match.stock.presetId,
          source: 'meta',
        }
      : { available: false, kind: 'none', source: 'none' };
  if (!profile.available && !isBwMeta && !isSlideMeta) {
    reasons.push('UNKNOWN_STOCK');
  }

  // 7) Lighting guard (when positive sample callback is provided).
  const lightingGuard: LightingGuard = input.samplePositiveLinear
    ? classifyLightingGuard(input.samplePositiveLinear)
    : 'normal';
  if (
    lightingGuard === 'warm-dominant' ||
    lightingGuard === 'cool-dominant' ||
    lightingGuard === 'high-chroma-stage'
  ) {
    reasons.push('LIGHTING_CAST_AMBIGUOUS');
  }

  // 8) Exposure sanity & orientation certainty (never blind 180° flip!).
  if (estimateExposureExtreme(source, rawLinear, frame)) {
    reasons.push('EXTREME_EXPOSURE');
  }
  const orientationConfident: 'high' | 'low' | 'unknown' = meta?.exifOrientationKnown
    ? 'high'
    : 'unknown';
  if (Math.abs(angleDeg) > 8 && frameQuality !== 'good') {
    reasons.push('ROTATION_UNCERTAIN');
  }

  const uniqueReasons = [...new Set(reasons)];
  const wbCap = effectiveWbStrength(1, lightingGuard);
  const strongOrangeRebate = Boolean(
    filmBase.measurable &&
    filmBase.baseClass === 'orange-mask' &&
    filmBase.relativeDeltaD &&
    filmBase.relativeDeltaD[2]! - filmBase.relativeDeltaD[0]! >= 0.24,
  );
  const colorMode: 'rawlinear' | 'bw' | 'slide' = isSlideMeta
    ? 'slide'
    : isBwMeta
      ? 'bw'
      : chromaticity === 'bw' && !strongOrangeRebate
        ? 'bw'
        : polarity === 'positive'
          ? 'slide'
          : 'rawlinear';

  return {
    polarity,
    chromaticity,
    borderPresence,
    filmBase,
    frame: {
      rect: frame ? { x: frame.x, y: frame.y, w: frame.w, h: frame.h } : null,
      angleDeg,
      perspectiveSkewDetected: skewDetected,
      quality: frameQuality,
    },
    geometryNeeded,
    orientationConfident,
    lightingGuard,
    profile,
    rollCalibration: {
      available: Boolean(rollContext && (rollHasBase || rollContext.hasLockedAnchors)),
      rollId: rollContext?.rollId ?? null,
      hasBase: rollHasBase,
      hasLockedAnchors: Boolean(rollContext?.hasLockedAnchors),
      compatibleWithCurrentFrame: rollCompatible,
    },
    needsReview: uniqueReasons.length > 0,
    reasons: uniqueReasons,
    recommendedPipeline: {
      colorMode,
      allowAutoWb: colorMode === 'rawlinear' && wbCap > 0,
      wbCap,
      deskewDeg: frameQuality === 'good' && Math.abs(angleDeg) <= 45 ? Math.round(angleDeg * 10) / 10 : 0,
      applyCrop: frameQuality === 'good' && borderPresence !== 'none',
      needsManualBase: colorMode !== 'slide' && !filmBase.measurable,
    },
  };
}
