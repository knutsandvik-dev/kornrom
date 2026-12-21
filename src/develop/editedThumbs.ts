// Redigerte miniatyrer (trinn 13): rendrer en liten versjon av bildet MED redigeringene
// (samme shadere, beskjæring, LUT, korn som visning og eksport) og lagrer den i backend.
//
// To kilder:
//   1. Redigeringsvisningen: etter hver lagring rendres miniatyren fra forhåndsvisningen som
//      allerede ligger i minnet (rask, ingen ny dekoding).
//   2. Bakgrunn: bilder som er redigert, men mangler oppdatert miniatyr (eldre redigeringer,
//      endret utenfor appen) – dekodes i lav oppløsning og rendres én om gangen.
import { api, bumpThumb, type FileEntry } from "../api";
import type { RenderInput } from "../gl/pass";
import { grainSeedFor } from "../gl/passes/grain";
import { STAGES } from "./editor";
import { renderToBody } from "./exporter";
import { compose, geometryFor, type Geometry } from "./geometry";
import { LutStore } from "./lut";
import { parsePreview, type PreviewImage } from "./previewData";
import { fromSidecar, toSidecar, type DevelopSettings } from "./settings";

/** Lengste side vi rendrer i (backend skalerer videre ned til 512 med god filtrering). */
const RENDER_LONG = 1024;
/** Kildestørrelse for bakgrunnsrendering. */
const BACKGROUND_SOURCE = 1024;
/** Forhåndsvisningens størrelse i editoren – korn og halation er definert i disse pikslene. */
const PREVIEW_SIZE = 2048;
const SAVE_DEBOUNCE_MS = 800;
const MAX_CHECK = 5000;
const IDLE_MS = 30;
const PAUSED_POLL_MS = 1500;

export interface EditedThumbHooks {
  /** Bakgrunnsarbeid venter mens dette er sant (f.eks. i redigeringsvisningen). */
  paused(): boolean;
  /** En ny miniatyr er klar for bildet. */
  onUpdated(fileId: number): void;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

function relName(f: FileEntry): string {
  return f.folder ? `${f.folder}/${f.fileName}` : f.fileName;
}

class EditedThumbs {
  private hooks: EditedThumbHooks = { paused: () => false, onUpdated: () => {} };
  private readonly timers = new Map<number, number>();
  private readonly known = new Map<number, FileEntry>();
  private readonly queue: number[] = [];
  private readonly queued = new Set<number>();
  private pumping = false;
  private chain: Promise<void> = Promise.resolve();
  private readonly luts = new LutStore(api);

  configure(hooks: EditedThumbHooks): void {
    this.hooks = hooks;
  }

  /** Kalles av editoren etter lagring. `settings === null` = redigeringene ble fjernet. */
  afterSave(file: FileEntry, settings: DevelopSettings | null, preview: PreviewImage | null): void {
    window.clearTimeout(this.timers.get(file.id));
    this.timers.delete(file.id);
    if (!settings) {
      this.updated(file.id);
      return;
    }
    if (!preview) return;
    const editJson = toSidecar(settings);
    this.timers.set(
      file.id,
      window.setTimeout(() => {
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

  private updated(fileId: number): void {
    bumpThumb(fileId);
    this.hooks.onUpdated(fileId);
  }

  /** Én rendering om gangen (hver bruker en egen, kortlivet WebGL-kontekst). */
  private run(job: () => Promise<void>): Promise<void> {
    const p = this.chain.then(job);
    this.chain = p.catch(() => undefined);
    return p;
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
    this.pumping = true;
    let done = 0;
    try {
      while (this.queue.length > 0) {
        if (this.hooks.paused()) {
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
        await sleep(IDLE_MS);
      }
    } finally {
      this.pumping = false;
      if (done > 0) console.info(`Kornrom: ${done} redigerte miniatyrer oppdatert`);
    }
  }

  private async renderFromDisk(file: FileEntry): Promise<void> {
    const json = await api.loadEdits(file.id);
    if (!json) return;
    const settings = fromSidecar(json);
    const img = parsePreview(await api.loadExportSource(file.id, BACKGROUND_SOURCE, settings.rawHighlight, settings.rawWhiteBalance));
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
    let lut: { id: string; data: Awaited<ReturnType<LutStore["get"]>> } | null = null;
    if (settings.lut) {
      try {
        lut = { id: settings.lut, data: await this.luts.get(settings.lut) };
      } catch {
        lut = null; // miniatyren lages uten LUT heller enn ikke i det hele tatt
      }
    }
    const input: RenderInput = {
      settings,
      sourceIsRaw: img.sourceIsRaw,
      grainSeed: grainSeedFor(relName(file)),
      grainCoordScale: 1 / sourceScale,
      pixelScale: sourceScale,
      geometry,
    };
    const rendered = await renderToBody(STAGES, img, input, {
      header: { fileId: file.id, edit: editJson },
      wantBits: 8,
      lut,
      onProgress: () => {},
      isCancelled: () => false,
    });
    if (await api.saveEditedThumb(rendered.body)) this.updated(file.id);
  }
}

export const editedThumbs = new EditedThumbs();
