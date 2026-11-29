// Geometri for beskjæring og retting (trinn 10).
//
// Rekkefølge fra kildebildet til det du ser:
//   kilde → 90°-rotasjon (rotation) → speilvending (flipH) → finvinkel (angle) → utsnitt (crop)
//
// «Rammen» er bildet etter 90°-rotasjonen (fw × fh). Finvinkelen roterer bildet rundt rammens
// senter (positiv = med klokka). Utsnittet er et akserettet rektangel i rammen, lagret normalisert
// (0–1), og må alltid ligge helt inne i det roterte bildet (ingen tomme hjørner).
//
// Pipelinen får en affin avbildning fra utdata-piksler til kildepiksler, så alle shadere
// (også eksport) bruker nøyaktig samme geometri.

export interface GeometrySettings {
  cropLeft: number;
  cropTop: number;
  cropWidth: number;
  cropHeight: number;
  /** Grader, −45…45, positiv = med klokka. */
  angle: number;
  /** Kvarte omdreininger med klokka, 0–3. */
  rotation: number;
  /** 1 = speilvendt horisontalt (i rammen). */
  flipH: number;
}

/** [a, b, c, d, e, f]: x' = a·x + b·y + c, y' = d·x + e·y + f */
export type Affine = [number, number, number, number, number, number];

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Geometry {
  /** Størrelsen på det ferdige utsnittet (piksler i forhåndsvisningen/eksporten). */
  outW: number;
  outH: number;
  /** Rammen (etter 90°-rotasjon). */
  frameW: number;
  frameH: number;
  /** Utdata-piksel → kildepiksel. */
  m: Affine;
}

export const MAX_ANGLE = 45;
const EPS = 1e-3;
const IDENTITY: Affine = [1, 0, 0, 0, 1, 0];

export function quarterTurns(rotation: number): number {
  if (!Number.isFinite(rotation)) return 0;
  return ((Math.round(rotation) % 4) + 4) % 4;
}

export function frameSize(g: GeometrySettings, srcW: number, srcH: number): { w: number; h: number } {
  return quarterTurns(g.rotation) % 2 === 1 ? { w: srcH, h: srcW } : { w: srcW, h: srcH };
}

export function cropRect(g: GeometrySettings, fw: number, fh: number): Rect {
  return { x: g.cropLeft * fw, y: g.cropTop * fh, w: g.cropWidth * fw, h: g.cropHeight * fh };
}

export function rectToCrop(
  r: Rect,
  fw: number,
  fh: number,
): Pick<GeometrySettings, "cropLeft" | "cropTop" | "cropWidth" | "cropHeight"> {
  const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));
  return {
    cropLeft: clamp01(r.x / fw),
    cropTop: clamp01(r.y / fh),
    cropWidth: clamp01(r.w / fw),
    cropHeight: clamp01(r.h / fh),
  };
}

/** a ∘ b (b brukes først). */
export function compose(a: Affine, b: Affine): Affine {
  return [
    a[0] * b[0] + a[1] * b[3],
    a[0] * b[1] + a[1] * b[4],
    a[0] * b[2] + a[1] * b[5] + a[2],
    a[3] * b[0] + a[4] * b[3],
    a[3] * b[1] + a[4] * b[4],
    a[3] * b[2] + a[4] * b[5] + a[5],
  ];
}

export function mapPoint(m: Affine, x: number, y: number): [number, number] {
  return [m[0] * x + m[1] * y + m[2], m[3] * x + m[4] * y + m[5]];
}

/**
 * Geometri for et kildebilde på srcW × srcH. `fullFrame` = vis hele rammen (beskjæringsmodus),
 * der områder utenfor det roterte bildet blir bakgrunn.
 */
