// Redigerte miniatyrer (trinn 13): rendrer en liten versjon av bildet MED redigeringene
// (samme shadere, beskjæring, LUT, korn som visning og eksport) og lagrer den i backend.
//
// To kilder:
//   1. Redigeringsvisningen: etter hver lagring rendres miniatyren fra forhåndsvisningen som
//      allerede ligger i minnet (rask, ingen ny dekoding).
//   2. Bakgrunn: bilder som er redigert, men mangler oppdatert miniatyr (eldre redigeringer,
//      endret utenfor appen) – dekodes i lav oppløsning og rendres én om gangen.
//
// PERF-06: Gjenbruker én vedvarende offscreen WebGL2-Pipeline, FBO og readPixels-buffer
// på tvers av hele batchen slik at GL-kontekst og GLSL-shadere ikke kompileres per bilde,
// og frigjør GPU-ressursene automatisk når køen tømmes / blir inaktiv eller ved dispose().
import { api, bumpThumb, type FileEntry } from "../api";
import { loadFilmTable, type FilmTable } from "../filmsim/filmTable";
import type { RenderInput } from "../gl/pass";
import { grainSeedFor } from "../gl/passes/grain";
import { Pipeline } from "../gl/pipeline";
import { PREVIEW_SIZE, STAGES } from "../gl/stages";
import { computeExportTileSize, encodeHeader } from "./exporter";
import { compose, geometryFor, type Geometry } from "./geometry";
import { LutStore, type LutData } from "./lut";
import { parsePreview, type PreviewImage } from "./previewData";
import { fromSidecar, toSidecar, type DevelopSettings } from "./settings";

/** Lengste side vi rendrer i (backend skalerer videre ned til 512 med god filtrering). */
const RENDER_LONG = 1024;
/** Kildestørrelse for bakgrunnsrendering. */
const BACKGROUND_SOURCE = 1024;
const SAVE_DEBOUNCE_MS = 800;
const MAX_CHECK = 5000;
const IDLE_MS = 30;
const PAUSED_POLL_MS = 1500;
const SESSION_IDLE_DISPOSE_MS = 2000;

export interface EditedThumbHooks {
  /** Bakgrunnsarbeid venter mens dette er sant (f.eks. i redigeringsvisningen). */
  paused(): boolean;
  /** En ny miniatyr er klar for bildet. */
  onUpdated(fileId: number): void;
}

interface ThumbSession {
  canvas: HTMLCanvasElement;
  pipeline: Pipeline;
  gl: WebGL2RenderingContext;
  targetFbo: WebGLFramebuffer | null;
  targetTex: WebGLTexture | null;
  targetW: number;
  targetH: number;
  readBuf: Uint8Array | null;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function relName(f: FileEntry): string {
  return f.folder ? `${f.folder}/${f.fileName}` : f.fileName;
}

export class EditedThumbs {
  private hooks: EditedThumbHooks = { paused: () => false, onUpdated: () => {} };
  private readonly timers = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly known = new Map<number, FileEntry>();
  private readonly queue: number[] = [];
  private readonly queued = new Set<number>();
  private pumping = false;
  private pendingJobs = 0;
  private chain: Promise<void> = Promise.resolve();
  private readonly luts = new LutStore(api);
  private session: ThumbSession | null = null;
  private idleDisposeTimer: ReturnType<typeof setTimeout> | null = null;

  configure(hooks: EditedThumbHooks): void {
    this.hooks = hooks;
  }

  /** Kalles av editoren etter lagring. `settings === null` = redigeringene ble fjernet. */
  afterSave(file: FileEntry, settings: DevelopSettings | null, preview: PreviewImage | null): void {
    const prevTimer = this.timers.get(file.id);
    if (prevTimer !== undefined) clearTimeout(prevTimer);
    this.timers.delete(file.id);
    if (!settings) {
      this.updated(file.id);
      return;
    }
    if (!preview) return;
    const editJson = toSidecar(settings);
    this.timers.set(
      file.id,
      setTimeout(() => {
        this.timers.delete(file.id);
        void this.run(() => this.render(file, preview, settings, editJson, 1)).catch((err: unknown) =>
          console.warn(`Redigert miniatyr for ${file.fileName} feilet`, err),
        );
      }, SAVE_DEBOUNCE_MS),
    );
  }

