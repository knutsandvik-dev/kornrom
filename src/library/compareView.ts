// Trinn 27: sammenlign 2-4 valgte bilder. Viser eksisterende (redigerte) miniatyrer.
// Zoom og panorering er synkronisert. Ingen endring av originalfiler.
import './compareView.css';
import { api, thumbUrl, type FileEntry } from '../api';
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
  canOpenHubReview,
  createReviewCullBar,
  openHubCull,
  openHubPair,
  openHubReview,
  registerComparePeer,
  type ReviewCullSwitchers,
} from './reviewCullHub';

type MarkPatch = { rating?: number; flag?: number };
interface Hooks {
  updated(file: FileEntry): void;
  status(text: string, error?: boolean): void;
  switchers?: ReviewCullSwitchers;
}
const clamp = (n: number, a: number, b: number): number => Math.max(a, Math.min(b, n));
export const MAX_COMPARE = 4;
export function compareSelection(files: readonly FileEntry[]): FileEntry[] {
  const seen = new Set<number>();
  return files.filter(f => { if (seen.has(f.id)) return false; seen.add(f.id); return true; }).slice(0, MAX_COMPARE);
}

interface CardSlot {
  img: HTMLImageElement;
  canvas: HTMLCanvasElement;
  pill: HTMLSpanElement;
}

export class CompareView {
  private readonly dialog = document.createElement('dialog');
  private readonly grid = document.createElement('div');
  private readonly hubSlot = document.createElement('div');
  private readonly summary = document.createElement('span');
  private readonly zoomText = document.createElement('span');
  private readonly highRes = new HighResPreviewCache();
  private readonly slots = new Map<number, CardSlot>();
  private readonly loadingIds = new Set<number>();
  private loadAbort: AbortController | null = null;
  private files: FileEntry[] = [];
  private zoom = 1;
  private x = 0;
  private y = 0;
  private dragging: { pointer: number; x: number; y: number } | null = null;
  private busy = false;

