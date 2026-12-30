// Virtualisert rutenett: bare synlige rader (+ litt buffer) finnes i DOM, og celler gjenbrukes.
// Tåler titusenvis av bilder uten å henge.
//
// Trinn 12: flervalg.
//   klikk = velg ett, Ctrl/Cmd+klikk = legg til / fjern, Shift+klikk = område,
//   Shift+piltast = utvid, Ctrl+A = alle, Esc = tilbake til ett bilde.
// «Hovedbildet» (sist klikket) vises i infopanelet og åpnes med Enter.
import "./grid.css";
import { t } from "../i18n";
import "./grid31c.css";
import "./grid31d.css"; // TRINN31D

import { thumbUrl, type FileEntry } from "../api";
import { SKIMRE_FILES_MIME } from "./dndHelpers";
import { renderCellMarks } from "./marks";
import { detectRawJpegPairs } from "./rawJpegPairs"; // UI6B-GRID-PAIRING

const TARGET_CELL = 180; // TRINN31C_GRID // ønsket cellebredde i px
const LABEL_HEIGHT = 22;
const OVERSCAN_ROWS = 3;

export interface GridCallbacks {
  /** Hovedbildet er endret (`null` = ingen). */
  onSelect(file: FileEntry | null): void;
  onOpen(file: FileEntry): void;
  /** Antall valgte bilder er endret. */
  onSelectionChange?(count: number): void;
}

interface CellParts {
  img: HTMLImageElement;
  name: HTMLDivElement;
  badge: HTMLSpanElement;
  pairLabel: HTMLSpanElement;
}

const entryKey = (f: FileEntry): number => (f.virtualCopyId ? -f.virtualCopyId : f.id);

export class VirtualGrid {
  private files: FileEntry[] = [];
  private originalFiles: FileEntry[] = [];
  private pairingAllowed = false;
  private readonly pairedRawIds = new Set<number>();

  /** Only enabled by main.ts for a single root with no active filters/collections. */
  setPairingAllowed(allowed: boolean): void {
    if (this.pairingAllowed === allowed) return;
    this.pairingAllowed = allowed;
    this.setFiles(this.originalFiles, false);
  }
  private cols = 1;
  private targetCell = this.readCellSize();
  private cellW = TARGET_CELL;
  private cellH = TARGET_CELL + LABEL_HEIGHT;
  private readonly active = new Map<number, HTMLDivElement>();
  private readonly free: HTMLDivElement[] = [];
  private readonly parts = new WeakMap<HTMLDivElement, CellParts>();
  private readonly spacer: HTMLDivElement;
  /** Hovedbildet. */
  private selectedId: number | null = null;
  /** Alle valgte bilder (inkluderer hovedbildet). */
  private readonly selection = new Set<number>();
  /** Utgangspunkt for Shift-utvidelse. */
  private anchorId: number | null = null;
  private lastCount = 0;
  private frame = 0;
  private readonly optionIdPrefix: string;

  constructor(
    private readonly viewport: HTMLElement,
    private readonly cb: GridCallbacks,
  ) {
    this.optionIdPrefix = viewport.id || "kr-grid";
    viewport.setAttribute("role", "listbox");
    viewport.setAttribute("aria-multiselectable", "true");
    this.spacer = document.createElement("div");
    this.spacer.className = "grid-spacer";
    this.spacer.setAttribute("aria-hidden", "true");
    viewport.append(this.spacer);
    this.installSizeControl();
    this.installHelp();

    viewport.addEventListener("scroll", () => this.schedule(), { passive: true });
    new ResizeObserver(() => this.layout()).observe(viewport);
    viewport.addEventListener("mousedown", (ev) => {
      // Shift+klikk skal ikke markere tekst.
      if (ev.shiftKey) ev.preventDefault();
    });
    viewport.addEventListener("click", (ev) => {
      if (ev.button !== 0) return;
      const index = this.indexFromEvent(ev);
      if (index === null) return;
      if ((ev.target as HTMLElement).closest(".cell-check")) {
        ev.stopPropagation();
        this.toggle(index);
        return;
      }
      if (ev.shiftKey) this.extendTo(index, ev.ctrlKey || ev.metaKey);
      else if (ev.ctrlKey || ev.metaKey) this.toggle(index);
      else this.select(index);
    });
    viewport.addEventListener("dblclick", (ev) => {
      const index = this.indexFromEvent(ev);
      const file = index === null ? undefined : this.files[index];
      if (file) this.cb.onOpen(file);
    });
  }

