/**
 * Safety & geometry helpers for the Negative Lab module:
 * - Detect already-positive images (filename + conservative pixel check).
 * - Detect unmeasured [255,255,255] film base.
 * - Map normalized crop/ROI rectangles back from quarter-turn-rotated space to raw sensor axes.
 * - Expand auto-balance edge margin slightly when straighten rotation introduces dark corners.
 */

export interface NormRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PositiveCheckResult {
  likely: boolean;
  reason: 'filename' | 'pixels' | null;
}

const POSITIVE_NAME_RE = /-positiv(?:-\d+)?\.(?:png|tiff?|jpe?g|webp)$/i;

export function isPositiveFilename(fileName: string): boolean {
  return POSITIVE_NAME_RE.test(fileName.trim());
}

export function isUnmeasuredFilmBase(base: readonly [number, number, number]): boolean {
  return base[0] >= 254 && base[1] >= 254 && base[2] >= 254;
}

export function safeAutoBalanceMargin(baseMargin: number, straightenDeg: number): number {
  const absDeg = Math.abs(straightenDeg);
  if (!Number.isFinite(absDeg) || absDeg <= 0.25) return baseMargin;
  return Math.min(0.12, baseMargin + absDeg * 0.015);
}

/**
 * Inverse mapping of a normalized rectangle from a canvas rotated by `quarterTurns` * 90° CW
 * back to the unrotated source coordinate space (0..1).
 */
export function unrotateNormRect(rect: NormRect, quarterTurns: number): NormRect {
  const q = ((Math.round(quarterTurns) % 4) + 4) % 4;
  const x0 = Math.max(0, Math.min(1, rect.x));
  const y0 = Math.max(0, Math.min(1, rect.y));
  const x1 = Math.max(x0, Math.min(1, rect.x + rect.w));
  const y1 = Math.max(y0, Math.min(1, rect.y + rect.h));
  const w = x1 - x0;
  const h = y1 - y0;
  if (q === 0) return { x: x0, y: y0, w, h };
  if (q === 1) return { x: y0, y: 1 - x1, w: h, h: w };
  if (q === 2) return { x: 1 - x1, y: 1 - y1, w, h };
  return { x: 1 - y1, y: x0, w: h, h: w };
}

function pct(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1))))]!;
}

/**
 * Conservative check to avoid accidentally inverting an already-positive image
 * (exported `-positiv.png`, digital JPEG/RAW, etc.).
 * Never triggers on orange-masked C-41 negatives or neutral B&W negatives.
 */
export function isLikelyAlreadyPositive(
  fileName: string,
  img?: { width: number; height: number; data: Uint8ClampedArray } | null,
): PositiveCheckResult {
  if (fileName && isPositiveFilename(fileName)) {
    return { likely: true, reason: 'filename' };
  }
  if (!img || img.width < 16 || img.height < 16) {
    return { likely: false, reason: null };
  }
  const { width, height, data } = img;
  const x0 = Math.floor(width * 0.15);
  const x1 = Math.ceil(width * 0.85);
  const y0 = Math.floor(height * 0.15);
  const y1 = Math.ceil(height * 0.85);
  const rw = Math.max(1, x1 - x0);
  const rh = Math.max(1, y1 - y0);
  const step = Math.max(1, Math.floor(Math.sqrt((rw * rh) / 2400)));

  const lums: number[] = [];
  const rbDiffs: number[] = [];
  const rgDiffs: number[] = [];
  let chromaSum = 0;
  let topR = 0, topB = 0, topLum = 0, topN = 0;
  let botLum = 0, botN = 0;

  for (let y = y0; y < y1; y += step) {
    const isTop = y < y0 + rh * 0.35;
    const isBot = y > y0 + rh * 0.65;
    for (let x = x0; x < x1; x += step) {
      const i = (y * width + x) * 4;
      if (data[i + 3]! < 128) continue;
      const r = data[i]!;
      const g = data[i + 1]!;
      const b = data[i + 2]!;
      const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      lums.push(lum);
      rbDiffs.push(r - b);
      rgDiffs.push(r - g);
      chromaSum += Math.abs(r - g) + Math.abs(g - b) + Math.abs(r - b);
      if (isTop) { topR += r; topB += b; topLum += lum; topN++; }
      if (isBot) { botLum += lum; botN++; }
    }
  }
  if (lums.length < 100) return { likely: false, reason: null };

  lums.sort((a, b) => a - b);
  rbDiffs.sort((a, b) => a - b);
  rgDiffs.sort((a, b) => a - b);

  const medRB = pct(rbDiffs, 0.5);
  const medRG = pct(rgDiffs, 0.5);
  const meanChroma = chromaSum / lums.length;
  const p05 = pct(lums, 0.05);
  const p95 = pct(lums, 0.95);

  // Orange C-41 mask guard: real color negatives almost always skew heavily warm (R > G > B).
  if (medRB >= 16 || medRG >= 12) return { likely: false, reason: null };
  // Pure monochrome guard: B&W negatives have almost zero chroma.
  if (meanChroma < 12) return { likely: false, reason: null };

  const hasWidePositiveRange = p95 > 200 && p05 < 70 && p95 - p05 > 135;
  const hasBrightCoolSky =
    topN > 10 && botN > 10 &&
    topB / topN > topR / topN + 12 &&
    topLum / topN > botLum / botN + 15 &&
    topLum / topN > 110;

  if (hasBrightCoolSky || (hasWidePositiveRange && medRB < 10)) {
    return { likely: true, reason: 'pixels' };
  }
  return { likely: false, reason: null };
}
