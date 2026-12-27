/** Copy/paste negative settings to selected or all images without overwriting originals.
 * Stored per file ID, and applied when each negative opens.
 */
export type NegativeColorMode = 'classic' | 'natural' | 'density' | 'rawlinear' | 'bw' | 'slide';
export type NegativeConversionMode = 'auto' | 'profile' | 'calibrated' | 'custom' | 'physics';
import { sanitizeHealSpots, type HealSpot } from './negativeHeal';
import type { NeutralPointPair } from './negativePhysics';
import { t } from '../i18n';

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
  colorMode?: NegativeColorMode;
  densityStrength?: number;
  densityHighlights?: number;
  densityColor?: number;
  rawRoiCheck?: boolean;
  rawToneCheck?: boolean;
  rawToneStrength?: number;
  rawChannelBalance?: number;
  useMotifBox?: boolean;
  excludeTopBox?: boolean;
  rollCheck?: boolean;
  conversionMode?: NegativeConversionMode;
  filmProfileId?: string;
  neutralPair?: NeutralPointPair;
  healSpots?: HealSpot[];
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
  const colorMode = o.colorMode === 'classic' || o.colorMode === 'natural' || o.colorMode === 'density' || o.colorMode === 'rawlinear' || o.colorMode === 'bw' || o.colorMode === 'slide'
    ? o.colorMode
    : undefined;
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
    ...(colorMode !== undefined ? { colorMode } : {}),
    ...(typeof o.densityStrength === 'number' ? { densityStrength: finite(o.densityStrength, 100, 0, 100) } : {}),
    ...(typeof o.densityHighlights === 'number' ? { densityHighlights: finite(o.densityHighlights, 100, 0, 100) } : {}),
    ...(typeof o.densityColor === 'number' ? { densityColor: finite(o.densityColor, 0, 0, 100) } : {}),
    ...(typeof o.rawRoiCheck === 'boolean' ? { rawRoiCheck: o.rawRoiCheck } : {}),
    ...(typeof o.rawToneCheck === 'boolean' ? { rawToneCheck: o.rawToneCheck } : {}),
    ...(typeof o.rawToneStrength === 'number' ? { rawToneStrength: finite(o.rawToneStrength, 50, 0, 100) } : {}),
    ...(typeof o.rawChannelBalance === 'number' ? { rawChannelBalance: finite(o.rawChannelBalance, 0, 0, 100) } : {}),
    ...(typeof o.useMotifBox === 'boolean' ? { useMotifBox: o.useMotifBox } : {}),
    ...(typeof o.excludeTopBox === 'boolean' ? { excludeTopBox: o.excludeTopBox } : {}),
    ...(typeof o.rollCheck === 'boolean' ? { rollCheck: o.rollCheck } : {}),
    ...(o.conversionMode === 'auto' || o.conversionMode === 'profile' || o.conversionMode === 'calibrated' || o.conversionMode === 'custom' || o.conversionMode === 'physics'
      ? { conversionMode: o.conversionMode }
      : {}),
    ...(typeof o.filmProfileId === 'string' && o.filmProfileId.length > 0 && o.filmProfileId.length <= 64
      ? { filmProfileId: o.filmProfileId }
      : {}),
    ...(o.neutralPair && typeof o.neutralPair === 'object'
      && Array.isArray((o.neutralPair as Record<string, unknown>).darkLinear)
      && Array.isArray((o.neutralPair as Record<string, unknown>).lightLinear)
      ? {
          neutralPair: {
            darkLinear: rgb((o.neutralPair as Record<string, unknown>).darkLinear, 0.05, 0, 100),
            lightLinear: rgb((o.neutralPair as Record<string, unknown>).lightLinear, 0.5, 0, 100),
          },
        }
      : {}),
    ...(Array.isArray(o.healSpots) && o.healSpots.length > 0 ? { healSpots: sanitizeHealSpots(o.healSpots) } : {}),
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
  if (!raw) throw new Error(t('nbatch.copyFirst'));
  const settings = sanitizeNegativeSettings(JSON.parse(raw) as unknown);
  const ids = [...new Set(fileIds.filter(id => Number.isSafeInteger(id) && id > 0))];
  if (ids.length > 10000) throw new Error(t('nbatch.max10k'));
  for (const id of ids) localStorage.setItem(PREFIX + id, JSON.stringify(settings));
  return ids.length;
}
export function getNegativeSettings(fileId: number): NegativeSettings | null {
  const raw = localStorage.getItem(PREFIX + fileId);
  if (!raw) return null;
  try { return sanitizeNegativeSettings(JSON.parse(raw) as unknown); } catch { return null; }
}
