/** NEGATIVLAB6-NATURAL: optional gentle color and highlight treatment on positive sRGB pixels.
 * Never mutates input. Experimental, not a calibrated film profile. */
export function naturalPositive(image: ImageData): ImageData {
  const input = image.data;
  const out = new Uint8ClampedArray(input);
  for (let k = 0; k < out.length; k += 4) {
    if (input[k + 3] === 0) continue;
    const r = input[k] / 255;
    const g = input[k + 1] / 255;
    const b = input[k + 2] / 255;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    // Softly reduce saturation, with stronger reduction for green/cyan-dominant colors.
    const greenBias = Math.max(0, g - (r + b) / 2);
    const chroma = Math.min(0.30, 0.12 + 0.35 * greenBias);
    // Gently compress the upper quarter of the luminance range.
    const excess = Math.max(0, lum - 0.72);
    const shoulder = 0.20 * excess * excess / 0.28;
    for (let c = 0; c < 3; c++) {
      const original = c === 0 ? r : c === 1 ? g : b;
      const value = original * (1 - chroma) + lum * chroma - shoulder;
      out[k + c] = Math.round(255 * Math.max(0, Math.min(1, value)));
    }
  }
  return new ImageData(out, image.width, image.height);
}