export function geometryFor(g: GeometrySettings, srcW: number, srcH: number, fullFrame = false): Geometry {
  const q = quarterTurns(g.rotation);
  const { w: fw, h: fh } = frameSize(g, srcW, srcH);
  const r = fullFrame ? { x: 0, y: 0, w: fw, h: fh } : cropRect(g, fw, fh);
  const outW = Math.max(1, Math.round(r.w));
  const outH = Math.max(1, Math.round(r.h));

  // 1. Utdata → visning (utsnittets hjørne)
  const t1: Affine = [1, 0, r.x, 0, 1, r.y];
  // 2. Visning → urotert ramme: u = Rᵀ(p − C) + C, R = rotasjon med klokka (y peker ned)
  const a = ((Number.isFinite(g.angle) ? g.angle : 0) * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const cx = fw / 2;
  const cy = fh / 2;
  const t2: Affine = [c, s, cx - c * cx - s * cy, -s, c, cy + s * cx - c * cy];
  // 3. Speilvending i rammen
  const t3: Affine = g.flipH ? [-1, 0, fw, 0, 1, 0] : IDENTITY;
  // 4. Ramme → kilde (omvendt 90°-rotasjon med klokka)
  const t4: Affine =
    q === 1 ? [0, 1, 0, -1, 0, srcH] : q === 2 ? [-1, 0, srcW, 0, -1, srcH] : q === 3 ? [0, -1, srcW, 1, 0, 0] : IDENTITY;

  return { outW, outH, frameW: fw, frameH: fh, m: compose(t4, compose(t3, compose(t2, t1))) };
}

// ---------- Begrensning: utsnittet skal ligge inne i det roterte bildet ----------

export function isInside(r: Rect, fw: number, fh: number, angle: number): boolean {
  if (!(r.w >= 0 && r.h >= 0)) return false;
  if (r.x < -EPS || r.y < -EPS || r.x + r.w > fw + EPS || r.y + r.h > fh + EPS) return false;
  const a = (angle * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  const cx = fw / 2;
  const cy = fh / 2;
  const corners: [number, number][] = [
    [r.x, r.y],
    [r.x + r.w, r.y],
    [r.x, r.y + r.h],
    [r.x + r.w, r.y + r.h],
  ];
  for (const [px, py] of corners) {
    const dx = px - cx;
    const dy = py - cy;
    const ux = c * dx + s * dy;
    const uy = -s * dx + c * dy;
    if (Math.abs(ux) > cx + EPS || Math.abs(uy) > cy + EPS) return false;
  }
  return true;
}

/** Største sentrerte utsnitt med gitt sideforhold (b/h) som får plass i det roterte bildet. */
export function maxCentered(fw: number, fh: number, angle: number, aspect: number): Rect {
  const ratio = Number.isFinite(aspect) && aspect > 0 ? aspect : fw / fh;
  const a = Math.abs((angle * Math.PI) / 180);
  const c = Math.cos(a);
  const s = Math.sin(a);
  let h = Math.min(fw / (ratio * c + s), fh / (ratio * s + c), fh, fw / ratio);
  h *= 1 - 1e-7; // litt margin mot avrundingsfeil
  const w = h * ratio;
  return { x: (fw - w) / 2, y: (fh - h) / 2, w, h };
}

function lerpRect(a: Rect, b: Rect, t: number): Rect {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t, w: a.w + (b.w - a.w) * t, h: a.h + (b.h - a.h) * t };
}

/** Krymper utsnittet rundt sitt eget senter (og flytter senteret inn om nødvendig) til det passer. */
export function fitInside(r: Rect, fw: number, fh: number, angle: number): Rect {
  let cx = r.x + r.w / 2;
  let cy = r.y + r.h / 2;
  const at = (k: number, px: number, py: number): Rect => ({
    x: px - (k * r.w) / 2,
    y: py - (k * r.h) / 2,
    w: k * r.w,
    h: k * r.h,
  });
  if (!isInside(at(0, cx, cy), fw, fh, angle)) {
    let lo = 0;
    let hi = 1;
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2;
      const px = cx + (fw / 2 - cx) * mid;
      const py = cy + (fh / 2 - cy) * mid;
      if (isInside(at(0, px, py), fw, fh, angle)) hi = mid;
      else lo = mid;
    }
    cx += (fw / 2 - cx) * hi;
    cy += (fh / 2 - cy) * hi;
  }
  if (isInside(at(1, cx, cy), fw, fh, angle)) return at(1, cx, cy);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 30; i++) {
    const mid = (lo + hi) / 2;
    if (isInside(at(mid, cx, cy), fw, fh, angle)) lo = mid;
    else hi = mid;
  }
  return at(lo, cx, cy);
}

