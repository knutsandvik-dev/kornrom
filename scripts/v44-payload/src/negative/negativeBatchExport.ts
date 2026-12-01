/** v4.4 batch TIFF: per-image progress, cancellation between images and safe output. */
import { invoke } from '@tauri-apps/api/core';
import { getNegativeSettings } from './negativeBatch';
import './negativeBatchExport.css';
export interface BatchFile { id: number; fileName: string }
interface Result { fileId: number; path: string | null; error: string | null; skipped: boolean }
const isRaw = (f: BatchFile): boolean => /\.(arw|cr2|cr3|raf|dng)$/i.test(f.fileName);

export function openNegativeBatchExport(selected: readonly BatchFile[], visible: readonly BatchFile[]): void {
  const dialog = document.createElement('dialog'); dialog.className = 'kr-neg-batch';
  const title = document.createElement('h2'); title.textContent = 'Lagre konverterte negativer';
  const note = document.createElement('p');
  note.textContent = '16-bit TIFF fra original RAW. Farger kan avvike noe fra 8-bit PNG. Manuell oppretting i vilkårlig vinkel støttes ikke ennå.';
  const scope = document.createElement('select'); scope.setAttribute('aria-label', 'Velg bilder');
  scope.add(new Option('Markerte med negativinnstillinger', 'selected'));
  scope.add(new Option('Alle gjennomgåtte i visningen', 'reviewed'));
  if (!selected.some(isRaw)) scope.value = 'reviewed';
  const existing = document.createElement('select'); existing.setAttribute('aria-label', 'Eksisterende kopier');
  existing.add(new Option('Hopp over eksisterende', 'skip'));
  existing.add(new Option('Lag ny kopi', 'copy'));
  const summary = document.createElement('p');
  const progress = document.createElement('progress'); progress.max = 1; progress.value = 0;
  progress.style.width = '100%';
  const output = document.createElement('div'); output.className = 'kr-neg-batch-output'; output.setAttribute('aria-live','polite');
  const start = document.createElement('button'); start.type = 'button'; start.textContent = 'Lagre 16-bit TIFF';
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Avbryt'; cancel.disabled = true;
  const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Lukk';
  let busy = false, stop = false;
  const targets = () => [...new Map((scope.value === 'selected' ? selected : visible)
    .filter(isRaw).filter(f => getNegativeSettings(f.id) !== null).map(f => [f.id, f])).values()];
  const update = () => {
    const n = targets().length;
    summary.textContent = `${n} gjennomgåtte RAW-bilder klare.` + (n > 100 ? ' Maks 100 per kjøring.' : '');
    start.disabled = busy || n === 0 || n > 100;
  };
  scope.addEventListener('change',update);
  close.addEventListener('click',() => { if (!busy) dialog.close(); });
  cancel.addEventListener('click',() => { stop = true; cancel.disabled = true; output.textContent = 'Avbryter etter gjeldende bilde…'; });
  start.addEventListener('click',async () => {
    const files = targets(); if (busy || files.length < 1 || files.length > 100) return;
    if (!window.confirm(`Eksportere ${files.length} gjennomgåtte RAW-negativer som TIFF-kopier? Originalene beholdes.`)) return;
    busy = true; stop = false; update(); close.disabled = true; scope.disabled = true; existing.disabled = true;
    cancel.disabled = false; progress.max = files.length; progress.value = 0;
    let saved = 0, skipped = 0, failed = 0;
    const lines: string[] = [];
    for (const f of files) {
      if (stop) break;
      const s = getNegativeSettings(f.id);
      if (!s) { skipped++; progress.value++; continue; }
      const item = { fileId:f.id, filmBase:s.filmBase.map(v=>Math.round(v)), rgbMidtones:s.rgbMidtones,
        exposure:s.exposure, gamma:s.gamma, autoBalance:s.autoBalance,
        quarterTurns:s.quarterTurns, mirrorX:s.mirrorX, mirrorY:s.mirrorY,
        straighten:s.straighten, crop:s.crop };
      output.textContent = `${progress.value + 1} / ${files.length}: ${f.fileName}`;
      try {
        const results = await invoke<Result[]>('export_negative_batch_tiff', { items:[item], existing:existing.value });
        const r = results[0];
        if (r?.error || !r?.path) { failed++; lines.push(`${f.fileName}: ${r?.error ?? 'Ukjent feil'}`); }
        else if (r.skipped) skipped++;
        else saved++;
      } catch (err) { failed++; lines.push(`${f.fileName}: ${String(err)}`); }
      progress.value++;
    }
    output.replaceChildren();
    const total = document.createElement('p');
    total.textContent = `${saved} lagret, ${skipped} hoppet over, ${failed} feil${stop ? ', avbrutt' : ''}. Skann bildemappen på nytt for å se TIFF-filene.`;
    output.append(total);
    for (const msg of lines.slice(0,30)) { const p = document.createElement('p'); p.textContent = msg; output.append(p); }
    busy = false; close.disabled = false; scope.disabled = false; existing.disabled = false; cancel.disabled = true; update();
  });
  dialog.addEventListener('close',() => dialog.remove());
  dialog.append(title,note,scope,existing,summary,progress,start,cancel,close,output);
  document.body.append(dialog); update(); dialog.showModal();
}
