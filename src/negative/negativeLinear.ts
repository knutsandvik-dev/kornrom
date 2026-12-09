// NEGATIVLAB7B-LINEAR: experimental negative conversion on the linear RAW preview (float32).
// Unlike Klassisk, nothing is clipped or sRGB-encoded before inversion, and film base
// correction works on linear transmission. Not a calibrated film profile.

export interface LinearRgb { width: number; height: number; data: Float32Array }

const BINS = 4096;
const D_MAX = 4;
// NEGATIVLAB7C-ROI: geometry maps centered source pixels to the rotated image.
export interface LinearAnalysisRegion {
  rect: { x: number; y: number; w: number; h: number };
  matrix: DOMMatrix;
  outputWidth: number;
  outputHeight: number;
}

function srgbToLinear(v: number): number {
  const x = Math.max(0, Math.min(1, v));
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

function density(value: number, base: number): number {
  const t = Math.max(1e-5, value / base);
  return Math.max(0, Math.min(D_MAX, -Math.log10(t)));
}

/** base is the measured film base in 0..255 sRGB (as shown in the UI). */
export function convertLinearNegative(
  src: LinearRgb, base: readonly number[], ev: number, gamma: number, region?: LinearAnalysisRegion, toneStrength = 0, channelBalance = 0,
): { image: ImageData; info: string } {
  const { width, height, data } = src;
  const n = width * height;
  const baseLin = [0, 1, 2].map((c) => Math.max(1e-4, srgbToLinear((Number(base[c]) || 255) / 255)));
  // Pass 1: percentiles of mean density on a subsample (no large temporary arrays).
  const hist = new Uint32Array(BINS);
  // NEGATIVLAB7F-CHANNEL: one density histogram per channel as well.
  const chHist = [new Uint32Array(BINS), new Uint32Array(BINS), new Uint32Array(BINS)];
  const step = Math.max(1, Math.floor(Math.sqrt(n / 250000)));
  let count = 0;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      // Exclude all pixels outside the marked frame when an analysis region exists.
      if (region) {
        const pt = new DOMPoint(x - width / 2, y - height / 2).matrixTransform(region.matrix);
        const u = pt.x / region.outputWidth, v = pt.y / region.outputHeight;
        const r = region.rect;
        if (u < r.x || u >= r.x + r.w || v < r.y || v >= r.y + r.h) continue;
      }
      const k = (y * width + x) * 3;
      const d = (density(data[k], baseLin[0]) + density(data[k + 1], baseLin[1]) + density(data[k + 2], baseLin[2])) / 3;
      hist[Math.min(BINS - 1, Math.floor((d / D_MAX) * BINS))]++;
      for (let ch = 0; ch < 3; ch++) {
        const dc = density(data[k + ch], baseLin[ch]);
        chHist[ch][Math.min(BINS - 1, Math.floor((dc / D_MAX) * BINS))]++;
      }
      count++;
    }
  }
  const pct = (p: number): number => {
    const target = Math.max(1, Math.ceil(count * p));
    let sum = 0;
    for (let i = 0; i < BINS; i++) { sum += hist[i]; if (sum >= target) return (i / BINS) * D_MAX; }
    return D_MAX;
  };
  // A very small or empty ROI is not valid for normalization.
  if (count < 128) throw new Error('For lite motivområde for RAW-normalisering. Utvid markeringen eller slå av valget.');
  const lo = pct(region ? 0.01 : 0.005);
  const hi = Math.max(lo + 0.05, pct(region ? 0.99 : 0.995));
  // NEGATIVLAB7F-CHANNEL: per-channel black/white point in density space, before the tone curve.
  // 0 = common points (7E, unchanged), 1 = fully per channel.
  const pctOf = (h: Uint32Array, p: number): number => {
    const target = Math.max(1, Math.ceil(count * p));
    let sum = 0;
    for (let i = 0; i < BINS; i++) { sum += h[i]; if (sum >= target) return (i / BINS) * D_MAX; }
    return D_MAX;
  };
  const bal = Math.max(0, Math.min(1, Number.isFinite(channelBalance) ? channelBalance : 0));
  const loC = [0, 1, 2].map((c) => lo + bal * (pctOf(chHist[c], region ? 0.01 : 0.005) - lo));
  const hiC = [0, 1, 2].map((c) => Math.max(loC[c] + 0.05, hi + bal * (pctOf(chHist[c], region ? 0.99 : 0.995) - hi)));
  // NEGATIVLAB7D-TONE: auto midtone from the analysed area (median density -> ~18 % grey).
  const mid = Math.min(0.95, Math.max(0.05, (pct(0.5) - lo) / (hi - lo)));
  const strength = Math.max(0, Math.min(1, Number.isFinite(toneStrength) ? toneStrength : 0));
