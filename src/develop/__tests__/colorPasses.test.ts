import { describe, expect, it } from "vitest";
import { cloneDefaults } from "../settings";
import {
  evalHighlightsShadows,
  highlightRecover,
  highlightsShadowsPass,
} from "../../gl/passes/highlightsShadows";
import {
  applyFilmContrast,
  curveExponent,
  softShoulder,
  toneCurvePass,
} from "../../gl/passes/toneCurve";
import { evalHslBandDeltas, hslPass } from "../../gl/passes/hsl";
import {
  localColorMaskWeight,
  localLinearPass,
  localLuminanceMaskWeight,
} from "../../gl/passes/local";

type RGB = readonly [number, number, number];
const LUMA709: RGB = [0.2126, 0.7152, 0.0722];

function luma(c: RGB): number {
  return c[0] * LUMA709[0] + c[1] * LUMA709[1] + c[2] * LUMA709[2];
}

function rgbHueDeg(c: RGB): number {
  const cMax = Math.max(c[0], c[1], c[2]);
  const cMin = Math.min(c[0], c[1], c[2]);
  const d = cMax - cMin;
  if (d < 1e-8) return 0;
  let h: number;
  if (cMax === c[0]) h = (((c[1] - c[2]) / d) % 6 + 6) % 6;
  else if (cMax === c[1]) h = (c[2] - c[0]) / d + 2;
  else h = (c[0] - c[1]) / d + 4;
  return h * 60;
}

function hueAngleDiffDeg(a: number, b: number): number {
  const d = Math.abs(a - b) % 360;
  return Math.min(d, 360 - d);
}

function hsvSaturation(c: RGB): number {
  const cMax = Math.max(c[0], c[1], c[2]);
  const cMin = Math.min(c[0], c[1], c[2]);
  return cMax > 1e-8 ? (cMax - cMin) / cMax : 0;
}

function oldPerChannelSoftShoulder(c: RGB, knee = 0.72): [number, number, number] {
  const roll = (v: number) =>
    v <= knee ? v : knee + (1 - knee) * (1 - Math.exp(-(v - knee) / (1 - knee)));
  return [roll(c[0]), roll(c[1]), roll(c[2])];
}

describe("IMG-07: highlightsShadows highlight recovery", () => {
  it("removes uniform neighborRef/cMax crush from GLSL and stays bit-identical at highlights=0", () => {
    expect(highlightsShadowsPass.glsl).not.toContain("neighborRef / max(cMax");
    const samples: RGB[] = [
      [0, 0, 0],
      [0.18, 0.18, 0.18],
      [1.0, 0.5, 0.2],
      [1.4, 0.95, 0.7],
      [-0.05, 0.4, 2.2],
    ];
    for (const c of samples) {
      const out = evalHighlightsShadows(c, { highlights: 0, shadows: 0, whites: 0, blacks: 0 });
      expect(out[0]).toBe(Math.max(c[0], 0));
      expect(out[1]).toBe(Math.max(c[1], 0));
      expect(out[2]).toBe(Math.max(c[2], 0));
      const rec = highlightRecover(c, 0);
      expect(rec).toEqual([c[0], c[1], c[2]]);
    }
  });

  it("preserves luminance and unclipped channels of saturated (1.0, 0.5, 0.2) at highlights=-100", () => {
    const satColor: RGB = [1.0, 0.5, 0.2];
    const rec = highlightRecover(satColor, 1.0);

    // Must not plunge by ~2.5x; luminance and unclipped green/blue stay intact
    expect(luma(rec)).toBeGreaterThan(luma(satColor) * 0.95);
    expect(rec[1]).toBeCloseTo(0.5, 2);
    expect(rec[2]).toBeCloseTo(0.2, 2);
    expect(rec[0]).toBeGreaterThan(0.95);
    expect(hueAngleDiffDeg(rgbHueDeg(rec), rgbHueDeg(satColor))).toBeLessThan(1.0);

    // Full pass with highlights=-100 applies EV darkening uniformly without crushing ratio
    const full = evalHighlightsShadows(satColor, { highlights: -100 });
    expect(full[0] / full[1]).toBeCloseTo(satColor[0] / satColor[1], 1);
    expect(full[1] / full[2]).toBeCloseTo(satColor[1] / satColor[2], 1);
  });

  it("smoothly rolls off clipped (1.4, 0.95, 0.7) and tames color fringe", () => {
    const clipped: RGB = [1.4, 0.95, 0.7];
    const rec = highlightRecover(clipped, 1.0);
    const origSpread = Math.max(...clipped) - Math.min(...clipped);
    const recSpread = Math.max(...rec) - Math.min(...rec);

    expect(rec[0]).toBeLessThan(clipped[0]);
    expect(rec[0]).toBeGreaterThan(1.0);
    expect(luma(rec)).toBeLessThan(luma(clipped));
    expect(rec[2]).toBeGreaterThanOrEqual(clipped[2]);
    expect(recSpread).toBeLessThan(origSpread * 0.75);

    // Extreme magenta fringe (R and B clipped, G unclipped) reduces spread without crushing G
    const fringe: RGB = [1.8, 0.95, 1.7];
    const recFringe = highlightRecover(fringe, 1.0);
    expect(Math.max(...recFringe) - Math.min(...recFringe)).toBeLessThan(
      (Math.max(...fringe) - Math.min(...fringe)) * 0.5,
    );
    expect(recFringe[1]).toBeGreaterThan(0.93);
  });
});

