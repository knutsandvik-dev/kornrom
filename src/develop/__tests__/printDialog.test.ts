import { describe, expect, it } from "vitest";
import {
  PAPER_PRESETS,
  computeSheetPreviewLayout,
  resolveSheetMm,
  sanitizePrintPrefs,
} from "../printDialog";

describe("printDialog helpers & Canon SELPHY CP1500 presets", () => {
  it("includes Canon SELPHY CP1500 Postcard 100x148 mm as borderless default", () => {
    const postcard = PAPER_PRESETS.find((p) => p.id === "selphy_postcard");
    expect(postcard).toBeDefined();
    expect(postcard?.wMm).toBe(100);
    expect(postcard?.hMm).toBe(148);
    expect(postcard?.selphyDefault).toBe(true);
  });

  it("auto-orients sheet dimensions to match landscape vs portrait photo", () => {
    expect(resolveSheetMm(100, 148, "auto", 6000, 4000)).toEqual({ wMm: 148, hMm: 100 });
    expect(resolveSheetMm(100, 148, "auto", 4000, 6000)).toEqual({ wMm: 100, hMm: 148 });
    expect(resolveSheetMm(100, 148, "portrait", 6000, 4000)).toEqual({ wMm: 100, hMm: 148 });
    expect(resolveSheetMm(100, 148, "landscape", 4000, 6000)).toEqual({ wMm: 148, hMm: 100 });
  });

  it("computes full-bleed cover geometry with overscan in borderless mode", () => {
    const layout = computeSheetPreviewLayout(360, 243, 148, 100, 6000, 4000, true, "cover", 5, 2.0);
    expect(layout.boxX).toBe(0);
    expect(layout.boxY).toBe(0);
    expect(layout.boxW).toBe(360);
    expect(layout.boxH).toBe(243);
    expect(layout.drawW).toBeGreaterThanOrEqual(360 * 1.019);
    expect(layout.drawH).toBeGreaterThanOrEqual(243 * 1.019);
    expect(layout.drawX).toBeLessThan(0);
    expect(layout.drawY).toBeLessThan(0);
  });

  it("sanitizes stored print preferences within safe bounds", () => {
    const prefs = sanitizePrintPrefs({
      presetId: "selphy_l",
      paperWMm: 9999,
      paperHMm: 5,
      bleedPct: 25,
      copies: 0,
      dpi: 9999,
      borderless: true,
    });
    expect(prefs.presetId).toBe("selphy_l");
    expect(prefs.paperWMm).toBe(600);
    expect(prefs.paperHMm).toBe(20);
    expect(prefs.bleedPct).toBe(4);
    expect(prefs.copies).toBe(1);
    expect(prefs.dpi).toBe(600);
    expect(prefs.borderless).toBe(true);
  });
});
