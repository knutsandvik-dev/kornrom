// Lokale justeringer (trinn 19, 20 og 23): kontroller i høyre panel + håndtak over bildet.
//
//   + Gradert: full effekt ved første linje, ingen effekt ved andre (standard: mørkere himmel)
//   + Radielt: ellipse med myk kant, virker innenfor (eller utenfor med «Inverter»)
//   + Pensel:  mal effekten fritt (B = mal av/på, Alt = visk ut, [ ] = penselstørrelse)
//   dra håndtak: flytt / endre størrelse · M = vis/skjul masker · Delete = slett valgt maske
//   O = vis maskeområdet som rødt overlegg – vises også automatisk mens du drar eller maler
// Overlegget fanger bare musen på håndtakene (eller hele bildet mens du maler).
import "./localTool.css";

import { segDownloadModel, segStatus } from "../api";
import { getLocale, t } from "../i18n";
import { darkConfirm } from "../ui/darkDialogs";
import { ensureAiMask, getCachedAiMask } from "./aiMaskCache";
import { mapPoint, type Affine, type Geometry } from "./geometry";
import {
  MASK_SLIDERS,
  MAX_BRUSH_NUMBERS,
  MAX_MASKS,
  brushNumberCount,
  cloneMasks,
  newMaskId,
  roundCoord,
  type LocalMask,
  type MaskAdjustKey,
} from "./localMasks";

export interface LocalHost {
  settings(): { masks: LocalMask[] };
  /** Forhåndsvisningens størrelse (kildebildet), eller null. */
  source(): { w: number; h: number } | null;
  /** Geometrien som vises nå (utdata → kilde). */
  geometry(): Geometry | undefined;
  view(): { scale: number; offsetX: number; offsetY: number; dpr: number };
  locked(): boolean;
  cropActive(): boolean;
  /** Gjeldende katalog-id (brukes for lokal AI motiv-/bakgrunnsmaske). */
  fileId?(): number | null;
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
interface Paint {
  id: number;
  maskId: string;
  last: [number, number];
}
interface BrushSettings {
  /** Radius som andel av lengste side. */
  size: number;
  feather: number;
  flow: number;
  erase: boolean;
}

const NS = "http://www.w3.org/2000/svg";
const SHOW_KEY = "kornrom.showMasks.v1";
const BRUSH_KEY = "kornrom.brush.v1";
const BRUSH_MIN = 0.005;
const BRUSH_MAX = 0.25;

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

const fmtDec = (s: string): string => (getLocale() === "en" ? s : s.replace(".", ","));
const typeName = (m: LocalMask): string =>
  m.type === "linear"
    ? t("loc.type.linear")
    : m.type === "radial"
      ? t("loc.type.radial")
      : m.type === "brush"
        ? t("loc.type.brush")
        : m.type === "luminance"
          ? t("loc.type.luminance")
          : m.type === "color"
            ? t("loc.type.color")
            : m.invert
              ? t("loc.type.background")
              : t("loc.type.subject");
const label = (m: LocalMask, i: number): string => `${typeName(m)} ${i + 1}`;

function loadBrush(): BrushSettings {
  const def: BrushSettings = { size: 0.05, feather: 0.5, flow: 0.6, erase: false };
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(BRUSH_KEY) ?? "null");
    if (typeof raw !== "object" || raw === null) return def;
    const r = raw as Record<string, unknown>;
    const num = (v: unknown, lo: number, hi: number, d: number): number =>
      typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d;
    return {
      size: num(r.size, BRUSH_MIN, BRUSH_MAX, def.size),
      feather: num(r.feather, 0, 1, def.feather),
      flow: num(r.flow, 0.1, 1, def.flow),
      erase: false,
    };
  } catch {
    return def;
  }
}

