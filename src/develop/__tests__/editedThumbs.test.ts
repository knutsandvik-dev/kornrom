import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FileEntry } from "../../api";
import type { PassStages } from "../../gl/pass";
import { cloneDefaults, toSidecar } from "../settings";

/* eslint-disable @typescript-eslint/no-explicit-any */

interface ParsedThumbPayload {
  meta: {
    fileId: number;
    edit: string;
    width: number;
    height: number;
    bits: number;
  };
  pixels: Uint8Array;
}

function parseThumbPayload(body: Uint8Array): ParsedThumbPayload {
  const len = new DataView(body.buffer, body.byteOffset, body.byteLength).getUint32(0, true);
  const json = new TextDecoder().decode(body.subarray(4, 4 + len)).trimEnd();
  const meta = JSON.parse(json) as ParsedThumbPayload["meta"];
  const pixels = body.subarray(4 + len);
  return { meta, pixels };
}

function makePreviewBuffer(width: number, height: number, sourceIsRaw = true): ArrayBuffer {
  const buf = new ArrayBuffer(16 + width * height * 8);
  const view = new DataView(buf);
  view.setUint8(0, "K".charCodeAt(0));
  view.setUint8(1, "R".charCodeAt(0));
  view.setUint8(2, "P".charCodeAt(0));
  view.setUint8(3, "1".charCodeAt(0));
  view.setUint32(4, width, true);
  view.setUint32(8, height, true);
  view.setUint32(12, sourceIsRaw ? 1 : 0, true);
  return buf;
}

function makeFileEntry(id: number, width = 800, height = 600): FileEntry {
  return {
    id,
    folder: "roll1",
    fileName: `IMG_${String(id).padStart(4, "0")}.ARW`,
    ext: "ARW",
    width,
    height,
    isRaw: true,
    hasEdit: true,
    rating: 0,
    flag: 0,
    label: "",
  } as unknown as FileEntry;
}

