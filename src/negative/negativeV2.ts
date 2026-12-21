/** Negativ v2: robust per-channel color balancing and geometry. */
export type RGB = [number, number, number];
export interface Balance { shadows: RGB; highlights: RGB; }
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

/** Detect dominant straight edge close to horizontal or vertical. Returns conservative degrees. */
export function estimateStraighten(image: ImageData): { angle: number; confidence: number } {
  const w = image.width, h = image.height, d = image.data;
  const stride = Math.max(2, Math.ceil(Math.max(w, h) / 500));
  const points: { dev: number; weight: number }[] = [];
  const luminance = (x: number, y: number): number => {
    const k = (y * w + x) * 4;
    return 0.2126 * d[k] + 0.7152 * d[k + 1] + 0.0722 * d[k + 2];
  };
  for (let y = stride; y < h - stride; y += stride) {
    for (let x = stride; x < w - stride; x += stride) {
      // Prefer the film-frame boundary in the outer 30%.
      if (x > w * .30 && x < w * .70 && y > h * .30 && y < h * .70) continue;
      const gx = luminance(x + stride, y) - luminance(x - stride, y);
      const gy = luminance(x, y + stride) - luminance(x, y - stride);
      const mag = Math.hypot(gx, gy);
      if (mag < 55) continue;
      const theta = Math.atan2(gy, gx) * 180 / Math.PI;
      const dev = ((theta + 45) % 90 + 90) % 90 - 45;
      if (Math.abs(dev) > 9) continue;
      points.push({ dev, weight: mag });
    }
  }
  if (points.length < 30) return { angle: 0, confidence: 0 };
  // Weighted gradient orientation histogram, 0.5 degree bins (reuses precomputed dev).
  const hist = new Float64Array(37);
  for (const p of points) {
    const bin = Math.round((p.dev + 9) * 2);
    if (bin >= 0 && bin < hist.length) hist[bin] += p.weight;
  }
  let best = 0; let total = 0;
  for (let i = 0; i < hist.length; i++) { total += hist[i]; if (hist[i] > hist[best]) best = i; }
  const local = hist.slice(Math.max(0, best - 2), Math.min(hist.length, best + 3)).reduce((a, b) => a + b, 0);
  const confidence = total ? local / total : 0;
  if (confidence < .24) return { angle: 0, confidence };
  const angle = -(best / 2 - 9);
  return { angle: Math.max(-8, Math.min(8, angle)), confidence };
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
