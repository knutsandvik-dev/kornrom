// Redigeringsinnstillinger, glider-definisjoner, «look»-felt for presets og sidecar-format.
import { IDENTITY_CURVE, curvesEqual, normalizeCurve, type CurvePoint } from "./curve";
import { sanitizeGeometry } from "./geometry";
import { cloneMasks, masksEqual, sanitizeMasks, type LocalMask } from "./localMasks";
import { cloneSpotHeals, sanitizeSpotHeals, spotHealsEqual, type SpotHeal } from "./spotHeals";
import { HSL_DEFAULTS, HSL_SLIDERS, type HslSettings } from "./hsl";
import type { SliderDef as BaseSliderDef } from "./sliderDef";
import { t } from "../i18n";

export interface DevelopSettings extends HslSettings {
  /** Hvitbalanse relativt til utgangspunktet (kamera-WB). −100 = kjølig, +100 = varm. */
  temperature: number;
  /** −100 = grønn, +100 = magenta. */
  tint: number;
  /** Eksponering i EV (stopp). */
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  /** Tonekurve (fra presets), i perseptuelt rom. Identitet = ingen endring. */
  curve: CurvePoint[];
  saturation: number;
  vibrance: number;
  /** Splitt-toning: nyanse 0–360°, metning 0–100. */
  splitShadowHue: number;
  splitShadowSat: number;
  splitHighlightHue: number;
  splitHighlightSat: number;
  /** 3D-LUT: "" = ingen, "builtin:<navn>" eller filnavn på importert .cube. */
  lut: string;
  lutStrength: number;
  filmStock: string;
  filmStrength: number;
  filmExposure: number;
  /** Halation: rødoransje glød rundt sterke lyskilder. */
  halationAmount: number;
  halationRadius: number;
  halationThreshold: number;
  /** Vignett: −100 = mørkere hjørner, +100 = lysere. */
  vignetteAmount: number;
  vignetteMidpoint: number;
  /** Korn: mengde 0–100. */
  grainAmount: number;
  /** Kornstørrelse i bildepiksler, 0,5–4. */
  grainSize: number;
  /** Ruhet 0–1 (vekt på fine oktaver). */
  grainRoughness: number;
  /** 0 = monokromt korn, 1 = uavhengig per kanal. */
  grainColor: number;
  /** Beskjæring (trinn 10): utsnitt i rammen etter 90°-rotasjon, normalisert 0–1. */
  cropLeft: number;
  cropTop: number;
  cropWidth: number;
  cropHeight: number;
  /** Finvinkel i grader (−45…45), positiv = med klokka. */
  angle: number;
  /** Kvarte omdreininger med klokka (0–3). */
  rotation: number;
  /** 1 = speilvendt vannrett. */
  flipH: number;
  /** Trinn 19: lokale justeringer (gradert/radielt filter). */
  masks: LocalMask[];
  /** Ikke-destruktive støv-/flekkfjerningspunkter i kildekoordinater (WebGL2). */
  spotHeals: SpotHeal[];
  /** RAW-fremkalling: 0 av, 1 bland, 3 rekonstruer. */
  rawHighlight: number;
  /** RAW-hvitbalanse: 0 kamera, 1 auto. */
  rawWhiteBalance: number;
  lensDistortion: number;
  lensVignette: number;
  lensVignetteMid: number;
  lensCA: number;
  lensDefringe: number;
  /** 1 = auto-skaler bort svarte hjørner ved radial fortegning, 0 = av. */
  lensAutoCrop: number;
  /** Eksakt Lensfun-profil (ptlens / poly3 / pa) hvis valgt eller auto-matchet. */
  lensProfile: LensProfileData | null;
  /** Trinn 21: skarphet (0–150), radius i px (0,5–3), maske (0–100). */
  sharpAmount: number;
  sharpRadius: number;
  sharpMasking: number;
  /** Støyreduksjon: lysstyrke, farge og detaljbevarelse (0–100). */
  noiseLuma: number;
  noiseColor: number;
  noiseDetail: number;
}

