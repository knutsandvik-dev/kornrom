import { describe, expect, it } from 'vitest';
import { COLOR_CHECKER_SRGB24, deltaE2000, solveColorCheckerMatrix } from './colorCheckerCalibrate';

const srgbToLin = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

describe('colorCheckerCalibrate', () => {
  it('computes ΔE2000 = 0 for identical Lab colors', () => {
    expect(deltaE2000([50, 12, -18], [50, 12, -18])).toBeCloseTo(0, 6);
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
    expect(res!.meanDeAfter).toBeLessThan(res!.meanDeBefore * 0.2);
  });
});
