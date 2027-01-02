import { getNegativeRoll, getNegativeRollMeta, installNegativeRoll } from './negativeRoll';
import {
  getNegativeLibraryCopyFormat,
  invalidateRollFrameSettingsCache,
  loadRollFrameSettings,
  type NegativeLibraryCopyFormat,
  primeRollFrameSettingsCache,
  saveHeadlessPositiveCopyToLibrary,
  saveRenderedBlobToLibrary,
  setNegativeLibraryCopyFormat,
} from './negativeRollPreview';
import {
  buildDownsampledPreviewBuffers,
  canvasToPngBlob as sharedCanvasToPngBlob,
  computeAutoCropRect,
  computeFullGeometryTransform,
  computeGeometryOutputMatrix,
  computeNegativeReadiness,
  computeToneAnalysisRegion,
  convertNegative,
  createGeometryWorkSurface,
  decodeHalfFloatPreview,
  FAST_PREVIEW_MAX_SIDE,
  isRawNegativeFileName,
  MAX_COPY_LONG_EDGE,
  MAX_COPY_PIXELS,
  profileRoiFromGeometry,
  readProfileChannelBalance,
  renderGeometryAndCropToCanvas,
  renderPositiveImageData,
  sampleBase,
} from './negativePipelineCore';
export {
  buildDownsampledPreviewBuffers,
  computeFullGeometryTransform,
  computeGeometryOutputMatrix,
  computeTransformedRoiRect,
  convertNegative,
  createGeometryWorkSurface,
  decodeHalfFloatPreview,
  FAST_PREVIEW_MAX_SIDE,
  getSharedSrgbLut,
  isRawNegativeFileName,
  mapTransformedPointToSource,
  sampleBase,
} from './negativePipelineCore';
import { enqueueNegativeSave, type SaveProgressFn } from './negativeSaveQueue';
import { applyLookToRollSidecars } from './negativeSidecarBatch';
import { getAppConfig, thumbUrlById } from '../api';
import { openNegativeBatchExport } from './negativeBatchExport';
import { getLocale, t } from '../i18n';
import { analyzeNegativeInput } from './negativeAnalysis';
import { applyHealSpots } from './negativeHeal';
import { createHealPanel } from './negativeHealUi';
import { renderNegativeHistoryList } from './negativeHistoryUi';
import { convertBwNegative, convertSlidePositive } from './negativeToneModes';
import { openTestSamplesDialog } from './testSamplesDialog';
// Kornrom: experimental color negative conversion MVP.
// Standalone dialog for scanned JPEG/PNG/WebP negatives. Non-destructive.
import './negativeConverter.css';
import '../develop/spotHealUi.css';
import { syncNegativeNumericInputs } from './negativeNumericInputs'; // NEGATIVLAB8M-NUMERIC
import { balancePositive, computeInscribedRect, estimateBalance, estimateStraighten, type Geometry } from './negativeV2';
import './negativeV2.css';
import './negativeCrop.css';
import './negativeCrop31.css';
import { installNegativeLabLayout, type NegativeLabLayoutHandle } from './negativeLabLayout';
import {
  countActiveAdvancedOverrides,
  isLegacyColorMotor,
  isLegacyConversionMode,
  shouldShowStockProfileControls,
  upgradeSettingsToPhysicsV2,
} from './negativeSettings';
export {
  countActiveAdvancedOverrides,
  isLegacyColorMotor,
  isLegacyConversionMode,
  resolveFilmTypeTab,
  shouldShowStockProfileControls,
  upgradeSettingsToPhysicsV2,
} from './negativeSettings';
import { invoke } from '@tauri-apps/api/core';
import { adjustRgbMidtones, type RGBShift } from './negativeCurves';
import { naturalPositive } from './negativeNatural'; // NEGATIVLAB6-NATURAL
import { convertDensityNegative } from './negativeDensity'; // NEGATIVLAB6B-DENSITY
import { tuneDensityColor } from './negativeColor6D'; // NEGATIVLAB6D-COLOR
import { applyRollProfile } from './negativeRollProfile'; // NEGATIVLAB8E-ROLL
import { clearReferenceProfile, convertLinearNegativeToneBalanced, hasReferenceProfile, isReferenceProfileEnabled, learnReferencePairNow, referenceProfileCount, removeReferencePairAt, requestReferenceLearning, setReferenceProfileEnabled, type LinearAnalysisRegion, type LinearRgb } from './negativeLinear'; // NEGATIVLAB7B-LINEAR + 7D
import { copyRollFilmBase, copyScopedRollFilmBase, getScopedRollFilmBase } from './negativeRollFilmBase';
import { darkConfirm, darkPrompt } from '../ui/darkDialogs';
const ask = (message: string, opts?: { title?: string; kind?: string }): Promise<boolean> =>
  darkConfirm(opts?.title ?? t('mode.negative'), message, { danger: opts?.kind === 'warning' });
import { copyNegativeSettings, getCopiedNegativeSettings, getNegativeSettings, sanitizeNegativeSettings, type NegativeColorMode, type NegativeConversionMode, type NegativeSettings } from './negativeBatch';
import {
  BUILTIN_FILM_PRESETS,
  deleteUserFilmPreset,
  extractPresetValues,
  getAllFilmPresets,
  loadUserFilmPresets,
  saveUserFilmPreset,
  type FilmPresetValues,
} from './negativePresets';
import { detectFrame, insetRect, type CropRect } from './negativeCrop';
import { CROP_ASPECTS, fitAspectInRect, populateAspectSelect } from '../develop/cropAspects';
import { analyzeFilmFrame } from './negativeFrame'; // NEGATIVLAB8L-V4
import { FILM_STOCK_CATALOG } from './filmStocks';
import { inferColorModeFromRoll, inferFilmStockFromMeta } from './negativeRollMode';
import { estimateFilmBaseFromRebate, sampleManualFilmBaseLinear, type FilmBaseClass } from './baseClassifier';
import { readFilmEdgeFromImage } from './filmEdgeReader';
import {
  convertWithFilmProfile,
  getFilmProfileById,
  getFilmProfileForPreset,
} from './filmProfileEngine';
import { drawRectWithAspect, isLikelyAlreadyPositive, isUnmeasuredFilmBase, resizeRectWithAspect, safeAutoBalanceMargin, trimRectByEdgePercent } from './negativeSafety';
import { buildFlatFieldGrid, convertNegativePhysics, type FlatFieldGrid, type LockedDensityAnchors, type Matrix3x3, type NeutralPointPair, type PhysicsBaseSource } from './negativePhysics';
import type { ZoneAnalysisResult } from './negativeZones';
import { loadSavedColorCheckerMatrix, sampleColorCheckerPatches, sampleColorCheckerPatchesLinear, saveColorCheckerMatrix, solveColorCheckerMatrix, type Point2D } from './colorCheckerCalibrate';
import { isValidNeutralPair, loadSavedFlatField, saveFlatField } from './negativePhysicsState';
import {
  addSelfCalibrationSample,
  analyzeReferenceImage,
  clearSelfCalibrationSamples,
  computeSelfCalibrationSummary,
  getSelfCalibrationSamples,
  removeSelfCalibrationSample,
} from './selfCalibration';

import { api } from '../api';
import { EditHistory } from '../develop/history';
import { parsePreview } from '../develop/previewData';
import { parseQuick } from '../develop/quickPreview';

type RGB = [number, number, number];

export interface NegativeOpenOptions {
  /** Forvalgt modus når bildet ikke har lagrede sidecar-innstillinger ennå (arvet fra filmrull). */
  initialMode?: NegativeColorMode;
  /** Åpne direkte fra en ferdiglastet Blob (f.eks. innebygd demonegativ eller --open-negative). */
  initialBlob?: { blob: Blob; fileName: string };
}

export const FAST_SETTLE_MS = 140;
/**
 * PERF-07: Negative Lab preview long edge. Must equal `PREVIEW_SIZE` in `develop/editor.ts` (2048) so
 * switching Editor <-> Negative Lab hits the Rust `PreviewLoader` cache (same fileId/maxSize/raw params)
 * instead of decoding the RAW twice. 2048 still lets LibRaw use half-size decoding on 16+ MP RAWs.
 */
export const NEGATIVE_PREVIEW_SIZE = 2048;

export interface FastSettleScheduler {
  schedule: (fast?: boolean) => void;
  settleNow: () => boolean;
  cancel: () => void;
  isFastPending: () => boolean;
}

export function createFastSettleScheduler(opts: {
  onRender: (fast: boolean) => void;
  normalDebounceMs?: number;
  fastThrottleMs?: number;
  settleMs?: number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}): FastSettleScheduler {
  const normalMs = opts.normalDebounceMs ?? 35;
  const fastMs = opts.fastThrottleMs ?? 25;
  const settleMs = opts.settleMs ?? FAST_SETTLE_MS;
  const setTimer = opts.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number);
  const clearTimer = opts.clearTimer ?? ((id) => { globalThis.clearTimeout(id); });
  let jobId = 0;
  let settleId = 0;
  let interacting = false;
  let lastFast = false;

  return {
    schedule(fast = false): void {
      if (!fast) {
        if (settleId) { clearTimer(settleId); settleId = 0; }
        if (jobId) { clearTimer(jobId); jobId = 0; }
        interacting = false;
        jobId = setTimer(() => {
          jobId = 0;
          lastFast = false;
          opts.onRender(false);
        }, normalMs);
        return;
      }
      interacting = true;
      if (settleId) clearTimer(settleId);
      settleId = setTimer(() => {
        settleId = 0;
        if (jobId) { clearTimer(jobId); jobId = 0; }
        interacting = false;
        lastFast = false;
        opts.onRender(false);
      }, settleMs);
      if (!jobId) {
        jobId = setTimer(() => {
          jobId = 0;
          if (!interacting) return;
          lastFast = true;
          opts.onRender(true);
        }, fastMs);
      }
    },
    settleNow(): boolean {
      if (!interacting && !settleId && !lastFast) return false;
      if (settleId) { clearTimer(settleId); settleId = 0; }
      if (jobId) { clearTimer(jobId); jobId = 0; }
      interacting = false;
      lastFast = false;
      opts.onRender(false);
      return true;
    },
    cancel(): void {
      if (settleId) { clearTimer(settleId); settleId = 0; }
      if (jobId) { clearTimer(jobId); jobId = 0; }
      interacting = false;
      lastFast = false;
    },
    isFastPending(): boolean {
      return interacting || settleId !== 0 || lastFast;
    },
  };
}

export interface NegativeSaveGuard {
  writeSidecar: () => Promise<void>;
  flushActive: () => Promise<void>;
  flushBeforeNavigate: (forceWriteForRoll?: boolean) => Promise<boolean>;
  markEdited: () => void;
  markSavedOrExported: () => void;
  resetClean: () => void;
  dispose: () => void;
  isNonRawDirty: () => boolean;
  isSidecarDirty: () => boolean;
}

