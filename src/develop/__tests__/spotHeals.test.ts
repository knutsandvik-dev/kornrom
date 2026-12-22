import { describe, expect, it } from "vitest";
import { MAX_SPOT_HEALS, cloneSpotHeals, sanitizeSpotHeals, spotHealsEqual } from "../spotHeals";

describe("spotHeals", () => {
  it("clamps coordinates/radius and filters invalid entries", () => {
    const out = sanitizeSpotHeals([
      { x: -0.5, y: 1.5, r: 0.0001 },
      { x: 0.25, y: 0.75, r: 0.2 },
      { x: Number.NaN, y: 0.5, r: 0.02 },
      null,
      "bad",
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual({ x: 0, y: 1, r: 0.002 });
    expect(out[1]).toEqual({ x: 0.25, y: 0.75, r: 0.08 });
  });

  it("caps stored spot heals at MAX_SPOT_HEALS", () => {
    const many = Array.from({ length: MAX_SPOT_HEALS + 10 }, (_, i) => ({ x: i / 100, y: 0.5, r: 0.01 }));
    expect(sanitizeSpotHeals(many)).toHaveLength(MAX_SPOT_HEALS);
  });

  it("clones deeply and compares accurately including line strokes", () => {
    const a = [{ x: 0.1, y: 0.2, r: 0.015 }, { x: 0.2, y: 0.3, x2: 0.5, y2: 0.4, r: 0.01 }];
    const b = cloneSpotHeals(a);
    expect(spotHealsEqual(a, b)).toBe(true);
    b[1]!.x2 = 0.8;
    expect(spotHealsEqual(a, b)).toBe(false);
    expect(a[1]!.x2).toBe(0.5);
  });
});
