// Kornrom 34: pairwise photo selection with lazy 2048px inspection. Flags only; never deletes original files.
import { api, thumbUrl, type FileEntry } from '../api';
import { t } from '../i18n';
import {
  HighResPreviewCache,
  applyStatusPill,
  createStatusPill,
  type HighResPreview,
} from './highResPreview';
import {
  canOpenHubCompare,
  canOpenHubCull,
  canOpenHubReview,
  createReviewCullBar,
  openHubCompare,
  openHubCull,
  openHubReview,
  registerPairPeer,
  type ReviewCullSwitchers,
} from './reviewCullHub';
import './seriesPicker.css';

const DETAIL_ZOOM = 2.5;

export interface SeriesPickerHost {
  files(): FileEntry[];
  selected(): FileEntry | null;
  updated(file: FileEntry): void;
  status(message: string, error?: boolean): void;
  compare?: (first: FileEntry, second: FileEntry) => void;
  switchers?: ReviewCullSwitchers;
}

interface PairSlot {
  img: HTMLImageElement;
  canvas: HTMLCanvasElement;
  pill: HTMLSpanElement;
}

export class SeriesPicker {
  private readonly dialog = document.createElement('dialog');
  private readonly images = document.createElement('div');
  private readonly hubSlot = document.createElement('div');
  private readonly progress = document.createElement('span');
  private readonly zoomBtn: HTMLButtonElement;
  private readonly message = document.createElement('span');
  private readonly rejectLoser = document.createElement('input');
  private readonly next = document.createElement('button');
  private readonly highRes = new HighResPreviewCache();
  private readonly slots = new Map<number, PairSlot>();
  private readonly loadingIds = new Set<number>();
  private loadAbort: AbortController | null = null;
  private files: FileEntry[] = [];
  private pairIndex = 0;
  private completed = 0;
  private busy = false;
  private zoomed = false;
  private panX = 0;
  private panY = 0;
  private dragging: { pointer: number; startX: number; startY: number; x: number; y: number; moved: boolean } | null = null;
  private suppressNextClick = false;

  constructor(private readonly host: SeriesPickerHost) {
    this.dialog.className = 'kr-series-picker';
    this.dialog.setAttribute('aria-label', t('sp.title'));
    const header = document.createElement('header');
    const title = document.createElement('strong'); title.textContent = t('sp.title');
    this.hubSlot.className = 'kr-rc-slot';
    this.zoomBtn = this.button(t('sp.zoom100'), () => this.setZoom(!this.zoomed));
    this.zoomBtn.className = 'kr-series-zoom-btn';
    this.zoomBtn.title = t('sp.zoomTip');
    this.zoomBtn.setAttribute('aria-pressed', 'false');
    const close = this.button(t('sp.close'), () => this.close());
    header.append(title, this.hubSlot, this.progress, this.zoomBtn, close);
    this.images.className = 'kr-series-pair';
    const footer = document.createElement('footer');
    this.rejectLoser.type = 'checkbox'; this.rejectLoser.checked = false;
    const rejectLabel = document.createElement('label');
    rejectLabel.append(this.rejectLoser, document.createTextNode(t('sp.rejectLoser')));
    this.next.type = 'button'; this.next.textContent = t('sp.skip');
    this.next.addEventListener('click', () => this.advance(false));
    footer.append(rejectLabel, this.next);
    this.message.className = 'kr-series-message';
    this.message.setAttribute('aria-live', 'polite');
    this.dialog.append(header, this.images, footer, this.message);
    document.body.append(this.dialog);
    this.dialog.addEventListener('keydown', e => {
      if (this.busy || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === '1' || e.key === '2') { e.preventDefault(); void this.choose(Number(e.key) - 1); }
      else if (e.key === 'ArrowRight') { e.preventDefault(); this.advance(false); }
      else if (e.key.toLowerCase() === 'z') { e.preventDefault(); this.setZoom(!this.zoomed); }
    });
    this.dialog.addEventListener('close', () => { this.cleanup(); });
    registerPairPeer({
      open: (focusFile) => this.open(focusFile),
      files: () => this.host.files(),
      selected: () => this.host.selected(),
      updated: (f) => this.host.updated(f),
      status: (msg, err) => this.host.status(msg, err),
    });
  }

  private button(text: string, fn: () => void): HTMLButtonElement {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
    b.addEventListener('click', fn); return b;
  }

  private refreshHubBar(): void {
    if (this.host.switchers) {
      this.hubSlot.replaceChildren(createReviewCullBar('pair', this.host.switchers));
      return;
    }
    const canRev = canOpenHubReview();
    const canCmp = Boolean(this.host.compare) || canOpenHubCompare();
    const canCull = canOpenHubCull();
    const hasPeer = canRev || canCmp || canCull;
    const handlers: ReviewCullSwitchers = {
      ...(hasPeer ? { pair: () => {} } : {}),
      ...(canRev
        ? {
            review: () => {
              const focus = this.currentPair()[0];
              this.close();
              openHubReview(focus);
            },
          }
        : {}),
      ...(canCmp
        ? {
            compare: () => {
              const pair = this.currentPair();
              if (pair.length < 2) {
                this.host.status(t('cv.minTwo'), true);
                return;
              }
              this.close();
              if (this.host.compare) {
                this.host.compare(pair[0]!, pair[1]!);
              } else {
                openHubCompare(pair);
              }
            },
          }
        : {}),
      ...(canCull
        ? {
            cull: () => {
              this.close();
              openHubCull({
                files: () => this.host.files(),
                updated: (f) => this.host.updated(f),
                status: (msg, err) => this.host.status(msg, err),
                compare: this.host.compare,
              });
            },
          }
        : {}),
    };
    this.hubSlot.replaceChildren(createReviewCullBar('pair', handlers));
  }

