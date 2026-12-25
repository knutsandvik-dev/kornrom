// Beskjæring og retting av horisont: kontroller i høyre panel + overlegg over bildet.
//
// I beskjæringsmodus (R) viser editoren hele rammen med det roterte bildet, og dette overlegget
// tegner utsnittet med håndtak og tredjedelsrutenett:
//   - dra i håndtak: endre størrelse (låst sideforhold hvis valgt)
//   - dra inne i rammen: flytt utsnittet
//   - dra utenfor rammen, eller med Ctrl/Alt: tegn horisonten → bildet rettes opp
// Utsnittet holdes alltid inne i det roterte bildet. Enter eller R = ferdig, Esc = ferdig.
import "./cropTool.css";

import { getLocale, t } from "../i18n";
import { CROP_ASPECTS, populateAspectSelect } from "./cropAspects";
import {
  COMPOSITION_GUIDES,
  guideSupportsOrientation,
  loadCompositionGuide,
  loadGuideOrientation,
  renderCompositionSvg,
  saveCompositionGuide,
  saveGuideOrientation,
  type CompositionGuide,
} from "./compositionOverlay";
import {
  MAX_ANGLE,
  clampAngle,
  constrainRect,
  cropRect,
  fitInside,
  frameSize,
  isAutoCrop,
  levelAngle,
  maxCentered,
  mirrorCrop,
  rectToCrop,
  rotateQuarter,
  type GeometrySettings,
  type Rect,
} from "./geometry";

export interface CropHost {
  settings(): GeometrySettings;
  /** Forhåndsvisningens størrelse (kildebildet), eller null (intet bilde / korntest). */
  source(): { w: number; h: number } | null;
  /** Visningen i enhetspiksler (som Viewport) + devicePixelRatio. */
  view(): { scale: number; offsetX: number; offsetY: number; dpr: number };
  locked(): boolean;
  /** Endre innstillinger (tegnes og lagres av editoren). */
  update(patch: Partial<GeometrySettings>): void;
  /** Beskjæringsmodus slått av/på – editoren bytter mellom hel ramme og utsnitt. */
  modeChanged(active: boolean): void;
  status(text: string, isError?: boolean): void;
}

interface Pt {
  x: number;
  y: number;
}

type Drag =
  | { kind: "move" | "resize"; id: number; handle: string; start: Rect; p0: Pt }
  | { kind: "level"; id: number; c0: Pt; c1: Pt };

const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;

function button(text: string, title = ""): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "small";
  b.textContent = text;
  if (title) b.title = title;
  return b;
}

const fmtAngle = (a: number): string => {
  const num = Math.abs(a).toFixed(1);
  return `${a > 0 ? "+" : a < 0 ? "−" : "±"}${getLocale() === "en" ? num : num.replace(".", ",")}°`;
};

export class CropTool {
  private _active = false;
  /** Låst sideforhold (bredde/høyde) eller null = fritt. */
  private ratio: number | null = null;
  private drag: Drag | null = null;
  private layoutRaf = 0;
  private guide: CompositionGuide = loadCompositionGuide();
  private guideOrient = loadGuideOrientation();
  private pinOverlay = false;

  private readonly overlay: HTMLDivElement;
  private readonly box: HTMLDivElement;
  private readonly compSvg: SVGSVGElement;
  private readonly staticOverlay: HTMLDivElement;
  private readonly staticSvg: SVGSVGElement;
  private readonly hint: HTMLDivElement;
  private readonly svg: SVGSVGElement;
  private readonly line: SVGLineElement;

  private readonly toggleBtn: HTMLButtonElement;
  private readonly angleInput: HTMLInputElement;
  private readonly angleOut: HTMLOutputElement;
  private readonly flipBtn: HTMLButtonElement;
  private readonly aspectSelect: HTMLSelectElement;
  private readonly guideSelect: HTMLSelectElement;
  private readonly guideFlipBtn: HTMLButtonElement;
  private readonly guidePinCheck: HTMLInputElement;

