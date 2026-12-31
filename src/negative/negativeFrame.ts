// Pure-TS full-angle (0–360° mod 90°) film-frame & strip detector with sprocket exclusion,
// convex hull + rotating calipers OBB, deterministic 4-edge RANSAC quad fitting, and memoization.
// Zero ML dependencies; never performs blind 180° content flips.

export type Point2D = { x: number; y: number };
export type FrameQuality = 'good' | 'weak' | 'none';
export type FrameBorderMode = 'borderless' | 'thin-border' | 'full-border';

export type FrameResult = {
  /** Axis-aligned frame rect in full source pixels (equals inner frame rect when angle ≈ 0). */
  x: number;
  y: number;
  w: number;
  h: number;
  /** Straighten correction angle in degrees, (-45°, +45], matching drawGeometry() CW rotation. */
  angle: number;
  /** Deterministic evidence score [0..1] based on geometry, edge support, and contrast. */
  confidence: number;
  /** Honest categorical quality flag. */
  quality?: FrameQuality;
  stripFound?: boolean;
  frameFound?: boolean;
  /** Number of outer border sides (0..4) showing consistent background/rebate support. */
  borderSides?: number;
  sprocketsDetected?: boolean;
  /** Unclamped oriented bounding box of the detected exposed frame in source pixels. */
  obb?: { cx: number; cy: number; w: number; h: number; angleDeg: number };
  /** 4 ordered corners [TL, TR, BR, BL] of the exposed frame in source pixels. */
  corners?: [Point2D, Point2D, Point2D, Point2D];
  /** 4 ordered corners [TL, TR, BR, BL] of the outer film strip (when strip > inner frame). */
  stripCorners?: [Point2D, Point2D, Point2D, Point2D];
  /** Max angle deviation between opposite frame edges (degrees); > 1.5° suggests perspective skew. */
  perspectiveSkewDeg?: number;
  /** Oriented aspect ratio (>= 1). */
  aspect?: number;
  /** Component area / OBB area. */
  fillRatio?: number;
  /** Per-side RANSAC inlier fraction [left, right, top, bottom]. */
  edgeInlierFrac?: [number, number, number, number];
  /** Median perpendicular edge contrast across detected sides (0..255). */
  edgeContrast?: number;
  /** Machine-readable diagnostic reasons. */
  reasons?: string[];
};

type CacheEntry = { width: number; height: number; sig: number; result: FrameResult | null };
const frameCache = new WeakMap<Uint8ClampedArray, CacheEntry>();

function bufferSignature(d: Uint8ClampedArray, w: number, h: number): number {
  let hash = 2166136261 ^ w ^ (h << 16);
  const step = Math.max(4, Math.floor(d.length / 64) & ~3);
  for (let i = 0; i < d.length; i += step) {
    hash ^= d[i];
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function median(values: number[]): number {
  if (!values.length) return 0;
  const a = [...values].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 === 1 ? a[m] : (a[m - 1] + a[m]) * 0.5;
}

function percentile(sorted: readonly number[], p: number): number {
  if (!sorted.length) return 0;
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.round((sorted.length - 1) * p)));
  return sorted[idx];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function foldAngle45(deg: number): number {
  let a = ((deg % 90) + 90) % 90;
  if (a > 45) a -= 90;
  return a === 0 ? 0 : a;
}

/** Deterministic box/area downsample to maxDim keeping RGB + alpha. */
function downsampleRgbBox(
  src: Uint8ClampedArray,
  sw: number,
  sh: number,
  maxDim: number,
): { p: Uint8Array; cw: number; ch: number } {
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const cw = Math.max(40, Math.round(sw * scale));
  const ch = Math.max(40, Math.round(sh * scale));
  const p = new Uint8Array(cw * ch * 4);
  const rx = sw / cw;
  const ry = sh / ch;
  for (let dy = 0; dy < ch; dy++) {
    const y0 = Math.floor(dy * ry);
    const y1 = Math.min(sh, Math.max(y0 + 1, Math.ceil((dy + 1) * ry)));
    for (let dx = 0; dx < cw; dx++) {
      const x0 = Math.floor(dx * rx);
      const x1 = Math.min(sw, Math.max(x0 + 1, Math.ceil((dx + 1) * rx)));
      let sr = 0, sg = 0, sb = 0, sa = 0, cnt = 0;
      for (let sy = y0; sy < y1; sy++) {
        let si = (sy * sw + x0) * 4;
        for (let sx = x0; sx < x1; sx++, si += 4) {
          sr += src[si];
          sg += src[si + 1];
          sb += src[si + 2];
          sa += src[si + 3];
          cnt++;
        }
      }
      const di = (dy * cw + dx) * 4;
      const inv = cnt > 0 ? 1 / cnt : 0;
      p[di] = Math.round(sr * inv);
      p[di + 1] = Math.round(sg * inv);
      p[di + 2] = Math.round(sb * inv);
      p[di + 3] = Math.round(sa * inv);
    }
  }
  return { p, cw, ch };
}

/** Light 3x3 separable blur on RGB channels to suppress film grain and pixel-grid aliasing. */
function smoothRgb3x3(src: Uint8Array, w: number, h: number): Uint8Array {
  const tmp = new Uint8Array(w * h * 4);
  const dst = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const di = (y * w + x) * 4;
      const xm = Math.max(0, x - 1);
      const xp = Math.min(w - 1, x + 1);
      const il = (y * w + xm) * 4;
      const ir = (y * w + xp) * 4;
      tmp[di] = (src[il] + 2 * src[di] + src[ir]) >> 2;
      tmp[di + 1] = (src[il + 1] + 2 * src[di + 1] + src[ir + 1]) >> 2;
      tmp[di + 2] = (src[il + 2] + 2 * src[di + 2] + src[ir + 2]) >> 2;
      tmp[di + 3] = src[di + 3];
    }
  }
  for (let y = 0; y < h; y++) {
    const ym = Math.max(0, y - 1);
    const yp = Math.min(h - 1, y + 1);
    for (let x = 0; x < w; x++) {
      const di = (y * w + x) * 4;
      const it = (ym * w + x) * 4;
      const ib = (yp * w + x) * 4;
      dst[di] = (tmp[it] + 2 * tmp[di] + tmp[ib]) >> 2;
      dst[di + 1] = (tmp[it + 1] + 2 * tmp[di + 1] + tmp[ib + 1]) >> 2;
      dst[di + 2] = (tmp[it + 2] + 2 * tmp[di + 2] + tmp[ib + 2]) >> 2;
      dst[di + 3] = tmp[di + 3];
    }
  }
  return dst;
}

