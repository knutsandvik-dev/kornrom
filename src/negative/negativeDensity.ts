/** NEGATIVLAB6B-DENSITY
 * Experimental density-based conversion of already decoded 8-bit sRGB.
 * Not calibrated to UltraMax, and not a replacement for a linear 16-bit RAW pipeline.
 * The measured unexposed film base is used as the per-channel reference.
 */
export function convertDensityNegative(source: ImageData, base: [number, number, number], ev: number, gamma: number, highlightProtection = 1): ImageData { // NEGATIVLAB6C-CONTROLS
  const out = new Uint8ClampedArray(source.data);
  const safeGamma = Math.max(0.4, Math.min(2.5, Number.isFinite(gamma) ? gamma : 1));
  const gain = Math.pow(2, Math.max(-3, Math.min(3, Number.isFinite(ev) ? ev : 0)));
  for (let k = 0; k < out.length; k += 4) {
    for (let c = 0; c < 3; c++) {
      const filmBase = Math.max(1, Math.min(255, Number.isFinite(base[c]) ? base[c] : 255));
      const transmission = Math.max(1 / 256, (source.data[k + c] + 1) / (filmBase + 1));
      const density = Math.max(0, -Math.log(transmission));
      // Optical density increases as negative transmission decreases.
      const positive = 1 - Math.exp(-2.0 * density);
      const adjusted = Math.pow(Math.min(1, positive * gain), 1 / safeGamma);
      // Gentle shoulder, retaining headroom in bright areas.
      // At 50% this is the original 6B shoulder. At 0% no shoulder.
const protection = Math.max(0, Math.min(1, Number.isFinite(highlightProtection) ? highlightProtection : 0.5));
const soft = adjusted <= 0.82 ? adjusted : 0.82 + 0.18 * (1 - Math.exp(-(adjusted - 0.82) / 0.18));
const shoulder = adjusted * (1 - protection) + soft * protection;
      out[k + c] = Math.round(255 * Math.min(1, Math.max(0, shoulder)));
    }
  }
  return new ImageData(out, source.width, source.height);
}