  constructor(
    stage: HTMLElement,
    slot: HTMLElement,
    private readonly host: CropHost,
  ) {
    // ---------- Overlegg ----------
    this.overlay = document.createElement("div");
    this.overlay.className = "crop-overlay";
    this.overlay.hidden = true;
    this.box = document.createElement("div");
    this.box.className = "crop-box";
    const ns = "http://www.w3.org/2000/svg";
    this.compSvg = document.createElementNS(ns, "svg");
    this.compSvg.setAttribute("class", "comp-svg");
    this.box.append(this.compSvg);
    for (const h of HANDLES) {
      const el = document.createElement("div");
      el.className = `crop-handle ${h}`;
      el.dataset.handle = h;
      this.box.append(el);
    }
    this.svg = document.createElementNS(ns, "svg");
    this.svg.setAttribute("class", "crop-level");
    this.line = document.createElementNS(ns, "line");
    this.svg.append(this.line);
    this.svg.style.display = "none";
    this.hint = document.createElement("div");
    this.hint.className = "crop-hint";
    this.overlay.append(this.box, this.svg, this.hint);
    this.staticOverlay = document.createElement("div");
    this.staticOverlay.className = "comp-static-overlay";
    this.staticOverlay.hidden = true;
    this.staticSvg = document.createElementNS(ns, "svg");
    this.staticSvg.setAttribute("class", "comp-svg");
    this.staticOverlay.append(this.staticSvg);
    stage.append(this.staticOverlay, this.overlay);

    this.overlay.addEventListener("pointerdown", (ev) => this.onDown(ev));
    this.overlay.addEventListener("pointermove", (ev) => this.onMove(ev));
    this.overlay.addEventListener("pointerup", (ev) => this.onUp(ev));
    this.overlay.addEventListener("pointercancel", () => this.cancelDrag());
    this.overlay.addEventListener("wheel", (ev) => ev.preventDefault(), { passive: false });

    // ---------- Kontroller i panelet ----------
    slot.className = "crop-controls";
    this.toggleBtn = button(t("crop.activate"));
    this.toggleBtn.classList.add("crop-toggle");
    this.toggleBtn.addEventListener("click", () => this.toggle());

    const angleRow = document.createElement("div");
    angleRow.className = "slider-row";
    const angleLabel = document.createElement("label");
    angleLabel.htmlFor = "crop-angle";
    angleLabel.textContent = t("crop.angle");
    this.angleOut = document.createElement("output");
    this.angleOut.htmlFor.add("crop-angle");
    this.angleInput = document.createElement("input");
    this.angleInput.type = "range";
    this.angleInput.id = "crop-angle";
    this.angleInput.min = String(-MAX_ANGLE);
    this.angleInput.max = String(MAX_ANGLE);
    this.angleInput.step = "0.1";
    this.angleInput.title = t("crop.angleResetTip");
    this.angleInput.addEventListener("input", () => this.setAngle(Number(this.angleInput.value)));
    this.angleInput.addEventListener("dblclick", () => this.setAngle(0));
    angleLabel.addEventListener("dblclick", () => this.setAngle(0));
    angleRow.append(angleLabel, this.angleOut, this.angleInput);

    const turnRow = document.createElement("div");
    turnRow.className = "crop-buttons";
    const ccw = button("⟲ 90°", t("crop.rotCcwTip"));
    const cw = button("⟳ 90°", t("crop.rotCwTip"));
    this.flipBtn = button(t("crop.flip"), t("crop.flipTip"));
    ccw.addEventListener("click", () => this.rotate(-1));
    cw.addEventListener("click", () => this.rotate(1));
    this.flipBtn.addEventListener("click", () => this.mirror());
    // UI4-GEOMETRY: advertise shortcuts and reuse the exact button actions.
ccw.setAttribute("aria-keyshortcuts", "Control+Alt+J");
cw.setAttribute("aria-keyshortcuts", "Control+Alt+L");
this.flipBtn.setAttribute("aria-keyshortcuts", "Control+Shift+H");
turnRow.append(ccw, cw, this.flipBtn);

    const aspectRow = document.createElement("div");
    aspectRow.className = "crop-buttons";
    this.aspectSelect = document.createElement("select");
    this.aspectSelect.setAttribute("aria-label", t("crop.aspect"));
    this.aspectSelect.title = t("crop.aspectTip");
    populateAspectSelect(this.aspectSelect);
    this.aspectSelect.addEventListener("change", () => this.setAspect(this.aspectSelect.value));
    const swap = button("⇄", t("crop.swapTip"));
    swap.addEventListener("click", () => this.swapOrientation());
    aspectRow.append(this.aspectSelect, swap);

    const guideRow = document.createElement("div");
    guideRow.className = "crop-buttons";
    this.guideSelect = document.createElement("select");
    this.guideSelect.setAttribute("aria-label", t("comp.label"));
    this.guideSelect.title = t("comp.cycleTip");
    for (const g of COMPOSITION_GUIDES) {
      this.guideSelect.append(new Option(t(`comp.opt.${g}` as Parameters<typeof t>[0]), g));
    }
    this.guideSelect.value = this.guide;
    this.guideSelect.addEventListener("change", () => this.setGuide(this.guideSelect.value as CompositionGuide));
    this.guideFlipBtn = button("↻", t("comp.flipTip"));
    this.guideFlipBtn.disabled = !guideSupportsOrientation(this.guide);
    this.guideFlipBtn.addEventListener("click", () => this.rotateGuide());
    guideRow.append(this.guideSelect, this.guideFlipBtn);

    const pinLabel = document.createElement("label");
    pinLabel.className = "crop-help";
    pinLabel.style.cssText = "display:flex;align-items:center;gap:6px;cursor:pointer;";
    this.guidePinCheck = document.createElement("input");
    this.guidePinCheck.type = "checkbox";
    this.guidePinCheck.checked = false;
    this.guidePinCheck.title = t("comp.pinTip");
    this.guidePinCheck.addEventListener("change", () => {
      this.pinOverlay = this.guidePinCheck.checked;
      this.layout();
    });
    pinLabel.append(this.guidePinCheck, document.createTextNode(t("comp.pin")));

    const reset = button(t("crop.reset"));
    reset.addEventListener("click", () => this.resetGeometry());

    const help = document.createElement("p");
    help.className = "crop-help";
    help.textContent = t("crop.help");

    slot.replaceChildren(this.toggleBtn, angleRow, turnRow, aspectRow, guideRow, pinLabel, reset, help);
    this.sync();
  }

