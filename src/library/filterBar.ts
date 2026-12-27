// Filterlinje over rutenettet (trinn 11, utvidet i trinn 25):
//   stjerner, flagg, farge, redigert, kamera + søkefelt med søkespråk (se query.ts),
//   «Hele biblioteket» (søk på tvers av alle mapper) og sortering (se sorting.ts).
// Filtrerer og sorterer listen som allerede er hentet. Valgene huskes (ikke «Hele biblioteket»).
import "./filterBar.css";

import type { FileEntry } from "../api";
import { t } from "../i18n";
import { LABELS } from "./marks";
import { getQueryHelp, compileQuery, type CompiledQuery } from "./query";
import { SORT_OPTIONS, isSortKey, sortFiles, type SortKey } from "./sorting";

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
  /** Søk (søkespråk, se query.ts). */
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
const SORT_KEY = "kornrom.sort.v1";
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

function matchesSelects(f: FileEntry, s: FilterState): boolean {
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
  return true;
}

/** Full test (nedtrekkslister + søk). Kompilerer søket – bruk FilterBar.apply for mange filer. */
export function matches(f: FileEntry, s: FilterState): boolean {
  return matchesSelects(f, s) && compileQuery(s.text).test(f);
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
      text: pick("text").slice(0, 300),
    };
  } catch {
    return { ...DEFAULT_FILTER };
  }
}

