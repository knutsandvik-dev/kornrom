import { invoke } from '@tauri-apps/api/core';
import { api } from '../api';
import { parsePreview } from '../develop/previewData';
import { t } from '../i18n';
import {
  getNegativeSettings,
  sanitizeNegativeSettings,
  type NegativeSettings,
} from './negativeBatch';
import {
  canvasToPngBlob,
  createGeometryWorkSurface,
  decodeHalfFloatPreview,
  isRawNegativeFileName,
  makeImageDataCompat,
  MAX_COPY_LONG_EDGE,
  MAX_COPY_PIXELS,
  renderGeometryAndCropToCanvas,
  renderPositiveImageData,
  srgbImageDataToLinearRgb,
  type RenderPositivePipelineInput,
} from './negativePipelineCore';
import { isValidNeutralPair, loadSavedFlatField } from './negativePhysicsState';
import { loadSavedColorCheckerMatrix } from './colorCheckerCalibrate';
import type { SaveProgressFn } from './negativeSaveQueue';

const frameSettingsCache = new Map<number, NegativeSettings | null>();
const positiveThumbCache = new Map<number, { sig: string; url: string }>();

/** Updates the in-memory settings cache after a save or roll-apply operation. */
export function primeRollFrameSettingsCache(fileId: number, settings: NegativeSettings | null): void {
  frameSettingsCache.set(fileId, settings ? sanitizeNegativeSettings(settings) : null);
}

/** Invalidates cached roll settings (and optionally positive thumbs) for one or all frames. */
export function invalidateRollFrameSettingsCache(fileIds?: readonly number[], clearThumbs = false): void {
  if (!fileIds) {
    frameSettingsCache.clear();
    if (clearThumbs) positiveThumbCache.clear();
    return;
  }
  for (const id of fileIds) {
    frameSettingsCache.delete(id);
    if (clearThumbs) positiveThumbCache.delete(id);
  }
}

/** Loads persisted settings for a roll frame from localStorage mirror or backend sidecar. */
export async function loadRollFrameSettings(fileId: number, forceFresh = false): Promise<NegativeSettings | null> {
  if (!forceFresh && frameSettingsCache.has(fileId)) {
    return frameSettingsCache.get(fileId) ?? null;
  }
  const local = getNegativeSettings(fileId);
  if (local) {
    frameSettingsCache.set(fileId, local);
    return local;
  }
  try {
    const rawSidecar = await invoke<string | null>('load_negative_sidecar', { fileId });
    if (rawSidecar) {
      const parsed: unknown = JSON.parse(rawSidecar);
      if (parsed && typeof parsed === 'object') {
        const rec = parsed as Record<string, unknown>;
        if ((rec.version === 1 || rec.version === 2) && rec.settings && typeof rec.settings === 'object') {
          const clean = sanitizeNegativeSettings(rec.settings);
          frameSettingsCache.set(fileId, clean);
          return clean;
        }
      }
    }
  } catch {
    // Best-effort sidecar lookup; unconverted frames return null.
  }
  frameSettingsCache.set(fileId, null);
  return null;
}

export function computeSettingsSignature(s: NegativeSettings): string {
  const c = s.crop;
  return [
    s.filmBase.join(','),
    s.exposure.toFixed(2),
    s.gamma.toFixed(2),
    Math.round(s.autoBalance),
    s.rgbMidtones.map((v) => v.toFixed(2)).join(','),
    s.quarterTurns,
    s.mirrorX ? 1 : 0,
    s.mirrorY ? 1 : 0,
    s.straighten.toFixed(2),
    c ? `${c.x.toFixed(3)},${c.y.toFixed(3)},${c.w.toFixed(3)},${c.h.toFixed(3)}` : '-',
    s.colorMode ?? 'classic',
    s.conversionMode ?? '',
    s.filmProfileId ?? '',
    s.baseSource ?? '',
    s.shadesOfGrayStrength ?? '',
    s.zoneStrength ?? '',
    s.zoneGrid ?? '',
    s.densityStrength ?? '',
    s.densityHighlights ?? '',
    s.densityColor ?? '',
    s.rawChannelBalance ?? '',
    s.rawToneStrength ?? '',
    s.useMotifBox ? 1 : 0,
    s.excludeTopBox ? 1 : 0,
    s.rollCheck ? 1 : 0,
    s.decodeSpace ?? '',
    s.outputColor ?? '',
  ].join('|');
}

function srgbTupleToLinear(rgb: readonly [number, number, number]): [number, number, number] {
  return rgb.map((v) => {
    const s = Math.max(0, Math.min(1, v / 255));
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  }) as [number, number, number];
}

