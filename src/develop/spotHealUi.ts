// UI-kontroller og overlegg for ikke-destruktiv støv-, hår- og ripefjerning i Rediger.
// Klikk for rundt punkt, eller klikk-og-dra for linjestrøk (riper / hår).
import "./spotHealUi.css";
import type { Geometry } from "./geometry";
import { MAX_SPOT_HEALS, type SpotHeal } from "./spotHeals";

export interface SpotHealHost {
  spots(): readonly SpotHeal[];
  source(): { w: number; h: number } | null;
  geometry(): Geometry | undefined;
  view(): { scale: number; offsetX: number; offsetY: number; dpr: number };
  locked(): boolean;
  canvas(): HTMLCanvasElement;
  update(next: SpotHeal[]): void;
  status(text: string, isError?: boolean): void;
}

export class SpotHealTool {
  private _active = false;
  private brushRadius = 0.014;
  private dragStart: { x: number; y: number; id: number } | null = null;
  private readonly root: HTMLDivElement;
  private readonly overlay: HTMLDivElement;
  private readonly toggleBtn: HTMLButtonElement;
  private readonly sizeInput: HTMLInputElement;
  private readonly sizeOut: HTMLOutputElement;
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
    this.toggleBtn.textContent = "Støvfjerning";
    this.toggleBtn.title = "Klikk for støvpunkt, eller dra en strek for hår/ripe ([ og ] endrer størrelse)";
    this.toggleBtn.setAttribute("aria-pressed", "false");
    this.toggleBtn.addEventListener("click", () => this.toggle());

    this.undoBtn = document.createElement("button");
    this.undoBtn.type = "button";
    this.undoBtn.className = "small";
    this.undoBtn.textContent = "Angre";
    this.undoBtn.title = "Fjern siste støv-/ripepunkt";
    this.undoBtn.addEventListener("click", () => this.undoLast());

    this.clearBtn = document.createElement("button");
    this.clearBtn.type = "button";
    this.clearBtn.className = "small";
    this.clearBtn.textContent = "Tøm";
    this.clearBtn.title = "Fjern alle støv-/ripepunkter på dette bildet";
    this.clearBtn.addEventListener("click", () => this.clearAll());
    row.append(this.toggleBtn, this.undoBtn, this.clearBtn);

    const sizeRow = document.createElement("label");
    sizeRow.className = "kr-spot-heal-size";
    sizeRow.textContent = "Pensel";
    this.sizeInput = document.createElement("input");
    this.sizeInput.type = "range";
    this.sizeInput.min = "0.4";
    this.sizeInput.max = "5";
    this.sizeInput.step = "0.1";
    this.sizeInput.value = (this.brushRadius * 100).toFixed(1);
    this.sizeOut = document.createElement("output");
    this.sizeOut.textContent = `${this.sizeInput.value.replace(".", ",")} %`;
    this.sizeInput.addEventListener("input", () => {
      this.brushRadius = Number(this.sizeInput.value) / 100;
      this.sizeOut.textContent = `${this.sizeInput.value.replace(".", ",")} %`;
    });
    sizeRow.append(this.sizeInput, this.sizeOut);

    this.meta = document.createElement("p");
    this.meta.className = "kr-spot-heal-meta";

    this.root.append(row, sizeRow, this.meta);