  constructor(private readonly hooks: Hooks) {
    this.dialog.className = 'compare-dialog';
    this.dialog.setAttribute('aria-label', t('cv.title'));
    const header = document.createElement('header');
    const title = document.createElement('strong'); title.textContent = t('cv.title');
    const minus = this.button('−', t('cv.zoomOut'), () => this.setZoom(this.zoom / 1.25));
    const plus = this.button('+', t('cv.zoomIn'), () => this.setZoom(this.zoom * 1.25));
    const fit = this.button(t('cv.fit'), t('cv.fitTip'), () => this.setZoom(1));
    const close = this.button(t('cv.close'), t('cv.closeTip'), () => this.close());
    this.zoomText.className = 'compare-zoom';
    this.hubSlot.className = 'kr-rc-slot';
    header.append(title, this.hubSlot, this.summary, minus, this.zoomText, plus, fit, close);
    this.grid.className = 'compare-grid';
    this.dialog.append(header, this.grid);
    document.body.append(this.dialog);
    this.dialog.addEventListener('close', () => { this.cleanup(); });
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
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLSelectElement) return;
      if (ev.key === '+' || ev.key === '=') { ev.preventDefault(); this.setZoom(this.zoom * 1.25); }
      if (ev.key === '-') { ev.preventDefault(); this.setZoom(this.zoom / 1.25); }
      if (ev.key === '0') { ev.preventDefault(); this.setZoom(1); }
    });
    registerComparePeer({
      open: (files) => this.open(files),
      updated: (f) => this.hooks.updated(f),
      status: (text, err) => this.hooks.status(text, err),
    });
  }

  private refreshHubBar(): void {
    if (this.hooks.switchers) {
      this.hubSlot.replaceChildren(createReviewCullBar('compare', this.hooks.switchers));
      return;
    }
    const canRev = canOpenHubReview();
    const canCull = canOpenHubCull();
    const canPair = canOpenHubPair();
    const hasPeer = canRev || canCull || canPair;
    const handlers: ReviewCullSwitchers = {
      ...(hasPeer ? { compare: () => {} } : {}),
      ...(canRev
        ? {
            review: () => {
              const focus = this.files[0];
              this.close();
              openHubReview(focus);
            },
          }
        : {}),
      ...(canCull
        ? {
            cull: () => {
              const fallback = [...this.files];
              this.close();
              openHubCull({
                files: fallback.length ? () => fallback : undefined,
                updated: (f) => this.hooks.updated(f),
                status: (text, err) => this.hooks.status(text, err),
                compare: (a, b) => this.open([a, b]),
              });
            },
          }
        : {}),
      ...(canPair
        ? {
            pair: () => {
              const focus = this.files[0];
              this.close();
              openHubPair(focus);
            },
          }
        : {}),
    };
    this.hubSlot.replaceChildren(createReviewCullBar('compare', handlers));
  }

  get isOpen(): boolean { return this.dialog.open; }
  open(selected: readonly FileEntry[]): void {
    const files = compareSelection(selected);
    if (files.length < 2) { this.hooks.status(t('cv.minTwo'), true); return; }
    this.cancelHighRes();
    this.files = files;
    this.zoom = 1; this.x = 0; this.y = 0;
    this.summary.textContent = t('cv.summary', { n: files.length, more: selected.length > MAX_COMPARE ? t('cv.moreFour') : '' });
    this.refreshHubBar();
    this.render();
    if (!this.dialog.open) this.dialog.showModal();
    this.transform();
  }
  close(): void {
    if (this.dialog.open) this.dialog.close();
    this.cleanup();
  }

  private cleanup(): void {
    this.dragging = null;
    this.cancelHighRes();
    this.files = [];
    for (const slot of this.slots.values()) {
      slot.canvas.width = 0;
      slot.canvas.height = 0;
    }
    this.slots.clear();
    this.grid.replaceChildren();
    this.highRes.dispose();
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
    if (this.zoom <= 1 || !this.files.length) {
      this.cancelHighRes();
      return;
    }
    if (!this.loadAbort || this.loadAbort.signal.aborted) {
      this.loadAbort = new AbortController();
    }
    const controller = this.loadAbort;
    const signal = controller.signal;
    for (const file of this.files) {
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
        if (signal.aborted || !this.dialog.open || this.zoom <= 1) return;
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

  private applyBitmap(slot: CardSlot, entry: HighResPreview): void {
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

  private button(text: string, title: string, action: () => void): HTMLButtonElement {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text; b.title = title;
    b.addEventListener('click', action); return b;
  }
  private setZoom(z: number): void {
    this.zoom = clamp(z, 1, 8);
    if (this.zoom === 1) {
      this.x = this.y = 0;
      this.cancelHighRes();
    } else {
      this.ensureHighRes();
    }
    this.transform();
  }
  private transform(): void {
    this.zoomText.textContent = t('cv.zoomText', { pct: Math.round(this.zoom * 100) });
    for (const el of this.grid.querySelectorAll<HTMLElement>('.compare-image')) {
      el.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.zoom})`;
    }
  }
  private render(): void {
    this.grid.replaceChildren();
    this.slots.clear();
    this.loadingIds.clear();
    this.grid.style.setProperty('--compare-cols', "2");
    for (const file of this.files) {
      const card = document.createElement('article'); card.className = 'compare-card';
      const stage = document.createElement('div'); stage.className = 'compare-stage';
      stage.style.position = 'relative';
      const img = document.createElement('img'); img.className = 'compare-image'; img.src = thumbUrl(file);
      img.alt = file.fileName; img.draggable = false;
      const canvas = document.createElement('canvas'); canvas.className = 'compare-image'; canvas.hidden = true;
      canvas.setAttribute('aria-label', file.fileName);
      const pill = createStatusPill();
      stage.append(img, canvas, pill);
      this.slots.set(file.id, { img, canvas, pill });
      const footer = document.createElement('footer');
      const name = document.createElement('span'); name.className = 'compare-name'; name.textContent = file.fileName;
      name.title = file.folder ? `${file.folder}/${file.fileName}` : file.fileName;
      const stars = document.createElement('div'); stars.className = 'compare-stars';
      for (let n = 1; n <= 5; n++) {
        const b = this.button('★', t('cv.starsTip', { n }), () => void this.mark(file, { rating: file.rating === n ? 0 : n }));
        b.classList.toggle('active', n <= file.rating);
        b.setAttribute('aria-pressed', String(n <= file.rating));
        stars.append(b);
      }
      const pick = this.button('⚑', t('cv.pickTip'), () => void this.mark(file, { flag: file.flag === 1 ? 0 : 1 }));
      const reject = this.button('✕', t('cv.rejectTip'), () => void this.mark(file, { flag: file.flag === -1 ? 0 : -1 }));
      pick.classList.toggle('active', file.flag === 1);
      pick.setAttribute('aria-pressed', String(file.flag === 1));
      reject.classList.toggle('active', file.flag === -1);
      reject.setAttribute('aria-pressed', String(file.flag === -1));
      footer.append(name, stars, pick, reject);
      card.append(stage, footer); this.grid.append(card);
    }
    if (this.zoom > 1) this.ensureHighRes();
    this.transform();
  }
  private async mark(file: FileEntry, patch: MarkPatch): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const result = await api.setFileMarks([file.id], patch);
      const saved = result.files.find(f => f.id === file.id);
      if (!saved) throw new Error(t('cv.missing'));
      file.rating = saved.rating; file.flag = saved.flag; file.label = saved.label;
      this.hooks.updated(file); this.render();
      if (result.warnings.length) this.hooks.status(result.warnings.join(' · '), true);
    } catch (e) { this.hooks.status(t('cv.saveErr', { err: String(e) }), true); }
    finally { this.busy = false; }
  }
}
