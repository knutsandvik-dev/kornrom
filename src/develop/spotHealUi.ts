// UI-kontroller og overlegg for ikke-destruktiv retusjering i Rediger (WebGL2):
// Heal (auto), Patch (tekstur fra kilde), Klone (direkte kopi) og Viskelær (klikk/sveip for å slette).
import "./spotHealUi.css";
import { getLocale, t } from "../i18n";
import type { Geometry } from "./geometry";
import {
  DEFAULT_SPOT_FEATHER,
  DEFAULT_SPOT_OPACITY,
  MAX_SPOT_HEALS,
  distanceToSpotHeal,
  spotHealMode,
  type SpotHeal,
  type SpotHealMode,
} from "./spotHeals";

const fmtDec = (s: string): string => (getLocale() === "en" ? s : s.replace(".", ","));

export type RetouchToolMode = SpotHealMode | "erase";

export interface SpotHealHost {
  spots(): readonly SpotHeal[];
  source(): { w: number; h: number } | null;
  geometry(): Geometry | undefined;
  view(): { scale: number; offsetX: number; offsetY: number; dpr: number };
  locked(): boolean;
  canvas(): HTMLCanvasElement;
  update(next: SpotHeal[]): void;
  preview?(next: SpotHeal[]): void;
  status(text: string, isError?: boolean): void;
  onActivate?: () => void;
}

export class SpotHealTool {
  private _active = false;
  private mode: RetouchToolMode = "heal";
  private brushRadius = 0.014;
  private feather = DEFAULT_SPOT_FEATHER;
  private opacity = DEFAULT_SPOT_OPACITY;
  private sourcePt: { x: number; y: number } | null = null;
  private showMarkers = true;
  private pointerScreen: { x: number; y: number } | null = null;
  private dragStart: { x: number; y: number; id: number } | null = null;
  private dragCurrent: { x: number; y: number } | null = null;
  private erasing = false;
  private draggingSourceIdx: number | null = null;
  private draggingTargetIdx: number | null = null;
  private selectedIdx: number | null = null;
  private dragPendingSpots: SpotHeal[] | null = null;
  private dragRaf = 0;
  private readonly root: HTMLDivElement;
  private readonly overlay: HTMLDivElement;
  private readonly linksSvg: SVGSVGElement;
  private readonly markersLayer: HTMLDivElement;
  private readonly cursorEl: HTMLDivElement;
  private readonly cursorInner: HTMLDivElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly markersBtn: HTMLButtonElement;
  private readonly modeBtns = new Map<RetouchToolMode, HTMLButtonElement>();
  private readonly sizeInput: HTMLInputElement;
  private readonly sizeOut: HTMLOutputElement;
  private readonly featherInput: HTMLInputElement;
  private readonly featherOut: HTMLOutputElement;
  private readonly undoBtn: HTMLButtonElement;
  private readonly clearBtn: HTMLButtonElement;
  private readonly meta: HTMLParagraphElement;