describe("IMG-11: toneCurve luminance soft shoulder & Contrast at 100% film strength", () => {
  it("preserves hue angle in luminance softShoulder vs old per-channel shoulder", () => {
    expect(toneCurvePass.glsl).toContain("dot(c, LUMA709)");

    // Below knee: identity
    const below: RGB = [0.6, 0.4, 0.2];
    expect(softShoulder(below)).toEqual([0.6, 0.4, 0.2]);

    // Bright sunset & neon colors above knee
    const brightColors: RGB[] = [
      [1.6, 0.8, 0.2],
      [2.5, 0.5, 1.8],
      [0.3, 2.2, 1.1],
      [4.0, 2.0, 0.5],
    ];
    for (const c of brightColors) {
      const rolled = softShoulder(c);
      const oldRolled = oldPerChannelSoftShoulder(c);
      const newHueErr = hueAngleDiffDeg(rgbHueDeg(rolled), rgbHueDeg(c));
      const oldHueErr = hueAngleDiffDeg(rgbHueDeg(oldRolled), rgbHueDeg(c));
      expect(newHueErr).toBeLessThan(0.05);
      expect(oldHueErr).toBeGreaterThan(5);
      expect(luma(rolled)).toBeLessThan(luma(c));
      expect(luma(rolled)).toBeLessThan(1.0);
    }

    // Subtle natural desaturation increases at extreme highlight luminance
    const modBright = softShoulder([1.2, 0.6, 0.15]);
    const extBright = softShoulder([4.0, 2.0, 0.5]);
    expect(hsvSaturation(extBright)).toBeLessThan(hsvSaturation(modBright));
    expect(hsvSaturation(extBright)).toBeGreaterThan(0.4);
  });

  it("applies user Contrast adjustment at uFilmStrength=1.0 while keeping contrast=0 untouched", () => {
    // Check GLSL applies uUserContrastExp before the uFilmStrength >= 0.9999 early return
    const applyIdx = toneCurvePass.glsl.indexOf("applyToneCurve(film, uUserContrastExp)");
    const earlyRetIdx = toneCurvePass.glsl.indexOf("if (uFilmStrength >= 0.9999) return film;");
    expect(applyIdx).toBeGreaterThan(0);
    expect(earlyRetIdx).toBeGreaterThan(applyIdx);

    // Check setUniforms passes uUserContrastExp independent of sourceIsRaw
    const uniforms = new Map<string, number>();
    const loc = (name: string) => name as unknown as WebGLUniformLocation;
    const fakeGl = {
      uniform1f: (l: WebGLUniformLocation, v: number) => {
        uniforms.set(l as unknown as string, v);
      },
    } as unknown as WebGL2RenderingContext;

    const baseSettings = cloneDefaults();
    toneCurvePass.setUniforms(fakeGl, loc, {
      settings: { ...baseSettings, contrast: 0, filmStrength: 100 },
      sourceIsRaw: true,
      grainSeed: 0,
      grainCoordScale: 1,
      pixelScale: 1,
      lutActive: false,
      lutSize: 0,
      curveActive: false,
      halationActive: false,
      halationScale: 1,
    });
    expect(uniforms.get("uUserContrastExp")).toBeCloseTo(1.0, 6);
    expect(uniforms.get("uCurveExp")).toBeCloseTo(curveExponent(0, true), 6);

    toneCurvePass.setUniforms(fakeGl, loc, {
      settings: { ...baseSettings, contrast: 80, filmStrength: 100 },
      sourceIsRaw: true,
      grainSeed: 0,
      grainCoordScale: 1,
      pixelScale: 1,
      lutActive: false,
      lutSize: 0,
      curveActive: false,
      halationActive: false,
      halationScale: 1,
    });
    expect(uniforms.get("uUserContrastExp")).toBeGreaterThan(1.4);

    // Contrast == 0 keeps calibrated film sample untouched
    const filmSample: RGB = [0.28, 0.46, 0.78];
    expect(applyFilmContrast(filmSample, 0)).toEqual([0.28, 0.46, 0.78]);

    // Contrast +100 deepens shadows (<0.46) and lifts highlights (>0.46)
    const highContrast = applyFilmContrast(filmSample, 100);
    expect(highContrast[0]).toBeLessThan(filmSample[0]);
    expect(highContrast[1]).toBeCloseTo(filmSample[1], 5);
    expect(highContrast[2]).toBeGreaterThan(filmSample[2]);

    // Contrast -100 lifts shadows (<0.46) and compresses highlights (>0.46)
    const lowContrast = applyFilmContrast(filmSample, -100);
    expect(lowContrast[0]).toBeGreaterThan(filmSample[0]);
    expect(lowContrast[1]).toBeCloseTo(filmSample[1], 5);
    expect(lowContrast[2]).toBeLessThan(filmSample[2]);
  });
});

