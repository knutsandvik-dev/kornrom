/** Negativ v2: robust per-channel color balancing, full-angle straighten, and geometry helpers. */
export type RGB = [number, number, number];
export interface Balance { shadows: RGB; highlights: RGB; }
export interface InscribedRect { x: number; y: number; w: number; h: number; }
export function clamp01(v: number): number { return Math.max(0, Math.min(1, Number.isFinite(v) ? v : 0)); }

/** Estimate low/high percentiles separately per RGB channel. Subsample to keep UI responsive. */
export function estimateBalance(data: Uint8ClampedArray, width: number, height: number, low = 0.01, high = 0.99, topExclude = 0.03): Balance {
  const hist = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const step = Math.max(1, Math.floor(Math.sqrt(width * height / 120000)));
  let count = 0;
  // Ignore 3% outer border, which often includes scanner frame or film rebate.
  for (let y = Math.floor(height * Math.max(0.03, Math.min(0.35, topExclude))); y < Math.ceil(height * 0.97); y += step) {
    for (let x = Math.floor(width * 0.03); x < Math.ceil(width * 0.97); x += step) {
      const k = (y * width + x) * 4;
      if (data[k + 3] < 128) continue;
      for (let c = 0; c < 3; c++) hist[c][data[k + c]]++;
      count++;
    }
  }
  const pct = (h: Uint32Array, fraction: number): number => {
    const target = Math.max(1, Math.ceil(count * fraction)); let sum = 0;
    for (let i = 0; i < 256; i++) { sum += h[i]; if (sum >= target) return i; }
    return 255;
  };
  const shadows = hist.map(h => pct(h, low)) as RGB;
  const highlights = hist.map(h => pct(h, high)) as RGB;
  return { shadows, highlights };
}

/** Blend independent RGB normalization with the existing result. 0 means unchanged. */
export function balancePositive(image: ImageData, strength: number, topExclude = 0.03, sample?: ImageData): ImageData { // NEGATIVLAB5B-ROI
  const amount = clamp01(strength);
  if (!amount) return image;
  const srcImg = sample ?? image;
  const { shadows, highlights } = estimateBalance(srcImg.data, srcImg.width, srcImg.height, 0.01, 0.99, sample ? 0.03 : topExclude);
  const oneMinus = 1 - amount;
  const luts = [0, 1, 2].map(c => {
    const sh = shadows[c];
    const invRange = 1 / Math.max(24, highlights[c] - sh);
    const lut = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
      const balanced = clamp01((v - sh) * invRange) * 255;
      lut[v] = Math.round(v * oneMinus + balanced * amount);
    }
    return lut;
  });
  const src = image.data;
  const result = new Uint8ClampedArray(src.length);
  const lutR = luts[0], lutG = luts[1], lutB = luts[2];
  for (let k = 0; k < src.length; k += 4) {
    result[k] = lutR[src[k]];
    result[k + 1] = lutG[src[k + 1]];
    result[k + 2] = lutB[src[k + 2]];
    result[k + 3] = src[k + 3];
  }
  return new ImageData(result, image.width, image.height);
}

/** Box-filter downsample RGBA image to a grayscale Float32Array luminance buffer. */
function downsampleLumaBox(image: { width: number; height: number; data: Uint8ClampedArray }, maxDim: number): { luma: Float32Array; w: number; h: number } {
  const { width: sw, height: sh, data: d } = image;
  const scale = Math.min(1, maxDim / Math.max(sw, sh));
  const dw = Math.max(16, Math.round(sw * scale));
  const dh = Math.max(16, Math.round(sh * scale));
  const out = new Float32Array(dw * dh);
  const rx = sw / dw;
  const ry = sh / dh;

  for (let dy = 0; dy < dh; dy++) {
    const y0 = Math.floor(dy * ry);
    const y1 = Math.min(sh, Math.max(y0 + 1, Math.ceil((dy + 1) * ry)));
    for (let dx = 0; dx < dw; dx++) {
      const x0 = Math.floor(dx * rx);
      const x1 = Math.min(sw, Math.max(x0 + 1, Math.ceil((dx + 1) * rx)));
      let sum = 0;
      let count = 0;
      for (let sy = y0; sy < y1; sy++) {
        let i = (sy * sw + x0) * 4;
        for (let sx = x0; sx < x1; sx++, i += 4) {
          if (d[i + 3] < 128) continue;
          sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
          count++;
        }
      }
      out[dy * dw + dx] = count > 0 ? sum / count : 0;
    }
  }
  return { luma: out, w: dw, h: dh };
}

