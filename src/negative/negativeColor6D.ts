/** NEGATIVLAB6D-COLOR: conservative selective green/cyan tuning on positive pixels.
 * Experimental, not a calibrated film profile. 0% is exact identity.
 * Preserve alpha and avoid altering neutral grays.
 */
export function tuneDensityColor(image: ImageData, amount: number): ImageData {
  const strength = Math.max(0, Math.min(1, Number.isFinite(amount) ? amount : 0));
  if (strength === 0) return image;
  const src = image.data;
  const out = new Uint8ClampedArray(src);
  for (let i = 0; i < src.length; i += 4) {
    if (src[i + 3] === 0) continue;
    const r = src[i] / 255, g = src[i + 1] / 255, b = src[i + 2] / 255;
    const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
    const chroma = hi - lo;
    if (chroma < 0.045) continue;
    // Target green/cyan dominance, with smooth falloff toward neutral colors.
    const green = Math.max(0, g - r) * Math.max(0, g - b);
    const cyan = Math.max(0, Math.min(g, b) - r) * (1 - Math.abs(g - b));
    const mask = Math.min(1, 5 * green + 1.7 * cyan) * Math.min(1, chroma * 3);
    if (mask <= 0) continue;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    const mix = 0.35 * strength * mask;
    out[i] = Math.round(255 * Math.max(0, Math.min(1, r * (1 - mix) + lum * mix)));
    out[i + 1] = Math.round(255 * Math.max(0, Math.min(1, g * (1 - mix) + lum * mix)));
    out[i + 2] = Math.round(255 * Math.max(0, Math.min(1, b * (1 - mix) + lum * mix)));
  }
  return new ImageData(out, image.width, image.height);
}