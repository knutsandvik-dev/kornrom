import { describe, expect, it } from 'vitest';
import { analyzeReferenceImage, computeSelfCalibrationSummary } from './selfCalibration';

function makeImg(w: number, h: number, fn: (x: number, y: number) => [number, number, number]) {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fn(x, y);
      const i = (y * w + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  return { width: w, height: h, data };
}

describe('selfCalibration', () => {
  it('returns none confidence when empty', () => {
    const s = computeSelfCalibrationSummary([]);
    expect(s.count).toBe(0);
    expect(s.confidence).toBe('none');
    expect(s.suggestedGamma).toBe(1);
    expect(s.suggestedExposure).toBe(0);
  });

  it('analyzes reference images and recommends green-cast compensation and film breakdown', () => {
    const greenish = makeImg(64, 64, (_x, y) => {
      const base = Math.round((y / 63) * 230) + 10;
      return [Math.max(0, base - 15), Math.min(255, base + 20), Math.max(0, base - 10)];
    });
    const s1 = analyzeReferenceImage(greenish, 'IMG_01.png', { filmLabel: 'UltraMax 400' });
    const s2 = analyzeReferenceImage(greenish, 'IMG_02.png', { filmLabel: 'Portra 400' });
    const s3 = analyzeReferenceImage(greenish, 'IMG_03.png', { filmLabel: 'UltraMax 400' });

    expect(s1.greenBias).toBeGreaterThan(0.05);
    // Single nature/forest photo must NOT subtract green on its own
    expect(computeSelfCalibrationSummary([s1]).suggestedRgbMidtones[1]).toBe(0);
    const summary = computeSelfCalibrationSummary([s1, s2, s3]);
    expect(summary.count).toBe(3);
    expect(summary.confidence).toBe('medium');
    expect(summary.suggestedRgbMidtones[1]).toBeLessThan(0);
    expect(summary.byFilm).toEqual([
      { label: 'UltraMax 400', count: 2 },
      { label: 'Portra 400', count: 1 },
    ]);
  });

  it('reaches high confidence at 5+ references and stays inside safe parameter bounds', () => {
    const samples = Array.from({ length: 5 }, (_, i) =>
      analyzeReferenceImage(
        makeImg(32, 32, (_x, y) => [y * 7, y * 7, y * 7]),
        `ref_${i}.png`,
        { filmLabel: 'Gold 200', exposure: 0.2, gamma: 1.05 },
      ),
    );
    const summary = computeSelfCalibrationSummary(samples);
    expect(summary.confidence).toBe('high');
    expect(summary.suggestedExposure).toBeGreaterThanOrEqual(-3);
    expect(summary.suggestedExposure).toBeLessThanOrEqual(3);
    expect(summary.suggestedGamma).toBeGreaterThanOrEqual(0.4);
    expect(summary.suggestedGamma).toBeLessThanOrEqual(2.5);
  });
});
