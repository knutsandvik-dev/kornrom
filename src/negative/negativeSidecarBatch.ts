/** v4.5A-3: Save copied negative settings to per-image sidecars, one at a time. */
import { invoke } from '@tauri-apps/api/core';
import { t } from '../i18n';
import { getCopiedNegativeSettings, getNegativeSettings, pasteNegativeSettings, sanitizeNegativeSettings, type NegativeSettings } from './negativeBatch';
import type { FilmPresetValues } from './negativePresets';

export interface SidecarBatchResult { saved: number; failed: number; errors: string[] }

export interface RollApplyExtras {
  filmBase?: [number, number, number];
  geometry?: { quarterTurns: number; mirrorX: boolean; mirrorY: boolean; straighten: number };
  crop?: { x: number; y: number; w: number; h: number } | null;
}

function baseDefaultSettings(): NegativeSettings {
  return sanitizeNegativeSettings({});
}

/**
 * Merges look parameters (tone, color, mode, balance) onto existing per-image settings.
 * Optionally copies filmBase, geometry and/or crop when explicitly requested.
 */
export function mergeLookOntoNegative(
  existing: NegativeSettings | null,
  look: FilmPresetValues,
  extras?: RollApplyExtras,
): NegativeSettings {
  const base = existing ? sanitizeNegativeSettings(existing) : baseDefaultSettings();
  return sanitizeNegativeSettings({
    ...base,
    colorMode: look.colorMode,
    exposure: look.exposure,
    gamma: look.gamma,
    autoBalance: look.autoBalance,
    rgbMidtones: [...look.rgbMidtones] as [number, number, number],
    densityStrength: look.densityStrength,
    densityHighlights: look.densityHighlights,
    densityColor: look.densityColor,
    rawRoiCheck: look.rawRoiCheck,
    rawToneCheck: look.rawToneCheck,
    rawToneStrength: look.rawToneStrength,
    rawChannelBalance: look.rawChannelBalance,
    useMotifBox: look.useMotifBox,
    excludeTopBox: look.excludeTopBox,
    rollCheck: look.rollCheck,
    ...(look.conversionMode !== undefined ? { conversionMode: look.conversionMode } : {}),
    ...(look.filmProfileId !== undefined ? { filmProfileId: look.filmProfileId } : {}),
    ...(extras?.filmBase ? { filmBase: [...extras.filmBase] as [number, number, number] } : {}),
    ...(extras?.geometry ? {
      quarterTurns: extras.geometry.quarterTurns,
      mirrorX: extras.geometry.mirrorX,
      mirrorY: extras.geometry.mirrorY,
      straighten: extras.geometry.straighten,
    } : {}),
    ...(extras && 'crop' in extras ? { crop: extras.crop ? { ...extras.crop } : null } : {}),
  });
}

export async function applyLookToRollSidecars(
  fileIds: readonly number[],
  look: FilmPresetValues,
  onProgress?: (done: number, total: number) => void,
  extras?: RollApplyExtras,
): Promise<SidecarBatchResult> {
  const ids = [...new Set(fileIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) throw new Error(t('nbatch.noOthersRoll'));
  if (ids.length > 1000) throw new Error(t('nbatch.max1k'));
  let saved = 0;
  const errors: string[] = [];
  for (const [index, fileId] of ids.entries()) {
    try {
      const rawSidecar = await invoke<string | null>('load_negative_sidecar', { fileId });
      const existing = rawSidecar
        ? sanitizeNegativeSettings((JSON.parse(rawSidecar) as { settings: unknown }).settings)
        : getNegativeSettings(fileId);
      const merged = mergeLookOntoNegative(existing, look, extras);
      const json = JSON.stringify({ version: 1, settings: merged });
      await invoke<void>('save_negative_sidecar', { fileId, json });
      try {
        localStorage.setItem(`kornrom.negative.settings.v1.${fileId}`, JSON.stringify(merged));
      } catch { /* best effort local mirror */ }
      saved++;
    } catch (err) {
      errors.push(t('nbatch.itemErr', { id: fileId, err: String(err) }));
    }
    onProgress?.(index + 1, ids.length);
  }
  return { saved, failed: errors.length, errors };
}

export async function saveCopiedNegativeSidecars(
  fileIds: readonly number[],
  onProgress?: (done: number, total: number) => void,
): Promise<SidecarBatchResult> {
  const settings = getCopiedNegativeSettings();
  if (!settings) throw new Error(t('nbatch.copyFromImgFirst'));
  const ids = [...new Set(fileIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) throw new Error(t('nbatch.noRawSelected'));
  if (ids.length > 1000) throw new Error(t('nbatch.max1k'));
  const json = JSON.stringify({ version: 1, settings });
  let saved = 0;
  const errors: string[] = [];
  for (const [index, fileId] of ids.entries()) {
    try {
      await invoke<void>('save_negative_sidecar', { fileId, json });
      // Local storage stays in sync only after a successful sidecar write.
      pasteNegativeSettings([fileId]);
      saved++;
    } catch (err) {
      errors.push(t('nbatch.itemErr', { id: fileId, err: String(err) }));
    }
    onProgress?.(index + 1, ids.length);
  }
  return { saved, failed: errors.length, errors };
}
