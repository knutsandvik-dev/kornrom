// PROD-04: lazy 2048px inspection tests for highResPreview, CompareView & ReviewMode.
// Runs in plain Node using a lightweight DOM + Canvas/ImageBitmap shim.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/* eslint-disable @typescript-eslint/no-explicit-any */
const dom = vi.hoisted(() => {
  type Listener = (ev: any) => void;

  class FakeClassList {
    private set = new Set<string>();
    syncFromString(v: string): void {
      this.set = new Set(v.split(/\s+/).filter(Boolean));
    }
    add(...tokens: string[]): void { tokens.forEach((t) => this.set.add(t)); }
    remove(...tokens: string[]): void { tokens.forEach((t) => this.set.delete(t)); }
    toggle(token: string, force?: boolean): boolean {
      if (force === undefined) {
        if (this.set.has(token)) { this.set.delete(token); return false; }
        this.set.add(token); return true;
      }
      if (force) this.set.add(token); else this.set.delete(token);
      return force;
    }
    contains(token: string): boolean { return this.set.has(token); }
    toString(): string { return [...this.set].join(" "); }
  }

  class FakeElement {
    [key: string]: any;
    tagName: string;
    childNodes: any[] = [];
    parentElement: any = null;
    attrs = new Map<string, string>();
    dataset: Record<string, string> = {};
    listeners = new Map<string, Listener[]>();
    style: Record<string, any> = {
      setProperty() {},
      removeProperty() {},
      getPropertyValue() { return ""; },
    };
    classList: FakeClassList;
    hidden = false;
    disabled = false;
    open = false;
    type = "";
    value = "";
    checked = false;
    title = "";
    alt = "";
    src = "";
    draggable = true;
    crossOrigin: string | null = null;
    width = 0;
    height = 0;
    naturalWidth = 512;
    naturalHeight = 341;
    complete = true;
    private _text = "";

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
      this.classList = new FakeClassList();
    }

    get className(): string { return this.classList.toString(); }
    set className(v: string) { this.classList.syncFromString(v); }

    get textContent(): string { return this._text; }
    set textContent(v: string) { this._text = String(v); }

    setAttribute(k: string, v: string): void { this.attrs.set(k, String(v)); }
    getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }

    append(...nodes: any[]): void {
      for (const n of nodes) {
        if (n && typeof n === "object" && "parentElement" in n) {
          n.parentElement = this;
        }
        this.childNodes.push(n);
      }
    }

    replaceChildren(...nodes: any[]): void {
      for (const old of this.childNodes) {
        if (old && typeof old === "object" && "parentElement" in old) old.parentElement = null;
      }
      this.childNodes = [];
      this.append(...nodes);
    }

    addEventListener(type: string, fn: Listener): void {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }

    removeEventListener(type: string, fn: Listener): void {
      const list = this.listeners.get(type);
      if (!list) return;
      this.listeners.set(type, list.filter((x) => x !== fn));
    }

    dispatchEvent(ev: any): boolean {
      const event = ev && typeof ev === "object" ? ev : { type: String(ev) };
      if (!event.target) event.target = this;
      if (typeof event.preventDefault !== "function") event.preventDefault = () => {};
      if (typeof event.stopPropagation !== "function") event.stopPropagation = () => {};
      for (const fn of [...(this.listeners.get(event.type) ?? [])]) {
        fn.call(this, event);
      }
      return true;
    }

    click(): void {
      this.dispatchEvent({ type: "click", target: this, preventDefault() {}, stopPropagation() {} });
    }

    showModal(): void { this.open = true; }
    close(): void {
      const wasOpen = this.open;
      this.open = false;
      if (wasOpen) this.dispatchEvent({ type: "close", target: this });
    }

    closest(sel: string): FakeElement | null {
      const tag = sel.startsWith(".") ? null : sel.toLowerCase();
      const cls = sel.startsWith(".") ? sel.slice(1) : null;
      let cur: FakeElement | null = this;
      while (cur) {
        if (tag && cur.tagName.toLowerCase() === tag) return cur;
        if (cls && cur.classList.contains(cls)) return cur;
        cur = cur.parentElement;
      }
      return null;
    }

    querySelectorAll(sel: string): FakeElement[] {
      const out: FakeElement[] = [];
      const cls = sel.startsWith(".") ? sel.slice(1) : null;
      const walk = (node: FakeElement): void => {
        for (const ch of node.childNodes) {
          if (ch instanceof FakeElement) {
            if (cls ? ch.classList.contains(cls) : ch.tagName.toLowerCase() === sel.toLowerCase()) {
              out.push(ch);
            }
            walk(ch);
          }
        }
      };
      walk(this);
      return out;
    }

    querySelector(sel: string): FakeElement | null {
      return this.querySelectorAll(sel)[0] ?? null;
    }

    getBoundingClientRect(): { width: number; height: number; top: number; left: number; right: number; bottom: number } {
      const w = this.width || this.naturalWidth || 512;
      const h = this.height || this.naturalHeight || 341;
      return { width: w, height: h, top: 0, left: 0, right: w, bottom: h };
    }

    setPointerCapture(): void {}
    releasePointerCapture(): void {}
    hasPointerCapture(): boolean { return false; }

    getContext(kind: string): any {
      if (this.tagName !== "CANVAS" || kind !== "2d") return null;
      const self = this;
      return {
        drawImage: vi.fn(),
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
        createImageData: (w: number, h: number) => ({
          data: new Uint8ClampedArray(w * h * 4),
          width: w,
          height: h,
        }),
        putImageData: vi.fn(() => {
          void self;
        }),
      };
    }
  }

  class FakeInputElement extends FakeElement {}
  class FakeTextAreaElement extends FakeElement {}
  class FakeSelectElement extends FakeElement {}
  class FakeCanvasElement extends FakeElement {}
  class FakeImageElement extends FakeElement {}

  const body = new FakeElement("body");
  const documentElement = new FakeElement("html");
  const doc = {
    body,
    documentElement,
    createElement: (tag: string) => {
      switch (tag.toLowerCase()) {
        case "input": return new FakeInputElement(tag);
        case "textarea": return new FakeTextAreaElement(tag);
        case "select": return new FakeSelectElement(tag);
        case "canvas": return new FakeCanvasElement(tag);
        case "img": return new FakeImageElement(tag);
        default: return new FakeElement(tag);
      }
    },
    createTextNode: (text: string) => ({ textContent: text }),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
  };

  (globalThis as any).document = doc;
  (globalThis as any).HTMLElement = FakeElement;
  (globalThis as any).HTMLInputElement = FakeInputElement;
  (globalThis as any).HTMLTextAreaElement = FakeTextAreaElement;
  (globalThis as any).HTMLSelectElement = FakeSelectElement;
  (globalThis as any).HTMLCanvasElement = FakeCanvasElement;
  (globalThis as any).HTMLImageElement = FakeImageElement;

  if (typeof globalThis.ImageData === "undefined") {
    (globalThis as any).ImageData = class {
      data: Uint8ClampedArray;
      width: number;
      height: number;
      constructor(data: Uint8ClampedArray, width: number, height: number) {
        this.data = data;
        this.width = width;
        this.height = height;
      }
    };
  }

  return { doc, body, FakeElement };
});