const mocks = vi.hoisted(() => {
  interface MockContextState {
    contextLost: boolean;
    failFramebuffer: boolean;
    throwOnRender: boolean;
    maxTextureSize: number;
    maxViewportDims: [number, number];
    disposeCalls: number;
    loseContextCalls: number;
    fboCreateCount: number;
    texCreateCount: number;
    readPixelsCalls: number;
    renderCalls: Array<{
      width: number;
      height: number;
      offsetX: number;
      offsetY: number;
      fileWidth: number;
      fileHeight: number;
    }>;
  }

  const state = {
    pipelineConstructions: 0,
    contexts: [] as MockContextState[],
    nextContextConfig: {
      maxTextureSize: 4096,
      maxViewportDims: [4096, 4096] as [number, number],
      failFramebuffer: false,
      throwOnRender: false,
      loseAfterReads: 0,
    },
    api: {
      missingEditedThumbs: vi.fn<(ids: number[]) => Promise<number[]>>(),
      loadEdits: vi.fn<(fileId: number) => Promise<string | null>>(),
      loadExportSource: vi.fn<(fileId: number, maxSize: number, rh: number, rwb: number) => Promise<ArrayBuffer>>(),
      saveEditedThumb: vi.fn<(body: Uint8Array) => Promise<boolean>>(),
      loadLut: vi.fn<(id: string) => Promise<string>>(),
    },
    bumpThumb: vi.fn<(fileId: number) => void>(),
    loadFilmTable: vi.fn<(id: string) => Promise<{ values: Float32Array }>>(),
    savedPayloads: [] as Array<{ fileId: number; body: Uint8Array }>,
  };

  class MockPipeline {
    readonly gl: WebGL2RenderingContext;
    readonly maxTextureSize: number;
    private image: { width: number; height: number; data: Uint16Array } | null = null;
    private readonly luts = new Map<string, unknown>();
    private readonly films = new Map<string, unknown>();
    readonly ctxState: MockContextState;

    constructor(canvas: HTMLCanvasElement, _stages: PassStages) {
      state.pipelineConstructions++;
      const cfg = { ...state.nextContextConfig };
      // Consume one-shot failure flags so the recreated context starts healthy
      if (state.contexts.length === 0) {
        state.nextContextConfig.loseAfterReads = 0;
        state.nextContextConfig.failFramebuffer = false;
        state.nextContextConfig.throwOnRender = false;
      }
      const ctxState: MockContextState = {
        contextLost: false,
        failFramebuffer: cfg.failFramebuffer,
        throwOnRender: cfg.throwOnRender,
        maxTextureSize: cfg.maxTextureSize,
        maxViewportDims: [...cfg.maxViewportDims],
        disposeCalls: 0,
        loseContextCalls: 0,
        fboCreateCount: 0,
        texCreateCount: 0,
        readPixelsCalls: 0,
        renderCalls: [],
      };
      this.ctxState = ctxState;
      this.maxTextureSize = cfg.maxTextureSize;
      state.contexts.push(ctxState);

      let nextId = 1;
      let currentFbo: { id: number } | null = null;
      let lastViewport: { w: number; h: number } = { w: 0, h: 0 };

      const glMock: any = {
        TEXTURE_2D: 0x0de1,
        TEXTURE_MIN_FILTER: 0x2801,
        TEXTURE_MAG_FILTER: 0x2800,
        NEAREST: 0x2600,
        RGBA: 0x1908,
        RGBA8: 0x8058,
        UNSIGNED_BYTE: 0x1401,
        FRAMEBUFFER: 0x8d40,
        COLOR_ATTACHMENT0: 0x8ce0,
        FRAMEBUFFER_COMPLETE: 0x8cd5,
        FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
        MAX_VIEWPORT_DIMS: 0x0d3a,
        isContextLost: () => ctxState.contextLost,
        getParameter: (p: number) => {
          if (p === glMock.MAX_VIEWPORT_DIMS) return new Int32Array(ctxState.maxViewportDims);
          return ctxState.maxTextureSize;
        },
        createTexture: () => {
          ctxState.texCreateCount++;
          return { id: nextId++ };
        },
        deleteTexture: vi.fn(),
        bindTexture: vi.fn(),
        texImage2D: vi.fn(),
        texParameteri: vi.fn(),
        createFramebuffer: () => {
          ctxState.fboCreateCount++;
          return { id: nextId++ };
        },
        deleteFramebuffer: vi.fn(),
        bindFramebuffer: (_target: number, fbo: { id: number } | null) => {
          currentFbo = fbo;
        },
        framebufferTexture2D: vi.fn(),
        checkFramebufferStatus: () =>
          ctxState.failFramebuffer ? glMock.FRAMEBUFFER_INCOMPLETE_ATTACHMENT : glMock.FRAMEBUFFER_COMPLETE,
        readPixels: (x: number, y: number, w: number, h: number, _fmt: number, _type: number, dst: Uint8Array) => {
          void x;
          void y;
          void currentFbo;
          ctxState.readPixelsCalls++;
          if (cfg.loseAfterReads > 0 && ctxState.readPixelsCalls >= cfg.loseAfterReads) {
            ctxState.contextLost = true;
          }
          // Encode deterministic gradient from bottom-up WebGL row `r` and column `c`
          // plus current render offset so we can verify top-down flipping & tile stitching.
          const last = ctxState.renderCalls[ctxState.renderCalls.length - 1];
          const offX = last ? -last.offsetX : 0;
          const offY = last ? -last.offsetY : 0;
          for (let r = 0; r < h; r++) {
            const imgY = offY + (h - 1 - r);
            for (let c = 0; c < w; c++) {
              const imgX = offX + c;
              const idx = (r * w + c) * 4;
              dst[idx] = imgX & 0xff;
              dst[idx + 1] = imgY & 0xff;
              dst[idx + 2] = ((imgX >> 8) + ((imgY >> 8) << 4)) & 0xff;
              dst[idx + 3] = 255;
            }
          }
          void lastViewport;
        },
        getExtension: (name: string) => {
          if (name === "WEBGL_lose_context") {
            return {
              loseContext: () => {
                ctxState.loseContextCalls++;
                ctxState.contextLost = true;
              },
            };
          }
          return null;
        },
      };
      this.gl = glMock as WebGL2RenderingContext;
      void canvas;
    }

    setImage(width: number, height: number, data: Uint16Array): void {
      this.image = { width, height, data };
    }

    hasLut(id: string): boolean {
      return this.luts.has(id);
    }

    setLut(id: string, data: unknown): void {
      this.luts.set(id, data);
    }

    hasFilmTable(id: string): boolean {
      return this.films.has(id);
    }

    setFilmTable(id: string, data: unknown): void {
      this.films.set(id, data);
    }

    render(
      view: { scale: number; offsetX: number; offsetY: number },
      _input: unknown,
      _bypass: boolean,
      target?: { framebuffer: WebGLFramebuffer; width: number; height: number },
    ): void {
      if (this.ctxState.throwOnRender) {
        throw new Error("Simulated pipeline render failure");
      }
      this.ctxState.renderCalls.push({
        width: target?.width ?? 0,
        height: target?.height ?? 0,
        offsetX: view.offsetX,
        offsetY: view.offsetY,
        fileWidth: this.image?.width ?? 0,
        fileHeight: this.image?.height ?? 0,
      });
    }

    dispose(): void {
      this.ctxState.disposeCalls++;
    }
  }

  return { state, MockPipeline };
});

