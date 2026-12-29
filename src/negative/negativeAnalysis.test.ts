import { describe, expect, it } from 'vitest';
import {
  analyzeNegativeInput,
  classifyFilmBaseDeltaD,
  classifyLightingGuard,
  computeRelativeDeltaD,
  effectiveWbStrength,
  resolveAutomationTier,
  sampleBorderFilmBase,
} from './negativeAnalysis';

function makeSolidImage(
  w: number,
  h: number,
  bgLinear: [number, number, number],
  inner?: { x: number; y: number; w: number; h: number; rgbLinear: [number, number, number] },
) {
  const lin = new Float32Array(w * h * 3);
  const rgba = new Uint8ClampedArray(w * h * 4);
  const toSrgb = (x: number) => Math.round(255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(Math.max(0, Math.min(1, x)), 1 / 2.4) - 0.055));

  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const inside = inner && x >= inner.x && x < inner.x + inner.w && y >= inner.y && y < inner.y + inner.h;
      const rgb = inside ? inner!.rgbLinear : bgLinear;
      const lk = (y * w + x) * 3;
      const sk = (y * w + x) * 4;
      lin[lk] = rgb[0];
      lin[lk + 1] = rgb[1];
      lin[lk + 2] = rgb[2];
      rgba[sk] = toSrgb(rgb[0]);
      rgba[sk + 1] = toSrgb(rgb[1]);
      rgba[sk + 2] = toSrgb(rgb[2]);
      rgba[sk + 3] = 255;
    }
  }
  return {
    source: { width: w, height: h, data: rgba },
    rawLinear: { width: w, height: h, data: lin },
  };
}

describe('computeRelativeDeltaD & classifyFilmBaseDeltaD', () => {
  it('classifies orange-mask C-41 base independent of exposure', () => {
    const dim = computeRelativeDeltaD([0.24, 0.1, 0.04]);
    const bright = computeRelativeDeltaD([0.72, 0.3, 0.12]);
    expect(classifyFilmBaseDeltaD(dim.deltaD)).toBe('orange-mask');
    expect(classifyFilmBaseDeltaD(bright.deltaD)).toBe('orange-mask');
    expect(Math.abs(dim.deltaD[0] - bright.deltaD[0])).toBeLessThan(1e-4);
  });

  it('classifies clear-base and B&W neutral bases without rejecting them', () => {
    const clear = computeRelativeDeltaD([0.78, 0.77, 0.76]);
    expect(classifyFilmBaseDeltaD(clear.deltaD)).toBe('clear');
    expect(classifyFilmBaseDeltaD(clear.deltaD, { isBw: true })).toBe('bw-neutral');
  });

  it('classifies non-orange tinted mask and separates backlight reference when provided', () => {
    const coolMask = computeRelativeDeltaD([0.2, 0.45, 0.55]);
    expect(classifyFilmBaseDeltaD(coolMask.deltaD)).toBe('tinted-non-orange');

    // Warm backlight shining through a clear film base becomes clear after flat-field division.
    const raw = [0.6, 0.3, 0.15] as const;
    const backlight = [0.8, 0.4, 0.2] as const;
    const separated = computeRelativeDeltaD(raw, backlight);
    expect(separated.illuminantSeparated).toBe(true);
    expect(classifyFilmBaseDeltaD(separated.deltaD)).toBe('clear');
  });
});

describe('sampleBorderFilmBase', () => {
  it('measures clear-base color negative border without orange-mask filtering', () => {
    const frame = { x: 40, y: 40, w: 160, h: 120, angleDeg: 0, quality: 'good' as const };
    const { source, rawLinear } = makeSolidImage(240, 200, [0.72, 0.71, 0.7], {
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
      rgbLinear: [0.22, 0.18, 0.3],
    });
    const res = sampleBorderFilmBase(source, rawLinear, frame);
    expect(res.borderPresence).toBe('4-side');
    expect(res.evidence.measurable).toBe(true);
    expect(res.evidence.baseClass).toBe('clear');
    expect(res.evidence.source).toBe('rebate-multi-side');
  });

  it('rejects borderless tightly cropped scans instead of sampling dark edge content', () => {
    const { source, rawLinear } = makeSolidImage(240, 200, [0.04, 0.03, 0.02]);
    const tightFrame = { x: 0, y: 0, w: 240, h: 200, angleDeg: 0, quality: 'none' as const };
    const res = sampleBorderFilmBase(source, rawLinear, tightFrame);
    expect(res.borderPresence).toBe('none');
    expect(res.evidence.measurable).toBe(false);
    expect(res.evidence.source).toBe('none');
  });

  it('rejects isolated bright sprocket holes on rebate borders', () => {
    const frame = { x: 40, y: 40, w: 160, h: 120, angleDeg: 0, quality: 'good' as const };
    const { source, rawLinear } = makeSolidImage(240, 200, [0.48, 0.2, 0.08], {
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
      rgbLinear: [0.1, 0.06, 0.03],
    });
    // Stamp a bright sprocket hole along the top rebate.
    for (let y = 10; y < 30; y++) {
      for (let x = 110; x < 130; x++) {
        const k = (y * 240 + x) * 3;
        rawLinear.data[k] = 0.92;
        rawLinear.data[k + 1] = 0.92;
        rawLinear.data[k + 2] = 0.92;
      }
    }
    const res = sampleBorderFilmBase(source, rawLinear, frame);
    expect(res.evidence.measurable).toBe(true);
    expect(res.evidence.baseClass).toBe('orange-mask');
    expect(res.evidence.sprocketRejected).toBeGreaterThanOrEqual(1);
    expect(res.evidence.sampleLinear![0]).toBeCloseTo(0.48, 1);
  });
});