const BRUSH_PRESETS: readonly {
  key: "loc.bp.skin" | "loc.bp.eyes" | "loc.bp.teeth" | "loc.bp.sky" | "loc.bp.shadows" | "loc.bp.warm" | "loc.bp.burn";
  size: number;
  feather: number;
  flow: number;
  patch: Partial<Record<MaskAdjustKey, number>>;
}[] = [
  { key: "loc.bp.skin", size: 0.045, feather: 0.78, flow: 0.45, patch: { exposure: 0.12, highlights: -12, shadows: 14, contrast: -18, temperature: 6, saturation: -8 } },
  { key: "loc.bp.eyes", size: 0.018, feather: 0.45, flow: 0.65, patch: { exposure: 0.35, highlights: 16, shadows: 18, contrast: 28, saturation: 18, temperature: 0 } },
  { key: "loc.bp.teeth", size: 0.016, feather: 0.45, flow: 0.55, patch: { exposure: 0.32, highlights: 10, shadows: 0, contrast: 6, temperature: -28, saturation: -35 } },
  { key: "loc.bp.sky", size: 0.14, feather: 0.85, flow: 0.65, patch: { exposure: -0.55, highlights: -42, shadows: 0, contrast: 20, temperature: -12, saturation: 22 } },
  { key: "loc.bp.shadows", size: 0.09, feather: 0.8, flow: 0.55, patch: { exposure: 0.48, highlights: 0, shadows: 52, contrast: -8, temperature: 4, saturation: 8 } },
  { key: "loc.bp.warm", size: 0.11, feather: 0.85, flow: 0.5, patch: { exposure: 0.25, highlights: 10, shadows: 16, contrast: 4, temperature: 34, saturation: 16 } },
  { key: "loc.bp.burn", size: 0.12, feather: 0.9, flow: 0.45, patch: { exposure: -0.45, highlights: -18, shadows: -12, contrast: 14, temperature: 0, saturation: -6 } },
];

export class LocalTool {
  private selectedId: string | null = null;
  private show = true;
  private drag: Drag | null = null;
  private paint: Paint | null = null;
  /** Låsestatus ved siste sync – endres den (bildet ferdig lastet), synkes panelet på nytt. */
  private lastLocked: boolean | null = null;
  /** Rødt overlegg for valgt maske (trinn 20). */
  private overlayOn = false;
  private sliderActive = false;
  /** Malemodus for penselmasker (trinn 23). */
  private paintOn = false;
  private brush: BrushSettings = loadBrush();
  private cursorPos: [number, number] | null = null;

  private readonly overlay: SVGSVGElement;
  private readonly cursor: SVGCircleElement;
  private readonly list: HTMLDivElement;
  private readonly editor: HTMLDivElement;
  private readonly addButtons: HTMLButtonElement[] = [];
  private readonly showBox: HTMLInputElement;
  private readonly overlayBox: HTMLInputElement;
  private readonly invertBox: HTMLInputElement;
  private readonly invertRow: HTMLLabelElement;
  private readonly brushBox: HTMLDivElement;
  private readonly paintButton: HTMLButtonElement;
  private readonly eraseBox: HTMLInputElement;
  private readonly brushInfo: HTMLParagraphElement;
  private readonly rangeBox: HTMLDivElement;
  private readonly sliders = new Map<MaskAdjustKey, { row: HTMLDivElement; input: HTMLInputElement; out: HTMLOutputElement }>();
  private readonly brushSliders = new Map<"size" | "feather" | "flow", { input: HTMLInputElement; out: HTMLOutputElement }>();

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
    this.cursor = svg("circle", { class: "brush-cursor", r: "10" });
    stage.append(this.overlay);
    this.overlay.addEventListener("pointerdown", (ev) => this.onDown(ev));
    this.overlay.addEventListener("pointermove", (ev) => this.onMove(ev));
    this.overlay.addEventListener("pointerup", (ev) => this.onUp(ev));
    this.overlay.addEventListener("pointercancel", (ev) => this.onUp(ev));
    this.overlay.addEventListener("pointerleave", () => {
      this.cursorPos = null;
      this.updateCursor();
    });

