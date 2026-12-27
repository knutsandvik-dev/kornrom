// Delt før/etter-visning (trinn 16): venstre side viser bildet uten justeringer, høyre side med.
// Skillelinjen kan dras. Y slår av/på. Valget og posisjonen huskes.
// Selve delingen skjer i shaderen (uSplitX), så begge sider viser nøyaktig samme piksler/utsnitt.
import "./compare.css";
import { t } from "../i18n";

const STORAGE_KEY = "kornrom.compare.v1";
const MIN = 0.02;
const MAX = 0.98;

export class CompareSplit {
  private _active = false;
  private _fraction = 0.5;
  private dragId: number | null = null;
  private readonly overlay: HTMLDivElement;
  private readonly line: HTMLDivElement;
  private readonly button: HTMLButtonElement;

  constructor(
    private readonly stage: HTMLElement,
    insertAfter: HTMLElement,
    private readonly onChange: () => void,
  ) {
    this.overlay = document.createElement("div");
    this.overlay.className = "compare-overlay";
    this.overlay.hidden = true;
    this.line = document.createElement("div");
    this.line.className = "compare-line";
    this.line.title = t("cmp.dragTip");
    this.line.tabIndex = 0;
    this.line.setAttribute("role", "slider");
    this.line.setAttribute("aria-label", t("cmp.btn"));
    this.line.setAttribute("aria-valuemin", String(Math.round(MIN * 100)));
    this.line.setAttribute("aria-valuemax", String(Math.round(MAX * 100)));
    this.line.setAttribute("aria-valuenow", String(Math.round(this._fraction * 100)));
    this.line.addEventListener("keydown", (ev) => {
      const step = ev.shiftKey ? 0.1 : 0.02;
      if (ev.key === "ArrowLeft") { ev.preventDefault(); this.setFraction(this._fraction - step); }
      else if (ev.key === "ArrowRight") { ev.preventDefault(); this.setFraction(this._fraction + step); }
      else if (ev.key === "Home") { ev.preventDefault(); this.setFraction(MIN); }
      else if (ev.key === "End") { ev.preventDefault(); this.setFraction(MAX); }
    });
    const knob = document.createElement("div");
    knob.className = "compare-knob";
    knob.textContent = "⇔";
    this.line.append(knob);
    const before = document.createElement("span");
    before.className = "compare-tag before";
    before.textContent = t("cmp.before");
    const after = document.createElement("span");
    after.className = "compare-tag after";
    after.textContent = t("cmp.after");
    this.overlay.append(this.line, before, after);
    stage.append(this.overlay);

    this.button = document.createElement("button");
    this.button.type = "button";
    this.button.className = "small";
    this.button.textContent = t("cmp.btn");
    this.button.title = t("cmp.btnTip");
    this.button.setAttribute("aria-pressed", "false");
    this.button.addEventListener("click", () => this.toggle());
    insertAfter.after(this.button);

    this.line.addEventListener("pointerdown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      this.dragId = ev.pointerId;
      this.line.setPointerCapture(ev.pointerId);
      this.line.classList.add("dragging");
    });
    this.line.addEventListener("pointermove", (ev) => {
      if (this.dragId !== ev.pointerId) return;
      const r = this.stage.getBoundingClientRect();
      if (r.width <= 0) return;
      this.setFraction((ev.clientX - r.left) / r.width);
    });
    const end = (ev: PointerEvent): void => {
      if (this.dragId !== ev.pointerId) return;
      if (this.line.hasPointerCapture(ev.pointerId)) this.line.releasePointerCapture(ev.pointerId);
      this.dragId = null;
      this.line.classList.remove("dragging");
      this.save();
    };
    this.line.addEventListener("pointerup", end);
    this.line.addEventListener("pointercancel", end);

    this.load();
    this.sync();
  }

  get active(): boolean {
    return this._active;
  }

  /** Skillets plassering som andel av bredden (0–1). */
  get fraction(): number {
    return this._fraction;
  }

  toggle(): void {
    this._active = !this._active;
    this.save();
    this.sync();
    this.onChange();
  }

  private setFraction(f: number): void {
    if (!Number.isFinite(f)) return;
    this._fraction = Math.min(MAX, Math.max(MIN, f));
    this.sync();
    this.onChange();
  }

  private sync(): void {
    this.overlay.hidden = !this._active;
    this.line.style.left = `${this._fraction * 100}%`;
    this.line.setAttribute("aria-valuenow", String(Math.round(this._fraction * 100)));
    this.overlay.style.setProperty("--split", `${this._fraction * 100}%`);
    this.button.classList.toggle("active", this._active);
    this.button.setAttribute("aria-pressed", String(this._active));
  }

  private load(): void {
    try {
      const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
      if (typeof raw === "object" && raw !== null) {
        const r = raw as Record<string, unknown>;
        if (typeof r.active === "boolean") this._active = r.active;
        if (typeof r.fraction === "number" && Number.isFinite(r.fraction)) {
          this._fraction = Math.min(MAX, Math.max(MIN, r.fraction));
        }
      }
    } catch {
      /* standardverdier */
    }
  }

  private save(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ active: this._active, fraction: this._fraction }));
    } catch {
      /* bare en bekvemmelighet */
    }
  }
}
