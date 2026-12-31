// Tonekurve fra punkter (presets): monoton kubisk interpolasjon (Fritsch–Carlson).
// Monoton = ingen «oversving», så kurven aldri snur eller lager bånd.

export type CurvePoint = [number, number];

export const IDENTITY_CURVE: readonly CurvePoint[] = Object.freeze([
  [0, 0],
  [1, 1],
] as CurvePoint[]);

export const MAX_CURVE_POINTS = 16;
export const CURVE_SAMPLES = 256;

/** Sorterer, klemmer til [0, 1], fjerner duplikat-x. Under 2 punkter → identitet. */
export function normalizeCurve(input: unknown): CurvePoint[] {
  if (!Array.isArray(input)) return IDENTITY_CURVE.map((p) => [p[0], p[1]]);
  const pts: CurvePoint[] = [];
  for (const p of input.slice(0, MAX_CURVE_POINTS * 2)) {
    let rawX: unknown;
    let rawY: unknown;
    if (Array.isArray(p) && p.length >= 2) {
      rawX = p[0];
      rawY = p[1];
    } else if (p && typeof p === "object") {
      const obj = p as { x?: unknown; y?: unknown };
      rawX = obj.x;
      rawY = obj.y;
    } else {
      continue;
    }
    const x = Number(rawX);
    const y = Number(rawY);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    pts.push([clamp01(x), clamp01(y)]);
  }
  pts.sort((a, b) => a[0] - b[0]);
  const unique: CurvePoint[] = [];
  for (const p of pts) {
    const last = unique[unique.length - 1];
    if (last && Math.abs(last[0] - p[0]) < 1e-4) last[1] = p[1];
    else unique.push(p);
  }
  if (unique.length < 2) return IDENTITY_CURVE.map((p) => [p[0], p[1]]);
  return unique.slice(0, MAX_CURVE_POINTS);
}

export function isIdentityCurve(points: readonly CurvePoint[]): boolean {
  return points.every(([x, y]) => Math.abs(x - y) < 1e-4) && points.length >= 2;
}

export function curvesEqual(a: readonly CurvePoint[], b: readonly CurvePoint[]): boolean {
  if (isIdentityCurve(a) && isIdentityCurve(b)) return true;
  return a.length === b.length && a.every((p, i) => {
    const q = b[i];
    return q !== undefined && Math.abs(p[0] - q[0]) < 1e-4 && Math.abs(p[1] - q[1]) < 1e-4;
  });
}

/** Evaluerer kurven i `n` jevnt fordelte punkter på [0, 1]. Utenfor endepunktene er kurven flat. */
export function sampleCurve(input: readonly CurvePoint[], n = CURVE_SAMPLES): Float32Array {
  const pts = normalizeCurve(input);
  const k = pts.length;
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);

  // Sekanter og Fritsch–Carlson-tangenter.
  const d: number[] = [];
  for (let i = 0; i < k - 1; i++) d.push((ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!));
  const m: number[] = new Array<number>(k).fill(0);
  m[0] = d[0]!;
  m[k - 1] = d[k - 2]!;
  for (let i = 1; i < k - 1; i++) {
    const a = d[i - 1]!;
    const b = d[i]!;
    m[i] = a * b <= 0 ? 0 : (a + b) / 2;
  }
  for (let i = 0; i < k - 1; i++) {
    const di = d[i]!;
    if (di === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / di;
    const b = m[i + 1]! / di;
    const s = a * a + b * b;
    if (s > 9) {
      const t = 3 / Math.sqrt(s);
      m[i] = t * a * di;
      m[i + 1] = t * b * di;
    }
  }

  const out = new Float32Array(n);
  let seg = 0;
  for (let j = 0; j < n; j++) {
    const x = j / (n - 1);
    if (x <= xs[0]!) {
      out[j] = ys[0]!;
      continue;
    }
    if (x >= xs[k - 1]!) {
      out[j] = ys[k - 1]!;
      continue;
    }
    while (seg < k - 2 && x > xs[seg + 1]!) seg++;
    const x0 = xs[seg]!;
    const h = xs[seg + 1]! - x0;
    const t = (x - x0) / h;
    const t2 = t * t;
    const t3 = t2 * t;
    const y =
      (2 * t3 - 3 * t2 + 1) * ys[seg]! +
      (t3 - 2 * t2 + t) * h * m[seg]! +
      (-2 * t3 + 3 * t2) * ys[seg + 1]! +
      (t3 - t2) * h * m[seg + 1]!;
    out[j] = clamp01(y);
  }
  return out;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}