export function createNegativeSaveGuard(opts: {
  getRaw: () => { fileId: number; fileName: string } | undefined;
  hasSource: () => boolean;
  isDialogOpen: () => boolean;
  isApplyingStored: () => boolean;
  isSidecarEnabled: () => boolean;
  getSidecarLoadError: () => unknown;
  serializePayload: () => string;
  saveSidecarIpc: (fileId: number, json: string) => Promise<void>;
  onSidecarStatus: (state: 'pending' | 'saving' | 'saved' | 'cantSave' | 'error', err?: unknown) => void;
  confirmSidecarFailure: (err: unknown) => Promise<boolean>;
  confirmNonRawDiscard: () => Promise<boolean>;
  debounceMs?: number;
  setTimer?: (fn: () => void, ms: number) => number;
  clearTimer?: (id: number) => void;
}): NegativeSaveGuard {
  const debounceMs = opts.debounceMs ?? 900;
  const setTimer = opts.setTimer ?? ((fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number);
  const clearTimer = opts.clearTimer ?? ((id) => { globalThis.clearTimeout(id); });
  let sidecarTimer = 0;
  let sidecarQueue: Promise<void> = Promise.resolve();
  let sidecarInFlight = 0;
  let sidecarError: unknown = null;
  let sidecarDirty = false;
  let sidecarGen = 0;
  let nonRawDirty = false;

  const writeSidecar = (): Promise<void> => {
    const raw = opts.getRaw();
    if (!raw || !opts.hasSource() || !opts.isSidecarEnabled() || opts.isApplyingStored()) {
      return Promise.resolve();
    }
    const fileId = raw.fileId;
    const gen = sidecarGen;
    const json = opts.serializePayload();
    opts.onSidecarStatus('saving');
    const performSave = async (): Promise<void> => {
      await opts.saveSidecarIpc(fileId, json);
      sidecarError = null;
      if (gen === sidecarGen) sidecarDirty = false;
      opts.onSidecarStatus('saved');
    };
    const onSaveError = (err: unknown): never => {
      sidecarError = err;
      opts.onSidecarStatus('error', err);
      throw err;
    };
    sidecarInFlight++;
    // Dispatch IPC synchronously when no earlier write is in flight (critical for pagehide/beforeunload).
    const job = (sidecarInFlight === 1
      ? performSave().catch(onSaveError)
      : sidecarQueue.catch(() => {}).then(performSave).catch(onSaveError)
    ).finally(() => {
      sidecarInFlight--;
    });
    sidecarQueue = job;
    return job;
  };

  return {
    writeSidecar,
    flushActive(): Promise<void> {
      if (!opts.isDialogOpen() || !opts.getRaw()) return Promise.resolve();
      if (sidecarTimer) {
        clearTimer(sidecarTimer);
        sidecarTimer = 0;
        return writeSidecar().catch(() => {});
      }
      if (sidecarDirty || sidecarError !== null) {
        return writeSidecar().catch(() => {});
      }
      return sidecarQueue.catch(() => {});
    },
    async flushBeforeNavigate(forceWriteForRoll = false): Promise<boolean> {
      if (sidecarTimer) {
        clearTimer(sidecarTimer);
        sidecarTimer = 0;
      }
      if (!opts.hasSource()) return true;
      const raw = opts.getRaw();
      if (!raw) {
        if (!nonRawDirty) return true;
        const discard = await opts.confirmNonRawDiscard();
        if (discard) nonRawDirty = false;
        return discard;
      }
      if (opts.isApplyingStored()) return true;
      if (!opts.isSidecarEnabled()) {
        opts.onSidecarStatus('cantSave');
        if (!sidecarDirty) return true;
        const discard = await opts.confirmSidecarFailure(opts.getSidecarLoadError());
        if (discard) sidecarDirty = false;
        return discard;
      }
      const needsWrite = forceWriteForRoll || sidecarDirty || sidecarError !== null;
      if (!needsWrite && sidecarInFlight === 0) return true;
      try {
        if (needsWrite) await writeSidecar();
        else await sidecarQueue;
        if (sidecarError === null) return true;
      } catch (err) {
        sidecarError = err;
      }
      return opts.confirmSidecarFailure(sidecarError);
    },
    markEdited(): void {
      if (!opts.hasSource() || opts.isApplyingStored()) return;
      if (!opts.getRaw()) {
        nonRawDirty = true;
        return;
      }
      sidecarGen++;
      sidecarDirty = true;
      if (opts.isSidecarEnabled()) {
        if (sidecarTimer) clearTimer(sidecarTimer);
        opts.onSidecarStatus('pending');
        sidecarTimer = setTimer(() => {
          sidecarTimer = 0;
          void writeSidecar().catch(() => {});
        }, debounceMs);
      }
    },
    markSavedOrExported(): void {
      nonRawDirty = false;
    },
    resetClean(): void {
      if (sidecarTimer) {
        clearTimer(sidecarTimer);
        sidecarTimer = 0;
      }
      sidecarDirty = false;
      nonRawDirty = false;
      sidecarError = null;
    },
    dispose(): void {
      if (sidecarTimer) {
        clearTimer(sidecarTimer);
        sidecarTimer = 0;
      }
    },
    isNonRawDirty: () => nonRawDirty,
    isSidecarDirty: () => sidecarDirty,
  };
}

let activeOpenSidecarFlusher: (() => Promise<void>) | null = null;

/**
 * Best-effort flush of any active Negative Lab `sidecarTimer` via `writeSidecar()`
 * when `#kr-negative-dialog[open]` is open and a library item (`raw`) is active (`REL-04`).
 */
export function flushOpenNegativeSidecar(): Promise<void> {
  if (typeof document === 'undefined' || !activeOpenSidecarFlusher) return Promise.resolve();
  const existing = document.getElementById('kr-negative-dialog') as HTMLDialogElement | null;
  if (!existing?.open) return Promise.resolve();
  return activeOpenSidecarFlusher();
}

function confirmSidecarWriteFailure(err: unknown): Promise<boolean> {
  const loc = getLocale();
  const detail = err ? `\n\n(${String(err)})` : '';
  if (loc === 'en') {
    return darkConfirm(
      'Could not save settings',
      `Negative settings could not be saved to the sidecar file.${detail}\n\nDiscard unsaved changes anyway?`,
      { danger: true, confirmLabel: 'Discard changes', cancelLabel: t('action.cancel') },
    );
  }
  if (loc === 'se') {
    return darkConfirm(
      'Ii sáhttán vurket heivehusaid',
      `Negatiivaheivehusaid ii sáhttán vurket sidecar-fiilii.${detail}\n\nHáliidatgo hilgut vurkakeahtes rievdadusaid liikká?`,
      { danger: true, confirmLabel: 'Hilggo rievdadusaid', cancelLabel: t('action.cancel') },
    );
  }
  return darkConfirm(
    'Kunne ikke lagre innstillinger',
    `Negativinnstillingene kunne ikke lagres til sidecar-filen.${detail}\n\nVil du forkaste ulagrede endringer og lukke likevel?`,
    { danger: true, confirmLabel: 'Forkast endringer', cancelLabel: t('action.cancel') },
  );
}

function confirmUnsavedNonRawDiscard(): Promise<boolean> {
  const loc = getLocale();
  if (loc === 'en') {
    return darkConfirm(
      'Unsaved changes',
      'This image has no sidecar file. Your adjustments will be lost unless you use "Export PNG" or "Save copy in library". Discard unsaved work?',
      { danger: true, confirmLabel: 'Discard changes', cancelLabel: t('action.cancel') },
    );
  }
  if (loc === 'se') {
    return darkConfirm(
      'Vurkakeahtes rievdadusat',
      'Dán govas ii leat sidecar-fiila. Rievdadusat jávket jos it geavat «Eksporter PNG» dahje «Vurke kopiija bibliotehkii». Hilgut vurkakeahtes barggu?',
      { danger: true, confirmLabel: 'Hilggo rievdadusaid', cancelLabel: t('action.cancel') },
    );
  }
  return darkConfirm(
    'Ulagrede endringer',
    'Dette bildet har ingen sidecar-fil. Endringene går tapt hvis du lukker uten å bruke «Eksporter PNG» eller «Lagre kopi i bibliotek». Forkaste ulagret arbeid?',
    { danger: true, confirmLabel: 'Forkast endringer', cancelLabel: t('action.cancel') },
  );
}

export function openNegativeConverterFromArw(fileId: number, fileName: string, opts?: NegativeOpenOptions): void {
  openNegativeConverter({ fileId, fileName }, opts);
}

export function closeNegativeConverter(): void {
  const existing = document.getElementById('kr-negative-dialog') as HTMLDialogElement | null;
  if (existing?.open) {
    void flushOpenNegativeSidecar();
    existing.close();
  }
}

export function openNegativeConverter(raw?: { fileId: number; fileName: string }, opts?: NegativeOpenOptions): void {
  const old = document.getElementById('kr-negative-dialog') as HTMLDialogElement | null;
  if (old) {
    if (old.open) {
      void flushOpenNegativeSidecar();
      old.close();
    }
    old.remove();
  }
  const dialog = document.createElement('dialog');
  dialog.id = 'kr-negative-dialog';
  dialog.tabIndex = -1;
  const heading = document.createElement('h2');
  const rollMeta = getNegativeRollMeta();
  heading.textContent = rollMeta ? t('neg.titleRoll', { meta: rollMeta }) : t('neg.title');
  const info = document.createElement('p'); info.textContent = t('neg.info');
  const positiveBanner = document.createElement('div');
  positiveBanner.className = 'kr-neg-positive-warn';
  positiveBanner.setAttribute('role', 'alert');
  positiveBanner.hidden = true;
  positiveBanner.style.cssText = 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;padding:8px 12px;margin:4px 0 6px;border-radius:6px;border:1px solid rgba(204,160,102,0.55);background:rgba(204,160,102,0.12);font-size:12px;line-height:1.4;color:var(--fg,#f2f0ec);';
  const positiveWarnText = document.createElement('span');
  const switchSlideBtn = document.createElement('button');
  switchSlideBtn.type = 'button';
  switchSlideBtn.textContent = t('neg.switchToSlide');
  positiveBanner.append(positiveWarnText, switchSlideBtn);
  const updatePositiveBanner = (name: string): void => {
    if (!source || colorMode.value === 'slide') {
      positiveBanner.hidden = true;
      return;
    }
    const res = isLikelyAlreadyPositive(name, source, { baseClass: activeBaseClass });
    if (!res.likely) {
      positiveBanner.hidden = true;
      return;
    }
    positiveWarnText.textContent = res.reason === 'filename'
      ? t('neg.warnPositiveFile', { name })
      : t('neg.warnPositivePixels');
    positiveBanner.hidden = false;
  };
  switchSlideBtn.addEventListener('click', () => {
    colorMode.value = 'slide';
    activeConversionMode = 'auto';
    activeFilmProfileId = undefined;
    rollCheck.checked = false;
    updateDensityControls();
    syncConvModeUi();
    positiveBanner.hidden = true;
    showOriginalNegative = false;
    negativeViewButton.textContent = t('neg.viewOrig');
    schedule();
  });
  const readinessEl = document.createElement('div');
  readinessEl.className = 'kr-neg-readiness';
  readinessEl.setAttribute('role', 'status');
  const defaultPosLbl = document.createElement('label');
  defaultPosLbl.className = 'kr-neg-default-pos';
  const defaultPosCb = document.createElement('input');
  defaultPosCb.type = 'checkbox';
  defaultPosCb.checked = localStorage.getItem('kornrom.negative.defaultOriginalView.v1') !== '1';
  defaultPosLbl.title = t('neg.allPosTip');
  defaultPosLbl.append(defaultPosCb, document.createTextNode(t('neg.allPosLabel')));
  // Automatisk rett opp + beskjær + konverter når et nytt negativ åpnes (kan overstyres etterpå).
  const negEn = getLocale() === 'en';
  const AUTO_OPEN_KEY = 'kornrom.negative.autoOnOpen.v1';
  const autoOpenLbl = document.createElement('label');
  autoOpenLbl.className = 'kr-neg-default-pos';
  const autoOpenCb = document.createElement('input');
  autoOpenCb.type = 'checkbox';
  autoOpenCb.checked = localStorage.getItem(AUTO_OPEN_KEY) !== '0';
  autoOpenLbl.title = negEn
    ? 'When a new negative is opened: straighten, crop to the frame and show the converted positive automatically. You can override everything afterwards.'
    : 'Når et nytt negativ åpnes: rett opp, beskjær til filmruten og vis ferdig konvertert positiv automatisk. Alt kan overstyres etterpå.';
  autoOpenLbl.append(autoOpenCb, document.createTextNode(negEn ? 'Auto straighten, crop & convert' : 'Auto rett opp, beskjær og konverter'));
  autoOpenCb.addEventListener('change', () => {
    try { localStorage.setItem(AUTO_OPEN_KEY, autoOpenCb.checked ? '1' : '0'); } catch { /* ignore */ }
  });
  let refreshQuickSettings: () => void = () => {};
  const updateReadiness = (): void => {
    refreshQuickSettings();
    const r = computeNegativeReadiness({
      hasImage: Boolean(source),
      colorMode: colorMode.value as NegativeColorMode,
      conversionMode: activeConversionMode,
      filmProfileId: activeFilmProfileId,
      filmBase: base,
      baseSource: activeBaseSource,
      baseClass: activeBaseClass,
      hasActiveCrop: Boolean(activeCrop),
      cropMode,
      visualRect,
      insetPct: Number(inset.value),
      exposure: Number(exposure.value),
      gamma: Number(gamma.value),
      autoBalance: Number(balanceStrength.value),
      rgbMidtones: rgbShifts,
      rawToneCheck: rawToneCheck.checked,
      rawChannelBalance: Number(rawChannelBalance.value),
      shadesOfGrayStrength: Number(physSogSlider.value),
      zoneStrength: Number(physZoneSlider.value),
      hasNeutralPair: Boolean(activeNeutralPair()),
      hasColorChecker: Boolean(activeColorChecker),
      hasLockedAnchors: Boolean(lockedAnchors),
    });
    const steps: [boolean, string][] = [
      [r.hasImg, t('neg.ready.img')],
      [r.hasBase, t('neg.ready.base')],
      [r.hasCrop, t('neg.ready.crop')],
      [r.hasTone, t('neg.ready.tone')],
    ];
    const label = document.createElement('strong');
    label.textContent = t('neg.ready.label', { pct: r.pct });
    const dots = document.createElement('div');
    dots.className = 'kr-neg-ready-dots';
    for (const [ok, name] of steps) {
      const chip = document.createElement('span');
      chip.className = `kr-neg-ready-chip${ok ? ' is-done' : ''}`;
      chip.textContent = `${ok ? '✓' : '○'} ${name}`;
      dots.append(chip);
    }
    readinessEl.classList.toggle('is-complete', r.done === steps.length);
    readinessEl.replaceChildren(label, dots, defaultPosLbl, autoOpenLbl);
  };
  const input = document.createElement('input'); input.type = 'file'; input.accept = 'image/jpeg,image/png,image/webp';
  input.setAttribute('aria-label', t('neg.fileAria'));
  const canvas = document.createElement('canvas'); canvas.title = t('neg.canvasTip');
  const status = document.createElement('p'); status.setAttribute('aria-live', 'polite'); status.className = 'kr-negative-status';
// NEG-DIAGNOSTIC-BALANCE: visible value used in the last completed render.
const balanceDiagnostic = document.createElement('output');
balanceDiagnostic.className = 'kr-negative-balance-diagnostic';
balanceDiagnostic.setAttribute('role', 'status');
balanceDiagnostic.style.cssText = 'display:block;padding:6px 10px;margin:5px 0;border:1px solid #777;border-radius:4px;font:12px system-ui;color:inherit;';
balanceDiagnostic.textContent = t('neg.diagWait');
  const baseText = document.createElement('output'); baseText.textContent = t('neg.baseNeutral');
  const controls = document.createElement('div'); controls.className = 'kr-negative-controls';
  const slider = (name: string, min: string, max: string, step: string, value: string, tip?: string) => {
    const label = document.createElement('label'); label.textContent = name;
    if (tip) label.title = tip;
    const range = document.createElement('input'); range.type = 'range'; range.min = min; range.max = max; range.step = step; range.value = value;
    if (tip) range.title = tip;
    const out = document.createElement('output'); out.textContent = value;
    range.addEventListener('input', () => { out.textContent = range.value; schedule(true); });
    const resetVal = () => {
      range.value = value;
      out.textContent = value;
      range.dispatchEvent(new Event('input', { bubbles: true }));
      range.dispatchEvent(new Event('change', { bubbles: true }));
    };
    range.addEventListener('dblclick', resetVal);
    label.addEventListener('dblclick', (ev) => { if (ev.target === label) resetVal(); });
    label.append(range, out); controls.append(label); return range;
  };
  const exposure = slider(t('neg.exposure'), '-3', '3', '0.1', '0', t('neg.tip.exposure'));
  const gamma = slider(t('neg.gamma'), '0.4', '2.5', '0.05', '1', t('neg.tip.gamma'));
  const balanceStrength = slider(t('neg.autoBalance'), '0', '100', '5', '0', t('neg.tip.autoBalance'));
const modeLabel = document.createElement('label'); modeLabel.textContent = t('neg.colorModeLabel');
const colorMode = document.createElement('select');
for (const [value, name] of [['classic', t('neg.mode.classic')], ['natural', t('neg.mode.natural')], ['density', t('neg.mode.density')], ['rawlinear', t('neg.mode.rawlinear')], ['bw', t('neg.mode.bw')], ['slide', t('neg.mode.slide')]]) {
  const option = document.createElement('option'); option.value = value; option.textContent = name;
  colorMode.append(option);
}
colorMode.value = 'rawlinear';
const syncColorModeOptions = (): void => {
  const cur = colorMode.value;
  for (const opt of Array.from(colorMode.options)) {
    if (isLegacyColorMotor(opt.value)) {
      const active = cur === opt.value;
      opt.hidden = !active;
      opt.disabled = !active;
    } else {
      opt.hidden = false;
      opt.disabled = false;
    }
  }
};
syncColorModeOptions();
  const advColorDetails = document.createElement('details');
  advColorDetails.className = 'kr-neg-adv-sub';
  const advColorSum = document.createElement('summary');
  advColorSum.textContent = t('neg.advColor');
  const advColorBody = document.createElement('div');
  advColorBody.className = 'kr-neg-adv-sub-body';
  advColorDetails.append(advColorSum, advColorBody);
// NEGATIVLAB7C-ROI: skjult — styres samlet via «Analyser bare markert filmrute».
const rawRoiLabel = document.createElement('label');
const rawRoiCheck = document.createElement('input'); rawRoiCheck.type = 'checkbox';
rawRoiLabel.append(rawRoiCheck, document.createTextNode(t('neg.rawRoi')));
rawRoiCheck.checked = true;
rawRoiLabel.hidden = true;
rawRoiCheck.addEventListener('change', () => schedule());
advColorBody.append(rawRoiLabel);
// NEGATIVLAB7D-TONE: skjult — 0 % på tonekurve-slideren = av.
const rawToneLabel = document.createElement('label');
const rawToneCheck = document.createElement('input'); rawToneCheck.type = 'checkbox';
rawToneCheck.checked = false;
rawToneLabel.append(rawToneCheck, document.createTextNode(t('neg.rawTone')));
rawToneLabel.title = t('neg.rawToneTip');
rawToneLabel.hidden = true;
rawToneCheck.addEventListener('change', () => schedule());
advColorBody.append(rawToneLabel);
// Samlet slider: 0 % = tonekurve av, > 0 % = tonekurve på.
const rawToneStrength = slider(t('neg.rawToneStrength'), '0', '100', '5', '50', t('neg.tip.rawToneStrength'));
rawToneStrength.addEventListener('input', () => {
  rawToneCheck.checked = Number(rawToneStrength.value) > 0;
});
const rawChannelBalance = slider(t('neg.rawChannelBalance'), '0', '100', '5', '0', t('neg.tip.rawChannelBalance')); // NEGATIVLAB7F-CHANNEL
if (rawToneStrength.parentElement) advColorBody.append(rawToneStrength.parentElement);
if (rawChannelBalance.parentElement) advColorBody.append(rawChannelBalance.parentElement);
// NEGATIVLAB7G-REFERENCE: learn per-channel curves from a reference positive (e.g. an NLP export).
const refRow = document.createElement('div'); refRow.className = 'kr-negative-reference';
const refInput = document.createElement('input');
refInput.type = 'file'; refInput.accept = 'image/jpeg,image/png,image/webp'; refInput.hidden = true;
const refButton = document.createElement('button'); refButton.type = 'button';
refButton.textContent = t('neg.refAdd'); // NEGATIVLAB7H-MULTI
refButton.title = t('neg.refAddTip');
const refLabel = document.createElement('label');
const refCheck = document.createElement('input'); refCheck.type = 'checkbox';
refCheck.checked = isReferenceProfileEnabled(); refCheck.disabled = !hasReferenceProfile();
refLabel.append(refCheck, document.createTextNode(t('neg.refUse')));
refButton.addEventListener('click', () => refInput.click());
refInput.addEventListener('change', async () => {
  const file = refInput.files?.[0];
  refInput.value = '';
  if (file && raw) {
    const stem = raw.fileName.replace(/\.[^.]+$/, '').toLowerCase();
    if (!file.name.toLowerCase().startsWith(stem)
      && !(await ask(t('neg.refMismatchAsk', { file: file.name, raw: raw.fileName }), { title: t('neg.refTitle'), kind: 'warning' }))) return;
  }
  if (!file) return;
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const refCanvas = document.createElement('canvas');
    refCanvas.width = Math.max(1, Math.round(bmp.width * scale));
    refCanvas.height = Math.max(1, Math.round(bmp.height * scale));
    const refCtx = refCanvas.getContext('2d');
    if (!refCtx) throw new Error(t('neg.err.noCanvas'));
    refCtx.drawImage(bmp, 0, 0, refCanvas.width, refCanvas.height);
    bmp.close();
    requestReferenceLearning(refCtx.getImageData(0, 0, refCanvas.width, refCanvas.height), () => {
      refCheck.disabled = false;
      refCheck.checked = true;
      const count = referenceProfileCount();
      status.textContent = count === 1
        ? t('neg.status.refUpdatedOne')
        : t('neg.status.refUpdatedMany', { n: count });
    });
    if (colorMode.value !== 'rawlinear') {
      colorMode.value = 'rawlinear';
      colorMode.dispatchEvent(new Event('change'));
    }
    status.textContent = t('neg.status.refLearning', { name: file.name });
    schedule();
  } catch (err) {
    status.textContent = t('neg.status.refReadErr', { err: String(err) });
  }
});
refCheck.addEventListener('change', () => { setReferenceProfileEnabled(refCheck.checked); updateStep5Badge?.(); schedule(); });
const refReset = document.createElement('button'); refReset.type = 'button';
refReset.textContent = t('neg.refReset');
refReset.addEventListener('click', async () => {
  if (!hasReferenceProfile()) return;
  if (!(await ask(t('neg.ref.resetAsk', { n: referenceProfileCount() }), { title: t('neg.ref.resetTitle'), kind: 'warning' }))) return;
  clearReferenceProfile();
  refCheck.checked = false; refCheck.disabled = true;
  status.textContent = t('neg.status.refCleared');
  schedule();
});
refRow.append(refButton, refReset, refLabel, refInput);
advColorBody.append(refRow);
// NEGATIVLAB8E-ROLL: fixed UltraMax roll curve with per-frame balance (RAW lineaer only).
const rollLabel = document.createElement('label');
const rollCheck = document.createElement('input'); rollCheck.type = 'checkbox'; rollCheck.checked = false;
rollLabel.append(rollCheck, document.createTextNode(t('neg.rollLabel')));
rollLabel.title = t('neg.rollTip');
// NEGATIVLAB8F-PRESET: unchecking the roll profile also forgets the preset for the next negatives.
rollCheck.addEventListener('change', () => {
  if (rollCheck.checked) { applyUltramaxPreset(); return; }
  schedule();
});
// UltraMax-rullprofil velges direkte i steg 3 («Velg filmtype») – skjul duplikat-sjekkboks.
rollLabel.hidden = true;
advColorBody.append(rollLabel);
// NEGATIVLAB8F-PRESET: one click sets every option the roll profile was learned with.
const applyUltramaxPreset = (): void => {
  const setRange = (r: HTMLInputElement, v: string): void => { r.value = v; r.dispatchEvent(new Event('input')); };
  const setCheck = (c: HTMLInputElement, v: boolean): void => {
    if (c.checked !== v && !c.disabled) { c.checked = v; c.dispatchEvent(new Event('change')); }
  };
  if (colorMode.value !== 'rawlinear') { colorMode.value = 'rawlinear'; colorMode.dispatchEvent(new Event('change')); }
  setRange(exposure, '0'); setRange(gamma, '1'); setRange(balanceStrength, '0'); setRange(rawChannelBalance, '0'); setRange(rawToneStrength, '0');
  setCheck(rawRoiCheck, true); setCheck(useMotifBox, true); setCheck(rawToneCheck, false); setCheck(refCheck, false);
  rollCheck.checked = true;
  status.textContent = visualRect
    ? t('neg.status.ultramaxApplied')
    : t('neg.status.ultramaxNeedFrame');
  schedule();
};
const rollPreset = document.createElement('button'); rollPreset.type = 'button';
rollPreset.textContent = t('neg.rollPreset');
rollPreset.title = t('neg.tip.rollPreset');
rollPreset.addEventListener('click', applyUltramaxPreset);
rollPreset.hidden = true; // UltraMax 400 velges nå side om side med Portra, Gold, Ektar m.fl. i filmtype-velgeren.
advColorBody.append(rollPreset);
rawToneStrength.parentElement!.hidden = false;
colorMode.title = t('neg.tip.colorMode');
let syncStep3AndLegacyUi: (() => void) | null = null;
let updateStep5Badge: (() => void) | null = null;
let reloadRawPreviewIfNeeded: (() => Promise<void>) | null = null;
let setConversionModeFromTab: ((mode: NegativeConversionMode) => void) | null = null;
let getActiveConversionMode: (() => NegativeConversionMode) | null = null;
let lastColorMotor: 'classic' | 'natural' | 'density' | 'rawlinear' = 'rawlinear';
let lastColorConversionMode: NegativeConversionMode = 'physics';
const negTypeBar = document.createElement('div');
negTypeBar.className = 'kr-mode-switch kr-neg-mode-switch';
negTypeBar.setAttribute('role', 'group');
negTypeBar.setAttribute('aria-label', t('neg.typeAria'));
const negTypeButtons: Array<[string, HTMLButtonElement]> = [];
for (const [id, label, tip] of [
  ['color', t('neg.type.color'), t('neg.type.colorTip')],
  ['bw', t('neg.type.bw'), t('neg.type.bwTip')],
  ['slide', t('neg.type.slide'), t('neg.type.slideTip')],
] as const) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = label;
  b.title = tip;
  b.addEventListener('click', () => {
    if (id === 'color') {
      colorMode.value = lastColorMotor;
      const curConv = getActiveConversionMode?.();
      if (curConv === 'auto' && (lastColorConversionMode === 'physics' || lastColorConversionMode === 'calibrated')) {
        setConversionModeFromTab?.(lastColorConversionMode);
      }
    } else {
      if (colorMode.value !== 'bw' && colorMode.value !== 'slide') {
        lastColorMotor = colorMode.value as typeof lastColorMotor;
        const curConv = getActiveConversionMode?.();
        if (curConv) lastColorConversionMode = curConv;
      }
      colorMode.value = id;
    }
    syncColorModeOptions();
    syncNegTypeBar();
    updateDensityControls();
    syncStep3AndLegacyUi?.();
    updateStep5Badge?.();
    void reloadRawPreviewIfNeeded?.();
    schedule();
  });
  negTypeButtons.push([id, b]);
  negTypeBar.append(b);
}
const syncNegTypeBar = () => {
  const v = colorMode.value;
  if (v !== 'bw' && v !== 'slide') lastColorMotor = v as typeof lastColorMotor;
  const active = v === 'bw' ? 'bw' : v === 'slide' ? 'slide' : 'color';
  for (const [id, b] of negTypeButtons) b.setAttribute('aria-pressed', String(id === active));
  syncStep3AndLegacyUi?.();
  updateStep5Badge?.();
};
syncNegTypeBar();
colorMode.addEventListener('change', () => {
  syncColorModeOptions();
  syncNegTypeBar();
  void reloadRawPreviewIfNeeded?.();
  schedule();
});
modeLabel.append(colorMode); advColorBody.append(modeLabel);
// NEGATIVLAB6C-CONTROLS: only enabled in experimental density mode.
const densityControls = document.createElement('div');
const densityStrength = slider(t('neg.densityStrength'), '0', '100', '5', '100', t('neg.tip.densityStrength'));
const densityHighlights = slider(t('neg.densityHighlights'), '0', '100', '5', '100', t('neg.tip.densityHighlights'));
const densityColor = slider(t('neg.densityColor'), '0', '100', '5', '0', t('neg.tip.densityColor')); // NEGATIVLAB6D-COLOR
densityControls.append(densityStrength.parentElement!, densityHighlights.parentElement!, densityColor.parentElement!);
advColorBody.append(densityControls);
const updateDensityControls = () => {
  densityControls.hidden = colorMode.value !== 'density';
  syncColorModeOptions();
  syncNegTypeBar();
};
colorMode.addEventListener('change', updateDensityControls);
updateDensityControls();
  // Legacy 8-bit kontroll beholdes internt for gamle sidecars, men skjules i UI.
  const excludeTop = document.createElement('label');
  const excludeTopBox = document.createElement('input'); excludeTopBox.type = 'checkbox';
  excludeTopBox.checked = false;
  excludeTop.append(excludeTopBox, document.createTextNode(t('neg.excludeTop')));
  excludeTop.title = t('neg.excludeTopTip');
  excludeTop.hidden = true;
  excludeTopBox.addEventListener('change', () => schedule());
  advColorBody.append(excludeTop);
  // Én samlet ROI-sjekkboks (styrer både rawRoiCheck og useMotifBox sammen).
  const useMotif = document.createElement('label');
  const useMotifBox = document.createElement('input'); useMotifBox.type = 'checkbox';
  useMotifBox.checked = true;
  useMotif.append(useMotifBox, document.createTextNode(t('neg.useMotif')));
  useMotif.title = t('neg.useMotifTip');
  useMotifBox.addEventListener('change', () => {
    rawRoiCheck.checked = useMotifBox.checked;
    schedule();
  });
  useMotif.style.cssText = 'display:flex;align-items:center;gap:6px;margin-top:6px;font-size:12px;';
  advColorBody.classList.add('kr-neg-adv-clean');
  const rgbShifts: RGBShift = [0, 0, 0];
  const rgbInputs: HTMLInputElement[] = [];
  const rgbOutputs: HTMLOutputElement[] = [];
  const rgbGroup = document.createElement('fieldset');
  rgbGroup.className = 'kr-negative-rgb';
  rgbGroup.title = t('neg.tip.rgbMidtones');
  const legend = document.createElement('legend'); legend.textContent = t('neg.rgbLegend');
  rgbGroup.append(legend);
  ([t('neg.rgbR'), t('neg.rgbG'), t('neg.rgbB')] as const).forEach((name, i) => {
    const label = document.createElement('label'); label.textContent = name;
    label.title = t('neg.tip.rgbMidtones');
    const input = document.createElement('input'); input.type = 'range';
    input.min = '-100'; input.max = '100'; input.step = '1'; input.value = '0';
    input.setAttribute('aria-label', name);
    const output = document.createElement('output'); output.textContent = '0';
    input.addEventListener('input', () => {
      rgbShifts[i] = Number(input.value) / 100;
      output.textContent = input.value; updateStep5Badge?.(); schedule(true);
    });
    rgbInputs.push(input);
    rgbOutputs.push(output);
    label.append(input, output); rgbGroup.append(label);
  });
  const syncRgbMidtoneControl = (i: number, shift: number): void => {
    const clamped = Math.max(-1, Math.min(1, Number.isFinite(shift) ? shift : 0));
    rgbShifts[i] = clamped;
    const valStr = String(Math.round(clamped * 100));
    if (rgbInputs[i]) rgbInputs[i]!.value = valStr;
    if (rgbOutputs[i]) rgbOutputs[i]!.textContent = valStr;
  };
  const geometry: Geometry = { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 };
  let grayPicking = false;
  let colorPicking = false;
  const dropperRow = document.createElement('div');
  dropperRow.className = 'kr-neg-dropper-row';
  dropperRow.style.display = 'flex';
  dropperRow.style.gap = '6px';
  dropperRow.style.flexWrap = 'wrap';
  dropperRow.style.alignItems = 'center';
  dropperRow.style.marginTop = '6px';

  const grayPickBtn = document.createElement('button');
  grayPickBtn.type = 'button';
  grayPickBtn.textContent = `⌖ ${t('neg.grayPick')}`;
  grayPickBtn.title = t('neg.grayPickTip');
  grayPickBtn.setAttribute('aria-pressed', 'false');

  const colorPickBtn = document.createElement('button');
  colorPickBtn.type = 'button';
  colorPickBtn.textContent = `⌖ ${t('neg.colorPick')}`;
  colorPickBtn.title = t('neg.colorPickTip');
  colorPickBtn.setAttribute('aria-pressed', 'false');

  const pickSwatch = document.createElement('span');
  pickSwatch.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font-size:11px;font-variant-numeric:tabular-nums;color:var(--muted,#9a9aa2);';
  pickSwatch.hidden = true;
  const pickDot = document.createElement('span');
  pickDot.style.cssText = 'display:inline-block;width:12px;height:12px;border-radius:3px;border:1px solid rgba(255,255,255,0.35);background:#808080;';
  const pickText = document.createElement('span');
  pickSwatch.append(pickDot, pickText);

  const pickLoupe = document.createElement('div');
  pickLoupe.style.cssText = 'position:absolute;z-index:12;pointer-events:none;display:inline-flex;align-items:center;gap:6px;padding:3px 7px;border-radius:5px;background:rgba(20,20,24,0.92);border:1px solid rgba(255,255,255,0.22);color:#eee;font-size:11px;font-variant-numeric:tabular-nums;transform:translate(14px,-28px);white-space:nowrap;';
  pickLoupe.hidden = true;
  const loupeDot = document.createElement('span');
  loupeDot.style.cssText = 'width:11px;height:11px;border-radius:2px;border:1px solid rgba(255,255,255,0.45);display:inline-block;';
  const loupeText = document.createElement('span');
  pickLoupe.append(loupeDot, loupeText);

  const updateCursorForPick = (): void => {
    const pickActive = grayPicking || colorPicking || measuringBase;
    canvas.classList.toggle('kr-pipette-cursor', pickActive);
    canvas.style.cursor = '';
    if (!pickActive) pickLoupe.hidden = true;
  };
  const setGrayPicking = (on: boolean): void => {
    if (on) {
      colorPicking = false;
      colorPickBtn.setAttribute('aria-pressed', 'false');
      colorPickBtn.classList.remove('active');
      if (healPanel.isActive()) healPanel.setActive(false);
      if (measuringBase) endMeasure();
      if (showOriginalNegative) {
        status.textContent = t('neg.grayPickNeedPos');
        return;
      }
    }
    grayPicking = on;
    grayPickBtn.setAttribute('aria-pressed', String(on));
    grayPickBtn.classList.toggle('active', on);
    updateCursorForPick();
    if (on) status.textContent = t('neg.grayPickActive');
  };
  const setColorPicking = (on: boolean): void => {
    if (on) {
      grayPicking = false;
      grayPickBtn.setAttribute('aria-pressed', 'false');
      grayPickBtn.classList.remove('active');
      if (healPanel.isActive()) healPanel.setActive(false);
      if (measuringBase) endMeasure();
    }
    colorPicking = on;
    colorPickBtn.setAttribute('aria-pressed', String(on));
    colorPickBtn.classList.toggle('active', on);
    updateCursorForPick();
    if (on) status.textContent = t('neg.colorPickActive');
  };
  grayPickBtn.addEventListener('click', () => setGrayPicking(!grayPicking));
  colorPickBtn.addEventListener('click', () => setColorPicking(!colorPicking));
  dropperRow.append(grayPickBtn, pickSwatch);
  controls.prepend(dropperRow);
  const moreColorDetails = document.createElement('details');
  moreColorDetails.className = 'kr-neg-adv-sub';
  const moreColorSum = document.createElement('summary');
  moreColorSum.textContent = t('neg.moreColorControls');
  const moreColorBody = document.createElement('div');
  moreColorBody.className = 'kr-neg-adv-sub-body';
  if (balanceStrength.parentElement) moreColorBody.append(balanceStrength.parentElement);
  moreColorBody.append(rgbGroup, colorPickBtn);
  moreColorDetails.append(moreColorSum, moreColorBody);
  controls.append(moreColorDetails);
  const geomControls = document.createElement('div'); geomControls.className = 'kr-negative-geometry';
  const geoButton = (text: string, action: () => void, tip?: string) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = text;
    if (tip) b.title = tip;
    b.addEventListener('click', () => {
      const oldGeometry = { ...geometry };
      action();
      // KR-MIRROR-ANGLE-FIX-V1: Mirroring reverses the straighten angle.
      // Apply before remapping the crop so both use the same new transform.
      if (oldGeometry.mirrorX !== geometry.mirrorX || oldGeometry.mirrorY !== geometry.mirrorY) {
        geometry.straighten = -geometry.straighten;
        straighten.value = String(geometry.straighten);
        straightenOut.textContent = `${geometry.straighten.toFixed(1)}°`;
      }
      if (oldGeometry.quarterTurns % 2 !== geometry.quarterTurns % 2 && cropAspectRatio) {
        cropAspectRatio = 1 / cropAspectRatio;
      }
      if (source && visualRect && cropMode === 'visual') {
        const moved = remapCropAfterGeometry(visualRect, oldGeometry, geometry, source.width, source.height);
        if (moved) {
          visualRect = moved;
          if (cropTrimBaseRect) {
            cropTrimBaseRect = remapCropAfterGeometry(cropTrimBaseRect, oldGeometry, geometry, source.width, source.height) ?? { ...moved };
          }
          cropBaseRect = { ...moved };
        }
        else status.textContent = t('neg.cropRemapErr');
      }
      schedule();
    }); geomControls.append(b); return b;
  };
// UI3D-NEGATIVE-KEYS: same button actions for pointer and keyboard.
const rotateLeft = geoButton(t('neg.rotLeft'), () => { geometry.quarterTurns = (geometry.quarterTurns + 3) % 4; });
const rotateRight = geoButton(t('neg.rotRight'), () => { geometry.quarterTurns = (geometry.quarterTurns + 1) % 4; });
const flipHorizontal = geoButton(t('neg.flipH'), () => { geometry.mirrorX = !geometry.mirrorX; });
const flipVertical = geoButton(t('neg.flipV'), () => { geometry.mirrorY = !geometry.mirrorY; });
const shortcuts: Array<[HTMLButtonElement, string, string]> = [
  [rotateLeft, 'Ctrl+Alt+J', 'Control+Alt+J'],
  [rotateRight, 'Ctrl+Alt+L', 'Control+Alt+L'],
  [flipHorizontal, 'Ctrl+Shift+H', 'Control+Shift+H'],
  [flipVertical, 'Ctrl+Shift+V', 'Control+Shift+V'],
];
for (const [button, label, aria] of shortcuts) {
  button.title = `${button.textContent} (${label})`;
  button.setAttribute('aria-keyshortcuts', aria);
}
const straighten = document.createElement('input'); straighten.type = 'range';
  straighten.min = '-45'; straighten.max = '45'; straighten.step = '0.1'; straighten.value = '0';
  straighten.setAttribute('aria-label', t('neg.straightenAria'));
  const straightenOut = document.createElement('output'); straightenOut.textContent = '0°';
  const straightenLabel = document.createElement('label'); straightenLabel.textContent = t('neg.straighten');
  straightenLabel.append(straighten, straightenOut); geomControls.append(straightenLabel);
  straighten.addEventListener('input', () => {
    geometry.straighten = Number(straighten.value);
    straightenOut.textContent = `${geometry.straighten.toFixed(1)}°`; schedule(true);
  });
  const auto = document.createElement('button');
  auto.type = 'button';
  auto.textContent = t('neg.autoStraighten');
  auto.title = t('neg.tip.autoStraighten'); // NEGATIVLAB8L-V4
  auto.addEventListener('click', () => {
    if (!source) return;
    const mirrorSign = geometry.mirrorX !== geometry.mirrorY ? -1 : 1;
    const frame = analyzeFilmFrame(source);
    const rawEst = frame && frame.confidence >= 0.3
      ? { angle: frame.angle, confidence: frame.confidence }
      : estimateStraighten(source);
    if (rawEst.confidence < 0.24) {
      status.textContent = t('neg.status.noEdge');
      return;
    }
    const nextAngle = Math.round(rawEst.angle * mirrorSign * 10) / 10;
    const cleanAngle = Math.abs(nextAngle) < 0.05 ? 0 : nextAngle;
    const oldGeometry = { ...geometry };
    geometry.straighten = cleanAngle;
    straighten.value = String(cleanAngle);
    straightenOut.textContent = `${cleanAngle.toFixed(1)}°`;
    straighten.dispatchEvent(new Event('change', { bubbles: true }));
    status.textContent = t('neg.straightenProposed', { deg: cleanAngle.toFixed(1) });
    if (cleanAngle === oldGeometry.straighten) return;
    if (visualRect && cropMode === 'visual') {
      const moved = remapCropAfterGeometry(visualRect, oldGeometry, geometry, source.width, source.height);
      if (moved) visualRect = moved;
      else status.textContent = t('neg.cropRemapErr');
    } else if (!visualRect && cropMode === 'manual' && Number(inset.value) === 0 && (!frame || frame.confidence < 0.35) && Math.abs(cleanAngle) >= 0.1) {
      const turns = ((geometry.quarterTurns % 4) + 4) % 4;
      const rotated = turns % 2 !== 0;
      const ins = computeInscribedRect(rotated ? source.height : source.width, rotated ? source.width : source.height, cleanAngle);
      const full = computeFullGeometryTransform(source.width, source.height, geometry);
      visualRect = { x: ins.x / full.w, y: ins.y / full.h, w: ins.w / full.w, h: ins.h / full.h };
      cropMode = 'visual';
    }
    schedule();
  });
  geomControls.append(auto);
  geoButton(t('neg.resetGeo'), () => {
    geometry.quarterTurns = 0; geometry.mirrorX = geometry.mirrorY = false;
    geometry.straighten = 0; straighten.value = '0'; straightenOut.textContent = '0°';
    schedule();
  }, t('neg.tip.resetGeo'));
  // v3: Crop is applied after geometry, before preview/export.
  let cropMode: 'none' | 'auto' | 'manual' | 'visual' = 'none';
  let autoCrop: CropRect | null = null;
  let cropTrimBaseRect: CropRect | null = null;
  let edgeTrimActive = false;
  const cropBar = document.createElement('div'); cropBar.className = 'kr-negative-crop';
  const cropInfo = document.createElement('span'); cropInfo.textContent = t('neg.cropOff');
  const insetGroup = document.createElement('label');
  insetGroup.className = 'kr-negative-inset';
  const insetLabelText = document.createTextNode(`${t('neg.insetLabel')}: `);
  const inset = document.createElement('input'); inset.type = 'range';
  inset.min = '0'; inset.max = '25'; inset.step = '0.5'; inset.value = '4';
  inset.setAttribute('aria-label', t('neg.insetAria'));
  const insetNum = document.createElement('input'); insetNum.type = 'number';
  insetNum.min = '0'; insetNum.max = '25'; insetNum.step = '0.5'; insetNum.value = '4';
  insetNum.setAttribute('aria-label', t('neg.insetNumAria'));
  const insetText = document.createElement('output'); insetText.textContent = t('neg.insetPct', { pct: '4' });
  insetGroup.append(insetLabelText, inset, insetNum, document.createTextNode('%'), insetText);
  const cropButton = (name: string, handler: () => void, tip?: string) => {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = name;
    if (tip) b.title = tip;
    b.addEventListener('click', handler); cropBar.append(b);
  };
  cropButton(t('neg.cropAuto'), () => {
    cropMode = 'auto'; autoCrop = null; cropBaseRect = null; cropTrimBaseRect = null;
    if (!edgeTrimActive) { inset.value = '0'; insetNum.value = '0'; insetText.textContent = t('neg.insetPct', { pct: '0' }); }
    cropAspectRatio = null; cropAspectSelect.value = 'free'; schedule();
  }, t('neg.tip.cropAuto'));
  // KR-FINE-CROP-V2: Outer-edge trim works both as manual edge trim and live edge inset on active/aspect crops.
  cropButton(t('neg.cropManual'), () => {
    const pct = Number(inset.value) > 0 ? Number(inset.value) : 4;
    edgeTrimActive = true;
    applyOuterEdgeTrimPct(pct, false, true);
  }, t('neg.tip.cropManual'));
  cropButton(t('neg.cropFine'), async () => {
    if (cropMode !== 'visual' || !visualRect) {
      cropInfo.textContent = t('neg.fineNoFrame');
      return;
    }
    const input = await darkPrompt(t('neg.cropFine'), t('neg.finePrompt'), insetNum.value || '1', { maxLength: 10 });
    if (input === null) return;
    const pct = Number(input.replace(',', '.'));
    if (!Number.isFinite(pct) || pct < 0 || pct > 10) {
      cropInfo.textContent = t('neg.crop.range010');
      return;
    }
    if (!cropTrimBaseRect) cropTrimBaseRect = { ...visualRect };
    const next = trimRectByEdgePercent(cropTrimBaseRect, pct);
    if (next.w <= 0 || next.h <= 0 || next.x < 0 || next.y < 0 ||
        next.x + next.w > 1.00001 || next.y + next.h > 1.00001) {
      cropInfo.textContent = t('neg.crop.invalidNoChange');
      return;
    }
    edgeTrimActive = pct > 0;
    inset.value = String(pct);
    insetNum.value = String(pct);
    insetText.textContent = t('neg.insetPct', { pct });
    visualRect = next;
    cropBaseRect = { ...next };
    cropMode = 'visual';
    cropInfo.textContent = t('neg.fineDone', { pct });
    schedule();
  }, t('neg.tip.cropFine'));
  cropButton(t('neg.cropFull'), () => {
    cropMode = 'none'; cropBaseRect = null; cropTrimBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free';
    edgeTrimActive = false; inset.value = '0'; insetNum.value = '0'; insetText.textContent = t('neg.insetPct', { pct: '0' });
    schedule();
  }, t('neg.tip.cropFull'));
  // Delte sideforhold med Rediger (inkl. XPan, 4×5, 8×10)
  let cropAspectRatio: number | null = null;
  let cropAspectLocked = true;
  let cropBaseRect: CropRect | null = null;
  const cropAspectRow = document.createElement('div');
  cropAspectRow.className = 'kr-negative-crop-aspect';
  const cropAspectSelect = document.createElement('select');
  cropAspectSelect.setAttribute('aria-label', t('neg.cropAspectAria'));
  cropAspectSelect.title = t('neg.cropAspectTip');
  populateAspectSelect(cropAspectSelect);
  const cropSwapBtn = document.createElement('button');
  cropSwapBtn.type = 'button';
  cropSwapBtn.textContent = '⇄';
  cropSwapBtn.title = t('neg.cropSwapTip');
  cropSwapBtn.setAttribute('aria-label', t('neg.cropSwapTip'));
  const cropLockBtn = document.createElement('button');
  cropLockBtn.type = 'button';
  cropLockBtn.title = t('neg.cropLockTip');
  const syncCropLockUi = (): void => {
    cropLockBtn.textContent = cropAspectLocked ? `🔒 ${t('neg.cropLockOn')}` : `🔓 ${t('neg.cropLockOff')}`;
    cropLockBtn.setAttribute('aria-pressed', String(cropAspectLocked));
    cropLockBtn.classList.toggle('is-active', cropAspectLocked);
  };
  cropLockBtn.addEventListener('click', () => {
    cropAspectLocked = !cropAspectLocked;
    if (cropAspectLocked && !cropAspectRatio && visualRect) {
      const f = getRotatedFrameSize();
      if (f && visualRect.h > 0.001) {
        cropAspectRatio = (visualRect.w * f.w) / (visualRect.h * f.h);
      }
    }
    syncCropLockUi();
  });
  syncCropLockUi();
  const getRotatedFrameSize = (): { w: number; h: number } | null => {
    if (!source) return null;
    const odd = geometry.quarterTurns % 2 === 1;
    return { w: odd ? source.height : source.width, h: odd ? source.width : source.height };
  };
  const syncLockedAspectFromSelect = (): void => {
    const f = getRotatedFrameSize();
    const def = CROP_ASPECTS.find(a => a.id === cropAspectSelect.value);
    if (!def || def.ratio === null) return;
    if (cropAspectRatio === null && f) {
      const base = cropBaseRect ?? visualRect ?? { x: 0, y: 0, w: 1, h: 1 };
      let ratio = def.ratio === 'original' ? f.w / Math.max(1, f.h) : def.ratio;
      const portrait = base.h * f.h > base.w * f.w;
      if ((portrait && ratio > 1) || (!portrait && ratio < 1)) ratio = 1 / ratio;
      cropAspectRatio = ratio;
    }
    cropAspectLocked = true;
    syncCropLockUi();
  };
  const applyCropAspect = (ratio: number, label?: string): void => {
    const f = getRotatedFrameSize();
    if (!f) return;
    if (!cropBaseRect) {
      if (cropMode === 'visual' && visualRect) {
        cropBaseRect = { ...visualRect };
      } else if (cropMode === 'manual') {
        cropBaseRect = trimRectByEdgePercent({ x: 0, y: 0, w: 1, h: 1 }, Number(inset.value));
      } else {
        cropBaseRect = { x: 0, y: 0, w: 1, h: 1 };
      }
    }
    visualRect = fitAspectInRect(cropBaseRect, f.w, f.h, ratio);
    cropTrimBaseRect = { ...visualRect };
    cropAspectRatio = ratio;
    if (!cropEditing) cropMode = 'visual';
    if (cropEditing) showSelection();
    if (label) cropInfo.textContent = `${label} · ${Math.round(visualRect.w * f.w)} × ${Math.round(visualRect.h * f.h)}`;
    schedule();
  };
  cropAspectSelect.addEventListener('change', () => {
    const f = getRotatedFrameSize();
    const def = CROP_ASPECTS.find(a => a.id === cropAspectSelect.value);
    if (!f || !def) return;
    if (def.ratio === null) {
      cropAspectRatio = null;
      cropBaseRect = null;
      cropAspectLocked = false;
      syncCropLockUi();
      return;
    }
    const base = cropBaseRect ?? ((cropMode === 'visual' && visualRect) ? visualRect : cropMode === 'manual' ? trimRectByEdgePercent({ x: 0, y: 0, w: 1, h: 1 }, Number(inset.value)) : { x: 0, y: 0, w: 1, h: 1 });
    const bw = base.w * f.w;
    const bh = base.h * f.h;
    let ratio = def.ratio === 'original' ? f.w / Math.max(1, f.h) : def.ratio;
    const portrait = bh > bw;
    if ((portrait && ratio > 1) || (!portrait && ratio < 1)) ratio = 1 / ratio;
    cropAspectLocked = true;
    syncCropLockUi();
    applyCropAspect(ratio, def.label);
  });
  cropSwapBtn.addEventListener('click', () => {
    const f = getRotatedFrameSize();
    if (!f) return;
    const base = cropBaseRect ?? { x: 0, y: 0, w: 1, h: 1 };
    const curRect = visualRect ?? base;
    const nextRatio = cropAspectRatio ? 1 / cropAspectRatio : (curRect.h * f.h) / Math.max(1, curRect.w * f.w);
    cropBaseRect = base;
    visualRect = fitAspectInRect(base, f.w, f.h, nextRatio);
    cropTrimBaseRect = { ...visualRect };
    cropAspectRatio = nextRatio;
    cropAspectLocked = true;
    syncCropLockUi();
    if (!cropEditing) cropMode = 'visual';
    if (cropEditing) showSelection();
    cropInfo.textContent = t('neg.crop.swapped', { w: Math.round(visualRect.w * f.w), h: Math.round(visualRect.h * f.h) });
    schedule();
  });
  const applyOuterEdgeTrimPct = (rawPct: number, fast: boolean, forceManual = false): void => {
    const pct = Math.max(0, Math.min(25, Number.isFinite(rawPct) ? rawPct : 0));
    const rounded = Math.round(pct * 10) / 10;
    edgeTrimActive = rounded > 0;
    inset.value = String(rounded);
    insetNum.value = String(rounded);
    insetText.textContent = t('neg.insetPct', { pct: String(rounded) });
    syncLockedAspectFromSelect();

    if (!forceManual && (cropMode === 'visual' || (cropMode === 'auto' && visualRect))) {
      if (!cropTrimBaseRect && visualRect) cropTrimBaseRect = { ...visualRect };
      if (cropTrimBaseRect) {
        visualRect = trimRectByEdgePercent(cropTrimBaseRect, rounded);
        cropBaseRect = { ...visualRect };
        cropMode = 'visual';
      }
      if (cropEditing) showSelection();
      schedule(fast);
      return;
    }

    const f = getRotatedFrameSize();
    if (cropAspectRatio && f) {
      cropTrimBaseRect = { x: 0, y: 0, w: 1, h: 1 };
      const trimmed = trimRectByEdgePercent(cropTrimBaseRect, rounded);
      visualRect = fitAspectInRect(trimmed, f.w, f.h, cropAspectRatio);
      cropBaseRect = { ...visualRect };
      cropMode = 'visual';
    } else {
      cropMode = forceManual || rounded > 0 ? 'manual' : 'none';
    }
    if (cropEditing) showSelection();
    schedule(fast);
  };
  cropAspectRow.append(cropAspectSelect, cropSwapBtn, cropLockBtn);
  cropBar.append(cropAspectRow, useMotif);
  inset.addEventListener('input', () => {
    applyOuterEdgeTrimPct(Number(inset.value), true);
  });
  insetNum.addEventListener('input', () => {
    if (insetNum.value === '') return;
    applyOuterEdgeTrimPct(Number(insetNum.value), true);
  });
  insetNum.addEventListener('change', () => {
    applyOuterEdgeTrimPct(Number(insetNum.value), false);
  });
  cropBar.append(insetGroup, cropInfo);
  // Interactive crop is drawn over the FULL image. Export only changes on confirmation.
  const cropWrap = document.createElement('div'); cropWrap.className = 'kr-visual-crop-wrap';
  const healOverlay = document.createElement('div');
  healOverlay.className = 'kr-neg-heal-overlay';
  healOverlay.setAttribute('aria-hidden', 'true');
  healOverlay.hidden = true;
  const overlay = document.createElement('div'); overlay.className = 'kr-visual-crop-overlay';
  overlay.hidden = true;
  cropWrap.append(canvas, overlay);
  let drawing = false;
  let dragMode: 'draw' | 'move' | 'resize' = 'draw';
    let dragHandle = ''; // NEGATIVLAB8H-CROP: nw n ne e se s sw w
  let dragStart = { x: 0, y: 0 };
  let dragRect: CropRect = { x: 0, y: 0, w: 0, h: 0 };
  let visualRect: CropRect | null = null;
  // KR-GEOMETRY-CROP-FIX-V1: transform the stored crop from old output axes to new output axes.
  const remapCropAfterGeometry = (
    rect: CropRect, before: Geometry, after: Geometry, w: number, h: number,
  ): CropRect | null => {
    const oldGeo = computeGeometryOutputMatrix(w, h, before);
    const newGeo = computeGeometryOutputMatrix(w, h, after);
    const oldInverse = oldGeo.matrix.inverse();
    const corners = [
      [rect.x, rect.y], [rect.x + rect.w, rect.y],
      [rect.x, rect.y + rect.h], [rect.x + rect.w, rect.y + rect.h],
    ];
    const points = corners.map(([x, y]) => {
      const sourcePoint = new DOMPoint(x * oldGeo.width, y * oldGeo.height)
        .matrixTransform(oldInverse);
      const p = sourcePoint.matrixTransform(newGeo.matrix);
      return [p.x / newGeo.width, p.y / newGeo.height];
    });
    const x0 = Math.max(0, Math.min(...points.map(p => p[0])));
    const y0 = Math.max(0, Math.min(...points.map(p => p[1])));
    const x1 = Math.min(1, Math.max(...points.map(p => p[0])));
    const y1 = Math.min(1, Math.max(...points.map(p => p[1])));
    if (![x0,y0,x1,y1].every(Number.isFinite) || x1 - x0 < .02 || y1 - y0 < .02) return null;
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  };
  let cropEditing = false;
  const selection = document.createElement('div'); selection.className = 'kr-visual-crop-selection';
  const handle = document.createElement('span'); handle.className = 'kr-visual-crop-handle';
  handle.setAttribute('aria-label', t('neg.handleAria'));
  // NEGATIVLAB8H-CROP: four corner handles and four draggable edges.
    handle.classList.add('kr-crop-h'); handle.dataset.h = 'se';
    const cropHandles: HTMLElement[] = [handle];
    for (const h of ['nw', 'n', 'ne', 'e', 's', 'sw', 'w']) {
      const el = document.createElement('span');
      el.className = 'kr-visual-crop-handle kr-crop-h'; el.dataset.h = h;
      el.setAttribute('aria-hidden', 'true');
      cropHandles.push(el);
    }
    selection.append(...cropHandles); overlay.append(selection);
  const clampN = (v: number) => Math.max(0, Math.min(1, v));
  const pointer = (ev: PointerEvent) => {
    const r = overlay.getBoundingClientRect();
    return { x: clampN((ev.clientX - r.left) / Math.max(1, r.width)),
             y: clampN((ev.clientY - r.top) / Math.max(1, r.height)) };
  };
  const showSelection = () => {
    overlay.hidden = !cropEditing;
    if (!visualRect) return;
    selection.style.left = `${visualRect.x * 100}%`;
    selection.style.top = `${visualRect.y * 100}%`;
    selection.style.width = `${visualRect.w * 100}%`;
    selection.style.height = `${visualRect.h * 100}%`;
  };
  let preEditSnapshot: {
    visualRect: CropRect | null;
    cropTrimBaseRect: CropRect | null;
    cropBaseRect: CropRect | null;
    cropMode: 'none' | 'auto' | 'manual' | 'visual';
    cropAspectRatio: number | null;
    aspectId: string;
    cropAspectLocked: boolean;
  } | null = null;
  const startVisual = () => {
    preEditSnapshot = {
      visualRect: visualRect ? { ...visualRect } : null,
      cropTrimBaseRect: cropTrimBaseRect ? { ...cropTrimBaseRect } : null,
      cropBaseRect: cropBaseRect ? { ...cropBaseRect } : null,
      cropMode,
      cropAspectRatio,
      aspectId: cropAspectSelect.value,
      cropAspectLocked,
    };
    if (cropMode === 'manual' && !visualRect) {
      visualRect = trimRectByEdgePercent({ x: 0, y: 0, w: 1, h: 1 }, Number(inset.value));
    }
    syncLockedAspectFromSelect();
    cropEditing = true; dialog.dataset.cropEditing = '1'; cropMode = 'none';
    if (!visualRect) {
      const f = getRotatedFrameSize();
      visualRect = cropAspectRatio && f
        ? fitAspectInRect({ x: 0.06, y: 0.06, w: 0.88, h: 0.88 }, f.w, f.h, cropAspectRatio)
        : { x: .08, y: .08, w: .84, h: .84 };
    }
    cropBaseRect = { ...visualRect };
    schedule(); showSelection();
    cropInfo.textContent = t('neg.drawHint');
  };
  cropButton(t('neg.cropDraw'), startVisual, t('neg.tip.cropDraw'));
  const confirmVisual = () => {
    if (!cropEditing || !visualRect || visualRect.w < .02 || visualRect.h < .02) return;
    cropEditing = false; dialog.dataset.cropEditing = '0'; cropMode = 'visual'; overlay.hidden = true;
    cropTrimBaseRect = { ...visualRect };
    cropBaseRect = { ...visualRect };
    preEditSnapshot = null;
    schedule();
  };
  cropButton(t('neg.cropApply'), confirmVisual, t('neg.tip.cropApply'));
  // Vurder utsnittet: vis hele negativet med utsnittsrammen oppå (redigerbar).
  const REVIEW_CROP_KEY = 'kornrom.negative.reviewCrop.v1';
  const reviewCropLbl = document.createElement('label');
  reviewCropLbl.className = 'kr-neg-review-crop';
  reviewCropLbl.style.cssText = 'display:inline-flex;align-items:center;gap:5px;font-size:11px;cursor:pointer;';
  const reviewCropCb = document.createElement('input');
  reviewCropCb.type = 'checkbox';
  reviewCropCb.checked = localStorage.getItem(REVIEW_CROP_KEY) === '1';
  reviewCropLbl.title = getLocale() === 'en'
    ? 'Show the whole negative with the crop frame on top so you can judge whether the automatic crop is correct. Uncheck (or press Apply) to see the cropped result.'
    : 'Vis hele negativet med utsnittsrammen oppå, slik at du kan vurdere om den automatiske beskjæringen er riktig. Fjern haken (eller trykk Bruk) for å se det beskårne resultatet.';
  reviewCropLbl.append(reviewCropCb, document.createTextNode(getLocale() === 'en' ? 'Show whole negative + crop frame' : 'Vis hele negativet + utsnittsramme'));
  reviewCropCb.addEventListener('change', () => {
    try { localStorage.setItem(REVIEW_CROP_KEY, reviewCropCb.checked ? '1' : '0'); } catch { /* ignore */ }
    if (!source) return;
    if (reviewCropCb.checked && !cropEditing) startVisual();
    else if (!reviewCropCb.checked && cropEditing) {
      if (visualRect && visualRect.w >= .02 && visualRect.h >= .02) confirmVisual();
      else cancelVisual();
    }
  });
  cropBar.append(reviewCropLbl);
  /** Åpner vurderingsvisningen når auto-beskjæringen har funnet en ramme. */
  const openCropReviewWhenReady = (attempt = 0): void => {
    if (!reviewCropCb.checked || !dialog.open || cropEditing) return;
    if (cropMode === 'visual' && visualRect) { startVisual(); return; }
    if (attempt < 30) window.setTimeout(() => openCropReviewWhenReady(attempt + 1), 100);
  };
    // NEGATIVLAB8H-BASE: show the whole negative while measuring the film base, then restore the crop.
    let measuringBase = false;
    let modeBeforeMeasure: 'none' | 'auto' | 'manual' | 'visual' = 'none';
    const measureBaseButton = document.createElement('button'); measureBaseButton.type = 'button';
    measureBaseButton.dataset.negSlot = 'left';
    measureBaseButton.dataset.negAction = 'measureBase';
    measureBaseButton.textContent = t('neg.measureBase');
    measureBaseButton.title = t('neg.measureTip');
    const endMeasure = (): void => {
      if (!measuringBase) return;
      measuringBase = false; cropMode = modeBeforeMeasure;
      canvas.classList.toggle('kr-pipette-cursor', grayPicking || colorPicking);
      if (!grayPicking && !colorPicking) pickLoupe.hidden = true;
      canvas.style.cursor = '';
      measureBaseButton.textContent = t('neg.measureBase');
      measureBaseButton.setAttribute('aria-pressed', 'false');
      measureBaseButton.classList.remove('active');
    };
    measureBaseButton.addEventListener('click', () => {
      if (!source) return;
      if (measuringBase) { endMeasure(); status.textContent = t('neg.measureAborted'); render(); return; }
      if (cropEditing) { if (visualRect && visualRect.w >= .02 && visualRect.h >= .02) confirmVisual(); else cancelVisual(); }
      if (grayPicking) setGrayPicking(false);
      if (physPickMode) { physPickMode = null; renderPhysicsUi(); }
      if (ccPicking) { ccPicking = false; ccCorners = []; renderPhysicsUi(); }
      if (colorPicking) setColorPicking(false);
      if (healPanel.isActive()) healPanel.setActive(false);
      modeBeforeMeasure = cropMode; cropMode = 'none'; measuringBase = true;
      canvas.style.cursor = '';
      canvas.classList.add('kr-pipette-cursor');
      measureBaseButton.textContent = t('neg.measureCancel');
      measureBaseButton.setAttribute('aria-pressed', 'true');
      measureBaseButton.classList.add('active');
      status.textContent = t('neg.measurePrompt');
      render();
    });
  const cancelVisual = () => {
    if (!cropEditing) return;
    cropEditing = false; dialog.dataset.cropEditing = '0'; overlay.hidden = true;
    if (preEditSnapshot) {
      visualRect = preEditSnapshot.visualRect;
      cropTrimBaseRect = preEditSnapshot.cropTrimBaseRect;
      cropBaseRect = preEditSnapshot.cropBaseRect;
      cropMode = preEditSnapshot.cropMode;
      cropAspectRatio = preEditSnapshot.cropAspectRatio;
      cropAspectSelect.value = preEditSnapshot.aspectId;
      cropAspectLocked = preEditSnapshot.cropAspectLocked;
      syncCropLockUi();
      preEditSnapshot = null;
    } else {
      visualRect = null;
      cropTrimBaseRect = null;
      cropBaseRect = null;
      cropAspectRatio = null;
      cropAspectSelect.value = 'free';
      cropMode = 'none';
    }
    schedule();
  };
  overlay.addEventListener('pointerdown', ev => {
    if (ev.button !== 0) return;
    ev.preventDefault(); ev.stopPropagation();
    const p = pointer(ev);
    dragStart = p; dragRect = { ...(visualRect ?? { x: 0, y: 0, w: 0, h: 0 }) };
    const handleEl = (ev.target as HTMLElement).closest<HTMLElement>('[data-h]');
      dragHandle = handleEl?.dataset.h ?? '';
      dragMode = dragHandle ? 'resize' : ev.target === selection ? 'move' : 'draw';
    if (dragMode === 'draw') visualRect = { x: p.x, y: p.y, w: .001, h: .001 };
    drawing = true; overlay.setPointerCapture(ev.pointerId); showSelection();
  });
  overlay.addEventListener('pointermove', ev => {
    if (!drawing || !visualRect) return;
    const p = pointer(ev);
    const f = getRotatedFrameSize();
    const lockedRatio = cropAspectLocked && cropAspectRatio ? cropAspectRatio : null;
    if (dragMode === 'draw') {
      visualRect = drawRectWithAspect(dragStart, p, f?.w ?? 1, f?.h ?? 1, lockedRatio);
      if (f) {
        cropInfo.textContent = `${Math.round(visualRect.w * f.w)} × ${Math.round(visualRect.h * f.h)}${lockedRatio ? ` (${lockedRatio.toFixed(2)})` : ''}`;
      }
    } else if (dragMode === 'move') {
      visualRect.x = Math.max(0, Math.min(1 - dragRect.w, dragRect.x + p.x - dragStart.x));
      visualRect.y = Math.max(0, Math.min(1 - dragRect.h, dragRect.y + p.y - dragStart.y));
    } else {
      // NEGATIVLAB8H-CROP: resizer med låst sideforhold når et forhold (f.eks. 3:2) er valgt og låst.
      visualRect = resizeRectWithAspect(
        dragRect,
        dragHandle,
        p.x - dragStart.x,
        p.y - dragStart.y,
        f?.w ?? 1,
        f?.h ?? 1,
        lockedRatio,
      );
      if (f) {
        cropInfo.textContent = `${Math.round(visualRect.w * f.w)} × ${Math.round(visualRect.h * f.h)}${lockedRatio ? ` (${lockedRatio.toFixed(2)})` : ''}`;
      }
    }
    cropTrimBaseRect = { ...visualRect };
    cropBaseRect = { ...visualRect };
    showSelection();
  });
  const endDraw = () => { drawing = false; };
  overlay.addEventListener('pointerup', endDraw);
  overlay.addEventListener('pointercancel', endDraw);
dialog.addEventListener('keydown', ev => {
  if (ev.defaultPrevented || ev.repeat) return;
  const target = ev.target;
  if (target instanceof HTMLElement && (target.closest('input, textarea, select, [contenteditable="true"]'))) return;
  if (cropEditing) {
    if (ev.key === 'Enter') { ev.preventDefault(); confirmVisual(); }
    if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelVisual(); }
    return;
  }
  if (ev.key === 'Escape' && !ev.ctrlKey && !ev.metaKey && !ev.altKey) {
    if (measuringBase) {
      ev.preventDefault();
      ev.stopPropagation();
      endMeasure();
      status.textContent = t('neg.measureAborted');
      render();
      return;
    }
    if (grayPicking || colorPicking) {
      ev.preventDefault();
      ev.stopPropagation();
      setGrayPicking(false);
      setColorPicking(false);
      return;
    }
    if (healPanel.isActive()) {
      ev.preventDefault();
      ev.stopPropagation();
      healPanel.setActive(false);
      return;
    }
    const tag = (ev.target as HTMLElement | null)?.tagName;
    if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT' && !document.querySelector('dialog:modal')) {
      ev.preventDefault();
      void requestCloseDialog();
      return;
    }
  }
  if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && (ev.key === '[' || ev.key === ']') && healPanel.isActive()) {
    ev.preventDefault();
    const size = healPanel.adjustRadius(ev.key === ']' ? 0.002 : -0.002);
    status.textContent = t('neg.healSizeStatus', { size });
    return;
  }
  if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.key === '\\') {
    ev.preventDefault();
    negativeViewButton.click();
    return;
  }
  if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
    const k = ev.key.toLowerCase();
    if (k === 'z' && !ev.shiftKey) {
      ev.preventDefault();
      const prev = negHistory.undo();
      if (prev) {
        applyingHistory = true;
        try { applySettings(prev); } finally { applyingHistory = false; }
        status.textContent = t('neg.status.undone');
      }
      return;
    }
    if ((k === 'z' && ev.shiftKey) || (k === 'y' && !ev.shiftKey)) {
      ev.preventDefault();
      const next = negHistory.redo();
      if (next) {
        applyingHistory = true;
        try { applySettings(next); } finally { applyingHistory = false; }
        status.textContent = t('neg.status.redone');
      }
      return;
    }
  }
  if (!ev.ctrlKey || ev.metaKey) return;
  let button: HTMLButtonElement | undefined;
  if (!ev.shiftKey && ev.altKey && ev.code === 'KeyJ') button = rotateLeft;
  else if (!ev.shiftKey && ev.altKey && ev.code === 'KeyL') button = rotateRight;
  else if (ev.shiftKey && !ev.altKey && ev.code === 'KeyH') button = flipHorizontal;
  else if (ev.shiftKey && !ev.altKey && ev.code === 'KeyV') button = flipVertical;
  if (button && !button.disabled) { ev.preventDefault(); ev.stopPropagation(); button.click(); }
});
const actions = document.createElement('div'); actions.className = 'kr-negative-actions';
  const reset = document.createElement('button'); reset.type = 'button'; reset.textContent = t('neg.resetBase');
  reset.title = t('neg.tip.resetBase');
  reset.dataset.negAction = 'resetBase';
  const exportButton = document.createElement('button'); exportButton.type = 'button'; exportButton.textContent = t('neg.exportPng'); exportButton.disabled = true;
  exportButton.title = t('neg.tip.exportPng');
  exportButton.dataset.negSlot = 'right';
  exportButton.dataset.negAction = 'exportPng';
  const exportPairButton = document.createElement('button');
  exportPairButton.type = 'button';
  exportPairButton.textContent = t('neg.exportPair');
  exportPairButton.title = t('neg.exportPairTip');
  exportPairButton.dataset.negSlot = 'more';
  exportPairButton.dataset.negAction = 'exportPair';
  exportPairButton.disabled = true;
  const openDemoButton = document.createElement('button');
  openDemoButton.type = 'button';
  openDemoButton.textContent = t('welcome.demoBtn');
  openDemoButton.dataset.negSlot = 'more';
  openDemoButton.dataset.negAction = 'openDemo';
  openDemoButton.addEventListener('click', async () => {
    if (!(await flushNegativeSidecarBeforeNavigate(false))) return;
    void invoke<ArrayBuffer>('load_demo_negative').then((buf) => {
      const blob = new Blob([buf], { type: 'image/jpeg' });
      openNegativeConverter(undefined, { initialBlob: { blob, fileName: 'akerselva-35mm-demo.jpg' } });
    }).catch((err) => { status.textContent = t('welcome.demoErr', { err: String(err) }); });
  });
  const handleOpenTestSamples = async (): Promise<void> => {
    if (!(await flushNegativeSidecarBeforeNavigate(false))) return;
    openTestSamplesDialog((blob, fileName, recommendedMode) => {
      openNegativeConverter(undefined, {
        initialBlob: { blob, fileName },
        initialMode: recommendedMode,
      });
    });
  };
  const openTestSamplesButton = document.createElement('button');
  openTestSamplesButton.type = 'button';
  openTestSamplesButton.textContent = t('neg.samplesBtn');
  openTestSamplesButton.title = t('neg.samplesBtnTip');
  openTestSamplesButton.dataset.negSlot = 'left';
  openTestSamplesButton.dataset.negAction = 'openTestSamples';
  openTestSamplesButton.addEventListener('click', () => { void handleOpenTestSamples(); });
  const openTestSamplesMenuButton = document.createElement('button');
  openTestSamplesMenuButton.type = 'button';
  openTestSamplesMenuButton.textContent = t('neg.samplesMenu');
  openTestSamplesMenuButton.title = t('neg.samplesBtnTip');
  openTestSamplesMenuButton.dataset.negSlot = 'more';
  openTestSamplesMenuButton.dataset.negAction = 'openTestSamplesMenu';
  openTestSamplesMenuButton.addEventListener('click', () => { void handleOpenTestSamples(); });
  let closingDialog = false;
  const requestCloseDialog = async (): Promise<void> => {
    if (closingDialog || !dialog.open) return;
    closingDialog = true;
    try {
      const ok = await flushNegativeSidecarBeforeNavigate(false);
      if (ok && dialog.open) dialog.close();
    } finally {
      closingDialog = false;
    }
  };
  dialog.addEventListener('cancel', (ev) => {
    ev.preventDefault();
    void requestCloseDialog();
  });
  const close = document.createElement('button'); close.type = 'button'; close.textContent = t('neg.close'); close.dataset.negSlot = 'right'; close.dataset.negAction = 'close'; close.addEventListener('click', () => { void requestCloseDialog(); });
  const saveCopy = document.createElement('button');
  saveCopy.type = 'button'; saveCopy.textContent = t('neg.saveCopy');
  saveCopy.title = t('neg.tip.saveCopy');
  saveCopy.dataset.negSlot = 'right';
  saveCopy.dataset.negAction = 'saveCopy';
  saveCopy.disabled = true;
  const openInEditorBtn = document.createElement('button');
  openInEditorBtn.type = 'button';
  openInEditorBtn.textContent = t('neg.openInEditor');
  openInEditorBtn.title = t('neg.openInEditorTip');
  openInEditorBtn.dataset.negSlot = 'right';
  openInEditorBtn.dataset.negAction = 'openInEditor';
  openInEditorBtn.disabled = true;
  let applyingStored = false;
  let sidecarEnabled = false;
  let sidecarLoadError: unknown = null;
  const sidecarStatus = document.createElement('output');
  sidecarStatus.dataset.negSlot = 'status';
  sidecarStatus.setAttribute('aria-live', 'polite');
  sidecarStatus.textContent = t('neg.sidecarNone');
  const copyAll = document.createElement('button'); copyAll.type = 'button';
  copyAll.textContent = t('neg.copyAll');
  copyAll.dataset.negSlot = 'more';
  copyAll.dataset.negAction = 'copyAll';
  const negativeViewButton = document.createElement('button');
  negativeViewButton.type = 'button';
  negativeViewButton.dataset.negSlot = 'left';
  negativeViewButton.dataset.negAction = 'toggleView';
  negativeViewButton.textContent = t('neg.viewOrig');
  // KR-CONVERT-POSITIVE-V1: Explicit conversion action; keep existing settings and crop.
  const convertPositiveButton = document.createElement('button');
  convertPositiveButton.type = 'button';
  convertPositiveButton.dataset.negSlot = 'more';
  convertPositiveButton.dataset.negAction = 'convertPos';
  convertPositiveButton.textContent = t('neg.convertPos');
  convertPositiveButton.title = t('neg.convertPosTip');
  // KR-SMARTBASE-V4-DIAG: Diagnostic only, never silently changes film base.
  // KR-SMARTBASE-V6: propose robust film-base from both long film windows.
  const autoBaseV6Button = document.createElement('button');
  autoBaseV6Button.type = 'button';
  autoBaseV6Button.dataset.negAction = 'autoBase';
  autoBaseV6Button.textContent = t('neg.autoBase');
  autoBaseV6Button.title = t('neg.tip.autoBase');
  const diagnoseBaseButton = document.createElement('button');
  diagnoseBaseButton.type = 'button';
  diagnoseBaseButton.dataset.negAction = 'diagnoseBase';
  diagnoseBaseButton.textContent = t('neg.diagnoseBase');
  diagnoseBaseButton.title = t('neg.tip.diagnoseBase');
  const negativeResetButton = document.createElement('button');
  negativeResetButton.type = 'button';
  negativeResetButton.dataset.negAction = 'resetToNeg';
  negativeResetButton.textContent = t('neg.resetToNeg');
  negativeResetButton.title = t('neg.tip.resetToNeg');
  const averageButton = document.createElement('button');
  averageButton.type = 'button';
  averageButton.dataset.negAction = 'averageBase';
  averageButton.textContent = t('neg.average');
  averageButton.title = t('neg.tip.averageBase');
  const resetAll = document.createElement('button'); resetAll.type = 'button';
  resetAll.dataset.negSlot = 'more';
  resetAll.dataset.negAction = 'resetAll';
  resetAll.textContent = t('neg.resetAll');
  resetAll.title = t('neg.resetAllTip');
  // KORNROM-RESET-KEEP-BASE-V1
  const resetAdjustments = document.createElement('button');
  resetAdjustments.type = 'button';
  resetAdjustments.dataset.negSlot = 'more';
  resetAdjustments.dataset.negAction = 'resetAdjustments';
  resetAdjustments.textContent = t('neg.resetAdj');
  resetAdjustments.title = t('neg.resetAdjTip');
  const undoReset = document.createElement('button'); undoReset.type = 'button';
  undoReset.dataset.negSlot = 'more';
  undoReset.dataset.negAction = 'undoReset';
  undoReset.textContent = t('neg.undoReset'); undoReset.disabled = true;
  // KR-SMART-CONVERT-V1: one transaction; V6 + frame geometry + UltraMax.
  const smartConvertButton = document.createElement('button');
  smartConvertButton.type = 'button';
  smartConvertButton.dataset.negSlot = 'left';
  smartConvertButton.dataset.negAction = 'smartConvert';
  smartConvertButton.textContent = t('neg.smartConvert');
  smartConvertButton.title = t('neg.smartConvertTip');
  // KR-V7-CONFIDENCE-FIX: universal non-orange-assuming film base sampling + frame analysis.
