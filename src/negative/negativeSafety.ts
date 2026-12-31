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
 * Resizes a normalized crop rectangle while optionally locking the pixel aspect ratio (`lockedRatio = pxW / pxH`).
 * Keeps the opposite corner/edge anchored and clamps cleanly inside [0..1] without distorting the ratio.
 */
export function resizeRectWithAspect(
  dragRect: NormRect,
  handle: string,
  dx: number,
  dy: number,
  frameW: number,
  frameH: number,
  lockedRatio: number | null,
  minSize = 0.02,
): NormRect {
  let x0 = dragRect.x;
  let y0 = dragRect.y;
  let x1 = dragRect.x + dragRect.w;
  let y1 = dragRect.y + dragRect.h;

  if (!lockedRatio || !Number.isFinite(lockedRatio) || lockedRatio <= 0 || frameW <= 0 || frameH <= 0) {
    if (handle.includes('w')) x0 = Math.max(0, Math.min(x1 - minSize, x0 + dx));
    if (handle.includes('e')) x1 = Math.min(1, Math.max(x0 + minSize, x1 + dx));
    if (handle.includes('n')) y0 = Math.max(0, Math.min(y1 - minSize, y0 + dy));
    if (handle.includes('s')) y1 = Math.min(1, Math.max(y0 + minSize, y1 + dy));
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }

  // Normalized ratio: normW / normH = (pxW / frameW) / (pxH / frameH) = lockedRatio * (frameH / frameW)
  const normRatio = lockedRatio * (frameH / frameW);
  const moveW = handle.includes('w');
  const moveE = handle.includes('e');
  const moveN = handle.includes('n');
  const moveS = handle.includes('s');

  const anchorX = moveW ? x1 : moveE ? x0 : (x0 + x1) / 2;
  const anchorY = moveN ? y1 : moveS ? y0 : (y0 + y1) / 2;

  const maxW = moveW ? anchorX : moveE ? 1 - anchorX : Math.min(anchorX, 1 - anchorX) * 2;
  const maxH = moveN ? anchorY : moveS ? 1 - anchorY : Math.min(anchorY, 1 - anchorY) * 2;
  const limitW = Math.max(minSize, Math.min(maxW, maxH * normRatio));
  const minW = Math.min(limitW, Math.max(minSize, minSize * normRatio));

  let nextW = dragRect.w;
  if (moveW) nextW = dragRect.w - dx;
  else if (moveE) nextW = dragRect.w + dx;
  else if (moveN) nextW = (dragRect.h - dy) * normRatio;
  else if (moveS) nextW = (dragRect.h + dy) * normRatio;

  if ((moveW || moveE) && (moveN || moveS)) {
    const wFromH = (moveN ? dragRect.h - dy : dragRect.h + dy) * normRatio;
    nextW = Math.abs(nextW - dragRect.w) >= Math.abs(wFromH - dragRect.w) ? nextW : wFromH;
  }

  nextW = Math.max(minW, Math.min(limitW, nextW));
  const nextH = nextW / normRatio;

  if (moveW) { x0 = anchorX - nextW; x1 = anchorX; }
  else if (moveE) { x0 = anchorX; x1 = anchorX + nextW; }
  else { x0 = anchorX - nextW / 2; x1 = anchorX + nextW / 2; }

  if (moveN) { y0 = anchorY - nextH; y1 = anchorY; }
  else if (moveS) { y0 = anchorY; y1 = anchorY + nextH; }
  else { y0 = anchorY - nextH / 2; y1 = anchorY + nextH / 2; }

  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/**
 * Draws a normalized crop rectangle from `start` to `current` while optionally locking pixel aspect ratio.
 */
export function drawRectWithAspect(
  start: { x: number; y: number },
  current: { x: number; y: number },
  frameW: number,
  frameH: number,
  lockedRatio: number | null,
): NormRect {
  const sx = Math.max(0, Math.min(1, start.x));
  const sy = Math.max(0, Math.min(1, start.y));
  const cx = Math.max(0, Math.min(1, current.x));
  const cy = Math.max(0, Math.min(1, current.y));
  if (!lockedRatio || !Number.isFinite(lockedRatio) || lockedRatio <= 0 || frameW <= 0 || frameH <= 0) {
    return {
      x: Math.min(sx, cx),
      y: Math.min(sy, cy),
      w: Math.max(0.001, Math.abs(cx - sx)),
      h: Math.max(0.001, Math.abs(cy - sy)),
    };
  }
  const normRatio = lockedRatio * (frameH / frameW);
  const goRight = cx >= sx;
  const goDown = cy >= sy;
  const maxW = goRight ? 1 - sx : sx;
  const maxH = goDown ? 1 - sy : sy;
  const limitW = Math.min(maxW, maxH * normRatio);
  const dx = Math.abs(cx - sx);
  const dy = Math.abs(cy - sy);
  let w = Math.max(dx, dy * normRatio);
  w = Math.min(limitW, Math.max(0.001, w));
  const h = w / normRatio;
  return {
    x: goRight ? sx : sx - w,
    y: goDown ? sy : sy - h,
    w,
    h,
  };
}

/**
 * Trims `pct` percent (0..25%) uniformly inward from all four outer edges of `base`,
 * preserving aspect ratio and clamping safely inside [0..1].
 */
export function trimRectByEdgePercent(base: NormRect, pct: number): NormRect {
  const f = Math.max(0, Math.min(25, Number.isFinite(pct) ? pct : 0)) / 100;
  const x = Math.max(0, Math.min(1, base.x + base.w * f));
  const y = Math.max(0, Math.min(1, base.y + base.h * f));
  const w = Math.max(0.02, Math.min(1 - x, base.w * (1 - 2 * f)));
  const h = Math.max(0.02, Math.min(1 - y, base.h * (1 - 2 * f)));
  return { x, y, w, h };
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

/**
 * Inverse mapping of a normalized crop rectangle from full output geometry space
 * (`quarterTurns -> mirrorX/Y -> straighten`) back into unrotated source coordinates `[0..1]`.
 */
export function unmapCropToSourceRegion(
  rect: NormRect,
  geometry: { quarterTurns: number; mirrorX: boolean; mirrorY: boolean; straighten: number },
): NormRect {
  let x = Math.max(0, Math.min(1, rect.x));
  let y = Math.max(0, Math.min(1, rect.y));
  let w = Math.max(0.02, Math.min(1 - x, rect.w));
  let h = Math.max(0.02, Math.min(1 - y, rect.h));
  const str = Math.abs(geometry.straighten ?? 0);
  if (str > 0.05) {
    // Contract slightly toward crop center to keep ROI clear of rotated frame wedges in unrotated source axes.
    const pad = Math.min(0.12, Math.sin((Math.min(45, str) * Math.PI) / 180) * 0.45);
    const dx = w * pad;
    const dy = h * pad;
    x = Math.min(0.98, x + dx);
    y = Math.min(0.98, y + dy);
    w = Math.max(0.02, w - 2 * dx);
    h = Math.max(0.02, h - 2 * dy);
  }
  if (geometry.mirrorX) x = Math.max(0, 1 - (x + w));
  if (geometry.mirrorY) y = Math.max(0, 1 - (y + h));
  return unrotateNormRect({ x, y, w, h }, geometry.quarterTurns);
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
  opts?: { baseClass?: string },
): PositiveCheckResult {
  if (fileName && isPositiveFilename(fileName)) {
    return { likely: true, reason: 'filename' };
  }
  if (
    opts?.baseClass === 'orange-mask' ||
    opts?.baseClass === 'clear' ||
    opts?.baseClass === 'tinted-non-orange' ||
    opts?.baseClass === 'bw-neutral'
  ) {
    return { likely: false, reason: null };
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

  const topMeanLum = topN > 0 ? topLum / topN : 0;
  const botMeanLum = botN > 0 ? botLum / botN : 0;
  const hasWidePositiveRange = p95 > 200 && p05 < 70 && p95 - p05 > 135;
  const hasBrightCoolSky =
    topN > 10 && botN > 10 &&
    topB / topN > topR / topN + 12 &&
    topMeanLum > botMeanLum + 15 &&
    topMeanLum > 110;

  // Guard clear-base negatives where inverted sky makes the top half darker than the bottom half.
  const topNotDarkerThanBottom = topN <= 10 || botN <= 10 || topMeanLum >= botMeanLum * 1.05;
  if (hasBrightCoolSky || (hasWidePositiveRange && medRB < 10 && topNotDarkerThanBottom)) {
    return { likely: true, reason: 'pixels' };
  }
  return { likely: false, reason: null };
}
