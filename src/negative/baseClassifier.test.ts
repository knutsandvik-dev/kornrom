import { describe, expect, it, beforeEach } from 'vitest';
import {
  classifyFilmBase,
  computeRelativeDensity,
  estimateFilmBaseFromRebate,
  sampleManualFilmBaseLinear,
} from './baseClassifier';
import {
  areBaseClassesCompatible,
  clearScopedRollFilmBase,
  copyScopedRollFilmBase,
  getScopedRollFilmBase,
} from './negativeRollFilmBase';
import type { LinearRgb } from './negativeLinear';

function makeSyntheticScan(
  w: number,
  h: number,
  fill: (x: number, y: number) => [number, number, number],
): LinearRgb {
  const data = new Float32Array(w * h * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fill(x, y);
      const k = (y * w + x) * 3;
      data[k] = r;
      data[k + 1] = g;
      data[k + 2] = b;
    }
  }
  return { width: w, height: h, data };
}

describe('[SYNTHETIC] baseClassifier (non-orange-assuming film-base model)', () => {
  it('relative density is strictly invariant to scan exposure shifts (±2 EV)', () => {
    const base: [number, number, number] = [0.60, 0.24, 0.12];
    const d0 = computeRelativeDensity(base)!;
    const dPlus2 = computeRelativeDensity([base[0] * 4, base[1] * 4, base[2] * 4])!;
    const dMinus2 = computeRelativeDensity([base[0] * 0.25, base[1] * 0.25, base[2] * 0.25])!;
    for (let c = 0; c < 3; c++) {
      expect(dPlus2[c]).toBeCloseTo(d0[c]!, 5);
      expect(dMinus2[c]).toBeCloseTo(d0[c]!, 5);
    }
  });

  it('classifies orange-mask, clear-base, tinted-non-orange, B&W, and slide accurately', () => {
    // Derived from UltraMax 400 datasheet dMin (0.2859, 0.6943, 0.9808) -> T = 10^-dMin
    const ultraMin: [number, number, number] = [10 ** -0.2859, 10 ** -0.6943, 10 ** -0.9808];
    expect(classifyFilmBase(ultraMin).baseClass).toBe('orange-mask');

    // Clear-base color negative (e.g. unmasked acetate like Harman Phoenix 200)
    expect(classifyFilmBase([0.88, 0.86, 0.84]).baseClass).toBe('clear');

    // Non-orange tinted masks (bluish/cyan, greenish, magenta)
    expect(classifyFilmBase([0.30, 0.55, 0.68]).baseClass).toBe('tinted-non-orange');
    expect(classifyFilmBase([0.38, 0.62, 0.40]).baseClass).toBe('tinted-non-orange');
    expect(classifyFilmBase([0.62, 0.32, 0.58]).baseClass).toBe('tinted-non-orange');

    // Explicit overrides
    expect(classifyFilmBase([0.8, 0.8, 0.8], { forceMode: 'bw' }).baseClass).toBe('bw-neutral');
    expect(classifyFilmBase([0.8, 0.8, 0.8], { forceMode: 'slide' }).baseClass).toBe('slide-positive');
  });

  it('separates warm backlight cast from clear film base when illuminantRef is given', () => {
    // Warm tungsten-ish backlight [0.95, 0.62, 0.38] shining through a clear neutral base (T=0.80)
    const illRef: [number, number, number] = [0.95, 0.62, 0.38];
    const throughClear: [number, number, number] = [0.95 * 0.8, 0.62 * 0.8, 0.38 * 0.8];
    const withoutRef = classifyFilmBase(throughClear);
    expect(withoutRef.illuminantSeparated).toBe(false);
    expect(withoutRef.baseClass).toBe('orange-mask'); // ambiguous without backlight ref

    const withRef = classifyFilmBase(throughClear, { illuminantRef: illRef });
    expect(withRef.illuminantSeparated).toBe(true);
    expect(withRef.baseClass).toBe('clear');
  });

  it('measures clear-base and orange-mask rebates equally well across all 4 sides', () => {
    const w = 200;
    const h = 160;
    const frame = { x: 40, y: 36, w: 120, h: 88 };

    // Clear-base color negative scan: bright neutral rebate, darker exposed image center
    const clearScan = makeSyntheticScan(w, h, (x, y) => {
      const inFrame = x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h;
      return inFrame ? [0.18, 0.25, 0.32] : [0.78, 0.77, 0.76];
    });
    const clearRes = estimateFilmBaseFromRebate(clearScan, frame);
    expect(clearRes.measurable).toBe(true);
    expect(clearRes.baseClass).toBe('clear');
    expect(clearRes.borderPresence).toBe('4-side');
    expect(clearRes.needsManualReview).toBe(false);
    expect(clearRes.sampleLinear![0]).toBeCloseTo(0.78, 2);

    // Orange-mask scan under 2 stops darker exposure (still classifies identically!)
    const dimOrange = makeSyntheticScan(w, h, (x, y) => {
      const inFrame = x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h;
      return inFrame ? [0.05, 0.03, 0.02] : [0.18, 0.08, 0.04];
    });
    const orangeRes = estimateFilmBaseFromRebate(dimOrange, frame);
    expect(orangeRes.measurable).toBe(true);
    expect(orangeRes.baseClass).toBe('orange-mask');
    expect(orangeRes.borderPresence).toBe('4-side');
    expect(orangeRes.needsManualReview).toBe(false);
  });

  it('rejects bright bare-backlight sprocket holes from rebate base sampling', () => {
    const w = 200;
    const h = 180;
    const frame = { x: 30, y: 42, w: 140, h: 96 };
    const clearBase: [number, number, number] = [0.60, 0.59, 0.58];
    const backlight: [number, number, number] = [0.98, 0.98, 0.98];

    const scan = makeSyntheticScan(w, h, (x, y) => {
      const inFrame = x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h;
      if (inFrame) return [0.15, 0.12, 0.22];
      // Simulate periodic sprocket holes along top and bottom rebate near d=0.05..0.11
      const inSprocketBand = (y >= 12 && y <= 26) || (y >= 154 && y <= 168);
      if (inSprocketBand && x % 30 >= 8 && x % 30 <= 20) return backlight;
      return clearBase;
    });

    const res = estimateFilmBaseFromRebate(scan, frame, { illuminantRef: backlight });
    expect(res.measurable).toBe(true);
    expect(res.source).toBe('flatfield+rebate');
    expect(res.sprocketRejected).toBeGreaterThan(0);
    expect(res.sampleLinear![0]).toBeCloseTo(clearBase[0], 2);
  });

  it('measures vertical/120 side-only rebates when top/bottom holder is black', () => {
    const w = 220;
    const h = 160;
    const frame = { x: 50, y: 12, w: 120, h: 136 };
    const scan = makeSyntheticScan(w, h, (x, y) => {
      if (x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h) {
        return [0.12, 0.18, 0.09];
      }
      if (y < frame.y || y >= frame.y + frame.h) return [0.0005, 0.0005, 0.0005]; // black holder
      return [0.55, 0.25, 0.12]; // orange side rebates
    });
    const res = estimateFilmBaseFromRebate(scan, frame);
    expect(res.measurable).toBe(true);
    expect(res.baseClass).toBe('orange-mask');
    expect(res.borderPresence).toBe('2-side');
    expect(res.source).toBe('rebate-multi-side');
  });

  it('refuses to sample borderless images (never treats dark scene edges as film base)', () => {
    const w = 160;
    const h = 106;
    const borderless = makeSyntheticScan(w, h, (_x, y) => (y < 20 ? [0.08, 0.04, 0.03] : [0.25, 0.14, 0.10]));
    const noFrame = estimateFilmBaseFromRebate(borderless, null);
    expect(noFrame.measurable).toBe(false);
    expect(noFrame.baseClass).toBe('unknown');
    expect(noFrame.borderPresence).toBe('none');
    expect(noFrame.reasons).toContain('BORDERLESS_FRAME');
    expect(noFrame.needsManualReview).toBe(true);

    const tightFrame = estimateFilmBaseFromRebate(borderless, { x: 2, y: 2, w: w - 4, h: h - 4 });
    expect(tightFrame.measurable).toBe(false);
    expect(tightFrame.reasons).toContain('BORDERLESS_FRAME');
  });

  it('flags soft BASE_CLASS_CONFLICT without discarding measured sample', () => {
    const scan = makeSyntheticScan(64, 64, () => [0.76, 0.75, 0.74]);
    const res = sampleManualFilmBaseLinear(scan, 32, 32, {
      expectedDMin: { r: 0.22, g: 0.65, b: 0.87 }, // Portra 400 orange mask
    });
    expect(res.measurable).toBe(true);
    expect(res.baseClass).toBe('clear');
    expect(res.reasons).toContain('BASE_CLASS_CONFLICT');
    expect(res.needsManualReview).toBe(true);
  });

  it('skips pitch-black 35mm carrier bars to sample narrow orange rebate windows with sprocket holes', () => {
    // Models Knut's 35mm carrier geometry at 640x427:
    // exposed frame ~[150..550, 75..345], pitch-black plastic bars (~30px),
    // narrow orange rebate windows at y=[14..38] and y=[388..412] with white sprocket holes along outer edge,
    // and adjacent exposed frames left/right.
    const w = 640;
    const h = 427;
    const orangeBase: [number, number, number] = [0.77, 0.20, 0.13]; // ~sRGB [227, 125, 102]
    const carrier: [number, number, number] = [0.0004, 0.0004, 0.0004];
    const frame = { x: 150, y: 65, w: 400, h: 295 }; // sits slightly onto black bar

    const scan = makeSyntheticScan(w, h, (x, y) => {
      const inTopWin = x >= 180 && x <= 520 && y >= 14 && y <= 38;
      const inBotWin = x >= 180 && x <= 520 && y >= 388 && y <= 412;
      if (inTopWin || inBotWin) {
        const isSprocket = ((y >= 28 && y <= 38) || (y >= 388 && y <= 398)) && x % 44 >= 4 && x % 44 <= 30;
        return isSprocket ? [0.98, 0.98, 0.98] : orangeBase;
      }
      if (x >= 165 && x <= 535 && y >= 85 && y <= 335) {
        return [0.22 + (x % 30) * 0.005, 0.09, 0.07]; // exposed negative content
      }
      // Adjacent exposed frames on left/right
      if ((x >= 30 && x <= 110 && y >= 85 && y <= 335) || (x >= 570 && x <= 630 && y >= 85 && y <= 335)) {
        return [0.40, 0.14, 0.11];
      }
      return carrier;
    });

    const res = estimateFilmBaseFromRebate(scan, frame);
    expect(res.measurable).toBe(true);
    expect(res.baseClass).toBe('orange-mask');
    expect(res.borderPresence).toBe('2-side');
    expect(res.sprocketRejected).toBeGreaterThan(0);
    expect(res.needsManualReview).toBe(false);
    expect(res.sampleSrgb![0]).toBeGreaterThanOrEqual(220);
    expect(res.sampleSrgb![1]).toBeGreaterThanOrEqual(118);
    expect(res.sampleSrgb![1]).toBeLessThanOrEqual(132);
    expect(res.sampleSrgb![2]).toBeGreaterThanOrEqual(95);
    expect(res.sampleSrgb![2]).toBeLessThanOrEqual(110);
  });

  it('finds tilted orange rebate windows using both FrameResult.angle (= -obb.angleDeg) AABB and explicit obb', () => {
    const w = 640;
    const h = 427;
    const orangeBase: [number, number, number] = [0.77, 0.20, 0.13];
    const carrier: [number, number, number] = [0.0004, 0.0004, 0.0004];
    const cx = 320;
    const cy = 213;
    const obbW = 390;
    const obbH = 240;
    const imgAngleDeg = -26.9; // tilted CCW in image coords
    const corrAngle = +26.9; // FrameResult.angle = -obb.angleDeg
    const rad = (imgAngleDeg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);

    const scan = makeSyntheticScan(w, h, (x, y) => {
      const dx = x - cx;
      const dy = y - cy;
      const lx = dx * c + dy * s;
      const ly = -dx * s + dy * c;
      if (Math.abs(lx) <= obbW * 0.48 && Math.abs(ly) <= obbH * 0.46) {
        return [0.25, 0.10, 0.08]; // inner exposed frame
      }
      // Rebate windows past 24px black carrier bar on top & bottom
      if (Math.abs(lx) <= obbW * 0.40 && Math.abs(ly) >= obbH * 0.5 + 24 && Math.abs(ly) <= obbH * 0.5 + 48) {
        return orangeBase;
      }
      return carrier;
    });

    // Compute AABB matching FrameResult.x/y/w/h
    const aabbW = obbW * Math.abs(c) + obbH * Math.abs(s);
    const aabbH = obbW * Math.abs(s) + obbH * Math.abs(c);
    const resAabb = estimateFilmBaseFromRebate(scan, {
      x: Math.round(cx - aabbW * 0.5),
      y: Math.round(cy - aabbH * 0.5),
      w: Math.round(aabbW),
      h: Math.round(aabbH),
      angle: corrAngle,
    });
    expect(resAabb.measurable).toBe(true);
    expect(resAabb.baseClass).toBe('orange-mask');
    expect(resAabb.borderPresence).toBe('2-side');
    expect(resAabb.sampleSrgb![0]).toBeGreaterThanOrEqual(220);

    const resObb = estimateFilmBaseFromRebate(scan, {
      x: Math.round(cx - aabbW * 0.5),
      y: Math.round(cy - aabbH * 0.5),
      w: Math.round(aabbW),
      h: Math.round(aabbH),
      angle: corrAngle,
      obb: { cx, cy, w: obbW, h: obbH, angleDeg: imgAngleDeg },
    });
    expect(resObb.measurable).toBe(true);
    expect(resObb.baseClass).toBe('orange-mask');
    expect(resObb.borderPresence).toBe('2-side');
  });

  it('rejects dark plastic holder flare (~0.009 linear) next to brighter exposed scene content', () => {
    const w = 160;
    const h = 120;
    const frame = { x: 24, y: 12, w: 112, h: 96 };
    const darkHolderFlare: [number, number, number] = [0.010, 0.008, 0.009];
    const scan = makeSyntheticScan(w, h, (x, y) => {
      if (x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h) {
        return [0.42, 0.18, 0.09];
      }
      return darkHolderFlare;
    });
    const res = estimateFilmBaseFromRebate(scan, frame);
    expect(res.measurable).toBe(false);
    expect(res.baseClass).toBe('unknown');
  });
});

