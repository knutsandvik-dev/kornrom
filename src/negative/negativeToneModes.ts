// Ren luminans S/H-negativinvertering (med ROI + filmbase-kompensasjon) og E-6 Dias / Positiv-behandling for Negativlab.
import type { LinearAnalysisRegion, LinearRgb } from './negativeLinear';

const makeImageData = (data: Uint8ClampedArray, width: number, height: number): ImageData =>
  typeof ImageData !== 'undefined'
    ? new ImageData(new Uint8ClampedArray(data), width, height)
    : ({ data, width, height, colorSpace: 'srgb' } as unknown as ImageData);

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export interface SlidePositiveOptions {
  region?: LinearAnalysisRegion;
  /** 0..1 conservative auto black/white & fade restoration strength (default 0.35 when omitted). */
  autoBalance?: number;
}

export interface BwNegativeOptions {
  region?: LinearAnalysisRegion;
  filmBaseLinear?: readonly [number, number, number] | null;
  filmBaseSrgb?: readonly [number, number, number] | null;
}

function makeRegionChecker(
  width: number,
  height: number,
  region?: LinearAnalysisRegion,
): ((x: number, y: number) => boolean) | null {
  const mat = region?.matrix;
  const rect = region?.rect;
  if (!region || !mat || !rect) return null;
  const hw = width * 0.5;
  const hh = height * 0.5;
  return (x: number, y: number): boolean => {
    const dx = x - hw;
    const dy = y - hh;
    const u = (mat.a * dx + mat.c * dy + mat.e) / region.outputWidth;
    const v = (mat.b * dx + mat.d * dy + mat.f) / region.outputHeight;
    return u >= rect.x && u < rect.x + rect.w && v >= rect.y && v < rect.y + rect.h;
  };
}