export function buildPipelineInputFromSettings(
  src: ImageData,
  lin: ReturnType<typeof srgbImageDataToLinearRgb> | null,
  surface: ReturnType<typeof createGeometryWorkSurface>,
  settings: NegativeSettings,
  flatFieldKey?: string,
): RenderPositivePipelineInput {
  const colorMode = settings.colorMode ?? 'classic';
  const conversionMode =
    settings.conversionMode ?? (colorMode === 'rawlinear' ? 'physics' : 'auto');
  const decodeSpace = settings.decodeSpace === 'raw-neutral' ? 'raw-neutral' : 'srgb-cam';
  const outputColor = colorMode === 'rawlinear' && settings.outputColor === 'rec2020' ? 'rec2020' : 'srgb';
  const ccMatrix = loadSavedColorCheckerMatrix({
    decodeSpace,
    filmStockId: settings.filmProfileId ?? '__unknown__',
  });
  const flatField = flatFieldKey ? loadSavedFlatField() : null;
  const filmBaseLinear = settings.filmBaseLinear ?? srgbTupleToLinear(settings.filmBase);
  return {
    src,
    lin,
    surface,
    filmBase: settings.filmBase,
    filmBaseLinear,
    baseSource: settings.baseSource ?? 'sampled',
    colorMode,
    conversionMode,
    filmProfileId: settings.filmProfileId,
    exposure: settings.exposure,
    gamma: settings.gamma,
    autoBalance: settings.autoBalance,
    channelBalanceRaw: settings.rawChannelBalance ?? 0,
    rawToneCheck: settings.rawToneCheck ?? false,
    rawToneStrength: settings.rawToneStrength ?? 50,
    rawRoiCheck: settings.rawRoiCheck ?? true,
    useMotifBox: settings.useMotifBox ?? true,
    excludeTopBox: settings.excludeTopBox ?? false,
    rollCheck: settings.rollCheck ?? false,
    densityStrength: settings.densityStrength ?? 100,
    densityHighlights: settings.densityHighlights ?? 100,
    densityColor: settings.densityColor ?? 0,
    rgbMidtones: settings.rgbMidtones,
    geometry: {
      quarterTurns: settings.quarterTurns,
      mirrorX: settings.mirrorX,
      mirrorY: settings.mirrorY,
      straighten: settings.straighten,
    },
    cropMode: settings.crop ? 'visual' : 'auto',
    visualRect: settings.crop ? { ...settings.crop } : null,
    insetPct: 4,
    spots: settings.healSpots,
    flatField,
    neutralPair: isValidNeutralPair(settings.neutralPair) ? settings.neutralPair : null,
    lockedAnchors: settings.lockedAnchors ?? null,
    shadesOfGrayStrength: settings.shadesOfGrayStrength !== undefined ? settings.shadesOfGrayStrength / 100 : 0.7,
    zoneStrength: settings.zoneStrength !== undefined ? settings.zoneStrength / 100 : 0.45,
    zoneGrid: settings.zoneGrid ?? '8x6',
    colorCheckerMatrix: ccMatrix,
    outputColor,
  };
}

/** Captures a fast scaled JPEG thumbnail from the currently open rendered canvas. */
export function captureCanvasThumbDataUrl(canvas: HTMLCanvasElement, maxDim = 160): string | null {
  if (!canvas || canvas.width < 1 || canvas.height < 1) return null;
  const scale = Math.min(1, maxDim / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale));
  const h = Math.max(1, Math.round(canvas.height * scale));
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(canvas, 0, 0, w, h);
  return out.toDataURL('image/jpeg', 0.85);
}

function loadThumbImage(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Failed to load thumbnail'));
    img.src = url;
  });
}

/**
 * Renders a small (<= 160 px) positive preview thumbnail for the film-roll strip
 * from a frame's cached preview URL + saved conversion settings, cached by signature.
 */
export async function renderPositiveRollThumb(
  fileId: number,
  thumbUrl: string,
  settings: NegativeSettings,
  maxDim = 160,
): Promise<string | null> {
  const sig = computeSettingsSignature(settings);
  const cached = positiveThumbCache.get(fileId);
  if (cached && cached.sig === sig) {
    return cached.url;
  }
  const img = await loadThumbImage(thumbUrl);
  const natW = img.naturalWidth || img.width;
  const natH = img.naturalHeight || img.height;
  if (natW < 1 || natH < 1) return null;
  const scale = Math.min(1, maxDim / Math.max(natW, natH));
  const w = Math.max(1, Math.round(natW * scale));
  const h = Math.max(1, Math.round(natH * scale));
  const tmpCanvas = document.createElement('canvas');
  tmpCanvas.width = w;
  tmpCanvas.height = h;
  const ctx = tmpCanvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0, w, h);
  const srcData = ctx.getImageData(0, 0, w, h);
  const surface = createGeometryWorkSurface();
  try {
    const lin = settings.colorMode === 'rawlinear' ? srgbImageDataToLinearRgb(srcData) : null;
    const pipeInput = buildPipelineInputFromSettings(srcData, lin, surface, settings);
    const converted = renderPositiveImageData(pipeInput);
    const outC = renderGeometryAndCropToCanvas(
      surface,
      converted,
      pipeInput.geometry,
      pipeInput.cropMode,
      pipeInput.visualRect,
      pipeInput.insetPct,
    );
    const url = outC.toDataURL('image/jpeg', 0.85);
    positiveThumbCache.set(fileId, { sig, url });
    return url;
  } finally {
    surface.release();
  }
}

