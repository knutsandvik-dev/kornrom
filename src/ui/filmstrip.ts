import { addNegativeBadge, buildPositiveStemSet } from './negativeStatus';
// Kornrom 31B-2: filmstripe for raskt bildebytte, merking og arbeidsflyt.
import { api, thumbUrl, type FileEntry } from '../api';
import { intlLocale, t } from '../i18n';
import './filmstrip.css';
import './filmstrip33b.css';
import { persistCatalogSetting } from '../util/catalogSettings';
const KEY = 'kornrom.filmstrip.visible.v1';

export interface FilmstripHost {
  files(): FileEntry[];
  current(): FileEntry | null;
  open(file: FileEntry): void;
  changed(file: FileEntry): void;
  status(text: string, error?: boolean): void;
  onContextMenu?(ev: MouseEvent, file: FileEntry, selected: FileEntry[]): void;
  onSelectionChanged?(ids: number[]): void;
}

export class Filmstrip {
  private root = document.createElement('section');
  private track = document.createElement('div');
  private toggle = document.createElement('button');
  private label = document.createElement('span');
  private prev = document.createElement('button');
  private next = document.createElement('button');
  private lastKey = '';
  private busy = false;
  private visible = true;
  private thumbHeight = 84; // TRINN33B
  private readonly selectedIds = new Set<number>();
  private anchorId: number | null = null;

  constructor(container: HTMLElement, private host: FilmstripHost) {
    try { this.visible = localStorage.getItem(KEY) !== '0'; } catch { /* optional */ }
    try { const n = Number(localStorage.getItem('kornrom.filmstrip.height.v1')); if (n >= 60 && n <= 140) this.thumbHeight = n; } catch { /* optional */ }
    this.root.className = 'kr-filmstrip';
    this.root.style.setProperty('--kr-filmstrip-img-height', `${this.thumbHeight}px`);
    this.root.setAttribute('aria-label', 'Filmstripe');
    const header = document.createElement('div'); header.className = 'kr-filmstrip-head';
    this.toggle.type = 'button'; this.toggle.className = 'small';
    this.toggle.addEventListener('click', () => {
      this.visible = !this.visible;
      const v = this.visible ? '1' : '0';
      try { localStorage.setItem(KEY, v); } catch { /* optional */ }
      persistCatalogSetting('filmstrip_visible', v);
      this.sync();
      window.dispatchEvent(new Event('resize'));
    });
    this.label.className = 'kr-filmstrip-count';
    const sizeLabel = document.createElement('label');
    sizeLabel.className = 'kr-filmstrip-size';
    sizeLabel.textContent = t('strip.height');
    const size = document.createElement('input');
    size.type = 'range'; size.min = '60'; size.max = '140'; size.step = '10';
    size.value = String(this.thumbHeight);
    size.setAttribute('aria-label', 'Høyde på filmstripens miniatyrer');
    size.addEventListener('input', () => {
      this.thumbHeight = Number(size.value);
      this.root.style.setProperty('--kr-filmstrip-img-height', `${this.thumbHeight}px`);
      const v = String(this.thumbHeight);
      try { localStorage.setItem('kornrom.filmstrip.height.v1', v); } catch { /* optional */ }
      persistCatalogSetting('filmstrip_height', v);
      window.dispatchEvent(new Event('resize'));
    });
    sizeLabel.append(size);
      this.prev.type = this.next.type = 'button';
      this.prev.textContent = '‹'; this.next.textContent = '›';
      this.prev.title = t('strip.prev'); this.next.title = t('strip.next');
      this.prev.setAttribute('aria-label', 'Forrige bilde');
      this.next.setAttribute('aria-label', 'Neste bilde');
      this.prev.addEventListener('click', () => this.navigate(-1));
      this.next.addEventListener('click', () => this.navigate(1));
      header.append(this.toggle, this.prev, this.next, this.label, sizeLabel);
    this.track.className = 'kr-filmstrip-track';
    this.track.setAttribute('role', 'listbox');
    this.track.setAttribute('aria-label', 'Bilder i gjeldende visning');
    this.root.append(header, this.track);
    container.append(this.root);
    this.sync();
  }

