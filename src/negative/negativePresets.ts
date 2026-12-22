import type { NegativeColorMode, NegativeSettings } from './negativeBatch';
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
  colorMode: 'classic',
  exposure: 0,
  gamma: 1,
  autoBalance: 35,
  rgbMidtones: [0, 0, 0],
  densityStrength: 100,
  densityHighlights: 100,
  densityColor: 0,
  rawRoiCheck: false,
  rawToneCheck: false,
  rawToneStrength: 50,
  rawChannelBalance: 0,
  useMotifBox: false,
  excludeTopBox: false,
  rollCheck: false,
};

/** Built-in starting points per film type (not lab-calibrated ICC profiles). */
export const BUILTIN_FILM_PRESETS: FilmPreset[] = [
  {
    id: 'builtin:classic',
    name: 'Nøytral (Klassisk)',
    description: 'Standard utgangspunkt uten filmprofil.',
    builtin: true,
    values: { ...BASE_VALUES },
  },
  {
    id: 'builtin:ultramax-400',
    name: 'Kodak UltraMax 400 (rullprofil)',
    description: 'Lært UltraMax-rullkurve for RAW lineær. Marker filmruta og mål filmbase først.',
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'rawlinear',
      autoBalance: 0,
      rawRoiCheck: true,
      useMotifBox: true,
      rollCheck: true,
    },
  },
  {
    id: 'builtin:portra-400',
    name: 'Kodak Portra 400',
    description: 'Myke høylys, dempet kontrast og lett varm hudtone (utgangspunkt).',
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'rawlinear',
      exposure: 0.15,
      gamma: 1.05,
      autoBalance: 25,
      rgbMidtones: [0.03, 0.01, -0.02],
      rawRoiCheck: true,
      rawToneCheck: true,
      rawToneStrength: 55,
      rawChannelBalance: 35,
      useMotifBox: true,
    },
  },
  {
    id: 'builtin:gold-200',
    name: 'Kodak Gold 200',
    description: 'Varm gyllen fargebalanse og god skyggetegning (utgangspunkt).',
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'rawlinear',
      exposure: 0.1,
      gamma: 1.0,
      autoBalance: 20,
      rgbMidtones: [0.05, 0.02, -0.04],
      rawRoiCheck: true,
      rawToneCheck: true,
      rawToneStrength: 45,
      rawChannelBalance: 25,
      useMotifBox: true,
    },
  },
  {
    id: 'builtin:ektar-100',
    name: 'Kodak Ektar 100',
    description: 'Høyere kontrast og mettede farger i tetthetsmodus (utgangspunkt).',
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'density',
      gamma: 1.08,
      autoBalance: 30,
      rgbMidtones: [0.02, 0, 0.01],
      densityStrength: 100,
      densityHighlights: 85,
      densityColor: 15,
      useMotifBox: true,
    },
  },
  {
    id: 'builtin:fuji-superia',
    name: 'Fujifilm C200 / Superia',
    description: 'Tetthetsmodus med dempet grønt/cyan-stikk (utgangspunkt).',
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'density',
      exposure: 0.05,
      gamma: 1.02,
      autoBalance: 30,
      densityStrength: 90,
      densityHighlights: 90,
      densityColor: 35,
      useMotifBox: true,
    },
  },
  {
    id: 'builtin:ilford-hp5',
    name: 'Ilford HP5+ (S/H)',
    description: 'Ren luminans-konvertering for svart-hvitt-negativer – ingen fargestikk og bevart kornstruktur.',
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'bw',
      exposure: 0.1,
      gamma: 1.1,
      autoBalance: 0,
      rawRoiCheck: false,
      rawToneCheck: false,
      useMotifBox: false,
    },
  },
  {
    id: 'builtin:e6-slide',
    name: 'E-6 Dias / Positiv',
    description: 'Ingen invertering eller oransjemaske-fjerning – for Velvia, Provia, Kodachrome og Ektachrome.',
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'slide',
      exposure: 0,
      gamma: 1,
      autoBalance: 0,
      rawRoiCheck: false,
      rawToneCheck: false,
      useMotifBox: false,
    },
  },
  {
    id: 'builtin:cinestill-800t',
    name: 'CineStill 800T',
    description: 'Kjøligere kunstlysbalanse for kvelds- og neonbilder (utgangspunkt).',
    builtin: true,
    values: {
      ...BASE_VALUES,
      colorMode: 'rawlinear',
      exposure: 0.1,
      gamma: 1.05,
      autoBalance: 25,
      rgbMidtones: [-0.03, 0, 0.05],
      rawRoiCheck: true,
      rawToneCheck: true,
      rawToneStrength: 50,
      rawChannelBalance: 45,
      useMotifBox: true,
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
        description: 'Egen lagret forhåndsinnstilling.',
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
  if (!cleanName) throw new Error('Skriv et navn på forhåndsinnstillingen.');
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
    description: 'Egen lagret forhåndsinnstilling.',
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
