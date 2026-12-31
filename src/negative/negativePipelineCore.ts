import { balancePositive, computeInscribedRect, drawGeometry, type Geometry } from './negativeV2';
import { type CropRect, detectFrame, insetRect } from './negativeCrop';
import { analyzeFilmFrame } from './negativeFrame';
import { adjustRgbMidtones, type RGBShift } from './negativeCurves';
import { naturalPositive } from './negativeNatural';
import { convertDensityNegative } from './negativeDensity';
import { tuneDensityColor } from './negativeColor6D';
import { applyRollProfile } from './negativeRollProfile';
import {
  convertLinearNegativeToneBalanced,
  type LinearAnalysisRegion,
  type LinearRgb,
} from './negativeLinear';
import { convertBwNegative, convertSlidePositive } from './negativeToneModes';
import { convertWithFilmProfile, getFilmProfileById } from './filmProfileEngine';
import { safeAutoBalanceMargin, unrotateNormRect } from './negativeSafety';
import {
  convertNegativePhysics,
  type FlatFieldGrid,
  type LockedDensityAnchors,
  type Matrix3x3,
  type NeutralPointPair,
  type PhysicsBaseSource,
} from './negativePhysics';
import { applyHealSpots, type HealSpot } from './negativeHeal';
import type { NegativeColorMode, NegativeConversionMode } from './negativeBatch';
import { RAW_EXTENSIONS } from '../library/query';

const RAW_FILE_RE = new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i');
export function isRawNegativeFileName(fileName: string): boolean {
  return RAW_FILE_RE.test(fileName);
}

export type RGB = [number, number, number];
const clamp = (v: number, lo = 0, hi = 1): number => Math.max(lo, Math.min(hi, v));

export const FAST_PREVIEW_MAX_SIDE = 960;
export const MAX_COPY_LONG_EDGE = 4096;
export const MAX_COPY_PIXELS = 24_000_000;

/** Convert IEEE 754 binary16 bit pattern from KRP1 to a JavaScript number. */
export function float16ToNumber(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 0x1f;
  const fraction = bits & 0x03ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

export function sampleBase(data: Uint8ClampedArray, width: number, height: number, x: number, y: number): RGB {
  const values: number[][] = [[], [], []];
  const radius = 4;
  for (let yy = Math.max(0, y - radius); yy <= Math.min(height - 1, y + radius); yy++) {
    for (let xx = Math.max(0, x - radius); xx <= Math.min(width - 1, x + radius); xx++) {
      const k = (yy * width + xx) * 4;
      if (data[k + 3] < 128) continue;
      for (let c = 0; c < 3; c++) values[c].push(data[k + c]);
    }
  }
  return values.map((v) => {
    v.sort((a, b) => a - b);
    return v.length ? Math.max(8, v[Math.floor(v.length / 2)]) : 255;
  }) as RGB;
}

/** Beregner filmrutens normaliserte ROI i råbilledkoordinater (inkl. speiling). */
export function profileRoiFromGeometry(
  rect: { x: number; y: number; w: number; h: number },
  geo: { quarterTurns: number; mirrorX: boolean; mirrorY: boolean },
): { x: number; y: number; w: number; h: number } {
  const rx = geo.mirrorX ? Math.max(0, 1 - rect.x - rect.w) : rect.x;
  const ry = geo.mirrorY ? Math.max(0, 1 - rect.y - rect.h) : rect.y;
  return unrotateNormRect({ x: rx, y: ry, w: rect.w, h: rect.h }, geo.quarterTurns);
}

/** Leser kanalbalanse eksplisitt så 0 % forblir 0 (ikke truthy-fallback til 0.92). */
export function readProfileChannelBalance(rawValue: string | number): number {
  const n = Number(rawValue);
  if (!Number.isFinite(n)) return 0.92;
  return Math.max(0, Math.min(1, n / 100));
}

export function convertNegative(src: ImageData, base: RGB, exposure = 0, gamma = 1, black = 0.01, white = 0.99): ImageData {
  const data = src.data;
  const n = data.length / 4;
  // Build per-channel 256-entry inversion LUTs (eliminates Float32Array(n*3) and per-pixel pow).
  const corrLuts = [0, 1, 2].map((c) => {
    const invBase = 1 / Math.max(8, base[c]);
    const lut = new Float32Array(256);
    for (let v = 0; v < 256; v++) lut[v] = clamp(1 - v * invBase);
    return lut;
  });
  const cR = corrLuts[0], cG = corrLuts[1], cB = corrLuts[2];
  // 256-bin luminance histogram directly from source bytes.
  const bins = new Uint32Array(256);
  let total = 0;
  for (let i = 0; i < n; i++) {
    const k = i * 4;
    if (data[k + 3] < 128) continue;
    const lum = 0.2126 * cR[data[k]] + 0.7152 * cG[data[k + 1]] + 0.0722 * cB[data[k + 2]];
    bins[Math.min(255, Math.floor(lum * 255))]++;
    total++;
  }
  const percentile = (p: number): number => {
    if (!total) return p;
    const target = Math.max(1, Math.ceil(total * p));
    let count = 0;
    for (let i = 0; i < 256; i++) { count += bins[i]; if (count >= target) return i / 255; }
    return 1;
  };
  const lo = percentile(black), hi = Math.max(lo + 0.05, percentile(white));
  const invRange = 1 / (hi - lo);
  const gain = Math.pow(2, clamp(exposure, -3, 3));
  const invGamma = 1 / clamp(gamma, 0.3, 3);
  const outLuts = [0, 1, 2].map((c) => {
    const corr = corrLuts[c];
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const x = clamp((corr[v] - lo) * invRange * gain);
      lut[v] = Math.round(255 * Math.pow(x, invGamma));
    }
    return lut;
  });
  const oR = outLuts[0], oG = outLuts[1], oB = outLuts[2];
  const output = new Uint8ClampedArray(data.length);
  for (let k = 0; k < data.length; k += 4) {
    output[k] = oR[data[k]];
    output[k + 1] = oG[data[k + 1]];
    output[k + 2] = oB[data[k + 2]];
    output[k + 3] = data[k + 3];
  }
  return makeImageDataCompat(output, src.width, src.height);
}

