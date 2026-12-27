import type { FlatFieldGrid, NeutralPointPair } from './negativePhysics';

const FLATFIELD_KEY = 'kornrom.negative.flatfield.v1';

export function loadSavedFlatField(): FlatFieldGrid | null {
  try {
    const raw = localStorage.getItem(FLATFIELD_KEY);
    if (!raw) return null;
    const o = JSON.parse(raw) as Partial<FlatFieldGrid>;
    if (
      typeof o.width === 'number' &&
      typeof o.height === 'number' &&
      o.width >= 4 &&
      o.width <= 32 &&
      o.height >= 4 &&
      o.height <= 32 &&
      Array.isArray(o.rgb) &&
      o.rgb.length === o.width * o.height * 3 &&
      o.rgb.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0.25 && v <= 2.5)
    ) {
      return { width: o.width, height: o.height, rgb: o.rgb };
    }
  } catch {
    // ignore corrupt entry
  }
  return null;
}

export function saveFlatField(grid: FlatFieldGrid | null): void {
  try {
    if (!grid) {
      localStorage.removeItem(FLATFIELD_KEY);
      return;
    }
    localStorage.setItem(FLATFIELD_KEY, JSON.stringify(grid));
  } catch {
    // ignore quota error
  }
}

export function isValidNeutralPair(pair: NeutralPointPair | null | undefined): pair is NeutralPointPair {
  if (!pair) return false;
  return (
    Array.isArray(pair.darkLinear) &&
    pair.darkLinear.length === 3 &&
    pair.darkLinear.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0) &&
    Array.isArray(pair.lightLinear) &&
    pair.lightLinear.length === 3 &&
    pair.lightLinear.every((v) => typeof v === 'number' && Number.isFinite(v) && v >= 0)
  );
}
