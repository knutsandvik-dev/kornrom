// UX-09: Drag-and-drop unit tests for dndHelpers, VirtualGrid drag source,
// CollectionsPanel, and FilmRollsPanel drop targets.
import { beforeEach, describe, expect, it, vi } from "vitest";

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
    parentElement: FakeElement | null = null;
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
    draggable = false;
    type = "";
    value = "";
    title = "";
    alt = "";
    src = "";
    id = "";
    tabIndex = 0;
    clientWidth = 800;
    clientHeight = 600;
    scrollTop = 0;
    private _text = "";

    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
      this.classList = new FakeClassList();
    }

    get className(): string { return this.classList.toString(); }
    set className(v: string) { this.classList.syncFromString(v); }

    get textContent(): string { return this._text; }
    set textContent(v: string) { this._text = String(v); }

    setAttribute(k: string, v: string): void {
      this.attrs.set(k, String(v));
      if (k === "id") this.id = String(v);
    }
    getAttribute(k: string): string | null { return this.attrs.get(k) ?? null; }
    removeAttribute(k: string): void {
      this.attrs.delete(k);
      if (k === "id") this.id = "";
    }

    append(...nodes: any[]): void {
      for (const n of nodes) {
        if (n && typeof n === "object" && "parentElement" in n) {
          n.parentElement = this;
        }
        this.childNodes.push(n);
      }
    }

    insertBefore(newNode: any, refNode: any): void {
      if (newNode && typeof newNode === "object" && "parentElement" in newNode) {
        newNode.parentElement = this;
      }
      const idx = refNode ? this.childNodes.indexOf(refNode) : -1;
      if (idx >= 0) this.childNodes.splice(idx, 0, newNode);
      else this.childNodes.push(newNode);
    }

    after(...nodes: any[]): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.childNodes.indexOf(this);
      if (idx < 0) return;
      for (const n of nodes) {
        if (n && typeof n === "object" && "parentElement" in n) {
          n.parentElement = this.parentElement;
        }
      }
      this.parentElement.childNodes.splice(idx + 1, 0, ...nodes);
    }

    before(...nodes: any[]): void {
      if (!this.parentElement) return;
      const idx = this.parentElement.childNodes.indexOf(this);
      if (idx < 0) return;
      for (const n of nodes) {
        if (n && typeof n === "object" && "parentElement" in n) {
          n.parentElement = this.parentElement;
        }
      }
      this.parentElement.childNodes.splice(idx, 0, ...nodes);
    }

    replaceChildren(...nodes: any[]): void {
      for (const old of this.childNodes) {
        if (old && typeof old === "object" && "parentElement" in old) old.parentElement = null;
      }
      this.childNodes = [];
      this.append(...nodes);
    }

    contains(other: any): boolean {
      let cur = other;
      while (cur) {
        if (cur === this) return true;
        cur = cur.parentElement ?? null;
      }
      return false;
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
      if (typeof event.preventDefault !== "function") {
        event.defaultPrevented = false;
        event.preventDefault = () => { event.defaultPrevented = true; };
      }
      if (typeof event.stopPropagation !== "function") {
        event.stopPropagation = () => {};
      }
      for (const fn of [...(this.listeners.get(event.type) ?? [])]) {
        fn.call(this, event);
      }
      return !event.defaultPrevented;
    }

    closest(sel: string): FakeElement | null {
      const cls = sel.startsWith(".") ? sel.slice(1) : null;
      const tag = cls ? null : sel.toLowerCase();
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
  }

  const body = new FakeElement("body");
  const documentElement = new FakeElement("html");
  const docListeners = new Map<string, Listener[]>();
  const doc = {
    body,
    documentElement,
    createElement: (tag: string) => new FakeElement(tag),
    createTextNode: (text: string) => ({ textContent: text }),
    querySelector: (sel: string) => body.querySelector(sel),
    querySelectorAll: (sel: string) => body.querySelectorAll(sel),
    getElementById: () => null,
    addEventListener(type: string, fn: Listener) {
      const list = docListeners.get(type) ?? [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = docListeners.get(type);
      if (list) docListeners.set(type, list.filter((x) => x !== fn));
    },
  };

  const winListeners = new Map<string, Listener[]>();
  const win = {
    addEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type) ?? [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type: string, fn: Listener) {
      const list = winListeners.get(type);
      if (list) winListeners.set(type, list.filter((x) => x !== fn));
    },
    dispatchEvent(ev: any) {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  };

  (globalThis as any).document = doc;
  (globalThis as any).window = win;
  (globalThis as any).Node = FakeElement;
  (globalThis as any).HTMLElement = FakeElement;
  (globalThis as any).ResizeObserver = class {
    observe(): void {}
    disconnect(): void {}
  };
  (globalThis as any).requestAnimationFrame = (cb: () => void) => {
    cb();
    return 1;
  };

  return { FakeElement, body, doc };
});

