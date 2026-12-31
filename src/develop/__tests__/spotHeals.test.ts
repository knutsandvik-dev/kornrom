import { describe, expect, it } from "vitest";
import {
  MAX_SPOT_HEALS,
  cloneSpotHeals,
  distanceToSpotHeal,
  sanitizeSpotHeals,
  spotHealMode,
  spotHealsEqual,
} from "../spotHeals";

describe("spotHeals", () => {
  it("clamps coordinates/radius and filters invalid entries", () => {
    const out = sanitizeSpotHeals([
      { x: -0.5, y: 1.5, r: 0.0001 },
      { x: 0.25, y: 0.75, r: 0.2, mode: "clone", sx: 1.2, sy: -0.1, feather: 2, opacity: 0.01 },
      { x: Number.NaN, y: 0.5, r: 0.02 },
      null,
      "bad",
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ x: 0, y: 1, r: 0.002 });
    expect(out[1]).toEqual({ x: 0.25, y: 0.75, r: 0.08, mode: "clone", sx: 1, sy: 0, feather: 1, opacity: 0.05 });
  });

  it("caps stored spot heals at MAX_SPOT_HEALS", () => {
    const many = Array.from({ length: MAX_SPOT_HEALS + 10 }, (_, i) => ({ x: i / 100, y: 0.5, r: 0.01 }));
    expect(sanitizeSpotHeals(many)).toHaveLength(MAX_SPOT_HEALS);
  });

  it("clones deeply and compares accurately including mode, source, feather, opacity and strokes", () => {
    const a = [
      { x: 0.1, y: 0.2, r: 0.015 },
      { x: 0.2, y: 0.3, x2: 0.5, y2: 0.4, r: 0.01, mode: "patch" as const, sx: 0.6, sy: 0.2, feather: 0.8, opacity: 0.75 },
    ];
    const b = cloneSpotHeals(a);
    expect(spotHealsEqual(a, b)).toBe(true);
    b[1]!.x2 = 0.8;
    expect(spotHealsEqual(a, b)).toBe(false);
    expect(a[1]!.x2).toBe(0.5);
    b[1]!.x2 = 0.5;
    b[1]!.mode = "clone";
    expect(spotHealsEqual(a, b)).toBe(false);
  });

  it("computes accurate distance to point and line strokes for eraser hit-testing", () => {
    const stroke = { x: 0.2, y: 0.5, x2: 0.6, y2: 0.5, r: 0.02 };
    expect(distanceToSpotHeal(stroke, 0.4, 0.5)).toBeCloseTo(0, 5);
    expect(distanceToSpotHeal(stroke, 0.4, 0.53)).toBeCloseTo(0.03, 5);
    expect(distanceToSpotHeal(stroke, 0.1, 0.5)).toBeCloseTo(0.1, 5);
  });

  it("preserves redeye mode in sanitize, clone and equality checks", () => {
    const out = sanitizeSpotHeals([{ x: 0.42, y: 0.31, r: 0.012, mode: "redeye" }]);
    expect(out).toEqual([{ x: 0.42, y: 0.31, r: 0.012, mode: "redeye" }]);
    expect(spotHealMode(out[0]!)).toBe("redeye");
    const cloned = cloneSpotHeals(out);
    expect(spotHealsEqual(out, cloned)).toBe(true);
    cloned[0]!.mode = "heal";
    expect(spotHealsEqual(out, cloned)).toBe(false);
  });
});
