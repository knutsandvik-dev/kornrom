/**
 * Camera-specific 24-patch ColorChecker Classic 3x3 calibration solver.
 *
 * Pure deterministic math (zero external deps):
 *  - 4-point projective homography sampling (DLT 8x8 Gaussian elimination) with bilinear fallback
 *  - Pre-tone linear Float32 buffer sampling helper (`sampleColorCheckerPatchesLinear`) + trimmed mean
 *  - Luminance-weighted ridge-regularized least-squares 3x3 solver with scale-invariant λ
 *  - Exact CIEDE2000 (Sharma et al. 2005) and exact CIE Lab constants `(6/29)^3`, `841/108`
 *  - Metadata-keyed profile storage (camera, illuminant, stock, decodeSpace) with legacy array read
 */

import type { Matrix3x3 } from './negativePhysics';

export interface Point2D {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface ColorCheckerMetadata {
  cameraModel?: string;
  illuminant?: string;
  filmStockId?: string;
  decodeSpace?: 'srgb-cam' | 'raw-neutral';
  savedAt?: number;
  meanDeAfter?: number;
  maxDeAfter?: number;
}

export interface StoredColorCheckerProfile {
  version: 2;
  matrix: Matrix3x3;
  meta: ColorCheckerMetadata;
}

export interface ColorCheckerSolveOptions {
  /** Weight patches inversely by luminance (`1 / max(0.025, Y)`) for perceptual balance. Default true. */
  perceptualWeight?: boolean;
  /** Row-normalize output matrix to preserve neutral grays (`rowSum = 1`). Default false. */
  rowNormalize?: boolean;
}

export interface ColorCheckerResult {
  matrix: Matrix3x3;
  meanDeBefore: number;
  meanDeAfter: number;
  maxDeAfter: number;
  patchesSampled: number;
}

export type Homography3x3 = readonly [
  number, number, number,
  number, number, number,
  number, number, number,
];

const CC_STORAGE_KEY = 'kornrom.negative.colorchecker.v1';

// Exact CIE 1976 constants: ε = (6/29)^3, κ/116 = (29/6)^2 / 3 = 841/108
const CIE_EPS = (6 / 29) ** 3;
const CIE_SLOPE = 841 / 108;

/** Standard ColorChecker Classic 24-patch sRGB reference values (row-major 4x6, D65). */
export const COLOR_CHECKER_SRGB24: readonly (readonly [number, number, number])[] = [
  // Row 1
  [115, 82, 68], [194, 150, 130], [98, 122, 157], [87, 108, 67], [133, 128, 177], [103, 189, 170],
  // Row 2
  [214, 126, 44], [80, 91, 166], [193, 90, 99], [94, 60, 108], [157, 188, 64], [224, 163, 46],
  // Row 3
  [56, 61, 150], [70, 148, 73], [175, 54, 60], [231, 199, 31], [187, 86, 149], [8, 133, 161],
  // Row 4 (neutral grayscale ramp)
  [243, 243, 242], [200, 200, 200], [160, 160, 160], [122, 122, 121], [85, 85, 85], [52, 52, 52],
];

const srgbToLin = (v: number): number => {
  const c = Math.max(0, Math.min(1, v));
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

const linToLab = (r: number, g: number, b: number): [number, number, number] => {
  const rl = Math.max(0, r);
  const gl = Math.max(0, g);
  const bl = Math.max(0, b);
  // Linear sRGB -> XYZ (D65)
  const x = (0.4124564 * rl + 0.3575761 * gl + 0.1804375 * bl) / 0.95047;
  const y = 0.2126729 * rl + 0.7151522 * gl + 0.0721750 * bl;
  const z = (0.0193339 * rl + 0.1191920 * gl + 0.9503041 * bl) / 1.08883;
  const f = (t: number): number => (t > CIE_EPS ? Math.cbrt(t) : CIE_SLOPE * t + 16 / 116);
  const fx = f(x);
  const fy = f(y);
  const fz = f(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
};

/** Exact CIEDE2000 color difference between two CIE Lab triplets. */
export function deltaE2000(
  lab1: readonly [number, number, number],
  lab2: readonly [number, number, number],
): number {
  const [L1, a1, b1] = lab1;
  const [L2, a2, b2] = lab2;
  const C1 = Math.hypot(a1, b1);
  const C2 = Math.hypot(a2, b2);
  const Cbar = 0.5 * (C1 + C2);
  const Cbar7 = Math.pow(Cbar, 7);
  const G = 0.5 * (1 - Math.sqrt(Cbar7 / (Cbar7 + Math.pow(25, 7))));
  const a1p = (1 + G) * a1;
  const a2p = (1 + G) * a2;
  const C1p = Math.hypot(a1p, b1);
  const C2p = Math.hypot(a2p, b2);
  const hAngle = (b: number, ap: number): number => {
    if (b === 0 && ap === 0) return 0;
    const deg = (Math.atan2(b, ap) * 180) / Math.PI;
    return deg < 0 ? deg + 360 : deg;
  };
  const h1p = hAngle(b1, a1p);
  const h2p = hAngle(b2, a2p);
  const dLp = L2 - L1;
  const dCp = C2p - C1p;
  let dhp = 0;
  if (C1p * C2p !== 0) {
    if (Math.abs(h2p - h1p) <= 180) dhp = h2p - h1p;
    else if (h2p - h1p > 180) dhp = h2p - h1p - 360;
    else dhp = h2p - h1p + 360;
  }
  const dHp = 2 * Math.sqrt(C1p * C2p) * Math.sin(((dhp * 0.5) * Math.PI) / 180);
  const Lbarp = 0.5 * (L1 + L2);
  const Cbarp = 0.5 * (C1p + C2p);
  let hbarp = h1p + h2p;
  if (C1p * C2p !== 0) {
    if (Math.abs(h1p - h2p) <= 180) hbarp = 0.5 * (h1p + h2p);
    else if (h1p + h2p < 360) hbarp = 0.5 * (h1p + h2p + 360);
    else hbarp = 0.5 * (h1p + h2p - 360);
  }
  const T =
    1 -
    0.17 * Math.cos(((hbarp - 30) * Math.PI) / 180) +
    0.24 * Math.cos(((2 * hbarp) * Math.PI) / 180) +
    0.32 * Math.cos(((3 * hbarp + 6) * Math.PI) / 180) -
    0.20 * Math.cos(((4 * hbarp - 63) * Math.PI) / 180);
  const dTheta = 30 * Math.exp(-Math.pow((hbarp - 275) / 25, 2));
  const Cbarp7 = Math.pow(Cbarp, 7);
  const RC = 2 * Math.sqrt(Cbarp7 / (Cbarp7 + Math.pow(25, 7)));
  const SL = 1 + (0.015 * Math.pow(Lbarp - 50, 2)) / Math.sqrt(20 + Math.pow(Lbarp - 50, 2));
  const SC = 1 + 0.045 * Cbarp;
  const SH = 1 + 0.015 * Cbarp * T;
  const RT = -Math.sin(((2 * dTheta) * Math.PI) / 180) * RC;
  return Math.sqrt(
    Math.pow(dLp / SL, 2) +
    Math.pow(dCp / SC, 2) +
    Math.pow(dHp / SH, 2) +
    RT * (dCp / SC) * (dHp / SH),
  );
}

function solveLinearSystem(aIn: number[][], bIn: number[]): number[] | null {
  const n = bIn.length;
  const a = aIn.map((row) => [...row]);
  const b = [...bIn];
  for (let i = 0; i < n; i++) {
    let pivot = i;
    for (let r = i + 1; r < n; r++) {
      if (Math.abs(a[r]![i]!) > Math.abs(a[pivot]![i]!)) pivot = r;
    }
    if (!Number.isFinite(a[pivot]![i]!) || Math.abs(a[pivot]![i]!) < 1e-12) return null;
    if (pivot !== i) {
      [a[i], a[pivot]] = [a[pivot]!, a[i]!];
      [b[i], b[pivot]] = [b[pivot]!, b[i]!];
    }
    const diag = a[i]![i]!;
    for (let c = i; c < n; c++) a[i]![c] /= diag;
    b[i]! /= diag;
    for (let r = 0; r < n; r++) {
      if (r === i) continue;
      const factor = a[r]![i]!;
      for (let c = i; c < n; c++) a[r]![c] -= factor * a[i]![c]!;
      b[r]! -= factor * b[i]!;
    }
  }
  return b.every((v) => Number.isFinite(v)) ? b : null;
}

/**
 * Compute projective homography mapping the unit square `(0,0),(1,0),(1,1),(0,1)`
 * to 4 image corners `[TL, TR, BR, BL]` via 8x8 DLT Gaussian elimination.
 * Returns `null` for degenerate / collinear corners.
 */
export function computeUnitSquareHomography(
  corners: readonly [Point2D, Point2D, Point2D, Point2D],
): Homography3x3 | null {
  const [tl, tr, br, bl] = corners;
  const pairs: readonly [number, number, number, number][] = [
    [0, 0, tl.x, tl.y],
    [1, 0, tr.x, tr.y],
    [1, 1, br.x, br.y],
    [0, 1, bl.x, bl.y],
  ];
  const mat: number[][] = [];
  const rhs: number[] = [];
  for (const [u, v, x, y] of pairs) {
    if (![u, v, x, y].every((val) => Number.isFinite(val))) return null;
    mat.push([u, v, 1, 0, 0, 0, -x * u, -x * v]);
    rhs.push(x);
    mat.push([0, 0, 0, u, v, 1, -y * u, -y * v]);
    rhs.push(y);
  }
  const h = solveLinearSystem(mat, rhs);
  if (!h) return null;
  return [h[0]!, h[1]!, h[2]!, h[3]!, h[4]!, h[5]!, h[6]!, h[7]!, 1];
}

/** Apply a 3x3 projective homography to normalized chart coordinates `(u, v)`. */
export function applyHomography(h: Homography3x3, u: number, v: number): Point2D {
  const w = h[6] * u + h[7] * v + h[8];
  if (Math.abs(w) < 1e-9 || !Number.isFinite(w)) return { x: u, y: v };
  return {
    x: (h[0] * u + h[1] * v + h[2]) / w,
    y: (h[3] * u + h[4] * v + h[5]) / w,
  };
}

function makeCornerMapper(
  corners: readonly [Point2D, Point2D, Point2D, Point2D],
): (u: number, v: number) => Point2D {
  const h = computeUnitSquareHomography(corners);
  if (h) return (u: number, v: number): Point2D => applyHomography(h, u, v);
  const [tl, tr, br, bl] = corners;
  return (u: number, v: number): Point2D => {
    const topX = tl.x + (tr.x - tl.x) * u;
    const topY = tl.y + (tr.y - tl.y) * u;
    const botX = bl.x + (br.x - bl.x) * u;
    const botY = bl.y + (br.y - bl.y) * u;
    return { x: topX + (botX - topX) * v, y: topY + (botY - topY) * v };
  };
}

function trimmedMean(vals: number[], trimCount = 2): number {
  if (vals.length === 0) return 0;
  vals.sort((a, b) => a - b);
  const k = Math.min(Math.floor((vals.length - 1) / 2), trimCount);
  let sum = 0;
  let cnt = 0;
  for (let i = k; i < vals.length - k; i++) {
    sum += vals[i]!;
    cnt += 1;
  }
  return cnt > 0 ? sum / cnt : vals[Math.floor(vals.length / 2)]!;
}

/**
 * Sample 24 patch centers directly from a pre-tone linear Float32 RGB buffer
 * (`width * height * 3`) using projective homography and trimmed-mean dust rejection.
 */
export function sampleColorCheckerPatchesLinear(
  src: { width: number; height: number; data: Float32Array },
  corners: readonly [Point2D, Point2D, Point2D, Point2D],
): [number, number, number][] {
  const { width, height, data } = src;
  const mapUv = makeCornerMapper(corners);
  const patches: [number, number, number][] = [];

  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const u0 = (col + 0.5) / 6;
      const v0 = (row + 0.5) / 4;
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const pt = mapUv(u0 + dx * 0.014, v0 + dy * 0.02);
          const px = Math.max(0, Math.min(width - 1, Math.round(pt.x * (width - 1))));
          const py = Math.max(0, Math.min(height - 1, Math.round(pt.y * (height - 1))));
          const o = (py * width + px) * 3;
          const rv = data[o]!;
          const gv = data[o + 1]!;
          const bv = data[o + 2]!;
          if (Number.isFinite(rv) && Number.isFinite(gv) && Number.isFinite(bv)) {
            rs.push(Math.max(0, rv));
            gs.push(Math.max(0, gv));
            bs.push(Math.max(0, bv));
          }
        }
      }
      patches.push([trimmedMean(rs), trimmedMean(gs), trimmedMean(bs)]);
    }
  }
  return patches;
}

