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

  it('distinguishes sensitometry vs 5-frame roll fit and includes clear-base Harman Phoenix 200', () => {
    const phoenix = matchFilmStockFromText('Harman Phoenix 200')?.stock;
    expect(phoenix?.presetId).toBe('builtin:phoenix-200');
    expect(phoenix?.baseClass).toBe('clear');
    expect(phoenix?.process).toBe('C-41-clear');
    expect(phoenix?.hasSensitometry).toBe(false);
    expect(phoenix?.hasRollFit).toBe(false);

    const ultramax = FILM_STOCK_CATALOG.find((s) => s.presetId === 'builtin:ultramax-400');
    expect(ultramax?.hasSensitometry).toBe(true);
    expect(ultramax?.hasRollFit).toBe(true);

    const portra400 = FILM_STOCK_CATALOG.find((s) => s.presetId === 'builtin:portra-400');
    expect(portra400?.hasSensitometry).toBe(true);
    expect(portra400?.hasRollFit).toBe(false);

    const cs400d = FILM_STOCK_CATALOG.find((s) => s.presetId === 'builtin:cinestill-400d');
    expect(cs400d?.hasSensitometry).toBe(false);
    expect(cs400d?.provenanceNote).toContain('Vision3 250D');
  });
});
