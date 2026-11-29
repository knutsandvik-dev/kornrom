// Stjerner, flagg og fargeetiketter (trinn 11): tastatur, knapper i høyre panel og merking i rutenettet.
// Trinn 12: virker på alle valgte bilder samtidig (massemerking).
//
// Taster (i biblioteket og i redigeringsvisningen):
//   1–5 = stjerner (samme tall igjen = fjern), 0 = ingen stjerner (bare i biblioteket – i redigering er 0 «tilpass»)
//   P = valgt, X = forkastet, U = fjern flagg
//   6 = rød, 7 = gul, 8 = grønn, 9 = blå (samme tast igjen = fjern)
import "./marks.css";

import { api, type FileEntry } from "../api";

export interface LabelDef {
  id: string;
  name: string;
  key: string | null;
  color: string;
}

export const LABELS: readonly LabelDef[] = [
  { id: "red", name: "Rød", key: "6", color: "#d9534f" },
  { id: "yellow", name: "Gul", key: "7", color: "#e2c044" },
  { id: "green", name: "Grønn", key: "8", color: "#5cb85c" },
  { id: "blue", name: "Blå", key: "9", color: "#4f86d9" },
  { id: "purple", name: "Lilla", key: null, color: "#a265cf" },
];

export interface MarkPatch {
  rating?: number;
  flag?: number;
  label?: string;
}

type MarkValues = { rating: number; flag: number; label: string };

export function labelDef(id: string): LabelDef | undefined {
  return LABELS.find((l) => l.id === id);
}

export function describeMarks(f: MarkValues): string {
  const parts: string[] = [f.rating > 0 ? "★".repeat(f.rating) : "ingen stjerner"];
  if (f.flag > 0) parts.push("valgt");
  else if (f.flag < 0) parts.push("forkastet");
  const l = labelDef(f.label);
  if (l) parts.push(`${l.name.toLowerCase()} etikett`);
  return parts.join(" · ");
}

/** Tegner stjerner/flagg/etikett på en celle i rutenettet (kalles fra grid.ts ved hver fylling). */
export function renderCellMarks(cell: HTMLElement, file: FileEntry): void {
  let box = cell.querySelector<HTMLElement>(":scope > .cell-marks");
  if (!box) {
    box = document.createElement("div");
    box.className = "cell-marks";
    box.setAttribute("aria-hidden", "true");
    cell.append(box);
  }
  const rating = file.rating ?? 0;
  const flag = file.flag ?? 0;
  const label = file.label ?? "";
  const key = `${rating}|${flag}|${label}`;
  if (box.dataset.key !== key) {
    box.dataset.key = key;
    const parts: HTMLElement[] = [];
    if (rating > 0) {
      const s = document.createElement("span");
      s.className = "cell-stars";
      s.textContent = "★".repeat(rating);
      parts.push(s);
    }
    if (flag !== 0) {
      const s = document.createElement("span");
      s.className = flag > 0 ? "cell-flag pick" : "cell-flag reject";
      s.textContent = flag > 0 ? "⚑" : "✕";
      parts.push(s);
    }
    box.replaceChildren(...parts);
    box.hidden = parts.length === 0;
  }
  cell.classList.toggle("rejected", flag < 0);
  const def = labelDef(label);
  cell.classList.toggle("has-label", def !== undefined);
  if (def) cell.style.setProperty("--label", def.color);
  else cell.style.removeProperty("--label");
}

export function describePatch(p: MarkPatch): string {
  const parts: string[] = [];
  if (p.rating !== undefined) parts.push(p.rating > 0 ? "★".repeat(p.rating) : "stjerner fjernet");
  if (p.flag !== undefined) parts.push(p.flag > 0 ? "valgt" : p.flag < 0 ? "forkastet" : "flagg fjernet");
  if (p.label !== undefined) {
    const l = labelDef(p.label);
    parts.push(l ? `${l.name.toLowerCase()} etikett` : "etikett fjernet");
  }
  return parts.join(" · ");
}

