import { installNegativeHistoryButton } from './negativeHistoryPanel';
/** v4.4 batch TIFF: per-image progress, cancellation between images and safe output. */
import { invoke } from '@tauri-apps/api/core';
import { ask } from '@tauri-apps/plugin-dialog';
import { darkAlert } from '../ui/darkDialogs';
import { RAW_EXTENSIONS } from '../library/query';
import { sanitizeNegativeSettings, type NegativeSettings } from './negativeBatch';
import './negativeBatchExport.css';
export interface BatchFile { id: number; fileName: string }
interface Result { fileId: number; path: string | null; error: string | null; skipped: boolean }
const RAW_RE = new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i');
const isRaw = (f: BatchFile): boolean => RAW_RE.test(f.fileName);

export function openNegativeBatchExport(
  selected: readonly BatchFile[], visible: readonly BatchFile[],
  kr45cAfterExport?: (savedCount: number) => Promise<void>,
): void {
  const dialog = document.createElement('dialog'); dialog.className = 'kr-neg-batch';
  const title = document.createElement('h2'); title.textContent = 'Lagre konverterte negativer';
  const note = document.createElement('p');
  note.textContent = '16-bit TIFF fra original RAW (sRGB-kodet uten ICC-profil). Manuell oppretting og beskjæring matcher forhåndsvisningen.';
  const scope = document.createElement('select'); scope.setAttribute('aria-label', 'Velg bilder');
  scope.add(new Option('Markerte med negativinnstillinger', 'selected'));
  scope.add(new Option('Alle gjennomgåtte i visningen', 'reviewed'));
  if (!selected.some(isRaw)) scope.value = 'reviewed';
  const existing = document.createElement('select'); existing.setAttribute('aria-label', 'Eksisterende kopier');
  existing.add(new Option('Hopp over eksisterende', 'skip'));
  existing.add(new Option('Lag ny kopi', 'copy'));
  const summary = document.createElement('p');
  const kr46dStatus = document.createElement('p');
  kr46dStatus.className = 'kr46d-status';
  kr46dStatus.setAttribute('aria-live', 'polite');
  const kr46dRefresh = document.createElement('button');
  kr46dRefresh.type = 'button';
  kr46dRefresh.textContent = 'Oppdater oversikt';
  let kr46dGen = 0;
  async function kr46dScan(): Promise<void> {
    if (busy) return;
    const myGen = ++kr46dGen;
    kr46dRefresh.disabled = true;
    const files = targets();
    kr46dStatus.textContent = `Kontrollerer ${files.length} negativer…`;
    let ready = 0, untreated = 0, invalid = 0;
    const CONCURRENCY = 8;
    for (let i = 0; i < files.length; i += CONCURRENCY) {
      if (myGen !== kr46dGen) return;
      const batch = files.slice(i, i + CONCURRENCY);
      const outcomes = await Promise.all(batch.map(async (f): Promise<'ready' | 'untreated' | 'invalid'> => {
        try {
          const text = await invoke<string | null>('load_negative_sidecar', { fileId: f.id });
          if (!text) return 'untreated';
          const obj: unknown = JSON.parse(text);
          return obj && typeof obj === 'object' && 'settings' in obj ? 'ready' : 'invalid';
        } catch {
          return 'invalid';
        }
      }));
      if (myGen !== kr46dGen) return;
      for (const o of outcomes) {
        if (o === 'ready') ready++;
        else if (o === 'untreated') untreated++;
        else invalid++;
      }
    }
    kr46dStatus.textContent = `${ready} klare · ${untreated} ubehandlede · ${invalid} ugyldige sidecar. ` +
      'Eksporterte kopier kontrolleres ved lagring.';
    kr46dRefresh.disabled = false;
  }
  kr46dRefresh.addEventListener('click', () => { void kr46dScan(); });
  scope.addEventListener('change', () => { void kr46dScan(); });
  const progress = document.createElement('progress'); progress.max = 1; progress.value = 0;
  progress.style.width = '100%';
  const output = document.createElement('div'); output.className = 'kr-neg-batch-output'; output.setAttribute('aria-live','polite');
  const start = document.createElement('button'); start.type = 'button'; start.textContent = 'Lagre 16-bit TIFF';
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = 'Avbryt'; cancel.disabled = true;
  const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Lukk';
  let busy = false, stop = false;
  const targets = () => [...new Map((scope.value === 'selected' ? selected : visible)
    .filter(isRaw).map(f => [f.id, f])).values()];
  async function readSidecar(fileId: number): Promise<NegativeSettings | null> {
    const text = await invoke<string | null>('load_negative_sidecar', { fileId });
    if (text === null) return null;
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object') throw new Error('Ugyldig sidecar');
    const record = value as Record<string, unknown>;
    if (record.version !== 1 || !record.settings || typeof record.settings !== 'object') {
      throw new Error('Ukjent sidecar-format');
    }
    return sanitizeNegativeSettings(record.settings);
  }
  const update = () => {
    const n = targets().length;
    summary.textContent = `${n} RAW-bilder valgt. Sidecar kontrolleres ved eksport.` + (n > 100 ? ' Maks 100 per kjøring.' : '');
    start.disabled = busy || n === 0 || n > 100;
  };
  scope.addEventListener('change',update);
  close.addEventListener('click',() => { if (!busy) dialog.close(); });
  cancel.addEventListener('click',() => {
    stop = true;
    cancel.disabled = true;
    output.textContent = 'Avbryter …';
    void invoke('cancel_negative_batch_tiff').catch(() => {});
  });
  start.addEventListener('click',async () => {
    const files = targets(); if (busy || files.length < 1 || files.length > 100) return;
    if (!(await ask(`Eksportere ${files.length} gjennomgåtte RAW-negativer som TIFF-kopier? Originalene beholdes.`, { title: 'Eksporter 16-bit TIFF', kind: 'info' }))) return;
    busy = true; stop = false; update(); close.disabled = true; scope.disabled = true; existing.disabled = true;
    cancel.disabled = false; progress.max = files.length; progress.value = 0;
    let saved = 0, skipped = 0, failed = 0;
    const lines: string[] = [];
      let historyId: number | null = null;
      let historyWarning = '';
      try {
        historyId = await invoke<number>('negative_history_begin', {
          startedAt: Math.floor(Date.now()/1000), format: 'tiff16',
          optionsJson: JSON.stringify({ existing: existing.value, scope: scope.value }),
        });
      } catch (err) { historyWarning = `Historikk kunne ikke startes: ${String(err)}`; }
      async function historyRecord(f: BatchFile, status: 'saved'|'skipped'|'failed', path: string | null, error: string | null): Promise<void> {
        if (historyId === null) return;
        try {
          await invoke<void>('negative_history_record', { runId: historyId, fileId: f.id,
            item: { source_path: f.fileName, output_path: path, status, error,
              width: null, height: null, bit_depth: status === 'saved' ? 16 : null } });
        } catch (err) { historyWarning = `Historikkregistrering feilet: ${String(err)}`; }
      }

    for (const f of files) {
      if (stop) break;
      let s: NegativeSettings | null;
      try { s = await readSidecar(f.id); }
      catch (err) {
        const msg = `sidecar kunne ikke leses (${String(err)})`;
        failed++; lines.push(`${f.fileName}: ${msg}`);
        await historyRecord(f, 'failed', null, msg);
        progress.value++; continue;
      }
      if (!s) {
        skipped++; lines.push(`${f.fileName}: mangler negativ-sidecar`);
        await historyRecord(f, 'skipped', null, 'mangler negativ-sidecar');
        progress.value++; continue;
      }
      const item = { fileId:f.id, filmBase:s.filmBase.map(v=>Math.round(v)), rgbMidtones:s.rgbMidtones,
        exposure:s.exposure, gamma:s.gamma, autoBalance:s.autoBalance,
        quarterTurns:s.quarterTurns, mirrorX:s.mirrorX, mirrorY:s.mirrorY,
        straighten:s.straighten, crop:s.crop };
      output.textContent = `${progress.value + 1} / ${files.length}: ${f.fileName}`;
      try {
        const results = await invoke<Result[]>('export_negative_batch_tiff', { items:[item], existing:existing.value });
        const r = results[0];
        if (r?.error === 'Avbrutt av bruker' || stop) {
          if (r?.error === 'Avbrutt av bruker') {
            lines.push(`${f.fileName}: avbrutt`);
            await historyRecord(f, 'skipped', null, 'avbrutt av bruker');
            break;
          }
        }
        if (r?.error || !r?.path) { failed++; lines.push(`${f.fileName}: ${r?.error ?? 'Ukjent feil'}`); }
        else if (r.skipped) skipped++;
        else saved++;
          await historyRecord(f, r?.error || !r?.path ? 'failed' : r.skipped ? 'skipped' : 'saved', r?.path ?? null, r?.error ?? null);
      } catch (err) { failed++; lines.push(`${f.fileName}: ${String(err)}`); await historyRecord(f,'failed',null,String(err)); }
      progress.value++;
    }
      if (historyId !== null) {
        try { await invoke<void>('negative_history_finish', {
          runId: historyId, endedAt: Math.floor(Date.now()/1000), status: stop ? 'cancelled' : (failed > 0 && saved === 0 && skipped === 0) ? 'failed' : 'completed',
        }); } catch (err) { historyWarning = `Historikkavslutning feilet: ${String(err)}`; }
      }
    output.replaceChildren();
    const total = document.createElement('p');
    total.textContent = `${saved} lagret, ${skipped} hoppet over (inkl. manglende sidecar), ${failed} feil${stop ? ', avbrutt' : ''}. Skann bildemappen på nytt for å se TIFF-filene.`;
    output.append(total);
      if (historyWarning) { const warning = document.createElement('p'); warning.textContent = historyWarning; output.append(warning); }
    for (const msg of lines.slice(0,30)) { const p = document.createElement('p'); p.textContent = msg; output.append(p); }
    if (saved > 0 && kr45cAfterExport) {
      try {
        await kr45cAfterExport(saved);
        const info = document.createElement('p');
        info.textContent = 'Biblioteket skannes automatisk. Nye TIFF-miniatyrer vises når skanningen er ferdig.';
        output.append(info);
      } catch (err) {
        const info = document.createElement('p');
        info.textContent = `Automatisk bibliotekoppdatering feilet: ${String(err)}`;
        output.append(info);
      }
    }
    busy = false; close.disabled = false; scope.disabled = false; existing.disabled = false; cancel.disabled = true; update();
  });
  dialog.addEventListener('close',() => dialog.remove());
  dialog.append(title,note,scope,existing,summary,kr46dStatus,kr46dRefresh,progress,start,cancel,close,output);
  document.body.append(dialog); update(); dialog.showModal(); installNegativeHistoryButton(dialog, (names) => {
    if (busy) return false;
    const matches: BatchFile[] = [];
    const missing: string[] = [];
    const ambiguous: string[] = [];
    for (const name of names) {
      const normalized = name.replace(/\\/g, '/').split('/').pop() ?? name;
      const candidates = visible.filter(f => f.fileName === normalized && isRaw(f));
      if (candidates.length === 1) matches.push(candidates[0]);
      else if (!candidates.length) missing.push(normalized);
      else ambiguous.push(normalized);
    }
    if (missing.length || ambiguous.length || !matches.length) {
      void darkAlert('Kan ikke velge feilede negativer', `Kan ikke velge feilede negativer sikkert.\nMangler i gjeldende visning: ${missing.join(', ') || 'ingen'}.\nFlere med samme navn: ${ambiguous.join(', ') || 'ingen'}.\nIngen eksport startet.`);
      return false;
    }
    // Close current dialog before opening a fresh batch selection.
    dialog.close();
    window.setTimeout(() => openNegativeBatchExport(matches, matches, kr45cAfterExport), 0);
    return true;
  }); void kr46dScan();
}