    // UI4-GEOMETRY: no duplicated geometry logic; buttons and keys share these methods.
    handleGeometryShortcut(ev: KeyboardEvent): boolean {
      if (ev.defaultPrevented || ev.repeat || !ev.ctrlKey || ev.metaKey || !this.ready()) return false;
      const target = ev.target;
      if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return false;
      if (ev.altKey && !ev.shiftKey && ev.code === "KeyJ") this.rotate(-1);
      else if (ev.altKey && !ev.shiftKey && ev.code === "KeyL") this.rotate(1);
      else if (!ev.altKey && ev.shiftKey && ev.code === "KeyH") this.mirror();
      else return false;
      ev.preventDefault();
      ev.stopPropagation();
      return true;
    }
  get active(): boolean {
    return this._active;
  }

  toggle(): void {
    if (this._active) this.exit();
    else this.enter();
  }

  enter(): void {
    if (this._active) return;
    if (!this.ready()) {
      this.host.status(t("crop.openFirst"), true);
      return;
    }
    this._active = true;
    this.overlay.hidden = false;
    this.sync();
    this.host.modeChanged(true);
  }

  exit(): void {
    if (!this._active) return;
    if (this.layoutRaf) { window.cancelAnimationFrame(this.layoutRaf); this.layoutRaf = 0; }
    this._active = false;
    this.cancelDrag();
    this.overlay.hidden = true;
    this.sync();
    this.host.modeChanged(false);
  }

  /** Nytt bilde / lukking: ut av modus uten å varsle editoren, og glem låst sideforhold. */
  reset(): void {
    if (this.layoutRaf) { window.cancelAnimationFrame(this.layoutRaf); this.layoutRaf = 0; }
    this._active = false;
    this.cancelDrag();
    this.overlay.hidden = true;
    this.ratio = null;
    this.aspectSelect.value = "free";
    this.sync();
  }

