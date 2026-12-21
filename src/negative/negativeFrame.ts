// NEGATIVLAB8L-V4: frame border analysis; no change to existing conversion pipeline.
export type FrameResult = { x: number; y: number; w: number; h: number; angle: number; confidence: number };
export function analyzeFilmFrame(img: ImageData): FrameResult | null {
  const { width: w, height: h } = img;
  if (w < 120 || h < 120) return null;
  const scale = Math.min(1, 400 / Math.max(w, h));
  const cw = Math.max(40, Math.round(w * scale)), ch = Math.max(40, Math.round(h * scale));
  // Direct downsampling in JS avoids allocating a full-size canvas and copying all source pixels.
  const srcData = img.data;
  const p = new Uint8ClampedArray(cw * ch * 4);
  const sx = w / cw, sy = h / ch;
  for (let y = 0; y < ch; y++) {
    const oy = Math.min(h - 1, Math.floor((y + 0.5) * sy));
    for (let x = 0; x < cw; x++) {
      const ox = Math.min(w - 1, Math.floor((x + 0.5) * sx));
      const si = (oy * w + ox) * 4;
      const di = (y * cw + x) * 4;
      p[di] = srcData[si];
      p[di + 1] = srcData[si + 1];
      p[di + 2] = srcData[si + 2];
      p[di + 3] = srcData[si + 3];
    }
  }
  const n = cw * ch, border = Math.max(2, Math.round(Math.min(cw, ch) * .04));
  const refs: number[][] = [[], [], []];
  for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) {
    if (x > border && x < cw - border && y > border && y < ch - border) continue;
    const i = (y * cw + x) * 4;
    if (p[i + 3] < 128) continue;
    const j = (y * cw + x + 1) * 4, k = ((y + 1) * cw + x) * 4;
    const edge = Math.abs(p[i] - p[j]) + Math.abs(p[i + 1] - p[j + 1]) + Math.abs(p[i + 2] - p[j + 2])
      + Math.abs(p[i] - p[k]) + Math.abs(p[i + 1] - p[k + 1]) + Math.abs(p[i + 2] - p[k + 2]);
    if (edge < 40) for (let c = 0; c < 3; c++) refs[c].push(p[i + c]);
  }
  if (refs[0].length < 50) return null;
  const median = (a: number[]): number => { a.sort((x, y) => x - y); return a[Math.floor(a.length / 2)]; };
  const base = refs.map(median);
  const content = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const j = i * 4;
    const distance = Math.abs(p[j] - base[0]) + Math.abs(p[j + 1] - base[1]) + Math.abs(p[j + 2] - base[2]);
    if (p[j + 3] >= 128 && distance > 60) content[i] = 1;
  }
  // 3x3 closing heals small holes while keeping separate sprockets disconnected.
  const dil = new Uint8Array(n), closed = new Uint8Array(n);
  for (let y = 1; y < ch - 1; y++) for (let x = 1; x < cw - 1; x++) {
    const i = y * cw + x;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (content[i + dy * cw + dx]) dil[i] = 1;
  }
  for (let y = 2; y < ch - 2; y++) for (let x = 2; x < cw - 2; x++) {
    const i = y * cw + x; let ok = true;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (!dil[i + dy * cw + dx]) ok = false;
    if (ok) closed[i] = 1;
  }
  const labels = new Int32Array(n).fill(-1), queue = new Int32Array(n);
  let best = -1, bestScore = 0, bounds = [0, 0, 0, 0], count = 0;
  for (let start = 0; start < n; start++) {
    if (!closed[start] || labels[start] >= 0) continue;
    let head = 0, tail = 1, sx = 0, sy = 0, x0 = cw, y0 = ch, x1 = 0, y1 = 0;
    queue[0] = start; labels[start] = count;
    while (head < tail) {
      const i = queue[head++], x = i % cw, y = Math.floor(i / cw);
      sx += x; sy += y; x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      const nb = [x > 0 ? i - 1 : -1, x < cw - 1 ? i + 1 : -1, y > 0 ? i - cw : -1, y < ch - 1 ? i + cw : -1];
      for (const j of nb) if (j >= 0 && closed[j] && labels[j] < 0) { labels[j] = count; queue[tail++] = j; }
    }
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    if (tail >= n * .08 && bw / bh > .4 && bw / bh < 2.5 && tail / (bw * bh) > .55) {
      const dist = Math.hypot(sx / tail - cw / 2, sy / tail - ch / 2) / Math.hypot(cw / 2, ch / 2);
      const score = tail * Math.max(.05, 1 - 1.2 * dist);
      if (score > bestScore) { bestScore = score; best = count; bounds = [x0, y0, x1, y1]; }
    }
    count++;
  }
  if (best < 0) return null;
  const [x0, y0, x1, y1] = bounds;
  const left: number[] = [], right: number[] = [], top: number[] = [], bottom: number[] = [];
  const xs: number[] = [], ys: number[] = [];
  for (let y = Math.round(y0 + (y1 - y0) * .15); y <= y1 - (y1 - y0) * .15; y++) {
    let l = -1, r = -1;
    for (let x = x0; x <= x1; x++) if (labels[y * cw + x] === best) { if (l < 0) l = x; r = x; }
    if (l >= 0) { left.push(l); right.push(r); ys.push(y); }
  }
  for (let x = Math.round(x0 + (x1 - x0) * .15); x <= x1 - (x1 - x0) * .15; x++) {
    let t = -1, b = -1;
    for (let y = y0; y <= y1; y++) if (labels[y * cw + x] === best) { if (t < 0) t = y; b = y; }
    if (t >= 0) { top.push(t); bottom.push(b); xs.push(x); }
  }
  if (left.length < 8 || top.length < 8) return null;
  const quant = (a: number[], p: number): number => { const b = [...a].sort((x, y) => x - y); return b[Math.round((b.length - 1) * p)]; };
  const lx = quant(left, .9) + 2, rx = quant(right, .1) - 1;
  const ty = quant(top, .9) + 2, by = quant(bottom, .1) - 1;
  if (rx - lx < cw * .25 || by - ty < ch * .25) return null;
  const fit = (u: number[], v: number[]): number => {
    const n = u.length, mu = u.reduce((a, b) => a + b, 0) / n, mv = v.reduce((a, b) => a + b, 0) / n;
    let num = 0, den = 0; for (let i = 0; i < n; i++) { num += (u[i] - mu) * (v[i] - mv); den += (u[i] - mu) ** 2; }
    return den > 0 ? num / den : 0;
  };
  const angles = [Math.atan(fit(ys, left) * w / cw * ch / h), Math.atan(fit(ys, right) * w / cw * ch / h),
    -Math.atan(fit(xs, top) * h / ch * cw / w), -Math.atan(fit(xs, bottom) * h / ch * cw / w)].map(v => v * 180 / Math.PI);
  const angle = median(angles), spread = median(angles.map(a => Math.abs(a - angle)));
  const confidence = Math.max(0, Math.min(1, Math.exp(-spread / .6)));
  return { x: Math.round(lx * w / cw), y: Math.round(ty * h / ch), w: Math.round((rx - lx) * w / cw),
    h: Math.round((by - ty) * h / ch), angle: Math.max(-8, Math.min(8, angle)), confidence };
}