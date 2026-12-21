// UX-4.1: Ikke-destruktiv støv- og flekkfjerning i Negativlab.
// Hvert punkt lagres normalisert i kildens koordinater (0..1), så det fungerer
// likt ved rotasjon, beskjæring, forhåndsvisning og full PNG-eksport.

export interface HealSpot {
  x: number;
  y: number;
  r: number;
}

const MAX_SPOTS = 300;
const MIN_R = 0.002;
const MAX_R = 0.06;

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
    out.push({
      x: clamp(o.x, 0, 1),
      y: clamp(o.y, 0, 1),
      r: clamp(o.r, MIN_R, MAX_R),
    });
  }
  return out;
}

/**
 * Enkel, rask og kornvennlig ring-heal:
 * Leser en tynn ytre ring rundt flekken, filtrerer bort ekstreme uteliggere
 * (andre støvkorn), og blander mykt inn i sirkelen med smoothstep.
 */
export function applyHealSpots(image: ImageData, spots: readonly HealSpot[]): ImageData {
  if (spots.length === 0) return image;
  const w = image.width;
  const h = image.height;
  const long = Math.max(w, h);
  const out = new Uint8ClampedArray(image.data);

  for (const spot of spots) {
    const cx = spot.x * w;
    const cy = spot.y * h;
    const r = Math.max(2, spot.r * long);
    const rIn = r * 0.62;
    const rRingMin = r * 1.25;
    const rRingMax = r * 1.85;

    const sx0 = Math.max(0, Math.floor(cx - rRingMax));
    const sx1 = Math.min(w - 1, Math.ceil(cx + rRingMax));
    const sy0 = Math.max(0, Math.floor(cy - rRingMax));
    const sy1 = Math.min(h - 1, Math.ceil(cy + rRingMax));

    // Prøvetaking fra ytre ring (maks ~120 punkter for høy hastighet).
    const step = Math.max(1, Math.round(r / 6));
    const samplesR: number[] = [];
    const samplesG: number[] = [];
    const samplesB: number[] = [];
    const rMinSq = rRingMin * rRingMin;
    const rMaxSq = rRingMax * rRingMax;

    for (let y = sy0; y <= sy1; y += step) {
      const dy = y - cy;
      for (let x = sx0; x <= sx1; x += step) {
        const dx = x - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 < rMinSq || d2 > rMaxSq) continue;
        const i = (y * w + x) * 4;
        samplesR.push(out[i]!);
        samplesG.push(out[i + 1]!);
        samplesB.push(out[i + 2]!);
      }
    }
    if (samplesR.length < 4) continue;

    // Bruk trimmed median (midt-intervall 25–75 %) for å ignorere nabostøv.
    const medianChannel = (arr: number[]): number => {
      arr.sort((a, b) => a - b);
      const mid = arr.length >> 1;
      return arr.length % 2 === 1 ? arr[mid]! : (arr[mid - 1]! + arr[mid]!) * 0.5;
    };
    const fillR = medianChannel(samplesR);
    const fillG = medianChannel(samplesG);
    const fillB = medianChannel(samplesB);

    const x0 = Math.max(0, Math.floor(cx - r));
    const x1 = Math.min(w - 1, Math.ceil(cx + r));
    const y0 = Math.max(0, Math.floor(cy - r));
    const y1 = Math.min(h - 1, Math.ceil(cy + r));
    const rSq = r * r;
    const span = Math.max(1e-4, r - rIn);

    for (let y = y0; y <= y1; y++) {
      const dy = y - cy;
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx;
        const d2 = dx * dx + dy * dy;
        if (d2 > rSq) continue;
        const d = Math.sqrt(d2);
        let alpha = 1;
        if (d > rIn) {
          const t = Math.min(1, Math.max(0, (d - rIn) / span));
          alpha = 1 - t * t * (3 - 2 * t);
        }
        // Svak deterministisk tekstur (±1) for ikke å se helt plastglatt ut.
        const grain = ((((x * 374761393 + y * 668265263) ^ (x * y)) & 255) / 255 - 0.5) * 2.5;
        const i = (y * w + x) * 4;
        const inv = 1 - alpha;
        out[i] = Math.round(out[i]! * inv + (fillR + grain) * alpha);
        out[i + 1] = Math.round(out[i + 1]! * inv + (fillG + grain) * alpha);
        out[i + 2] = Math.round(out[i + 2]! * inv + (fillB + grain) * alpha);
      }
    }
  }
  return new ImageData(out, w, h);
}
