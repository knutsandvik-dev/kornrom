/** Standalone global-color 3D LUT export using Kornrom's actual WebGL2 passes.
 * sRGB-coded input and output; image-dependent effects intentionally excluded.
 */
import { Pipeline } from '../gl/pipeline';
import type { PassStages, RenderInput } from '../gl/pass';
import { whiteBalancePass } from '../gl/passes/whiteBalance';
import { exposurePass } from '../gl/passes/exposure';
import { highlightsShadowsPass } from '../gl/passes/highlightsShadows';
import { toneCurvePass } from '../gl/passes/toneCurve';
import { curvePass } from '../gl/passes/curve';
import { saturationPass } from '../gl/passes/saturation';
import { hslPass } from '../gl/passes/hsl';
import { splitTonePass } from '../gl/passes/splitTone';
import { cloneDefaults, type DevelopSettings } from './settings';
import { generateCube, downloadCube, type RGB } from './cubeExport';

const STAGES: PassStages = {
  linear: [whiteBalancePass, exposurePass, highlightsShadowsPass],
  tone: toneCurvePass,
  display: [curvePass, saturationPass, hslPass, splitTonePass],
};
function f16(v: number): number {
  const f = new Float32Array([v]);
  const x = new Uint32Array(f.buffer)[0];
  const sign = (x >>> 16) & 0x8000;
  const e = ((x >>> 23) & 255) - 127 + 15;
  const m = x & 0x7fffff;
  if (e < -10) return sign;
  if (e <= 0) return sign | ((m | 0x800000) >>> (14 - e));
  if (e >= 31) return sign | 0x7c00;
  return sign | (e << 10) | ((m + 0x1000) >>> 13);
}
function decodeSrgb(v: number): number {
  return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
}
/** Returns an actual 33^3 GPU-derived .cube. No fake CPU color approximation. */
export function generateGlobalCube(settings: DevelopSettings, size = 33): string {
  if (size !== 33) throw new Error('Denne versjonen støtter bare 33 punkter');
  const count = size * size * size;
  // 1089 x 33; 1089 = 33 * 33, so rows are blue slices.
  const width = size * size;
  const height = size;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const pipeline = new Pipeline(canvas, STAGES);
  const gl = pipeline.gl;
  if (gl.getParameter(gl.MAX_TEXTURE_SIZE) < width) throw new Error('GPU støtter ikke LUT-teksturen');
  const pixels = new Uint16Array(count * 4);
  for (let i = 0; i < count; i++) {
    const r = (i % size) / (size - 1);
    const g = (Math.floor(i / size) % size) / (size - 1);
    const b = Math.floor(i / (size * size)) / (size - 1);
    pixels.set([f16(decodeSrgb(r)), f16(decodeSrgb(g)), f16(decodeSrgb(b)), f16(1)], i * 4);
  }
  pipeline.setImage(width, height, pixels);
  const safe = { ...settings, filmStock: '', filmStrength: 0, lut: '', lutStrength: 0,
    halationAmount: 0, grainAmount: 0, vignetteAmount: 0, masks: [] };
  const input: RenderInput = {
    settings: safe, sourceIsRaw: false, grainSeed: 0, grainCoordScale: 1,
    pixelScale: 1, splitX: -1, maskView: -1, clipWarn: false,
  };
  try {
    pipeline.render({ scale: 1, offsetX: 0, offsetY: 0 }, input, false);
    const out = new Uint8Array(count * 4);
    gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, out);
    const error = gl.getError();
    if (error !== gl.NO_ERROR) throw new Error(`GPU-avlesning feilet (${error})`);
    const values: RGB[] = [];
    for (let i = 0; i < count; i++) {
      const x = i % width;
      const y = Math.floor(i / width);
      const pos = ((height - 1 - y) * width + x) * 4;
      values.push([out[pos] / 255, out[pos + 1] / 255, out[pos + 2] / 255]);
    }
    let cursor = 0;
    return generateCube(() => values[cursor++], { size, title: 'Kornrom Global Color' });
  } finally {
    pipeline.clearImage();
  }
}

/** Temporary standalone UI; production editor integration is not yet enabled. */
export function exportTestCube(exposure: number, contrast: number, saturation: number): void {
  const settings = cloneDefaults();
  settings.exposure = exposure;
  settings.contrast = contrast;
  settings.saturation = saturation;
  const content = generateGlobalCube(settings);
  downloadCube(content, 'Kornrom-Global-Color.cube');
}