const FAST_SRGB_LUT_N = 4096;
/** PERF-12: module-scope linear -> 8-bit sRGB LUT shared by preview decode, full-res copy and fast preview. */
const FAST_SRGB_LUT = (() => {
  const lut = new Uint8Array(FAST_SRGB_LUT_N);
  for (let k = 0; k < FAST_SRGB_LUT_N; k++) {
    const linear = k / (FAST_SRGB_LUT_N - 1);
    const srgb = linear <= 0.0031308 ? linear * 12.92 : 1.055 * Math.pow(linear, 1 / 2.4) - 0.055;
    lut[k] = Math.round(srgb * 255);
  }
  return lut;
})();

const SRGB_TO_LINEAR_LUT = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i++) {
    const s = i / 255;
    lut[i] = s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }
  return lut;
})();

/** Linearizes 8-bit sRGB ImageData into LinearRgb (e.g. for fast 160px positive strip thumbs from cached JPEG previews). */
export function srgbImageDataToLinearRgb(src: ImageData): LinearRgb {
  const n = src.width * src.height;
  const out = new Float32Array(n * 3);
  const d = src.data;
  const lut = SRGB_TO_LINEAR_LUT;
  for (let i = 0, si = 0, li = 0; i < n; i++, si += 4, li += 3) {
    out[li] = lut[d[si]!]!;
    out[li + 1] = lut[d[si + 1]!]!;
    out[li + 2] = lut[d[si + 2]!]!;
  }
  return { width: src.width, height: src.height, data: out };
}

export function makeImageDataCompat(data: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): ImageData {
  if (typeof ImageData !== 'undefined') return new ImageData(data, width, height);
  return { data, width, height, colorSpace: 'srgb' } as unknown as ImageData;
}

/** PERF-12: decodes a KRP1 half-float preview into linear Float32 RGB + 8-bit sRGB in one pass using the module LUT. */
export function decodeHalfFloatPreview(
  pixels: ArrayLike<number>,
  width: number,
  height: number,
): { lin: Float32Array; bytes: Uint8ClampedArray<ArrayBuffer> } {
  const n = width * height;
  const lin = new Float32Array(n * 3);
  const bytes = new Uint8ClampedArray(n * 4);
  const lut = FAST_SRGB_LUT;
  const top = FAST_SRGB_LUT_N - 1;
  for (let i = 0; i < n; i++) {
    const si = i * 4, li = i * 3;
    for (let c = 0; c < 3; c++) {
      const v = float16ToNumber(pixels[si + c]!);
      if (Number.isFinite(v) && v > 0) {
        lin[li + c] = v;
        bytes[si + c] = lut[v >= 1 ? top : (v * top + 0.5) | 0]!;
      }
    }
    bytes[si + 3] = 255;
  }
  return { lin, bytes };
}

/** Exposes the shared module-scope sRGB LUT (identity-stable across calls) for tests. */
export function getSharedSrgbLut(): Uint8Array {
  return FAST_SRGB_LUT;
}

