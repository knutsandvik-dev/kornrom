/**
 * Universal, non-orange-assuming film-base sampler & classifier.
 *
 * Design principles:
 * - Works identically in linear float32 RGB (no 8-bit quantization).
 * - Never assumes a color negative has an orange mask: supports orange-mask,
 *   clear-base color negatives (e.g. Harman Phoenix 200), tinted/non-orange masks,
 *   B&W neutral bases, E-6 slide positives, and unknown/borderless scans.
 * - Uses exposure-invariant relative optical density ΔD = [-log10(R/Y), -log10(G/Y), -log10(B/Y)]
 *   (or illuminant-divided density when an absolute flat-field reference RGB is provided).
 * - Explicitly rejects dark scanner beds, bright sprocket holes, and borderless image content
 *   (never samples foliage/scene shadows as film base).
 * - Reports transparent, measurable evidence (no arbitrary fake probability scores).
 */
import type { LinearRgb } from './negativeLinear';

export type FilmBaseClass =
  | 'orange-mask'
  | 'clear'
  | 'tinted-non-orange'
  | 'bw-neutral'
  | 'slide-positive'
  | 'unknown';

export type FilmBaseSource =
  | 'flatfield+rebate'
  | 'rebate-multi-side'
  | 'rebate-single-side'
  | 'manual-linear'
  | 'roll-inherited'
  | 'frame-fallback'
  | 'none';

export type BaseReviewReason =
  | 'NO_BASE'
  | 'BASE_SPREAD_HIGH'
  | 'BASE_CLASS_CONFLICT'
  | 'BORDERLESS_FRAME';

export type BorderPresence = '4-side' | '2-side' | '1-side' | 'none';

export interface FilmBaseEvidence {
  measurable: boolean;
  baseClass: FilmBaseClass;
  /** Exact float32 linear RGB sample (unquantized). */
  sampleLinear: [number, number, number] | null;
  /** Display sRGB 0..255 preview derived from sampleLinear (for UI swatches / legacy v1 sidecars). */
  sampleSrgb: [number, number, number] | null;
  /** Exposure-invariant relative log density: [-log10(R/Y), -log10(G/Y), -log10(B/Y)]. */
  relativeDensity: [number, number, number] | null;
  source: FilmBaseSource;
  borderPresence: BorderPresence;
  patchCount: number;
  /** Max per-channel ΔD disagreement between agreeing rebate side medians (lower = better). */
  sideAgreementD: number | null;
  /** Max per-channel p90–p10 spread in log10 density across accepted patches. */
  spreadD: number | null;
  /** Count of bright rebate patches explicitly rejected as bare-backlight sprocket holes. */
  sprocketRejected: number;
  /** True when an absolute backlight reference RGB was supplied to separate light cast from film tint. */
  illuminantSeparated: boolean;
  needsManualReview: boolean;
  reasons: BaseReviewReason[];
}

export interface RebateFrameRect {
  x: number;
  y: number;
  w: number;
  h: number;
  /** Optional clockwise rotation of the frame in degrees (supports oriented 0–360° scans). */
  angle?: number;
}

export interface FilmBaseClassifyOptions {
  /** Absolute linear RGB of the empty backlight (e.g. preserved flatField.refRgb). */
  illuminantRef?: readonly [number, number, number] | null;
  /** Explicit user/metadata mode override. */
  forceMode?: 'bw' | 'slide' | 'color' | null;
  /** Optional datasheet D-min prior used ONLY as a soft conflict warning (never filters patches!). */
  expectedDMin?: { r: number; g: number; b: number } | null;
}

export interface RebateSampleOptions extends FilmBaseClassifyOptions {
  /** Radius in pixels for each median patch (default 4 -> 9×9 patch). */
  patchRadius?: number;
  /** Max allowed per-channel p90–p10 log10 spread inside one patch (default 0.06 dex). */
  maxPatchSpreadD?: number;
  /** Max allowed per-channel ΔD deviation from side median for inlier patches (default 0.06 dex). */
  maxClusterDeltaD?: number;
  /** Max allowed per-channel ΔD disagreement between opposite sides (default 0.08 dex). */
  maxSideAgreementD?: number;
  /** Minimum valid linear luminance to reject black film holder/bed (default 0.004). */
  minValidLuma?: number;
}