smartConvertButton.addEventListener('click', async () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    const frame = analyzeFilmFrame(source!);
    const hasGoodFrame = Boolean(frame && (frame.quality === 'good' || frame.confidence >= 0.30));
    const proposeUniversalBase = (): { srgb: RGB; linear: [number, number, number] | null; baseClass: FilmBaseClass } | null => {
      if (rawLinear && frame && hasGoodFrame) {
        const ev = estimateFilmBaseFromRebate(
          rawLinear,
          { x: frame.x, y: frame.y, w: frame.w, h: frame.h, angle: frame.angle, obb: frame.obb },
          {
            illuminantRef: activeFlatField?.refRgb ?? null,
            forceMode: colorMode.value === 'bw' ? 'bw' : colorMode.value === 'slide' ? 'slide' : 'color',
          },
        );
        if (ev.measurable && ev.sampleSrgb && ev.sampleLinear) {
          return { srgb: ev.sampleSrgb, linear: ev.sampleLinear, baseClass: ev.baseClass };
        }
        status.textContent = t('neg.v6NoBase', { upper: ev.patchCount, lower: ev.sprocketRejected });
        return null;
      }
      if (!frame || !hasGoodFrame) {
        status.textContent = t('neg.v6Uncertain');
        return null;
      }
      const fallback = measureInitialBase(source!);
      if (fallback) return fallback;
      status.textContent = t('neg.v6NoBase', { upper: 0, lower: 0 });
      return null;
    };
    const scopedRollBase = getScopedRollFilmBase(rollScopeKey(), activeBaseClass !== 'unknown' ? activeBaseClass : undefined);
    const measuredProposal = proposeUniversalBase();
    const proposedBase: RGB | null = measuredProposal?.srgb ?? scopedRollBase?.rgb ?? null;
    const proposedLinear: [number, number, number] | null = measuredProposal?.linear ?? scopedRollBase?.linearRgb ?? null;
    const proposedClass: FilmBaseClass = measuredProposal?.baseClass ?? scopedRollBase?.baseClass ?? 'unknown';
    const rawAngle = hasGoodFrame ? Math.round(frame!.angle * (geometry.mirrorX !== geometry.mirrorY ? -1 : 1) * 10) / 10 : 0;
    const proposedAngle = Number.isFinite(rawAngle) && Math.abs(rawAngle) <= 45 ? rawAngle : 0;

    if (!proposedBase) {
      const goMeasure = await ask(t('neg.smartNoBaseAsk'), { title: t('neg.smartNoBaseTitle'), kind: 'info' });
      if (goMeasure) {
        measureBaseButton.click();
        return;
      }
      // Konverter så mye som mulig uansett (retting, utsnitt og positivvisning).
      if (hasGoodFrame) {
        geometry.straighten = proposedAngle;
        straighten.value = String(geometry.straighten);
        straightenOut.textContent = `${geometry.straighten.toFixed(1)}°`;
        visualRect = null;
        cropBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free';
        autoCrop = null;
        cropMode = 'auto';
      }
      showOriginalNegative = false;
      negativeViewButton.textContent = t('neg.viewOrig');
      try { localStorage.setItem(defaultNegativeKey, '0'); } catch { /* ignore */ }
      if (Number(balanceStrength.value) === 0) {
        balanceStrength.value = '35';
        balanceStrength.dispatchEvent(new Event('input'));
      }
      schedule();
      status.textContent = t('neg.smartPartialOk');
      return;
    }

    if (!hasGoodFrame) {
      status.textContent = t('neg.status.uncertainFrameOrig');
      return;
    }

    if (!(await ask(t('neg.smartConfirm', { base: proposedBase.join(' / '), deg: proposedAngle.toFixed(1) }), { title: t('neg.smartConvert'), kind: 'info' }))) return;
    // Commit only after all independent analyses succeed and user accepts.
    base = proposedBase;
    activeFilmBaseLinear = proposedLinear;
    activeBaseClass = proposedClass;
    activeBaseSource = 'auto';
    baseText.textContent = t('neg.base.smart', { base: base.join(' / ') });
    geometry.straighten = proposedAngle;
straighten.value = String(geometry.straighten);
straightenOut.textContent = `${geometry.straighten.toFixed(1)}°`;
visualRect = null;
cropBaseRect = null; cropAspectRatio = null; cropAspectSelect.value = 'free';
autoCrop = null;
cropMode = 'auto';
    showOriginalNegative = false;
    negativeViewButton.textContent = t('neg.viewOrig');
    if (activeConversionMode === 'physics') {
      if (Number(rawChannelBalance.value) <= 5) {
        rawChannelBalance.value = '75';
        const balOut = rawChannelBalance.parentElement?.querySelector('output');
        if (balOut) balOut.textContent = rawChannelBalance.value;
      }
      if (Number(physZoneSlider.value) === 0) {
        physZoneSlider.value = '45';
        physZoneVal.textContent = '45 %';
      }
    }
    // Behold filmtypen brukeren valgte (ingen hardkodet UltraMax-overstyring).
    schedule();
    status.textContent = t('neg.status.smartApplied');
  });
  actions.append(negativeViewButton, smartConvertButton, convertPositiveButton, measureBaseButton, resetAdjustments, resetAll, undoReset, exportButton, exportPairButton, openDemoButton, openTestSamplesButton, openTestSamplesMenuButton, saveCopy, openInEditorBtn, copyAll, sidecarStatus, close);

  // Filmtype-presets + enkel kopier/lim inn for det åpne negativet (bevarer alltid filmbase, utsnitt og geometri).
  const applyPresetValues = (v: FilmPresetValues): void => {
    colorMode.value = v.colorMode;
    updateDensityControls();
    exposure.value = String(v.exposure);
    gamma.value = String(v.gamma);
    balanceStrength.value = String(v.autoBalance);
    densityStrength.value = String(v.densityStrength);
    densityHighlights.value = String(v.densityHighlights);
    densityColor.value = String(v.densityColor);
    rawRoiCheck.checked = v.rawRoiCheck;
    rawToneCheck.checked = v.rawToneCheck;
    rawToneStrength.value = String(v.rawToneStrength);
    rawChannelBalance.value = String(v.rawChannelBalance);
    useMotifBox.checked = v.useMotifBox;
    excludeTopBox.checked = v.excludeTopBox;
    rollCheck.checked = v.rollCheck;
    if (v.conversionMode !== undefined) {
      activeConversionMode = v.conversionMode;
      activeFilmProfileId = v.filmProfileId;
      syncConvModeUi();
    } else if (v.filmProfileId !== undefined) {
      activeFilmProfileId = v.filmProfileId;
    }
    controls.querySelectorAll<HTMLInputElement>('input[type=range]').forEach(inputEl => {
      const output = inputEl.parentElement?.querySelector('output');
      if (output) output.textContent = inputEl.value;
    });
    for (let i = 0; i < 3; i++) {
      syncRgbMidtoneControl(i, v.rgbMidtones[i]!);
    }
    syncNegativeNumericInputs(dialog);
    schedule();
  };

  const presetBox = document.createElement('div');
  presetBox.className = 'kr-neg-presets';
  let activeConversionMode: NegativeConversionMode = 'physics';
  let activeFilmProfileId: string | undefined;
  setConversionModeFromTab = (mode) => {
    activeConversionMode = mode;
    syncConvModeUi();
  };
  getActiveConversionMode = () => activeConversionMode;
  const convModeBar = document.createElement('div');
  convModeBar.className = 'kr-mode-switch kr-neg-conv-switch';
  convModeBar.setAttribute('role', 'group');
  convModeBar.setAttribute('aria-label', t('neg.convModeAria'));
  const convModeBtns: Array<[NegativeConversionMode, HTMLButtonElement]> = [];
  const legacyBanner = document.createElement('div');
  legacyBanner.className = 'kr-neg-film-rec';
  legacyBanner.setAttribute('role', 'status');
  legacyBanner.hidden = true;
  legacyBanner.style.cssText = 'display:none;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;';
  const legacyBannerText = document.createElement('span');
  legacyBannerText.textContent = t('neg.legacyNotice');
  const legacyUpgradeBtn = document.createElement('button');
  legacyUpgradeBtn.type = 'button';
  legacyUpgradeBtn.className = 'is-primary';
  legacyUpgradeBtn.style.cssText = 'font-size:11px;padding:3px 8px;';
  legacyUpgradeBtn.textContent = t('neg.upgradeToPhysics');
  legacyBanner.append(legacyBannerText, legacyUpgradeBtn);
  const profileSourceEl = document.createElement('p');
  profileSourceEl.className = 'kr-neg-profile-src';
  profileSourceEl.hidden = true;
  const quickRefBar = document.createElement('div');
  quickRefBar.className = 'kr-neg-quickref';
  const quickRefBtn = document.createElement('button');
  quickRefBtn.type = 'button';
  quickRefBtn.textContent = t('neg.selfCal.quickAdd');
  quickRefBtn.title = t('neg.selfCal.quickAddTip');
  const quickRefCount = document.createElement('button');
  quickRefCount.type = 'button';
  quickRefCount.className = 'kr-neg-quickref-count';
  quickRefCount.hidden = true;
  quickRefBar.append(quickRefBtn, quickRefCount);

  const selfCalBox = document.createElement('div');
  selfCalBox.className = 'kr-neg-selfcal';
  selfCalBox.hidden = true;
  const selfCalTitle = document.createElement('strong');
  selfCalTitle.style.cssText = 'font-size:11px;color:var(--accent-text,#f0d7ae);';
  selfCalTitle.textContent = t('neg.selfCal.sectionTitle');
  const selfCalStatus = document.createElement('p');
  selfCalStatus.style.cssText = 'margin:0;color:var(--muted,#b6b2aa);line-height:1.35;';
  const selfCalSug = document.createElement('div');
  selfCalSug.className = 'kr-neg-selfcal-sug';
  selfCalSug.hidden = true;
  const selfCalBtns = document.createElement('div');
  selfCalBtns.className = 'kr-neg-selfcal-btns';
  const selfCalAddCur = document.createElement('button');
  selfCalAddCur.type = 'button';
  selfCalAddCur.textContent = t('neg.selfCal.addCurrent');
  const selfCalAddFiles = document.createElement('button');
  selfCalAddFiles.type = 'button';
  selfCalAddFiles.textContent = t('neg.selfCal.addFiles');
  const selfCalFileInput = document.createElement('input');
  selfCalFileInput.type = 'file';
  selfCalFileInput.multiple = true;
  selfCalFileInput.accept = 'image/jpeg,image/png,image/webp';
  selfCalFileInput.hidden = true;
  const selfCalApply = document.createElement('button');
  selfCalApply.type = 'button';
  selfCalApply.className = 'is-primary';
  selfCalApply.textContent = t('neg.selfCal.apply');
  const selfCalClear = document.createElement('button');
  selfCalClear.type = 'button';
  selfCalClear.textContent = t('neg.selfCal.clear');
  selfCalBtns.append(selfCalAddCur, selfCalAddFiles, selfCalApply, selfCalClear, selfCalFileInput);
  const selfCalList = document.createElement('div');
  selfCalList.className = 'kr-neg-selfcal-list';
  selfCalBox.append(selfCalTitle, selfCalStatus, selfCalSug, selfCalBtns, selfCalList);

  // Fase 2: kompakte Fysikk v2-verktøy (2-punkts nøytral + flattbilde) — kun synlig i Fysikk v2-fanen.
  let activeFlatField: FlatFieldGrid | null = loadSavedFlatField();
  let activeDecodeSpace: 'srgb-cam' | 'raw-neutral' = 'srgb-cam';
  let activeOutputColor: 'srgb' | 'rec2020' = 'srgb';
  let loadedRawWb = 0;
  let loadedRawOutputColor = 0;
  let rawReloadSeq = 0;
  const isRawSource = raw ? isRawNegativeFileName(raw.fileName) : false;
  const getEffectiveOutputColor = (): 'srgb' | 'rec2020' =>
    colorMode.value === 'rawlinear' && activeOutputColor === 'rec2020' ? 'rec2020' : 'srgb';
  const getRawDecodeArgs = (): { wb: number; outputColor: number } => {
    if (!raw || !isRawSource || colorMode.value !== 'rawlinear') {
      return { wb: 0, outputColor: 0 };
    }
    return {
      wb: activeDecodeSpace === 'raw-neutral' ? 2 : 0,
      outputColor: activeOutputColor === 'rec2020' ? 1 : 0,
    };
  };
  let activeColorChecker: Matrix3x3 | null = null;
  let lastCcKey = '';
  const syncColorCheckerForStock = (): void => {
    const stockKey = activeFilmProfileId ?? '__unknown__';
    const nextKey = `${activeDecodeSpace}|${stockKey}`;
    if (nextKey === lastCcKey) return;
    lastCcKey = nextKey;
    activeColorChecker = loadSavedColorCheckerMatrix({
      decodeSpace: activeDecodeSpace,
      filmStockId: stockKey,
    });
  };
  let activeBaseSource: PhysicsBaseSource = 'none';
  let activeBaseClass: FilmBaseClass = 'unknown';
  let activeFilmBaseLinear: [number, number, number] | null = null;
  const rollScopeKey = (): string => {
    const meta = getNegativeRollMeta();
    if (meta && meta.trim().length > 0) return meta.trim();
    const first = getNegativeRoll()[0]?.fileName ?? raw?.fileName ?? 'single';
    return `roll:${first}`;
  };
  let lockedAnchors: LockedDensityAnchors | null = null;
  let lastComputedAnchors: LockedDensityAnchors | null = null;
  let lastZoneAnalysis: ZoneAnalysisResult | null = null;
  let showZoneOverlay = false;
  let zoneGridMode: '5x4' | '8x6' = '5x4';
  let ccCorners: Point2D[] = [];
  let ccPicking = false;
  let physDarkLinear: [number, number, number] | null = null;
  let physLightLinear: [number, number, number] | null = null;
  let physPickMode: 'dark' | 'light' | null = null;
  const activeNeutralPair = (): NeutralPointPair | null =>
    physDarkLinear && physLightLinear ? { darkLinear: physDarkLinear, lightLinear: physLightLinear } : null;

  const physicsBox = document.createElement('div');
  physicsBox.className = 'kr-neg-selfcal';
  physicsBox.hidden = true;
  const physTitle = document.createElement('strong');
  physTitle.style.cssText = 'font-size:11px;color:var(--accent-text,#f0d7ae);';
  physTitle.textContent = t('neg.phys.sectionTitle');
  const physStatusEl = document.createElement('p');
  physStatusEl.className = 'kr-neg-selfcal-status';
  const physNeutralRow = document.createElement('div');
  physNeutralRow.className = 'kr-neg-selfcal-btns';
  const physDarkBtn = document.createElement('button');
  physDarkBtn.type = 'button';
  physDarkBtn.textContent = t('neg.phys.darkBtn');
  physDarkBtn.title = t('neg.tip.physDark');
  const physLightBtn = document.createElement('button');
  physLightBtn.type = 'button';
  physLightBtn.textContent = t('neg.phys.lightBtn');
  physLightBtn.title = t('neg.tip.physLight');
  const physClearNeutralBtn = document.createElement('button');
  physClearNeutralBtn.type = 'button';
  physClearNeutralBtn.textContent = t('neg.phys.clearNeutral');
  physClearNeutralBtn.title = t('neg.tip.physClearNeutral');
  physNeutralRow.append(physDarkBtn, physLightBtn, physClearNeutralBtn);

  const physFfRow = document.createElement('div');
  physFfRow.className = 'kr-neg-selfcal-btns';
  const physFfUseBtn = document.createElement('button');
  physFfUseBtn.type = 'button';
  physFfUseBtn.textContent = t('neg.phys.ffUseBtn');
  physFfUseBtn.title = t('neg.tip.physFfUse');
  const physFfClearBtn = document.createElement('button');
  physFfClearBtn.type = 'button';
  physFfClearBtn.textContent = t('neg.phys.ffClearBtn');
  physFfClearBtn.title = t('neg.tip.physFfClear');
  physFfRow.append(physFfUseBtn, physFfClearBtn);

  const physRollRow = document.createElement('div');
  physRollRow.className = 'kr-neg-selfcal-btns';
  const physLockBtn = document.createElement('button');
  physLockBtn.type = 'button';
  physLockBtn.title = t('neg.tip.physLock');
  const physCcBtn = document.createElement('button');
  physCcBtn.type = 'button';
  physCcBtn.textContent = t('neg.phys.ccBtn');
  physCcBtn.title = t('neg.tip.physCc');
  const physCcClearBtn = document.createElement('button');
  physCcClearBtn.type = 'button';
  physCcClearBtn.textContent = t('neg.phys.ccClearBtn');
  physCcClearBtn.title = t('neg.tip.physCcClear');
  physRollRow.append(physLockBtn, physCcBtn, physCcClearBtn);

  const physSogRow = document.createElement('label');
  physSogRow.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:11px;margin-top:4px;';
  physSogRow.title = t('neg.tip.physSog');
  const physSogLbl = document.createElement('span');
  physSogLbl.textContent = t('neg.phys.sogLabel');
  const physSogSlider = document.createElement('input');
  physSogSlider.type = 'range';
  physSogSlider.min = '0';
  physSogSlider.max = '100';
  physSogSlider.value = '0';
  physSogSlider.title = t('neg.tip.physSog');
  physSogSlider.style.flex = '1';
  const physSogVal = document.createElement('span');
  physSogVal.textContent = '0 %';
  physSogSlider.addEventListener('input', () => {
    physSogVal.textContent = `${physSogSlider.value} %`;
    updateStep5Badge?.();
    schedule(true);
  });
  physSogRow.append(physSogLbl, physSogSlider, physSogVal);

  const physZoneRow = document.createElement('label');
  physZoneRow.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:11px;margin-top:4px;';
  physZoneRow.title = t('neg.tip.physZone');
  const physZoneLbl = document.createElement('span');
  physZoneLbl.textContent = t('neg.phys.zoneLabel');
  const physZoneSlider = document.createElement('input');
  physZoneSlider.type = 'range';
  physZoneSlider.min = '0';
  physZoneSlider.max = '100';
  physZoneSlider.value = '0';
  physZoneSlider.title = t('neg.tip.physZone');
  physZoneSlider.style.flex = '1';
  const physZoneVal = document.createElement('span');
  physZoneVal.textContent = '0 %';
  const physZoneBtn = document.createElement('button');
  physZoneBtn.type = 'button';
  physZoneBtn.textContent = t('neg.phys.zoneShowBtn');
  physZoneBtn.title = t('neg.tip.physZoneShow');
  physZoneBtn.style.cssText = 'font-size:10px;padding:2px 6px;';
  const physZoneGridBtn = document.createElement('button');
  physZoneGridBtn.type = 'button';
  physZoneGridBtn.textContent = '5×4';
  physZoneGridBtn.title = t('neg.phys.zoneGridTip');
  physZoneGridBtn.style.cssText = 'font-size:10px;padding:2px 5px;';
  physZoneGridBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    zoneGridMode = zoneGridMode === '5x4' ? '8x6' : '5x4';
    physZoneGridBtn.textContent = zoneGridMode === '5x4' ? '5×4' : '8×6';
    schedule();
  });
  physZoneSlider.addEventListener('input', () => {
    physZoneVal.textContent = `${physZoneSlider.value} %`;
    updateStep5Badge?.();
    schedule(true);
  });
  physZoneBtn.addEventListener('click', (ev) => {
    ev.preventDefault();
    showZoneOverlay = !showZoneOverlay;
    physZoneBtn.textContent = showZoneOverlay ? t('neg.phys.zoneHideBtn') : t('neg.phys.zoneShowBtn');
    physZoneBtn.setAttribute('aria-pressed', String(showZoneOverlay));
    schedule();
  });
  physZoneRow.append(physZoneLbl, physZoneSlider, physZoneVal, physZoneGridBtn, physZoneBtn);

  const physZoneSummary = document.createElement('p');
  physZoneSummary.className = 'kr-neg-selfcal-status';
  physZoneSummary.style.marginTop = '2px';
  physZoneSummary.hidden = true;

  const physLoc = getLocale();
  const physGamutRow = document.createElement('div');
  physGamutRow.className = 'kr-neg-selfcal-btns';
  physGamutRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:11px;margin-top:4px;';
  const physRawNeutralLbl = document.createElement('label');
  physRawNeutralLbl.style.cssText = 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;';
  const physRawNeutralCb = document.createElement('input');
  physRawNeutralCb.type = 'checkbox';
  physRawNeutralCb.dataset.negOption = 'rawNeutral';
  physRawNeutralLbl.title = physLoc === 'en'
    ? 'Decode RAW without camera white balance (neutral sensor WB) and enable wide gamut'
    : physLoc === 'se'
      ? 'Dekode RAW almmá kamera-vielgesbáikkálašvuođa haga ja bijá johtui govda ivdneguovllu'
      : 'Dekod RAW uten kamera-hvitbalanse (nøytral sensor-WB) og aktiver bredt fargerom';
  physRawNeutralLbl.append(
    physRawNeutralCb,
    document.createTextNode(
      physLoc === 'en' ? 'Neutral RAW (raw-neutral)' : physLoc === 'se' ? 'Neutrála RAW (raw-neutral)' : 'Nøytral RAW (raw-neutral)',
    ),
  );
  const physRec2020Lbl = document.createElement('label');
  physRec2020Lbl.style.cssText = 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;';
  const physRec2020Cb = document.createElement('input');
  physRec2020Cb.type = 'checkbox';
  physRec2020Cb.dataset.negOption = 'rec2020';
  physRec2020Lbl.title = physLoc === 'en'
    ? 'Decode RAW in linear Rec.2020 wide gamut with soft roll-off to sRGB (prevents orange-mask clipping)'
    : physLoc === 'se'
      ? 'Dekode RAW lineára Rec.2020 govda ivdneguovllus ja dipma sRGB-heivehemiin'
      : 'Dekod RAW i lineært Rec.2020 bredt fargerom med myk overgang til sRGB (hindrer klipping av oransjemaske)';
  physRec2020Lbl.append(
    physRec2020Cb,
    document.createTextNode(
      physLoc === 'en' ? 'Wide Gamut (Rec.2020)' : physLoc === 'se' ? 'Govda ivdneguovlu (Rec.2020)' : 'Bredt fargerom (Rec.2020)',
    ),
  );
  physGamutRow.append(physRawNeutralLbl, physRec2020Lbl);

  physicsBox.append(physTitle, physStatusEl, physNeutralRow, physFfRow, physRollRow, physSogRow, physZoneRow, physGamutRow, physZoneSummary);

  const renderPhysicsUi = (): void => {
    physDarkBtn.setAttribute('aria-pressed', String(physPickMode === 'dark'));
    physLightBtn.setAttribute('aria-pressed', String(physPickMode === 'light'));
    physCcBtn.setAttribute('aria-pressed', String(ccPicking));
    physLockBtn.setAttribute('aria-pressed', String(Boolean(lockedAnchors)));
    physLockBtn.textContent = lockedAnchors ? t('neg.phys.unlockBtn') : t('neg.phys.lockBtn');
    physClearNeutralBtn.disabled = !physDarkLinear && !physLightLinear;
    physFfClearBtn.disabled = !activeFlatField;
    physCcClearBtn.disabled = !activeColorChecker;
    const canWideRaw = isRawSource && colorMode.value === 'rawlinear';
    physRawNeutralCb.disabled = !canWideRaw;
    physRec2020Cb.disabled = !canWideRaw;
    physRawNeutralCb.checked = canWideRaw && activeDecodeSpace === 'raw-neutral';
    physRec2020Cb.checked = canWideRaw && activeOutputColor === 'rec2020';
    const parts: string[] = [];
    if (canWideRaw && activeOutputColor === 'rec2020') parts.push('Rec.2020');
    if (canWideRaw && activeDecodeSpace === 'raw-neutral') parts.push('raw-neutral');
    if (activeFlatField) parts.push(t('neg.phys.partFf'));
    if (lockedAnchors) parts.push(t('neg.phys.partLock'));
    if (activeColorChecker) parts.push(t('neg.phys.partCc'));
    if (physDarkLinear && physLightLinear) parts.push(t('neg.phys.part2pt'));
    else if (physDarkLinear) parts.push(t('neg.phys.partDark'));
    else if (physLightLinear) parts.push(t('neg.phys.partLight'));
    physStatusEl.textContent = parts.length > 0
      ? t('neg.phys.statusActive', { parts: parts.join(' · ') })
      : t('neg.phys.statusNone');
    updateStep5Badge?.();
  };
  physDarkBtn.addEventListener('click', () => {
    if (!rawLinear) { status.textContent = t('neg.phys.pickNeedRaw'); return; }
    if (grayPicking) setGrayPicking(false);
    if (colorPicking) setColorPicking(false);
    if (measuringBase) endMeasure();
    physPickMode = physPickMode === 'dark' ? null : 'dark';
    canvas.style.cursor = physPickMode ? 'crosshair' : '';
    if (physPickMode) status.textContent = t('neg.phys.pickDark');
    renderPhysicsUi();
  });
  physLightBtn.addEventListener('click', () => {
    if (!rawLinear) { status.textContent = t('neg.phys.pickNeedRaw'); return; }
    if (grayPicking) setGrayPicking(false);
    if (colorPicking) setColorPicking(false);
    if (measuringBase) endMeasure();
    physPickMode = physPickMode === 'light' ? null : 'light';
    canvas.style.cursor = physPickMode ? 'crosshair' : '';
    if (physPickMode) status.textContent = t('neg.phys.pickLight');
    renderPhysicsUi();
  });
  physClearNeutralBtn.addEventListener('click', () => {
    physDarkLinear = null;
    physLightLinear = null;
    physPickMode = null;
    canvas.style.cursor = '';
    renderPhysicsUi();
    schedule();
  });
  physFfUseBtn.addEventListener('click', () => {
    if (!rawLinear) { status.textContent = t('neg.phys.ffNeedRaw'); return; }
    const grid = buildFlatFieldGrid(rawLinear);
    if (!grid) { status.textContent = t('neg.phys.ffFail'); return; }
    activeFlatField = grid;
    saveFlatField(grid);
    renderPhysicsUi();
    status.textContent = t('neg.phys.ffSaved', { w: grid.width, h: grid.height });
    schedule();
  });
  physFfClearBtn.addEventListener('click', () => {
    activeFlatField = null;
    saveFlatField(null);
    renderPhysicsUi();
    status.textContent = t('neg.phys.ffCleared');
    schedule();
  });
  physLockBtn.addEventListener('click', () => {
    if (lockedAnchors) {
      lockedAnchors = null;
      status.textContent = t('neg.phys.unlocked');
    } else if (lastComputedAnchors) {
      lockedAnchors = {
        loC: [...lastComputedAnchors.loC] as [number, number, number],
        hiC: [...lastComputedAnchors.hiC] as [number, number, number],
      };
      status.textContent = t('neg.phys.locked');
    } else {
      status.textContent = t('neg.phys.lockNeedFrame');
    }
    renderPhysicsUi();
    schedule();
  });
  physCcBtn.addEventListener('click', () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    if (physPickMode) { physPickMode = null; }
    if (grayPicking) setGrayPicking(false);
    if (colorPicking) setColorPicking(false);
    if (measuringBase) endMeasure();
    ccPicking = !ccPicking;
    ccCorners = [];
    canvas.style.cursor = ccPicking ? 'crosshair' : '';
    if (ccPicking) status.textContent = t('neg.phys.ccPickStep', { n: '1' });
    renderPhysicsUi();
  });
  physCcClearBtn.addEventListener('click', () => {
    activeColorChecker = null;
    saveColorCheckerMatrix(null);
    ccPicking = false;
    ccCorners = [];
    canvas.style.cursor = '';
    status.textContent = t('neg.phys.ccCleared');
    renderPhysicsUi();
    schedule();
  });
  physRawNeutralCb.addEventListener('change', () => {
    activeDecodeSpace = physRawNeutralCb.checked ? 'raw-neutral' : 'srgb-cam';
    if (physRawNeutralCb.checked && colorMode.value === 'rawlinear') {
      activeOutputColor = 'rec2020';
      physRec2020Cb.checked = true;
    }
    syncColorCheckerForStock();
    renderPhysicsUi();
    saveGuard.markEdited();
    if (!applyingStored && !applyingHistory && source) negHistory.touched();
    if (isRawSource && raw && source) {
      void reloadRawPreviewIfNeeded?.();
    } else {
      schedule();
    }
  });
  physRec2020Cb.addEventListener('change', () => {
    activeOutputColor = physRec2020Cb.checked ? 'rec2020' : 'srgb';
    renderPhysicsUi();
    saveGuard.markEdited();
    if (!applyingStored && !applyingHistory && source) negHistory.touched();
    if (isRawSource && raw && source) {
      void reloadRawPreviewIfNeeded?.();
    } else {
      schedule();
    }
  });
  renderPhysicsUi();

  const renderSelfCalUi = (): void => {
    const samples = getSelfCalibrationSamples();
    const sum = computeSelfCalibrationSummary(samples);
    selfCalApply.disabled = sum.count === 0;
    selfCalClear.disabled = sum.count === 0;
    quickRefCount.hidden = sum.count === 0;
    quickRefCount.textContent = t('neg.selfCal.quickCount', { n: sum.count });
    if (sum.count === 0) {
      selfCalStatus.textContent = t('neg.selfCal.empty');
      selfCalSug.hidden = true;
      selfCalList.replaceChildren();
      return;
    }
    const confLabel = sum.confidence === 'high'
      ? t('neg.selfCal.confHigh')
      : sum.confidence === 'medium'
        ? t('neg.selfCal.confMedium')
        : t('neg.selfCal.confLow');
    const films = sum.byFilm.map((f) => `${f.label} (${f.count})`).join(', ');
    selfCalStatus.textContent = t('neg.selfCal.status', { n: sum.count, conf: confLabel, films });
    const evStr = `${sum.suggestedExposure >= 0 ? '+' : ''}${sum.suggestedExposure.toFixed(1)}`;
    const rgbStr = sum.suggestedRgbMidtones.map((v) => `${v >= 0 ? '+' : ''}${Math.round(v * 100)}`).join('/');
    selfCalSug.textContent = t('neg.selfCal.suggested', {
      ev: evStr,
      gam: sum.suggestedGamma.toFixed(2),
      rgb: rgbStr,
      con: sum.avgContrast.toFixed(2),
    });
    selfCalSug.hidden = false;
    selfCalList.replaceChildren(
      ...samples.map((s) => {
        const row = document.createElement('div');
        row.className = 'kr-neg-selfcal-item';
        const label = document.createElement('span');
        label.textContent = `${s.name} · ${s.filmLabel} (γ ${s.gamma.toFixed(2)}, k ${s.contrast.toFixed(2)})`;
        label.title = label.textContent;
        const rm = document.createElement('button');
        rm.type = 'button';
        rm.textContent = '×';
        rm.title = t('neg.selfCal.removeTip');
        rm.addEventListener('click', () => {
          const prev = getSelfCalibrationSamples();
          const idx = prev.findIndex((item) => item.id === s.id);
          removeSelfCalibrationSample(s.id);
          if (idx >= 0 && referenceProfileCount() === prev.length) {
            removeReferencePairAt(idx);
          }
          if (!hasReferenceProfile()) {
            refCheck.checked = false;
            refCheck.disabled = true;
          }
          renderSelfCalUi();
          schedule();
        });
        row.append(label, rm);
        return row;
      }),
    );
  };

  const currentFilmLabel = (): string => {
    const chosen = BUILTIN_FILM_PRESETS.find((p) => p.id === presetSelect.value);
    return chosen ? shortFilmLabel(chosen.id, chosen.name) : colorMode.value;
  };

  const currentModeLabel = (): string => (
    activeConversionMode === 'calibrated'
      ? t('neg.convCalibrated')
      : activeConversionMode === 'profile'
        ? t('neg.convProfile')
        : activeConversionMode === 'custom'
          ? t('neg.convCustom')
          : activeConversionMode === 'physics'
            ? t('neg.convPhysics')
            : t('neg.convAuto')
  );

  // Felles ROI-hjelper slik at BÅDE konvertering og referanselæring bruker nøyaktig samme filmrute
  // (uten sorte/oransje filmkanter utenfor utsnittet).
  const buildLinearRegion = (lin: LinearRgb | null = rawLinear): LinearAnalysisRegion | undefined => {
    if (!lin || !rawRoiCheck.checked || !visualRect || visualRect.w <= 0.02 || visualRect.h <= 0.02) {
      return undefined;
    }
    const geo = computeGeometryOutputMatrix(lin.width, lin.height, geometry);
    return {
      rect: { ...visualRect },
      matrix: geo.matrix,
      outputWidth: geo.width,
      outputHeight: geo.height,
    };
  };

  const addCurrentAsReference = (): void => {
    if (!source || !canvas.width || !canvas.height) {
      status.textContent = t('neg.openFirst');
      return;
    }
    const cctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!cctx) return;
    if (showOriginalNegative) {
      showOriginalNegative = false;
      negativeViewButton.textContent = t('neg.viewOrig');
      render(false);
    } else if (renderScheduler.isFastPending()) {
      renderScheduler.settleNow();
    }
    const img = cctx.getImageData(0, 0, canvas.width, canvas.height);
    const name = raw?.fileName ?? t('neg.refDefaultName');
    const sample = analyzeReferenceImage(img, name, {
      filmLabel: `${currentFilmLabel()} (${currentModeLabel()})`,
      exposure: Number(exposure.value),
      gamma: Number(gamma.value),
      rgbMidtones: [...rgbShifts] as [number, number, number],
    });
    const list = addSelfCalibrationSample(sample);
    if (rawLinear && rawLinear.width === source.width && rawLinear.height === source.height) {
      const learned = learnReferencePairNow(rawLinear, base, img, buildLinearRegion(), activeConversionMode === 'custom');
      if (learned) {
        refCheck.disabled = false;
        if (activeConversionMode === 'custom') refCheck.checked = true;
      }
    }
    renderSelfCalUi();
    status.textContent = t('neg.selfCal.added', { name, n: list.length });
  };

  selfCalAddCur.addEventListener('click', addCurrentAsReference);
  quickRefBtn.addEventListener('click', addCurrentAsReference);
  quickRefCount.addEventListener('click', () => {
    labLayout?.openStep?.('advColor');
    selfCalBox.hidden = false;
    selfCalBox.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
  });

  selfCalAddFiles.addEventListener('click', () => selfCalFileInput.click());
  selfCalFileInput.addEventListener('change', async () => {
    const files = Array.from(selfCalFileInput.files ?? []);
    selfCalFileInput.value = '';
    if (!files.length) return;
    let added = 0;
    for (const file of files) {
      try {
        const bmp = await createImageBitmap(file);
        const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
        const tc = document.createElement('canvas');
        tc.width = Math.max(1, Math.round(bmp.width * scale));
        tc.height = Math.max(1, Math.round(bmp.height * scale));
        const tctx = tc.getContext('2d');
        if (!tctx) { bmp.close(); continue; }
        tctx.drawImage(bmp, 0, 0, tc.width, tc.height);
        bmp.close();
        const img = tctx.getImageData(0, 0, tc.width, tc.height);
        tc.width = 0; tc.height = 0;
        const sample = analyzeReferenceImage(img, file.name, { filmLabel: `${currentFilmLabel()} (fil)` });
        addSelfCalibrationSample(sample);
        if (rawLinear && source && rawLinear.width === source.width && rawLinear.height === source.height) {
          const learned = learnReferencePairNow(rawLinear, base, img, buildLinearRegion(), activeConversionMode === 'custom');
          if (learned) {
            refCheck.disabled = false;
            if (activeConversionMode === 'custom') refCheck.checked = true;
          }
        }
        added++;
      } catch { /* hopp over uleselig fil */ }
    }
    renderSelfCalUi();
    if (added > 0) {
      status.textContent = t('neg.selfCal.added', { name: files[0]!.name, n: getSelfCalibrationSamples().length });
      if (rawLinear) schedule();
    }
  });

  selfCalApply.addEventListener('click', () => {
    const sum = computeSelfCalibrationSummary(getSelfCalibrationSamples());
    if (sum.count === 0) return;
    colorMode.value = 'rawlinear';
    rollCheck.checked = false;
    rawRoiCheck.checked = true;
    useMotifBox.checked = true;
    exposure.value = String(sum.suggestedExposure);
    gamma.value = String(sum.suggestedGamma);
    balanceStrength.value = '0';
    controls.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((inputEl) => {
      const out = inputEl.parentElement?.querySelector('output');
      if (out) out.textContent = inputEl.value;
    });
    for (let i = 0; i < 3; i++) {
      syncRgbMidtoneControl(i, sum.suggestedRgbMidtones[i]!);
    }
    syncNegativeNumericInputs(dialog);
    if (hasReferenceProfile()) {
      refCheck.disabled = false;
      refCheck.checked = true;
      setReferenceProfileEnabled(true);
    }
    activeConversionMode = 'custom';
    syncConvModeUi();
    showOriginalNegative = false;
    negativeViewButton.textContent = t('neg.viewOrig');
    status.textContent = t('neg.selfCal.applied', { n: sum.count });
    schedule();
  });

  selfCalClear.addEventListener('click', async () => {
    const count = getSelfCalibrationSamples().length;
    if (count === 0) return;
    const ok = await ask(t('neg.selfCal.clearAsk', { n: count }), {
      title: t('neg.selfCal.clearTitle'),
      kind: 'warning',
    });
    if (!ok) return;
    clearSelfCalibrationSamples();
    clearReferenceProfile();
    refCheck.checked = false;
    refCheck.disabled = true;
    renderSelfCalUi();
    schedule();
  });

  const syncConvModeUi = (): void => {
    const showColorControls = shouldShowStockProfileControls(colorMode.value);
    const isLegacy = showColorControls && isLegacyConversionMode({ colorMode: colorMode.value, conversionMode: activeConversionMode });
    convModeBar.hidden = !showColorControls;
    let visibleBtns = 0;
    for (const [m, btn] of convModeBtns) {
      const isDefaultVisible = m === 'physics' || m === 'calibrated';
      btn.hidden = !isDefaultVisible && activeConversionMode !== m;
      if (!btn.hidden) visibleBtns++;
      btn.setAttribute('aria-pressed', String(m === activeConversionMode));
    }
    convModeBar.style.gridTemplateColumns = `repeat(${Math.max(1, visibleBtns)}, minmax(0, 1fr))`;
    legacyBanner.hidden = !isLegacy;
    legacyBanner.style.display = isLegacy ? 'flex' : 'none';
    quickRefBar.hidden = !showColorControls || activeConversionMode === 'custom';
    selfCalBox.hidden = !showColorControls;
    physicsBox.hidden = !showColorControls || activeConversionMode !== 'physics';
    refreshQuickSettings();
    syncColorCheckerForStock();
    renderSelfCalUi();
    renderPhysicsUi();
    const prof = activeFilmProfileId ? getFilmProfileById(activeFilmProfileId) : null;
    if (!showColorControls) {
      profileSourceEl.hidden = true;
    } else if (activeConversionMode === 'physics' && prof) {
      profileSourceEl.hidden = false;
      profileSourceEl.textContent = t('neg.physicsProfileHint', { name: `${prof.brand} ${prof.name}`, process: prof.process });
    } else if (activeConversionMode === 'physics') {
      profileSourceEl.hidden = false;
      profileSourceEl.textContent = t('neg.physicsHint');
    } else if (activeConversionMode === 'profile' && prof) {
      profileSourceEl.hidden = false;
      profileSourceEl.textContent = t('neg.profileSource', { name: `${prof.brand} ${prof.name}`, process: prof.process });
    } else if (activeConversionMode === 'calibrated') {
      profileSourceEl.hidden = false;
      profileSourceEl.textContent = t('neg.calibratedHint');
    } else {
      profileSourceEl.hidden = true;
    }
    filmRecEl.hidden = !showColorControls;
    if (colorMode.value === 'slide') {
      filmGrid.hidden = true;
    } else {
      filmGrid.hidden = false;
      const wantedMode = colorMode.value === 'bw' ? 'bw' : 'rawlinear';
      filmGrid.querySelectorAll<HTMLButtonElement>('.kr-neg-film-btn').forEach((btn) => {
        btn.hidden = btn.dataset.filmColorMode !== wantedMode;
      });
    }
    updateStep5Badge?.();
  };
  syncStep3AndLegacyUi = syncConvModeUi;
  legacyUpgradeBtn.addEventListener('click', () => {
    const upgraded = upgradeSettingsToPhysicsV2(
      snapshot(),
      getFilmProfileForPreset(presetSelect.value)?.id,
    );
    activeConversionMode = 'physics';
    activeFilmProfileId = upgraded.filmProfileId;
    colorMode.value = 'rawlinear';
    rollCheck.checked = false;
    setReferenceProfileEnabled(false);
    refCheck.checked = false;
    rawRoiCheck.checked = true;
    useMotifBox.checked = true;
    balanceStrength.value = '0';
    rawChannelBalance.value = String(upgraded.rawChannelBalance ?? 75);
    [controls, advColorBody].forEach((root) => {
      root.querySelectorAll<HTMLInputElement>('input[type=range]').forEach((inputEl) => {
        const output = inputEl.parentElement?.querySelector('output');
        if (output) output.textContent = inputEl.value;
      });
    });
    updateDensityControls();
    syncColorModeOptions();
    syncConvModeUi();
    showOriginalNegative = false;
    negativeViewButton.textContent = t('neg.viewOrig');
    status.textContent = t('neg.upgradedToPhysics');
    schedule();
  });
  for (const [m, labelKey, tipKey] of [
    ['physics', 'neg.convPhysicsAuto', 'neg.convPhysicsTip'],
    ['calibrated', 'neg.convCalibrated', 'neg.convCalibratedTip'],
    ['auto', 'neg.convAuto', 'neg.convAutoTip'],
    ['profile', 'neg.convProfile', 'neg.convProfileTip'],
    ['custom', 'neg.convCustom', 'neg.convCustomTip'],
  ] as const) {
    const b = document.createElement('button');
    b.type = 'button';
    b.dataset.convMode = m;
    b.textContent = t(labelKey);
    b.title = t(tipKey);
    b.addEventListener('click', () => {
      activeConversionMode = m;
      if (m === 'profile') {
        const chosenProf = getFilmProfileForPreset(presetSelect.value) ?? getFilmProfileById(activeFilmProfileId ?? '') ?? getFilmProfileForPreset('builtin:portra-400');
        if (chosenProf) activeFilmProfileId = chosenProf.id;
        rollCheck.checked = false;
        setReferenceProfileEnabled(false);
        refCheck.checked = false;
        colorMode.value = 'rawlinear';
        rawRoiCheck.checked = true;
        useMotifBox.checked = true;
        balanceStrength.value = '0';
      } else if (m === 'calibrated') {
        rollCheck.checked = true;
        setReferenceProfileEnabled(false);
        refCheck.checked = false;
        colorMode.value = 'rawlinear';
        rawRoiCheck.checked = true;
        useMotifBox.checked = true;
        rawToneCheck.checked = false;
        rawToneStrength.value = '0';
        rawChannelBalance.value = '0';
        balanceStrength.value = '0';
      } else if (m === 'custom') {
        rollCheck.checked = false;
        colorMode.value = 'rawlinear';
        rawRoiCheck.checked = true;
        useMotifBox.checked = true;
        if (hasReferenceProfile()) {
          refCheck.disabled = false;
          refCheck.checked = true;
          setReferenceProfileEnabled(true);
        }
      } else if (m === 'physics') {
        const chosenProf = getFilmProfileById(activeFilmProfileId ?? '') ?? getFilmProfileForPreset(presetSelect.value);
        if (chosenProf) activeFilmProfileId = chosenProf.id;
        rollCheck.checked = false;
        setReferenceProfileEnabled(false);
        refCheck.checked = false;
        colorMode.value = 'rawlinear';
        rawRoiCheck.checked = true;
        useMotifBox.checked = true;
        balanceStrength.value = '0';
        // Restore sane per-channel density balance when switching from Kalibrert/Auto (which set 0).
        if (Number(rawChannelBalance.value) <= 5) {
          rawChannelBalance.value = '75';
          const out = rawChannelBalance.parentElement?.querySelector('output');
          if (out) out.textContent = rawChannelBalance.value;
        }
      } else {
        rollCheck.checked = false;
        setReferenceProfileEnabled(false);
        refCheck.checked = false;
        colorMode.value = 'rawlinear';
        rawRoiCheck.checked = true;
        useMotifBox.checked = true;
      }
      updateDensityControls();
      syncConvModeUi();
      showOriginalNegative = false;
      negativeViewButton.textContent = t('neg.viewOrig');
      schedule();
    });
    convModeBtns.push([m, b]);
    convModeBar.append(b);
  }
  const filmRecEl = document.createElement('p');
  filmRecEl.className = 'kr-neg-film-rec is-calibrated';
  filmRecEl.textContent = t('neg.filmRecDefault');
  const edgeBar = document.createElement('div');
  edgeBar.className = 'kr-neg-edge-bar';
  const readEdgeBtn = document.createElement('button');
  readEdgeBtn.type = 'button';
  readEdgeBtn.textContent = t('neg.readEdgeBtn');
  readEdgeBtn.title = t('neg.readEdgeTip');
  const edgeResultBox = document.createElement('div');
  edgeResultBox.hidden = true;
  edgeBar.append(readEdgeBtn, edgeResultBox);
  const filmGrid = document.createElement('div');
  filmGrid.className = 'kr-neg-film-grid';
  filmGrid.setAttribute('role', 'group');
  filmGrid.setAttribute('aria-label', t('neg.presetAria'));
  const catalogByPreset = new Map(FILM_STOCK_CATALOG.map((s) => [s.presetId, s]));
  const filmColorDot = (id: string): string => catalogByPreset.get(id)?.dotColor ?? '#c9a26b';
  const shortFilmLabel = (id: string, fallback: string): string => catalogByPreset.get(id)?.shortLabel ?? (id === 'builtin:classic' ? t('neg.neutralShort') : fallback);
  const presetSelect = document.createElement('select');
  presetSelect.setAttribute('aria-label', t('neg.presetAria'));
  const presetDesc = document.createElement('p');
  presetDesc.className = 'kr-neg-preset-desc';

  const presetActions = document.createElement('div');
  presetActions.className = 'kr-neg-preset-row';
  const presetApplyBtn = document.createElement('button');
  presetApplyBtn.type = 'button';
  presetApplyBtn.className = 'is-primary';
  presetApplyBtn.textContent = t('neg.presetApply');
  const presetSaveBtn = document.createElement('button');
  presetSaveBtn.type = 'button';
  presetSaveBtn.textContent = t('neg.presetSaveAs');
  const presetDeleteBtn = document.createElement('button');
  presetDeleteBtn.type = 'button';
  presetDeleteBtn.textContent = t('neg.presetDelete');
  presetActions.append(presetApplyBtn, presetSaveBtn, presetDeleteBtn);

  const clipRow = document.createElement('div');
  clipRow.className = 'kr-neg-preset-row';
  const quickCopyBtn = document.createElement('button');
  quickCopyBtn.type = 'button';
  quickCopyBtn.textContent = t('neg.copyLook');
  quickCopyBtn.title = t('neg.copyLookTip');
  const quickPasteBtn = document.createElement('button');
  quickPasteBtn.type = 'button';
  quickPasteBtn.textContent = t('neg.pasteLook');
  quickPasteBtn.title = t('neg.pasteLookTip');
  quickPasteBtn.disabled = !getCopiedNegativeSettings();
  const otherRollCount = raw ? getNegativeRoll().filter(f => f.id !== raw.fileId).length : 0;
  const applyRollBtn = document.createElement('button');
  applyRollBtn.type = 'button';
  applyRollBtn.textContent = otherRollCount > 0 ? `${t('neg.applyRoll')} (${otherRollCount})` : t('neg.applyRoll');
  applyRollBtn.title = t('neg.applyRollTip');
  applyRollBtn.disabled = otherRollCount === 0;
  clipRow.append(quickCopyBtn, quickPasteBtn, applyRollBtn);
  const rollOptsRow = document.createElement('div');
  rollOptsRow.style.cssText = 'display:flex;flex-wrap:wrap;gap:10px;align-items:center;font-size:11px;color:var(--muted,#a6a29a);margin-top:4px;';
  const makeRollOpt = (label: string, checked: boolean): HTMLInputElement => {
    const lbl = document.createElement('label');
    lbl.style.cssText = 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;';
    const cb = document.createElement('input');
    cb.type = 'checkbox'; cb.checked = checked;
    lbl.append(cb, document.createTextNode(label));
    rollOptsRow.append(lbl);
    return cb;
  };
  const rollIncBase = makeRollOpt(t('neg.rollIncludeBase'), true);
  const rollIncGeom = makeRollOpt(t('neg.rollIncludeGeom'), false);
  const rollIncCrop = makeRollOpt(t('neg.rollIncludeCrop'), false);
  const rollSummaryEl = document.createElement('output');
  rollSummaryEl.className = 'kr-neg-roll-summary';
  rollSummaryEl.hidden = true;
  rollSummaryEl.style.cssText = 'display:block;font-size:11px;line-height:1.4;padding:6px 8px;margin-top:4px;border-radius:4px;background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.12);color:var(--fg,#ece9e2);';

  const updatePresetUi = (selectId?: string): void => {
    const prevId = selectId ?? presetSelect.value;
    presetSelect.replaceChildren();
    const builtGroup = document.createElement('optgroup');
    builtGroup.label = t('neg.presetBuiltin');
    for (const p of BUILTIN_FILM_PRESETS) {
      const opt = new Option(p.name, p.id);
      builtGroup.append(opt);
    }
    presetSelect.append(builtGroup);
    const userPresets = loadUserFilmPresets();
    if (userPresets.length > 0) {
      const userGroup = document.createElement('optgroup');
      userGroup.label = t('neg.presetUser');
      for (const p of userPresets) {
        userGroup.append(new Option(p.name, p.id));
      }
      presetSelect.append(userGroup);
    }
    const all = [...BUILTIN_FILM_PRESETS, ...userPresets];
    const chosen = all.find(p => p.id === prevId) ?? BUILTIN_FILM_PRESETS[0];
    presetSelect.value = chosen.id;
    presetDesc.textContent = chosen.description;
    presetDeleteBtn.disabled = chosen.builtin;
    filmGrid.replaceChildren(
      ...BUILTIN_FILM_PRESETS.map((p) => {
        const meta = catalogByPreset.get(p.id);
        const b = document.createElement('button');
        b.type = 'button';
        b.dataset.filmColorMode = p.values.colorMode;
        b.className = `kr-neg-film-btn${p.id === chosen.id ? ' is-active' : ''}${meta?.calibrated ? ' is-calibrated' : ''}`;
        b.setAttribute('aria-pressed', String(p.id === chosen.id));
        b.title = meta?.calibrated ? `${p.description} (${t('neg.filmCalibratedTip')})` : p.description;
        const dot = document.createElement('span');
        dot.className = 'kr-neg-film-dot';
        dot.style.backgroundColor = filmColorDot(p.id);
        const lbl = document.createElement('span');
        lbl.textContent = shortFilmLabel(p.id, p.name);
        b.append(dot, lbl);
        if (meta?.calibrated) {
          const badge = document.createElement('span');
          badge.className = 'kr-neg-film-badge';
          badge.textContent = t('neg.filmBadgeRec');
          b.append(badge);
        }
        b.addEventListener('click', () => {
          presetSelect.value = p.id;
          presetDesc.textContent = p.description;
          presetDeleteBtn.disabled = true;
          filmGrid.querySelectorAll('.kr-neg-film-btn').forEach((el) => {
            const on = el === b;
            el.classList.toggle('is-active', on);
            el.setAttribute('aria-pressed', String(on));
          });
          filmRecEl.classList.toggle('is-calibrated', Boolean(meta?.calibrated));
          filmRecEl.textContent = meta?.calibrated
            ? t('neg.filmRecUltraActive')
            : t('neg.filmRecManual', { name: p.name, motor: t(p.values.colorMode === 'bw' ? 'neg.mode.bw' : p.values.colorMode === 'slide' ? 'neg.mode.slide' : 'neg.mode.rawlinear') });
          if (!source) {
            status.textContent = t('neg.openFirst');
            return;
          }
          const matchedProf = getFilmProfileForPreset(p.id);
          if (p.id === 'builtin:ultramax-400') {
            activeConversionMode = 'calibrated';
            activeFilmProfileId = matchedProf?.id;
            applyUltramaxPreset();
          } else if (matchedProf && p.values.colorMode === 'rawlinear') {
            activeConversionMode = 'physics';
            activeFilmProfileId = matchedProf.id;
            applyPresetValues(p.values);
            balanceStrength.value = '0';
            rawRoiCheck.checked = true;
            useMotifBox.checked = true;
            rollCheck.checked = false;
          } else if (p.values.colorMode === 'rawlinear') {
            activeConversionMode = 'physics';
            activeFilmProfileId = undefined;
            applyPresetValues(p.values);
          } else {
            activeConversionMode = 'auto';
            activeFilmProfileId = undefined;
            applyPresetValues(p.values);
          }
          syncConvModeUi();
          showOriginalNegative = false;
          negativeViewButton.textContent = t('neg.viewOrig');
          status.textContent = t('neg.status.presetApplied', { name: p.name });
        });
        return b;
      }),
    );
    syncConvModeUi();
  };
  updatePresetUi();

  presetSelect.addEventListener('change', () => {
    const chosen = getAllFilmPresets().find(p => p.id === presetSelect.value);
    presetDesc.textContent = chosen?.description ?? '';
    presetDeleteBtn.disabled = !chosen || chosen.builtin;
    filmGrid.querySelectorAll('.kr-neg-film-btn').forEach((el, idx) => {
      const on = BUILTIN_FILM_PRESETS[idx]?.id === presetSelect.value;
      el.classList.toggle('is-active', on);
      el.setAttribute('aria-pressed', String(on));
    });
  });

  presetApplyBtn.addEventListener('click', () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    const chosen = getAllFilmPresets().find(p => p.id === presetSelect.value);
    if (!chosen) return;
    const matchedProf = getFilmProfileForPreset(chosen.id);
    if (chosen.id === 'builtin:ultramax-400') {
      activeConversionMode = 'calibrated';
      activeFilmProfileId = matchedProf?.id;
      applyUltramaxPreset();
    } else if (chosen.values.conversionMode) {
      activeConversionMode = chosen.values.conversionMode;
      activeFilmProfileId = chosen.values.filmProfileId ?? matchedProf?.id;
      applyPresetValues(chosen.values);
    } else if (matchedProf && chosen.values.colorMode === 'rawlinear') {
      activeConversionMode = 'physics';
      activeFilmProfileId = matchedProf.id;
      applyPresetValues(chosen.values);
      balanceStrength.value = '0';
      rawRoiCheck.checked = true;
      useMotifBox.checked = true;
      rollCheck.checked = false;
    } else if (chosen.values.colorMode === 'rawlinear') {
      activeConversionMode = 'physics';
      activeFilmProfileId = undefined;
      applyPresetValues(chosen.values);
    } else {
      activeConversionMode = 'auto';
      activeFilmProfileId = undefined;
      applyPresetValues(chosen.values);
    }
    syncConvModeUi();
    status.textContent = t('neg.status.presetApplied', { name: chosen.name });
  });

  presetSaveBtn.addEventListener('click', () => {
    const modal = document.createElement('dialog');
    modal.className = 'kr-neg-preset-dialog';
    modal.setAttribute('aria-label', t('neg.presetSaveAria'));
    const heading = document.createElement('h3');
    heading.textContent = t('neg.presetSaveTitle');
    const nameInput = document.createElement('input');
    nameInput.type = 'text';
    nameInput.maxLength = 60;
    nameInput.placeholder = t('neg.presetSavePh');
    const row = document.createElement('div');
    row.className = 'kr-neg-preset-row';
    const cancelBtn = document.createElement('button');
    cancelBtn.type = 'button';
    cancelBtn.textContent = t('neg.cancel');
    const okBtn = document.createElement('button');
    okBtn.type = 'button';
    okBtn.className = 'is-primary';
    okBtn.textContent = t('neg.save');
    const modalError = document.createElement('p');
    modalError.className = 'kr-neg-preset-desc';
    modalError.style.color = '#e07a6a';
    modalError.hidden = true;
    cancelBtn.addEventListener('click', () => modal.close());
    const commit = () => {
      try {
        const saved = saveUserFilmPreset(nameInput.value, extractPresetValues(snapshot()));
        updatePresetUi(saved.id);
        status.textContent = t('neg.status.presetSaved', { name: saved.name });
        modal.close();
      } catch (err) {
        modalError.textContent = String(err);
        modalError.hidden = false;
      }
    };
    okBtn.addEventListener('click', commit);
    nameInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); commit(); }
    });
    modal.addEventListener('close', () => modal.remove(), { once: true });
    row.append(cancelBtn, okBtn);
    modal.append(heading, nameInput, modalError, row);
    document.body.append(modal);
    modal.showModal();
    nameInput.focus();
  });

  presetDeleteBtn.addEventListener('click', async () => {
    const chosen = getAllFilmPresets().find(p => p.id === presetSelect.value);
    if (!chosen || chosen.builtin) return;
    const confirmed = await ask(t('neg.status.presetDeleteAsk', { name: chosen.name }), {
      title: t('lay.cat.delete'),
      kind: 'warning',
    });
    if (!confirmed) return;
    if (deleteUserFilmPreset(chosen.id)) {
      updatePresetUi('builtin:classic');
      status.textContent = t('neg.status.presetDeleted', { name: chosen.name });
    }
  });

  quickCopyBtn.addEventListener('click', () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    copyNegativeSettings(snapshot());
    quickPasteBtn.disabled = false;
    status.textContent = t('neg.lookCopied');
  });

  quickPasteBtn.addEventListener('click', () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    const copied = getCopiedNegativeSettings();
    if (!copied) {
      quickPasteBtn.disabled = true;
      status.textContent = t('neg.lookNone');
      return;
    }
    applyPresetValues(extractPresetValues(copied));
    showOriginalNegative = false;
    negativeViewButton.textContent = t('neg.viewOrig');
    status.textContent = t('neg.status.lookPasted');
  });

  const notifyRollStripRefresh = (reload = false): void => {
    if (!dialog.isConnected) return;
    dialog.dispatchEvent(new CustomEvent('kornrom:negative-roll-refresh', { detail: { reload } }));
  };

  const applyRollSettingsAction = async (skipConfirm = false): Promise<boolean> => {
    if (!source || !raw) { status.textContent = t('neg.rollOpenFirst'); return false; }
    const targets = getNegativeRoll().filter(f => f.id !== raw.fileId);
    if (targets.length === 0) {
      status.textContent = t('neg.rollNoOthers');
      return false;
    }
    if (!skipConfirm) {
      const ok = await ask(
        t('neg.rollApplyAsk', { n: targets.length }),
        { title: t('neg.rollApplyTitle'), kind: 'info' },
      );
      if (!ok) return false;
    }
    applyRollBtn.disabled = true;
    const snap = snapshot();
    copyNegativeSettings(snap);
    quickPasteBtn.disabled = false;
    const look = extractPresetValues(snap);
    const includeBase = rollIncBase.checked && !isUnmeasuredFilmBase(snap.filmBase);
    const includeGeom = rollIncGeom.checked;
    const includeCrop = rollIncCrop.checked && Boolean(snap.crop);
    const extras = {
      ...(includeBase ? { filmBase: snap.filmBase } : {}),
      ...(includeGeom ? {
        geometry: {
          quarterTurns: snap.quarterTurns,
          mirrorX: snap.mirrorX,
          mirrorY: snap.mirrorY,
          straighten: snap.straighten,
        },
      } : {}),
      ...(includeCrop ? { crop: snap.crop } : {}),
    };
    try {
      await writeSidecar().catch(() => {});
      primeRollFrameSettingsCache(raw.fileId, snap);
      const res = await applyLookToRollSidecars(
        targets.map(f => f.id),
        look,
        (done, total) => { status.textContent = t('neg.status.rollUpdating', { done, total }); },
        extras,
      );
      invalidateRollFrameSettingsCache(targets.map(f => f.id), true);
      showOriginalNegative = false;
      negativeViewButton.textContent = t('neg.viewOrig');
      try { localStorage.setItem(defaultNegativeKey, '0'); } catch { /* ignore */ }
      defaultPosCb.checked = true;
      updateDefaultViewLabel();
      schedule();
      const parts: string[] = [
        activeConversionMode === 'calibrated' ? t('neg.convCalibrated') : activeConversionMode === 'profile' ? t('neg.convProfile') : activeConversionMode === 'custom' ? t('neg.convCustom') : activeConversionMode === 'physics' ? t('neg.convPhysicsAuto') : t('neg.convAuto'),
        colorMode.value,
        `EV ${snap.exposure >= 0 ? '+' : ''}${snap.exposure.toFixed(1)}`,
        `γ ${snap.gamma.toFixed(2)}`,
      ];
      if (snap.useMotifBox) parts.push('ROI');
      if (includeBase) parts.push(`${t('neg.rollIncludeBase')} ${snap.filmBase.join('/')}`);
      if (includeGeom) parts.push(`${t('neg.rollIncludeGeom')} ${snap.straighten.toFixed(1)}°`);
      if (includeCrop) parts.push(t('neg.rollIncludeCrop'));
      rollSummaryEl.textContent = t('neg.rollSummary', { n: res.saved, parts: parts.join(' · ') });
      rollSummaryEl.hidden = false;
      status.textContent = res.failed === 0
        ? t('neg.rollApplyOk', { n: res.saved })
        : t('neg.rollApplyPartial', { saved: res.saved, failed: res.failed });
      notifyRollStripRefresh(true);
      return true;
    } catch (err) {
      status.textContent = t('neg.status.rollUpdateErr', { err: String(err) });
      return false;
    } finally {
      applyRollBtn.disabled = false;
    }
  };

  applyRollBtn.addEventListener('click', () => {
    void applyRollSettingsAction(false);
  });

  const rollLibCard = document.createElement('div');
  rollLibCard.className = 'kr-neg-roll-lib-card';
  const rollFmtRow = document.createElement('label');
  rollFmtRow.className = 'kr-neg-copy-fmt-row';
  rollFmtRow.title = t('neg.copyFmtTip');
  const rollFmtLabel = document.createElement('span');
  rollFmtLabel.textContent = t('neg.copyFmtLabel');
  const rollFmtSelect = document.createElement('select');
  rollFmtSelect.className = 'kr-neg-copy-fmt';
  for (const [val, text] of [
    ['png', t('neg.copyFmt.png')],
    ['jpeg', t('neg.copyFmt.jpeg')],
    ['tiff16', t('neg.copyFmt.tiff16')],
  ] as const) {
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = text;
    rollFmtSelect.append(opt);
  }
  rollFmtSelect.value = getNegativeLibraryCopyFormat();
  rollFmtSelect.addEventListener('change', () => {
    setNegativeLibraryCopyFormat(rollFmtSelect.value as NegativeLibraryCopyFormat);
  });
  const onStep3FmtSync = (): void => {
    rollFmtSelect.value = getNegativeLibraryCopyFormat();
  };
  window.addEventListener('kornrom:negative-copy-format-changed', onStep3FmtSync);
  dialog.addEventListener('close', () => window.removeEventListener('kornrom:negative-copy-format-changed', onStep3FmtSync), { once: true });
  rollFmtRow.append(rollFmtLabel, rollFmtSelect);

  const saveRollLibraryBtn = document.createElement('button');
  saveRollLibraryBtn.type = 'button';
  saveRollLibraryBtn.className = 'kr-neg-roll-lib-btn';
  const rollTotalLen = getNegativeRoll().length;
  saveRollLibraryBtn.textContent = rollTotalLen > 0
    ? t('neg.saveRollLibrary', { n: rollTotalLen })
    : t('neg.saveRollLibraryEmpty');
  saveRollLibraryBtn.title = t('neg.saveRollLibraryTip');
  saveRollLibraryBtn.disabled = !raw;
  const saveRollLibHint = document.createElement('p');
  saveRollLibHint.className = 'kr-neg-save-roll-hint';
  saveRollLibHint.textContent = t('neg.saveRollLibraryHint');
  rollLibCard.append(rollFmtRow, saveRollLibraryBtn, saveRollLibHint);

  const saveRollToLibraryAction = async (): Promise<void> => {
    if (!source || !raw) {
      status.textContent = t('neg.selectLibFirst');
      return;
    }
    const roll = getNegativeRoll();
    if (roll.length < 2) {
      saveCopy.click();
      return;
    }
    saveRollLibraryBtn.disabled = true;
    try {
      const liveSnap = snapshot();
      await writeSidecar().catch(() => {});
      primeRollFrameSettingsCache(raw.fileId, liveSnap);

      let frameEntries = await Promise.all(
        roll.map(async (f) => ({
          frame: f,
          settings: f.id === raw.fileId ? liveSnap : await loadRollFrameSettings(f.id),
        })),
      );
      let converted = frameEntries.filter(
        (e): e is { frame: typeof e.frame; settings: NegativeSettings } => e.settings !== null,
      );

      if (converted.length <= 1 && roll.length > 1) {
        const copyFirst = await ask(
          t('neg.saveRollLibraryCopyFirstAsk', { done: converted.length, total: roll.length }),
          { title: t('neg.saveRollLibraryCopyFirstTitle'), kind: 'info' },
        );
        if (!copyFirst) return;
        const applied = await applyRollSettingsAction(true);
        if (!applied) return;
        frameEntries = await Promise.all(
          roll.map(async (f) => ({
            frame: f,
            settings: f.id === raw.fileId ? snapshot() : await loadRollFrameSettings(f.id, true),
          })),
        );
        converted = frameEntries.filter(
          (e): e is { frame: typeof e.frame; settings: NegativeSettings } => e.settings !== null,
        );
      } else if (converted.length < roll.length) {
        const okPartial = await ask(
          t('neg.saveRollLibraryPartialAsk', { done: converted.length, total: roll.length }),
          { title: t('neg.saveRollLibraryPartialTitle'), kind: 'info' },
        );
        if (!okPartial) return;
      }

      if (converted.length === 0) return;
      const chosenFormat = getNegativeLibraryCopyFormat();
      saveGuard.markSavedOrExported();
      for (const entry of converted) {
        const { frame, settings } = entry;
        const isCurrent = frame.id === raw.fileId;
        enqueueNegativeSave(frame.fileName, async (onProgress) => {
          if (isCurrent && dialog.isConnected) {
            const { blob, width, height } = await renderFullResPngBlob(false, onProgress);
            const { path } = await saveRenderedBlobToLibrary(frame.id, blob, chosenFormat, onProgress);
            if (dialog.isConnected) {
              status.textContent = t('neg.status.copySaved', { w: width, h: height, path });
            }
            return;
          }
          const res = await saveHeadlessPositiveCopyToLibrary(frame.id, frame.fileName, settings, onProgress, chosenFormat);
          if (dialog.isConnected) {
            status.textContent = t('neg.status.copySaved', { w: res.width, h: res.height, path: res.path });
          }
        });
      }
      status.textContent = t('neg.saveRollLibraryQueued', { n: converted.length });
    } catch (err) {
      status.textContent = String(err);
    } finally {
      if (saveRollLibraryBtn.isConnected) saveRollLibraryBtn.disabled = !raw;
    }
  };

  saveRollLibraryBtn.addEventListener('click', () => {
    void saveRollToLibraryAction();
  });

  const saveRollCopiesBtn = document.createElement('button');
  saveRollCopiesBtn.type = 'button';
  saveRollCopiesBtn.className = 'kr-neg-save-roll-copies';
  saveRollCopiesBtn.textContent = t('neg.saveRollCopies');
  saveRollCopiesBtn.title = t('neg.saveRollCopiesTip');
  const saveRollHint = document.createElement('p');
  saveRollHint.className = 'kr-neg-save-roll-hint';
  saveRollHint.textContent = t('neg.saveRollCopiesHint');
  saveRollCopiesBtn.addEventListener('click', async () => {
    const roll = getNegativeRoll();
    const targets = roll.length > 0
      ? roll.map((f) => ({ id: f.id, fileName: f.fileName }))
      : raw
        ? [{ id: raw.fileId, fileName: raw.fileName }]
        : [];
    if (!targets.length) {
      status.textContent = t('neg.openFirst');
      return;
    }
    saveRollCopiesBtn.disabled = true;
    try {
      if (!(await flushNegativeSidecarBeforeNavigate(true))) return;
      openNegativeBatchExport(targets, targets, async (savedCount) => {
        if (savedCount < 1) return;
        const roots = await api.libraryOverview().catch(() => []);
        await Promise.allSettled(
          roots.map((r) => api.rescanRoot(r.id)),
        );
        window.dispatchEvent(new CustomEvent('kornrom:lightroom-imported'));
      });
    } catch (err) {
      status.textContent = String(err);
    } finally {
      saveRollCopiesBtn.disabled = false;
    }
  });

  readEdgeBtn.addEventListener('click', async () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    readEdgeBtn.disabled = true;
    edgeResultBox.hidden = false;
    edgeResultBox.className = 'kr-neg-preset-desc';
    edgeResultBox.textContent = t('neg.readEdgeWorking');
    try {
      const res = await readFilmEdgeFromImage(source);
      if (res.status === 'no-ocr') {
        edgeResultBox.textContent = res.message;
      } else if (res.status === 'no-match') {
        edgeResultBox.textContent = res.rawText
          ? t('neg.readEdgeNoMatch', { text: res.rawText.slice(0, 80) })
          : t('neg.readEdgeEmpty');
      } else {
        const hit = res.match.stock;
        edgeResultBox.className = 'kr-neg-edge-suggestion';
        const msg = document.createElement('span');
        msg.textContent = t('neg.readEdgeFound', { term: res.match.matchedTerm, stock: hit.label });
        const useBtn = document.createElement('button');
        useBtn.type = 'button';
        useBtn.className = 'is-primary';
        useBtn.textContent = t('neg.readEdgeApply');
        useBtn.addEventListener('click', () => {
          const preset = BUILTIN_FILM_PRESETS.find((x) => x.id === hit.presetId);
          if (preset) {
            const matchedProf = getFilmProfileForPreset(preset.id);
            updatePresetUi(preset.id);
            if (preset.id === 'builtin:ultramax-400') {
              activeConversionMode = 'calibrated';
              activeFilmProfileId = matchedProf?.id;
              applyUltramaxPreset();
            } else if (matchedProf && preset.values.colorMode === 'rawlinear') {
              activeConversionMode = 'physics';
              activeFilmProfileId = matchedProf.id;
              applyPresetValues(preset.values);
              balanceStrength.value = '0';
              rawRoiCheck.checked = true;
              useMotifBox.checked = true;
              rollCheck.checked = false;
            } else if (preset.values.colorMode === 'rawlinear') {
              activeConversionMode = 'physics';
              activeFilmProfileId = undefined;
              applyPresetValues(preset.values);
            } else {
              activeConversionMode = 'auto';
              activeFilmProfileId = undefined;
              applyPresetValues(preset.values);
            }
            syncConvModeUi();
            showOriginalNegative = false;
            negativeViewButton.textContent = t('neg.viewOrig');
            filmRecEl.classList.toggle('is-calibrated', hit.calibrated);
            filmRecEl.textContent = t('neg.filmRecEdge', { stock: hit.label });
          }
          edgeResultBox.hidden = true;
        });
        const ignoreBtn = document.createElement('button');
        ignoreBtn.type = 'button';
        ignoreBtn.textContent = t('neg.readEdgeIgnore');
        ignoreBtn.addEventListener('click', () => { edgeResultBox.hidden = true; });
        edgeResultBox.replaceChildren(msg, useBtn, ignoreBtn);
      }
    } catch (err) {
      edgeResultBox.textContent = t('neg.readEdgeErr', { err: String(err) });
    } finally {
      readEdgeBtn.disabled = false;
    }
  });

  const moreFilmDetails = document.createElement('details');
  moreFilmDetails.className = 'kr-neg-adv-sub';
  const moreFilmSum = document.createElement('summary');
  moreFilmSum.textContent = t('neg.moreFilmControls');
  const moreFilmBody = document.createElement('div');
  moreFilmBody.className = 'kr-neg-adv-sub-body';
  moreFilmBody.append(edgeBar, presetSelect, presetDesc, presetActions, saveRollCopiesBtn, saveRollHint);
  moreFilmDetails.append(moreFilmSum, moreFilmBody);
  // Steg 3 holder kun filmtype, konverteringsmodus, filmprofiler og rullhandlinger; avansert kalibrering ligger under Steg 5.
  // Viktigste innstillinger rett under filmvalget (speiler kontrollene i Avansert, toveis).
  const quickBox = document.createElement('div');
  quickBox.className = 'kr-neg-quick-settings';
  const quickTitle = document.createElement('strong');
  quickTitle.style.cssText = 'font-size:11px;color:var(--accent-text,#f0d7ae);';
  const quickBody = document.createElement('div');
  quickBody.style.cssText = 'display:flex;flex-direction:column;gap:4px;';
  quickBox.append(quickTitle, quickBody);
  const quickMirrors: Array<() => void> = [];
  const mirrorRange = (label: string, src: HTMLInputElement, tip: string, suffix = ' %'): HTMLLabelElement => {
    const row = document.createElement('label');
    row.style.cssText = 'display:flex;align-items:center;gap:8px;font-size:11px;';
    row.title = tip;
    const name = document.createElement('span');
    name.textContent = label;
    name.style.cssText = 'min-width:130px;';
    const range = document.createElement('input');
    range.type = 'range';
    range.min = src.min; range.max = src.max; range.step = src.step || '1';
    range.value = src.value;
    range.style.flex = '1';
    const out = document.createElement('span');
    out.style.cssText = 'min-width:38px;text-align:right;font-variant-numeric:tabular-nums;';
    const sync = (): void => { range.value = src.value; out.textContent = `${src.value}${suffix}`; };
    range.addEventListener('input', () => {
      src.value = range.value;
      out.textContent = `${range.value}${suffix}`;
      src.dispatchEvent(new Event('input', { bubbles: true }));
    });
    range.addEventListener('change', () => src.dispatchEvent(new Event('change', { bubbles: true })));
    range.addEventListener('dblclick', () => { src.dispatchEvent(new Event('dblclick', { bubbles: true })); sync(); });
    src.addEventListener('input', sync);
    quickMirrors.push(sync);
    sync();
    row.append(name, range, out);
    return row;
  };
  const qEn = getLocale() === 'en';
  const qZone = mirrorRange(
    qEn ? 'Zone correction (grid)' : 'Sonekorreksjon (rutenett)', physZoneSlider,
    qEn ? 'Evens out colour and brightness zone by zone (Physics v2). 0 % = off.' : 'Jevner ut farge og lys sone for sone (Fysikk v2). 0 % = av.',
  );
  const qZoneBtns = document.createElement('div');
  qZoneBtns.style.cssText = 'display:flex;gap:6px;justify-content:flex-end;';
  const qZoneShow = document.createElement('button');
  qZoneShow.type = 'button';
  qZoneShow.style.cssText = 'font-size:10px;padding:2px 6px;';
  qZoneShow.addEventListener('click', (ev) => { ev.preventDefault(); physZoneBtn.click(); syncQuickZoneBtns(); });
  const qZoneGrid = document.createElement('button');
  qZoneGrid.type = 'button';
  qZoneGrid.style.cssText = 'font-size:10px;padding:2px 6px;';
  qZoneGrid.title = t('neg.phys.zoneGridTip');
  qZoneGrid.addEventListener('click', (ev) => { ev.preventDefault(); physZoneGridBtn.click(); syncQuickZoneBtns(); });
  const syncQuickZoneBtns = (): void => {
    qZoneShow.textContent = physZoneBtn.textContent ?? '';
    qZoneShow.setAttribute('aria-pressed', String(showZoneOverlay));
    qZoneGrid.textContent = physZoneGridBtn.textContent ?? '';
  };
  qZoneBtns.append(qZoneGrid, qZoneShow);
  const qSog = mirrorRange(
    qEn ? 'Auto colour cast (WB)' : 'Auto fargestikk (WB)', physSogSlider,
    qEn ? 'Neutralises an overall colour cast automatically (Physics v2).' : 'Fjerner et generelt fargestikk automatisk (Fysikk v2).',
  );
  const qChan = mirrorRange(
    qEn ? 'Equalize colour channels' : 'Utjevn fargekanaler', rawChannelBalance,
    qEn ? 'Balances the red, green and blue channels against each other.' : 'Balanserer rød, grønn og blå kanal mot hverandre.',
  );
  const qTone = mirrorRange(
    qEn ? 'Soft contrast & highlights' : 'Myk kontrast og høylys', rawToneStrength,
    qEn ? 'Film-like tone curve that protects highlights. 0 % = off.' : 'Filmaktig tonekurve som beskytter høylys. 0 % = av.',
  );
  refreshQuickSettings = (): void => {
    const show = shouldShowStockProfileControls(colorMode.value)
      && (activeConversionMode === 'physics' || activeConversionMode === 'calibrated' || activeConversionMode === 'profile');
    quickBox.hidden = !show;
    if (!show) return;
    const isPhysics = activeConversionMode === 'physics';
    quickTitle.textContent = isPhysics
      ? (qEn ? 'Key settings · Physics v2' : 'Viktigste innstillinger · Fysikk v2')
      : (qEn ? 'Key settings · Film profile' : 'Viktigste innstillinger · Filmprofil');
    qZone.hidden = !isPhysics; qZoneBtns.hidden = !isPhysics; qSog.hidden = !isPhysics;
    for (const f of quickMirrors) f();
    syncQuickZoneBtns();
  };
  quickBody.append(qZone, qZoneBtns, qSog, qChan, qTone);
  presetBox.append(convModeBar, legacyBanner, quickRefBar, profileSourceEl, filmRecEl, filmGrid, quickBox, clipRow, rollOptsRow, rollLibCard, rollSummaryEl, moreFilmDetails);
  refreshQuickSettings();

  // UX-4.1 / Retusjering v2: Ikke-destruktiv støv-, flekk-, ripefjerning, Klone, Patch og Viskelær
  const renderHealOverlay = (): void => {
    const spots = healPanel.getSpots();
    const activeSrc = healPanel.getSource();
    if (!healPanel.isActive() || !source || (spots.length === 0 && !activeSrc) || !canvas.width || !canvas.height) {
      healOverlay.hidden = true;
      healOverlay.replaceChildren();
      return;
    }
    const long = Math.max(source.width, source.height);
    const cropX = activeCrop?.x ?? 0;
    const cropY = activeCrop?.y ?? 0;
    const toPx = (nx: number, ny: number): { x: number; y: number } => {
      const pt = new DOMPoint(nx * source!.width - source!.width / 2, ny * source!.height - source!.height / 2)
        .matrixTransform(imageTransform);
      return { x: pt.x - cropX, y: pt.y - cropY };
    };
    const nodes: HTMLElement[] = [];
    spots.forEach((s, idx) => {
      const p1 = toPx(s.x, s.y);
      const p2 = s.x2 !== undefined && s.y2 !== undefined ? toPx(s.x2, s.y2) : p1;
      if (Math.min(p1.x, p2.x) > canvas.width + 20 || Math.max(p1.x, p2.x) < -20) return;
      if (Math.min(p1.y, p2.y) > canvas.height + 20 || Math.max(p1.y, p2.y) < -20) return;
      const d = Math.max(6, s.r * long * 2);
      const len = Math.hypot(p2.x - p1.x, p2.y - p1.y);
      const marker = document.createElement('span');
      const mCls = s.mode === 'clone' ? ' mode-clone' : s.mode === 'patch' ? ' mode-patch' : s.mode === 'redeye' ? ' mode-redeye' : '';
      marker.className = `kr-neg-heal-marker${mCls}`;
      marker.style.left = `${(((p1.x + p2.x) * 0.5) / canvas.width) * 100}%`;
      marker.style.top = `${(((p1.y + p2.y) * 0.5) / canvas.height) * 100}%`;
      marker.style.width = `${((len + d) / canvas.width) * 100}%`;
      marker.style.height = `${(d / canvas.height) * 100}%`;
      marker.style.pointerEvents = healPanel.getMode() === 'erase' ? 'none' : 'auto';
      marker.style.cursor = 'pointer';
      marker.title = t('heal.remove', { n: idx + 1 });
      if (len > 2) {
        const ang = Math.atan2(p2.y - p1.y, p2.x - p1.x);
        marker.style.borderRadius = '999px';
        marker.style.transform = `translate(-50%, -50%) rotate(${ang}rad)`;
      }
      if (s.mode === 'clone') marker.style.borderColor = '#6aa2e8';
      else if (s.mode === 'patch') marker.style.borderColor = '#5cb89d';
      else if (s.mode === 'redeye') marker.style.borderColor = '#e06c75';
      marker.addEventListener('click', (ev) => {
        ev.stopPropagation();
        if (ev.altKey || healPanel.getMode() === 'erase') {
          healPanel.removeAt(idx);
        }
      });
      nodes.push(marker);
    });
    if (activeSrc && (healPanel.getMode() === 'clone' || healPanel.getMode() === 'patch')) {
      const sp = toPx(activeSrc.x, activeSrc.y);
      const pin = document.createElement('span');
      pin.className = `kr-spot-heal-pin mode-${healPanel.getMode()}`;
      pin.style.left = `${(sp.x / canvas.width) * 100}%`;
      pin.style.top = `${(sp.y / canvas.height) * 100}%`;
      nodes.push(pin);
    }
    healOverlay.replaceChildren(...nodes);
    healOverlay.hidden = nodes.length === 0;
  };
  const negHealCursor = document.createElement('div');
  negHealCursor.className = 'kr-neg-heal-cursor';
  negHealCursor.hidden = true;
  const healPanel = createHealPanel({
    onBeforeActivate: () => {
      if (measuringBase) endMeasure();
      if (grayPicking) setGrayPicking(false);
      if (physPickMode) { physPickMode = null; canvas.style.cursor = ''; renderPhysicsUi(); }
      if (colorPicking) setColorPicking(false);
      if (showOriginalNegative) {
        showOriginalNegative = false;
        negativeViewButton.textContent = t('neg.viewOrig');
        render();
      }
      updateCursorForPick();
    },
    onSpotsChange: () => { renderHealOverlay(); schedule(); },
    onStatus: (text) => { status.textContent = text; },
  });
  healPanel.onActiveChange = () => {
    if (!healPanel.isActive()) negHealCursor.hidden = true;
    updateCursorForPick();
    renderHealOverlay();
  };
  cropWrap.append(healOverlay, pickLoupe, negHealCursor);

  // UX-4.3: Klikkbart redigeringshistorikk-panel i Negativlab
  const historyList = document.createElement('div');
  historyList.className = 'kr-neg-history-list';
  historyList.setAttribute('aria-label', t('neg.histAria'));
  let renderNegHistory: () => void = () => {};

  baseText.classList.add('kr-neg-base-inline');
  dialog.append(heading, info, positiveBanner, readinessEl, input, cropWrap, status, actions);
  const labLayout: NegativeLabLayoutHandle | undefined = installNegativeLabLayout(dialog, {
    filmTypeBar: negTypeBar,
    baseStatus: baseText,
    presets: presetBox,
    controls, rgb: rgbGroup, geometry: geomControls, crop: cropBar,
    advColor: advColorBody,
    advBoxes: [physicsBox, selfCalBox],
    heal: healPanel.root, history: historyList,
    onStepChange: (stepId) => {
      if (stepId !== 'base' && measuringBase) {
        endMeasure();
        render();
      }
      if (stepId !== 'color' && stepId !== 'advColor') {
        if (grayPicking) setGrayPicking(false);
        if (colorPicking) setColorPicking(false);
      }
      if (stepId !== 'advColor') {
        if (physPickMode) { physPickMode = null; canvas.style.cursor = ''; renderPhysicsUi(); }
        if (ccPicking) { ccPicking = false; ccCorners = []; canvas.style.cursor = ''; renderPhysicsUi(); }
      }
      if (stepId !== 'heal' && healPanel.isActive()) {
        healPanel.setActive(false);
      }
    },
    actions, image: cropWrap,
    advanced: [autoBaseV6Button, diagnoseBaseButton, averageButton, negativeResetButton, reset, balanceDiagnostic],
  });
  updateStep5Badge = (): void => {
    const count = countActiveAdvancedOverrides({
      colorMode: colorMode.value,
      conversionMode: activeConversionMode,
      hasNeutralPair: Boolean(activeNeutralPair()),
      hasFlatField: Boolean(activeFlatField),
      hasColorChecker: Boolean(activeColorChecker),
      hasLockedAnchors: Boolean(lockedAnchors),
      shadesOfGrayStrength: Number(physSogSlider.value),
      zoneStrength: Number(physZoneSlider.value),
      hasReferenceProfile: refCheck.checked,
      rgbMidtones: rgbShifts,
      hasToneOverride: excludeTopBox.checked || (activeConversionMode !== 'physics' && Number(balanceStrength.value) > 0),
    });
    labLayout?.setStepBadge?.('advColor', count, count > 0 ? t('neg.advActiveBadge', { n: count }) : undefined);
  };
  updateStep5Badge();
  document.body.append(dialog);
  installNegativeRoll(
    dialog,
    raw?.fileId,
    () => flushNegativeSidecarBeforeNavigate(true),
    {
      onApplyRoll: () => applyRollSettingsAction(false),
      onSaveRollToLibrary: () => saveRollToLibraryAction(),
      getActiveSettings: () => (source ? snapshot() : null),
      getActiveCanvas: () => (source && !showOriginalNegative ? canvas : null),
    },
  );
  // KR-NEG-VIEW-AVG-V1: View state is not stored in sidecars.
  // KR-ALL-NEGATIVE-VIEW-V1: Persistent default viewing mode across all negatives.