export function buildDownsampledPreviewBuffers(
  src: { width: number; height: number; data: Uint8ClampedArray },
  lin: LinearRgb | null,
  maxSide = FAST_PREVIEW_MAX_SIDE,
): { source: ImageData; rawLinear: LinearRgb | null } | null {
  const sw = src.width, sh = src.height;
  if (sw < 1 || sh < 1 || maxSide < 1 || Math.max(sw, sh) <= maxSide) return null;
  const scale = maxSide / Math.max(sw, sh);
  const fw = Math.max(1, Math.round(sw * scale));
  const fh = Math.max(1, Math.round(sh * scale));
  if (fw >= sw && fh >= sh) return null;
  const sx = sw / fw;
  const sy = sh / fh;
  const fastBytes = new Uint8ClampedArray(fw * fh * 4);
  if (lin && lin.width === sw && lin.height === sh) {
    const fastLin = new Float32Array(fw * fh * 3);
    const ldata = lin.data;
    for (let oy = 0; oy < fh; oy++) {
      const y0 = Math.min(sh - 1, Math.floor(oy * sy));
      const y1 = Math.max(y0 + 1, Math.min(sh, Math.floor((oy + 1) * sy)));
      for (let ox = 0; ox < fw; ox++) {
        const x0 = Math.min(sw - 1, Math.floor(ox * sx));
        const x1 = Math.max(x0 + 1, Math.min(sw, Math.floor((ox + 1) * sx)));
        let r = 0, g = 0, b = 0;
        for (let y = y0; y < y1; y++) {
          let idx = (y * sw + x0) * 3;
          for (let x = x0; x < x1; x++, idx += 3) {
            r += ldata[idx]!;
            g += ldata[idx + 1]!;
            b += ldata[idx + 2]!;
          }
        }
        const invN = 1 / ((y1 - y0) * (x1 - x0));
        const lr = r * invN, lg = g * invN, lb = b * invN;
        const oi = oy * fw + ox;
        const li = oi * 3, bi = oi * 4;
        fastLin[li] = lr;
        fastLin[li + 1] = lg;
        fastLin[li + 2] = lb;
        fastBytes[bi] = lr <= 0 ? 0 : FAST_SRGB_LUT[lr >= 1 ? FAST_SRGB_LUT_N - 1 : (lr * (FAST_SRGB_LUT_N - 1) + 0.5) | 0]!;
        fastBytes[bi + 1] = lg <= 0 ? 0 : FAST_SRGB_LUT[lg >= 1 ? FAST_SRGB_LUT_N - 1 : (lg * (FAST_SRGB_LUT_N - 1) + 0.5) | 0]!;
        fastBytes[bi + 2] = lb <= 0 ? 0 : FAST_SRGB_LUT[lb >= 1 ? FAST_SRGB_LUT_N - 1 : (lb * (FAST_SRGB_LUT_N - 1) + 0.5) | 0]!;
        fastBytes[bi + 3] = 255;
      }
    }
    return {
      source: makeImageDataCompat(fastBytes, fw, fh),
      rawLinear: { width: fw, height: fh, data: fastLin },
    };
  }
  const sdata = src.data;
  for (let oy = 0; oy < fh; oy++) {
    const y0 = Math.min(sh - 1, Math.floor(oy * sy));
    const y1 = Math.max(y0 + 1, Math.min(sh, Math.floor((oy + 1) * sy)));
    for (let ox = 0; ox < fw; ox++) {
      const x0 = Math.min(sw - 1, Math.floor(ox * sx));
      const x1 = Math.max(x0 + 1, Math.min(sw, Math.floor((ox + 1) * sx)));
      let r = 0, g = 0, b = 0, a = 0;
      for (let y = y0; y < y1; y++) {
        let idx = (y * sw + x0) * 4;
        for (let x = x0; x < x1; x++, idx += 4) {
          r += sdata[idx]!;
          g += sdata[idx + 1]!;
          b += sdata[idx + 2]!;
          a += sdata[idx + 3]!;
        }
      }
      const invN = 1 / ((y1 - y0) * (x1 - x0));
      const bi = (oy * fw + ox) * 4;
      fastBytes[bi] = Math.round(r * invN);
      fastBytes[bi + 1] = Math.round(g * invN);
      fastBytes[bi + 2] = Math.round(b * invN);
      fastBytes[bi + 3] = Math.round(a * invN);
    }
  }
  return { source: makeImageDataCompat(fastBytes, fw, fh), rawLinear: null };
}

export function computeFullGeometryTransform(
  srcW: number,
  srcH: number,
  g: Geometry,
): { w: number; h: number; a: number; b: number; c: number; d: number; e: number; f: number } {
  const turns = ((g.quarterTurns % 4) + 4) % 4;
  const rotated = turns % 2 !== 0;
  const rw = rotated ? srcH : srcW;
  const rh = rotated ? srcW : srcH;
  const angle = (g.straighten * Math.PI) / 180;
  const ca = Math.cos(angle);
  const sa = Math.sin(angle);
  const w = Math.ceil(Math.abs(rw * ca) + Math.abs(rh * sa));
  const h = Math.ceil(Math.abs(rw * sa) + Math.abs(rh * ca));
  const sx = g.mirrorX ? -1 : 1;
  const sy = g.mirrorY ? -1 : 1;
  const ct = [1, 0, -1, 0][turns]!;
  const st = [0, 1, 0, -1][turns]!;
  const m00 = sx * ct;
  const m10 = sy * st;
  const m01 = -sx * st;
  const m11 = sy * ct;
  return {
    w,
    h,
    a: ca * m00 - sa * m10,
    b: sa * m00 + ca * m10,
    c: ca * m01 - sa * m11,
    d: sa * m01 + ca * m11,
    e: w / 2,
    f: h / 2,
  };
}

export function computeGeometryOutputMatrix(
  srcW: number,
  srcH: number,
  g: Geometry,
): { width: number; height: number; matrix: DOMMatrix } {
  const full = computeFullGeometryTransform(srcW, srcH, g);
  const matrix = typeof DOMMatrix !== 'undefined'
    ? new DOMMatrix([full.a, full.b, full.c, full.d, full.e, full.f])
    : ({ a: full.a, b: full.b, c: full.c, d: full.d, e: full.e, f: full.f } as unknown as DOMMatrix);
  return { width: full.w, height: full.h, matrix };
}

