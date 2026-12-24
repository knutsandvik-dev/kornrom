// KR-ROLL-BASE-V1: Copy only film base, preserve each image's other settings.
import { invoke } from '@tauri-apps/api/core';
import { t } from '../i18n';
import { getNegativeSettings, sanitizeNegativeSettings } from './negativeBatch';
const KEY = 'kornrom.negative.rollFilmBase.v1';
export type FilmBase = [number, number, number];
export function getRollFilmBase(): FilmBase | null {
  try {
    const a: unknown = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!Array.isArray(a) || a.length !== 3 || !a.every(v => typeof v === 'number' && Number.isFinite(v) && v >= 8 && v <= 255)) return null;
    return a as FilmBase;
  } catch { return null; }
}
export function copyRollFilmBase(base: FilmBase): void {
  if (!base.every(v => Number.isFinite(v) && v >= 8 && v <= 255)) throw new Error(t('nbatch.invalidBase'));
  localStorage.setItem(KEY, JSON.stringify(base));
}
export async function pasteRollFilmBase(ids: readonly number[], onProgress?: (n: number, total: number) => void): Promise<{saved:number; failed:number; errors:string[]}> {
  const base = getRollFilmBase();
  if (!base) throw new Error(t('nbatch.measureBaseFirst'));
  const unique = [...new Set(ids.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!unique.length || unique.length > 100) throw new Error(t('nbatch.pick1to100'));
  let saved = 0; const errors: string[] = [];
  for (const [index, fileId] of unique.entries()) {
    try {
      const json = await invoke<string | null>('load_negative_sidecar', {fileId});
      let existing = getNegativeSettings(fileId);
      if (json) {
        const parsed: unknown = JSON.parse(json);
        if (!parsed || typeof parsed !== 'object' || !('settings' in parsed)) throw new Error(t('nbatch.unknownSidecar'));
        existing = sanitizeNegativeSettings((parsed as {settings:unknown}).settings);
      }
      const merged = sanitizeNegativeSettings({ ...(existing ?? {}), filmBase: [...base] });
      await invoke<void>('save_negative_sidecar', {fileId, json: JSON.stringify({version:1, settings:merged})});
      localStorage.setItem('kornrom.negative.settings.v1.' + fileId, JSON.stringify(merged));
      saved++;
    } catch (e) { errors.push(t('nbatch.imgErrShort', { id: fileId, err: String(e) })); }
    onProgress?.(index + 1, unique.length);
  }
  return {saved, failed: errors.length, errors};
}
