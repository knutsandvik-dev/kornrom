// Redigeringsvisningen: laster forhåndsvisning, styrer zoom/panorering, glidere og før/etter.
import "./editor.css";

import { api, type FileEntry } from "../api";
import { Pipeline } from "../gl/pipeline";
import { exposurePass } from "../gl/passes/exposure";
import { outputSrgbPass } from "../gl/passes/outputSrgb";
import { DevelopPanel } from "./panel";
import { parsePreview } from "./previewData";
import { cloneDefaults, type DevelopSettings } from "./settings";
import { Viewport } from "./viewport";

/** Lengste side på forhåndsvisningen (begrenses også av GPU-ens maks teksturstørrelse). */
const PREVIEW_SIZE = 2560;
/** Rekkefølgen her ER fargepipelinen (a–i). Trinn 4b legger til WB, høylys/skygger, kurve … */
const PASSES = [exposurePass];

export interface EditorElements {
  view: HTMLElement;
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  loading: HTMLElement;
  error: HTMLElement;
  title: HTMLElement;
  size: HTMLElement;
  zoom: HTMLElement;
  back: HTMLButtonElement;
  fit: HTMLButtonElement;
  zoom100: HTMLButtonElement;
  before: HTMLButtonElement;
  panel: HTMLElement;
}

export interface EditorCallbacks {
  onClose(): void;
  onStatus(text: string, isError?: boolean): void;
}

interface Drag {
  id: number;
  x: number;
  y: number;
  moved: boolean;
}

export class Editor {
  private pipeline: Pipeline | null = null;
  private pipelineError: string | null = null;
  private readonly viewport = new Viewport();
  private readonly panel: DevelopPanel;
  private settings: DevelopSettings = cloneDefaults();
  private bypass = false;
  private file: FileEntry | null = null;
  private loadToken = 0;
  private frame = 0;
  private drag: Drag | null = null;
  private _active = false;

  constructor(
    private readonly el: EditorElements,
    private readonly cb: EditorCallbacks,
  ) {
    this.panel = new DevelopPanel(
      el.panel,
      (key, value) => {
        this.settings[key] = value;
        this.requestRender();
      },
      () => {
        this.settings = cloneDefaults();
        this.panel.setValues(this.settings);
        this.requestRender();
      },
    );

    el.back.addEventListener("click", () => this.close());
    el.fit.addEventListener("click", () => {
      this.viewport.applyFit();
      this.afterViewChange();
    });
    el.zoom100.addEventListener("click", () => {
      this.viewport.zoom100();
      this.afterViewChange();
    });
    el.before.addEventListener("click", () => this.toggleBypass());

    new ResizeObserver(() => this.resize()).observe(el.stage);

    const canvas = el.canvas;
    canvas.addEventListener("pointerdown", (ev) => this.onPointerDown(ev));
    canvas.addEventListener("pointermove", (ev) => this.onPointerMove(ev));
    canvas.addEventListener("pointerup", (ev) => this.onPointerUp(ev));
    canvas.addEventListener("pointercancel", () => this.endDrag());
    canvas.addEventListener("wheel", (ev) => this.onWheel(ev), { passive: false });
    canvas.addEventListener("webglcontextlost", (ev) => {
      ev.preventDefault();
      this.showError("Grafikkonteksten gikk tapt – prøver å gjenopprette …");
    });
    canvas.addEventListener("webglcontextrestored", () => {
      try {
        this.pipeline?.restore();
        this.showError(null);
        this.requestRender();
      } catch (err) {
        this.showError(`Kunne ikke gjenopprette grafikken: ${errorText(err)}`);
      }
    });
  }

  get active(): boolean {
    return this._active;
  }

  get currentFile(): FileEntry | null {
    return this.file;
  }

  open(file: FileEntry): void {
    this._active = true;
    this.el.view.hidden = false;
    this.file = file;
    this.settings = cloneDefaults(); // lagring i sidecar kommer i trinn 4b
    this.panel.setValues(this.settings);
    this.setBypass(false);
    this.el.title.textContent = file.folder ? `${file.folder}/${file.fileName}` : file.fileName;
    this.el.size.textContent = "";
    this.showError(null);
    this.resize();

    const pipeline = this.ensurePipeline();
    if (!pipeline) return;
    pipeline.clearImage();
    this.viewport.setImage(0, 0);
    this.updateZoomLabel();
    this.requestRender();
    void this.load(file, pipeline);
  }

  close(): void {
    if (!this._active) return;
    this._active = false;
    this.loadToken++; // ignorer pågående lasting
    this.endDrag();
    this.el.view.hidden = true;
    this.el.loading.hidden = true;
    this.cb.onClose();
  }

