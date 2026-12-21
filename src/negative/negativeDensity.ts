/** NEGATIVLAB6B-DENSITY
 * Experimental density-based conversion of already decoded 8-bit sRGB.
 * Not calibrated to UltraMax, and not a replacement for a linear 16-bit RAW pipeline.
 * The measured unexposed film base is used as the per-channel reference.
 */
export function convertDensityNegative(source: ImageData, base: [number, number, number], ev: number, gamma: number, highlightProtection = 1): ImageData { // NEGATIVLAB6C-CONTROLS
  const safeGamma = Math.max(0.4, Math.min(2.5, Number.isFinite(gamma) ? gamma : 1));
  const invGamma = 1 / safeGamma;
  const gain = Math.pow(2, Math.max(-3, Math.min(3, Number.isFinite(ev) ? ev : 0)));
  const protection = Math.max(0, Math.min(1, Number.isFinite(highlightProtection) ? highlightProtection : 0.5));
  const luts = [0, 1, 2].map(c => {
    const filmBase = Math.max(1, Math.min(255, Number.isFinite(base[c]) ? base[c] : 255));
    const invBase = 1 / (filmBase + 1);
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const transmission = Math.max(1 / 256, (v + 1) * invBase);
      const density = Math.max(0, -Math.log(transmission));
      const positive = 1 - Math.exp(-2.0 * density);
      const adjusted = Math.pow(Math.min(1, positive * gain), invGamma);
      const soft = adjusted <= 0.82 ? adjusted : 0.82 + 0.18 * (1 - Math.exp(-(adjusted - 0.82) / 0.18));
      const shoulder = adjusted * (1 - protection) + soft * protection;
      lut[v] = Math.round(255 * Math.min(1, Math.max(0, shoulder)));
    }
    return lut;
  });
  const src = source.data;
  const out = new Uint8ClampedArray(src.length);
  const lutR = luts[0], lutG = luts[1], lutB = luts[2];
  for (let k = 0; k < src.length; k += 4) {
    out[k] = lutR[src[k]];
    out[k + 1] = lutG[src[k + 1]];
    out[k + 2] = lutB[src[k + 2]];
    out[k + 3] = src[k + 3];
  }
  return new ImageData(out, source.width, source.height);
}