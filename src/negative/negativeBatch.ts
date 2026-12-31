/** Copy/paste negative settings to selected or all images without overwriting originals.
 * Stored per file ID, and applied when each negative opens.
 */
export type NegativeColorMode = 'classic' | 'natural' | 'density' | 'rawlinear' | 'bw' | 'slide';
export type NegativeConversionMode = 'auto' | 'profile' | 'calibrated' | 'custom' | 'physics';
import { sanitizeHealSpots, type HealSpot } from './negativeHeal';
import type { FlatFieldGrid, LockedDensityAnchors, Matrix3x3, NeutralPointPair } from './negativePhysics';
import type { FilmProfileData } from './filmProfileEngine';
import { unmapCropToSourceRegion } from './negativeSafety';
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
  baseSource?: 'sampled' | 'auto' | 'none';
  baseClass?: 'orange-mask' | 'clear' | 'tinted-non-orange' | 'bw-neutral' | 'slide-positive' | 'unknown';
  lockedAnchors?: LockedDensityAnchors;
  shadesOfGrayStrength?: number;
  zoneStrength?: number;
  zoneGrid?: '5x4' | '8x6';
  unmixStrength?: number;
  filmBaseLinear?: [number, number, number];
  region?: [number, number, number, number];
  decodeSpace?: 'srgb-cam' | 'raw-neutral';
  outputColor?: 'srgb' | 'rec2020';
  engineVersion?: number;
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
    straighten: finite(o.straighten, 0, -45, 45),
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
    ...(o.baseSource === 'sampled' || o.baseSource === 'auto' || o.baseSource === 'none'
      ? { baseSource: o.baseSource }
      : {}),
    ...(o.baseClass === 'orange-mask' || o.baseClass === 'clear' || o.baseClass === 'tinted-non-orange' || o.baseClass === 'bw-neutral' || o.baseClass === 'slide-positive' || o.baseClass === 'unknown'
      ? { baseClass: o.baseClass }
      : {}),
    ...(o.lockedAnchors && typeof o.lockedAnchors === 'object'
      && Array.isArray((o.lockedAnchors as Record<string, unknown>).loC)
      && Array.isArray((o.lockedAnchors as Record<string, unknown>).hiC)
      ? {
          lockedAnchors: {
            loC: rgb((o.lockedAnchors as Record<string, unknown>).loC, 0, -1, 6),
            hiC: rgb((o.lockedAnchors as Record<string, unknown>).hiC, 1, -1, 6),
          },
        }
      : {}),
    ...(typeof o.shadesOfGrayStrength === 'number' ? { shadesOfGrayStrength: finite(o.shadesOfGrayStrength, 0, 0, 100) } : {}),
    ...(typeof o.zoneStrength === 'number' ? { zoneStrength: finite(o.zoneStrength, 0, 0, 100) } : {}),
    ...(o.zoneGrid === '5x4' || o.zoneGrid === '8x6' ? { zoneGrid: o.zoneGrid } : {}),
    ...(typeof o.unmixStrength === 'number' ? { unmixStrength: finite(o.unmixStrength, 0.38, 0, 1) } : {}),
    ...(Array.isArray(o.filmBaseLinear) && o.filmBaseLinear.length === 3
      ? { filmBaseLinear: rgb(o.filmBaseLinear, 1, 0, 100) }
      : {}),
    ...(Array.isArray(o.region) && o.region.length === 4
      ? {
          region: [
            finite(o.region[0], 0, 0, 1),
            finite(o.region[1], 0, 0, 1),
            finite(o.region[2], 1, 0.02, 1),
            finite(o.region[3], 1, 0.02, 1),
          ] as [number, number, number, number],
        }
      : {}),
    ...(o.decodeSpace === 'srgb-cam' || o.decodeSpace === 'raw-neutral' ? { decodeSpace: o.decodeSpace } : {}),
    ...(o.outputColor === 'srgb' || o.outputColor === 'rec2020' ? { outputColor: o.outputColor } : {}),
    ...(typeof o.engineVersion === 'number' && Number.isFinite(o.engineVersion) ? { engineVersion: Math.round(finite(o.engineVersion, 2, 1, 99)) } : {}),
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

export interface NegativeBatchOptions {
  fileId: number;
  settings: NegativeSettings;
  stockUnmixMatrix?: Matrix3x3 | null;
  invDLogE?: FilmProfileData['invDLogE'] | null;
  flatField?: FlatFieldGrid | null;
  colorCheckerMatrix?: Matrix3x3 | null;
  outputColor?: 'srgb' | 'rec2020';
}

