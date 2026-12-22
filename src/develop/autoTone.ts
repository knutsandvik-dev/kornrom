// Smart, ikke-destruktiv Auto-eksponering og hvitt/svart punkt beregnet fra lineær RGBA16F.
// Bruker et raskt delutvalg (~16 000 piksler) i Float32Array for rask respons og trygg klemming.

export function decodeF16(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exp = (bits >>> 10) & 0x1f;
  const frac = bits & 0x03ff;
  if (exp === 0) return sign * 2 ** -14 * (frac / 1024);
  if (exp === 31) return frac === 0 ? sign * Infinity : 0;
  return sign * 2 ** (exp - 15) * (1 + frac / 1024);
}

export interface AutoToneResult {
  exposure: number;
  whites: number;
  blacks: number;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function computeAutoTone(
  img: { width: number; height: number; data: Uint16Array; sourceIsRaw: boolean },
): AutoToneResult | null {
  const n = img.width * img.height;
  if (n === 0 || img.data.length < n * 4) return null;
  const step = Math.max(1, Math.floor(Math.sqrt(n / 16000)));
  const maxSamples = Math.ceil(img.height / step) * Math.ceil(img.width / step);
  const rawLums = new Float32Array(maxSamples);
  let count = 0;
  for (let y = 0; y < img.height; y += step) {
    for (let x = 0; x < img.width; x += step) {
      const i = (y * img.width + x) * 4;
      const r = decodeF16(img.data[i]!);
      const g = decodeF16(img.data[i + 1]!);
      const b = decodeF16(img.data[i + 2]!);
      if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) continue;
      rawLums[count++] = Math.max(0, 0.2126 * r + 0.7152 * g + 0.0722 * b);
    }
  }
  if (count < 32) return null;
  const lums = rawLums.subarray(0, count);
  lums.sort();
  const at = (p: number): number => lums[Math.min(count - 1, Math.max(0, Math.floor(count * p)))]!;

  const p01 = at(0.01);
  const p50 = at(0.5);
  const p99 = at(0.99);

  // Mål-median i lineært lys: ~0.18 (nøytral grå) for RAW, ~0.22 for ferdig tonet raster.
  const targetMid = img.sourceIsRaw ? 0.18 : 0.22;
  const rawEv = p50 > 1e-4 ? Math.log2(targetMid / p50) : 0;
  // Myk demping (75 % av full korrigering) så stemning og nattbilder bevares naturlig.
  const exposure = Math.round(clamp(rawEv * 0.75, -2.0, 2.0) * 100) / 100;
  const gain = Math.pow(2, exposure);

  // Beregn forventet hvitt/svart etter eksponeringsjusteringen.
  const whiteAfter = p99 * gain;
  const blackAfter = p01 * gain;

  // Høylys mot ~0.92 (RAW) / ~0.95 (raster), skygger mot ~0.015.
  const targetWhite = img.sourceIsRaw ? 0.92 : 0.95;
  const whites = Math.round(clamp((targetWhite - whiteAfter) * 65, -50, 50));
  const blacks = Math.round(clamp((0.015 - blackAfter) * 280, -45, 45));

  return { exposure, whites, blacks };
}