export function computeTransformedRoiRect(
  outW: number,
  outH: number,
  rect: { x: number; y: number; w: number; h: number },
): CropRect {
  const safeW = Math.max(1, outW);
  const safeH = Math.max(1, outH);
  const x = Math.max(0, Math.min(safeW - 1, Math.floor(rect.x * safeW)));
  const y = Math.max(0, Math.min(safeH - 1, Math.floor(rect.y * safeH)));
  const w = Math.max(1, Math.min(safeW - x, Math.floor(rect.w * safeW)));
  const h = Math.max(1, Math.min(safeH - y, Math.floor(rect.h * safeH)));
  return { x, y, w, h };
}

export function mapTransformedPointToSource(
  ox: number,
  oy: number,
  srcW: number,
  srcH: number,
  fullGeom: { a: number; b: number; c: number; d: number; e: number; f: number },
): { sx: number; sy: number } {
  const det = fullGeom.a * fullGeom.d - fullGeom.b * fullGeom.c;
  const tx = ox - fullGeom.e;
  const ty = oy - fullGeom.f;
  const dx = (fullGeom.d * tx - fullGeom.c * ty) / det;
  const dy = (-fullGeom.b * tx + fullGeom.a * ty) / det;
  return { sx: dx + srcW / 2, sy: dy + srcH / 2 };
}

export interface GeometryWorkEntry {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  matrix: DOMMatrix;
}

export interface GeometryWorkSurface {
  ensureTransformed: (img: ImageData, g: Geometry) => GeometryWorkEntry | null;
  sampleRoi: (img: ImageData, g: Geometry, rect: { x: number; y: number; w: number; h: number }) => ImageData | undefined;
  cropToScratch: (crop: CropRect) => HTMLCanvasElement | null;
  hasTransformed: (img: ImageData, g: Geometry) => boolean;
  reset: () => void;
  release: () => void;
}

function sameGeometry(a: Geometry | null, b: Geometry): boolean {
  return (
    a !== null &&
    a.quarterTurns === b.quarterTurns &&
    a.mirrorX === b.mirrorX &&
    a.mirrorY === b.mirrorY &&
    a.straighten === b.straighten
  );
}