  /** Bytter innhold. `resetScroll` = gå til toppen (ny mappe/sortering). Valg som finnes, beholdes. */
  setFiles(files: FileEntry[], resetScroll: boolean): void {
    // UI6B-GRID-PAIRING: keep the full filtered originals; change presentation only.
    this.originalFiles = files;
    this.pairedRawIds.clear();
    if (this.pairingAllowed) {
      const result = detectRawJpegPairs(files);
      const hiddenJpeg = new Set(result.pairs.map((p) => p.jpeg.id));
      for (const pair of result.pairs) this.pairedRawIds.add(pair.raw.id);
      this.files = files.filter((f) => !hiddenJpeg.has(f.id));
    } else {
      this.files = files;
    }
    if (resetScroll) this.viewport.scrollTop = 0;
    if (this.selection.size > 0) {
      const present = new Set(this.files.map(entryKey));
      for (const id of [...this.selection]) if (!present.has(id)) this.selection.delete(id);
      if (this.anchorId !== null && !present.has(this.anchorId)) this.anchorId = null;
    }
    if (this.selectedId !== null && !this.selection.has(this.selectedId)) {
      const fallback = this.files.find((f) => this.selection.has(entryKey(f)));
      this.selectedId = fallback ? entryKey(fallback) : null;
      this.cb.onSelect(fallback ?? null);
    }
    this.notifyCount();
    this.layout();
    this.syncActiveDescendant();
  }

  /** Velger ett bilde ut fra ID (f.eks. gjenoppretting ved oppstart). Returnerer om det fantes. */
  selectById(id: number): boolean {
    const index = this.files.findIndex((f) => !f.virtualCopyId && f.id === id);
    if (index < 0) return false;
    this.select(index);
    return true;
  }

  get selectedFileId(): number | null {
    return this.selectedId;
  }

  /** Valgte bilder i visningsrekkefølge (ekte fil-IDer, uten duplikater). */
  selectedIds(): number[] {
    if (this.selection.size === 0) return [];
    return [...new Set(this.files.filter((f) => this.selection.has(entryKey(f))).map((f) => f.id))];
  }

  /** Valgte rader i rutenettet inkl. virtuelle kopier. */
  selectedEntries(): FileEntry[] {
    if (this.selection.size === 0) return [];
    return this.files.filter((f) => this.selection.has(entryKey(f)));
  }

  get selectionCount(): number {
    return this.selection.size;
  }

  entryAt(index: number): FileEntry | null {
    return this.files[index] ?? null;
  }

  ensureSelectedForContextMenu(index: number): FileEntry | null {
    const file = this.files[index];
    if (!file) return null;
    if (!this.selection.has(entryKey(file))) {
      this.select(index);
    }
    return file;
  }

  setSelectionIds(ids: readonly number[]): void {
    const idSet = new Set(ids);
    this.selection.clear();
    let first: FileEntry | null = null;
    for (const f of this.files) {
      if (f.virtualCopyId === undefined && idSet.has(f.id)) {
        this.selection.add(entryKey(f));
        if (!first) first = f;
      }
    }
    if (first && (this.selectedId === null || !this.selection.has(this.selectedId))) {
      this.setPrimary(first);
      this.anchorId = entryKey(first);
    }
    this.afterSelection();
  }

  selectAll(): void {
    if (this.files.length === 0) return;
    for (const f of this.files) this.selection.add(entryKey(f));
    if (this.selectedId === null) this.setPrimary(this.files[0] ?? null);
    this.anchorId ??= this.selectedId;
    this.afterSelection();
  }

  // ---------- Utvalg ----------

  private cellIdForKey(key: number): string {
    return key < 0 ? `${this.optionIdPrefix}-opt-vc-${-key}` : `${this.optionIdPrefix}-opt-${key}`;
  }

  private syncActiveDescendant(): void {
    if (this.selectedId === null) {
      this.viewport.removeAttribute("aria-activedescendant");
      return;
    }
    // O(visible cells): never scans the full file list on scroll/render.
    const targetId = this.cellIdForKey(this.selectedId);
    let found = false;
    for (const cell of this.active.values()) {
      if (cell.id === targetId) { found = true; break; }
    }
    if (found) {
      this.viewport.setAttribute("aria-activedescendant", targetId);
    } else {
      this.viewport.removeAttribute("aria-activedescendant");
    }
  }

