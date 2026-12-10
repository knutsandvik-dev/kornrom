import { analyzeFilmFrame } from './negativeFrame'; // NEGATIVLAB8L-V4
/** Negativ v3: konservativ rammedeteksjon og tapsfri (innen 8-bit canvas) beskjæring. */
export interface CropRect { x: number; y: number; w: number; h: number }
export function insetRect(w: number, h: number, inset: number): CropRect {
  const f = Math.max(0, Math.min(.4, Number.isFinite(inset) ? inset : 0));
  const x = Math.floor(w * f), y = Math.floor(h * f);
  return { x, y, w: Math.max(1, w - 2 * x), h: Math.max(1, h - 2 * y) };
}
/** Locate a strong film-frame transition by scanning inward from each side.
 * Returns null when no convincing frame is found; never guesses an aggressive crop.
 */
export function detectFrame(image: ImageData): CropRect | null {
  const result = analyzeFilmFrame(image); // NEGATIVLAB8L-V4
  if (result) return { x: result.x, y: result.y, w: result.w, h: result.h };
  return null;
}
export function detectFrameLegacy(image: ImageData): CropRect | null {
  const { width: w, height: h, data: d } = image;
  if (w < 120 || h < 120) return null;
  const lum = (x: number, y: number): number => {
    const i = (y * w + x) * 4;
    return .2126 * d[i] + .7152 * d[i + 1] + .0722 * d[i + 2];
  };
  const stride = Math.max(1, Math.floor(Math.min(w, h) / 240));
  const edgeScore = (vertical: boolean, p: number): number => {
    let sum = 0, count = 0;
    const span = vertical ? h : w;
    for (let t = Math.floor(span * .2); t < span * .8; t += stride) {
      const a = vertical ? lum(p - stride, t) : lum(t, p - stride);
      const b = vertical ? lum(p + stride, t) : lum(t, p + stride);
      sum += Math.abs(b - a); count++;
    }
    return sum / Math.max(1, count);
  };
  const find = (vertical: boolean, fromEnd: boolean): number | null => {
    const size = vertical ? w : h;
    const start = Math.max(stride, Math.floor(size * .01));
    const end = Math.floor(size * .22);
    let best = 0, bestScore = 0;
    for (let t = start; t < end; t += stride) {
      const p = fromEnd ? size - t - 1 : t;
      const score = edgeScore(vertical, p);
      if (score > bestScore) { bestScore = score; best = p; }
    }
    return bestScore >= 24 ? best : null;
  };
  const left = find(true, false), right = find(true, true);
  const top = find(false, false), bottom = find(false, true);
  if (left === null || right === null || top === null || bottom === null) return null;
  const margin = Math.max(2, stride * 2);
  const x = left + margin, y = top + margin;
  const width = right - margin - x, height = bottom - margin - y;
  if (width < w * .55 || height < h * .55) return null;
  return { x, y, w: width, h: height };
}
export function cropCanvas(source: HTMLCanvasElement, crop: CropRect): HTMLCanvasElement {
  const result = document.createElement('canvas');
  result.width = crop.w; result.height = crop.h;
  const ctx = result.getContext('2d');
  if (!ctx) throw new Error('Canvas er ikke tilgjengelig');
  ctx.drawImage(source, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h);
  return result;
}
