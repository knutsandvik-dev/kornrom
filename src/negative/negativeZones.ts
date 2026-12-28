/**
 * Multi-zone scene analyzer (5x4 spatial matrix metering) for Fysikk v2.
 *
 * Pure deterministic math (zero AI, zero external dependencies):
 *  - Divides the active image/ROI into 5x4 = 20 spatial zones.
 *  - Distinguishes global color casts (present across most zones) from local
 *    scene colors (e.g. blue sky top, green grass bottom, dark stage).
 *  - Up-weights low-saturation midtone zones (clouds, concrete, neutral clothing)
 *    for neutral white-balance estimation.
 *  - Detects backlit / sky-heavy scenes for gentle midtone lift and low-key night
 *    scenes to avoid lifting dark frames to muddy gray.
 */

export const ZONE_COLS = 5;
export const ZONE_ROWS = 4;

export type ZoneRole = 'neutral' | 'sky' | 'dark' | 'saturated' | 'bright';
export type ZoneSceneKind = 'balanced' | 'backlit' | 'lowkey' | 'cast';

export interface ZoneCell {
  col: number;
  row: number;
  meanR: number;
  meanG: number;
  meanB: number;
  luma: number;
  sat: number;
  weight: number;
  role: ZoneRole;
}

export interface ZoneAnalysisResult {
  cols: number;
  rows: number;
  cells: ZoneCell[];
  /** Multiplicative linear RGB gains before blending by strength (clamped 0.82..1.22). */
  wbGain: readonly [number, number, number];
  /** Suggested gentle EV midtone adjustment (before blending by strength). */
  evAdjust: number;
  sceneKind: ZoneSceneKind;
  neutralCount: number;
  castConsensus: number; // 0..1 fraction of valid zones agreeing on cast direction
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const median = (vals: number[]): number => {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 === 1 ? s[m]! : 0.5 * (s[m - 1]! + s[m]!);
};

/**
 * Analyze a grid of linear RGB values inside the positive image (or mapped ROI).
 * `sampleAt(u, v)` returns linear `[r, g, b]` in roughly `0..1+` for normalized `(u, v) in [0, 1]^2`.
 */
export function analyzeSceneZones(
  sampleAt: (u: number, v: number) => readonly [number, number, number],
  samplesPerAxis = 8,
): ZoneAnalysisResult {
  const n = Math.max(3, Math.round(samplesPerAxis));
  const cells: ZoneCell[] = [];

  for (let row = 0; row < ZONE_ROWS; row++) {
    for (let col = 0; col < ZONE_COLS; col++) {
      let sR = 0;
      let sG = 0;
      let sB = 0;
      let cnt = 0;
      for (let sy = 0; sy < n; sy++) {
        const v = (row + (sy + 0.5) / n) / ZONE_ROWS;
        for (let sx = 0; sx < n; sx++) {
          const u = (col + (sx + 0.5) / n) / ZONE_COLS;
          const [r, g, b] = sampleAt(u, v);
          if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) continue;
          sR += Math.max(0, r);
          sG += Math.max(0, g);
          sB += Math.max(0, b);
          cnt += 1;
        }
      }
      const inv = cnt > 0 ? 1 / cnt : 0;
      const meanR = sR * inv;
      const meanG = sG * inv;
      const meanB = sB * inv;
      const luma = 0.2126 * meanR + 0.7152 * meanG + 0.0722 * meanB;
      const maxC = Math.max(meanR, meanG, meanB);
      const minC = Math.min(meanR, meanG, meanB);
      const sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0;

      let role: ZoneRole = 'neutral';
      let weight = 0;
      if (luma < 0.065) {
        role = 'dark';
        weight = 0.05;
      } else if (luma > 0.88) {
        role = 'bright';
        weight = 0.15;
      } else if (row <= 1 && luma > 0.34 && meanB > meanR * 1.12 && meanB >= meanG * 1.02) {
        role = 'sky';
        weight = 0.08;
      } else if (sat > 0.38) {
        role = 'saturated';
        weight = 0.12;
      } else {
        role = 'neutral';
        // Low-saturation midtone zones carry highest weight as neutral anchors.
        const midFocus = 1 - Math.abs(luma - 0.36) / 0.55;
        const lowSat = 1 - sat / 0.42;
        weight = Math.max(0.25, clamp(midFocus, 0.2, 1) * clamp(lowSat, 0.25, 1));
      }

      cells.push({ col, row, meanR, meanG, meanB, luma, sat, weight, role });
    }
  }

