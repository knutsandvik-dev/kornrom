// Ikke-destruktiv støv- og flekkfjerning i Rediger (WebGL2).
// Støtter både runde punkter ({x, y, r}) og linjestrøk/kapsler ({x, y, x2, y2, r}) for hår og riper.
// Koordinater er normalisert (0–1) i kildebildet, slik at de følger beskjæring, rotasjon og eksport.

export interface SpotHeal {
  x: number;
  y: number;
  /** Radius som andel av bildets lengste side (0.002–0.08). */
  r: number;
  /** Valgfritt sluttpunkt for linjestrøk (hår / skannestriper). */
  x2?: number;
  y2?: number;
}

export const MAX_SPOT_HEALS = 32;

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function cloneSpotHeals(spots: readonly SpotHeal[] | undefined): SpotHeal[] {
  return (spots ?? []).map((s) =>
    s.x2 !== undefined && s.y2 !== undefined
      ? { x: s.x, y: s.y, r: s.r, x2: s.x2, y2: s.y2 }
      : { x: s.x, y: s.y, r: s.r },
  );
}

export function spotHealsEqual(a: readonly SpotHeal[] | undefined, b: readonly SpotHeal[] | undefined): boolean {
  const aa = a ?? [];
  const bb = b ?? [];
  if (aa.length !== bb.length) return false;
  for (let i = 0; i < aa.length; i++) {
    const p = aa[i]!;
    const q = bb[i]!;
    if (p.x !== q.x || p.y !== q.y || p.r !== q.r || p.x2 !== q.x2 || p.y2 !== q.y2) return false;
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
    const spot: SpotHeal = {
      x: round4(clamp(o.x, 0, 1)),
      y: round4(clamp(o.y, 0, 1)),
      r: round4(clamp(o.r, 0.002, 0.08)),
    };
    if (typeof o.x2 === "number" && typeof o.y2 === "number" && Number.isFinite(o.x2) && Number.isFinite(o.y2)) {
      spot.x2 = round4(clamp(o.x2, 0, 1));
      spot.y2 = round4(clamp(o.y2, 0, 1));
    }
    out.push(spot);
  }
  return out;
}