export function createGeometryWorkSurface(opts?: {
  createCanvas?: () => HTMLCanvasElement;
  transform?: typeof drawGeometry;
}): GeometryWorkSurface {
  const makeCanvas = opts?.createCanvas ?? (() => document.createElement('canvas'));
  const runTransform = opts?.transform ?? drawGeometry;

  let srcCanvas: HTMLCanvasElement | null = null;
  let srcCtx: CanvasRenderingContext2D | null = null;
  let geoCanvas: HTMLCanvasElement | null = null;
  let geoCtx: CanvasRenderingContext2D | null = null;
  let cropCanvasEl: HTMLCanvasElement | null = null;
  let cropCtx: CanvasRenderingContext2D | null = null;

  let cachedImg: ImageData | null = null;
  let cachedGeom: Geometry | null = null;
  let cachedMatrix: DOMMatrix | null = null;
  let cachedRoiRect: CropRect | null = null;
  let cachedRoiImg: ImageData | undefined = undefined;

  const hasTransformed = (img: ImageData, g: Geometry): boolean =>
    cachedImg === img && sameGeometry(cachedGeom, g) && geoCanvas !== null && geoCtx !== null && cachedMatrix !== null;

  const ensureTransformed = (img: ImageData, g: Geometry): GeometryWorkEntry | null => {
    if (hasTransformed(img, g)) {
      return { canvas: geoCanvas!, ctx: geoCtx!, matrix: cachedMatrix! };
    }
    if (!srcCanvas) {
      srcCanvas = makeCanvas();
      srcCtx = srcCanvas.getContext('2d');
    }
    if (!geoCanvas) {
      geoCanvas = makeCanvas();
      geoCtx = geoCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!srcCtx || !geoCtx) return null;
    if (srcCanvas.width !== img.width) srcCanvas.width = img.width;
    if (srcCanvas.height !== img.height) srcCanvas.height = img.height;
    srcCtx.putImageData(img, 0, 0);
    const matrix = runTransform(geoCtx, srcCanvas, g);
    cachedImg = img;
    cachedGeom = { ...g };
    cachedMatrix = matrix;
    cachedRoiRect = null;
    cachedRoiImg = undefined;
    return { canvas: geoCanvas, ctx: geoCtx, matrix };
  };

  const sampleRoi = (
    img: ImageData,
    g: Geometry,
    rect: { x: number; y: number; w: number; h: number },
  ): ImageData | undefined => {
    const entry = ensureTransformed(img, g);
    if (!entry) return undefined;
    const roi = computeTransformedRoiRect(entry.canvas.width, entry.canvas.height, rect);
    if (
      cachedRoiImg &&
      cachedRoiRect &&
      cachedRoiRect.x === roi.x &&
      cachedRoiRect.y === roi.y &&
      cachedRoiRect.w === roi.w &&
      cachedRoiRect.h === roi.h
    ) {
      return cachedRoiImg;
    }
    cachedRoiImg = entry.ctx.getImageData(roi.x, roi.y, roi.w, roi.h);
    cachedRoiRect = roi;
    return cachedRoiImg;
  };

  const cropToScratch = (crop: CropRect): HTMLCanvasElement | null => {
    if (!geoCanvas) return null;
    if (!cropCanvasEl) {
      cropCanvasEl = makeCanvas();
      cropCtx = cropCanvasEl.getContext('2d');
    }
    if (!cropCtx) return null;
    if (cropCanvasEl.width !== crop.w) cropCanvasEl.width = crop.w;
    if (cropCanvasEl.height !== crop.h) cropCanvasEl.height = crop.h;
    cropCtx.clearRect(0, 0, crop.w, crop.h);
    cropCtx.drawImage(geoCanvas, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
    return cropCanvasEl;
  };

  const reset = (): void => {
    cachedImg = null;
    cachedGeom = null;
    cachedMatrix = null;
    cachedRoiRect = null;
    cachedRoiImg = undefined;
  };

  const release = (): void => {
    reset();
    if (srcCanvas) { srcCanvas.width = 0; srcCanvas.height = 0; }
    if (geoCanvas) { geoCanvas.width = 0; geoCanvas.height = 0; }
    if (cropCanvasEl) { cropCanvasEl.width = 0; cropCanvasEl.height = 0; }
    srcCanvas = null;
    srcCtx = null;
    geoCanvas = null;
    geoCtx = null;
    cropCanvasEl = null;
    cropCtx = null;
  };

  return { ensureTransformed, sampleRoi, cropToScratch, hasTransformed, reset, release };
}

export interface NegativeReadinessInput {
  hasImage: boolean;
  colorMode: NegativeColorMode;
  conversionMode: NegativeConversionMode;
  filmProfileId?: string;
  filmBase: RGB;
  baseSource: PhysicsBaseSource;
  baseClass: string;
  hasActiveCrop: boolean;
  cropMode: 'auto' | 'manual' | 'visual' | 'none';
  visualRect: { w: number; h: number } | null;
  insetPct: number;
  exposure: number;
  gamma: number;
  autoBalance: number;
  rgbMidtones: RGBShift;
  rawToneCheck: boolean;
  rawChannelBalance: number;
  shadesOfGrayStrength: number;
  zoneStrength: number;
  hasNeutralPair: boolean;
  hasColorChecker: boolean;
  hasLockedAnchors: boolean;
}

export interface NegativeReadinessResult {
  hasImg: boolean;
  hasBase: boolean;
  hasCrop: boolean;
  hasTone: boolean;
  done: number;
  total: number;
  pct: number;
}

/** Computes accurate 4-step readiness state (Bilde, Filmbase, Utsnitt, Tone/farge) for all conversion engines. */
export function computeNegativeReadiness(input: NegativeReadinessInput): NegativeReadinessResult {
  const hasImg = input.hasImage;
  const hasBase = hasImg && (
    input.colorMode === 'bw' ||
    input.colorMode === 'slide' ||
    input.baseSource === 'sampled' ||
    input.baseSource === 'auto' ||
    input.baseClass === 'clear' ||
    input.baseClass === 'bw-neutral' ||
    input.baseClass === 'slide-positive' ||
    !(input.filmBase[0] === 255 && input.filmBase[1] === 255 && input.filmBase[2] === 255)
  );
  const hasCrop = hasImg && (
    input.hasActiveCrop ||
    (input.cropMode === 'visual' && Boolean(input.visualRect && input.visualRect.w >= 0.02 && input.visualRect.h >= 0.02)) ||
    (input.cropMode === 'manual' && input.insetPct > 0)
  );
  const hasTone = hasImg && (
    input.colorMode !== 'rawlinear' ||
    input.conversionMode === 'physics' ||
    input.conversionMode === 'profile' ||
    input.conversionMode === 'calibrated' ||
    Boolean(input.filmProfileId) ||
    input.rawToneCheck ||
    input.rawChannelBalance > 0 ||
    input.autoBalance !== 0 ||
    input.shadesOfGrayStrength > 0 ||
    input.zoneStrength > 0 ||
    input.hasNeutralPair ||
    input.hasColorChecker ||
    input.hasLockedAnchors ||
    Math.abs(input.exposure) > 0.01 ||
    Math.abs(input.gamma - 1) > 0.01 ||
    Math.abs(input.rgbMidtones[0]) > 0.001 ||
    Math.abs(input.rgbMidtones[1]) > 0.001 ||
    Math.abs(input.rgbMidtones[2]) > 0.001
  );
  const done = [hasImg, hasBase, hasCrop, hasTone].filter(Boolean).length;
  const total = 4;
  return { hasImg, hasBase, hasCrop, hasTone, done, total, pct: Math.round((done / total) * 100) };
}

export function canvasToPngBlob(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    c.toBlob((blob) => (blob ? resolve(blob) : reject(new Error('PNG conversion failed'))), 'image/png');
  });
}

