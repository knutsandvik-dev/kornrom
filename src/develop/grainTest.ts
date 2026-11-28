// Testbilde for kornet: grå gradient (øverst) og trinnvise felt (nederst), i lineært lys.
// Uten tonekurve (sourceIsRaw = false) vises gradienten som jevn perseptuell grå 0→1,
// så du ser hvordan kornet fordeler seg i skygger, mellomtoner og høylys.
import type { PreviewImage } from "./previewData";

export const GRAIN_TEST_SEED = 0x6b6f726e; // «korn»

const WIDTH = 2048;
const HEIGHT = 1024;
const STEPS = 11;

function srgbToLinear(x: number): number {
  return x <= 0.04045 ? x / 12.92 : Math.pow((x + 0.055) / 1.055, 2.4);
}

/** f32 → IEEE 754 half (bitmønster). Verdiene her er 0–1, så ingen spesialtilfeller for store tall. */
export function toHalf(value: number): number {
  const f = new Float32Array(1);
  const u = new Uint32Array(f.buffer);
  f[0] = value;
  const x = u[0] ?? 0;
  const sign = (x >>> 16) & 0x8000;
  const exp = ((x >>> 23) & 0xff) - 127 + 15;
  const mant = x & 0x7fffff;
  if (exp <= 0) {
    if (exp < -10) return sign; // for lite → 0
    const m = (mant | 0x800000) >>> (1 - exp);
    return sign | ((m + 0x1000) >>> 13);
  }
  if (exp >= 31) return sign | 0x7c00; // uendelig
  return sign | (exp << 10) | ((mant + 0x1000) >>> 13);
}

export function makeGrainTestImage(): PreviewImage {
  const data = new Uint16Array(WIDTH * HEIGHT * 4);
  const one = toHalf(1);
  const half = HEIGHT / 2;
  // Forhåndsberegn én rad for hver halvdel.
  const ramp = new Uint16Array(WIDTH);
  const steps = new Uint16Array(WIDTH);
  for (let x = 0; x < WIDTH; x++) {
    ramp[x] = toHalf(srgbToLinear(x / (WIDTH - 1)));
    const step = Math.min(STEPS - 1, Math.floor((x / WIDTH) * STEPS));
    steps[x] = toHalf(srgbToLinear(step / (STEPS - 1)));
  }
  for (let y = 0; y < HEIGHT; y++) {
    const row = y < half - 8 ? ramp : y < half + 8 ? null : steps;
    for (let x = 0; x < WIDTH; x++) {
      const v = row ? (row[x] ?? 0) : toHalf(srgbToLinear(0.5)); // tynn mellomgrå skillelinje
      const i = (y * WIDTH + x) * 4;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = one;
    }
  }
  return { width: WIDTH, height: HEIGHT, sourceIsRaw: false, data };
}
