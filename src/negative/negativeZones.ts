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
export const ZONE_EDGE_MARGIN = 0.04;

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

const trimmedMean = (vals: number[], trimFrac = 0.15): number => {
  if (vals.length === 0) return 0;
  const s = [...vals].sort((a, b) => a - b);
  const k = Math.min(Math.floor((s.length - 1) / 2), Math.floor(s.length * trimFrac));
  let sum = 0;
  let count = 0;
  for (let i = k; i < s.length - k; i++) {
    sum += s[i]!;
    count += 1;
  }
  return count > 0 ? sum / count : s[Math.floor(s.length / 2)]!;
};

/**
 * Analyze a grid of linear RGB values inside the positive image (or mapped ROI).
 * `sampleAt(u, v)` returns linear `[r, g, b]` in roughly `0..1+` for normalized `(u, v) in [0, 1]^2`.
 * Uses a 4% outer edge margin and 15% trimmed mean per channel to reject film borders, dust & spikes.
 */
export function analyzeSceneZones(
  sampleAt: (u: number, v: number) => readonly [number, number, number],
  samplesPerAxis = 6,
  cols = ZONE_COLS,
  rows = ZONE_ROWS,
): ZoneAnalysisResult {
  const n = Math.max(3, Math.round(samplesPerAxis));
  const zCols = cols === 8 ? 8 : ZONE_COLS;
  const zRows = rows === 6 ? 6 : ZONE_ROWS;
  const span = 1 - ZONE_EDGE_MARGIN * 2;
  const cells: ZoneCell[] = [];

  for (let row = 0; row < zRows; row++) {
    for (let col = 0; col < zCols; col++) {
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (let sy = 0; sy < n; sy++) {
        const v = ZONE_EDGE_MARGIN + ((row + (sy + 0.5) / n) / zRows) * span;
        for (let sx = 0; sx < n; sx++) {
          const u = ZONE_EDGE_MARGIN + ((col + (sx + 0.5) / n) / zCols) * span;
          const [r, g, b] = sampleAt(u, v);
          if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) continue;
          rs.push(Math.max(0, r));
          gs.push(Math.max(0, g));
          bs.push(Math.max(0, b));
        }
      }
      const meanR = trimmedMean(rs);
      const meanG = trimmedMean(gs);
      const meanB = trimmedMean(bs);
      const luma = 0.2126 * meanR + 0.7152 * meanG + 0.0722 * meanB;
      const maxC = Math.max(meanR, meanG, meanB);
      const minC = Math.min(meanR, meanG, meanB);
      const sat = maxC > 1e-4 ? (maxC - minC) / maxC : 0;

      const isTopHalf = row < Math.ceil(zRows * 0.5);
      let role: ZoneRole = 'neutral';
      let weight = 0;
      if (luma < 0.065) {
        role = 'dark';
        weight = 0.05;
      } else if (luma > 0.88) {
        role = 'bright';
        weight = 0.15;
      } else if (isTopHalf && luma > 0.34 && meanB > meanR * 1.12 && meanB >= meanG * 1.02) {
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
  let agreeRCount = 0;
  let agreeBCount = 0;
  for (const c of validForConsensus) {
    const lr = Math.log(Math.max(1e-4, c.meanR) / Math.max(1e-4, c.luma));
    const lb = Math.log(Math.max(1e-4, c.meanB) / Math.max(1e-4, c.luma));
    const sameR = Math.abs(medRLog) < 0.04 || lr * medRLog > 0;
    const sameB = Math.abs(medBLog) < 0.04 || lb * medBLog > 0;
    if (sameR) agreeRCount += 1;
    if (sameB) agreeBCount += 1;
    if (sameR && sameB) agreeCount += 1;
  }
  const nValid = validForConsensus.length;
  const castConsensus = nValid > 0 ? agreeCount / nValid : 0;
  const singleAxisAgree = nValid > 0 ? Math.max(agreeRCount, agreeBCount) / nValid : 0;
  const singleAxisBias = Math.max(Math.abs(medRLog), Math.abs(medBLog));
  const effConsensus = Math.max(castConsensus, singleAxisAgree >= 0.78 && singleAxisBias >= 0.06 ? 0.72 : 0);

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
    // When global castConsensus (or uniform single-axis cast like red-deficient green/cyan crossover) is strong,
    // allow boost so uniform casts don't get canceled by secondary shadow/highlight crossover.
    const trust = clamp((effConsensus - 0.35) / 0.55, 0.2, 1);
    const neutralBoost = neutralCount >= 3 || effConsensus >= 0.68 ? 1.0 : 0.55;
    const factor = trust * neutralBoost;
    const wide = effConsensus >= 0.70;
    const cLo = wide ? 0.58 : 0.82;
    const cHi = wide ? 1.72 : 1.22;
    const gLo = wide ? 0.65 : 0.85;
    const gHi = wide ? 1.55 : 1.18;
    if (gray > 1e-4 && avgR > 1e-4 && avgG > 1e-4 && avgB > 1e-4) {
      const rawR = clamp(gray / avgR, cLo, cHi);
      const rawG = clamp(gray / avgG, gLo, gHi);
      const rawB = clamp(gray / avgB, cLo, cHi);
      wbGain = [
        1 + (rawR - 1) * factor,
        1 + (rawG - 1) * factor,
        1 + (rawB - 1) * factor,
      ];
    }
  }

  // Scene tone analysis: backlit / sky-heavy vs. low-key night vs. balanced
  const splitRow = Math.ceil(zRows * 0.5);
  const topCells = cells.filter((c) => c.row < splitRow);
  const botCells = cells.filter((c) => c.row >= splitRow);
  const topY = topCells.reduce((s, c) => s + c.luma, 0) / Math.max(1, topCells.length);
  const botY = botCells.reduce((s, c) => s + c.luma, 0) / Math.max(1, botCells.length);
  const medY = median(cells.map((c) => c.luma));
  const skyCount = cells.filter((c) => c.role === 'sky').length;

  let sceneKind: ZoneSceneKind = 'balanced';
  let evAdjust = 0;
  if (medY < 0.14) {
    sceneKind = 'lowkey';
    evAdjust = -0.10; // keep night shadows grounded instead of lifting to muddy gray
  } else if ((topY > 0.36 && botY > 0.03 && topY / botY > 1.55) || (skyCount >= Math.max(3, Math.round(zCols * 0.6)) && botY < 0.26)) {
    sceneKind = 'backlit';
    const ratio = topY / Math.max(0.05, botY);
    evAdjust = clamp((ratio - 1.35) * 0.16, 0.10, 0.35);
  } else if (castConsensus >= 0.78 && (Math.abs(wbGain[0] - 1) > 0.06 || Math.abs(wbGain[2] - 1) > 0.06)) {
    sceneKind = 'cast';
  }

  return {
    cols: zCols,
    rows: zRows,
    cells,
    wbGain,
    evAdjust,
    sceneKind,
    neutralCount,
    castConsensus,
  };
}