const fullToneP = Math.max(0.45, Math.min(1.6, Math.log(0.46) / Math.log(mid)));
const toneP = 1 + strength * (fullToneP - 1); // NEGATIVLAB7E-TONESTRENGTH
  const gain = Math.pow(2, Math.max(-3, Math.min(3, Number.isFinite(ev) ? ev : 0)));
  const invGamma = 1 / Math.max(0.4, Math.min(2.5, Number.isFinite(gamma) ? gamma : 1));
  // Pass 2: density -> print value, soft shoulder instead of hard clipping.
  const out = new Uint8ClampedArray(n * 4);
  let shouldered = 0;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < 3; c++) {
      let x = ((density(data[i * 3 + c], baseLin[c]) - loC[c]) / (hiC[c] - loC[c])) * gain;
      x = Math.max(0, x);
      if (strength > 0) {
        x = Math.pow(x, toneP);
        if (x > 0.7) {
          const naturalShoulder = 0.7 + 0.3 * (1 - Math.exp(-(x - 0.7) / 0.3));
          const oldShoulder = x <= 0.8 ? x : 0.8 + 0.2 * (1 - Math.exp(-(x - 0.8) / 0.2));
          x = oldShoulder * (1 - strength) + naturalShoulder * strength;
          shouldered++;
        }
      } else if (x > 0.8) { x = 0.8 + 0.2 * (1 - Math.exp(-(x - 0.8) / 0.2)); shouldered++; }
      out[i * 4 + c] = Math.round(255 * Math.pow(Math.min(1, x), invGamma));
    }
    out[i * 4 + 3] = 255;
  }
  const balanceInfo = bal > 0
    ? ` \u00b7 kanalbalanse ${Math.round(bal * 100)} % (R ${loC[0].toFixed(2)}-${hiC[0].toFixed(2)}, G ${loC[1].toFixed(2)}-${hiC[1].toFixed(2)}, B ${loC[2].toFixed(2)}-${hiC[2].toFixed(2)})`
    : '';
  const info = balanceInfo + ` · ${region ? "Motivbasert tetthet" : "Hele negativet"} · RAW lineær: base ${baseLin.map((v) => v.toFixed(3)).join('/')} · tetthet ${lo.toFixed(2)}–${hi.toFixed(2)} · skulder ${Math.round((shouldered / (n * 3)) * 100)} %`;
  return {
    image: new ImageData(out, width, height),
    info: strength > 0 ? `${info} · naturlig tone ${Math.round(strength * 100)} % (mellomtone ${mid.toFixed(2)}, p ${toneP.toFixed(2)})` : info,
  };
}
// NEGATIVLAB7D-TONE: lets the caller choose the tone curve without changing the 7B/7C call.
export function convertLinearNegativeTone(
  strength: number, src: LinearRgb, base: readonly number[], ev: number, gamma: number, region?: LinearAnalysisRegion,
): { image: ImageData; info: string } {
  return convertLinearNegative(src, base, ev, gamma, region, strength);
}
// NEGATIVLAB7F-CHANNEL: balance first, so the existing call site only gains one leading argument.
export function convertLinearNegativeToneBalanced(
  balance: number, strength: number, src: LinearRgb, base: readonly number[], ev: number, gamma: number, region?: LinearAnalysisRegion,
): { image: ImageData; info: string } {
  return convertLinearNegative(src, base, ev, gamma, region, strength, balance);
}