const mocks = vi.hoisted(() => ({
  listCollections: vi.fn(),
  collectionAdd: vi.fn(),
  invoke: vi.fn(),
}));

vi.mock("../../api", async () => {
  const actual = await vi.importActual<typeof import("../../api")>("../../api");
  return {
    ...actual,
    thumbUrl: (f: { id: number }) => `thumb://localhost/${f.id}`,
    api: {
      ...actual.api,
      listCollections: mocks.listCollections,
      collectionAdd: mocks.collectionAdd,
    },
  };
});

vi.mock("@tauri-apps/api/core", () => ({
  invoke: mocks.invoke,
  convertFileSrc: (p: string) => p,
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(async () => true),
  save: vi.fn(async () => null),
}));

import type { FileEntry } from "../../api";
import {
  SKIMRE_FILES_MIME,
  classifyExternalDropPaths,
  findCatalogFileByPath,
  getParentDir,
  parseDroppedFileIds,
} from "../dndHelpers";
import { CollectionsPanel } from "../organize";
import { FilmRollsPanel } from "../filmRolls";
import { VirtualGrid } from "../grid";

function makeFile(id: number, fileName: string, folder = "", virtualCopyId?: number): FileEntry {
  return {
    id,
    fileName,
    folder,
    mtime: 1700000000,
    capturedAt: 1700000000,
    width: 6000,
    height: 4000,
    camera: "Sony A7IV",
    hasEdit: false,
    rating: 0,
    flag: 0,
    label: "",
    keywords: [],
    virtualCopyId,
    virtualCopyName: virtualCopyId ? `VC ${virtualCopyId}` : undefined,
  };
}

function makeDragDataTransfer(initial?: Record<string, string>, types?: string[]) {
  const store = new Map<string, string>(Object.entries(initial ?? {}));
  return {
    types: types ?? [...store.keys()],
    effectAllowed: "none",
    dropEffect: "none",
    setData(mime: string, val: string) {
      store.set(mime, val);
      if (!this.types.includes(mime)) this.types.push(mime);
    },
    getData(mime: string) {
      return store.get(mime) ?? "";
    },
  };
}

function makeDragEvent(type: string, dataTransfer: ReturnType<typeof makeDragDataTransfer>, relatedTarget: any = null) {
  let defaultPrevented = false;
  let propagationStopped = false;
  return {
    type,
    dataTransfer,
    relatedTarget,
    get defaultPrevented() { return defaultPrevented; },
    get propagationStopped() { return propagationStopped; },
    preventDefault() { defaultPrevented = true; },
    stopPropagation() { propagationStopped = true; },
  };
}

