// NEGATIVLAB7B-LINEAR: experimental negative conversion on the linear RAW preview (float32).
import { onCatalogSettingsSynced, persistCatalogSetting } from '../util/catalogSettings';
import { t } from '../i18n';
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
  const m = region?.matrix;
  const hw = width / 2, hh = height / 2;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      // Exclude all pixels outside the marked frame when an analysis region exists.
      if (region && m) {
        const dx = x - hw, dy = y - hh;
        const u = (m.a * dx + m.c * dy + m.e) / region.outputWidth;
        const v = (m.b * dx + m.d * dy + m.f) / region.outputHeight;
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
  if (count < 128) throw new Error(t('nbatch.roiTooSmall'));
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
  // NEGATIVLAB7G-REFERENCE: learn per-channel density -> output curves from a reference positive.
  if (pendingReference) {
    // NEGATIVLAB7H-MULTI: add this pair to the roll profile instead of replacing it.
    pairProfiles.push({ lut: buildReferenceProfile(chHist, count, pendingReference), range: coverageOf(chHist, count) });
    learnedProfile = combinePairs(pairProfiles);
    pendingReference = null;
    profileEnabled = true;
    saveProfile();
    const done = onProfileLearned;
    onProfileLearned = null;
    done?.();
  }
  const profile = profileEnabled ? learnedProfile : null;
  // NEGATIVLAB7D-TONE: auto midtone from the analysed area (median density -> ~18 % grey).
  const mid = Math.min(0.95, Math.max(0.05, (pct(0.5) - lo) / (hi - lo)));
  const strength = Math.max(0, Math.min(1, Number.isFinite(toneStrength) ? toneStrength : 0));
const fullToneP = Math.max(0.45, Math.min(1.6, Math.log(0.46) / Math.log(mid)));
const toneP = 1 + strength * (fullToneP - 1); // NEGATIVLAB7E-TONESTRENGTH
  const gain = Math.pow(2, Math.max(-3, Math.min(3, Number.isFinite(ev) ? ev : 0)));
  const invGamma = 1 / Math.max(0.4, Math.min(2.5, Number.isFinite(gamma) ? gamma : 1));
  // Pass 2: density -> print value via per-channel LUT (eliminates per-pixel pow/exp).
  const out = new Uint8ClampedArray(n * 4);
  const D_LUT_N = 8192;
  const dScale = (D_LUT_N - 1) / D_MAX;
  const invBase = [1 / baseLin[0], 1 / baseLin[1], 1 / baseLin[2]];
  const NEG_INV_LN10 = -Math.LOG10E;
  let shouldered = 0;
  if (profile) {
    const profileLuts = profile.map((lut) => {
      const u8 = new Uint8Array(D_LUT_N);
      for (let k = 0; k < D_LUT_N; k++) {
        const d = (k / (D_LUT_N - 1)) * D_MAX;
        const pos = Math.max(0, Math.min(BINS - 1, (d / D_MAX) * BINS - 0.5));
        const j = Math.floor(pos);
        const t = pos - j;
        const y = j >= BINS - 1 ? lut[BINS - 1] : lut[j] * (1 - t) + lut[j + 1] * t;
        u8[k] = Math.round(255 * Math.pow(Math.min(1, linearToSrgb(Math.min(1, srgbToLinear(y) * gain))), invGamma));
      }
      return u8;
    });
    const lR = profileLuts[0], lG = profileLuts[1], lB = profileLuts[2];
    const ibR = invBase[0], ibG = invBase[1], ibB = invBase[2];
    for (let i = 0; i < n; i++) {
      const s = i * 3, o = i * 4;
      const tR = data[s] * ibR;
      const tG = data[s + 1] * ibG;
      const tB = data[s + 2] * ibB;
      const dR = tR <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tR) * NEG_INV_LN10));
      const dG = tG <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tG) * NEG_INV_LN10));
      const dB = tB <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tB) * NEG_INV_LN10));
      out[o] = lR[(dR * dScale + 0.5) | 0];
      out[o + 1] = lG[(dG * dScale + 0.5) | 0];
      out[o + 2] = lB[(dB * dScale + 0.5) | 0];
      out[o + 3] = 255;
    }
  } else {
    const toneLuts = [0, 1, 2].map((c) => {
      const u8 = new Uint8Array(D_LUT_N);
      const lo = loC[c];
      const invRange = 1 / (hiC[c] - lo);
      for (let k = 0; k < D_LUT_N; k++) {
        const d = (k / (D_LUT_N - 1)) * D_MAX;
        let x = Math.max(0, (d - lo) * invRange * gain);
        if (strength > 0) {
          x = Math.pow(x, toneP);
          if (x > 0.7) {
            const naturalShoulder = 0.7 + 0.3 * (1 - Math.exp(-(x - 0.7) / 0.3));
            const oldShoulder = x <= 0.8 ? x : 0.8 + 0.2 * (1 - Math.exp(-(x - 0.8) / 0.2));
            x = oldShoulder * (1 - strength) + naturalShoulder * strength;
          }
        } else if (x > 0.8) {
          x = 0.8 + 0.2 * (1 - Math.exp(-(x - 0.8) / 0.2));
        }
        u8[k] = Math.round(255 * Math.pow(Math.min(1, x), invGamma));
      }
      return u8;
    });
    const shoulderThreshold = [0, 1, 2].map((c) => {
      const knee = strength > 0 ? 0.7 : 0.8;
      const xKnee = strength > 0 ? Math.pow(knee, 1 / toneP) : knee;
      return loC[c] + (xKnee / gain) * (hiC[c] - loC[c]);
    });
    const lR = toneLuts[0], lG = toneLuts[1], lB = toneLuts[2];
    const ibR = invBase[0], ibG = invBase[1], ibB = invBase[2];
    const shR = shoulderThreshold[0], shG = shoulderThreshold[1], shB = shoulderThreshold[2];
    for (let i = 0; i < n; i++) {
      const s = i * 3, o = i * 4;
      const tR = data[s] * ibR;
      const tG = data[s + 1] * ibG;
      const tB = data[s + 2] * ibB;
      const dR = tR <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tR) * NEG_INV_LN10));
      const dG = tG <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tG) * NEG_INV_LN10));
      const dB = tB <= 1e-5 ? D_MAX : Math.max(0, Math.min(D_MAX, Math.log(tB) * NEG_INV_LN10));
      if (dR > shR) shouldered++;
      if (dG > shG) shouldered++;
      if (dB > shB) shouldered++;
      out[o] = lR[(dR * dScale + 0.5) | 0];
      out[o + 1] = lG[(dG * dScale + 0.5) | 0];
      out[o + 2] = lB[(dB * dScale + 0.5) | 0];
      out[o + 3] = 255;
    }
  }
  const balanceInfo = bal > 0
    ? t('nbatch.linBalInfo', {
      pct: Math.round(bal * 100),
      rLo: loC[0].toFixed(2), rHi: hiC[0].toFixed(2),
      gLo: loC[1].toFixed(2), gHi: hiC[1].toFixed(2),
      bLo: loC[2].toFixed(2), bHi: hiC[2].toFixed(2),
    })
    : '';
  const refInfo = profile
    ? (pairProfiles.length === 1 ? t('nbatch.linRefOne') : t('nbatch.linRefMany', { n: pairProfiles.length }))
    : '';
  const info = refInfo + balanceInfo + t('nbatch.linBaseInfo', {
    region: t(region ? 'nbatch.linRegionMotif' : 'nbatch.linRegionFull'),
    base: baseLin.map((v) => v.toFixed(3)).join('/'),
    lo: lo.toFixed(2),
    hi: hi.toFixed(2),
    sh: Math.round((shouldered / (n * 3)) * 100),
  });
  return {
    image: new ImageData(out, width, height),
    info: strength > 0
      ? info + t('nbatch.linNatTone', { pct: Math.round(strength * 100), mid: mid.toFixed(2), p: toneP.toFixed(2) })
      : info,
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
// NEGATIVLAB7G-REFERENCE: session state. Kept at module level so the learned profile survives
// switching between negatives on the roll (the dialog is recreated for each negative).
let pendingReference: Uint32Array[] | null = null;
let learnedProfile: Float32Array[] | null = null;
let profileEnabled = false;
let onProfileLearned: (() => void) | null = null;

function linearToSrgb(v: number): number {
  const x = Math.max(0, Math.min(1, v));
  return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
}

/** Histogram matching: each channel's density CDF (analysed area) is mapped onto the
 * reference image's CDF for the same channel. The curve is stored over absolute density
 * relative to the film base, so it can be reused on other frames of the same roll. */
function buildReferenceProfile(ch: Uint32Array[], count: number, ref: Uint32Array[]): Float32Array[] {
  return [0, 1, 2].map((c) => {
    let refTotal = 0;
    for (let i = 0; i < 256; i++) refTotal += ref[c][i];
    const refCdf = new Float64Array(256);
    let s = 0;
    for (let i = 0; i < 256; i++) { s += ref[c][i]; refCdf[i] = s / Math.max(1, refTotal); }
    const raw = new Float32Array(BINS);
    let acc = 0;
    let j = 0;
    for (let i = 0; i < BINS; i++) {
      const before = acc;
      acc += ch[c][i];
      const q = (before + acc) / 2 / Math.max(1, count);
      while (j < 255 && refCdf[j] < q) j++;
      const lo = j > 0 ? refCdf[j - 1] : 0;
      const hi = refCdf[j];
      const f = hi > lo ? (q - lo) / (hi - lo) : 0.5;
      raw[i] = Math.max(0, Math.min(1, (j - 0.5 + f) / 255));
    }
    // Light smoothing, then enforce a monotone curve.
    const lut = new Float32Array(BINS);
    const r = 16;
    for (let i = 0; i < BINS; i++) {
      let sum = 0, nn = 0;
      for (let k = Math.max(0, i - r); k <= Math.min(BINS - 1, i + r); k++) { sum += raw[k]; nn++; }
      lut[i] = sum / nn;
    }
    for (let i = 1; i < BINS; i++) if (lut[i] < lut[i - 1]) lut[i] = lut[i - 1];
    return lut;
  });
}

/** Per-channel 256-bin histogram of a reference positive (e.g. a Negative Lab Pro export). */
export function referenceHistogram(img: ImageData): Uint32Array[] {
  const h = [new Uint32Array(256), new Uint32Array(256), new Uint32Array(256)];
  const d = img.data;
  for (let k = 0; k < d.length; k += 4) {
    if (d[k + 3] < 128) continue;
    h[0][d[k]]++; h[1][d[k + 1]]++; h[2][d[k + 2]]++;
  }
  return h;
}

/** The next RAW lineaer render learns the profile from this reference. */
export function requestReferenceLearning(img: ImageData, onLearned?: () => void): void {
  pendingReference = referenceHistogram(img);
  onProfileLearned = onLearned ?? null;
}

/** Learns and persists a reference LUT pair immediately from any tab (e.g. Auto / Filmprofil / Kalibrert)
 * without requiring a subsequent convertLinearNegative render or altering the active view. */
export function learnReferencePairNow(
  src: LinearRgb,
  base: readonly number[],
  refImg: ImageData,
  region?: LinearAnalysisRegion,
  activate = false,
): boolean {
  const { width, height, data } = src;
  const baseLin = [0, 1, 2].map((c) => Math.max(1e-4, srgbToLinear((Number(base[c]) || 255) / 255)));
  const chHist = [new Uint32Array(BINS), new Uint32Array(BINS), new Uint32Array(BINS)];
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / 250000)));
  let count = 0;
  const m = region?.matrix;
  const hw = width / 2, hh = height / 2;
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < width; x += step) {
      if (region && m) {
        const dx = x - hw, dy = y - hh;
        const u = (m.a * dx + m.c * dy + m.e) / region.outputWidth;
        const v = (m.b * dx + m.d * dy + m.f) / region.outputHeight;
        const r = region.rect;
        if (u < r.x || u >= r.x + r.w || v < r.y || v >= r.y + r.h) continue;
      }
      const k = (y * width + x) * 3;
      for (let ch = 0; ch < 3; ch++) {
        const dc = density(data[k + ch], baseLin[ch]);
        chHist[ch][Math.min(BINS - 1, Math.floor((dc / D_MAX) * BINS))]++;
      }
      count++;
    }
  }
  if (count < 128) return false;
  pairProfiles.push({ lut: buildReferenceProfile(chHist, count, referenceHistogram(refImg)), range: coverageOf(chHist, count) });
  learnedProfile = combinePairs(pairProfiles);
  if (activate) profileEnabled = true;
  saveProfile();
  return true;
}
export function setReferenceProfileEnabled(on: boolean): void { profileEnabled = on && learnedProfile !== null; saveProfile(); }
export function isReferenceProfileEnabled(): boolean { return profileEnabled; }
export function hasReferenceProfile(): boolean { return learnedProfile !== null; }
// NEGATIVLAB7H-MULTI: several reference pairs with equal weight, kept between sessions.
interface PairProfile { lut: Float32Array[]; range: [number, number][] }
const pairProfiles: PairProfile[] = [];
const PROFILE_KEY = 'kornrom.negative.referenceProfile.v1';

