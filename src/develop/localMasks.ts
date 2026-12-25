// Lokale justeringer (trinn 19, pensel i trinn 23): datamodell, standardverdier og validering.
//
// Koordinatene er normalisert i KILDEBILDET (0–1 av forhåndsvisningens bredde/høyde), så maskene
// følger motivet – også når bildet beskjæres, roteres eller eksporteres i full oppløsning.
//   gradert:   (x1,y1) = full effekt, (x2,y2) = ingen effekt, myk overgang mellom
//   radielt:   (x1,y1) = senter, x2/y2 = radius (andel av bredde/høyde), feather = myk kant
//   pensel:    strokes = penselstrøk (punkter i kildekoordinater, størrelse som andel av lengste side)
//   lysstyrke: x1 = fra (0–1), y1 = til (0–1), feather = myk kant (0–100)
//   farge:     x1 = fargetone (0–1 = 0–360°), y1 = bredde (0.02–0.5), x2 = min. metning (0–1), feather = myk kant
//   motiv:     aiFileId = katalog-id til bilde for lokal U2-Netp-maske (bakgrunn = invert: 1)

export type MaskType = "linear" | "radial" | "brush" | "luminance" | "color" | "subject";

export interface BrushStroke {
  /** Radius som andel av kildebildets lengste side. */
  size: number;
  /** Myk kant 0–1. */
  feather: number;
  /** Styrke 0,05–1 (hvor tett ett strøk dekker). */
  flow: number;
  /** 1 = viskelær. */
  erase: number;
  /** Punkter [x0, y0, x1, y1, …], normalisert. */
  pts: number[];
}

export interface LocalMask {
  id: string;
  type: MaskType;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Myk kant 0–100 (radielt). */
  feather: number;
  /** 1 = virker utenfor / omvendt. */
  invert: number;
  /** EV, −4…4 */
  exposure: number;
  /** Lokale høylys, −100…100 */
  highlights?: number;
  /** Lokale skygger, −100…100 */
  shadows?: number;
  contrast: number;
  temperature: number;
  saturation: number;
  /** Bare for pensel. */
  strokes?: BrushStroke[];
  /** Bare for lokal AI-motiv-/bakgrunnsmaske (`type: "subject"`). */
  aiFileId?: number;
}

export type MaskAdjustKey = "exposure" | "highlights" | "shadows" | "contrast" | "temperature" | "saturation" | "feather";

export const MAX_MASKS = 8;
/** Maks antall tall (x og y) i alle strøk i én penselmaske – holder sidecar-filen liten. */
export const MAX_BRUSH_NUMBERS = 60_000;
const MAX_STROKES = 2000;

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
  { key: "highlights", label: "Høylys", min: -100, max: 100, step: 1, def: 0, format: (v) => `${sign(v)}${Math.abs(Math.round(v))}` },
  { key: "shadows", label: "Skygger", min: -100, max: 100, step: 1, def: 0, format: (v) => `${sign(v)}${Math.abs(Math.round(v))}` },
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

export function roundCoord(v: number): number {
  return Math.round(v * 1e4) / 1e4;
}

export function cloneStroke(s: BrushStroke): BrushStroke {
  return { ...s, pts: s.pts.slice() };
}

export function cloneMasks(masks: readonly LocalMask[] | undefined): LocalMask[] {
  return (masks ?? []).map((m) => (m.strokes ? { ...m, strokes: m.strokes.map(cloneStroke) } : { ...m }));
}

export function masksEqual(a: readonly LocalMask[] | undefined, b: readonly LocalMask[] | undefined): boolean {
  return JSON.stringify(a ?? []) === JSON.stringify(b ?? []);
}

export function brushNumberCount(m: LocalMask): number {
  return (m.strokes ?? []).reduce((n, s) => n + s.pts.length, 0);
}

const clamp = (v: unknown, lo: number, hi: number, def: number): number =>
  typeof v === "number" && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : def;

function sanitizeStrokes(input: unknown): BrushStroke[] {
  if (!Array.isArray(input)) return [];
  const out: BrushStroke[] = [];
  let budget = MAX_BRUSH_NUMBERS;
  for (const raw of input.slice(0, MAX_STROKES)) {
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (!Array.isArray(r.pts)) continue;
    const pts: number[] = [];
    for (let i = 0; i + 1 < r.pts.length && pts.length + 2 <= budget; i += 2) {
      const x = r.pts[i];
      const y = r.pts[i + 1];
      if (typeof x !== "number" || typeof y !== "number" || !Number.isFinite(x) || !Number.isFinite(y)) continue;
      pts.push(roundCoord(Math.min(2, Math.max(-1, x))), roundCoord(Math.min(2, Math.max(-1, y))));
    }
    if (pts.length < 2) continue;
    budget -= pts.length;
    out.push({
      size: clamp(r.size, 0.001, 0.5, 0.05),
      feather: clamp(r.feather, 0, 1, 0.5),
      flow: clamp(r.flow, 0.05, 1, 0.6),
      erase: r.erase ? 1 : 0,
      pts,
    });
    if (budget < 2) break;
  }
  return out;
}

/** Leser masker fra sidecar/JSON. Ugyldige masker hoppes over, verdier klemmes. */
export function sanitizeMasks(input: unknown): LocalMask[] {
  if (!Array.isArray(input)) return [];
  const out: LocalMask[] = [];
  for (const raw of input.slice(0, MAX_MASKS * 4)) {
    if (out.length >= MAX_MASKS) break;
    if (typeof raw !== "object" || raw === null) continue;
    const r = raw as Record<string, unknown>;
    if (
      r.type !== "linear" &&
      r.type !== "radial" &&
      r.type !== "brush" &&
      r.type !== "luminance" &&
      r.type !== "color" &&
      r.type !== "subject"
    )
      continue;
    const radial = r.type === "radial";
    const isLum = r.type === "luminance";
    const isCol = r.type === "color";
    const mask: LocalMask = {
      id: typeof r.id === "string" && r.id.length > 0 && r.id.length <= 40 ? r.id : newMaskId(),
      type: r.type,
      x1: isLum ? clamp(r.x1, 0, 1, 0.55) : isCol ? clamp(r.x1, 0, 1, 0.58) : clamp(r.x1, -1, 2, 0.5),
      y1: isLum ? clamp(r.y1, 0, 1, 1.0) : isCol ? clamp(r.y1, 0.02, 0.5, 0.14) : clamp(r.y1, -1, 2, radial ? 0.5 : 0.1),
      x2: radial ? clamp(r.x2, 0.005, 2, 0.25) : isCol ? clamp(r.x2, 0, 1, 0.18) : clamp(r.x2, -1, 2, 0.5),
      y2: radial ? clamp(r.y2, 0.005, 2, 0.25) : clamp(r.y2, -1, 2, 0.5),
      feather: clamp(r.feather, 0, 100, 60),
      invert: r.invert ? 1 : 0,
      exposure: clamp(r.exposure, -4, 4, 0),
      highlights: clamp(r.highlights, -100, 100, 0),
      shadows: clamp(r.shadows, -100, 100, 0),
      contrast: clamp(r.contrast, -100, 100, 0),
      temperature: clamp(r.temperature, -100, 100, 0),
      saturation: clamp(r.saturation, -100, 100, 0),
    };
    if (r.type === "brush") mask.strokes = sanitizeStrokes(r.strokes);
    if (r.type === "subject" && typeof r.aiFileId === "number" && Number.isFinite(r.aiFileId)) {
      mask.aiFileId = Math.round(r.aiFileId);
    }
    out.push(mask);
  }
  return out;
}
