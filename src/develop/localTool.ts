// Lokale justeringer (trinn 19): kontroller i høyre panel + håndtak over bildet.
//
//   + Gradert: full effekt ved første linje, ingen effekt ved andre (standard: mørkere himmel)
//   + Radielt: ellipse med myk kant, virker innenfor (eller utenfor med «Inverter»)
//   dra håndtak: flytt / endre størrelse · M = vis/skjul masker · Delete = slett valgt maske
//   O = vis maskeområdet som rødt overlegg (trinn 20) – vises også automatisk mens du drar
// Overlegget fanger bare musen på håndtakene, så zoom og panorering virker som før.
import "./localTool.css";

import { mapPoint, type Affine, type Geometry } from "./geometry";
import { MASK_SLIDERS, MAX_MASKS, cloneMasks, newMaskId, type LocalMask, type MaskAdjustKey } from "./localMasks";

export interface LocalHost {
  settings(): { masks: LocalMask[] };
  /** Forhåndsvisningens størrelse (kildebildet), eller null. */
  source(): { w: number; h: number } | null;
  /** Geometrien som vises nå (utdata → kilde). */
  geometry(): Geometry | undefined;
  view(): { scale: number; offsetX: number; offsetY: number; dpr: number };
  locked(): boolean;
  cropActive(): boolean;
  update(patch: { masks: LocalMask[] }): void;
  /** Tegn bildet på nytt uten å endre innstillinger (maskevisning). */
  redraw?(): void;
  status(text: string, isError?: boolean): void;
}

type Handle = "a" | "b" | "mid" | "c" | "rx" | "ry";
interface Drag {
  id: number;
  maskId: string;
  handle: Handle;
  start: [number, number];
  mask: LocalMask;
}

const NS = "http://www.w3.org/2000/svg";
const SHOW_KEY = "kornrom.showMasks.v1";

export function invertAffine(m: Affine): Affine {
  const [a, b, c, d, e, f] = m;
  const det = a * e - b * d || 1e-12;
  return [e / det, -b / det, (b * f - e * c) / det, -d / det, a / det, (d * c - a * f) / det];
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string> = {}): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

const label = (m: LocalMask, i: number): string => `${m.type === "linear" ? "Gradert" : "Radielt"} ${i + 1}`;

export class LocalTool {
  private selectedId: string | null = null;
  private show = true;
  private drag: Drag | null = null;
  /** Låsestatus ved siste sync – endres den (bildet ferdig lastet), synkes panelet på nytt. */
  private lastLocked: boolean | null = null;
  private readonly overlay: SVGSVGElement;
  private readonly list: HTMLDivElement;
  private readonly editor: HTMLDivElement;
  private readonly addButtons: HTMLButtonElement[] = [];
  private readonly showBox: HTMLInputElement;
  /** Trinn 20: rødt overlegg for valgt maske. */
  private overlayOn = false;
  private sliderActive = false;
  private readonly overlayBox: HTMLInputElement;
  private readonly invertBox: HTMLInputElement;
  private readonly invertRow: HTMLLabelElement;
  private readonly sliders = new Map<MaskAdjustKey, { row: HTMLDivElement; input: HTMLInputElement; out: HTMLOutputElement }>();