  /** Tastatursnarveier – kalles fra main.ts mens redigeringsvisningen er aktiv. */
  handleKey(ev: KeyboardEvent): void {
    const t = ev.target;
    if (t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return;
    if (t instanceof HTMLInputElement && t.type !== "range" && t.type !== "checkbox") return;
    if (ev.ctrlKey || ev.metaKey) return;

    const onSlider = t instanceof HTMLInputElement && t.type === "range";
    switch (ev.key) {
      case "Escape":
        ev.preventDefault();
        this.close();
        return;
      case "\\":
        ev.preventDefault();
        this.toggleBypass();
        return;
    }
    if (onSlider || !this.viewport.hasImage) return;
    switch (ev.key) {
      case "z":
      case "Z": {
        const c = this.canvasCenter();
        this.viewport.toggleFit(c.x, c.y);
        break;
      }
      case "0":
        this.viewport.applyFit();
        break;
      case "+":
      case "=":
        this.viewport.zoomStep(1);
        break;
      case "-":
        this.viewport.zoomStep(-1);
        break;
      default:
        return;
    }
    ev.preventDefault();
    this.afterViewChange();
  }

  // ---------- Lasting ----------

  private ensurePipeline(): Pipeline | null {
    if (this.pipeline) return this.pipeline;
    if (this.pipelineError) {
      this.showError(this.pipelineError);
      return null;
    }
    try {
      this.pipeline = new Pipeline(this.el.canvas, PASSES, outputSrgbPass);
      return this.pipeline;
    } catch (err) {
      this.pipelineError =
        `Redigering krever WebGL2, men det kunne ikke startes:\n${errorText(err)}\n\n` +
        "Linux: prøv å starte med WEBKIT_DISABLE_DMABUF_RENDERER=1 npm run tauri dev\n" +
        "og sjekk at grafikkdriveren er installert.";
      this.showError(this.pipelineError);
      return null;
    }
  }

  private async load(file: FileEntry, pipeline: Pipeline): Promise<void> {
    const token = ++this.loadToken;
    this.el.loading.hidden = false;
    const t0 = performance.now();
    try {
      const maxSize = Math.min(PREVIEW_SIZE, pipeline.maxTextureSize);
      const buf = await api.loadPreview(file.id, maxSize);
      if (token !== this.loadToken) return;
      const img = parsePreview(buf);
      pipeline.setImage(img.width, img.height, img.data);
      this.viewport.setImage(img.width, img.height);
      this.resize();
      this.el.size.textContent = `${img.width} × ${img.height}`;
      const ms = Math.round(performance.now() - t0);
      this.cb.onStatus(`${file.fileName} · forhåndsvisning ${img.width}×${img.height} · lastet på ${ms} ms`);
    } catch (err) {
      if (token !== this.loadToken) return;
      this.showError(`Kunne ikke åpne bildet:\n${errorText(err)}`);
      this.cb.onStatus(`Kunne ikke åpne ${file.fileName}`, true);
    } finally {
      if (token === this.loadToken) this.el.loading.hidden = true;
    }
  }

  // ---------- Visning ----------

  private dpr(): number {
    return window.devicePixelRatio || 1;
  }

  private resize(): void {
    const stage = this.el.stage;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (w === 0 || h === 0) return; // skjult
    const dpr = this.dpr();
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    if (this.el.canvas.width !== cw || this.el.canvas.height !== ch) {
      this.el.canvas.width = cw;
      this.el.canvas.height = ch;
    }
    this.viewport.resize(cw, ch, Math.round(16 * dpr));
    this.afterViewChange();
  }

  private afterViewChange(): void {
    this.updateZoomLabel();
    this.el.canvas.classList.toggle("can-pan", this.viewport.canPan);
    this.requestRender();
  }

  private updateZoomLabel(): void {
    this.el.zoom.textContent = this.viewport.label();
  }

  private requestRender(): void {
    if (this.frame || !this._active) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.pipeline?.render(this.viewport, this.settings, this.bypass);
    });
  }

  private toggleBypass(): void {
    this.setBypass(!this.bypass);
    this.requestRender();
  }

  private setBypass(on: boolean): void {
    this.bypass = on;
    this.el.before.setAttribute("aria-pressed", String(on));
    this.el.before.classList.toggle("active", on);
    this.el.before.textContent = on ? "Viser FØR (\\)" : "Før/etter (\\)";
  }

  private showError(message: string | null): void {
    this.el.error.hidden = message === null;
    this.el.error.textContent = message ?? "";
  }

  private canvasCenter(): { x: number; y: number } {
    return { x: this.el.canvas.width / 2, y: this.el.canvas.height / 2 };
  }

  private devicePoint(ev: MouseEvent): { x: number; y: number } {
    const rect = this.el.canvas.getBoundingClientRect();
    const dpr = this.dpr();
    return { x: (ev.clientX - rect.left) * dpr, y: (ev.clientY - rect.top) * dpr };
  }

  // ---------- Mus ----------

  private onPointerDown(ev: PointerEvent): void {
    if (ev.button !== 0 || !this.viewport.hasImage) return;
    this.el.canvas.setPointerCapture(ev.pointerId);
    this.drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, moved: false };
  }

  private onPointerMove(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    const dx = ev.clientX - d.x;
    const dy = ev.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    d.x = ev.clientX;
    d.y = ev.clientY;
    if (!this.viewport.canPan) return;
    this.el.canvas.classList.add("panning");
    const dpr = this.dpr();
    this.viewport.panBy(dx * dpr, dy * dpr);
    this.afterViewChange();
  }

  private onPointerUp(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    if (!d.moved) {
      const p = this.devicePoint(ev);
      this.viewport.toggleFit(p.x, p.y);
      this.afterViewChange();
    }
    this.endDrag();
  }

  private endDrag(): void {
    if (this.drag && this.el.canvas.hasPointerCapture(this.drag.id)) {
      this.el.canvas.releasePointerCapture(this.drag.id);
    }
    this.drag = null;
    this.el.canvas.classList.remove("panning");
  }

  private onWheel(ev: WheelEvent): void {
    if (!this.viewport.hasImage) return;
    ev.preventDefault();
    const perUnit = ev.deltaMode === 1 ? 0.05 : ev.deltaMode === 2 ? 0.5 : 0.0015;
    const delta = Math.max(-200, Math.min(200, ev.deltaY)); // temmer «turbo»-hjul
    const factor = Math.exp(-delta * perUnit);
    const p = this.devicePoint(ev);
    this.viewport.zoomTo(this.viewport.scale * factor, p.x, p.y);
    this.afterViewChange();
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
