import { afterEach, describe, expect, it } from 'vitest';
import {
  COLOR_CHECKER_SRGB24,
  applyHomography,
  computeColorCheckerProfileKey,
  computeUnitSquareHomography,
  deltaE2000,
  loadSavedColorCheckerMatrix,
  loadSavedColorCheckerProfile,
  sampleColorCheckerPatchesLinear,
  saveColorCheckerMatrix,
  solveColorCheckerMatrix,
  type Point2D,
} from './colorCheckerCalibrate';

const srgbToLin = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

describe('colorCheckerCalibrate [SYNTHETIC]', () => {
  afterEach(() => {
    try { localStorage.removeItem('kornrom.negative.colorchecker.v1'); } catch { /* node env */ }
  });

  it('computes ΔE2000 = 0 for identical Lab colors and matches Sharma 2005 spot checks', () => {
    expect(deltaE2000([50, 12, -18], [50, 12, -18])).toBeCloseTo(0, 6);
    expect(deltaE2000([50.0, 2.6772, -79.7751], [50.0, 0.0, -82.7485])).toBeCloseTo(2.0425, 4);
    expect(deltaE2000([50.0, 2.5, 0.0], [73.0, 25.0, -18.0])).toBeCloseTo(27.1492, 4);
  });

  it('recovers a known channel cross-talk distortion and slashes ΔE2000', () => {
    const refs = COLOR_CHECKER_SRGB24.map(([r, g, b]) => [srgbToLin(r), srgbToLin(g), srgbToLin(b)] as const);
    // Simulate a camera matrix with green/red cross-talk and warm cast
    const measured = refs.map(([r, g, b]) => [
      0.86 * r + 0.14 * g,
      0.08 * r + 0.88 * g + 0.06 * b,
      0.04 * g + 0.78 * b,
    ] as const);

    const res = solveColorCheckerMatrix(measured, 0.002);
    expect(res).not.toBeNull();
    expect(res!.meanDeBefore).toBeGreaterThan(4);
    expect(res!.meanDeAfter).toBeLessThan(1.0);
    expect(res!.maxDeAfter).toBeLessThan(2.5);
    expect(res!.meanDeAfter).toBeLessThan(res!.meanDeBefore * 0.2);
  });

  it('stays accurate on 2-EV underexposed charts via scale-invariant λ and perceptual weighting', () => {
    const refs = COLOR_CHECKER_SRGB24.map(([r, g, b]) => [srgbToLin(r), srgbToLin(g), srgbToLin(b)] as const);
    const measured = refs.map(([r, g, b]) => [
      0.25 * (0.86 * r + 0.14 * g),
      0.25 * (0.08 * r + 0.88 * g + 0.06 * b),
      0.25 * (0.04 * g + 0.78 * b),
    ] as const);

    const weighted = solveColorCheckerMatrix(measured, 0.003, { perceptualWeight: true });
    const unweighted = solveColorCheckerMatrix(measured, 0.003, { perceptualWeight: false });
    expect(weighted).not.toBeNull();
    expect(unweighted).not.toBeNull();
    expect(weighted!.meanDeAfter).toBeLessThan(0.5);
    expect(weighted!.maxDeAfter).toBeLessThan(1.0);
    expect(weighted!.maxDeAfter).toBeLessThan(unweighted!.maxDeAfter);
  });

  it('samples a strongly tilted perspective chart accurately via projective homography', () => {
    const w = 480;
    const h = 360;
    const buf = new Float32Array(w * h * 3);
    // Perspective-foreshortened trapezoid corners [TL, TR, BR, BL]
    const corners: [Point2D, Point2D, Point2D, Point2D] = [
      { x: 0.20, y: 0.12 },
      { x: 0.80, y: 0.12 },
      { x: 0.94, y: 0.88 },
      { x: 0.06, y: 0.88 },
    ];
    const fwd = computeUnitSquareHomography(corners);
    expect(fwd).not.toBeNull();
    // Exact corner roundtrip
    expect(applyHomography(fwd!, 0, 0).x).toBeCloseTo(0.20, 5);
    expect(applyHomography(fwd!, 1, 1).x).toBeCloseTo(0.94, 5);

    // Paint each patch into the synthetic linear buffer using inverse projection
    const refs = COLOR_CHECKER_SRGB24.map(([r, g, b]) => [srgbToLin(r), srgbToLin(g), srgbToLin(b)] as const);
    // Invert 3x3 homography numerically to rasterize exact perspective chart
    const [a, b, c, d, e, f, g, hh, i] = fwd!;
    const det = a * (e * i - f * hh) - b * (d * i - f * g) + c * (d * hh - e * g);
    const inv = [
      (e * i - f * hh) / det, (c * hh - b * i) / det, (b * f - c * e) / det,
      (f * g - d * i) / det, (a * i - c * g) / det, (c * d - a * f) / det,
      (d * hh - e * g) / det, (b * g - a * hh) / det, (a * e - b * d) / det,
    ];
    for (let y = 0; y < h; y++) {
      const yn = y / (h - 1);
      for (let x = 0; x < w; x++) {
        const xn = x / (w - 1);
        const den = inv[6]! * xn + inv[7]! * yn + inv[8]!;
        const u = (inv[0]! * xn + inv[1]! * yn + inv[2]!) / den;
        const v = (inv[3]! * xn + inv[4]! * yn + inv[5]!) / den;
        if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
        const col = Math.min(5, Math.floor(u * 6));
        const row = Math.min(3, Math.floor(v * 4));
        const [r, gr, bl] = refs[row * 6 + col]!;
        const o = (y * w + x) * 3;
        // Inject cross-talk distortion
        buf[o] = 0.85 * r + 0.15 * gr;
        buf[o + 1] = 0.08 * r + 0.90 * gr + 0.04 * bl;
        buf[o + 2] = 0.05 * gr + 0.82 * bl;
      }
    }
    // Place one dust speck inside patch (0,0) center to verify trimmed-mean rejection
    const dustPt = applyHomography(fwd!, 0.5 / 6, 0.5 / 4);
    const dx = Math.round(dustPt.x * (w - 1));
    const dy = Math.round(dustPt.y * (h - 1));
    buf[(dy * w + dx) * 3] = 5.0;
    buf[(dy * w + dx) * 3 + 1] = 5.0;
    buf[(dy * w + dx) * 3 + 2] = 5.0;

    const sampled = sampleColorCheckerPatchesLinear({ width: w, height: h, data: buf }, corners);
    const solved = solveColorCheckerMatrix(sampled, 0.002);
    expect(solved).not.toBeNull();
    expect(solved!.meanDeAfter).toBeLessThan(0.5);
    expect(solved!.maxDeAfter).toBeLessThan(1.0);
  });

  it('returns null for collinear homography corners and rejects mismatched metadata keys', () => {
    const col: [Point2D, Point2D, Point2D, Point2D] = [
      { x: 0, y: 0 }, { x: 0.5, y: 0.5 }, { x: 1, y: 1 }, { x: 0.25, y: 0.25 },
    ];
    expect(computeUnitSquareHomography(col)).toBeNull();

    const mem = new Map<string, string>();
    const orig = (globalThis as { localStorage?: Storage }).localStorage;
    (globalThis as { localStorage?: Storage }).localStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
      clear: () => { mem.clear(); },
      key: () => null,
      length: 0,
    };
    try {
      const m = [1, 0, 0, 0, 1, 0, 0, 0, 1] as const;
      saveColorCheckerMatrix(m, { cameraModel: 'Sony A7IV', filmStockId: 'kodak-portra-400', decodeSpace: 'raw-neutral' });
      const prof = loadSavedColorCheckerProfile();
      expect(prof?.meta.cameraModel).toBe('Sony A7IV');
      expect(loadSavedColorCheckerMatrix({ cameraModel: 'Sony A7IV', decodeSpace: 'raw-neutral' })).toEqual(m);
      expect(loadSavedColorCheckerMatrix({ cameraModel: 'Nikon Zf' })).toBeNull();
      expect(loadSavedColorCheckerMatrix({ decodeSpace: 'srgb-cam' })).toBeNull();
      expect(computeColorCheckerProfileKey({ cameraModel: 'Sony A7IV', illuminant: '5200K', decodeSpace: 'raw-neutral' }))
        .toBe('sony a7iv|5200k||raw-neutral');

      // Legacy plain 9-number array compatibility
      mem.set('kornrom.negative.colorchecker.v1', JSON.stringify(m));
      expect(loadSavedColorCheckerMatrix()).toEqual(m);
    } finally {
      (globalThis as { localStorage?: Storage }).localStorage = orig;
    }
  });
});