async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe("UX-09: dndHelpers", () => {
  it("parseDroppedFileIds handles valid, invalid, duplicate, and empty payloads", () => {
    expect(parseDroppedFileIds("[12, 34, 56]")).toEqual([12, 34, 56]);
    expect(parseDroppedFileIds("[5, 2, 5, 8, 2]")).toEqual([5, 2, 8]);
    expect(parseDroppedFileIds('[1, -3, 0, 1.5, "7", null, true, 9]')).toEqual([1, 9]);
    expect(parseDroppedFileIds("")).toEqual([]);
    expect(parseDroppedFileIds("   ")).toEqual([]);
    expect(parseDroppedFileIds(null)).toEqual([]);
    expect(parseDroppedFileIds(undefined)).toEqual([]);
    expect(parseDroppedFileIds("not-json")).toEqual([]);
    expect(parseDroppedFileIds('{"id": 1}')).toEqual([]);
    expect(parseDroppedFileIds("42")).toEqual([]);
    expect(parseDroppedFileIds("[]")).toEqual([]);
  });

  it("classifyExternalDropPaths classifies folders, RAW files, raster scans, videos, and mixed POSIX/Windows paths", () => {
    const res = classifyExternalDropPaths([
      "/Users/knut/Pictures/Lofoten",
      "/Users/knut/Pictures/2025.12.trip",
      "/Users/knut/Pictures/album.jpg/",
      "C:\\Photos\\Summer2026",
      "/Users/knut/Scans/roll01/frame_01.JPG",
      "/Users/knut/Scans/roll01/frame_02.png",
      "/Users/knut/Scans/roll01/frame_03.webp",
      "C:\\Raws\\SessionA\\IMG_001.CR3",
      "C:\\Raws\\SessionA\\IMG_002.arw",
      "/mnt/raws/photo.raw",
      "/mnt/raws/photo2.dng",
      "/mnt/scans/archive.tif",
      "/mnt/videos/clip.mp4",
      "C:\\Clips\\take.MOV",
      // Duplicate paths in different forms should be deduplicated
      "c:\\raws\\sessiona\\IMG_001.CR3",
    ]);

    expect(res.folders).toEqual([
      "/Users/knut/Pictures/Lofoten",
      "/Users/knut/Pictures/2025.12.trip",
      "/Users/knut/Pictures/album.jpg/",
      "C:\\Photos\\Summer2026",
    ]);
    expect(res.rawFiles).toEqual([
      "C:\\Raws\\SessionA\\IMG_001.CR3",
      "C:\\Raws\\SessionA\\IMG_002.arw",
      "/mnt/raws/photo.raw",
      "/mnt/raws/photo2.dng",
    ]);
    expect(res.rasterScans).toEqual([
      "/Users/knut/Scans/roll01/frame_01.JPG",
      "/Users/knut/Scans/roll01/frame_02.png",
      "/Users/knut/Scans/roll01/frame_03.webp",
    ]);
    expect(res.images).toHaveLength(8);
    expect(res.parentDirs).toEqual([
      "/Users/knut/Scans/roll01",
      "C:\\Raws\\SessionA",
      "/mnt/raws",
      "/mnt/scans",
    ]);
    expect(res.ignored).toEqual([
      "/mnt/videos/clip.mp4",
      "C:\\Clips\\take.MOV",
    ]);
  });

  it("getParentDir and findCatalogFileByPath work with POSIX and Windows paths", () => {
    expect(getParentDir("/photos/roll1/img.arw")).toBe("/photos/roll1");
    expect(getParentDir("/img.arw")).toBe("/");
    expect(getParentDir("C:\\Users\\Ada\\img.cr2")).toBe("C:\\Users\\Ada");
    expect(getParentDir("C:\\img.cr2")).toBe("C:\\");

    const files = [
      makeFile(10, "DSC001.ARW", ""),
      makeFile(11, "DSC002.JPG", "2026/Lofoten"),
    ];
    expect(findCatalogFileByPath("/mnt/lib/DSC001.ARW", files, "/mnt/lib")?.id).toBe(10);
    expect(findCatalogFileByPath("/mnt/lib/2026/Lofoten/DSC002.JPG", files, "/mnt/lib/")?.id).toBe(11);
    expect(findCatalogFileByPath("c:\\lib\\2026\\lofoten\\dsc002.jpg", files, "C:\\Lib")?.id).toBe(11);
    expect(findCatalogFileByPath("/other/DSC001.ARW", files, "/mnt/lib")).toBeUndefined();
  });
});