/** Andrew's monotone chain convex hull (returns CCW vertices). */
function convexHull(pts: Point2D[]): Point2D[] {
  if (pts.length <= 3) return pts;
  const sorted = [...pts].sort((a, b) => (a.x !== b.x ? a.x - b.x : a.y - b.y));
  const cross = (o: Point2D, a: Point2D, b: Point2D) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point2D[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point2D[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

interface Obb {
  cx: number;
  cy: number;
  w: number;
  h: number;
  /** Orientation angle of the `w` axis in degrees, folded into (-45°, +45]. */
  angleDeg: number;
  area: number;
  corners: [Point2D, Point2D, Point2D, Point2D];
}

/** Minimum-area oriented bounding box from a convex hull (exact edge-aligned search, O(H^2)). */
function minAreaObb(hull: Point2D[]): Obb {
  if (hull.length < 3) {
    const p = hull[0] ?? { x: 0, y: 0 };
    return { cx: p.x, cy: p.y, w: 1, h: 1, angleDeg: 0, area: 1, corners: [p, p, p, p] };
  }
  let bestArea = Infinity;
  let bestUx = 1, bestUy = 0;
  let bestMinU = 0, bestMaxU = 0, bestMinV = 0, bestMaxV = 0;

  for (let i = 0; i < hull.length; i++) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 1e-6) continue;
    const ux = dx / len;
    const uy = dy / len;
    const vx = -uy;
    const vy = ux;
    let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
    for (let j = 0; j < hull.length; j++) {
      const p = hull[j];
      const pu = p.x * ux + p.y * uy;
      const pv = p.x * vx + p.y * vy;
      if (pu < minU) minU = pu;
      if (pu > maxU) maxU = pu;
      if (pv < minV) minV = pv;
      if (pv > maxV) maxV = pv;
    }
    const area = (maxU - minU) * (maxV - minV);
    if (area < bestArea) {
      bestArea = area;
      bestUx = ux; bestUy = uy;
      bestMinU = minU; bestMaxU = maxU;
      bestMinV = minV; bestMaxV = maxV;
    }
  }

  // Canonicalize axes so the primary `w` axis lies in (-45°, +45].
  let ux = bestUx, uy = bestUy;
  let minU = bestMinU, maxU = bestMaxU;
  let minV = bestMinV, maxV = bestMaxV;
  const rawAngle = Math.atan2(uy, ux) * (180 / Math.PI);
  const folded = foldAngle45(rawAngle);
  // Rotate basis by a multiple of 90° so u-axis aligns with `folded`.
  const rad = (folded * Math.PI) / 180;
  ux = Math.cos(rad);
  uy = Math.sin(rad);
  const vx = -uy;
  const vy = ux;
  minU = Infinity; maxU = -Infinity; minV = Infinity; maxV = -Infinity;
  for (const p of hull) {
    const pu = p.x * ux + p.y * uy;
    const pv = p.x * vx + p.y * vy;
    if (pu < minU) minU = pu;
    if (pu > maxU) maxU = pu;
    if (pv < minV) minV = pv;
    if (pv > maxV) maxV = pv;
  }

  const w = Math.max(1, maxU - minU);
  const h = Math.max(1, maxV - minV);
  const cu = (minU + maxU) * 0.5;
  const cv = (minV + maxV) * 0.5;
  const cx = cu * ux + cv * vx;
  const cy = cu * uy + cv * vy;
  const toWorld = (u: number, v: number): Point2D => ({ x: u * ux + v * vx, y: u * uy + v * vy });
  const corners: [Point2D, Point2D, Point2D, Point2D] = [
    toWorld(minU, minV), // TL
    toWorld(maxU, minV), // TR
    toWorld(maxU, maxV), // BR
    toWorld(minU, maxV), // BL
  ];
  return { cx, cy, w, h, angleDeg: folded, area: w * h, corners };
}

function rgbDist(p: Uint8Array, idx: number, r: number, g: number, b: number): number {
  const dr = p[idx] - r;
  const dg = p[idx + 1] - g;
  const db = p[idx + 2] - b;
  return Math.hypot(dr, dg, db);
}

/** Bilinear RGB sample from smoothed downsampled image. */
function sampleRgbBilinear(p: Uint8Array, w: number, h: number, x: number, y: number): [number, number, number] {
  const cx = clamp(x, 0, w - 1.001);
  const cy = clamp(y, 0, h - 1.001);
  const x0 = Math.floor(cx);
  const y0 = Math.floor(cy);
  const fx = cx - x0;
  const fy = cy - y0;
  const i00 = (y0 * w + x0) * 4;
  const i10 = i00 + 4;
  const i01 = i00 + w * 4;
  const i11 = i01 + 4;
  const w00 = (1 - fx) * (1 - fy);
  const w10 = fx * (1 - fy);
  const w01 = (1 - fx) * fy;
  const w11 = fx * fy;
  return [
    p[i00] * w00 + p[i10] * w10 + p[i01] * w01 + p[i11] * w11,
    p[i00 + 1] * w00 + p[i10 + 1] * w10 + p[i01 + 1] * w01 + p[i11 + 1] * w11,
    p[i00 + 2] * w00 + p[i10 + 2] * w10 + p[i01 + 2] * w01 + p[i11 + 2] * w11,
  ];
}

/** Check and extract a uniform rebate band + periodic sprocket holes inside a deskewed OBB patch. */
function separateInnerFrame(
  p: Uint8Array,
  cw: number,
  ch: number,
  obb: Obb,
  bedBase: [number, number, number],
  bedDistThresh: number,
  mountOnlySprockets = false,
): {
  innerBounds: { u0: number; u1: number; v0: number; v1: number } | null;
  sprocketsDetected: boolean;
  rebateSides: number;
} {
  const rad = (obb.angleDeg * Math.PI) / 180;
  const ux = Math.cos(rad), uy = Math.sin(rad);
  const vx = -uy, vy = ux;
  const pw = Math.max(48, Math.min(220, Math.round(obb.w)));
  const ph = Math.max(48, Math.min(220, Math.round(obb.h)));

  // Resample OBB interior into upright canonical patch [pw × ph] RGB.
  const patch = new Float32Array(pw * ph * 3);
  const isBed = new Uint8Array(pw * ph);
  const isHole = new Uint8Array(pw * ph);
  const hw = obb.w * 0.5;
  const hh = obb.h * 0.5;
  const du = obb.w / pw;
  const dv = obb.h / ph;
  const bedLumaAvg = (bedBase[0] + bedBase[1] + bedBase[2]) / 3;

  const holeBedThresh = Math.min(22, bedDistThresh * 0.85);
  for (let py = 0; py < ph; py++) {
    const v = -hh + (py + 0.5) * dv;
    for (let px = 0; px < pw; px++) {
      const u = -hw + (px + 0.5) * du;
      const sx = obb.cx + u * ux + v * vx;
      const sy = obb.cy + u * uy + v * vy;
      const [r, g, b] = sampleRgbBilinear(p, cw, ch, sx, sy);
      const pi = (py * pw + px) * 3;
      patch[pi] = r;
      patch[pi + 1] = g;
      patch[pi + 2] = b;
      const distBed = Math.hypot(r - bedBase[0], g - bedBase[1], b - bedBase[2]);
      if (distBed < holeBedThresh) {
        isBed[py * pw + px] = 1;
        isHole[py * pw + px] = 1;
      } else if (
        bedLumaAvg < 185 &&
        (r + g + b) / 3 >= Math.max(198, bedLumaAvg + 58) &&
        Math.max(r, g, b) >= 235 &&
        Math.min(r, g, b) >= 145 &&
        (r + g) * 0.5 >= 210 &&
        Math.max(r, g, b) - Math.min(r, g, b) <= 125
      ) {
        // Pure or warm backlit sprocket cutouts (e.g. [255,255,154] warm halogen backlights).
        isHole[py * pw + px] = 1;
      }
    }
  }

  // Count bed-colored or backlit sprocket hole transitions in the outer 24% bands along each axis.
  const countHoleTransitions = (horizontal: boolean, fromEnd: boolean): { depth: number; holeRatio: number } => {
    const span = horizontal ? ph : pw;
    const along = horizontal ? pw : ph;
    const maxDepth = Math.floor(span * 0.24);
    let maxRatio = 0;
    let lastRow = 0;
    let inTrack = false;
    for (let d = 1; d < maxDepth; d++) {
      const idx = fromEnd ? span - 1 - d : d;
      let transitions = 0;
      let bedCount = 0;
      let prev = 0;
      let hr = 0, hg = 0, hb = 0, fr = 0, fg = 0, fb = 0, fc = 0;
      for (let t = Math.floor(along * 0.06); t < Math.floor(along * 0.94); t++) {
        const off = horizontal ? idx * pw + t : t * pw + idx;
        const cur = isHole[off];
        if (cur) {
          bedCount++;
          hr += patch[off * 3]; hg += patch[off * 3 + 1]; hb += patch[off * 3 + 2];
        } else {
          fc++;
          fr += patch[off * 3]; fg += patch[off * 3 + 1]; fb += patch[off * 3 + 2];
        }
        if (t > Math.floor(along * 0.06) && cur !== prev) transitions++;
        prev = cur;
      }
      const ratio = bedCount / Math.max(1, along * 0.88);
      const holeContrast = bedCount > 0 && fc > 0
        ? Math.hypot(hr / bedCount - fr / fc, hg / bedCount - fg / fc, hb / bedCount - fb / fc)
        : 0;
      if (transitions >= 4 && ratio > 0.12 && ratio < 0.72 && holeContrast >= 36) {
        if (ratio > maxRatio) maxRatio = ratio;
        if (ratio >= maxRatio * 0.55) {
          lastRow = d;
          inTrack = true;
        }
      } else if (inTrack && d - lastRow >= 3) {
        // Stop at the first solid 3-row film band after the sprocket track so dark scene content never advances depth.
        break;
      }
    }
    return { depth: lastRow, holeRatio: maxRatio };
  };

  const spTop = countHoleTransitions(true, false);
  const spBot = countHoleTransitions(true, true);
  const spLeft = countHoleTransitions(false, false);
  const spRight = countHoleTransitions(false, true);
  const sprocketsDetected =
    (spTop.holeRatio > 0.08 && spBot.holeRatio > 0.08) ||
    (spLeft.holeRatio > 0.08 && spRight.holeRatio > 0.08);

  // Measure per-line color median & spread (ignoring bed-colored sprocket holes) to locate uniform rebate bands.
  const lineStats = (horizontal: boolean, idx: number): { med: [number, number, number]; spread: number; valid: number } => {
    const along = horizontal ? pw : ph;
    const rs: number[] = [], gs: number[] = [], bs: number[] = [];
    const t0 = Math.floor(along * 0.08);
    const t1 = Math.floor(along * 0.92);
    for (let t = t0; t < t1; t++) {
      const off = horizontal ? idx * pw + t : t * pw + idx;
      if (isHole[off]) continue;
      rs.push(patch[off * 3]);
      gs.push(patch[off * 3 + 1]);
      bs.push(patch[off * 3 + 2]);
    }
    if (rs.length < along * 0.25) return { med: [0, 0, 0], spread: 999, valid: 0 };
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mr = percentile(rs, 0.5), mg = percentile(gs, 0.5), mb = percentile(bs, 0.5);
    const sr = percentile(rs, 0.85) - percentile(rs, 0.15);
    const sg = percentile(gs, 0.85) - percentile(gs, 0.15);
    const sb = percentile(bs, 0.85) - percentile(bs, 0.15);
    return { med: [mr, mg, mb], spread: Math.max(sr, sg, sb), valid: rs.length / Math.max(1, t1 - t0) };
  };

  // Sample rebate color from the quietest lines in the outer bands of the strip.
  const quietSamples: [number, number, number][] = [];
  const probeBand = (horizontal: boolean, fromEnd: boolean): void => {
    const span = horizontal ? ph : pw;
    const maxSpread = !mountOnlySprockets && sprocketsDetected ? 24 : 16;
    for (let d = 1; d < Math.floor(span * 0.22); d++) {
      const idx = fromEnd ? span - 1 - d : d;
      const st = lineStats(horizontal, idx);
      if (st.valid > 0.32 && st.spread < maxSpread) quietSamples.push(st.med);
    }
  };
  probeBand(true, false);
  probeBand(true, true);
  probeBand(false, false);
  probeBand(false, true);

  if (quietSamples.length < 4 && !sprocketsDetected) {
    return { innerBounds: null, sprocketsDetected: false, rebateSides: 0 };
  }
  if (quietSamples.length < 4) {
    return { innerBounds: null, sprocketsDetected, rebateSides: 0 };
  }

  const rebateRgb: [number, number, number] = [
    median(quietSamples.map(q => q[0])),
    median(quietSamples.map(q => q[1])),
    median(quietSamples.map(q => q[2])),
  ];

  // A genuine film rebate inside a strip OBB must differ meaningfully from the outer scanner bed!
  // Otherwise (e.g. trapezoid keystone inside its rectangular OBB), "quiet outer pixels" are just bed corners.
  const rebateBedDist = Math.hypot(rebateRgb[0] - bedBase[0], rebateRgb[1] - bedBase[1], rebateRgb[2] - bedBase[2]);
  if (rebateBedDist < Math.max(18, bedDistThresh * 0.85)) {
    return { innerBounds: null, sprocketsDetected: false, rebateSides: 0 };
  }

  // Compute the fraction of non-bed pixels differing significantly from rebateRgb along each row/col.
  // Skip rows that are predominantly bed-colored sprocket holes (do NOT blend-mask photo tones
  // because darkened C-41 negative content can lie near the [bed, rebate] RGB line!).
  const findInnerEdge = (
    horizontal: boolean,
    fromEnd: boolean,
    spInfo: { depth: number; holeRatio: number },
  ): { pos: number; bandRgb: [number, number, number]; sharpEdge: boolean } | null => {
    const span = horizontal ? ph : pw;
    const along = horizontal ? pw : ph;
    const rawMaxScan = Math.floor(span * 0.30);
    // When sprockets are verified on this side, cap inward travel after the sprocket track
    // so dark negative shadows / foliage near D-min density don't get sliced off.
    const maxScan = spInfo.holeRatio > 0.08 && spInfo.depth > 0
      ? Math.min(rawMaxScan, spInfo.depth + Math.max(8, Math.round(span * 0.14)))
      : rawMaxScan;
    const t0 = Math.floor(along * 0.12);
    const t1 = Math.floor(along * 0.88);
    const diffFrac = new Float32Array(maxScan);
    const hasQuietOuter = new Uint8Array(maxScan);
    const isSprocketRow = new Uint8Array(maxScan);
    const bandRs: number[] = [], bandGs: number[] = [], bandBs: number[] = [];
    const bandCollectLimit = Math.max(20, Math.round(span * 0.16));

    for (let d = 0; d < maxScan; d++) {
      const idx = fromEnd ? span - 1 - d : d;
      let diff = 0, valid = 0, hole = 0;
      for (let t = t0; t < t1; t++) {
        const off = horizontal ? idx * pw + t : t * pw + idx;
        const pi = off * 3;
        const r = patch[pi], g = patch[pi + 1], b = patch[pi + 2];
        if (isHole[off]) { hole++; continue; }
        const dist = Math.hypot(r - rebateRgb[0], g - rebateRgb[1], b - rebateRgb[2]);
        if (dist > 28) diff++;
        else if (d < bandCollectLimit) { bandRs.push(r); bandGs.push(g); bandBs.push(b); }
        valid++;
      }
      const total = Math.max(1, t1 - t0);
      if (d >= 2 && hole > total * 0.12 && hole < total * 0.72) {
        // Sprocket-hole band inside the outer strip edge (never triggers on solid edge wedges).
        isSprocketRow[d] = 1;
        diffFrac[d] = 0;
        hasQuietOuter[d] = 1;
      } else if (valid >= total * 0.55) {
        diffFrac[d] = diff / valid;
        hasQuietOuter[d] = diffFrac[d] < 0.24 ? 1 : 0;
      } else {
        diffFrac[d] = 1;
      }
    }

    // Require a genuine uniform rebate margin or verified sprocket track before entering photo content.
    let quietCount = 0;
    let firstQuiet = -1;
    const quietLimit = Math.min(maxScan - 2, Math.max(14, Math.round(span * 0.18)));
    for (let d = 1; d < quietLimit; d++) {
      if (hasQuietOuter[d]) { quietCount++; if (firstQuiet < 0) firstQuiet = d; }
    }
    const bandRgb: [number, number, number] = bandRs.length >= 10
      ? [median(bandRs), median(bandGs), median(bandBs)]
      : rebateRgb;
    const hasSpTrack = spInfo.holeRatio > 0.08 && spInfo.depth > 0;
    if ((quietCount < 2 || bandRs.length < 10) && !hasSpTrack) return null;

    // Require sustained non-sprocket transition AFTER any sprocket track (`>= spInfo.depth`).
    const minContentD = hasSpTrack
      ? Math.max(firstQuiet >= 0 ? firstQuiet + 1 : 1, spInfo.depth)
      : firstQuiet + 1;
    for (let d = minContentD; d < maxScan - 3; d++) {
      if (isSprocketRow[d] || isSprocketRow[d + 1] || isSprocketRow[d + 2] || isSprocketRow[d + 3]) continue;
      if (diffFrac[d] > 0.55 && diffFrac[d + 1] > 0.55 && diffFrac[d + 2] > 0.55 && diffFrac[d + 3] > 0.50) {
        const sustained = d + 5 < maxScan && diffFrac[d + 4] > 0.52 && diffFrac[d + 5] > 0.52;
        return { pos: fromEnd ? span - 1 - d : d, bandRgb, sharpEdge: sustained };
      }
      // If a non-sprocket margin on a non-dark-bed mount/paper leaves a very clean uniform margin,
      // stop at the exit boundary instead of marching deep into medium-contrast photo texture.
      if (
        !hasSpTrack &&
        (bedBase[0] + bedBase[1] + bedBase[2]) >= 120 &&
        diffFrac[firstQuiet] < 0.16 &&
        diffFrac[d] > 0.38 &&
        diffFrac[d + 1] > 0.38 &&
        diffFrac[d + 2] > 0.38 &&
        diffFrac[d + 3] > 0.38
      ) {
        const edgeStrong = diffFrac[d + 2] > 0.45 && diffFrac[d + 3] > 0.45;
        return { pos: fromEnd ? span - 1 - d : d, bandRgb, sharpEdge: edgeStrong };
      }
    }
    if (hasSpTrack) {
      const cutD = Math.min(maxScan - 1, spInfo.depth + Math.max(3, Math.round(span * 0.03)));
      return { pos: fromEnd ? span - 1 - cutD : cutD, bandRgb, sharpEdge: false };
    }
    return null;
  };

  let tRes: { pos: number; bandRgb: [number, number, number]; sharpEdge?: boolean } | null =
    !mountOnlySprockets || spTop.holeRatio > 0.08 ? findInnerEdge(true, false, spTop) : null;
  let bRes: { pos: number; bandRgb: [number, number, number]; sharpEdge?: boolean } | null =
    !mountOnlySprockets || spBot.holeRatio > 0.08 ? findInnerEdge(true, true, spBot) : null;
  let lRes: { pos: number; bandRgb: [number, number, number]; sharpEdge?: boolean } | null =
    !mountOnlySprockets || spLeft.holeRatio > 0.08 ? findInnerEdge(false, false, spLeft) : null;
  let rRes: { pos: number; bandRgb: [number, number, number]; sharpEdge?: boolean } | null =
    !mountOnlySprockets || spRight.holeRatio > 0.08 ? findInnerEdge(false, true, spRight) : null;

  // Opposite-side consistency check when both exist; allow strong single-side rebate trim or sprocket-verified tracks.
  if (tRes && bRes) {
    const opp = Math.hypot(tRes.bandRgb[0] - bRes.bandRgb[0], tRes.bandRgb[1] - bRes.bandRgb[1], tRes.bandRgb[2] - bRes.bandRgb[2]);
    const hasSpT = spTop.holeRatio > 0.08 && spTop.depth > 0;
    const hasSpB = spBot.holeRatio > 0.08 && spBot.depth > 0;
    if (opp > 36 && !hasSpT && !hasSpB) {
      tRes = null; bRes = null;
    } else if (opp > 36 && hasSpT && !hasSpB) {
      if (!bRes.sharpEdge) bRes = null;
    } else if (opp > 36 && hasSpB && !hasSpT) {
      if (!tRes.sharpEdge) tRes = null;
    } else if (opp <= 36) {
      // Rebate margins on opposite sides of a framed scan are roughly symmetric; prevent dark foliage/sky
      // matching D-min on one side from cutting >2x deeper into the photo than the opposite rebate.
      const td = tRes.pos;
      const bd = ph - 1 - bRes.pos;
      const hasSp = spTop.holeRatio > 0.08 && spBot.holeRatio > 0.08;
      const tCap = hasSp
        ? Math.max(bd * 1.6 + Math.round(ph * 0.03), spTop.depth + Math.round(ph * 0.04))
        : Math.max(bd * 1.6 + Math.round(ph * 0.025), Math.round(ph * 0.06));
      const bCap = hasSp
        ? Math.max(td * 1.6 + Math.round(ph * 0.03), spBot.depth + Math.round(ph * 0.04))
        : Math.max(td * 1.6 + Math.round(ph * 0.025), Math.round(ph * 0.06));
      if (td > tCap) tRes = { ...tRes, pos: Math.round(tCap) };
      if (bd > bCap) bRes = { ...bRes, pos: ph - 1 - Math.round(bCap) };
    }
  } else {
    const singleTB = tRes ?? bRes;
    const isTop = singleTB === tRes;
    const depthTB = singleTB ? (isTop ? singleTB.pos : ph - 1 - singleTB.pos) : 9999;
    const spSingleTB = isTop ? spTop : spBot;
    const maxSingleTB = spSingleTB.holeRatio > 0.08 ? ph * 0.22 : ph * 0.10;
    const validSingleTB = Boolean(
      singleTB && (singleTB.sharpEdge || spSingleTB.holeRatio > 0.08) && depthTB <= maxSingleTB &&
      Math.hypot(singleTB.bandRgb[0] - rebateRgb[0], singleTB.bandRgb[1] - rebateRgb[1], singleTB.bandRgb[2] - rebateRgb[2]) <= 32,
    );
    if (!validSingleTB) { tRes = null; bRes = null; }
  }
  if (lRes && rRes) {
    const opp = Math.hypot(lRes.bandRgb[0] - rRes.bandRgb[0], lRes.bandRgb[1] - rRes.bandRgb[1], lRes.bandRgb[2] - rRes.bandRgb[2]);
    if (opp > 36) { lRes = null; rRes = null; }
  } else {
    const singleLR = lRes ?? rRes;
    const isLeft = singleLR === lRes;
    const depthLR = singleLR ? (isLeft ? singleLR.pos : pw - 1 - singleLR.pos) : 9999;
    const spSingleLR = isLeft ? spLeft : spRight;
    const maxSingleLR = spSingleLR.holeRatio > 0.08 ? pw * 0.22 : pw * 0.10;
    const validSingleLR = Boolean(
      singleLR && (singleLR.sharpEdge || spSingleLR.holeRatio > 0.08) && depthLR <= maxSingleLR &&
      Math.hypot(singleLR.bandRgb[0] - rebateRgb[0], singleLR.bandRgb[1] - rebateRgb[1], singleLR.bandRgb[2] - rebateRgb[2]) <= 32,
    );
    if (!validSingleLR) { lRes = null; rRes = null; }
  }

  const trimSingleOuterDivider = (horizontal: boolean, fromEnd: boolean): { pos: number; bandRgb: [number, number, number] } | null => {
    const span = horizontal ? ph : pw;
    const along = horizontal ? pw : ph;
    const maxEdgeScan = Math.max(8, Math.floor(span * 0.14));
    const t0 = Math.floor(along * 0.15);
    const t1 = Math.floor(along * 0.85);
    let uniformStart = -1;
    let uniformEnd = -1;
    const bandMedRs: number[] = [];
    const bandMedGs: number[] = [];
    const bandMedBs: number[] = [];
    for (let d = 0; d < maxEdgeScan; d++) {
      const idx = fromEnd ? span - 1 - d : d;
      const st = lineStats(horizontal, idx);
      const maxCh = Math.max(st.med[0], st.med[1], st.med[2]);
      if (st.valid >= 0.70 && st.spread <= 22 && maxCh >= 75) {
        if (uniformStart < 0) uniformStart = d;
        uniformEnd = d;
        bandMedRs.push(st.med[0]);
        bandMedGs.push(st.med[1]);
        bandMedBs.push(st.med[2]);
      } else if (uniformStart >= 0) {
        break;
      } else if (d > 4) {
        return null;
      }
    }
    const barDepth = uniformEnd - uniformStart + 1;
    if (uniformStart < 0 || uniformStart > 4 || barDepth < 2 || bandMedRs.length < 2) return null;
    const bandRgb: [number, number, number] = [median(bandMedRs), median(bandMedGs), median(bandMedBs)];
    if (Math.hypot(bandRgb[0] - bedBase[0], bandRgb[1] - bedBase[1], bandRgb[2] - bedBase[2]) < Math.max(24, bedDistThresh)) {
      return null;
    }
    // Verify sustained transition into non-bar exposed photo content after the bar.
    let contentOk = 0;
    for (let d = uniformEnd + 1; d < Math.min(span, uniformEnd + 8); d++) {
      const idx = fromEnd ? span - 1 - d : d;
      let diff = 0, valid = 0;
      for (let t = t0; t < t1; t++) {
        const off = horizontal ? idx * pw + t : t * pw + idx;
        if (isBed[off]) continue;
        const pi = off * 3;
        if (Math.hypot(patch[pi] - bandRgb[0], patch[pi + 1] - bandRgb[1], patch[pi + 2] - bandRgb[2]) > 26) diff++;
        valid++;
      }
      if (valid >= (t1 - t0) * 0.5 && diff / valid >= 0.50) contentOk++;
    }
    if (contentOk < 3) return null;
    return { pos: fromEnd ? span - 1 - (uniformEnd + 1) : uniformEnd + 1, bandRgb };
  };

  if (!mountOnlySprockets && !tRes && !bRes) {
    tRes = trimSingleOuterDivider(true, false);
    bRes = trimSingleOuterDivider(true, true);
  }
  if (!mountOnlySprockets && !lRes && !rRes) {
    lRes = trimSingleOuterDivider(false, false);
    rRes = trimSingleOuterDivider(false, true);
  }

  let rebateSides = 0;
  if (tRes) rebateSides++;
  if (bRes) rebateSides++;
  if (lRes) rebateSides++;
  if (rRes) rebateSides++;

  if (rebateSides < 1) {
    return { innerBounds: null, sprocketsDetected, rebateSides };
  }

  const py0 = tRes ? tRes.pos : 0;
  const py1 = bRes ? bRes.pos : ph - 1;
  const px0 = lRes ? lRes.pos : 0;
  const px1 = rRes ? rRes.pos : pw - 1;
  const innerW = px1 - px0;
  const innerH = py1 - py0;
  // Reject degenerate inner crops or negligible trims (< 2 px on every side).
  if (innerW < pw * 0.45 || innerH < ph * 0.45) {
    return { innerBounds: null, sprocketsDetected, rebateSides };
  }
  const u0 = -hw + px0 * du;
  const u1 = -hw + (px1 + 1) * du;
  const v0 = -hh + py0 * dv;
  const v1 = -hh + (py1 + 1) * dv;
  return { innerBounds: { u0, u1, v0, v1 }, sprocketsDetected, rebateSides };
}

/**
 * Detect a center film frame inside a multi-frame horizontal or vertical film strip scan
 * where adjacent neighbor frames touch the outer edges and are separated from the center frame
 * by two uniform, bright inter-frame rebate dividers.
 */
function detectStripCenterCorners(
  p: Uint8Array,
  cw: number,
  ch: number,
): { corners: [Point2D, Point2D, Point2D, Point2D]; dividerRgb: [number, number, number]; axis: 'x' | 'y' } | null {
  const tryAxis = (
    horizontal: boolean,
    darkMode = false,
  ): { corners: [Point2D, Point2D, Point2D, Point2D]; dividerRgb: [number, number, number]; axis: 'x' | 'y' } | null => {
    const axisLen = horizontal ? cw : ch;
    const orthoLen = horizontal ? ch : cw;
    const v0 = Math.floor(orthoLen * 0.22);
    const v1 = Math.floor(orthoLen * 0.78);
    if (v1 - v0 < 16 || axisLen < 80) return null;

    const isDiv = new Uint8Array(axisLen);
    const colMedR = new Float32Array(axisLen);
    const colMedG = new Float32Array(axisLen);
    const colMedB = new Float32Array(axisLen);
    const colSpr = new Float32Array(axisLen);

    for (let u = 0; u < axisLen; u++) {
      const rs: number[] = [];
      const gs: number[] = [];
      const bs: number[] = [];
      for (let v = v0; v < v1; v += 2) {
        const px = horizontal ? u : v;
        const py = horizontal ? v : u;
        const i = (py * cw + px) * 4;
        if (p[i + 3] < 128) continue;
        rs.push(p[i]);
        gs.push(p[i + 1]);
        bs.push(p[i + 2]);
      }
      if (rs.length < 8) continue;
      rs.sort((a, b) => a - b);
      gs.sort((a, b) => a - b);
      bs.sort((a, b) => a - b);
      const mr = percentile(rs, 0.5);
      const mg = percentile(gs, 0.5);
      const mb = percentile(bs, 0.5);
      const spr = Math.max(
        percentile(rs, 0.85) - percentile(rs, 0.15),
        percentile(gs, 0.85) - percentile(gs, 0.15),
        percentile(bs, 0.85) - percentile(bs, 0.15),
      );
      colMedR[u] = mr;
      colMedG[u] = mg;
      colMedB[u] = mb;
      colSpr[u] = spr;
      if (darkMode) {
        if (spr <= 18 && Math.max(mr, mg, mb) <= 48) isDiv[u] = 1;
      } else if (spr <= 16 && Math.max(mr, mg, mb) >= 120) {
        isDiv[u] = 1;
      }
    }

    if (!darkMode) {
      // Require divider to be among the brightest uniform interior bands (ignore outer canvas edge leaks).
      let maxUniformSum = 0;
      const uMargin = Math.max(4, Math.round(axisLen * 0.04));
      for (let u = uMargin; u < axisLen - uMargin; u++) {
        if (isDiv[u]) {
          const sum = colMedR[u] + colMedG[u] + colMedB[u];
          if (sum > maxUniformSum) maxUniformSum = sum;
        }
      }
      if (maxUniformSum < 260) return null;
      for (let u = 0; u < axisLen; u++) {
        if (isDiv[u] && colMedR[u] + colMedG[u] + colMedB[u] < maxUniformSum * 0.65) {
          isDiv[u] = 0;
        }
      }
    }

    interface DivRun { u0: number; u1: number; med: [number, number, number]; avgSpr: number; }
    const runs: DivRun[] = [];
    const maxRun = Math.max(8, Math.round(axisLen * 0.14));
    const minRun = 2;
    let start = -1;
    let seedR = 0, seedG = 0, seedB = 0;
    const flushRun = (endExcl: number): void => {
      if (start < 0) return;
      const len = endExcl - start;
      if (len >= minRun && len <= maxRun) {
        const rs: number[] = [], gs: number[] = [], bs: number[] = [];
        let sprSum = 0;
        for (let k = start; k < endExcl; k++) {
          rs.push(colMedR[k]); gs.push(colMedG[k]); bs.push(colMedB[k]);
          sprSum += colSpr[k];
        }
        runs.push({
          u0: start,
          u1: endExcl - 1,
          med: [median(rs), median(gs), median(bs)],
          avgSpr: sprSum / len,
        });
      }
      start = -1;
    };
    for (let u = 0; u < axisLen; u++) {
      if (isDiv[u] === 1) {
        if (start < 0) {
          start = u;
          seedR = colMedR[u]; seedG = colMedG[u]; seedB = colMedB[u];
        } else if (Math.hypot(colMedR[u] - seedR, colMedG[u] - seedG, colMedB[u] - seedB) > 18) {
          flushRun(u);
          start = u;
          seedR = colMedR[u]; seedG = colMedG[u]; seedB = colMedB[u];
        }
      } else {
        flushRun(u);
      }
    }
    flushRun(axisLen);

    const leftCands = runs.filter(r => r.u0 >= axisLen * 0.05 && r.u1 <= axisLen * 0.40);
    const rightCands = runs.filter(r => r.u0 >= axisLen * 0.60 && r.u1 <= axisLen * 0.96);
    if (leftCands.length === 0 && rightCands.length === 0) return null;

    const hasOuterContent = (uFrom: number, uTo: number, divRgb: readonly [number, number, number]): boolean => {
      if (uTo < uFrom) return false;
      let nonBedContrast = 0, tot = 0;
      for (let u = uFrom; u <= uTo; u += Math.max(1, uTo - uFrom < 10 ? 1 : 2)) {
        for (let v = v0; v < v1; v += 4) {
          const px = horizontal ? u : v;
          const py = horizontal ? v : u;
          const i = (py * cw + px) * 4;
          const r = p[i], g = p[i + 1], b = p[i + 2];
          if (Math.max(r, g, b) >= 45 && Math.hypot(r - divRgb[0], g - divRgb[1], b - divRgb[2]) > 22) {
            nonBedContrast++;
          }
          tot++;
        }
      }
      return tot >= 8 && nonBedContrast / tot >= 0.36;
    };

    const hasInnerContent = (uFrom: number, uTo: number, divRgb: readonly [number, number, number]): boolean => {
      let diffCnt = 0, sampleCnt = 0;
      for (let u = uFrom; u <= uTo; u += 3) {
        for (let v = v0; v < v1; v += 4) {
          const px = horizontal ? u : v;
          const py = horizontal ? v : u;
          const i = (py * cw + px) * 4;
          const dist = Math.hypot(p[i] - divRgb[0], p[i + 1] - divRgb[1], p[i + 2] - divRgb[2]);
          if (dist > 22) diffCnt++;
          sampleCnt++;
        }
      }
      return sampleCnt >= 20 && diffCnt / sampleCnt >= 0.38;
    };

    let bestChoice: { in0: number; in1: number; span: number; divRgb: [number, number, number]; pairScore: number } | null = null;
    for (const L of leftCands) {
      if (!hasOuterContent(Math.max(0, L.u0 - 16), Math.max(1, L.u0 - 2), L.med)) continue;
      for (const R of rightCands) {
        const span = R.u0 - L.u1 - 1;
        if (span < axisLen * 0.32 || span > axisLen * 0.80) continue;
        const pairDist = Math.hypot(L.med[0] - R.med[0], L.med[1] - R.med[1], L.med[2] - R.med[2]);
        if (pairDist > 36) continue;
        const divRgb: [number, number, number] = [
          (L.med[0] + R.med[0]) * 0.5,
          (L.med[1] + R.med[1]) * 0.5,
          (L.med[2] + R.med[2]) * 0.5,
        ];
        if (!hasOuterContent(Math.min(axisLen - 2, R.u1 + 2), Math.min(axisLen - 1, R.u1 + 16), R.med)) continue;
        if (!hasInnerContent(L.u1 + 2, R.u0 - 2, divRgb)) continue;
        const pairScore = span - pairDist * 2 - (L.avgSpr + R.avgSpr) * 3 + 50;
        if (!bestChoice || pairScore > bestChoice.pairScore) {
          bestChoice = { in0: L.u1 + 1, in1: R.u0 - 1, span, divRgb, pairScore };
        }
      }
    }

    // End-of-roll strip frames: one side has an inter-frame divider + neighbor frame,
    // and the opposite side exits cleanly into the dark carrier bed (_DSF9228, _DSF9229, _DSF9235).
    const findDarkCarrierBoundary = (fromEnd: boolean): number | null => {
      const limit = Math.floor(axisLen * 0.42);
      let darkRun = 0;
      let darkStart = -1;
      for (let d = 0; d < limit; d++) {
        const u = fromEnd ? axisLen - 1 - d : d;
        if (Math.max(colMedR[u], colMedG[u], colMedB[u]) < 42) {
          darkRun++;
          darkStart = u;
        } else if (darkRun >= 4 && darkStart >= 0) {
          return u;
        } else {
          darkRun = 0;
        }
      }
      return null;
    };

    if (!bestChoice && !darkMode) {
      const rightDarkEdge = findDarkCarrierBoundary(true);
      if (rightDarkEdge !== null) {
        for (const L of leftCands) {
          if (!hasOuterContent(Math.max(0, L.u0 - 16), Math.max(1, L.u0 - 2), L.med)) continue;
          let in1 = rightDarkEdge;
          // Trim any thin outer film rebate strip adjacent to the dark carrier edge.
          while (
            in1 > L.u1 + 16 &&
            colSpr[in1] <= 18 &&
            Math.hypot(colMedR[in1] - L.med[0], colMedG[in1] - L.med[1], colMedB[in1] - L.med[2]) <= 32
          ) {
            in1--;
          }
          const span = in1 - (L.u1 + 1);
          if (span < axisLen * 0.32 || span > axisLen * 0.80) continue;
          if (!hasInnerContent(L.u1 + 2, in1 - 2, L.med)) continue;
          const score = span - L.avgSpr * 3;
          if (!bestChoice || score > bestChoice.pairScore) {
            bestChoice = { in0: L.u1 + 1, in1, span, divRgb: L.med, pairScore: score };
          }
        }
      }
      const leftDarkEdge = findDarkCarrierBoundary(false);
      if (!bestChoice && leftDarkEdge !== null) {
        for (const R of rightCands) {
          if (!hasOuterContent(Math.min(axisLen - 2, R.u1 + 2), Math.min(axisLen - 1, R.u1 + 16), R.med)) continue;
          let in0 = leftDarkEdge;
          while (
            in0 < R.u0 - 16 &&
            colSpr[in0] <= 18 &&
            Math.hypot(colMedR[in0] - R.med[0], colMedG[in0] - R.med[1], colMedB[in0] - R.med[2]) <= 32
          ) {
            in0++;
          }
          const span = R.u0 - 1 - in0;
          if (span < axisLen * 0.32 || span > axisLen * 0.80) continue;
          if (!hasInnerContent(in0 + 2, R.u0 - 2, R.med)) continue;
          const score = span - R.avgSpr * 3;
          if (!bestChoice || score > bestChoice.pairScore) {
            bestChoice = { in0, in1: R.u0 - 1, span, divRgb: R.med, pairScore: score };
          }
        }
      }
      // Single divider along a film strip's long axis where the opposite end sits against an unexposed rebate edge (e.g. 30028_pushed_c41).
      // Skip on short-axis single bars so horizontal concrete steps/horizons in 3:2 landscape photos never get chopped off.
      const allowSingleDivider = axisLen >= orthoLen * 0.90;
      if (allowSingleDivider && !bestChoice && rightCands.length > 0 && leftCands.length === 0) {
        for (const R of rightCands) {
          if (R.u0 < axisLen * 0.72) continue;
          const outerEnd = Math.min(axisLen - 1, R.u1 + 16);
          if (!hasOuterContent(Math.min(axisLen - 2, R.u1 + 2), outerEnd, R.med)) continue;
          let in0 = 0;
          while (
            in0 < Math.floor(axisLen * 0.14) &&
            (Math.max(colMedR[in0], colMedG[in0], colMedB[in0]) < 48 ||
              (colSpr[in0] <= 22 && Math.hypot(colMedR[in0] - R.med[0], colMedG[in0] - R.med[1], colMedB[in0] - R.med[2]) <= 34))
          ) {
            in0++;
          }
          const span = R.u0 - 1 - in0;
          if ((in0 >= 1 || R.u0 >= axisLen * 0.78) && span >= axisLen * 0.62 && hasInnerContent(in0 + 2, R.u0 - 2, R.med)) {
            const score = span - R.avgSpr * 3 - 20;
            if (!bestChoice || score > bestChoice.pairScore) {
              bestChoice = { in0, in1: R.u0 - 1, span, divRgb: R.med, pairScore: score };
            }
          }
        }
      }
      if (allowSingleDivider && !bestChoice && leftCands.length > 0 && rightCands.length === 0) {
        for (const L of leftCands) {
          if (L.u1 > axisLen * 0.28) continue;
          if (!hasOuterContent(Math.max(0, L.u0 - 16), Math.max(1, L.u0 - 2), L.med)) continue;
          let in1 = axisLen - 1;
          while (
            in1 > Math.ceil(axisLen * 0.86) &&
            (Math.max(colMedR[in1], colMedG[in1], colMedB[in1]) < 48 ||
              (colSpr[in1] <= 22 && Math.hypot(colMedR[in1] - L.med[0], colMedG[in1] - L.med[1], colMedB[in1] - L.med[2]) <= 34))
          ) {
            in1--;
          }
          const span = in1 - (L.u1 + 1);
          if ((in1 <= axisLen - 2 || L.u1 <= axisLen * 0.22) && span >= axisLen * 0.62 && hasInnerContent(L.u1 + 2, in1 - 2, L.med)) {
            const score = span - L.avgSpr * 3 - 20;
            if (!bestChoice || score > bestChoice.pairScore) {
              bestChoice = { in0: L.u1 + 1, in1, span, divRgb: L.med, pairScore: score };
            }
          }
        }
      }
    }
    if (!bestChoice) return null;

    const { in0, in1, span, divRgb } = bestChoice;
    const bestPair = { span, divRgb };
    // Trim dark carrier bars, sprocket tracks, and uniform top/bottom rebate bands along orthogonal axis.
    const findOrthoEdge = (fromEnd: boolean): number => {
      const limit = Math.floor(orthoLen * 0.24);
      const uStart = Math.min(in1, in0 + Math.max(4, Math.round(bestPair!.span * 0.08)));
      const uEnd = Math.max(uStart + 4, in1 - Math.max(4, Math.round(bestPair!.span * 0.08)));
      const divAvg = (bestPair!.divRgb[0] + bestPair!.divRgb[1] + bestPair!.divRgb[2]) / 3;
      const isOrthoHolePx = (r: number, g: number, b: number): boolean => {
        const curAvg = (r + g + b) / 3;
        return (
          (curAvg >= Math.max(158, divAvg + 24) && Math.max(r, g, b) - Math.min(r, g, b) <= 48) ||
          (Math.max(r, g, b) >= 225 && (r + g) * 0.5 >= 205 && Math.max(r, g, b) - Math.min(r, g, b) <= 125)
        );
      };
      // Detect any periodic sprocket track first so colored code stripes/dark holder bars never stop trim early.
      let spOrthoDepth = -1;
      for (let d = 1; d < Math.floor(orthoLen * 0.17); d++) {
        const v = fromEnd ? orthoLen - 1 - d : d;
        let transitions = 0;
        let whiteCnt = 0;
        let prev = 0;
        let tot = 0;
        for (let u = uStart; u <= uEnd; u += 2) {
          const px = horizontal ? u : v;
          const py = horizontal ? v : u;
          const i = (py * cw + px) * 4;
          const cur = isOrthoHolePx(p[i], p[i + 1], p[i + 2]) ? 1 : 0;
          if (cur) whiteCnt++;
          if (tot > 0 && cur !== prev) transitions++;
          prev = cur;
          tot++;
        }
        const ratio = tot > 0 ? whiteCnt / tot : 0;
        if (transitions >= 4 && ratio > 0.10 && ratio < 0.70) {
          spOrthoDepth = d;
        }
      }
      let contentRun = 0;
      const startD = spOrthoDepth >= 0 ? Math.min(limit - 4, spOrthoDepth + 2) : 0;
      for (let d = startD; d < limit; d++) {
        const v = fromEnd ? orthoLen - 1 - d : d;
        const rs: number[] = [];
        const gs: number[] = [];
        const bs: number[] = [];
        let contentPx = 0;
        let totalPx = 0;
        for (let u = uStart; u <= uEnd; u += 2) {
          const px = horizontal ? u : v;
          const py = horizontal ? v : u;
          const i = (py * cw + px) * 4;
          const r = p[i], g = p[i + 1], b = p[i + 2];
          rs.push(r); gs.push(g); bs.push(b);
          const isDark = Math.max(r, g, b) < 42;
          const isReb = Math.hypot(r - bestPair!.divRgb[0], g - bestPair!.divRgb[1], b - bestPair!.divRgb[2]) <= 34;
          const isWhiteHole = isOrthoHolePx(r, g, b);
          if (!isDark && !isReb && !isWhiteHole) contentPx++;
          totalPx++;
        }
        rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
        const spr = Math.max(
          percentile(rs, 0.85) - percentile(rs, 0.15),
          percentile(gs, 0.85) - percentile(gs, 0.15),
          percentile(bs, 0.85) - percentile(bs, 0.15),
        );
        const frac = totalPx > 0 ? contentPx / totalPx : 0;
        if (frac >= 0.48 || (spr >= 28 && frac >= 0.25)) {
          contentRun++;
          if (contentRun >= 3) {
            const firstContent = d - 2;
            return fromEnd ? orthoLen - 1 - firstContent : firstContent;
          }
        } else {
          contentRun = 0;
        }
      }
      if (spOrthoDepth >= 0) {
        const cutD = Math.min(orthoLen - 1, spOrthoDepth + 4);
        return fromEnd ? orthoLen - 1 - cutD : cutD;
      }
      return fromEnd ? orthoLen - 1 : 0;
    };

    const o0 = findOrthoEdge(false);
    const o1 = findOrthoEdge(true);
    if (o1 - o0 < orthoLen * 0.35) return null;

    const corners: [Point2D, Point2D, Point2D, Point2D] = horizontal
      ? [{ x: in0, y: o0 }, { x: in1, y: o0 }, { x: in1, y: o1 }, { x: in0, y: o1 }]
      : [{ x: o0, y: in0 }, { x: o1, y: in0 }, { x: o1, y: in1 }, { x: o0, y: in1 }];
    return { corners, dividerRgb: bestPair.divRgb, axis: horizontal ? 'x' : 'y' };
  };

  return tryAxis(true, false) ?? tryAxis(false, false) ?? tryAxis(true, true) ?? tryAxis(false, true);
}

/** Deterministic PRNG (Mulberry32) for repeatable RANSAC line fitting. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Line2D {
  /** Normalized line equation: nx*x + ny*y = d */
  nx: number;
  ny: number;
  d: number;
  inlierFrac: number;
  contrast: number;
}

