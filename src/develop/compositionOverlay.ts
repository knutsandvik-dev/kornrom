// Komposisjonsoverlegg for beskjæring og full bildevisning i Rediger.
// Rendres som skarpe SVG-linjer i eksakte pikselkoordinater (w × h) slik at
// gylne triangler får eksakte 90°-vinkler og gylden spiral får jevne buer i alle formater.

export type CompositionGuide =
  | "thirds"
  | "phi"
  | "spiral"
  | "triangle"
  | "diagonal"
  | "grid"
  | "center"
  | "none";

export const COMPOSITION_GUIDES: readonly CompositionGuide[] = [
  "thirds",
  "phi",
  "spiral",
  "triangle",
  "diagonal",
  "grid",
  "center",
  "none",
] as const;

export const GUIDE_KEY = "kornrom.crop.overlay.v1";
export const GUIDE_ORIENT_KEY = "kornrom.crop.overlayOrient.v1";

const SVG_NS = "http://www.w3.org/2000/svg";
const PHI = 0.6180339887498949;
const INV_PHI = 1 - PHI; // ≈ 0.381966

export function loadCompositionGuide(): CompositionGuide {
  try {
    const v = localStorage.getItem(GUIDE_KEY);
    if (v && (COMPOSITION_GUIDES as readonly string[]).includes(v)) return v as CompositionGuide;
  } catch { /* ignore */ }
  return "thirds";
}

export function saveCompositionGuide(guide: CompositionGuide): void {
  try { localStorage.setItem(GUIDE_KEY, guide); } catch { /* ignore */ }
}

export function loadGuideOrientation(): number {
  try {
    const n = Number(localStorage.getItem(GUIDE_ORIENT_KEY));
    if (Number.isInteger(n) && n >= 0 && n <= 3) return n;
  } catch { /* ignore */ }
  return 0;
}

export function saveGuideOrientation(orient: number): void {
  try { localStorage.setItem(GUIDE_ORIENT_KEY, String(((orient % 4) + 4) % 4)); } catch { /* ignore */ }
}

export function guideSupportsOrientation(guide: CompositionGuide): boolean {
  return guide === "spiral" || guide === "triangle";
}

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function line(x1: number, y1: number, x2: number, y2: number, cls = "comp-line"): SVGLineElement {
  return el("line", { x1: x1.toFixed(1), y1: y1.toFixed(1), x2: x2.toFixed(1), y2: y2.toFixed(1), class: cls });
}