  /** Finner redigerte bilder uten oppdatert miniatyr og lager dem i bakgrunnen. */
  async ensure(files: readonly FileEntry[]): Promise<void> {
    const edited = files.filter((f) => f.hasEdit).slice(0, MAX_CHECK);
    if (edited.length === 0) return;
    for (const f of edited) this.known.set(f.id, f);
    let missing: number[];
    try {
      missing = await api.missingEditedThumbs(edited.map((f) => f.id));
    } catch (err) {
      console.warn("Kunne ikke sjekke redigerte miniatyrer", err);
      return;
    }
    for (const id of missing) {
      if (this.queued.has(id) || this.timers.has(id)) continue;
      this.queued.add(id);
      this.queue.push(id);
    }
    void this.pump();
  }

  /** Frigjør persistent WebGL2-pipeline, FBO og buffere umiddelbart. */
  dispose(): void {
    this.clearIdleDisposeTimer();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.queue.length = 0;
    this.queued.clear();
    this.disposeSession();
  }

  private clearIdleDisposeTimer(): void {
    if (this.idleDisposeTimer !== null) {
      clearTimeout(this.idleDisposeTimer);
      this.idleDisposeTimer = null;
    }
  }

  private scheduleIdleDispose(): void {
    this.clearIdleDisposeTimer();
    if (!this.session || this.pumping || this.pendingJobs > 0 || this.queue.length > 0) return;
    this.idleDisposeTimer = setTimeout(() => {
      this.idleDisposeTimer = null;
      if (!this.pumping && this.pendingJobs === 0 && this.queue.length === 0 && this.timers.size === 0) {
        this.disposeSession();
      }
    }, SESSION_IDLE_DISPOSE_MS);
  }

  private updated(fileId: number): void {
    bumpThumb(fileId);
    this.hooks.onUpdated(fileId);
  }

  /** Én rendering om gangen på den delte offscreen-pipelinen. */
  private run(job: () => Promise<void>): Promise<void> {
    this.pendingJobs++;
    this.clearIdleDisposeTimer();
    const p = this.chain.then(async () => {
      this.clearIdleDisposeTimer();
      try {
        await job();
      } finally {
        this.pendingJobs--;
        if (!this.pumping && this.pendingJobs === 0 && this.queue.length === 0) {
          this.scheduleIdleDispose();
        }
      }
    });
    this.chain = p.catch(() => undefined);
    return p;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    this.clearIdleDisposeTimer();
    let done = 0;
    try {
      while (this.queue.length > 0) {
        if (this.hooks.paused()) {
          this.disposeSession();
          await sleep(PAUSED_POLL_MS);
          continue;
        }
        const id = this.queue.shift();
        if (id === undefined) break;
        this.queued.delete(id);
        const file = this.known.get(id);
        if (!file) continue;
        try {
          await this.run(() => this.renderFromDisk(file));
          done++;
        } catch (err) {
          console.warn(`Redigert miniatyr for ${file.fileName} feilet`, err);
        }
        if (this.queue.length > 0) {
          await sleep(IDLE_MS);
        }
      }
    } finally {
      this.pumping = false;
      if (this.queue.length === 0 && this.pendingJobs === 0 && this.timers.size === 0) {
        this.clearIdleDisposeTimer();
        this.disposeSession();
      } else {
        this.scheduleIdleDispose();
      }
      if (done > 0) console.info(`LUMORA: ${done} redigerte miniatyrer oppdatert`);
    }
  }

  private ensureSession(): ThumbSession {
    if (this.session) {
      const lost = typeof this.session.gl.isContextLost === "function" && this.session.gl.isContextLost();
      if (!lost) return this.session;
      this.disposeSession();
    }
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const pipeline = new Pipeline(canvas, STAGES);
    const gl = pipeline.gl;
    const session: ThumbSession = {
      canvas,
      pipeline,
      gl,
      targetFbo: null,
      targetTex: null,
      targetW: 0,
      targetH: 0,
      readBuf: null,
    };
    canvas.addEventListener?.("webglcontextlost", (ev) => {
      ev.preventDefault?.();
      if (this.session === session) {
        this.disposeSession();
      }
    });
    this.session = session;
    return session;
  }

