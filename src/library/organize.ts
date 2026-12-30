// Nøkkelord og samlinger (trinn 24).
//
// KeywordEditor (høyre panel): viser nøkkelordene for valgte bilder. Skriv og trykk Enter (komma
// skiller flere), × fjerner. Virker på alle valgte bilder. Forslag fra ord du har brukt før.
// CollectionsPanel (venstre panel): egne samlinger på tvers av mapper. Klikk = vis,
// «+» på raden = legg valgte bilder i samlingen, høyreklikk = flere valg.
import "./organize.css";

import { darkConfirm } from "../ui/darkDialogs";

import { api, type CollectionInfo, type FileEntry } from "../api";
import { getLocale, intlLocale, t } from "../i18n";
import { showContextMenu } from "./contextMenu";
import { bindSkimreFileDropTarget } from "./dndHelpers";
import { filmKeywordSuggestions } from "../negative/filmStocks";

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const fmt = (n: number): string => n.toLocaleString(intlLocale());

/** Deler inntastet tekst på komma/semikolon. */
export function parseKeywordInput(text: string): string[] {
  const out: string[] = [];
  for (const part of text.split(/[,;]/)) {
    const k = part.replace(/\s+/g, " ").trim().slice(0, 60);
    if (k && !out.some((x) => x.toLowerCase() === k.toLowerCase())) out.push(k);
  }
  return out;
}

/** Ord og hvor mange av bildene som har dem (sortert). */
export function keywordUnion(files: readonly FileEntry[]): { keyword: string; count: number }[] {
  const map = new Map<string, { keyword: string; count: number }>();
  for (const f of files) {
    for (const k of f.keywords ?? []) {
      const key = k.toLowerCase();
      const e = map.get(key);
      if (e) e.count++;
      else map.set(key, { keyword: k, count: 1 });
    }
  }
  return [...map.values()].sort((a, b) => a.keyword.localeCompare(b.keyword, getLocale()));
}

// =====================================================================
// Nøkkelord
// =====================================================================

export interface KeywordHost {
  /** Bildene ordene gjelder (valgte i biblioteket / bildet som er åpent). */
  targets(): FileEntry[];
  instances(id: number): FileEntry[];
  changed(): void;
  status(text: string, isError?: boolean): void;
}

let listCounter = 0;

export class KeywordEditor {
  private readonly box: HTMLDivElement;
  private readonly chips: HTMLDivElement;
  private readonly input: HTMLInputElement;
  private readonly datalist: HTMLDataListElement;
  private readonly title: HTMLDivElement;
  private suggestionsLoaded = false;