// Does not delete or rewrite any existing sidecars or image adjustments.
const defaultNegativeKey = 'kornrom.negative.defaultOriginalView.v1';
let showOriginalNegative = localStorage.getItem(defaultNegativeKey) === '1';
negativeViewButton.textContent = showOriginalNegative ? t('neg.viewPos') : t('neg.viewOrig');
  let source: ImageData | null = null;
  let rawLinear: LinearRgb | null = null; // NEGATIVLAB7B-LINEAR: uklippet lineær RAW-kopi
  let fastSource: ImageData | null = null;
  let fastRawLinear: LinearRgb | null = null;
  const renderWorkSurface = createGeometryWorkSurface();
  const rebuildFastPreviewBuffers = (): void => {
    renderWorkSurface.reset();
    if (!source) {
      fastSource = null;
      fastRawLinear = null;
      return;
    }
    const built = buildDownsampledPreviewBuffers(source, rawLinear, FAST_PREVIEW_MAX_SIDE);
    fastSource = built?.source ?? null;
    fastRawLinear = built?.rawLinear ?? null;
  };
  reloadRawPreviewIfNeeded = async (): Promise<void> => {
    if (!raw || !isRawSource || !dialog.open || !source) return;
    const { wb, outputColor } = getRawDecodeArgs();
    if (wb === loadedRawWb && outputColor === loadedRawOutputColor) return;
    const seq = ++rawReloadSeq;
    try {
      const decoded = parsePreview(
        await api.loadPreview(raw.fileId, NEGATIVE_PREVIEW_SIZE, 0, wb, outputColor),
      );
      if (!dialog.open || seq !== rawReloadSeq) return;
      const width = decoded.width, height = decoded.height;
      if (width < 1 || height < 1 || width * height > 12000000) return;
      const { lin, bytes } = decodeHalfFloatPreview(decoded.data, width, height);
      rawLinear = { width, height, data: lin };
      source = new ImageData(bytes, width, height);
      loadedRawWb = wb;
      loadedRawOutputColor = outputColor;
      rebuildFastPreviewBuffers();
      if (activeBaseSource === 'auto') {
        const autoBase = measureInitialBase(source);
        if (autoBase) {
          base = autoBase.srgb;
          activeFilmBaseLinear = autoBase.linear;
          activeBaseClass = autoBase.baseClass;
          baseText.textContent = t('neg.baseAutoOpen', { base: base.join(' / ') });
        }
      }
      render(false);
    } catch (err) {
      if (dialog.open) {
        status.textContent = t('neg.status.rawDecodeErr', { err: String(err) });
      }
    }
  };
  let linearInfo = '';
  let base: RGB = [255, 255, 255];
  // SMARTANALYSE-TEST-1: Explicit, non-destructive geometry suggestion.
 // Never guesses film base and never runs during library scanning.
 const smartAnalyse = geoButton(t('neg.smartAnalyse'), () => {
   if (!source) { status.textContent = t('neg.openFirst'); return; }
   const frame = analyzeFilmFrame(source);
   if (!frame || frame.confidence < 0.65) {
     status.textContent = t('neg.status.uncertainFrameAuto');
     return;
   }
   const proposedAngle = Math.round(frame.angle * (geometry.mirrorX !== geometry.mirrorY ? -1 : 1) * 10) / 10;
   if (!Number.isFinite(proposedAngle) || Math.abs(proposedAngle) > 45) {
     status.textContent = t('neg.status.invalidAngle');
     return;
   }
   // Measure crop in the same transformed coordinate system as export.
   const proposedGeometry = { ...geometry, straighten: proposedAngle };
   const geoEntry = renderWorkSurface.ensureTransformed(source, proposedGeometry);
   if (!geoEntry) { status.textContent = t('neg.status.canvasUnavail'); return; }
   const geoW = geoEntry.canvas.width, geoH = geoEntry.canvas.height;
   const cropFrame = analyzeFilmFrame(geoEntry.ctx.getImageData(0, 0, geoW, geoH));
   if (!cropFrame || cropFrame.confidence < 0.65) {
     status.textContent = t('neg.smartCropUncertain');
     return;
   }
   const proposedCrop = {
     x: cropFrame.x / geoW, y: cropFrame.y / geoH,
     w: cropFrame.w / geoW, h: cropFrame.h / geoH,
   };
   if (proposedCrop.x < 0 || proposedCrop.y < 0 || proposedCrop.w < 0.55 ||
       proposedCrop.h < 0.55 || proposedCrop.x + proposedCrop.w > 1 ||
       proposedCrop.y + proposedCrop.h > 1) {
     status.textContent = t('neg.status.unsafeCrop');
     return;
   }
   // SMARTANALYSE-BASE-3: Test top/bottom unexposed film border in ORIGINAL pixels.
   // Use the identical 9x9 median sampler as manual "Mål filmbase".
   const img = source;
   const candidates: RGB[] = [];
   const width = img.width, height = img.height;
   const radius = 4;
   const tryPatch = (cx: number, cy: number) => {
     const x = Math.round(cx), y = Math.round(cy);
     if (x < radius + 1 || y < radius + 1 || x >= width - radius - 1 || y >= height - radius - 1) return;
     const vals: number[][] = [[], [], []];
     for (let yy = y - radius; yy <= y + radius; yy++) {
       for (let xx = x - radius; xx <= x + radius; xx++) {
         const i = (yy * width + xx) * 4;
         if (img.data[i + 3] < 128) return;
         for (let c = 0; c < 3; c++) vals[c].push(img.data[i + c]);
       }
     }
     const spread = Math.max(...vals.map(v => {
       const sorted = [...v].sort((a,b) => a-b);
       return sorted[72] - sorted[8];
     }));
     if (spread > 10) return;
     const rgb = sampleBase(img.data, width, height, x, y);
     if (Math.min(...rgb) <= 8 || Math.max(...rgb) >= 252) return;
     candidates.push(rgb);
   };
   // Sample strips just outside the detected frame, away from corners.
   for (const t of [0.25, 0.375, 0.5, 0.625, 0.75]) {
     for (const d of [0.115, 0.135, 0.155, 0.175]) { // KR-SMARTBASE-V5
       tryPatch(frame.x + frame.w * t, frame.y - height * d);
       tryPatch(frame.x + frame.w * t, frame.y + frame.h + height * d);
     }
   }
   let proposedBase: RGB | null = null;
   if (candidates.length >= 5) {
     const med = (v: number[]) => {
       const a = [...v].sort((x,y) => x-y);
       return a[Math.floor(a.length / 2)];
     };
     const center = [0,1,2].map(c => med(candidates.map(v => v[c]))) as RGB;
     const accepted = candidates.filter(v => Math.max(...v.map((n,c) => Math.abs(n - center[c]))) <= 10);
     if (accepted.length >= 5 && accepted.length >= Math.ceil(candidates.length * 0.6)) {
       proposedBase = [0,1,2].map(c => med(accepted.map(v => v[c]))) as RGB;
     }
   }
   const message = proposedBase
     ? t('neg.smartAnalyseAskBase', { base: proposedBase.join(' / ') })
     : t('neg.smartAnalyseAskNoBase');
   void (async () => {
     if (!(await ask(message, { title: t('neg.status.smartAnalyseTitle'), kind: 'info' }))) return;
     if (proposedBase) {
       base = [...proposedBase] as RGB;
       baseText.textContent = t('neg.base.autoLabel', { base: base.join(' / ') });
     }
     geometry.straighten = proposedAngle;
     straighten.value = String(proposedAngle);
     straightenOut.textContent = `${proposedAngle.toFixed(1)}°`;
     visualRect = proposedCrop;
     cropMode = 'visual';
     status.textContent = t('neg.smartAnalyseDone', { deg: proposedAngle.toFixed(1) });
     schedule();
   })();
 });
 smartAnalyse.title = t('neg.smartAnalyseTip');
  const setBalanceSliderValue = (val: number): void => {
    balanceStrength.value = String(val);
    const balOut = balanceStrength.parentElement?.querySelector('output');
    if (balOut) balOut.textContent = balanceStrength.value;
  };
  /**
   * Selects film type (`rawlinear`, `bw`, or `slide`) automatically for images without saved settings,
   * combining explicit metadata/roll hints with pixel-level chromaticity, orange-mask, and positive checks.
   */
  const applyAutoFilmType = (
    img: ImageData,
    lin: LinearRgb | null,
    fileName: string,
    meta?: { rollStock?: string | null; rollDevMethod?: string | null; keywords?: string[] },
    explicitMode?: NegativeColorMode,
  ): { mode: 'rawlinear' | 'bw' | 'slide'; fromPixels: boolean } => {
    if (explicitMode === 'bw' || explicitMode === 'slide') {
      colorMode.value = explicitMode;
      if (explicitMode === 'slide' && Number(balanceStrength.value) === 0) setBalanceSliderValue(25);
      syncColorModeOptions();
      syncConvModeUi();
      return { mode: explicitMode, fromPixels: false };
    }
    const detectedFrame = analyzeFilmFrame(img);
    const analysis = analyzeNegativeInput({
      source: img,
      rawLinear: lin,
      frame: detectedFrame,
      flatFieldRefRgb: activeFlatField?.refRgb ?? null,
      meta: {
        fileName,
        rollStock: meta?.rollStock,
        rollDevMethod: meta?.rollDevMethod,
        keywords: meta?.keywords,
      },
    });
    const pixelMode = analysis.recommendedPipeline.colorMode;
    if (pixelMode === 'bw' || pixelMode === 'slide') {
      colorMode.value = pixelMode;
      if (pixelMode === 'slide' && Number(balanceStrength.value) === 0) setBalanceSliderValue(25);
      syncColorModeOptions();
      syncConvModeUi();
      return { mode: pixelMode, fromPixels: true };
    }
    if (analysis.chromaticity === 'uncertain' || analysis.polarity === 'uncertain') {
      const rollPeerMode = getNegativeRoll().reduce<'bw' | 'slide' | null>((found, item) => {
        if (found || item.id === raw?.fileId) return found;
        const peer = getNegativeSettings(item.id);
        if (peer?.colorMode === 'bw' || peer?.colorMode === 'slide') return peer.colorMode;
        return null;
      }, null);
      if (rollPeerMode) {
        colorMode.value = rollPeerMode;
        if (rollPeerMode === 'slide' && Number(balanceStrength.value) === 0) setBalanceSliderValue(25);
        syncColorModeOptions();
        syncConvModeUi();
        return { mode: rollPeerMode, fromPixels: false };
      }
    }
    return { mode: 'rawlinear', fromPixels: false };
  };
  // KORNROM-AUTO-OPEN-V1: Conservative film-base measurement before first positive render.
  // Uses the same 9x9 sampleBase() as manual measurement. No guessing from scene colors.
  const measureInitialBase = (img: ImageData): { srgb: RGB; linear: [number, number, number] | null; baseClass: FilmBaseClass } | null => {
    const frame = analyzeFilmFrame(img);
    if (!frame || (frame.quality !== 'good' && frame.confidence < 0.42)) return null;
    if (rawLinear) {
      const ev = estimateFilmBaseFromRebate(
        rawLinear,
        { x: frame.x, y: frame.y, w: frame.w, h: frame.h, angle: frame.angle, obb: frame.obb },
        { illuminantRef: activeFlatField?.refRgb ?? null },
      );
      if (ev.measurable && ev.sampleSrgb && ev.sampleLinear) {
        return { srgb: ev.sampleSrgb, linear: ev.sampleLinear, baseClass: ev.baseClass };
      }
      return null;
    }
    const candidates: RGB[] = [];
    const radius = 4;
    const w = img.width, h = img.height;
    const tryPatch = (cx: number, cy: number): void => {
      const x = Math.round(cx), y = Math.round(cy);
      if (x < radius + 1 || y < radius + 1 || x >= w - radius - 1 || y >= h - radius - 1) return;
      const vals: number[][] = [[], [], []];
      for (let yy = y - radius; yy <= y + radius; yy++) {
        for (let xx = x - radius; xx <= x + radius; xx++) {
          const i = (yy * w + xx) * 4;
          if (img.data[i + 3] < 128) return;
          for (let c = 0; c < 3; c++) vals[c].push(img.data[i + c]);
        }
      }
      const spread = Math.max(...vals.map(v => {
        const sorted = [...v].sort((a,b) => a-b);
        return sorted[72] - sorted[8];
      }));
      if (spread > 10) return;
      const rgb = sampleBase(img.data, w, h, x, y);
      if (Math.min(...rgb) <= 8 || Math.max(...rgb) >= 252) return;
      candidates.push(rgb);
    };
    for (const t of [0.25, 0.375, 0.5, 0.625, 0.75]) {
      for (const d of [0.115, 0.135, 0.155, 0.175]) { // KR-SMARTBASE-V5
        tryPatch(frame.x + frame.w * t, frame.y - h * d);
        tryPatch(frame.x + frame.w * t, frame.y + frame.h + h * d);
      }
    }
    if (candidates.length < 5) return null;
    const med = (v: number[]): number => {
      const a = [...v].sort((x,y) => x-y);
      return a[Math.floor(a.length / 2)];
    };
    const center = [0,1,2].map(c => med(candidates.map(v => v[c]))) as RGB;
    const accepted = candidates.filter(v => Math.max(...v.map((n,c) => Math.abs(n - center[c]))) <= 10);
    if (accepted.length < 5 || accepted.length < Math.ceil(candidates.length * 0.6)) return null;
    const srgb = [0,1,2].map(c => med(accepted.map(v => v[c]))) as RGB;
    return { srgb, linear: null, baseClass: 'unknown' };
  };
 const snapshot = (): NegativeSettings => {
    const activeCropNorm = (cropMode === 'visual' || (measuringBase && modeBeforeMeasure === 'visual')) && visualRect ? { ...visualRect } : null;
    return {
      filmBase: [...base] as RGB,
      ...(activeFilmBaseLinear ? { filmBaseLinear: [...activeFilmBaseLinear] as [number, number, number] } : {}),
      exposure: Number(exposure.value), gamma: Number(gamma.value),
      autoBalance: Number(balanceStrength.value),
      rgbMidtones: [...rgbShifts] as RGBShift,
      quarterTurns: geometry.quarterTurns, mirrorX: geometry.mirrorX,
      mirrorY: geometry.mirrorY, straighten: geometry.straighten,
      crop: activeCropNorm, // 8H
      colorMode: (colorMode.value as NegativeSettings['colorMode']) ?? 'classic',
      densityStrength: Number(densityStrength.value),
      densityHighlights: Number(densityHighlights.value),
      densityColor: Number(densityColor.value),
      rawRoiCheck: rawRoiCheck.checked,
      rawToneCheck: rawToneCheck.checked,
      rawToneStrength: Number(rawToneStrength.value),
      rawChannelBalance: Number(rawChannelBalance.value),
      useMotifBox: useMotifBox.checked,
      excludeTopBox: excludeTopBox.checked,
      rollCheck: rollCheck.checked,
      conversionMode: activeConversionMode,
      baseSource: activeBaseSource,
      baseClass: activeBaseClass,
      ...(lockedAnchors ? { lockedAnchors: { loC: [...lockedAnchors.loC] as [number, number, number], hiC: [...lockedAnchors.hiC] as [number, number, number] } } : {}),
      shadesOfGrayStrength: Number(physSogSlider.value),
      zoneStrength: Number(physZoneSlider.value),
      zoneGrid: zoneGridMode,
      unmixStrength: 0.38,
      decodeSpace: activeDecodeSpace,
      ...(getEffectiveOutputColor() === 'rec2020' ? { outputColor: 'rec2020' as const } : {}),
      engineVersion: 2,
      ...(activeCropNorm ? { region: [activeCropNorm.x, activeCropNorm.y, activeCropNorm.w, activeCropNorm.h] as [number, number, number, number] } : {}),
      ...(activeFilmProfileId ? { filmProfileId: activeFilmProfileId } : {}),
      ...(activeNeutralPair() ? { neutralPair: activeNeutralPair()! } : {}),
      ...(healPanel.getSpots().length > 0 ? { healSpots: healPanel.getSpots() } : {}),
    };
  };
  // KR-ROLL-BASE-V2: Scoped by roll + baseClass compatibility (plus legacy mirror).
  const copyBaseOnly = document.createElement('button');
  copyBaseOnly.type = 'button'; copyBaseOnly.textContent = t('neg.copyBaseRoll');
  copyBaseOnly.dataset.negSlot = 'more';
  copyBaseOnly.dataset.negAction = 'copyBaseRoll';
  copyBaseOnly.addEventListener('click', () => {
    if (!source || (activeBaseSource === 'none' && base.every(v => v === 255))) { status.textContent = t('neg.measureManualFirst'); return; }
    copyScopedRollFilmBase({
      rgb: [...base] as RGB,
      linearRgb: activeFilmBaseLinear ? [...activeFilmBaseLinear] as [number, number, number] : undefined,
      baseClass: activeBaseClass,
      rollKey: rollScopeKey(),
    });
    if (base.every((v) => v >= 8 && v <= 255)) copyRollFilmBase([...base] as RGB);
    status.textContent = t('neg.status.baseCopied', { base: base.join(' / ') });
  });
  actions.append(copyBaseOnly);
  copyAll.addEventListener('click', () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    copyNegativeSettings(snapshot());
    quickPasteBtn.disabled = false;
    status.textContent = t('neg.status.negCopied');
  });
  const applySettings = (v: NegativeSettings): void => {
    base = [...v.filmBase] as RGB;
    activeFilmBaseLinear = v.filmBaseLinear ? [...v.filmBaseLinear] as [number, number, number] : null;
    activeBaseSource = v.baseSource ?? (base.every(c => c >= 254) ? 'none' : 'sampled');
    activeBaseClass = v.baseClass ?? 'unknown';
    activeDecodeSpace = v.decodeSpace ?? 'srgb-cam';
    activeOutputColor = v.outputColor === 'rec2020' ? 'rec2020' : 'srgb';
    lockedAnchors = v.lockedAnchors
      ? { loC: [...v.lockedAnchors.loC] as [number, number, number], hiC: [...v.lockedAnchors.hiC] as [number, number, number] }
      : null;
    if (typeof v.shadesOfGrayStrength === 'number') {
      physSogSlider.value = String(Math.round(v.shadesOfGrayStrength));
      physSogVal.textContent = `${physSogSlider.value} %`;
    }
    if (typeof v.zoneStrength === 'number') {
      physZoneSlider.value = String(Math.round(v.zoneStrength));
      physZoneVal.textContent = `${physZoneSlider.value} %`;
    }
    if (v.zoneGrid === '5x4' || v.zoneGrid === '8x6') {
      zoneGridMode = v.zoneGrid;
      physZoneGridBtn.textContent = zoneGridMode === '5x4' ? '5×4' : '8×6';
    }
    baseText.textContent = t('neg.base.plain', { base: base.join(' / ') });
    exposure.value = String(v.exposure); gamma.value = String(v.gamma);
    balanceStrength.value = String(v.autoBalance);
    if (v.colorMode !== undefined) {
      colorMode.value = v.colorMode;
      updateDensityControls();
    }
    if (v.densityStrength !== undefined) densityStrength.value = String(v.densityStrength);
    if (v.densityHighlights !== undefined) densityHighlights.value = String(v.densityHighlights);
    if (v.densityColor !== undefined) densityColor.value = String(v.densityColor);
    if (v.rawRoiCheck !== undefined) rawRoiCheck.checked = v.rawRoiCheck;
    if (v.rawToneCheck !== undefined) rawToneCheck.checked = v.rawToneCheck;
    if (v.rawToneStrength !== undefined) rawToneStrength.value = String(v.rawToneStrength);
    if (v.rawChannelBalance !== undefined) rawChannelBalance.value = String(v.rawChannelBalance);
    if (v.useMotifBox !== undefined) useMotifBox.checked = v.useMotifBox;
    if (v.excludeTopBox !== undefined) excludeTopBox.checked = v.excludeTopBox;
    if (v.rollCheck !== undefined) rollCheck.checked = v.rollCheck;
    if (v.conversionMode !== undefined) activeConversionMode = v.conversionMode;
    else activeConversionMode = v.rollCheck ? 'calibrated' : 'auto';
    activeFilmProfileId = v.filmProfileId;
    if (isValidNeutralPair(v.neutralPair)) {
      physDarkLinear = [...v.neutralPair.darkLinear] as [number, number, number];
      physLightLinear = [...v.neutralPair.lightLinear] as [number, number, number];
    } else {
      physDarkLinear = null;
      physLightLinear = null;
    }
    syncConvModeUi();
    healPanel.setSpots(v.healSpots);
    controls.querySelectorAll<HTMLInputElement>('input[type=range]').forEach(input => {
      const output = input.parentElement?.querySelector('output');
      if (output) output.textContent = input.value;
    });
    for (let i = 0; i < 3; i++) {
      syncRgbMidtoneControl(i, v.rgbMidtones[i]!);
    }
    syncNegativeNumericInputs(dialog);
    geometry.quarterTurns = v.quarterTurns; geometry.mirrorX = v.mirrorX;
    geometry.mirrorY = v.mirrorY; geometry.straighten = v.straighten;
    straighten.value = String(v.straighten);
    straightenOut.textContent = `${v.straighten.toFixed(1)}°`;
    visualRect = v.crop ? { ...v.crop } : null;
    cropMode = visualRect ? 'visual' : 'none';
    void reloadRawPreviewIfNeeded?.();
    schedule();
  };
  let applyingHistory = false;
  const renderScheduler = createFastSettleScheduler({
    onRender: (fast) => render(fast),
    normalDebounceMs: 35,
    fastThrottleMs: 25,
    settleMs: FAST_SETTLE_MS,
  });
  const onRangeSettleEvent = (ev: Event): void => {
    if (ev.target instanceof HTMLInputElement && ev.target.type === 'range') {
      renderScheduler.settleNow();
    }
  };
  const onWindowPointerEnd = (): void => {
    if (renderScheduler.isFastPending()) renderScheduler.settleNow();
  };
  dialog.addEventListener('change', onRangeSettleEvent);
  window.addEventListener('pointerup', onWindowPointerEnd);
  window.addEventListener('pointercancel', onWindowPointerEnd);
  const negHistory = new EditHistory<NegativeSettings>(
    () => snapshot(),
    (s) => sanitizeNegativeSettings(JSON.parse(JSON.stringify(s))),
    350,
    50,
  );
  renderNegHistory = () => {
    renderNegativeHistoryList(
      historyList,
      negHistory,
      (target) => {
        applyingHistory = true;
        try { applySettings(target); } finally { applyingHistory = false; }
      },
      (text) => { status.textContent = text; },
    );
  };
  negHistory.onChange = renderNegHistory;
  let imageTransform = new DOMMatrix();
  let activeCrop: CropRect | null = null;
  updateReadiness();
  const render = (fast = false) => {
    updateCursorForPick();
    if (showOriginalNegative && source) {
      // KR-NEG-GEOMETRY-FIX-1: Apply the same geometry and crop in negative view.
      const negCtx = canvas.getContext('2d');
      const negEntry = renderWorkSurface.ensureTransformed(source, geometry);
      if (!negCtx || !negEntry) return;
      imageTransform = negEntry.matrix;
      const fullW = negEntry.canvas.width, fullH = negEntry.canvas.height;
      activeCrop = null;
      if (cropMode === 'auto') {
        const autoRect = computeAutoCropRect(source, geometry, 0.015);
        if (autoRect) {
          const rawRect = { x: autoRect.x / fullW, y: autoRect.y / fullH, w: autoRect.w / fullW, h: autoRect.h / fullH };
          cropTrimBaseRect = rawRect;
          visualRect = edgeTrimActive ? trimRectByEdgePercent(rawRect, Number(inset.value)) : rawRect;
          cropBaseRect = { ...visualRect };
          cropMode = 'visual';
        }
        if (cropMode === 'auto') {
          const found = detectFrame(negEntry.ctx.getImageData(0, 0, fullW, fullH));
          if (found) {
            const rawRect = { x: found.x / fullW, y: found.y / fullH,
              w: found.w / fullW, h: found.h / fullH };
            cropTrimBaseRect = rawRect;
            visualRect = edgeTrimActive ? trimRectByEdgePercent(rawRect, Number(inset.value)) : rawRect;
            cropBaseRect = { ...visualRect };
            cropMode = 'visual';
          } else cropInfo.textContent = t('neg.crop.noSafeFrame');
        }
      }
      if (cropMode === 'manual') activeCrop = insetRect(fullW, fullH, Number(inset.value) / 100);
      else if (cropMode === 'visual' && visualRect) {
        const x = Math.max(0, Math.min(fullW - 1, Math.floor(visualRect.x * fullW)));
        const y = Math.max(0, Math.min(fullH - 1, Math.floor(visualRect.y * fullH)));
        activeCrop = { x, y,
          w: Math.max(1, Math.min(fullW - x, Math.round(visualRect.w * fullW))),
          h: Math.max(1, Math.min(fullH - y, Math.round(visualRect.h * fullH))) };
      }
      if (activeCrop) {
        if (canvas.width !== activeCrop.w) canvas.width = activeCrop.w;
        if (canvas.height !== activeCrop.h) canvas.height = activeCrop.h;
        negCtx.clearRect(0, 0, activeCrop.w, activeCrop.h);
        negCtx.drawImage(negEntry.canvas, activeCrop.x, activeCrop.y, activeCrop.w, activeCrop.h, 0, 0, activeCrop.w, activeCrop.h);
        cropInfo.textContent = t('neg.cropSize', { w: activeCrop.w, h: activeCrop.h });
      } else {
        if (canvas.width !== fullW) canvas.width = fullW;
        if (canvas.height !== fullH) canvas.height = fullH;
        negCtx.clearRect(0, 0, fullW, fullH);
        negCtx.drawImage(negEntry.canvas, 0, 0);
        if (cropMode === 'none') cropInfo.textContent = t('neg.cropOff');
      }
      showSelection();
      status.textContent = t('neg.showingNeg');
      updateReadiness();
      updateStep5Badge?.();
      return;
    }
    if (!source) return;
    const ctx = canvas.getContext('2d'); if (!ctx) return;
    try {
      const useFastPreview = fast && fastSource !== null && cropMode !== 'auto';
      const workSource = useFastPreview ? fastSource! : source;
      const workLinear = useFastPreview ? fastRawLinear : rawLinear;
      // NEGATIVLAB6C-CONTROLS: blend two conversions before existing color balance.
// NEGATIVLAB7B-LINEAR
let linearResult: { image: ImageData; info: string } | null = null;
const isBwMode = colorMode.value === 'bw';
const isSlideMode = colorMode.value === 'slide';
if (colorMode.value === 'rawlinear') {
  const activeProf = (activeConversionMode === 'profile' || activeConversionMode === 'physics') && activeFilmProfileId
    ? getFilmProfileById(activeFilmProfileId)
    : null;
  if (activeConversionMode === 'physics' && workLinear && workLinear.width === workSource.width && workLinear.height === workSource.height) {
    const physOut = convertNegativePhysics(workLinear, {
      filmBaseSrgb: base,
      filmBaseLinear: activeFilmBaseLinear ?? undefined,
      baseSource: activeBaseSource,
      exposure: Number(exposure.value),
      gamma: Number(gamma.value),
      channelBalance: readProfileChannelBalance(rawChannelBalance.value),
      profile: activeProf,
      flatField: activeFlatField,
      neutralPair: activeNeutralPair(),
      lockedAnchors,
      shadesOfGrayStrength: Number(physSogSlider.value) / 100,
      zoneStrength: Number(physZoneSlider.value) / 100,
      zoneGrid: zoneGridMode,
      computeZones: showZoneOverlay,
      colorCheckerMatrix: activeColorChecker,
      region: buildLinearRegion(workLinear),
      outputColor: getEffectiveOutputColor(),
    });
    lastComputedAnchors = physOut.anchors;
    lastZoneAnalysis = physOut.zoneAnalysis;
    if (lastZoneAnalysis) {
      const zEv = lastZoneAnalysis.evAdjust * (Number(physZoneSlider.value) / 100);
      physZoneSummary.textContent = t('neg.phys.zoneSummary', {
        scene: t(`neg.phys.zone.${lastZoneAnalysis.sceneKind}`),
        n: String(lastZoneAnalysis.neutralCount),
        ev: `${zEv >= 0 ? '+' : ''}${zEv.toFixed(2)}`,
      });
      physZoneSummary.hidden = false;
    } else {
      physZoneSummary.hidden = true;
    }
    linearResult = physOut;
  } else if (activeProf && workLinear && workLinear.width === workSource.width && workLinear.height === workSource.height) {
    const insetFrac = cropMode === 'manual' ? Math.max(0, Math.min(0.25, Number(inset.value) / 100)) : 0;
    const roi = useMotifBox.checked && visualRect && visualRect.w > .02 && visualRect.h > .02
      ? profileRoiFromGeometry(visualRect, geometry)
      : insetFrac > 0
        ? { x: insetFrac, y: insetFrac, w: Math.max(0.1, 1 - insetFrac * 2), h: Math.max(0.1, 1 - insetFrac * 2) }
        : { x: 0.06, y: 0.06, w: 0.88, h: 0.88 };
    const profImg = convertWithFilmProfile(workLinear, base, activeProf, {
      exposure: Number(exposure.value),
      gamma: Number(gamma.value),
      channelBalance: readProfileChannelBalance(rawChannelBalance.value),
      roi,
    });
    linearResult = {
      image: profImg,
      info: ` · D-logE ${activeProf.brand} ${activeProf.name} (${activeProf.license})`,
    };
  } else {
    linearResult = workLinear && workLinear.width === workSource.width && workLinear.height === workSource.height
      ? convertLinearNegativeToneBalanced(Number(rawChannelBalance.value) / 100, rawToneCheck.checked ? Number(rawToneStrength.value) / 100 : 0, workLinear, base, Number(exposure.value), Number(gamma.value),
          buildLinearRegion(workLinear))
      : null;
  }
  linearInfo = linearResult ? linearResult.info : t('neg.rawLinearFallback');
} else linearInfo = isBwMode ? t('neg.linearInfoBw') : isSlideMode ? t('neg.linearInfoSlide') : '';
const toneRegion = (isBwMode || isSlideMode)
  ? computeToneAnalysisRegion(workSource.width, workSource.height, geometry, visualRect, cropMode, Number(inset.value))
  : undefined;
const classicConverted = isBwMode
  ? convertBwNegative(workSource, workLinear, Number(exposure.value), Number(gamma.value), {
      region: toneRegion,
      filmBaseLinear: activeFilmBaseLinear,
      filmBaseSrgb: base,
    })
  : isSlideMode
    ? convertSlidePositive(workSource, workLinear, Number(exposure.value), Number(gamma.value), {
        region: toneRegion,
        autoBalance: Number(balanceStrength.value) / 100,
      })
    : linearResult
      ? linearResult.image
      : convertNegative(workSource, base, Number(exposure.value), Number(gamma.value));
let converted = classicConverted;
if (colorMode.value === 'density') {
  const densityConverted = convertDensityNegative(workSource, base, Number(exposure.value), Number(gamma.value), Number(densityHighlights.value) / 100);
  const mix = Number(densityStrength.value) / 100;
  if (mix >= 1) converted = densityConverted;
  else if (mix > 0) {
    const pixels = new Uint8ClampedArray(classicConverted.data);
    for (let i = 0; i < pixels.length; i += 4) {
      for (let c = 0; c < 3; c++) pixels[i + c] = Math.round(classicConverted.data[i + c] * (1 - mix) + densityConverted.data[i + c] * mix);
    }
    converted = new ImageData(pixels, workSource.width, workSource.height);
  }
}
      // NEGATIVLAB5B-ROI: sample the *rotated* motif, then apply its RGB balance to all pixels.
      // Crop coordinates belong to the full rotated image, not the original RAW axes.
      let motifSample: ImageData | undefined;
      if (useMotifBox.checked && visualRect && visualRect.w >= .02 && visualRect.h >= .02 /* NEGATIVLAB5D-ROI: analysis selection independent of export crop */) {
        const sampled = renderWorkSurface.sampleRoi(converted, geometry, visualRect);
        if (!sampled) throw new Error(t('neg.err.noAnalysisCanvas'));
        motifSample = sampled;
      }
      // NEGATIVLAB8F-PRESET: the roll profile was learned without auto balance; stored values must not leak in.
const usedBalance = (isBwMode || isSlideMode || (linearResult !== null && (activeConversionMode === 'profile' || activeConversionMode === 'physics' || (rollCheck.checked && colorMode.value === 'rawlinear')))) ? 0 : Number(balanceStrength.value) / 100;
const balEdgeMargin = safeAutoBalanceMargin(excludeTopBox.checked ? 0.12 : 0.03, geometry.straighten);
const autoBalanced = isBwMode ? converted : balancePositive(converted, usedBalance, balEdgeMargin, motifSample);
const toned = colorMode.value === 'natural' ? naturalPositive(autoBalanced) : autoBalanced;
const colorTuned = colorMode.value === 'density' ? tuneDensityColor(toned, Number(densityColor.value) / 100) : toned;
// NEGATIVLAB8E-ROLL: statistics from the marked frame, applied before RGB midtones.
let rollInput = colorTuned;
if (rollCheck.checked && colorMode.value === 'rawlinear' && linearResult) {
  if (visualRect && visualRect.w >= .02 && visualRect.h >= .02) {
    const rollRoi = renderWorkSurface.sampleRoi(colorTuned, geometry, visualRect);
    if (rollRoi) {
      const rolled = applyRollProfile(colorTuned, rollRoi);
      rollInput = rolled.image;
      linearInfo += rolled.info;
    }
  } else linearInfo += t('neg.lin.rollNeedFrame');
}
const balanced = isBwMode ? rollInput : adjustRgbMidtones(rollInput, rgbShifts);
// Sample channel differences before RGB midtone controls, without modifying image pixels.
let changedChannels = 0;
let maxDelta = 0;
const stride = Math.max(4, Math.floor(converted.data.length / 40000 / 4) * 4);
for (let k = 0; k < converted.data.length; k += stride) {
  for (let c = 0; c < 3; c++) {
    const delta = Math.abs(autoBalanced.data[k + c] - converted.data[k + c]);
    if (delta > 0) changedChannels++;
    if (delta > maxDelta) maxDelta = delta;
  }
}
// NEGATIVLAB5C-RGB-DIAG: report the actual histogram endpoints and ROI state.
const analysisImage = motifSample ?? converted;
const bounds = estimateBalance(analysisImage.data, analysisImage.width, analysisImage.height, 0.01, 0.99, motifSample ? 0.03 : excludeTopBox.checked ? 0.12 : 0.03);
const roiState = useMotifBox.checked
  ? (motifSample ? t('neg.diag.roiActive') : `ikke aktiv (cropMode=${cropMode}, markering=${visualRect ? 'ja' : 'nei'})`)
  : 'av';
const diagnosticText = t('neg.diagText', { bal: Math.round(usedBalance * 100), analysis: motifSample ? 'ROI' : excludeTopBox.checked ? '-top12%' : 'full', roi: roiState, sh: bounds.shadows.join('/'), hi: bounds.highlights.join('/'), ch: changedChannels, max: maxDelta });
      const spots = healPanel.getSpots();
      const healed = spots.length > 0 ? applyHealSpots(balanced, spots) : balanced;
      const geoEntry = renderWorkSurface.ensureTransformed(healed, geometry);
      if (!geoEntry) throw new Error(t('neg.err.noCanvas'));
      if (useFastPreview) {
        const fullGeom = computeFullGeometryTransform(source.width, source.height, geometry);
        const fullW = fullGeom.w, fullH = fullGeom.h;
        imageTransform = new DOMMatrix([fullGeom.a, fullGeom.b, fullGeom.c, fullGeom.d, fullGeom.e, fullGeom.f]);
        activeCrop = null;
        if (cropMode === 'manual') activeCrop = insetRect(fullW, fullH, Number(inset.value) / 100);
        else if (cropMode === 'visual' && visualRect) {
          const x = Math.floor(visualRect.x * fullW), y = Math.floor(visualRect.y * fullH);
          activeCrop = {
            x,
            y,
            w: Math.max(1, Math.min(fullW - x, Math.round(visualRect.w * fullW))),
            h: Math.max(1, Math.min(fullH - y, Math.round(visualRect.h * fullH))),
          };
        }
        if (activeCrop) {
          const outW = activeCrop.w, outH = activeCrop.h;
          if (canvas.width !== outW) canvas.width = outW;
          if (canvas.height !== outH) canvas.height = outH;
          ctx.clearRect(0, 0, outW, outH);
          const sx = (activeCrop.x / fullW) * geoEntry.canvas.width;
          const sy = (activeCrop.y / fullH) * geoEntry.canvas.height;
          const sw = Math.max(1, (activeCrop.w / fullW) * geoEntry.canvas.width);
          const sh = Math.max(1, (activeCrop.h / fullH) * geoEntry.canvas.height);
          ctx.drawImage(geoEntry.canvas, sx, sy, sw, sh, 0, 0, outW, outH);
          cropInfo.textContent = t('neg.cropSize', { w: outW, h: outH });
        } else {
          if (canvas.width !== fullW) canvas.width = fullW;
          if (canvas.height !== fullH) canvas.height = fullH;
          ctx.clearRect(0, 0, fullW, fullH);
          ctx.drawImage(geoEntry.canvas, 0, 0, fullW, fullH);
          if (cropMode === 'none') cropInfo.textContent = t('neg.cropOff');
        }
      } else {
        imageTransform = geoEntry.matrix;
        // Keep original geometry transform for film-base sampling, and track crop offset.
        const fullW = geoEntry.canvas.width, fullH = geoEntry.canvas.height;
        activeCrop = null;
        if (cropMode === 'auto') {
          // KR-AUTOCROP-ORIGINAL-V3-FIX: Detect frame in original negative, not color-converted positive.
          // Map exact OBB corners through the same geometry transform (with inscribed rect fallback on borderless straighten).
          autoCrop = computeAutoCropRect(source, geometry, 0.015);
          if (!autoCrop) {
            const fallback = detectFrame(geoEntry.ctx.getImageData(0, 0, fullW, fullH));
            if (fallback && fallback.w >= fullW * 0.2 && fallback.h >= fullH * 0.2) {
              autoCrop = fallback;
            }
          }
          if (!autoCrop) {
            cropInfo.textContent = t('neg.crop.noSafeFrameManual');
          } else {
            activeCrop = autoCrop;
            const rawRect = { x: autoCrop.x / fullW, y: autoCrop.y / fullH,
              w: autoCrop.w / fullW, h: autoCrop.h / fullH };
            cropTrimBaseRect = rawRect;
            if (edgeTrimActive && Number(inset.value) > 0) {
              visualRect = trimRectByEdgePercent(rawRect, Number(inset.value));
              const tx = Math.floor(visualRect.x * fullW), ty = Math.floor(visualRect.y * fullH);
              activeCrop = { x: tx, y: ty, w: Math.max(1, Math.min(fullW - tx, Math.round(visualRect.w * fullW))), h: Math.max(1, Math.min(fullH - ty, Math.round(visualRect.h * fullH))) };
            } else {
              visualRect = rawRect;
            }
            cropBaseRect = { ...visualRect };
            cropMode = 'visual'; // NEGATIVLAB8L-V4: editable crop
            // KR-ULTRAMAX-AFTER-CROP-FIX-V1: Only re-render when ROI/roll/motif analysis actually depends on visualRect.
            if (rawRoiCheck.checked || rollCheck.checked || useMotifBox.checked) {
              window.setTimeout(() => {
                if (cropMode === 'visual' && visualRect && source) schedule();
              }, 0);
            }
          }
        } else if (cropMode === 'manual') activeCrop = insetRect(fullW, fullH, Number(inset.value) / 100);
        else if (cropMode === 'visual' && visualRect) {
          const x = Math.floor(visualRect.x * fullW), y = Math.floor(visualRect.y * fullH);
          activeCrop = { x, y, w: Math.max(1, Math.min(fullW - x, Math.round(visualRect.w * fullW))),
            h: Math.max(1, Math.min(fullH - y, Math.round(visualRect.h * fullH))) };
        }
        if (activeCrop) {
          if (canvas.width !== activeCrop.w) canvas.width = activeCrop.w;
          if (canvas.height !== activeCrop.h) canvas.height = activeCrop.h;
          ctx.clearRect(0, 0, activeCrop.w, activeCrop.h);
          ctx.drawImage(geoEntry.canvas, activeCrop.x, activeCrop.y, activeCrop.w, activeCrop.h, 0, 0, activeCrop.w, activeCrop.h);
          cropInfo.textContent = t('neg.cropSize', { w: canvas.width, h: canvas.height });
        } else {
          if (canvas.width !== fullW) canvas.width = fullW;
          if (canvas.height !== fullH) canvas.height = fullH;
          ctx.clearRect(0, 0, fullW, fullH);
          ctx.drawImage(geoEntry.canvas, 0, 0);
          if (cropMode === 'none') cropInfo.textContent = t('neg.cropOff');
        }
      }
      showSelection();
      status.textContent = t('neg.converted', { w: source.width, h: source.height });
balanceDiagnostic.textContent = diagnosticText + linearInfo;
updateReadiness();
updateStep5Badge?.();
renderHealOverlay();
{
  let zo = cropWrap.querySelector<HTMLDivElement>('.kr-zone-overlay');
  if (!showZoneOverlay || !lastZoneAnalysis || measuringBase || activeConversionMode !== 'physics') {
    if (zo) zo.hidden = true;
  } else {
    if (!zo) {
      zo = document.createElement('div');
      zo.className = 'kr-zone-overlay';
      cropWrap.append(zo);
    }
    zo.style.cssText = `position:absolute;inset:4%;display:grid;grid-template-columns:repeat(${lastZoneAnalysis.cols},1fr);grid-template-rows:repeat(${lastZoneAnalysis.rows},1fr);pointer-events:none;z-index:5;`;
    zo.hidden = false;
    zo.replaceChildren(...lastZoneAnalysis.cells.map((cell) => {
      const box = document.createElement('div');
      const color = cell.role === 'neutral'
        ? 'rgba(204,160,102,0.85)'
        : cell.role === 'sky'
          ? 'rgba(111,177,216,0.75)'
          : cell.role === 'dark'
            ? 'rgba(140,140,140,0.45)'
            : 'rgba(220,220,220,0.35)';
      box.style.cssText = `border:1px solid ${color};display:flex;align-items:flex-start;justify-content:flex-start;padding:2px 4px;font-size:9px;font-family:monospace;color:${color};text-shadow:0 1px 2px rgba(0,0,0,0.9);`;
      box.textContent = cell.role === 'neutral' ? `N ${Math.round(cell.weight * 100)}` : cell.role === 'sky' ? 'SKY' : cell.role === 'dark' ? 'D' : '';
      return box;
    }));
  }
}
      if (!useFastPreview) notifyRollStripRefresh(false);
    } catch (err) { status.textContent = t('neg.status.convertErr', { err: String(err) }); }
  };
  // Serialize writes so an older autosave cannot overwrite a newer snapshot.
  const saveGuard = createNegativeSaveGuard({
    getRaw: () => raw,
    hasSource: () => Boolean(source),
    isDialogOpen: () => dialog.open,
    isApplyingStored: () => applyingStored,
    isSidecarEnabled: () => sidecarEnabled,
    getSidecarLoadError: () => sidecarLoadError,
    serializePayload: () => JSON.stringify({ version: 2, settings: snapshot() }),
    saveSidecarIpc: (fileId, json) => invoke<void>('save_negative_sidecar', { fileId, json }),
    onSidecarStatus: (st, err) => {
      if (st === 'pending') sidecarStatus.textContent = t('neg.sidecarPending');
      else if (st === 'saving') sidecarStatus.textContent = t('neg.sidecarSaving');
      else if (st === 'saved') {
        sidecarStatus.textContent = t('neg.sidecarSaved');
        if (raw) {
          primeRollFrameSettingsCache(raw.fileId, snapshot());
          notifyRollStripRefresh(false);
        }
      }
      else if (st === 'cantSave') sidecarStatus.textContent = t('neg.sidecar.cantSaveStop');
      else sidecarStatus.textContent = t('neg.sidecar.saveErr', { err: String(err) });
    },
    confirmSidecarFailure: (err) => confirmSidecarWriteFailure(err),
    confirmNonRawDiscard: () => confirmUnsavedNonRawDiscard(),
  });
  const writeSidecar = (): Promise<void> => saveGuard.writeSidecar();
  const flushThisDialogSidecar = (): Promise<void> => saveGuard.flushActive();
  activeOpenSidecarFlusher = flushThisDialogSidecar;
  const flushNegativeSidecarBeforeNavigate = (forceWriteForRoll = false): Promise<boolean> =>
    saveGuard.flushBeforeNavigate(forceWriteForRoll);

  function schedule(fast = false) {
    updateReadiness();
    updateStep5Badge?.();
    renderScheduler.schedule(fast);
    if (source && !applyingStored && !applyingHistory) {
      negHistory.touched();
    }
    saveGuard.markEdited();
  }
  // Catalog library item (RAW or raster TIFF/JPEG/PNG/WebP): show quick placeholder while decoding 2048px linear KRP1 preview.
  if (raw) {
    const isRawFile = isRawNegativeFileName(raw.fileName);
    input.hidden = true;
    status.textContent = t('neg.openingRaw', { name: raw.fileName });
    let quickDone = false;
    let autoOpenApplied = false;
    const t0 = performance.now();
    if (isRawFile) {
      api.loadQuickPreview(raw.fileId)
        .then(async (buf) => {
          if (!dialog.open || source) return;
          const quick = parseQuick(buf);
          if (!quick) return;
          const bmp = await createImageBitmap(quick.blob);
          try {
            if (!dialog.open || source) return;
            const qCtx = canvas.getContext('2d');
            if (!qCtx) return;
            const rotated = quick.flip === 5 || quick.flip === 6;
            canvas.width = rotated ? bmp.height : bmp.width;
            canvas.height = rotated ? bmp.width : bmp.height;
            qCtx.save();
            if (quick.flip === 3) {
              qCtx.translate(canvas.width, canvas.height);
              qCtx.rotate(Math.PI);
            } else if (quick.flip === 5) {
              qCtx.translate(0, canvas.height);
              qCtx.rotate(-Math.PI / 2);
            } else if (quick.flip === 6) {
              qCtx.translate(canvas.width, 0);
              qCtx.rotate(Math.PI / 2);
            }
            qCtx.drawImage(bmp, 0, 0);
            qCtx.restore();
            quickDone = true;
            const quickMs = Math.round(performance.now() - t0);
            status.textContent = t('neg.status.showingCam', { ms: quickMs, name: raw.fileName });
          } finally {
            bmp.close();
          }
        })
        .catch(() => { /* bare plassholder – full RAW kommer uansett */ });
    } else if (typeof fetch === 'function' && typeof createImageBitmap === 'function') {
      fetch(thumbUrlById(raw.fileId))
        .then(async (res) => {
          if (!res.ok || !dialog.open || source) return;
          const bmp = await createImageBitmap(await res.blob());
          try {
            if (!dialog.open || source) return;
            const qCtx = canvas.getContext('2d');
            if (!qCtx) return;
            canvas.width = bmp.width;
            canvas.height = bmp.height;
            qCtx.drawImage(bmp, 0, 0);
            quickDone = true;
          } finally {
            bmp.close();
          }
        })
        .catch(() => { /* valgfri miniatyr-plassholder mens 2048px raster dekodes */ });
    }

    void (async () => {
      try {
        let sidecar: string | null = null;
        let preSidecarErr: unknown = null;
        try {
          sidecar = await invoke<string | null>('load_negative_sidecar', { fileId: raw.fileId });
        } catch (err) {
          preSidecarErr = err;
        }
        if (!dialog.open) return;
        let preStored: NegativeSettings | null = null;
        if (sidecar && !preSidecarErr) {
          try {
            preStored = sanitizeNegativeSettings((JSON.parse(sidecar) as { settings: unknown }).settings);
          } catch (err) {
            preSidecarErr = err;
          }
        } else if (!preSidecarErr) {
          preStored = getNegativeSettings(raw.fileId);
        }
        const initRawLinearMode = preStored?.colorMode === undefined || preStored.colorMode === 'rawlinear';
        const initWb = isRawFile && initRawLinearMode && preStored?.decodeSpace === 'raw-neutral' ? 2 : 0;
        const initOc = isRawFile && initRawLinearMode && preStored?.outputColor === 'rec2020' ? 1 : 0;
        // PERF-07: same 2048 px size as the editor (PREVIEW_SIZE) -> shared PreviewLoader cache hit, no duplicate RAW decode.
        // 2048 px still lets LibRaw use half-size decoding for 16 MP Fujifilm RAF (4934 -> 2467), Canon 60D, 5D II and 24+ MP RAWs.
        const decoded = parsePreview(await api.loadPreview(raw.fileId, NEGATIVE_PREVIEW_SIZE, 0, initWb, initOc));
        if (!dialog.open) return;
        loadedRawWb = initWb;
        loadedRawOutputColor = initOc;
        const width = decoded.width, height = decoded.height;
        if (width < 1 || height < 1 || width * height > 12000000) throw new Error(t('neg.badSize'));
        // Single pass: decode each half-float once into both linear Float32 RGB and 8-bit sRGB (module-scope LUT, PERF-12).
        const { lin, bytes } = decodeHalfFloatPreview(decoded.data, width, height);
        rawLinear = { width, height, data: lin };
        canvas.width = width; canvas.height = height;
        source = new ImageData(bytes, width, height);
        rebuildFastPreviewBuffers();
        base = [255, 255, 255];
        baseText.textContent = t('neg.baseNeutralBorder');
        exportButton.disabled = false; exportPairButton.disabled = false; saveCopy.disabled = false; openInEditorBtn.disabled = false;
          applyingStored = true;
          try {
            if (preSidecarErr) throw preSidecarErr;
            const stored = preStored;
            if (stored) applySettings(stored);
            else if (source) {
              let effectiveInitialMode = opts?.initialMode;
              let filmMetaSuggestion: ReturnType<typeof inferFilmStockFromMeta> = null;
              let fm: {
                keywords: string[];
                rollName: string | null;
                rollStock: string | null;
                rollDevMethod: string | null;
              } | null = null;
              try {
                fm = await invoke<{
                  keywords: string[];
                  rollName: string | null;
                  rollStock: string | null;
                  rollDevMethod: string | null;
                }>('get_file_film_meta', { fileId: raw.fileId });
                filmMetaSuggestion = inferFilmStockFromMeta(fm);
              } catch { /* metadata er valgfritt */ }
              if (!effectiveInitialMode && fm) {
                effectiveInitialMode = inferColorModeFromRoll(fm.rollDevMethod, fm.rollStock) ?? undefined;
              }
              if (!effectiveInitialMode && filmMetaSuggestion) {
                effectiveInitialMode = filmMetaSuggestion.match.stock.colorMode;
              }
              if (!effectiveInitialMode) {
                try {
                  const cfg = await getAppConfig();
                  if (cfg.defaultNegativeMode === 'bw' || cfg.defaultNegativeMode === 'slide') {
                    effectiveInitialMode = cfg.defaultNegativeMode;
                  }
                } catch { /* fallback til standard */ }
              }
              if (filmMetaSuggestion) {
                const hit = filmMetaSuggestion.match.stock;
                const matchedPreset = BUILTIN_FILM_PRESETS.find((x) => x.id === hit.presetId);
                const matchedProf = getFilmProfileForPreset(hit.presetId);
                if (matchedPreset) {
                  updatePresetUi(matchedPreset.id);
                  if (hit.calibrated) {
                    activeConversionMode = 'calibrated';
                    activeFilmProfileId = matchedProf?.id;
                    applyUltramaxPreset();
                  } else if (matchedProf && matchedPreset.values.colorMode === 'rawlinear') {
                    activeConversionMode = 'physics';
                    activeFilmProfileId = matchedProf.id;
                    applyPresetValues(matchedPreset.values);
                    balanceStrength.value = '0';
                    rawRoiCheck.checked = true;
                    useMotifBox.checked = true;
                    rollCheck.checked = false;
                  } else if (matchedPreset.values.colorMode === 'rawlinear') {
                    activeConversionMode = 'physics';
                    activeFilmProfileId = undefined;
                    applyPresetValues(matchedPreset.values);
                  } else {
                    activeConversionMode = 'auto';
                    activeFilmProfileId = undefined;
                    applyPresetValues(matchedPreset.values);
                  }
                  syncConvModeUi();
                  filmRecEl.classList.toggle('is-calibrated', hit.calibrated);
                  filmRecEl.textContent = t(
                    filmMetaSuggestion.source === 'roll' ? 'neg.filmRecRoll' : 'neg.filmRecTag',
                    { stock: hit.label },
                  );
                } else if (effectiveInitialMode) {
                  applyAutoFilmType(
                    source,
                    rawLinear,
                    raw.fileName,
                    { rollStock: fm?.rollStock, rollDevMethod: fm?.rollDevMethod, keywords: fm?.keywords },
                    effectiveInitialMode,
                  );
                }
              } else {
                // Neutral Physics v2 baseline + automatic film-type detection (color negative / B&W / slide).
                activeConversionMode = 'physics';
                activeFilmProfileId = undefined;
                colorMode.value = 'rawlinear';
                rawRoiCheck.checked = true;
                rawToneCheck.checked = true;
                rawToneStrength.value = '50';
                rawChannelBalance.value = '35';
                useMotifBox.checked = true;
                setBalanceSliderValue(0);
                updatePresetUi('builtin:classic');
                syncConvModeUi();
                const detected = applyAutoFilmType(
                  source,
                  rawLinear,
                  raw.fileName,
                  { rollStock: fm?.rollStock, rollDevMethod: fm?.rollDevMethod, keywords: fm?.keywords },
                  effectiveInitialMode,
                );
                effectiveInitialMode = detected.mode;
              }
              updateDensityControls();
              const autoBase = effectiveInitialMode === 'slide' ? null : measureInitialBase(source);
              if (autoBase && effectiveInitialMode !== 'slide') {
                base = autoBase.srgb;
                activeFilmBaseLinear = autoBase.linear;
                activeBaseClass = autoBase.baseClass;
                activeBaseSource = 'auto';
                baseText.textContent = t('neg.baseAutoOpen', { base: base.join(' / ') });
                status.textContent = effectiveInitialMode === 'bw'
                  ? t(opts?.initialMode === 'bw' ? 'neg.bwFromRoll' : 'neg.bwFromSettings')
                  : t('neg.baseAutoSuggested');
              } else if (effectiveInitialMode === 'slide') {
                activeBaseClass = 'slide-positive';
                activeBaseSource = 'none';
                baseText.textContent = t('neg.baseUnusedSlide');
                status.textContent = t(opts?.initialMode === 'slide' ? 'neg.slideFromRoll' : 'neg.slideFromSettings');
              } else {
                activeBaseSource = effectiveInitialMode === 'bw' ? 'none' : 'auto';
                activeBaseClass = effectiveInitialMode === 'bw' ? 'bw-neutral' : 'unknown';
                baseText.textContent = effectiveInitialMode === 'bw' ? t('neg.baseNoAuto') : t('neg.baseNoAuto');
                if (effectiveInitialMode === 'bw') {
                  status.textContent = t(opts?.initialMode === 'bw' ? 'neg.bwFromRoll' : 'neg.bwFromSettings');
                }
              }
              if (autoOpenCb.checked) {
                // Rett opp etter filmrutens kanter (samme analyse som «Auto rett opp»).
                const mirrorSign = geometry.mirrorX !== geometry.mirrorY ? -1 : 1;
                const frame = analyzeFilmFrame(source);
                const est = frame && frame.confidence >= 0.3
                  ? { angle: frame.angle, confidence: frame.confidence }
                  : estimateStraighten(source);
                if (est.confidence >= 0.24) {
                  const a = Math.round(est.angle * mirrorSign * 10) / 10;
                  const clean = Math.abs(a) < 0.05 || Math.abs(a) > 45 ? 0 : a;
                  geometry.straighten = clean;
                  straighten.value = String(clean);
                  straightenOut.textContent = `${clean.toFixed(1)}°`;
                }
                // Automatisk utsnitt til filmruten (faller trygt tilbake hvis ingen ramme finnes).
                visualRect = null; cropBaseRect = null; cropTrimBaseRect = null; autoCrop = null;
                cropAspectRatio = null; cropAspectSelect.value = 'free';
                cropMode = 'auto';
                // Vis ferdig konvertert positiv.
                showOriginalNegative = false;
                negativeViewButton.textContent = t('neg.viewOrig');
                autoOpenApplied = true;
                const note = getLocale() === 'en'
                  ? ' · Auto straightened, cropped and converted – override as needed.'
                  : ' · Automatisk rettet opp, beskåret og konvertert – overstyr ved behov.';
                status.textContent = `${status.textContent ?? ''}${note}`;
              }
            }
            sidecarStatus.textContent = sidecar ? t('neg.sidecarLoaded') : t('neg.sidecarReady');
            sidecarLoadError = null;
            sidecarEnabled = true;
          } catch (err) {
            sidecarLoadError = err;
            sidecarStatus.textContent = t('neg.sidecarReadErr', { err: String(err) });
            const local = getNegativeSettings(raw.fileId);
            if (local) applySettings(local);
            sidecarEnabled = false; // do not overwrite a damaged sidecar
          } finally { applyingStored = false; }
          if (!dialog.open) return;
          updatePositiveBanner(raw.fileName);
          if (colorMode.value !== 'bw' && colorMode.value !== 'slide' && isUnmeasuredFilmBase(base)) {
            baseText.textContent = `${baseText.textContent}${t('neg.warnUnmeasuredBase')}`;
          }
          saveGuard.resetClean();
          renderScheduler.cancel();
          negHistory.reset(snapshot());
          render(false);
          if (autoOpenApplied) openCropReviewWhenReady();
          if (quickDone) {
            const totalMs = Math.round(performance.now() - t0);
            status.textContent = `${status.textContent} (${totalMs} ms)`;
          }
      } catch (err) {
        if (!isRawFile && typeof fetch === 'function') {
          try {
            const thumbRes = await fetch(thumbUrlById(raw.fileId));
            if (thumbRes.ok) {
              await loadBlobSource(await thumbRes.blob(), raw.fileName);
              saveCopy.disabled = false;
              openInEditorBtn.disabled = false;
              applyingStored = true;
              try {
                const sidecar = await invoke<string | null>('load_negative_sidecar', { fileId: raw.fileId });
                const stored = sidecar
                  ? sanitizeNegativeSettings((JSON.parse(sidecar) as { settings: unknown }).settings)
                  : getNegativeSettings(raw.fileId);
                if (stored) applySettings(stored);
                sidecarStatus.textContent = sidecar ? t('neg.sidecarLoaded') : t('neg.sidecarReady');
                sidecarLoadError = null;
                sidecarEnabled = true;
              } catch (scErr) {
                sidecarLoadError = scErr;
                sidecarEnabled = false;
              } finally {
                applyingStored = false;
              }
              saveGuard.resetClean();
              renderScheduler.cancel();
              negHistory.reset(snapshot());
              render(false);
              return;
            }
          } catch { /* fall through to error status */ }
        }
        status.textContent = t(isRawFile ? 'neg.status.rawDecodeErr' : 'neg.status.readImgErr', { err: String(err) });
      }
    })();
  }
  function srgbBytesToLinearRgb(img: ImageData): LinearRgb {
    const lut = new Float32Array(256);
    for (let i = 0; i < 256; i++) {
      const c = i / 255;
      lut[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    }
    const n = img.width * img.height;
    const out = new Float32Array(n * 3);
    const src = img.data;
    for (let i = 0, o = 0; i < src.length; i += 4, o += 3) {
      out[o] = lut[src[i]!]!;
      out[o + 1] = lut[src[i + 1]!]!;
      out[o + 2] = lut[src[i + 2]!]!;
    }
    return { width: img.width, height: img.height, data: out };
  }
  async function loadBlobSource(file: Blob, fileName: string, preferPhysics = false, forcedMode?: NegativeColorMode): Promise<void> {
    const bitmap = await createImageBitmap(file);
    const max = 3000; const ratio = Math.min(1, max / Math.max(bitmap.width, bitmap.height));
    canvas.width = Math.max(1, Math.round(bitmap.width * ratio)); canvas.height = Math.max(1, Math.round(bitmap.height * ratio));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) throw new Error(t('neg.err.noCanvas'));
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height); bitmap.close();
    source = ctx.getImageData(0, 0, canvas.width, canvas.height);
    // Build true linear RGB from sRGB JPEG/PNG/WebP so Fysikk v2 & Filmprofil work without RAW files.
    rawLinear = srgbBytesToLinearRgb(source);
    rebuildFastPreviewBuffers();
    applyingStored = true;
    try {
      if (preferPhysics || colorMode.value === 'rawlinear') {
        colorMode.value = 'rawlinear';
        rollCheck.checked = false;
        activeConversionMode = 'physics';
        rawRoiCheck.checked = true;
        rawToneCheck.checked = true;
        rawToneStrength.value = '50';
        useMotifBox.checked = true;
        setBalanceSliderValue(0);
        if (Number(rawChannelBalance.value) <= 5) rawChannelBalance.value = '75';
        syncColorModeOptions();
        syncConvModeUi();
      }
      const detected = applyAutoFilmType(source, rawLinear, fileName, undefined, forcedMode);
      updateDensityControls();
      updateDropHint();
      const autoBase = detected.mode === 'slide' ? null : measureInitialBase(source);
      if (autoBase && detected.mode !== 'slide') {
        base = autoBase.srgb;
        activeFilmBaseLinear = autoBase.linear;
        activeBaseClass = autoBase.baseClass;
        activeBaseSource = 'auto';
        baseText.textContent = t('neg.baseAutoOpen', { base: base.join(' / ') });
      } else if (detected.mode === 'slide') {
        base = [255, 255, 255];
        activeFilmBaseLinear = null;
        activeBaseSource = 'none';
        activeBaseClass = 'slide-positive';
        baseText.textContent = t('neg.baseUnusedSlide');
      } else {
        base = [255, 255, 255];
        activeFilmBaseLinear = null;
        activeBaseSource = 'none';
        activeBaseClass = detected.mode === 'bw' ? 'bw-neutral' : 'unknown';
        baseText.textContent = t('neg.baseNeutralClick');
      }
      updatePositiveBanner(fileName);
    } finally {
      applyingStored = false;
    }
    saveGuard.resetClean();
    renderScheduler.cancel();
    exportButton.disabled = false; exportPairButton.disabled = false; negHistory.reset(snapshot()); render(false);
  }
  if (!raw && opts?.initialBlob) {
    void loadBlobSource(opts.initialBlob.blob, opts.initialBlob.fileName, true, opts.initialMode).catch((err) => {
      status.textContent = t('neg.status.readImgErr', { err: String(err) });
    });
  }
  input.addEventListener('change', async () => {
    const file = input.files?.[0]; if (!file) return;
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) { status.textContent = t('neg.useRaster'); return; }
    try {
      await loadBlobSource(file, file.name);
    } catch (err) { status.textContent = t('neg.status.readImgErr', { err: String(err) }); }
  });
    // UI3-NEGATIVE-DROP: empty state and drag/drop reuse existing file input handler.
  const dropHint = document.createElement('button');
  dropHint.type = 'button';
  dropHint.className = 'kr-negative-drop-hint';
  dropHint.textContent = t('neg.dropHint');
  dropHint.setAttribute('aria-label', t('neg.fileAria'));
  dropHint.addEventListener('click', () => input.click());
  cropWrap.prepend(dropHint);
  function updateDropHint(): void { dropHint.hidden = Boolean(source) || Boolean(raw); }
  updateDropHint();
  cropWrap.addEventListener('dragover', (event) => {
    if (raw || !event.dataTransfer?.types.includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    cropWrap.classList.add('kr-negative-dragging');
  });
  cropWrap.addEventListener('dragleave', (event) => {
    if (!cropWrap.contains(event.relatedTarget as Node | null)) cropWrap.classList.remove('kr-negative-dragging');
  });
  cropWrap.addEventListener('drop', (event) => {
    if (raw) return;
    event.preventDefault();
    cropWrap.classList.remove('kr-negative-dragging');
    const files = event.dataTransfer?.files;
    if (!files || files.length !== 1 || !['image/jpeg', 'image/png', 'image/webp'].includes(files[0].type)) {
      status.textContent = t('neg.status.pickOneImg');
      return;
    }
    const transfer = new DataTransfer();
    transfer.items.add(files[0]);
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  let healDragStart: { x: number; y: number } | null = null;
  const clientToNegNorm = (clientX: number, clientY: number): { x: number; y: number } | null => {
    if (!source) return null;
    const rect = canvas.getBoundingClientRect();
    if (!rect.width || !rect.height) return null;
    const px = (clientX - rect.left) * canvas.width / rect.width;
    const py = (clientY - rect.top) * canvas.height / rect.height;
    const orig = new DOMPoint(px + (activeCrop?.x ?? 0), py + (activeCrop?.y ?? 0)).matrixTransform(imageTransform.inverse());
    const cx = Math.max(0, Math.min(source.width - 1, orig.x + source.width / 2));
    const cy = Math.max(0, Math.min(source.height - 1, orig.y + source.height / 2));
    return { x: cx / source.width, y: cy / source.height };
  };
  canvas.addEventListener('pointerdown', (ev) => {
    if (ev.button !== 0 || !healPanel.isActive() || measuringBase || cropEditing || !source || ev.altKey) return;
    if (healPanel.getMode() === 'erase') {
      const pt = clientToNegNorm(ev.clientX, ev.clientY);
      if (pt) {
        const long = Math.max(source.width, source.height);
        healPanel.eraseNear(pt.x, pt.y, source.width / long, source.height / long);
      }
      return;
    }
    healDragStart = clientToNegNorm(ev.clientX, ev.clientY);
  });
  const readCanvasRgb = (clientX: number, clientY: number): { r: number; g: number; b: number; hex: string } | null => {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return null;
    const cx = Math.max(0, Math.min(canvas.width - 1, Math.floor((clientX - r.left) * canvas.width / r.width)));
    const cy = Math.max(0, Math.min(canvas.height - 1, Math.floor((clientY - r.top) * canvas.height / r.height)));
    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return null;
    const x0 = Math.max(0, cx - 2), y0 = Math.max(0, cy - 2);
    const pw = Math.min(5, canvas.width - x0), ph = Math.min(5, canvas.height - y0);
    const imgData = ctx2d.getImageData(x0, y0, pw, ph).data;
    let sr = 0, sg = 0, sb = 0, cnt = 0;
    for (let i = 0; i < imgData.length; i += 4) {
      sr += imgData[i]!; sg += imgData[i + 1]!; sb += imgData[i + 2]!; cnt++;
    }
    if (!cnt) return null;
    const rr = Math.round(sr / cnt), gg = Math.round(sg / cnt), bb = Math.round(sb / cnt);
    const hex = `#${rr.toString(16).padStart(2, '0')}${gg.toString(16).padStart(2, '0')}${bb.toString(16).padStart(2, '0')}`.toUpperCase();
    return { r: rr, g: gg, b: bb, hex };
  };
  let loupeRaf = 0;
  let loupeEvent: { x: number; y: number } | null = null;
  canvas.addEventListener('pointerleave', () => {
    if (loupeRaf) { window.cancelAnimationFrame(loupeRaf); loupeRaf = 0; }
    pickLoupe.hidden = true;
    negHealCursor.hidden = true;
  });
  canvas.addEventListener('pointerup', (ev) => {
    if (ev.button !== 0 || !healPanel.isActive() || measuringBase || cropEditing || !source || ev.altKey) return;
    if (healPanel.getMode() === 'erase') return;
    if (!healDragStart) return;
    const end = clientToNegNorm(ev.clientX, ev.clientY) ?? healDragStart;
    const start = healDragStart;
    healDragStart = null;
    const count = Math.hypot(end.x - start.x, end.y - start.y) > 0.004
      ? healPanel.addSpotAt(start.x, start.y, end.x, end.y)
      : healPanel.addSpotAt(start.x, start.y);
    status.textContent = t('neg.status.spotRemoved', { n: count });
  });
  canvas.addEventListener('pointermove', (ev) => {
    if ((grayPicking || colorPicking || measuringBase) && source) {
      negHealCursor.hidden = true;
      loupeEvent = { x: ev.clientX, y: ev.clientY };
      if (!loupeRaf) {
        loupeRaf = window.requestAnimationFrame(() => {
          loupeRaf = 0;
          const pt = loupeEvent;
          if (!pt || !(grayPicking || colorPicking || measuringBase)) return;
          const sample = readCanvasRgb(pt.x, pt.y);
          const wrapRect = cropWrap.getBoundingClientRect();
          if (sample && wrapRect.width > 0) {
            pickLoupe.hidden = false;
            pickLoupe.style.left = `${pt.x - wrapRect.left}px`;
            pickLoupe.style.top = `${pt.y - wrapRect.top}px`;
            loupeDot.style.background = sample.hex;
            loupeText.textContent = `${sample.hex} · ${sample.r},${sample.g},${sample.b}`;
          }
        });
      }
      return;
    }
    if (!healPanel.isActive() || measuringBase || cropEditing || !source) {
      negHealCursor.hidden = true;
      return;
    }
    const cRect = canvas.getBoundingClientRect();
    const wrapRect = cropWrap.getBoundingClientRect();
    if (cRect.width > 0 && wrapRect.width > 0) {
      const long = Math.max(cRect.width, cRect.height);
      const diam = Math.max(8, healPanel.getRadius() * long * 2);
      negHealCursor.hidden = false;
      negHealCursor.className = `kr-neg-heal-cursor mode-${healPanel.getMode()}`;
      negHealCursor.style.left = `${ev.clientX - wrapRect.left}px`;
      negHealCursor.style.top = `${ev.clientY - wrapRect.top}px`;
      negHealCursor.style.width = `${diam}px`;
      negHealCursor.style.height = `${diam}px`;
    }
    if (healPanel.getMode() === 'erase' && (ev.buttons & 1)) {
      const pt = clientToNegNorm(ev.clientX, ev.clientY);
      if (pt) {
        const long = Math.max(source.width, source.height);
        healPanel.eraseNear(pt.x, pt.y, source.width / long, source.height / long);
      }
    }
  });
canvas.addEventListener('click', ev => {
  if (ccPicking && source) {
    const rect = canvas.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const ny = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
    ccCorners.push({ x: nx, y: ny });
    if (ccCorners.length < 4) {
      status.textContent = t('neg.phys.ccPickStep', { n: String(ccCorners.length + 1) });
      return;
    }
    // Bypass any active ColorChecker matrix while picking to avoid double-application.
    let res: ReturnType<typeof solveColorCheckerMatrix> = null;
    const pickedCorners = ccCorners as [Point2D, Point2D, Point2D, Point2D];
    if (activeConversionMode === 'physics' && rawLinear) {
      const activeProf = activeFilmProfileId ? getFilmProfileById(activeFilmProfileId) : null;
      let preFinish: { width: number; height: number; data: Float32Array } | null = null;
      convertNegativePhysics(rawLinear, {
        filmBaseSrgb: base,
        filmBaseLinear: activeFilmBaseLinear ?? undefined,
        baseSource: activeBaseSource,
        exposure: Number(exposure.value),
        gamma: Number(gamma.value),
        channelBalance: readProfileChannelBalance(rawChannelBalance.value),
        profile: activeProf,
        flatField: activeFlatField,
        neutralPair: activeNeutralPair(),
        lockedAnchors,
        shadesOfGrayStrength: Number(physSogSlider.value) / 100,
        zoneStrength: Number(physZoneSlider.value) / 100,
        zoneGrid: zoneGridMode,
        colorCheckerMatrix: null,
        region: buildLinearRegion(),
        outputColor: getEffectiveOutputColor(),
        capturePreFinishLinear: (rgb, w, h) => {
          preFinish = { width: w, height: h, data: rgb };
        },
      });
      const mapCornerToSrc = (pt: Point2D): Point2D => {
        const mapped = clientToNegNorm(
          canvas.getBoundingClientRect().left + pt.x * canvas.getBoundingClientRect().width,
          canvas.getBoundingClientRect().top + pt.y * canvas.getBoundingClientRect().height,
        );
        return mapped ?? pt;
      };
      const srcCorners = pickedCorners.map(mapCornerToSrc) as [Point2D, Point2D, Point2D, Point2D];
      res = preFinish ? solveColorCheckerMatrix(sampleColorCheckerPatchesLinear(preFinish, srcCorners)) : null;
    } else {
      const cctx = canvas.getContext('2d', { willReadFrequently: true });
      if (renderScheduler.isFastPending()) renderScheduler.settleNow();
      const img = cctx ? cctx.getImageData(0, 0, canvas.width, canvas.height) : null;
      res = img ? solveColorCheckerMatrix(sampleColorCheckerPatches(img, pickedCorners)) : null;
    }
    ccPicking = false;
    ccCorners = [];
    canvas.style.cursor = '';
    if (res) {
      activeColorChecker = res.matrix;
      const stockKey = activeFilmProfileId ?? '__unknown__';
      lastCcKey = `${activeDecodeSpace}|${stockKey}`;
      saveColorCheckerMatrix(res.matrix, {
        filmStockId: stockKey,
        decodeSpace: activeDecodeSpace,
      });
      status.textContent = t('neg.phys.ccDone', {
        before: res.meanDeBefore.toFixed(1),
        after: res.meanDeAfter.toFixed(1),
      });
    } else {
      status.textContent = t('neg.phys.ccFail');
    }
    renderPhysicsUi();
    schedule();
    return;
  }
  if (physPickMode && rawLinear && source) {
    const pt = clientToNegNorm(ev.clientX, ev.clientY);
    if (pt) {
      const cx = Math.max(0, Math.min(rawLinear.width - 1, Math.floor(pt.x * rawLinear.width)));
      const cy = Math.max(0, Math.min(rawLinear.height - 1, Math.floor(pt.y * rawLinear.height)));
      let sr = 0, sg = 0, sb = 0, cnt = 0;
      for (let yy = Math.max(0, cy - 2); yy <= Math.min(rawLinear.height - 1, cy + 2); yy++) {
        for (let xx = Math.max(0, cx - 2); xx <= Math.min(rawLinear.width - 1, cx + 2); xx++) {
          const k = (yy * rawLinear.width + xx) * 3;
          sr += rawLinear.data[k]!; sg += rawLinear.data[k + 1]!; sb += rawLinear.data[k + 2]!; cnt++;
        }
      }
      if (cnt > 0) {
        const avg: [number, number, number] = [sr / cnt, sg / cnt, sb / cnt];
        if (physPickMode === 'dark') physDarkLinear = avg;
        else physLightLinear = avg;
        if (physDarkLinear && physLightLinear) status.textContent = t('neg.phys.neutralSet');
      }
    }
    physPickMode = null;
    canvas.style.cursor = '';
    renderPhysicsUi();
    schedule();
    return;
  }
  if (colorPicking && source) {
    const sample = readCanvasRgb(ev.clientX, ev.clientY);
    if (sample) {
      pickSwatch.hidden = false;
      pickDot.style.background = sample.hex;
      pickText.textContent = `${sample.hex} (${sample.r}, ${sample.g}, ${sample.b})`;
      void navigator.clipboard?.writeText(sample.hex).catch(() => {});
      status.textContent = t('neg.colorPickDone', { hex: sample.hex, r: sample.r, g: sample.g, b: sample.b });
    }
    setColorPicking(false);
    return;
  }
  if (grayPicking && source) {
    if (showOriginalNegative) {
      status.textContent = t('neg.grayPickNeedPos');
      setGrayPicking(false);
      return;
    }
    const sample = readCanvasRgb(ev.clientX, ev.clientY);
    if (sample) {
      const avg = (sample.r + sample.g + sample.b) / 3;
      const sampled = [sample.r, sample.g, sample.b];
      for (let i = 0; i < 3; i++) {
        const delta = ((avg - sampled[i]!) / 255) * 1.4;
        syncRgbMidtoneControl(i, rgbShifts[i]! + delta);
      }
      syncNegativeNumericInputs(dialog);
      updateStep5Badge?.();
      pickSwatch.hidden = false;
      pickDot.style.background = sample.hex;
      pickText.textContent = `${sample.hex} (${sample.r}, ${sample.g}, ${sample.b})`;
      void navigator.clipboard?.writeText(sample.hex).catch(() => {});
      status.textContent = t('neg.grayPickDone', { hex: sample.hex, r: sample.r, g: sample.g, b: sample.b });
    }
    setGrayPicking(false);
    schedule();
    return;
  }
  if (showOriginalNegative && source && measuringBase) {
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const px = (ev.clientX - r.left) * canvas.width / r.width;
    const py = (ev.clientY - r.top) * canvas.height / r.height;
    const original = new DOMPoint(px + (activeCrop?.x ?? 0), py + (activeCrop?.y ?? 0)).matrixTransform(imageTransform.inverse());
    const x = Math.max(0, Math.min(source.width - 1, Math.floor(original.x + source.width / 2)));
    const y = Math.max(0, Math.min(source.height - 1, Math.floor(original.y + source.height / 2)));
    if (rawLinear) {
      const evBase = sampleManualFilmBaseLinear(rawLinear, x, y, { illuminantRef: activeFlatField?.refRgb ?? null });
      if (evBase.measurable && evBase.sampleSrgb && evBase.sampleLinear) {
        base = evBase.sampleSrgb;
        activeFilmBaseLinear = evBase.sampleLinear;
        activeBaseClass = evBase.baseClass;
      } else {
        base = sampleBase(source.data, source.width, source.height, x, y);
        activeFilmBaseLinear = null;
      }
    } else {
      base = sampleBase(source.data, source.width, source.height, x, y);
      activeFilmBaseLinear = null;
    }
    activeBaseSource = 'sampled';
    baseText.textContent = t('neg.base.manual', { base: base.join(' / ') });
    endMeasure();
    schedule();
    return;
  }
    if (!source || cropEditing) return;
    const rect = canvas.getBoundingClientRect();
    const px = (ev.clientX - rect.left) * canvas.width / rect.width;
    const py = (ev.clientY - rect.top) * canvas.height / rect.height;
    const original = new DOMPoint(px + (activeCrop?.x ?? 0), py + (activeCrop?.y ?? 0)).matrixTransform(imageTransform.inverse());
    const x = Math.max(0, Math.min(source.width - 1, Math.floor(original.x + source.width / 2)));
    const y = Math.max(0, Math.min(source.height - 1, Math.floor(original.y + source.height / 2)));
    if (healPanel.isActive() && !measuringBase) {
      const nx = x / source.width;
      const ny = y / source.height;
      if (healDragStart) return;
      // Only handle Alt+click (set source) and erase click here; dots/scratches commit on pointerup.
      if (ev.altKey || healPanel.getMode() === 'erase') {
        if (ev.altKey) {
          healPanel.setSource({ x: nx, y: ny });
          if (healPanel.getMode() === 'heal' || healPanel.getMode() === 'erase' || healPanel.getMode() === 'redeye') healPanel.setMode('clone');
          status.textContent = t('heal.sourceSet');
        } else {
          const long = Math.max(source.width, source.height);
          healPanel.eraseNear(nx, ny, source.width / long, source.height / long);
        }
      }
      return;
    }
    // Kun mål filmbase når «Mål filmbase» faktisk er aktiv — ikke på vanlige klikk i de andre stegene.
    if (!measuringBase) return;
    if (rawLinear) {
      const evBase = sampleManualFilmBaseLinear(rawLinear, x, y, { illuminantRef: activeFlatField?.refRgb ?? null });
      if (evBase.measurable && evBase.sampleSrgb && evBase.sampleLinear) {
        base = evBase.sampleSrgb;
        activeFilmBaseLinear = evBase.sampleLinear;
        activeBaseClass = evBase.baseClass;
      } else {
        base = sampleBase(source.data, source.width, source.height, x, y);
        activeFilmBaseLinear = null;
      }
    } else {
      base = sampleBase(source.data, source.width, source.height, x, y);
      activeFilmBaseLinear = null;
    }
    activeBaseSource = 'sampled';
    baseText.textContent = t('neg.base.plain', { base: base.join(' / ') });
    endMeasure();
    status.textContent = t('neg.measureDone');
    schedule();
  });
  // NEGATIVLAB5-RESET-BALANCE: reset only in-memory adjustments, never original pixels.
  let beforeReset: NegativeSettings | null = null;
  let beforeExcludeTop = false;
    // NEGATIVLAB8G-RESET: everything outside NegativeSettings, so "Nullstill alle" really resets all.
    interface ExtraUi { mode: string; ranges: string[]; checks: boolean[]; ref: boolean; preset: boolean }
    const extraRanges = [rawToneStrength, rawChannelBalance, densityStrength, densityHighlights, densityColor];
    const extraChecks = [rawRoiCheck, rawToneCheck, rollCheck, useMotifBox, excludeTopBox];
    const PRESET_KEY = 'kornrom.negative.ultramaxPreset';
    const DEFAULT_UI: ExtraUi = { mode: 'rawlinear', ranges: ['50', '35', '100', '100', '0'], checks: [true, false, false, true, false], ref: false, preset: false };
    const readPreset = (): boolean => rollCheck.checked;
    const uiState = (): ExtraUi => ({
      mode: colorMode.value,
      ranges: extraRanges.map((r) => r.value),
      checks: extraChecks.map((c) => c.checked),
      ref: isReferenceProfileEnabled(),
      preset: readPreset(),
    });
    const restoreUi = (s: ExtraUi): void => {
      extraRanges.forEach((r, i) => {
        r.value = s.ranges[i] ?? r.value;
        const out = r.nextElementSibling;
        if (out) out.textContent = r.value;
      });
      extraChecks.forEach((c, i) => { c.checked = s.checks[i] ?? false; });
      setReferenceProfileEnabled(s.ref);
      refCheck.checked = isReferenceProfileEnabled();
      try { if (s.preset) localStorage.setItem(PRESET_KEY, '1'); else localStorage.removeItem(PRESET_KEY); } catch { /* ignore */ }
      colorMode.value = s.mode;
      updateDensityControls();
    };
    let beforeUi: ExtraUi | null = null;
  resetAdjustments.addEventListener('click', async () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    if (!(await ask(t('neg.resetAdjAsk'), { title: t('neg.resetAdjTitle'), kind: 'warning' }))) return;
    beforeReset = snapshot();
    beforeExcludeTop = excludeTopBox.checked;
    beforeUi = uiState();
    applySettings({ ...beforeReset, exposure: 0, gamma: 1, autoBalance: 35, rgbMidtones: [0, 0, 0] });
    undoReset.disabled = false;
    status.textContent = t('neg.resetDone');
  });
  autoBaseV6Button.addEventListener('click', async () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    const img = source;
    const frame = analyzeFilmFrame(img);
    if (!frame || (frame.quality !== 'good' && frame.confidence < 0.6)) {
      status.textContent = t('neg.v6Uncertain');
      return;
    }
    let proposed: RGB | null = null;
    let proposedLinear: [number, number, number] | null = null;
    let proposedClass: FilmBaseClass = 'unknown';
    let infoTop = '';
    let infoBot = '';
    if (rawLinear) {
      const ev = estimateFilmBaseFromRebate(
        rawLinear,
        { x: frame.x, y: frame.y, w: frame.w, h: frame.h, angle: frame.angle, obb: frame.obb },
        {
          illuminantRef: activeFlatField?.refRgb ?? null,
          forceMode: colorMode.value === 'bw' ? 'bw' : colorMode.value === 'slide' ? 'slide' : 'color',
        },
      );
      if (!ev.measurable || !ev.sampleSrgb || !ev.sampleLinear) {
        status.textContent = t('neg.v6NoBase', { upper: ev.patchCount, lower: ev.sprocketRejected });
        return;
      }
      proposed = ev.sampleSrgb;
      proposedLinear = ev.sampleLinear;
      proposedClass = ev.baseClass;
      infoTop = `${ev.baseClass} (${ev.patchCount})`;
      infoBot = ev.borderPresence;
    } else {
      const fallback = measureInitialBase(img);
      if (!fallback) {
        status.textContent = t('neg.v6NoBase', { upper: 0, lower: 0 });
        return;
      }
      proposed = fallback.srgb;
      infoTop = proposed.join(' / ');
      infoBot = proposed.join(' / ');
    }
    if (!(await ask(t('neg.v6Ask', { base: proposed.join(' / '), top: infoTop, bottom: infoBot }), { title: t('neg.v6Title'), kind: 'info' }))) return;
    base = proposed;
    activeFilmBaseLinear = proposedLinear;
    activeBaseClass = proposedClass;
    activeBaseSource = 'auto';
    baseText.textContent = t('neg.base.autoV6', { base: base.join(' / ') });
    showOriginalNegative = false;
    negativeViewButton.textContent = t('neg.viewOrig');
    schedule();
  });
  diagnoseBaseButton.addEventListener('click', () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    const img = source;
    const frame = analyzeFilmFrame(img);
    if (!frame) { status.textContent = t('neg.diagNoFrame'); return; }
    const points: { x: number; y: number; rgb: RGB; spread: number }[] = [];
    for (const t of [0.25, 0.375, 0.5, 0.625, 0.75]) {
      for (const d of [0.115, 0.135, 0.155, 0.175]) { // KR-SMARTBASE-V5
        for (const yy of [frame.y - img.height * d, frame.y + frame.h + img.height * d]) {
          const x = Math.round(frame.x + frame.w * t), y = Math.round(yy);
          if (x < 5 || y < 5 || x >= img.width - 5 || y >= img.height - 5) continue;
          const rgb = sampleBase(img.data, img.width, img.height, x, y);
          const lum: number[] = [];
          for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) {
            const i = ((y + dy) * img.width + x + dx) * 4;
            lum.push((img.data[i] + img.data[i+1] + img.data[i+2]) / 3);
          }
          lum.sort((a,b) => a-b);
          points.push({ x, y, rgb, spread: Math.round(lum[72] - lum[8]) });
        }
      }
    }
    const modal = document.createElement('dialog');
    modal.style.cssText = 'max-width:min(95vw,960px);max-height:90vh;overflow:auto;background:#222;color:#fff;border:1px solid #777;padding:16px';
    const title = document.createElement('h3'); title.textContent = 'Diagnose filmbase V5';
    const explanation = document.createElement('p');
    explanation.textContent = t('neg.diagExplain', { conf: frame.confidence.toFixed(2) });
    const preview = document.createElement('canvas');
    const scale = Math.min(1, 850 / Math.max(img.width, img.height));
    preview.width = Math.max(1, Math.round(img.width * scale));
    preview.height = Math.max(1, Math.round(img.height * scale));
    preview.style.cssText = 'display:block;max-width:100%;height:auto;cursor:crosshair';
    const rawCanvas = document.createElement('canvas'); rawCanvas.width = img.width; rawCanvas.height = img.height;
    const rawCtx = rawCanvas.getContext('2d'); const pctx = preview.getContext('2d');
    if (!rawCtx || !pctx) return;
    rawCtx.putImageData(img, 0, 0);
    pctx.drawImage(rawCanvas, 0, 0, preview.width, preview.height);
    pctx.strokeStyle = '#00ffff'; pctx.lineWidth = 1;
    pctx.strokeRect(frame.x * scale, frame.y * scale, frame.w * scale, frame.h * scale);
    for (const p of points) {
      pctx.beginPath(); pctx.arc(p.x * scale, p.y * scale, 3, 0, Math.PI * 2);
      pctx.fillStyle = p.spread <= 10 ? '#00baff' : '#ffb000'; pctx.fill();
    }
    const info = document.createElement('p'); info.setAttribute('aria-live','polite');
    info.textContent = t('neg.diagLegend', { n: points.length });
    let chosen: RGB | null = null;
    preview.addEventListener('click', ev => {
      const r = preview.getBoundingClientRect();
      const x = (ev.clientX-r.left) * img.width / r.width;
      const y = (ev.clientY-r.top) * img.height / r.height;
      const nearest = points.reduce<typeof points[number] | null>((best,p) =>
        !best || (p.x-x)**2+(p.y-y)**2 < (best.x-x)**2+(best.y-y)**2 ? p : best, null);
      if (!nearest) return;
      chosen = nearest.rgb;
      info.textContent = t('neg.diag.pointInfo', { x: nearest.x, y: nearest.y, rgb: chosen.join(' / '), spread: nearest.spread });
    });
    const use = document.createElement('button'); use.type = 'button'; use.textContent = t('neg.diag.usePoint');
    use.addEventListener('click', () => {
      if (!chosen) { info.textContent = t('neg.diagPickFirst'); return; }
      base = [...chosen] as RGB;
      activeFilmBaseLinear = null;
      activeBaseSource = 'sampled';
      baseText.textContent = t('neg.base.v4Point', { base: base.join(' / ') });
      modal.close(); modal.remove(); schedule();
    });
    const close = document.createElement('button'); close.type = 'button'; close.textContent = t('neg.diag.closeNoChange');
    close.addEventListener('click', () => { modal.close(); modal.remove(); });
    modal.append(title, explanation, preview, info, use, close);
    document.body.append(modal); modal.showModal();
  });
  convertPositiveButton.addEventListener('click', () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    showOriginalNegative = false;
    negativeViewButton.textContent = t('neg.viewOrig');
    schedule();
  });
  const allNegativeButton = document.createElement('button');