const EPS = 1e-6;
const INV_LN10 = Math.LOG10E;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const luma709 = (r: number, g: number, b: number): number => 0.2126 * r + 0.7152 * g + 0.0722 * b;

const isValidPositiveRgb = (
  rgb: readonly [number, number, number] | null | undefined,
): rgb is readonly [number, number, number] =>
  Boolean(
    rgb &&
      rgb.length === 3 &&
      Number.isFinite(rgb[0]) &&
      Number.isFinite(rgb[1]) &&
      Number.isFinite(rgb[2]) &&
      rgb[0] > EPS &&
      rgb[1] > EPS &&
      rgb[2] > EPS,
  );

export function linearToSrgbByte(lin: number): number {
  const x = clamp(Number.isFinite(lin) ? lin : 0, 0, 1);
  const s = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
  return clamp(Math.round(s * 255), 0, 255);
}

export function linearRgbToSrgbBytes(rgb: readonly [number, number, number]): [number, number, number] {
  return [linearToSrgbByte(rgb[0]), linearToSrgbByte(rgb[1]), linearToSrgbByte(rgb[2])];
}

export function srgbBytesToLinearRgbTuple(rgb: readonly [number, number, number]): [number, number, number] {
  const toLin = (v: number): number => {
    const s = clamp((Number.isFinite(v) ? v : 255) / 255, 0, 1);
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return [toLin(rgb[0]), toLin(rgb[1]), toLin(rgb[2])];
}

function median(values: readonly number[]): number {
  const s = [...values].sort((a, b) => a - b);
  const n = s.length;
  if (n === 0) return 0;
  const mid = n >> 1;
  return n % 2 === 1 ? s[mid]! : 0.5 * (s[mid - 1]! + s[mid]!);
}

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = clamp(Math.floor(p * (sorted.length - 1)), 0, sorted.length - 1);
  return sorted[idx]!;
}

/**
 * Exposure-invariant relative optical density:
 * `ΔD_c = -log10((I_c / L_c) / Y_norm)`.
 * Scaling `I` by any exposure factor `2^EV` leaves `ΔD` strictly unchanged.
 */
export function computeRelativeDensity(
  rgbLin: readonly [number, number, number],
  illuminantRef?: readonly [number, number, number] | null,
): [number, number, number] | null {
  if (!isValidPositiveRgb(rgbLin)) return null;
  const hasIll = isValidPositiveRgb(illuminantRef);
  const r = hasIll ? rgbLin[0] / illuminantRef[0] : rgbLin[0];
  const g = hasIll ? rgbLin[1] / illuminantRef[1] : rgbLin[1];
  const b = hasIll ? rgbLin[2] / illuminantRef[2] : rgbLin[2];
  const y = luma709(r, g, b);
  if (!Number.isFinite(y) || y <= EPS) return null;
  return [
    -Math.log(Math.max(EPS, r / y)) * INV_LN10,
    -Math.log(Math.max(EPS, g / y)) * INV_LN10,
    -Math.log(Math.max(EPS, b / y)) * INV_LN10,
  ];
}

/**
 * Classifies a film-base linear RGB sample without assuming an orange mask.
 * Thresholds derived from transmittance physics and the repo's verified C-41/ECN-2 profiles
 * (whose datasheet `dMin(B - R)` spans ~0.61–0.74 dex).
 */