/**
 * Sample 24 patch centers (linear sRGB) from a rendered positive ImageData using
 * 4 clicked corners `[TL, TR, BR, BL]` via projective homography (bilinear fallback).
 */
export function sampleColorCheckerPatches(
  img: ImageData,
  corners: readonly [Point2D, Point2D, Point2D, Point2D],
): [number, number, number][] {
  const { width, height, data } = img;
  const mapUv = makeCornerMapper(corners);
  const patches: [number, number, number][] = [];

  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const u0 = (col + 0.5) / 6;
      const v0 = (row + 0.5) / 4;
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const pt = mapUv(u0 + dx * 0.014, v0 + dy * 0.02);
          const px = Math.max(0, Math.min(width - 1, Math.round(pt.x * (width - 1))));
          const py = Math.max(0, Math.min(height - 1, Math.round(pt.y * (height - 1))));
          const o = (py * width + px) * 4;
          rs.push(srgbToLin(data[o]! / 255));
          gs.push(srgbToLin(data[o + 1]! / 255));
          bs.push(srgbToLin(data[o + 2]! / 255));
        }
      }
      patches.push([trimmedMean(rs), trimmedMean(gs), trimmedMean(bs)]);
    }
  }
  return patches;
}

function det3x3(m: Matrix3x3): number {
  return (
    m[0] * (m[4] * m[8] - m[5] * m[7]) -
    m[1] * (m[3] * m[8] - m[5] * m[6]) +
    m[2] * (m[3] * m[7] - m[4] * m[6])
  );
}

