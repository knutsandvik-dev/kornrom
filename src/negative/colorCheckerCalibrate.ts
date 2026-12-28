/**
 * Camera-specific 24-patch ColorChecker Classic 3x3 calibration solver.
 *
 * Pure deterministic math (zero external deps):
 *  - Bilinear corner sampling of the 6x4 = 24 patch centers from 4 clicked corners
 *  - Ridge-regularized least-squares 3x3 matrix solver (row-neutralized option)
 *  - Exact CIEDE2000 (Sharma et al. 2005) before/after error reporting
 */

import type { Matrix3x3 } from './negativePhysics';

export interface Point2D {
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface ColorCheckerResult {
  matrix: Matrix3x3;
  meanDeBefore: number;
  meanDeAfter: number;
  maxDeAfter: number;
  patchesSampled: number;
}

const CC_STORAGE_KEY = 'kornrom.negative.colorchecker.v1';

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
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116);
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

/** Sample 24 patch centers (linear sRGB) from an rendered positive ImageData using 4 clicked corners [TL, TR, BR, BL]. */
export function sampleColorCheckerPatches(
  img: ImageData,
  corners: readonly [Point2D, Point2D, Point2D, Point2D],
): [number, number, number][] {
  const [tl, tr, br, bl] = corners;
  const patches: [number, number, number][] = [];
  const { width, height, data } = img;
  const bilerp = (u: number, v: number): Point2D => {
    const topX = tl.x + (tr.x - tl.x) * u;
    const topY = tl.y + (tr.y - tl.y) * u;
    const botX = bl.x + (br.x - bl.x) * u;
    const botY = bl.y + (br.y - bl.y) * u;
    return { x: topX + (botX - topX) * v, y: topY + (botY - topY) * v };
  };

  for (let row = 0; row < 4; row++) {
    for (let col = 0; col < 6; col++) {
      const u0 = (col + 0.5) / 6;
      const v0 = (row + 0.5) / 4;
      let sr = 0, sg = 0, sb = 0, count = 0;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          const pt = bilerp(u0 + dx * 0.014, v0 + dy * 0.02);
          const px = Math.max(0, Math.min(width - 1, Math.round(pt.x * (width - 1))));
          const py = Math.max(0, Math.min(height - 1, Math.round(pt.y * (height - 1))));
          const o = (py * width + px) * 4;
          sr += srgbToLin(data[o]! / 255);
          sg += srgbToLin(data[o + 1]! / 255);
          sb += srgbToLin(data[o + 2]! / 255);
          count += 1;
        }
      }
      patches.push([sr / count, sg / count, sb / count]);
    }
  }
  return patches;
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
    if (Math.abs(a[pivot]![i]!) < 1e-9) return null;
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
 * Solve ridge-regularized 3x3 linear matrix M mapping measured linear RGB -> reference ColorChecker linear RGB.
 * Ridge regularization (default lambda=0.015) prevents extreme amplification on noisy scans.
 */
export function solveColorCheckerMatrix(
  measured: readonly (readonly [number, number, number])[],
  lambda = 0.015,
): ColorCheckerResult | null {
  if (measured.length !== 24) return null;
  const refs = COLOR_CHECKER_SRGB24.map(([r, g, b]) => [
    srgbToLin(r / 255),
    srgbToLin(g / 255),
    srgbToLin(b / 255),
  ] as const);

  // Normal equations (A^T A + λI) M^T = A^T B + λI (shrinking gently toward identity)
  const ata = [
    [lambda, 0, 0],
    [0, lambda, 0],
    [0, 0, lambda],
  ];
  const atb = [
    [lambda, 0, 0],
    [0, lambda, 0],
    [0, 0, lambda],
  ];
  for (let i = 0; i < 24; i++) {
    const p = measured[i]!;
    const t = refs[i]!;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        ata[r]![c] += p[r]! * p[c]!;
        atb[r]![c] += p[r]! * t[c]!;
      }
    }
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
  }
  const flat: number[] = [...outRows[0]!, ...outRows[1]!, ...outRows[2]!];
  if (!flat.every((v) => Number.isFinite(v) && Math.abs(v) < 4)) return null;
  const matrix = flat as unknown as Matrix3x3;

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

export function loadSavedColorCheckerMatrix(): Matrix3x3 | null {
  try {
    const raw = localStorage.getItem(CC_STORAGE_KEY);
    if (!raw) return null;
    const arr = JSON.parse(raw);
    if (Array.isArray(arr) && arr.length === 9 && arr.every((v) => typeof v === 'number' && Number.isFinite(v))) {
      return arr as unknown as Matrix3x3;
    }
  } catch {
    // ignore corrupt entry
  }
  return null;
}

export function saveColorCheckerMatrix(matrix: Matrix3x3 | null): void {
  try {
    if (!matrix) localStorage.removeItem(CC_STORAGE_KEY);
    else localStorage.setItem(CC_STORAGE_KEY, JSON.stringify(matrix));
  } catch {
    // ignore storage quota errors
  }
}
