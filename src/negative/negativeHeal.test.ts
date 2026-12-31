import { describe, expect, it } from 'vitest';
import { applyHealSpots, sanitizeHealSpots } from './negativeHeal';

if (typeof globalThis.ImageData === 'undefined') {
  (globalThis as unknown as { ImageData: unknown }).ImageData = class {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  };
}

describe('negativeHeal redeye', () => {
  it('suppresses flash red-eye while sparing catchlights and warm skin tones', () => {
    const w = 100;
    const h = 100;
    const data = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 4;
        // Bakgrunn: varm hudtone rundt øyet (R=215, G=165, B=130)
        data[i] = 215;
        data[i + 1] = 165;
        data[i + 2] = 130;
        data[i + 3] = 255;
      }
    }
    // Blits-rød pupill i (50, 50) + hvit gjenskinnspiksel i (49, 49)
    const pupil = (50 * w + 50) * 4;
    data[pupil] = 220;
    data[pupil + 1] = 35;
    data[pupil + 2] = 32;

    const catchlight = (49 * w + 49) * 4;
    data[catchlight] = 250;
    data[catchlight + 1] = 248;
    data[catchlight + 2] = 244;

    const skinInRadius = (51 * w + 50) * 4;

    const img = new ImageData(data, w, h);
    const out = applyHealSpots(img, [{ x: 0.5, y: 0.5, r: 0.04, mode: 'redeye', feather: 0.2 }]);

    // Rød pupill skal bli dempet til mørk, nøytral pupilltone
    expect(out.data[pupil]!).toBeLessThan(45);
    expect(out.data[pupil]!).toBeCloseTo(out.data[pupil + 1]!, -1);

    // Hvit gjenskinnspiksel (catchlight) skal bevares
    expect(out.data[catchlight]!).toBeGreaterThan(240);
    expect(out.data[catchlight + 1]!).toBeGreaterThan(240);
    expect(out.data[catchlight + 2]!).toBeGreaterThan(240);

    // Varm hudtone innenfor sirkelen skal være tilnærmet urørt
    expect(Math.abs(out.data[skinInRadius]! - 215)).toBeLessThanOrEqual(4);
    expect(Math.abs(out.data[skinInRadius + 1]! - 165)).toBeLessThanOrEqual(4);
  });

  it('preserves redeye mode in sanitizeHealSpots', () => {
    const out = sanitizeHealSpots([{ x: 0.3, y: 0.4, r: 0.015, mode: 'redeye' }]);
    expect(out).toEqual([{ x: 0.3, y: 0.4, r: 0.015, mode: 'redeye' }]);
  });
});