function invert3x3(m: number[][]): number[][] | null {
  const a = m.map((r) => [...r]);
  const inv = [
    [1, 0, 0],
    [0, 1, 0],
    [0, 0, 1],
  ];
  for (let i = 0; i < 3; i++) {
    let pivot = i;
    for (let r = i + 1; r < 3; r++) {
      if (Math.abs(a[r]![i]!) > Math.abs(a[pivot]![i]!)) pivot = r;
    }
    if (Math.abs(a[pivot]![i]!) < 1e-12) return null;
    if (pivot !== i) {
      [a[i], a[pivot]] = [a[pivot]!, a[i]!];
      [inv[i], inv[pivot]] = [inv[pivot]!, inv[i]!];
    }
    const d = a[i]![i]!;
    for (let c = 0; c < 3; c++) {
      a[i]![c] /= d;
      inv[i]![c] /= d;
    }
    for (let r = 0; r < 3; r++) {
      if (r === i) continue;
      const f = a[r]![i]!;
      for (let c = 0; c < 3; c++) {
        a[r]![c] -= f * a[i]![c]!;
        inv[r]![c] -= f * inv[i]![c]!;
      }
    }
  }
  return inv;
}

/**
 * Solve luminance-weighted, scale-invariant ridge-regularized 3x3 linear matrix M
 * mapping measured linear RGB -> reference ColorChecker linear RGB.
 *
 * Weighting by `1 / max(0.025, refLum)` prevents the white patch from dominating
 * dark/midtone patches by ~695x as in unweighted linear RGB MSE.
 * Scaling regularization by `trace(A^T W A) / 3` (shrinking toward the RMS gain-scaled
 * identity) keeps the fit stable across under- and over-exposed ColorChecker frames.
 */