export interface RenderPositivePipelineInput {
  src: ImageData;
  lin: LinearRgb | null;
  surface: GeometryWorkSurface;
  filmBase: RGB;
  filmBaseLinear?: RGB;
  baseSource?: PhysicsBaseSource;
  colorMode: NegativeColorMode;
  conversionMode: NegativeConversionMode;
  filmProfileId?: string;
  exposure: number;
  gamma: number;
  autoBalance: number;
  channelBalanceRaw: number | string;
  rawToneCheck: boolean;
  rawToneStrength: number;
  rawRoiCheck: boolean;
  useMotifBox: boolean;
  excludeTopBox: boolean;
  rollCheck: boolean;
  densityStrength: number;
  densityHighlights: number;
  densityColor: number;
  rgbMidtones: RGBShift;
  geometry: Geometry;
  cropMode: 'auto' | 'manual' | 'visual';
  visualRect: CropRect | null;
  insetPct: number;
  spots?: readonly HealSpot[];
  flatField?: FlatFieldGrid | null;
  neutralPair?: NeutralPointPair | null;
  lockedAnchors?: LockedDensityAnchors | null;
  shadesOfGrayStrength?: number;
  zoneStrength?: number;
  zoneGrid?: '5x4' | '8x6';
  colorCheckerMatrix?: Matrix3x3 | null;
  outputColor?: 'srgb' | 'rec2020';
}

/**
 * Shared positive-conversion pipeline used identically by full-res exports,
 * batch Library PNG saves, and converted roll-strip thumbnails.
 */
export function computeToneAnalysisRegion(
  width: number,
  height: number,
  geometry: Geometry,
  visualRect: CropRect | null,
  cropMode: 'auto' | 'manual' | 'visual' | 'none',
  insetPct: number,
): LinearAnalysisRegion | undefined {
  let rect: { x: number; y: number; w: number; h: number } | null = null;
  if (visualRect && visualRect.w > 0.02 && visualRect.h > 0.02) {
    rect = { ...visualRect };
  } else if (cropMode === 'manual' && insetPct > 0) {
    const f = Math.min(0.25, Math.max(0, insetPct / 100));
    rect = { x: f, y: f, w: Math.max(0.1, 1 - 2 * f), h: Math.max(0.1, 1 - 2 * f) };
  }
  if (!rect) return undefined;
  const geo = computeGeometryOutputMatrix(width, height, geometry);
  return { rect, matrix: geo.matrix, outputWidth: geo.width, outputHeight: geo.height };
}

/**
 * Conservatively trims uniform near-black bevel strips (<= 4.5% per side, e.g. cardboard slide mounts)
 * without encroaching on dark photographic scenes whose interior is also dark or textured along edges.
 */