export interface NegativeBatchItemPayload {
  fileId: number;
  filmBase: number[];
  rgbMidtones: [number, number, number];
  exposure: number;
  gamma: number;
  autoBalance: number;
  quarterTurns: number;
  mirrorX: boolean;
  mirrorY: boolean;
  straighten: number;
  crop: { x: number; y: number; w: number; h: number } | null;
  decodeSpace?: 'srgb-cam' | 'raw-neutral';
  outputColor?: 'srgb' | 'rec2020';
  engineVersion?: number;
  engine?: 'physics';
  filmBaseLinear?: [number, number, number];
  unmixStrength?: number;
  stockUnmixMatrix?: Matrix3x3 | null;
  channelBalance?: number;
  flatField?: FlatFieldGrid | null;
  neutralPair?: NeutralPointPair | null;
  invDLogE?: FilmProfileData['invDLogE'] | null;
  lockedAnchors?: LockedDensityAnchors | null;
  shadesOfGrayStrength?: number;
  zoneStrength?: number;
  zoneGrid?: '5x4' | '8x6';
  baseSource?: 'sampled' | 'auto' | 'none';
  region?: [number, number, number, number] | null;
  colorCheckerMatrix?: Matrix3x3 | null;
}

const srgbByteToLinear = (v: number): number => {
  const c = Math.max(0, Math.min(1, v / 255));
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

/** Builds a serialized batch TIFF export item for `export_negative_batch_tiff` IPC. */
export function buildNegativeBatchItem(opts: NegativeBatchOptions): NegativeBatchItemPayload {
  const s = opts.settings;
  const isPhysics = s.conversionMode === 'physics';
  const filmBaseLinear = s.filmBaseLinear ?? (s.filmBase.map(srgbByteToLinear) as [number, number, number]);
  const mappedRegion = s.crop
    ? unmapCropToSourceRegion(s.crop, {
        quarterTurns: s.quarterTurns ?? 0,
        mirrorX: Boolean(s.mirrorX),
        mirrorY: Boolean(s.mirrorY),
        straighten: s.straighten ?? 0,
      })
    : null;
  const requestedOutputColor = opts.outputColor ?? s.outputColor;
  const allowRec2020 = s.colorMode === undefined || s.colorMode === 'rawlinear';
  const outputColor = allowRec2020 && requestedOutputColor === 'rec2020' ? 'rec2020' : undefined;
  return {
    fileId: opts.fileId,
    filmBase: s.filmBase.map((v) => Math.round(v)),
    rgbMidtones: s.rgbMidtones,
    exposure: s.exposure,
    gamma: s.gamma,
    autoBalance: s.autoBalance,
    quarterTurns: s.quarterTurns,
    mirrorX: s.mirrorX,
    mirrorY: s.mirrorY,
    straighten: s.straighten,
    crop: s.crop,
    ...(s.decodeSpace ? { decodeSpace: s.decodeSpace } : {}),
    ...(outputColor ? { outputColor } : {}),
    ...(s.engineVersion !== undefined ? { engineVersion: s.engineVersion } : {}),
    ...(isPhysics ? {
      engine: 'physics',
      filmBaseLinear,
      unmixStrength: s.unmixStrength ?? 0.38,
      stockUnmixMatrix: opts.stockUnmixMatrix ?? null,
      channelBalance: typeof s.rawChannelBalance === 'number' ? Math.max(0, Math.min(1, s.rawChannelBalance / 100)) : 0.55,
      flatField: opts.flatField ?? null,
      neutralPair: s.neutralPair ?? null,
      invDLogE: opts.invDLogE ?? null,
      lockedAnchors: s.lockedAnchors ?? null,
      shadesOfGrayStrength: typeof s.shadesOfGrayStrength === 'number' ? Math.max(0, Math.min(1, s.shadesOfGrayStrength / 100)) : 0,
      zoneStrength: typeof s.zoneStrength === 'number' ? Math.max(0, Math.min(1, s.zoneStrength / 100)) : 0,
      zoneGrid: s.zoneGrid ?? '5x4',
      baseSource: s.baseSource ?? (s.filmBase.every((v) => v >= 254) ? 'none' : 'sampled'),
      region: mappedRegion ? [mappedRegion.x, mappedRegion.y, mappedRegion.w, mappedRegion.h] : null,
      colorCheckerMatrix: opts.colorCheckerMatrix ?? null,
    } : {}),
  };
}