/** Separable 3x3 Gaussian blur ([1, 2, 1] / 4) for isotropic gradient estimation. */
function blur3x3(src: Float32Array, w: number, h: number): Float32Array {
  const tmp = new Float32Array(w * h);
  const dst = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    tmp[row] = src[row];
    for (let x = 1; x < w - 1; x++) {
      tmp[row + x] = (src[row + x - 1] + 2 * src[row + x] + src[row + x + 1]) * 0.25;
    }
    tmp[row + w - 1] = src[row + w - 1];
  }
  for (let x = 0; x < w; x++) {
    dst[x] = tmp[x];
    dst[(h - 1) * w + x] = tmp[(h - 1) * w + x];
  }
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      dst[row + x] = (tmp[row - w + x] + 2 * tmp[row + x] + tmp[row + w + x]) * 0.25;
    }
  }
  return dst;
}

/** Fold any angle in degrees into (-45, +45]. */
function foldAngle45(deg: number): number {
  let a = ((deg % 90) + 90) % 90;
  if (a > 45) a -= 90;
  return a === 0 ? 0 : a;
}

/**
 * Detect dominant straight-edge orientation across the full 0–360° range (mod 90°).
 * Uses area downsampling + Gaussian smoothing + rotationally invariant Scharr 3x3 gradients
 * + 180-bin folded [0°, 90°) orientation histogram with parabolic sub-bin peak refinement.
 * Returns correction angle in [-45°, +45°] to pass clockwise to drawGeometry().
 */