function srgbByteToLin(v: number): number {
  const c = clamp(v / 255, 0, 1);
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/** Positive slide film (E-6: Velvia, Provia, Kodachrome, Ektachrome) – NO inversion or mask removal. */
export function convertSlidePositive(
  src: ImageData,
  linear: LinearRgb | null,
  ev: number,
  gamma: number,
  opts: SlidePositiveOptions = {},
): ImageData {
  const n = src.width * src.height;
  const gain = Math.pow(2, clamp(ev, -3, 3));
  const invGamma = 1 / clamp(gamma, 0.4, 2.5);
  const bal = clamp(opts.autoBalance ?? 0, 0, 1);
  const out = new Uint8ClampedArray(n * 4);
  const hasLin = Boolean(linear && linear.width === src.width && linear.height === src.height);
  const linData = hasLin ? linear!.data : null;
  const px = src.data;
  const inRegion = makeRegionChecker(src.width, src.height, opts.region);

  // Sample inside active slide area to optionally stabilize raised scanner black floor, dim D-min, or dye fade.
  let blkR = 0, blkG = 0, blkB = 0;
  let mulR = 1, mulG = 1, mulB = 1;
  if (bal > 1e-4) {
    const ch: [number[], number[], number[]] = [[], [], []];
    const step = Math.max(1, Math.floor(Math.sqrt(n / 18000)));
    const collect = (useRoi: boolean): void => {
      for (let y = 0; y < src.height; y += step) {
        for (let x = 0; x < src.width; x += step) {
          if (useRoi && inRegion && !inRegion(x, y)) continue;
          if (linData) {
            const k = (y * src.width + x) * 3;
            ch[0].push(Math.max(0, linData[k]!));
            ch[1].push(Math.max(0, linData[k + 1]!));
            ch[2].push(Math.max(0, linData[k + 2]!));
          } else {
            const k = (y * src.width + x) * 4;
            if (px[k + 3]! < 128) continue;
            ch[0].push(srgbByteToLin(px[k]!));
            ch[1].push(srgbByteToLin(px[k + 1]!));
            ch[2].push(srgbByteToLin(px[k + 2]!));
          }
        }
      }
    };
    collect(true);
    if (ch[0].length < 24) {
      ch[0].length = ch[1].length = ch[2].length = 0;
      collect(false);
    }
    if (ch[0].length >= 24) {
      ch[0].sort((a, b) => a - b);
      ch[1].sort((a, b) => a - b);
      ch[2].sort((a, b) => a - b);
      const q = (arr: number[], f: number): number => arr[Math.min(arr.length - 1, Math.max(0, Math.floor((arr.length - 1) * f)))]!;
      const lo: [number, number, number] = [q(ch[0], 0.015), q(ch[1], 0.015), q(ch[2], 0.015)];
      const hi: [number, number, number] = [q(ch[0], 0.985), q(ch[1], 0.985), q(ch[2], 0.985)];
      const sharedLo = Math.min(lo[0], lo[1], lo[2]);
      const sharedHi = Math.max(sharedLo + 0.12, (hi[0] + hi[1] + hi[2]) / 3);
      // Remove excess haze/fade floor gently while protecting deep authentic shadows.
      const liftFloor = sharedLo > 0.006 ? (sharedLo - 0.002) * bal * 0.88 : 0;
      blkR = liftFloor + Math.max(0, lo[0] - sharedLo) * bal * 0.88;
      blkG = liftFloor + Math.max(0, lo[1] - sharedLo) * bal * 0.88;
      blkB = liftFloor + Math.max(0, lo[2] - sharedLo) * bal * 0.88;
      const targetHi = Math.min(0.96, Math.max(sharedHi, 0.85));
      const baseSpan = targetHi / Math.max(0.12, sharedHi - liftFloor);
      // Mild per-channel highlight recovery against magenta/blue slide dye fade without wiping warm scenes.
      const chanNorm = [0, 1, 2].map((c) => {
        const spanC = Math.max(0.12, hi[c]! - (c === 0 ? blkR : c === 1 ? blkG : blkB));
        const indiv = targetHi / spanC;
        return clamp(baseSpan + (indiv - baseSpan) * bal * 0.7, 0.7, 1.85);
      }) as [number, number, number];
      mulR = 1 + (chanNorm[0] - 1) * bal;
      mulG = 1 + (chanNorm[1] - 1) * bal;
      mulB = 1 + (chanNorm[2] - 1) * bal;
    }
  }

  for (let i = 0; i < n; i++) {
    const o = i * 4;
    let r: number, g: number, b: number;
    if (linData) {
      const k = i * 3;
      r = Math.max(0, (linData[k]! - blkR) * mulR * gain);
      g = Math.max(0, (linData[k + 1]! - blkG) * mulG * gain);
      b = Math.max(0, (linData[k + 2]! - blkB) * mulB * gain);
    } else {
      r = Math.max(0, (srgbByteToLin(px[o]!) - blkR) * mulR * gain);
      g = Math.max(0, (srgbByteToLin(px[o + 1]!) - blkG) * mulG * gain);
      b = Math.max(0, (srgbByteToLin(px[o + 2]!) - blkB) * mulB * gain);
    }
    const vals = [r, g, b];
    for (let c = 0; c < 3; c++) {
      const v = vals[c]!;
      const s = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(clamp(v, 0, 1), 1 / 2.4) - 0.055;
      out[o + c] = Math.round(clamp(Math.pow(clamp(s, 0, 1), invGamma), 0, 1) * 255);
    }
    out[o + 3] = 255;
  }
  return makeImageData(out, src.width, src.height);
}

/** Pure luminance B&W negative inversion (ROI-aware, base-compensated for chromogenic/paper/collodion, soft highlight shoulder). */
export function convertBwNegative(
  src: ImageData,
  linear: LinearRgb | null,
  ev: number,
  gamma: number,
  opts: BwNegativeOptions = {},
): ImageData {
  const n = src.width * src.height;
  const gain = Math.pow(2, clamp(ev, -3, 3));
  const invGamma = 1 / clamp(gamma, 0.4, 2.5);
  const out = new Uint8ClampedArray(n * 4);
  const inRegion = makeRegionChecker(src.width, src.height, opts.region);
  const D_MAX = 4;
  const BINS = 4096;
  const NEG_INV_LN10 = -Math.LOG10E;
  const hasLin = Boolean(linear && linear.width === src.width && linear.height === src.height);

  // Determine linear film-base compensation (measured or auto-detected chromogenic/amber base inside ROI).
  let baseLin: [number, number, number] = [1, 1, 1];
  if (opts.filmBaseLinear && opts.filmBaseLinear.every((v) => Number.isFinite(v) && v > 1e-4)) {
    const mx = Math.max(opts.filmBaseLinear[0], opts.filmBaseLinear[1], opts.filmBaseLinear[2]);
    if (mx > 0.02) {
      baseLin = [
        clamp(opts.filmBaseLinear[0] / mx, 0.04, 1),
        clamp(opts.filmBaseLinear[1] / mx, 0.04, 1),
        clamp(opts.filmBaseLinear[2] / mx, 0.04, 1),
      ];
    }
  } else if (opts.filmBaseSrgb && opts.filmBaseSrgb.some((v) => v < 252)) {
    const bl = [srgbByteToLin(opts.filmBaseSrgb[0]), srgbByteToLin(opts.filmBaseSrgb[1]), srgbByteToLin(opts.filmBaseSrgb[2])];
    const mx = Math.max(bl[0], bl[1], bl[2]);
    if (mx > 0.02) {
      baseLin = [clamp(bl[0] / mx, 0.04, 1), clamp(bl[1] / mx, 0.04, 1), clamp(bl[2] / mx, 0.04, 1)];
    }
  } else {
    // Auto-detect amber/orange mask or sepia base tint strictly inside ROI so BW400CN & paper negatives keep SNR.
    const rs: number[] = [], gs: number[] = [], bs: number[] = [];
    const step = Math.max(1, Math.floor(Math.sqrt(n / 12000)));
    const collectBase = (useRoi: boolean): void => {
      for (let y = 0; y < src.height; y += step) {
        for (let x = 0; x < src.width; x += step) {
          if (useRoi && inRegion && !inRegion(x, y)) continue;
          if (hasLin) {
            const k = (y * src.width + x) * 3;
            const r = linear!.data[k]!, g = linear!.data[k + 1]!, b = linear!.data[k + 2]!;
            if (Math.max(r, g, b) > 0.008) { rs.push(r); gs.push(g); bs.push(b); }
          } else {
            const k = (y * src.width + x) * 4;
            if (src.data[k + 3]! < 128) continue;
            const r = srgbByteToLin(src.data[k]!), g = srgbByteToLin(src.data[k + 1]!), b = srgbByteToLin(src.data[k + 2]!);
            if (Math.max(r, g, b) > 0.008) { rs.push(r); gs.push(g); bs.push(b); }
          }
        }
      }
    };
    collectBase(true);
    if (rs.length < 24) { rs.length = gs.length = bs.length = 0; collectBase(false); }
    if (rs.length >= 24) {
      rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
      const q98 = (arr: number[]) => arr[Math.min(arr.length - 1, Math.floor((arr.length - 1) * 0.98))]!;
      const pR = q98(rs), pG = q98(gs), pB = q98(bs);
      const mx = Math.max(pR, pG, pB), mn = Math.min(pR, pG, pB);
      if (mx > 0.05 && mn > 0 && mx / mn > 1.35) {
        baseLin = [clamp(pR / mx, 0.05, 1), clamp(pG / mx, 0.05, 1), clamp(pB / mx, 0.05, 1)];
      }
    }
  }

  // Adaptive weights: downweight starved blue channel on orange-masked C-41 B&W / dark amber negatives.
  const invB0 = 1 / baseLin[0];
  const invB1 = 1 / baseLin[1];
  const invB2 = 1 / baseLin[2];
  let wR = 0.2126 * baseLin[0];
  let wG = 0.7152 * baseLin[1];
  let wB = 0.0722 * baseLin[2];
  const wSum = wR + wG + wB || 1;
  wR /= wSum;
  wG /= wSum;
  wB /= wSum;

  const srgbLut = hasLin ? null : (() => {
    const t = new Float32Array(256);
    for (let i = 0; i < 256; i++) t[i] = srgbByteToLin(i);
    return t;
  })();

  const sampleLum = (x: number, y: number): number => {
    if (hasLin) {
      const k = (y * src.width + x) * 3;
      return wR * linear!.data[k]! * invB0 + wG * linear!.data[k + 1]! * invB1 + wB * linear!.data[k + 2]! * invB2;
    }
    const k = (y * src.width + x) * 4;
    return wR * srgbLut![src.data[k]!]! * invB0 + wG * srgbLut![src.data[k + 1]!]! * invB1 + wB * srgbLut![src.data[k + 2]!]! * invB2;
  };

  const hist = new Uint32Array(BINS);
  const step = Math.max(1, Math.floor(Math.sqrt(n / 200000)));
  let count = 0;
  const fillHist = (useRoi: boolean): void => {
    for (let y = 0; y < src.height; y += step) {
      for (let x = 0; x < src.width; x += step) {
        if (useRoi && inRegion && !inRegion(x, y)) continue;
        if (!hasLin && src.data[(y * src.width + x) * 4 + 3]! < 128) continue;
        const lum = sampleLum(x, y);
        const dens = lum <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(lum) * NEG_INV_LN10));
        hist[Math.min(BINS - 1, (dens / D_MAX * (BINS - 1) + 0.5) | 0)]++;
        count++;
      }
    }
  };
  fillHist(true);
  if (count < 32) {
    hist.fill(0);
    count = 0;
    fillHist(false);
  }

  const pct = (p: number): number => {
    if (!count) return p * D_MAX;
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
    const o = i * 4;
    let lum: number;
    if (hasLin) {
      const s = i * 3;
      lum = wR * linear!.data[s]! * invB0 + wG * linear!.data[s + 1]! * invB1 + wB * linear!.data[s + 2]! * invB2;
    } else {
      lum = wR * srgbLut![src.data[o]!]! * invB0 + wG * srgbLut![src.data[o + 1]!]! * invB1 + wB * srgbLut![src.data[o + 2]!]! * invB2;
    }
    const dens = lum <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(lum) * NEG_INV_LN10));
    const v = lut[(dens * scale + 0.5) | 0]!;
    out[o] = v; out[o + 1] = v; out[o + 2] = v; out[o + 3] = 255;
  }
  return makeImageData(out, src.width, src.height);
}