  private setPrimary(file: FileEntry | null): void {
    const id = file ? entryKey(file) : null;
    if (id === this.selectedId) return;
    this.selectedId = id;
    this.syncActiveDescendant();
    this.cb.onSelect(file);
  }

  /** Velg bare dette bildet. */
  private select(index: number): void {
    const file = this.files[index];
    if (!file) return;
    const key = entryKey(file);
    this.selection.clear();
    this.selection.add(key);
    this.anchorId = key;
    this.setPrimary(file);
    this.ensureVisible(index);
    this.afterSelection();
  }

  private toggle(index: number): void {
    const file = this.files[index];
    if (!file) return;
    const key = entryKey(file);
    if (this.selection.has(key)) {
      this.selection.delete(key);
      if (this.selectedId === key) {
        const next = this.files.find((f) => this.selection.has(entryKey(f))) ?? null;
        this.setPrimary(next);
      }
    } else {
      this.selection.add(key);
      this.setPrimary(file);
    }
    this.anchorId = key;
    this.afterSelection();
  }

  /** Shift: velg fra ankeret til `index` (Ctrl+Shift beholder det som allerede er valgt). */
  private extendTo(index: number, keep: boolean): void {
    const file = this.files[index];
    if (!file) return;
    const anchorIndex = this.anchorId === null ? -1 : this.files.findIndex((f) => entryKey(f) === this.anchorId);
    if (anchorIndex < 0) {
      this.select(index);
      return;
    }
    if (!keep) this.selection.clear();
    const [a, b] = anchorIndex <= index ? [anchorIndex, index] : [index, anchorIndex];
    for (let i = a; i <= b; i++) {
      const f = this.files[i];
      if (f) this.selection.add(entryKey(f));
    }
    this.setPrimary(file);
    this.ensureVisible(index);
    this.afterSelection();
  }

  private collapse(): void {
    const index = this.selectedIndex();
    if (index >= 0) this.select(index);
  }

  private afterSelection(): void {
    this.render();
    this.notifyCount();
  }

  private notifyCount(): void {
    const n = this.selection.size;
    if (n === this.lastCount) return;
    this.lastCount = n;
    this.cb.onSelectionChange?.(n);
  }

  // ---------- Layout og tegning ----------

  private installHelp(): void {
    const bar = document.createElement('div');
    bar.className = 'kr31d-help';
    const caption = document.createElement('span');
    caption.textContent = '';
    const btn = document.createElement('button'); btn.type = 'button'; btn.textContent = 'Snarveier ?';
    const dialog = document.createElement('dialog');
    dialog.setAttribute('aria-label', 'Tastatursnarveier i biblioteket');
    const title = document.createElement('h3'); title.textContent = 'Tastatursnarveier';
    const list = document.createElement('ul');
    for (const text of [
      `${t('sc.lib.arrows')}: ${t('sc.lib.arrowsD')}`,
      `${t('sc.lib.shiftArrows')}: ${t('sc.lib.shiftArrowsD')}`,
      `${t('sc.lib.all')}: ${t('sc.lib.allD')}`,
      `${t('sc.lib.click')}: ${t('sc.lib.clickD')}`,
      t('grid.help.shift'),
      t('grid.help.enter'),
      t('grid.help.esc'),
    ]) {
      const li = document.createElement('li'); li.textContent = text; list.append(li);
    }
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Lukk';
    close.addEventListener('click', () => dialog.close());
    dialog.append(title, list, close);
    btn.addEventListener('click', () => dialog.showModal());
    bar.append(caption, btn, dialog);
    this.viewport.parentElement?.insertBefore(bar, this.viewport);
  }

  private readCellSize(): number {
    try {
      const n = Number(localStorage.getItem('kornrom.grid.cell.v1'));
      return Number.isFinite(n) && n >= 110 && n <= 320 ? n : TARGET_CELL;
    } catch { return TARGET_CELL; }
  }

