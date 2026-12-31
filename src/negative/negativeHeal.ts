// UX-4.1 / Retusjering v2: Ikke-destruktiv støv-, flekk- og ripefjerning i Negativ.
// Hvert punkt/strøk lagres normalisert i kildens koordinater (0..1), så det fungerer
// likt ved rotasjon, beskjæring, forhåndsvisning og full PNG-eksport.
// Støtter:
//   - 'heal':   kornvennlig ring-heal (punkt eller vinkelrett langs ripe/hår)
//   - 'clone':  direkte pikselkopi fra valgt kilde (sx, sy)
//   - 'patch':  tekstur fra kilde (sx, sy), lys-/fargetilpasset til målets omgivelser
//   - 'redeye': demper blits-rødt i pupill til mørk nøytral pupilltone, skåner gjenskinn/hud

export type HealMode = 'heal' | 'clone' | 'patch' | 'redeye';

export interface HealSpot {
  x: number;
  y: number;
  r: number;
  x2?: number;
  y2?: number;
  mode?: HealMode;
  sx?: number;
  sy?: number;
  feather?: number;
  opacity?: number;
}

const MAX_SPOTS = 300;
const MIN_R = 0.002;
const MAX_R = 0.06;
export const DEFAULT_HEAL_FEATHER = 0.58;
export const DEFAULT_HEAL_OPACITY = 1;

const clamp = (v: number, lo: number, hi: number): number =>
  Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : lo;

export function sanitizeHealSpots(input: unknown): HealSpot[] {
  if (!Array.isArray(input)) return [];
  const out: HealSpot[] = [];
  for (const item of input) {
    if (out.length >= MAX_SPOTS) break;
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (typeof o.x !== 'number' || typeof o.y !== 'number' || typeof o.r !== 'number') continue;
    if (!Number.isFinite(o.x) || !Number.isFinite(o.y) || !Number.isFinite(o.r)) continue;
    const spot: HealSpot = {
      x: clamp(o.x, 0, 1),
      y: clamp(o.y, 0, 1),
      r: clamp(o.r, MIN_R, MAX_R),
    };
    if (typeof o.x2 === 'number' && typeof o.y2 === 'number' && Number.isFinite(o.x2) && Number.isFinite(o.y2)) {
      spot.x2 = clamp(o.x2, 0, 1);
      spot.y2 = clamp(o.y2, 0, 1);
    }
    if (o.mode === 'clone' || o.mode === 'patch' || o.mode === 'redeye') spot.mode = o.mode;
    if (typeof o.sx === 'number' && typeof o.sy === 'number' && Number.isFinite(o.sx) && Number.isFinite(o.sy)) {
      spot.sx = clamp(o.sx, 0, 1);
      spot.sy = clamp(o.sy, 0, 1);
    }
    if (typeof o.feather === 'number' && Number.isFinite(o.feather)) {
      spot.feather = clamp(o.feather, 0, 1);
    }
    if (typeof o.opacity === 'number' && Number.isFinite(o.opacity)) {
      spot.opacity = clamp(o.opacity, 0.05, 1);
    }
    out.push(spot);
  }
  return out;
}

export function distanceToHealSpot(spot: HealSpot, px: number, py: number, aspectW = 1, aspectH = 1): number {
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

function medianChannel(arr: number[]): number {
  arr.sort((a, b) => a - b);
  const mid = arr.length >> 1;
  return arr.length % 2 === 1 ? arr[mid]! : (arr[mid - 1]! + arr[mid]!) * 0.5;
}

function sampleRingMedian(
  data: Uint8ClampedArray,
  w: number,
  h: number,
  cx: number,
  cy: number,
  r: number,
  isLine: boolean,
  tx: number,
  ty: number,
): [number, number, number] | null {
  const rRingMin = r * 1.25;
  const rRingMax = r * 1.85;
  const samplesR: number[] = [];
  const samplesG: number[] = [];
  const samplesB: number[] = [];
  if (isLine) {
    // Prøv vinkelrett på ripen/håret så selve ripen ikke tas med.
    const px = -ty;
    const py = tx;
    for (let k = 0; k < 12; k++) {
      const sgn = k < 6 ? 1 : -1;
      const off = ((k % 6) - 2.5) * 0.38;
      const dx = px * sgn + tx * off;
      const dy = py * sgn + ty * off;
      const dLen = Math.hypot(dx, dy) || 1;
      for (const mul of [1.45, 1.9]) {
        const sx = Math.min(w - 1, Math.max(0, Math.round(cx + (dx / dLen) * r * mul)));
        const sy = Math.min(h - 1, Math.max(0, Math.round(cy + (dy / dLen) * r * mul)));
        const i = (sy * w + sx) * 4;
        samplesR.push(data[i]!);
        samplesG.push(data[i + 1]!);
        samplesB.push(data[i + 2]!);
      }
    }
  } else {
    const sx0 = Math.max(0, Math.floor(cx - rRingMax));
    const sx1 = Math.min(w - 1, Math.ceil(cx + rRingMax));
    const sy0 = Math.max(0, Math.floor(cy - rRingMax));
    const sy1 = Math.min(h - 1, Math.ceil(cy + rRingMax));
    const step = Math.max(1, Math.round(r / 6));
    const rMinSq = rRingMin * rRingMin;
    const rMaxSq = rRingMax * rRingMax;
    for (let y = sy0; y <= sy1; y += step) {
      const dy = y - cy;
      for (let x = sx0; x <= sx1; x += step) {
        const dx = x - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 < rMinSq || d2 > rMaxSq) continue;
        const i = (y * w + x) * 4;
        samplesR.push(data[i]!);
        samplesG.push(data[i + 1]!);
        samplesB.push(data[i + 2]!);
      }
    }
  }
  if (samplesR.length < 4) return null;
  return [medianChannel(samplesR), medianChannel(samplesG), medianChannel(samplesB)];
}