  private currentPair(): FileEntry[] {
    return this.files.slice(this.pairIndex, this.pairIndex + 2);
  }

  open(focusFile?: FileEntry): void {
    if (this.dialog.open) return;
    this.files = [...this.host.files()];
    if (this.files.length < 2) { this.host.status(t('sp.minTwo'), true); return; }
    const selected = focusFile ?? this.host.selected();
    const selectedAt = selected ? this.files.findIndex(f => f.id === selected.id) : -1;
    this.pairIndex = selectedAt >= 0 ? Math.min(this.files.length - 2, Math.floor(selectedAt / 2) * 2) : 0;
    this.completed = 0;
    this.zoomed = false;
    this.panX = 0;
    this.panY = 0;
    this.next.disabled = false;
    this.rejectLoser.checked = false;
    this.refreshHubBar();
    this.updateZoomButton();
    this.render();
    this.dialog.showModal();
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
    this.cleanup();
  }

  private cleanup(): void {
    this.dragging = null;
    this.suppressNextClick = false;
    this.cancelHighRes();
    for (const slot of this.slots.values()) {
      slot.canvas.width = 0;
      slot.canvas.height = 0;
    }
    this.slots.clear();
    this.images.replaceChildren();
    this.highRes.dispose();
    this.files = [];
    this.busy = false;
    this.zoomed = false;
    this.panX = 0;
    this.panY = 0;
    this.updateZoomButton();
  }

  private updateZoomButton(): void {
    this.zoomBtn.setAttribute('aria-pressed', String(this.zoomed));
    this.zoomBtn.classList.toggle('is-active', this.zoomed);
    this.zoomBtn.textContent = this.zoomed ? t('cv.fit') : t('sp.zoom100');
  }

  private setZoom(next: boolean): void {
    this.zoomed = next;
    if (!this.zoomed) {
      this.panX = 0;
      this.panY = 0;
      this.cancelHighRes();
    } else {
      this.ensureHighRes();
    }
    this.updateZoomButton();
    this.applyTransform();
  }

  private applyTransform(): void {
    const scale = this.zoomed ? DETAIL_ZOOM : 1;
    const tf = `translate(${this.panX}px, ${this.panY}px) scale(${scale})`;
    for (const slot of this.slots.values()) {
      slot.img.style.transform = tf;
      slot.canvas.style.transform = tf;
    }
    for (const stage of this.images.querySelectorAll<HTMLElement>('.kr-series-stage')) {
      stage.classList.toggle('is-zoomed', this.zoomed);
    }
  }

  private cancelHighRes(): void {
    this.loadAbort?.abort();
    this.loadAbort = null;
    this.loadingIds.clear();
    for (const slot of this.slots.values()) {
      if (slot.canvas.hidden) applyStatusPill(slot.pill, 'thumb');
    }
  }

  private ensureHighRes(): void {
    const pair = this.currentPair();
    if (!this.zoomed || !pair.length) {
      this.cancelHighRes();
      return;
    }
    if (!this.loadAbort || this.loadAbort.signal.aborted) {
      this.loadAbort = new AbortController();
    }
    const signal = this.loadAbort.signal;
    for (const file of pair) {
      const slot = this.slots.get(file.id);
      if (!slot) continue;
      const cached = this.highRes.getCached(file.id);
      if (cached) {
        this.applyBitmap(slot, cached);
        continue;
      }
      if (this.loadingIds.has(file.id)) continue;
      this.loadingIds.add(file.id);
      applyStatusPill(slot.pill, 'loading');
      void this.highRes.load(file, signal).then((entry) => {
        this.loadingIds.delete(file.id);
        if (signal.aborted || !this.dialog.open || !this.zoomed) return;
        const currentSlot = this.slots.get(file.id);
        if (!currentSlot || currentSlot !== slot) return;
        if (entry) {
          this.applyBitmap(currentSlot, entry);
        } else if (currentSlot.canvas.hidden) {
          applyStatusPill(currentSlot.pill, 'thumb');
        }
      });
    }
  }

  private applyBitmap(slot: PairSlot, entry: HighResPreview): void {
    const ctx = slot.canvas.getContext('2d');
    if (ctx) {
      slot.canvas.width = entry.width;
      slot.canvas.height = entry.height;
      slot.canvas.style.width = 'auto';
      slot.canvas.style.height = 'auto';
      slot.canvas.style.aspectRatio = `${entry.width} / ${entry.height}`;
      ctx.drawImage(entry.bitmap, 0, 0);
      slot.canvas.hidden = false;
      slot.img.hidden = true;
    }
    applyStatusPill(slot.pill, 'hd', Math.max(entry.width, entry.height));
  }

