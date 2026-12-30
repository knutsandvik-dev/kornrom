// Trinn 32: uforstyrret bildeutvalg. Endrer ikke originalfiler.
import { api, cullingAnalyzeFiles, thumbUrl, type FileEntry } from '../api';
import { t } from '../i18n';
import {
  HighResPreviewCache,
  applyStatusPill,
  createStatusPill,
  type HighResPreview,
} from './highResPreview';
import {
  canOpenHubCull,
  canOpenHubPair,
  createReviewCullBar,
  openHubCull,
  openHubPair,
  registerReviewPeer,
  type ReviewCullSwitchers,
} from './reviewCullHub';
import './reviewMode.css';

const clamp = (n: number, a: number, b: number): number => Math.max(a, Math.min(b, n));

export interface ReviewHost {
  files(): FileEntry[];
  selected(): FileEntry | null;
  updated(file: FileEntry): void;
  status(message: string, error?: boolean): void;
  compare(first: FileEntry, second: FileEntry): void; // TRINN33_COMPARE
  switchers?: ReviewCullSwitchers;
}

export class ReviewMode {
  private dialog = document.createElement('dialog');
  private stage = document.createElement('div');
  private image = document.createElement('img');
  private hdCanvas = document.createElement('canvas');
  private peakCanvas = document.createElement('canvas');
  private resPill = createStatusPill();
  private sharpBadge = document.createElement('span');
  private zoomText = document.createElement('span');
  private peakBtn!: HTMLButtonElement;
  private peaking = false;
  private sharpCache = new Map<number, number>();
  private highRes = new HighResPreviewCache();
  private loadAbort: AbortController | null = null;
  private title = document.createElement('span');
  private count = document.createElement('span');
  private rating = document.createElement('span');
  private advance = document.createElement('input');
  private files: FileEntry[] = [];
  private index = 0;
  private zoom = 1;
  private x = 0;
  private y = 0;
  private dragging: { pointer: number; x: number; y: number } | null = null;
  private busy = false;
  private openState = false;
  private hubSlot = document.createElement('div');

