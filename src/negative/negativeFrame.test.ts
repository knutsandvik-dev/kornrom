import { describe, expect, it } from 'vitest';
import { analyzeFilmFrame } from './negativeFrame';
import { computeInscribedRect, estimateStraighten } from './negativeV2';

function makeImageData(width: number, height: number, data: Uint8ClampedArray): ImageData {
  return { width, height, data, colorSpace: 'srgb' } as unknown as ImageData;
}

function makeRotatedFrame(
  W: number,
  H: number,
  frameW: number,
  frameH: number,
  angleDeg: number,
  opts: {
    bed?: [number, number, number];
    rebate?: [number, number, number];
    withRebate?: boolean;
    withSprockets?: boolean;
    contentBase?: [number, number, number];
    keystone?: number;
    contrast?: number;
  } = {},
): ImageData {
  const {
    bed = [18, 16, 15],
    rebate = [195, 118, 72],
    withRebate = true,
    withSprockets = true,
    contentBase = [95, 62, 42],
    keystone = 0,
    contrast = 1,
  } = opts;

  const data = new Uint8ClampedArray(W * H * 4);
  const cx = W / 2;
  const cy = H / 2;
  const rad = (-angleDeg * Math.PI) / 180;
  const ca = Math.cos(rad);
  const sa = Math.sin(rad);
  const rebateW = frameW * 1.12;
  const rebateH = frameH * 1.45;
  const hw = frameW / 2;
  const hh = frameH / 2;

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let fx = (x - cx) * ca - (y - cy) * sa;
      const fy = (x - cx) * sa + (y - cy) * ca;
      if (keystone !== 0) {
        fx /= Math.max(0.4, 1 + keystone * (fy / hh));
      }

      let r = bed[0], g = bed[1], b = bed[2];
      if (withRebate && Math.abs(fx) <= rebateW / 2 && Math.abs(fy) <= rebateH / 2) {
        r = rebate[0]; g = rebate[1]; b = rebate[2];
        if (withSprockets) {
          const inSprocketY = Math.abs(fy) > hh * 1.12 && Math.abs(fy) < hh * 1.32;
          const period = frameW * 0.14;
          const modX = (((fx + rebateW / 2) % period) + period) % period;
          if (inSprocketY && modX > period * 0.25 && modX < period * 0.72) {
            r = bed[0]; g = bed[1]; b = bed[2];
          }
        }
      }
      if (Math.abs(fx) <= hw && Math.abs(fy) <= hh) {
        const u = (fx + hw) / frameW;
        const v = (fy + hh) / frameH;
        const wave = Math.sin(u * 18) * Math.cos(v * 12) * 18;
        const grad = v < 0.45 ? -35 : 22;
        r = Math.max(0, Math.min(255, Math.round(contentBase[0] + (grad + wave) * contrast)));
        g = Math.max(0, Math.min(255, Math.round(contentBase[1] + (grad * 0.8 + wave * 0.7) * contrast)));
        b = Math.max(0, Math.min(255, Math.round(contentBase[2] + (grad * 0.6 + wave * 0.5) * contrast)));
      }
      const i = (y * W + x) * 4;
      data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
    }
  }
  return makeImageData(W, H, data);
}

/** Minimal angular difference modulo 90°, always in [0, 45]. */
function mod90Diff(a: number, b: number): number {
  const d = (((a - b) % 90) + 90) % 90;
  return Math.min(d, 90 - d);
}

const ALL_ANGLES = [0, 15, 30, 45, 60, 90, 120, 135, 147, 170, 180, 225, 270, 315, 350];