  private disposeSession(): void {
    const s = this.session;
    if (!s) return;
    this.session = null;
    try {
      if (s.targetFbo) s.gl.deleteFramebuffer(s.targetFbo);
      if (s.targetTex) s.gl.deleteTexture(s.targetTex);
      s.pipeline.dispose();
      s.gl.getExtension("WEBGL_lose_context")?.loseContext();
    } catch {
      // ignorer oppryddingsfeil på tapt kontekst
    }
  }

  private ensureTarget(session: ThumbSession, minW: number, minH: number): WebGLFramebuffer {
    if (session.targetFbo && session.targetTex && session.targetW >= minW && session.targetH >= minH) {
      return session.targetFbo;
    }
    const gl = session.gl;
    const nextW = Math.max(session.targetW, minW);
    const nextH = Math.max(session.targetH, minH);
    if (session.targetFbo) gl.deleteFramebuffer(session.targetFbo);
    if (session.targetTex) gl.deleteTexture(session.targetTex);
    session.targetFbo = null;
    session.targetTex = null;
    session.targetW = 0;
    session.targetH = 0;

    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) {
      if (tex) gl.deleteTexture(tex);
      if (fbo) gl.deleteFramebuffer(fbo);
      throw new Error("Kunne ikke opprette miniatyr-framebuffer");
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, nextW, nextH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      throw new Error("Ufullstendig miniatyr-framebuffer");
    }
    session.targetTex = tex;
    session.targetFbo = fbo;
    session.targetW = nextW;
    session.targetH = nextH;
    return fbo;
  }

  private ensureReadBuffer(session: ThumbSession, tw: number, th: number): Uint8Array {
    const needed = tw * th * 4;
    if (!session.readBuf || session.readBuf.length < needed) {
      session.readBuf = new Uint8Array(needed);
    }
    return session.readBuf;
  }

  private async renderFromDisk(file: FileEntry): Promise<void> {
    const json = await api.loadEdits(file.id);
    if (!json) return;
    const settings = fromSidecar(json);
    const img = parsePreview(
      await api.loadExportSource(file.id, BACKGROUND_SOURCE, settings.rawHighlight, settings.rawWhiteBalance),
    );
    const imgLong = Math.max(img.width, img.height);
    const srcLong = Math.max(file.width ?? 0, file.height ?? 0, imgLong);
    const previewLong = Math.max(1, Math.min(PREVIEW_SIZE, srcLong));
    await this.render(file, img, settings, json, imgLong / previewLong);
  }

  /**
   * @param sourceScale kildepiksler per forhåndsvisningspiksel (1 i editoren, < 1 i bakgrunnen).
   * @param editJson sidecar-dokumentet som rendres – backend lagrer bare hvis det fortsatt gjelder.
   */
  private async render(
    file: FileEntry,
    img: PreviewImage,
    settings: DevelopSettings,
    editJson: string,
    sourceScale: number,
  ): Promise<void> {
    const base = geometryFor(settings, img.width, img.height);
    const k = Math.max(1, Math.max(base.outW, base.outH) / RENDER_LONG);
    const geometry: Geometry = {
      ...base,
      outW: Math.max(1, Math.round(base.outW / k)),
      outH: Math.max(1, Math.round(base.outH / k)),
      m: compose(base.m, [k, 0, 0, 0, k, 0]),
    };

    let lutData: LutData | null = null;
    if (settings.lut && !this.session?.pipeline.hasLut(settings.lut)) {
      try {
        lutData = await this.luts.get(settings.lut);
      } catch {
        lutData = null; // miniatyren lages uten LUT heller enn ikke i det hele tatt
      }
    }

    let filmTable: FilmTable | null = null;
    if (settings.filmStock && img.sourceIsRaw && !this.session?.pipeline.hasFilmTable(settings.filmStock)) {
      filmTable = await loadFilmTable(settings.filmStock);
    }

    const input: RenderInput = {
      settings,
      sourceIsRaw: img.sourceIsRaw,
      grainSeed: grainSeedFor(relName(file)),
      grainCoordScale: 1 / sourceScale,
      pixelScale: sourceScale,
      geometry,
    };

    const body = await this.renderToThumbBody(file.id, editJson, img, input, lutData, filmTable);
    if (await api.saveEditedThumb(body)) this.updated(file.id);
  }

