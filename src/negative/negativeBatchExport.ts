import { installNegativeHistoryButton } from './negativeHistoryPanel';
import { getLocale, t } from '../i18n';
/** v4.4 batch TIFF: per-image progress, cancellation between images and safe output. */
import { invoke } from '@tauri-apps/api/core';
import { ask } from '@tauri-apps/plugin-dialog';
import { darkAlert } from '../ui/darkDialogs';
import { RAW_EXTENSIONS } from '../library/query';
import { sanitizeNegativeSettings, type NegativeSettings } from './negativeBatch';
import { getFilmProfileById } from './filmProfileEngine';
import { loadSavedFlatField } from './negativePhysicsState';
import { loadSavedColorCheckerMatrix } from './colorCheckerCalibrate';
import './negativeBatchExport.css';
export interface BatchFile { id: number; fileName: string }
interface Result { fileId: number; path: string | null; error: string | null; skipped: boolean; width?: number | null; height?: number | null }
const RAW_RE = new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i');
const isRaw = (f: BatchFile): boolean => RAW_RE.test(f.fileName);

export function openNegativeBatchExport(
  selected: readonly BatchFile[], visible: readonly BatchFile[],
  kr45cAfterExport?: (savedCount: number) => Promise<void>,
): void {
  const dialog = document.createElement('dialog'); dialog.className = 'kr-neg-batch';
  const loc = getLocale();
  const scopeOnlyText = loc === 'en'
    ? 'RAW Color (Fysikk / Klassisk) only — raster files (JPEG/PNG/TIFF) and B&W/Slide are not yet supported in batch.'
    : loc === 'se'
      ? 'Dušše RAW ivdni (Fysikk / Klassisk) — rasterfiillat (JPEG/PNG/TIFF) ja Č/V/Dias eai vel dorjojuvvo batchas.'
      : 'Kun RAW farge (Fysikk / Klassisk) — rasterfiler (JPEG/PNG/TIFF) og S/H/Dias støttes ikke i batch ennå.';
  const title = document.createElement('h2');
  title.textContent = `${t('nbe.title')} (${loc === 'en' ? 'RAW Color: Fysikk/Klassisk only' : loc === 'se' ? 'Dušše RAW ivdni: Fysikk/Klassisk' : 'Kun RAW farge: Fysikk/Klassisk'})`;
  const note = document.createElement('p');
  note.textContent = `${t('nbe.note')} ${scopeOnlyText}`;
  const scopeNotice = document.createElement('p');
  scopeNotice.setAttribute('role', 'note');
  scopeNotice.style.cssText = 'margin:6px 0 8px;padding:7px 10px;border-radius:6px;border:1px solid rgba(201,162,107,0.4);background:rgba(201,162,107,0.12);color:#f0d7ae;font-size:12px;';
  scopeNotice.textContent = scopeOnlyText;
  const scope = document.createElement('select'); scope.setAttribute('aria-label', t('nbe.scopeAria'));
  scope.add(new Option(t('nbe.scopeSelected'), 'selected'));
  scope.add(new Option(t('nbe.scopeReviewed'), 'reviewed'));
  if (!selected.some(isRaw)) scope.value = 'reviewed';
  const existing = document.createElement('select'); existing.setAttribute('aria-label', t('nbe.existingAria'));
  existing.add(new Option(t('nbe.existingSkip'), 'skip'));
  existing.add(new Option(t('nbe.existingCopy'), 'copy'));
  const summary = document.createElement('p');
  const kr46dStatus = document.createElement('p');
  kr46dStatus.className = 'kr46d-status';
  kr46dStatus.setAttribute('aria-live', 'polite');
  const kr46dRefresh = document.createElement('button');
  kr46dRefresh.type = 'button';
  kr46dRefresh.textContent = t('nbe.refresh');
  let kr46dGen = 0;
  async function kr46dScan(): Promise<void> {
    if (busy) return;
    const myGen = ++kr46dGen;
    kr46dRefresh.disabled = true;
    const files = targets();
    kr46dStatus.textContent = t('nbe.checking', { n: files.length });
    let ready = 0, untreated = 0, invalid = 0, nonClassic = 0;
    const CONCURRENCY = 8;
    for (let i = 0; i < files.length; i += CONCURRENCY) {
      if (myGen !== kr46dGen) return;
      const batch = files.slice(i, i + CONCURRENCY);
      const outcomes = await Promise.all(batch.map(async (f): Promise<'ready' | 'ready-nonclassic' | 'untreated' | 'invalid'> => {
        try {
          const text = await invoke<string | null>('load_negative_sidecar', { fileId: f.id });
          if (!text) return 'untreated';
          const obj: unknown = JSON.parse(text);
          if (!obj || typeof obj !== 'object' || !('settings' in obj)) return 'invalid';
          const s = sanitizeNegativeSettings((obj as { settings: unknown }).settings);
          const isNonClassic =
            s.colorMode === 'bw' || s.colorMode === 'slide' || s.colorMode === 'density' || s.colorMode === 'natural' ||
            s.conversionMode === 'profile' || s.conversionMode === 'calibrated' || s.conversionMode === 'custom' || Boolean(s.rollCheck);
          return isNonClassic ? 'ready-nonclassic' : 'ready';
        } catch {
          return 'invalid';
        }
      }));
      if (myGen !== kr46dGen) return;
      for (const o of outcomes) {
        if (o === 'ready') ready++;
        else if (o === 'ready-nonclassic') { ready++; nonClassic++; }
        else if (o === 'untreated') untreated++;
        else invalid++;
      }
    }
    const base = t('nbe.status', { ready, untreated, invalid });
    kr46dStatus.textContent = nonClassic > 0 ? `${base} ${t('nbe.warnNonClassic', { n: nonClassic })}` : base;
    kr46dRefresh.disabled = false;
  }
  kr46dRefresh.addEventListener('click', () => { void kr46dScan(); });
  scope.addEventListener('change', () => { void kr46dScan(); });
  const progress = document.createElement('progress'); progress.max = 1; progress.value = 0;
  progress.style.width = '100%';
  const output = document.createElement('div'); output.className = 'kr-neg-batch-output'; output.setAttribute('aria-live','polite');
  const start = document.createElement('button'); start.type = 'button'; start.textContent = t('nbe.start');
  const cancel = document.createElement('button'); cancel.type = 'button'; cancel.textContent = t('nbe.cancel'); cancel.disabled = true;
  const close = document.createElement('button'); close.type = 'button'; close.textContent = t('nbe.close');
  let busy = false, stop = false;
  const targets = () => [...new Map((scope.value === 'selected' ? selected : visible)
    .filter(isRaw).map(f => [f.id, f])).values()];
  async function readSidecar(fileId: number): Promise<{ settings: NegativeSettings; rawJson: string } | null> {
    const text = await invoke<string | null>('load_negative_sidecar', { fileId });
    if (text === null) return null;
    const value: unknown = JSON.parse(text);
    if (!value || typeof value !== 'object') throw new Error(t('neg.batch.invalidSidecar'));
    const record = value as Record<string, unknown>;
    if ((record.version !== 1 && record.version !== 2) || !record.settings || typeof record.settings !== 'object') {
      throw new Error(t('neg.batch.unknownSidecar'));
    }
    return { settings: sanitizeNegativeSettings(record.settings), rawJson: text };
  }
  const update = () => {
    const n = targets().length;
    summary.textContent = t('nbe.summary', { n, max: n > 100 ? t('nbe.maxSuffix') : '' });
    start.disabled = busy || n === 0 || n > 100;
  };
  scope.addEventListener('change',update);
  close.addEventListener('click',() => { if (!busy) dialog.close(); });
  cancel.addEventListener('click',() => {
    stop = true;
    cancel.disabled = true;
    output.textContent = t('nbe.cancelling');
    void invoke('cancel_negative_batch_tiff').catch(() => {});
  });
  start.addEventListener('click',async () => {
    const files = targets(); if (busy || files.length < 1 || files.length > 100) return;
    if (!(await ask(t('nbe.confirmMsg', { n: files.length }), { title: t('nbe.confirmTitle'), kind: 'info' }))) return;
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
      } catch (err) { historyWarning = t('neg.batch.historyStartErr', { err: String(err) }); }
      async function historyRecord(
        f: BatchFile, status: 'saved'|'skipped'|'failed', path: string | null, error: string | null,
        dims?: { width?: number | null; height?: number | null }, settingsJson?: string,
      ): Promise<void> {
        if (historyId === null) return;
        try {
          await invoke<void>('negative_history_record', { runId: historyId, fileId: f.id,
            item: { source_path: f.fileName, output_path: path, status, error,
              width: dims?.width ?? null, height: dims?.height ?? null, bit_depth: status === 'saved' ? 16 : null },
            ...(settingsJson ? { settingsJson } : {}) });
        } catch (err) { historyWarning = t('neg.batch.historyRecordErr', { err: String(err) }); }
      }

    for (const f of files) {
      if (stop) break;
      let loaded: { settings: NegativeSettings; rawJson: string } | null;
      try { loaded = await readSidecar(f.id); }
      catch (err) {
        const msg = `${t('neg.batch.invalidSidecar')} (${String(err)})`;
        failed++; lines.push(`${f.fileName}: ${msg}`);
        await historyRecord(f, 'failed', null, msg);
        progress.value++; continue;
      }
      if (!loaded) {
        skipped++; lines.push(`${f.fileName}: ${t('neg.batch.missingSidecar')}`);
        await historyRecord(f, 'skipped', null, t('neg.batch.missingSidecar'));
        progress.value++; continue;
      }
      const s = loaded.settings;
      const isPhysics = s.conversionMode === 'physics';
      const physProf = isPhysics && s.filmProfileId ? getFilmProfileById(s.filmProfileId) : null;
      const savedFf = isPhysics ? loadSavedFlatField() : null;
      const srgbToLin = (v: number): number => {
        const c = Math.max(0, Math.min(1, v / 255));
        return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
      };
      const filmBaseLinear = s.filmBaseLinear ?? (s.filmBase.map(srgbToLin) as [number, number, number]);
      const isIdentityGeo = !s.quarterTurns && !s.mirrorX && !s.mirrorY && Math.abs(s.straighten ?? 0) <= 0.05;
      const item = { fileId:f.id, filmBase:s.filmBase.map(v=>Math.round(v)), rgbMidtones:s.rgbMidtones,
        exposure:s.exposure, gamma:s.gamma, autoBalance:s.autoBalance,
        quarterTurns:s.quarterTurns, mirrorX:s.mirrorX, mirrorY:s.mirrorY,
        straighten:s.straighten, crop:s.crop,
        ...(s.decodeSpace ? { decodeSpace: s.decodeSpace } : {}),
        ...(s.engineVersion !== undefined ? { engineVersion: s.engineVersion } : {}),
        ...(isPhysics ? {
          engine: 'physics',
          filmBaseLinear,
          unmixStrength: s.unmixStrength ?? 0.38,
          stockUnmixMatrix: physProf?.unmixMatrix ?? null,
          channelBalance: typeof s.rawChannelBalance === 'number' ? Math.max(0, Math.min(1, s.rawChannelBalance / 100)) : 0.55,
          flatField: savedFf,
          neutralPair: s.neutralPair ?? null,
          invDLogE: physProf?.invDLogE ?? null,
          lockedAnchors: s.lockedAnchors ?? null,
          shadesOfGrayStrength: typeof s.shadesOfGrayStrength === 'number' ? Math.max(0, Math.min(1, s.shadesOfGrayStrength / 100)) : 0,
          zoneStrength: typeof s.zoneStrength === 'number' ? Math.max(0, Math.min(1, s.zoneStrength / 100)) : 0,
          zoneGrid: s.zoneGrid ?? '5x4',
          baseSource: s.baseSource ?? (s.filmBase.every(v => v >= 254) ? 'none' : 'sampled'),
          region: s.crop && isIdentityGeo ? [s.crop.x, s.crop.y, s.crop.w, s.crop.h] : null,
          colorCheckerMatrix: loadSavedColorCheckerMatrix(),
        } : {}) };
      output.textContent = `${progress.value + 1} / ${files.length}: ${f.fileName}`;
      try {
        const results = await invoke<Result[]>('export_negative_batch_tiff', { items:[item], existing:existing.value });
        const r = results[0];
        if (r?.error === 'Avbrutt av bruker' || stop) {
          if (r?.error === 'Avbrutt av bruker') {
            lines.push(`${f.fileName}: ${t('neg.batch.cancelled')}`);
            await historyRecord(f, 'skipped', null, t('neg.batch.cancelled'), undefined, loaded.rawJson);
            break;
          }
        }
        if (r?.error || !r?.path) { failed++; lines.push(`${f.fileName}: ${r?.error ?? t('neg.batch.unknownErr')}`); }
        else if (r.skipped) skipped++;
        else saved++;
          await historyRecord(
            f,
            r?.error || !r?.path ? 'failed' : r.skipped ? 'skipped' : 'saved',
            r?.path ?? null,
            r?.error ?? null,
            { width: r?.width ?? null, height: r?.height ?? null },
            loaded.rawJson,
          );
      } catch (err) { failed++; lines.push(`${f.fileName}: ${String(err)}`); await historyRecord(f,'failed',null,String(err), undefined, loaded.rawJson); }
      progress.value++;
    }
      if (historyId !== null) {
        try { await invoke<void>('negative_history_finish', {
          runId: historyId, endedAt: Math.floor(Date.now()/1000), status: stop ? 'cancelled' : (failed > 0 && saved === 0 && skipped === 0) ? 'failed' : 'completed',
        }); } catch (err) { historyWarning = t('neg.batch.historyFinishErr', { err: String(err) }); }
      }
    output.replaceChildren();
    const total = document.createElement('p');
    total.textContent = t('nbe.doneSummary', { saved, skipped, failed, aborted: stop ? t('nbe.abortedSuffix') : '' });
    output.append(total);
      if (historyWarning) { const warning = document.createElement('p'); warning.textContent = historyWarning; output.append(warning); }
    for (const msg of lines.slice(0,30)) { const p = document.createElement('p'); p.textContent = msg; output.append(p); }
    if (saved > 0 && kr45cAfterExport) {
      try {
        await kr45cAfterExport(saved);
        const info = document.createElement('p');
        info.textContent = t('nbe.rescanInfo');
        output.append(info);
      } catch (err) {
        const info = document.createElement('p');
        info.textContent = t('nbe.rescanFail', { err: String(err) });
        output.append(info);
      }
    }
    busy = false; close.disabled = false; scope.disabled = false; existing.disabled = false; cancel.disabled = true; update();
  });
  dialog.addEventListener('close',() => dialog.remove());
  dialog.append(title,note,scopeNotice,scope,existing,summary,kr46dStatus,kr46dRefresh,progress,start,cancel,close,output);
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
      void darkAlert(
        t('neg.batch.retryUnsafeTitle'),
        t('neg.batch.retryUnsafeBody', {
          missing: missing.join(', ') || t('neg.batch.none'),
          ambiguous: ambiguous.join(', ') || t('neg.batch.none'),
        }),
      );
      return false;
    }
    // Close current dialog before opening a fresh batch selection.
    dialog.close();
    window.setTimeout(() => openNegativeBatchExport(matches, matches, kr45cAfterExport), 0);
    return true;
  }); void kr46dScan();
}
