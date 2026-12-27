// Kornrom 34: pairwise photo selection. Flags only; never deletes original files.
import { api, thumbUrl, type FileEntry } from '../api';
import { t } from '../i18n';
import './seriesPicker.css';

export interface SeriesPickerHost {
  files(): FileEntry[];
  selected(): FileEntry | null;
  updated(file: FileEntry): void;
  status(message: string, error?: boolean): void;
}

export class SeriesPicker {
  private readonly dialog = document.createElement('dialog');
  private readonly images = document.createElement('div');
  private readonly progress = document.createElement('span');
  private readonly message = document.createElement('span');
  private readonly rejectLoser = document.createElement('input');
  private readonly next = document.createElement('button');
  private files: FileEntry[] = [];
  private pairIndex = 0;
  private completed = 0;
  private busy = false;

  constructor(private readonly host: SeriesPickerHost) {
    this.dialog.className = 'kr-series-picker';
    this.dialog.setAttribute('aria-label', t('sp.title'));
    const header = document.createElement('header');
    const title = document.createElement('strong'); title.textContent = t('sp.title');
    const close = this.button(t('sp.close'), () => this.close());
    header.append(title, this.progress, close);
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
      if (e.key === 'ArrowRight') { e.preventDefault(); this.advance(false); }
    });
    this.dialog.addEventListener('close', () => { this.files = []; this.busy = false; });
  }

  private button(text: string, fn: () => void): HTMLButtonElement {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
    b.addEventListener('click', fn); return b;
  }

  open(): void {
    if (this.dialog.open) return;
    this.files = [...this.host.files()];
    if (this.files.length < 2) { this.host.status(t('sp.minTwo'), true); return; }
    const selected = this.host.selected();
    const selectedAt = selected ? this.files.findIndex(f => f.id === selected.id) : -1;
    this.pairIndex = selectedAt >= 0 ? Math.min(this.files.length - 2, Math.floor(selectedAt / 2) * 2) : 0;
    this.completed = 0;
    this.next.disabled = false;
    this.rejectLoser.checked = false;
    this.render(); this.dialog.showModal();
  }
  close(): void { if (this.dialog.open) this.dialog.close(); }

  private render(): void {
    const pair = this.files.slice(this.pairIndex, this.pairIndex + 2);
    this.progress.textContent = t('sp.progress', { i: Math.floor(this.pairIndex / 2) + 1, total: Math.floor(this.files.length / 2), done: this.completed });
    this.images.replaceChildren(...pair.map((file, i) => {
      const card = document.createElement('article');
      const img = document.createElement('img'); img.src = thumbUrl(file); img.alt = file.fileName;
      const name = document.createElement('div'); name.textContent = file.fileName; name.title = file.fileName;
      const marks = document.createElement('small'); marks.textContent = `${file.rating} ★ · ${file.flag === 1 ? t('sp.flagPick') : file.flag === -1 ? t('sp.flagReject') : t('sp.flagNone')}`;
      const button = this.button(t('sp.choose', { i: i + 1 }), () => void this.choose(i));
      card.append(img, name, marks, button); return card;
    }));
    this.message.textContent = t('sp.hint');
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
    if (this.pairIndex + 3 >= this.files.length) {
      this.message.textContent = t('sp.doneMsg', { n: this.completed });
      this.next.disabled = true;
      this.images.replaceChildren();
      this.progress.textContent = t('sp.doneProg', { n: this.completed });
      return;
    }
    this.pairIndex += 2;
    this.render();
  }
}