export function solveColorCheckerMatrix(
  measured: readonly (readonly [number, number, number])[],
  lambda = 0.003,
  opts: ColorCheckerSolveOptions = {},
): ColorCheckerResult | null {
  if (measured.length !== 24) return null;
  if (measured.some((p) => !p.every((v) => Number.isFinite(v)))) return null;
  const safeLambda = Number.isFinite(lambda) && lambda >= 0 ? lambda : 0.003;
  const useWeight = opts.perceptualWeight !== false;

  const refs = COLOR_CHECKER_SRGB24.map(([r, g, b]) => [
    srgbToLin(r / 255),
    srgbToLin(g / 255),
    srgbToLin(b / 255),
  ] as const);

  // Compute normalized perceptual weights (mean weight = 1.0)
  const rawWeights = refs.map((t) => {
    if (!useWeight) return 1.0;
    const refLum = 0.2126729 * t[0] + 0.7151522 * t[1] + 0.0721750 * t[2];
    return 1.0 / Math.max(0.025, refLum);
  });
  const meanWeight = rawWeights.reduce((a, b) => a + b, 0) / rawWeights.length;
  const weights = rawWeights.map((w) => w / Math.max(1e-6, meanWeight));

  // Weighted normal equations (A^T W A + λ_eff I) M^T = A^T W B + λ_eff * g * I
  const ata = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  const atb = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  let refEnergy = 0;
  let measEnergy = 0;
  for (let i = 0; i < 24; i++) {
    const p = measured[i]!;
    const t = refs[i]!;
    const w = weights[i]!;
    measEnergy += w * (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]);
    refEnergy += w * (t[0] * t[0] + t[1] * t[1] + t[2] * t[2]);
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        ata[r]![c] += w * p[r]! * p[c]!;
        atb[r]![c] += w * p[r]! * t[c]!;
      }
    }
  }
  const trace = (ata[0]![0]! + ata[1]![1]! + ata[2]![2]!) / 3;
  if (!Number.isFinite(trace) || trace < 1e-6) return null;
  const effLambda = safeLambda * trace;
  const priorGain = measEnergy > 1e-9 ? Math.min(8, Math.max(0.125, Math.sqrt(refEnergy / measEnergy))) : 1.0;

  for (let d = 0; d < 3; d++) {
    ata[d]![d] += effLambda;
    atb[d]![d] += effLambda * priorGain;
  }

  const ataInv = invert3x3(ata);
  if (!ataInv) return null;

  const outRows = [
    [0, 0, 0],
    [0, 0, 0],
    [0, 0, 0],
  ];
  for (let outC = 0; outC < 3; outC++) {
    for (let inC = 0; inC < 3; inC++) {
      let sum = 0;
      for (let k = 0; k < 3; k++) sum += ataInv[inC]![k]! * atb[k]![outC]!;
      outRows[outC]![inC] = sum;
    }
    if (opts.rowNormalize) {
      const sum = outRows[outC]![0]! + outRows[outC]![1]! + outRows[outC]![2]!;
      if (Math.abs(sum) > 1e-6) {
        outRows[outC]![0] /= sum;
        outRows[outC]![1] /= sum;
        outRows[outC]![2] /= sum;
      }
    }
  }
  const flat: number[] = [...outRows[0]!, ...outRows[1]!, ...outRows[2]!];
  const entryLimit = 8 * Math.max(1, priorGain);
  if (!flat.every((v) => Number.isFinite(v) && Math.abs(v) < entryLimit)) return null;
  const matrix = flat as unknown as Matrix3x3;
  const det = det3x3(matrix);
  const normDet = det / Math.max(1e-6, priorGain * priorGain * priorGain);
  if (!Number.isFinite(normDet) || normDet <= 0.02 || normDet >= 32) return null;

  let sumBefore = 0;
  let sumAfter = 0;
  let maxAfter = 0;
  for (let i = 0; i < 24; i++) {
    const p = measured[i]!;
    const r = refs[i]!;
    const refLab = linToLab(r[0], r[1], r[2]);
    const beforeLab = linToLab(p[0], p[1], p[2]);
    const ar = matrix[0] * p[0] + matrix[1] * p[1] + matrix[2] * p[2];
    const ag = matrix[3] * p[0] + matrix[4] * p[1] + matrix[5] * p[2];
    const ab = matrix[6] * p[0] + matrix[7] * p[1] + matrix[8] * p[2];
    const afterLab = linToLab(ar, ag, ab);
    sumBefore += deltaE2000(beforeLab, refLab);
    const deA = deltaE2000(afterLab, refLab);
    sumAfter += deA;
    if (deA > maxAfter) maxAfter = deA;
  }

  return {
    matrix,
    meanDeBefore: sumBefore / 24,
    meanDeAfter: sumAfter / 24,
    maxDeAfter: maxAfter,
    patchesSampled: 24,
  };
}