const apiMocks = vi.hoisted(() => ({
  loadPreview: vi.fn<(fileId: number, maxSize: number) => Promise<ArrayBuffer>>(),
  setFileMarks: vi.fn(),
  cullingAnalyzeFiles: vi.fn(),
}));

vi.mock("../../api", () => ({
  api: {
    loadPreview: apiMocks.loadPreview,
    setFileMarks: apiMocks.setFileMarks,
  },
  thumbUrl: (f: { id: number; mtime: number }) => `thumb://${f.id}?v=${f.mtime}`,
  cullingAnalyzeFiles: apiMocks.cullingAnalyzeFiles,
}));

import { CompareView } from "../compareView";
import { ReviewMode } from "../reviewMode";
import {
  HighResPreviewCache,
  decodeKrp1ToImageData,
  formatHighResPill,
} from "../highResPreview";
import type { FileEntry } from "../../api";

function makeKrp1Buffer(width: number, height: number, r16 = 0x3c00, g16 = 0x3400, b16 = 0x0000): ArrayBuffer {
  const headerLen = 16;
  const buf = new ArrayBuffer(headerLen + width * height * 8);
  const dv = new DataView(buf);
  dv.setUint8(0, "K".charCodeAt(0));
  dv.setUint8(1, "R".charCodeAt(0));
  dv.setUint8(2, "P".charCodeAt(0));
  dv.setUint8(3, "1".charCodeAt(0));
  dv.setUint32(4, width, true);
  dv.setUint32(8, height, true);
  dv.setUint32(12, 1, true);
  const px = new Uint16Array(buf, headerLen);
  for (let i = 0; i < width * height; i++) {
    const p = i * 4;
    px[p] = r16;
    px[p + 1] = g16;
    px[p + 2] = b16;
    px[p + 3] = 0x3c00;
  }
  return buf;
}