  constructor(
    after: Element,
    private readonly host: KeywordHost,
  ) {
    this.box = document.createElement("div");
    this.box.className = "keyword-box";
    this.box.hidden = true;
    this.title = document.createElement("div");
    this.title.className = "keyword-title";
    this.chips = document.createElement("div");
    this.chips.className = "keyword-chips";
    this.datalist = document.createElement("datalist");
    this.datalist.id = `kornrom-keywords-${++listCounter}`;
    this.input = document.createElement("input");
    this.input.type = "text";
    this.input.className = "keyword-input";
    this.input.placeholder = t("kw.placeholder");
    this.input.setAttribute("aria-label", t("kw.aria"));
    this.input.setAttribute("list", this.datalist.id);
    this.input.maxLength = 300;
    this.input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        const words = parseKeywordInput(this.input.value);
        if (words.length > 0) void this.apply(words, []);
        this.input.value = "";
      } else if (ev.key === "Escape") {
        ev.stopPropagation();
        this.input.value = "";
        this.input.blur();
      }
    });
    this.input.addEventListener("focus", () => void this.loadSuggestions());
    this.box.append(this.title, this.chips, this.input, this.datalist);
    after.after(this.box);
  }

  /** Oppdater visningen (nytt valg eller endrede ord). */
  show(): void {
    const files = this.host.targets();
    this.box.hidden = files.length === 0;
    if (files.length === 0) return;
    this.title.textContent = files.length === 1 ? t("kw.titleOne") : t("kw.titleMany", { n: fmt(files.length) });
    const words = keywordUnion(files);
    if (words.length === 0) {
      const empty = document.createElement("span");
      empty.className = "keyword-empty";
      empty.textContent = t("kw.empty");
      this.chips.replaceChildren(empty);
      return;
    }
    this.chips.replaceChildren(
      ...words.map(({ keyword, count }) => {
        const chip = document.createElement("span");
        chip.className = "keyword-chip";
        chip.classList.toggle("partial", count < files.length);
        chip.title = count < files.length ? t("kw.partialTip", { count, total: files.length }) : keyword;
        const text = document.createElement("span");
        text.textContent = count < files.length ? `${keyword} (${count})` : keyword;
        const del = document.createElement("button");
        del.type = "button";
        del.textContent = "×";
        del.title = t("kw.removeTip", { kw: keyword });
        del.setAttribute("aria-label", t("kw.removeAria", { kw: keyword }));
        del.addEventListener("click", () => void this.apply([], [keyword]));
        chip.append(text, del);
        return chip;
      }),
    );
  }

  private async loadSuggestions(force = false): Promise<void> {
    if (this.suggestionsLoaded && !force) return;
    try {
      const all = await api.getAllKeywords();
      const seen = new Set(all.map((k) => k.keyword.toLowerCase()));
      const opts = all.map((k) => {
        const o = document.createElement("option");
        o.value = k.keyword;
        o.label = `${k.keyword} (${k.count})`;
        return o;
      });
      for (const stock of filmKeywordSuggestions()) {
        if (seen.has(stock.toLowerCase())) continue;
        const o = document.createElement("option");
        o.value = stock;
        o.label = `${stock} · film`;
        opts.push(o);
      }
      this.datalist.replaceChildren(...opts);
      this.suggestionsLoaded = true;
    } catch {
      /* forslag er bare en bonus */
    }
  }

  private async apply(add: string[], remove: string[]): Promise<void> {
    const files = this.host.targets();
    if (files.length === 0) return;
    try {
      const res = await api.setFileKeywords(
        files.map((f) => f.id),
        add,
        remove,
      );
      for (const r of res) {
        for (const f of new Set([...files.filter((x) => x.id === r.id), ...this.host.instances(r.id)])) {
          f.keywords = r.keywords;
        }
      }
      this.show();
      this.host.changed();
      void this.loadSuggestions(true);
      const who = files.length === 1 ? (files[0]?.fileName ?? "") : t("kw.manyWho", { n: fmt(files.length) });
      if (add.length > 0) this.host.status(t("kw.added", { who, list: add.map((k) => `«${k}»`).join(", ") }));
      else this.host.status(t("kw.removed", { who, list: remove.map((k) => `«${k}»`).join(", ") }));
    } catch (err) {
      this.host.status(t("kw.saveErr", { err: errorText(err) }), true);
    }
  }
}

// =====================================================================
// Samlinger
// =====================================================================

export interface CollectionsHost {
  /** Valgte bilder i rutenettet. */
  selected(): FileEntry[];
  /** Samling valgt (id) eller avvalgt (null) – last bildene på nytt. */
  onActivate(id: number | null): void;
  /** Innholdet i aktiv samling er endret. */
  onContentChanged(): void;
  status(text: string, isError?: boolean): void;
}

export class CollectionsPanel {
  private list: CollectionInfo[] = [];
  private _activeId: number | null = null;
  private readonly root: HTMLElement;
  private readonly rows: HTMLDivElement;
  private readonly form: HTMLFormElement;
  private readonly nameInput: HTMLInputElement;
  /** `null` = ny samling, ellers id som får nytt navn. */
  private editing: number | null = null;

