// Trinn 32: uforstyrret bildeutvalg. Endrer ikke originalfiler.
import { api, thumbUrl, type FileEntry } from '../api';
import './reviewMode.css';

export interface ReviewHost {
  files(): FileEntry[];
  selected(): FileEntry | null;
  updated(file: FileEntry): void;
  status(message: string, error?: boolean): void;
  compare(first: FileEntry, second: FileEntry): void; // TRINN33_COMPARE
}

export class ReviewMode {
  private dialog = document.createElement('dialog');
  private image = document.createElement('img');
  private title = document.createElement('span');
  private count = document.createElement('span');
  private rating = document.createElement('span');
  private advance = document.createElement('input');
  private files: FileEntry[] = [];
  private index = 0;
  private busy = false;
  private openState = false;

  constructor(private host: ReviewHost) {
    this.dialog.className = 'kr-review';
    this.dialog.setAttribute('aria-label', 'Gjennomgangsmodus');
    const header = document.createElement('header');
    const heading = document.createElement('strong'); heading.textContent = 'Gjennomgang';
    const close = this.button('Lukk (Esc)', () => this.close());
    header.append(heading, this.title, this.count, close);
    const stage = document.createElement('div'); stage.className = 'kr-review-stage';
    this.image.alt = ''; this.image.draggable = false; stage.append(this.image);
    const controls = document.createElement('footer');
    const prev = this.button('← Forrige', () => this.step(-1));
    const next = this.button('Neste →', () => this.step(1));
    const compare = this.button('Sammenlign neste (C)', () => this.compareNext());
    const pick = this.button('P · Valgt', () => void this.flag(1));
    const reject = this.button('X · Forkast', () => void this.flag(-1));
    const clear = this.button('U · Fjern flagg', () => void this.flag(0));
    const autoLabel = document.createElement('label');
    this.advance.type = 'checkbox'; this.advance.checked = true;
    autoLabel.append(this.advance, document.createTextNode(' Neste etter vurdering'));
    controls.append(prev, next, compare, this.rating, pick, reject, clear, autoLabel);
    const help = document.createElement('div'); help.className = 'kr-review-help';
    help.textContent = '1–5: stjerner · 0: fjern stjerner · P: valgt · X: forkast · U: fjern flagg · ←/→: bla · Esc: lukk';
    this.dialog.append(header, stage, controls, help);
    document.body.append(this.dialog);
    this.dialog.addEventListener('close', () => { this.openState = false; this.files = []; });
    this.dialog.addEventListener('keydown', ev => {
      if (ev.ctrlKey || ev.metaKey || ev.altKey || this.busy) return;
      const target = ev.target;
      if (target instanceof HTMLInputElement && target.type !== 'checkbox') return;
      if (ev.key === 'ArrowRight') { ev.preventDefault(); this.step(1); }
      else if (ev.key === 'ArrowLeft') { ev.preventDefault(); this.step(-1); }
      else if (/^[0-5]$/.test(ev.key)) { ev.preventDefault(); void this.stars(Number(ev.key)); }
      else if (ev.key.toLowerCase() === 'c') { ev.preventDefault(); this.compareNext(); }
      else if (ev.key.toLowerCase() === 'p') { ev.preventDefault(); void this.flag(1); }
      else if (ev.key.toLowerCase() === 'x') { ev.preventDefault(); void this.flag(-1); }
      else if (ev.key.toLowerCase() === 'u') { ev.preventDefault(); void this.flag(0); }
    });
  }

  private button(label: string, click: () => void): HTMLButtonElement {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
    button.addEventListener('click', click); return button;
  }

  get active(): boolean { return this.openState; }
  open(): void {
    if (this.dialog.open) return;
    this.files = [...this.host.files()];
    if (!this.files.length) { this.host.status('Ingen bilder i gjeldende visning.', true); return; }
    const selected = this.host.selected();
    this.index = Math.max(0, selected ? this.files.findIndex(f => f.id === selected.id) : 0);
    this.render(); this.dialog.showModal(); this.openState = true;
  }
  close(): void { if (this.dialog.open) this.dialog.close(); }
  private compareNext(): void {
    if (this.busy) return;
    const first = this.current();
    const second = this.files[this.index + 1];
    if (!first || !second) { this.host.status('Ingen neste bilde å sammenligne.', true); return; }
    // Close review modal before opening the existing comparison modal.
    this.close();
    this.host.compare(first, second);
  }

  private current(): FileEntry | undefined { return this.files[this.index]; }
  private step(delta: number): void {
    this.index = Math.max(0, Math.min(this.files.length - 1, this.index + delta));
    this.render();
  }
  private render(): void {
    const f = this.current(); if (!f) return;
    this.image.src = thumbUrl(f);
    this.image.alt = f.fileName;
    this.title.textContent = f.fileName;
    this.count.textContent = `${this.index + 1} / ${this.files.length}`;
    this.rating.textContent = `${'★'.repeat(Math.max(0, Math.min(5, f.rating)))}${'☆'.repeat(5 - Math.max(0, Math.min(5, f.rating)))}`;
  }
  private async stars(rating: number): Promise<void> { await this.mark({ rating }); }
  private async flag(flag: number): Promise<void> { await this.mark({ flag }); }
  private async mark(patch: { rating?: number; flag?: number }): Promise<void> {
    const f = this.current(); if (!f || this.busy) return;
    this.busy = true;
    try {
      const res = await api.setFileMarks([f.id], patch);
      const saved = res.files.find(x => x.id === f.id);
      if (!saved) throw new Error('Bildet finnes ikke i katalogen.');
      f.rating = saved.rating; f.flag = saved.flag; f.label = saved.label;
      this.host.updated(f);
      if (res.warnings.length) this.host.status(res.warnings.join(' · '), true);
      if (this.advance.checked && this.index < this.files.length - 1) this.index++;
      this.render();
    } catch (err) { this.host.status(`Kunne ikke lagre vurdering: ${String(err)}`, true); }
    finally { this.busy = false; }
  }
}