function makeFile(id: number, overrides: Partial<FileEntry> = {}): FileEntry {
  return {
    id,
    fileName: `IMG_${id}.RAF`,
    folder: "2026",
    mtime: 1000 + id,
    capturedAt: 1000 + id,
    width: 4000,
    height: 3000,
    camera: "X-T5",
    hasEdit: false,
    rating: 0,
    flag: 0,
    label: "",
    keywords: [],
    ...overrides,
  };
}

function flushMicrotasks(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("PROD-04: highResPreview, CompareView & ReviewMode lazy 2048px inspection", () => {
  let createdBitmaps: Array<{ width: number; height: number; close: ReturnType<typeof vi.fn> }>;

  beforeEach(() => {
    dom.body.replaceChildren();
    createdBitmaps = [];
    apiMocks.loadPreview.mockReset();
    apiMocks.setFileMarks.mockReset();
    apiMocks.cullingAnalyzeFiles.mockReset();
    apiMocks.cullingAnalyzeFiles.mockResolvedValue({ scores: [] });
    apiMocks.setFileMarks.mockImplementation(async (ids: number[], patch: any) => ({
      files: ids.map((id) => ({
        id,
        rating: patch.rating ?? 0,
        flag: patch.flag ?? 0,
        label: patch.label ?? "",
      })),
      warnings: [],
    }));
    (globalThis as any).createImageBitmap = vi.fn(async (img: ImageData) => {
      const bmp = { width: img.width, height: img.height, close: vi.fn() };
      createdBitmaps.push(bmp);
      return bmp as unknown as ImageBitmap;
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("decodes KRP1 half-float RGBA16F into 8-bit sRGB ImageData and formats nb/en/se pills", () => {
    // 0x3c00 = 1.0 -> 255, 0x3400 = 0.25 -> ~137 sRGB, 0x0000 = 0.0 -> 0
    const buf = makeKrp1Buffer(4, 2, 0x3c00, 0x3400, 0x0000);
    const img = decodeKrp1ToImageData(buf);
    expect(img.width).toBe(4);
    expect(img.height).toBe(2);
    expect(img.data[0]).toBe(255);
    expect(img.data[1]).toBe(137);
    expect(img.data[2]).toBe(0);
    expect(img.data[3]).toBe(255);

    expect(formatHighResPill("thumb", undefined, "nb").text).toBe("512 px");
    expect(formatHighResPill("loading", undefined, "en").text).toBe("HD…");
    expect(formatHighResPill("hd", 2048, "se").text).toBe("2048 px");
  });

  it("limits concurrent decodes to max 2, deduplicates cache hits, evicts LRU > 4, and closes all bitmaps on dispose()", async () => {
    let active = 0;
    let peakActive = 0;
    const deferreds = new Map<number, (buf: ArrayBuffer) => void>();

    apiMocks.loadPreview.mockImplementation(
      (fileId: number) =>
        new Promise<ArrayBuffer>((resolve) => {
          active++;
          peakActive = Math.max(peakActive, active);
          deferreds.set(fileId, (buf) => {
            active--;
            resolve(buf);
          });
        }),
    );

    const cache = new HighResPreviewCache({ maxEntries: 4, maxConcurrent: 2 });
    const p1 = cache.load({ id: 1 });
    const p2 = cache.load({ id: 2 });
    const p3 = cache.load({ id: 3 });
    const p4 = cache.load({ id: 4 });

    await flushMicrotasks();
    // Only 2 in flight at once; 3 and 4 stay queued.
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(2);
    expect(peakActive).toBe(2);

    deferreds.get(1)!(makeKrp1Buffer(2048, 1365));
    await flushMicrotasks();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(3);

    deferreds.get(2)!(makeKrp1Buffer(2048, 1365));
    await flushMicrotasks();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(4);

    deferreds.get(3)!(makeKrp1Buffer(2048, 1365));
    deferreds.get(4)!(makeKrp1Buffer(2048, 1365));
    await Promise.all([p1, p2, p3, p4]);

    expect(cache.size).toBe(4);
    expect(peakActive).toBe(2);
    expect(apiMocks.loadPreview).toHaveBeenNthCalledWith(1, 1, 2048);

    // Cache hit does NOT re-fetch.
    const hit = await cache.load({ id: 1 });
    expect(hit?.fileId).toBe(1);
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(4);

    // Loading a 5th entry evicts the LRU entry (#2 since #1 was just touched) and calls close().
    const p5 = cache.load({ id: 5 });
    await flushMicrotasks();
    deferreds.get(5)!(makeKrp1Buffer(2048, 1365));
    await p5;

    expect(cache.size).toBe(4);
    expect(createdBitmaps[1]!.close).toHaveBeenCalledTimes(1);

    // dispose() calls bmp.close() on every remaining cached bitmap.
    cache.dispose();
    expect(cache.size).toBe(0);
    for (const bmp of createdBitmaps) {
      expect(bmp.close).toHaveBeenCalledTimes(1);
    }
  });

  it("cancels queued decodes cleanly when aborted or for invalid/non-catalog file IDs", async () => {
    const cache = new HighResPreviewCache();
    expect(await cache.load({ id: 0 })).toBeNull();
    expect(await cache.load({ id: -5 })).toBeNull();
    expect(apiMocks.loadPreview).not.toHaveBeenCalled();

    const resolvers: Array<(b: ArrayBuffer) => void> = [];
    apiMocks.loadPreview.mockImplementation(
      () => new Promise<ArrayBuffer>((r) => { resolvers.push(r); }),
    );

    const ac = new AbortController();
    const p1 = cache.load({ id: 10 });
    const p2 = cache.load({ id: 11 });
    const p3 = cache.load({ id: 12 }, ac.signal);
    await flushMicrotasks();

    // #12 is still in queue; aborting prevents loadPreview(12, 2048) from ever firing.
    ac.abort();
    expect(await p3).toBeNull();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(2);

    resolvers.forEach((r) => r(makeKrp1Buffer(16, 16)));
    await Promise.all([p1, p2]);
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(2);
    cache.dispose();
  });

  it("CompareView makes 0 loadPreview calls at zoom <= 1.0, fetches 2048px on zoom > 1.0 with max 2 concurrent, and closes bitmaps on close()", async () => {
    let active = 0;
    let peakActive = 0;
    const resolvers: Array<(b: ArrayBuffer) => void> = [];
    apiMocks.loadPreview.mockImplementation(
      () =>
        new Promise<ArrayBuffer>((resolve) => {
          active++;
          peakActive = Math.max(peakActive, active);
          resolvers.push((buf) => {
            active--;
            resolve(buf);
          });
        }),
    );

    const cv = new CompareView({ updated: vi.fn(), status: vi.fn() });
    const files = [makeFile(101), makeFile(102), makeFile(103), makeFile(104)];
    cv.open(files);

    // Zero initial wait: thumbnails rendered immediately, 0 loadPreview calls.
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(0);
    const dialog = dom.body.querySelector(".compare-dialog")!;
    const pills = dialog.querySelectorAll(".compare-stage").map((s) => s.childNodes[2]);
    expect(pills.every((p) => p.textContent === "512 px")).toBe(true);

    // Zoom in via '+' key -> zoom > 1.0 triggers 2048px loads (max 2 concurrent).
    dialog.dispatchEvent({ type: "keydown", key: "+", target: dialog, preventDefault() {} });
    await flushMicrotasks();

    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(2);
    expect(peakActive).toBe(2);
    expect(pills.every((p) => p.textContent === "HD…")).toBe(true);

    // Finish first 2 -> next 2 start.
    resolvers[0]!(makeKrp1Buffer(2048, 1365));
    resolvers[1]!(makeKrp1Buffer(2048, 1365));
    await flushMicrotasks();
    await flushMicrotasks();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(4);

    resolvers[2]!(makeKrp1Buffer(2048, 1365));
    resolvers[3]!(makeKrp1Buffer(2048, 1365));
    await flushMicrotasks();
    await flushMicrotasks();

    expect(peakActive).toBe(2);
    expect(apiMocks.loadPreview).toHaveBeenCalledWith(101, 2048);
    expect(apiMocks.loadPreview).toHaveBeenCalledWith(104, 2048);
    expect(pills.every((p) => p.textContent === "2048 px")).toBe(true);

    // Zooming again uses cached bitmaps without re-fetching.
    dialog.dispatchEvent({ type: "keydown", key: "+", target: dialog, preventDefault() {} });
    await flushMicrotasks();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(4);

    // Closing modal calls bmp.close() on every cached bitmap immediately.
    cv.close();
    expect(createdBitmaps).toHaveLength(4);
    for (const bmp of createdBitmaps) {
      expect(bmp.close).toHaveBeenCalledTimes(1);
    }
  });

  it("ReviewMode makes 0 loadPreview calls at zoom <= 1.0 without peaking, loads 2048px on peaking or zoom > 1.0, keeps keys intact, and disposes on close()", async () => {
    apiMocks.loadPreview.mockImplementation(async () => makeKrp1Buffer(2048, 1365));
    const files = [makeFile(201), makeFile(202)];
    const updated = vi.fn();
    const rm = new ReviewMode({
      files: () => files,
      selected: () => files[0]!,
      updated,
      status: vi.fn(),
      compare: vi.fn(),
    });

    rm.open();
    const dialog = dom.body.querySelector(".kr-review")!;
    const pill = dialog.querySelector(".kr-review-stage")!.childNodes[3];

    // Opens at 512px with 0 loadPreview calls.
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(0);
    expect(pill.textContent).toBe("512 px");

    // Keyboard muscle memory: 1-5, P, X, U, ArrowRight/Left work with 0 loadPreview calls.
    dialog.dispatchEvent({ type: "keydown", key: "ArrowRight", target: dialog, preventDefault() {} });
    await flushMicrotasks();
    dialog.dispatchEvent({ type: "keydown", key: "ArrowLeft", target: dialog, preventDefault() {} });
    await flushMicrotasks();
    dialog.dispatchEvent({ type: "keydown", key: "4", target: dialog, preventDefault() {} });
    await flushMicrotasks();
    // Auto-advance moved to file 202; step back to 201 and test P/X/U.
    dialog.dispatchEvent({ type: "keydown", key: "ArrowLeft", target: dialog, preventDefault() {} });
    dialog.dispatchEvent({ type: "keydown", key: "p", target: dialog, preventDefault() {} });
    await flushMicrotasks();
    expect(apiMocks.setFileMarks).toHaveBeenCalledWith([201], { rating: 4 });
    expect(apiMocks.setFileMarks).toHaveBeenCalledWith([201], { flag: 1 });
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(0);

    // Enable focus peaking ('f') -> fetches 2048px for current image (202).
    dialog.dispatchEvent({ type: "keydown", key: "f", target: dialog, preventDefault() {} });
    await flushMicrotasks();
    await flushMicrotasks();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(1);
    expect(apiMocks.loadPreview).toHaveBeenCalledWith(202, 2048);
    expect(pill.textContent).toBe("2048 px");

    // Disable focus peaking, then zoom in ('+') -> fetches 2048px? No, 202 is cached -> 0 new loadPreview calls!
    dialog.dispatchEvent({ type: "keydown", key: "f", target: dialog, preventDefault() {} });
    dialog.dispatchEvent({ type: "keydown", key: "+", target: dialog, preventDefault() {} });
    await flushMicrotasks();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(1);
    expect(pill.textContent).toBe("2048 px");

    // Step left while zoomed -> fetches 2048px for 201.
    dialog.dispatchEvent({ type: "keydown", key: "ArrowLeft", target: dialog, preventDefault() {} });
    await flushMicrotasks();
    await flushMicrotasks();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(2);
    expect(apiMocks.loadPreview).toHaveBeenLastCalledWith(201, 2048);

    // Close disposes all bitmaps immediately.
    rm.close();
    expect(createdBitmaps).toHaveLength(2);
    for (const bmp of createdBitmaps) {
      expect(bmp.close).toHaveBeenCalledTimes(1);
    }
  });
});
