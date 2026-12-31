// Utleder standard Negativlab-modus og filmtype-preset ut fra filmrull eller nøkkelord/tags.
import type { NegativeColorMode } from './negativeBatch';
import { matchFilmStockFromKeywords, matchFilmStockFromText, type FilmStockMatch } from './filmStocks';

const BW_RE = /(?:^|[\s._/-])(b&w|b\/w|bw|s\/h|svart[- ]?hvitt|rodinal|hc-?110|d-?76|xtol|ilfosol|microphen|pyro|hp5\+?|fp4\+?|tri-?x|trix400|delta\s*\d+|acros|t-?max|pan\s*f|kentmere|fomapan|bw400cn|xp2|double[- ]?x|narciss|monobath|calotype|collodi[oó]n|colodion|glass[- _]?plate|paper[- _]?neg|papirneg|sw[-_ ]?neg(?:ativ)?|négatif[- _]?papier)(?=$|[\s._/-])/i;
const SLIDE_RE = /(?:^|[\s._/-])(e-?6|dias|slide|reversal|positive|positiv|diarahmen|mounted|velvia|provia|kodachrome\d*|ektachrome\d*|elite[- _]?chrome\d*|fujichrome|agfachrome|orwochrome|anscochrome|astia)(?=$|[\s._/-])/i;

export function inferColorModeFromRoll(
  devMethod?: string | null,
  filmStock?: string | null,
): NegativeColorMode | null {
  const text = `${devMethod ?? ''} ${filmStock ?? ''}`.trim();
  if (!text) return null;
  if (SLIDE_RE.test(text)) return 'slide';
  if (BW_RE.test(text)) return 'bw';
  return null;
}

/** Infers unambiguous Slide/B&W mode from filmstock/process tokens in filename when roll metadata is absent. */
export function inferColorModeFromFileName(fileName?: string | null): NegativeColorMode | null {
  const text = (fileName ?? '').trim();
  if (!text) return null;
  if (SLIDE_RE.test(text)) return 'slide';
  if (BW_RE.test(text)) return 'bw';
  return null;
}

export interface FilmSuggestion {
  source: 'roll' | 'tag';
  match: FilmStockMatch;
}

/** Prioriterer filmrullens filmtype, deretter bildets nøkkelord/tags. */
export function inferFilmStockFromMeta(meta: {
  rollStock?: string | null;
  rollDevMethod?: string | null;
  keywords?: readonly string[] | null;
}): FilmSuggestion | null {
  const rollText = `${meta.rollStock ?? ''} ${meta.rollDevMethod ?? ''}`.trim();
  const fromRoll = matchFilmStockFromText(rollText);
  if (fromRoll) return { source: 'roll', match: fromRoll };
  const fromTag = matchFilmStockFromKeywords(meta.keywords);
  if (fromTag) return { source: 'tag', match: fromTag };
  return null;
}