export interface LensProfileData {
  id: string;
  focalMm: number;
  a: number;
  b: number;
  c: number;
  tcaVr: number;
  tcaBr: number;
  tcaVb: number;
  tcaBb: number;
  vigK1: number;
  vigK2: number;
  vigK3: number;
}

export type SettingKey = keyof DevelopSettings;
/** Felt som styres av glidere (tall). */
export type NumericKey = { [K in SettingKey]: DevelopSettings[K] extends number ? K : never }[SettingKey];

export const DEFAULT_SETTINGS: Readonly<DevelopSettings> = Object.freeze({
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  whites: 0,
  blacks: 0,
  curve: IDENTITY_CURVE.map((p): CurvePoint => [p[0], p[1]]),
  saturation: 0,
  vibrance: 0,
  splitShadowHue: 220,
  splitShadowSat: 0,
  splitHighlightHue: 45,
  splitHighlightSat: 0,
  lut: "",
  lutStrength: 100,
  filmStock: "",
  filmStrength: 100,
  filmExposure: 0,
  halationAmount: 0,
  halationRadius: 30,
  halationThreshold: 60,
  vignetteAmount: 0,
  vignetteMidpoint: 50,
  grainAmount: 0,
  grainSize: 1.5,
  grainRoughness: 0.5,
  grainColor: 0,
  cropLeft: 0,
  cropTop: 0,
  cropWidth: 1,
  cropHeight: 1,
  angle: 0,
  rotation: 0,
  flipH: 0,
  ...HSL_DEFAULTS,
  masks: [],
  spotHeals: [],
  rawHighlight: 0,
  rawWhiteBalance: 0,
  lensDistortion: 0,
  lensVignette: 0,
  lensVignetteMid: 50,
  lensCA: 0,
  lensDefringe: 0,
  lensAutoCrop: 1,
  lensProfile: null,
  sharpAmount: 0,
  sharpRadius: 1,
  sharpMasking: 0,
  noiseLuma: 0,
  noiseColor: 0,
  noiseDetail: 50,
});

/**
 * Felt en preset setter («looken»). Alt annet – eksponering, hvitbalanse, kontrast,
 * høylys/skygger og vibrance – beholdes fra brukerens innstillinger.
 */
export const LOOK_KEYS = [
  "curve",
  "saturation",
  "splitShadowHue",
  "splitShadowSat",
  "splitHighlightHue",
  "splitHighlightSat",
  "lut",
  "lutStrength",
  "halationAmount",
  "halationRadius",
  "halationThreshold",
  "vignetteAmount",
  "vignetteMidpoint",
  "grainAmount",
  "grainSize",
  "grainRoughness",
  "grainColor",
] as const satisfies readonly SettingKey[];

export type LookKey = (typeof LOOK_KEYS)[number];
/** Ekstra justeringsfelt som kan følge med importerte Lightroom-presets uten å nullstilles på innebygde presets. */
export const EXTRA_PRESET_KEYS = [
  "exposure",
  "contrast",
  "highlights",
  "shadows",
  "whites",
  "blacks",
  "vibrance",
  "hslRedHue",
  "hslRedSat",
  "hslRedLum",
  "hslOrangeHue",
  "hslOrangeSat",
  "hslOrangeLum",
  "hslYellowHue",
  "hslYellowSat",
  "hslYellowLum",
  "hslGreenHue",
  "hslGreenSat",
  "hslGreenLum",
  "hslAquaHue",
  "hslAquaSat",
  "hslAquaLum",
  "hslBlueHue",
  "hslBlueSat",
  "hslBlueLum",
  "hslPurpleHue",
  "hslPurpleSat",
  "hslPurpleLum",
  "hslMagentaHue",
  "hslMagentaSat",
  "hslMagentaLum",
  "sharpAmount",
  "sharpRadius",
  "sharpMasking",
  "noiseLuma",
  "noiseColor",
  "noiseDetail",
] as const satisfies readonly NumericKey[];

