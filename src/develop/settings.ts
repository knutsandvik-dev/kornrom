// Redigeringsinnstillinger, glider-definisjoner og sidecar-format.

export interface DevelopSettings {
  /** Hvitbalanse relativt til utgangspunktet (kamera-WB). −100 = kjølig, +100 = varm. */
  temperature: number;
  /** −100 = grønn, +100 = magenta. */
  tint: number;
  /** Eksponering i EV (stopp). */
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  saturation: number;
  vibrance: number;
  /** Korn: mengde 0–100. */
  grainAmount: number;
  /** Kornstørrelse i bildepiksler, 0,5–4. */
  grainSize: number;
  /** Ruhet 0–1 (vekt på fine oktaver). */
  grainRoughness: number;
  /** 0 = monokromt korn, 1 = uavhengig per kanal. */
  grainColor: number;
}

export type SettingKey = keyof DevelopSettings;

export const DEFAULT_SETTINGS: Readonly<DevelopSettings> = Object.freeze({
  temperature: 0,
  tint: 0,
  exposure: 0,
  contrast: 0,
  highlights: 0,
  shadows: 0,
  saturation: 0,
  vibrance: 0,
  grainAmount: 0,
  grainSize: 1.5,
  grainRoughness: 0.5,
  grainColor: 0,
});

export interface SliderDef {
  key: SettingKey;
  label: string;
  min: number;
  max: number;
  step: number;
  format: (value: number) => string;
  /** CSS-gradient for sporet (valgfritt), f.eks. blå→gul for temperatur. */
  track?: string;
}

const signed = (v: number, decimals: number): string =>
  `${v > 0 ? "+" : v < 0 ? "−" : "±"}${Math.abs(v).toFixed(decimals).replace(".", ",")}`;

const pct = (v: number): string => signed(v, 0);
const plain = (v: number, decimals: number): string => v.toFixed(decimals).replace(".", ",");
const percent01 = (v: number): string => `${Math.round(v * 100)} %`;

export const SLIDER_GROUPS: { title: string; sliders: SliderDef[] }[] = [
  {
    title: "Hvitbalanse",
    sliders: [
      { key: "temperature", label: "Temperatur", min: -100, max: 100, step: 1, format: pct, track: "linear-gradient(90deg, #4f7fd6, #c9c9c9, #e0b347)" },
      { key: "tint", label: "Tint", min: -100, max: 100, step: 1, format: pct, track: "linear-gradient(90deg, #4fae5a, #c9c9c9, #c75bb8)" },
    ],
  },
  {
    title: "Tone",
    sliders: [
      { key: "exposure", label: "Eksponering", min: -5, max: 5, step: 0.01, format: (v) => `${signed(v, 2)} EV` },
      { key: "contrast", label: "Kontrast", min: -100, max: 100, step: 1, format: pct },
      { key: "highlights", label: "Høylys", min: -100, max: 100, step: 1, format: pct },
      { key: "shadows", label: "Skygger", min: -100, max: 100, step: 1, format: pct },
    ],
  },
  {
    title: "Farge",
    sliders: [
      { key: "vibrance", label: "Vibrance", min: -100, max: 100, step: 1, format: pct },
      { key: "saturation", label: "Metning", min: -100, max: 100, step: 1, format: pct },
    ],
  },
  {
    title: "Korn",
    sliders: [
      { key: "grainAmount", label: "Mengde", min: 0, max: 100, step: 1, format: (v) => plain(v, 0) },
      { key: "grainSize", label: "Størrelse", min: 0.5, max: 4, step: 0.1, format: (v) => `${plain(v, 1)} px` },
      { key: "grainRoughness", label: "Ruhet", min: 0, max: 1, step: 0.01, format: percent01 },
      { key: "grainColor", label: "Farge", min: 0, max: 1, step: 0.01, format: percent01 },
    ],
  },
];

const SLIDERS: ReadonlyMap<SettingKey, SliderDef> = new Map(
  SLIDER_GROUPS.flatMap((g) => g.sliders).map((s) => [s.key, s]),
);

export function cloneDefaults(): DevelopSettings {
  return { ...DEFAULT_SETTINGS };
}

export function isDefault(s: DevelopSettings): boolean {
  return (Object.keys(DEFAULT_SETTINGS) as SettingKey[]).every((k) => s[k] === DEFAULT_SETTINGS[k]);
}

export function clampSetting(key: SettingKey, value: number): number {
  const def = SLIDERS.get(key);
  if (!Number.isFinite(value)) return DEFAULT_SETTINGS[key];
  return def ? Math.min(def.max, Math.max(def.min, value)) : value;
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
    throw new Error(`Redigeringene er laget med en nyere versjon av Kornrom (v${record.version})`);
  }
  const settings = record.settings;
  if (typeof settings !== "object" || settings === null) return result;
  for (const key of Object.keys(DEFAULT_SETTINGS) as SettingKey[]) {
    const v = (settings as Record<string, unknown>)[key];
    if (typeof v === "number") result[key] = clampSetting(key, v);
  }
  return result;
}