export function classifyFilmBase(
  sampleLinear: readonly [number, number, number] | null,
  opts: FilmBaseClassifyOptions = {},
): { baseClass: FilmBaseClass; relativeDensity: [number, number, number] | null; illuminantSeparated: boolean } {
  const illuminantSeparated = isValidPositiveRgb(opts.illuminantRef);
  if (opts.forceMode === 'slide') {
    return {
      baseClass: 'slide-positive',
      relativeDensity: sampleLinear ? computeRelativeDensity(sampleLinear, opts.illuminantRef) : null,
      illuminantSeparated,
    };
  }
  if (opts.forceMode === 'bw') {
    return {
      baseClass: 'bw-neutral',
      relativeDensity: sampleLinear ? computeRelativeDensity(sampleLinear, opts.illuminantRef) : null,
      illuminantSeparated,
    };
  }
  if (!isValidPositiveRgb(sampleLinear)) {
    return { baseClass: 'unknown', relativeDensity: null, illuminantSeparated };
  }
  const relD = computeRelativeDensity(sampleLinear, opts.illuminantRef);
  if (!relD) {
    return { baseClass: 'unknown', relativeDensity: null, illuminantSeparated };
  }
  const maxAbs = Math.max(Math.abs(relD[0]), Math.abs(relD[1]), Math.abs(relD[2]));
  const dBR = relD[2] - relD[0];
  // Clear acetate/PET base (including clear-base color negatives such as Harman Phoenix 200).
  if (maxAbs < 0.06) {
    return { baseClass: 'clear', relativeDensity: relD, illuminantSeparated };
  }
  // Orange/warm-masked color negative: Blue denser than Green denser than Red.
  if (relD[2] > relD[1] && relD[1] > relD[0] && dBR >= 0.14) {
    return { baseClass: 'orange-mask', relativeDensity: relD, illuminantSeparated };
  }
  // Weakly tinted, bluish/cyan/magenta/green/aged non-orange base.
  return { baseClass: 'tinted-non-orange', relativeDensity: relD, illuminantSeparated };
}

interface PatchSample {
  rgb: [number, number, number];
  luma: number;
  spreadD: number;
}

/** Float32 linear median patch sampler with exposure-invariant log10 spread. */
export function sampleLinearPatch(
  lin: LinearRgb,
  x: number,
  y: number,
  radius = 4,
): { rgb: [number, number, number]; spreadD: number; validCount: number } | null {
  const { width, height, data } = lin;
  if (width <= 0 || height <= 0 || data.length < width * height * 3) return null;
  const r = Math.max(0, Math.min(16, Math.round(radius)));
  const x0 = Math.max(0, x - r);
  const y0 = Math.max(0, y - r);
  const x1 = Math.min(width - 1, x + r);
  const y1 = Math.min(height - 1, y + r);
  const ch: [number[], number[], number[]] = [[], [], []];
  for (let yy = y0; yy <= y1; yy++) {
    for (let xx = x0; xx <= x1; xx++) {
      const k = (yy * width + xx) * 3;
      const rv = data[k]!;
      const gv = data[k + 1]!;
      const bv = data[k + 2]!;
      if (Number.isFinite(rv) && Number.isFinite(gv) && Number.isFinite(bv) && rv > EPS && gv > EPS && bv > EPS) {
        ch[0].push(rv);
        ch[1].push(gv);
        ch[2].push(bv);
      }
    }
  }
  const minSamples = Math.max(1, Math.floor(((2 * r + 1) * (2 * r + 1)) * 0.6));
  if (ch[0].length < minSamples) return null;
  const medRgb: [number, number, number] = [0, 0, 0];
  let maxSpreadD = 0;
  for (let c = 0; c < 3; c++) {
    const s = ch[c]!.sort((a, b) => a - b);
    medRgb[c] = percentile(s, 0.5);
    const p10 = Math.max(EPS, percentile(s, 0.1));
    const p90 = Math.max(p10, percentile(s, 0.9));
    const spread = Math.log(p90 / p10) * INV_LN10;
    if (spread > maxSpreadD) maxSpreadD = spread;
  }
  return { rgb: medRgb, spreadD: maxSpreadD, validCount: ch[0].length };
}