describe('scoped roll film base compatibility', () => {
  const store = new Map<string, string>();
  beforeEach(() => {
    store.clear();
    (globalThis as unknown as { localStorage: Storage }).localStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => { store.set(k, v); },
      removeItem: (k: string) => { store.delete(k); },
      clear: () => { store.clear(); },
      key: (i: number) => [...store.keys()][i] ?? null,
      get length() { return store.size; },
    } as Storage;
  });

  it('prevents orange C-41 roll base from leaking onto clear/B&W rolls', () => {
    expect(areBaseClassesCompatible('orange-mask', 'bw-neutral')).toBe(false);
    expect(areBaseClassesCompatible('orange-mask', 'clear')).toBe(false);
    expect(areBaseClassesCompatible('clear', 'bw-neutral')).toBe(true);
    expect(areBaseClassesCompatible('orange-mask', 'orange-mask')).toBe(true);

    copyScopedRollFilmBase({
      rollKey: 'Roll-2026-01',
      rgb: [215, 162, 118],
      linearRgb: [0.68, 0.36, 0.18],
      baseClass: 'orange-mask',
    });
    expect(getScopedRollFilmBase('roll-2026-01', 'orange-mask')?.linearRgb).toEqual([0.68, 0.36, 0.18]);
    expect(getScopedRollFilmBase('roll-2026-01', 'bw-neutral')).toBeNull();
    expect(getScopedRollFilmBase('roll-2026-01', 'clear')).toBeNull();
    expect(getScopedRollFilmBase('other-roll', 'orange-mask')).toBeNull();

    clearScopedRollFilmBase('roll-2026-01');
    expect(getScopedRollFilmBase('roll-2026-01')).toBeNull();
  });

  it('rejects neutral bare-backlight white flare (> 0.85 linear) without illuminantRef while keeping 0.78 clear base', () => {
    const frame = { x: 40, y: 40, w: 120, h: 100 };
    const flareScan = makeSyntheticScan(200, 180, (x, y) => {
      const inFrame = x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h;
      return inFrame ? [0.16, 0.14, 0.12] : [0.94, 0.94, 0.94];
    });
    const flareRes = estimateFilmBaseFromRebate(flareScan, frame);
    expect(flareRes.measurable).toBe(false);
    expect(flareRes.sprocketRejected).toBeGreaterThan(0);
  });

  it('rejects opaque ruled notebook paper darker than translucent negative interior (16778_old-like)', () => {
    const frame = { x: 40, y: 32, w: 120, h: 96 };
    const scan = makeSyntheticScan(200, 160, (x, y) => {
      const inFrame = x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h;
      if (inFrame) return [0.55, 0.36, 0.48]; // bright translucent negative highlights
      // Opaque tan lined notebook paper outside frame (~0.14 linear luma with dark ruled lines)
      const isLine = y % 12 === 0;
      return isLine ? [0.06, 0.07, 0.09] : [0.16, 0.14, 0.11];
    });
    const res = estimateFilmBaseFromRebate(scan, frame, { forceMode: 'color' });
    expect(res.measurable).toBe(false);
    expect(res.baseClass).toBe('unknown');
  });

  it('rejects textured/vignetted cardboard slide mounts with high spatial spread (bumba-like)', () => {
    const frame = { x: 36, y: 36, w: 128, h: 88 };
    const scan = makeSyntheticScan(200, 160, (x, y) => {
      const inFrame = x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h;
      if (inFrame) return [0.30, 0.18, 0.12];
      // Kraft cardboard fiber texture + side vignette gradient
      const tex = ((x * 13 + y * 29) % 11) * 0.02;
      const vig = (x / 200) * 0.22;
      return [0.42 + vig + tex, 0.26 + vig * 0.7 + tex, 0.14 + vig * 0.5 + tex];
    });
    const res = estimateFilmBaseFromRebate(scan, frame, { forceMode: 'color' });
    expect(res.measurable).toBe(false);
    expect(res.baseClass).toBe('unknown');
    expect(res.reasons.includes('BASE_SPREAD_HIGH') || res.reasons.includes('NO_BASE')).toBe(true);
  });

  it('classifies zero-blue-clipped orange mask (DSCF0134.RAF linear matrix clipping) as orange-mask instead of unknown', () => {
    const cls = classifyFilmBase([0.674, 0.203, 0]);
    expect(cls.baseClass).toBe('orange-mask');
    const frame = { x: 40, y: 20, w: 120, h: 120 };
    const scan = makeSyntheticScan(200, 160, (x, y) => {
      const inFrame = x >= frame.x && x < frame.x + frame.w && y >= frame.y && y < frame.y + frame.h;
      return inFrame ? [0.18, 0.05, 0] : [0.674, 0.203, 0];
    });
    const ev = estimateFilmBaseFromRebate(scan, frame, { forceMode: 'color' });
    expect(ev.measurable).toBe(true);
    expect(ev.baseClass).toBe('orange-mask');
  });
});