export interface MarkingHost {
  /** Hovedbildet (valgt i biblioteket / åpent i redigering) – vises i panelet. */
  target(): FileEntry | null;
  /** Alle bildene tastene virker på (flervalg). Mangler = bare `target()`. */
  targets?(): FileEntry[];
  mode(): "library" | "develop";
  /** Alle FileEntry-objekter med denne id-en (listene kan ha egne kopier). */
  instances(id: number): FileEntry[];
  /** Merkingen er endret lokalt – oppdater rutenett/filter. */
  changed(file: FileEntry): void;
  status(text: string, isError?: boolean): void;
}

function button(text: string, title: string, className: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = text;
  b.title = title;
  b.setAttribute("aria-label", title);
  return b;
}

export class Marking {
  private readonly widget: HTMLDivElement;
  private readonly stars: HTMLButtonElement[] = [];
  private readonly pick: HTMLButtonElement;
  private readonly reject: HTMLButtonElement;
  private readonly labels: HTMLButtonElement[] = [];
  private shown: FileEntry | null = null;
  private seq = 0;
  private readonly latest = new Map<number, number>();

  constructor(
    after: HTMLElement,
    private readonly host: MarkingHost,
  ) {
    this.widget = document.createElement("div");
    this.widget.className = "mark-widget";
    this.widget.hidden = true;

    const starRow = document.createElement("div");
    starRow.className = "mark-stars";
    starRow.setAttribute("role", "group");
    starRow.setAttribute("aria-label", "Stjerner");
    for (let n = 1; n <= 5; n++) {
      const b = button("★", `${n} ${n === 1 ? "stjerne" : "stjerner"} (${n})`, "mark-star");
      b.addEventListener("click", () => this.clickPatch((f) => ({ rating: f.rating === n ? 0 : n })));
      this.stars.push(b);
      starRow.append(b);
    }

    const flagRow = document.createElement("div");
    flagRow.className = "mark-flags";
    this.pick = button("⚑ Valgt", "Valgt (P)", "mark-flag pick");
    this.reject = button("✕ Forkast", "Forkastet (X)", "mark-flag reject");
    this.pick.addEventListener("click", () => this.clickPatch((f) => ({ flag: f.flag === 1 ? 0 : 1 })));
    this.reject.addEventListener("click", () => this.clickPatch((f) => ({ flag: f.flag === -1 ? 0 : -1 })));
    flagRow.append(this.pick, this.reject);

    const labelRow = document.createElement("div");
    labelRow.className = "mark-labels";
    labelRow.setAttribute("role", "group");
    labelRow.setAttribute("aria-label", "Fargeetikett");
    for (const l of LABELS) {
      const b = button("", `${l.name}${l.key ? ` (${l.key})` : ""}`, "mark-label");
      b.style.setProperty("--label", l.color);
      b.addEventListener("click", () => this.clickPatch((f) => ({ label: f.label === l.id ? "" : l.id })));
      this.labels.push(b);
      labelRow.append(b);
    }

    this.widget.append(starRow, flagRow, labelRow);
    after.after(this.widget);
  }