  /** Oppdaterer kontrollene fra innstillingene (etter lasting, preset, tilbakestilling). */
  sync(): void {
    const s = this.host.settings();
    this.angleInput.value = String(s.angle);
    this.angleOut.textContent = fmtAngle(s.angle);
    this.flipBtn.setAttribute("aria-pressed", String(!!s.flipH));
    this.flipBtn.classList.toggle("active", !!s.flipH);
    this.toggleBtn.textContent = this._active ? t("crop.done") : t("crop.activate");
    this.toggleBtn.classList.toggle("active", this._active);
    this.layout();
  }

  setGuide(guide: CompositionGuide): void {
    this.guide = guide;
    this.guideSelect.value = guide;
    this.guideFlipBtn.disabled = !guideSupportsOrientation(guide);
    saveCompositionGuide(guide);
    this.layout();
    this.host.status(t("comp.status", { name: t(`comp.opt.${guide}` as Parameters<typeof t>[0]) }));
  }

  cycleGuide(): void {
    const idx = COMPOSITION_GUIDES.indexOf(this.guide);
    const next = COMPOSITION_GUIDES[(idx + 1) % COMPOSITION_GUIDES.length]!;
    this.setGuide(next);
  }

  rotateGuide(): void {
    if (!guideSupportsOrientation(this.guide)) {
      this.host.status(t("comp.flipTip"));
      return;
    }
    this.guideOrient = (this.guideOrient + 1) % 4;
    saveGuideOrientation(this.guideOrient);
    this.layout();
    this.host.status(t("comp.status", { name: t(`comp.opt.${this.guide}` as Parameters<typeof t>[0]) }));
  }

  get pinnedOverlay(): boolean {
    return this.pinOverlay;
  }

  togglePinnedOverlay(): boolean {
    this.pinOverlay = !this.pinOverlay;
    this.guidePinCheck.checked = this.pinOverlay;
    if (this.pinOverlay && this.guide === "none") {
      this.setGuide("thirds");
    } else {
      this.layout();
    }
    return this.pinOverlay;
  }

  /** Plasserer rammen og komposisjonsoverlegget over bildet. */
  layout(): void {
    const f = this.frame();
    const v = this.host.view();
    if (!this._active) {
      if (this.pinOverlay && f && this.guide !== "none") {
        const s = this.host.settings();
        const r = cropRect(s, f.w, f.h);
        const bw = (r.w * v.scale) / v.dpr;
        const bh = (r.h * v.scale) / v.dpr;
        this.staticOverlay.hidden = false;
        this.staticOverlay.style.left = `${v.offsetX / v.dpr}px`;
        this.staticOverlay.style.top = `${v.offsetY / v.dpr}px`;
        this.staticOverlay.style.width = `${bw}px`;
        this.staticOverlay.style.height = `${bh}px`;
        renderCompositionSvg(this.staticSvg, this.guide, bw, bh, this.guideOrient);
      } else {
        this.staticOverlay.hidden = true;
      }
      return;
    }
    this.staticOverlay.hidden = true;
    if (!f) {
      this.overlay.hidden = true;
      return;
    }
    this.overlay.hidden = false;
    const s = this.host.settings();
    const r = cropRect(s, f.w, f.h);
    const bw = (r.w * v.scale) / v.dpr;
    const bh = (r.h * v.scale) / v.dpr;
    this.box.style.left = `${(v.offsetX + r.x * v.scale) / v.dpr}px`;
    this.box.style.top = `${(v.offsetY + r.y * v.scale) / v.dpr}px`;
    this.box.style.width = `${bw}px`;
    this.box.style.height = `${bh}px`;
    renderCompositionSvg(this.compSvg, this.guide, bw, bh, this.guideOrient);
    const pct = Math.round(((r.w * r.h) / (f.w * f.h)) * 100);
    this.hint.textContent = t("crop.hint", { angle: fmtAngle(s.angle), pct });
  }

  // ---------- Handlinger ----------

  private ready(): boolean {
    return !this.host.locked() && this.frame() !== null;
  }

  private frame(): { w: number; h: number } | null {
    const src = this.host.source();
    return src ? frameSize(this.host.settings(), src.w, src.h) : null;
  }

  private apply(patch: Partial<GeometrySettings>): void {
    this.host.update(patch);
    this.sync();
  }

