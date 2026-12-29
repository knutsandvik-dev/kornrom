import './negativeRoll.css';
import { invoke } from '@tauri-apps/api/core'; // NEGATIVLAB8J-PREFETCH
import { t } from '../i18n';
import { RAW_EXTENSIONS } from '../library/query';
const RAW_RE = new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i');
export interface RollPhoto { id: number; fileName: string; thumb: string; }
let roll: RollPhoto[] = [];
let rollMetaLabel: string | null = null;
let prefetchTimer = 0;
let prefetchGeneration = 0;
export function setNegativeRoll(files: RollPhoto[], metaLabel?: string | null): void {
  roll = files.filter(f => RAW_RE.test(f.fileName));
  rollMetaLabel = metaLabel ? metaLabel.trim() : null;
}
export function getNegativeRoll(): readonly RollPhoto[] {
  return roll;
}
export function getNegativeRollMeta(): string | null {
  return rollMetaLabel;
}
export function installNegativeRoll(dialog: HTMLDialogElement, activeId?: number, beforeNavigate?: () => Promise<boolean>): void {
  if (activeId === undefined || roll.length < 2) return;
  const index = roll.findIndex(f => f.id === activeId);
  if (index < 0) return;
  const bar = document.createElement('nav'); bar.className = 'kr-neg-roll';
  bar.setAttribute('aria-label', t('nroll.aria'));
  const top = document.createElement('div'); top.className = 'kr-neg-roll-top';
  const prev = document.createElement('button'); prev.type = 'button'; prev.textContent = t('nroll.prev');
  const next = document.createElement('button'); next.type = 'button'; next.textContent = t('nroll.next');
  const count = document.createElement('output'); count.textContent = t('nroll.count', { pos: index + 1, total: roll.length });
  prev.disabled = index === 0; next.disabled = index === roll.length - 1;
  top.append(prev, count, next);
  const strip = document.createElement('div'); strip.className = 'kr-neg-roll-strip';
  let switching = false;
  const choose = async (i: number): Promise<void> => {
    if (i < 0 || i >= roll.length || i === index || switching) return;
    switching = true;
    prev.disabled = true;
    next.disabled = true;
    count.textContent = t('nroll.saving');
    try {
      if (!beforeNavigate || !(await beforeNavigate())) {
        count.textContent = t('nroll.saveAborted');
        return;
      }
      dialog.close();
      window.dispatchEvent(new CustomEvent('kornrom:negative-roll-open', { detail: { id: roll[i].id } }));
    } catch (err) {
      count.textContent = t('nroll.saveErr', { err: String(err) });
    } finally {
      switching = false;
      prev.disabled = index === 0;
      next.disabled = index === roll.length - 1;
    }
  };
  prev.addEventListener('click', () => choose(index - 1));
  next.addEventListener('click', () => choose(index + 1));
  const onRollKey = (ev: KeyboardEvent): void => {
    if (!dialog.open || !dialog.isConnected) return;
    if (ev.defaultPrevented || ev.ctrlKey || ev.metaKey || ev.altKey || ev.shiftKey) return;
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    const target = ev.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    if (dialog.dataset.cropEditing === '1') return;
    if (document.querySelector('dialog:modal')) return;
    const delta = ev.key === 'ArrowRight' ? 1 : -1;
    const dest = index + delta;
    if (dest < 0 || dest >= roll.length) return;
    ev.preventDefault();
    ev.stopPropagation();
    void choose(dest);
  };
  window.addEventListener('keydown', onRollKey);
  dialog.addEventListener('close', () => window.removeEventListener('keydown', onRollKey), { once: true });
  for (let i = Math.max(0,index - 20); i < Math.min(roll.length,index + 21); i++) {
    const f = roll[i];
    const b = document.createElement('button'); b.type = 'button';
    b.className = 'kr-neg-roll-item'; b.title = f.fileName;
    b.setAttribute('aria-label', f.fileName);
    if (i === index) { b.classList.add('active'); b.setAttribute('aria-current','true'); }
    const image = document.createElement('img'); image.src = f.thumb; image.alt = ''; image.loading = 'lazy';
    const label = document.createElement('span'); label.textContent = f.fileName;
    b.append(image,label); b.addEventListener('click', () => choose(i)); strip.append(b);
    if (i === index) requestAnimationFrame(() => b.scrollIntoView({block:'nearest',inline:'center'}));
  }
  bar.append(top,strip);
  dialog.append(bar);
  // Match Negativlab preview size (2400) so the Rust cache key hits and LibRaw uses half-size decoding on 16+ MP RAWs.
  // Cancel any earlier roll prefetch when switching images quickly so LibRaw does not decode skipped frames.
  window.clearTimeout(prefetchTimer);
  const myGen = ++prefetchGeneration;
  const neighbours = [index + 1, index + 2, index - 1, index - 2].filter((i) => i >= 0 && i < roll.length).map((i) => roll[i].id);
  prefetchTimer = window.setTimeout(async () => {
    for (const fileId of neighbours) {
      if (!dialog.open || myGen !== prefetchGeneration) return;
      try { await invoke('prefetch_preview', { fileId, maxSize: 2400 }); } catch { /* best effort */ }
    }
  }, 800);
}
