// Exports a Slideshow deck to a real video file using offscreen Canvas + MediaRecorder (WebM/MP4).
import { thumbUrl, type FileEntry } from "../api";
import { t } from "../i18n";

export interface VideoExportOptions {
  files: readonly FileEntry[];
  intervalSec: number;
  width: number;
  height: number;
  kenBurns: boolean;
  showCaption: boolean;
  onProgress?: (idx: number, total: number) => void;
  signal?: AbortSignal;
}

function pickMime(): { mime: string; ext: string } {
  const candidates: Array<{ mime: string; ext: string }> = [
    { mime: "video/mp4;codecs=avc1.42E01E", ext: "mp4" },
    { mime: "video/webm;codecs=vp9", ext: "webm" },
    { mime: "video/webm;codecs=vp8", ext: "webm" },
    { mime: "video/webm", ext: "webm" },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== "undefined" && MediaRecorder.isTypeSupported(c.mime)) return c;
  }
  return { mime: "", ext: "webm" };
}

function loadImg(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = url;
  });
}

function drawContained(
  ctx: CanvasRenderingContext2D,
  img: HTMLImageElement,
  cw: number,
  ch: number,
  zoom: number,
  alpha: number,
): void {
  const iw = img.naturalWidth || 1;
  const ih = img.naturalHeight || 1;
  const scale = Math.min(cw / iw, ch / ih) * zoom;
  const dw = iw * scale;
  const dh = ih * scale;
  const dx = (cw - dw) * 0.5;
  const dy = (ch - dh) * 0.5;
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  ctx.drawImage(img, dx, dy, dw, dh);
  ctx.restore();
}

function drawCaption(
  ctx: CanvasRenderingContext2D,
  file: FileEntry,
  cw: number,
  ch: number,
  alpha: number,
): void {
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, alpha));
  const pad = Math.round(ch * 0.035);
  const stars = file.rating > 0 ? `  ${"★".repeat(file.rating)}` : "";
  const label = `${file.fileName}${stars}`;
  ctx.font = `600 ${Math.round(ch * 0.024)}px system-ui, -apple-system, sans-serif`;
  const metrics = ctx.measureText(label);
  const bw = metrics.width + 28;
  const bh = Math.round(ch * 0.048);
  ctx.fillStyle = "rgba(0, 0, 0, 0.58)";
  ctx.beginPath();
  ctx.roundRect(pad, ch - pad - bh, bw, bh, 6);
  ctx.fill();
  ctx.fillStyle = "#f2f2f2";
  ctx.textBaseline = "middle";
  ctx.fillText(label, pad + 14, ch - pad - bh * 0.5);
  ctx.restore();
  void cw;
}

export async function exportSlideshowVideo(opts: VideoExportOptions): Promise<{ blob: Blob; ext: string }> {
  if (typeof MediaRecorder === "undefined") {
    throw new Error(t("slide.vidNoSupport"));
  }
  const canvas = document.createElement("canvas");
  canvas.width = opts.width;
  canvas.height = opts.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(t("neg.err.noCanvas"));

  const { mime, ext } = pickMime();
  const stream = canvas.captureStream(30);
  const recorder = mime
    ? new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: opts.width >= 1920 ? 8_000_000 : 4_500_000 })
    : new MediaRecorder(stream);

  const chunks: Blob[] = [];
  recorder.ondataavailable = (ev) => {
    if (ev.data && ev.data.size > 0) chunks.push(ev.data);
  };

  const stopped = new Promise<void>((resolve, reject) => {
    recorder.onstop = () => resolve();
    recorder.onerror = () => reject(new Error(t("slide.vidErr")));
  });

  const fadeMs = Math.min(600, opts.intervalSec * 250);
  const holdMs = Math.max(800, opts.intervalSec * 1000);
  const frameMs = 1000 / 30;
  let prevImg: HTMLImageElement | null = null;
  let prevFile: FileEntry | null = null;

  recorder.start();
  try {
    for (let i = 0; i < opts.files.length; i++) {
      if (opts.signal?.aborted) break;
      const file = opts.files[i]!;
      opts.onProgress?.(i + 1, opts.files.length);
      const img = await loadImg(thumbUrl(file));
      if (!img) continue;

      const start = performance.now();
      while (true) {
        if (opts.signal?.aborted) break;
        const elapsed = performance.now() - start;
        const p = Math.min(1, elapsed / holdMs);
        const fade = prevImg && elapsed < fadeMs ? elapsed / fadeMs : 1;
        const zoom = opts.kenBurns ? 1 + p * 0.055 : 1;

        ctx.fillStyle = "#000";
        ctx.fillRect(0, 0, opts.width, opts.height);
        if (prevImg && fade < 1) {
          drawContained(ctx, prevImg, opts.width, opts.height, opts.kenBurns ? 1.055 : 1, 1 - fade);
          if (opts.showCaption && prevFile) drawCaption(ctx, prevFile, opts.width, opts.height, 1 - fade);
        }
        drawContained(ctx, img, opts.width, opts.height, zoom, fade);
        if (opts.showCaption) drawCaption(ctx, file, opts.width, opts.height, fade);

        if (elapsed >= holdMs) break;
        await new Promise((r) => window.setTimeout(r, frameMs));
      }
      prevImg = img;
      prevFile = file;
    }
  } finally {
    if (recorder.state !== "inactive") recorder.stop();
  }

  await stopped;
  stream.getTracks().forEach((tr) => tr.stop());
  const blob = new Blob(chunks, { type: mime || "video/webm" });
  return { blob, ext };
}