  private installSizeControl(): void {
    const bar = document.createElement('div');
    bar.className = 'kr31c-sizebar';
    const label = document.createElement('label');
    label.textContent = 'Miniatyrer';
    const input = document.createElement('input');
    input.type = 'range'; input.min = '110'; input.max = '320'; input.step = '10';
    input.value = String(this.targetCell);
    input.setAttribute('aria-label', t('grid.thumbSizeAria'));
    const out = document.createElement('output');
    out.textContent = `${this.targetCell} px`;
    label.append(input);
    bar.append(label, out);
    this.viewport.parentElement?.append(bar);
    input.addEventListener('input', () => {
      const oldCols = this.cols;
      const oldRow = Math.floor(this.viewport.scrollTop / Math.max(1, this.cellH));
      this.targetCell = Number(input.value);
      out.textContent = `${this.targetCell} px`;
      this.layout();
      this.viewport.scrollTop = Math.max(0, Math.floor(oldRow * oldCols / this.cols) * this.cellH);
      this.schedule();
      try { localStorage.setItem('kornrom.grid.cell.v1', String(this.targetCell)); } catch { /* optional */ }
    });
  }

  private layout(): void {
    const width = this.viewport.clientWidth;
    if (width === 0) return; // skjult
    this.cols = Math.max(1, Math.floor(width / this.targetCell));
    this.cellW = Math.floor(width / this.cols);
    this.cellH = this.cellW + LABEL_HEIGHT;
    const rows = Math.ceil(this.files.length / this.cols);
    this.spacer.style.height = `${rows * this.cellH}px`;
    this.render();
  }