  constructor(
    stage: HTMLElement,
    private readonly host: SpotHealHost,
  ) {
    this.root = document.createElement("div");
    this.root.className = "kr-spot-heal-group";

    const row = document.createElement("div");
    row.className = "kr-spot-heal-row";
    this.toggleBtn = document.createElement("button");
    this.toggleBtn.type = "button";
    this.toggleBtn.className = "small kr-spot-heal-toggle";
    this.toggleBtn.textContent = t("heal.toggle");
    this.toggleBtn.title = t("heal.toggleTip");
    this.toggleBtn.setAttribute("aria-pressed", "false");
    this.toggleBtn.addEventListener("click", () => this.toggle());

    this.markersBtn = document.createElement("button");
    this.markersBtn.type = "button";
    this.markersBtn.className = "small";
    this.markersBtn.textContent = t("heal.markers");
    this.markersBtn.title = t("heal.markersTip");
    this.markersBtn.setAttribute("aria-pressed", "true");
    this.markersBtn.addEventListener("click", () => {
      this.showMarkers = !this.showMarkers;
      this.markersBtn.setAttribute("aria-pressed", String(this.showMarkers));
      this.layout();
    });

    this.undoBtn = document.createElement("button");
    this.undoBtn.type = "button";
    this.undoBtn.className = "small";
    this.undoBtn.textContent = t("heal.undo");
    this.undoBtn.title = t("heal.undoTip");
    this.undoBtn.addEventListener("click", () => this.undoLast());

    this.clearBtn = document.createElement("button");
    this.clearBtn.type = "button";
    this.clearBtn.className = "small";
    this.clearBtn.textContent = t("heal.clear");
    this.clearBtn.title = t("heal.clearTip");
    this.clearBtn.addEventListener("click", () => this.clearAll());
    row.append(this.toggleBtn, this.markersBtn, this.undoBtn, this.clearBtn);

    const modesRow = document.createElement("div");
    modesRow.className = "kr-spot-heal-modes";
    modesRow.setAttribute("role", "group");
    modesRow.setAttribute("aria-label", t("heal.modesAria"));
    const modeDefs: Array<{ id: RetouchToolMode; label: string; tip: string }> = [
      { id: "heal", label: t("heal.mode.heal"), tip: t("heal.mode.healTip") },
      { id: "patch", label: t("heal.mode.patch"), tip: t("heal.mode.patchTip") },
      { id: "clone", label: t("heal.mode.clone"), tip: t("heal.mode.cloneTip") },
      { id: "redeye", label: t("heal.mode.redeye"), tip: t("heal.mode.redeyeTip") },
      { id: "erase", label: t("heal.mode.erase"), tip: t("heal.mode.eraseTip") },
    ];
    for (const def of modeDefs) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "kr-spot-heal-mode";
      b.dataset.mode = def.id;
      b.textContent = def.label;
      b.title = def.tip;
      b.setAttribute("aria-pressed", String(def.id === this.mode));
      b.addEventListener("click", () => {
        this.setMode(def.id);
        if (!this._active) this.setActive(true);
      });
      this.modeBtns.set(def.id, b);
      modesRow.append(b);
    }

    const mkSlider = (
      labelText: string,
      min: string,
      max: string,
      step: string,
      value: string,
      fmt: (v: string) => string,
      onInput: (num: number) => void,
    ) => {
      const lbl = document.createElement("label");
      lbl.className = "kr-spot-heal-slider";
      const name = document.createElement("span");
      name.textContent = labelText;
      const input = document.createElement("input");
      input.type = "range";
      input.min = min;
      input.max = max;
      input.step = step;
      input.value = value;
      const out = document.createElement("output");
      out.textContent = fmt(value);
      input.addEventListener("input", () => {
        out.textContent = fmt(input.value);
        onInput(Number(input.value));
        this.updateCursor();
      });
      lbl.append(name, input, out);
      return { lbl, input, out };
    };

    const sizeS = mkSlider(
      t("heal.brush"),
      "0.4", "5", "0.1",
      (this.brushRadius * 100).toFixed(1),
      (v) => `${fmtDec(v)} %`,
      (n) => { this.brushRadius = n / 100; },
    );
    this.sizeInput = sizeS.input;
    this.sizeOut = sizeS.out;

    const featherS = mkSlider(
      t("heal.feather"),
      "0", "100", "5",
      String(Math.round(this.feather * 100)),
      (v) => `${v} %`,
      (n) => { this.feather = n / 100; },
    );
    this.featherInput = featherS.input;
    this.featherOut = featherS.out;

    const opacityS = mkSlider(
      t("heal.opacity"),
      "10", "100", "5",
      String(Math.round(this.opacity * 100)),
      (v) => `${v} %`,
      (n) => { this.opacity = n / 100; },
    );

    this.meta = document.createElement("p");
    this.meta.className = "kr-spot-heal-meta";

    this.root.append(row, modesRow, sizeS.lbl, featherS.lbl, opacityS.lbl, this.meta);

