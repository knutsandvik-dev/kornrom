// Ikke-destruktiv støv- og flekkfjerning i Rediger (WebGL2).
// Koordinater er normalisert (0–1) i kildebildet, slik at punktene følger beskjæring,
// rotasjon og fulloppløsningseksport.

export interface SpotHeal {
  x: number;
  y: number;
  /** Radius som andel av bildets lengste side (0.002–0.08). */
  r: number;
}

export const MAX_SPOT_HEALS = 32;

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function cloneSpotHeals(spots: readonly SpotHeal[] | undefined): SpotHeal[] {
  return (spots ?? []).map((s) => ({ x: s.x, y: s.y, r: s.r }));
}

export function spotHealsEqual(a: readonly SpotHeal[] | undefined, b: readonly SpotHeal[] | undefined): boolean {
  const aa = a ?? [];
  const bb = b ?? [];
  if (aa.length !== bb.length) return false;
  for (let i = 0; i < aa.length; i++) {
    if (aa[i]!.x !== bb[i]!.x || aa[i]!.y !== bb[i]!.y || aa[i]!.r !== bb[i]!.r) return false;
  }
  return true;
}

export function sanitizeSpotHeals(input: unknown): SpotHeal[] {
  if (!Array.isArray(input)) return [];
  const out: SpotHeal[] = [];
  for (const raw of input) {
    if (out.length >= MAX_SPOT_HEALS) break;
    if (typeof raw !== "object" || raw === null) continue;
    const o = raw as Record<string, unknown>;
    if (typeof o.x !== "number" || typeof o.y !== "number" || typeof o.r !== "number") continue;
    if (!Number.isFinite(o.x) || !Number.isFinite(o.y) || !Number.isFinite(o.r)) continue;
    out.push({
      x: round4(clamp(o.x, 0, 1)),
      y: round4(clamp(o.y, 0, 1)),
      r: round4(clamp(o.r, 0.002, 0.08)),
    });
  }
  return out;
}