  constructor(
    stage: HTMLElement,
    slot: HTMLElement,
    private readonly host: LocalHost,
  ) {
    try {
      this.show = localStorage.getItem(SHOW_KEY) !== "0";
    } catch {
      /* standard */
    }

    this.overlay = svg("svg", { class: "local-overlay" });
    stage.append(this.overlay);
    this.overlay.addEventListener("pointerdown", (ev) => this.onDown(ev));
    this.overlay.addEventListener("pointermove", (ev) => this.onMove(ev));
    this.overlay.addEventListener("pointerup", (ev) => this.onUp(ev));
    this.overlay.addEventListener("pointercancel", (ev) => this.onUp(ev));

    // ---------- Panel ----------
    slot.className = "local-controls";
    const add = document.createElement("div");
    add.className = "local-add";
    for (const [type, text, title] of [
      ["linear", "+ Gradert", "Gradert filter – f.eks. mørkere himmel"],
      ["radial", "+ Radielt", "Radielt filter – f.eks. løfte et ansikt"],
    ] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "small";
      b.textContent = text;
      b.title = title;
      b.addEventListener("click", () => this.addMask(type));
      this.addButtons.push(b);
      add.append(b);
    }

    this.list = document.createElement("div");
    this.list.className = "local-list";
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-label", "Lokale justeringer");

    this.editor = document.createElement("div");
    this.editor.className = "local-editor";
    for (const def of MASK_SLIDERS) {
      const id = `local-${def.key}`;
      const row = document.createElement("div");
      row.className = "slider-row";
      const lab = document.createElement("label");
      lab.htmlFor = id;
      lab.textContent = def.label;
      const out = document.createElement("output");
      out.htmlFor.add(id);
      const input = document.createElement("input");
      input.type = "range";
      input.id = id;
      input.min = String(def.min);
      input.max = String(def.max);
      input.step = String(def.step);
      input.title = "Dobbeltklikk for å nullstille";
      const set = (v: number): void => {
        const value = Math.min(def.max, Math.max(def.min, Number.isFinite(v) ? v : def.def));
        out.textContent = def.format(value);
        this.patchSelected({ [def.key]: value });
      };
      input.addEventListener("input", () => set(Number(input.value)));
      input.addEventListener("pointerdown", () => this.setSliderActive(true));
      input.addEventListener("pointerup", () => this.setSliderActive(false));
      input.addEventListener("pointercancel", () => this.setSliderActive(false));
      input.addEventListener("dblclick", () => set(def.def));
      lab.addEventListener("dblclick", () => set(def.def));
      row.append(lab, out, input);
      this.sliders.set(def.key, { row, input, out });
      this.editor.append(row);
    }
    this.invertRow = document.createElement("label");
    this.invertRow.className = "local-check";
    this.invertBox = document.createElement("input");
    this.invertBox.type = "checkbox";
    this.invertBox.addEventListener("change", () => this.patchSelected({ invert: this.invertBox.checked ? 1 : 0 }));
    this.invertRow.append(this.invertBox, document.createTextNode(" Inverter (virker utenfor)"));
    this.editor.append(this.invertRow);

    const showRow = document.createElement("label");
    showRow.className = "local-check";
    this.showBox = document.createElement("input");
    this.showBox.type = "checkbox";
    this.showBox.checked = this.show;
    this.showBox.addEventListener("change", () => this.setShow(this.showBox.checked));
    showRow.append(this.showBox, document.createTextNode(" Vis masker (M)"));

    const overlayRow = document.createElement("label");
    overlayRow.className = "local-check";
    this.overlayBox = document.createElement("input");
    this.overlayBox.type = "checkbox";
    this.overlayBox.addEventListener("change", () => this.setOverlay(this.overlayBox.checked));
    overlayRow.append(this.overlayBox, document.createTextNode(" Vis maskeområde i rødt (O)"));

    const help = document.createElement("p");
    help.className = "crop-help";
    help.textContent = "Dra i håndtakene på bildet. Delete sletter valgt maske.";

    slot.replaceChildren(add, this.list, this.editor, showRow, overlayRow, help);
    this.sync();
  }

  // ---------- Offentlig ----------