/** Tegner valgt komposisjonsregel i en SVG med størrelse `w × h` (enhetspiksler). */
export function renderCompositionSvg(
  svg: SVGSVGElement,
  guide: CompositionGuide,
  w: number,
  h: number,
  orient = 0,
): void {
  if (guide === "none" || w < 8 || h < 8) {
    svg.replaceChildren();
    return;
  }
  svg.setAttribute("viewBox", `0 0 ${w.toFixed(1)} ${h.toFixed(1)}`);
  svg.setAttribute("preserveAspectRatio", "none");
  const nodes: SVGElement[] = [];

  switch (guide) {
    case "thirds": {
      nodes.push(
        line(w / 3, 0, w / 3, h),
        line((2 * w) / 3, 0, (2 * w) / 3, h),
        line(0, h / 3, w, h / 3),
        line(0, (2 * h) / 3, w, (2 * h) / 3),
      );
      for (const ix of [w / 3, (2 * w) / 3]) {
        for (const iy of [h / 3, (2 * h) / 3]) {
          nodes.push(el("circle", { cx: ix.toFixed(1), cy: iy.toFixed(1), r: 3, class: "comp-dot" }));
        }
      }
      break;
    }
    case "phi": {
      nodes.push(
        line(w * INV_PHI, 0, w * INV_PHI, h),
        line(w * PHI, 0, w * PHI, h),
        line(0, h * INV_PHI, w, h * INV_PHI),
        line(0, h * PHI, w, h * PHI),
      );
      for (const ix of [w * INV_PHI, w * PHI]) {
        for (const iy of [h * INV_PHI, h * PHI]) {
          nodes.push(el("circle", { cx: ix.toFixed(1), cy: iy.toFixed(1), r: 3, class: "comp-dot" }));
        }
      }
      break;
    }
    case "grid": {
      const cols = 6;
      const rows = Math.abs(w / h - 1) < 0.15 ? 6 : 4;
      for (let c = 1; c < cols; c++) {
        nodes.push(line((w * c) / cols, 0, (w * c) / cols, h, c * 2 === cols ? "comp-line is-strong" : "comp-line"));
      }
      for (let r = 1; r < rows; r++) {
        nodes.push(line(0, (h * r) / rows, w, (h * r) / rows, r * 2 === rows ? "comp-line is-strong" : "comp-line"));
      }
      break;
    }
    case "center": {
      nodes.push(
        line(w * 0.5, 0, w * 0.5, h, "comp-line is-strong"),
        line(0, h * 0.5, w, h * 0.5, "comp-line is-strong"),
        el("rect", {
          x: (w * 0.05).toFixed(1),
          y: (h * 0.05).toFixed(1),
          width: (w * 0.9).toFixed(1),
          height: (h * 0.9).toFixed(1),
          class: "comp-line is-soft",
        }),
        el("circle", { cx: (w * 0.5).toFixed(1), cy: (h * 0.5).toFixed(1), r: 6, class: "comp-line is-strong" }),
      );
      break;
    }
    case "diagonal": {
      nodes.push(
        line(0, 0, w, h),
        line(w, 0, 0, h),
        line(w * 0.5, 0, w, h * 0.5, "comp-line is-soft"),
        line(w, h * 0.5, w * 0.5, h, "comp-line is-soft"),
        line(w * 0.5, h, 0, h * 0.5, "comp-line is-soft"),
        line(0, h * 0.5, w * 0.5, 0, "comp-line is-soft"),
      );
      break;
    }
    case "triangle": {
      const flip = orient % 2 === 1;
      // Hoveddiagonal
      const ax = flip ? w : 0;
      const ay = 0;
      const bx = flip ? 0 : w;
      const by = h;
      nodes.push(line(ax, ay, bx, by, "comp-line is-strong"));
      // Eksakt normalprojeksjon fra de to andre hjørnene ned på diagonalen
      const dx = bx - ax;
      const dy = by - ay;
      const len2 = dx * dx + dy * dy;
      const corners: Array<[number, number]> = flip ? [[0, 0], [w, h]] : [[w, 0], [0, h]];
      for (const [cx, cy] of corners) {
        const u = ((cx - ax) * dx + (cy - ay) * dy) / len2;
        const fx = ax + u * dx;
        const fy = ay + u * dy;
        nodes.push(line(cx, cy, fx, fy));
        nodes.push(el("circle", { cx: fx.toFixed(1), cy: fy.toFixed(1), r: 3, class: "comp-dot" }));
      }
      break;
    }
    case "spiral": {
      // Bygger gyllen spiral i standardramme og speiler etter `orient` (0..3).
      let x = 0, y = 0, rw = w, rh = h;
      const flipX = orient === 1 || orient === 2;
      const flipY = orient === 2 || orient === 3;
      const tx = (px: number): number => (flipX ? w - px : px);
      const ty = (py: number): number => (flipY ? h - py : py);
      let dPath = "";
      const rects: Array<[number, number, number, number]> = [];
      for (let i = 0; i < 8; i++) {
        const dir = i % 4;
        // Del rektangelet etter gyllent snitt
        let sx = x, sy = y, sw = rw, sh = rh;
        let x0 = 0, y0 = 0, x1 = 0, y1 = 0;
        let rx = 0, ry = 0;
        if (dir === 0) {
          sw = rw * PHI;
          x0 = x; y0 = y + rh; x1 = x + sw; y1 = y;
          rx = sw; ry = rh;
          rects.push([x + sw, y, rw - sw, rh]);
          x += sw; rw -= sw;
        } else if (dir === 1) {
          sh = rh * PHI;
          x0 = x; y0 = y; x1 = x + rw; y1 = y + sh;
          rx = rw; ry = sh;
          rects.push([x, y + sh, rw, rh - sh]);
          y += sh; rh -= sh;
        } else if (dir === 2) {
          sw = rw * PHI;
          x0 = x + rw; y0 = y; x1 = x + rw - sw; y1 = y + rh;
          rx = sw; ry = rh;
          rects.push([x, y, rw - sw, rh]);
          rw -= sw;
        } else {
          sh = rh * PHI;
          x0 = x + rw; y0 = y + rh; x1 = x; y1 = y + rh - sh;
          rx = rw; ry = sh;
          rects.push([x, y, rw, rh - sh]);
          rh -= sh;
        }
        void sx; void sy;
        const sweep = flipX !== flipY ? 0 : 1;
        if (i === 0) {
          dPath += `M ${tx(x0).toFixed(1)} ${ty(y0).toFixed(1)}`;
        }
        dPath += ` A ${rx.toFixed(1)} ${ry.toFixed(1)} 0 0 ${sweep} ${tx(x1).toFixed(1)} ${ty(y1).toFixed(1)}`;
      }
      for (const [rx, ry, rw2, rh2] of rects) {
        nodes.push(el("rect", {
          x: (flipX ? w - rx - rw2 : rx).toFixed(1),
          y: (flipY ? h - ry - rh2 : ry).toFixed(1),
          width: rw2.toFixed(1),
          height: rh2.toFixed(1),
          class: "comp-line is-soft",
        }));
      }
      nodes.push(el("path", { d: dPath, class: "comp-line is-strong" }));
      break;
    }
  }

  svg.replaceChildren(...nodes);
}
