// Lazy 2048px KRP1 preview decoder & bounded LRU cache for CompareView and ReviewMode.
import { api, type FileEntry } from "../api";
import { parsePreview } from "../develop/previewData";
import { getLocale, type Locale } from "../i18n";

export const HIGH_RES_PREVIEW_SIZE = 2048;
export const HIGH_RES_CACHE_LIMIT = 4;
export const HIGH_RES_MAX_CONCURRENT = 2;

export type HighResStatus = "thumb" | "loading" | "hd";

export interface HighResPreview {
  fileId: number;
  width: number;
  height: number;
  bitmap: ImageBitmap;
}

export interface HighResCacheOptions {
  maxEntries?: number;
  maxConcurrent?: number;
  loadPreview?: (fileId: number, maxSize: number) => Promise<ArrayBuffer>;
  createBitmap?: (image: ImageData) => Promise<ImageBitmap>;
}

/** Convert IEEE 754 binary16 bit pattern from KRP1 to a JavaScript number. */
function float16ToNumber(bits: number): number {
  const sign = bits & 0x8000 ? -1 : 1;
  const exponent = (bits >>> 10) & 0x1f;
  const fraction = bits & 0x03ff;
  if (exponent === 0) return sign * 2 ** -14 * (fraction / 1024);
  if (exponent === 31) return fraction === 0 ? sign * Infinity : NaN;
  return sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
}

let f16ToSrgbLut: Uint8Array | null = null;

function getFloat16ToSrgbLut(): Uint8Array {
  if (f16ToSrgbLut) return f16ToSrgbLut;
  const lut = new Uint8Array(65536);
  for (let bits = 0; bits < 65536; bits++) {
    const lin = float16ToNumber(bits);
    if (!Number.isFinite(lin) || lin <= 0) {
      lut[bits] = 0;
    } else if (lin >= 1) {
      lut[bits] = 255;
    } else {
      const srgb = lin <= 0.0031308 ? lin * 12.92 : 1.055 * Math.pow(lin, 1 / 2.4) - 0.055;
      lut[bits] = Math.round(srgb * 255);
    }
  }
  f16ToSrgbLut = lut;
  return lut;
}

function makeImageData(bytes: Uint8ClampedArray<ArrayBuffer>, width: number, height: number): ImageData {
  if (typeof ImageData !== "undefined") return new ImageData(bytes, width, height);
  return { data: bytes, width, height, colorSpace: "srgb" } as unknown as ImageData;
}

/** Decode a KRP1 RGBA16F preview buffer directly into 8-bit sRGB ImageData. */
export function decodeKrp1ToImageData(buf: ArrayBuffer): ImageData {
  const preview = parsePreview(buf);
  const { width, height, data } = preview;
  const pixelCount = width * height;
  const bytes = new Uint8ClampedArray(pixelCount * 4);
  const lut = getFloat16ToSrgbLut();
  for (let i = 0; i < pixelCount; i++) {
    const p = i * 4;
    bytes[p] = lut[data[p]!]!;
    bytes[p + 1] = lut[data[p + 1]!]!;
    bytes[p + 2] = lut[data[p + 2]!]!;
    bytes[p + 3] = 255;
  }
  return makeImageData(bytes, width, height);
}

/** Format concise corner status pill text and localized tooltip for nb/en/se. */
export function formatHighResPill(
  status: HighResStatus,
  longEdge?: number,
  locale: Locale = getLocale(),
): { text: string; title: string } {
  if (status === "loading") {
    const title =
      locale === "nb"
        ? "Laster skarp 2048 px-forhåndsvisning…"
        : locale === "se"
          ? "Viežžá čielga 2048 px ovdačájeheami…"
          : "Loading sharp 2048 px preview…";
    return { text: "HD…", title };
  }
  if (status === "hd") {
    const px = longEdge && longEdge >= 1024 ? Math.round(longEdge) : HIGH_RES_PREVIEW_SIZE;
    const title =
      locale === "nb"
        ? `Skarp forhåndsvisning (${px} px)`
        : locale === "se"
          ? `Čielga ovdačájehus (${px} px)`
          : `Sharp preview (${px} px)`;
    return { text: `${px} px`, title };
  }
  const title =
    locale === "nb"
      ? "Miniatyrvisning (512 px). Zoom inn for 2048 px"
      : locale === "se"
        ? "Unna govvaš (512 px). Stuorit oaidnit 2048 px"
        : "Thumbnail preview (512 px). Zoom in for 2048 px";
  return { text: "512 px", title };
}

