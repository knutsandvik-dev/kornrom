// UI-kontroller og overlegg for ikke-destruktiv støv-/flekkfjerning i Rediger.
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
  private brushRadius = 0.014; // 1.4 % av lengste side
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
    this.toggleBtn.title = "Klikk på støv eller flekker i bildet for å fjerne dem ([ og ] endrer størrelse)";
    this.toggleBtn.setAttribute("aria-pressed", "false");
    this.toggleBtn.addEventListener("click", () => this.toggle());

    this.undoBtn = document.createElement("button");
    this.undoBtn.type = "button";
    this.undoBtn.className = "small";
    this.undoBtn.textContent = "Angre";
    this.undoBtn.title = "Fjern siste støvpunkt";
    this.undoBtn.addEventListener("click", () => this.undoLast());

    this.clearBtn = document.createElement("button");
    this.clearBtn.type = "button";
    this.clearBtn.className = "small";
    this.clearBtn.textContent = "Tøm";
    this.clearBtn.title = "Fjern alle støvpunkter på dette bildet";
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
    this.toggleBtn.setAttribute("aria-pressed", String(on));
    this.host.canvas().classList.toggle("spot-heal-active", on);
    if (on) {
      this.host.status("Støvfjerning aktiv: klikk på støv/flekker · [ / ] endrer størrelse · Esc avslutter");
    }
    this.layout();
  }

  reset(): void {
    this._active = false;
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

  addAtClientPoint(clientX: number, clientY: number): void {
    const src = this.host.source();
    if (!src || this.host.locked()) return;
    const spots = this.host.spots();
    if (spots.length >= MAX_SPOT_HEALS) {
      this.host.status(`Maks ${MAX_SPOT_HEALS} støvpunkter per bilde.`, true);
      return;
    }
    const rect = this.host.canvas().getBoundingClientRect();
    const v = this.host.view();
    const fx = (clientX - rect.left) * v.dpr;
    const fy = (clientY - rect.top) * v.dpr;
    const ox = (fx - v.offsetX) / v.scale;
    const oy = (fy - v.offsetY) / v.scale;
    const g = this.host.geometry();
    // out -> src (same affine transform as fragment shader)
    const sx = g ? g.m[0] * ox + g.m[1] * oy + g.m[2] : ox;
    const sy = g ? g.m[3] * ox + g.m[4] * oy + g.m[5] : oy;
    if (sx < 0 || sy < 0 || sx >= src.w || sy >= src.h) return;
    const nx = Math.round((sx / src.w) * 1e4) / 1e4;
    const ny = Math.round((sy / src.h) * 1e4) / 1e4;
    const nr = Math.round(this.brushRadius * 1e4) / 1e4;
    this.host.update([...spots, { x: nx, y: ny, r: nr }]);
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
      ? `Ingen punkter (maks ${MAX_SPOT_HEALS}).`
      : `${n} av ${MAX_SPOT_HEALS} støvpunkter · klikk på en markør for å fjerne`;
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
    // Inverter utdata -> kilde affin transform: [a b tx; c d ty]
    const a = g ? g.m[0] : 1, b = g ? g.m[1] : 0, tx = g ? g.m[2] : 0;
    const c = g ? g.m[3] : 0, d = g ? g.m[4] : 1, ty = g ? g.m[5] : 0;
    const det = a * d - b * c;
    if (Math.abs(det) < 1e-8) {
      this.overlay.hidden = true;
      return;
    }
    const v = this.host.view();
    const longSide = Math.max(src.w, src.h);
    const els: HTMLButtonElement[] = [];
    spots.forEach((s, idx) => {
      const rx = s.x * src.w - tx;
      const ry = s.y * src.h - ty;
      const ox = (d * rx - b * ry) / det;
      const oy = (-c * rx + a * ry) / det;
      const cx = (v.offsetX + ox * v.scale) / v.dpr;
      const cy = (v.offsetY + oy * v.scale) / v.dpr;
      const diam = Math.max(10, (s.r * longSide * 2 * v.scale) / v.dpr);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kr-spot-heal-marker";
      btn.style.left = `${cx}px`;
      btn.style.top = `${cy}px`;
      btn.style.width = `${diam}px`;
      btn.style.height = `${diam}px`;
      btn.title = `Fjern støvpunkt ${idx + 1}`;
      btn.setAttribute("aria-label", `Fjern støvpunkt ${idx + 1}`);
      btn.addEventListener("pointerdown", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
      });
      btn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (this.host.locked()) return;
        const next = this.host.spots().filter((_, i) => i !== idx);
        this.host.update(next);
        this.sync();
      });
      els.push(btn);
    });
    this.overlay.replaceChildren(...els);
  }
}
