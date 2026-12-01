/** v4.5A-3: Save copied negative settings to per-image sidecars, one at a time. */
import { invoke } from '@tauri-apps/api/core';
import { getCopiedNegativeSettings, pasteNegativeSettings } from './negativeBatch';

export interface SidecarBatchResult { saved: number; failed: number; errors: string[] }
export async function saveCopiedNegativeSidecars(
  fileIds: readonly number[],
  onProgress?: (done: number, total: number) => void,
): Promise<SidecarBatchResult> {
  const settings = getCopiedNegativeSettings();
  if (!settings) throw new Error('Kopier negativinnstillinger fra et bilde først.');
  const ids = [...new Set(fileIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (!ids.length) throw new Error('Ingen RAW-bilder valgt.');
  if (ids.length > 1000) throw new Error('Maks 1000 bilder per operasjon.');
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
      errors.push(`Bilde-ID ${fileId}: ${String(err)}`);
    }
    onProgress?.(index + 1, ids.length);
  }
  return { saved, failed: errors.length, errors };
}