/** Fit a 2D line with deterministic RANSAC + inlier OLS refinement. */
function fitLineRansac(pts: Array<{ x: number; y: number; mag: number }>, inlierDist = 1.8, seed = 42): Line2D | null {
  if (pts.length < 6) return null;
  const rng = mulberry32(seed);
  let bestCount = -1;
  let bestWeight = -1;
  let bestNx = 1, bestNy = 0, bestD = 0;

  const iters = Math.min(60, Math.max(24, pts.length * 2));
  for (let it = 0; it < iters; it++) {
    const i = Math.floor(rng() * pts.length);
    const j = Math.floor(rng() * pts.length);
    if (i === j) continue;
    const dx = pts[j].x - pts[i].x;
    const dy = pts[j].y - pts[i].y;
    const len = Math.hypot(dx, dy);
    if (len < 6) continue;
    const nx = -dy / len;
    const ny = dx / len;
    const d = nx * pts[i].x + ny * pts[i].y;
    let count = 0;
    let weight = 0;
    for (let k = 0; k < pts.length; k++) {
      if (Math.abs(nx * pts[k].x + ny * pts[k].y - d) <= inlierDist) {
        count++;
        weight += pts[k].mag;
      }
    }
    if (weight > bestWeight || (weight === bestWeight && count > bestCount)) {
      bestWeight = weight;
      bestCount = count;
      bestNx = nx; bestNy = ny; bestD = d;
    }
  }

  // Refine with weighted PCA (total least squares) over inliers.
  const inliers = pts.filter(pt => Math.abs(bestNx * pt.x + bestNy * pt.y - bestD) <= inlierDist);
  if (inliers.length < 5) return null;
  let mx = 0, my = 0, ws = 0;
  for (const pt of inliers) { mx += pt.x * pt.mag; my += pt.y * pt.mag; ws += pt.mag; }
  if (ws <= 0) return null;
  mx /= ws; my /= ws;
  let sxx = 0, syy = 0, sxy = 0;
  for (const pt of inliers) {
    const dx = pt.x - mx, dy = pt.y - my;
    sxx += pt.mag * dx * dx;
    syy += pt.mag * dy * dy;
    sxy += pt.mag * dx * dy;
  }
  const theta = 0.5 * Math.atan2(2 * sxy, sxx - syy);
  // Tangent is (cos θ, sin θ); normal is (-sin θ, cos θ).
  let nx = -Math.sin(theta), ny = Math.cos(theta);
  if (nx * bestNx + ny * bestNy < 0) { nx = -nx; ny = -ny; }
  const d = nx * mx + ny * my;
  const contrast = median(inliers.map(pt => pt.mag));
  return { nx, ny, d, inlierFrac: inliers.length / pts.length, contrast };
}

