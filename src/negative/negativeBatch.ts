/** Copy/paste negative settings to selected or all images without overwriting originals.
 * Stored per file ID, and applied when each negative opens.
 */
export interface NegativeSettings {
  filmBase: [number, number, number];
  exposure: number;
  gamma: number;
  autoBalance: number;
  rgbMidtones: [number, number, number];
  quarterTurns: number;
  mirrorX: boolean;
  mirrorY: boolean;
  straighten: number;
  crop: { x: number; y: number; w: number; h: number } | null;
}
const PREFIX = 'kornrom.negative.settings.v1.';
const COPY = 'kornrom.negative.copied.v1';
const finite = (x: unknown, fallback: number, min: number, max: number): number =>
  typeof x === 'number' && Number.isFinite(x) ? Math.min(max, Math.max(min, x)) : fallback;
export function sanitizeNegativeSettings(input: unknown): NegativeSettings {
  const o = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const rgb = (v: unknown, fallback: number, lo: number, hi: number): [number, number, number] => {
    const a = Array.isArray(v) ? v : [];
    return [0, 1, 2].map(i => finite(a[i], fallback, lo, hi)) as [number, number, number];
  };
  const crop = o.crop && typeof o.crop === 'object' ? o.crop as Record<string, unknown> : null;
  return {
    filmBase: rgb(o.filmBase, 255, 1, 255),
    exposure: finite(o.exposure, 0, -5, 5),
    gamma: finite(o.gamma, 1, .1, 5),
    autoBalance: finite(o.autoBalance, 35, 0, 100),
    rgbMidtones: rgb(o.rgbMidtones, 0, -1, 1),
    quarterTurns: Math.round(finite(o.quarterTurns, 0, 0, 3)),
    mirrorX: o.mirrorX === true, mirrorY: o.mirrorY === true,
    straighten: finite(o.straighten, 0, -8, 8),
    crop: crop ? {
      x: finite(crop.x, 0, 0, 1), y: finite(crop.y, 0, 0, 1),
      w: finite(crop.w, 1, .02, 1), h: finite(crop.h, 1, .02, 1),
    } : null,
  };
}
export function getCopiedNegativeSettings(): NegativeSettings | null {
  const raw = localStorage.getItem(COPY);
  if (!raw) return null;
  try { return sanitizeNegativeSettings(JSON.parse(raw) as unknown); } catch { return null; }
}
export function copyNegativeSettings(settings: NegativeSettings): void {
  localStorage.setItem(COPY, JSON.stringify(sanitizeNegativeSettings(settings)));
}
export function pasteNegativeSettings(fileIds: readonly number[]): number {
  const raw = localStorage.getItem(COPY);
  if (!raw) throw new Error('Kopier innstillingene fra et negativ først.');
  const settings = sanitizeNegativeSettings(JSON.parse(raw) as unknown);
  const ids = [...new Set(fileIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (ids.length > 10000) throw new Error('Maks 10 000 bilder per operasjon');
  for (const id of ids) localStorage.setItem(PREFIX + id, JSON.stringify(settings));
  return ids.length;
}
export function getNegativeSettings(fileId: number): NegativeSettings | null {
  const raw = localStorage.getItem(PREFIX + fileId);
  if (!raw) return null;
  try { return sanitizeNegativeSettings(JSON.parse(raw) as unknown); } catch { return null; }
}