function emptyEvidence(
  reasons: BaseReviewReason[],
  opts: FilmBaseClassifyOptions = {},
  sprocketRejected = 0,
): FilmBaseEvidence {
  const baseClass: FilmBaseClass =
    opts.forceMode === 'slide'
      ? 'slide-positive'
      : opts.forceMode === 'bw'
        ? 'bw-neutral'
        : 'unknown';
  return {
    measurable: false,
    baseClass,
    sampleLinear: null,
    sampleSrgb: null,
    relativeDensity: null,
    source: 'none',
    borderPresence: 'none',
    patchCount: 0,
    sideAgreementD: null,
    spreadD: null,
    sprocketRejected,
    illuminantSeparated: isValidPositiveRgb(opts.illuminantRef),
    needsManualReview: true,
    reasons,
  };
}

function maxChannelDeltaD(a: readonly [number, number, number], b: readonly [number, number, number]): number {
  return Math.max(
    Math.abs(Math.log(Math.max(EPS, a[0]) / Math.max(EPS, b[0])) * INV_LN10),
    Math.abs(Math.log(Math.max(EPS, a[1]) / Math.max(EPS, b[1])) * INV_LN10),
    Math.abs(Math.log(Math.max(EPS, a[2]) / Math.max(EPS, b[2])) * INV_LN10),
  );
}

function hasExpectedClassConflict(
  measuredClass: FilmBaseClass,
  expectedDMin?: { r: number; g: number; b: number } | null,
): boolean {
  if (!expectedDMin || measuredClass === 'unknown' || measuredClass === 'bw-neutral' || measuredClass === 'slide-positive') {
    return false;
  }
  const expDBR = expectedDMin.b - expectedDMin.r;
  const expectsOrange = expDBR >= 0.35 && expectedDMin.b > expectedDMin.g && expectedDMin.g > expectedDMin.r;
  if (expectsOrange && measuredClass !== 'orange-mask') return true;
  if (Math.abs(expDBR) < 0.08 && measuredClass === 'orange-mask') return true;
  return false;
}

/**
 * Estimates the unexposed film base from the 4 rebate sides strictly OUTSIDE `frame`.
 * Never rejects non-orange/clear/B&W rebates, explicitly excludes sprocket-hole backlight
 * spikes, and refuses to sample borderless images (`frame == null` or no exterior rebate).
 */