function intersectLines(a: Line2D, b: Line2D): Point2D | null {
  const det = a.nx * b.ny - b.nx * a.ny;
  if (Math.abs(det) < 1e-4) return null;
  return {
    x: (a.d * b.ny - b.d * a.ny) / det,
    y: (a.nx * b.d - b.nx * a.d) / det,
  };
}

/**
 * Trim uniform dark/bed-colored film-carrier bars inward from each side of a detected quad.
 * Handles 35mm holders where thick black plastic bars separate the exposed image from bright
 * sprocket windows (so morphological closing or gradient fitting can sit on the bar or window).
 * Never alters sides that already rest directly on the exposed frame.
 */
function trimDarkCarrierBars(
  p: Uint8Array,
  cw: number,
  ch: number,
  corners: [Point2D, Point2D, Point2D, Point2D],
  bedBase: [number, number, number],
  bedDistThresh: number,
): [Point2D, Point2D, Point2D, Point2D] {
  const bedLuma = 0.2126 * bedBase[0] + 0.7152 * bedBase[1] + 0.0722 * bedBase[2];
  const barDistThresh = Math.max(24, bedDistThresh * 1.15);
  const isBarPixel = (r: number, g: number, b: number): boolean => {
    if (Math.hypot(r - bedBase[0], g - bedBase[1], b - bedBase[2]) <= barDistThresh) return true;
    // Pitch-black plastic carrier bars under backlit film scans often read slightly darker than bed median.
    if (bedLuma < 35 && Math.max(r, g, b) < 26) return true;
    return false;
  };

  // Edge order: 0=top (TL->TR), 1=right (TR->BR), 2=bottom (BR->BL), 3=left (BL->TL)
  const edgeW = (Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y) +
    Math.hypot(corners[2].x - corners[3].x, corners[2].y - corners[3].y)) * 0.5;
  const edgeH = (Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y) +
    Math.hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y)) * 0.5;

  const lines: Line2D[] = [];
  const spans = [edgeH, edgeW, edgeH, edgeW];

  for (let side = 0; side < 4; side++) {
    const a = corners[side];
    const b = corners[(side + 1) % 4];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 20) return corners;
    const tx = dx / len, ty = dy / len;
    // Inward unit normal for CW quad in screen coordinates (+x right, +y down).
    const ix = -ty, iy = tx;
    const maxTrim = Math.max(4, Math.min(Math.round(spans[side] * 0.25), 64));
    const stations = 36;
    const bedFrac = new Float32Array(maxTrim + 1);

    for (let s = 0; s <= maxTrim; s++) {
      let barCount = 0;
      let validCount = 0;
      for (let k = 0; k < stations; k++) {
        const f = 0.16 + (0.68 * k) / (stations - 1);
        const sx = a.x + dx * f + ix * s;
        const sy = a.y + dy * f + iy * s;
        if (sx < 1 || sy < 1 || sx >= cw - 1 || sy >= ch - 1) continue;
        const [r, g, bVal] = sampleRgbBilinear(p, cw, ch, sx, sy);
        if (isBarPixel(r, g, bVal)) barCount++;
        validCount++;
      }
      bedFrac[s] = validCount >= 8 ? barCount / validCount : 0;
    }

    // Find a genuine carrier bar (either starting at s=0 or separated by a brief sprocket-window lip <= 8 px)
    // followed by a sustained exposed-frame interior (>= 6 consecutive non-bar rows).
    let barRun = 0;
    let lastBar = -1;
    let trim = 0;
    for (let s = 0; s <= maxTrim; s++) {
      if (bedFrac[s] >= 0.70) {
        barRun++;
        lastBar = s;
      } else if (lastBar >= 0 && (barRun >= 2 || lastBar <= 1)) {
        // Check that at least 6 consecutive pixels inward are genuinely exposed frame (non-bar).
        let interiorOk = 0;
        const checkEnd = Math.min(maxTrim, s + 6);
        for (let t = s; t <= checkEnd; t++) {
          if (bedFrac[t] <= 0.45) interiorOk++;
        }
        if (interiorOk >= Math.min(5, checkEnd - s + 1)) {
          // Only accept a bar that started near the edge (<= 10 px lip if jumped over sprocket window).
          const barStart = lastBar - barRun + 1;
          if (barStart <= 10) {
            trim = s;
            break;
          }
        }
        barRun = 0;
      } else {
        barRun = 0;
      }
    }

    // Also handle edge resting directly on a bar extending to near `lastBar` if loop exited via upper bound.
    // Re-express shifted line: nx*x + ny*y = d where (nx, ny) = (ix, iy).
    const px = a.x + ix * trim;
    const py = a.y + iy * trim;
    lines.push({ nx: ix, ny: iy, d: ix * px + iy * py, inlierFrac: 1, contrast: 0 });
  }

  const tl = intersectLines(lines[3], lines[0]);
  const tr = intersectLines(lines[0], lines[1]);
  const br = intersectLines(lines[1], lines[2]);
  const bl = intersectLines(lines[2], lines[3]);
  if (!tl || !tr || !br || !bl) return corners;
  const trimmed: [Point2D, Point2D, Point2D, Point2D] = [tl, tr, br, bl];
  const newW = (Math.hypot(tr.x - tl.x, tr.y - tl.y) + Math.hypot(br.x - bl.x, br.y - bl.y)) * 0.5;
  const newH = (Math.hypot(bl.x - tl.x, bl.y - tl.y) + Math.hypot(br.x - tr.x, br.y - tr.y)) * 0.5;
  if (newW < edgeW * 0.5 || newH < edgeH * 0.5) return corners;
  return trimmed;
}

