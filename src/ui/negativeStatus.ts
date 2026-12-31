/** Negativstatus v4.6B. Reads existing sidecars, never modifies images. */
import { invoke } from '@tauri-apps/api/core';
import { t } from '../i18n';
import { NEGATIVE_ROLL_EXTENSIONS, RAW_EXTENSIONS } from '../library/query';
import { isPositiveFilename } from '../negative/negativeSafety';
import './negativeStatus.css';

export interface NegativeStatusFile { id: number; fileName: string; }
export type NegativeState = 'untreated' | 'ready' | 'exported' | 'unknown';
const RAW = new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i');
const ROLL_EXT = new RegExp(`\\.(${NEGATIVE_ROLL_EXTENSIONS.join('|')})$`, 'i');
const CACHE_MS = 15000;
const cache = new Map<number, { at: number; value: NegativeState }>();
const POSITIVE_RE = /^(.*)-positiv(?:-\d+)?\.(?:png|tiff?|jpg|jpeg)$/i;

/** Precomputes lowercased stems of exported positive copies in O(N) once per view rebuild. */
export function buildPositiveStemSet(names: readonly string[]): Set<string> {
  const stems = new Set<string>();
  for (const name of names) {
    const match = POSITIVE_RE.exec(name);
    if (match?.[1]) stems.add(match[1].toLocaleLowerCase());
  }
  return stems;
}

function pruneExpiredCache(now: number): void {
  if (cache.size < 500) return;
  for (const [id, entry] of cache) {
    if (now - entry.at >= CACHE_MS) cache.delete(id);
  }
}

export function isNegativeCandidate(name: string): boolean { return RAW.test(name); }
export function isNegativeOrScanCandidate(name: string): boolean {
  return ROLL_EXT.test(name) && !isPositiveFilename(name);
}
export function inferPositive(name: string, namesOrStems: readonly string[] | ReadonlySet<string>): boolean {
  const base = name.replace(/\.[^.]+$/, '').toLocaleLowerCase();
  if (Array.isArray(namesOrStems)) {
    const re = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-positiv(?:-\\d+)?\\.(?:png|tiff?|jpg|jpeg)$`, 'i');
    return namesOrStems.some(n => re.test(n));
  }
  return (namesOrStems as ReadonlySet<string>).has(base);
}
export async function negativeStatus(file: NegativeStatusFile, allNamesOrStems: readonly string[] | ReadonlySet<string>): Promise<NegativeState> {
  if (!isNegativeOrScanCandidate(file.fileName)) return 'unknown';
  const now = Date.now();
  const old = cache.get(file.id);
  if (old && now - old.at < CACHE_MS) return old.value;
  let value: NegativeState = 'unknown';
  try {
    const json = await invoke<string | null>('load_negative_sidecar', { fileId: file.id });
    if (json) {
      const parsed: unknown = JSON.parse(json);
      if (parsed && typeof parsed === 'object' && 'settings' in parsed) {
        value = inferPositive(file.fileName, allNamesOrStems) ? 'exported' : 'ready';
      }
    } else value = 'untreated';
  } catch { value = 'unknown'; }
  pruneExpiredCache(now);
  cache.set(file.id, { at: now, value });
  return value;
}
export function clearNegativeStatusCache(): void { cache.clear(); }
const labelFor = (state: NegativeState): string => {
  switch (state) {
    case 'untreated': return t('negStat.untreated');
    case 'ready': return t('negStat.ready');
    case 'exported': return t('negStat.exported');
    default: return t('negStat.unknown');
  }
};
export async function addNegativeBadge(card: HTMLElement, file: NegativeStatusFile, namesOrStems: readonly string[] | ReadonlySet<string>): Promise<void> {
  if (!isNegativeCandidate(file.fileName)) return;
  const badge = document.createElement('span');
  badge.className = 'kr-neg-status'; badge.textContent = '…';
  badge.setAttribute('aria-label', t('negStat.loading'));
  card.append(badge);
  const state = await negativeStatus(file, namesOrStems);
  if (!badge.isConnected) return;
  badge.dataset.state = state;
  const lbl = labelFor(state);
  badge.textContent = lbl; badge.title = lbl;
  badge.setAttribute('aria-label', t('negStat.aria', { state: lbl }));
}