/** Går fra `from` (gyldig) mot `to` så langt det går uten å forlate bildet. */
export function constrainRect(from: Rect, to: Rect, fw: number, fh: number, angle: number): Rect {
  if (isInside(to, fw, fh, angle)) return to;
  if (!isInside(from, fw, fh, angle)) return fitInside(to, fw, fh, angle);
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const mid = (lo + hi) / 2;
    if (isInside(lerpRect(from, to, mid), fw, fh, angle)) lo = mid;
    else hi = mid;
  }
  return lerpRect(from, to, lo);
}

/** Er utsnittet det automatiske (største sentrerte for vinkelen)? Da følger det med når vinkelen endres. */
export function isAutoCrop(r: Rect, fw: number, fh: number, angle: number): boolean {
  if (r.h <= 0) return false;
  const m = maxCentered(fw, fh, angle, r.w / r.h);
  const tol = Math.max(1, 0.002 * Math.max(fw, fh));
  return Math.abs(r.x - m.x) < tol && Math.abs(r.y - m.y) < tol && Math.abs(r.w - m.w) < tol && Math.abs(r.h - m.h) < tol;
}

// ---------- 90°-rotasjon og speilvending (utsnittet følger med) ----------

export function rotateQuarter(g: GeometrySettings, dir: 1 | -1): Partial<GeometrySettings> {
  const q = quarterTurns(g.rotation);
  const { cropLeft: l, cropTop: t, cropWidth: w, cropHeight: h } = g;
  if (dir === 1) return { rotation: (q + 1) % 4, cropLeft: 1 - t - h, cropTop: l, cropWidth: h, cropHeight: w };
  return { rotation: (q + 3) % 4, cropLeft: t, cropTop: 1 - l - w, cropWidth: h, cropHeight: w };
}

export function mirrorCrop(g: GeometrySettings): Partial<GeometrySettings> {
  return { flipH: g.flipH ? 0 : 1, angle: 0 - g.angle, cropLeft: 1 - g.cropLeft - g.cropWidth };
}

/** Vinkel som gjør en tegnet linje vannrett (eller loddrett hvis den er brattere enn 45°). */
export function levelAngle(current: number, dx: number, dy: number): number {
  let phi = (Math.atan2(dy, dx) * 180) / Math.PI;
  if (phi > 90) phi -= 180;
  if (phi <= -90) phi += 180;
  if (Math.abs(phi) > 45) phi -= Math.sign(phi) * 90;
  return clampAngle(current - phi);
}

export function clampAngle(a: number): number {
  if (!Number.isFinite(a)) return 0;
  return Math.round(Math.min(MAX_ANGLE, Math.max(-MAX_ANGLE, a)) * 100) / 100;
}

/** Retter opp ugyldige verdier (f.eks. fra en håndredigert sidecar). Endrer objektet. */
export function sanitizeGeometry(g: GeometrySettings): void {
  g.rotation = quarterTurns(g.rotation);
  g.flipH = g.flipH ? 1 : 0;
  g.angle = clampAngle(g.angle);
  const min = 0.005;
  const vals = [g.cropLeft, g.cropTop, g.cropWidth, g.cropHeight];
  if (!vals.every(Number.isFinite) || g.cropWidth < min || g.cropHeight < min) {
    g.cropLeft = 0;
    g.cropTop = 0;
    g.cropWidth = 1;
    g.cropHeight = 1;
    return;
  }
  g.cropLeft = Math.min(1 - min, Math.max(0, g.cropLeft));
  g.cropTop = Math.min(1 - min, Math.max(0, g.cropTop));
  g.cropWidth = Math.min(g.cropWidth, 1 - g.cropLeft);
  g.cropHeight = Math.min(g.cropHeight, 1 - g.cropTop);
}