  constructor(
    after: Element,
    private readonly host: CollectionsHost,
  ) {
    this.root = document.createElement("section");
    this.root.className = "collections";
    const head = document.createElement("div");
    head.className = "collections-head";
    const h = document.createElement("h2");
    h.textContent = t("col.heading");
    const add = document.createElement("button");
    add.type = "button";
    add.className = "small";
    add.textContent = t("col.newBtn");
    add.title = t("col.newTip");
    add.addEventListener("click", () => this.startEdit(null, ""));
    head.append(h, add);

    this.form = document.createElement("form");
    this.form.className = "collections-form";
    this.form.hidden = true;
    this.nameInput = document.createElement("input");
    this.nameInput.type = "text";
    this.nameInput.maxLength = 80;
    this.nameInput.setAttribute("aria-label", t("col.nameAria"));
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.className = "small";
    ok.textContent = t("col.ok");
    this.form.append(this.nameInput, ok);
    this.form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void this.submit();
    });
    this.nameInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        this.form.hidden = true;
      }
    });

    this.rows = document.createElement("div");
    this.rows.className = "collections-rows";
    this.rows.setAttribute("role", "listbox");
    this.rows.setAttribute("aria-label", t("col.heading"));

    this.root.append(head, this.form, this.rows);
    after.after(this.root);
    void this.refresh();
  }

  get activeId(): number | null {
    return this._activeId;
  }

  get activeName(): string {
    return this.list.find((c) => c.id === this._activeId)?.name ?? "";
  }

  /** Mappe valgt i treet – gå ut av samlingsvisning. */
  deactivate(): void {
    if (this._activeId === null) return;
    this._activeId = null;
    this.render();
  }

  async refresh(): Promise<void> {
    try {
      this.list = await api.listCollections();
      if (this._activeId !== null && !this.list.some((c) => c.id === this._activeId)) {
        this._activeId = null;
        this.host.onActivate(null);
      }
      this.render();
    } catch (err) {
      this.host.status(t("col.loadErr", { err: errorText(err) }), true);
    }
  }

  private render(): void {
    if (this.list.length === 0) {
      const hint = document.createElement("p");
      hint.className = "muted collections-hint";
      hint.textContent = t("col.empty");
      this.rows.replaceChildren(hint);
      return;
    }
    this.rows.replaceChildren(
      ...this.list.map((c) => {
        const row = document.createElement("div");
        row.className = "collection-row";
        row.classList.toggle("active", c.id === this._activeId);
        row.setAttribute("role", "option");
        row.setAttribute("aria-selected", String(c.id === this._activeId));
        const pick = document.createElement("button");
        pick.type = "button";
        pick.className = "collection-pick";
        const name = document.createElement("span");
        name.className = "collection-name";
        name.textContent = c.name;
        const count = document.createElement("span");
        count.className = "tree-count";
        count.textContent = fmt(c.count);
        pick.append(name, count);
        pick.addEventListener("click", () => this.activate(c.id));
        const addSel = document.createElement("button");
        addSel.type = "button";
        addSel.className = "collection-add";
        addSel.textContent = "+";
        addSel.title = t("col.addTip", { name: c.name });
        addSel.setAttribute("aria-label", addSel.title);
        addSel.addEventListener("click", () => void this.addSelected(c));
        row.append(pick, addSel);
        bindSkimreFileDropTarget(row, (ids) => void this.addFilesByIds(c, ids));
        row.addEventListener("contextmenu", (ev) => {
          ev.preventDefault();
          this.menu(c, ev.clientX, ev.clientY);
        });
        return row;
      }),
    );
  }

  private activate(id: number): void {
    this._activeId = id;
    this.render();
    this.host.onActivate(id);
  }

  private menu(c: CollectionInfo, x: number, y: number): void {
    const n = this.host.selected().length;
    showContextMenu(x, y, [
      { label: t("col.ctx.show", { name: c.name }), action: () => this.activate(c.id) },
      { label: n > 0 ? t("col.ctx.addSelMany", { n: fmt(n) }) : t("col.ctx.addSel"), disabled: n === 0, action: () => void this.addSelected(c) },
      {
        label: t("col.ctx.removeSel"),
        disabled: n === 0 || this._activeId !== c.id,
        action: () => void this.removeSelected(c),
      },
      "separator",
      { label: t("col.ctx.rename"), action: () => this.startEdit(c.id, c.name) },
      { label: t("col.ctx.delete"), danger: true, action: () => void this.remove(c) },
    ]);
  }

  private startEdit(id: number | null, value: string): void {
    this.editing = id;
    this.form.hidden = false;
    this.nameInput.value = value;
    this.nameInput.placeholder = id === null ? t("col.phNew") : t("col.phRename");
    this.nameInput.focus();
    this.nameInput.select();
  }

  private async submit(): Promise<void> {
    const name = this.nameInput.value.trim();
    if (!name) return;
    try {
      if (this.editing === null) {
        const c = await api.createCollection(name);
        const sel = this.host.selected();
        if (sel.length > 0) await api.collectionAdd(c.id, sel.map((f) => f.id));
        this.host.status(sel.length > 0 ? t("col.createdWith", { name: c.name, n: fmt(sel.length) }) : t("col.created", { name: c.name }));
      } else {
        await api.renameCollection(this.editing, name);
        this.host.status(t("col.renamed", { name }));
      }
      this.form.hidden = true;
      await this.refresh();
    } catch (err) {
      this.host.status(errorText(err), true);
      this.nameInput.focus();
    }
  }

  private async addSelected(c: CollectionInfo): Promise<void> {
    const sel = this.host.selected();
    if (sel.length === 0) {
      this.host.status(t("col.selectFirst"), true);
      return;
    }
    await this.addFilesByIds(c, sel.map((f) => f.id));
  }

  private async addFilesByIds(c: CollectionInfo, fileIds: readonly number[]): Promise<void> {
    const uniqueIds = [...new Set(fileIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (uniqueIds.length === 0) return;
    try {
      const added = await api.collectionAdd(c.id, uniqueIds);
      const already = uniqueIds.length - added;
      const alreadyText = already > 0 ? t("col.alreadySuffix", { n: fmt(already) }) : "";
      this.host.status(added === 1
        ? t("col.addedOne", { name: c.name, already: alreadyText })
        : t("col.addedMany", { n: fmt(added), name: c.name, already: alreadyText }));
      await this.refresh();
      if (this._activeId === c.id) this.host.onContentChanged();
    } catch (err) {
      this.host.status(t("col.addErr", { err: errorText(err) }), true);
    }
  }

  private async removeSelected(c: CollectionInfo): Promise<void> {
    const sel = this.host.selected();
    if (sel.length === 0) return;
    try {
      const n = await api.collectionRemove(c.id, sel.map((f) => f.id));
      this.host.status(n === 1
        ? t("col.removedOne", { name: c.name })
        : t("col.removedMany", { n: fmt(n), name: c.name }));
      await this.refresh();
      this.host.onContentChanged();
    } catch (err) {
      this.host.status(t("col.removeErr", { err: errorText(err) }), true);
    }
  }

  private async remove(c: CollectionInfo): Promise<void> {
    const ok = await darkConfirm(
      t("col.deleteTitle"),
      t("col.deleteMsg", { name: c.name }),
      {
        danger: true,
        confirmLabel: t("vc.deleteOk"),
        cancelLabel: t("action.cancel"),
      },
    );
    if (!ok) return;
    try {
      await api.deleteCollection(c.id);
      this.host.status(t("col.deleted", { name: c.name }));
      await this.refresh();
    } catch (err) {
      this.host.status(t("col.deleteErr", { err: errorText(err) }), true);
    }
  }
}