  constructor(private host: ReviewHost) {
    this.dialog.className = 'kr-review';
    this.dialog.setAttribute('aria-label', t('rev.aria'));
    const header = document.createElement('header');
    const heading = document.createElement('strong'); heading.textContent = t('rev.title');
    this.hubSlot.className = 'kr-rc-slot';
    this.sharpBadge.className = 'kr-review-sharp';
    const zoomOut = this.button('−', () => this.setZoom(this.zoom / 1.25));
    zoomOut.title = t('cv.zoomOut');
    const zoomIn = this.button('+', () => this.setZoom(this.zoom * 1.25));
    zoomIn.title = t('cv.zoomIn');
    const fit = this.button(t('cv.fit'), () => this.setZoom(1));
    fit.title = t('cv.fitTip');
    this.zoomText.style.fontVariantNumeric = 'tabular-nums';
    this.peakBtn = this.button(t('rev.focusPeak'), () => this.toggleFocusPeak());
    this.peakBtn.setAttribute('aria-pressed', 'false');
    const close = this.button(t('rev.close'), () => this.close());
    header.append(heading, this.hubSlot, this.title, this.sharpBadge, this.count, zoomOut, this.zoomText, zoomIn, fit, this.peakBtn, close);
    this.stage.className = 'kr-review-stage';
    this.stage.style.touchAction = 'none';
    this.image.alt = ''; this.image.draggable = false; this.image.crossOrigin = 'anonymous';
    this.image.style.transformOrigin = 'center';
    this.image.style.willChange = 'transform';
    this.image.style.userSelect = 'none';
    this.hdCanvas.className = 'kr-review-hd';
    this.hdCanvas.hidden = true;
    this.hdCanvas.style.maxWidth = '100%';
    this.hdCanvas.style.maxHeight = '100%';
    this.hdCanvas.style.objectFit = 'contain';
    this.hdCanvas.style.userSelect = 'none';
    this.hdCanvas.style.transformOrigin = 'center';
    this.hdCanvas.style.willChange = 'transform';
    this.peakCanvas.className = 'kr-review-peak';
    this.peakCanvas.hidden = true;
    this.peakCanvas.style.transformOrigin = 'center';
    this.peakCanvas.style.willChange = 'transform';
    this.image.addEventListener('load', () => { if (this.peaking) this.drawFocusPeak(); });
    this.stage.append(this.image, this.hdCanvas, this.peakCanvas, this.resPill);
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
    this.dialog.append(header, this.stage, controls, help);
    document.body.append(this.dialog);
    this.dialog.addEventListener('close', () => { this.cleanup(); });
    this.dialog.addEventListener('wheel', ev => {
      if (!this.openState) return;
      ev.preventDefault();
      this.setZoom(this.zoom * (ev.deltaY < 0 ? 1.15 : 1 / 1.15));
    }, { passive: false });
    this.stage.addEventListener('dblclick', () => {
      if (!this.openState) return;
      this.setZoom(this.zoom > 1 ? 1 : 2);
    });
    this.stage.addEventListener('pointerdown', ev => {
      if (ev.button !== 0 || this.zoom <= 1) return;
      this.dragging = { pointer: ev.pointerId, x: ev.clientX, y: ev.clientY };
      this.stage.setPointerCapture(ev.pointerId);
    });
    this.stage.addEventListener('pointermove', ev => {
      const d = this.dragging;
      if (!d || d.pointer !== ev.pointerId) return;
      this.x += ev.clientX - d.x;
      this.y += ev.clientY - d.y;
      d.x = ev.clientX; d.y = ev.clientY;
      this.applyTransform();
    });
    const endDrag = (ev: PointerEvent): void => {
      if (this.dragging?.pointer !== ev.pointerId) return;
      this.dragging = null;
      if (this.stage.hasPointerCapture(ev.pointerId)) this.stage.releasePointerCapture(ev.pointerId);
    };
    this.stage.addEventListener('pointerup', endDrag);
    this.stage.addEventListener('pointercancel', endDrag);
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
      else if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); this.setZoom(this.zoom * 1.25); }
      else if (ev.key === '-') { ev.preventDefault(); this.setZoom(this.zoom / 1.25); }
      else if (ev.key.toLowerCase() === 'z') { ev.preventDefault(); this.setZoom(1); }
    });
    registerReviewPeer({
      open: (focusFile) => this.open(focusFile),
      files: () => this.host.files(),
      selected: () => this.host.selected(),
      updated: (f) => this.host.updated(f),
      status: (msg, err) => this.host.status(msg, err),
      compare: (a, b) => this.host.compare(a, b),
    });
  }

  private setZoom(z: number): void {
    this.zoom = clamp(z, 1, 8);
    if (this.zoom === 1) {
      this.x = 0;
      this.y = 0;
    }
    this.applyTransform();
    const f = this.current();
    if (!f) return;
    if (this.zoom > 1 || this.peaking) {
      void this.ensureHighRes(f);
    } else {
      this.cancelPendingHighRes();
    }
  }

  private applyTransform(): void {
    this.zoomText.textContent = `${Math.round(this.zoom * 100)} %`;
    const tf = `translate(${this.x}px, ${this.y}px) scale(${this.zoom})`;
    this.image.style.transform = tf;
    this.hdCanvas.style.transform = tf;
    this.peakCanvas.style.transform = tf;
  }

  private toggleFocusPeak(): void {
    this.peaking = !this.peaking;
    this.peakBtn.setAttribute('aria-pressed', String(this.peaking));
    this.peakBtn.classList.toggle('is-active', this.peaking);
    this.peakCanvas.hidden = !this.peaking;
    const f = this.current();
    if (this.peaking) {
      this.drawFocusPeak();
      if (f) void this.ensureHighRes(f);
    } else if (this.zoom <= 1) {
      this.cancelPendingHighRes();
    }
  }

  private drawFocusPeak(): void {
    const useHd = !this.hdCanvas.hidden && this.hdCanvas.width > 0;
    const source: HTMLImageElement | HTMLCanvasElement = useHd ? this.hdCanvas : this.image;
    const iw = useHd ? this.hdCanvas.width : this.image.naturalWidth;
    const ih = useHd ? this.hdCanvas.height : this.image.naturalHeight;
    if (!iw || !ih) return;
    if (!useHd && !this.image.complete) return;
    const rect = source.getBoundingClientRect();
    const baseW = rect.width ? rect.width / this.zoom : iw;
    const baseH = rect.height ? rect.height / this.zoom : ih;
    const maxDim = iw > 720 ? 1440 : 720;
    const w = Math.max(16, Math.min(maxDim, Math.round(baseW)));
    const h = Math.max(16, Math.round((w * ih) / iw));
    this.peakCanvas.width = w;
    this.peakCanvas.height = h;
    if (rect.width && rect.height) {
      this.peakCanvas.style.width = `${baseW}px`;
      this.peakCanvas.style.height = `${baseH}px`;
    }
    const ctx = this.peakCanvas.getContext('2d');
    if (!ctx) return;
    try {
      ctx.drawImage(source, 0, 0, w, h);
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

  private cancelPendingHighRes(): void {
    this.loadAbort?.abort();
    this.loadAbort = null;
    if (this.hdCanvas.hidden) {
      applyStatusPill(this.resPill, 'thumb');
    }
  }

  private async ensureHighRes(f: FileEntry): Promise<void> {
    if (!this.peaking && this.zoom <= 1) return;
    const cached = this.highRes.getCached(f.id);
    if (cached) {
      this.applyHighResBitmap(f, cached);
      return;
    }
    this.loadAbort?.abort();
    const controller = new AbortController();
    this.loadAbort = controller;
    applyStatusPill(this.resPill, 'loading');
    const entry = await this.highRes.load(f, controller.signal);
    if (controller.signal.aborted || !this.openState || this.current()?.id !== f.id) return;
    if (!this.peaking && this.zoom <= 1) {
      if (this.hdCanvas.hidden) applyStatusPill(this.resPill, 'thumb');
      return;
    }
    if (entry) {
      this.applyHighResBitmap(f, entry);
    } else if (this.hdCanvas.hidden) {
      applyStatusPill(this.resPill, 'thumb');
    }
  }

  private applyHighResBitmap(f: FileEntry, entry: HighResPreview): void {
    if (this.current()?.id !== f.id) return;
    const ctx = this.hdCanvas.getContext('2d');
    if (ctx) {
      this.hdCanvas.width = entry.width;
      this.hdCanvas.height = entry.height;
      this.hdCanvas.style.width = 'auto';
      this.hdCanvas.style.height = 'auto';
      this.hdCanvas.style.aspectRatio = `${entry.width} / ${entry.height}`;
      ctx.drawImage(entry.bitmap, 0, 0);
      this.hdCanvas.hidden = false;
      this.image.hidden = true;
    }
    applyStatusPill(this.resPill, 'hd', Math.max(entry.width, entry.height));
    if (this.peaking) this.drawFocusPeak();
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

  private refreshHubBar(): void {
    const handlers: ReviewCullSwitchers = this.host.switchers ?? {
      review: () => {},
      compare: () => this.switchToCompare(),
      ...(canOpenHubCull()
        ? {
            cull: () => {
              this.close();
              openHubCull({
                files: () => this.host.files(),
                updated: (f) => this.host.updated(f),
                compare: (a, b) => this.host.compare(a, b),
                status: (msg, err) => this.host.status(msg, err),
                onReviewFile: (f) => this.open(f),
              });
            },
          }
        : {}),
      ...(canOpenHubPair()
        ? {
            pair: () => {
              const focus = this.current();
              this.close();
              openHubPair(focus);
            },
          }
        : {}),
    };
    this.hubSlot.replaceChildren(createReviewCullBar('review', handlers));
  }

  private switchToCompare(): void {
    if (this.busy) return;
    if (this.files.length < 2) {
      this.host.status(t('rev.noNext'), true);
      return;
    }
    const i = this.index < this.files.length - 1 ? this.index : this.index - 1;
    const first = this.files[i];
    const second = this.files[i + 1];
    if (!first || !second) {
      this.host.status(t('rev.noNext'), true);
      return;
    }
    this.close();
    this.host.compare(first, second);
  }

  get active(): boolean { return this.openState; }
  open(focusFile?: FileEntry): void {
    if (this.dialog.open) return;
    this.files = [...this.host.files()];
    if (!this.files.length) { this.host.status(t('rev.empty'), true); return; }
    const selected = focusFile ?? this.host.selected();
    this.index = Math.max(0, selected ? this.files.findIndex(f => f.id === selected.id) : 0);
    this.zoom = 1;
    this.x = 0;
    this.y = 0;
    this.openState = true;
    this.refreshHubBar();
    this.render();
    this.dialog.showModal();
  }
  close(): void {
    if (this.sharpCache.size > 2000) this.sharpCache.clear();
    if (this.dialog.open) this.dialog.close();
    this.cleanup();
  }

  private cleanup(): void {
    this.openState = false;
    this.dragging = null;
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.files = [];
    this.zoom = 1;
    this.x = 0;
    this.y = 0;
    this.hdCanvas.width = 0;
    this.hdCanvas.height = 0;
    this.hdCanvas.hidden = true;
    this.image.hidden = false;
    this.peakCanvas.width = 0;
    this.peakCanvas.height = 0;
    this.highRes.dispose();
    applyStatusPill(this.resPill, 'thumb');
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
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.image.src = thumbUrl(f);
    this.image.alt = f.fileName;
    this.image.hidden = false;
    this.hdCanvas.hidden = true;
    this.hdCanvas.width = 0;
    this.hdCanvas.height = 0;
    this.title.textContent = f.fileName;
    this.count.textContent = `${this.index + 1} / ${this.files.length}`;
    this.rating.textContent = `${'★'.repeat(Math.max(0, Math.min(5, f.rating)))}${'☆'.repeat(5 - Math.max(0, Math.min(5, f.rating)))}`;
    this.applyTransform();
    applyStatusPill(this.resPill, 'thumb');
    void this.loadSharpness(f);
    if (this.peaking || this.zoom > 1) {
      void this.ensureHighRes(f);
    }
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
