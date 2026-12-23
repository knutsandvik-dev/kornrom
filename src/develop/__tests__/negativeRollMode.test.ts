import { describe, expect, it } from "vitest";
import { inferColorModeFromRoll } from "../../negative/negativeRollMode";
import { mergeLookOntoNegative } from "../../negative/negativeSidecarBatch";
import { sanitizeNegativeSettings } from "../../negative/negativeBatch";

describe("inferColorModeFromRoll", () => {
  it("detects B&W from dev method or film stock", () => {
    expect(inferColorModeFromRoll("B&W", "")).toBe("bw");
    expect(inferColorModeFromRoll("Rodinal 1+50", null)).toBe("bw");
    expect(inferColorModeFromRoll("", "Ilford HP5+")).toBe("bw");
    expect(inferColorModeFromRoll(null, "Kodak Tri-X 400")).toBe("bw");
  });

  it("detects slide/positive from E-6 or slide film stock", () => {
    expect(inferColorModeFromRoll("E-6", "")).toBe("slide");
    expect(inferColorModeFromRoll("", "Fujifilm Velvia 50")).toBe("slide");
    expect(inferColorModeFromRoll(null, "Provia 100F")).toBe("slide");
  });

  it("returns null for C-41 color negatives so user's default color motor applies", () => {
    expect(inferColorModeFromRoll("C-41", "Kodak Portra 400")).toBeNull();
    expect(inferColorModeFromRoll("", "")).toBeNull();
  });
});

describe("mergeLookOntoNegative", () => {
  it("applies tone/color look while preserving filmBase, crop, geometry and healSpots", () => {
    const existing = sanitizeNegativeSettings({
      filmBase: [180, 120, 95],
      exposure: -0.5,
      gamma: 1.0,
      autoBalance: 20,
      rgbMidtones: [0, 0, 0],
      quarterTurns: 1,
      mirrorX: true,
      mirrorY: false,
      straighten: 1.5,
      crop: { x: 0.1, y: 0.1, w: 0.8, h: 0.8 },
      healSpots: [{ x: 0.3, y: 0.4, r: 0.02 }],
    });
    const merged = mergeLookOntoNegative(existing, {
      colorMode: "rawlinear",
      exposure: 0.4,
      gamma: 1.15,
      autoBalance: 50,
      rgbMidtones: [0.05, 0.01, -0.04],
      densityStrength: 80,
      densityHighlights: 90,
      densityColor: 15,
      rawRoiCheck: true,
      rawToneCheck: true,
      rawToneStrength: 60,
      rawChannelBalance: 40,
      useMotifBox: true,
      excludeTopBox: false,
      rollCheck: true,
    });
    expect(merged.filmBase).toEqual([180, 120, 95]);
    expect(merged.quarterTurns).toBe(1);
    expect(merged.mirrorX).toBe(true);
    expect(merged.straighten).toBe(1.5);
    expect(merged.crop).toEqual({ x: 0.1, y: 0.1, w: 0.8, h: 0.8 });
    expect(merged.healSpots).toEqual([{ x: 0.3, y: 0.4, r: 0.02 }]);
    expect(merged.colorMode).toBe("rawlinear");
    expect(merged.exposure).toBe(0.4);
    expect(merged.gamma).toBe(1.15);
    expect(merged.rgbMidtones).toEqual([0.05, 0.01, -0.04]);
  });
});