  private schedule(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.render();
    });
  }

  private render(): void {
    const top = this.viewport.scrollTop;
    const height = this.viewport.clientHeight;
    const firstRow = Math.max(0, Math.floor(top / this.cellH) - OVERSCAN_ROWS);
    const lastRow = Math.floor((top + height) / this.cellH) + OVERSCAN_ROWS;
    const start = firstRow * this.cols;
    const end = Math.min(this.files.length, (lastRow + 1) * this.cols);

    for (const [index, cell] of this.active) {
      if (index < start || index >= end) {
        this.release(cell);
        this.active.delete(index);
      }
    }
    for (let i = start; i < end; i++) {
      let cell = this.active.get(i);
      if (!cell) {
        cell = this.acquire();
        this.active.set(i, cell);
      }
      this.fill(cell, i);
    }
    this.syncActiveDescendant();
  }

  private acquire(): HTMLDivElement {
    const cell = this.free.pop() ?? this.createCell();
    cell.hidden = false;
    return cell;
  }

  private release(cell: HTMLDivElement): void {
    cell.hidden = true;
    cell.removeAttribute("id");
    cell.setAttribute("aria-selected", "false");
    this.free.push(cell);
  }

  private createCell(): HTMLDivElement {
    const cell = document.createElement("div");
    cell.className = "cell";
    cell.draggable = true;
    cell.setAttribute("role", "option");
    cell.addEventListener("dragstart", (ev) => {
      const index = cell.dataset.index ? Number(cell.dataset.index) : NaN;
      const file = Number.isInteger(index) ? this.files[index] : undefined;
      const fallbackId = Number(cell.dataset.fileId);
      const rawId = file ? file.id : fallbackId;
      if (!Number.isInteger(rawId) || rawId <= 0) return;
      const inSelection = file ? this.selection.has(entryKey(file)) : false;
      const selected = inSelection ? this.selectedIds() : [rawId];
      const ids = selected.length > 0 ? selected : [rawId];
      if (ev.dataTransfer) {
        ev.dataTransfer.effectAllowed = "copy";
        ev.dataTransfer.setData(SKIMRE_FILES_MIME, JSON.stringify(ids));
        ev.dataTransfer.setData("text/plain", ids.join(","));
      }
    });
    const thumb = document.createElement("div");
    thumb.className = "thumb";
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("load", () => {
      cell.classList.remove("loading", "failed");
      delete cell.dataset.failedLabel;
    });
    img.addEventListener("error", () => {
      cell.classList.remove("loading");
      cell.dataset.failedLabel = t("grid.thumbFailed");
      cell.classList.add("failed");
    });
    const name = document.createElement("div");
    name.className = "name";
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.title = "Har redigeringer";
    const check = document.createElement("button");
    check.type = "button";
    check.className = "cell-check";
    check.textContent = "✓";
    check.title = "Velg / fjern fra flervalg (eller Ctrl/Shift+klikk)";
    check.setAttribute("aria-label", "Velg bilde for flervalg");
    const pairLabel = document.createElement("span"); pairLabel.className = "kr-pair-label"; pairLabel.textContent = "RAW+JPG"; pairLabel.hidden = true; thumb.append(img, pairLabel, check);
    cell.append(thumb, name, badge);
    this.parts.set(cell, { img, name, badge, pairLabel });
    this.viewport.append(cell);
    return cell;
  }

  private fill(cell: HTMLDivElement, index: number): void {
    const file = this.files[index];
    const parts = this.parts.get(cell);
    if (!file || !parts) return;
    const x = (index % this.cols) * this.cellW;
    const y = Math.floor(index / this.cols) * this.cellH;
    cell.style.transform = `translate(${x}px, ${y}px)`;
    cell.style.width = `${this.cellW}px`;
    cell.style.height = `${this.cellH}px`;
    cell.draggable = true;
    cell.dataset.index = String(index);
    cell.dataset.fileId = String(file.id);
    const key = entryKey(file);
    const inSelection = this.selection.has(key);
    cell.id = this.cellIdForKey(key);
    cell.setAttribute("role", "option");
    cell.classList.toggle("selected", inSelection);
    cell.classList.toggle("primary", inSelection && this.selection.size > 1 && key === this.selectedId);
    cell.setAttribute("aria-selected", String(inSelection));
    const isVc = file.virtualCopyId !== undefined;
    cell.dataset.virtualCopy = isVc ? "true" : "false";

    const src = thumbUrl(file);
    if (cell.dataset.src !== src) {
      cell.dataset.src = src;
      cell.classList.remove("failed");
      cell.classList.add("loading");
      parts.img.src = src;
    }
    parts.name.textContent = isVc ? `VK · ${file.virtualCopyName ?? "Kopi"} · ${file.fileName}` : file.fileName;
    parts.badge.hidden = isVc || !file.hasEdit;
    // UI6B-GRID-PAIRING: badge is independent of edit status and survives cell reuse.
    cell.dataset.rawJpegPair = !isVc && this.pairedRawIds.has(file.id) ? "true" : "false";
    parts.pairLabel.hidden = isVc || !this.pairedRawIds.has(file.id);
    cell.dataset.filetype = isVc ? "VK" : (file.fileName.split('.').pop()?.toUpperCase() ?? '');
    cell.title = `${isVc ? `Virtuell kopi: ${file.virtualCopyName ?? "Kopi"} · ` : ""}${file.fileName} · ${file.rating ?? 0} stjerner${file.flag === 1 ? ' · Valgt' : file.flag === -1 ? ' · Forkastet' : ''}`;
    renderCellMarks(cell, file);
  }

  private indexFromEvent(ev: MouseEvent): number | null {
    const cell = (ev.target as HTMLElement).closest<HTMLElement>(".cell");
    if (!cell?.dataset.index) return null;
    return Number(cell.dataset.index);
  }

  private selectedIndex(): number {
    return this.selectedId === null ? -1 : this.files.findIndex((f) => entryKey(f) === this.selectedId);
  }

  private ensureVisible(index: number): void {
    const y = Math.floor(index / this.cols) * this.cellH;
    const vp = this.viewport;
    if (y < vp.scrollTop) vp.scrollTop = y;
    else if (y + this.cellH > vp.scrollTop + vp.clientHeight) vp.scrollTop = y + this.cellH - vp.clientHeight;
  }

  handleKey(ev: KeyboardEvent): void {
    if (this.files.length === 0 || ev.altKey) return;
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "a") {
      ev.preventDefault();
      this.selectAll();
      return;
    }
    if (ev.key === "Escape" && this.selection.size > 1) {
      ev.preventDefault();
      this.collapse();
      return;
    }
    const current = this.selectedIndex();
    const last = this.files.length - 1;
    let next: number | null = null;
    switch (ev.key) {
      case "ArrowRight": next = current + 1; break;
      case "ArrowLeft": next = current - 1; break;
      case "ArrowDown": next = current < 0 ? 0 : current + this.cols; break;
      case "ArrowUp": next = current - this.cols; break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      // UI5-SHORTCUTS: en synlig side om gangen.
      case "PageDown": next = current < 0 ? 0 : current + Math.max(1, Math.floor(this.viewport.clientHeight / this.cellH)) * this.cols; break;
      case "PageUp": next = current - Math.max(1, Math.floor(this.viewport.clientHeight / this.cellH)) * this.cols; break;
      case "Enter": {
        const file = this.files[current];
        if (file) this.cb.onOpen(file);
        ev.preventDefault();
        return;
      }
      default: return;
    }
    ev.preventDefault();
    const target = Math.min(last, Math.max(0, next));
    if (ev.shiftKey) this.extendTo(target, false);
    else this.select(target);
  }
}