/** Build a stable key string describing camera / illuminant / stock / decodeSpace compatibility. */
export function computeColorCheckerProfileKey(meta?: ColorCheckerMetadata | null): string {
  if (!meta) return '';
  return [
    meta.cameraModel?.trim().toLowerCase() ?? '',
    meta.illuminant?.trim().toLowerCase() ?? '',
    meta.filmStockId?.trim().toLowerCase() ?? '',
    meta.decodeSpace ?? '',
  ].join('|');
}

function isValidMatrix(arr: unknown): arr is Matrix3x3 {
  return Array.isArray(arr) && arr.length === 9 && arr.every((v) => typeof v === 'number' && Number.isFinite(v));
}

function metaMatches(stored: ColorCheckerMetadata, expected?: ColorCheckerMetadata): boolean {
  if (!expected) return true;
  if (expected.cameraModel && stored.cameraModel && expected.cameraModel.toLowerCase() !== stored.cameraModel.toLowerCase()) return false;
  if (expected.illuminant && stored.illuminant && expected.illuminant.toLowerCase() !== stored.illuminant.toLowerCase()) return false;
  if (expected.filmStockId && stored.filmStockId && expected.filmStockId.toLowerCase() !== stored.filmStockId.toLowerCase()) return false;
  if (expected.decodeSpace && stored.decodeSpace && expected.decodeSpace !== stored.decodeSpace) return false;
  return true;
}

