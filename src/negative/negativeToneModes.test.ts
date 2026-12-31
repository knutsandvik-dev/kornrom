import { describe, expect, it } from 'vitest';
import diskManifest from '../../src-tauri/assets/test-samples/manifest.json';
import { convertBwNegative, convertSlidePositive } from './negativeToneModes';
import { NEG_ACTION_SLOTS } from './negativeLabLayout';
import { isRollCandidateFileName } from './negativeRoll';
import { BUNDLED_TEST_SAMPLES, TEST_SAMPLE_CATEGORIES, resolveTestSampleColorMode } from './testSamplesCatalog';
import { isNegativeOrScanCandidate } from '../ui/negativeStatus';
import type { LinearRgb } from './negativeLinear';

function makeImg(width: number, height: number, fill: (x: number, y: number) => [number, number, number]): ImageData {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = fill(x, y);
      const k = (y * width + x) * 4;
      data[k] = r;
      data[k + 1] = g;
      data[k + 2] = b;
      data[k + 3] = 255;
    }
  }
  return { width, height, data, colorSpace: 'srgb' } as unknown as ImageData;
}

describe('negativeToneModes ROI, film base & slide fade behavior', () => {
  it('excludes bright scanner border when ROI is given to convertBwNegative', () => {
    const W = 80;
    const H = 60;
    // Outer 10px rim is bright white (255); inside is a mid-contrast B&W negative [40..130].
    const img = makeImg(W, H, (x, y) => {
      if (x < 10 || x >= W - 10 || y < 10 || y >= H - 10) return [255, 255, 255];
      const v = Math.round(40 + ((x - 10) / (W - 20)) * 90);
      return [v, v, v];
    });
    const noRoi = convertBwNegative(img, null, 0, 1);
    const withRoi = convertBwNegative(img, null, 0, 1, {
      region: {
        rect: { x: 12 / W, y: 12 / H, w: (W - 24) / W, h: (H - 24) / H },
        matrix: { a: 1, b: 0, c: 0, d: 1, e: W / 2, f: H / 2 } as unknown as DOMMatrix,
        outputWidth: W,
        outputHeight: H,
      },
    });
    // Interior bright negative x=65 (shadow) should map near true black when ROI excludes outer 255 border,
    // rather than being lifted into gray haze by the bright scanner border.
    const shadowIdx = (30 * W + 65) * 4;
    expect(withRoi.data[shadowIdx]!).toBeLessThan(noRoi.data[shadowIdx]! - 40);
    expect(withRoi.data[shadowIdx]!).toBeLessThan(35);
    expect(withRoi.data[shadowIdx]!).toBe(withRoi.data[shadowIdx + 1]!);
    expect(withRoi.data[shadowIdx + 1]!).toBe(withRoi.data[shadowIdx + 2]!);
  });

  it('compensates chromogenic orange C-41 mask cleanly in convertBwNegative', () => {
    const W = 40;
    const H = 30;
    const linData = new Float32Array(W * H * 3);
    const srgbData = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const t = x / (W - 1);
        const lum = 0.08 + t * 0.72;
        const r = lum * 0.90;
        const g = lum * 0.42;
        const b = lum * 0.16;
        const li = (y * W + x) * 3;
        linData[li] = r;
        linData[li + 1] = g;
        linData[li + 2] = b;
        const si = (y * W + x) * 4;
        srgbData[si] = Math.round(r * 255);
        srgbData[si + 1] = Math.round(g * 255);
        srgbData[si + 2] = Math.round(b * 255);
        srgbData[si + 3] = 255;
      }
    }
    const lin: LinearRgb = { width: W, height: H, data: linData };
    const src = { width: W, height: H, data: srgbData, colorSpace: 'srgb' } as unknown as ImageData;
    const out = convertBwNegative(src, lin, 0, 1, { filmBaseLinear: [0.90, 0.42, 0.16] });
    const left = out.data[(15 * W + 1) * 4]!;
    const right = out.data[(15 * W + (W - 2)) * 4]!;
    expect(left).toBeGreaterThan(210);
    expect(right).toBeLessThan(35);
    expect(left).toBe(out.data[(15 * W + 1) * 4 + 1]!);
  });

  it('preserves pure positive response when autoBalance=0 and recovers haze when autoBalance>0 in convertSlidePositive', () => {
    const W = 40;
    const H = 30;
    // Veiled faded slide: values compressed in [55..175].
    const img = makeImg(W, H, (x) => {
      const v = Math.round(55 + (x / (W - 1)) * 120);
      return [v, v, v];
    });
    const rawPos = convertSlidePositive(img, null, 0, 1, { autoBalance: 0 });
    const stabilized = convertSlidePositive(img, null, 0, 1, { autoBalance: 0.7 });
    const darkPx = (15 * W + 1) * 4;
    const brightPx = (15 * W + (W - 2)) * 4;
    expect(rawPos.data[darkPx]!).toBeCloseTo(55, -1);
    expect(stabilized.data[darkPx]!).toBeLessThan(rawPos.data[darkPx]! - 4);
    expect(stabilized.data[brightPx]!).toBeGreaterThan(rawPos.data[brightPx]! + 20);
  });
});

describe('roll & scan detection + 24 bundled test samples manifest parity', () => {
  it('accepts RAW and raster scans in filmstrip & status while excluding already-saved positives', () => {
    for (const f of ['IMG_001.CR2', 'scan_01.jpg', 'scan_02.TIF', 'frame.tiff', 'bw.png', 'web.webp']) {
      expect(isRollCandidateFileName(f)).toBe(true);
      expect(isNegativeOrScanCandidate(f)).toBe(true);
    }
    for (const pos of ['IMG_001-positiv.png', 'scan_01-positiv-2.jpg', 'clip.mp4']) {
      expect(isRollCandidateFileName(pos)).toBe(false);
      expect(isNegativeOrScanCandidate(pos)).toBe(false);
    }
  });

  it('registers Test Samples actions in both main toolbar and More menu', () => {
    expect(NEG_ACTION_SLOTS.openTestSamples).toBe('left');
    expect(NEG_ACTION_SLOTS.openTestSamplesMenu).toBe('more');
  });

  it('matches src-tauri/assets/test-samples/manifest.json with all 24 entries and credits', () => {
    expect(BUNDLED_TEST_SAMPLES.length).toBe(24);
    expect(diskManifest.length).toBe(24);
    for (const cat of TEST_SAMPLE_CATEGORIES) {
      expect(BUNDLED_TEST_SAMPLES.filter((x) => x.category === cat).length).toBe(6);
    }
    for (const item of BUNDLED_TEST_SAMPLES) {
      expect(item.author.length).toBeGreaterThan(1);
      expect(item.license.length).toBeGreaterThan(1);
      expect(item.sourceUrl.startsWith('https://')).toBe(true);
      expect(['rawlinear', 'bw', 'slide']).toContain(resolveTestSampleColorMode(item.recommendedMode));
    }
    expect(BUNDLED_TEST_SAMPLES).toEqual(diskManifest);
  });
});