/** Style a subtle corner status pill without requiring stylesheet edits. */
export function createStatusPill(): HTMLSpanElement {
  const pill = document.createElement("span");
  pill.style.position = "absolute";
  pill.style.right = "8px";
  pill.style.bottom = "8px";
  pill.style.zIndex = "2";
  pill.style.padding = "2px 7px";
  pill.style.borderRadius = "999px";
  pill.style.fontSize = "11px";
  pill.style.lineHeight = "1.4";
  pill.style.fontVariantNumeric = "tabular-nums";
  pill.style.pointerEvents = "none";
  pill.style.background = "rgba(16, 16, 18, 0.72)";
  pill.style.border = "1px solid rgba(255, 255, 255, 0.14)";
  pill.style.color = "#d4d4d4";
  applyStatusPill(pill, "thumb");
  return pill;
}

export function applyStatusPill(pill: HTMLElement, status: HighResStatus, longEdge?: number): void {
  const { text, title } = formatHighResPill(status, longEdge);
  pill.textContent = text;
  pill.title = title;
  pill.dataset.resState = status;
  if (status === "hd") {
    pill.style.color = "#c8ffda";
    pill.style.borderColor = "rgba(61, 255, 127, 0.4)";
  } else if (status === "loading") {
    pill.style.color = "#f0d7ae";
    pill.style.borderColor = "rgba(201, 162, 107, 0.45)";
  } else {
    pill.style.color = "#d4d4d4";
    pill.style.borderColor = "rgba(255, 255, 255, 0.14)";
  }
}

function safeCloseBitmap(bitmap: ImageBitmap | null | undefined): void {
  if (!bitmap || typeof bitmap.close !== "function") return;
  try {
    bitmap.close();
  } catch {
    // Ignore already-closed bitmaps during teardown.
  }
}

interface QueuedWaiter {
  resolve: (granted: boolean) => void;
  cleanupAbort?: () => void;
}

interface InFlightEntry {
  promise: Promise<HighResPreview | null>;
  waiters: number;
  controller: AbortController;
}

export class HighResPreviewCache {
  private readonly maxEntries: number;
  private readonly maxConcurrent: number;
  private readonly fetchPreview: (fileId: number, maxSize: number) => Promise<ArrayBuffer>;
  private readonly toBitmap: ((image: ImageData) => Promise<ImageBitmap>) | null;

  private readonly cache = new Map<number, HighResPreview>();
  private readonly inFlight = new Map<number, InFlightEntry>();
  private readonly queue: QueuedWaiter[] = [];
  private activeCount = 0;
  private generation = 0;

