/** v4: Independent RGB midtone controls; 0 is identity. */
export type RGBShift = [number, number, number];
export function adjustRgbMidtones(image: ImageData, shifts: RGBShift): ImageData {
  const safeShifts = shifts.map(v => Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0)));
  if (safeShifts[0] === 0 && safeShifts[1] === 0 && safeShifts[2] === 0) return image;
  const gamma = safeShifts.map(v => Math.pow(2, -v));
  const luts = [0, 1, 2].map(c => {
    const lut = new Uint8Array(256);
    const g = gamma[c];
    for (let v = 0; v < 256; v++) lut[v] = Math.round(255 * Math.pow(v / 255, g));
    return lut;
  });
  const src = image.data;
  const out = new Uint8ClampedArray(src.length);
  const lutR = luts[0], lutG = luts[1], lutB = luts[2];
  for (let i = 0; i < src.length; i += 4) {
    out[i] = lutR[src[i]];
    out[i + 1] = lutG[src[i + 1]];
    out[i + 2] = lutB[src[i + 2]];
    out[i + 3] = src[i + 3];
  }
  return new ImageData(out, image.width, image.height);
}
