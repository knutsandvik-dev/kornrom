// NEGATIVLAB8E-ROLL: experimental Kodak UltraMax 400 roll profile for RAW lineaer.
// Learned from 5 frames (IMG_3615/3621/3628/3630/3631) against Negative Lab Pro exports,
// with RAW lineaer, EV 0, gamma 1, tone curve off, channel balance 0, auto balance 0.
// Pipeline: per-frame balance (1/99 % in linear light) -> fixed quadratic RGB curve ->
// per-frame balance. Statistics come from the marked frame only. Not a calibrated profile.
const P = {
  tinLo: [0.000667759, 0.00255625, 6.07054e-05], tinHi: [0.531989, 0.670299, 0.92077],
  toutLo: [0.000971286, 0.0111688, 0.00698121], toutHi: [0.920004, 0.891507, 0.928689],
  // rows: R, G, B; terms: 1, r, g, b, r2, g2, b2, rg, rb, gb
  coef: [
    [0.174576, 1.82991, -0.725601, 0.147506, 0.962961, 0.982932, -0.227835, -2.25232, -0.528851, 0.790284],
    [0.138466, 0.384317, 0.725018, 0.10105, 0.60836, 0.939279, -0.257609, -2.09158, 0.314988, 0.141587],
    [0.191491, 0.337587, 0.02261, 0.710621, 1.32166, 0.967939, -0.631413, -2.85013, -0.217191, 1.09813],
  ],
};
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) { const x = i / 255; LIN[i] = x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); }
const s2l = (v: number): number => { const x = Math.max(0, Math.min(1, v / 255)); return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4); };
const l2s = (l: number): number => { const x = Math.max(0, Math.min(1, l)); return 255 * (x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055); };
const Q = 16; // output quantisation for the final balance LUT (1/16 code value)

function percentiles(hist: Uint32Array[], total: number, toLin: (bin: number) => number): [number[], number[]] {
  const pick = (h: Uint32Array, p: number): number => {
    const target = Math.max(1, Math.ceil(total * p)); let s = 0;
    for (let i = 0; i < h.length; i++) { s += h[i]; if (s >= target) return toLin(i); }
    return toLin(h.length - 1);
  };
  return [hist.map((h) => pick(h, 0.01)), hist.map((h) => pick(h, 0.99))];
}
const K = P.coef;
function curve(r: number, g: number, b: number, out: Float32Array): void {
  const rr = r * r, gg = g * g, bb = b * b, rg = r * g, rb = r * b, gb = g * b;
  for (let c = 0; c < 3; c++) {
    const k = K[c];
    const s = k[0] + k[1] * r + k[2] * g + k[3] * b + k[4] * rr + k[5] * gg + k[6] * bb + k[7] * rg + k[8] * rb + k[9] * gb;
    out[c] = (s < 0 ? 0 : s > 1 ? 1 : s) * 255;
  }
}

/** img: full RAW lineaer output. roi: same stage, marked frame only (used for statistics). */
export function applyRollProfile(img: ImageData, roi: ImageData): { image: ImageData; info: string } {
  // 1) input balance LUT per channel, from ROI statistics
  const hIn = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  let n = 0;
  for (let k = 0; k < roi.data.length; k += 4) { if (roi.data[k + 3] < 128) continue; hIn[0][roi.data[k]]++; hIn[1][roi.data[k + 1]]++; hIn[2][roi.data[k + 2]]++; n++; }
  if (n < 256) return { image: img, info: ' \u00b7 rullprofil: for lite markert omr\u00e5de' };
  const [inLo, inHi] = percentiles(hIn, n, (i) => LIN[i]);
  const balIn = [0, 1, 2].map((c) => Float32Array.from({ length: 256 }, (_, i) =>
    l2s(P.tinLo[c] + (LIN[i] - inLo[c]) * (P.tinHi[c] - P.tinLo[c]) / Math.max(1e-4, inHi[c] - inLo[c])) / 255));
  // 2) output statistics: run the curve on the ROI
  const BINS = 256 * Q;
  const hOut = [new Uint32Array(BINS), new Uint32Array(BINS), new Uint32Array(BINS)];
  const tmp = new Float32Array(3);
  for (let k = 0; k < roi.data.length; k += 4) {
    if (roi.data[k + 3] < 128) continue;
    curve(balIn[0][roi.data[k]], balIn[1][roi.data[k + 1]], balIn[2][roi.data[k + 2]], tmp);
    for (let c = 0; c < 3; c++) hOut[c][Math.min(BINS - 1, Math.round(tmp[c] * Q))]++;
  }
  const [outLo, outHi] = percentiles(hOut, n, (i) => s2l(i / Q));
  const balOut = [0, 1, 2].map((c) => Float32Array.from({ length: BINS }, (_, i) =>
    l2s(P.toutLo[c] + (s2l(i / Q) - outLo[c]) * (P.toutHi[c] - P.toutLo[c]) / Math.max(1e-4, outHi[c] - outLo[c]))));
  // 3) apply to the whole image
  const src = img.data; const out = new Uint8ClampedArray(src.length);
  for (let k = 0; k < src.length; k += 4) {
    curve(balIn[0][src[k]], balIn[1][src[k + 1]], balIn[2][src[k + 2]], tmp);
    for (let c = 0; c < 3; c++) out[k + c] = Math.round(balOut[c][Math.min(BINS - 1, Math.round(tmp[c] * Q))]);
    out[k + 3] = src[k + 3];
  }
  return { image: new ImageData(out, img.width, img.height), info: ' \u00b7 UltraMax-rullprofil (test, 5 bilder)' };
}