  constructor(options: HighResCacheOptions = {}) {
    this.maxEntries = Math.max(1, options.maxEntries ?? HIGH_RES_CACHE_LIMIT);
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? HIGH_RES_MAX_CONCURRENT);
    this.fetchPreview = options.loadPreview ?? ((id, size) => api.loadPreview(id, size));
    this.toBitmap =
      options.createBitmap ??
      (typeof createImageBitmap === "function" ? (img) => createImageBitmap(img) : null);
  }

  get size(): number {
    return this.cache.size;
  }

  get inFlightCount(): number {
    return this.activeCount;
  }

  getCached(fileId: number): HighResPreview | undefined {
    const hit = this.cache.get(fileId);
    if (!hit) return undefined;
    // Refresh LRU order.
    this.cache.delete(fileId);
    this.cache.set(fileId, hit);
    return hit;
  }

  async load(file: Pick<FileEntry, "id">, signal?: AbortSignal): Promise<HighResPreview | null> {
    if (!file || !Number.isFinite(file.id) || file.id <= 0) return null;
    if (signal?.aborted) return null;

    const cached = this.getCached(file.id);
    if (cached) return cached;

    const existing = this.inFlight.get(file.id);
    if (existing) {
      return this.awaitInFlight(existing, signal);
    }

    if (!this.toBitmap) return null;

    const gen = this.generation;
    const controller = new AbortController();
    const entry: InFlightEntry = {
      waiters: 0,
      controller,
      promise: Promise.resolve(null),
    };
    entry.promise = this.runLoad(file.id, gen, controller.signal).finally(() => {
      if (this.inFlight.get(file.id) === entry) {
        this.inFlight.delete(file.id);
      }
    });
    this.inFlight.set(file.id, entry);
    return this.awaitInFlight(entry, signal);
  }

  dispose(): void {
    this.generation++;
    while (this.queue.length > 0) {
      const item = this.queue.shift()!;
      item.cleanupAbort?.();
      item.resolve(false);
    }
    for (const entry of this.inFlight.values()) {
      entry.controller.abort();
    }
    this.inFlight.clear();
    for (const preview of this.cache.values()) {
      safeCloseBitmap(preview.bitmap);
    }
    this.cache.clear();
  }

  private awaitInFlight(entry: InFlightEntry, signal?: AbortSignal): Promise<HighResPreview | null> {
    if (signal?.aborted) return Promise.resolve(null);
    entry.waiters++;
    return new Promise<HighResPreview | null>((resolve) => {
      let settled = false;
      const finish = (val: HighResPreview | null): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener("abort", onAbort);
        resolve(val);
      };
      const onAbort = (): void => {
        entry.waiters = Math.max(0, entry.waiters - 1);
        if (entry.waiters === 0) {
          entry.controller.abort();
        }
        finish(null);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      entry.promise.then(
        (res) => finish(signal?.aborted ? null : res),
        () => finish(null),
      );
    });
  }

  private async acquireSlot(gen: number, signal: AbortSignal): Promise<boolean> {
    if (signal.aborted || gen !== this.generation) return false;
    if (this.activeCount < this.maxConcurrent) {
      this.activeCount++;
      return true;
    }
    return new Promise<boolean>((resolve) => {
      const waiter: QueuedWaiter = { resolve };
      const onAbort = (): void => {
        const idx = this.queue.indexOf(waiter);
        if (idx >= 0) this.queue.splice(idx, 1);
        resolve(false);
      };
      waiter.cleanupAbort = () => signal.removeEventListener("abort", onAbort);
      signal.addEventListener("abort", onAbort, { once: true });
      this.queue.push(waiter);
    });
  }

  private releaseSlot(): void {
    this.activeCount = Math.max(0, this.activeCount - 1);
    while (this.queue.length > 0 && this.activeCount < this.maxConcurrent) {
      const next = this.queue.shift()!;
      next.cleanupAbort?.();
      this.activeCount++;
      next.resolve(true);
    }
  }

  private async runLoad(fileId: number, gen: number, signal: AbortSignal): Promise<HighResPreview | null> {
    const acquired = await this.acquireSlot(gen, signal);
    if (!acquired) return null;

    let bitmap: ImageBitmap | null = null;
    try {
      if (signal.aborted || gen !== this.generation) return null;
      const buf = await this.fetchPreview(fileId, HIGH_RES_PREVIEW_SIZE);
      if (signal.aborted || gen !== this.generation) return null;

      const imageData = decodeKrp1ToImageData(buf);
      if (signal.aborted || gen !== this.generation || !this.toBitmap) return null;

      bitmap = await this.toBitmap(imageData);
      if (!bitmap) return null;

      if (signal.aborted || gen !== this.generation) {
        safeCloseBitmap(bitmap);
        bitmap = null;
        return null;
      }

      const result: HighResPreview = {
        fileId,
        width: imageData.width,
        height: imageData.height,
        bitmap,
      };
      this.putCache(result);
      bitmap = null; // Owned by cache now.
      return result;
    } catch {
      safeCloseBitmap(bitmap);
      return null;
    } finally {
      this.releaseSlot();
    }
  }

  private putCache(entry: HighResPreview): void {
    const existing = this.cache.get(entry.fileId);
    if (existing) {
      this.cache.delete(entry.fileId);
      if (existing.bitmap !== entry.bitmap) safeCloseBitmap(existing.bitmap);
    }
    this.cache.set(entry.fileId, entry);
    while (this.cache.size > this.maxEntries) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = this.cache.get(oldestKey);
      this.cache.delete(oldestKey);
      safeCloseBitmap(oldest?.bitmap);
    }
  }
}