export function estimateFilmBaseFromRebate(
  lin: LinearRgb,
  frame: RebateFrameRect | null,
  opts: RebateSampleOptions = {},
): FilmBaseEvidence {
  if (!frame || !Number.isFinite(frame.w) || !Number.isFinite(frame.h) || frame.w <= 0 || frame.h <= 0) {
    return emptyEvidence(['BORDERLESS_FRAME', 'NO_BASE'], opts);
  }
  const { width, height } = lin;
  const radius = opts.patchRadius ?? 4;
  const pad = radius + 1;
  const maxPatchSpreadD = opts.maxPatchSpreadD ?? 0.06;
  const maxClusterDeltaD = opts.maxClusterDeltaD ?? 0.06;
  const maxSideAgreementD = opts.maxSideAgreementD ?? 0.08;
  const minValidLuma = opts.minValidLuma ?? 0.004;
  const illRef = isValidPositiveRgb(opts.illuminantRef) ? opts.illuminantRef : null;
  const illLuma = illRef ? luma709(illRef[0], illRef[1], illRef[2]) : null;

  // Quick borderless check: if the frame fills almost the entire image on all 4 sides,
  // there is no rebate to sample — never fall back to scene pixels!
  const hasTop = frame.y >= pad * 2 + 2;
  const hasBot = height - (frame.y + frame.h) >= pad * 2 + 2;
  const hasLeft = frame.x >= pad * 2 + 2;
  const hasRight = width - (frame.x + frame.w) >= pad * 2 + 2;
  if (!hasTop && !hasBot && !hasLeft && !hasRight) {
    return emptyEvidence(['BORDERLESS_FRAME', 'NO_BASE'], opts);
  }

  const rad = ((frame.angle ?? 0) * Math.PI) / 180;
  const cosA = Math.cos(rad);
  const sinA = Math.sin(rad);
  const cx = frame.x + frame.w * 0.5;
  const cy = frame.y + frame.h * 0.5;

  const toWorld = (lx: number, ly: number): [number, number] => [
    Math.round(cx + lx * cosA - ly * sinA),
    Math.round(cy + lx * sinA + ly * cosA),
  ];

  const sides: PatchSample[][] = [[], [], [], []]; // top, bottom, left, right
  let sprocketRejected = 0;

  const probe = (px: number, py: number, sideIdx: number): void => {
    if (px < pad || py < pad || px >= width - pad || py >= height - pad) return;
    const p = sampleLinearPatch(lin, px, py, radius);
    if (!p) return;
    const lum = luma709(p.rgb[0], p.rgb[1], p.rgb[2]);
    // Exclude black scanner bed / film holder.
    if (lum < minValidLuma) return;
    // Exclude pure backlight sprocket holes when empty-light reference luminance is known
    // (real film base always has D_min > 0, so transmitted light is strictly below backlight).
    if (illLuma !== null && lum > illLuma * 0.92) {
      sprocketRejected++;
      return;
    }
    // Exclude textured/mixed edges (e.g. emulsion text, frame boundary, dust).
    if (p.spreadD > maxPatchSpreadD) return;
    sides[sideIdx]!.push({ rgb: p.rgb, luma: lum, spreadD: p.spreadD });
  };

  const fracs = [0.22, 0.36, 0.5, 0.64, 0.78];
  const dists = [0.05, 0.08, 0.11, 0.145, 0.18];
  const hw = frame.w * 0.5;
  const hh = frame.h * 0.5;

  for (const f of fracs) {
    const lx = (f - 0.5) * frame.w;
    const ly = (f - 0.5) * frame.h;
    for (const d of dists) {
      const [tx, ty] = toWorld(lx, -(hh + height * d));
      probe(tx, ty, 0);
      const [bx, by] = toWorld(lx, hh + height * d);
      probe(bx, by, 1);
      const [lex, ley] = toWorld(-(hw + width * d), ly);
      probe(lex, ley, 2);
      const [rix, riy] = toWorld(hw + width * d, ly);
      probe(rix, riy, 3);
    }
  }

  // Filter out bright bare-backlight sprocket-hole outliers per side (even without flat-field).
  // Use the lower-median luminance cluster as the film-base anchor because sprocket holes are
  // always brighter than the translucent film base.
  const summarizeSide = (raw: PatchSample[]): { rgb: [number, number, number]; spreadD: number; count: number } | null => {
    if (raw.length < 3) return null;
    const sortedL = raw.map((p) => p.luma).sort((a, b) => a - b);
    const anchorLum = percentile(sortedL, 0.45);
    const filtered: PatchSample[] = [];
    for (const p of raw) {
      if (p.luma > anchorLum * 1.38) {
        sprocketRejected++;
        continue;
      }
      filtered.push(p);
    }
    if (filtered.length < 3) return null;
    const center: [number, number, number] = [
      median(filtered.map((p) => p.rgb[0])),
      median(filtered.map((p) => p.rgb[1])),
      median(filtered.map((p) => p.rgb[2])),
    ];
    const inliers = filtered.filter((p) => maxChannelDeltaD(p.rgb, center) <= maxClusterDeltaD);
    if (inliers.length < 3 || inliers.length < Math.ceil(filtered.length * 0.55)) return null;
    const rgb: [number, number, number] = [
      median(inliers.map((p) => p.rgb[0])),
      median(inliers.map((p) => p.rgb[1])),
      median(inliers.map((p) => p.rgb[2])),
    ];
    const spreadD = Math.max(...inliers.map((p) => p.spreadD));
    return { rgb, spreadD, count: inliers.length };
  };

  const summaries = sides.map((arr) => summarizeSide(arr));
  const validSides = summaries
    .map((s, idx) => (s ? { ...s, idx } : null))
    .filter((s): s is { rgb: [number, number, number]; spreadD: number; count: number; idx: number } => s !== null);

  if (validSides.length === 0) {
    // Check if there were raw patches rejected purely due to high spread/inconsistency.
    const totalRaw = sides.reduce((acc, s) => acc + s.length, 0);
    return emptyEvidence(totalRaw >= 3 ? ['BASE_SPREAD_HIGH', 'NO_BASE'] : ['NO_BASE'], opts, sprocketRejected);
  }

  // Pick the largest mutually agreeing side group in log-density space.
  let bestGroup: typeof validSides = [validSides[0]!];
  for (const seed of validSides) {
    const grp = validSides.filter((s) => maxChannelDeltaD(s.rgb, seed.rgb) <= maxSideAgreementD);
    if (grp.length > bestGroup.length) bestGroup = grp;
  }

  const chosenRgb: [number, number, number] = [
    median(bestGroup.map((s) => s.rgb[0])),
    median(bestGroup.map((s) => s.rgb[1])),
    median(bestGroup.map((s) => s.rgb[2])),
  ];
  const totalPatches = bestGroup.reduce((sum, s) => sum + s.count, 0);
  const spreadD = Math.max(...bestGroup.map((s) => s.spreadD));
  let sideAgreementD = 0;
  for (let i = 0; i < bestGroup.length; i++) {
    for (let j = i + 1; j < bestGroup.length; j++) {
      const d = maxChannelDeltaD(bestGroup[i]!.rgb, bestGroup[j]!.rgb);
      if (d > sideAgreementD) sideAgreementD = d;
    }
  }

  const borderPresence: BorderPresence =
    bestGroup.length >= 3 ? '4-side' : bestGroup.length === 2 ? '2-side' : '1-side';

  const source: FilmBaseSource = illRef
    ? 'flatfield+rebate'
    : bestGroup.length >= 2
      ? 'rebate-multi-side'
      : 'rebate-single-side';

  const { baseClass, relativeDensity, illuminantSeparated } = classifyFilmBase(chosenRgb, opts);
  const reasons: BaseReviewReason[] = [];
  if (spreadD > maxPatchSpreadD * 0.85 || sideAgreementD > maxSideAgreementD * 0.9) {
    reasons.push('BASE_SPREAD_HIGH');
  }
  if (hasExpectedClassConflict(baseClass, opts.expectedDMin)) {
    reasons.push('BASE_CLASS_CONFLICT');
  }

  const needsManualReview =
    baseClass === 'unknown' ||
    reasons.includes('BASE_CLASS_CONFLICT') ||
    (bestGroup.length === 1 && totalPatches < 5) ||
    reasons.includes('BASE_SPREAD_HIGH');

  return {
    measurable: true,
    baseClass,
    sampleLinear: chosenRgb,
    sampleSrgb: linearRgbToSrgbBytes(chosenRgb),
    relativeDensity,
    source,
    borderPresence,
    patchCount: totalPatches,
    sideAgreementD: bestGroup.length >= 2 ? sideAgreementD : null,
    spreadD,
    sprocketRejected,
    illuminantSeparated,
    needsManualReview,
    reasons,
  };
}

