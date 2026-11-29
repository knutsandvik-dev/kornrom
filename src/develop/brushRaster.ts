// Tegner penselstrøk (trinn 23) til en gråtonemaske (0–255) i kildebildets proporsjoner.
// Brukes av shaderen via en 2D-tekstur-array. Samme funksjon brukes i visning, eksport og
// miniatyrer, så resultatet blir likt overalt (masken skaleres med bildet).
import type { BrushStroke } from "./localMasks";

/** Maskens lengste side i piksler. */
export const BRUSH_LONG = 1024;
const DAB = 128;

const dabs = new Map<number, HTMLCanvasElement>();
let strokeCanvas: HTMLCanvasElement | null = null;
let maskCanvas: HTMLCanvasElement | null = null;

export function brushSize(aspect: number): { w: number; h: number } {
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  return a >= 1
    ? { w: BRUSH_LONG, h: Math.max(1, Math.round(BRUSH_LONG / a)) }
    : { w: Math.max(1, Math.round(BRUSH_LONG * a)), h: BRUSH_LONG };
}

/** Rund «stempel» med myk kant (hvit, alfa = dekning). */
function dab(feather: number): HTMLCanvasElement {
  const key = Math.round(feather * 20) / 20;
  const cached = dabs.get(key);
  if (cached) return cached;
  const c = document.createElement("canvas");
  c.width = DAB;
  c.height = DAB;
  const ctx = c.getContext("2d");
  if (ctx) {
    const r = DAB / 2;
    const inner = Math.max(0, Math.min(0.98, 1 - key)) * r;
    const g = ctx.createRadialGradient(r, r, inner, r, r, r);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(r, r, r, 0, Math.PI * 2);
    ctx.fill();
  }
  dabs.set(key, c);
  return c;
}

function canvas(existing: HTMLCanvasElement | null, w: number, h: number): HTMLCanvasElement {
  const c = existing ?? document.createElement("canvas");
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

/** Returnerer maskens dekning (én byte per piksel, øverste rad først). */
export function rasterizeBrush(strokes: readonly BrushStroke[], w: number, h: number): Uint8Array {
  maskCanvas = canvas(maskCanvas, w, h);
  strokeCanvas = canvas(strokeCanvas, w, h);
  const mctx = maskCanvas.getContext("2d", { willReadFrequently: true });
  const sctx = strokeCanvas.getContext("2d");
  const out = new Uint8Array(w * h);
  if (!mctx || !sctx) return out;
  mctx.globalCompositeOperation = "source-over";
  mctx.globalAlpha = 1;
  mctx.clearRect(0, 0, w, h);
  const long = Math.max(w, h);

  for (const s of strokes) {
    if (s.pts.length < 2) continue;
    const r = Math.max(0.5, s.size * long);
    const stamp = dab(s.feather);
    sctx.globalCompositeOperation = "source-over";
    sctx.clearRect(0, 0, w, h);
    const put = (x: number, y: number): void => sctx.drawImage(stamp, x - r, y - r, 2 * r, 2 * r);
    let px = (s.pts[0] ?? 0) * w;
    let py = (s.pts[1] ?? 0) * h;
    put(px, py);
    const step = Math.max(1, r * 0.2);
    for (let i = 2; i + 1 < s.pts.length; i += 2) {
      const x = (s.pts[i] ?? 0) * w;
      const y = (s.pts[i + 1] ?? 0) * h;
      const d = Math.hypot(x - px, y - py);
      const n = Math.max(1, Math.ceil(d / step));
      for (let k = 1; k <= n; k++) put(px + ((x - px) * k) / n, py + ((y - py) * k) / n);
      px = x;
      py = y;
    }
    mctx.globalAlpha = s.flow;
    mctx.globalCompositeOperation = s.erase ? "destination-out" : "source-over";
    mctx.drawImage(strokeCanvas, 0, 0);
  }
  mctx.globalAlpha = 1;
  mctx.globalCompositeOperation = "source-over";

  const data = mctx.getImageData(0, 0, w, h).data;
  for (let i = 0, o = 3; i < out.length; i++, o += 4) out[i] = data[o] ?? 0;
  return out;
}