export function estimateStraighten(image: ImageData): { angle: number; confidence: number } {
  if (image.width < 24 || image.height < 24) return { angle: 0, confidence: 0 };
  const { luma: rawLuma, w, h } = downsampleLumaBox(image, 480);
  const lumaSamples: number[] = [];
  for (let i = 0; i < rawLuma.length; i += 8) lumaSamples.push(rawLuma[i]!);
  lumaSamples.sort((a, b) => a - b);
  const lLo = lumaSamples[Math.floor(lumaSamples.length * 0.02)] ?? 0;
  const lHi = lumaSamples[Math.floor(lumaSamples.length * 0.98)] ?? 255;
  if (lHi - lLo >= 8 && lHi - lLo < 160) {
    const scale = 255 / (lHi - lLo);
    for (let i = 0; i < rawLuma.length; i++) {
      rawLuma[i] = Math.max(0, Math.min(255, (rawLuma[i]! - lLo) * scale));
    }
  }
  // Moderate isotropic Gaussian smoothing (sigma ~1.6) suppresses grain and staircase bias on shallow angles.
  const luma = blur3x3(blur3x3(blur3x3(rawLuma, w, h), w, h), w, h);

  const n = w * h;
  const gxs = new Float32Array(n);
  const gys = new Float32Array(n);
  const mags = new Float32Array(n);
  let strongCount = 0;
  const magSamples: number[] = [];

  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = row + x;
      // Scharr 3x3 normalized by 32 (optimal angular isotropy).
      const tl = luma[i - w - 1], tc = luma[i - w], tr = luma[i - w + 1];
      const ml = luma[i - 1],                      mr = luma[i + 1];
      const bl = luma[i + w - 1], bc = luma[i + w], br = luma[i + w + 1];
      const gx = (-3 * tl + 3 * tr - 10 * ml + 10 * mr - 3 * bl + 3 * br) * 0.03125;
      const gy = (-3 * tl - 10 * tc - 3 * tr + 3 * bl + 10 * bc + 3 * br) * 0.03125;
      const mag = Math.hypot(gx, gy);
      if (mag >= 2.5) {
        gxs[i] = gx;
        gys[i] = gy;
        mags[i] = mag;
        strongCount++;
        if ((strongCount & 7) === 0) magSamples.push(mag);
      }
    }
  }

  if (strongCount < 40 || magSamples.length < 5) return { angle: 0, confidence: 0 };
  magSamples.sort((a, b) => a - b);
  // Keep stronger structural edges (top ~35% of active gradients) to suppress texture/grain noise.
  const magThresh = Math.max(4, magSamples[Math.floor(magSamples.length * 0.65)] ?? 6);

  // Smooth the vector field locally via structure tensor (radius 3 => 7x7 window) to eliminate
  // discrete staircase quantization even at shallow angles (2°–8°).
  const jxx = new Float32Array(n);
  const jyy = new Float32Array(n);
  const jxy = new Float32Array(n);
  for (let y = 2; y < h - 2; y++) {
    const row = y * w;
    for (let x = 2; x < w - 2; x++) {
      const i = row + x;
      if (mags[i] < magThresh) continue;
      const gx = gxs[i], gy = gys[i];
      jxx[i] = gx * gx;
      jyy[i] = gy * gy;
      jxy[i] = gx * gy;
    }
  }
  const sjxx = blur3x3(blur3x3(jxx, w, h), w, h);
  const sjyy = blur3x3(blur3x3(jyy, w, h), w, h);
  const sjxy = blur3x3(blur3x3(jxy, w, h), w, h);

  const BINS = 180; // 0.5° bins spanning [0°, 90°)
  const hist = new Float64Array(BINS);
  let totalWeight = 0;
  let usedEdges = 0;

  // Prefer edges outside the very center when enough exist, otherwise include the full frame.
  const innerX0 = w * 0.25, innerX1 = w * 0.75;
  const innerY0 = h * 0.25, innerY1 = h * 0.75;

  const accumulate = (outerOnly: boolean): void => {
    hist.fill(0);
    totalWeight = 0;
    usedEdges = 0;
    for (let y = 3; y < h - 3; y++) {
      const inY = y > innerY0 && y < innerY1;
      const row = y * w;
      for (let x = 3; x < w - 3; x++) {
        if (outerOnly && inY && x > innerX0 && x < innerX1) continue;
        const i = row + x;
        const mag = mags[i];
        if (mag < magThresh) continue;
        const xx = sjxx[i], yy = sjyy[i], xy = sjxy[i];
        const tr = xx + yy;
        if (tr < 1e-4) continue;
        // Coherence measures how strongly edges in this local patch agree on one direction.
        const diff = xx - yy;
        const coh = Math.hypot(diff, 2 * xy) / tr;
        if (coh < 0.65) continue;
        const deg = 0.5 * Math.atan2(2 * xy, diff) * (180 / Math.PI);
        const folded = ((deg % 90) + 90) % 90;
        const fbin = folded * 2;
        const b0 = Math.floor(fbin) % BINS;
        const b1 = (b0 + 1) % BINS;
        const frac = fbin - Math.floor(fbin);
        const wt = mag * coh * coh;
        hist[b0] += wt * (1 - frac);
        hist[b1] += wt * frac;
        totalWeight += wt;
        usedEdges++;
      }
    }
  };

  // Edge-projection concentration (Radon variance) defeats discrete staircase aliasing on shallow 0.5–8° lines.
  const radonEstimate = (): { angle: number; confidence: number } => {
    const pts: Array<{ x: number; y: number; wt: number }> = [];
    const stride = Math.max(1, Math.floor(Math.sqrt(strongCount / 900)));
    let k = 0;
    const cx = w * 0.5;
    const cy = h * 0.5;
    for (let y = 3; y < h - 3; y++) {
      const row = y * w;
      for (let x = 3; x < w - 3; x++) {
        const m = mags[row + x]!;
        if (m < magThresh) continue;
        if (k++ % stride !== 0) continue;
        pts.push({ x: x - cx, y: y - cy, wt: Math.min(m, magThresh * 4) });
      }
    }
    if (pts.length < 40) return { angle: 0, confidence: 0 };
    const maxR = Math.ceil(Math.hypot(w, h) * 0.5) + 4;
    const binSize = 1.25;
    const nBins = Math.ceil((2 * maxR) / binSize) + 2;
    const hu = new Float64Array(nBins);
    const hv = new Float64Array(nBins);
    const evalAngle = (deg: number): number => {
      const rad = (deg * Math.PI) / 180;
      const ca = Math.cos(rad);
      const sa = Math.sin(rad);
      hu.fill(0);
      hv.fill(0);
      for (let i = 0; i < pts.length; i++) {
        const pt = pts[i]!;
        const bu = Math.floor((pt.x * ca - pt.y * sa + maxR) / binSize);
        const bv = Math.floor((pt.x * sa + pt.y * ca + maxR) / binSize);
        if (bu >= 0 && bu < nBins) hu[bu]! += pt.wt;
        if (bv >= 0 && bv < nBins) hv[bv]! += pt.wt;
      }
      let energy = 0;
      for (let b = 0; b < nBins; b++) {
        energy += hu[b]! * hu[b]! + hv[b]! * hv[b]!;
      }
      return energy;
    };
    const coarse: number[] = [];
    let bestCoarseIdx = 0;
    for (let deg = -45; deg < 45; deg++) {
      const e = evalAngle(deg);
      coarse.push(e);
      if (e > coarse[bestCoarseIdx]!) bestCoarseIdx = coarse.length - 1;
    }
    const sortedCoarse = [...coarse].sort((a, b) => a - b);
    const bgEnergy = sortedCoarse[Math.floor(sortedCoarse.length * 0.5)] || 1;
    const bestDegCoarse = -45 + bestCoarseIdx;
    let bestFine = bestDegCoarse;
    let bestE = -1;
    for (let s = -15; s <= 15; s++) {
      const d = bestDegCoarse + s * 0.1;
      const e = evalAngle(d);
      if (e > bestE) {
        bestE = e;
        bestFine = d;
      }
    }
    const excess = (bestE - bgEnergy) / Math.max(1e-6, bestE);
    const conf = Math.max(0, Math.min(1, (excess - 0.18) / 0.52));
    if (conf < 0.24) return { angle: 0, confidence: conf };
    const folded = foldAngle45(bestFine);
    return { angle: Math.abs(folded) < 0.05 ? 0 : Math.max(-45, Math.min(45, folded)), confidence: conf };
  };

  const scoreHistogram = (): { angle: number; confidence: number } => {
    if (usedEdges < 30 || totalWeight <= 0) return { angle: 0, confidence: 0 };
    const smooth = new Float64Array(BINS);
    for (let i = 0; i < BINS; i++) {
      smooth[i] = (hist[(i - 1 + BINS) % BINS] + 2 * hist[i] + hist[(i + 1) % BINS]) * 0.25;
    }
    let best = 0;
    for (let i = 1; i < BINS; i++) {
      if (smooth[i] > smooth[best]) best = i;
    }
    const ym = smooth[(best - 1 + BINS) % BINS];
    const y0 = smooth[best];
    const yp = smooth[(best + 1) % BINS];
    const denom = ym - 2 * y0 + yp;
    const delta = Math.abs(denom) > 1e-12 ? Math.max(-0.5, Math.min(0.5, 0.5 * (ym - yp) / denom)) : 0;
    const peakDeg = (((best + delta) * 0.5) % 90 + 90) % 90;
    let localWeight = 0;
    let secondPeak = 0;
    for (let i = 0; i < BINS; i++) {
      const dist = Math.min(Math.abs(i - best), BINS - Math.abs(i - best));
      if (dist <= 5) localWeight += hist[i];
      if (dist >= 16 && smooth[i] > secondPeak) secondPeak = smooth[i];
    }
    const concentration = localWeight / totalWeight;
    const dominance = secondPeak > 0 ? Math.min(1, Math.max(0, (y0 - secondPeak) / y0)) : 1;
    const confidence = Math.max(0, Math.min(1, concentration * (0.4 + 0.6 * dominance)));
    if (confidence < 0.24) return { angle: 0, confidence };
    const skew = foldAngle45(peakDeg);
    const angle = Math.max(-45, Math.min(45, -skew));
    return { angle: Math.abs(angle) < 0.05 ? 0 : angle, confidence };
  };

  const radon = radonEstimate();
  if (radon.confidence >= 0.30) return radon;

  accumulate(true);
  let res = scoreHistogram();
  if (usedEdges < 40 || res.confidence < 0.24) {
    accumulate(false);
    const fullRes = scoreHistogram();
    if (fullRes.confidence > res.confidence) res = fullRes;
  }
  return radon.confidence > res.confidence ? radon : res;
}