export type ExtraPresetKey = (typeof EXTRA_PRESET_KEYS)[number];
export type Look = Partial<Pick<DevelopSettings, LookKey | ExtraPresetKey>>;

export type SliderDef<K extends string = NumericKey> = BaseSliderDef<K>;

export type GroupExtra = "curve" | "lut" | "film" | "crop" | "hsl" | "local";

export interface SliderGroup {
  title: string;
  /** Spesialkontroll som vises over gliderne. */
  extra?: GroupExtra;
  sliders: SliderDef[];
}

const signed = (v: number, decimals: number): string =>
  `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(decimals).replace(".", ",")}`;

const pct = (v: number): string => signed(v, 0);
const plain = (v: number, decimals: number): string => v.toFixed(decimals).replace(".", ",");
const percent01 = (v: number): string => `${Math.round(v * 100)} %`;
const degrees = (v: number): string => `${Math.round(v)}°`;
const HUE_TRACK =
  "linear-gradient(90deg, #e05555, #e0c055, #77d055, #55d0c0, #5577e0, #b055e0, #e05555)";

export const SLIDER_GROUPS: SliderGroup[] = [
  { title: t("dev.group.crop"), extra: "crop", sliders: [] },
  {
    title: t("dev.group.wb"),
    sliders: [
      { key: "temperature", label: t("slider.temperature"), min: -100, max: 100, step: 1, format: pct, track: "linear-gradient(90deg, #4f7fd6, #c9c9c9, #e0b347)" },
      { key: "tint", label: t("slider.tint"), min: -100, max: 100, step: 1, format: pct, track: "linear-gradient(90deg, #4fae5a, #c9c9c9, #c75bb8)" },
    ],
  },
  {
    title: t("dev.group.tone"),
    sliders: [
      { key: "exposure", label: t("slider.exposure"), min: -5, max: 5, step: 0.01, format: (v) => `${signed(v, 2)} EV` },
      { key: "contrast", label: t("slider.contrast"), min: -100, max: 100, step: 1, format: pct },
      { key: "highlights", label: t("slider.highlights"), min: -100, max: 100, step: 1, format: pct },
      { key: "shadows", label: t("slider.shadows"), min: -100, max: 100, step: 1, format: pct },
      { key: "whites", label: t("slider.whites"), min: -100, max: 100, step: 1, format: pct },
      { key: "blacks", label: t("slider.blacks"), min: -100, max: 100, step: 1, format: pct },
    ],
  },
  { title: t("dev.group.curve"), extra: "curve", sliders: [] },
  {
    title: t("dev.group.color"),
    sliders: [
      { key: "vibrance", label: t("slider.vibrance"), min: -100, max: 100, step: 1, format: pct },
      { key: "saturation", label: t("slider.saturation"), min: -100, max: 100, step: 1, format: pct },
    ],
  },
  { title: t("dev.group.hsl"), extra: "hsl", sliders: HSL_SLIDERS },
  { title: t("dev.group.local"), extra: "local", sliders: [] },
  { title: t("dev.group.raw"), sliders: [
    { key: "rawHighlight", label: t("slider.rawHighlight"), min: 0, max: 3, step: 1, format: (v) => String(v) },
    { key: "rawWhiteBalance", label: t("slider.rawWhiteBalance"), min: 0, max: 1, step: 1, format: (v) => String(v) },
  ] },
  { title: t("dev.group.lens"), sliders: [
    { key: "lensDistortion", label: t("slider.lensDistortion"), min: -100, max: 100, step: 1, format: (v) => plain(v, 0) },
    { key: "lensVignette", label: t("slider.lensVignette"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
    { key: "lensVignetteMid", label: t("slider.lensVignetteMid"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
    { key: "lensCA", label: t("slider.lensCA"), min: -100, max: 100, step: 1, format: (v) => plain(v, 0) },
    { key: "lensDefringe", label: t("slider.lensDefringe"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
    { key: "lensAutoCrop", label: t("slider.lensAutoCrop"), min: 0, max: 1, step: 1, format: (v) => (v >= 0.5 ? t("common.on") : t("common.off")) },
  ] },
  {
    title: t("dev.group.detail"),
    sliders: [
      { key: "sharpAmount", label: t("slider.sharpAmount"), min: 0, max: 150, step: 1, format: (v) => plain(v, 0) },
      { key: "sharpRadius", label: t("slider.sharpRadius"), min: 0.5, max: 3, step: 0.1, format: (v) => `${plain(v, 1)} px` },
      { key: "sharpMasking", label: t("slider.sharpMasking"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
      { key: "noiseLuma", label: t("slider.noiseLuma"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
      { key: "noiseColor", label: t("slider.noiseColor"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
      { key: "noiseDetail", label: t("slider.noiseDetail"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
    ],
  },
  {
    title: t("dev.group.split"),
    sliders: [
      { key: "splitShadowHue", label: t("slider.splitShadowHue"), min: 0, max: 360, step: 1, format: degrees, track: HUE_TRACK },
      { key: "splitShadowSat", label: t("slider.splitShadowSat"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
      { key: "splitHighlightHue", label: t("slider.splitHighlightHue"), min: 0, max: 360, step: 1, format: degrees, track: HUE_TRACK },
      { key: "splitHighlightSat", label: t("slider.splitHighlightSat"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
    ],
  },
  { title: t("dev.group.film"), extra: "film", sliders: [
    { key: "filmStrength", label: t("slider.strength"), min: 0, max: 100, step: 1, format: (v) => `${Math.round(v)} %` },
    { key: "filmExposure", label: t("slider.filmExposure"), min: -3, max: 3, step: 0.05, format: (v) => `${v.toFixed(2)} EV` },
  ] },
  {
    title: t("dev.group.lut"),
    extra: "lut",
    sliders: [{ key: "lutStrength", label: t("slider.strength"), min: 0, max: 100, step: 1, format: (v) => `${Math.round(v)} %` }],
  },
  {
    title: t("dev.group.halation"),
    sliders: [
      { key: "halationAmount", label: t("slider.amount"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
      { key: "halationRadius", label: t("slider.sharpRadius"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
      { key: "halationThreshold", label: t("slider.threshold"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
    ],
  },
  {
    title: t("dev.group.vignette"),
    sliders: [
      { key: "vignetteAmount", label: t("slider.amount"), min: -100, max: 100, step: 1, format: pct },
      { key: "vignetteMidpoint", label: t("slider.midpoint"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
    ],
  },
  {
    title: t("dev.group.grain"),
    sliders: [
      { key: "grainAmount", label: t("slider.amount"), min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
      { key: "grainSize", label: t("slider.grainSize"), min: 0.5, max: 4, step: 0.1, format: (v) => `${plain(v, 1)} px` },
      { key: "grainRoughness", label: t("slider.grainRoughness"), min: 0, max: 1, step: 0.01, format: percent01 },
      { key: "grainColor", label: t("slider.grainColor"), min: 0, max: 1, step: 0.01, format: percent01 },
    ],
  },
];

const SLIDERS: ReadonlyMap<NumericKey, SliderDef> = new Map(
  SLIDER_GROUPS.flatMap((g) => g.sliders).map((s) => [s.key, s]),
);

export const NUMERIC_KEYS: readonly NumericKey[] = (Object.keys(DEFAULT_SETTINGS) as SettingKey[]).filter(
  (k): k is NumericKey => typeof DEFAULT_SETTINGS[k] === "number",
);

export function cloneSettings(s: Readonly<DevelopSettings>): DevelopSettings {
  return {
    ...s,
    curve: s.curve.map((p): CurvePoint => [p[0], p[1]]),
    masks: cloneMasks(s.masks),
    spotHeals: cloneSpotHeals(s.spotHeals),
    lensProfile: s.lensProfile ? { ...s.lensProfile } : null,
  };
}

export function cloneDefaults(): DevelopSettings {
  return cloneSettings(DEFAULT_SETTINGS);
}

export function clampSetting(key: NumericKey, value: number): number {
  const def = SLIDERS.get(key);
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS[key];
  return def ? Math.min(def.max, Math.max(def.min, value)) : value;
}

/** LUT-ID: tom, «builtin:navn» eller et filnavn som slutter på .cube (ingen stier). */
export function sanitizeLutId(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.trim();
  if (v === "" || v.length > 120) return "";
  if (/^builtin:[a-z0-9-]+$/.test(v)) return v;
  if (/[\\/]/.test(v) || v.startsWith(".") || !v.toLowerCase().endsWith(".cube")) return "";
  return v;
}

function valueEqual(key: SettingKey, a: DevelopSettings, b: Readonly<DevelopSettings>): boolean {
  if (key === "curve") return curvesEqual(a.curve, b.curve);
  if (key === "masks") return masksEqual(a.masks, b.masks);
  if (key === "spotHeals") return spotHealsEqual(a.spotHeals, b.spotHeals);
  return a[key] === b[key];
}

export function isDefault(s: DevelopSettings): boolean {
  return (Object.keys(DEFAULT_SETTINGS) as SettingKey[]).every((k) => valueEqual(k, s, DEFAULT_SETTINGS));
}

// ---------- Look (presets) ----------

/** Normaliserer en look fra JSON: ukjente felt ignoreres, verdier klemmes. */
export function sanitizeLook(input: unknown): Look {
  const look: Look = {};
  if (typeof input !== "object" || input === null) return look;
  const src = input as Record<string, unknown>;
  for (const key of LOOK_KEYS) {
    const v = src[key];
    if (v === undefined) continue;
    if (key === "curve") look.curve = normalizeCurve(v);
    else if (key === "lut") look.lut = sanitizeLutId(v);
    else if (typeof v === "number") look[key] = clampSetting(key, v);
  }
  for (const key of EXTRA_PRESET_KEYS) {
    const v = src[key];
    if (typeof v === "number") look[key] = clampSetting(key, v);
  }
  return look;
}

/** Komplett look: manglende felt i `LOOK_KEYS` får standardverdi; ekstra Lightroom-felt tas med hvis satt. */
export function fullLook(look: Look): Required<Pick<DevelopSettings, LookKey>> & Partial<Pick<DevelopSettings, ExtraPresetKey>> {
  const out = {} as Record<LookKey | ExtraPresetKey, unknown>;
  for (const key of LOOK_KEYS) {
    const v = look[key];
    out[key] = v === undefined ? DEFAULT_SETTINGS[key] : v;
  }
  for (const key of EXTRA_PRESET_KEYS) {
    const v = look[key];
    if (v !== undefined) out[key] = v;
  }
  const full = out as Required<Pick<DevelopSettings, LookKey>> & Partial<Pick<DevelopSettings, ExtraPresetKey>>;
  full.curve = full.curve.map((p): CurvePoint => [p[0], p[1]]);
  return full;
}

/** Bruker en preset: setter alle look-felt (og ev. ekstra LR-presetfelt), beholder resten. */
export function applyLook(current: DevelopSettings, look: Look): DevelopSettings {
  return { ...cloneSettings(current), ...fullLook(look) };
}

export function extractLook(s: DevelopSettings): Required<Pick<DevelopSettings, LookKey>> {
  const out = {} as Record<LookKey, unknown>;
  for (const key of LOOK_KEYS) out[key] = s[key];
  const full = out as Required<Pick<DevelopSettings, LookKey>>;
  full.curve = full.curve.map((p): CurvePoint => [p[0], p[1]]);
  return full;
}

export function lookMatches(s: DevelopSettings, look: Look): boolean {
  const full = fullLook(look);
  if (!LOOK_KEYS.every((k) => (k === "curve" ? curvesEqual(s.curve, full.curve) : s[k] === full[k]))) {
    return false;
  }
  for (const key of EXTRA_PRESET_KEYS) {
    const v = look[key];
    if (v !== undefined && s[key] !== v) return false;
  }
  return true;
}

// ---------- Sidecar ----------

export const SIDECAR_FORMAT = "kornrom-edit";
export const SIDECAR_VERSION = 1;

export function toSidecar(s: DevelopSettings): string {
  return JSON.stringify({ format: SIDECAR_FORMAT, version: SIDECAR_VERSION, settings: s }, null, 2);
}

/**
 * Leser sidecar. Ukjente felt ignoreres, manglende felt får standardverdi og alt klemmes til
 * gyldig område – slik tåler vi både eldre filer og håndredigerte filer.
 */
export function fromSidecar(json: string): DevelopSettings {
  const result = cloneDefaults();
  const doc: unknown = JSON.parse(json);
  if (typeof doc !== "object" || doc === null) return result;
  const record = doc as Record<string, unknown>;
  if (record.format !== undefined && record.format !== SIDECAR_FORMAT) {
    throw new Error(`Ukjent format «${String(record.format)}»`);
  }
  if (typeof record.version === "number" && record.version > SIDECAR_VERSION) {
    throw new Error(`Redigeringene er laget med en nyere versjon av LUMORA (v${record.version})`);
  }
  const settings = record.settings;
  if (typeof settings !== "object" || settings === null) return result;
  const src = settings as Record<string, unknown>;
  for (const key of NUMERIC_KEYS) {
    const v = src[key];
    if (typeof v === "number") result[key] = clampSetting(key, v);
  }
  if (src.curve !== undefined) result.curve = normalizeCurve(src.curve);
  if (src.lut !== undefined) result.lut = sanitizeLutId(src.lut);
  if (["portra160", "portra400", "portra800", "gold200", "ektar100", "kodachrome64", "pro400h", "velvia100", "provia100f"].includes(String(src.filmStock))) result.filmStock = String(src.filmStock);
  result.masks = sanitizeMasks(src.masks);
  result.spotHeals = sanitizeSpotHeals(src.spotHeals);
  if (src.lensProfile && typeof src.lensProfile === "object") {
    const lp = src.lensProfile as Record<string, unknown>;
    const num = (k: string, def: number) => (typeof lp[k] === "number" && Number.isFinite(lp[k] as number) ? (lp[k] as number) : def);
    if (typeof lp.id === "string" && lp.id.trim().length > 0 && lp.id.length <= 200) {
      result.lensProfile = {
        id: lp.id.trim(),
        focalMm: Math.max(1, Math.min(2000, num("focalMm", 50))),
        a: Math.max(-0.5, Math.min(0.5, num("a", 0))),
        b: Math.max(-0.5, Math.min(0.5, num("b", 0))),
        c: Math.max(-0.5, Math.min(0.5, num("c", 0))),
        tcaVr: Math.max(0.95, Math.min(1.05, num("tcaVr", 1))),
        tcaBr: Math.max(-0.02, Math.min(0.02, num("tcaBr", 0))),
        tcaVb: Math.max(0.95, Math.min(1.05, num("tcaVb", 1))),
        tcaBb: Math.max(-0.02, Math.min(0.02, num("tcaBb", 0))),
        vigK1: Math.max(-3, Math.min(3, num("vigK1", 0))),
        vigK2: Math.max(-3, Math.min(3, num("vigK2", 0))),
        vigK3: Math.max(-3, Math.min(3, num("vigK3", 0))),
      };
    }
  }
  sanitizeGeometry(result);
  return result;
}
