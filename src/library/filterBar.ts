// Filterlinje over rutenettet (trinn 11): stjerner, flagg, farge, redigert, kamera og filnavn.
// Filtrerer listen som allerede er hentet (raskt også for titusenvis av bilder). Valgene huskes.
import "./filterBar.css";

import type { FileEntry } from "../api";
import { LABELS } from "./marks";

export interface FilterState {
  /** all | none | 1–5 (minst n stjerner) */
  rating: string;
  /** all | pick | notreject | reject | none */
  flag: string;
  /** all | any | none | <etikett-id> */
  label: string;
  /** all | yes | no */
  edited: string;
  /** "" = alle, "__none" = uten kamera, ellers kameranavn */
  camera: string;
  text: string;
}

export const DEFAULT_FILTER: Readonly<FilterState> = Object.freeze({
  rating: "all",
  flag: "all",
  label: "all",
  edited: "all",
  camera: "",
  text: "",
});

const STORAGE_KEY = "kornrom.filter.v1";
const NO_CAMERA = "__none";

export function isActive(s: FilterState): boolean {
  return (
    s.rating !== "all" ||
    s.flag !== "all" ||
    s.label !== "all" ||
    s.edited !== "all" ||
    s.camera !== "" ||
    s.text.trim() !== ""
  );
}

export function matches(f: FileEntry, s: FilterState): boolean {
  const rating = f.rating ?? 0;
  const flag = f.flag ?? 0;
  const label = f.label ?? "";
  if (s.rating === "none" ? rating !== 0 : s.rating !== "all" && rating < Number(s.rating)) return false;
  switch (s.flag) {
    case "pick":
      if (flag <= 0) return false;
      break;
    case "notreject":
      if (flag < 0) return false;
      break;
    case "reject":
      if (flag >= 0) return false;
      break;
    case "none":
      if (flag !== 0) return false;
      break;
  }
  if (s.label === "any" ? label === "" : s.label === "none" ? label !== "" : s.label !== "all" && label !== s.label) {
    return false;
  }
  if ((s.edited === "yes" && !f.hasEdit) || (s.edited === "no" && f.hasEdit)) return false;
  if (s.camera === NO_CAMERA ? f.camera !== null && f.camera !== "" : s.camera !== "" && f.camera !== s.camera) {
    return false;
  }
  const text = s.text.trim().toLowerCase();
  if (
    text &&
    !f.fileName.toLowerCase().includes(text) &&
    !f.folder.toLowerCase().includes(text) &&
    !(f.keywords ?? []).some((k) => k.toLowerCase().includes(text))
  ) {
    return false;
  }
  return true;
}

function load(): FilterState {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (typeof raw !== "object" || raw === null) return { ...DEFAULT_FILTER };
    const r = raw as Record<string, unknown>;
    const pick = (k: keyof FilterState): string => (typeof r[k] === "string" ? (r[k] as string) : DEFAULT_FILTER[k]);
    return {
      rating: pick("rating"),
      flag: pick("flag"),
      label: pick("label"),
      edited: pick("edited"),
      camera: pick("camera"),
      text: pick("text").slice(0, 200),
    };
  } catch {
    return { ...DEFAULT_FILTER };
  }
}

function select(label: string, options: [string, string][]): HTMLSelectElement {
  const s = document.createElement("select");
  s.setAttribute("aria-label", label);
  s.title = label;
  for (const [value, text] of options) {
    const o = document.createElement("option");
    o.value = value;
    o.textContent = text;
    s.append(o);
  }
  return s;
}

export class FilterBar {
  private state: FilterState = load();
  private readonly root: HTMLDivElement;
  private readonly rating: HTMLSelectElement;
  private readonly flag: HTMLSelectElement;
  private readonly label: HTMLSelectElement;
  private readonly edited: HTMLSelectElement;
  private readonly camera: HTMLSelectElement;
  private readonly text: HTMLInputElement;
  private readonly reset: HTMLButtonElement;
  private cameraKey = "";
  private textTimer = 0;

