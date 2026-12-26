// Enkel minnecache for lokale AI-masker (U2-Netp motiv/bakgrunn), hentet fra Rust-backend
// ved behov og resampled direkte til WebGL2 TEXTURE_2D_ARRAY (gl.R8).
import { segComputeSubjectMask } from "../api";

export interface AiMaskBitmap {
  w: number;
  h: number;
  data: Uint8Array;
}

const MAX_MEM_MASKS = 40;
const cache = new Map<number, AiMaskBitmap>();
const pending = new Map<number, Promise<AiMaskBitmap | null>>();

function setCached(fileId: number, bmp: AiMaskBitmap): void {
  if (cache.has(fileId)) cache.delete(fileId);
  cache.set(fileId, bmp);
  while (cache.size > MAX_MEM_MASKS) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function clearAiMaskMemoryCache(): void {
  cache.clear();
}

function decodeBase64(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function getCachedAiMask(fileId: number): AiMaskBitmap | null {
  const hit = cache.get(fileId) ?? null;
  if (hit) {
    // LRU-touch: flytt sist så de mest brukte maskene blir liggende.
    cache.delete(fileId);
    cache.set(fileId, hit);
  }
  return hit;
}

export function ensureAiMask(
  fileId: number,
  onReady: (mask: AiMaskBitmap) => void,
  onError?: (err: unknown) => void,
): Promise<AiMaskBitmap | null> {
  const hit = cache.get(fileId);
  if (hit) return Promise.resolve(hit);
  const inflight = pending.get(fileId);
  if (inflight) return inflight;

  const p = segComputeSubjectMask(fileId)
    .then((res) => {
      const bmp: AiMaskBitmap = {
        w: res.width,
        h: res.height,
        data: decodeBase64(res.dataB64),
      };
      setCached(fileId, bmp);
      pending.delete(fileId);
      onReady(bmp);
      return bmp;
    })
    .catch((err) => {
      pending.delete(fileId);
      onError?.(err);
      return null;
    });
  pending.set(fileId, p);
  return p;
}

/** Bilineær resampling av R8-maske til WebGL2 masketeksturens (w, h). */
export function resampleMaskR8(src: AiMaskBitmap, dstW: number, dstH: number): Uint8Array {
  if (src.w === dstW && src.h === dstH) return src.data;
  const out = new Uint8Array(dstW * dstH);
  const sxScale = src.w / dstW;
  const syScale = src.h / dstH;
  for (let y = 0; y < dstH; y++) {
    const sy = Math.min(src.h - 1, Math.max(0, (y + 0.5) * syScale - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(src.h - 1, y0 + 1);
    const fy = sy - y0;
    const row0 = y0 * src.w;
    const row1 = y1 * src.w;
    const dstRow = y * dstW;
    for (let x = 0; x < dstW; x++) {
      const sx = Math.min(src.w - 1, Math.max(0, (x + 0.5) * sxScale - 0.5));
      const x0 = Math.floor(sx);
      const x1 = Math.min(src.w - 1, x0 + 1);
      const fx = sx - x0;
      const top = src.data[row0 + x0] * (1 - fx) + src.data[row0 + x1] * fx;
      const bot = src.data[row1 + x0] * (1 - fx) + src.data[row1 + x1] * fx;
      out[dstRow + x] = Math.round(top * (1 - fy) + bot * fy);
    }
  }
  return out;
}