    this.overlay = document.createElement("div");
    this.overlay.className = "kr-spot-heal-overlay";
    this.overlay.hidden = true;
    stage.append(this.overlay);
    this.sync();
  }

  get element(): HTMLElement {
    return this.root;
  }

  get active(): boolean {
    return this._active;
  }

  toggle(): void {
    this.setActive(!this._active);
  }

  setActive(on: boolean): void {
    if (on && (this.host.locked() || !this.host.source())) {
      this.host.status("Åpne et bilde for å bruke støvfjerning.", true);
      return;
    }
    this._active = on;
    this.dragStart = null;
    this.toggleBtn.setAttribute("aria-pressed", String(on));
    this.host.canvas().classList.toggle("spot-heal-active", on);
    if (on) {
      this.host.status("Støvfjerning: klikk for støv · dra en strek for hår/ripe · [ / ] størrelse · Esc avslutter");
    }
    this.layout();
  }

  reset(): void {
    this._active = false;
    this.dragStart = null;
    this.toggleBtn.setAttribute("aria-pressed", "false");
    this.host.canvas().classList.remove("spot-heal-active");
    this.overlay.hidden = true;
    this.overlay.replaceChildren();
    this.sync();
  }

  handleKey(ev: KeyboardEvent): boolean {
    if (!this._active) return false;
    if (ev.key === "Escape") {
      ev.preventDefault();
      this.setActive(false);
      return true;
    }
    if (ev.key === "[" || ev.key === "]") {
      ev.preventDefault();
      const delta = ev.key === "]" ? 0.002 : -0.002;
      this.brushRadius = Math.max(0.004, Math.min(0.05, this.brushRadius + delta));
      const pct = (this.brushRadius * 100).toFixed(1);
      this.sizeInput.value = pct;
      this.sizeOut.textContent = `${pct.replace(".", ",")} %`;
      this.host.status(`Støvfjerningspensel: ${pct.replace(".", ",")} %`);
      return true;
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

  pointerDown(ev: PointerEvent): void {
    const pt = this.clientToNormalized(ev.clientX, ev.clientY);
    if (!pt || this.host.locked()) return;
    if (this.host.spots().length >= MAX_SPOT_HEALS) {
      this.host.status(`Maks ${MAX_SPOT_HEALS} støv-/ripepunkter per bilde.`, true);
      return;
    }
    this.host.canvas().setPointerCapture(ev.pointerId);
    this.dragStart = { x: pt.x, y: pt.y, id: ev.pointerId };
  }

  pointerUp(ev: PointerEvent): boolean {
    const start = this.dragStart;
    if (!start || start.id !== ev.pointerId) return false;
    this.dragStart = null;
    if (this.host.canvas().hasPointerCapture(ev.pointerId)) {
      this.host.canvas().releasePointerCapture(ev.pointerId);
    }
    const end = this.clientToNormalized(ev.clientX, ev.clientY) ?? start;
    const nr = Math.round(this.brushRadius * 1e4) / 1e4;
    const dist = Math.hypot(end.x - start.x, end.y - start.y);
    const spot: SpotHeal = dist > 0.004
      ? { x: start.x, y: start.y, x2: end.x, y2: end.y, r: nr }
      : { x: start.x, y: start.y, r: nr };
    this.host.update([...this.host.spots(), spot]);
    this.sync();
    return true;
  }

  addAtClientPoint(clientX: number, clientY: number): void {
    const pt = this.clientToNormalized(clientX, clientY);
    if (!pt || this.host.locked()) return;
    const spots = this.host.spots();
    if (spots.length >= MAX_SPOT_HEALS) {
      this.host.status(`Maks ${MAX_SPOT_HEALS} støv-/ripepunkter per bilde.`, true);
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

  sync(): void {
    const spots = this.host.spots();
    const n = spots.length;
    this.undoBtn.disabled = n === 0 || this.host.locked();
    this.clearBtn.disabled = n === 0 || this.host.locked();
    this.meta.textContent = n === 0
      ? `Klikk eller dra en strek (maks ${MAX_SPOT_HEALS}).`
      : `${n} av ${MAX_SPOT_HEALS} merker · klikk på en markør for å fjerne`;
    this.layout();
  }

  layout(): void {
    const src = this.host.source();
    const spots = this.host.spots();
    if (!this._active || !src || spots.length === 0) {
      this.overlay.hidden = true;
      this.overlay.replaceChildren();
      return;
    }
    this.overlay.hidden = false;
    const g = this.host.geometry();
    const a = g ? g.m[0] : 1, b = g ? g.m[1] : 0, tx = g ? g.m[2] : 0;
    const c = g ? g.m[3] : 0, d = g ? g.m[4] : 1, ty = g ? g.m[5] : 0;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-8) {
      this.overlay.hidden = true;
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
    const els: HTMLButtonElement[] = [];
    spots.forEach((s, idx) => {
      const p1 = toScreen(s.x, s.y);
      const diam = Math.max(10, (s.r * longSide * 2 * v.scale) / v.dpr);
      const btn = document.createElement("button");
      btn.type = "button";
      if (s.x2 !== undefined && s.y2 !== undefined) {
        const p2 = toScreen(s.x2, s.y2);
        const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
        const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        btn.className = "kr-spot-heal-marker is-stroke";
        btn.style.left = `${(p1.x + p2.x) / 2}px`;
        btn.style.top = `${(p1.y + p2.y) / 2}px`;
        btn.style.width = `${len + diam}px`;
        btn.style.height = `${diam}px`;
        btn.style.transform = `translate(-50%, -50%) rotate(${ang}rad)`;
      } else {
        btn.className = "kr-spot-heal-marker";
        btn.style.left = `${p1.x}px`;
        btn.style.top = `${p1.y}px`;
        btn.style.width = `${diam}px`;
        btn.style.height = `${diam}px`;
      }
      btn.title = `Fjern merke ${idx + 1}`;
      btn.setAttribute("aria-label", `Fjern merke ${idx + 1}`);
      btn.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (this.host.locked()) return;
        this.host.update(this.host.spots().filter((_, i) => i !== idx));
        this.sync();
      });
      els.push(btn);
    });
    this.overlay.replaceChildren(...els);
  }
}