describe("IMG-13: hsl 360-degree hue wrap continuity", () => {
  it("wraps hsv.x=1.0 (h=360.0) cleanly into [0.0, 30.0) matching h=0.0", () => {
    expect(hslPass.glsl).toContain("mod(hsv.x * 360.0, 360.0)");

    const hue = [18, -10, 5, 0, 0, 0, 0, -12];
    const sat = [0.45, 0.1, 0, 0, 0, 0, 0, -0.3];
    const lum = [-0.25, 0.15, 0, 0, 0, 0, 0, 0.2];

    const atZero = evalHslBandDeltas(0.0, hue, sat, lum);
    const at360 = evalHslBandDeltas(1.0, hue, sat, lum);
    const near360 = evalHslBandDeltas(359.99 / 360, hue, sat, lum);

    expect(atZero).toEqual({ dh: 18, ds: 0.45, dl: -0.25 });
    expect(at360).toEqual(atZero);
    expect(near360.dh).toBeCloseTo(atZero.dh, 3);
    expect(near360.ds).toBeCloseTo(atZero.ds, 3);
    expect(near360.dl).toBeCloseTo(atZero.dl, 3);
  });
});

describe("IMG-14: local HDR range mask discrimination above 1.0", () => {
  it("replaces [0, 1] clamp in localLinearPass with HDR soft-mapped evaluation", () => {
    expect(localLinearPass.glsl).not.toContain("pow(clamp(linC, 0.0, 1.0)");
    expect(localLinearPass.glsl).toContain("pos / (1.0 + pos)");
    expect(localLinearPass.glsl).toContain("pos / (1.0 + cMaxLin)");
  });

  it("retains positive luminance slope and mask discrimination for HDR values > 1.0", () => {
    const r1 = localLuminanceMaskWeight([1.0, 1.0, 1.0], 0.85, 1.0, 0.2);
    const r2 = localLuminanceMaskWeight([2.0, 2.0, 2.0], 0.85, 1.0, 0.2);
    const r4 = localLuminanceMaskWeight([4.0, 4.0, 4.0], 0.85, 1.0, 0.2);

    expect(r2.l).toBeGreaterThan(r1.l);
    expect(r4.l).toBeGreaterThan(r2.l);
    expect(r4.l).toBeLessThan(1.0);
    // HDR 4.0 sits in full [0.85, 1.0] passband, 2.0 in transition feather, 1.0 outside
    expect(r4.w).toBeGreaterThan(r2.w);
    expect(r2.w).toBeGreaterThan(r1.w);
  });

  it("preserves hue and saturation in color range masks for HDR values > 1.0", () => {
    const baseSunset: RGB = [1.5, 0.6, 0.15];
    const hdrSunset: RGB = [3.0, 1.2, 0.3];
    const m1 = localColorMaskWeight(baseSunset, 0.06, 0.08, 0.3, 0.25);
    const m2 = localColorMaskWeight(hdrSunset, 0.06, 0.08, 0.3, 0.25);

    expect(m2.hue).toBeCloseTo(m1.hue, 5);
    expect(m2.sat).toBeCloseTo(m1.sat, 5);
    expect(m2.w).toBeCloseTo(m1.w, 5);
    expect(m2.w).toBeGreaterThan(0.5);
  });
});