function loadSort(): SortKey {
  try {
    const v = localStorage.getItem(SORT_KEY);
    return isSortKey(v) ? v : "date-desc";
  } catch {
    return "date-desc";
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
  private sortKey: SortKey = loadSort();
  private compiled: CompiledQuery = compileQuery(this.state.text);
  private _scopeAll = false;
  private readonly root: HTMLDivElement;
  private readonly rating: HTMLSelectElement;
  private readonly flag: HTMLSelectElement;
  private readonly label: HTMLSelectElement;
  private readonly edited: HTMLSelectElement;
  private readonly camera: HTMLSelectElement;
  private readonly text: HTMLInputElement;
  private readonly help: HTMLDivElement;
  private readonly scope: HTMLInputElement;
  private readonly sort: HTMLSelectElement;
  private readonly reset: HTMLButtonElement;
  private cameraKey = "";
  private textTimer = 0;

  constructor(
    after: HTMLElement,
    private readonly onChange: () => void,
    /** «Hele biblioteket» slått av/på av brukeren – listen må hentes på nytt. */
    private readonly onScopeChange?: () => void,
  ) {
    // Den gamle sorteringslisten (dato/navn) erstattes av den nye.
    document.getElementById("opt-sort")?.closest("label")?.setAttribute("hidden", "");

    this.root = document.createElement("div");
    this.root.className = "filter-bar";
    this.root.setAttribute("role", "search");
    this.root.setAttribute("aria-label", t("filter.aria"));

    // ---------- Søk ----------
    const searchBox = document.createElement("div");
    searchBox.className = "filter-search";
    this.text = document.createElement("input");
    this.text.type = "search";
    this.text.placeholder = t("filter.searchPlaceholder");
    this.text.setAttribute("aria-label", t("filter.searchAria"));
    this.text.maxLength = 300;
    const helpBtn = document.createElement("button");
    helpBtn.type = "button";
    helpBtn.className = "filter-help-btn";
    helpBtn.textContent = "?";
    helpBtn.title = t("filter.helpTip");
    helpBtn.setAttribute("aria-label", t("filter.helpTip"));
    helpBtn.setAttribute("aria-expanded", "false");
    this.help = document.createElement("div");
    this.help.className = "filter-help";
    this.help.hidden = true;
    const table = document.createElement("table");
    for (const [ex, what] of getQueryHelp()) {
      const tr = document.createElement("tr");
      const a = document.createElement("td");
      const code = document.createElement("code");
      code.textContent = ex;
      a.append(code);
      const b = document.createElement("td");
      b.textContent = what;
      tr.append(a, b);
      tr.addEventListener("click", () => {
        this.text.value = `${this.text.value.trim()} ${ex.split("  ")[0]}`.trim();
        this.text.dispatchEvent(new Event("input"));
        this.text.focus();
      });
      table.append(tr);
    }
    const note = document.createElement("p");
    note.textContent = t("filter.helpNote");
    this.help.append(table, note);
    helpBtn.addEventListener("click", () => {
      this.help.hidden = !this.help.hidden;
      helpBtn.setAttribute("aria-expanded", String(!this.help.hidden));
    });
    searchBox.append(this.text, helpBtn, this.help);

    const scopeLabel = document.createElement("label");
    scopeLabel.className = "filter-scope";
    this.scope = document.createElement("input");
    this.scope.type = "checkbox";
    scopeLabel.title = t("filter.wholeLibraryTip");
    scopeLabel.append(this.scope, document.createTextNode(t("filter.wholeLibrary")));

    // ---------- Filtre ----------
    this.rating = select(t("filter.stars"), [
      ["all", t("filter.stars.all")],
      ["none", t("filter.stars.none")],
      ["1", t("filter.stars.ge", { stars: "★" })],
      ["2", t("filter.stars.ge", { stars: "★★" })],
      ["3", t("filter.stars.ge", { stars: "★★★" })],
      ["4", t("filter.stars.ge", { stars: "★★★★" })],
      ["5", "★★★★★"],
    ]);
    this.flag = select(t("filter.flag"), [
      ["all", t("filter.flag.all")],
      ["pick", t("filter.flag.pick")],
      ["notreject", t("filter.flag.notreject")],
      ["reject", t("filter.flag.reject")],
      ["none", t("filter.flag.none")],
    ]);
    this.label = select(t("filter.label"), [
      ["all", t("filter.label.all")],
      ["any", t("filter.label.any")],
      ["none", t("filter.label.none")],
      ...LABELS.map((l): [string, string] => [l.id, l.name]),
    ]);
    this.edited = select(t("filter.edited"), [
      ["all", t("filter.edited.all")],
      ["yes", t("filter.edited.yes")],
      ["no", t("filter.edited.no")],
    ]);
    this.camera = select(t("filter.camera"), [["", t("filter.camera.all")]]);

    // ---------- Sortering ----------
    this.sort = select(
      t("filter.sort"),
      SORT_OPTIONS.map((o): [string, string] => [o.key, o.label]),
    );
    this.sort.classList.add("filter-sort");

    this.reset = document.createElement("button");
    this.reset.type = "button";
    this.reset.className = "link";
    this.reset.textContent = t("filter.reset");
    this.reset.addEventListener("click", () => {
      this.state = { ...DEFAULT_FILTER };
      this.compiled = compileQuery("");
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
    this.sort.addEventListener("change", () => {
      if (!isSortKey(this.sort.value)) return;
      this.sortKey = this.sort.value;
      try {
        localStorage.setItem(SORT_KEY, this.sortKey);
      } catch {
        /* bare en bekvemmelighet */
      }
      this.onChange();
    });
    this.scope.addEventListener("change", () => this.setScopeAll(this.scope.checked, true));
    this.text.addEventListener("input", () => {
      window.clearTimeout(this.textTimer);
      this.textTimer = window.setTimeout(() => {
        this.state.text = this.text.value;
        this.compiled = compileQuery(this.state.text);
        this.changed();
      }, 180);
    });
    this.text.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        if (!this.help.hidden) {
          this.help.hidden = true;
          return;
        }
        if (this.text.value) {
          this.text.value = "";
          this.state.text = "";
          this.compiled = compileQuery("");
          this.changed();
        } else {
          this.text.blur();
        }
      } else if (ev.key === "Enter") {
        ev.preventDefault();
        window.clearTimeout(this.textTimer);
        this.state.text = this.text.value;
        this.compiled = compileQuery(this.state.text);
        this.changed();
        this.help.hidden = true;
        document.getElementById("grid")?.focus();
      }
    });

    const row1 = document.createElement("div");
    row1.className = "filter-row";
    row1.append(searchBox, scopeLabel, this.sort);
    const row2 = document.createElement("div");
    row2.className = "filter-row";
    const title = document.createElement("span");
    title.className = "filter-title";
    title.textContent = t("filter.button");
    row2.append(title, this.rating, this.flag, this.label, this.edited, this.camera, this.reset);
    // UI-25D: Avanserte filtre vises ved behov.
    const filterToggle = document.createElement("button");
    filterToggle.type = "button";
    filterToggle.className = "kr25-filter-toggle";
    filterToggle.textContent = t("filter.button");
    const hasActiveFacet = Boolean(
      this.state.rating !== "all" ||
      this.state.flag !== "all" ||
      this.state.label !== "all" ||
      this.state.edited !== "all" ||
      this.state.camera,
    );
    filterToggle.setAttribute("aria-expanded", String(hasActiveFacet));
    filterToggle.setAttribute("aria-controls", "kr25-filter-details");

    row2.id = "kr25-filter-details";
    row2.hidden = !hasActiveFacet;

    filterToggle.addEventListener("click", () => {
      row2.hidden = !row2.hidden;
      filterToggle.setAttribute("aria-expanded", String(!row2.hidden));
    });

    row1.insertBefore(filterToggle, scopeLabel);

    this.root.append(row1, row2);
    after.after(this.root);
    this.syncControls();

    const updateFilterIndicator = () => {
      const active =
        this.rating.value !== "all" ||
        this.flag.value !== "all" ||
        this.label.value !== "all" ||
        this.edited.value !== "all" ||
        this.camera.value !== "";

      filterToggle.classList.toggle("has-filters", active);
      filterToggle.textContent = active ? t("filter.buttonActive") : t("filter.button");
    };

    for (const control of [
      this.rating,
      this.flag,
      this.label,
      this.edited,
      this.camera
    ]) {
      control.addEventListener("change", updateFilterIndicator);
    }

    this.reset.addEventListener("click", updateFilterIndicator);
    updateFilterIndicator();
  }

  isActive(): boolean {
    return isActive(this.state);
  }

  /** Søk i hele biblioteket (på tvers av mapper og samlinger). */
  get scopeAll(): boolean {
    return this._scopeAll;
  }

  /** `notify` = brukeren endret det selv (listen hentes på nytt). */
  setScopeAll(on: boolean, notify = false): void {
    if (this._scopeAll === on) {
      this.scope.checked = on;
      return;
    }
    this._scopeAll = on;
    this.scope.checked = on;
    this.root.classList.toggle("scope-all", on);
    if (notify) this.onScopeChange?.();
  }

  focusSearch(): void {
    this.text.focus();
    this.text.select();
  }

  get queryText(): string {
    return this.text.value;
  }

  setQuery(q: string): void {
    this.text.value = q;
    this.state.text = q;
    this.compiled = compileQuery(q);
    this.changed();
  }

  /** Filtrerer (hvis filter/søk er aktivt) og sorterer. Returnerer alltid en ny liste. */
  apply(files: FileEntry[]): FileEntry[] {
    const s = this.state;
    const q = this.compiled;
    const filtered = this.isActive() ? files.filter((f) => matchesSelects(f, s) && q.test(f)) : files;
    return sortFiles(filtered, this.sortKey);
  }

  /** Oppdaterer kameralisten fra bildene som vises. */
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
    this.sort.value = this.sortKey;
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
    const warn = this.compiled.warnings;
    this.text.classList.toggle("warn", warn.length > 0);
    this.text.title = warn.length > 0 ? `Forstod ikke: ${warn.join(", ")} (ignoreres) – se «?»` : "";
    this.reset.hidden = !this.isActive();
    this.root.classList.toggle("active", this.isActive());
  }
}
