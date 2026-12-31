import { describe, expect, it } from 'vitest';
import { analyzeSceneZones } from './negativeZones';

describe('negativeZones (5x4 matrix metering)', () => {
  it('detects backlit sky-heavy concert scene and preserves blue sky while lifting foreground', () => {
    const res = analyzeSceneZones((_u, v) => {
      if (v < 0.45) return [0.50, 0.62, 0.85]; // bright blue sky top half
      return [0.16, 0.16, 0.16]; // darker neutral crowd foreground
    });
    expect(res.sceneKind).toBe('backlit');
    expect(res.evAdjust).toBeGreaterThan(0.09);
    expect(res.cells.filter((c) => c.role === 'sky').length).toBeGreaterThanOrEqual(5);
    // Blue sky should NOT cause huge red/green spike against neutral foreground
    expect(res.wbGain[1]).toBeLessThan(1.08);
    expect(res.wbGain[2]).toBeGreaterThan(0.88);
  });

  it('corrects a strong global green cast consistently across all zones', () => {
    const res = analyzeSceneZones(() => [0.24, 0.36, 0.24]);
    expect(res.castConsensus).toBeGreaterThan(0.9);
    expect(res.wbGain[1]).toBeLessThan(0.94); // reduces green
    expect(res.wbGain[0]).toBeGreaterThan(1.05); // boosts red
    expect(res.wbGain[2]).toBeGreaterThan(1.05); // boosts blue
  });

  it('identifies low-key night scene and avoids lifting shadows to muddy gray', () => {
    const res = analyzeSceneZones((_u, v) => (v > 0.7 ? [0.04, 0.04, 0.05] : [0.09, 0.09, 0.10]));
    expect(res.sceneKind).toBe('lowkey');
    expect(res.evAdjust).toBeLessThanOrEqual(0);
  });

  it('rejects dust spikes via trimmed mean and supports 8x6 grid', () => {
    let calls = 0;
    const res = analyzeSceneZones(() => {
      calls += 1;
      // Inject occasional harsh specular/dust outlier
      return calls % 17 === 0 ? [1.0, 0.0, 0.0] : [0.28, 0.28, 0.28];
    }, 6, 8, 6);
    expect(res.cols).toBe(8);
    expect(res.rows).toBe(6);
    expect(res.cells.length).toBe(48);
    // Outlier should be trimmed away cleanly
    expect(Math.abs(res.wbGain[0] - 1)).toBeLessThan(0.03);
  });

  it('applies full wider WB recovery when a strong uniform cyan/blue cast pushes all zones past sat > 0.38', () => {
    const res = analyzeSceneZones(() => [0.16, 0.32, 0.42]);
    expect(res.castConsensus).toBeGreaterThan(0.9);
    expect(res.wbGain[0]).toBeGreaterThan(1.30);
    expect(res.wbGain[2]).toBeLessThan(0.80);
  });

  it('preserves Red recovery when Red is uniformly deficient even if Blue flips highlight vs shadow (crossover)', () => {
    const res = analyzeSceneZones((_u, v) => {
      if (v < 0.45) return [0.32, 0.56, 0.30]; // yellow-green sky (R < G, B < Y)
      return [0.10, 0.24, 0.30]; // cyan shadows (R < G, B > Y)
    });
    expect(res.wbGain[0]).toBeGreaterThan(1.20);
  });
});