  private render(): void {
    this.cancelHighRes();
    for (const old of this.slots.values()) {
      old.canvas.width = 0;
      old.canvas.height = 0;
    }
    this.slots.clear();
    this.panX = 0;
    this.panY = 0;

    const pair = this.currentPair();
    this.progress.textContent = t('sp.progress', { i: Math.floor(this.pairIndex / 2) + 1, total: Math.floor(this.files.length / 2), done: this.completed });
    this.images.replaceChildren(...pair.map((file, i) => {
      const card = document.createElement('article');
      const stage = document.createElement('div');
      stage.className = 'kr-series-stage';
      stage.title = t('sp.stageTip');
      const img = document.createElement('img');
      img.className = 'kr-series-img';
      img.src = thumbUrl(file);
      img.alt = file.fileName;
      img.draggable = false;
      const canvas = document.createElement('canvas');
      canvas.className = 'kr-series-hd';
      canvas.hidden = true;
      canvas.setAttribute('aria-label', file.fileName);
      const pill = createStatusPill();
      stage.append(img, canvas, pill);
      this.slots.set(file.id, { img, canvas, pill });

      stage.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        this.dragging = {
          pointer: ev.pointerId,
          startX: ev.clientX,
          startY: ev.clientY,
          x: ev.clientX,
          y: ev.clientY,
          moved: false,
        };
        if (this.zoomed) stage.setPointerCapture(ev.pointerId);
      });
      stage.addEventListener('pointermove', (ev) => {
        const d = this.dragging;
        if (!d || d.pointer !== ev.pointerId || !this.zoomed) return;
        if (Math.hypot(ev.clientX - d.startX, ev.clientY - d.startY) > 4) {
          d.moved = true;
        }
        if (d.moved) {
          this.panX += ev.clientX - d.x;
          this.panY += ev.clientY - d.y;
          d.x = ev.clientX;
          d.y = ev.clientY;
          this.applyTransform();
        }
      });
      const finishPointer = (ev: PointerEvent): void => {
        const d = this.dragging;
        if (!d || d.pointer !== ev.pointerId) return;
        this.dragging = null;
        if (stage.hasPointerCapture(ev.pointerId)) stage.releasePointerCapture(ev.pointerId);
        if (d.moved) {
          this.suppressNextClick = true;
        }
      };
      stage.addEventListener('pointerup', finishPointer);
      stage.addEventListener('pointercancel', finishPointer);
      stage.addEventListener('click', () => {
        if (this.suppressNextClick) {
          this.suppressNextClick = false;
          return;
        }
        this.setZoom(!this.zoomed);
      });

      const name = document.createElement('div'); name.textContent = file.fileName; name.title = file.fileName;
      const marks = document.createElement('small'); marks.textContent = `${file.rating} ★ · ${file.flag === 1 ? t('sp.flagPick') : file.flag === -1 ? t('sp.flagReject') : t('sp.flagNone')}`;
      const button = this.button(t('sp.choose', { i: i + 1 }), () => void this.choose(i));
      card.append(stage, name, marks, button);
      return card;
    }));
    this.message.textContent = t('sp.hint');
    if (this.zoomed) this.ensureHighRes();
    this.applyTransform();
  }

  private async updateFlag(file: FileEntry, flag: number): Promise<void> {
    const result = await api.setFileMarks([file.id], { flag });
    const saved = result.files.find(f => f.id === file.id);
    if (!saved) throw new Error(t('sp.missing', { name: file.fileName }));
    file.flag = saved.flag; file.rating = saved.rating; file.label = saved.label;
    this.host.updated(file);
    if (result.warnings.length) this.host.status(result.warnings.join(' · '), true);
  }

  private async choose(winner: number): Promise<void> {
    if (this.busy) return;
    const first = this.files[this.pairIndex]; const second = this.files[this.pairIndex + 1];
    if (!first || !second) return;
    const chosen = winner === 0 ? first : second;
    const other = winner === 0 ? second : first;
    this.busy = true;
    try {
      await this.updateFlag(chosen, 1);
      if (this.rejectLoser.checked) await this.updateFlag(other, -1);
      this.completed++;
      this.advance(true);
    } catch (err) {
      this.host.status(t('sp.err', { err: String(err) }), true);
      this.message.textContent = t('sp.partial');
    } finally { this.busy = false; }
  }

  private advance(voted: boolean): void {
    if (this.busy && !voted) return;
    this.cancelHighRes();
    if (this.pairIndex + 3 >= this.files.length) {
      this.message.textContent = t('sp.doneMsg', { n: this.completed });
      this.next.disabled = true;
      for (const old of this.slots.values()) {
        old.canvas.width = 0;
        old.canvas.height = 0;
      }
      this.slots.clear();
      this.images.replaceChildren();
      this.progress.textContent = t('sp.doneProg', { n: this.completed });
      return;
    }
    this.pairIndex += 2;
    this.render();
  }
}