/** Measure sub-pixel edge peaks along each of the 4 sides of an oriented box in source-downsampled space. */
function refineQuadEdges(
  p: Uint8Array,
  cw: number,
  ch: number,
  corners: [Point2D, Point2D, Point2D, Point2D],
  searchBand: number,
): {
  refined: [Point2D, Point2D, Point2D, Point2D];
  inlierFrac: [number, number, number, number];
  edgeContrast: number;
  perspectiveSkewDeg: number;
} {
  // Order: 0=top (TL->TR), 1=right (TR->BR), 2=bottom (BR->BL), 3=left (BL->TL)
  const sampleEdge = (a: Point2D, b: Point2D, seed: number): Line2D | null => {
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const len = Math.hypot(dx, dy);
    if (len < 16) return null;
    // Pin edges sitting flush on the canvas boundary so interior photo content never pulls them diagonally.
    const onTop = a.y <= 3.5 && b.y <= 3.5;
    const onBot = a.y >= ch - 4.5 && b.y >= ch - 4.5;
    const onLeft = a.x <= 3.5 && b.x <= 3.5;
    const onRight = a.x >= cw - 4.5 && b.x >= cw - 4.5;
    if (onTop) return { nx: 0, ny: -1, d: -(a.y + b.y) * 0.5, inlierFrac: 0.75, contrast: 18 };
    if (onBot) return { nx: 0, ny: 1, d: (a.y + b.y) * 0.5, inlierFrac: 0.75, contrast: 18 };
    if (onLeft) return { nx: -1, ny: 0, d: -(a.x + b.x) * 0.5, inlierFrac: 0.75, contrast: 18 };
    if (onRight) return { nx: 1, ny: 0, d: (a.x + b.x) * 0.5, inlierFrac: 0.75, contrast: 18 };
    const tx = dx / len, ty = dy / len;
    // Outward normal for CW rectangle in screen coords (+x right, +y down)
    const nx = ty, ny = -tx;
    const steps = Math.max(16, Math.min(48, Math.round(len * 0.35)));
    const pts: Array<{ x: number; y: number; mag: number }> = [];

    for (let s = 0; s < steps; s++) {
      const f = 0.14 + (0.72 * s) / Math.max(1, steps - 1);
      const bx = a.x + dx * f;
      const by = a.y + dy * f;
      let bestMag = 0;
      let bestOff = 0;
      // Scan across edge normal to locate strongest color gradient transition.
      for (let off = -searchBand; off <= searchBand; off += 1) {
        const pxIn = bx - nx * (off + 1.5);
        const pyIn = by - ny * (off + 1.5);
        const pxOut = bx + nx * (off + 1.5);
        const pyOut = by + ny * (off + 1.5);
        if (pxIn < 1 || pyIn < 1 || pxIn >= cw - 1 || pyIn >= ch - 1 ||
            pxOut < 1 || pyOut < 1 || pxOut >= cw - 1 || pyOut >= ch - 1) continue;
        // Centered gradient across position `off`: compare (off - 1.5) vs (off + 1.5) along normal
        const cA = sampleRgbBilinear(p, cw, ch, bx + nx * (off - 1.5), by + ny * (off - 1.5));
        const cB = sampleRgbBilinear(p, cw, ch, bx + nx * (off + 1.5), by + ny * (off + 1.5));
        const mag = Math.hypot(cB[0] - cA[0], cB[1] - cA[1], cB[2] - cA[2]);
        if (mag > bestMag) {
          bestMag = mag;
          bestOff = off;
        }
      }
      if (bestMag >= 10) {
        pts.push({ x: bx + nx * bestOff, y: by + ny * bestOff, mag: bestMag });
      }
    }
    return fitLineRansac(pts, 1.8, seed);
  };

  const lTop = sampleEdge(corners[0], corners[1], 101);
  const lRight = sampleEdge(corners[1], corners[2], 202);
  const lBot = sampleEdge(corners[2], corners[3], 303);
  const lLeft = sampleEdge(corners[3], corners[0], 404);

  const lineAngle = (l: Line2D): number => Math.atan2(l.nx, -l.ny) * (180 / Math.PI);
  const pairDiff = (a: number, b: number): number => {
    let d = Math.abs(a - b) % 180;
    if (d > 90) d = 180 - d;
    return d;
  };
  const validLines = [lLeft, lRight, lTop, lBot].filter((l): l is Line2D => l !== null);
  const partialInlierFrac: [number, number, number, number] = [
    lLeft?.inlierFrac ?? 0,
    lRight?.inlierFrac ?? 0,
    lTop?.inlierFrac ?? 0,
    lBot?.inlierFrac ?? 0,
  ];
  const partialContrast = validLines.length > 0 ? median(validLines.map((l) => l.contrast)) : 0;
  const partialSkew = Math.max(
    lTop && lBot ? pairDiff(lineAngle(lTop), lineAngle(lBot)) : 0,
    lLeft && lRight ? pairDiff(lineAngle(lLeft), lineAngle(lRight)) : 0,
  );
  const fallback = {
    refined: corners,
    inlierFrac: partialInlierFrac,
    edgeContrast: partialContrast,
    perspectiveSkewDeg: partialSkew,
  };
  if (!lTop || !lRight || !lBot || !lLeft) return fallback;

  const tl = intersectLines(lLeft, lTop);
  const tr = intersectLines(lTop, lRight);
  const br = intersectLines(lRight, lBot);
  const bl = intersectLines(lBot, lLeft);
  if (!tl || !tr || !br || !bl) return fallback;

  // Sanity guard: refined corners shouldn't wander wildly far from the OBB corners.
  const maxDrift = Math.max(searchBand * 2.2, 16);
  const refined: [Point2D, Point2D, Point2D, Point2D] = [tl, tr, br, bl];
  for (let i = 0; i < 4; i++) {
    if (Math.hypot(refined[i].x - corners[i].x, refined[i].y - corners[i].y) > maxDrift) {
      return fallback;
    }
  }

  return { refined, inlierFrac: partialInlierFrac, edgeContrast: partialContrast, perspectiveSkewDeg: partialSkew };
}