  /** Innstillingene er endret utenfra (nytt bilde, angre, preset, lim inn). */
  sync(): void {
    const masks = this.host.settings().masks ?? [];
    if (!masks.some((m) => m.id === this.selectedId)) this.selectedId = masks[masks.length - 1]?.id ?? null;
    const locked = this.host.locked();
    this.lastLocked = locked;
    for (const b of this.addButtons) b.disabled = locked || masks.length >= MAX_MASKS;

    this.list.replaceChildren(
      ...masks.map((m, i) => {
        const item = document.createElement("div");
        item.className = "local-item";
        item.classList.toggle("selected", m.id === this.selectedId);
        item.setAttribute("role", "option");
        item.setAttribute("aria-selected", String(m.id === this.selectedId));
        const pick = document.createElement("button");
        pick.type = "button";
        pick.className = "local-pick";
        pick.textContent = label(m, i);
        pick.addEventListener("click", () => {
          this.selectedId = m.id;
          this.sync();
        });
        const del = document.createElement("button");
        del.type = "button";
        del.className = "preset-delete";
        del.textContent = "×";
        del.title = `Slett ${label(m, i).toLowerCase()}`;
        del.setAttribute("aria-label", del.title);
        del.disabled = locked;
        del.addEventListener("click", () => this.remove(m.id));
        item.append(pick, del);
        return item;
      }),
    );

    const sel = masks.find((m) => m.id === this.selectedId);
    this.editor.hidden = !sel;
    if (sel) {
      for (const def of MASK_SLIDERS) {
        const s = this.sliders.get(def.key);
        if (!s) continue;
        s.row.hidden = !!def.radialOnly && sel.type !== "radial";
        s.input.value = String(sel[def.key]);
        s.input.disabled = locked;
        s.out.textContent = def.format(sel[def.key]);
        s.row.classList.toggle("changed", sel[def.key] !== def.def);
      }
      this.invertRow.hidden = sel.type !== "radial";
      this.invertBox.checked = !!sel.invert;
      this.invertBox.disabled = locked;
    }
    this.layout();
  }

  /** Tegner håndtakene på nytt (visning eller masker endret). */
  layout(): void {
    if (this.host.locked() !== this.lastLocked) {
      this.sync(); // kaller layout() igjen med oppdatert status
      return;
    }
    const masks = this.host.settings().masks ?? [];
    const g = this.host.geometry();
    const src = this.host.source();
    const visible = this.show && !this.host.cropActive() && !!g && !!src && masks.length > 0;
    this.overlay.style.display = visible ? "" : "none";
    if (!visible || !g || !src) return;
    const inv = invertAffine(g.m);
    const v = this.host.view();
    const toScreen = (nx: number, ny: number): [number, number] => {
      const [ox, oy] = mapPoint(inv, nx * src.w, ny * src.h);
      return [(v.offsetX + ox * v.scale) / v.dpr, (v.offsetY + oy * v.scale) / v.dpr];
    };
    const pts = (list: [number, number][]): string => list.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const nodes: SVGElement[] = [];

    for (const m of masks) {
      const sel = m.id === this.selectedId;
      const cls = `local-shape${sel ? " selected" : ""}`;
      if (m.type === "linear") {
        const ax = m.x1 * src.w;
        const ay = m.y1 * src.h;
        const bx = m.x2 * src.w;
        const by = m.y2 * src.h;
        const len = Math.hypot(bx - ax, by - ay) || 1;
        const nx = (-(by - ay) / len) * 4 * Math.max(src.w, src.h);
        const ny = ((bx - ax) / len) * 4 * Math.max(src.w, src.h);
        for (const [px, py] of [[ax, ay], [bx, by]] as const) {
          const l = svg("polyline", { class: cls, points: pts([toScreen((px - nx) / src.w, (py - ny) / src.h), toScreen((px + nx) / src.w, (py + ny) / src.h)]) });
          l.dataset.mask = m.id;
          nodes.push(l);
        }
        if (sel) {
          nodes.push(this.handle(m.id, "a", toScreen(m.x1, m.y1)));
          nodes.push(this.handle(m.id, "b", toScreen(m.x2, m.y2)));
          nodes.push(this.handle(m.id, "mid", toScreen((m.x1 + m.x2) / 2, (m.y1 + m.y2) / 2), true));
        }
      } else {
        const ring: [number, number][] = [];
        for (let i = 0; i <= 72; i++) {
          const t = (i / 72) * Math.PI * 2;
          ring.push(toScreen(m.x1 + m.x2 * Math.cos(t), m.y1 + m.y2 * Math.sin(t)));
        }
        const p = svg("polyline", { class: cls, points: pts(ring) });
        p.dataset.mask = m.id;
        nodes.push(p);
        if (sel) {
          nodes.push(this.handle(m.id, "c", toScreen(m.x1, m.y1), true));
          nodes.push(this.handle(m.id, "rx", toScreen(m.x1 + m.x2, m.y1)));
          nodes.push(this.handle(m.id, "ry", toScreen(m.x1, m.y1 + m.y2)));
        }
      }
    }
    this.overlay.replaceChildren(...nodes);
  }

