// KR-BATCH-ANALYSE-V1: Read-only preview of per-image frame detection.
import { api } from '../api';
import { t } from '../i18n';
import { parsePreview } from '../develop/previewData';
import { analyzeFilmFrame } from './negativeFrame';
/** Read-only per-frame result. Coordinates are in decoded preview pixels. */
export type FilmrollAnalysis = {
 id: number;
 status: 'review' | 'uncertain' | 'no-frame' | 'error';
 frame: { x: number; y: number; w: number; h: number; angle: number; confidence: number } | null;
 width?: number; height?: number; error?: string;
};
function half(v: number): number {
  const s = (v & 0x8000) ? -1 : 1, e = (v >> 10) & 31, m = v & 1023;
  return e === 0 ? s * Math.pow(2,-14) * (m / 1024) : e === 31 ? 0 : s * Math.pow(2,e-15) * (1+m/1024);
}
export async function inspectNegativeFrames(ids: readonly number[], onProgress?: (done:number,total:number)=>void, onResult?: (result: FilmrollAnalysis) => void): Promise<string[]> {
  const unique = [...new Set(ids.filter(v=>Number.isSafeInteger(v) && v>0))];
  if (!unique.length || unique.length > 10) throw new Error(t('nbatch.pick1to10'));
  const lines: string[] = [];
  for (const [index,id] of unique.entries()) {
    try {
      // analyzeFilmFrame downscales to 400 px immediately, so request 512 px instead of 2800 px.
      const decoded = parsePreview(await api.loadPreview(id, 512));
      const {width:w,height:h,data} = decoded;
      if (w<120 || h<120 || w*h>12000000) throw new Error(t('neg.badSize'));
      const bytes = new Uint8ClampedArray(w*h*4);
      for (let i=0;i<w*h;i++) {
        for(let c=0;c<3;c++) {
          const x=Math.max(0,Math.min(1,half(data[i*4+c])));
          const srgb=x<=0.0031308 ? 12.92*x : 1.055*Math.pow(x,1/2.4)-0.055;
          bytes[i*4+c]=Math.round(srgb*255);
        }
        bytes[i*4+3]=255;
      }
      const f=analyzeFilmFrame(new ImageData(bytes,w,h));
 // KR_ROLL_ANALYSIS_V2: report actual crop coordinates without writing sidecars.
 onResult?.(f ? { id, status: f.confidence >= 0.8 ? 'review' : 'uncertain', frame: { ...f }, width: w, height: h }
              : { id, status: 'no-frame', frame: null, width: w, height: h });
      lines.push(f ? t('nbatch.lineFrame', { id, conf: f.confidence.toFixed(2), deg: f.angle.toFixed(1), w: f.w, h: f.h }) : t('nbatch.lineNoFrame', { id }));
    } catch(e) { onResult?.({ id, status: 'error', frame: null, error: String(e) }); lines.push(t('nbatch.lineErr', { id, err: String(e) })); }
    onProgress?.(index+1,unique.length);
  }
  return lines;
}