const yieldTick = (): Promise<void> => new Promise((r) => window.setTimeout(r, 0));

/** Headlessly decodes and converts a single frame at full resolution into a PNG Blob for Library saving. */
export async function renderHeadlessPositivePngCopy(
  fileId: number,
  fileName: string,
  settings: NegativeSettings,
  onProgress?: SaveProgressFn,
): Promise<{ blob: Blob; width: number; height: number }> {
  const isRaw = isRawNegativeFileName(fileName);
  const useRawLinear = isRaw && (settings.colorMode ?? 'classic') === 'rawlinear';
  const rawWb = useRawLinear && settings.decodeSpace === 'raw-neutral' ? 2 : 0;
  const rawOutputColor = useRawLinear && settings.outputColor === 'rec2020' ? 1 : 0;
  onProgress?.(10, t('neg.saveQ.loading'));
  await yieldTick();
  const decoded = parsePreview(
    await api.loadExportSource(fileId, MAX_COPY_LONG_EDGE, 0, rawWb, rawOutputColor),
  );
  const width = decoded.width, height = decoded.height;
  if (width < 1 || height < 1 || width * height > MAX_COPY_PIXELS) {
    throw new Error(t('neg.badExportSize'));
  }
  onProgress?.(30, t('neg.saveQ.converting'));
  await yieldTick();
  const { lin: linData, bytes } = decodeHalfFloatPreview(decoded.data, width, height);
  const fullSrc = makeImageDataCompat(bytes, width, height);
  const fullLin = { width, height, data: linData };
  const surface = createGeometryWorkSurface();
  try {
    const pipeInput = buildPipelineInputFromSettings(fullSrc, fullLin, surface, settings);
    const converted = renderPositiveImageData(pipeInput);
    onProgress?.(72, t('neg.saveQ.encoding'));
    await yieldTick();
    const outC = renderGeometryAndCropToCanvas(
      surface,
      converted,
      pipeInput.geometry,
      pipeInput.cropMode,
      pipeInput.visualRect,
      pipeInput.insetPct,
    );
    const blob = await canvasToPngBlob(outC);
    return { blob, width: outC.width, height: outC.height };
  } finally {
    surface.release();
  }
}

export type NegativeLibraryCopyFormat = 'png' | 'jpeg' | 'tiff16';
const LIBRARY_COPY_FORMAT_KEY = 'kornrom.neg.libraryCopyFormat.v1';

export function getNegativeLibraryCopyFormat(): NegativeLibraryCopyFormat {
  try {
    const v = localStorage.getItem(LIBRARY_COPY_FORMAT_KEY);
    if (v === 'jpeg' || v === 'tiff16' || v === 'png') return v;
  } catch {
    // Ignore restricted storage environments.
  }
  return 'png';
}

export function setNegativeLibraryCopyFormat(fmt: NegativeLibraryCopyFormat): void {
  try {
    localStorage.setItem(LIBRARY_COPY_FORMAT_KEY, fmt);
  } catch {
    // Ignore restricted storage environments.
  }
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent('kornrom:negative-copy-format-changed', { detail: { format: fmt } }));
  }
}

/** Uploads rendered PNG bytes to Rust backend in the chosen archival/compact format and registers the file. */
export async function saveRenderedBlobToLibrary(
  fileId: number,
  blob: Blob,
  format: NegativeLibraryCopyFormat = getNegativeLibraryCopyFormat(),
  onProgress?: SaveProgressFn,
): Promise<{ path: string; registered: boolean }> {
  onProgress?.(88, t('neg.saveQ.writing'));
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const path = await invoke<string>('save_negative_copy', bytes, {
    headers: { 'x-file-id': String(fileId), 'x-format': format },
  });
  let registered = false;
  try {
    await invoke<Record<string, unknown>>('register_negative_copy', { path });
    registered = true;
  } catch {
    // Fallback handled by library scan on save-event listener.
  }
  window.dispatchEvent(new CustomEvent('kornrom:negative-copy-saved', { detail: { path, registered } }));
  return { path, registered };
}

/** Saves a converted positive copy for `fileId` directly into the Library in the chosen format. */
export async function saveHeadlessPositiveCopyToLibrary(
  fileId: number,
  fileName: string,
  settings: NegativeSettings,
  onProgress?: SaveProgressFn,
  format: NegativeLibraryCopyFormat = getNegativeLibraryCopyFormat(),
): Promise<{ path: string; width: number; height: number; registered: boolean }> {
  const { blob, width, height } = await renderHeadlessPositivePngCopy(fileId, fileName, settings, onProgress);
  const { path, registered } = await saveRenderedBlobToLibrary(fileId, blob, format, onProgress);
  return { path, width, height, registered };
}