function trimDarkBevelEdges(
  source: ImageData,
  full: { w: number; h: number; a: number; b: number; c: number; d: number; e: number; f: number },
  rect: CropRect,
): CropRect {
  const { width: srcW, height: srcH, data } = source;
  const sampleMaxRgb = (ox: number, oy: number): number | null => {
    const pt = mapTransformedPointToSource(ox, oy, srcW, srcH, full);
    const sx = Math.round(pt.sx);
    const sy = Math.round(pt.sy);
    if (sx < 0 || sy < 0 || sx >= srcW || sy >= srcH) return null;
    const k = (sy * srcW + sx) * 4;
    if (data[k + 3]! < 128) return null;
    return Math.max(data[k]!, data[k + 1]!, data[k + 2]!);
  };
  const interiorVals: number[] = [];
  for (let gy = 0; gy < 5; gy++) {
    for (let gx = 0; gx < 5; gx++) {
      const v = sampleMaxRgb(
        rect.x + rect.w * (0.2 + gx * 0.15),
        rect.y + rect.h * (0.2 + gy * 0.15),
      );
      if (v !== null) interiorVals.push(v);
    }
  }
  if (interiorVals.length < 10) return rect;
  interiorVals.sort((a, b) => a - b);
  const interiorMed = interiorVals[Math.floor(interiorVals.length * 0.5)]!;
  if (interiorMed < 50) return rect;

  const isUniformDarkLine = (horiz: boolean, pos: number, start: number, span: number): boolean => {
    const vals: number[] = [];
    for (let i = 0; i < 25; i++) {
      const t = 0.15 + (i / 24) * 0.7;
      const ox = horiz ? start + span * t : pos;
      const oy = horiz ? pos : start + span * t;
      const v = sampleMaxRgb(ox, oy);
      if (v !== null) vals.push(v);
    }
    if (vals.length < 15) return false;
    vals.sort((a, b) => a - b);
    const p20 = vals[Math.floor((vals.length - 1) * 0.2)]!;
    const p80 = vals[Math.floor((vals.length - 1) * 0.8)]!;
    return p80 <= 32 && p80 - p20 <= 18 && interiorMed - p80 >= 32;
  };

  let x0 = rect.x;
  let y0 = rect.y;
  let x1 = rect.x + rect.w;
  let y1 = rect.y + rect.h;
  const stepX = Math.max(1, Math.round(rect.w * 0.005));
  const stepY = Math.max(1, Math.round(rect.h * 0.005));
  const maxTrimX = Math.floor(rect.w * 0.045);
  const maxTrimY = Math.floor(rect.h * 0.045);

  while (y0 - rect.y < maxTrimY && isUniformDarkLine(true, y0, rect.x, rect.w)) y0 += stepY;
  while (rect.y + rect.h - y1 < maxTrimY && isUniformDarkLine(true, y1 - 1, rect.x, rect.w)) y1 -= stepY;
  while (x0 - rect.x < maxTrimX && isUniformDarkLine(false, x0, rect.y, rect.h)) x0 += stepX;
  while (rect.x + rect.w - x1 < maxTrimX && isUniformDarkLine(false, x1 - 1, rect.y, rect.h)) x1 -= stepX;

  if (x1 - x0 < full.w * 0.2 || y1 - y0 < full.h * 0.2) return rect;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function renderPositiveImageData(input: RenderPositivePipelineInput): ImageData {
  const { src, lin, surface, geometry, visualRect } = input;
  const isBw = input.colorMode === 'bw';
  const isSlide = input.colorMode === 'slide';
  const activeProf =
    (input.conversionMode === 'profile' || input.conversionMode === 'physics') && input.filmProfileId
      ? getFilmProfileById(input.filmProfileId)
      : null;

  const hasValidVisual = Boolean(visualRect && visualRect.w > 0.02 && visualRect.h > 0.02);
  const buildLinearRegion = (): LinearAnalysisRegion | undefined => {
    if (!input.rawRoiCheck || !hasValidVisual || !visualRect) return undefined;
    const geo = computeGeometryOutputMatrix(src.width, src.height, geometry);
    return { rect: { ...visualRect }, matrix: geo.matrix, outputWidth: geo.width, outputHeight: geo.height };
  };

  let linearRes: { image: ImageData; info: string } | null = null;
  if (!isBw && !isSlide && input.colorMode === 'rawlinear' && lin) {
    if (input.conversionMode === 'physics') {
      linearRes = convertNegativePhysics(lin, {
        filmBaseSrgb: input.filmBase,
        filmBaseLinear: input.filmBaseLinear,
        baseSource: input.baseSource ?? 'none',
        exposure: input.exposure,
        gamma: input.gamma,
        channelBalance: readProfileChannelBalance(input.channelBalanceRaw),
        profile: activeProf,
        flatField: input.flatField,
        neutralPair: input.neutralPair ?? undefined,
        lockedAnchors: input.lockedAnchors,
        shadesOfGrayStrength: input.shadesOfGrayStrength,
        zoneStrength: input.zoneStrength,
        zoneGrid: input.zoneGrid,
        colorCheckerMatrix: input.colorCheckerMatrix,
        outputColor: input.outputColor,
        region: buildLinearRegion(),
      });
    } else if (activeProf) {
      const clampedInset = Math.max(0, Math.min(0.25, input.insetPct / 100));
      linearRes = {
        image: convertWithFilmProfile(lin, input.filmBase, activeProf, {
          exposure: input.exposure,
          gamma: input.gamma,
          channelBalance: readProfileChannelBalance(input.channelBalanceRaw),
          roi: input.useMotifBox && hasValidVisual && visualRect
            ? profileRoiFromGeometry(visualRect, geometry)
            : input.cropMode === 'manual'
              ? { x: clampedInset, y: clampedInset, w: Math.max(0.1, 1 - clampedInset * 2), h: Math.max(0.1, 1 - clampedInset * 2) }
              : { x: 0.06, y: 0.06, w: 0.88, h: 0.88 },
        }),
        info: '',
      };
    } else {
      linearRes = convertLinearNegativeToneBalanced(
        Number(input.channelBalanceRaw) / 100,
        input.rawToneCheck ? input.rawToneStrength / 100 : 0,
        lin,
        input.filmBase,
        input.exposure,
        input.gamma,
        buildLinearRegion(),
      );
    }
  }

  const toneRegion = (isBw || isSlide)
    ? computeToneAnalysisRegion(src.width, src.height, geometry, visualRect, input.cropMode, input.insetPct)
    : undefined;
  const basePos = isBw
    ? convertBwNegative(src, lin, input.exposure, input.gamma, {
        region: toneRegion,
        filmBaseLinear: input.filmBaseLinear,
        filmBaseSrgb: input.filmBase,
      })
    : isSlide
      ? convertSlidePositive(src, lin, input.exposure, input.gamma, {
          region: toneRegion,
          autoBalance: input.autoBalance / 100,
        })
      : linearRes
        ? linearRes.image
        : convertNegative(src, input.filmBase, input.exposure, input.gamma);

  let conv = basePos;
  if (input.colorMode === 'density') {
    const dens = convertDensityNegative(src, input.filmBase, input.exposure, input.gamma, input.densityHighlights / 100);
    const mix = input.densityStrength / 100;
    if (mix >= 1) conv = dens;
    else if (mix > 0) {
      const px = new Uint8ClampedArray(basePos.data);
      for (let i = 0; i < px.length; i += 4) {
        for (let c = 0; c < 3; c++) px[i + c] = Math.round(basePos.data[i + c] * (1 - mix) + dens.data[i + c] * mix);
      }
      conv = makeImageDataCompat(px, src.width, src.height);
    }
  }

  let motif: ImageData | undefined;
  if (input.useMotifBox && visualRect && visualRect.w >= 0.02 && visualRect.h >= 0.02) {
    motif = surface.sampleRoi(conv, geometry, visualRect);
  }
  const usedBal = (
    isBw ||
    isSlide ||
    (linearRes !== null && (input.conversionMode === 'profile' || input.conversionMode === 'physics' || (input.rollCheck && input.colorMode === 'rawlinear')))
  ) ? 0 : input.autoBalance / 100;
  const edgeMargin = safeAutoBalanceMargin(input.excludeTopBox ? 0.12 : 0.03, geometry.straighten);
  const autoBal = isBw ? conv : balancePositive(conv, usedBal, edgeMargin, motif);
  const toned = input.colorMode === 'natural' ? naturalPositive(autoBal) : autoBal;
  const tuned = input.colorMode === 'density' ? tuneDensityColor(toned, input.densityColor / 100) : toned;

  let rollIn = tuned;
  if (input.rollCheck && input.colorMode === 'rawlinear' && linearRes && visualRect && visualRect.w >= 0.02 && visualRect.h >= 0.02) {
    const rollRoi = surface.sampleRoi(tuned, geometry, visualRect);
    if (rollRoi) {
      rollIn = applyRollProfile(tuned, rollRoi).image;
    }
  }
  const bal = isBw ? rollIn : adjustRgbMidtones(rollIn, input.rgbMidtones);
  return input.spots && input.spots.length > 0 ? applyHealSpots(bal, [...input.spots]) : bal;
}

/**
 * Computes an upright auto-crop rectangle in rendered `drawGeometry()` output space using exact OBB corners
 * (`frame.corners`) when available, or `computeInscribedRect` when straightening a borderless negative.
 */
export function computeAutoCropRect(
  source: ImageData,
  geometry: Geometry,
  insetMargin = 0.015,
): CropRect | null {
  const full = computeFullGeometryTransform(source.width, source.height, geometry);
  const fullW = full.w;
  const fullH = full.h;
  const margin = Math.max(0.015, Math.min(0.25, Number.isFinite(insetMargin) ? insetMargin : 0.015));
  const frame = analyzeFilmFrame(source);
  if (frame && frame.confidence >= 0.35) {
    const srcPts: Array<[number, number]> = frame.corners
      ? frame.corners.map((pt) => [pt.x, pt.y])
      : [
          [frame.x, frame.y],
          [frame.x + frame.w, frame.y],
          [frame.x, frame.y + frame.h],
          [frame.x + frame.w, frame.y + frame.h],
        ];
    const tPts = srcPts.map(([sx, sy]) => {
      const dx = sx - source.width / 2;
      const dy = sy - source.height / 2;
      return {
        x: full.a * dx + full.c * dy + full.e,
        y: full.b * dx + full.d * dy + full.f,
      };
    });
    const xs = tPts.map((pt) => pt.x);
    const ys = tPts.map((pt) => pt.y);
    const minX = Math.max(0, Math.min(...xs));
    const maxX = Math.min(fullW, Math.max(...xs));
    const minY = Math.max(0, Math.min(...ys));
    const maxY = Math.min(fullH, Math.max(...ys));
    const marginX = (maxX - minX) * margin;
    const marginY = (maxY - minY) * margin;
    const x = Math.ceil(minX + marginX);
    const y = Math.ceil(minY + marginY);
    const right = Math.floor(maxX - marginX);
    const bottom = Math.floor(maxY - marginY);
    if (
      [x, y, right, bottom].every(Number.isFinite) &&
      right > x &&
      bottom > y &&
      right - x >= fullW * 0.2 &&
      bottom - y >= fullH * 0.2
    ) {
      return trimDarkBevelEdges(source, full, { x, y, w: right - x, h: bottom - y });
    }
  }
  if (Math.abs(geometry.straighten ?? 0) >= 0.1) {
    const turns = ((geometry.quarterTurns % 4) + 4) % 4;
    const rotated = turns % 2 !== 0;
    const rw = rotated ? source.height : source.width;
    const rh = rotated ? source.width : source.height;
    return computeInscribedRect(rw, rh, geometry.straighten);
  }
  return null;
}

/** Applies saved geometry + auto/manual/visual crop to an ImageData on `surface` and returns the cropped canvas. */
export function renderGeometryAndCropToCanvas(
  surface: GeometryWorkSurface,
  imgData: ImageData,
  geometry: Geometry,
  cropMode: 'auto' | 'manual' | 'visual',
  visualRect: CropRect | null,
  insetPct: number,
): HTMLCanvasElement {
  const geoEntry = surface.ensureTransformed(imgData, geometry);
  if (!geoEntry) throw new Error('Canvas 2D unavailable');
  let outC = geoEntry.canvas;
  const fW = outC.width, fH = outC.height;
  let cropRect: CropRect | null = null;
  if (cropMode === 'manual') cropRect = insetRect(fW, fH, insetPct / 100);
  else if (cropMode === 'auto') {
    cropRect = computeAutoCropRect(imgData, geometry, Math.max(0.015, insetPct / 100));
    if (!cropRect) {
      const fallback = detectFrame(geoEntry.ctx.getImageData(0, 0, fW, fH));
      if (fallback && fallback.w >= fW * 0.2 && fallback.h >= fH * 0.2) cropRect = fallback;
    }
  } else if (cropMode === 'visual' && visualRect) {
    const x = Math.floor(visualRect.x * fW);
    const y = Math.floor(visualRect.y * fH);
    cropRect = {
      x,
      y,
      w: Math.max(1, Math.min(fW - x, Math.round(visualRect.w * fW))),
      h: Math.max(1, Math.min(fH - y, Math.round(visualRect.h * fH))),
    };
  }
  if (cropRect) {
    const cropped = surface.cropToScratch(cropRect);
    if (!cropped) throw new Error('Canvas 2D unavailable');
    outC = cropped;
  }
  return outC;
}