allNegativeButton.type = 'button';
allNegativeButton.dataset.negSlot = 'more';
allNegativeButton.dataset.negAction = 'defaultView';
const updateDefaultViewLabel = () => {
  const isNeg = localStorage.getItem(defaultNegativeKey) === '1';
  allNegativeButton.textContent = isNeg ? t('neg.allOpenPos') : t('neg.allOpenNeg');
  defaultPosCb.checked = !isNeg;
};
updateDefaultViewLabel();
defaultPosCb.addEventListener('change', () => {
  const wantPos = defaultPosCb.checked;
  localStorage.setItem(defaultNegativeKey, wantPos ? '0' : '1');
  showOriginalNegative = !wantPos;
  negativeViewButton.textContent = showOriginalNegative ? t('neg.viewPos') : t('neg.viewOrig');
  updateDefaultViewLabel();
  if (source) render();
});
allNegativeButton.addEventListener('click', () => {
  const newNegativeDefault = localStorage.getItem(defaultNegativeKey) !== '1';
  localStorage.setItem(defaultNegativeKey, newNegativeDefault ? '1' : '0');
  showOriginalNegative = newNegativeDefault;
  negativeViewButton.textContent = showOriginalNegative ? t('neg.viewPos') : t('neg.viewOrig');
  updateDefaultViewLabel();
  render();
});
actions.append(allNegativeButton);
negativeViewButton.addEventListener('click', () => {
    if (!source) return;
    showOriginalNegative = !showOriginalNegative;
    negativeViewButton.textContent = showOriginalNegative ? t('neg.viewPos') : t('neg.viewOrig');
    render();
  });
  negativeResetButton.addEventListener('click', async () => {
    if (!source) return;
    if (!(await ask(t('neg.resetToNegAsk'), { title: t('neg.resetToNegTitle'), kind: 'warning' }))) return;
    beforeReset = snapshot();
    beforeExcludeTop = excludeTopBox.checked;
    beforeUi = uiState();
    applySettings({ filmBase: [255,255,255], exposure: 0, gamma: 1, autoBalance: 35,
      rgbMidtones: [0,0,0], quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0, crop: null });
    excludeTopBox.checked = false;
    restoreUi(DEFAULT_UI);
    undoReset.disabled = false;
    showOriginalNegative = true;
    negativeViewButton.textContent = t('neg.viewPos');
    baseText.textContent = t('neg.baseNeutralOnly');
    renderScheduler.cancel();
    render(false);
  });
  averageButton.addEventListener('click', async () => {
    if (!source) return;
    // This is an experimental whole-frame average, NOT a film-base measurement.
    const sums = [0,0,0]; let count = 0;
    const step = Math.max(1, Math.floor(Math.sqrt(source.width * source.height / 60000)));
    for (let y = 0; y < source.height; y += step) for (let x = 0; x < source.width; x += step) {
      const i = (y * source.width + x) * 4;
      if (source.data[i + 3] < 128) continue;
      for (let c = 0; c < 3; c++) sums[c] += source.data[i + c];
      count++;
    }
    if (!count) { status.textContent = t('neg.avgEmpty'); return; }
    const avg = sums.map(v => Math.round(v / count)) as RGB;
    if (!(await ask(t('neg.avgAsk', { rgb: avg.join(' / ') }), { title: t('neg.average'), kind: 'warning' }))) return;
    base = avg.map(v => Math.max(8, v)) as RGB;
    baseText.textContent = t('neg.base.avgTest', { base: base.join(' / ') });
    showOriginalNegative = false;
    negativeViewButton.textContent = t('neg.viewOrig');
    schedule();
  });
  resetAll.addEventListener('click', async () => {
    if (!source) { status.textContent = t('neg.openFirst'); return; }
    if (!(await ask(t('neg.resetAllAsk'), { title: t('neg.resetAll'), kind: 'warning' }))) return;
    beforeReset = snapshot();
    beforeExcludeTop = excludeTopBox.checked;
      beforeUi = uiState();
    applySettings({ filmBase: [255, 255, 255], exposure: 0, gamma: 1,
      autoBalance: 35, rgbMidtones: [0, 0, 0], quarterTurns: 0,
      mirrorX: false, mirrorY: false, straighten: 0, crop: null });
    excludeTopBox.checked = false;
    restoreUi(DEFAULT_UI); // NEGATIVLAB8G-RESET
    activeConversionMode = 'physics';
    activeFilmProfileId = undefined;
    syncConvModeUi();
      undoReset.disabled = false;
    baseText.textContent = t('neg.baseNeutralOnly');
    cropInfo.textContent = t('neg.cropOff');
    status.textContent = t('neg.allResetDone');
    schedule();
  });
  undoReset.addEventListener('click', () => {
    if (!beforeReset) return;
    applySettings(beforeReset);
    excludeTopBox.checked = beforeExcludeTop;
      if (beforeUi) restoreUi(beforeUi); // NEGATIVLAB8G-RESET
      beforeUi = null;
    beforeReset = null;
    undoReset.disabled = true;
    status.textContent = t('neg.resetUndone');
    schedule();
  });
  reset.addEventListener('click', () => {
    base = [255, 255, 255];
    activeFilmBaseLinear = null;
    activeBaseSource = 'none';
    activeBaseClass = 'unknown';
    baseText.textContent = t('neg.baseNeutral');
    schedule();
  });
  // UI3B-BUTTON-FEEDBACK: report download initiation, not disk-write confirmation.
  const canvasToPngBlob = (c: HTMLCanvasElement): Promise<Blob> =>
    new Promise<Blob>((resolve, reject) =>
      c.toBlob(b => b ? resolve(b) : reject(new Error(t('neg.err.pngEncode'))), 'image/png'));

  // UX-4.6: Høyoppløselig eksport/kopi (maks 4096 px / 24 MP) uten å fryse UI eller sprenge RAM.
  const yieldFrame = (): Promise<void> => new Promise<void>((resolve) => window.setTimeout(resolve, 0));
  const ensurePositiveRenderedForSave = (): void => {
    if (showOriginalNegative && source) {
      showOriginalNegative = false;
      negativeViewButton.textContent = t('neg.viewOrig');
      renderScheduler.cancel();
      render(false);
      status.textContent = t('neg.warnOrigOnSave');
    } else if (renderScheduler.isFastPending() && source) {
      renderScheduler.settleNow();
    }
  };
  const renderGeometryAndCropToPng = async (imgData: ImageData): Promise<{ blob: Blob; width: number; height: number }> => {
    const surface = createGeometryWorkSurface();
    try {
      const geoEntry = surface.ensureTransformed(imgData, geometry);
      if (!geoEntry) throw new Error(t('neg.err.noCanvas'));
      const geoC = geoEntry.canvas;
      let outC = geoC;
      const fW = geoC.width, fH = geoC.height;
      let cropRect: CropRect | null = null;
      if (cropMode === 'manual') cropRect = insetRect(fW, fH, Number(inset.value) / 100);
      else if (cropMode === 'visual' && visualRect) {
        const x = Math.floor(visualRect.x * fW), y = Math.floor(visualRect.y * fH);
        cropRect = {
          x,
          y,
          w: Math.max(1, Math.min(fW - x, Math.round(visualRect.w * fW))),
          h: Math.max(1, Math.min(fH - y, Math.round(visualRect.h * fH))),
        };
      }
      if (cropRect) {
        const cropped = surface.cropToScratch(cropRect);
        if (!cropped) throw new Error(t('neg.err.noCanvas'));
        outC = cropped;
      }
      await yieldFrame();
      const blob = await canvasToPngBlob(outC);
      return { blob, width: outC.width, height: outC.height };
    } finally {
      surface.release();
    }
  };

  const renderFullResPngBlob = async (includeNegative = false, onProgress?: SaveProgressFn): Promise<{ blob: Blob; negativeBlob?: Blob; width: number; height: number; fullRes: boolean }> => {
    ensurePositiveRenderedForSave();
    const frozen = {
      fileId: raw?.fileId ?? null,
      srcW: source?.width ?? 0,
      srcH: source?.height ?? 0,
      baseCopy: [base[0], base[1], base[2]] as [number, number, number],
      baseLinCopy: activeFilmBaseLinear ? ([activeFilmBaseLinear[0], activeFilmBaseLinear[1], activeFilmBaseLinear[2]] as [number, number, number]) : undefined,
      baseSourceCopy: activeBaseSource,
      colorModeVal: colorMode.value,
      convMode: activeConversionMode,
      profileId: activeFilmProfileId,
      ev: Number(exposure.value),
      gam: Number(gamma.value),
      balStr: Number(balanceStrength.value),
      chanBalRaw: rawChannelBalance.value,
      toneChk: rawToneCheck.checked,
      toneStr: Number(rawToneStrength.value),
      roiChk: rawRoiCheck.checked,
      motifChk: useMotifBox.checked,
      exclTop: excludeTopBox.checked,
      rollChk: rollCheck.checked,
      densStr: Number(densityStrength.value),
      densHi: Number(densityHighlights.value),
      densCol: Number(densityColor.value),
      rgbCopy: [rgbShifts[0], rgbShifts[1], rgbShifts[2]] as RGBShift,
      geomCopy: { ...geometry },
      cropModeCopy: cropMode,
      visualCopy: visualRect ? { ...visualRect } : null,
      insetPct: Number(inset.value),
      spotsCopy: healPanel.getSpots().map((s) => ({ ...s })),
      flatFieldCopy: activeFlatField,
      neutralPairCopy: activeNeutralPair(),
      lockedAnchorsCopy: lockedAnchors ? { ...lockedAnchors } : null,
      sogStr: Number(physSogSlider.value) / 100,
      zoneStr: Number(physZoneSlider.value) / 100,
      zoneGridCopy: zoneGridMode,
      ccCopy: activeColorChecker,
      outputColorCopy: getEffectiveOutputColor(),
      rawWbCopy: getRawDecodeArgs().wb,
      rawOutputColorCopy: getRawDecodeArgs().outputColor,
    };
    const exportSurface = createGeometryWorkSurface();
    if (!source || frozen.fileId == null) {
      onProgress?.(70, t('neg.saveQ.encoding'));
      const posBlob = await canvasToPngBlob(canvas);
      const negativeBlob = includeNegative && source ? (await renderGeometryAndCropToPng(source)).blob : undefined;
      return { blob: posBlob, negativeBlob, width: canvas.width, height: canvas.height, fullRes: false };
    }
    const fallbackW = canvas.width, fallbackH = canvas.height;
    const fallbackSnap = canvas.toDataURL('image/png');
    try {
      onProgress?.(10, t('neg.saveQ.loading'));
      await yieldFrame();
      const decoded = parsePreview(
        await api.loadExportSource(
          frozen.fileId,
          MAX_COPY_LONG_EDGE,
          0,
          frozen.rawWbCopy,
          frozen.rawOutputColorCopy,
        ),
      );
      const width = decoded.width, height = decoded.height;
      if (width < 1 || height < 1 || width * height > MAX_COPY_PIXELS) {
        throw new Error(t('neg.badExportSize'));
      }
      if (width <= frozen.srcW && height <= frozen.srcH) {
        onProgress?.(75, t('neg.saveQ.encoding'));
        const posBlob = await (await fetch(fallbackSnap)).blob();
        const negativeBlob = includeNegative && source ? (await renderGeometryAndCropToPng(source)).blob : undefined;
        return { blob: posBlob, negativeBlob, width: fallbackW, height: fallbackH, fullRes: true };
      }
      onProgress?.(28, t('neg.saveQ.converting'));
      await yieldFrame();
      const { lin: fullLinData, bytes: fullBytes } = decodeHalfFloatPreview(decoded.data, width, height);
      const fullSrc = new ImageData(fullBytes, width, height);
      const fullLin: LinearRgb = { width, height, data: fullLinData };
      const ev = frozen.ev;
      const gam = frozen.gam;
      onProgress?.(55, t('neg.saveQ.converting'));
      await yieldFrame();
      const healed = renderPositiveImageData({
        src: fullSrc,
        lin: fullLin,
        surface: exportSurface,
        filmBase: frozen.baseCopy,
        filmBaseLinear: frozen.baseLinCopy,
        baseSource: frozen.baseSourceCopy,
        colorMode: frozen.colorModeVal as NegativeColorMode,
        conversionMode: frozen.convMode,
        filmProfileId: frozen.profileId,
        exposure: ev,
        gamma: gam,
        autoBalance: frozen.balStr,
        channelBalanceRaw: frozen.chanBalRaw,
        rawToneCheck: frozen.toneChk,
        rawToneStrength: frozen.toneStr,
        rawRoiCheck: frozen.roiChk,
        useMotifBox: frozen.motifChk,
        excludeTopBox: frozen.exclTop,
        rollCheck: frozen.rollChk,
        densityStrength: frozen.densStr,
        densityHighlights: frozen.densHi,
        densityColor: frozen.densCol,
        rgbMidtones: frozen.rgbCopy,
        geometry: frozen.geomCopy,
        cropMode: frozen.cropModeCopy === 'none' ? 'auto' : frozen.cropModeCopy,
        visualRect: frozen.visualCopy,
        insetPct: frozen.insetPct,
        spots: frozen.spotsCopy,
        flatField: frozen.flatFieldCopy,
        neutralPair: frozen.neutralPairCopy,
        lockedAnchors: frozen.lockedAnchorsCopy,
        shadesOfGrayStrength: frozen.sogStr,
        zoneStrength: frozen.zoneStr,
        zoneGrid: frozen.zoneGridCopy,
        colorCheckerMatrix: frozen.ccCopy,
        outputColor: frozen.outputColorCopy,
      });

      onProgress?.(72, t('neg.saveQ.encoding'));
      const posOutC = renderGeometryAndCropToCanvas(
        exportSurface,
        healed,
        frozen.geomCopy,
        frozen.cropModeCopy === 'none' ? 'auto' : frozen.cropModeCopy,
        frozen.visualCopy,
        frozen.insetPct,
      );
      await yieldFrame();
      const posBlob = await sharedCanvasToPngBlob(posOutC);
      let negativeBlob: Blob | undefined;
      if (includeNegative) {
        const negOutC = renderGeometryAndCropToCanvas(
          exportSurface,
          fullSrc,
          frozen.geomCopy,
          frozen.cropModeCopy === 'none' ? 'auto' : frozen.cropModeCopy,
          frozen.visualCopy,
          frozen.insetPct,
        );
        await yieldFrame();
        negativeBlob = await sharedCanvasToPngBlob(negOutC);
      }
      return { blob: posBlob, negativeBlob, width: posOutC.width, height: posOutC.height, fullRes: true };
    } catch (err) {
      if (dialog.isConnected) status.textContent = t('neg.err.fullResFallback', { err: String(err) });
      onProgress?.(72, t('neg.saveQ.encoding'));
      const posBlob = await (await fetch(fallbackSnap)).blob();
      const negativeBlob = includeNegative && source ? (await renderGeometryAndCropToPng(source)).blob : undefined;
      return { blob: posBlob, negativeBlob, width: fallbackW, height: fallbackH, fullRes: false };
    } finally {
      exportSurface.release();
    }
  };

