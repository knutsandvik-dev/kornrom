import { describe, expect, it } from "vitest";
import {
  parseApertureF,
  parseFocalMm,
  parseIso,
  suggestLensFromExif,
  suggestNoiseFromIso,
} from "../autoLensNoise";

describe("autoLensNoise", () => {
  it("parses focal length, aperture, and ISO strings", () => {
    expect(parseFocalMm("24 mm")).toBe(24);
    expect(parseFocalMm("35,5mm")).toBeCloseTo(35.5, 2);
    expect(parseApertureF("f/1.8")).toBeCloseTo(1.8, 2);
    expect(parseApertureF("F2.8")).toBeCloseTo(2.8, 2);
    expect(parseIso("ISO 3200")).toBe(3200);
    expect(parseIso("6400")).toBe(6400);
    expect(parseIso(null)).toBeNull();
  });

  it("suggests stronger distortion and vignette fixes for wide fast lenses", () => {
    const wideFast = suggestLensFromExif({ focalLength: "16 mm", aperture: "f/1.4" });
    const normal = suggestLensFromExif({ focalLength: "50 mm", aperture: "f/5.6" });
    const tele = suggestLensFromExif({ focalLength: "135 mm", aperture: "f/4" });

    expect(wideFast.lensDistortion).toBeGreaterThan(normal.lensDistortion);
    expect(wideFast.lensVignette).toBeGreaterThan(normal.lensVignette);
    expect(wideFast.lensDefringe).toBeGreaterThan(normal.lensDefringe);
    expect(wideFast.lensAutoCrop).toBe(1);
    expect(tele.lensDistortion).toBeLessThan(0);
  });

  it("scales luminance and color noise reduction monotonically with ISO", () => {
    const base = suggestNoiseFromIso("100");
    const mid = suggestNoiseFromIso("1600");
    const high = suggestNoiseFromIso("12800");
    const fallback = suggestNoiseFromIso(undefined);

    expect(base.noiseLuma).toBe(0);
    expect(mid.noiseLuma).toBeGreaterThan(base.noiseLuma);
    expect(high.noiseLuma).toBeGreaterThan(mid.noiseLuma);
    expect(high.noiseColor).toBeGreaterThan(mid.noiseColor);
    expect(fallback.iso).toBeNull();
    expect(fallback.noiseLuma).toBeGreaterThan(0);
  });

  it("applies camera-specific noise profiles by sensor size", async () => {
    const { detectNoiseProfile, suggestNoiseFromCameraAndIso } = await import("../autoLensNoise");
    expect(detectNoiseProfile("FUJIFILM X-T5").id).toBe("fujifilm_apsc");
    expect(detectNoiseProfile("SONY ILCE-7M4").id).toBe("sony_ff");
    expect(detectNoiseProfile("OM Digital OM-1").id).toBe("mft");
    expect(detectNoiseProfile("Apple iPhone 15 Pro").id).toBe("smartphone");

    const gfx = suggestNoiseFromCameraAndIso("FUJIFILM GFX100 II", "6400");
    const ff = suggestNoiseFromCameraAndIso("SONY ILCE-7M4", "6400");
    const mft = suggestNoiseFromCameraAndIso("Olympus E-M1 Mark III", "6400");
    const phone = suggestNoiseFromCameraAndIso("Apple iPhone 15 Pro", "6400");

    expect(phone.noiseLuma).toBeGreaterThan(mft.noiseLuma);
    expect(mft.noiseLuma).toBeGreaterThan(ff.noiseLuma);
    expect(ff.noiseLuma).toBeGreaterThan(gfx.noiseLuma);
    expect(gfx.noiseDetail).toBeGreaterThan(phone.noiseDetail);
  });
});
