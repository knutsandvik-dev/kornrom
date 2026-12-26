import { describe, expect, it } from 'vitest';
import {
  VERIFIED_FILM_PROFILES,
  convertWithFilmProfile,
  getFilmProfileForPreset,
  lookupLogExposure,
} from './filmProfileEngine';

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

describe('filmProfileEngine (CC BY 4.0 D-logE profiles)', () => {
  it('loads 8 verified strictly monotonic profiles with CC-BY-4.0 attribution', () => {
    expect(VERIFIED_FILM_PROFILES.length).toBe(8);
    for (const p of VERIFIED_FILM_PROFILES) {
      expect(p.license).toBe('CC-BY-4.0');
      expect(p.verified).toBe(true);
      expect(p.attributionUrl).toContain('OwlMightyCh/film-scan-calibration');
      for (const ch of [p.invDLogE.r, p.invDLogE.g, p.invDLogE.b]) {
        expect(ch.length).toBe(41);
        for (let i = 1; i < ch.length; i++) {
          expect(ch[i]![0]).toBeGreaterThanOrEqual(ch[i - 1]![0]);
          expect(ch[i]![1]).toBeGreaterThanOrEqual(ch[i - 1]![1]);
          expect(Number.isFinite(ch[i]![1])).toBe(true);
        }
      }
    }
    expect(getFilmProfileForPreset('builtin:portra-400')?.name).toBe('Portra 400');
    expect(getFilmProfileForPreset('builtin:ultramax-400')?.name).toBe('UltraMax 400');
  });

  it('interpolates density monotonically without NaN', () => {
    const p = getFilmProfileForPreset('builtin:portra-400')!;
    const a = lookupLogExposure(p.invDLogE.g, 0.0);
    const b = lookupLogExposure(p.invDLogE.g, 0.6);
    const c = lookupLogExposure(p.invDLogE.g, 1.4);
    expect(b).toBeGreaterThan(a);
    expect(c).toBeGreaterThan(b);
  });

  it('converts a linear ramp negative to an ordered positive image', () => {
    const p = getFilmProfileForPreset('builtin:portra-400')!;
    const w = 16;
    const h = 4;
    const data = new Float32Array(w * h * 3);
    // Simulate negative: left is bright (high scene light -> dark on neg), right is shadow (bright orange base)
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const t = x / (w - 1);
        const k = (y * w + x) * 3;
        data[k] = 0.04 + t * 0.65;
        data[k + 1] = 0.02 + t * 0.35;
        data[k + 2] = 0.01 + t * 0.18;
      }
    }
    const img = convertWithFilmProfile(
      { width: w, height: h, data },
      [215, 162, 118],
      p,
      { channelBalance: 0.6 },
    );
    const leftLum = (img.data[0]! + img.data[1]! + img.data[2]!) / 3;
    const rightIdx = (w - 1) * 4;
    const rightLum = (img.data[rightIdx]! + img.data[rightIdx + 1]! + img.data[rightIdx + 2]!) / 3;
    expect(leftLum).toBeGreaterThan(210);
    expect(rightLum).toBeLessThan(30);
    for (let i = 0; i < img.data.length; i++) {
      expect(Number.isFinite(img.data[i]!)).toBe(true);
    }
  });
});