/** Manual linear float32 eyedropper sampling with full classification evidence. */
export function sampleManualFilmBaseLinear(
  lin: LinearRgb,
  x: number,
  y: number,
  opts: FilmBaseClassifyOptions & { patchRadius?: number } = {},
): FilmBaseEvidence {
  const patch = sampleLinearPatch(lin, x, y, opts.patchRadius ?? 4);
  if (!patch) return emptyEvidence(['NO_BASE'], opts);
  const { baseClass, relativeDensity, illuminantSeparated } = classifyFilmBase(patch.rgb, opts);
  const reasons: BaseReviewReason[] = [];
  if (patch.spreadD > 0.08) reasons.push('BASE_SPREAD_HIGH');
  if (hasExpectedClassConflict(baseClass, opts.expectedDMin)) reasons.push('BASE_CLASS_CONFLICT');
  return {
    measurable: true,
    baseClass,
    sampleLinear: patch.rgb,
    sampleSrgb: linearRgbToSrgbBytes(patch.rgb),
    relativeDensity,
    source: 'manual-linear',
    borderPresence: '1-side',
    patchCount: 1,
    sideAgreementD: null,
    spreadD: patch.spreadD,
    sprocketRejected: 0,
    illuminantSeparated,
    needsManualReview: baseClass === 'unknown' || reasons.length > 0,
    reasons,
  };
}
