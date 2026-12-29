import type { NegativeColorMode, NegativeConversionMode, NegativeSettings } from './negativeBatch';
import { t } from '../i18n';
import { persistCatalogSetting } from '../util/catalogSettings';

/** Tone/color parameters of a film-type preset (never overwrites measured filmBase, crop or geometry). */
export interface FilmPresetValues {
  colorMode: NegativeColorMode;
  exposure: number;
  gamma: number;
  autoBalance: number;
  rgbMidtones: [number, number, number];
  densityStrength: number;
  densityHighlights: number;
  densityColor: number;
  rawRoiCheck: boolean;
  rawToneCheck: boolean;
  rawToneStrength: number;
  rawChannelBalance: number;
  useMotifBox: boolean;
  excludeTopBox: boolean;
  rollCheck: boolean;
  conversionMode?: NegativeConversionMode;
  filmProfileId?: string;
}

export interface FilmPreset {
  id: string;
  name: string;
  description: string;
  builtin: boolean;
  values: FilmPresetValues;
}

const USER_PRESETS_KEY = 'kornrom.negative.filmPresets.v1';

const BASE_VALUES: FilmPresetValues = {
  colorMode: 'rawlinear',
  exposure: 0,
  gamma: 1,
  autoBalance: 0,
  rgbMidtones: [0, 0, 0],
  densityStrength: 100,
  densityHighlights: 100,
  densityColor: 0,
  rawRoiCheck: true,
  rawToneCheck: true,
  rawToneStrength: 50,
  rawChannelBalance: 35,
  useMotifBox: true,
  excludeTopBox: false,
  rollCheck: false,
};

