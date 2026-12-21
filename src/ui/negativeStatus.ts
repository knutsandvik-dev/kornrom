/** Negativstatus v4.6B. Reads existing sidecars, never modifies images. */
import { invoke } from '@tauri-apps/api/core';
import { RAW_EXTENSIONS } from '../library/query';
import './negativeStatus.css';

export interface NegativeStatusFile { id: number; fileName: string; }
export type NegativeState = 'untreated' | 'ready' | 'exported' | 'unknown';
const RAW = new RegExp(`\\.(${RAW_EXTENSIONS.join('|')})$`, 'i');
const CACHE_MS = 15000;
const cache = new Map<number, { at: number; value: NegativeState }>();
export function isNegativeCandidate(name: string): boolean { return RAW.test(name); }
export function inferPositive(name: string, names: readonly string[]): boolean {
  const base = name.replace(/\.[^.]+$/, '').toLocaleLowerCase();
  return names.some(n => new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-positiv(?:-\\d+)?\\.(?:png|tiff?|jpg|jpeg)$`, 'i').test(n));
}
export async function negativeStatus(file: NegativeStatusFile, allNames: readonly string[]): Promise<NegativeState> {
  if (!isNegativeCandidate(file.fileName)) return 'unknown';
  const old = cache.get(file.id);
  if (old && Date.now() - old.at < CACHE_MS) return old.value;
  let value: NegativeState = 'unknown';
  try {
    const json = await invoke<string | null>('load_negative_sidecar', { fileId: file.id });
    if (json) {
      const parsed: unknown = JSON.parse(json);
      if (parsed && typeof parsed === 'object' && 'settings' in parsed) {
        value = inferPositive(file.fileName, allNames) ? 'exported' : 'ready';
      }
    } else value = 'untreated';
  } catch { value = 'unknown'; }
  cache.set(file.id, { at: Date.now(), value });
  return value;
}
export function clearNegativeStatusCache(): void { cache.clear(); }
const LABEL: Record<NegativeState, string> = {
  untreated: 'Ubehandlet', ready: 'Klar', exported: 'Eksportert', unknown: 'Status ukjent',
};
export async function addNegativeBadge(card: HTMLElement, file: NegativeStatusFile, names: readonly string[]): Promise<void> {
  if (!isNegativeCandidate(file.fileName)) return;
  const badge = document.createElement('span');
  badge.className = 'kr-neg-status'; badge.textContent = '…';
  badge.setAttribute('aria-label', 'Negativstatus lastes');
  card.append(badge);
  const state = await negativeStatus(file, names);
  if (!badge.isConnected) return;
  badge.dataset.state = state;
  badge.textContent = LABEL[state]; badge.title = LABEL[state];
  badge.setAttribute('aria-label', `Negativ: ${LABEL[state]}`);
}