describe('negativeFrame & negativeV2 full-angle CV [SYNTHETIC]', () => {
  it('detects isolated 3:2 frames accurately across all 15 angles (0°–350° incl. 147°)', () => {
    for (const deg of ALL_ANGLES) {
      const img = makeRotatedFrame(440, 440, 240, 160, deg, {
        withRebate: false,
        contentBase: [140, 100, 75],
      });
      const res = analyzeFilmFrame(img);
      expect(res, `angle ${deg}° should be detected`).not.toBeNull();
      expect(res!.frameFound).toBe(true);
      expect(res!.quality).toBe('good');
      expect(mod90Diff(res!.angle, -deg), `angle ${deg}° error`).toBeLessThanOrEqual(1.0);
      expect(res!.corners).toHaveLength(4);
      expect(res!.obb).toBeDefined();
      expect(res!.obb!.w / res!.obb!.h).toBeGreaterThan(0.5);
    }
  });

  it('detects frames inside orange C-41 rebate across full 0–360° range', () => {
    for (const deg of [0, 4, -4, 15, 30, 45, 90, 147, 170, 180, 270, 350]) {
      const img = makeRotatedFrame(460, 460, 260, 173, deg, {
        bed: [195, 118, 72],
        rebate: [195, 118, 72],
        withRebate: true,
        withSprockets: true,
        contentBase: [85, 55, 38],
      });
      const res = analyzeFilmFrame(img);
      expect(res, `rebate angle ${deg}°`).not.toBeNull();
      expect(mod90Diff(res!.angle, -deg), `rebate angle ${deg}° error`).toBeLessThanOrEqual(1.0);
      expect(res!.confidence).toBeGreaterThan(0.7);
    }
  });

  it('separates inner exposed frame from orange film strip & sprocket holes', () => {
    const img = makeRotatedFrame(480, 480, 260, 173, 0, {
      bed: [12, 12, 12],
      rebate: [195, 118, 72],
      withRebate: true,
      withSprockets: true,
      contentBase: [90, 60, 42],
    });
    const res = analyzeFilmFrame(img);
    expect(res).not.toBeNull();
    expect(res!.sprocketsDetected).toBe(true);
    expect(res!.stripFound).toBe(true);
    expect(res!.stripCorners).toHaveLength(4);
    // Must trim significantly inward from the 251 px outer strip height toward the 173 px exposed frame.
    expect(res!.h).toBeLessThan(205);
    expect(res!.h).toBeGreaterThan(160);
    expect(res!.reasons).toContain('SPROCKETS_EXCLUDED');
  });

  it('supports XPan 65:24 (2.71:1) and 3:1 panoramic frames (previously rejected)', () => {
    const xpan0 = analyzeFilmFrame(makeRotatedFrame(460, 460, 380, 140, 0, { withRebate: false, contentBase: [140, 100, 75] }));
    expect(xpan0).not.toBeNull();
    expect(xpan0!.aspect).toBeCloseTo(380 / 140, 1);

    const xpan15 = analyzeFilmFrame(makeRotatedFrame(460, 460, 380, 140, 15, { withRebate: false, contentBase: [140, 100, 75] }));
    expect(xpan15).not.toBeNull();
    expect(mod90Diff(xpan15!.angle, -15)).toBeLessThanOrEqual(1.0);

    const pano3 = analyzeFilmFrame(makeRotatedFrame(460, 460, 390, 130, 0, { withRebate: false, contentBase: [140, 100, 75] }));
    expect(pano3).not.toBeNull();
    expect(pano3!.aspect).toBeCloseTo(3.0, 1);
  });

  it('detects low-contrast frames (L1 diff < 60) and perspective keystone skew', () => {
    const lowContrast = makeRotatedFrame(440, 440, 240, 160, 0, {
      withRebate: false,
      bed: [90, 70, 55],
      contentBase: [110, 86, 68], // Euclidean ~29, L1 ~49 (< 60)
      contrast: 0.25,
    });
    const lcRes = analyzeFilmFrame(lowContrast);
    expect(lcRes).not.toBeNull();
    expect(lcRes!.h).toBeGreaterThan(145);

    const keystone = makeRotatedFrame(440, 440, 240, 160, 0, {
      withRebate: false,
      contentBase: [140, 100, 75],
      keystone: 0.12,
    });
    const ksRes = analyzeFilmFrame(keystone);
    expect(ksRes).not.toBeNull();
    expect(ksRes!.perspectiveSkewDeg).toBeGreaterThan(12);
    expect(ksRes!.reasons).toContain('PERSPECTIVE_SKEW');
  });

  it('trims pitch-black film-carrier bars separating frame from bright sprocket windows', () => {
    const W = 480;
    const H = 360;
    const data = new Uint8ClampedArray(W * H * 4);
    // Pitch-black plastic carrier across whole canvas
    for (let i = 0; i < W * H * 4; i += 4) {
      data[i] = 4; data[i + 1] = 4; data[i + 2] = 4; data[i + 3] = 255;
    }
    // Bright orange sprocket windows separated by 24 px black bars from exposed frame
    for (let y = 14; y < 38; y++) {
      for (let x = 110; x < 370; x++) {
        const i = (y * W + x) * 4;
        data[i] = 235; data[i + 1] = 132; data[i + 2] = 104; data[i + 3] = 255;
      }
    }
    for (let y = 322; y < 346; y++) {
      for (let x = 110; x < 370; x++) {
        const i = (y * W + x) * 4;
        data[i] = 235; data[i + 1] = 132; data[i + 2] = 104; data[i + 3] = 255;
      }
    }
    // Exposed inner frame [80..400, 62..298] (320×236) with dark top sky (tests dark-sky preservation!)
    for (let y = 62; y < 298; y++) {
      for (let x = 80; x < 400; x++) {
        const i = (y * W + x) * 4;
        const isDarkSky = y < 140;
        const wave = Math.round(Math.sin(x * 0.15) * 8);
        data[i] = isDarkSky ? 92 + wave : 185 + wave;
        data[i + 1] = isDarkSky ? 34 + Math.round(wave * 0.4) : 108 + wave;
        data[i + 2] = isDarkSky ? 22 + Math.round(wave * 0.3) : 95 + wave;
        data[i + 3] = 255;
      }
    }
    const res = analyzeFilmFrame(makeImageData(W, H, data));
    expect(res).not.toBeNull();
    // Must hug inner exposed frame (62..298 => h=236), NOT jump onto sprocket windows (h=332)!
    expect(res!.h).toBeGreaterThan(224);
    expect(res!.h).toBeLessThan(248);
    expect(res!.w).toBeGreaterThan(308);
    expect(res!.w).toBeLessThan(332);
    expect(res!.y).toBeGreaterThan(54);
    expect(res!.y).toBeLessThan(70);
  });

  it('detects tilted 35mm vertical film strip with dark holder sides, bright sprocket cutouts, and adjacent frames touching top/bottom', () => {
    const W = 380;
    const H = 560;
    const tiltDeg = -3.2;
    const rad = (-tiltDeg * Math.PI) / 180;
    const ca = Math.cos(rad), sa = Math.sin(rad);
    const data = new Uint8ClampedArray(W * H * 4);
    const cx = W / 2, cy = H / 2;
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const fx = (x - cx) * ca - (y - cy) * sa;
        const fy = (x - cx) * sa + (y - cy) * ca;
        // Dark carrier sides around vertical film strip
        let r = 8, g = 3, b = 3;
        // Bright backlit sprocket holes piercing the outer dark carrier tracks on left & right
        const inSprocketX = Math.abs(fx) > 132 && Math.abs(fx) < 166;
        const sprockPhase = (((fy + 600) % 44) + 44) % 44;
        if (inSprocketX && sprockPhase > 10 && sprockPhase < 30) {
          r = 165; g = 100; b = 82;
        }
        // Main center exposed frame + adjacent frames bleeding off top & bottom canvas edges
        const inMainY = fy >= -170 && fy <= 170;
        const inTopAdj = fy <= -196;
        const inBotAdj = fy >= 196;
        if (Math.abs(fx) <= 116 && (inMainY || inTopAdj || inBotAdj)) {
          const wave = Math.round(Math.sin(fx * 0.14) * 14 + Math.cos(fy * 0.09) * 10);
          r = Math.max(0, Math.min(255, 132 + wave));
          g = Math.max(0, Math.min(255, 78 + Math.round(wave * 0.6)));
          b = Math.max(0, Math.min(255, 68 + Math.round(wave * 0.5)));
        }
        const i = (y * W + x) * 4;
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
      }
    }
    const img = makeImageData(W, H, data);
    const frame = analyzeFilmFrame(img);
    expect(frame).not.toBeNull();
    expect(mod90Diff(frame!.angle, -tiltDeg)).toBeLessThanOrEqual(0.9);
    const est = estimateStraighten(img);
    expect(est.confidence).toBeGreaterThanOrEqual(0.24);
    expect(mod90Diff(est.angle, -tiltDeg)).toBeLessThanOrEqual(1.2);
  });

  it('memoizes analyzeFilmFrame per source buffer', () => {
    const img = makeRotatedFrame(360, 360, 200, 133, 0, { withRebate: false, contentBase: [140, 100, 75] });
    const a = analyzeFilmFrame(img);
    const b = analyzeFilmFrame(img);
    expect(a).toBe(b);
  });

  it('regression: estimateStraighten does NOT return false 0.0° with high confidence on rotated frames', () => {
    for (const deg of [15, 30, 45, 60, 120, 135, 147, 170, 225, 315, 350]) {
      const img = makeRotatedFrame(440, 440, 240, 160, deg, {
        withRebate: false,
        contentBase: [140, 100, 75],
      });
      const est = estimateStraighten(img);
      if (est.confidence >= 0.24) {
        expect(mod90Diff(est.angle, -deg), `estimateStraighten at ${deg}°`).toBeLessThanOrEqual(4.5);
      }
    }
    const at45 = estimateStraighten(makeRotatedFrame(440, 440, 240, 160, 45, { withRebate: false, contentBase: [140, 100, 75] }));
    expect(at45.confidence).toBeGreaterThanOrEqual(0.24);
    expect(mod90Diff(at45.angle, -45)).toBeLessThanOrEqual(2.0);
  });

  it('computeInscribedRect keeps corners strictly inside rotated frame and preserves >80% height at 8°', () => {
    const r0 = computeInscribedRect(3000, 2000, 0);
    expect(r0).toEqual({ x: 0, y: 0, w: 3000, h: 2000 });

    const r8 = computeInscribedRect(3000, 2000, 8);
    expect(r8.h / 2000).toBeGreaterThan(0.82); // vs buggy 0.583 over-crop
    expect(r8.w / r8.h).toBeCloseTo(3000 / 2000, 2);

    const theta = (8 * Math.PI) / 180;
    const c = Math.abs(Math.cos(theta));
    const s = Math.abs(Math.sin(theta));
    expect(r8.w * c + r8.h * s).toBeLessThanOrEqual(3000.01);
    expect(r8.w * s + r8.h * c).toBeLessThanOrEqual(2000.01);

    const r45 = computeInscribedRect(3000, 2000, 45);
    const c45 = Math.SQRT1_2;
    expect(r45.w * c45 + r45.h * c45).toBeLessThanOrEqual(3000.01);
    expect(r45.w * c45 + r45.h * c45).toBeLessThanOrEqual(2000.01);
  });
});