  private async renderToThumbBody(
    fileId: number,
    editJson: string,
    img: PreviewImage,
    input: RenderInput,
    lutData: LutData | null,
    filmTable: FilmTable | null,
  ): Promise<Uint8Array> {
    const session = this.ensureSession();
    const { pipeline, gl } = session;
    try {
      pipeline.setImage(img.width, img.height, img.data);
      if (filmTable && input.settings.filmStock && !pipeline.hasFilmTable(input.settings.filmStock)) {
        pipeline.setFilmTable(input.settings.filmStock, filmTable);
      }
      if (lutData && input.settings.lut && !pipeline.hasLut(input.settings.lut)) {
        pipeline.setLut(input.settings.lut, lutData);
      }

      const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | number[] | null;
      const maxGpuDim = Math.min(dims?.[0] ?? RENDER_LONG, dims?.[1] ?? RENDER_LONG, pipeline.maxTextureSize);
      const tile = computeExportTileSize(RENDER_LONG, maxGpuDim, input);

      const W = input.geometry?.outW ?? img.width;
      const H = input.geometry?.outH ?? img.height;
      const targetW = Math.min(tile, W);
      const targetH = Math.min(tile, H);
      const fbo = this.ensureTarget(session, targetW, targetH);
      const readU = this.ensureReadBuffer(session, targetW, targetH);

      const header = encodeHeader({ fileId, edit: editJson, width: W, height: H, bits: 8 });
      const body = new Uint8Array(header.length + W * H * 3);
      body.set(header, 0);
      const out8 = body.subarray(header.length);

      const cols = Math.ceil(W / tile);
      const rows = Math.ceil(H / tile);
      const totalTiles = cols * rows;
      let tileIndex = 0;

      for (let ty = 0; ty < H; ty += tile) {
        for (let tx = 0; tx < W; tx += tile) {
          if (typeof gl.isContextLost === "function" && gl.isContextLost()) {
            throw new Error("WebGL-konteksten gikk tapt under miniatyrrendering");
          }
          const tw = Math.min(tile, W - tx);
          const th = Math.min(tile, H - ty);
          pipeline.render({ scale: 1, offsetX: -tx, offsetY: -ty }, input, false, {
            framebuffer: fbo,
            width: tw,
            height: th,
          });
          gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
          gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, readU);
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          if (typeof gl.isContextLost === "function" && gl.isContextLost()) {
            throw new Error("WebGL-konteksten gikk tapt under lesing av miniatyrpiksler");
          }

          for (let r = 0; r < th; r++) {
            const y = ty + th - 1 - r;
            let src = r * tw * 4;
            let dst = (y * W + tx) * 3;
            for (let c = 0; c < tw; c++, src += 4, dst += 3) {
              out8[dst] = readU[src] ?? 0;
              out8[dst + 1] = readU[src + 1] ?? 0;
              out8[dst + 2] = readU[src + 2] ?? 0;
            }
          }
          tileIndex++;
          if (totalTiles > 1 && tileIndex < totalTiles) {
            await sleep(0);
            if (this.session !== session) {
              throw new Error("Miniatyrøkten ble avsluttet under flisrendering");
            }
          }
        }
      }
      return body;
    } catch (err) {
      // Ved tapt GL-kontekst eller FBO-/pipeline-feil nullstilles økten så neste bilde oppretter en ny.
      if (this.session === session) this.disposeSession();
      throw err;
    }
  }
}

export const editedThumbs = new EditedThumbs();
