// Redigerbar tonekurve (trinn 17).
//
//   klikk på kurven / i feltet = nytt punkt (og dra det)
//   dra et punkt = flytt (endepunktene flyttes bare opp/ned)
//   dobbeltklikk på et punkt = fjern det
//   ferdige former: Lineær, Mild S, Sterk S, Matt (løftet svart – klassisk filmlook)
//
// Kurven gjelder i perseptuelt rom per kanal (samme som preset-kurvene) og lagres i sidecar-filen.
import "./curveEditor.css";
import { t } from "../i18n";

import { IDENTITY_CURVE, MAX_CURVE_POINTS, normalizeCurve, sampleCurve, type CurvePoint } from "./curve";

const NS = "http://www.w3.org/2000/svg";
/** Minste avstand mellom punkter (andel av bredden). */
const MIN_GAP = 0.02;
/** Hvor nær (andel) et klikk må være et punkt for å treffe det. */
const HIT = 0.06;

const SHAPES: { readonly label: string; readonly title: string; points: CurvePoint[] }[] = [
  { get label() { return t("curve.linear"); }, get title() { return t("curve.linearTip"); }, points: [[0, 0], [1, 1]] },
  { get label() { return t("panel.curve.softS"); }, get title() { return t("panel.curve.softS"); }, points: [[0, 0], [0.25, 0.22], [0.75, 0.79], [1, 1]] },
  { get label() { return t("panel.curve.contrastS"); }, get title() { return t("panel.curve.contrastS"); }, points: [[0, 0], [0.25, 0.17], [0.75, 0.84], [1, 1]] },
  { get label() { return t("curve.matte"); }, get title() { return t("curve.matteTip"); }, points: [[0, 0.07], [0.25, 0.27], [0.75, 0.76], [1, 0.95]] },
];

const clone = (c: readonly CurvePoint[]): CurvePoint[] => c.map((p): CurvePoint => [p[0], p[1]]);
const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

