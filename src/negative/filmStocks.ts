// Felles katalog for filmprodusenter, filmtyper og emulsjons-/kantkoder.
// Brukes ved import, i nøkkelordforslag, i filmruller, i Negativmodulen og ved lokal filmkantlesing.
import type { NegativeColorMode } from './negativeBatch';
import type { FilmBaseClass } from './baseClassifier';

export interface FilmStockInfo {
  presetId: string;
  brand: string;
  name: string;
  label: string;
  shortLabel: string;
  colorMode: NegativeColorMode;
  dotColor: string;
  /** True når profilen har en ekte kalibrert rullkurve (ikke bare tone-/fargeforslag). */
  calibrated: boolean;
  /** Expected film-base class (soft sanity hint, never a hard rejection gate). */
  baseClass?: FilmBaseClass;
  /** Chemical development process. */
  process?: 'C-41' | 'ECN-2' | 'C-41-clear' | 'B&W' | 'E-6';
  /** True only when a CC BY 4.0 datasheet D-logE curve JSON is bundled under profiles/. */
  hasSensitometry?: boolean;
  /** True only for the 5-frame NLP quadratic roll fit (negativeRollProfile.ts — not lab-calibrated). */
  hasRollFit?: boolean;
  /** Honest provenance note distinguishing measured/digitized curves from heuristic presets. */
  provenanceNote?: string;
  /** Typiske tekster / koder langs filmkanten (rebate) eller i nøkkelord. */
  aliases: readonly string[];
}