/**
 * Analyze a negative/scan image to detect film strip, inner exposed frame (excluding rebate & sprockets),
 * full 0–360° mod 90° orientation, optional perspective skew (4-edge RANSAC quad), and honest quality metrics.
 * Results are memoized per source buffer via WeakMap.
 */
export function analyzeFilmFrame(img: ImageData): FrameResult | null {
  const { width: w, height: h, data: srcData } = img;
  if (w < 120 || h < 120) return null;

  const sig = bufferSignature(srcData, w, h);
  const cached = frameCache.get(srcData);
  if (cached && cached.width === w && cached.height === h && cached.sig === sig) {
    return cached.result;
  }

  const result = analyzeFilmFrameUncached(srcData, w, h);
  frameCache.set(srcData, { width: w, height: h, sig, result });
  return result;
}

function analyzeFilmFrameUncached(srcData: Uint8ClampedArray, w: number, h: number): FrameResult | null {
  const { p: rawP, cw, ch } = downsampleRgbBox(srcData, w, h, 400);
  const p = smoothRgb3x3(rawP, cw, ch);
  const n = cw * ch;
  const border = Math.max(2, Math.round(Math.min(cw, ch) * 0.04));
  const outerBorder = Math.max(1, Math.min(3, Math.round(Math.min(cw, ch) * 0.015)));

  // Sample quiet border pixels per side to detect genuine uniform bed/rebate borders vs full-bleed photo content,
  // plus outer-strip dark-bed fallback when a thin dark holder meets an inner bright film rebate inside `border`.
  const sideRefs: number[][][] = [[[],[],[]], [[],[],[]], [[],[],[]], [[],[],[]]];
  const sideDarkOuter: number[][][] = [[[],[],[]], [[],[],[]], [[],[],[]], [[],[],[]]];
  const sideOuterTotal = [0, 0, 0, 0];
  const sideQuiet = [0, 0, 0, 0]; // top, bottom, left, right
  const sideTotal = [0, 0, 0, 0];
  for (let y = 1; y < ch - 1; y++) {
    for (let x = 1; x < cw - 1; x++) {
      const onTop = y <= border;
      const onBot = y >= ch - 1 - border;
      const onLeft = x <= border;
      const onRight = x >= cw - 1 - border;
      if (!onTop && !onBot && !onLeft && !onRight) continue;
      const i = (y * cw + x) * 4;
      if (p[i + 3] < 128) continue;
      const j = i + 4;
      const k = i + cw * 4;
      const edge = Math.abs(p[i] - p[j]) + Math.abs(p[i + 1] - p[j + 1]) + Math.abs(p[i + 2] - p[j + 2])
        + Math.abs(p[i] - p[k]) + Math.abs(p[i + 1] - p[k + 1]) + Math.abs(p[i + 2] - p[k + 2]);
      const outerFlags = [y <= outerBorder, y >= ch - 1 - outerBorder, x <= outerBorder, x >= cw - 1 - outerBorder];
      const isDarkPx = p[i] + p[i + 1] + p[i + 2] < 105 && edge < 36;
      const flags = [onTop, onBot, onLeft, onRight];
      for (let s = 0; s < 4; s++) {
        if (!flags[s]) continue;
        sideTotal[s]++;
        if (edge < 36) {
          sideQuiet[s]++;
          sideRefs[s][0].push(p[i]);
          sideRefs[s][1].push(p[i + 1]);
          sideRefs[s][2].push(p[i + 2]);
        }
        if (outerFlags[s]) {
          sideOuterTotal[s]++;
          if (isDarkPx) {
            sideDarkOuter[s][0].push(p[i]);
            sideDarkOuter[s][1].push(p[i + 1]);
            sideDarkOuter[s][2].push(p[i + 2]);
          }
        }
      }
    }
  }

  // Keep only sides that are genuinely uniform, preferring the cleanest sides or thin outer dark holder strips.
  const candidateSides = [0, 1, 2, 3].filter(s => {
    if (sideTotal[s] > 0 && sideQuiet[s] / sideTotal[s] >= 0.45 && sideRefs[s][0].length >= 16) {
      const sr = sideRefs[s][0], sg = sideRefs[s][1], sb = sideRefs[s][2];
      const mr = median(sr), mg = median(sg), mb = median(sb);
      const ds = sr.map((_, idx) => Math.hypot(sr[idx] - mr, sg[idx] - mg, sb[idx] - mb)).sort((a, b) => a - b);
      const isDarkBedSide = mr + mg + mb < 96;
      if (percentile(ds, 0.8) <= 32 || (isDarkBedSide && percentile(ds, 0.60) <= 22)) return true;
    }
    const od = sideDarkOuter[s];
    if (sideOuterTotal[s] >= 12 && od[0].length >= Math.max(12, Math.floor(sideOuterTotal[s] * 0.55))) {
      const mr = median(od[0]), mg = median(od[1]), mb = median(od[2]);
      const ds = od[0].map((_, idx) => Math.hypot(od[0][idx] - mr, od[1][idx] - mg, od[2][idx] - mb)).sort((a, b) => a - b);
      if (percentile(ds, 0.70) <= 24) {
        sideRefs[s] = od;
        return true;
      }
    }
    return false;
  });
  const buildStripResult = (): FrameResult | null => {
    const strip = detectStripCenterCorners(p, cw, ch);
    if (!strip) return null;
    const stripBed: [number, number, number] = [14, 14, 14];
    const searchBand = Math.max(4, Math.min(8, Math.round(Math.min(cw, ch) * 0.025)));
    const quad = refineQuadEdges(p, cw, ch, strip.corners, searchBand);
    const finalSmall = trimDarkCarrierBars(p, cw, ch, quad.refined, stripBed, 28);
    const edgeAngle = (a: Point2D, b: Point2D): number => Math.atan2(b.y - a.y, b.x - a.x) * (180 / Math.PI);
    const sideAngles = [
      foldAngle45(edgeAngle(finalSmall[0], finalSmall[1])),
      foldAngle45(edgeAngle(finalSmall[2], finalSmall[3])),
      foldAngle45(edgeAngle(finalSmall[1], finalSmall[2])),
      foldAngle45(edgeAngle(finalSmall[3], finalSmall[0])),
    ];
    const dominantTilt = foldAngle45(median(sideAngles));
    const corrAngle = clamp(-dominantTilt, -45, 45);
    const cleanAngle = Math.abs(corrAngle) < 0.05 ? 0 : corrAngle;
    const sx = w / cw;
    const sy = h / ch;
    const corners = finalSmall.map((pt) => ({
      x: clamp(pt.x * sx, 0, w),
      y: clamp(pt.y * sy, 0, h),
    })) as [Point2D, Point2D, Point2D, Point2D];
    const edgeW = (Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y) +
      Math.hypot(corners[2].x - corners[3].x, corners[2].y - corners[3].y)) * 0.5;
    const edgeH = (Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y) +
      Math.hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y)) * 0.5;
    if (edgeW < w * 0.20 || edgeH < h * 0.20) return null;
    const xs = corners.map((c) => c.x);
    const ys = corners.map((c) => c.y);
    const ax0 = Math.round(Math.min(...xs));
    const ay0 = Math.round(Math.min(...ys));
    const ax1 = Math.round(Math.max(...xs));
    const ay1 = Math.round(Math.max(...ys));
    const meanInlier = (quad.inlierFrac[0] + quad.inlierFrac[1] + quad.inlierFrac[2] + quad.inlierFrac[3]) * 0.25;
    const contrastScore = clamp(quad.edgeContrast / 36, 0, 1);
    const confidence = clamp(0.45 + 0.35 * meanInlier + 0.20 * contrastScore, 0.45, 0.96);
    const obbAspect = Math.max(edgeW, edgeH) / Math.max(1, Math.min(edgeW, edgeH));
    return {
      x: ax0,
      y: ay0,
      w: Math.max(1, ax1 - ax0),
      h: Math.max(1, ay1 - ay0),
      angle: cleanAngle,
      confidence,
      quality: 'good',
      stripFound: true,
      frameFound: true,
      borderSides: 2,
      sprocketsDetected: false,
      obb: {
        cx: (corners[0].x + corners[1].x + corners[2].x + corners[3].x) * 0.25,
        cy: (corners[0].y + corners[1].y + corners[2].y + corners[3].y) * 0.25,
        w: edgeW,
        h: edgeH,
        angleDeg: dominantTilt,
      },
      corners,
      perspectiveSkewDeg: quad.perspectiveSkewDeg,
      aspect: obbAspect,
      fillRatio: 0.95,
      edgeInlierFrac: quad.inlierFrac,
      edgeContrast: quad.edgeContrast,
      reasons: ['MULTI_FRAME_STRIP'],
    };
  };

  // Multi-frame strip first if the outer border fails cleanly OR spans multiple frames horizontally/vertically.
  const borderSides = candidateSides.length;
  if (borderSides < 2) return buildStripResult();
  const refs: number[][] = [[], [], []];
  for (const s of candidateSides) {
    for (let c = 0; c < 3; c++) refs[c].push(...sideRefs[s][c]);
  }
  if (refs[0].length < 50) return buildStripResult();

  const base: [number, number, number] = [median(refs[0]), median(refs[1]), median(refs[2])];

  // Track per-side border statistics so smooth uneven-backlight gradients aren't mistaken for full-bleed photos.
  const sideStats = candidateSides.map((s) => {
    const sr = sideRefs[s][0];
    const sg = sideRefs[s][1];
    const sb = sideRefs[s][2];
    const mr = median(sr);
    const mg = median(sg);
    const mb = median(sb);
    const ds = sr.map((_, idx) => Math.hypot(sr[idx] - mr, sg[idx] - mg, sb[idx] - mb)).sort((a, b) => a - b);
    return {
      s,
      med: [mr, mg, mb] as [number, number, number],
      mad: percentile(ds, 0.5),
      p80: percentile(ds, 0.8),
    };
  });
  let maxSidePairDist = 0;
  for (let a = 0; a < sideStats.length; a++) {
    for (let b = a + 1; b < sideStats.length; b++) {
      const sa = sideStats[a]!.med;
      const sb = sideStats[b]!.med;
      const d = Math.hypot(sa[0] - sb[0], sa[1] - sb[1], sa[2] - sb[2]);
      if (d > maxSidePairDist) maxSidePairDist = d;
    }
  }
  const uniformSideModel = sideStats.length >= 2 && maxSidePairDist <= 115 && sideStats.every((st) => st.p80 <= 26);

  // Check pooled border spread — reject textured full-bleed photos (e.g. borderless demo scan).
  const borderDists: number[] = [];
  for (let i = 0; i < refs[0].length; i++) {
    borderDists.push(Math.hypot(refs[0][i] - base[0], refs[1][i] - base[1], refs[2][i] - base[2]));
  }
  borderDists.sort((a, b) => a - b);
  const borderMad = uniformSideModel && percentile(borderDists, 0.8) > 38
    ? median(sideStats.map((st) => st.mad))
    : percentile(borderDists, 0.5);
  const borderP80 = percentile(borderDists, 0.8);
  const useGradientBg = borderP80 > 38 && uniformSideModel;
  const isDarkBed = base[0] + base[1] + base[2] < 90;
  const mayTryMountRidge = borderSides >= 3 && (isDarkBed || borderP80 <= 75);
  if (!useGradientBg && borderP80 > 38 && !(isDarkBed && percentile(borderDists, 0.65) <= 26) && !mayTryMountRidge) {
    return buildStripResult();
  }

  // Build adaptive RGB-distance threshold separating foreground from background bed/rebate.
  const allDists = new Float32Array(n);
  const distSample: number[] = [];
  if (useGradientBg) {
    const denomW = Math.max(1, cw - 1);
    const denomH = Math.max(1, ch - 1);
    for (let y = 0; y < ch; y++) {
      const v = y / denomH;
      for (let x = 0; x < cw; x++) {
        const i = y * cw + x;
        const j = i * 4;
        if (p[j + 3] < 128) continue;
        const u = x / denomW;
        let wr = 0, wg = 0, wb = 0, ws = 0;
        for (const st of sideStats) {
          const distEdge = st.s === 0 ? v : st.s === 1 ? 1 - v : st.s === 2 ? u : 1 - u;
          const wgt = 1 / (distEdge + 0.08);
          wr += st.med[0] * wgt;
          wg += st.med[1] * wgt;
          wb += st.med[2] * wgt;
          ws += wgt;
        }
        const d = rgbDist(p, j, wr / ws, wg / ws, wb / ws);
        allDists[i] = d;
        if ((i & 15) === 0) distSample.push(d);
      }
    }
  } else {
    for (let i = 0; i < n; i++) {
      const j = i * 4;
      if (p[j + 3] < 128) continue;
      const d = rgbDist(p, j, base[0], base[1], base[2]);
      allDists[i] = d;
      if ((i & 15) === 0) distSample.push(d);
    }
  }
  distSample.sort((a, b) => a - b);
  const fgP90 = percentile(distSample, 0.90);
  // If entire image is essentially flat (no foreground object contrasting with border), bail out.
  if (fgP90 < Math.max(16, borderMad * 3.5)) return null;
  const distThresh = clamp(Math.max(16, borderMad * 4.0, Math.min(48, fgP90 * 0.30)), 16, 48);

  const content = new Uint8Array(n);
  let contentTotal = 0;
  for (let i = 0; i < n; i++) {
    if (p[i * 4 + 3] >= 128 && allDists[i] > distThresh) {
      content[i] = 1;
      contentTotal++;
    }
  }
  const cleanDarkRim = isDarkBed && borderP80 <= 22 && borderSides >= 2;
  // Reject tiny specks or borderless scenes where nearly every pixel differs from border median.
  if (contentTotal < n * 0.06 || contentTotal > n * (cleanDarkRim ? 0.990 : 0.965)) return buildStripResult();

  // 3x3 morphological closing heals pinholes / grain specks while preserving separate sprocket gaps.
  const dil = new Uint8Array(n);
  const closed = new Uint8Array(n);
  for (let y = 1; y < ch - 1; y++) {
    const row = y * cw;
    for (let x = 1; x < cw - 1; x++) {
      const i = row + x;
      if (content[i] || content[i - 1] || content[i + 1] ||
          content[i - cw] || content[i + cw] ||
          content[i - cw - 1] || content[i - cw + 1] ||
          content[i + cw - 1] || content[i + cw + 1]) {
        dil[i] = 1;
      }
    }
  }
  for (let y = 2; y < ch - 2; y++) {
    const row = y * cw;
    for (let x = 2; x < cw - 2; x++) {
      const i = row + x;
      if (dil[i] && dil[i - 1] && dil[i + 1] &&
          dil[i - cw] && dil[i + cw] &&
          dil[i - cw - 1] && dil[i - cw + 1] &&
          dil[i + cw - 1] && dil[i + cw + 1]) {
        closed[i] = 1;
      }
    }
  }

  // Connected components — pick best centered, dense, reasonable-aspect component via OBB (NOT AABB!).
  const labels = new Int32Array(n).fill(-1);
  const queue = new Int32Array(n);
  let bestScore = 0;
  let bestObb: Obb | null = null;
  let bestArea = 0;
  let bestFill = 0;
  let count = 0;

  for (let start = 0; start < n; start++) {
    if (!closed[start] || labels[start] >= 0) continue;
    let head = 0, tail = 1, sx = 0, sy = 0;
    const boundary: Point2D[] = [];
    queue[0] = start;
    labels[start] = count;
    while (head < tail) {
      const i = queue[head++];
      const x = i % cw;
      const y = (i / cw) | 0;
      sx += x; sy += y;
      let isEdge = false;
      const n0 = x > 0 ? i - 1 : -1;
      const n1 = x < cw - 1 ? i + 1 : -1;
      const n2 = y > 0 ? i - cw : -1;
      const n3 = y < ch - 1 ? i + cw : -1;
      if (n0 >= 0 && closed[n0]) { if (labels[n0] < 0) { labels[n0] = count; queue[tail++] = n0; } } else isEdge = true;
      if (n1 >= 0 && closed[n1]) { if (labels[n1] < 0) { labels[n1] = count; queue[tail++] = n1; } } else isEdge = true;
      if (n2 >= 0 && closed[n2]) { if (labels[n2] < 0) { labels[n2] = count; queue[tail++] = n2; } } else isEdge = true;
      if (n3 >= 0 && closed[n3]) { if (labels[n3] < 0) { labels[n3] = count; queue[tail++] = n3; } } else isEdge = true;
      if (isEdge) boundary.push({ x, y });
    }
    count++;
    if (tail < n * 0.06 || boundary.length < 16) continue;

    // Reduce huge boundary point sets via 64-angle directional extrema so no convex-hull corner is ever skipped.
    let hullInput = boundary;
    if (boundary.length > 256) {
      const extrema = new Set<number>();
      for (let a = 0; a < 64; a++) {
        const theta = (a * Math.PI) / 64;
        const ca = Math.cos(theta);
        const sa = Math.sin(theta);
        let minP = Infinity, maxP = -Infinity, minIdx = 0, maxIdx = 0;
        for (let bi = 0; bi < boundary.length; bi++) {
          const pVal = boundary[bi].x * ca + boundary[bi].y * sa;
          if (pVal < minP) { minP = pVal; minIdx = bi; }
          if (pVal > maxP) { maxP = pVal; maxIdx = bi; }
        }
        extrema.add(minIdx);
        extrema.add(maxIdx);
      }
      hullInput = Array.from(extrema, (idx) => boundary[idx]);
    }
    const hull = convexHull(hullInput);
    const obb = minAreaObb(hull);
    const aspect = Math.max(obb.w, obb.h) / Math.max(1, Math.min(obb.w, obb.h));
    const fill = tail / Math.max(1, obb.area);

    // Supports up to 4:1 panoramics (incl. XPan 65:24 = 2.71 & 3:1) at ANY angle 0–360°!
    if (aspect <= 4.2 && fill >= 0.58) {
      const dist = Math.hypot(sx / tail - cw / 2, sy / tail - ch / 2) / Math.hypot(cw / 2, ch / 2);
      const score = tail * fill * Math.max(0.05, 1 - 1.1 * dist);
      if (score > bestScore) {
        bestScore = score;
        bestObb = obb;
        bestArea = tail;
        bestFill = fill;
      }
    }
  }

  // Fallback for low-RGB-contrast cardboard/paper slide mounts OR dark mounts with bevel apertures
  // (where corners vignette or flood-fill leaves low fill), leaving a gradient boundary on 4 sides.
  let usedMountRidge = false;
  if (
    ((!bestObb || bestArea <= 0) || borderP80 > 38 || bestFill < (isDarkBed ? 0.72 : 0.75)) &&
    borderSides >= 3 &&
    (isDarkBed || borderP80 <= 75)
  ) {
    const baseLum = base[0] * 0.2126 + base[1] * 0.7152 + base[2] * 0.0722;
    const findMountRidge = (horizontal: boolean, fromEnd: boolean): number | null => {
      const span = horizontal ? ch : cw;
      const along = horizontal ? cw : ch;
      const dMin = Math.max(4, Math.floor(span * 0.03));
      const dMax = Math.floor(span * 0.25);
      const t0 = Math.floor(along * 0.22);
      const t1 = Math.floor(along * 0.78);
      let bestScore = 0;
      let bestD = -1;
      for (let d = dMin; d <= dMax; d++) {
        const idx = fromEnd ? span - 1 - d : d;
        let gradSum = 0;
        let darkCount = 0;
        let brightInCount = 0;
        let cnt = 0;
        for (let t = t0; t < t1; t += 2) {
          const idxOut = fromEnd ? Math.min(span - 1, idx + 2) : Math.max(0, idx - 2);
          const idxIn = fromEnd ? Math.max(0, idx - 2) : Math.min(span - 1, idx + 2);
          const pCur = ((horizontal ? idx * cw + t : t * cw + idx)) * 4;
          const pOut = ((horizontal ? idxOut * cw + t : t * cw + idxOut)) * 4;
          const pIn = ((horizontal ? idxIn * cw + t : t * cw + idxIn)) * 4;
          const dOut = Math.hypot(p[pCur] - p[pOut], p[pCur + 1] - p[pOut + 1], p[pCur + 2] - p[pOut + 2]);
          const dStep = Math.hypot(p[pIn] - p[pOut], p[pIn + 1] - p[pOut + 1], p[pIn + 2] - p[pOut + 2]);
          const lumCur = 0.2126 * p[pCur] + 0.7152 * p[pCur + 1] + 0.0722 * p[pCur + 2];
          const lumIn = 0.2126 * p[pIn] + 0.7152 * p[pIn + 1] + 0.0722 * p[pIn + 2];
          if (lumCur < baseLum * 0.78) darkCount++;
          if (Math.max(lumCur, lumIn) > baseLum + 24) brightInCount++;
          gradSum += Math.max(dOut, dStep);
          cnt++;
        }
        if (cnt < 10) continue;
        const meanG = gradSum / cnt;
        const darkFrac = darkCount / cnt;
        const brightInFrac = brightInCount / cnt;
        const condOk = isDarkBed ? brightInFrac >= 0.35 : darkFrac >= 0.04;
        const score = meanG * (1 + (isDarkBed ? brightInFrac * 0.8 : darkFrac * 1.4));
        if (meanG >= 18 && condOk && score > bestScore) {
          bestScore = score;
          bestD = fromEnd ? span - 1 - d : d;
        }
      }
      return bestD >= 0 ? bestD : null;
    };
    const mTop = findMountRidge(true, false);
    const mBot = findMountRidge(true, true);
    const mLeft = findMountRidge(false, false);
    const mRight = findMountRidge(false, true);
    if (mTop !== null && mBot !== null && mLeft !== null && mRight !== null) {
      const mw = mRight - mLeft;
      const mh = mBot - mTop;
      if (mw >= cw * 0.40 && mw <= cw * 0.94 && mh >= ch * 0.40 && mh <= ch * 0.94 && mw * mh > bestArea * 1.05) {
        bestObb = {
          cx: (mLeft + mRight) * 0.5,
          cy: (mTop + mBot) * 0.5,
          w: mw,
          h: mh,
          angleDeg: 0,
          area: mw * mh,
          corners: [
            { x: mLeft, y: mTop },
            { x: mRight, y: mTop },
            { x: mRight, y: mBot },
            { x: mLeft, y: mBot },
          ],
        };
        bestArea = mw * mh;
        bestFill = 0.95;
        usedMountRidge = true;
      }
    }
  }

  if (!bestObb || bestArea <= 0) return buildStripResult();

  // Reject components that merely mirror the entire image canvas without a real border margin.
  // Allow 3-sided mounted slides/holders or clean thin-dark-rim scanner frames.
  if (!cleanDarkRim && ((borderSides < 3 && bestArea > n * 0.90) || (borderSides === 3 && bestArea > n * 0.955))) {
    return buildStripResult();
  }

  // If the detected strip OBB spans across adjacent frames divided by inter-frame rebate bars (e.g. _DSF9228, _DSF9229)
  // AND did not already isolate 3+ sides on a holder/mount, split on the parallel dividers.
  if (borderSides < 3 && (bestObb.w > cw * 0.72 || bestObb.h > ch * 0.72)) {
    const stripRes = buildStripResult();
    if (stripRes) return stripRes;
  }

  // Level 2: Separate inner exposed frame from uniform film rebate & sprocket holes inside the strip OBB.
  const sep = separateInnerFrame(p, cw, ch, bestObb, base, distThresh, usedMountRidge);
  let targetCorners = bestObb.corners;
  let targetObb = bestObb;
  let stripCornersSmall: [Point2D, Point2D, Point2D, Point2D] | undefined;

  if (sep.innerBounds) {
    const rad = (bestObb.angleDeg * Math.PI) / 180;
    const ux = Math.cos(rad), uy = Math.sin(rad);
    const vx = -uy, vy = ux;
    const { u0, u1, v0, v1 } = sep.innerBounds;
    const toWorld = (u: number, v: number): Point2D => ({
      x: bestObb!.cx + u * ux + v * vx,
      y: bestObb!.cy + u * uy + v * vy,
    });
    stripCornersSmall = bestObb.corners;
    targetCorners = [toWorld(u0, v0), toWorld(u1, v0), toWorld(u1, v1), toWorld(u0, v1)];
    const iw = Math.max(1, u1 - u0);
    const ih = Math.max(1, v1 - v0);
    const icu = (u0 + u1) * 0.5;
    const icv = (v0 + v1) * 0.5;
    targetObb = {
      cx: bestObb.cx + icu * ux + icv * vx,
      cy: bestObb.cy + icu * uy + icv * vy,
      w: iw,
      h: ih,
      angleDeg: bestObb.angleDeg,
      area: iw * ih,
      corners: targetCorners,
    };
  }

  // Trim pitch-black carrier bars OR asymmetric neighbor-frame slivers separated by an inter-frame divider
  // inside targetObb (e.g. 16778_old_2 / IMG_7286 where ruled paper bordered all 4 outer sides).
  const trimAsymmetricNeighborSliver = (): void => {
    if (sep.innerBounds && targetObb.w <= 40) return;
    const rad = (targetObb.angleDeg * Math.PI) / 180;
    const ux = Math.cos(rad), uy = Math.sin(rad);
    const vx = -uy, vy = ux;
    const pw = Math.max(24, Math.round(targetObb.w));
    const ph = Math.max(24, Math.round(targetObb.h));
    if (pw < ph * 1.15) return;
    const hw = targetObb.w * 0.5;
    const hh = targetObb.h * 0.5;
    const du = targetObb.w / pw;
    const dv = targetObb.h / ph;
    const y0 = Math.floor(ph * 0.16);
    const y1 = Math.floor(ph * 0.84);
    const isDivCol = new Uint8Array(pw);
    const colMeds: Array<[number, number, number]> = [];
    for (let px = 0; px < pw; px++) {
      const u = -hw + (px + 0.5) * du;
      const rs: number[] = [], gs: number[] = [], bs: number[] = [];
      for (let py = y0; py < y1; py += 2) {
        const v = -hh + (py + 0.5) * dv;
        const sx = targetObb.cx + u * ux + v * vx;
        const sy = targetObb.cy + u * uy + v * vy;
        const [r, g, bVal] = sampleRgbBilinear(p, cw, ch, sx, sy);
        rs.push(r); gs.push(g); bs.push(bVal);
      }
      rs.sort((a, b) => a - b); gs.sort((a, b) => a - b); bs.sort((a, b) => a - b);
      const mr = percentile(rs, 0.5), mg = percentile(gs, 0.5), mb = percentile(bs, 0.5);
      const spr = Math.max(
        percentile(rs, 0.85) - percentile(rs, 0.15),
        percentile(gs, 0.85) - percentile(gs, 0.15),
        percentile(bs, 0.85) - percentile(bs, 0.15),
      );
      colMeds.push([mr, mg, mb]);
      if (spr <= 16 && Math.max(mr, mg, mb) >= 120) isDivCol[px] = 1;
    }
    const maxL = Math.max(...colMeds.map((c, idx) => (isDivCol[idx] ? c[0] + c[1] + c[2] : 0)));
    if (maxL < 260) return;
    // Check for a bright divider leaving > 64% main frame and < 26% neighbor sliver on left or right.
    let bestSplit: { nextU0: number; nextU1: number } | null = null;
    for (let px = Math.floor(pw * 0.70); px < Math.floor(pw * 0.96); px++) {
      if (!isDivCol[px]) continue;
      if (colMeds[px][0] + colMeds[px][1] + colMeds[px][2] < maxL * 0.82) continue;
      const divRgb = colMeds[px];
      let divStart = px;
      while (divStart > 0 && isDivCol[divStart - 1] && Math.hypot(colMeds[divStart - 1][0] - divRgb[0], colMeds[divStart - 1][1] - divRgb[1], colMeds[divStart - 1][2] - divRgb[2]) <= 18) divStart--;
      let divEnd = px;
      while (divEnd < pw - 1 && isDivCol[divEnd + 1] && Math.hypot(colMeds[divEnd + 1][0] - divRgb[0], colMeds[divEnd + 1][1] - divRgb[1], colMeds[divEnd + 1][2] - divRgb[2]) <= 18) divEnd++;
      const divW = divEnd - divStart + 1;
      if (divW >= 2 && divW <= Math.max(8, Math.round(pw * 0.12)) && divStart >= pw * 0.68 && pw - 1 - divEnd >= 4) {
        bestSplit = { nextU0: -hw, nextU1: -hw + divStart * du };
        break;
      }
      px = divEnd;
    }
    if (!bestSplit) {
      for (let px = Math.floor(pw * 0.30); px > Math.floor(pw * 0.04); px--) {
        if (!isDivCol[px]) continue;
        if (colMeds[px][0] + colMeds[px][1] + colMeds[px][2] < maxL * 0.82) continue;
        const divRgb = colMeds[px];
        let divStart = px;
        while (divStart > 0 && isDivCol[divStart - 1] && Math.hypot(colMeds[divStart - 1][0] - divRgb[0], colMeds[divStart - 1][1] - divRgb[1], colMeds[divStart - 1][2] - divRgb[2]) <= 18) divStart--;
        let divEnd = px;
        while (divEnd < pw - 1 && isDivCol[divEnd + 1] && Math.hypot(colMeds[divEnd + 1][0] - divRgb[0], colMeds[divEnd + 1][1] - divRgb[1], colMeds[divEnd + 1][2] - divRgb[2]) <= 18) divEnd++;
        const divW = divEnd - divStart + 1;
        if (divW >= 2 && divW <= Math.max(8, Math.round(pw * 0.12)) && pw - 1 - divEnd >= pw * 0.68 && divStart >= 4) {
          bestSplit = { nextU0: -hw + (divEnd + 1) * du, nextU1: hw };
          break;
        }
        px = divStart;
      }
    }
    if (bestSplit) {
      const toW = (u: number, v: number): Point2D => ({
        x: targetObb.cx + u * ux + v * vx,
        y: targetObb.cy + u * uy + v * vy,
      });
      if (!stripCornersSmall) stripCornersSmall = targetCorners;
      targetCorners = [toW(bestSplit.nextU0, -hh), toW(bestSplit.nextU1, -hh), toW(bestSplit.nextU1, hh), toW(bestSplit.nextU0, hh)];
      const nw = bestSplit.nextU1 - bestSplit.nextU0;
      const ncu = (bestSplit.nextU0 + bestSplit.nextU1) * 0.5;
      targetObb = {
        cx: targetObb.cx + ncu * ux,
        cy: targetObb.cy + ncu * uy,
        w: nw,
        h: targetObb.h,
        angleDeg: targetObb.angleDeg,
        area: nw * targetObb.h,
        corners: targetCorners,
      };
    }
  };
  trimAsymmetricNeighborSliver();

  // Trim any pitch-black film-carrier bars BEFORE edge refinement so gradient snapping cannot jump
  // outward across a dark bar onto brighter sprocket windows.
  const trimmedTargetCorners = trimDarkCarrierBars(p, cw, ch, targetCorners, base, distThresh);
  const trimShifted = trimmedTargetCorners.some((pt, i) => Math.hypot(pt.x - targetCorners[i].x, pt.y - targetCorners[i].y) > 1.5);

  // Stage C: Deterministic 4-edge RANSAC line fit for sub-pixel quad + perspective skew measurement.
  // Use a tighter band after carrier-bar trim so strong sprocket edges outside the bar never steal the fit.
  const searchBand = trimShifted || Boolean(sep.innerBounds)
    ? Math.max(4, Math.min(8, Math.round(Math.min(targetObb.w, targetObb.h) * 0.03)))
    : Math.max(8, Math.round(Math.min(targetObb.w, targetObb.h) * 0.12));
  const quad = refineQuadEdges(p, cw, ch, trimmedTargetCorners, searchBand);
  // Final safety trim removes any residual dark carrier bar introduced by edge refinement.
  const finalCornersSmall = trimDarkCarrierBars(p, cw, ch, quad.refined, base, distThresh);

  // Compute refined angle unwrapped around targetObb.angleDeg so ±45° edges never cancel out in median,
  // ignoring canvas-clipped boundary segments when genuine interior edges exist.
  const unwrap = (deg: number, ref: number): number => ref + foldAngle45(deg - ref);
  const edgeVecAngle = (a: Point2D, b: Point2D): number => Math.atan2(b.y - a.y, b.x - a.x) * (180 / Math.PI);
  const isClippedHorizontal = (a: Point2D, b: Point2D): boolean =>
    (a.y <= 2 && b.y <= 2) || (a.y >= ch - 3 && b.y >= ch - 3);
  const isClippedVertical = (a: Point2D, b: Point2D): boolean =>
    (a.x <= 2 && b.x <= 2) || (a.x >= cw - 3 && b.x >= cw - 3);
  const rawEdges: Array<[Point2D, Point2D, boolean]> = [
    [finalCornersSmall[0], finalCornersSmall[1], isClippedHorizontal(finalCornersSmall[0], finalCornersSmall[1])],
    [finalCornersSmall[2], finalCornersSmall[3], isClippedHorizontal(finalCornersSmall[2], finalCornersSmall[3])],
    [finalCornersSmall[1], finalCornersSmall[2], isClippedVertical(finalCornersSmall[1], finalCornersSmall[2])],
    [finalCornersSmall[3], finalCornersSmall[0], isClippedVertical(finalCornersSmall[3], finalCornersSmall[0])],
  ];
  const unclipped = rawEdges.filter(([, , clipped]) => !clipped);
  const sideAngles = (unclipped.length >= 2 ? unclipped : rawEdges).map(([a, b]) =>
    unwrap(edgeVecAngle(a, b), targetObb.angleDeg),
  );
  const dominantTilt = foldAngle45(median(sideAngles));
  // Correction angle in drawGeometry(): rotate clockwise by -dominantTilt to straighten.
  const corrAngle = clamp(-dominantTilt, -45, 45);
  const cleanAngle = Math.abs(corrAngle) < 0.05 ? 0 : corrAngle;

  // Map coordinates from downsampled (cw × ch) back to full source (w × h).
  const sx = w / cw;
  const sy = h / ch;
  const scalePt = (pt: Point2D): Point2D => ({
    x: clamp(pt.x * sx, 0, w),
    y: clamp(pt.y * sy, 0, h),
  });
  const corners = finalCornersSmall.map(scalePt) as [Point2D, Point2D, Point2D, Point2D];
  const stripCorners = stripCornersSmall
    ? (stripCornersSmall.map(scalePt) as [Point2D, Point2D, Point2D, Point2D])
    : undefined;

  // Compute oriented frame dimensions in full source pixels from refined corners.
  const edgeW = (Math.hypot(corners[1].x - corners[0].x, corners[1].y - corners[0].y) +
    Math.hypot(corners[2].x - corners[3].x, corners[2].y - corners[3].y)) * 0.5;
  const edgeH = (Math.hypot(corners[3].x - corners[0].x, corners[3].y - corners[0].y) +
    Math.hypot(corners[2].x - corners[1].x, corners[2].y - corners[1].y)) * 0.5;
  const cxFull = (corners[0].x + corners[1].x + corners[2].x + corners[3].x) * 0.25;
  const cyFull = (corners[0].y + corners[1].y + corners[2].y + corners[3].y) * 0.25;
  const obbAspect = Math.max(edgeW, edgeH) / Math.max(1, Math.min(edgeW, edgeH));
  if (edgeW < w * 0.20 && edgeH < h * 0.20) return null;

  // For backwards compatibility, x/y/w/h is the inner frame rect when nearly upright,
  // or the AABB of corners when tilted. New consumers should read `obb` / `corners`.
  const xs = corners.map(c => c.x);
  const ys = corners.map(c => c.y);
  const ax0 = Math.round(Math.min(...xs));
  const ay0 = Math.round(Math.min(...ys));
  const ax1 = Math.round(Math.max(...xs));
  const ay1 = Math.round(Math.max(...ys));

  // Honest quality & confidence calculation (zero fake slope-MAD-only 1.0 scores!).
  const minInlier = Math.min(...quad.inlierFrac);
  const meanInlier = (quad.inlierFrac[0] + quad.inlierFrac[1] + quad.inlierFrac[2] + quad.inlierFrac[3]) * 0.25;
  const contrastScore = clamp(quad.edgeContrast / 36, 0, 1);
  const fillScore = clamp((bestFill - 0.50) / 0.42, 0, 1);
  const skewPenalty = quad.perspectiveSkewDeg > 1.5 ? clamp(1 - (quad.perspectiveSkewDeg - 1.5) / 35, 0.55, 1) : 1;
  const confidence = clamp(
    (0.45 * meanInlier + 0.25 * fillScore + 0.20 * contrastScore + 0.10 * (borderSides / 4)) * skewPenalty,
    0,
    1,
  );

  const reasons: string[] = [];
  if (bestFill < 0.72) reasons.push('LOW_FILL_RATIO');
  if (minInlier < 0.55) reasons.push('WEAK_EDGE_SUPPORT');
  if (quad.edgeContrast < 16) reasons.push('LOW_EDGE_CONTRAST');
  if (quad.perspectiveSkewDeg > 1.5) reasons.push('PERSPECTIVE_SKEW');
  if (sep.sprocketsDetected) reasons.push('SPROCKETS_EXCLUDED');
  if (borderSides < 4) reasons.push('PARTIAL_BORDER');

  // Guard against borderless open-sky photos (e.g. 19960812D-11) where uniform bright sky touches outer
  // canvas margins without dark carrier bed, leaving a jagged low-contrast mast/building silhouette.
  if (
    !isDarkBed &&
    borderSides < 4 &&
    bestFill < 0.72 &&
    Math.min(...quad.inlierFrac) < 0.55 &&
    quad.edgeContrast < 32
  ) {
    return null;
  }

  const quality: FrameQuality =
    obbAspect <= 4.0 &&
    bestFill >= 0.65 &&
    minInlier >= 0.50 &&
    quad.edgeContrast >= 14 &&
    borderSides >= 2
      ? 'good'
      : 'weak';

  return {
    x: ax0,
    y: ay0,
    w: Math.max(1, ax1 - ax0),
    h: Math.max(1, ay1 - ay0),
    angle: cleanAngle,
    confidence,
    quality,
    stripFound: Boolean(stripCorners),
    frameFound: true,
    borderSides,
    sprocketsDetected: sep.sprocketsDetected,
    obb: { cx: cxFull, cy: cyFull, w: edgeW, h: edgeH, angleDeg: dominantTilt },
    corners,
    stripCorners,
    perspectiveSkewDeg: quad.perspectiveSkewDeg,
    aspect: obbAspect,
    fillRatio: bestFill,
    edgeInlierFrac: quad.inlierFrac,
    edgeContrast: quad.edgeContrast,
    reasons,
  };
}
