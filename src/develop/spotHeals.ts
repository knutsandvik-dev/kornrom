// Ikke-destruktiv retusjering (fjerning av støv, flekker, hår og riper) i Rediger (WebGL2).
// Støtter:
//   - "heal":  auto-ring rundt punkt eller vinkelrett langs linjestrøk (standard)
//   - "clone": kopierer direkte fra et valgt kildepunkt (sx, sy)
//   - "patch": kopierer tekstur fra kildepunkt (sx, sy), tilpasset lokalt lys/farge rundt målet
// Koordinater er normalisert (0–1) i kildebildet, slik at de følger beskjæring, rotasjon og eksport.

export type SpotHealMode = "heal" | "clone" | "patch" | "redeye";

export interface SpotHeal {
  x: number;
  y: number;
  /** Radius som andel av bildets lengste side (0.002–0.08). */
  r: number;
  /** Valgfritt sluttpunkt for linjestrøk (hår / skannestriper). */
  x2?: number;
  y2?: number;
  /** Retusjeringsmodus (standard: "heal"). */
  mode?: SpotHealMode;
  /** Normalisert kildeposisjon (0–1) for "clone" og "patch". */
  sx?: number;
  sy?: number;
  /** Mykhet / uttoning i kanten (0–1, standard 0.58). */
  feather?: number;
  /** Styrke / dekkevne (0.05–1, standard 1). */
  opacity?: number;
}

export const MAX_SPOT_HEALS = 64;
export const DEFAULT_SPOT_FEATHER = 0.58;
export const DEFAULT_SPOT_OPACITY = 1;

const round4 = (v: number): number => Math.round(v * 1e4) / 1e4;
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

export function spotHealMode(s: SpotHeal): SpotHealMode {
  return s.mode === "clone" || s.mode === "patch" || s.mode === "redeye" ? s.mode : "heal";
}

export function cloneSpotHeals(spots: readonly SpotHeal[] | undefined): SpotHeal[] {
  return (spots ?? []).map((s) => {
    const out: SpotHeal = { x: s.x, y: s.y, r: s.r };
    if (s.x2 !== undefined && s.y2 !== undefined) {
      out.x2 = s.x2;
      out.y2 = s.y2;
    }
    if (s.mode && s.mode !== "heal") out.mode = s.mode;
    if (s.sx !== undefined && s.sy !== undefined) {
      out.sx = s.sx;
      out.sy = s.sy;
    }
    if (s.feather !== undefined && Math.abs(s.feather - DEFAULT_SPOT_FEATHER) > 1e-4) out.feather = s.feather;
    if (s.opacity !== undefined && Math.abs(s.opacity - DEFAULT_SPOT_OPACITY) > 1e-4) out.opacity = s.opacity;
    return out;
  });
}

export function spotHealsEqual(a: readonly SpotHeal[] | undefined, b: readonly SpotHeal[] | undefined): boolean {
  const aa = a ?? [];
  const bb = b ?? [];
  if (aa.length !== bb.length) return false;
  for (let i = 0; i < aa.length; i++) {
    const p = aa[i]!;
    const q = bb[i]!;
    if (
      p.x !== q.x || p.y !== q.y || p.r !== q.r
      || p.x2 !== q.x2 || p.y2 !== q.y2
      || spotHealMode(p) !== spotHealMode(q)
      || p.sx !== q.sx || p.sy !== q.sy
      || (p.feather ?? DEFAULT_SPOT_FEATHER) !== (q.feather ?? DEFAULT_SPOT_FEATHER)
      || (p.opacity ?? DEFAULT_SPOT_OPACITY) !== (q.opacity ?? DEFAULT_SPOT_OPACITY)
    ) return false;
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
    if (o.mode === "clone" || o.mode === "patch" || o.mode === "redeye") {
      spot.mode = o.mode;
    }
    if (typeof o.sx === "number" && typeof o.sy === "number" && Number.isFinite(o.sx) && Number.isFinite(o.sy)) {
      spot.sx = round4(clamp(o.sx, 0, 1));
      spot.sy = round4(clamp(o.sy, 0, 1));
    }
    if (typeof o.feather === "number" && Number.isFinite(o.feather)) {
      const f = round4(clamp(o.feather, 0, 1));
      if (Math.abs(f - DEFAULT_SPOT_FEATHER) > 1e-4) spot.feather = f;
    }
    if (typeof o.opacity === "number" && Number.isFinite(o.opacity)) {
      const op = round4(clamp(o.opacity, 0.05, 1));
      if (Math.abs(op - DEFAULT_SPOT_OPACITY) > 1e-4) spot.opacity = op;
    }
    out.push(spot);
  }
  return out;
}

/**
 * Avstand fra punkt (px, py) til et retusjeringsslag (punkt eller linjesegment) i normaliserte koordinater.
 * Brukes av viskelæret for å fjerne merker ved klikk eller sveip.
 */
export function distanceToSpotHeal(spot: SpotHeal, px: number, py: number, aspectW = 1, aspectH = 1): number {
  const ax = spot.x * aspectW;
  const ay = spot.y * aspectH;
  const bx = (spot.x2 ?? spot.x) * aspectW;
  const by = (spot.y2 ?? spot.y) * aspectH;
  const qx = px * aspectW;
  const qy = py * aspectH;
  const bax = bx - ax;
  const bay = by - ay;
  const baLen2 = bax * bax + bay * bay;
  const h = baLen2 > 1e-8 ? clamp(((qx - ax) * bax + (qy - ay) * bay) / baLen2, 0, 1) : 0;
  return Math.hypot(qx - (ax + bax * h), qy - (ay + bay * h));
}