  constructor(
    after: HTMLElement,
    private readonly onChange: () => void,
  ) {
    this.root = document.createElement("div");
    this.root.className = "filter-bar";
    this.root.setAttribute("role", "search");
    this.root.setAttribute("aria-label", "Filtrer bilder");

    const title = document.createElement("span");
    title.className = "filter-title";
    title.textContent = "Filter";

    this.rating = select("Stjerner", [
      ["all", "Alle stjerner"],
      ["none", "Uten stjerner"],
      ["1", "★ og mer"],
      ["2", "★★ og mer"],
      ["3", "★★★ og mer"],
      ["4", "★★★★ og mer"],
      ["5", "★★★★★"],
    ]);
    this.flag = select("Flagg", [
      ["all", "Alle flagg"],
      ["pick", "Valgt"],
      ["notreject", "Ikke forkastet"],
      ["reject", "Forkastet"],
      ["none", "Uten flagg"],
    ]);
    this.label = select("Fargeetikett", [
      ["all", "Alle farger"],
      ["any", "Med farge"],
      ["none", "Uten farge"],
      ...LABELS.map((l): [string, string] => [l.id, l.name]),
    ]);
    this.edited = select("Redigert", [
      ["all", "Redigert og ikke"],
      ["yes", "Redigert"],
      ["no", "Ikke redigert"],
    ]);
    this.camera = select("Kamera", [["", "Alle kameraer"]]);

    this.text = document.createElement("input");
    this.text.type = "search";
    this.text.placeholder = "Søk i navn og nøkkelord";
    this.text.setAttribute("aria-label", "Søk i filnavn og mapper");
    this.text.maxLength = 200;

    this.reset = document.createElement("button");
    this.reset.type = "button";
    this.reset.className = "link";
    this.reset.textContent = "Nullstill";
    this.reset.addEventListener("click", () => {
      this.state = { ...DEFAULT_FILTER };
      this.syncControls();
      this.changed();
    });

    const bind = (el: HTMLSelectElement, key: Exclude<keyof FilterState, "text">): void => {
      el.addEventListener("change", () => {
        this.state[key] = el.value;
        this.changed();
      });
    };
    bind(this.rating, "rating");
    bind(this.flag, "flag");
    bind(this.label, "label");
    bind(this.edited, "edited");
    bind(this.camera, "camera");
    this.text.addEventListener("input", () => {
      window.clearTimeout(this.textTimer);
      this.textTimer = window.setTimeout(() => {
        this.state.text = this.text.value;
        this.changed();
      }, 150);
    });
    this.text.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && this.text.value) {
        ev.stopPropagation();
        this.text.value = "";
        this.state.text = "";
        this.changed();
      }
    });

    this.root.append(title, this.rating, this.flag, this.label, this.edited, this.camera, this.text, this.reset);
    after.after(this.root);
    this.syncControls();
  }

  isActive(): boolean {
    return isActive(this.state);
  }

  apply(files: FileEntry[]): FileEntry[] {
    if (!this.isActive()) return files;
    return files.filter((f) => matches(f, this.state));
  }

  /** Oppdaterer kameralisten fra bildene i gjeldende mappe. */
  setSource(files: FileEntry[]): void {
    const cameras = [...new Set(files.map((f) => f.camera).filter((c): c is string => !!c))].sort((a, b) =>
      a.localeCompare(b, "nb"),
    );
    const hasNone = files.some((f) => !f.camera);
    const key = `${cameras.join("\u0000")}|${hasNone}`;
    if (key === this.cameraKey) return;
    this.cameraKey = key;
    const opts: [string, string][] = [["", "Alle kameraer"], ...cameras.map((c): [string, string] => [c, c])];
    if (hasNone) opts.push([NO_CAMERA, "Ukjent kamera"]);
    if (this.state.camera && !opts.some(([v]) => v === this.state.camera)) {
      opts.push([this.state.camera, `${this.state.camera} (ingen her)`]);
    }
    this.camera.replaceChildren(
      ...opts.map(([value, text]) => {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = text;
        return o;
      }),
    );
    this.camera.value = this.state.camera;
  }

  private changed(): void {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(this.state));
    } catch {
      /* lagring av filter er bare en bekvemmelighet */
    }
    this.markActive();
    this.onChange();
  }

  private syncControls(): void {
    this.rating.value = this.state.rating;
    this.flag.value = this.state.flag;
    this.label.value = this.state.label;
    this.edited.value = this.state.edited;
    this.camera.value = this.state.camera;
    this.text.value = this.state.text;
    // Ugyldig lagret verdi → standard
    if (this.rating.value !== this.state.rating) this.state.rating = this.rating.value = "all";
    if (this.flag.value !== this.state.flag) this.state.flag = this.flag.value = "all";
    if (this.label.value !== this.state.label) this.state.label = this.label.value = "all";
    if (this.edited.value !== this.state.edited) this.state.edited = this.edited.value = "all";
    this.markActive();
  }

  private markActive(): void {
    const pairs: [HTMLElement, boolean][] = [
      [this.rating, this.state.rating !== "all"],
      [this.flag, this.state.flag !== "all"],
      [this.label, this.state.label !== "all"],
      [this.edited, this.state.edited !== "all"],
      [this.camera, this.state.camera !== ""],
      [this.text, this.state.text.trim() !== ""],
    ];
    for (const [el, on] of pairs) el.classList.toggle("active", on);
    this.reset.hidden = !this.isActive();
    this.root.classList.toggle("active", this.isActive());
  }
}