export const FILM_STOCK_CATALOG: readonly FilmStockInfo[] = [
  {
    presetId: 'builtin:ultramax-400',
    brand: 'Kodak',
    name: 'UltraMax 400',
    label: 'Kodak UltraMax 400',
    shortLabel: 'UltraMax 400',
    colorMode: 'rawlinear',
    dotColor: '#f09537',
    calibrated: true,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: true,
    hasRollFit: true,
    provenanceNote: 'CC BY 4.0 datasheet D-logE vector curve (E-7023) + experimental 5-frame NLP roll fit (not lab-calibrated).',
    aliases: ['ultramax 400', 'ultra max 400', 'ultramax', 'ultra max', 'gc 400', 'gc400', 'kodak gc', 'kodak 400'],
  },
  {
    presetId: 'builtin:portra-400',
    brand: 'Kodak',
    name: 'Portra 400',
    label: 'Kodak Portra 400',
    shortLabel: 'Portra 400',
    colorMode: 'rawlinear',
    dotColor: '#dfb476',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: true,
    hasRollFit: false,
    provenanceNote: 'CC BY 4.0 datasheet D-logE vector curve (E-4050) + spectral-model 3x3 unmix approximation.',
    aliases: ['portra 400', 'portra400', '400nc', '400vc', 'kodak portra 400'],
  },
  {
    presetId: 'builtin:portra-160',
    brand: 'Kodak',
    name: 'Portra 160',
    label: 'Kodak Portra 160',
    shortLabel: 'Portra 160',
    colorMode: 'rawlinear',
    dotColor: '#e8c99b',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: true,
    hasRollFit: false,
    provenanceNote: 'CC BY 4.0 datasheet D-logE vector curve (E-4051). Note: unmixMatrix[6] flagged for upstream dye-curve check.',
    aliases: ['portra 160', 'portra160', '160nc', '160vc'],
  },
  {
    presetId: 'builtin:portra-800',
    brand: 'Kodak',
    name: 'Portra 800',
    label: 'Kodak Portra 800',
    shortLabel: 'Portra 800',
    colorMode: 'rawlinear',
    dotColor: '#d59f56',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: true,
    hasRollFit: false,
    provenanceNote: 'CC BY 4.0 datasheet D-logE vector curve (E-4040) + spectral-model 3x3 unmix approximation.',
    aliases: ['portra 800', 'portra800', '800pr'],
  },
  {
    presetId: 'builtin:gold-200',
    brand: 'Kodak',
    name: 'Gold 200',
    label: 'Kodak Gold 200',
    shortLabel: 'Gold 200',
    colorMode: 'rawlinear',
    dotColor: '#e6b843',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: true,
    hasRollFit: false,
    provenanceNote: 'CC BY 4.0 datasheet D-logE vector curve (E-7022, date unstated) + spectral-model 3x3 unmix approximation.',
    aliases: ['gold 200', 'gold200', 'gb 200', 'gb200', 'kodak gb', 'kodak 200'],
  },
  {
    presetId: 'builtin:ektar-100',
    brand: 'Kodak',
    name: 'Ektar 100',
    label: 'Kodak Ektar 100',
    shortLabel: 'Ektar 100',
    colorMode: 'rawlinear',
    dotColor: '#d94d3a',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: true,
    hasRollFit: false,
    provenanceNote: 'CC BY 4.0 datasheet D-logE vector curve (E-4046) + spectral-model 3x3 unmix approximation.',
    aliases: ['ektar 100', 'ektar100', 'ektar', 'ek 100'],
  },
  {
    presetId: 'builtin:cinestill-400d',
    brand: 'CineStill',
    name: '400D',
    label: 'CineStill 400D',
    shortLabel: 'CineStill 400D',
    colorMode: 'rawlinear',
    dotColor: '#e87f5a',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: false,
    hasRollFit: false,
    provenanceNote: 'Mapped to Kodak Vision3 250D ECN-2 raster-traced curve (surrogate; CineStill 400D is remjet-free C-41 cross-processed).',
    aliases: ['cinestill 400d', '400d', 'cs 400d', '250d'],
  },
  {
    presetId: 'builtin:cinestill-800t',
    brand: 'CineStill',
    name: '800T',
    label: 'CineStill 800T',
    shortLabel: 'CineStill 800T',
    colorMode: 'rawlinear',
    dotColor: '#55a8d4',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: false,
    hasRollFit: false,
    provenanceNote: 'Heuristic starting preset only; no bundled D-logE profile.',
    aliases: ['cinestill 800t', '800t', 'cs 800t', '500t'],
  },
  {
    presetId: 'builtin:fuji-superia',
    brand: 'Fujifilm',
    name: 'Superia 400',
    label: 'Fujifilm Superia 400',
    shortLabel: 'Fuji Superia',
    colorMode: 'rawlinear',
    dotColor: '#54b072',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: true,
    hasRollFit: false,
    provenanceNote: 'CC BY 4.0 curve from Fujicolor Superia Premium 400 (013AR0324A) — surrogate for X-TRA 400.',
    aliases: ['superia 400', 'superia', 'x-tra 400', 'xtra 400', 'fuji 400', 'fuji superia', 's-400'],
  },
  {
    presetId: 'builtin:fuji-pro400h',
    brand: 'Fujifilm',
    name: 'Pro 400H',
    label: 'Fujifilm Pro 400H',
    shortLabel: 'Fuji Pro 400H',
    colorMode: 'rawlinear',
    dotColor: '#7ac7b4',
    calibrated: false,
    baseClass: 'orange-mask',
    process: 'C-41',
    hasSensitometry: false,
    hasRollFit: false,
    provenanceNote: 'Heuristic starting preset only; no bundled D-logE profile.',
    aliases: ['pro 400h', 'pro400h', '400h', 'nph 400'],
  },
  {
    presetId: 'builtin:phoenix-200',
    brand: 'Harman',
    name: 'Phoenix 200',
    label: 'Harman Phoenix 200',
    shortLabel: 'Phoenix 200',
    colorMode: 'rawlinear',
    dotColor: '#f26a4b',
    calibrated: false,
    baseClass: 'clear',
    process: 'C-41-clear',
    hasSensitometry: false,
    hasRollFit: false,
    provenanceNote: 'Clear/weakly-tinted non-orange color negative; no bundled D-logE profile (do not apply orange-mask filters).',
    aliases: ['harman phoenix', 'phoenix 200', 'phoenix200', 'harman 200'],
  },
  {
    presetId: 'builtin:ilford-hp5',
    brand: 'Ilford',
    name: 'HP5 Plus',
    label: 'Ilford HP5 Plus',
    shortLabel: 'HP5+ (S/H)',
    colorMode: 'bw',
    dotColor: '#b5b5b5',
    calibrated: false,
    baseClass: 'bw-neutral',
    process: 'B&W',
    hasSensitometry: false,
    hasRollFit: false,
    provenanceNote: 'B&W luminance inversion preset; no bundled D-logE profile.',
    aliases: ['hp5 plus', 'hp5+', 'hp5', 'ilford hp5', 'fp4', 'ilford fp4', 'delta 400', 'delta 100'],
  },
  {
    presetId: 'builtin:kodak-trix',
    brand: 'Kodak',
    name: 'Tri-X 400',
    label: 'Kodak Tri-X 400',
    shortLabel: 'Tri-X (S/H)',
    colorMode: 'bw',
    dotColor: '#7c7c7c',
    calibrated: false,
    baseClass: 'bw-neutral',
    process: 'B&W',
    hasSensitometry: false,
    hasRollFit: false,
    provenanceNote: 'B&W luminance inversion preset; no bundled D-logE profile.',
    aliases: ['tri-x 400', 'tri-x', 'trix 400', 'trix', '400tx', 'tx 400', 't-max', 'tmax'],
  },
  {
    presetId: 'builtin:e6-slide',
    brand: 'E-6',
    name: 'Dias (E-6)',
    label: 'E-6 Dias / Slide',
    shortLabel: 'E-6 Dias',
    colorMode: 'slide',
    dotColor: '#9d7be0',
    calibrated: false,
    baseClass: 'slide-positive',
    process: 'E-6',
    hasSensitometry: false,
    hasRollFit: false,
    provenanceNote: 'Positive transparency mode (no inversion or mask removal).',
    aliases: ['e-6', 'e6', 'ektachrome', 'velvia', 'provia', 'kodachrome', 'dias', 'slide'],
  },
];