/** Load stored ColorChecker matrix + metadata (reads both v2 objects and legacy 9-number arrays). */
export function loadSavedColorCheckerProfile(): StoredColorCheckerProfile | null {
  try {
    const raw = localStorage.getItem(CC_STORAGE_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (isValidMatrix(parsed)) {
      return { version: 2, matrix: parsed, meta: {} };
    }
    if (parsed && typeof parsed === 'object') {
      const obj = parsed as { version?: unknown; matrix?: unknown; meta?: unknown };
      if (isValidMatrix(obj.matrix)) {
        const meta = obj.meta && typeof obj.meta === 'object' ? (obj.meta as ColorCheckerMetadata) : {};
        return { version: 2, matrix: obj.matrix, meta };
      }
    }
  } catch {
    // ignore corrupt entry
  }
  return null;
}

/**
 * Load saved ColorChecker 3x3 matrix.
 * When `expectedMeta` is supplied, returns `null` if stored metadata conflicts on
 * camera model, illuminant, film stock, or decode space.
 */
export function loadSavedColorCheckerMatrix(expectedMeta?: ColorCheckerMetadata): Matrix3x3 | null {
  const profile = loadSavedColorCheckerProfile();
  if (!profile) return null;
  if (!metaMatches(profile.meta, expectedMeta)) return null;
  return profile.matrix;
}

/** Save ColorChecker 3x3 matrix with optional camera / illuminant / stock metadata. */
export function saveColorCheckerMatrix(matrix: Matrix3x3 | null, meta?: ColorCheckerMetadata): void {
  try {
    if (!matrix) {
      localStorage.removeItem(CC_STORAGE_KEY);
    } else if (meta) {
      const payload: StoredColorCheckerProfile = {
        version: 2,
        matrix,
        meta: { ...meta, savedAt: meta.savedAt ?? Date.now() },
      };
      localStorage.setItem(CC_STORAGE_KEY, JSON.stringify(payload));
    } else {
      localStorage.setItem(CC_STORAGE_KEY, JSON.stringify(matrix));
    }
  } catch {
    // ignore storage quota errors
  }
}