  sync(): void {
    const files = this.host.files();
    const current = this.host.current();
    this.root.hidden = !current;
    if (!current) return;
    this.toggle.textContent = this.visible ? t('strip.hide') : t('strip.show');
    this.toggle.setAttribute('aria-expanded', String(this.visible));
    this.track.hidden = !this.visible;
      const atIndex = files.findIndex(f => f.id === current.id);
      const selCount = this.selectedIds.size;
      this.label.textContent = t('strip.count', {
        pos: atIndex + 1,
        total: files.length.toLocaleString(intlLocale()),
        sel: selCount > 1 ? t('strip.selected', { n: selCount }) : '',
      });
      this.prev.disabled = atIndex <= 0;
      this.next.disabled = atIndex < 0 || atIndex >= files.length - 1;
    if (!this.visible) return;
    // Limit DOM to 80 thumbnails around the current image, even for huge libraries.
    const at = Math.max(0, files.findIndex(f => f.id === current.id));
    const start = Math.max(0, Math.min(at - 35, files.length - 80));
    const shown = files.slice(start, start + 80);
    const key = shown.map(f => `${f.id}:${f.rating}:${f.flag}:${f.hasEdit}`).join('|');
    if (key !== this.lastKey) {
      this.lastKey = key;
      const positiveStems = buildPositiveStemSet(files.map(f => f.fileName));
      this.track.replaceChildren(...shown.map(f => this.card(f, positiveStems)));
    }
    for (const el of this.track.querySelectorAll<HTMLElement>('.kr-filmstrip-item')) {
      const id = Number(el.dataset.id);
      const active = el.dataset.id === String(current.id);
      const isMulti = this.selectedIds.has(id);
      el.classList.toggle('active', active);
      el.classList.toggle('multi-selected', isMulti);
      el.setAttribute('aria-selected', String(active || isMulti));
      if (active && !el.dataset.scrolled) {
        el.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        el.dataset.scrolled = '1';
      }
      if (!active) delete el.dataset.scrolled;
    }
  }