    // ---------- Panel ----------
    slot.className = "local-controls";
    const add = document.createElement("div");
    add.className = "local-add";
    for (const [type, text, title] of [
      ["linear", t("loc.add.linear"), t("loc.add.linearTip")],
      ["radial", t("loc.add.radial"), t("loc.add.radialTip")],
      ["brush", t("loc.add.brush"), t("loc.add.brushTip")],
      ["luminance", t("loc.add.luminance"), t("loc.add.luminanceTip")],
      ["color", t("loc.add.color"), t("loc.add.colorTip")],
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
    for (const [invert, text, title] of [
      [0, t("loc.add.subject"), t("loc.add.subjectTip")],
      [1, t("loc.add.background"), t("loc.add.backgroundTip")],
    ] as const) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "small";
      b.textContent = text;
      b.title = title;
      b.addEventListener("click", () => void this.addSubjectMask(invert));
      this.addButtons.push(b);
      add.append(b);
    }
    const skyBtn = document.createElement("button");
    skyBtn.type = "button";
    skyBtn.className = "small";
    skyBtn.textContent = t("loc.add.sky");
    skyBtn.title = t("loc.add.skyTip");
    skyBtn.addEventListener("click", () => this.addSkyPresetMask());
    this.addButtons.push(skyBtn);
    add.append(skyBtn);

    this.list = document.createElement("div");
    this.list.className = "local-list";
    this.list.setAttribute("role", "listbox");
    this.list.setAttribute("aria-label", t("loc.aria"));

    // Penselverktøy (vises når en penselmaske er valgt)
    this.brushBox = document.createElement("div");
    this.brushBox.className = "brush-box";
    this.paintButton = document.createElement("button");
    this.paintButton.type = "button";
    this.paintButton.className = "small brush-paint";
    this.paintButton.addEventListener("click", () => this.togglePaint());
    const presetLabel = document.createElement("div");
    presetLabel.className = "brush-preset-title";
    presetLabel.textContent = t("loc.bp.title");
    const presetGrid = document.createElement("div");
    presetGrid.className = "brush-presets";
    for (const pr of BRUSH_PRESETS) {
      const pb = document.createElement("button");
      pb.type = "button";
      pb.className = "small brush-preset-btn";
      pb.textContent = t(pr.key);
      pb.title = t("loc.bp.tip", { name: t(pr.key) });
      pb.addEventListener("click", () => {
        this.brush.size = pr.size;
        this.brush.feather = pr.feather;
        this.brush.flow = pr.flow;
        this.brush.erase = false;
        this.saveBrush();
        this.patchSelected({
          exposure: pr.patch.exposure ?? 0,
          highlights: pr.patch.highlights ?? 0,
          shadows: pr.patch.shadows ?? 0,
          contrast: pr.patch.contrast ?? 0,
          temperature: pr.patch.temperature ?? 0,
          saturation: pr.patch.saturation ?? 0,
        });
        this.setOverlay(false);
        this.setPaint(true);
        this.sync();
        this.host.status(t("loc.bp.applied", { name: t(pr.key) }));
      });
      presetGrid.append(pb);
    }
    this.brushBox.append(this.paintButton, presetLabel, presetGrid);
    const brushDefs = [
      { key: "size", label: t("loc.brush.size"), min: BRUSH_MIN * 100, max: BRUSH_MAX * 100, step: 0.1, get: () => this.brush.size * 100, set: (v: number) => (this.brush.size = v / 100), fmt: (v: number) => `${fmtDec(v.toFixed(1))} %` },
      { key: "feather", label: t("loc.brush.feather"), min: 0, max: 100, step: 1, get: () => this.brush.feather * 100, set: (v: number) => (this.brush.feather = v / 100), fmt: (v: number) => String(Math.round(v)) },
      { key: "flow", label: t("loc.brush.flow"), min: 10, max: 100, step: 1, get: () => this.brush.flow * 100, set: (v: number) => (this.brush.flow = v / 100), fmt: (v: number) => String(Math.round(v)) },
    ] as const;
    for (const def of brushDefs) {
      const row = document.createElement("div");
      row.className = "slider-row";
      const id = `brush-${def.key}`;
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
      input.addEventListener("input", () => {
        def.set(Number(input.value));
        out.textContent = def.fmt(def.get());
        this.saveBrush();
        this.updateCursor();
      });
      row.append(lab, out, input);
      this.brushSliders.set(def.key, { input, out });
      this.brushBox.append(row);
    }
    const eraseRow = document.createElement("label");
    eraseRow.className = "local-check";
    this.eraseBox = document.createElement("input");
    this.eraseBox.type = "checkbox";
    this.eraseBox.addEventListener("change", () => {
      this.brush.erase = this.eraseBox.checked;
      this.updateCursor();
    });
    eraseRow.append(this.eraseBox, document.createTextNode(t("loc.brush.erase")));
    this.brushInfo = document.createElement("p");
    this.brushInfo.className = "crop-help";
    this.brushBox.append(eraseRow, this.brushInfo);

    this.rangeBox = document.createElement("div");
    this.rangeBox.className = "brush-box";
    this.rangeBox.hidden = true;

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
      input.title = t("loc.dblReset");
      const set = (v: number): void => {
        const value = Math.min(def.max, Math.max(def.min, Number.isFinite(v) ? v : def.def));
        out.textContent = def.format(value);
        this.patchSelected({ [def.key]: value });
      };
      input.addEventListener("input", () => set(Number(input.value)));
      input.addEventListener("dblclick", () => set(def.def));
      input.addEventListener("pointerdown", () => {
        if (def.key === "feather") {
          this.setSliderActive(true);
        } else if (this.overlayOn || this.sliderActive) {
          this.sliderActive = false;
          this.setOverlay(false);
        }
      });
      input.addEventListener("pointerup", () => this.setSliderActive(false));
      input.addEventListener("pointercancel", () => this.setSliderActive(false));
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
    this.invertRow.append(this.invertBox, document.createTextNode(t("loc.invert")));
    this.editor.append(this.invertRow);

    const showRow = document.createElement("label");
    showRow.className = "local-check";
    this.showBox = document.createElement("input");
    this.showBox.type = "checkbox";
    this.showBox.checked = this.show;
    this.showBox.addEventListener("change", () => this.setShow(this.showBox.checked));
    showRow.append(this.showBox, document.createTextNode(t("loc.showMasks")));

    const overlayRow = document.createElement("label");
    overlayRow.className = "local-check";
    this.overlayBox = document.createElement("input");
    this.overlayBox.type = "checkbox";
    this.overlayBox.addEventListener("change", () => this.setOverlay(this.overlayBox.checked));
    overlayRow.append(this.overlayBox, document.createTextNode(t("loc.showOverlay")));

    const help = document.createElement("p");
    help.className = "crop-help";
    help.textContent = t("loc.help");

    slot.replaceChildren(add, this.list, this.brushBox, this.rangeBox, this.editor, showRow, overlayRow, help);
    this.syncBrushControls();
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

    // Last inn eventuelle lagrede AI-masker asynkront fra lokal diskcache/modell.
    for (const m of masks) {
      if (m.type === "subject" && m.aiFileId && !getCachedAiMask(m.aiFileId)) {
        void ensureAiMask(m.aiFileId, () => this.host.redraw?.());
      }
    }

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
          if (m.type === "subject") {
            this.overlayOn = true;
            this.overlayBox.checked = true;
          }
          this.sync();
          this.host.redraw?.();
        });
        const del = document.createElement("button");
        del.type = "button";
        del.className = "preset-delete";
        del.textContent = "×";
        del.title = t("loc.deleteTip", { name: label(m, i).toLowerCase() });
        del.setAttribute("aria-label", del.title);
        del.disabled = locked;
        del.addEventListener("click", () => this.remove(m.id));
        item.append(pick, del);
        return item;
      }),
    );

    const sel = masks.find((m) => m.id === this.selectedId);
    this.editor.hidden = !sel;
    this.brushBox.hidden = sel?.type !== "brush";
    this.rangeBox.hidden = sel?.type !== "luminance" && sel?.type !== "color";
    if (sel?.type !== "brush" && this.paintOn) this.setPaint(false);
    if (sel) {
      if (sel.type === "luminance" || sel.type === "color") {
        this.renderRangeControls(sel, locked);
      }
      for (const def of MASK_SLIDERS) {
        const s = this.sliders.get(def.key);
        if (!s) continue;
        s.row.hidden =
          !!def.radialOnly && sel.type !== "radial" && sel.type !== "luminance" && sel.type !== "color";
        const val = sel[def.key] ?? def.def;
        s.input.value = String(val);
        s.input.disabled = locked;
        s.out.textContent = def.format(val);
        s.row.classList.toggle("changed", val !== def.def);
      }
      this.invertRow.hidden = sel.type === "linear";
      this.invertBox.checked = !!sel.invert;
      this.invertBox.disabled = locked;
      if (sel.type === "brush") {
        this.paintButton.disabled = locked;
        const used = brushNumberCount(sel);
        const strokes = sel.strokes?.length ?? 0;
        this.brushInfo.textContent = t("loc.brushInfo", { strokes, pct: Math.round((100 * used) / MAX_BRUSH_NUMBERS) });
      }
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
    const painting = this.paintActive();
    const visible = (this.show || painting) && !this.host.cropActive() && !!g && !!src && masks.length > 0;
    this.overlay.style.display = visible ? "" : "none";
    this.overlay.classList.toggle("painting", painting && visible);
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
        if (sel && !painting) {
          nodes.push(this.handle(m.id, "a", toScreen(m.x1, m.y1)));
          nodes.push(this.handle(m.id, "b", toScreen(m.x2, m.y2)));
          nodes.push(this.handle(m.id, "mid", toScreen((m.x1 + m.x2) / 2, (m.y1 + m.y2) / 2), true));
        }
      } else if (m.type === "radial") {
        const ring: [number, number][] = [];
        for (let i = 0; i <= 72; i++) {
          const t = (i / 72) * Math.PI * 2;
          ring.push(toScreen(m.x1 + m.x2 * Math.cos(t), m.y1 + m.y2 * Math.sin(t)));
        }
        const p = svg("polyline", { class: cls, points: pts(ring) });
        p.dataset.mask = m.id;
        nodes.push(p);
        if (sel && !painting) {
          nodes.push(this.handle(m.id, "c", toScreen(m.x1, m.y1), true));
          nodes.push(this.handle(m.id, "rx", toScreen(m.x1 + m.x2, m.y1)));
          nodes.push(this.handle(m.id, "ry", toScreen(m.x1, m.y1 + m.y2)));
        }
      }
      // Penselmasker har ingen omriss – bruk O (rødt overlegg) for å se dem.
    }
    if (painting) nodes.push(this.cursor);
    this.overlay.replaceChildren(...nodes);
    this.updateCursor();
  }

  reset(): void {
    this.cancelDrag();
    this.endPaint();
    this.setPaint(false);
    this.selectedId = null;
    this.sync();
  }

  /** Indeks for masken som skal vises i rødt, eller −1. */
  maskViewIndex(): number {
    if (this.host.cropActive() || !this.host.source()) return -1;
    if (!this.overlayOn && !this.drag && !this.sliderActive && !this.paintActive()) return -1;
    const masks = this.host.settings().masks ?? [];
    return masks.findIndex((m) => m.id === this.selectedId);
  }

  toggleOverlay(): void {
    this.setOverlay(!this.overlayOn);
  }

  toggleShow(): void {
    this.setShow(!this.show);
  }

  /** B: mal av/på. Uten valgt penselmaske lages en ny. */
  togglePaint(): void {
    if (this.host.locked()) return;
    const sel = (this.host.settings().masks ?? []).find((m) => m.id === this.selectedId);
    if (sel?.type !== "brush") {
      this.addMask("brush");
      return;
    }
    this.setPaint(!this.paintOn);
  }

  /** Esc: slutt å male. Returnerer om malemodus var på. */
  stopPainting(): boolean {
    if (!this.paintOn) return false;
    this.setPaint(false);
    return true;
  }

  /** [ og ]: mindre / større pensel. */
  adjustBrushSize(direction: 1 | -1): void {
    this.brush.size = Math.min(BRUSH_MAX, Math.max(BRUSH_MIN, this.brush.size * (direction > 0 ? 1.2 : 1 / 1.2)));
    this.saveBrush();
    this.syncBrushControls();
    this.updateCursor();
  }

  /** Slett valgt maske (Delete). Returnerer om noe ble slettet. */
  deleteSelected(): boolean {
    if (!this.selectedId || this.host.locked()) return false;
    this.remove(this.selectedId);
    return true;
  }

  // ---------- Intern ----------

  private paintActive(): boolean {
    if (!this.paintOn || this.host.locked() || this.host.cropActive()) return false;
    const sel = (this.host.settings().masks ?? []).find((m) => m.id === this.selectedId);
    return sel?.type === "brush";
  }

  private setPaint(on: boolean): void {
    this.paintOn = on;
    this.paintButton.textContent = on ? t("loc.painting") : t("loc.paint");
    this.paintButton.classList.toggle("active", on);
    this.paintButton.setAttribute("aria-pressed", String(on));
    if (on && !this.show) this.setShow(true);
    this.layout();
    this.host.redraw?.();
  }

  private syncBrushControls(): void {
    const values = { size: this.brush.size * 100, feather: this.brush.feather * 100, flow: this.brush.flow * 100 };
    const fmt = { size: (v: number) => `${fmtDec(v.toFixed(1))} %`, feather: (v: number) => String(Math.round(v)), flow: (v: number) => String(Math.round(v)) };
    for (const key of ["size", "feather", "flow"] as const) {
      const s = this.brushSliders.get(key);
      if (!s) continue;
      s.input.value = String(values[key]);
      s.out.textContent = fmt[key](values[key]);
    }
    this.eraseBox.checked = this.brush.erase;
    this.paintButton.textContent = this.paintOn ? t("loc.painting") : t("loc.paint");
  }

  private saveBrush(): void {
    try {
      localStorage.setItem(BRUSH_KEY, JSON.stringify({ size: this.brush.size, feather: this.brush.feather, flow: this.brush.flow }));
    } catch {
      /* bare en bekvemmelighet */
    }
  }

  /** Penselradius på skjermen (CSS-piksler). */
  private cursorRadius(): number {
    const g = this.host.geometry();
    const src = this.host.source();
    if (!g || !src) return 10;
    const [a, b, , d, e] = g.m;
    const srcPerOut = Math.sqrt(Math.abs(a * e - b * d)) || 1;
    const v = this.host.view();
    return ((this.brush.size * Math.max(src.w, src.h)) / srcPerOut) * (v.scale / v.dpr);
  }

  private updateCursor(erase?: boolean): void {
    const p = this.cursorPos;
    if (!p || !this.paintActive()) {
      this.cursor.style.display = "none";
      return;
    }
    this.cursor.style.display = "";
    this.cursor.setAttribute("cx", p[0].toFixed(1));
    this.cursor.setAttribute("cy", p[1].toFixed(1));
    this.cursor.setAttribute("r", Math.max(2, this.cursorRadius()).toFixed(1));
    this.cursor.classList.toggle("erase", erase ?? this.brush.erase);
  }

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

  private renderRangeControls(sel: LocalMask, locked: boolean): void {
    const mk = (
      id: string,
      labText: string,
      min: number,
      max: number,
      step: number,
      val: number,
      fmt: (v: number) => string,
      onChange: (v: number) => void,
    ): HTMLDivElement => {
      const row = document.createElement("div");
      row.className = "slider-row";
      const lab = document.createElement("label");
      lab.htmlFor = id;
      lab.textContent = labText;
      const out = document.createElement("output");
      out.htmlFor.add(id);
      out.textContent = fmt(val);
      const inp = document.createElement("input");
      inp.type = "range";
      inp.id = id;
      inp.min = String(min);
      inp.max = String(max);
      inp.step = String(step);
      inp.value = String(val);
      inp.disabled = locked;
      inp.addEventListener("input", () => {
        const v = Number(inp.value);
        out.textContent = fmt(v);
        onChange(v);
      });
      inp.addEventListener("pointerdown", () => this.setSliderActive(true));
      inp.addEventListener("pointerup", () => this.setSliderActive(false));
      inp.addEventListener("pointercancel", () => this.setSliderActive(false));
      row.append(lab, out, inp);
      return row;
    };

    if (sel.type === "luminance") {
      this.rangeBox.replaceChildren(
        mk("loc-lum-lo", t("loc.range.lumLo"), 0, 100, 1, Math.round(sel.x1 * 100), (v) => `${Math.round(v)} %`, (v) => this.patchSelected({ x1: v / 100 })),
        mk("loc-lum-hi", t("loc.range.lumHi"), 0, 100, 1, Math.round(sel.y1 * 100), (v) => `${Math.round(v)} %`, (v) => this.patchSelected({ y1: v / 100 })),
      );
    } else {
      this.rangeBox.replaceChildren(
        mk("loc-col-hue", t("loc.range.hue"), 0, 360, 1, Math.round(sel.x1 * 360), (v) => `${Math.round(v)}°`, (v) => this.patchSelected({ x1: v / 360 })),
        mk("loc-col-wid", t("loc.range.width"), 2, 50, 1, Math.round(sel.y1 * 100), (v) => `${Math.round(v)} %`, (v) => this.patchSelected({ y1: v / 100 })),
        mk("loc-col-sat", t("loc.range.minSat"), 0, 100, 1, Math.round(sel.x2 * 100), (v) => `${Math.round(v)} %`, (v) => this.patchSelected({ x2: v / 100 })),
      );
    }
  }

  /** Rask himmelmaske (GPU fargeområde for blå/cyan himmel, 0 MB ekstra nedlasting). */
  private addSkyPresetMask(): void {
    if (this.host.locked() || !this.host.source()) return;
    const masks = cloneMasks(this.host.settings().masks);
    if (masks.length >= MAX_MASKS) {
      this.host.status(t("loc.maxLimit", { max: MAX_MASKS }), true);
      return;
    }
    const m: LocalMask = {
      id: newMaskId(),
      type: "color",
      x1: 0.58,
      y1: 0.16,
      x2: 0.14,
      y2: 0.5,
      feather: 55,
      invert: 0,
      exposure: -0.35,
      highlights: -25,
      shadows: 0,
      contrast: 12,
      temperature: -6,
      saturation: 14,
    };
    masks.push(m);
    this.selectedId = m.id;
    this.overlayOn = true;
    this.overlayBox.checked = true;
    this.commit(masks);
    this.host.status(t("loc.skyAdded"));
  }

  /** Lokal AI motiv- eller bakgrunnsmaske via opt-in U2-Netp (4,4 MB) eller Silueta HD (43 MB). */
  private async addSubjectMask(invert: 0 | 1): Promise<void> {
    const fileId = this.host.fileId?.() ?? null;
    if (!fileId || !this.host.source() || this.host.locked()) {
      this.host.status(t("loc.openFirst"), true);
      return;
    }
    const masks = cloneMasks(this.host.settings().masks);
    if (masks.length >= MAX_MASKS) {
      this.host.status(t("loc.maxLimit", { max: MAX_MASKS }), true);
      return;
    }
    for (const b of this.addButtons) b.disabled = true;
    try {
      const st = await segStatus();
      if (!st.available) {
        const ok = await darkConfirm(
          t("loc.aiDlTitle"),
          t("loc.aiDlBody"),
          { confirmLabel: t("loc.aiDlConfirm"), cancelLabel: t("action.cancel") },
        );
        if (!ok) return;
        this.host.status(t("loc.aiDownloading"));
        await segDownloadModel();
      }
      this.host.status(t("loc.aiComputing"));
      const bmp = await ensureAiMask(
        fileId,
        () => this.host.redraw?.(),
        (err) => this.host.status(String(err), true),
      );
      if (!bmp) return;
      const nextMasks = cloneMasks(this.host.settings().masks);
      if (nextMasks.length >= MAX_MASKS) return;
      const mask: LocalMask = {
        id: newMaskId(),
        type: "subject",
        x1: 0,
        y1: 0,
        x2: 0,
        y2: 0,
        feather: 0,
        invert,
        exposure: invert ? -0.45 : 0.3,
        contrast: 0,
        temperature: 0,
        saturation: 0,
        aiFileId: fileId,
      };
      nextMasks.push(mask);
      this.selectedId = mask.id;
      this.show = true;
      this.showBox.checked = true;
      this.overlayOn = true;
      this.overlayBox.checked = true;
      this.commit(nextMasks);
      this.host.status(invert ? t("loc.aiBgDone") : t("loc.aiSubjDone"));
    } catch (err) {
      this.host.status(String(err), true);
    } finally {
      this.sync();
    }
  }

  /** Ny maske, plassert i det som vises nå (følger beskjæring og rotasjon). */
  private addMask(type: LocalMask["type"]): void {
    const src = this.host.source();
    if (!src || this.host.locked()) {
      this.host.status(t("loc.openFirst"), true);
      return;
    }
    const masks = cloneMasks(this.host.settings().masks);
    if (masks.length >= MAX_MASKS) {
      this.host.status(t("loc.maxLimit", { max: MAX_MASKS }), true);
      return;
    }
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
    } else if (type === "radial") {
      const [x1, y1] = toNorm(W / 2, H / 2);
      const r = 0.28 * Math.min(W, H);
      mask = { id: newMaskId(), type, x1, y1, x2: r / src.w, y2: r / src.h, ...base, exposure: 0.3 };
    } else if (type === "luminance") {
      // Standard: høylys / himmel (55–100 %).
      mask = { id: newMaskId(), type, x1: 0.55, y1: 1.0, x2: 0, y2: 0, ...base, feather: 45, exposure: -0.4 };
    } else if (type === "color") {
      // Standard: blå himmel (209°), bredde 14 %, min. metning 18 %.
      mask = { id: newMaskId(), type, x1: 0.58, y1: 0.14, x2: 0.18, y2: 0, ...base, feather: 50, exposure: -0.35 };
    } else {
      mask = { id: newMaskId(), type, x1: 0, y1: 0, x2: 0, y2: 0, ...base, exposure: 0.5, strokes: [] };
    }
    masks.push(mask);
    this.selectedId = mask.id;
    this.show = true;
    this.showBox.checked = true;
    this.commit(masks);
    if (type === "brush") {
      this.setPaint(true);
      this.host.status(t("loc.paintStatus"));
    }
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

  private local(ev: PointerEvent): [number, number] {
    const r = this.overlay.getBoundingClientRect();
    return [ev.clientX - r.left, ev.clientY - r.top];
  }

  private onDown(ev: PointerEvent): void {
    if (ev.button !== 0 || this.host.locked()) return;

    if (this.paintActive()) {
      ev.preventDefault();
      ev.stopPropagation();
      const p = this.toNorm(ev);
      const masks = cloneMasks(this.host.settings().masks);
      const m = masks.find((x) => x.id === this.selectedId);
      if (!p || !m) return;
      if (brushNumberCount(m) + 2 > MAX_BRUSH_NUMBERS) {
        this.host.status(t("loc.brushFull"), true);
        return;
      }
      (m.strokes ??= []).push({
        size: this.brush.size,
        feather: this.brush.feather,
        flow: this.brush.flow,
        erase: this.brush.erase || ev.altKey ? 1 : 0,
        pts: [roundCoord(p[0]), roundCoord(p[1])],
      });
      this.paint = { id: ev.pointerId, maskId: m.id, last: p };
      this.overlay.setPointerCapture(ev.pointerId);
      this.host.update({ masks });
      return;
    }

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
    if (this.paintActive()) {
      this.cursorPos = this.local(ev);
      this.updateCursor(this.brush.erase || ev.altKey);
    }
    const pt = this.paint;
    if (pt && pt.id === ev.pointerId) {
      this.continueStroke(ev, pt);
      return;
    }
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

  /** Legger til et punkt når pekeren har flyttet seg en fjerdedel av penselradien. */
  private continueStroke(ev: PointerEvent, pt: Paint): void {
    const p = this.toNorm(ev);
    const src = this.host.source();
    if (!p || !src) return;
    const long = Math.max(src.w, src.h);
    const dist = Math.hypot((p[0] - pt.last[0]) * src.w, (p[1] - pt.last[1]) * src.h);
    if (dist < Math.max(1, this.brush.size * long * 0.25)) return;
    const masks = cloneMasks(this.host.settings().masks);
    const m = masks.find((x) => x.id === pt.maskId);
    const stroke = m?.strokes?.[m.strokes.length - 1];
    if (!m || !stroke) return;
    if (brushNumberCount(m) + 2 > MAX_BRUSH_NUMBERS) return;
    stroke.pts.push(roundCoord(p[0]), roundCoord(p[1]));
    pt.last = p;
    this.host.update({ masks });
  }

  private onUp(ev: PointerEvent): void {
    if (this.paint && this.paint.id === ev.pointerId) {
      this.endPaint();
      this.sync();
      return;
    }
    if (!this.drag || this.drag.id !== ev.pointerId) return;
    this.cancelDrag();
    this.host.redraw?.();
  }

  private endPaint(): void {
    const p = this.paint;
    if (p && this.overlay.hasPointerCapture(p.id)) this.overlay.releasePointerCapture(p.id);
    this.paint = null;
  }

  private cancelDrag(): void {
    const d = this.drag;
    if (d && this.overlay.hasPointerCapture(d.id)) this.overlay.releasePointerCapture(d.id);
    this.drag = null;
  }
}