/** Built-in starting points per film type on a clean RAW-linear base (not lab-calibrated ICC profiles). */
export const BUILTIN_FILM_PRESETS: FilmPreset[] = [
  {
    id: 'builtin:ultramax-400',
    get name() { return t('np.ultramax.name'); },
    get description() { return t('np.ultramax.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      rawToneCheck: false,
      rawChannelBalance: 0,
      rollCheck: true,
    },
  },
  {
    id: 'builtin:classic',
    get name() { return t('np.classic.name'); },
    get description() { return t('np.classic.desc'); },
    builtin: true,
    values: { ...BASE_VALUES },
  },
  {
    id: 'builtin:portra-160',
    get name() { return t('np.portra160.name'); },
    get description() { return t('np.portra160.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.08,
      gamma: 1.02,
      rgbMidtones: [0.02, 0.01, -0.01],
      rawToneStrength: 45,
      rawChannelBalance: 30,
    },
  },
  {
    id: 'builtin:portra-400',
    get name() { return t('np.portra.name'); },
    get description() { return t('np.portra.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.12,
      gamma: 1.04,
      rgbMidtones: [0.03, 0.01, -0.02],
      rawToneStrength: 55,
      rawChannelBalance: 35,
    },
  },
  {
    id: 'builtin:portra-800',
    get name() { return t('np.portra800.name'); },
    get description() { return t('np.portra800.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.15,
      gamma: 1.08,
      rgbMidtones: [0.04, 0.01, -0.02],
      rawToneStrength: 60,
      rawChannelBalance: 40,
    },
  },
  {
    id: 'builtin:gold-200',
    get name() { return t('np.gold.name'); },
    get description() { return t('np.gold.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.08,
      gamma: 1.02,
      rgbMidtones: [0.05, 0.02, -0.04],
      rawToneStrength: 45,
      rawChannelBalance: 25,
    },
  },
  {
    id: 'builtin:ektar-100',
    get name() { return t('np.ektar.name'); },
    get description() { return t('np.ektar.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.0,
      gamma: 1.12,
      rgbMidtones: [0.03, 0, -0.01],
      rawToneStrength: 65,
      rawChannelBalance: 45,
    },
  },
  {
    id: 'builtin:cinestill-400d',
    get name() { return t('np.cinestill400d.name'); },
    get description() { return t('np.cinestill400d.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.05,
      gamma: 1.04,
      rgbMidtones: [0.03, 0.0, 0.02],
      rawToneStrength: 50,
      rawChannelBalance: 40,
    },
  },
  {
    id: 'builtin:cinestill-800t',
    get name() { return t('np.cinestill.name'); },
    get description() { return t('np.cinestill.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.1,
      gamma: 1.05,
      rgbMidtones: [-0.03, 0, 0.05],
      rawToneStrength: 50,
      rawChannelBalance: 45,
    },
  },
  {
    id: 'builtin:fuji-superia',
    get name() { return t('np.superia.name'); },
    get description() { return t('np.superia.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.05,
      gamma: 1.05,
      rgbMidtones: [0.01, -0.02, 0.02],
      rawToneStrength: 50,
      rawChannelBalance: 45,
    },
  },
  {
    id: 'builtin:fuji-pro400h',
    get name() { return t('np.pro400h.name'); },
    get description() { return t('np.pro400h.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      exposure: 0.1,
      gamma: 1.0,
      rgbMidtones: [-0.01, 0.01, 0.02],
      rawToneStrength: 45,
      rawChannelBalance: 35,
    },
  },
  {
    id: 'builtin:ilford-hp5',
    get name() { return t('np.hp5.name'); },
    get description() { return t('np.hp5.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'bw',
      exposure: 0.1,
      gamma: 1.1,
      rawRoiCheck: false,
      rawToneCheck: false,
      useMotifBox: false,
    },
  },
  {
    id: 'builtin:kodak-trix',
    get name() { return t('np.trix.name'); },
    get description() { return t('np.trix.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'bw',
      exposure: 0.05,
      gamma: 1.24,
      rawRoiCheck: false,
      rawToneCheck: false,
      useMotifBox: false,
    },
  },
  {
    id: 'builtin:e6-slide',
    get name() { return t('np.slide.name'); },
    get description() { return t('np.slide.desc'); },
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'slide',
      rawRoiCheck: false,
      rawToneCheck: false,
      useMotifBox: false,
    },
  },
];

function clampNum(v: unknown, fallback: number, min: number, max: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;
}

export function sanitizePresetValues(input: Partial<NegativeSettings & FilmPresetValues>): FilmPresetValues {
  const mode = input.colorMode;
  const colorMode: NegativeColorMode =
    mode === 'classic' || mode === 'natural' || mode === 'density' || mode === 'rawlinear' || mode === 'bw' || mode === 'slide'
      ? mode
      : 'classic';
  const rawRgb = Array.isArray(input.rgbMidtones) ? input.rgbMidtones : [0, 0, 0];
  return {
    colorMode,
    exposure: clampNum(input.exposure, 0, -3, 3),
    gamma: clampNum(input.gamma, 1, 0.4, 2.5),
    autoBalance: clampNum(input.autoBalance, 35, 0, 100),
    rgbMidtones: [
      clampNum(rawRgb[0], 0, -1, 1),
      clampNum(rawRgb[1], 0, -1, 1),
      clampNum(rawRgb[2], 0, -1, 1),
    ],
    densityStrength: clampNum(input.densityStrength, 100, 0, 100),
    densityHighlights: clampNum(input.densityHighlights, 100, 0, 100),
    densityColor: clampNum(input.densityColor, 0, 0, 100),
    rawRoiCheck: input.rawRoiCheck === true,
    rawToneCheck: input.rawToneCheck === true,
    rawToneStrength: clampNum(input.rawToneStrength, 50, 0, 100),
    rawChannelBalance: clampNum(input.rawChannelBalance, 0, 0, 100),
    useMotifBox: input.useMotifBox === true,
    excludeTopBox: input.excludeTopBox === true,
    rollCheck: input.rollCheck === true,
    ...(input.conversionMode === 'auto' || input.conversionMode === 'profile' || input.conversionMode === 'calibrated' || input.conversionMode === 'custom' || input.conversionMode === 'physics'
      ? { conversionMode: input.conversionMode }
      : {}),
    ...(typeof input.filmProfileId === 'string' && input.filmProfileId.length > 0 && input.filmProfileId.length <= 64
      ? { filmProfileId: input.filmProfileId }
      : {}),
  };
}

export function extractPresetValues(settings: NegativeSettings): FilmPresetValues {
  return sanitizePresetValues(settings);
}

export function loadUserFilmPresets(): FilmPreset[] {
  try {
    const raw = localStorage.getItem(USER_PRESETS_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const list: FilmPreset[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const id = typeof rec.id === 'string' && rec.id.startsWith('user:') ? rec.id : '';
      const name = typeof rec.name === 'string' ? rec.name.trim().slice(0, 60) : '';
      if (!id || !name) continue;
      const values = sanitizePresetValues((rec.values ?? {}) as Partial<FilmPresetValues>);
      list.push({
        id,
        name,
        get description() { return t('np.userDesc'); },
        builtin: false,
        values,
      });
    }
    return list;
  } catch {
    return [];
  }
}

function saveUserFilmPresets(list: FilmPreset[]): void {
  const json = JSON.stringify(list);
  try {
    localStorage.setItem(USER_PRESETS_KEY, json);
  } catch {
    /* ignore storage quota failures */
  }
  persistCatalogSetting('negative_user_presets', json);
}

export function saveUserFilmPreset(name: string, values: FilmPresetValues): FilmPreset {
  const cleanName = name.trim().slice(0, 60);
  if (!cleanName) throw new Error(t('np.nameRequired'));
  const list = loadUserFilmPresets();
  const existing = list.find(p => p.name.toLowerCase() === cleanName.toLowerCase());
  const cleanValues = sanitizePresetValues(values);
  if (existing) {
    existing.name = cleanName;
    existing.values = cleanValues;
    saveUserFilmPresets(list);
    return existing;
  }
  const created: FilmPreset = {
    id: `user:${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
    name: cleanName,
    get description() { return t('np.userDesc'); },
    builtin: false,
    values: cleanValues,
  };
  list.push(created);
  saveUserFilmPresets(list);
  return created;
}

export function deleteUserFilmPreset(id: string): boolean {
  if (!id.startsWith('user:')) return false;
  const list = loadUserFilmPresets();
  const next = list.filter(p => p.id !== id);
  if (next.length === list.length) return false;
  saveUserFilmPresets(next);
  return true;
}

export function getAllFilmPresets(): FilmPreset[] {
  return [...BUILTIN_FILM_PRESETS, ...loadUserFilmPresets()];
}
