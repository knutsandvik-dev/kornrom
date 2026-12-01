/** v4: Independent RGB midtone controls; 0 is identity. */
export type RGBShift = [number, number, number];
export function adjustRgbMidtones(image: ImageData, shifts: RGBShift): ImageData {
  const out = new Uint8ClampedArray(image.data);
  const gamma = shifts.map(v => Math.pow(2, -Math.max(-1, Math.min(1, Number.isFinite(v) ? v : 0))));
  for (let i = 0; i < out.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const x = image.data[i + c] / 255;
      out[i + c] = Math.round(255 * Math.pow(x, gamma[c]));
    }
  }
  return new ImageData(out, image.width, image.height);
}
