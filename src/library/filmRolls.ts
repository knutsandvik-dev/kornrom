// UX-3.3: Filmruller i venstre panel – navn + frivillige metadata lagret i katalog.sqlite.
import "./filmRolls.css";

import { invoke } from "@tauri-apps/api/core";
import { ask, save as saveDialog } from "@tauri-apps/plugin-dialog";

import { thumbUrl, type FileEntry } from "../api";
import { intlLocale, t } from "../i18n";
import { openNegativeConverter, openNegativeConverterFromArw } from "../negative/negativeConverter";
import { inferColorModeFromRoll } from "../negative/negativeRollMode";
import { FILM_STOCK_CATALOG } from "../negative/filmStocks";
import { isRollCandidateFileName, setNegativeRoll } from "../negative/negativeRoll";
import { showContextMenu } from "./contextMenu";
import { bindSkimreFileDropTarget } from "./dndHelpers";

export interface FilmRollInfo {
  id: number;
  name: string;
  filmStock: string;
  iso: number | null;
  camera: string;
  lens: string;
  shotDate: string;
  devDate: string;
  devMethod: string;
  scanMethod: string;
  notes: string;
  count: number;
}

interface FilmRollInput {
  name: string;
  filmStock: string;
  iso: number | null;
  camera: string;
  lens: string;
  shotDate: string;
  devDate: string;
  devMethod: string;
  scanMethod: string;
  notes: string;
}

export interface FilmRollsHost {
  selected(): FileEntry[];
  onActivate(id: number | null): void;
  onContentChanged(): void;
  status(text: string, isError?: boolean): void;
}

const FILM_SUGGESTIONS = FILM_STOCK_CATALOG.map((s) => s.label);

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const fmt = (n: number): string => n.toLocaleString(intlLocale());

export function listFilmRollFiles(id: number, sort: string): Promise<FileEntry[]> {
  return invoke<FileEntry[]>("list_film_roll_files", { id, sort });
}

export class FilmRollsPanel {
  private list: FilmRollInfo[] = [];
  private _activeId: number | null = null;
  private readonly root: HTMLElement;
  private readonly rows: HTMLDivElement;
  private readonly heading: HTMLHeadingElement;
  private readonly searchInput: HTMLInputElement;
  private searchQuery = "";
  private banner: HTMLDivElement | null = null;
  private dialog: HTMLDialogElement | null = null;
  private editingId: number | null = null;