/** Density bins actually present in the analysed area (0.2-99.8 %) for each channel. */
function coverageOf(ch: Uint32Array[], count: number): [number, number][] {
  return [0, 1, 2].map((c) => {
    let sum = 0, lo = 0, hi = 0, haveLo = false;
    for (let i = 0; i < BINS; i++) {
      sum += ch[c][i];
      const q = sum / Math.max(1, count);
      if (!haveLo && q >= 0.002) { lo = i; haveLo = true; }
      if (q <= 0.998) hi = i;
    }
    return [lo, Math.max(lo, hi)] as [number, number];
  });
}

/** Average pair curves where each pair has data; outside, use the nearest covered value. */
function combinePairs(list: PairProfile[]): Float32Array[] | null {
  if (list.length === 0) return null;
  return [0, 1, 2].map((c) => {
    const raw = new Float32Array(BINS);
    for (let i = 0; i < BINS; i++) {
      let s = 0, w = 0, nearest = 0, nd = Infinity;
      for (const p of list) {
        const [a, b] = p.range[c];
        if (i >= a && i <= b) { s += p.lut[c][i]; w++; continue; }
        const k = i < a ? a : b;
        if (Math.abs(k - i) < nd) { nd = Math.abs(k - i); nearest = p.lut[c][k]; }
      }
      raw[i] = w > 0 ? s / w : nearest;
    }
    const out = new Float32Array(BINS);
    const r = 24;
    for (let i = 0; i < BINS; i++) {
      let s = 0, n = 0;
      for (let k = Math.max(0, i - r); k <= Math.min(BINS - 1, i + r); k++) { s += raw[k]; n++; }
      out[i] = s / n;
    }
    for (let i = 1; i < BINS; i++) if (out[i] < out[i - 1]) out[i] = out[i - 1];
    return out;
  });
}