  reset(): void {
    this.cancelDrag();
    this.selectedId = null;
    this.sync();
  }

  /** Indeks for masken som skal vises i rødt, eller −1. */
  maskViewIndex(): number {
    if (this.host.cropActive() || !this.host.source()) return -1;
    if (!this.overlayOn && !this.drag && !this.sliderActive) return -1;
    const masks = this.host.settings().masks ?? [];
    return masks.findIndex((m) => m.id === this.selectedId);
  }

  toggleOverlay(): void {
    this.setOverlay(!this.overlayOn);
  }

  toggleShow(): void {
    this.setShow(!this.show);
  }

  /** Slett valgt maske (Delete). Returnerer om noe ble slettet. */
  deleteSelected(): boolean {
    if (!this.selectedId || this.host.locked()) return false;
    this.remove(this.selectedId);
    return true;
  }

  // ---------- Intern ----------

  private handle(maskId: string, h: Handle, [x, y]: [number, number], center = false): SVGCircleElement {
    const c = svg("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r: center ? "7" : "6", class: `local-handle${center ? " center" : ""}` });
    c.dataset.mask = maskId;
    c.dataset.handle = h;
    return c;
  }

  private setOverlay(on: boolean): void {
    this.overlayOn = on;
    this.overlayBox.checked = on;
    this.host.redraw?.();
  }

  private setSliderActive(on: boolean): void {
    if (this.sliderActive === on) return;
    this.sliderActive = on;
    this.host.redraw?.();
  }

  private setShow(on: boolean): void {
    this.show = on;
    this.showBox.checked = on;
    try {
      localStorage.setItem(SHOW_KEY, on ? "1" : "0");
    } catch {
      /* bare en bekvemmelighet */
    }
    this.layout();
  }

  private commit(masks: LocalMask[]): void {
    this.host.update({ masks });
    this.sync();
  }

  private patchSelected(patch: Partial<LocalMask>): void {
    if (this.host.locked()) return;
    const masks = cloneMasks(this.host.settings().masks);
    const m = masks.find((x) => x.id === this.selectedId);
    if (!m) return;
    Object.assign(m, patch);
    this.commit(masks);
  }

  private remove(id: string): void {
    if (this.host.locked()) return;
    this.commit(cloneMasks(this.host.settings().masks).filter((m) => m.id !== id));
  }

  /** Ny maske, plassert i det som vises nå (følger beskjæring og rotasjon). */
  private addMask(type: "linear" | "radial"): void {
    const src = this.host.source();
    if (!src || this.host.locked()) {
      this.host.status("Åpne et bilde (og vent til det er lastet) for å legge til lokale justeringer", true);
      return;
    }
    const masks = cloneMasks(this.host.settings().masks);
    if (masks.length >= MAX_MASKS) return;
    const g = this.host.geometry();
    const W = g?.outW ?? src.w;
    const H = g?.outH ?? src.h;
    const toNorm = (ox: number, oy: number): [number, number] => {
      const [sx, sy] = g ? mapPoint(g.m, ox, oy) : [ox, oy];
      return [sx / src.w, sy / src.h];
    };
    const base = { feather: 60, invert: 0, contrast: 0, temperature: 0, saturation: 0 };
    let mask: LocalMask;
    if (type === "linear") {
      const [x1, y1] = toNorm(W / 2, H * 0.08);
      const [x2, y2] = toNorm(W / 2, H * 0.5);
      mask = { id: newMaskId(), type, x1, y1, x2, y2, ...base, exposure: -0.5 };
    } else {
      const [x1, y1] = toNorm(W / 2, H / 2);
      const r = 0.28 * Math.min(W, H);
      mask = { id: newMaskId(), type, x1, y1, x2: r / src.w, y2: r / src.h, ...base, exposure: 0.3 };
    }
    masks.push(mask);
    this.selectedId = mask.id;
    this.show = true;
    this.showBox.checked = true;
    this.commit(masks);
  }

  private toNorm(ev: PointerEvent): [number, number] | null {
    const g = this.host.geometry();
    const src = this.host.source();
    if (!g || !src) return null;
    const r = this.overlay.getBoundingClientRect();
    const v = this.host.view();
    const ox = ((ev.clientX - r.left) * v.dpr - v.offsetX) / v.scale;
    const oy = ((ev.clientY - r.top) * v.dpr - v.offsetY) / v.scale;
    const [sx, sy] = mapPoint(g.m, ox, oy);
    return [sx / src.w, sy / src.h];
  }

  private onDown(ev: PointerEvent): void {
    if (ev.button !== 0 || this.host.locked()) return;
    const target = ev.target as SVGElement;
    const maskId = target.dataset?.mask;
    if (!maskId) return;
    ev.preventDefault();
    ev.stopPropagation();
    const handle = target.dataset.handle as Handle | undefined;
    if (!handle) {
      // Klikk på omrisset til en annen maske = velg den.
      this.selectedId = maskId;
      this.sync();
      return;
    }
    const mask = (this.host.settings().masks ?? []).find((m) => m.id === maskId);
    const p = this.toNorm(ev);
    if (!mask || !p) return;
    this.overlay.setPointerCapture(ev.pointerId);
    this.drag = { id: ev.pointerId, maskId, handle, start: p, mask: { ...mask } };
    this.host.redraw?.();
  }

  private onMove(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    const p = this.toNorm(ev);
    if (!p) return;
    const clampC = (v: number): number => Math.min(2, Math.max(-1, v));
    const m0 = d.mask;
    const dx = p[0] - d.start[0];
    const dy = p[1] - d.start[1];
    const patch: Partial<LocalMask> = {};
    switch (d.handle) {
      case "a":
        Object.assign(patch, { x1: clampC(p[0]), y1: clampC(p[1]) });
        break;
      case "b":
        Object.assign(patch, { x2: clampC(p[0]), y2: clampC(p[1]) });
        break;
      case "mid":
        Object.assign(patch, { x1: clampC(m0.x1 + dx), y1: clampC(m0.y1 + dy), x2: clampC(m0.x2 + dx), y2: clampC(m0.y2 + dy) });
        break;
      case "c":
        Object.assign(patch, { x1: clampC(m0.x1 + dx), y1: clampC(m0.y1 + dy) });
        break;
      case "rx":
        patch.x2 = Math.min(2, Math.max(0.005, Math.abs(p[0] - m0.x1)));
        break;
      case "ry":
        patch.y2 = Math.min(2, Math.max(0.005, Math.abs(p[1] - m0.y1)));
        break;
    }
    const masks = cloneMasks(this.host.settings().masks);
    const m = masks.find((x) => x.id === d.maskId);
    if (!m) return;
    Object.assign(m, patch);
    this.host.update({ masks });
    this.layout();
  }

  private onUp(ev: PointerEvent): void {
    if (!this.drag || this.drag.id !== ev.pointerId) return;
    this.cancelDrag();
    this.host.redraw?.();
  }

  private cancelDrag(): void {
    const d = this.drag;
    if (d && this.overlay.hasPointerCapture(d.id)) this.overlay.releasePointerCapture(d.id);
    this.drag = null;
  }
}
