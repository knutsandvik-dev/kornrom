import { describe, expect, it } from 'vitest';
import { VERIFIED_FILM_PROFILES } from './filmProfileEngine';
import {
  FILM_STOCK_CATALOG,
  filmStockTags,
  matchFilmStockFromKeywords,
  matchFilmStockFromText,
} from './filmStocks';
import { BUILTIN_FILM_PRESETS } from './negativePresets';
import { inferFilmStockFromMeta } from './negativeRollMode';

function invert3x3(
  m: readonly [
    readonly [number, number, number],
    readonly [number, number, number],
    readonly [number, number, number],
  ],
): [number, number, number, number, number, number, number, number, number] {
  const [a, b, c] = m[0];
  const [d, e, f] = m[1];
  const [g, h, i] = m[2];
  const det = a * (e * i - f * h) - b * (d * i - f * g) + c * (d * h - e * g);
  expect(Math.abs(det)).toBeGreaterThan(1e-6);
  const invDet = 1 / det;
  return [
    (e * i - f * h) * invDet,
    (c * h - b * i) * invDet,
    (b * f - c * e) * invDet,
    (f * g - d * i) * invDet,
    (a * i - c * g) * invDet,
    (c * d - a * f) * invDet,
    (d * h - e * g) * invDet,
    (b * g - a * h) * invDet,
    (a * e - b * d) * invDet,
  ];
}

function rowNorm3x3(
  m: readonly [number, number, number, number, number, number, number, number, number],
): [number, number, number, number, number, number, number, number, number] {
  const out = [...m] as [number, number, number, number, number, number, number, number, number];
  for (let r = 0; r < 3; r++) {
    const s = out[r * 3] + out[r * 3 + 1] + out[r * 3 + 2];
    out[r * 3] /= s;
    out[r * 3 + 1] /= s;
    out[r * 3 + 2] /= s;
  }
  return out;
}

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

  it('validates all 8 JSON film profiles satisfy physical cross-talk bounds and unmixMatrix == rowNorm(inv(forwardCrossTalk)) (IMG-05)', () => {
    expect(VERIFIED_FILM_PROFILES.length).toBe(8);
    for (const prof of VERIFIED_FILM_PROFILES) {
      const fc = prof.unmixMeta?.forwardCrossTalk;
      expect(fc, `${prof.id} missing forwardCrossTalk`).toBeDefined();
      const um = prof.unmixMatrix;
      expect(um, `${prof.id} missing unmixMatrix`).toBeDefined();

      // Unit diagonal on forwardCrossTalk
      expect(fc![0][0]).toBe(1.0);
      expect(fc![1][1]).toBe(1.0);
      expect(fc![2][2]).toBe(1.0);

      // Physical cross-talk bounds: non-negative everywhere; blue-band & yellow-dye couplings strictly <= 0.22
      // (catches Portra 160 corrupted fc[2][0] = 0.3207 outlier); adjacent R-G dye tails bounded <= 0.45.
      for (const [r, c] of [[2, 0], [2, 1], [0, 2], [1, 2]] as const) {
        const val = fc![r][c];
        expect(val, `${prof.id} forwardCrossTalk[${r}][${c}]`).toBeGreaterThanOrEqual(0);
        expect(val, `${prof.id} forwardCrossTalk[${r}][${c}]`).toBeLessThanOrEqual(0.22);
      }
      expect(fc![1][0]).toBeGreaterThanOrEqual(0);
      expect(fc![1][0]).toBeLessThanOrEqual(0.26);
      expect(fc![0][1]).toBeGreaterThanOrEqual(0);
      expect(fc![0][1]).toBeLessThanOrEqual(0.45);

      // Exact neutral gray preservation: each row of unmixMatrix sums to 1.0 within 1e-6
      for (let r = 0; r < 3; r++) {
        const rowSum = um![r * 3]! + um![r * 3 + 1]! + um![r * 3 + 2]!;
        expect(Math.abs(rowSum - 1.0), `${prof.id} row ${r} sum`).toBeLessThanOrEqual(1e-6);
      }

      // Blue unmix off-diagonals must both be negative (never sign-flipped positive)
      expect(um![6]!).toBeLessThan(0);
      expect(um![7]!).toBeLessThan(0);

      // Recompute rowNorm(inv(forwardCrossTalk)) and assert consistency with stored 5-decimal unmixMatrix
      const expectedUm = rowNorm3x3(invert3x3(fc!));
      const tol = prof.id === 'kodak-portra-160' ? 1e-5 : 3e-4;
      for (let k = 0; k < 9; k++) {
        expect(Math.abs(um![k]! - expectedUm[k]!), `${prof.id} unmixMatrix[${k}]`).toBeLessThanOrEqual(tol);
      }
    }
  });
});