  private setAngle(value: number): void {
    const f = this.frame();
    if (!f || !this.ready()) {
      this.sync();
      return;
    }
    if (!this._active) this.enter();
    const s = this.host.settings();
    const angle = clampAngle(value);
    const r = cropRect(s, f.w, f.h);
    const next = isAutoCrop(r, f.w, f.h, s.angle)
      ? maxCentered(f.w, f.h, angle, this.ratio ?? r.w / r.h)
      : fitInside(r, f.w, f.h, angle);
    this.apply({ angle, ...rectToCrop(next, f.w, f.h) });
  }

  private rotate(dir: 1 | -1): void {
    if (!this.ready()) return;
    if (this.ratio) this.ratio = 1 / this.ratio;
    this.apply(rotateQuarter(this.host.settings(), dir));
  }

  private mirror(): void {
    if (!this.ready()) return;
    this.apply(mirrorCrop(this.host.settings()));
  }

  private setAspect(id: string): void {
    const f = this.frame();
    const def = CROP_ASPECTS.find((a) => a.id === id);
    if (!f || !def || !this.ready()) return;
    if (def.ratio === null) {
      this.ratio = null;
      return;
    }
    const s = this.host.settings();
    const r = cropRect(s, f.w, f.h);
    let ratio = def.ratio === "original" ? f.w / f.h : def.ratio;
    const portrait = r.h > r.w;
    if ((portrait && ratio > 1) || (!portrait && ratio < 1)) ratio = 1 / ratio;
    this.ratio = ratio;
    this.apply(rectToCrop(maxCentered(f.w, f.h, s.angle, ratio), f.w, f.h));
  }

  private swapOrientation(): void {
    const f = this.frame();
    if (!f || !this.ready()) return;
    const s = this.host.settings();
    const r = cropRect(s, f.w, f.h);
    const ratio = this.ratio ? 1 / this.ratio : r.h / r.w;
    if (this.ratio) this.ratio = ratio;
    this.apply(rectToCrop(maxCentered(f.w, f.h, s.angle, ratio), f.w, f.h));
  }

  private resetGeometry(): void {
    if (this.host.locked()) return;
    this.ratio = null;
    this.aspectSelect.value = "free";
    this.apply({ cropLeft: 0, cropTop: 0, cropWidth: 1, cropHeight: 1, angle: 0, rotation: 0, flipH: 0 });
  }

  // ---------- Mus ----------

  private toFrame(ev: PointerEvent): Pt {
    const b = this.overlay.getBoundingClientRect();
    const v = this.host.view();
    return {
      x: ((ev.clientX - b.left) * v.dpr - v.offsetX) / v.scale,
      y: ((ev.clientY - b.top) * v.dpr - v.offsetY) / v.scale,
    };
  }

  private client(ev: PointerEvent): Pt {
    const b = this.overlay.getBoundingClientRect();
    return { x: ev.clientX - b.left, y: ev.clientY - b.top };
  }

  private onDown(ev: PointerEvent): void {
    if (ev.button !== 0 || !this.ready()) return;
    const f = this.frame();
    if (!f) return;
    ev.preventDefault();
    const target = ev.target as HTMLElement;
    const handle = target.dataset.handle;
    const inBox = this.box.contains(target);
    const levelKey = ev.ctrlKey || ev.altKey || ev.metaKey;
    this.overlay.setPointerCapture(ev.pointerId);
    const start = cropRect(this.host.settings(), f.w, f.h);
    if (handle && !levelKey) {
      this.drag = { kind: "resize", id: ev.pointerId, handle, start, p0: this.toFrame(ev) };
    } else if (inBox && !levelKey) {
      this.drag = { kind: "move", id: ev.pointerId, handle: "", start, p0: this.toFrame(ev) };
      this.box.classList.add("moving");
    } else {
      const c = this.client(ev);
      this.drag = { kind: "level", id: ev.pointerId, c0: c, c1: c };
      this.drawLine();
      this.svg.style.display = "";
    }
  }