function svgEl<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string>): SVGElementTagNameMap[K] {
  const el = document.createElementNS(NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

export class CurveEditor {
  private points: CurvePoint[] = clone(IDENTITY_CURVE);
  private readonly svg: SVGSVGElement;
  private readonly line: SVGPolylineElement;
  private readonly handles: SVGGElement;
  private readonly buttons: HTMLButtonElement[] = [];
  private drag: { id: number; index: number } | null = null;
  private enabled = true;

  constructor(
    host: HTMLElement,
    private readonly onChange: (curve: CurvePoint[]) => void,
  ) {
    const wrap = document.createElement("div");
    wrap.className = "curve-editor";

    this.svg = svgEl("svg", { viewBox: "0 0 100 100", class: "curve-editor-svg", role: "img" });
    this.svg.setAttribute("aria-label", t("curve.aria"));
    for (const v of [25, 50, 75]) {
      this.svg.append(svgEl("line", { x1: String(v), y1: "0", x2: String(v), y2: "100", class: "curve-grid" }));
      this.svg.append(svgEl("line", { x1: "0", y1: String(v), x2: "100", y2: String(v), class: "curve-grid" }));
    }
    this.svg.append(svgEl("line", { x1: "0", y1: "100", x2: "100", y2: "0", class: "curve-diag" }));
    this.line = svgEl("polyline", { class: "curve-line" });
    this.handles = svgEl("g", { class: "curve-handles" });
    this.svg.append(this.line, this.handles);

    const shapes = document.createElement("div");
    shapes.className = "curve-shapes";
    for (const s of SHAPES) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "small";
      b.textContent = s.label;
      b.title = s.title;
      b.addEventListener("click", () => {
        if (!this.enabled) return;
        this.points = clone(s.points);
        this.render();
        this.emit();
      });
      this.buttons.push(b);
      shapes.append(b);
    }

    wrap.append(this.svg, shapes);
    host.replaceChildren(wrap);

    this.svg.addEventListener("pointerdown", (ev) => this.onDown(ev));
    this.svg.addEventListener("pointermove", (ev) => this.onMove(ev));
    this.svg.addEventListener("pointerup", (ev) => this.onUp(ev));
    this.svg.addEventListener("pointercancel", (ev) => this.onUp(ev));
    this.svg.addEventListener("dblclick", (ev) => this.onDoubleClick(ev));
    this.render();
  }

  /** Viser en kurve (nytt bilde, preset, angre). Ignoreres midt i en dragning. */
  set(curve: readonly CurvePoint[]): void {
    if (this.drag) return;
    this.points = normalizeCurve(curve);
    this.render();
  }

  setEnabled(on: boolean): void {
    this.enabled = on;
    this.svg.classList.toggle("disabled", !on);
    for (const b of this.buttons) b.disabled = !on;
  }

  // ---------- Mus ----------

  private toNorm(ev: MouseEvent): CurvePoint {
    const r = this.svg.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return [0, 0];
    return [clamp01((ev.clientX - r.left) / r.width), clamp01(1 - (ev.clientY - r.top) / r.height)];
  }

  private nearest(p: CurvePoint): number {
    let best = -1;
    let bestDist = HIT;
    this.points.forEach(([x, y], i) => {
      const d = Math.hypot(x - p[0], y - p[1]);
      if (d < bestDist) {
        bestDist = d;
        best = i;
      }
    });
    return best;
  }

  private onDown(ev: PointerEvent): void {
    if (ev.button !== 0 || !this.enabled) return;
    ev.preventDefault();
    const p = this.toNorm(ev);
    let index = this.nearest(p);
    if (index < 0) {
      if (this.points.length >= MAX_CURVE_POINTS) return;
      const at = this.points.findIndex((q) => q[0] > p[0]);
      if (at <= 0) return; // utenfor endepunktene
      const prev = this.points[at - 1];
      const next = this.points[at];
      if (!prev || !next || p[0] - prev[0] < MIN_GAP || next[0] - p[0] < MIN_GAP) return;
      this.points.splice(at, 0, [p[0], p[1]]);
      index = at;
      this.render();
      this.emit();
    }
    this.drag = { id: ev.pointerId, index };
    this.svg.setPointerCapture(ev.pointerId);
    this.svg.classList.add("dragging");
  }

  private onMove(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    const [px, py] = this.toNorm(ev);
    const last = this.points.length - 1;
    const cur = this.points[d.index];
    if (!cur) return;
    let x = cur[0];
    if (d.index > 0 && d.index < last) {
      const lo = (this.points[d.index - 1]?.[0] ?? 0) + MIN_GAP;
      const hi = (this.points[d.index + 1]?.[0] ?? 1) - MIN_GAP;
      x = Math.min(hi, Math.max(lo, px));
    }
    this.points[d.index] = [x, py];
    this.render();
    this.emit();
  }

  private onUp(ev: PointerEvent): void {
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    if (this.svg.hasPointerCapture(ev.pointerId)) this.svg.releasePointerCapture(ev.pointerId);
    this.drag = null;
    this.svg.classList.remove("dragging");
  }

  private onDoubleClick(ev: MouseEvent): void {
    if (!this.enabled) return;
    const i = this.nearest(this.toNorm(ev));
    if (i <= 0 || i >= this.points.length - 1) return; // endepunktene blir
    this.points.splice(i, 1);
    this.render();
    this.emit();
  }

  // ---------- Tegning ----------

  private emit(): void {
    this.onChange(clone(this.points));
  }

  private render(): void {
    const n = 129;
    const samples = sampleCurve(this.points, n);
    const pts: string[] = [];
    samples.forEach((y, i) => pts.push(`${((i / (n - 1)) * 100).toFixed(2)},${(100 - y * 100).toFixed(2)}`));
    this.line.setAttribute("points", pts.join(" "));
    this.handles.replaceChildren(
      ...this.points.map(([x, y]) =>
        svgEl("circle", { cx: (x * 100).toFixed(2), cy: (100 - y * 100).toFixed(2), r: "2.4", class: "curve-point" }),
      ),
    );
  }
}