/**
 * Exact largest aspect-preserving axis-aligned rectangle inscribed inside a rotated `w × h` frame,
 * expressed in the expanded bounding canvas produced by `drawGeometry()`.
 * Matches Rust `compute_inscribed_rect` so preview and uncropped batch TIFF export agree pixel-for-pixel.
 */
export function computeInscribedRect(w: number, h: number, angleDeg: number): InscribedRect {
  const sw = Math.max(1, Math.floor(w));
  const sh = Math.max(1, Math.floor(h));
  if (!Number.isFinite(angleDeg) || Math.abs(angleDeg) <= 1e-6) {
    return { x: 0, y: 0, w: sw, h: sh };
  }
  const theta = (angleDeg * Math.PI) / 180;
  const c = Math.abs(Math.cos(theta));
  const s = Math.abs(Math.sin(theta));
  const ew = Math.ceil(sw * c + sh * s);
  const eh = Math.ceil(sw * s + sh * c);
  const k = Math.min(sw / (sw * c + sh * s), sh / (sw * s + sh * c));
  const iw = Math.max(1, Math.min(ew, Math.floor(sw * k)));
  const ih = Math.max(1, Math.min(eh, Math.floor(sh * k)));
  const x = Math.max(0, Math.floor((ew - iw) / 2));
  const y = Math.max(0, Math.floor((eh - ih) / 2));
  return { x, y, w: iw, h: ih };
}

export interface Geometry { quarterTurns: number; mirrorX: boolean; mirrorY: boolean; straighten: number }
export function drawGeometry(ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, g: Geometry): DOMMatrix {
  const turns = ((g.quarterTurns % 4) + 4) % 4;
  const rotated = turns % 2 !== 0;
  const rw = rotated ? image.height : image.width;
  const rh = rotated ? image.width : image.height;
  const angle = g.straighten * Math.PI / 180;
  const w = Math.ceil(Math.abs(rw * Math.cos(angle)) + Math.abs(rh * Math.sin(angle)));
  const h = Math.ceil(Math.abs(rw * Math.sin(angle)) + Math.abs(rh * Math.cos(angle)));
  ctx.canvas.width = w; ctx.canvas.height = h;
  ctx.clearRect(0, 0, w, h);
  ctx.translate(w / 2, h / 2);
  ctx.rotate(angle);
  ctx.scale(g.mirrorX ? -1 : 1, g.mirrorY ? -1 : 1);
  ctx.rotate(turns * Math.PI / 2);
  ctx.drawImage(image, -image.width / 2, -image.height / 2);
  const transform = ctx.getTransform();
  ctx.resetTransform();
  return transform;
}