  /** Viser merkingen for et bilde i høyre panel (`null` = skjul). */
  show(file: FileEntry | null): void {
    this.shown = file;
    this.widget.hidden = file === null;
    if (!file) return;
    this.stars.forEach((b, i) => {
      const on = i < file.rating;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(file.rating === i + 1));
    });
    this.pick.classList.toggle("on", file.flag > 0);
    this.pick.setAttribute("aria-pressed", String(file.flag > 0));
    this.reject.classList.toggle("on", file.flag < 0);
    this.reject.setAttribute("aria-pressed", String(file.flag < 0));
    this.labels.forEach((b, i) => {
      const on = LABELS[i]?.id === file.label;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    });
  }

  handleKey(ev: KeyboardEvent): void {
    if (ev.ctrlKey || ev.metaKey || ev.altKey || ev.repeat || ev.defaultPrevented) return;
    if (document.querySelector("dialog[open]")) return;
    const t = ev.target;
    if (t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
    if (t instanceof HTMLInputElement && !["range", "checkbox", "radio", "button"].includes(t.type)) return;
    if (t instanceof HTMLElement && t.isContentEditable) return;
    const files = this.currentTargets();
    if (files.length === 0) return;
    const patch = this.patchForKey(ev.key, files);
    if (!patch) return;
    ev.preventDefault();
    void this.apply(files, patch);
  }

  private currentTargets(): FileEntry[] {
    const many = this.host.targets?.() ?? [];
    if (many.length > 0) return many;
    const one = this.host.target();
    return one ? [one] : [];
  }

  /** Samme tast igjen fjerner – men bare hvis ALLE valgte allerede har verdien. */
  private patchForKey(key: string, files: FileEntry[]): MarkPatch | null {
    const all = (p: (f: FileEntry) => boolean): boolean => files.every(p);
    if (key.length === 1 && key >= "1" && key <= "5") {
      const n = Number(key);
      return { rating: all((f) => f.rating === n) ? 0 : n };
    }
    if (key === "0") return this.host.mode() === "library" ? { rating: 0 } : null;
    const label = LABELS.find((l) => l.key === key);
    if (label) return { label: all((f) => f.label === label.id) ? "" : label.id };
    switch (key.toLowerCase()) {
      case "p":
        return { flag: all((f) => f.flag === 1) ? 0 : 1 };
      case "x":
        return { flag: all((f) => f.flag === -1) ? 0 : -1 };
      case "u":
        return files.some((f) => f.flag !== 0) ? { flag: 0 } : null;
      default:
        return null;
    }
  }

  /** Knappene i panelet: virker på alle valgte hvis bildet som vises er blant dem. */
  private clickPatch(make: (f: FileEntry) => MarkPatch): void {
    const shown = this.shown;
    if (!shown) return;
    const targets = this.currentTargets();
    const files = targets.some((f) => f.id === shown.id) ? targets : [shown];
    void this.apply(files, make(shown));
  }

  /** Setter merking: oppdaterer med en gang (optimistisk), lagrer i bakgrunnen, ruller tilbake ved feil. */
  async apply(files: FileEntry[], patch: MarkPatch): Promise<void> {
    const primary = files[0];
    if (!primary) return;
    const seq = ++this.seq;
    const before = new Map<number, MarkValues>();
    for (const f of files) {
      before.set(f.id, { rating: f.rating, flag: f.flag, label: f.label });
      this.latest.set(f.id, seq);
    }
    const set = (id: number, v: MarkValues): void => {
      for (const f of new Set([...files.filter((x) => x.id === id), ...this.host.instances(id)])) {
        f.rating = v.rating;
        f.flag = v.flag;
        f.label = v.label;
      }
    };
    for (const [id, v] of before) set(id, { ...v, ...patch });
    this.afterChange(this.host.target() ?? primary);
    try {
      const res = await api.setFileMarks([...before.keys()], patch);
      for (const r of res.files) if (this.latest.get(r.id) === seq) set(r.id, r);
      this.afterChange(this.host.target() ?? primary);
      if (res.warnings.length > 0) this.host.status(res.warnings.join(" · "), true);
      else if (files.length === 1) this.host.status(`${primary.fileName}: ${describeMarks(primary)}`);
      else this.host.status(`${files.length.toLocaleString("nb-NO")} bilder: ${describePatch(patch)}`);
    } catch (err) {
      for (const [id, v] of before) if (this.latest.get(id) === seq) set(id, v);
      this.afterChange(this.host.target() ?? primary);
      this.host.status(`Kunne ikke lagre merkingen: ${err instanceof Error ? err.message : String(err)}`, true);
    }
  }

  private afterChange(file: FileEntry): void {
    this.host.changed(file);
    this.show(this.host.target() ?? this.shown);
  }
}