function saveProfile(): void {
  try {
    if (pairProfiles.length === 0) {
      localStorage.removeItem(PROFILE_KEY);
      persistCatalogSetting('negative_reference_profile', 'null');
      return;
    }
    const json = JSON.stringify({
      enabled: profileEnabled,
      pairs: pairProfiles.map((p) => ({ range: p.range, lut: p.lut.map((l) => Array.from(l, (v) => Math.round(v * 10000))) })),
    });
    localStorage.setItem(PROFILE_KEY, json);
    persistCatalogSetting('negative_reference_profile', json);
  } catch { /* lagring er bare en bekvemmelighet */ }
}

function loadProfile(): void {
  pairProfiles.length = 0;
  learnedProfile = null;
  profileEnabled = false;
  try {
    const data: unknown = JSON.parse(localStorage.getItem(PROFILE_KEY) ?? 'null');
    if (!data || typeof data !== 'object') return;
    const d = data as { enabled?: unknown; pairs?: unknown };
    if (!Array.isArray(d.pairs)) return;
    for (const p of d.pairs as { range?: unknown; lut?: unknown }[]) {
      if (!Array.isArray(p.range) || p.range.length !== 3 || !Array.isArray(p.lut) || p.lut.length !== 3) continue;
      const lut = (p.lut as unknown[]).map((l) => Float32Array.from(Array.isArray(l) ? (l as number[]) : [], (v) => Number(v) / 10000));
      if (lut.some((l) => l.length !== BINS)) continue;
      pairProfiles.push({ lut, range: p.range as [number, number][] });
    }
    learnedProfile = combinePairs(pairProfiles);
    profileEnabled = d.enabled === true && learnedProfile !== null;
  } catch { /* ugyldig lagret profil ignoreres */ }
}
loadProfile();
onCatalogSettingsSynced(loadProfile);

export function referenceProfileCount(): number { return pairProfiles.length; }
export function removeReferencePairAt(index: number): void {
  if (index < 0 || index >= pairProfiles.length) return;
  pairProfiles.splice(index, 1);
  learnedProfile = combinePairs(pairProfiles);
  if (!learnedProfile) profileEnabled = false;
  saveProfile();
}
export function clearReferenceProfile(): void {
  pairProfiles.length = 0;
  learnedProfile = null;
  profileEnabled = false;
  saveProfile();
}
