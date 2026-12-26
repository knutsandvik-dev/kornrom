// Trinn 32: uforstyrret bildeutvalg. Endrer ikke originalfiler.
import { api, cullingAnalyzeFiles, thumbUrl, type FileEntry } from '../api';
import { t } from '../i18n';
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
  private peakCanvas = document.createElement('canvas');
  private sharpBadge = document.createElement('span');
  private peakBtn!: HTMLButtonElement;
  private peaking = false;
  private sharpCache = new Map<number, number>();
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
    this.dialog.setAttribute('aria-label', t('rev.aria'));
    const header = document.createElement('header');
    const heading = document.createElement('strong'); heading.textContent = t('rev.title');
    this.sharpBadge.className = 'kr-review-sharp';
    this.peakBtn = this.button(t('rev.focusPeak'), () => this.toggleFocusPeak());
    this.peakBtn.setAttribute('aria-pressed', 'false');
    const close = this.button(t('rev.close'), () => this.close());
    header.append(heading, this.title, this.sharpBadge, this.count, this.peakBtn, close);
    const stage = document.createElement('div'); stage.className = 'kr-review-stage';
    this.image.alt = ''; this.image.draggable = false; this.image.crossOrigin = 'anonymous';
    this.peakCanvas.className = 'kr-review-peak';
    this.peakCanvas.hidden = true;
    this.image.addEventListener('load', () => { if (this.peaking) this.drawFocusPeak(); });
    stage.append(this.image, this.peakCanvas);
    const controls = document.createElement('footer');
    const prev = this.button(t('rev.prev'), () => this.step(-1));
    const next = this.button(t('rev.next'), () => this.step(1));
    const compare = this.button(t('rev.compareNext'), () => this.compareNext());
    const pick = this.button(t('rev.pick'), () => void this.flag(1));
    const reject = this.button(t('rev.reject'), () => void this.flag(-1));
    const clear = this.button(t('rev.clear'), () => void this.flag(0));
    const autoLabel = document.createElement('label');
    this.advance.type = 'checkbox'; this.advance.checked = true;
    autoLabel.append(this.advance, document.createTextNode(t('rev.autoAdvance')));
    controls.append(prev, next, compare, this.rating, pick, reject, clear, autoLabel);
    const help = document.createElement('div'); help.className = 'kr-review-help';
    help.textContent = t('rev.help');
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
      else if (ev.key.toLowerCase() === 'f') { ev.preventDefault(); this.toggleFocusPeak(); }
      else if (ev.key.toLowerCase() === 'p') { ev.preventDefault(); void this.flag(1); }
      else if (ev.key.toLowerCase() === 'x') { ev.preventDefault(); void this.flag(-1); }
      else if (ev.key.toLowerCase() === 'u') { ev.preventDefault(); void this.flag(0); }
    });
  }

  private toggleFocusPeak(): void {
    this.peaking = !this.peaking;
    this.peakBtn.setAttribute('aria-pressed', String(this.peaking));
    this.peakBtn.classList.toggle('is-active', this.peaking);
    this.peakCanvas.hidden = !this.peaking;
    if (this.peaking && this.image.complete) this.drawFocusPeak();
  }

  private drawFocusPeak(): void {
    const iw = this.image.naturalWidth;
    const ih = this.image.naturalHeight;
    if (!iw || !ih) return;
    const rect = this.image.getBoundingClientRect();
    const w = Math.max(16, Math.min(720, Math.round(rect.width || iw)));
    const h = Math.max(16, Math.round((w * ih) / iw));
    this.peakCanvas.width = w;
    this.peakCanvas.height = h;
    this.peakCanvas.style.width = `${rect.width}px`;
    this.peakCanvas.style.height = `${rect.height}px`;
    const ctx = this.peakCanvas.getContext('2d');
    if (!ctx) return;
    try {
      ctx.drawImage(this.image, 0, 0, w, h);
      const src = ctx.getImageData(0, 0, w, h);
      const out = ctx.createImageData(w, h);
      const d = src.data;
      const o = out.data;
      const gray = new Float32Array(w * h);
      for (let i = 0; i < w * h; i++) {
        gray[i] = 0.299 * d[i * 4]! + 0.587 * d[i * 4 + 1]! + 0.114 * d[i * 4 + 2]!;
      }
      for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
          const i = y * w + x;
          const lap = Math.abs(
            -gray[i - w]! - gray[i - 1]! + 4 * gray[i]! - gray[i + 1]! - gray[i + w]!,
          );
          if (lap > 36) {
            const p = i * 4;
            const alpha = Math.min(235, Math.round((lap - 36) * 4.5));
            o[p] = 61; o[p + 1] = 255; o[p + 2] = 127; o[p + 3] = alpha;
          }
        }
      }
      ctx.putImageData(out, 0, 0);
    } catch {
      this.peakCanvas.hidden = true;
    }
  }

  private async loadSharpness(f: FileEntry): Promise<void> {
    const cached = this.sharpCache.get(f.id);
    if (cached !== undefined) {
      this.sharpBadge.textContent = t('rev.sharpness', { s: Math.round(cached) });
      return;
    }
    this.sharpBadge.textContent = '';
    try {
      const res = await cullingAnalyzeFiles([f.id], 2, 6);
      const hit = res.scores.find((s) => s.fileId === f.id);
      if (hit) {
        this.sharpCache.set(f.id, hit.sharpness);
        if (this.current()?.id === f.id) {
          this.sharpBadge.textContent = t('rev.sharpness', { s: Math.round(hit.sharpness) });
        }
      }
    } catch {
      // Optional metric
    }
  }

  private button(label: string, click: () => void): HTMLButtonElement {
    const button = document.createElement('button'); button.type = 'button'; button.textContent = label;
    button.addEventListener('click', click); return button;
  }

  get active(): boolean { return this.openState; }
  open(): void {
    if (this.dialog.open) return;
    this.files = [...this.host.files()];
    if (!this.files.length) { this.host.status(t('rev.empty'), true); return; }
    const selected = this.host.selected();
    this.index = Math.max(0, selected ? this.files.findIndex(f => f.id === selected.id) : 0);
    this.render(); this.dialog.showModal(); this.openState = true;
  }
  close(): void {
    if (this.sharpCache.size > 2000) this.sharpCache.clear();
    if (this.dialog.open) this.dialog.close();
  }
  private compareNext(): void {
    if (this.busy) return;
    const first = this.current();
    const second = this.files[this.index + 1];
    if (!first || !second) { this.host.status(t('rev.noNext'), true); return; }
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
    void this.loadSharpness(f);
  }
  private async stars(rating: number): Promise<void> { await this.mark({ rating }); }
  private async flag(flag: number): Promise<void> { await this.mark({ flag }); }
  private async mark(patch: { rating?: number; flag?: number }): Promise<void> {
    const f = this.current(); if (!f || this.busy) return;
    this.busy = true;
    try {
      const res = await api.setFileMarks([f.id], patch);
      const saved = res.files.find(x => x.id === f.id);
      if (!saved) throw new Error(t('rev.missing'));
      f.rating = saved.rating; f.flag = saved.flag; f.label = saved.label;
      this.host.updated(f);
      if (res.warnings.length) this.host.status(res.warnings.join(' · '), true);
      if (this.advance.checked && this.index < this.files.length - 1) this.index++;
      this.render();
    } catch (err) { this.host.status(t('rev.saveErr', { err: String(err) }), true); }
    finally { this.busy = false; }
  }
}