describe('negativeFrame on [REAL: demo-akerselva-negative.jpg]', () => {
  async function decodeDemoRgba(angleDeg: number): Promise<ImageData | null> {
    try {
      const nodeFs = 'node:fs';
      const nodePath = 'node:path';
      const nodeCp = 'node:child_process';
      const fs = await import(/* @vite-ignore */ nodeFs);
      const path = await import(/* @vite-ignore */ nodePath);
      const cp = await import(/* @vite-ignore */ nodeCp);
      const cwd = (globalThis as { process?: { cwd?: () => string } }).process?.cwd?.() ?? '.';
      const demoPath = path.resolve(cwd, 'src-tauri/assets/demo-akerselva-negative.jpg');
      if (!fs.existsSync(demoPath)) return null;
      const py = [
        'import sys',
        'from PIL import Image',
        `im = Image.open(${JSON.stringify(demoPath)}).convert("RGBA")`,
        'im.thumbnail((420, 420), Image.Resampling.LANCZOS)',
        `ang = ${angleDeg}`,
        'im = im.rotate(-ang, resample=Image.Resampling.BICUBIC, expand=True, fillcolor=(12,12,12,255)) if ang != 0 else im',
        'sys.stdout.buffer.write(im.width.to_bytes(4,"little")+im.height.to_bytes(4,"little")+im.tobytes())',
      ].join('\n');
      const buf = cp.execFileSync('python3', ['-c', py], { maxBuffer: 8 * 1024 * 1024 });
      const w = buf.readUInt32LE(0);
      const h = buf.readUInt32LE(4);
      const bytes = new Uint8ClampedArray(buf.subarray(8));
      return makeImageData(w, h, bytes);
    } catch {
      return null;
    }
  }

  it('returns null (no false frame) on tightly cropped unrotated borderless negative', async () => {
    const img = await decodeDemoRgba(0);
    if (!img) return;
    expect(analyzeFilmFrame(img)).toBeNull();
    const est = estimateStraighten(img);
    expect(est.confidence).toBeLessThan(0.24);
  });

  it('recovers full rotation angle on real demo scan rotated ±4°, 15°, 45°, 147°', async () => {
    for (const deg of [4, -4, 15, 45, 147]) {
      const img = await decodeDemoRgba(deg);
      if (!img) return;
      const res = analyzeFilmFrame(img);
      expect(res, `real demo ${deg}°`).not.toBeNull();
      expect(mod90Diff(res!.angle, -deg), `real demo ${deg}° err`).toBeLessThanOrEqual(1.0);
    }
  });

  it('isolates only the center frame on multi-frame film strips divided by bright inter-frame rebate bars', () => {
    const W = 400;
    const H = 268;
    const data = new Uint8ClampedArray(W * H * 4);
    const clampByte = (v: number): number => Math.max(0, Math.min(255, v));
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = (y * W + x) * 4;
        let r = 18;
        let g = 16;
        let b = 15;
        if (y >= 8 && y < H - 8) {
          if ((x >= 56 && x <= 68) || (x >= 316 && x <= 328)) {
            r = 255; g = 175; b = 122;
          } else if (x > 68 && x < 316) {
            const wave = Math.round(Math.sin(x * 0.08) * Math.cos(y * 0.07) * 35);
            r = clampByte(170 + wave);
            g = clampByte(90 + Math.round(wave * 0.6));
            b = clampByte(55 + Math.round(wave * 0.4));
          } else {
            const nWave = Math.round(Math.sin(x * 0.11 + y * 0.05) * 24);
            r = clampByte(165 + nWave);
            g = clampByte(85 + Math.round(nWave * 0.6));
            b = clampByte(50 + Math.round(nWave * 0.4));
          }
        }
        data[i] = r; data[i + 1] = g; data[i + 2] = b; data[i + 3] = 255;
      }
    }

    const res = analyzeFilmFrame(makeImageData(W, H, data));
    expect(res).not.toBeNull();
    expect(res!.stripFound).toBe(true);
    expect(res!.x).toBeGreaterThanOrEqual(62);
    expect(res!.x).toBeLessThanOrEqual(76);
    expect(res!.x + res!.w).toBeGreaterThanOrEqual(308);
    expect(res!.x + res!.w).toBeLessThanOrEqual(324);
  });
});
