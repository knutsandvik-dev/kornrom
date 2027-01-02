// Eksport av mange bilder (trinn 12). Hvert bilde rendres med SINE egne redigeringer (sidecar)
// og nøyaktig samme shadere og geometri som i redigeringsvisningen – uten å åpne det.
import { api, type FileEntry } from "../api";
import type { RenderInput } from "../gl/pass";
import { grainSeedFor } from "../gl/passes/grain";
import { PREVIEW_SIZE, STAGES } from "../gl/stages";
import { ExportCancelled, MAX_EXPORT_SIZE, renderToBody, type ExportOptions } from "./exporter";
import { geometryFor } from "./geometry";
import { LutStore } from "./lut";
import { parsePreview } from "./previewData";
import { cloneDefaults, fromSidecar } from "./settings";

// PREVIEW_SIZE importeres fra ../gl/stages

export interface BatchFailure {
  file: FileEntry;
  error: string;
}

export interface BatchResult {
  exported: number;
  failed: BatchFailure[];
  cancelled: boolean;
  /** Antall som ble lagret i 8 bit selv om TIFF 16 bit var valgt. */
  downgraded: number;
  bytes: number;
}

let maxTextureCache = 0;

/** GPU-ens største teksturstørrelse (målt én gang med en midlertidig kontekst). */
export function gpuMaxTextureSize(): number {
  if (maxTextureCache > 0) return maxTextureCache;
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl2");
  if (!gl) throw new Error("WebGL2 er ikke tilgjengelig");
  maxTextureCache = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return maxTextureCache;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function relName(f: FileEntry): string {
  return f.folder ? `${f.folder}/${f.fileName}` : f.fileName;
}

/**
 * Eksporterer bildene ett etter ett. Feil i ett bilde stopper ikke resten.
 * `onProgress(index, text, fractionOfThisImage)`.
 */
export async function exportFiles(
  files: readonly FileEntry[],
  options: ExportOptions,
  onProgress: (index: number, text: string, fraction: number) => void,
  isCancelled: () => boolean,
  onWritten?: (file: FileEntry, fileName: string) => void,
): Promise<BatchResult> {
  const result: BatchResult = { exported: 0, failed: [], cancelled: false, downgraded: 0, bytes: 0 };
  const luts = new LutStore(api);
  const gpuMax = gpuMaxTextureSize();
  const limit = Math.min(MAX_EXPORT_SIZE, gpuMax);
  const maxSize = options.maxSize > 0 ? Math.min(options.maxSize, limit) : limit;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    if (!file) continue;
    if (isCancelled()) {
      result.cancelled = true;
      break;
    }
    try {
      onProgress(i, "leser redigeringer …", 0);
      const json = await api.loadEdits(file.id);
      const settings = json ? fromSidecar(json) : cloneDefaults();

      onProgress(i, "dekoder originalen …", 0.05);
      const img = parsePreview(await api.loadExportSource(file.id, maxSize, settings.rawHighlight, settings.rawWhiteBalance));
      if (isCancelled()) throw new ExportCancelled();

      let lut: { id: string; data: Awaited<ReturnType<LutStore["get"]>> } | null = null;
      if (settings.lut) {
        try {
          lut = { id: settings.lut, data: await luts.get(settings.lut) };
        } catch (err) {
          throw new Error(`fargeprofilen «${luts.name(settings.lut)}» kunne ikke lastes: ${errorText(err)}`);
        }
      }

      // Forhåndsvisningen ville hatt lengste side min(2048, GPU-grense, originalens lengste side).
      const imgLong = Math.max(img.width, img.height);
      const srcLong = Math.max(file.width ?? 0, file.height ?? 0, imgLong);
      const previewLong = Math.max(1, Math.min(PREVIEW_SIZE, gpuMax, srcLong));
      const pixelScale = imgLong / previewLong;

      const input: RenderInput = {
        settings,
        sourceIsRaw: img.sourceIsRaw,
        grainSeed: grainSeedFor(relName(file)),
        grainCoordScale: 1 / pixelScale,
        pixelScale,
        geometry: geometryFor(settings, img.width, img.height),
      };
      const rendered = await renderToBody(STAGES, img, input, {
        header: { fileId: file.id, dir: options.dir, format: options.format, quality: options.quality, stripMetadata: Boolean(options.stripMetadata) },
        wantBits: (options.format === "jpeg" || options.format === "webp" || options.format === "avif") ? 8 : 16,
        lut,
        onProgress: (done, total) => onProgress(i, `rendrer flis ${done} av ${total} …`, 0.1 + (0.75 * done) / total),
        isCancelled,
      });
      onProgress(i, "lagrer …", 0.9);
      const written = await api.exportWrite(rendered.body);
      result.exported++;
      result.bytes += written.bytes;
      onWritten?.(file, written.fileName);
      if ((options.format === "tiff" || options.format === "png") && rendered.bits === 8) result.downgraded++;
      onProgress(i, "ferdig", 1);
    } catch (err) {
      if (err instanceof ExportCancelled) {
        result.cancelled = true;
        break;
      }
      result.failed.push({ file, error: errorText(err) });
    }
  }
  return result;
}
