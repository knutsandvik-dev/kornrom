// Lokale justeringer (trinn 19): datamodell, standardverdier og validering.
//
// Koordinatene er normalisert i KILDEBILDET (0–1 av forhåndsvisningens bredde/høyde), så maskene
// følger motivet – også når bildet beskjæres, roteres eller eksporteres i full oppløsning.
//   gradert: (x1,y1) = full effekt, (x2,y2) = ingen effekt, myk overgang mellom
//   radielt: (x1,y1) = senter, x2/y2 = radius (andel av bredde/høyde), feather = myk kant

export type MaskType = "linear" | "radial";

export interface LocalMask {
  id: string;
  type: MaskType;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Myk kant 0–100 (radielt). */
  feather: number;
  /** 1 = virker utenfor (radielt). */
  invert: number;
  /** EV, −4…4 */
  exposure: number;
  contrast: number;
  temperature: number;
  saturation: number;
}

export type MaskAdjustKey = "exposure" | "contrast" | "temperature" | "saturation" | "feather";

export const MAX_MASKS = 8;

export const MASK_SLIDERS: {
  key: MaskAdjustKey;
  label: string;
  min: number;
  max: number;
  step: number;
  def: number;
  format: (v: number) => string;
  radialOnly?: boolean;
}[] = [
  { key: "exposure", label: "Eksponering", min: -4, max: 4, step: 0.01, def: 0, format: (v) => `${sign(v)}${Math.abs(v).toFixed(2).replace(".", ",")} EV` },
  { key: "contrast", label: "Kontrast", min: -100, max: 100, step: 1, def: 0, format: (v) => `${sign(v)}${Math.abs(Math.round(v))}` },
  { key: "temperature", label: "Temperatur", min: -100, max: 100, step: 1, def: 0, format: (v) => `${sign(v)}${Math.abs(Math.round(v))}` },
  { key: "saturation", label: "Metning", min: -100, max: 100, step: 1, def: 0, format: (v) => `${sign(v)}${Math.abs(Math.round(v))}` },
  { key: "feather", label: "Myk kant", min: 0, max: 100, step: 1, def: 60, format: (v) => String(Math.round(v)), radialOnly: true },
];

function sign(v: number): string {
  return v > 0 ? "+" : v < 0 ? "−" : "±";
}

let counter = 0;
export function newMaskId(): string {
  counter = (counter + 1) % 1000;
  return `m${Date.now().toString(36)}${counter}`;
}

export function cloneMasks(masks: readonly LocalMask[] | undefined): LocalMask[] {
  return (masks ?? []).map((m) => ({ ...m }));
}

export function masksEqual(a: readonly LocalMask[] | undefined, b: readonly LocalMask[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

const clamp = (v: unknown, lo: number, hi: number, def: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;

/** Leser masker fra sidecar/JSON. Ugyldige masker hoppes over, verdier klemmes. */
export function sanitizeMasks(input: unknown): LocalMask[] {
  if (!Array.isArray(input)) return [];
  const out: LocalMask[] = [];
  for (const raw of input.slice(0, MAX_MASKS * 4)) {
    if (out.length >= MAX_MASKS) break;
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (r.type !== "linear" && r.type !== "radial") continue;
    const radial = r.type === "radial";
    out.push({
      id: typeof r.id === "string" && r.id.length > 0 && r.id.length <= 40 ? r.id : newMaskId(),
      type: r.type,
      x1: clamp(r.x1, -1, 2, 0.5),
      y1: clamp(r.y1, -1, 2, radial ? 0.5 : 0.1),
      x2: radial ? clamp(r.x2, 0.005, 2, 0.25) : clamp(r.x2, -1, 2, 0.5),
      y2: radial ? clamp(r.y2, 0.005, 2, 0.25) : clamp(r.y2, -1, 2, 0.5),
      feather: clamp(r.feather, 0, 100, 60),
      invert: r.invert ? 1 : 0,
      exposure: clamp(r.exposure, -4, 4, 0),
      contrast: clamp(r.contrast, -100, 100, 0),
      temperature: clamp(r.temperature, -100, 100, 0),
      saturation: clamp(r.saturation, -100, 100, 0),
    });
  }
  return out;
}
