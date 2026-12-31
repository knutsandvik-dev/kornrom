import { describe, expect, it } from 'vitest';
import {
  drawRectWithAspect,
  isLikelyAlreadyPositive,
  isPositiveFilename,
  isUnmeasuredFilmBase,
  safeAutoBalanceMargin,
  resizeRectWithAspect,
  trimRectByEdgePercent,
  unrotateNormRect,
} from './negativeSafety';

function makeImg(w: number, h: number, fill: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fill(x, y);
      const i = (y * w + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

describe('negativeSafety', () => {
  it('flags -positiv filenames regardless of suffix or extension', () => {
    expect(isPositiveFilename('DSC001-positiv.png')).toBe(true);
    expect(isPositiveFilename('DSC001-positiv-2.TIFF')).toBe(true);
    expect(isPositiveFilename('scan-positiv.jpg')).toBe(true);
    expect(isPositiveFilename('DSC001.ARW')).toBe(false);
    expect(isPositiveFilename('ultramax_01.dng')).toBe(false);
  });

  it('detects bright blue-sky positive without flagging orange C-41 or B&W negatives', () => {
    const pos = makeImg(80, 80, (_x, y) => (y < 40 ? [120, 175, 235] : [45, 70, 35]));
    expect(isLikelyAlreadyPositive('DSC0123.ARW', pos)).toEqual({ likely: true, reason: 'pixels' });

    const c41 = makeImg(80, 80, (_x, y) => (y < 40 ? [190, 120, 75] : [140, 85, 55]));
    expect(isLikelyAlreadyPositive('DSC0123.ARW', c41).likely).toBe(false);

    const bw = makeImg(80, 80, (_x, y) => {
      const v = y < 40 ? 40 : 210;
      return [v, v, v];
    });
    expect(isLikelyAlreadyPositive('TRIX_01.ARW', bw).likely).toBe(false);

    // Clear-base color negative with inverted sky (dark top, bright bottom) must not false-positive
    const clearNeg = makeImg(80, 80, (_x, y) => (y < 40 ? [40, 50, 60] : [215, 210, 220]));
    expect(isLikelyAlreadyPositive('PHOENIX_01.ARW', clearNeg).likely).toBe(false);
    expect(isLikelyAlreadyPositive('PHOENIX_01.ARW', pos, { baseClass: 'clear' }).likely).toBe(false);
  });

  it('unrotates normalized crop rectangles accurately for all quarter turns', () => {
    const r = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    const r0 = unrotateNormRect(r, 0);
    expect(r0.x).toBeCloseTo(0.1, 6);
    expect(r0.y).toBeCloseTo(0.2, 6);
    expect(r0.w).toBeCloseTo(0.3, 6);
    expect(r0.h).toBeCloseTo(0.4, 6);
    // 90° CW rotated box (x=0.1..0.4, y=0.2..0.6) -> unrotated (x=0.2..0.6, y=0.6..0.9)
    const r1 = unrotateNormRect(r, 1);
    expect(r1.x).toBeCloseTo(0.2, 6);
    expect(r1.y).toBeCloseTo(0.6, 6);
    expect(r1.w).toBeCloseTo(0.4, 6);
    expect(r1.h).toBeCloseTo(0.3, 6);
    // 180°
    const r2 = unrotateNormRect(r, 2);
    expect(r2.x).toBeCloseTo(0.6, 6);
    expect(r2.y).toBeCloseTo(0.4, 6);
    // 270° CW
    const r3 = unrotateNormRect(r, 3);
    expect(r3.x).toBeCloseTo(0.4, 6);
    expect(r3.y).toBeCloseTo(0.1, 6);
    expect(r3.w).toBeCloseTo(0.4, 6);
    expect(r3.h).toBeCloseTo(0.3, 6);
  });

  it('detects unmeasured film base and expands straighten auto-balance margin', () => {
    expect(isUnmeasuredFilmBase([255, 255, 255])).toBe(true);
    expect(isUnmeasuredFilmBase([200, 125, 80])).toBe(false);
    expect(safeAutoBalanceMargin(0.03, 0)).toBe(0.03);
    expect(safeAutoBalanceMargin(0.03, 2)).toBeCloseTo(0.06, 6);
    expect(safeAutoBalanceMargin(0.03, 10)).toBe(0.12);
  });

  it('locks pixel aspect ratio (3:2) when resizing corners or edges and clamps inside frame', () => {
    const start = { x: 0.2, y: 0.2, w: 0.45, h: 0.45 }; // 1500x1000 px on 3000x2000 -> wait: 0.45*3000=1350, 0.45*2000=900 -> exact 3:2!
    const resized = resizeRectWithAspect(start, 'se', 0.15, 0.02, 3000, 2000, 1.5);
    const pxW = resized.w * 3000;
    const pxH = resized.h * 2000;
    expect(pxW / pxH).toBeCloseTo(1.5, 5);
    expect(resized.x).toBeCloseTo(0.2, 6);
    expect(resized.y).toBeCloseTo(0.2, 6);
    expect(resized.x + resized.w).toBeLessThanOrEqual(1.00001);
    expect(resized.y + resized.h).toBeLessThanOrEqual(1.00001);

    // Drag way past bottom-right edge: must stay inside [0..1] AND preserve 3:2 ratio
    const clamped = resizeRectWithAspect(start, 'se', 0.9, 0.9, 3000, 2000, 1.5);
    expect((clamped.w * 3000) / (clamped.h * 2000)).toBeCloseTo(1.5, 5);
    expect(clamped.x + clamped.w).toBeLessThanOrEqual(1.00001);
    expect(clamped.y + clamped.h).toBeLessThanOrEqual(1.00001);

    // Edge drag (n) also preserves ratio
    const edgeN = resizeRectWithAspect(start, 'n', 0, -0.1, 3000, 2000, 1.5);
    expect((edgeN.w * 3000) / (edgeN.h * 2000)).toBeCloseTo(1.5, 5);

    // Unlocked (null) allows free distortion
    const free = resizeRectWithAspect(start, 'se', 0.15, 0.0, 3000, 2000, null);
    expect(free.w).toBeCloseTo(0.6, 6);
    expect(free.h).toBeCloseTo(0.45, 6);
  });

  it('draws new rectangles with locked aspect ratio and trims outer edges by percent without altering aspect', () => {
    const drawn = drawRectWithAspect({ x: 0.2, y: 0.2 }, { x: 0.7, y: 0.35 }, 3000, 2000, 1.5);
    expect((drawn.w * 3000) / (drawn.h * 2000)).toBeCloseTo(1.5, 5);
    expect(drawn.x + drawn.w).toBeLessThanOrEqual(1.00001);
    expect(drawn.y + drawn.h).toBeLessThanOrEqual(1.00001);

    const trimmed = trimRectByEdgePercent(drawn, 3);
    expect(trimmed.x).toBeCloseTo(drawn.x + drawn.w * 0.03, 6);
    expect(trimmed.w).toBeCloseTo(drawn.w * 0.94, 6);
    expect((trimmed.w * 3000) / (trimmed.h * 2000)).toBeCloseTo(1.5, 5);
    expect(trimRectByEdgePercent(drawn, 0)).toEqual(drawn);
  });

  it('unmaps rotated, mirrored, and straightened crops back into unrotated source coordinates', async () => {
    const { unmapCropToSourceRegion } = await import('./negativeSafety');
    const c = { x: 0.1, y: 0.2, w: 0.4, h: 0.5 };
    const mOnly = unmapCropToSourceRegion(c, { quarterTurns: 0, mirrorX: true, mirrorY: false, straighten: 0 });
    expect(mOnly.x).toBeCloseTo(0.5, 6);
    expect(mOnly.y).toBeCloseTo(0.2, 6);
    const qAndM = unmapCropToSourceRegion(c, { quarterTurns: 1, mirrorX: true, mirrorY: true, straighten: 0 });
    expect(qAndM.x).toBeGreaterThanOrEqual(0);
    expect(qAndM.y).toBeGreaterThanOrEqual(0);
    expect(qAndM.w).toBeCloseTo(0.5, 6);
    expect(qAndM.h).toBeCloseTo(0.4, 6);
    const str = unmapCropToSourceRegion(c, { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 6 });
    expect(str.x).toBeGreaterThan(c.x);
    expect(str.w).toBeLessThan(c.w);
  });
});