  const neutralCount = cells.filter((c) => c.role === 'neutral').length;

  // Cross-zone chromatic bias ratios (log-ratio space prevents multiplicative asymmetry)
  const validForConsensus = cells.filter((c) => c.role !== 'dark' && c.role !== 'bright');
  const rLogRatios = validForConsensus.map((c) => Math.log(Math.max(1e-4, c.meanR) / Math.max(1e-4, c.luma)));
  const bLogRatios = validForConsensus.map((c) => Math.log(Math.max(1e-4, c.meanB) / Math.max(1e-4, c.luma)));
  const medRLog = median(rLogRatios);
  const medBLog = median(bLogRatios);

  let agreeCount = 0;
  for (const c of validForConsensus) {
    const lr = Math.log(Math.max(1e-4, c.meanR) / Math.max(1e-4, c.luma));
    const lb = Math.log(Math.max(1e-4, c.meanB) / Math.max(1e-4, c.luma));
    const sameR = Math.abs(medRLog) < 0.04 || lr * medRLog > 0;
    const sameB = Math.abs(medBLog) < 0.04 || lb * medBLog > 0;
    if (sameR && sameB) agreeCount += 1;
  }
  const castConsensus = validForConsensus.length > 0 ? agreeCount / validForConsensus.length : 0;

  // Weighted RGB mean favoring neutral midtone zones; fallback to all non-dark cells
  let wSum = 0;
  let wR = 0;
  let wG = 0;
  let wB = 0;
  for (const c of cells) {
    if (c.weight <= 0) continue;
    wSum += c.weight;
    wR += c.meanR * c.weight;
    wG += c.meanG * c.weight;
    wB += c.meanB * c.weight;
  }
  let wbGain: [number, number, number] = [1, 1, 1];
  if (wSum > 0.25) {
    const avgR = wR / wSum;
    const avgG = wG / wSum;
    const avgB = wB / wSum;
    const gray = 0.2126 * avgR + 0.7152 * avgG + 0.0722 * avgB;
    // Scale down correction when zones disagree (preserve intentional blue sky / green grass / warm sunset).
    const trust = clamp((castConsensus - 0.35) / 0.55, 0.2, 1);
    const neutralBoost = neutralCount >= 3 ? 1.0 : 0.55;
    const factor = trust * neutralBoost;
    if (gray > 1e-4 && avgR > 1e-4 && avgG > 1e-4 && avgB > 1e-4) {
      const rawR = clamp(gray / avgR, 0.82, 1.22);
      const rawG = clamp(gray / avgG, 0.85, 1.18);
      const rawB = clamp(gray / avgB, 0.82, 1.22);
      wbGain = [
        1 + (rawR - 1) * factor,
        1 + (rawG - 1) * factor,
        1 + (rawB - 1) * factor,
      ];
    }
  }

  // Scene tone analysis: backlit / sky-heavy vs. low-key night vs. balanced
  const topY = cells.filter((c) => c.row <= 1).reduce((s, c) => s + c.luma, 0) / (ZONE_COLS * 2);
  const botY = cells.filter((c) => c.row >= 2).reduce((s, c) => s + c.luma, 0) / (ZONE_COLS * 2);
  const medY = median(cells.map((c) => c.luma));
  const skyCount = cells.filter((c) => c.role === 'sky').length;

  let sceneKind: ZoneSceneKind = 'balanced';
  let evAdjust = 0;
  if (medY < 0.14) {
    sceneKind = 'lowkey';
    evAdjust = -0.10; // keep night shadows grounded instead of lifting to muddy gray
  } else if ((topY > 0.36 && botY > 0.03 && topY / botY > 1.55) || (skyCount >= 3 && botY < 0.26)) {
    sceneKind = 'backlit';
    const ratio = topY / Math.max(0.05, botY);
    evAdjust = clamp((ratio - 1.35) * 0.16, 0.10, 0.35);
  } else if (castConsensus >= 0.78 && (Math.abs(wbGain[0] - 1) > 0.06 || Math.abs(wbGain[2] - 1) > 0.06)) {
    sceneKind = 'cast';
  }

  return {
    cols: ZONE_COLS,
    rows: ZONE_ROWS,
    cells,
    wbGain,
    evAdjust,
    sceneKind,
    neutralCount,
    castConsensus,
  };
}
