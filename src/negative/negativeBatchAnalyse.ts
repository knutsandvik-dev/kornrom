// KR-BATCH-ANALYSE-V2: Read-only per-image frame detection with cooperative yielding & roll-scale limit.
import { api } from '../api';
import { t } from '../i18n';
import { parsePreview } from '../develop/previewData';
import { analyzeFilmFrame } from './negativeFrame';

/** Maximum frames per batch inspection pass (supports full 36-exp rolls & bulk folders). */
export const MAX_BATCH_ANALYSE_FRAMES = 200;

export interface InspectOptions {
  signal?: AbortSignal;
}

/** Read-only per-frame result. Coordinates are in decoded preview pixels. */
export type FilmrollAnalysis = {
  id: number;
  status: 'review' | 'uncertain' | 'no-frame' | 'error';
  frame: { x: number; y: number; w: number; h: number; angle: number; confidence: number } | null;
  width?: number;
  height?: number;
  quality?: 'good' | 'weak' | 'none';
  borderPresence?: '4-side' | '2-side' | '1-side' | 'none';
  needsReview?: boolean;
  reasons?: string[];
  error?: string;
};

function half(v: number): number {
  const s = (v & 0x8000) ? -1 : 1, e = (v >> 10) & 31, m = v & 1023;
  return e === 0 ? s * Math.pow(2, -14) * (m / 1024) : e === 31 ? 0 : s * Math.pow(2, e - 15) * (1 + m / 1024);
}

function yieldToMainThread(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

function borderPresenceFromCount(sides: number): '4-side' | '2-side' | '1-side' | 'none' {
  if (sides >= 4) return '4-side';
  if (sides >= 2) return '2-side';
  if (sides >= 1) return '1-side';
  return 'none';
}

export async function inspectNegativeFrames(
  ids: readonly number[],
  onProgress?: (done: number, total: number) => void,
  onResult?: (result: FilmrollAnalysis) => void,
  options?: InspectOptions,
): Promise<string[]> {
  const unique = [...new Set(ids.filter((v) => Number.isSafeInteger(v) && v > 0))];
  if (!unique.length || unique.length > MAX_BATCH_ANALYSE_FRAMES) {
    throw new Error(t('nbatch.pick1to10'));
  }
  const lines: string[] = [];
  for (const [index, id] of unique.entries()) {
    if (options?.signal?.aborted) break;
    try {
      // analyzeFilmFrame downscales to 400-512 px immediately, so request 512 px instead of 2800 px.
      const decoded = parsePreview(await api.loadPreview(id, 512));
      const { width: w, height: h, data } = decoded;
      if (w < 120 || h < 120 || w * h > 12000000) throw new Error(t('neg.badSize'));
      const bytes = new Uint8ClampedArray(w * h * 4);
      for (let i = 0; i < w * h; i++) {
        for (let c = 0; c < 3; c++) {
          const x = Math.max(0, Math.min(1, half(data[i * 4 + c])));
          const srgb = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
          bytes[i * 4 + c] = Math.round(srgb * 255);
        }
        bytes[i * 4 + 3] = 255;
      }
      const f = analyzeFilmFrame(new ImageData(bytes, w, h));
      if (f) {
        const ext = f as {
          quality?: 'good' | 'weak' | 'none';
          borderSides?: number;
          reasons?: string[];
        };
        const quality: 'good' | 'weak' | 'none' = ext.quality
          ?? (f.confidence >= 0.65 ? 'good' : f.confidence > 0 ? 'weak' : 'none');
        const status: FilmrollAnalysis['status'] = quality === 'good'
          ? 'review'
          : quality === 'none'
            ? 'no-frame'
            : 'uncertain';
        const borderPresence = typeof ext.borderSides === 'number'
          ? borderPresenceFromCount(ext.borderSides)
          : undefined;
        const result: FilmrollAnalysis = {
          id,
          status,
          frame: { x: f.x, y: f.y, w: f.w, h: f.h, angle: f.angle, confidence: f.confidence },
          width: w,
          height: h,
          quality,
          ...(borderPresence !== undefined ? { borderPresence } : {}),
          needsReview: quality !== 'good',
          ...(ext.reasons?.length ? { reasons: [...ext.reasons] } : {}),
        };
        onResult?.(result);
        lines.push(t('nbatch.lineFrame', { id, conf: f.confidence.toFixed(2), deg: f.angle.toFixed(1), w: f.w, h: f.h }));
      } else {
        onResult?.({
          id,
          status: 'no-frame',
          frame: null,
          width: w,
          height: h,
          quality: 'none',
          borderPresence: 'none',
          needsReview: true,
          reasons: ['FRAME_WEAK'],
        });
        lines.push(t('nbatch.lineNoFrame', { id }));
      }
    } catch (e) {
      onResult?.({ id, status: 'error', frame: null, quality: 'none', needsReview: true, error: String(e) });
      lines.push(t('nbatch.lineErr', { id, err: String(e) }));
    }
    onProgress?.(index + 1, unique.length);
    if (index + 1 < unique.length) await yieldToMainThread();
  }
  return lines;
}