  private onMove(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    if (d.kind === "level") {
      d.c1 = this.client(ev);
      this.drawLine();
      const s = this.host.settings();
      const dx = d.c1.x - d.c0.x;
      const dy = d.c1.y - d.c0.y;
      if (Math.hypot(dx, dy) > 10) this.hint.textContent = t("crop.newAngle", { angle: fmtAngle(levelAngle(s.angle, dx, dy)) });
      return;
    }
    const f = this.frame();
    if (!f) return;
    const s = this.host.settings();
    const p = this.toFrame(ev);
    const cand =
      d.kind === "move"
        ? { ...d.start, x: d.start.x + p.x - d.p0.x, y: d.start.y + p.y - d.p0.y }
        : this.resized(d.start, d.handle, p, f);
    const next = constrainRect(d.start, cand, f.w, f.h, s.angle);
    this.host.update(rectToCrop(next, f.w, f.h));
    if (!this.layoutRaf) {
      this.layoutRaf = window.requestAnimationFrame(() => {
        this.layoutRaf = 0;
        this.layout();
      });
    }
  }

  private onUp(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    if (d.kind === "level") {
      const dx = d.c1.x - d.c0.x;
      const dy = d.c1.y - d.c0.y;
      this.cancelDrag();
      if (Math.hypot(dx, dy) >= 10) this.setAngle(levelAngle(this.host.settings().angle, dx, dy));
      else this.layout();
      return;
    }
    this.cancelDrag();
  }

  private cancelDrag(): void {
    if (this.layoutRaf) { window.cancelAnimationFrame(this.layoutRaf); this.layoutRaf = 0; }
    const d = this.drag;
    if (d && this.overlay.hasPointerCapture(d.id)) this.overlay.releasePointerCapture(d.id);
    this.drag = null;
    this.svg.style.display = "none";
    this.box.classList.remove("moving");
  }

  private drawLine(): void {
    const d = this.drag;
    if (!d || d.kind !== "level") return;
    this.line.setAttribute("x1", String(d.c0.x));
    this.line.setAttribute("y1", String(d.c0.y));
    this.line.setAttribute("x2", String(d.c1.x));
    this.line.setAttribute("y2", String(d.c1.y));
  }

  /** Nytt rektangel når et håndtak dras til p (rammepiksler). */
  private resized(start: Rect, handle: string, p: Pt, f: { w: number; h: number }): Rect {
    const min = Math.max(8, 0.02 * Math.min(f.w, f.h));
    const l = start.x;
    const t = start.y;
    const r = start.x + start.w;
    const b = start.y + start.h;
    const a = this.ratio;

    if (a === null) {
      let nl = l;
      let nt = t;
      let nr = r;
      let nb = b;
      if (handle.includes("w")) nl = Math.max(0, Math.min(p.x, r - min));
      if (handle.includes("e")) nr = Math.min(f.w, Math.max(p.x, l + min));
      if (handle.includes("n")) nt = Math.max(0, Math.min(p.y, b - min));
      if (handle.includes("s")) nb = Math.min(f.h, Math.max(p.y, t + min));
      return { x: nl, y: nt, w: nr - nl, h: nb - nt };
    }

    const cx = l + start.w / 2;
    const cy = t + start.h / 2;
    const fromCorner = (dx: number, dy: number): { w: number; h: number } => {
      const w = Math.max(min, dx, dy * a);
      return { w, h: w / a };
    };
    switch (handle) {
      case "se": {
        const s = fromCorner(p.x - l, p.y - t);
        return { x: l, y: t, ...s };
      }
      case "nw": {
        const s = fromCorner(r - p.x, b - p.y);
        return { x: r - s.w, y: b - s.h, ...s };
      }
      case "ne": {
        const s = fromCorner(p.x - l, b - p.y);
        return { x: l, y: b - s.h, ...s };
      }
      case "sw": {
        const s = fromCorner(r - p.x, p.y - t);
        return { x: r - s.w, y: t, ...s };
      }
      case "e": {
        const w = Math.max(min, p.x - l);
        return { x: l, y: cy - w / a / 2, w, h: w / a };
      }
      case "w": {
        const w = Math.max(min, r - p.x);
        return { x: r - w, y: cy - w / a / 2, w, h: w / a };
      }
      case "n": {
        const h = Math.max(min, b - p.y);
        return { x: cx - (h * a) / 2, y: b - h, w: h * a, h };
      }
      default: {
        const h = Math.max(min, p.y - t);
        return { x: cx - (h * a) / 2, y: t, w: h * a, h };
      }
    }
  }
}
