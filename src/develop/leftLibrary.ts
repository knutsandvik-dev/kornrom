// UI-12: venstre panel i Rediger – søk, favoritter, LUT-liste med hover og sammenleggbare seksjoner.
// Flytter og pynter eksisterende elementer. All redigeringslogikk går via handlerne (editor.ts).
import "./leftLibrary.css";
import { t } from "../i18n";
import type { LutInfo } from "./lut";

const OPEN_KEY = "kornrom.ui12.open.v1";
const FAV_KEY = "kornrom.ui12.fav.v1";

export interface LeftLibraryHandlers {
  onLutSelect(id: string): void;
  /** Midlertidig forhåndsvisning (`null` = avslutt, `""` = uten LUT). */
  onLutHover(id: string | null): void;
}

interface Favs {
  p: string[];
  l: string[];
}

function readObj(key: string): Record<string, unknown> {
  try {
    const x: unknown = JSON.parse(localStorage.getItem(key) ?? "{}");
    return x !== null && typeof x === "object" && !Array.isArray(x) ? (x as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}

function writeObj(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* valgfri innstilling */
  }
}

function strings(x: unknown): string[] {
  return Array.isArray(x) ? x.filter((v): v is string => typeof v === "string") : [];
}

/** Gjør `trigger` til en sammenleggbar overskrift. Tilstanden huskes. Returnerer en setter. */
function makeCollapsible(trigger: HTMLElement, id: string, apply: (open: boolean) => void): (open: boolean) => void {
  const set = (open: boolean, save: boolean): void => {
    trigger.setAttribute("aria-expanded", String(open));
    apply(open);
    if (save) {
      const state = readObj(OPEN_KEY);
      state[id] = open;
      writeObj(OPEN_KEY, state);
    }
  };
  trigger.classList.add("kr12-trigger");
  trigger.tabIndex = 0;
  trigger.setAttribute("role", "button");
  trigger.addEventListener("click", () => set(trigger.getAttribute("aria-expanded") !== "true", true));
  trigger.addEventListener("keydown", (ev) => {
    if (ev.key === "Enter" || ev.key === " ") {
      ev.preventDefault();
      ev.stopPropagation();
      set(trigger.getAttribute("aria-expanded") !== "true", true);
    }
  });
  const stored = readObj(OPEN_KEY)[id];
  set(typeof stored === "boolean" ? stored : true, false);
  return (open) => set(open, true);
}

function collapseSection(section: HTMLElement, id: string): void {
  const head = section.querySelector<HTMLElement>(":scope > h3");
  if (!head || head.classList.contains("kr12-trigger")) return;
  head.classList.add("kr12-keep");
  makeCollapsible(head, id, (open) => section.classList.toggle("kr12-collapsed", !open));
}

/** Mapper og Samlinger (venstre panel) blir sammenleggbare. Venter til samlingspanelet finnes. */
function initLibraryCollapse(attempt = 0): void {
  const coll = document.querySelector<HTMLElement>(".panel.left .collections");
  if (!coll && attempt < 120) {
    requestAnimationFrame(() => initLibraryCollapse(attempt + 1));
    return;
  }
  const tree = document.getElementById("tree");
  const head = document.querySelector<HTMLElement>(".panel.left .panel-head h2");
  if (tree && head && !head.classList.contains("kr12-trigger")) {
    makeCollapsible(head, "folders", (open) => tree.classList.toggle("kr12-hide", !open));
  }
  if (coll && !coll.classList.contains("kr12-ready")) {
    coll.classList.add("kr12-ready");
    const chead = coll.querySelector<HTMLElement>(":scope > .collections-head");
    const h2 = chead?.querySelector<HTMLElement>("h2");
    if (chead && h2) {
      chead.classList.add("kr12-keep");
      const setOpen = makeCollapsible(h2, "collections", (open) => coll.classList.toggle("kr12-collapsed", !open));
      // «+ Ny» skal alltid vise skjemaet, også når seksjonen er lukket.
      chead.querySelector("button")?.addEventListener("click", () => setOpen(true));
    }
  }
}

type LookCategory = "fav" | "color" | "cine" | "bw" | "custom";

function classifyPreset(id: string, isFav: boolean): LookCategory {
  if (isFav) return "fav";
  const lower = id.toLowerCase();
  if (lower.startsWith("cine-")) return "cine";
  if (lower.startsWith("sh-") || lower.startsWith("bw-")) return "bw";
  if (
    lower.startsWith("portrett-") ||
    lower.startsWith("hverdag-") ||
    lower.startsWith("kunstlys-") ||
    lower.startsWith("dias-")
  ) {
    return "color";
  }
  return "custom";
}

function classifyLut(id: string, name: string, isFav: boolean): LookCategory {
  if (isFav) return "fav";
  const key = `${id} ${name}`.toLowerCase();
  if (key.includes("cine") || key.includes("kino") || key.includes("teal")) return "cine";
  if (key.includes("s/h") || key.includes("noir") || key.includes("bw") || key.includes("mono") || key.includes("sorthvitt")) return "bw";
  if (id.startsWith("builtin:") || key.includes("portrett") || key.includes("hverdag") || key.includes("kunstlys") || key.includes("dias")) return "color";
  return "custom";
}

const CAT_ORDER: readonly LookCategory[] = ["fav", "color", "cine", "bw", "custom"];
const catLabel = (cat: LookCategory): string =>
  cat === "fav"
    ? t("leftLib.cat.fav")
    : cat === "color"
      ? t("leftLib.cat.color")
      : cat === "cine"
        ? t("leftLib.cat.cine")
        : cat === "bw"
          ? t("leftLib.cat.bw")
          : t("leftLib.cat.custom");

function makeCatHeading(cat: LookCategory): HTMLDivElement {
  const d = document.createElement("div");
  d.className = "kr12-cat-head";
  d.dataset.cat = cat;
  d.textContent = catLabel(cat);
  return d;
}

export class LeftLibrary {
  private favs: Favs;
  private query = "";
  private enabled = true;
  private presetList: HTMLElement | null = null;
  private lastLuts: readonly LutInfo[] = [];
  private lastSelected = "";
  private readonly lutList: HTMLDivElement;
  private readonly search: HTMLInputElement;

  constructor(private readonly h: LeftLibraryHandlers) {
    const f = readObj(FAV_KEY);
    this.favs = { p: strings(f.p), l: strings(f.l) };

    this.lutList = document.createElement("div");
    this.lutList.className = "kr12-lut-list";
    this.lutList.setAttribute("role", "list");
    this.lutList.addEventListener("mouseleave", () => this.h.onLutHover(null));

    this.search = document.createElement("input");
    this.search.type = "search";
    this.search.className = "kr12-search";
    this.search.placeholder = t("leftLib.searchPh");
    this.search.setAttribute("aria-label", t("leftLib.searchPh"));
    this.search.addEventListener("input", () => {
      this.query = this.search.value.trim().toLowerCase();
      this.applyFilter();
    });
    this.search.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation(); // ikke lukk redigeringsvisningen
        this.search.value = "";
        this.query = "";
        this.applyFilter();
        this.search.blur();
      }
    });

    requestAnimationFrame(() => initLibraryCollapse());
  }

  /** Flytter preset-seksjonen og LUT-raden til `host` og bygger søk og LUT-liste. */
  mount(host: HTMLElement, presetSection: HTMLElement | null, lutRow: HTMLElement | null): void {
    host.append(this.search);
    if (presetSection) {
      host.append(presetSection);
      collapseSection(presetSection, "presets");
    }
    const s = document.createElement("section");
    s.className = "develop-group kr12-luts";
    const h3 = document.createElement("h3");
    h3.textContent = "LUT-er";
    s.append(h3, this.lutList);
    if (lutRow) {
      const select = lutRow.querySelector("select");
      if (select) select.hidden = true; // beholdes skjult – eksisterende logikk bruker den fortsatt
      s.append(lutRow);
    }
    host.append(s);
    collapseSection(s, "luts");
    this.applyFilter();
  }

  /** Kalles etter at panel.ts har bygget preset-listen: legger til stjerner og sorterer. */
  decoratePresets(list: HTMLElement): void {
    this.presetList = list;
    let i = 0;
    for (const item of list.querySelectorAll<HTMLElement>(":scope > .preset-item")) {
      item.dataset.krOrder = String(i++);
      const id = item.dataset.id ?? "";
      if (!id || item.querySelector(".kr12-star")) continue;
      item.prepend(this.star(id, "p", () => this.orderPresets()));
    }
    this.orderPresets();
  }

  renderLuts(luts: readonly LutInfo[], selected: string): void {
    this.lastLuts = luts;
    this.lastSelected = selected;
    const entries = luts.map((l, i) => ({ id: l.id, name: l.name, order: i }));
    if (selected && !luts.some((l) => l.id === selected)) {
      entries.push({ id: selected, name: `${selected} (mangler)`, order: entries.length });
    }
    entries.sort((a, b) => this.favRank("l", a.id) - this.favRank("l", b.id) || a.order - b.order);
    const buckets = new Map<LookCategory, typeof entries>();
    for (const e of entries) {
      const cat = classifyLut(e.id, e.name, this.favs.l.includes(e.id));
      const arr = buckets.get(cat) ?? [];
      arr.push(e);
      buckets.set(cat, arr);
    }
    const nodes: HTMLElement[] = [this.lutItem("", t("leftLib.none"), selected === "", false)];
    for (const cat of CAT_ORDER) {
      const arr = buckets.get(cat);
      if (!arr?.length) continue;
      nodes.push(makeCatHeading(cat));
      for (const e of arr) nodes.push(this.lutItem(e.id, e.name, e.id === selected, true));
    }
    this.lutList.replaceChildren(...nodes);
    this.applyFilter();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.lutList.classList.toggle("disabled", !enabled);
    for (const b of this.lutList.querySelectorAll<HTMLButtonElement>(".kr12-lut-apply")) b.disabled = !enabled;
  }

  // ---------- Intern ----------

  private favRank(kind: keyof Favs, id: string): number {
    return this.favs[kind].includes(id) ? 0 : 1;
  }

  private orderPresets(): void {
    const list = this.presetList;
    if (!list) return;
    list.querySelectorAll(".kr12-cat-head").forEach((h) => h.remove());
    const items = Array.from(list.querySelectorAll<HTMLElement>(":scope > .preset-item"));
    const order = (el: HTMLElement): number => Number(el.dataset.krOrder ?? "0");
    items.sort((a, b) => this.favRank("p", a.dataset.id ?? "") - this.favRank("p", b.dataset.id ?? "") || order(a) - order(b));
    const buckets = new Map<LookCategory, HTMLElement[]>();
    for (const el of items) {
      const id = el.dataset.id ?? "";
      const cat = classifyPreset(id, this.favs.p.includes(id));
      el.dataset.krCat = cat;
      const arr = buckets.get(cat) ?? [];
      arr.push(el);
      buckets.set(cat, arr);
    }
    for (const cat of CAT_ORDER) {
      const arr = buckets.get(cat);
      if (!arr?.length) continue;
      list.append(makeCatHeading(cat), ...arr);
    }
    this.applyFilter();
  }

  private lutItem(id: string, name: string, active: boolean, starrable: boolean): HTMLDivElement {
    const item = document.createElement("div");
    item.className = "kr12-lut-item";
    item.setAttribute("role", "listitem");
    item.classList.toggle("active", active);
    item.dataset.name = name.toLowerCase();
    if (!starrable) item.dataset.always = "1";
    const apply = document.createElement("button");
    apply.type = "button";
    apply.className = "kr12-lut-apply";
    apply.textContent = name;
    apply.title = name;
    apply.disabled = !this.enabled;
    apply.setAttribute("aria-current", active ? "true" : "false");
    apply.addEventListener("click", () => this.h.onLutSelect(id));
    apply.addEventListener("mouseenter", () => this.h.onLutHover(id));
    apply.addEventListener("focus", () => this.h.onLutHover(id));
    apply.addEventListener("blur", () => this.h.onLutHover(null));
    if (starrable) item.append(this.star(id, "l", () => this.renderLuts(this.lastLuts, this.lastSelected)));
    item.append(apply);
    return item;
  }

  private star(id: string, kind: keyof Favs, after: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kr12-star";
    const paint = (): void => {
      const on = this.favs[kind].includes(id);
      b.textContent = on ? "★" : "☆";
      b.setAttribute("aria-pressed", String(on));
      b.title = on ? "Fjern fra favoritter" : "Legg til i favoritter";
      b.setAttribute("aria-label", b.title);
    };
    paint();
    b.addEventListener("click", (ev) => {
      ev.stopPropagation();
      const list = this.favs[kind];
      this.favs[kind] = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
      writeObj(FAV_KEY, this.favs);
      paint();
      after();
    });
    return b;
  }

  private applyFilter(): void {
    const q = this.query;
    const match = (t: string): boolean => q === "" || t.toLowerCase().includes(q);
    if (this.presetList) {
      for (const item of this.presetList.querySelectorAll<HTMLElement>(":scope > .preset-item")) {
        const name = item.querySelector(".preset-apply")?.textContent ?? "";
        item.classList.toggle("kr12-nomatch", !match(name));
      }
      for (const h of this.presetList.querySelectorAll<HTMLElement>(":scope > .kr12-cat-head")) {
        const cat = h.dataset.cat ?? "";
        const anyVis = Array.from(
          this.presetList.querySelectorAll<HTMLElement>(`:scope > .preset-item[data-kr-cat="${cat}"]`),
        ).some((el) => !el.classList.contains("kr12-nomatch"));
        h.classList.toggle("kr12-nomatch", !anyVis);
      }
    }
    for (const item of this.lutList.querySelectorAll<HTMLElement>(":scope > .kr12-lut-item")) {
      item.classList.toggle("kr12-nomatch", item.dataset.always !== "1" && !match(item.dataset.name ?? ""));
    }
    let lastHeading: HTMLElement | null = null;
    let hasVisibleInCat = false;
    for (const child of Array.from(this.lutList.children) as HTMLElement[]) {
      if (child.classList.contains("kr12-cat-head")) {
        if (lastHeading) lastHeading.classList.toggle("kr12-nomatch", !hasVisibleInCat);
        lastHeading = child;
        hasVisibleInCat = false;
      } else if (child.classList.contains("kr12-lut-item") && child.dataset.always !== "1" && !child.classList.contains("kr12-nomatch")) {
        hasVisibleInCat = true;
      }
    }
    if (lastHeading) lastHeading.classList.toggle("kr12-nomatch", !hasVisibleInCat);
  }
}