export const FILM_STOCK_BRANDS: readonly string[] = [...new Set(FILM_STOCK_CATALOG.map((s) => s.brand).filter((b) => b !== 'E-6'))];

export interface FilmStockMatch {
  stock: FilmStockInfo;
  matchedTerm: string;
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const normalizeForMatch = (raw: string): string =>
  raw
    .toLowerCase()
    .replace(/[_/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

/** Finner beste filmtype-treff ut fra fri tekst (filmrull, tag eller OCR-tekst fra filmkant). */
export function matchFilmStockFromText(text?: string | null): FilmStockMatch | null {
  if (!text) return null;
  const hay = normalizeForMatch(text);
  if (!hay) return null;
  // Prøv først mer spesifikke (lengre) aliaser slik at "portra 800" slår "kodak 400" o.l.
  const candidates: Array<{ stock: FilmStockInfo; term: string }> = [];
  for (const stock of FILM_STOCK_CATALOG) {
    candidates.push({ stock, term: normalizeForMatch(stock.label) });
    candidates.push({ stock, term: normalizeForMatch(stock.name) });
    for (const alias of stock.aliases) candidates.push({ stock, term: normalizeForMatch(alias) });
  }
  candidates.sort((a, b) => b.term.length - a.term.length);
  for (const c of candidates) {
    if (c.term.length < 2) continue;
    const re = new RegExp(`(^|[^a-z0-9])${escapeRe(c.term)}([^a-z0-9]|$)`, 'i');
    if (re.test(hay)) return { stock: c.stock, matchedTerm: c.term };
  }
  return null;
}

/** Sjekker en liste med nøkkelord/tags (støtter også "film:Kodak UltraMax 400"). */
export function matchFilmStockFromKeywords(keywords?: readonly string[] | null): FilmStockMatch | null {
  if (!keywords?.length) return null;
  for (const kw of keywords) {
    const cleaned = kw.replace(/^film\s*:\s*/i, '').trim();
    const hit = matchFilmStockFromText(cleaned);
    if (hit) return hit;
  }
  const combined = keywords.map((k) => k.replace(/^film\s*:\s*/i, '')).join(' ');
  return matchFilmStockFromText(combined);
}

/** Returnerer rene, søkbare nøkkelord for produsent + filmtype. */
export function filmStockTags(input: string): string[] {
  const trimmed = input.replace(/\s+/g, ' ').trim();
  if (!trimmed) return [];
  const hit = matchFilmStockFromText(trimmed);
  if (hit) {
    const out = [hit.stock.label];
    if (hit.stock.brand !== 'E-6' && !hit.stock.label.toLowerCase().startsWith(hit.stock.brand.toLowerCase())) {
      out.unshift(hit.stock.brand);
    } else if (hit.stock.brand !== 'E-6') {
      out.unshift(hit.stock.brand);
    }
    return [...new Set(out)];
  }
  return [trimmed.slice(0, 60)];
}

/** Forslagsliste for <datalist> i nøkkelordfeltet (produsenter + filmtyper). */
export function filmKeywordSuggestions(): string[] {
  return [...FILM_STOCK_BRANDS, ...FILM_STOCK_CATALOG.map((s) => s.label)];
}
