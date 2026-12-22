// Utleder standard Negativlab-modus ut fra filmrullens fremkallingsmetode eller filmtype.
import type { NegativeColorMode } from './negativeBatch';

const BW_RE = /\b(b&w|b\/w|bw|s\/h|svart[- ]?hvitt|rodinal|hc-?110|d-?76|xtol|ilfosol|microphen|pyro|hp5\+?|fp4\+?|tri-?x|delta\s*\d+|acros|t-?max|pan\s*f|kentmere|fomapan)\b/i;
const SLIDE_RE = /\b(e-?6|dias|slide|reversal|positive|positiv|velvia|provia|kodachrome|ektachrome|ast[ia]+)\b/i;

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