    this.overlay = document.createElement("div");
    this.overlay.className = "kr-spot-heal-overlay";
    this.overlay.hidden = true;
    this.linksSvg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    this.linksSvg.classList.add("kr-spot-heal-links");
    this.markersLayer = document.createElement("div");
    this.cursorEl = document.createElement("div");
    this.cursorEl.className = "kr-spot-heal-cursor mode-heal";
    this.cursorEl.hidden = true;
    this.cursorInner = document.createElement("div");
    this.cursorInner.className = "kr-spot-heal-cursor-inner";
    this.cursorEl.append(this.cursorInner);
    this.overlay.append(this.linksSvg, this.markersLayer, this.cursorEl);
    stage.append(this.overlay);

    this.host.canvas().addEventListener("pointerleave", () => {
      this.pointerScreen = null;
      this.cursorEl.hidden = true;
    });
    this.sync();
  }

  get element(): HTMLElement {
    return this.root;
  }

  get active(): boolean {
    return this._active;
  }

  setMode(mode: RetouchToolMode): void {
    this.mode = mode;
    for (const [id, b] of this.modeBtns) {
      b.setAttribute("aria-pressed", String(id === mode));
    }
    this.updateCursor();
    this.updateStatusHint();
    this.layout();
  }

  private updateStatusHint(): void {
    if (!this._active) return;
    if (this.mode === "erase") this.host.status(t("heal.status.erase"));
    else if (this.mode === "redeye") this.host.status(t("heal.status.redeye"));
    else if (this.mode === "clone") this.host.status(t("heal.status.clone"));
    else if (this.mode === "patch") this.host.status(t("heal.status.patch"));
    else this.host.status(t("heal.activeStatus"));
  }

  toggle(): void {
    this.setActive(!this._active);
  }

  setActive(on: boolean): void {
    if (on && (this.host.locked() || !this.host.source())) {
      this.host.status(t("heal.openFirst"), true);
      return;
    }
    if (this.dragRaf) {
      window.cancelAnimationFrame(this.dragRaf);
      this.dragRaf = 0;
    }
    this.dragPendingSpots = null;
    this._active = on;
    this.dragStart = null;
    this.dragCurrent = null;
    this.erasing = false;
    this.draggingSourceIdx = null;
    this.draggingTargetIdx = null;
    this.selectedIdx = null;
    this.toggleBtn.setAttribute("aria-pressed", String(on));
    this.host.canvas().classList.toggle("spot-heal-active", on);
    if (on) {
      this.host.onActivate?.();
      this.updateStatusHint();
    } else {
      this.cursorEl.hidden = true;
    }
    this.layout();
  }

  reset(): void {
    if (this.dragRaf) {
      window.cancelAnimationFrame(this.dragRaf);
      this.dragRaf = 0;
    }
    this.dragPendingSpots = null;
    this._active = false;
    this.dragStart = null;
    this.dragCurrent = null;
    this.erasing = false;
    this.draggingSourceIdx = null;
    this.sourcePt = null;
    this.pointerScreen = null;
    this.toggleBtn.setAttribute("aria-pressed", "false");
    this.host.canvas().classList.remove("spot-heal-active");
    this.overlay.hidden = true;
    this.markersLayer.replaceChildren();
    this.linksSvg.replaceChildren();
    this.cursorEl.hidden = true;
    this.sync();
  }

  handleKey(ev: KeyboardEvent): boolean {
    if (!this._active) return false;
    if (ev.key === "Escape") {
      ev.preventDefault();
      this.setActive(false);
      return true;
    }
    if ((ev.key === "Delete" || ev.key === "Backspace") && this.selectedIdx !== null && !this.host.locked()) {
      ev.preventDefault();
      const idx = this.selectedIdx;
      this.selectedIdx = null;
      this.host.update(this.host.spots().filter((_, i) => i !== idx));
      this.sync();
      return true;
    }
    if (ev.key === "[" || ev.key === "]") {
      ev.preventDefault();
      if (ev.shiftKey) {
        const delta = ev.key === "]" ? 0.1 : -0.1;
        this.feather = Math.max(0, Math.min(1, this.feather + delta));
        const pct = String(Math.round(this.feather * 100));
        this.featherInput.value = pct;
        this.featherOut.textContent = `${pct} %`;
        this.updateCursor();
        this.host.status(t("heal.featherStatus", { pct }));
      } else {
        const delta = ev.key === "]" ? 0.002 : -0.002;
        this.brushRadius = Math.max(0.004, Math.min(0.05, this.brushRadius + delta));
        const pct = (this.brushRadius * 100).toFixed(1);
        this.sizeInput.value = pct;
        this.sizeOut.textContent = `${fmtDec(pct)} %`;
        this.updateCursor();
        this.host.status(t("heal.brushStatus", { pct: fmtDec(pct) }));
      }
      return true;
    }
    const lower = ev.key.toLowerCase();
    if (!ev.ctrlKey && !ev.metaKey && !ev.altKey) {
      if (lower === "h") { this.setMode("heal"); return true; }
      if (lower === "p") { this.setMode("patch"); return true; }
      if (lower === "k") { this.setMode("clone"); return true; }
      if (lower === "r") { this.setMode("redeye"); return true; }
      if (lower === "e") { this.setMode("erase"); return true; }
      if (lower === "v") {
        this.showMarkers = !this.showMarkers;
        this.markersBtn.setAttribute("aria-pressed", String(this.showMarkers));
        this.layout();
        return true;
      }
    }
    return false;
  }

  private clientToNormalized(clientX: number, clientY: number): { x: number; y: number } | null {
    const src = this.host.source();
    if (!src) return null;
    const rect = this.host.canvas().getBoundingClientRect();
    const v = this.host.view();
    const fx = (clientX - rect.left) * v.dpr;
    const fy = (clientY - rect.top) * v.dpr;
    const ox = (fx - v.offsetX) / v.scale;
    const oy = (fy - v.offsetY) / v.scale;
    const g = this.host.geometry();
    const sx = g ? g.m[0] * ox + g.m[1] * oy + g.m[2] : ox;
    const sy = g ? g.m[3] * ox + g.m[4] * oy + g.m[5] : oy;
    if (sx < 0 || sy < 0 || sx >= src.w || sy >= src.h) return null;
    return {
      x: Math.round((sx / src.w) * 1e4) / 1e4,
      y: Math.round((sy / src.h) * 1e4) / 1e4,
    };
  }

  private flushDragPreview(list: SpotHeal[]): void {
    this.dragPendingSpots = list;
    if (this.dragRaf) return;
    this.dragRaf = window.requestAnimationFrame(() => {
      this.dragRaf = 0;
      const pending = this.dragPendingSpots;
      this.dragPendingSpots = null;
      if (!pending) return;
      if (this.host.preview) this.host.preview(pending);
      else this.host.update(pending);
    });
  }

  private commitDragPreview(fallback: SpotHeal[]): void {
    if (this.dragRaf) {
      window.cancelAnimationFrame(this.dragRaf);
      this.dragRaf = 0;
    }
    const finalList = this.dragPendingSpots ?? fallback;
    this.dragPendingSpots = null;
    this.host.update(finalList);
  }

  private eraseAt(pt: { x: number; y: number }): void {
    const src = this.host.source();
    if (!src) return;
    const longSide = Math.max(src.w, src.h);
    const aw = src.w / longSide;
    const ah = src.h / longSide;
    const spots = this.host.spots();
    const next = spots.filter((s) => {
      const dist = distanceToSpotHeal(s, pt.x, pt.y, aw, ah);
      return dist > s.r + this.brushRadius * 0.65;
    });
    if (next.length !== spots.length) {
      this.host.update(next);
      this.sync();
    }
  }

  pointerDown(ev: PointerEvent): void {
    const pt = this.clientToNormalized(ev.clientX, ev.clientY);
    if (!pt || this.host.locked()) return;
    if (ev.altKey) {
      this.sourcePt = pt;
      if (this.mode === "heal" || this.mode === "erase" || this.mode === "redeye") this.setMode("clone");
      this.host.status(t("heal.sourceSet"));
      this.layout();
      return;
    }
    if (this.mode === "erase") {
      this.host.canvas().setPointerCapture(ev.pointerId);
      this.erasing = true;
      this.eraseAt(pt);
      return;
    }
    if (this.host.spots().length >= MAX_SPOT_HEALS) {
      this.host.status(t("heal.maxLimit", { max: MAX_SPOT_HEALS }), true);
      return;
    }
    this.host.canvas().setPointerCapture(ev.pointerId);
    this.dragStart = { x: pt.x, y: pt.y, id: ev.pointerId };
    this.dragCurrent = pt;
    this.layout();
  }

  pointerMove(ev: PointerEvent): boolean {
    if (!this._active) return false;
    const rect = this.host.canvas().getBoundingClientRect();
    this.pointerScreen = { x: ev.clientX - rect.left, y: ev.clientY - rect.top };
    this.updateCursor();
    if (this.erasing) {
      const pt = this.clientToNormalized(ev.clientX, ev.clientY);
      if (pt) this.eraseAt(pt);
      return true;
    }
    if (this.dragStart && this.dragStart.id === ev.pointerId) {
      this.dragCurrent = this.clientToNormalized(ev.clientX, ev.clientY) ?? this.dragCurrent;
      this.layout();
      return true;
    }
    return false;
  }

  pointerUp(ev: PointerEvent): boolean {
    if (this.erasing) {
      this.erasing = false;
      if (this.host.canvas().hasPointerCapture(ev.pointerId)) {
        this.host.canvas().releasePointerCapture(ev.pointerId);
      }
      return true;
    }
    const start = this.dragStart;
    if (!start || start.id !== ev.pointerId) return false;
    this.dragStart = null;
    this.dragCurrent = null;
    if (this.host.canvas().hasPointerCapture(ev.pointerId)) {
      this.host.canvas().releasePointerCapture(ev.pointerId);
    }
    const end = this.clientToNormalized(ev.clientX, ev.clientY) ?? start;
    const nr = Math.round(this.brushRadius * 1e4) / 1e4;
    const dist = Math.hypot(end.x - start.x, end.y - start.y);
    const spot: SpotHeal = this.mode !== "redeye" && dist > 0.004
      ? { x: start.x, y: start.y, x2: end.x, y2: end.y, r: nr }
      : { x: start.x, y: start.y, r: nr };
    if (this.mode === "redeye") {
      spot.mode = "redeye";
    } else if (this.mode === "clone" || this.mode === "patch") {
      spot.mode = this.mode;
      const srcPt = this.sourcePt ?? {
        x: Math.min(0.98, Math.max(0.02, start.x + nr * 2.8 > 0.96 ? start.x - nr * 2.8 : start.x + nr * 2.8)),
        y: start.y,
      };
      spot.sx = srcPt.x;
      spot.sy = srcPt.y;
    }
    if (Math.abs(this.feather - DEFAULT_SPOT_FEATHER) > 1e-4) {
      spot.feather = Math.round(this.feather * 100) / 100;
    }
    if (Math.abs(this.opacity - DEFAULT_SPOT_OPACITY) > 1e-4) {
      spot.opacity = Math.round(this.opacity * 100) / 100;
    }
    this.host.update([...this.host.spots(), spot]);
    this.sync();
    return true;
  }

  addAtClientPoint(clientX: number, clientY: number): void {
    const pt = this.clientToNormalized(clientX, clientY);
    if (!pt || this.host.locked()) return;
    const spots = this.host.spots();
    if (spots.length >= MAX_SPOT_HEALS) {
      this.host.status(t("heal.maxLimit", { max: MAX_SPOT_HEALS }), true);
      return;
    }
    const nr = Math.round(this.brushRadius * 1e4) / 1e4;
    this.host.update([...spots, { x: pt.x, y: pt.y, r: nr }]);
    this.sync();
  }

  private undoLast(): void {
    const spots = this.host.spots();
    if (!spots.length || this.host.locked()) return;
    this.host.update(spots.slice(0, -1));
    this.sync();
  }

  private clearAll(): void {
    if (!this.host.spots().length || this.host.locked()) return;
    this.host.update([]);
    this.sync();
  }

  private updateCursor(): void {
    const src = this.host.source();
    if (!this._active || !src || !this.pointerScreen) {
      this.cursorEl.hidden = true;
      return;
    }
    const v = this.host.view();
    const longSide = Math.max(src.w, src.h);
    const diam = Math.max(8, (this.brushRadius * longSide * 2 * v.scale) / v.dpr);
    this.cursorEl.hidden = false;
    this.cursorEl.className = `kr-spot-heal-cursor mode-${this.mode}`;
    this.cursorEl.style.left = `${this.pointerScreen.x}px`;
    this.cursorEl.style.top = `${this.pointerScreen.y}px`;
    this.cursorEl.style.width = `${diam}px`;
    this.cursorEl.style.height = `${diam}px`;
    const innerFrac = 0.96 - this.feather * 0.91;
    const innerDiam = Math.max(2, diam * innerFrac);
    this.cursorInner.hidden = this.mode === "erase";
    this.cursorInner.style.width = `${innerDiam}px`;
    this.cursorInner.style.height = `${innerDiam}px`;
  }

  sync(): void {
    const spots = this.host.spots();
    const n = spots.length;
    this.undoBtn.disabled = n === 0 || this.host.locked();
    this.clearBtn.disabled = n === 0 || this.host.locked();
    this.meta.textContent = n === 0
      ? t("heal.metaEmpty", { max: MAX_SPOT_HEALS })
      : t("heal.metaCount", { n, max: MAX_SPOT_HEALS });
    this.layout();
  }

  layout(): void {
    const src = this.host.source();
    if (!this._active || !src) {
      this.overlay.hidden = true;
      this.markersLayer.replaceChildren();
      this.linksSvg.replaceChildren();
      return;
    }
    this.overlay.hidden = false;
    this.overlay.classList.toggle("is-erasing", this.mode === "erase");
    this.updateCursor();

    const g = this.host.geometry();
    const a = g ? g.m[0] : 1, b = g ? g.m[1] : 0, tx = g ? g.m[2] : 0;
    const c = g ? g.m[3] : 0, d = g ? g.m[4] : 1, ty = g ? g.m[5] : 0;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-8) {
      this.markersLayer.replaceChildren();
      this.linksSvg.replaceChildren();
      return;
    }
    const v = this.host.view();
    const longSide = Math.max(src.w, src.h);
    const toScreen = (nx: number, ny: number): { x: number; y: number } => {
      const rx = nx * src.w - tx;
      const ry = ny * src.h - ty;
      const ox = (d * rx - b * ry) / det;
      const oy = (-c * rx + a * ry) / det;
      return {
        x: (v.offsetX + ox * v.scale) / v.dpr,
        y: (v.offsetY + oy * v.scale) / v.dpr,
      };
    };

    const markerEls: HTMLElement[] = [];
    const linkEls: SVGElement[] = [];

    if (this.showMarkers) {
      const spots = this.host.spots();
      spots.forEach((s, idx) => {
        const mode = spotHealMode(s);
        const p1 = toScreen(s.x, s.y);
        const diam = Math.max(10, (s.r * longSide * 2 * v.scale) / v.dpr);
        const btn = document.createElement("button");
        btn.type = "button";
        if (s.x2 !== undefined && s.y2 !== undefined) {
          const p2 = toScreen(s.x2, s.y2);
          const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
          const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
          btn.className = `kr-spot-heal-marker is-stroke mode-${mode}`;
          btn.style.left = `${(p1.x + p2.x) / 2}px`;
          btn.style.top = `${(p1.y + p2.y) / 2}px`;
          btn.style.width = `${len + diam}px`;
          btn.style.height = `${diam}px`;
          btn.style.transform = `translate(-50%, -50%) rotate(${ang}rad)`;
        } else {
          btn.className = `kr-spot-heal-marker mode-${mode}`;
          btn.style.left = `${p1.x}px`;
          btn.style.top = `${p1.y}px`;
          btn.style.width = `${diam}px`;
          btn.style.height = `${diam}px`;
        }
        btn.className = s.x2 !== undefined && s.y2 !== undefined
          ? `kr-spot-heal-marker is-stroke mode-${mode}${this.selectedIdx === idx ? " is-selected" : ""}`
          : `kr-spot-heal-marker mode-${mode}${this.selectedIdx === idx ? " is-selected" : ""}`;
        btn.title = t("heal.remove", { n: idx + 1 });
        btn.setAttribute("aria-label", t("heal.remove", { n: idx + 1 }));
        btn.addEventListener("pointerdown", (ev) => {
          if (ev.button !== 0 || this.host.locked()) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (ev.altKey || this.mode === "erase") {
            if (this.selectedIdx === idx) this.selectedIdx = null;
            this.host.update(this.host.spots().filter((_, i) => i !== idx));
            this.sync();
            return;
          }
          this.selectedIdx = idx;
          this.draggingTargetIdx = idx;
          this.markersLayer.querySelectorAll(".is-selected").forEach((el) => el.classList.remove("is-selected"));
          btn.classList.add("is-selected");
          btn.setPointerCapture(ev.pointerId);
        });
        btn.addEventListener("pointermove", (ev) => {
          if (this.draggingTargetIdx !== idx) return;
          ev.stopPropagation();
          const np = this.clientToNormalized(ev.clientX, ev.clientY);
          if (!np) return;
          const baseList = this.dragPendingSpots ?? this.host.spots();
          const list = baseList.slice();
          const cur = list[idx];
          if (!cur) return;
          const dx = np.x - cur.x;
          const dy = np.y - cur.y;
          const moved: SpotHeal = { ...cur, x: np.x, y: np.y };
          if (cur.x2 !== undefined && cur.y2 !== undefined) {
            moved.x2 = Math.min(1, Math.max(0, cur.x2 + dx));
            moved.y2 = Math.min(1, Math.max(0, cur.y2 + dy));
          }
          if (cur.sx !== undefined && cur.sy !== undefined) {
            moved.sx = Math.min(1, Math.max(0, cur.sx + dx));
            moved.sy = Math.min(1, Math.max(0, cur.sy + dy));
          }
          list[idx] = moved;
          const pNew1 = toScreen(moved.x, moved.y);
          if (moved.x2 !== undefined && moved.y2 !== undefined) {
            const pNew2 = toScreen(moved.x2, moved.y2);
            btn.style.left = `${(pNew1.x + pNew2.x) / 2}px`;
            btn.style.top = `${(pNew1.y + pNew2.y) / 2}px`;
          } else {
            btn.style.left = `${pNew1.x}px`;
            btn.style.top = `${pNew1.y}px`;
          }
          if (moved.sx !== undefined && moved.sy !== undefined) {
            const psNew = toScreen(moved.sx, moved.sy);
            const sBtn = this.markersLayer.querySelector<HTMLElement>(`.is-source[data-spot-idx="${idx}"]`);
            if (sBtn) { sBtn.style.left = `${psNew.x}px`; sBtn.style.top = `${psNew.y}px`; }
            const linkEl = this.linksSvg.querySelector<SVGLineElement>(`line[data-spot-idx="${idx}"]`);
            if (linkEl) {
              linkEl.setAttribute("x1", String(pNew1.x));
              linkEl.setAttribute("y1", String(pNew1.y));
              linkEl.setAttribute("x2", String(psNew.x));
              linkEl.setAttribute("y2", String(psNew.y));
            }
          }
          this.flushDragPreview(list);
        });
        const endTgtDrag = (ev: PointerEvent) => {
          if (this.draggingTargetIdx !== idx) return;
          this.draggingTargetIdx = null;
          if (btn.hasPointerCapture(ev.pointerId)) btn.releasePointerCapture(ev.pointerId);
          this.commitDragPreview(this.host.spots().slice());
          this.sync();
        };
        btn.addEventListener("pointerup", endTgtDrag);
        btn.addEventListener("pointercancel", endTgtDrag);
        markerEls.push(btn);

        // Flyttbar kilde-ring for Klone og Patch.
        if ((mode === "clone" || mode === "patch") && s.sx !== undefined && s.sy !== undefined) {
          const ps = toScreen(s.sx, s.sy);
          const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
          line.setAttribute("x1", String(p1.x));
          line.setAttribute("y1", String(p1.y));
          line.setAttribute("x2", String(ps.x));
          line.setAttribute("y2", String(ps.y));
          line.setAttribute("class", `kr-spot-heal-link mode-${mode}`);
          line.dataset.spotIdx = String(idx);
          linkEls.push(line);

          const srcBtn = document.createElement("button");
          srcBtn.type = "button";
          srcBtn.dataset.spotIdx = String(idx);
          srcBtn.className = `kr-spot-heal-marker is-source mode-${mode}`;
          srcBtn.style.left = `${ps.x}px`;
          srcBtn.style.top = `${ps.y}px`;
          srcBtn.style.width = `${diam}px`;
          srcBtn.style.height = `${diam}px`;
          srcBtn.title = t("heal.dragSourceTip");
          srcBtn.setAttribute("aria-label", t("heal.dragSourceTip"));
          srcBtn.addEventListener("pointerdown", (ev) => {
            if (ev.button !== 0 || this.host.locked()) return;
            ev.preventDefault();
            ev.stopPropagation();
            this.draggingSourceIdx = idx;
            srcBtn.setPointerCapture(ev.pointerId);
          });
          srcBtn.addEventListener("pointermove", (ev) => {
            if (this.draggingSourceIdx !== idx) return;
            ev.stopPropagation();
            const np = this.clientToNormalized(ev.clientX, ev.clientY);
            if (!np) return;
            const baseList = this.dragPendingSpots ?? this.host.spots();
            const list = baseList.slice();
            const cur = list[idx];
            if (!cur) return;
            list[idx] = { ...cur, sx: np.x, sy: np.y };
            const psNew = toScreen(np.x, np.y);
            srcBtn.style.left = `${psNew.x}px`;
            srcBtn.style.top = `${psNew.y}px`;
            const linkEl = this.linksSvg.querySelector<SVGLineElement>(`line[data-spot-idx="${idx}"]`);
            if (linkEl) {
              linkEl.setAttribute("x2", String(psNew.x));
              linkEl.setAttribute("y2", String(psNew.y));
            }
            this.flushDragPreview(list);
          });
          const endSrcDrag = (ev: PointerEvent) => {
            if (this.draggingSourceIdx !== idx) return;
            this.draggingSourceIdx = null;
            if (srcBtn.hasPointerCapture(ev.pointerId)) srcBtn.releasePointerCapture(ev.pointerId);
            this.commitDragPreview(this.host.spots().slice());
            this.sync();
          };
          srcBtn.addEventListener("pointerup", endSrcDrag);
          srcBtn.addEventListener("pointercancel", endSrcDrag);
          markerEls.push(srcBtn);
        }
      });
    }

    // Aktivt kildepunkt (satt med Alt+klikk)
    if (this.sourcePt && (this.mode === "clone" || this.mode === "patch")) {
      const sp = toScreen(this.sourcePt.x, this.sourcePt.y);
      const pin = document.createElement("div");
      pin.className = `kr-spot-heal-pin mode-${this.mode}`;
      pin.style.left = `${sp.x}px`;
      pin.style.top = `${sp.y}px`;
      markerEls.push(pin);
    }

    // Live forhåndsvisning av linje/ripe mens man drar
    if (this.dragStart && this.dragCurrent) {
      const p1 = toScreen(this.dragStart.x, this.dragStart.y);
      const p2 = toScreen(this.dragCurrent.x, this.dragCurrent.y);
      const line = document.createElementNS("http://www.w3.org/2000/svg", "line");
      line.setAttribute("x1", String(p1.x));
      line.setAttribute("y1", String(p1.y));
      line.setAttribute("x2", String(p2.x));
      line.setAttribute("y2", String(p2.y));
      line.setAttribute("class", "kr-spot-heal-link is-drag");
      linkEls.push(line);
    }

    this.linksSvg.replaceChildren(...linkEls);
    this.markersLayer.replaceChildren(...markerEls);
  }
}