    private navigate(direction: -1 | 1): void {
      const files = this.host.files();
      const at = files.findIndex(f => f.id === this.host.current()?.id);
      const next = files[at + direction];
      if (at >= 0 && next) this.host.open(next);
    }
    private card(file: FileEntry, positiveStems: ReadonlySet<string>): HTMLElement {
    const item = document.createElement('div');
    item.className = 'kr-filmstrip-item'; item.dataset.id = String(file.id);
    item.setAttribute('role', 'option');
    const open = document.createElement('button'); open.type = 'button'; open.className = 'kr-filmstrip-open';
    open.title = file.fileName; open.setAttribute('aria-label', t('strip.open', { name: file.fileName }));
    const img = document.createElement('img'); img.loading = 'lazy'; img.src = thumbUrl(file); img.alt = '';
    const name = document.createElement('span'); name.textContent = file.fileName;
    const photo = document.createElement('span'); photo.className = 'kr-filmstrip-photo';
    const type = document.createElement('span'); type.className = 'kr-filmstrip-type';
    const ext = file.fileName.split('.').pop()?.toUpperCase() ?? '';
    type.textContent = ['CR2','CR3','NEF','RAF','ARW','DNG','ORF','RW2'].includes(ext) ? 'RAW' : ext === 'JPEG' ? 'JPG' : ext;
    const toggleSelect = (id: number, shift: boolean): void => {
      const files = this.host.files();
      if (shift && this.anchorId !== null) {
        const a = files.findIndex(f => f.id === this.anchorId);
        const b = files.findIndex(f => f.id === id);
        if (a >= 0 && b >= 0) {
          const [lo, hi] = a <= b ? [a, b] : [b, a];
          for (let i = lo; i <= hi; i++) this.selectedIds.add(files[i]!.id);
        }
      } else if (this.selectedIds.has(id)) {
        this.selectedIds.delete(id);
      } else {
        this.selectedIds.add(id);
      }
      this.anchorId = id;
      this.host.onSelectionChanged?.([...this.selectedIds]);
      this.sync();
    };
    const check = document.createElement('button');
    check.type = 'button'; check.className = 'kr-filmstrip-check';
    check.textContent = '✓';
    check.title = t('strip.selectTip');
    check.setAttribute('aria-label', `Velg ${file.fileName} for flervalg`);
    check.addEventListener('click', (ev) => { ev.stopPropagation(); toggleSelect(file.id, ev.shiftKey); });
    photo.append(img, type); if (file.hasEdit) { const dot = document.createElement('span'); dot.className = 'kr-filmstrip-edited'; dot.title = t('strip.edited'); dot.setAttribute('aria-label', t('strip.edited')); photo.append(dot); } // UI2B
    open.append(photo, name);
    open.addEventListener('click', (ev) => {
      if (ev.shiftKey || ev.ctrlKey || ev.metaKey) {
        ev.preventDefault();
        toggleSelect(file.id, ev.shiftKey);
        return;
      }
      this.selectedIds.clear();
      this.selectedIds.add(file.id);
      this.anchorId = file.id;
      this.host.onSelectionChanged?.([file.id]);
      this.host.open(file);
    });
    item.addEventListener('contextmenu', (ev) => {
      if (!this.host.onContextMenu) return;
      ev.preventDefault();
      if (!this.selectedIds.has(file.id)) {
        this.selectedIds.clear();
        this.selectedIds.add(file.id);
        this.anchorId = file.id;
        this.host.onSelectionChanged?.([file.id]);
        this.sync();
      }
      const files = this.host.files();
      const selected = [...new Map(files.filter(f => this.selectedIds.has(f.id)).map(f => [f.id, f] as const)).values()];
      this.host.onContextMenu(ev, file, selected);
    });
    const marks = document.createElement('div'); marks.className = 'kr-filmstrip-marks';
    const stars = document.createElement('button'); stars.type = 'button';
    stars.textContent = file.rating > 0 ? `${'★'.repeat(Math.min(5, file.rating))}` : '☆☆☆☆☆';
    stars.title = t('strip.starTip');
    stars.setAttribute('aria-label', `${file.rating} stjerner, klikk for neste nivå`);
    stars.addEventListener('click', () => void this.mark(file, { rating: (file.rating + 1) % 6 }));
    const flag = document.createElement('button'); flag.type = 'button';
    flag.textContent = file.flag === -1 ? '✕' : file.flag === 1 ? '⚑' : '○';
    flag.classList.toggle('picked', file.flag === 1);
    flag.classList.toggle('rejected', file.flag === -1);
    flag.title = t('strip.flagTip');
    flag.setAttribute('aria-label', flag.title);
    flag.addEventListener('click', () => void this.mark(file, { flag: file.flag === 1 ? -1 : file.flag === -1 ? 0 : 1 }));
    marks.append(stars, flag); item.append(open, check, marks);
    void addNegativeBadge(item, file, positiveStems);
    return item;
  }

  private async mark(file: FileEntry, patch: { rating?: number; flag?: number }): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const result = await api.setFileMarks([file.id], patch);
      const saved = result.files.find(f => f.id === file.id);
      if (!saved) throw new Error('Bildet ble ikke funnet.');
      file.rating = saved.rating; file.flag = saved.flag; file.label = saved.label;
      this.host.changed(file);
      this.lastKey = '';
      this.sync();
      if (result.warnings.length) this.host.status(result.warnings.join(' · '), true);
    } catch (err) { this.host.status(`Kunne ikke lagre merking: ${String(err)}`, true); }
    finally { this.busy = false; }
  }
}
