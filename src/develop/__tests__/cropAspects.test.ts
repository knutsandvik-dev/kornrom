import { describe, expect, it } from "vitest";
import { CROP_ASPECTS, fitAspectInRect } from "../cropAspects";

describe("cropAspects", () => {
  it("includes XPan, 4x5, and 8x10 with exact ratios", () => {
    const xpan = CROP_ASPECTS.find((a) => a.id === "65:24");
    const fourFive = CROP_ASPECTS.find((a) => a.id === "4:5");
    const eightTen = CROP_ASPECTS.find((a) => a.id === "8x10");

    expect(xpan?.ratio).toBeCloseTo(65 / 24, 5);
    expect(fourFive?.ratio).toBeCloseTo(5 / 4, 5);
    expect(eightTen?.ratio).toBeCloseTo(5 / 4, 5);
    expect(xpan?.label).toContain("XPan");
    expect(fourFive?.label).toContain("4×5");
    expect(eightTen?.label).toContain("8×10");
  });

  it("fits XPan centered inside a 3:2 landscape frame", () => {
    const rect = fitAspectInRect({ x: 0, y: 0, w: 1, h: 1 }, 3000, 2000, 65 / 24);
    expect(rect.x).toBeCloseTo(0, 6);
    expect(rect.w).toBeCloseTo(1, 6);
    expect(rect.h).toBeLessThan(1);
    expect(rect.y).toBeCloseTo((1 - rect.h) / 2, 6);
    expect((rect.w * 3000) / (rect.h * 2000)).toBeCloseTo(65 / 24, 4);
  });

  it("fits portrait 4:5 inside a sub-rect without escaping bounds", () => {
    const bounds = { x: 0.1, y: 0.1, w: 0.8, h: 0.8 };
    const rect = fitAspectInRect(bounds, 2000, 3000, 4 / 5);
    expect(rect.x).toBeGreaterThanOrEqual(bounds.x - 1e-6);
    expect(rect.y).toBeGreaterThanOrEqual(bounds.y - 1e-6);
    expect(rect.x + rect.w).toBeLessThanOrEqual(bounds.x + bounds.w + 1e-6);
    expect(rect.y + rect.h).toBeLessThanOrEqual(bounds.y + bounds.h + 1e-6);
    expect((rect.w * 2000) / (rect.h * 3000)).toBeCloseTo(4 / 5, 4);
  });
});