describe('classifyLightingGuard & effectiveWbStrength', () => {
  it('protects golden hour, blue hour, neon/stage, snow, and low-key night', () => {
    expect(classifyLightingGuard(() => [0.6, 0.35, 0.14])).toBe('warm-dominant');
    expect(classifyLightingGuard(() => [0.16, 0.26, 0.42])).toBe('cool-dominant');
    expect(classifyLightingGuard(() => [0.05, 0.04, 0.03])).toBe('lowkey');
    expect(classifyLightingGuard(() => [0.76, 0.77, 0.79])).toBe('high-key-snow');
    expect(classifyLightingGuard((u) => (u < 0.5 ? [0.7, 0.05, 0.5] : [0.05, 0.65, 0.75]))).toBe('high-chroma-stage');
    expect(classifyLightingGuard(() => [0.35, 0.35, 0.34])).toBe('normal');

    expect(effectiveWbStrength(1, 'high-chroma-stage')).toBe(0);
    expect(effectiveWbStrength(1, 'warm-dominant')).toBeLessThanOrEqual(0.25);
    expect(effectiveWbStrength(1, 'cool-dominant')).toBeLessThanOrEqual(0.25);
    expect(effectiveWbStrength(1, 'lowkey')).toBeLessThanOrEqual(0.15);
    expect(effectiveWbStrength(0.6, 'normal')).toBe(0.6);
  });
});

describe('analyzeNegativeInput', () => {
  it('does NOT silently default unknown RAWs to UltraMax 400 and flags UNKNOWN_STOCK', () => {
    const frame = { x: 40, y: 40, w: 160, h: 120, angleDeg: 0, quality: 'good' as const };
    const { source, rawLinear } = makeSolidImage(240, 200, [0.48, 0.2, 0.08], {
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
      rgbLinear: [0.18, 0.12, 0.05],
    });
    const out = analyzeNegativeInput({ source, rawLinear, frame });
    expect(out.profile.available).toBe(false);
    expect(out.profile.id).toBeUndefined();
    expect(out.reasons).toContain('UNKNOWN_STOCK');
    expect(out.filmBase.baseClass).toBe('orange-mask');
    expect(out.polarity).toBe('negative');
  });

  it('honors generic B&W roll metadata via inferColorModeFromRoll', () => {
    const frame = { x: 40, y: 40, w: 160, h: 120, angleDeg: 0, quality: 'good' as const };
    const { source, rawLinear } = makeSolidImage(240, 200, [0.65, 0.65, 0.65], {
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
      rgbLinear: [0.22, 0.22, 0.22],
    });
    const out = analyzeNegativeInput({
      source,
      rawLinear,
      frame,
      meta: { rollDevMethod: 'Rodinal 1+50', rollStock: 'Unknown BW 400' },
    });
    expect(out.chromaticity).toBe('bw');
    expect(out.recommendedPipeline.colorMode).toBe('bw');
    expect(out.filmBase.baseClass).toBe('bw-neutral');
    expect(out.recommendedPipeline.allowAutoWb).toBe(false);
  });

  it('prevents incompatible orange roll base from overriding a clear-base frame', () => {
    const frame = { x: 40, y: 40, w: 160, h: 120, angleDeg: 0, quality: 'good' as const };
    const { source, rawLinear } = makeSolidImage(240, 200, [0.72, 0.71, 0.7], {
      x: frame.x,
      y: frame.y,
      w: frame.w,
      h: frame.h,
      rgbLinear: [0.22, 0.14, 0.3],
    });
    const out = analyzeNegativeInput({
      source,
      rawLinear,
      frame,
      rollContext: {
        rollId: 'old-roll',
        baseLinear: [0.55, 0.22, 0.08],
        baseClass: 'orange-mask',
      },
    });
    expect(out.filmBase.baseClass).toBe('clear');
    expect(out.reasons).toContain('BASE_CLASS_CONFLICT');
    expect(out.rollCalibration.compatibleWithCurrentFrame).toBe(false);
  });

  it('keeps Automatic / Assisted / Advanced on ONE engine without blocking dialogs', () => {
    for (const tier of ['auto', 'assisted', 'advanced'] as const) {
      const cfg = resolveAutomationTier(tier);
      expect(cfg.useUnifiedEngine).toBe(true);
      expect(cfg.allowBlockingConfirmDialogs).toBe(false);
    }
    expect(resolveAutomationTier('advanced').showAdvancedControls).toBe(true);
    expect(resolveAutomationTier('assisted').showInlineReviewChips).toBe(true);
  });
});
