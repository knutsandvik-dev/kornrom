import { describe, expect, it } from "vitest";
import { inferColorModeFromRoll } from "../../negative/negativeRollMode";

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