describe("UX-09: CollectionsPanel, FilmRollsPanel & VirtualGrid DnD", () => {
  beforeEach(() => {
    dom.body.replaceChildren();
    mocks.listCollections.mockReset();
    mocks.collectionAdd.mockReset();
    mocks.invoke.mockReset();
  });

  it("CollectionsPanel highlights on dragover and calls api.collectionAdd on drop", async () => {
    mocks.listCollections.mockResolvedValue([
      { id: 7, name: "Portraits", count: 3 },
      { id: 8, name: "Landscapes", count: 5 },
    ]);
    mocks.collectionAdd.mockResolvedValue(2);

    const anchor = dom.doc.createElement("div");
    dom.body.append(anchor);
    const status = vi.fn();
    const onActivate = vi.fn();
    const onContentChanged = vi.fn();

    const panel = new CollectionsPanel(anchor as unknown as Element, {
      selected: () => [],
      onActivate,
      onContentChanged,
      status,
    });
    await flushMicrotasks();

    const rows = dom.body.querySelectorAll(".collection-row");
    expect(rows).toHaveLength(2);
    const row = rows[0]!;

    // Activate collection 7 so onContentChanged should also fire on drop
    row.querySelector(".collection-pick")!.dispatchEvent({ type: "click" });
    expect(panel.activeId).toBe(7);

    // Unrelated drag (e.g. OS Files) should NOT activate drop target
    const osDrag = makeDragEvent("dragover", makeDragDataTransfer(undefined, ["Files"]));
    row.dispatchEvent(osDrag);
    expect(osDrag.defaultPrevented).toBe(false);
    expect(row.classList.contains("drop-target")).toBe(false);

    // Valid skimre-files dragover prevents default, sets dropEffect, and adds .drop-target
    const dragOverDt = makeDragDataTransfer(undefined, [SKIMRE_FILES_MIME]);
    const dragOverEv = makeDragEvent("dragover", dragOverDt);
    row.dispatchEvent(dragOverEv);
    expect(dragOverEv.defaultPrevented).toBe(true);
    expect(dragOverDt.dropEffect).toBe("copy");
    expect(row.classList.contains("drop-target")).toBe(true);

    // Dragleave to child element keeps .drop-target; leaving row clears it
    const childPick = row.querySelector(".collection-pick");
    row.dispatchEvent(makeDragEvent("dragleave", dragOverDt, childPick));
    expect(row.classList.contains("drop-target")).toBe(true);
    row.dispatchEvent(makeDragEvent("dragleave", dragOverDt, null));
    expect(row.classList.contains("drop-target")).toBe(false);

    // Drop calls api.collectionAdd with deduplicated dropped IDs
    const dropDt = makeDragDataTransfer({ [SKIMRE_FILES_MIME]: JSON.stringify([101, 202, 101]) });
    const dropEv = makeDragEvent("drop", dropDt);
    row.dispatchEvent(dropEv);
    await flushMicrotasks();

    expect(dropEv.defaultPrevented).toBe(true);
    expect(row.classList.contains("drop-target")).toBe(false);
    expect(mocks.collectionAdd).toHaveBeenCalledTimes(1);
    expect(mocks.collectionAdd).toHaveBeenCalledWith(7, [101, 202]);
    expect(onContentChanged).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalled();
  });

  it("FilmRollsPanel highlights on dragover and invokes film_roll_add on drop", async () => {
    mocks.invoke.mockImplementation(async (cmd: string) => {
      if (cmd === "list_film_rolls") {
        return [
          {
            id: 42,
            name: "Portra 400 #12",
            filmStock: "Kodak Portra 400",
            iso: 400,
            camera: "Nikon FM2",
            lens: "50mm",
            shotDate: "2026-06",
            devDate: "2026-07",
            devMethod: "C-41",
            scanMethod: "Macro",
            notes: "",
            count: 10,
          },
        ];
      }
      if (cmd === "film_roll_add") return 2;
      return null;
    });

    const anchor = dom.doc.createElement("div");
    dom.body.append(anchor);
    const status = vi.fn();
    const onActivate = vi.fn();
    const onContentChanged = vi.fn();

    const panel = new FilmRollsPanel(anchor as unknown as Element, {
      selected: () => [],
      onActivate,
      onContentChanged,
      status,
    });
    await flushMicrotasks();

    const rows = dom.body.querySelectorAll(".film-roll-row");
    expect(rows).toHaveLength(1);
    const row = rows[0]!;

    // Activate roll 42 so onContentChanged fires on drop
    row.querySelector(".film-roll-pick")!.dispatchEvent({ type: "click" });
    expect(panel.activeId).toBe(42);

    const dragOverDt = makeDragDataTransfer(undefined, [SKIMRE_FILES_MIME]);
    const dragOverEv = makeDragEvent("dragover", dragOverDt);
    row.dispatchEvent(dragOverEv);
    expect(dragOverEv.defaultPrevented).toBe(true);
    expect(dragOverDt.dropEffect).toBe("copy");
    expect(row.classList.contains("drop-target")).toBe(true);

    const dropDt = makeDragDataTransfer({ [SKIMRE_FILES_MIME]: JSON.stringify([301, 302]) });
    const dropEv = makeDragEvent("drop", dropDt);
    row.dispatchEvent(dropEv);
    await flushMicrotasks();

    expect(dropEv.defaultPrevented).toBe(true);
    expect(row.classList.contains("drop-target")).toBe(false);
    expect(mocks.invoke).toHaveBeenCalledWith("film_roll_add", { id: 42, fileIds: [301, 302] });
    expect(onContentChanged).toHaveBeenCalledTimes(1);
    expect(status).toHaveBeenCalled();
  });

  it("VirtualGrid cells set draggable=true, dataset.fileId, and serialize single or multi-selected IDs on dragstart", () => {
    const wrap = dom.doc.createElement("div");
    const viewport = dom.doc.createElement("div");
    viewport.clientWidth = 800;
    viewport.clientHeight = 600;
    wrap.append(viewport);
    dom.body.append(wrap);

    const grid = new VirtualGrid(viewport as unknown as HTMLElement, {
      onSelect: () => {},
      onOpen: () => {},
    });

    const files = [
      makeFile(10, "a.arw"),
      makeFile(20, "b.arw"),
      makeFile(20, "b.arw", "", 99), // virtual copy of file 20
      makeFile(30, "c.jpg"),
    ];
    grid.setFiles(files, true);

    const cells = viewport.querySelectorAll(".cell");
    expect(cells).toHaveLength(4);
    expect(cells[0]!.draggable).toBe(true);
    expect(cells[0]!.dataset.fileId).toBe("10");
    expect(cells[2]!.dataset.fileId).toBe("20");

    // Select file 10 and virtual copy of 20 (click listeners are on viewport)
    viewport.dispatchEvent({ type: "click", button: 0, target: cells[0] });
    viewport.dispatchEvent({ type: "click", button: 0, ctrlKey: true, target: cells[2] });

    // Dragging an unselected cell (index 3 -> file 30) drags only [30]
    const unselectedDt = makeDragDataTransfer();
    cells[3]!.dispatchEvent(makeDragEvent("dragstart", unselectedDt));
    expect(unselectedDt.effectAllowed).toBe("copy");
    expect(unselectedDt.getData(SKIMRE_FILES_MIME)).toBe("[30]");
    expect(unselectedDt.getData("text/plain")).toBe("30");

    // Dragging a selected cell (index 0 -> file 10) drags all deduplicated selected IDs [10, 20]
    const selectedDt = makeDragDataTransfer();
    cells[0]!.dispatchEvent(makeDragEvent("dragstart", selectedDt));
    expect(selectedDt.effectAllowed).toBe("copy");
    expect(selectedDt.getData(SKIMRE_FILES_MIME)).toBe("[10,20]");
    expect(selectedDt.getData("text/plain")).toBe("10,20");
  });
});
