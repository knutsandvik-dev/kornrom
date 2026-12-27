import { describe, expect, it } from 'vitest';
import { getFilmProfileForPreset } from './filmProfileEngine';
import { buildUnmixMatrix, convertNegativePhysics } from './negativePhysics';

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

function makeRampNegative(w = 64, h = 8) {
  const data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const t = x / (w - 1);
      const k = (y * w + x) * 3;
      // Left = dark on negative (bright scene), Right = orange film base (shadow)
      data[k] = 0.03 + t * 0.65;
      data[k + 1] = 0.018 + t * 0.36;
      data[k + 2] = 0.009 + t * 0.19;
    }
  }
  return { width: w, height: h, data };
}

describe('negativePhysics (Fysikk v2 float32 hybrid engine)', () => {
  it('unmix matrix preserves neutral grays exactly (row sums = 1.0)', () => {
    for (const s of [0, 0.3, 0.55, 1.0]) {
      const m = buildUnmixMatrix(s);
      expect(m[0] + m[1] + m[2]).toBeCloseTo(1.0, 6);
      expect(m[3] + m[4] + m[5]).toBeCloseTo(1.0, 6);
      expect(m[6] + m[7] + m[8]).toBeCloseTo(1.0, 6);
    }
  });

  it('inverts a linear negative ramp monotonically with smooth shadows', () => {
    const src = makeRampNegative();
    const { image } = convertNegativePhysics(src, {
      filmBaseSrgb: [215, 162, 118],
      profile: getFilmProfileForPreset('builtin:ultramax-400'),
    });
    const leftLum = (image.data[0]! + image.data[1]! + image.data[2]!) / 3;
    const rightIdx = (src.width - 1) * 4;
    const rightLum = (image.data[rightIdx]! + image.data[rightIdx + 1]! + image.data[rightIdx + 2]!) / 3;
    expect(leftLum).toBeGreaterThan(200);
    expect(rightLum).toBeLessThan(35);

    let maxStep = 0;
    for (let x = 1; x < src.width; x++) {
      const a = (image.data[(x - 1) * 4]! + image.data[(x - 1) * 4 + 1]! + image.data[(x - 1) * 4 + 2]!) / 3;
      const b = (image.data[x * 4]! + image.data[x * 4 + 1]! + image.data[x * 4 + 2]!) / 3;
      maxStep = Math.max(maxStep, Math.abs(b - a));
    }
    expect(maxStep).toBeLessThan(20);
  });

  it('applies EV exposure monotonically in additive log-H / scene-linear domain', () => {
    const src = makeRampNegative();
    const base = [0.68, 0.36, 0.18] as const;
    const r0 = convertNegativePhysics(src, { filmBaseLinear: base, exposure: 0 }).image;
    const rPlus = convertNegativePhysics(src, { filmBaseLinear: base, exposure: 1.0 }).image;
    const mid = Math.floor(src.width * 0.5) * 4;
    expect(rPlus.data[mid + 1]!).toBeGreaterThan(r0.data[mid + 1]! + 10);
  });

  it('does not force a green forest frame into magenta', () => {
    const w = 32;
    const h = 32;
    const data = new Float32Array(w * h * 3);
    for (let i = 0; i < w * h; i++) {
      const t = (i % w) / (w - 1);
      const k = i * 3;
      // Predominantly green foliage negative (stronger magenta absorption in green layer -> lower G transmission)
      data[k] = 0.25 + t * 0.35;
      data[k + 1] = 0.08 + t * 0.15;
      data[k + 2] = 0.09 + t * 0.11;
    }
    const { image } = convertNegativePhysics({ width: w, height: h, data }, {
      filmBaseLinear: [0.65, 0.35, 0.18],
      channelBalance: 0.4,
    });
    const mid = ((h >> 1) * w + (w >> 1)) * 4;
    // Green must remain greater than red and blue (no forced gray-world magenta inversion)
    expect(image.data[mid + 1]!).toBeGreaterThan(image.data[mid]!);
    expect(image.data[mid + 1]!).toBeGreaterThan(image.data[mid + 2]!);
  });
});
