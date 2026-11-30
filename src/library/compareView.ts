// Trinn 27: sammenlign 2-4 valgte bilder. Viser eksisterende (redigerte) miniatyrer.
// Zoom og panorering er synkronisert. Ingen endring av originalfiler.
import './compareView.css';
import { api, thumbUrl, type FileEntry } from '../api';

type MarkPatch = { rating?: number; flag?: number };
interface Hooks {
  updated(file: FileEntry): void;
  status(text: string, error?: boolean): void;
}
const clamp = (n: number, a: number, b: number): number => Math.max(a, Math.min(b, n));
export const MAX_COMPARE = 4;
export function compareSelection(files: readonly FileEntry[]): FileEntry[] {
  const seen = new Set<number>();
  return files.filter(f => { if (seen.has(f.id)) return false; seen.add(f.id); return true; }).slice(0, MAX_COMPARE);
}

export class CompareView {
  private readonly dialog = document.createElement('dialog');
  private readonly grid = document.createElement('div');
  private readonly summary = document.createElement('span');
  private readonly zoomText = document.createElement('span');
  private files: FileEntry[] = [];
  private zoom = 1;
  private x = 0;
  private y = 0;
  private dragging: { pointer: number; x: number; y: number } | null = null;
  private busy = false;

  constructor(private readonly hooks: Hooks) {
    this.dialog.className = 'compare-dialog';
    this.dialog.setAttribute('aria-label', 'Sammenlign bilder');
    const header = document.createElement('header');
    const title = document.createElement('strong'); title.textContent = 'Sammenlign bilder';
    const minus = this.button('−', 'Zoom ut', () => this.setZoom(this.zoom / 1.25));
    const plus = this.button('+', 'Zoom inn', () => this.setZoom(this.zoom * 1.25));
    const fit = this.button('Tilpass', 'Tilpass bilder', () => { this.zoom = 1; this.x = this.y = 0; this.transform(); });
    const close = this.button('Lukk (Esc)', 'Lukk sammenligning', () => this.close());
    this.zoomText.className = 'compare-zoom';
    header.append(title, this.summary, minus, this.zoomText, plus, fit, close);
    this.grid.className = 'compare-grid';
    this.dialog.append(header, this.grid);
    document.body.append(this.dialog);
    this.dialog.addEventListener('close', () => { this.dragging = null; this.files = []; });
    this.dialog.addEventListener('wheel', ev => {
      if (!this.dialog.open) return;
      ev.preventDefault();
      this.setZoom(this.zoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15));
    }, { passive: false });
    this.grid.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || (ev.target as HTMLElement).closest('button')) return;
      this.dragging = { pointer: ev.pointerId, x: ev.clientX, y: ev.clientY };
      this.grid.setPointerCapture(ev.pointerId);
    });
    this.grid.addEventListener('pointermove', ev => {
      const d = this.dragging;
      if (!d || d.pointer !== ev.pointerId) return;
      this.x += ev.clientX - d.x;
      this.y += ev.clientY - d.y;
      d.x = ev.clientX; d.y = ev.clientY;
      this.transform();
    });
    const end = (ev: PointerEvent): void => {
      if (this.dragging?.pointer !== ev.pointerId) return;
      this.dragging = null;
      if (this.grid.hasPointerCapture(ev.pointerId)) this.grid.releasePointerCapture(ev.pointerId);
    };
    this.grid.addEventListener('pointerup', end);
    this.grid.addEventListener('pointercancel', end);
    this.dialog.addEventListener('keydown', ev => {
      if (ev.target instanceof HTMLButtonElement) return;
      if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); this.setZoom(this.zoom * 1.25); }
      if (ev.key === '-') { ev.preventDefault(); this.setZoom(this.zoom / 1.25); }
      if (ev.key === '0') { ev.preventDefault(); this.zoom = 1; this.x = this.y = 0; this.transform(); }
    });
  }

  get isOpen(): boolean { return this.dialog.open; }
  open(selected: readonly FileEntry[]): void {
    const files = compareSelection(selected);
    if (files.length < 2) { this.hooks.status('Velg minst to bilder med Ctrl- eller Shift-klikk.', true); return; }
    this.files = files;
    this.zoom = 1; this.x = this.y = 0;
    this.summary.textContent = `${files.length} bilder${selected.length > MAX_COMPARE ? ' (viser de fire første)' : ''}`;
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
    this.transform();
  }
  close(): void { if (this.dialog.open) this.dialog.close(); }

  private button(text: string, title: string, action: () => void): HTMLButtonElement {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title;
    b.addEventListener('click', action); return b;
  }
  private setZoom(z: number): void { this.zoom = clamp(z, 1, 8); if (this.zoom === 1) this.x = this.y = 0; this.transform(); }
  private transform(): void {
    this.zoomText.textContent = `${Math.round(this.zoom * 100)} % av miniatyren`;
    for (const img of this.grid.querySelectorAll<HTMLImageElement>('.compare-image')) {
      img.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.zoom})`;
    }
  }
  private render(): void {
    this.grid.replaceChildren();
    this.grid.style.setProperty('--compare-cols', "2");
    for (const file of this.files) {
      const card = document.createElement('article'); card.className = 'compare-card';
      const stage = document.createElement('div'); stage.className = 'compare-stage';
      const img = document.createElement('img'); img.className = 'compare-image'; img.src = thumbUrl(file);
      img.alt = file.fileName; img.draggable = false;
      stage.append(img);
      const footer = document.createElement('footer');
      const name = document.createElement('span'); name.className = 'compare-name'; name.textContent = file.fileName;
      name.title = file.folder ? `${file.folder}/${file.fileName}` : file.fileName;
      const stars = document.createElement('div'); stars.className = 'compare-stars';
      for (let n = 1; n <= 5; n++) {
        const b = this.button('★', `${n} stjerner`, () => void this.mark(file, { rating: file.rating === n ? 0 : n }));
        b.classList.toggle('active', n <= file.rating);
        stars.append(b);
      }
      const pick = this.button('⚑', 'Valgt (P)', () => void this.mark(file, { flag: file.flag === 1 ? 0 : 1 }));
      const reject = this.button('✕', 'Forkast (X)', () => void this.mark(file, { flag: file.flag === -1 ? 0 : -1 }));
      pick.classList.toggle('active', file.flag === 1);
      reject.classList.toggle('active', file.flag === -1);
      footer.append(name, stars, pick, reject);
      card.append(stage, footer); this.grid.append(card);
    }
    this.transform();
  }
  private async mark(file: FileEntry, patch: MarkPatch): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const result = await api.setFileMarks([file.id], patch);
      const saved = result.files.find(f => f.id === file.id);
      if (!saved) throw new Error('Bildet finnes ikke lenger i katalogen.');
      file.rating = saved.rating; file.flag = saved.flag; file.label = saved.label;
      this.hooks.updated(file); this.render();
      if (result.warnings.length) this.hooks.status(result.warnings.join(' · '), true);
    } catch (e) { this.hooks.status(`Kunne ikke lagre merking: ${String(e)}`, true); }
    finally { this.busy = false; }
  }
}