const triggerPngDownload = (blob: Blob, filename: string): void => {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
};

exportButton.addEventListener('click', async () => {
  if (!source || exportButton.disabled) return;
  exportButton.disabled = true;
  exportPairButton.disabled = true;
  exportButton.textContent = raw?.fileId != null ? t('neg.exportingFull') : t('neg.preparingPng');
  status.textContent = raw?.fileId != null ? t('neg.exportingFull') : t('neg.preparingPng');
  try {
    const { blob, width, height, fullRes } = await renderFullResPngBlob();
    const stem = (raw?.fileName ?? input.files?.[0]?.name ?? 'negativ').replace(/\.[^.]+$/, '');
    triggerPngDownload(blob, `${stem}-positiv.png`);
    saveGuard.markSavedOrExported();
    status.textContent = `PNG (${width} × ${height}${fullRes ? ', full' : ''})`;
    exportButton.textContent = t('neg.downloadStarted');
  } catch (err) {
    status.textContent = String(err);
    exportButton.textContent = t('neg.exportFailed');
  } finally {
    window.setTimeout(() => {
      exportButton.textContent = t('neg.exportPng');
      exportButton.disabled = !source;
      exportPairButton.disabled = !source;
    }, 1500);
  }
});

exportPairButton.addEventListener('click', async () => {
  if (!source || exportPairButton.disabled) return;
  exportButton.disabled = true;
  exportPairButton.disabled = true;
  exportPairButton.textContent = raw?.fileId != null ? t('neg.exportingFull') : t('neg.preparingPng');
  status.textContent = raw?.fileId != null ? t('neg.exportingFull') : t('neg.preparingPng');
  try {
    const { blob, negativeBlob, width, height, fullRes } = await renderFullResPngBlob(true);
    const stem = (raw?.fileName ?? input.files?.[0]?.name ?? 'negativ').replace(/\.[^.]+$/, '');
    if (negativeBlob) {
      triggerPngDownload(negativeBlob, `${stem}-negativ.png`);
      await new Promise<void>((resolve) => window.setTimeout(resolve, 250));
    }
    triggerPngDownload(blob, `${stem}-positiv.png`);
    saveGuard.markSavedOrExported();
    status.textContent = `${stem}-negativ.png + -positiv.png (${width} × ${height}${fullRes ? ', full' : ''})`;
    exportPairButton.textContent = t('neg.downloadStarted');
  } catch (err) {
    status.textContent = String(err);
    exportPairButton.textContent = t('neg.exportFailed');
  } finally {
    window.setTimeout(() => {
      exportPairButton.textContent = t('neg.exportPair');
      exportButton.disabled = !source;
      exportPairButton.disabled = !source;
    }, 1500);
  }
});
saveCopy.addEventListener('click', () => {
    if (!source || raw?.fileId == null) {
      status.textContent = t('neg.selectLibFirst');
      return;
    }
    const jobFileId = raw.fileId;
    const jobName = raw.fileName;
    const savedSnap = snapshot();
    copyNegativeSettings(savedSnap);
    quickPasteBtn.disabled = false;
    saveGuard.markSavedOrExported();
    status.textContent = t('neg.saveQ.queued');
    enqueueNegativeSave(jobName, async (onProgress) => {
      const { blob, width, height } = await renderFullResPngBlob(false, onProgress);
      const { path } = await saveRenderedBlobToLibrary(jobFileId, blob, getNegativeLibraryCopyFormat(), onProgress);
      if (dialog.isConnected) {
        status.textContent = t('neg.status.copySaved', { w: width, h: height, path });
      }
    });
  });
  openInEditorBtn.addEventListener('click', async () => {
    if (!source || raw?.fileId == null) {
      status.textContent = t('neg.selectLibFirst');
      return;
    }
    openInEditorBtn.disabled = true;
    status.textContent = t('neg.openingEditor');
    try {
      const { blob } = await renderFullResPngBlob();
      const bytes = new Uint8Array(await blob.arrayBuffer());
      const path = await invoke<string>('save_negative_copy', bytes, {
        headers: { 'x-file-id': String(raw.fileId) },
      });
      const entry = await invoke<Record<string, unknown>>('register_negative_copy', { path });
      saveGuard.markSavedOrExported();
      if (raw) {
        await flushThisDialogSidecar();
      }
      dialog.close();
      window.dispatchEvent(new CustomEvent('kornrom:open-in-editor', { detail: { file: entry } }));
    } catch (err) {
      status.textContent = t('neg.openEditorErr', { err: String(err) });
    } finally {
      openInEditorBtn.disabled = !source || raw?.fileId == null;
    }
  });
  dialog.addEventListener('close', () => {
    saveGuard.dispose();
    if (activeOpenSidecarFlusher === flushThisDialogSidecar) activeOpenSidecarFlusher = null;
    if (loupeRaf) { window.cancelAnimationFrame(loupeRaf); loupeRaf = 0; }
    renderScheduler.cancel();
    dialog.removeEventListener('change', onRangeSettleEvent);
    window.removeEventListener('pointerup', onWindowPointerEnd);
    window.removeEventListener('pointercancel', onWindowPointerEnd);
    renderWorkSurface.release();
    fastSource = null;
    fastRawLinear = null;
    document.body.classList.remove('kr-negative-mode');
    window.dispatchEvent(new CustomEvent('kornrom:negative-closed'));
    dialog.remove();
  }, { once: true });
  document.body.classList.add('kr-negative-mode');
  window.dispatchEvent(new CustomEvent('kornrom:negative-opened'));
  dialog.show();
  dialog.focus({ preventScroll: true });
}
