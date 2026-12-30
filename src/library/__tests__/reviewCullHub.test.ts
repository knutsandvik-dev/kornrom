// PROD-04: unified Review & Cull hub bar, SeriesPicker 2048px upgrade, and CullingDialog card/loupe tests.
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
    removeAttribute(k: string): void { this.attrs.delete(k); }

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

    remove(): void {
      if (!this.parentElement) return;
      this.parentElement.childNodes = this.parentElement.childNodes.filter((c: any) => c !== this);
      this.parentElement = null;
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
        putImageData: vi.fn(),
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
import { openCullingDialog } from "../cullingDialog";
import {
  createReviewCullBar,
  resetReviewCullHub,
} from "../reviewCullHub";
import { ReviewMode } from "../reviewMode";
import { SeriesPicker } from "../seriesPicker";
import { setLocale } from "../../i18n";
import type { FileEntry } from "../../api";

function makeKrp1Buffer(width: number, height: number): ArrayBuffer {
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

describe("PROD-04: unified Review & Cull hub, SeriesPicker 2048px, and CullingDialog upgrades", () => {
  let createdBitmaps: Array<{ width: number; height: number; close: ReturnType<typeof vi.fn> }>;

  beforeEach(() => {
    dom.body.replaceChildren();
    resetReviewCullHub();
    setLocale("en");
    createdBitmaps = [];
    apiMocks.loadPreview.mockReset();
    apiMocks.setFileMarks.mockReset();
    apiMocks.cullingAnalyzeFiles.mockReset();
    apiMocks.cullingAnalyzeFiles.mockResolvedValue({
      bursts: [{ fileIds: [1, 2], spanSeconds: 0.4, sharpestId: 2 }],
      duplicates: [{ fileIds: [1, 2], maxDistance: 2 }],
      scores: [
        { fileId: 1, sharpness: 64 },
        { fileId: 2, sharpness: 88 },
      ],
    });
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
    setLocale("nb");
    vi.restoreAllMocks();
  });

  it("createReviewCullBar renders only provided switchers, tracks aria-pressed, and routes clicks", () => {
    const emptyBar = createReviewCullBar("review", {});
    expect(emptyBar.hidden).toBe(true);
    expect(emptyBar.querySelectorAll("button")).toHaveLength(0);

    const onReview = vi.fn();
    const onCompare = vi.fn();
    const onPair = vi.fn();
    const partialBar = createReviewCullBar("compare", {
      review: onReview,
      compare: onCompare,
      pair: onPair,
    });
    expect(partialBar.hidden).toBe(false);
    const btns = Array.from(partialBar.querySelectorAll("button"));
    expect(btns.map((b) => b.dataset.rcMode)).toEqual(["review", "compare", "pair"]);
    expect(btns[0]!.getAttribute("aria-pressed")).toBe("false");
    expect(btns[1]!.getAttribute("aria-pressed")).toBe("true");
    expect(btns[1]!.classList.contains("is-active")).toBe(true);
    expect(btns[2]!.getAttribute("aria-pressed")).toBe("false");

    // Clicking active button does not re-trigger; clicking inactive triggers callback.
    btns[1]!.click();
    expect(onCompare).not.toHaveBeenCalled();

    btns[0]!.click();
    btns[2]!.click();
    expect(onReview).toHaveBeenCalledTimes(1);
    expect(onPair).toHaveBeenCalledTimes(1);

    // Localized labels work across nb/en/se.
    setLocale("nb");
    const nbBar = createReviewCullBar("cull", { review: vi.fn(), cull: vi.fn() });
    expect(Array.from(nbBar.querySelectorAll("button")).map((b) => b.textContent)).toEqual([
      "Gjennomgang",
      "Serie & Skarphet",
    ]);
  });

  it("switches smoothly across Review <-> Compare <-> Pair Pick <-> Smart Cull via hub bar", async () => {
    const files = [makeFile(10), makeFile(11), makeFile(12)];
    const updated = vi.fn();
    const status = vi.fn();

    const cv = new CompareView({ updated, status });
    const rm = new ReviewMode({
      files: () => files,
      selected: () => files[0]!,
      updated,
      status,
      compare: (a, b) => cv.open([a, b]),
    });
    const sp = new SeriesPicker({
      files: () => files,
      selected: () => files[0]!,
      updated,
      status,
    });
    expect(sp).toBeDefined();

    // Open Review -> all 4 modes appear with Review active.
    rm.open();
    const rmDlg = dom.body.querySelector(".kr-review")!;
    const rmBtns = Array.from(rmDlg.querySelector(".kr-rc-hub")!.querySelectorAll("button"));
    expect(rmBtns.map((b) => b.dataset.rcMode)).toEqual(["review", "compare", "cull", "pair"]);
    expect(rmBtns[0]!.getAttribute("aria-pressed")).toBe("true");

    // Click Compare in Review -> closes Review, opens Compare.
    rmBtns[1]!.click();
    expect(rm.active).toBe(false);
    expect(cv.isOpen).toBe(true);

    const cvDlg = dom.body.querySelector(".compare-dialog")!;
    const cvBtns = cvDlg.querySelectorAll(".kr-rc-btn");
    const cvPairBtn = cvBtns.find((b) => b.dataset.rcMode === "pair")!;
    expect(cvBtns.find((b) => b.dataset.rcMode === "compare")!.getAttribute("aria-pressed")).toBe("true");

    // Click Pair Pick in Compare -> closes Compare, opens SeriesPicker.
    cvPairBtn.click();
    expect(cv.isOpen).toBe(false);
    const spDlg = dom.body.querySelector(".kr-series-picker")!;
    expect(spDlg.open).toBe(true);

    // Click Smart Cull in SeriesPicker -> closes SeriesPicker, opens CullingDialog.
    const spCullBtn = spDlg.querySelectorAll(".kr-rc-btn").find((b) => b.dataset.rcMode === "cull")!;
    spCullBtn.click();
    expect(spDlg.open).toBe(false);
    await flushMicrotasks();

    const cullDlg = dom.body.querySelector(".kr-cull-dlg")!;
    expect(cullDlg.open).toBe(true);
    expect(cullDlg.querySelectorAll(".kr-rc-btn").find((b) => b.dataset.rcMode === "cull")!.getAttribute("aria-pressed")).toBe("true");

    // Click Review in CullingDialog -> closes CullingDialog, re-opens Review.
    const cullRevBtn = cullDlg.querySelector(".kr-rc-hub")!.querySelectorAll(".kr-rc-btn").find((b) => b.dataset.rcMode === "review")!;
    cullRevBtn.click();
    expect(cullDlg.open).toBe(false);
    expect(rm.active).toBe(true);
    rm.close();
  });

  it("SeriesPicker stays at 512px on open, loads 2048px on zoom toggle, aborts on advance, and disposes bitmaps on close()", async () => {
    const deferreds = new Map<number, (buf: ArrayBuffer) => void>();
    apiMocks.loadPreview.mockImplementation(
      (fileId: number) =>
        new Promise<ArrayBuffer>((resolve) => {
          deferreds.set(fileId, resolve);
        }),
    );

    const files = [makeFile(301), makeFile(302), makeFile(303), makeFile(304)];
    const sp = new SeriesPicker({
      files: () => files,
      selected: () => files[0]!,
      updated: vi.fn(),
      status: vi.fn(),
      switchers: {},
    });

    sp.open();
    const dlg = dom.body.querySelector(".kr-series-picker")!;
    expect(dlg.open).toBe(true);
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(0);

    const stages = dlg.querySelectorAll(".kr-series-stage");
    expect(stages).toHaveLength(2);
    expect(stages.every((s) => s.childNodes[2]!.textContent === "512 px")).toBe(true);

    // Toggle zoom via header zoom button -> fetches 2048px for pair [301, 302].
    const zoomBtn = dlg.querySelector(".kr-series-zoom-btn")!;
    expect(zoomBtn.getAttribute("aria-pressed")).toBe("false");
    zoomBtn.click();
    await flushMicrotasks();

    expect(zoomBtn.getAttribute("aria-pressed")).toBe("true");
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(2);
    expect(apiMocks.loadPreview).toHaveBeenCalledWith(301, 2048);
    expect(apiMocks.loadPreview).toHaveBeenCalledWith(302, 2048);
    expect(stages.every((s) => s.childNodes[2]!.textContent === "HD…")).toBe(true);

    deferreds.get(301)!(makeKrp1Buffer(2048, 1365));
    deferreds.get(302)!(makeKrp1Buffer(2048, 1365));
    await flushMicrotasks();
    await flushMicrotasks();

    expect(stages.every((s) => s.childNodes[2]!.textContent === "2048 px")).toBe(true);
    expect(stages.every((s) => s.childNodes[1].hidden === false)).toBe(true);

    // Zoom out to Fit and back in via stage click -> reuses cached bitmaps (0 new fetches).
    zoomBtn.click();
    expect(zoomBtn.getAttribute("aria-pressed")).toBe("false");
    stages[0]!.click();
    await flushMicrotasks();
    expect(zoomBtn.getAttribute("aria-pressed")).toBe("true");
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(2);

    // Advance to next pair [303, 304] -> triggers new 2048px loads while zoomed.
    dlg.dispatchEvent({ type: "keydown", key: "ArrowRight", target: dlg, preventDefault() {} });
    await flushMicrotasks();
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(4);
    expect(apiMocks.loadPreview).toHaveBeenCalledWith(303, 2048);
    expect(apiMocks.loadPreview).toHaveBeenCalledWith(304, 2048);

    // Resolve pair 2, then close -> disposes all created bitmaps immediately.
    deferreds.get(303)!(makeKrp1Buffer(2048, 1365));
    deferreds.get(304)!(makeKrp1Buffer(2048, 1365));
    await flushMicrotasks();
    await flushMicrotasks();

    sp.close();
    expect(createdBitmaps).toHaveLength(4);
    for (const bmp of createdBitmaps) {
      expect(bmp.close).toHaveBeenCalledTimes(1);
    }
  });

  it("CullingDialog cards open 2048px loupe overlay, escape-close safely, and support 1-click Review & Compare", async () => {
    apiMocks.loadPreview.mockImplementation(async () => makeKrp1Buffer(2048, 1365));
    const files = [makeFile(1), makeFile(2)];
    const onReviewFile = vi.fn();
    const onCompare = vi.fn();

    await openCullingDialog({
      files: () => files,
      updated: vi.fn(),
      compare: onCompare,
      status: vi.fn(),
      onReviewFile,
    });

    const dlg = dom.body.querySelector(".kr-cull-dlg")!;
    expect(dlg.open).toBe(true);
    expect(apiMocks.loadPreview).toHaveBeenCalledTimes(0);

    // Click 2048px loupe button on first card -> opens loupe and decodes 2048px.
    const loupeBtn = dlg.querySelector(".kr-cull-loupe-btn")!;
    loupeBtn.click();
    await flushMicrotasks();
    await flushMicrotasks();

    const loupe = dlg.querySelector(".kr-cull-loupe")!;
    expect(loupe).not.toBeNull();
    expect(apiMocks.loadPreview).toHaveBeenCalledWith(1, 2048);
    const loupePill = loupe.querySelector(".kr-cull-loupe-stage")!.childNodes[2]!;
    expect(loupePill.textContent).toBe("2048 px");

    // Escape closes loupe without closing CullingDialog.
    dlg.dispatchEvent({ type: "keydown", key: "Escape", target: dlg, preventDefault() {}, stopPropagation() {} });
    expect(dlg.querySelector(".kr-cull-loupe")).toBeNull();
    expect(dlg.open).toBe(true);

    // Card 1-click Review closes dialog and passes file #1.
    dlg.querySelector(".kr-cull-review-btn")!.click();
    expect(dlg.open).toBe(false);
    expect(onReviewFile).toHaveBeenCalledWith(files[0]);
    expect(createdBitmaps).toHaveLength(1);
    expect(createdBitmaps[0]!.close).toHaveBeenCalledTimes(1);

    // Re-open and test card 1-click Compare.
    await openCullingDialog({
      files: () => files,
      updated: vi.fn(),
      compare: onCompare,
      status: vi.fn(),
      onReviewFile,
    });
    const dlg2 = dom.body.querySelector(".kr-cull-dlg")!;
    dlg2.querySelector(".kr-cull-compare-btn")!.click();
    expect(dlg2.open).toBe(false);
    expect(onCompare).toHaveBeenCalledWith(files[0], files[1]);
  });
});