const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const u = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return u * u * (3 - 2 * u);
};

/**
 * Kornvennlig retusjering for Negativ: heal (auto-ring / ripe), clone, patch og fjerning av røde øyne.
 */
export function applyHealSpots(image: ImageData, spots: readonly HealSpot[]): ImageData {
  if (spots.length === 0) return image;
  const w = image.width;
  const h = image.height;
  const long = Math.max(w, h);
  const needsSrcSnapshot = spots.some((s) => (s.mode === 'clone' || s.mode === 'patch') && s.sx !== undefined && s.sy !== undefined);
  const src = needsSrcSnapshot ? new Uint8ClampedArray(image.data) : image.data;
  const out = new Uint8ClampedArray(image.data);

  for (const spot of spots) {
    const ax = spot.x * w;
    const ay = spot.y * h;
    const bx = (spot.x2 ?? spot.x) * w;
    const by = (spot.y2 ?? spot.y) * h;
    const bax = bx - ax;
    const bay = by - ay;
    const baLen2 = bax * bax + bay * bay;
    const baLen = Math.sqrt(baLen2);
    const isLine = baLen > 2;
    const tx = isLine ? bax / baLen : 1;
    const ty = isLine ? bay / baLen : 0;

    const r = Math.max(2, spot.r * long);
    const feather = spot.feather ?? DEFAULT_HEAL_FEATHER;
    const opacity = spot.opacity ?? DEFAULT_HEAL_OPACITY;
    const rIn = r * (0.96 - feather * 0.91);
    const span = Math.max(1e-4, r - rIn);
    const mode = spot.mode ?? 'heal';
    const hasSrc = (mode === 'clone' || mode === 'patch') && spot.sx !== undefined && spot.sy !== undefined;
    const offX = hasSrc ? spot.sx! * w - ax : 0;
    const offY = hasSrc ? spot.sy! * h - ay : 0;

    const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - r));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(ax, bx) + r));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by) - r));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(ay, by) + r));
    const rSq = r * r;

    // For ren punkt-heal eller patch kan vi beregne medianen én gang for høy hastighet.
    const pointMed = !isLine && (mode === 'heal' || (mode === 'patch' && hasSrc))
      ? sampleRingMedian(out, w, h, ax, ay, r, false, 1, 0)
      : null;
    const srcPointMed = !isLine && mode === 'patch' && hasSrc
      ? sampleRingMedian(src, w, h, ax + offX, ay + offY, r, false, 1, 0)
      : null;

    if (!isLine && mode === 'heal' && !pointMed) continue;

    // For linjestrøk (riper): sample i noen få steg langs linja og interpoler.
    const lineSamples = isLine && (mode === 'heal' || (mode === 'patch' && hasSrc)) ? 5 : 0;
    const lineMeds: Array<[number, number, number] | null> = [];
    const lineSrcMeds: Array<[number, number, number] | null> = [];
    if (lineSamples > 0) {
      for (let k = 0; k < lineSamples; k++) {
        const u = k / (lineSamples - 1);
        const cx = ax + bax * u;
        const cy = ay + bay * u;
        lineMeds.push(sampleRingMedian(out, w, h, cx, cy, r, true, tx, ty));
        if (mode === 'patch' && hasSrc) {
          lineSrcMeds.push(sampleRingMedian(src, w, h, cx + offX, cy + offY, r, true, tx, ty));
        }
      }
    }

    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const u = baLen2 > 1e-4 ? clamp(((x - ax) * bax + (y - ay) * bay) / baLen2, 0, 1) : 0;
        const cx = ax + bax * u;
        const cy = ay + bay * u;
        const dx = x - cx;
        const dy = y - cy;
        const d2 = dx * dx + dy * dy;
        if (d2 > rSq) continue;
        const d = Math.sqrt(d2);
        let alpha = 1;
        if (d > rIn) {
          const tt = Math.min(1, Math.max(0, (d - rIn) / span));
          alpha = 1 - tt * tt * (3 - 2 * tt);
        }
        alpha *= opacity;
        const i = (y * w + x) * 4;
        let fillR: number;
        let fillG: number;
        let fillB: number;

        if (mode === 'redeye') {
          const pr = out[i]! / 255;
          const pg = out[i + 1]! / 255;
          const pb = out[i + 2]! / 255;
          const bgAvg = 0.5 * (pg + pb);
          const bgMax = Math.max(pg, pb);
          const ratio = pr / Math.max(bgAvg, 0.008);
          const gRatio = pr / Math.max(pg, 0.008);
          const excess = (pr - bgMax) / Math.max(pr, 0.02);
          const neutralGb = 1 - smoothstep(0.14, 0.34, Math.max(0, pg - pb) / Math.max(pr - pb, 0.02));
          const minCh = Math.min(pr, pg, pb);
          const catchlightGuard = 1 - smoothstep(0.72, 0.92, minCh);
          const redMask =
            smoothstep(1.38, 2.05, ratio) *
            smoothstep(1.28, 1.85, gRatio) *
            smoothstep(0.16, 0.40, excess) *
            (0.25 + 0.75 * neutralGb) *
            catchlightGuard;
          if (redMask <= 1e-4) continue;
          const effAlpha = alpha * redMask;
          const invRed = 1 - effAlpha;
          const gVal = out[i + 1]!;
          const bVal = out[i + 2]!;
          const pupilLum = Math.min(gVal, bVal) * 0.55 + (gVal + bVal) * 0.14;
          out[i] = Math.round(out[i]! * invRed + pupilLum * 0.94 * effAlpha);
          out[i + 1] = Math.round(gVal * invRed + Math.min(gVal, pupilLum * 1.06) * effAlpha);
          out[i + 2] = Math.round(bVal * invRed + Math.min(bVal, pupilLum * 1.06) * effAlpha);
          continue;
        }

        if (mode === 'clone' && hasSrc) {
          const sx = Math.min(w - 1, Math.max(0, Math.round(x + offX)));
          const sy = Math.min(h - 1, Math.max(0, Math.round(y + offY)));
          const si = (sy * w + sx) * 4;
          fillR = src[si]!;
          fillG = src[si + 1]!;
          fillB = src[si + 2]!;
        } else if (mode === 'patch' && hasSrc) {
          const sx = Math.min(w - 1, Math.max(0, Math.round(x + offX)));
          const sy = Math.min(h - 1, Math.max(0, Math.round(y + offY)));
          const si = (sy * w + sx) * 4;
          const idx = isLine ? Math.min(lineSamples - 1, Math.round(u * (lineSamples - 1))) : 0;
          const dm = isLine ? lineMeds[idx] : pointMed;
          const sm = isLine ? lineSrcMeds[idx] : srcPointMed;
          const dR = dm && sm ? dm[0] - sm[0] : 0;
          const dG = dm && sm ? dm[1] - sm[1] : 0;
          const dB = dm && sm ? dm[2] - sm[2] : 0;
          fillR = Math.min(255, Math.max(0, src[si]! + dR));
          fillG = Math.min(255, Math.max(0, src[si + 1]! + dG));
          fillB = Math.min(255, Math.max(0, src[si + 2]! + dB));
        } else {
          const idx = isLine ? Math.min(lineSamples - 1, Math.round(u * (lineSamples - 1))) : 0;
          const m = isLine ? lineMeds[idx] : pointMed;
          if (!m) continue;
          const grain = ((((x * 374761393 + y * 668265263) ^ (x * y)) & 255) / 255 - 0.5) * 2.5;
          fillR = m[0] + grain;
          fillG = m[1] + grain;
          fillB = m[2] + grain;
        }

        const inv = 1 - alpha;
        out[i] = Math.round(out[i]! * inv + fillR * alpha);
        out[i + 1] = Math.round(out[i + 1]! * inv + fillG * alpha);
        out[i + 2] = Math.round(out[i + 2]! * inv + fillB * alpha);
      }
    }
  }
  return new ImageData(out, w, h);
}
