import { describe, expect, it } from "vitest";
import { computeAutoTone, decodeF16 } from "../autoTone";

// Encode simple positive float to IEEE 754 binary16 for synthetic test frames.
function encodeF16(v: number): number {
  if (v <= 0) return 0;
  let exp = Math.floor(Math.log2(v));
  let mant = v / 2 ** exp - 1;
  if (exp < -14) return Math.round(v / 2 ** -24);
  if (exp > 15) return 0x7bff;
  return ((exp + 15) << 10) | Math.round(mant * 1024);
}

function makeFrame(r: number, g: number, b: number, w = 32, h = 32, sourceIsRaw = true) {
  const data = new Uint16Array(w * h * 4);
  const hr = encodeF16(r), hg = encodeF16(g), hb = encodeF16(b), ha = encodeF16(1);
  for (let i = 0; i < data.length; i += 4) {
    data[i] = hr; data[i + 1] = hg; data[i + 2] = hb; data[i + 3] = ha;
  }
  return { width: w, height: h, data, sourceIsRaw };
}

describe("autoTone", () => {
  it("decodes standard binary16 values", () => {
    expect(decodeF16(0)).toBe(0);
    expect(decodeF16(encodeF16(0.18))).toBeCloseTo(0.18, 3);
    expect(decodeF16(encodeF16(1.0))).toBeCloseTo(1.0, 3);
  });

  it("raises exposure for underexposed frame and lowers for bright frame", () => {
    const dark = computeAutoTone(makeFrame(0.04, 0.04, 0.04));
    const bright = computeAutoTone(makeFrame(0.75, 0.75, 0.75));
    expect(dark).not.toBeNull();
    expect(bright).not.toBeNull();
    expect(dark!.exposure).toBeGreaterThan(0.5);
    expect(bright!.exposure).toBeLessThan(-0.5);
  });

  it("clamps exposure within [-2, 2] EV and returns null on empty image", () => {
    const extreme = computeAutoTone(makeFrame(0.001, 0.001, 0.001));
    expect(extreme!.exposure).toBeLessThanOrEqual(2);
    expect(computeAutoTone({ width: 0, height: 0, data: new Uint16Array(0), sourceIsRaw: true })).toBeNull();
  });
});
