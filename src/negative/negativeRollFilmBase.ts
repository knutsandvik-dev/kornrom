// KR-ROLL-BASE-V2: Roll- and baseClass-scoped film base helpers (preserves legacy global v1 API).
import { invoke } from '@tauri-apps/api/core';
import { t } from '../i18n';
import { getNegativeSettings, sanitizeNegativeSettings } from './negativeBatch';
import type { FilmBaseClass } from './baseClassifier';

const KEY = 'kornrom.negative.rollFilmBase.v1';
const SCOPED_PREFIX = 'kornrom.negative.rollFilmBase.v2.';
export type FilmBase = [number, number, number];

export interface ScopedRollFilmBase {
  rgb: FilmBase;
  linearRgb?: [number, number, number];
  baseClass: FilmBaseClass;
  rollKey: string;
  savedAt: number;
}

const VALID_BASE_CLASSES = new Set<FilmBaseClass>([
  'orange-mask',
  'clear',
  'tinted-non-orange',
  'bw-neutral',
  'slide-positive',
  'unknown',
]);

/** Prevents stamping an orange C-41 mask onto a B&W, clear-base, or slide roll. */
export function areBaseClassesCompatible(a: FilmBaseClass, b: FilmBaseClass): boolean {
  if (a === b) return true;
  if (a === 'unknown' || b === 'unknown') return true;
  if ((a === 'clear' && b === 'bw-neutral') || (a === 'bw-neutral' && b === 'clear')) return true;
  return false;
}

const normalizeRollKey = (rollKey: string): string => rollKey.trim().toLowerCase().slice(0, 120);

export function getScopedRollFilmBase(
  rollKey: string,
  expectedBaseClass?: FilmBaseClass,
): ScopedRollFilmBase | null {
  const rk = normalizeRollKey(rollKey);
  if (!rk) return null;
  try {
    const raw = JSON.parse(localStorage.getItem(SCOPED_PREFIX + rk) || 'null') as Partial<ScopedRollFilmBase> | null;
    if (!raw || typeof raw !== 'object') return null;
    if (!Array.isArray(raw.rgb) || raw.rgb.length !== 3 || !raw.rgb.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 1 && v <= 255)) {
      return null;
    }
    const baseClass: FilmBaseClass = typeof raw.baseClass === 'string' && VALID_BASE_CLASSES.has(raw.baseClass as FilmBaseClass)
      ? (raw.baseClass as FilmBaseClass)
      : 'unknown';
    if (expectedBaseClass && !areBaseClassesCompatible(baseClass, expectedBaseClass)) return null;
    const linearRgb = Array.isArray(raw.linearRgb) && raw.linearRgb.length === 3 && raw.linearRgb.every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)
      ? (raw.linearRgb as [number, number, number])
      : undefined;
    return {
      rgb: raw.rgb as FilmBase,
      ...(linearRgb ? { linearRgb } : {}),
      baseClass,
      rollKey: rk,
      savedAt: typeof raw.savedAt === 'number' && Number.isFinite(raw.savedAt) ? raw.savedAt : 0,
    };
  } catch {
    return null;
  }
}

export function copyScopedRollFilmBase(entry: Omit<ScopedRollFilmBase, 'savedAt'>): void {
  const rk = normalizeRollKey(entry.rollKey);
  if (!rk) throw new Error(t('nbatch.invalidBase'));
  if (!entry.rgb.every((v) => Number.isFinite(v) && v >= 1 && v <= 255)) {
    throw new Error(t('nbatch.invalidBase'));
  }
  const linearRgb = entry.linearRgb && entry.linearRgb.length === 3 && entry.linearRgb.every((v) => Number.isFinite(v) && v > 0)
    ? ([...entry.linearRgb] as [number, number, number])
    : undefined;
  const payload: ScopedRollFilmBase = {
    rgb: [...entry.rgb] as FilmBase,
    ...(linearRgb ? { linearRgb } : {}),
    baseClass: VALID_BASE_CLASSES.has(entry.baseClass) ? entry.baseClass : 'unknown',
    rollKey: rk,
    savedAt: Date.now(),
  };
  localStorage.setItem(SCOPED_PREFIX + rk, JSON.stringify(payload));
}

export function clearScopedRollFilmBase(rollKey: string): void {
  const rk = normalizeRollKey(rollKey);
  if (rk) localStorage.removeItem(SCOPED_PREFIX + rk);
}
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
