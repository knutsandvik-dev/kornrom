import './negativeRoll.css';
import { invoke } from '@tauri-apps/api/core'; // NEGATIVLAB8J-PREFETCH
import { RAW_EXTENSIONS } from '../library/query';
const RAW_RE = new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i');
export interface RollPhoto { id: number; fileName: string; thumb: string; }
let roll: RollPhoto[] = [];
export function setNegativeRoll(files: RollPhoto[]): void {
  roll = files.filter(f => RAW_RE.test(f.fileName));
}
export function installNegativeRoll(dialog: HTMLDialogElement, activeId?: number, beforeNavigate?: () => Promise<boolean>): void {
  if (activeId === undefined || roll.length < 2) return;
  const index = roll.findIndex(f => f.id === activeId);
  if (index < 0) return;
  const bar = document.createElement('nav'); bar.className = 'kr-neg-roll';
  bar.setAttribute('aria-label', 'Filmrull');
  const top = document.createElement('div'); top.className = 'kr-neg-roll-top';
  const prev = document.createElement('button'); prev.type = 'button'; prev.textContent = '← Forrige';
  const next = document.createElement('button'); next.type = 'button'; next.textContent = 'Neste →';
  const count = document.createElement('output'); count.textContent = `${index + 1} av ${roll.length} negativer`;
  prev.disabled = index === 0; next.disabled = index === roll.length - 1;
  top.append(prev, count, next);
  const strip = document.createElement('div'); strip.className = 'kr-neg-roll-strip';
  let switching = false;
  const choose = async (i: number): Promise<void> => {
    if (i < 0 || i >= roll.length || i === index || switching) return;
    switching = true;
    prev.disabled = true;
    next.disabled = true;
    count.textContent = 'Lagrer negativinnstillinger…';
    try {
      if (!beforeNavigate || !(await beforeNavigate())) {
        count.textContent = 'Lagring mislyktes – bildebytte avbrutt';
        return;
      }
      dialog.close();
      window.dispatchEvent(new CustomEvent('kornrom:negative-roll-open', { detail: { id: roll[i].id } }));
    } catch (err) {
      count.textContent = `Lagring mislyktes: ${String(err)}`;
    } finally {
      switching = false;
      prev.disabled = index === 0;
      next.disabled = index === roll.length - 1;
    }
  };
  prev.addEventListener('click', () => choose(index - 1));
  next.addEventListener('click', () => choose(index + 1));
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
  // NEGATIVLAB8J-PREFETCH: decode next, then previous negative in the background, after the
  // current one has had a head start. Same size (2800) as Negativlab, so the Rust cache key matches.
  // NEGATIVLAB8K-PREFETCH2: two ahead first, then two back (serial, one decode at a time).
  const neighbours = [index + 1, index + 2, index - 1, index - 2].filter((i) => i >= 0 && i < roll.length).map((i) => roll[i].id);
  window.setTimeout(async () => {
    for (const fileId of neighbours) {
      if (!dialog.open) return;
      try { await invoke('prefetch_preview', { fileId, maxSize: 2800 }); } catch { /* best effort */ }
    }
  }, 800);
}
