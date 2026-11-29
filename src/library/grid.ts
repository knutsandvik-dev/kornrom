// Virtualisert rutenett: bare synlige rader (+ litt buffer) finnes i DOM, og celler gjenbrukes.
// Tåler titusenvis av bilder uten å henge.
import { thumbUrl, type FileEntry } from "../api";
import { renderCellMarks } from "./marks";

const TARGET_CELL = 180; // ønsket cellebredde i px
const LABEL_HEIGHT = 22;
const OVERSCAN_ROWS = 3;

export interface GridCallbacks {
  onSelect(file: FileEntry | null): void;
  onOpen(file: FileEntry): void;
}

interface CellParts {
  img: HTMLImageElement;
  name: HTMLDivElement;
  badge: HTMLSpanElement;
}

export class VirtualGrid {
  private files: FileEntry[] = [];
  private cols = 1;
  private cellW = TARGET_CELL;
  private cellH = TARGET_CELL + LABEL_HEIGHT;
  private readonly active = new Map<number, HTMLDivElement>();
  private readonly free: HTMLDivElement[] = [];
  private readonly parts = new WeakMap<HTMLDivElement, CellParts>();
  private readonly spacer: HTMLDivElement;
  private selectedId: number | null = null;
  private frame = 0;

  constructor(
    private readonly viewport: HTMLElement,
    private readonly cb: GridCallbacks,
  ) {
    this.spacer = document.createElement("div");
    this.spacer.className = "grid-spacer";
    viewport.append(this.spacer);

    viewport.addEventListener("scroll", () => this.schedule(), { passive: true });
    new ResizeObserver(() => this.layout()).observe(viewport);
    viewport.addEventListener("click", (ev) => {
      const index = this.indexFromEvent(ev);
      if (index !== null) this.select(index);
    });
    viewport.addEventListener("dblclick", (ev) => {
      const index = this.indexFromEvent(ev);
      const file = index === null ? undefined : this.files[index];
      if (file) this.cb.onOpen(file);
    });
    viewport.addEventListener("keydown", (ev) => this.handleKey(ev));
  }

  /** Bytter innhold. `resetScroll` = gå til toppen (ny mappe/sortering). */
  setFiles(files: FileEntry[], resetScroll: boolean): void {
    this.files = files;
    if (resetScroll) this.viewport.scrollTop = 0;
    if (this.selectedId !== null && !files.some((f) => f.id === this.selectedId)) {
      this.selectedId = null;
      this.cb.onSelect(null);
    }
    this.layout();
  }

  /** Velger et bilde ut fra ID (f.eks. gjenoppretting ved oppstart). Returnerer om det fantes. */
  selectById(id: number): boolean {
    const index = this.files.findIndex((f) => f.id === id);
    if (index < 0) return false;
    this.select(index);
    return true;
  }

  get selectedFileId(): number | null {
    return this.selectedId;
  }

  private layout(): void {
    const width = this.viewport.clientWidth;
    if (width === 0) return; // skjult
    this.cols = Math.max(1, Math.floor(width / TARGET_CELL));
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
  }

  private acquire(): HTMLDivElement {
    const cell = this.free.pop() ?? this.createCell();
    cell.hidden = false;
    return cell;
  }

  private release(cell: HTMLDivElement): void {
    cell.hidden = true;
    this.free.push(cell);
  }

  private createCell(): HTMLDivElement {
    const cell = document.createElement("div");
    cell.className = "cell";
    const thumb = document.createElement("div");
    thumb.className = "thumb";
    const img = document.createElement("img");
    img.alt = "";
    img.decoding = "async";
    img.draggable = false;
    img.addEventListener("load", () => cell.classList.remove("loading", "failed"));
    img.addEventListener("error", () => {
      cell.classList.remove("loading");
      cell.classList.add("failed");
    });
    const name = document.createElement("div");
    name.className = "name";
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.title = "Har redigeringer";
    thumb.append(img);
    cell.append(thumb, name, badge);
    this.parts.set(cell, { img, name, badge });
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
    cell.dataset.index = String(index);
    cell.classList.toggle("selected", file.id === this.selectedId);

    const src = thumbUrl(file);
    if (cell.dataset.src !== src) {
      cell.dataset.src = src;
      cell.classList.remove("failed");
      cell.classList.add("loading");
      parts.img.src = src;
      parts.name.textContent = file.fileName;
      cell.title = file.folder ? `${file.folder}/${file.fileName}` : file.fileName;
    }
    parts.badge.hidden = !file.hasEdit;
    renderCellMarks(cell, file);
  }

  private indexFromEvent(ev: MouseEvent): number | null {
    const cell = (ev.target as HTMLElement).closest<HTMLElement>(".cell");
    if (!cell?.dataset.index) return null;
    return Number(cell.dataset.index);
  }

  private selectedIndex(): number {
    return this.selectedId === null ? -1 : this.files.findIndex((f) => f.id === this.selectedId);
  }

  private select(index: number): void {
    const file = this.files[index];
    if (!file) return;
    this.selectedId = file.id;
    this.ensureVisible(index);
    this.render();
    this.cb.onSelect(file);
  }

  private ensureVisible(index: number): void {
    const y = Math.floor(index / this.cols) * this.cellH;
    const vp = this.viewport;
    if (y < vp.scrollTop) vp.scrollTop = y;
    else if (y + this.cellH > vp.scrollTop + vp.clientHeight) vp.scrollTop = y + this.cellH - vp.clientHeight;
  }

  private handleKey(ev: KeyboardEvent): void {
    if (this.files.length === 0) return;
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
      case "Enter": {
        const file = this.files[current];
        if (file) this.cb.onOpen(file);
        ev.preventDefault();
        return;
      }
      default: return;
    }
    ev.preventDefault();
    this.select(Math.min(last, Math.max(0, next)));
  }
}