  constructor(
    after: Element,
    private readonly host: FilmRollsHost,
  ) {
    this.root = document.createElement("section");
    this.root.className = "film-rolls";
    const head = document.createElement("div");
    head.className = "collections-head film-rolls-head";
    this.heading = document.createElement("h2");
    this.heading.textContent = t("roll.heading");
    this.heading.className = "kr12-trigger";
    this.heading.tabIndex = 0;
    this.heading.setAttribute("role", "button");
    this.heading.setAttribute("aria-expanded", "true");
    const toggle = (): void => {
      const open = this.heading.getAttribute("aria-expanded") !== "true";
      this.heading.setAttribute("aria-expanded", String(open));
      this.root.classList.toggle("kr12-collapsed", !open);
    };
    this.heading.addEventListener("click", toggle);
    this.heading.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter" || ev.key === " ") {
        ev.preventDefault();
        toggle();
      }
    });
    const add = document.createElement("button");
    add.type = "button";
    add.className = "small";
    add.textContent = t("roll.newBtn");
    add.title = t("roll.newTip");
    add.addEventListener("click", () => {
      this.heading.setAttribute("aria-expanded", "true");
      this.root.classList.remove("kr12-collapsed");
      this.openDialog(null);
    });
    head.append(this.heading, add);
    head.classList.add("kr12-keep");

    this.searchInput = document.createElement("input");
    this.searchInput.type = "search";
    this.searchInput.className = "film-roll-search";
    this.searchInput.placeholder = t("roll.searchPlaceholder");
    this.searchInput.setAttribute("aria-label", t("roll.searchAria"));
    this.searchInput.addEventListener("input", () => {
      this.searchQuery = this.searchInput.value.trim().toLowerCase();
      this.render();
    });
    this.searchInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        this.searchInput.value = "";
        this.searchQuery = "";
        this.render();
        this.searchInput.blur();
      }
    });

    this.rows = document.createElement("div");
    this.rows.className = "collections-rows";
    this.rows.setAttribute("role", "listbox");
    this.rows.setAttribute("aria-label", t("roll.heading"));

    this.root.append(head, this.searchInput, this.rows);
    after.after(this.root);
    window.addEventListener("kornrom:film-rolls-changed", () => void this.refresh());
    void this.refresh();
  }

  get activeId(): number | null {
    return this._activeId;
  }

  get activeName(): string {
    return this.list.find((r) => r.id === this._activeId)?.name ?? "";
  }

  get activeRoll(): FilmRollInfo | null {
    return this.list.find((r) => r.id === this._activeId) ?? null;
  }

  mountBanner(before: Element): void {
    if (this.banner) return;
    this.banner = document.createElement("div");
    this.banner.className = "kr-roll-banner";
    this.banner.hidden = true;
    before.before(this.banner);
    this.renderBanner();
  }

  private renderBanner(): void {
    if (!this.banner) return;
    const roll = this.activeRoll;
    if (!roll) {
      this.banner.hidden = true;
      return;
    }
    const meta = [
      roll.filmStock,
      roll.iso ? `ISO ${roll.iso}` : "",
      roll.camera,
      roll.lens,
      roll.shotDate,
      roll.devDate ? t("roll.developed", { date: roll.devDate }) : "",
      roll.devMethod,
      roll.scanMethod,
    ].filter(Boolean);
    const left = document.createElement("div");
    left.className = "kr-roll-banner-text";
    const metaLine = document.createElement("span");
    metaLine.className = "kr-roll-banner-meta";
    metaLine.textContent = meta.length > 0 ? meta.join(" · ") : t("roll.noMeta");
    left.append(metaLine);
    if (roll.notes) {
      const notes = document.createElement("span");
      notes.className = "kr-roll-banner-notes";
      notes.textContent = roll.notes;
      left.append(notes);
    }
    const btns = document.createElement("div");
    btns.className = "kr-roll-banner-actions";
    const editBtn = document.createElement("button");
    editBtn.type = "button";
    editBtn.className = "small";
    editBtn.textContent = t("roll.editBtn");
    editBtn.addEventListener("click", () => this.openDialog(roll));
    const sheetBtn = document.createElement("button");
    sheetBtn.type = "button";
    sheetBtn.className = "small";
    sheetBtn.textContent = t("roll.sheetBtn");
    sheetBtn.addEventListener("click", () => this.openContactSheetDialog(roll));
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "small is-primary";
    openBtn.textContent = t("roll.openNegBtn");
    openBtn.addEventListener("click", () => void this.openInNegativeLab(roll));
    btns.append(editBtn, sheetBtn, openBtn);
    this.banner.replaceChildren(left, btns);
    this.banner.hidden = false;
  }

  deactivate(): void {
    if (this._activeId === null) return;
    this._activeId = null;
    this.render();
  }

  async refresh(): Promise<void> {
    try {
      this.list = await invoke<FilmRollInfo[]>("list_film_rolls");
      if (this._activeId !== null && !this.list.some((r) => r.id === this._activeId)) {
        this._activeId = null;
      }
      this.render();
    } catch (err) {
      this.host.status(t("roll.loadErr", { err: errorText(err) }), true);
    }
  }

  private render(): void {
    this.renderBanner();
    this.searchInput.hidden = this.list.length < 2 && this.searchQuery === "";
    if (this.list.length === 0) {
      const p = document.createElement("p");
      p.className = "collections-hint muted";
      p.textContent = t("roll.empty");
      this.rows.replaceChildren(p);
      return;
    }
    const q = this.searchQuery;
    const visible = q
      ? this.list.filter((r) =>
          [
            r.name,
            r.filmStock,
            r.iso ? `iso ${r.iso}` : "",
            r.camera,
            r.lens,
            r.shotDate,
            r.devDate,
            r.devMethod,
            r.scanMethod,
            r.notes,
          ]
            .join(" ")
            .toLowerCase()
            .includes(q),
        )
      : this.list;
    if (visible.length === 0) {
      const p = document.createElement("p");
      p.className = "collections-hint muted";
      p.textContent = t("roll.noMatch", { q: this.searchQuery });
      this.rows.replaceChildren(p);
      return;
    }
    this.rows.replaceChildren(
      ...visible.map((roll) => {
        const row = document.createElement("div");
        row.className = "collection-row film-roll-row";
        row.classList.toggle("active", roll.id === this._activeId);

        const pick = document.createElement("button");
        pick.type = "button";
        pick.className = "collection-pick film-roll-pick";
        pick.setAttribute("role", "option");
        pick.setAttribute("aria-selected", String(roll.id === this._activeId));
        const subParts = [roll.filmStock, roll.iso ? `ISO ${roll.iso}` : "", roll.camera].filter(Boolean);
        pick.title = [roll.name, ...subParts, roll.shotDate, roll.devMethod, roll.scanMethod, roll.notes]
          .filter(Boolean)
          .join("\n");

        const info = document.createElement("span");
        info.className = "film-roll-info";
        const name = document.createElement("span");
        name.className = "collection-name";
        name.textContent = roll.name;
        info.append(name);
        if (subParts.length > 0) {
          const sub = document.createElement("span");
          sub.className = "film-roll-sub";
          sub.textContent = subParts.join(" · ");
          info.append(sub);
        }

        const count = document.createElement("span");
        count.className = "muted film-roll-count";
        count.textContent = fmt(roll.count);
        pick.append(info, count);
        pick.addEventListener("click", () => {
          this._activeId = this._activeId === roll.id ? null : roll.id;
          this.render();
          this.host.onActivate(this._activeId);
        });

        const addBtn = document.createElement("button");
        addBtn.type = "button";
        addBtn.className = "collection-add";
        addBtn.textContent = "+";
        addBtn.title = t("roll.addSelectedTip", { name: roll.name });
        addBtn.setAttribute("aria-label", addBtn.title);
        addBtn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          void this.addSelected(roll);
        });

        row.addEventListener("contextmenu", (ev) => {
          ev.preventDefault();
          const hasSel = this.host.selected().length > 0;
          const items = [
            { label: t("roll.ctx.openNeg"), disabled: false, action: () => void this.openInNegativeLab(roll) },
            { label: t("roll.ctx.sheet"), disabled: roll.count === 0, action: () => this.openContactSheetDialog(roll) },
            { label: t("roll.ctx.addSel"), disabled: !hasSel, action: () => void this.addSelected(roll) },
            { label: t("roll.ctx.edit"), action: () => this.openDialog(roll) },
          ];
          if (this._activeId === roll.id && hasSel) {
            items.push({ label: t("roll.ctx.removeSel"), disabled: false, action: () => void this.removeSelected(roll) });
          }
          items.push({ label: t("roll.ctx.delete"), disabled: false, action: () => void this.deleteRoll(roll) });
          showContextMenu(ev.clientX, ev.clientY, items);
        });

        row.append(pick, addBtn);
        bindSkimreFileDropTarget(row, (ids) => void this.addFilesByIds(roll, ids));
        return row;
      }),
    );
  }

  private openContactSheetDialog(roll: FilmRollInfo): void {
    const d = document.createElement("dialog");
    d.className = "kr-roll-dialog";
    const h = document.createElement("h2");
    h.textContent = t("roll.sheet.title", { name: roll.name });
    const form = document.createElement("form");
    form.className = "kr-roll-form";

    const layoutLbl = document.createElement("label");
    layoutLbl.append(Object.assign(document.createElement("span"), { textContent: t("roll.sheet.layoutLabel") }));
    const layoutSel = document.createElement("select");
    layoutSel.append(
      new Option(t("roll.sheet.layout36"), "6x6"),
      new Option(t("roll.sheet.layout20"), "5x4"),
    );
    layoutSel.value = roll.count > 20 ? "6x6" : "5x4";
    layoutLbl.append(layoutSel);

    const themeLbl = document.createElement("label");
    themeLbl.append(Object.assign(document.createElement("span"), { textContent: t("roll.sheet.themeLabel") }));
    const themeSel = document.createElement("select");
    themeSel.append(
      new Option(t("roll.sheet.themePaper"), "paper"),
      new Option(t("roll.sheet.themeDark"), "darkroom"),
    );
    themeLbl.append(themeSel);

    const ratingLbl = document.createElement("label");
    ratingLbl.style.flexDirection = "row";
    ratingLbl.style.alignItems = "center";
    ratingLbl.style.gap = "8px";
    const ratingCheck = document.createElement("input");
    ratingCheck.type = "checkbox";
    ratingCheck.checked = true;
    ratingLbl.append(ratingCheck, document.createTextNode(t("roll.sheet.ratingCheck")));

    const hint = document.createElement("p");
    hint.className = "kr-roll-hint";
    hint.textContent = t("roll.sheet.hint");

    const err = document.createElement("p");
    err.className = "kr-roll-error";
    err.hidden = true;

    const actions = document.createElement("div");
    actions.className = "kr-roll-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = t("roll.sheet.cancel");
    cancel.addEventListener("click", () => d.close());
    const go = document.createElement("button");
    go.type = "submit";
    go.className = "is-primary";
    go.textContent = t("roll.sheet.save");
    actions.append(cancel, go);

    form.append(layoutLbl, themeLbl, ratingLbl, hint, err, actions);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.hidden = true;
      const safeName = roll.name
        .replace(/[^a-zA-Z0-9æøåÆØÅ _-]+/g, "-")
        .replace(/\s+/g, " ")
        .trim() || "filmrull";
      const dest = await saveDialog({
        title: t("roll.sheet.saveTitle"),
        defaultPath: `${safeName}-kontaktark.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!dest) return;
      go.disabled = true;
      go.textContent = t("roll.sheet.saving");
      d.setAttribute("aria-busy", "true");
      const sheetProg = document.createElement("progress");
      sheetProg.style.width = "100%";
      form.append(sheetProg);
      try {
        const res = await invoke<{ path: string; pages: number; frames: number; skipped: number }>(
          "export_film_roll_contact_sheet",
          {
            rollId: roll.id,
            outputPath: dest,
            layout: layoutSel.value,
            theme: themeSel.value,
            includeRatings: ratingCheck.checked,
          },
        );
        const skipNote = res.skipped > 0 ? t("roll.sheet.skipped", { n: res.skipped }) : "";
        this.host.status(t("roll.sheet.saved", { pages: res.pages, frames: res.frames, skip: skipNote, path: res.path }));
        d.close();
      } catch (e) {
        err.textContent = errorText(e);
        err.hidden = false;
      } finally {
        sheetProg.remove();
        d.removeAttribute("aria-busy");
        go.disabled = false;
        go.textContent = t("roll.sheet.save");
      }
    });

    d.addEventListener("close", () => d.remove(), { once: true });
    d.addEventListener("click", (ev) => { if (ev.target === d) d.close(); });
    d.append(h, form);
    document.body.append(d);
    d.showModal();
  }

  private async openInNegativeLab(roll: FilmRollInfo): Promise<void> {
    try {
      const files = await listFilmRollFiles(roll.id, "name");
      const metaParts = [roll.name, roll.filmStock, roll.iso ? `ISO ${roll.iso}` : ""].filter(Boolean);
      setNegativeRoll(
        files.map((f) => ({ id: f.id, fileName: f.fileName, thumb: thumbUrl(f) })),
        metaParts.join(" · "),
      );
      const initialMode = inferColorModeFromRoll(roll.devMethod, roll.filmStock) ?? undefined;
      const firstRaw = files.find((f) => /\.(arw|cr2|cr3|nef|nrw|raf|dng|orf|rw2|pef|srw)$/i.test(f.fileName))
        ?? files.find((f) => isRollCandidateFileName(f.fileName))
        ?? files[0];
      if (firstRaw) openNegativeConverterFromArw(firstRaw.id, firstRaw.fileName, { initialMode });
      else openNegativeConverter(undefined, { initialMode });
    } catch (err) {
      this.host.status(t("roll.openNegErr", { err: errorText(err) }), true);
    }
  }

  private async addSelected(roll: FilmRollInfo): Promise<void> {
    const sel = this.host.selected();
    if (sel.length === 0) {
      this.host.status(t("roll.selectFirst"));
      return;
    }
    await this.addFilesByIds(roll, sel.map((f) => f.id));
  }

  private async addFilesByIds(roll: FilmRollInfo, fileIds: readonly number[]): Promise<void> {
    const uniqueIds = [...new Set(fileIds.filter((id) => Number.isInteger(id) && id > 0))];
    if (uniqueIds.length === 0) return;
    try {
      const added = await invoke<number>("film_roll_add", { id: roll.id, fileIds: uniqueIds });
      await this.refresh();
      if (this._activeId === roll.id) this.host.onContentChanged();
      this.host.status(added > 0 ? t("roll.added", { n: fmt(added), name: roll.name }) : t("roll.alreadyIn", { name: roll.name }));
    } catch (err) {
      this.host.status(t("roll.addErr", { err: errorText(err) }), true);
    }
  }

  private async removeSelected(roll: FilmRollInfo): Promise<void> {
    const sel = this.host.selected();
    if (sel.length === 0) return;
    try {
      const removed = await invoke<number>("film_roll_remove", { id: roll.id, fileIds: sel.map((f) => f.id) });
      await this.refresh();
      if (this._activeId === roll.id) this.host.onContentChanged();
      this.host.status(t("roll.removed", { n: fmt(removed), name: roll.name }));
    } catch (err) {
      this.host.status(t("roll.removeErr", { err: errorText(err) }), true);
    }
  }

  private async deleteRoll(roll: FilmRollInfo): Promise<void> {
    const ok = await ask(
      t("roll.deleteMsg", { name: roll.name }),
      { title: t("roll.deleteTitle"), kind: "warning", okLabel: t("roll.deleteBtn"), cancelLabel: t("roll.sheet.cancel") },
    );
    if (!ok) return;
    try {
      await invoke("delete_film_roll", { id: roll.id });
      const wasActive = this._activeId === roll.id;
      if (wasActive) this._activeId = null;
      await this.refresh();
      if (wasActive) this.host.onActivate(null);
      this.host.status(t("roll.deleted", { name: roll.name }));
    } catch (err) {
      this.host.status(t("roll.deleteErr", { err: errorText(err) }), true);
    }
  }

  private openDialog(roll: FilmRollInfo | null): void {
    this.editingId = roll?.id ?? null;
    if (!this.dialog) this.dialog = this.buildDialog();
    const d = this.dialog;
    (d.querySelector("#kr-roll-title") as HTMLElement).textContent = roll ? t("roll.dialog.editTitle") : t("roll.dialog.newTitle");
    const set = (name: string, val: string): void => {
      const el = d.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`);
      if (el) el.value = val;
    };
    set("name", roll?.name ?? "");
    set("filmStock", roll?.filmStock ?? "");
    set("iso", roll?.iso ? String(roll.iso) : "");
    set("camera", roll?.camera ?? "");
    set("lens", roll?.lens ?? "");
    set("shotDate", roll?.shotDate ?? "");
    set("devDate", roll?.devDate ?? "");
    set("devMethod", roll?.devMethod ?? "");
    set("scanMethod", roll?.scanMethod ?? "");
    set("notes", roll?.notes ?? "");
    const hint = d.querySelector<HTMLElement>(".kr-roll-hint");
    if (hint) {
      const selCount = this.host.selected().length;
      hint.textContent = !roll && selCount > 0
        ? t("roll.dialog.hintAutoAdd", { n: fmt(selCount) })
        : t("roll.dialog.hintOptional");
    }
    const errEl = d.querySelector<HTMLElement>(".kr-roll-err");
    if (errEl) { errEl.textContent = ""; errEl.hidden = true; }
    if (!d.open) d.showModal();
    d.querySelector<HTMLInputElement>('[name="name"]')?.focus();
  }

  private buildDialog(): HTMLDialogElement {
    const d = document.createElement("dialog");
    d.className = "kr-roll-dialog";
    const title = document.createElement("h2");
    title.id = "kr-roll-title";
    title.textContent = t("roll.dialog.newTitle");

    const form = document.createElement("form");
    form.className = "kr-roll-form";

    const datalist = document.createElement("datalist");
    datalist.id = "kr-film-stock-suggestions";
    for (const stock of FILM_SUGGESTIONS) {
      const o = document.createElement("option");
      o.value = stock;
      datalist.append(o);
    }

    const field = (labelText: string, name: string, placeholder = "", type = "text", listId?: string): HTMLLabelElement => {
      const lbl = document.createElement("label");
      const span = document.createElement("span");
      span.textContent = labelText;
      const input = document.createElement("input");
      input.type = type;
      input.name = name;
      input.placeholder = placeholder;
      if (name === "name") {
        input.required = true;
        input.maxLength = 80;
      } else if (type === "number") {
        input.min = "1";
        input.max = "102400";
      } else {
        input.maxLength = 120;
      }
      if (listId) input.setAttribute("list", listId);
      lbl.append(span, input);
      return lbl;
    };

    const grid = document.createElement("div");
    grid.className = "kr-roll-grid";
    grid.append(
      field(t("roll.field.name"), "name", t("roll.field.namePh")),
      field(t("roll.field.stock"), "filmStock", t("roll.field.stockPh"), "text", datalist.id),
      field(t("roll.field.iso"), "iso", "400", "number"),
      field(t("roll.field.camera"), "camera", t("roll.field.cameraPh")),
      field(t("roll.field.lens"), "lens", t("roll.field.lensPh")),
      field(t("roll.field.shotDate"), "shotDate", "2026-08"),
      field(t("roll.field.devDate"), "devDate", "2026-09"),
      field(t("roll.field.devMethod"), "devMethod", t("roll.field.devMethodPh")),
      field(t("roll.field.scanMethod"), "scanMethod", t("roll.field.scanMethodPh")),
    );

    const notesLbl = document.createElement("label");
    notesLbl.className = "kr-roll-notes";
    const notesSpan = document.createElement("span");
    notesSpan.textContent = t("roll.field.notes");
    const notes = document.createElement("textarea");
    notes.name = "notes";
    notes.rows = 3;
    notes.maxLength = 2000;
    notes.placeholder = t("roll.field.notesPh");
    notesLbl.append(notesSpan, notes);

    const hint = document.createElement("p");
    hint.className = "kr-roll-hint";

    const err = document.createElement("p");
    err.className = "kr-roll-error";
    err.hidden = true;

    const actions = document.createElement("div");
    actions.className = "kr-roll-actions";
    const save = document.createElement("button");
    save.type = "submit";
    save.className = "is-primary";
    save.textContent = t("action.save");
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = t("action.cancel");
    cancel.addEventListener("click", () => d.close());
    actions.append(cancel, save);

    form.append(grid, notesLbl, hint, err, actions, datalist);
    form.addEventListener("submit", async (ev) => {
      ev.preventDefault();
      err.hidden = true;
      const fd = new FormData(form);
      const isoRaw = String(fd.get("iso") ?? "").trim();
      const isoNum = isoRaw ? Number(isoRaw) : NaN;
      const input: FilmRollInput = {
        name: String(fd.get("name") ?? "").trim(),
        filmStock: String(fd.get("filmStock") ?? "").trim(),
        iso: Number.isFinite(isoNum) && isoNum > 0 ? Math.round(isoNum) : null,
        camera: String(fd.get("camera") ?? "").trim(),
        lens: String(fd.get("lens") ?? "").trim(),
        shotDate: String(fd.get("shotDate") ?? "").trim(),
        devDate: String(fd.get("devDate") ?? "").trim(),
        devMethod: String(fd.get("devMethod") ?? "").trim(),
        scanMethod: String(fd.get("scanMethod") ?? "").trim(),
        notes: String(fd.get("notes") ?? "").trim(),
      };
      save.disabled = true;
      try {
        if (this.editingId === null) {
          const created = await invoke<FilmRollInfo>("create_film_roll", { input });
          const sel = this.host.selected();
          if (sel.length > 0) {
            await invoke<number>("film_roll_add", { id: created.id, fileIds: sel.map((f) => f.id) });
          }
          await this.refresh();
          this.host.status(t("roll.created", { name: created.name }));
        } else {
          const updated = await invoke<FilmRollInfo>("update_film_roll", { id: this.editingId, input });
          await this.refresh();
          if (this._activeId === updated.id) this.host.onContentChanged();
          this.host.status(t("roll.updated", { name: updated.name }));
        }
        d.close();
      } catch (e) {
        err.textContent = errorText(e);
        err.hidden = false;
      } finally {
        save.disabled = false;
      }
    });

    d.addEventListener("click", (ev) => {
      if (ev.target === d) d.close();
    });
    d.append(title, form);
    document.body.append(d);
    return d;
  }
}
