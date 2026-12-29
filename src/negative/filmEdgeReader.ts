// Eksperimentell lokal lesing av produsent/filmtype fra emulsjonstekst på filmkanten (rebate).
// 100 % lokal: klipper ut 4 ytre kantstriper i nettleseren, kontrastforsterker (valgfritt relativt
// til målt filmbase for bedre lesbarhet på både oransje og klar base), og sender dem til
// systemets lokale tesseract-binærfil (ingen sky).
import { invoke } from '@tauri-apps/api/core';
import { matchFilmStockFromText, type FilmStockMatch } from './filmStocks';

export type FilmEdgeResult =
  | { status: 'found'; match: FilmStockMatch; rawText: string }
  | { status: 'no-match'; rawText: string }
  | { status: 'no-ocr'; message: string };

interface BackendOcrResult {
  ocrAvailable: boolean;
  text: string;
  message: string;
}

const stripToPngBytes = (canvas: HTMLCanvasElement): Promise<Uint8Array> =>
  new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob) { reject(new Error('PNG failed')); return; }
      blob.arrayBuffer().then((buf) => resolve(new Uint8Array(buf)), reject);
    }, 'image/png');
  });

/** Strekker kontrasten i en smal kantstripe til skarp gråtone for OCR (valgfritt relativt til målt filmbase). */
function buildEnhancedStrip(
  src: HTMLCanvasElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  rotateDeg: 0 | 90 | 180 | 270,
  filmBase?: readonly [number, number, number] | null,
): HTMLCanvasElement {
  const maxLong = 1400;
  const scale = Math.min(2, maxLong / Math.max(sw, sh));
  const dw = Math.max(16, Math.round(sw * scale));
  const dh = Math.max(16, Math.round(sh * scale));
  const rot90 = rotateDeg === 90 || rotateDeg === 270;
  const out = document.createElement('canvas');
  out.width = rot90 ? dh : dw;
  out.height = rot90 ? dw : dh;
  const ctx = out.getContext('2d');
  if (!ctx) return out;
  ctx.save();
  ctx.translate(out.width / 2, out.height / 2);
  ctx.rotate((rotateDeg * Math.PI) / 180);
  ctx.drawImage(src, sx, sy, sw, sh, -dw / 2, -dh / 2, dw, dh);
  ctx.restore();

  const img = ctx.getImageData(0, 0, out.width, out.height);
  const d = img.data;
  const hasBase = Boolean(
    filmBase &&
      filmBase.length === 3 &&
      filmBase.every((v) => Number.isFinite(v) && v >= 8 && v <= 255),
  );
  const bR = hasBase ? filmBase![0] : 255;
  const bG = hasBase ? filmBase![1] : 255;
  const bB = hasBase ? filmBase![2] : 255;
  const pixelScore = (r: number, g: number, b: number): number =>
    hasBase
      ? 0.299 * (r / bR) + 0.587 * (g / bG) + 0.114 * (b / bB)
      : 0.299 * r + 0.587 * g + 0.114 * b;
  const lums: number[] = [];
  const step = Math.max(1, Math.floor((out.width * out.height) / 12000));
  for (let i = 0; i < d.length; i += 4 * step) {
    lums.push(pixelScore(d[i]!, d[i + 1]!, d[i + 2]!));
  }
  lums.sort((a, b) => a - b);
  const lo = lums[Math.floor(lums.length * 0.05)] ?? 0;
  const hi = Math.max(lo + (hasBase ? 0.05 : 12), lums[Math.floor(lums.length * 0.95)] ?? (hasBase ? 1 : 255));
  const invSpan = 255 / (hi - lo);
  // På fargenegativer (oransje eller klar base) normaliseres rebaten til skarp gråtone.
  for (let i = 0; i < d.length; i += 4) {
    const lum = pixelScore(d[i]!, d[i + 1]!, d[i + 2]!);
    const v = Math.max(0, Math.min(255, Math.round((lum - lo) * invSpan)));
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

export async function readFilmEdgeFromImage(
  source: ImageData,
  filmBase?: readonly [number, number, number] | null,
): Promise<FilmEdgeResult> {
  const full = document.createElement('canvas');
  full.width = source.width;
  full.height = source.height;
  const fctx = full.getContext('2d');
  if (!fctx) return { status: 'no-match', rawText: '' };
  fctx.putImageData(source, 0, 0);

  const w = source.width;
  const h = source.height;
  const hBand = Math.max(24, Math.round(h * 0.11));
  const vBand = Math.max(24, Math.round(w * 0.11));

  // Trekk ut 8 kantstriper (alle 4 sider i begge 180°-retninger — passer eksakt MAX_STRIPS = 8 i Rust).
  const canvases = [
    buildEnhancedStrip(full, 0, 0, w, hBand, 0, filmBase),
    buildEnhancedStrip(full, 0, 0, w, hBand, 180, filmBase),
    buildEnhancedStrip(full, 0, h - hBand, w, hBand, 0, filmBase),
    buildEnhancedStrip(full, 0, h - hBand, w, hBand, 180, filmBase),
    buildEnhancedStrip(full, 0, 0, vBand, h, 90, filmBase),
    buildEnhancedStrip(full, 0, 0, vBand, h, 270, filmBase),
    buildEnhancedStrip(full, w - vBand, 0, vBand, h, 90, filmBase),
    buildEnhancedStrip(full, w - vBand, 0, vBand, h, 270, filmBase),
  ];

  const strips: number[][] = [];
  for (const c of canvases) {
    const bytes = await stripToPngBytes(c);
    strips.push(Array.from(bytes));
  }

  const res = await invoke<BackendOcrResult>('read_film_edge_text', { strips });
  if (!res.ocrAvailable) {
    return { status: 'no-ocr', message: res.message };
  }
  const cleanText = res.text.replace(/\s+/g, ' ').trim();
  const match = matchFilmStockFromText(cleanText);
  if (match) return { status: 'found', match, rawText: cleanText };
  return { status: 'no-match', rawText: cleanText };
}
