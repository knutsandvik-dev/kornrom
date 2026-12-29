import { describe, expect, it } from 'vitest';
import { getFilmProfileForPreset, VERIFIED_FILM_PROFILES } from './filmProfileEngine';
import { buildFlatFieldGrid, buildUnmixMatrix, convertNegativePhysics } from './negativePhysics';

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

describe('negativePhysics (Fysikk v2 float32 hybrid engine — Fase 2)', () => {
  it('unmix matrix preserves neutral grays exactly (row sums = 1.0) for fallback and all 8 CC BY 4.0 stocks', () => {
    for (const s of [0, 0.3, 0.5, 1.0]) {
      const m = buildUnmixMatrix(s);
      expect(m[0] + m[1] + m[2]).toBeCloseTo(1.0, 6);
      expect(m[3] + m[4] + m[5]).toBeCloseTo(1.0, 6);
      expect(m[6] + m[7] + m[8]).toBeCloseTo(1.0, 6);
    }
    expect(VERIFIED_FILM_PROFILES.length).toBe(8);
    const signatures = new Set<string>();
    for (const prof of VERIFIED_FILM_PROFILES) {
      expect(prof.schemaVersion).toBe(2);
      expect(prof.unmixMatrix).toBeDefined();
      const um = prof.unmixMatrix!;
      expect(um[0] + um[1] + um[2]).toBeCloseTo(1.0, 4);
      expect(um[3] + um[4] + um[5]).toBeCloseTo(1.0, 4);
      expect(um[6] + um[7] + um[8]).toBeCloseTo(1.0, 4);
      const blended = buildUnmixMatrix(0.55, um);
      expect(blended[0] + blended[1] + blended[2]).toBeCloseTo(1.0, 6);
      expect(blended[0]).toBeGreaterThan(1.0);
      signatures.add(um.join(','));
    }
    expect(signatures.size).toBe(8);
  });

  it('inverts a linear negative ramp monotonically with smooth shadows and anchored midtones', () => {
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
      data[k] = 0.25 + t * 0.35;
      data[k + 1] = 0.08 + t * 0.15;
      data[k + 2] = 0.09 + t * 0.11;
    }
    const { image } = convertNegativePhysics({ width: w, height: h, data }, {
      filmBaseLinear: [0.65, 0.35, 0.18],
      channelBalance: 0.4,
    });
    const mid = ((h >> 1) * w + (w >> 1)) * 4;
    expect(image.data[mid + 1]!).toBeGreaterThan(image.data[mid]!);
    expect(image.data[mid + 1]!).toBeGreaterThan(image.data[mid + 2]!);
  });

  it('flat-field grid corrects synthetic lens vignetting across corners vs center', () => {
    const w = 48;
    const h = 36;
    const light = new Float32Array(w * h * 3);
    const frame = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const nx = (x / (w - 1)) * 2 - 1;
        const ny = (y / (h - 1)) * 2 - 1;
        const vig = 1.0 - 0.22 * (nx * nx + ny * ny);
        const k = (y * w + x) * 3;
        light[k] = 0.80 * vig;
        light[k + 1] = 0.55 * vig;
        light[k + 2] = 0.35 * vig;
        // Uniform gray negative illuminated by the vignetted backlight + slight ramp so span > 0.08
        const tone = x < w / 2 ? 0.35 : 0.70;
        frame[k] = light[k]! * tone;
        frame[k + 1] = light[k + 1]! * tone;
        frame[k + 2] = light[k + 2]! * tone;
      }
    }
    const ff = buildFlatFieldGrid({ width: w, height: h, data: light }, 12, 9);
    expect(ff).not.toBeNull();
    const withFf = convertNegativePhysics({ width: w, height: h, data: frame }, {
      filmBaseLinear: [0.80, 0.55, 0.35],
      flatField: ff,
      channelBalance: 0,
    }).image;
    const withoutFf = convertNegativePhysics({ width: w, height: h, data: frame }, {
      filmBaseLinear: [0.80, 0.55, 0.35],
      channelBalance: 0,
    }).image;
    const cornerIdx = (2 * w + 2) * 4;
    const midLeftIdx = ((h >> 1) * w + 2) * 4;
    const diffWith = Math.abs(withFf.data[cornerIdx + 1]! - withFf.data[midLeftIdx + 1]!);
    const diffWithout = Math.abs(withoutFf.data[cornerIdx + 1]! - withoutFf.data[midLeftIdx + 1]!);
    expect(diffWith).toBeLessThan(diffWithout);
    expect(diffWith).toBeLessThan(6);
  });

  it('2-point neutral solver aligns tilted channel slopes on a neutral step wedge', () => {
    const w = 64;
    const h = 8;
    const data = new Float32Array(w * h * 3);
    const base = [0.70, 0.40, 0.22] as const;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const t = x / (w - 1);
        const k = (y * w + x) * 3;
        // Different channel density slopes (classic crossover: green shadow / magenta highlight)
        data[k] = base[0] * Math.pow(10, -(0.20 + 0.90 * t));
        data[k + 1] = base[1] * Math.pow(10, -(0.12 + 1.15 * t));
        data[k + 2] = base[2] * Math.pow(10, -(0.28 + 0.80 * t));
      }
    }
    const px = (x: number): [number, number, number] => [data[x * 3]!, data[x * 3 + 1]!, data[x * 3 + 2]!];
    const { image, info } = convertNegativePhysics({ width: w, height: h, data }, {
      filmBaseLinear: base,
      unmixStrength: 0,
      neutralPair: { darkLinear: px(8), lightLinear: px(54) },
    });
    expect(info).toContain('2-pkt nøytral');
    const c1 = 16 * 4;
    const c2 = 46 * 4;
    expect(Math.abs(image.data[c1]! - image.data[c1 + 1]!)).toBeLessThanOrEqual(4);
    expect(Math.abs(image.data[c1 + 2]! - image.data[c1 + 1]!)).toBeLessThanOrEqual(4);
    expect(Math.abs(image.data[c2]! - image.data[c2 + 1]!)).toBeLessThanOrEqual(4);
    expect(Math.abs(image.data[c2 + 2]! - image.data[c2 + 1]!)).toBeLessThanOrEqual(4);
  });

  it('does not collapse red into neon cyan when film base is unmeasured (neutral [255,255,255])', () => {
    const src = makeRampNegative(64, 16);
    const { image, info } = convertNegativePhysics(src, {
      filmBaseSrgb: [255, 255, 255],
      channelBalance: 0.4,
      profile: getFilmProfileForPreset('builtin:ultramax-400'),
    });
    expect(info).toContain('auto-filmbase');
    const mid = (8 * src.width + 32) * 4;
    const r = image.data[mid]!;
    const g = image.data[mid + 1]!;
    const b = image.data[mid + 2]!;
    // Neutral ramp must remain balanced — never R≈0 neon cyan/green.
    expect(Math.abs(r - g)).toBeLessThan(35);
    expect(Math.abs(b - g)).toBeLessThan(35);
    expect(r).toBeGreaterThan(60);
  });

  it('keeps black toe anchored when gamma > 1 and preserves FlatFieldGrid.refRgb', () => {
    const src = makeRampNegative(32, 4);
    const base = [0.68, 0.378, 0.199] as const;
    const g1 = convertNegativePhysics(src, { filmBaseLinear: base, gamma: 1.0, baseSource: 'sampled' }).image;
    const g2 = convertNegativePhysics(src, { filmBaseLinear: base, gamma: 2.0, baseSource: 'sampled' }).image;
    const rightIdx = (src.width - 1) * 4;
    expect(Math.abs(g1.data[rightIdx + 1]! - g2.data[rightIdx + 1]!)).toBeLessThanOrEqual(2);
    expect(g2.data[rightIdx + 1]!).toBeLessThan(30);

    const ff = buildFlatFieldGrid(src, 8, 6);
    expect(ff?.refRgb).toBeDefined();
    expect(ff!.refRgb![0]).toBeGreaterThan(ff!.refRgb![2]);
  });

  it('supports baseSource=none/sampled without hijacking clear bases, disables SoG when Zones active, and applies regionNorm/rgbMidtones', () => {
    const src = makeRampNegative(32, 16);
    const sampled = convertNegativePhysics(src, {
      filmBaseLinear: [0.92, 0.90, 0.89],
      baseSource: 'sampled',
      channelBalance: 0,
    });
    expect(sampled.info).not.toContain('auto-filmbase');

    const none = convertNegativePhysics(src, {
      filmBaseSrgb: [200, 150, 100],
      baseSource: 'none',
      channelBalance: 0,
    });
    expect(none.info).not.toContain('auto-filmbase');

    const noDouble = convertNegativePhysics(src, {
      filmBaseLinear: [0.68, 0.378, 0.199],
      shadesOfGrayStrength: 1.0,
      zoneStrength: 0.5,
      zoneGrid: '8x6',
      regionNorm: [0.1, 0.1, 0.8, 0.8],
      rgbMidtones: [0, 0, 0],
    });
    expect(noDouble.info).not.toContain('SoG');
    expect(noDouble.info).toContain('soner 50 %');
    expect(noDouble.zoneAnalysis?.cols).toBe(8);
    expect(noDouble.zoneAnalysis?.rows).toBe(6);
  });

  it('handles NaN pixels and NaN flat-field entries without producing black NaN holes', () => {
    const src = makeRampNegative(16, 4);
    src.data[0] = Number.NaN;
    const badFf = { width: 2, height: 2, rgb: [Number.NaN, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1] };
    const { image } = convertNegativePhysics(src, {
      filmBaseLinear: [0.68, 0.378, 0.199],
      flatField: badFf,
      baseSource: 'sampled',
    });
    for (let i = 0; i < image.data.length; i++) {
      expect(Number.isFinite(image.data[i]!)).toBe(true);
    }
  });

  it('capturePreFinishLinear emits float32 linear RGB before colorCheckerMatrix, finishLinearRgb, invGamma, and BLACK_TOE', () => {
    const src = makeRampNegative(16, 4);
    let captured: Float32Array | null = null;
    let cw = 0;
    let ch = 0;
    convertNegativePhysics(src, {
      filmBaseLinear: [0.68, 0.378, 0.199],
      baseSource: 'sampled',
      gamma: 2.0,
      colorCheckerMatrix: [2, 0, 0, 0, 0.5, 0, 0, 0, 1],
      capturePreFinishLinear: (rgb, w, h) => {
        captured = rgb;
        cw = w;
        ch = h;
      },
    });
    expect(captured).not.toBeNull();
    expect(cw).toBe(16);
    expect(ch).toBe(4);
    // Rightmost pixel is pure shadow floor: pre-finish must be ~0 (before BLACK_TOE=0.008).
    const rightIdx = (src.width - 1) * 3;
    expect(captured![rightIdx + 1]!).toBeLessThan(0.005);
    // Leftmost pixel is bright highlight: pre-finish should stay above shoulder / un-gamma-altered and NOT scaled by cc matrix.
    expect(captured![0]!).toBeGreaterThan(0.8);
    expect(captured![1]!).toBeGreaterThan(0.8);
    expect(Math.abs(captured![0]! - captured![1]!)).toBeLessThan(0.35);
  });
});
