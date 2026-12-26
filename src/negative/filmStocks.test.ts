import { describe, expect, it } from 'vitest';
import {
  FILM_STOCK_CATALOG,
  filmStockTags,
  matchFilmStockFromKeywords,
  matchFilmStockFromText,
} from './filmStocks';
import { BUILTIN_FILM_PRESETS } from './negativePresets';
import { inferFilmStockFromMeta } from './negativeRollMode';

describe('filmStocks & negative roll matching', () => {
  it('places calibrated UltraMax 400 first in built-in presets', () => {
    expect(BUILTIN_FILM_PRESETS[0]?.id).toBe('builtin:ultramax-400');
    expect(BUILTIN_FILM_PRESETS[0]?.values.colorMode).toBe('rawlinear');
    expect(BUILTIN_FILM_PRESETS[0]?.values.rollCheck).toBe(true);
    expect(FILM_STOCK_CATALOG[0]?.presetId).toBe('builtin:ultramax-400');
    expect(FILM_STOCK_CATALOG[0]?.calibrated).toBe(true);
  });

  it('matches emulsion codes and full stock names', () => {
    expect(matchFilmStockFromText('KODAK GC 400 12A')?.stock.presetId).toBe('builtin:ultramax-400');
    expect(matchFilmStockFromText('KODAK GB 200')?.stock.presetId).toBe('builtin:gold-200');
    expect(matchFilmStockFromText('PORTRA 800')?.stock.presetId).toBe('builtin:portra-800');
    expect(matchFilmStockFromText('ILFORD HP5 PLUS')?.stock.presetId).toBe('builtin:ilford-hp5');
    expect(matchFilmStockFromText('400TX')?.stock.presetId).toBe('builtin:kodak-trix');
    expect(matchFilmStockFromText('CineStill 800T')?.stock.presetId).toBe('builtin:cinestill-800t');
  });

  it('matches keywords and prefers film roll over tags', () => {
    expect(matchFilmStockFromKeywords(['sommer', 'film:Kodak Portra 400'])?.stock.presetId).toBe('builtin:portra-400');
    expect(filmStockTags('Kodak UltraMax 400')).toEqual(['Kodak', 'Kodak UltraMax 400']);
    const inferred = inferFilmStockFromMeta({
      rollStock: 'Kodak UltraMax 400',
      keywords: ['Kodak Portra 400'],
    });
    expect(inferred?.source).toBe('roll');
    expect(inferred?.match.stock.presetId).toBe('builtin:ultramax-400');
  });
});