vi.mock("../../api", () => ({
  api: mocks.state.api,
  bumpThumb: mocks.state.bumpThumb,
}));

vi.mock("../../filmsim/filmTable", () => ({
  loadFilmTable: mocks.state.loadFilmTable,
}));

vi.mock("../../gl/pipeline", () => ({
  Pipeline: mocks.MockPipeline,
  computePrepassPad: () => 0,
}));

import { EditedThumbs } from "../editedThumbs";

function installDocumentStub(): () => void {
  const prev = (globalThis as any).document;
  (globalThis as any).document = {
    createElement: (tag: string) => {
      if (tag !== "canvas") return {};
      const listeners = new Map<string, Array<(ev: any) => void>>();
      return {
        width: 0,
        height: 0,
        addEventListener: (type: string, fn: (ev: any) => void) => {
          const list = listeners.get(type) ?? [];
          list.push(fn);
          listeners.set(type, list);
        },
        dispatchEvent: (ev: { type: string; preventDefault?: () => void }) => {
          for (const fn of listeners.get(ev.type) ?? []) fn(ev);
        },
      };
    },
  };
  return () => {
    if (prev === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = prev;
  };
}

async function flushAsyncQueue(): Promise<void> {
  for (let i = 0; i < 40; i++) {
    await new Promise((r) => setTimeout(r, 5));
  }
}

describe("PERF-06: EditedThumbs persistent Pipeline session", () => {
  let restoreDoc: (() => void) | null = null;

  beforeEach(() => {
    restoreDoc = installDocumentStub();
    mocks.state.pipelineConstructions = 0;
    mocks.state.contexts.length = 0;
    mocks.state.savedPayloads.length = 0;
    mocks.state.nextContextConfig = {
      maxTextureSize: 4096,
      maxViewportDims: [4096, 4096],
      failFramebuffer: false,
      throwOnRender: false,
      loseAfterReads: 0,
    };
    vi.clearAllMocks();
    mocks.state.api.saveEditedThumb.mockImplementation(async (body: Uint8Array) => {
      const parsed = parseThumbPayload(body);
      mocks.state.savedPayloads.push({ fileId: parsed.meta.fileId, body: new Uint8Array(body) });
      return true;
    });
    mocks.state.loadFilmTable.mockResolvedValue({ values: new Float32Array(33 * 33 * 33 * 3) });
  });

  afterEach(() => {
    vi.useRealTimers();
    restoreDoc?.();
    restoreDoc = null;
  });

  it("constructs Pipeline ONCE across multiple consecutive thumbnails, reuses FBO/LUT/film state, outputs valid [u32][JSON][RGB8], and cleans up on drain", async () => {
    const thumbs = new EditedThumbs();
    const updatedIds: number[] = [];
    thumbs.configure({ paused: () => false, onUpdated: (id) => updatedIds.push(id) });

    const files = [makeFileEntry(1, 640, 480), makeFileEntry(2, 480, 640), makeFileEntry(3, 800, 600)];
    const settings = cloneDefaults();
    settings.exposure = 0.5;
    settings.lut = "builtin:warm";
    settings.filmStock = "portra400";
    const sidecar = toSidecar(settings);

    mocks.state.api.missingEditedThumbs.mockResolvedValue([1, 2, 3]);
    mocks.state.api.loadEdits.mockResolvedValue(sidecar);
    mocks.state.api.loadExportSource.mockImplementation(async (fileId: number) => {
      const f = files.find((x) => x.id === fileId)!;
      return makePreviewBuffer(f.width!, f.height!, true);
    });

    await thumbs.ensure(files);
    await flushAsyncQueue();

    // Only ONE Pipeline & WebGL2 context created for all 3 thumbnails
    expect(mocks.state.pipelineConstructions).toBe(1);
    expect(mocks.state.contexts).toHaveLength(1);
    const ctx = mocks.state.contexts[0]!;

    // Reusable FBO/texture: file 1 (640x480) allocates 1, file 2 (480x640 -> grows H to 640) reallocates to 640x640,
    // file 3 (800x600 -> grows W to 800) reallocates to 800x640 — still far less than 1 context/shader compile per thumb,
    // and if same size, 1 FBO total. Verify 3 renders, 3 saved payloads, and LUT/film loaded only ONCE!
    expect(ctx.renderCalls).toHaveLength(3);
    expect(mocks.state.loadFilmTable).toHaveBeenCalledTimes(1);
    expect(mocks.state.api.saveEditedThumb).toHaveBeenCalledTimes(3);
    expect(updatedIds).toEqual([1, 2, 3]);

    for (let i = 0; i < files.length; i++) {
      const f = files[i]!;
      const saved = mocks.state.savedPayloads[i]!;
      expect(saved.fileId).toBe(f.id);
      const parsed = parseThumbPayload(saved.body);
      expect(parsed.meta).toEqual({
        fileId: f.id,
        edit: sidecar,
        width: f.width,
        height: f.height,
        bits: 8,
      });
      expect(parsed.pixels.length).toBe(f.width! * f.height! * 3);
      // Verify bottom-to-top readPixels flip produced top-down RGB8 coordinates:
      // pixel (x=13, y=7) -> R=13, G=7
      const idx = (7 * f.width! + 13) * 3;
      expect(parsed.pixels[idx]).toBe(13);
      expect(parsed.pixels[idx + 1]).toBe(7);
    }

    // Queue drained -> pipeline.dispose() and loseContext() called automatically
    expect(ctx.disposeCalls).toBe(1);
    expect(ctx.loseContextCalls).toBe(1);
  });

  it("reuses the exact same FBO when dimensions stay within allocated size and tiles cleanly when maxGpuDim < RENDER_LONG", async () => {
    mocks.state.nextContextConfig.maxTextureSize = 512;
    mocks.state.nextContextConfig.maxViewportDims = [512, 512];

    const thumbs = new EditedThumbs();
    const files = [makeFileEntry(10, 1200, 800), makeFileEntry(11, 1200, 800)];
    const sidecar = toSidecar(cloneDefaults());

    mocks.state.api.missingEditedThumbs.mockResolvedValue([10, 11]);
    mocks.state.api.loadEdits.mockResolvedValue(sidecar);
    mocks.state.api.loadExportSource.mockResolvedValue(makePreviewBuffer(1024, 683, false));

    await thumbs.ensure(files);
    await flushAsyncQueue();

    expect(mocks.state.pipelineConstructions).toBe(1);
    const ctx = mocks.state.contexts[0]!;
    // 1024x683 with 512x512 tiles = 2x2 = 4 tiles per image = 8 render calls total
    expect(ctx.renderCalls).toHaveLength(8);
    // FBO created only ONCE across all 8 tile renders & both images!
    expect(ctx.fboCreateCount).toBe(1);
    expect(ctx.texCreateCount).toBe(1);

    const parsed = parseThumbPayload(mocks.state.savedPayloads[0]!.body);
    expect(parsed.meta.width).toBe(1024);
    expect(parsed.meta.height).toBe(683);
    expect(parsed.pixels.length).toBe(1024 * 683 * 3);

    // Check pixel in tile (1, 1) at x=600, y=550 -> R = 600 & 0xff = 88, G = 550 & 0xff = 38
    const idx = (550 * 1024 + 600) * 3;
    expect(parsed.pixels[idx]).toBe(600 & 0xff);
    expect(parsed.pixels[idx + 1]).toBe(550 & 0xff);
    expect(parsed.pixels[idx + 2]).toBe(((600 >> 8) + ((550 >> 8) << 4)) & 0xff);

    expect(ctx.disposeCalls).toBe(1);
    expect(ctx.loseContextCalls).toBe(1);
  });

  it("reuses one Pipeline across consecutive afterSave calls and cleans up on dispose()", async () => {
    vi.useFakeTimers();
    const thumbs = new EditedThumbs();
    const updated: number[] = [];
    thumbs.configure({ paused: () => false, onUpdated: (id) => updated.push(id) });

    const s1 = cloneDefaults();
    s1.exposure = 0.25;
    const s2 = cloneDefaults();
    s2.contrast = 20;

    const preview = {
      width: 320,
      height: 240,
      sourceIsRaw: false,
      data: new Uint16Array(320 * 240 * 4),
    };

    thumbs.afterSave(makeFileEntry(21, 320, 240), s1, preview);
    await vi.advanceTimersByTimeAsync(850);
    expect(mocks.state.pipelineConstructions).toBe(1);
    expect(mocks.state.contexts[0]!.disposeCalls).toBe(0);

    thumbs.afterSave(makeFileEntry(22, 320, 240), s2, preview);
    await vi.advanceTimersByTimeAsync(850);
    expect(mocks.state.pipelineConstructions).toBe(1);
    expect(mocks.state.api.saveEditedThumb).toHaveBeenCalledTimes(2);
    expect(updated).toEqual([21, 22]);

    // Explicit dispose() tears down Pipeline + loses WebGL context, and is idempotent
    thumbs.dispose();
    thumbs.dispose();
    expect(mocks.state.contexts[0]!.disposeCalls).toBe(1);
    expect(mocks.state.contexts[0]!.loseContextCalls).toBe(1);
  });

  it("recovers gracefully from WebGL context loss or pipeline failure and recreates session on next run", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const thumbs = new EditedThumbs();
    const files = [makeFileEntry(31, 400, 300), makeFileEntry(32, 400, 300)];
    const sidecar = toSidecar(cloneDefaults());

    mocks.state.api.missingEditedThumbs.mockResolvedValue([31, 32]);
    mocks.state.api.loadEdits.mockResolvedValue(sidecar);
    mocks.state.api.loadExportSource.mockResolvedValue(makePreviewBuffer(400, 300, false));

    // Context 1 loses WebGL context during readPixels on file 31;
    // Context 2 starts healthy when recreated for file 32.
    mocks.state.nextContextConfig.loseAfterReads = 1;

    await thumbs.ensure(files);
    await flushAsyncQueue();

    // Context 1 failed and was disposed; Context 2 was created and succeeded on file 32!
    expect(mocks.state.pipelineConstructions).toBe(2);
    expect(mocks.state.contexts[0]!.disposeCalls).toBe(1);
    expect(mocks.state.savedPayloads.map((p) => p.fileId)).toEqual([32]);
    expect(mocks.state.contexts[1]!.disposeCalls).toBe(1);
    expect(mocks.state.contexts[1]!.loseContextCalls).toBe(1);
    warnSpy.mockRestore();
  });

  it("recovers from framebuffer creation failure and notifies immediately when edits are cleared", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const thumbs = new EditedThumbs();
    const updated: number[] = [];
    thumbs.configure({ paused: () => false, onUpdated: (id) => updated.push(id) });

    // Clearing edits (settings === null) notifies immediately without creating a GL context
    thumbs.afterSave(makeFileEntry(40, 200, 200), null, null);
    expect(updated).toEqual([40]);
    expect(mocks.state.pipelineConstructions).toBe(0);

    // Context 1 fails framebuffer completeness on file 41; Context 2 recovers on file 42
    const files = [makeFileEntry(41, 300, 200), makeFileEntry(42, 300, 200)];
    mocks.state.api.missingEditedThumbs.mockResolvedValue([41, 42]);
    mocks.state.api.loadEdits.mockResolvedValue(toSidecar(cloneDefaults()));
    mocks.state.api.loadExportSource.mockResolvedValue(makePreviewBuffer(300, 200, false));
    mocks.state.nextContextConfig.failFramebuffer = true;

    await thumbs.ensure(files);
    await flushAsyncQueue();

    expect(mocks.state.pipelineConstructions).toBe(2);
    expect(mocks.state.savedPayloads.map((p) => p.fileId)).toEqual([42]);
    expect(updated).toEqual([40, 42]);
    warnSpy.mockRestore();
  });
});
