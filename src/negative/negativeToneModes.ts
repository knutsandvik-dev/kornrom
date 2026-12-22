// Ren luminans S/H-negativinvertering og E-6 Dias / Positiv-behandling for Negativlab.
import type { LinearRgb } from './negativeLinear';

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Positive slide film (E-6: Velvia, Provia, Kodachrome, Ektachrome) – NO inversion or mask removal. */
export function convertSlidePositive(
  src: ImageData,
  linear: LinearRgb | null,
  ev: number,
  gamma: number,
): ImageData {
  const n = src.width * src.height;
  const gain = Math.pow(2, clamp(ev, -3, 3));
  const invGamma = 1 / clamp(gamma, 0.4, 2.5);
  const out = new Uint8ClampedArray(n * 4);
  if (linear && linear.width === src.width && linear.height === src.height) {
    const d = linear.data;
    for (let i = 0; i < n; i++) {
      const k = i * 3;
      const o = i * 4;
      for (let c = 0; c < 3; c++) {
        const v = Math.max(0, d[k + c]! * gain);
        const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
        out[o + c] = Math.round(clamp(Math.pow(clamp(s, 0, 1), invGamma), 0, 1) * 255);
      }
      out[o + 3] = 255;
    }
    return new ImageData(out, src.width, src.height);
  }
  const px = src.data;
  for (let i = 0; i < px.length; i += 4) {
    for (let c = 0; c < 3; c++) {
      const lin = Math.pow(px[i + c]! / 255, 2.2) * gain;
      const s = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
      out[i + c] = Math.round(clamp(Math.pow(clamp(s, 0, 1), invGamma), 0, 1) * 255);
    }
    out[i + 3] = 255;
  }
  return new ImageData(out, src.width, src.height);
}

/** Pure luminance B&W negative inversion (zero color cast, soft highlight shoulder, preserves natural grain). */
export function convertBwNegative(
  src: ImageData,
  linear: LinearRgb | null,
  ev: number,
  gamma: number,
): ImageData {
  const n = src.width * src.height;
  const gain = Math.pow(2, clamp(ev, -3, 3));
  const invGamma = 1 / clamp(gamma, 0.4, 2.5);
  const out = new Uint8ClampedArray(n * 4);
  if (linear && linear.width === src.width && linear.height === src.height) {
    const D_MAX = 4;
    const BINS = 4096;
    const NEG_INV_LN10 = -Math.LOG10E;
    const d = linear.data;
    const hist = new Uint32Array(BINS);
    const step = Math.max(1, Math.floor(Math.sqrt(n / 200000)));
    let count = 0;
    for (let y = 0; y < src.height; y += step) {
      for (let x = 0; x < src.width; x += step) {
        const k = (y * src.width + x) * 3;
        const lum = 0.2126 * d[k]! + 0.7152 * d[k + 1]! + 0.0722 * d[k + 2]!;
        const dens = lum <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(lum) * NEG_INV_LN10));
        hist[Math.min(BINS - 1, (dens / D_MAX * (BINS - 1) + 0.5) | 0)]++;
        count++;
      }
    }
    const pct = (p: number): number => {
      const target = Math.max(1, Math.ceil(count * p));
      let sum = 0;
      for (let i = 0; i < BINS; i++) {
        sum += hist[i]!;
        if (sum >= target) return (i / (BINS - 1)) * D_MAX;
      }
      return D_MAX;
    };
    const lo = pct(0.01);
    const hi = Math.max(lo + 0.05, pct(0.99));
    const invRange = 1 / (hi - lo);
    const lut = new Uint8Array(BINS);
    for (let i = 0; i < BINS; i++) {
      const dens = (i / (BINS - 1)) * D_MAX;
      let x = Math.max(0, (dens - lo) * invRange * gain);
      if (x > 0.82) x = 0.82 + 0.18 * (1 - Math.exp(-(x - 0.82) / 0.18));
      lut[i] = Math.round(255 * Math.pow(Math.min(1, x), invGamma));
    }
    const scale = (BINS - 1) / D_MAX;
    for (let i = 0; i < n; i++) {
      const s = i * 3, o = i * 4;
      const lum = 0.2126 * d[s]! + 0.7152 * d[s + 1]! + 0.0722 * d[s + 2]!;
      const dens = lum <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(lum) * NEG_INV_LN10));
      const v = lut[(dens * scale + 0.5) | 0]!;
      out[o] = v; out[o + 1] = v; out[o + 2] = v; out[o + 3] = 255;
    }
    return new ImageData(out, src.width, src.height);
  }
  const sd = src.data;
  const hist = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    if (sd[k + 3]! < 128) continue;
    const inv = 255 - Math.round(0.2126 * sd[k]! + 0.7152 * sd[k + 1]! + 0.0722 * sd[k + 2]!);
    hist[inv]++; total++;
  }
  const pct = (p: number): number => {
    if (!total) return p * 255;
    const target = Math.max(1, Math.ceil(total * p));
    let sum = 0;
    for (let i = 0; i < 256; i++) { sum += hist[i]!; if (sum >= target) return i; }
    return 255;
  };
  const lo = pct(0.01) / 255;
  const hi = Math.max(lo + 0.05, pct(0.99) / 255);
  const invRange = 1 / (hi - lo);
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v++) {
    let x = Math.max(0, (v / 255 - lo) * invRange * gain);
    if (x > 0.82) x = 0.82 + 0.18 * (1 - Math.exp(-(x - 0.82) / 0.18));
    lut[v] = Math.round(255 * Math.pow(Math.min(1, x), invGamma));
  }
  for (let k = 0; k < sd.length; k += 4) {
    const inv = 255 - Math.round(0.2126 * sd[k]! + 0.7152 * sd[k + 1]! + 0.0722 * sd[k + 2]!);
    const v = lut[inv]!;
    out[k] = v; out[k + 1] = v; out[k + 2] = v; out[k + 3] = sd[k + 3]!;
  }
  return new ImageData(out, src.width, src.height);
}
