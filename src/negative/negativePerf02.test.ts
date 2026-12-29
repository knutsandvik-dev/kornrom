import { describe, expect, it, vi } from 'vitest';

vi.mock('./negativeLabLayout', () => ({ installNegativeLabLayout: () => {} }));

if (typeof globalThis.ImageData === 'undefined') {
  (globalThis as unknown as { ImageData: unknown }).ImageData = class {
    data: Uint8ClampedArray;
    width: number;
    height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) {
      this.data = data;
      this.width = width;
      this.height = height;
    }
  };
}

import { convertLinearNegativeToneBalanced, type LinearAnalysisRegion } from './negativeLinear';
import { convertNegativePhysics } from './negativePhysics';
import { type Geometry } from './negativeV2';
import {
  computeFullGeometryTransform,
  computeGeometryOutputMatrix,
  computeTransformedRoiRect,
  createGeometryWorkSurface,
  mapTransformedPointToSource,
} from './negativeConverter';

function makeImage(w: number, h: number, fill: (x: number, y: number) => [number, number, number]): ImageData {
  const data = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const [r, g, b] = fill(x, y);
      const i = (y * w + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  return new ImageData(data, w, h);
}

/** Multiply 2D affine matrices [a, b, c, d, e, f] matching HTML5 Canvas 2D transform order. */
function mulAffine(
  m1: [number, number, number, number, number, number],
  m2: [number, number, number, number, number, number],
): [number, number, number, number, number, number] {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** Reference matrix from drawGeometry's exact ctx.translate/rotate/scale/rotate sequence. */
function referenceDrawGeometryMatrix(srcW: number, srcH: number, g: Geometry) {
  const turns = ((g.quarterTurns % 4) + 4) % 4;
  const rotated = turns % 2 !== 0;
  const rw = rotated ? srcH : srcW;
  const rh = rotated ? srcW : srcH;
  const angle = (g.straighten * Math.PI) / 180;
  const w = Math.ceil(Math.abs(rw * Math.cos(angle)) + Math.abs(rh * Math.sin(angle)));
  const h = Math.ceil(Math.abs(rw * Math.sin(angle)) + Math.abs(rh * Math.cos(angle)));

  let m: [number, number, number, number, number, number] = [1, 0, 0, 1, 0, 0];
  m = mulAffine(m, [1, 0, 0, 1, w / 2, h / 2]);
  m = mulAffine(m, [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0]);
  m = mulAffine(m, [g.mirrorX ? -1 : 1, 0, 0, g.mirrorY ? -1 : 1, 0, 0]);
  const tAngle = (turns * Math.PI) / 2;
  m = mulAffine(m, [Math.cos(tAngle), Math.sin(tAngle), -Math.sin(tAngle), Math.cos(tAngle), 0, 0]);
  return { w, h, a: m[0], b: m[1], c: m[2], d: m[3], e: m[4], f: m[5] };
}

/**
 * Software mock of HTMLCanvasElement + 2D context that executes exact nearest-neighbor /
 * affine pixel writes so we can count allocations, putImageData, transform passes, and ROI readbacks.
 */
function createInstrumentedCanvasFactory() {
  const metrics = {
    canvasAllocations: 0,
    putImageDataCalls: 0,
    transformCalls: 0,
    getImageDataCalls: [] as Array<{ x: number; y: number; w: number; h: number }>,
    drawImageCalls: 0,
    allocatedCanvases: [] as Array<{ width: number; height: number }>,
  };

  interface MockCanvas {
    width: number;
    height: number;
    _pixels: Uint8ClampedArray;
    getContext: (kind: string, opts?: unknown) => unknown;
  }

  const createCanvas = (): HTMLCanvasElement => {
    metrics.canvasAllocations++;
    let w = 0;
    let h = 0;
    const canvasObj: MockCanvas = {
      get width() { return w; },
      set width(next: number) {
        w = next;
        canvasObj._pixels = new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4);
      },
      get height() { return h; },
      set height(next: number) {
        h = next;
        canvasObj._pixels = new Uint8ClampedArray(Math.max(0, w) * Math.max(0, h) * 4);
      },
      _pixels: new Uint8ClampedArray(0),
      getContext: (kind: string) => {
        if (kind !== '2d') return null;
        return {
          canvas: canvasObj,
          putImageData: (img: ImageData, dx: number, dy: number) => {
            metrics.putImageDataCalls++;
            if (dx === 0 && dy === 0 && img.width === w && img.height === h) {
              canvasObj._pixels.set(img.data);
            }
          },
          getImageData: (x: number, y: number, rw: number, rh: number) => {
            metrics.getImageDataCalls.push({ x, y, w: rw, h: rh });
            const out = new Uint8ClampedArray(rw * rh * 4);
            for (let row = 0; row < rh; row++) {
              const sy = y + row;
              if (sy < 0 || sy >= h) continue;
              for (let col = 0; col < rw; col++) {
                const sx = x + col;
                if (sx < 0 || sx >= w) continue;
                const si = (sy * w + sx) * 4;
                const di = (row * rw + col) * 4;
                out[di] = canvasObj._pixels[si]!;
                out[di + 1] = canvasObj._pixels[si + 1]!;
                out[di + 2] = canvasObj._pixels[si + 2]!;
                out[di + 3] = canvasObj._pixels[si + 3]!;
              }
            }
            return new ImageData(out, rw, rh);
          },
          clearRect: () => {},
          drawImage: (src: MockCanvas, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) => {
            metrics.drawImageCalls++;
            for (let row = 0; row < dh; row++) {
              const srcY = Math.min(src.height - 1, Math.max(0, Math.floor(sy + (row / dh) * sh)));
              for (let col = 0; col < dw; col++) {
                const srcX = Math.min(src.width - 1, Math.max(0, Math.floor(sx + (col / dw) * sw)));
                const si = (srcY * src.width + srcX) * 4;
                const di = ((dy + row) * w + (dx + col)) * 4;
                canvasObj._pixels[di] = src._pixels[si]!;
                canvasObj._pixels[di + 1] = src._pixels[si + 1]!;
                canvasObj._pixels[di + 2] = src._pixels[si + 2]!;
                canvasObj._pixels[di + 3] = src._pixels[si + 3]!;
              }
            }
          },
        };
      },
    };
    metrics.allocatedCanvases.push(canvasObj);
    return canvasObj as unknown as HTMLCanvasElement;
  };

  const transform = (ctx: CanvasRenderingContext2D, image: HTMLCanvasElement, g: Geometry): DOMMatrix => {
    metrics.transformCalls++;
    const full = computeFullGeometryTransform(image.width, image.height, g);
    const dst = ctx.canvas as unknown as MockCanvas;
    const src = image as unknown as MockCanvas;
    dst.width = full.w;
    dst.height = full.h;
    for (let oy = 0; oy < full.h; oy++) {
      for (let ox = 0; ox < full.w; ox++) {
        const { sx, sy } = mapTransformedPointToSource(ox + 0.5, oy + 0.5, image.width, image.height, full);
        const ix = Math.floor(sx);
        const iy = Math.floor(sy);
        if (ix < 0 || ix >= image.width || iy < 0 || iy >= image.height) continue;
        const si = (iy * image.width + ix) * 4;
        const di = (oy * full.w + ox) * 4;
        dst._pixels[di] = src._pixels[si]!;
        dst._pixels[di + 1] = src._pixels[si + 1]!;
        dst._pixels[di + 2] = src._pixels[si + 2]!;
        dst._pixels[di + 3] = src._pixels[si + 3]!;
      }
    }
    return { a: full.a, b: full.b, c: full.c, d: full.d, e: full.e, f: full.f } as unknown as DOMMatrix;
  };

  return { metrics, createCanvas, transform };
}

describe('PERF-02: shared scratch canvases, single transform pass & ROI coordinate equivalence', () => {
  it('runs only 1 shared geometry transform pass and 1 ROI readback when motif + roll + display share ImageData', () => {
    const { metrics, createCanvas, transform } = createInstrumentedCanvasFactory();
    const surface = createGeometryWorkSurface({ createCanvas, transform });

    const img = makeImage(120, 80, (x, y) => [(x * 2) & 255, (y * 3) & 255, 128]);
    const geom: Geometry = { quarterTurns: 1, mirrorX: false, mirrorY: false, straighten: 0 };
    const visualRect = { x: 0.2, y: 0.25, w: 0.5, h: 0.4 };

    // 1) useMotifBox samples ROI
    const motifRoi = surface.sampleRoi(img, geom, visualRect);
    expect(motifRoi).toBeDefined();
    // 2) rollCheck samples ROI from colorTuned === converted (no balance/tone delta)
    const rollRoi = surface.sampleRoi(img, geom, visualRect);
    expect(rollRoi).toBe(motifRoi);
    // 3) final display reuses the already-transformed geoCanvas when healed === converted
    expect(surface.hasTransformed(img, geom)).toBe(true);
    const displayEntry = surface.ensureTransformed(img, geom);
    expect(displayEntry).not.toBeNull();

    // Only 2 scratch canvases (src + geo), 1 putImageData, 1 drawGeometry pass, 1 ROI-only getImageData!
    expect(metrics.canvasAllocations).toBe(2);
    expect(metrics.putImageDataCalls).toBe(1);
    expect(metrics.transformCalls).toBe(1);
    expect(metrics.getImageDataCalls).toEqual([
      computeTransformedRoiRect(displayEntry!.canvas.width, displayEntry!.canvas.height, visualRect),
    ]);
  });

  it('reuses persistent scratch canvases across multiple render ticks and crops without extra allocations', () => {
    const { metrics, createCanvas, transform } = createInstrumentedCanvasFactory();
    const surface = createGeometryWorkSurface({ createCanvas, transform });
    const visualRect = { x: 0.15, y: 0.15, w: 0.7, h: 0.7 };

    for (let tick = 0; tick < 6; tick++) {
      const converted = makeImage(100, 60, (x, y) => [(x + tick) & 255, y & 255, 90]);
      const healed = makeImage(100, 60, (x, y) => [(x + tick + 10) & 255, y & 255, 110]);
      const geom: Geometry = { quarterTurns: tick % 4, mirrorX: tick % 2 === 1, mirrorY: false, straighten: 0 };

      // Motif + Roll share pass #1
      const m = surface.sampleRoi(converted, geom, visualRect);
      const r = surface.sampleRoi(converted, geom, visualRect);
      expect(r).toBe(m);

      // Display transforms healed (pass #2) and crops onto reusable crop scratch
      const geoEntry = surface.ensureTransformed(healed, geom)!;
      const crop = computeTransformedRoiRect(geoEntry.canvas.width, geoEntry.canvas.height, visualRect);
      const cropped = surface.cropToScratch(crop);
      expect(cropped).not.toBeNull();
      expect(cropped!.width).toBe(crop.w);
      expect(cropped!.height).toBe(crop.h);
    }

    // Over 6 render ticks: only 3 total canvas allocations (src, geo, crop), 12 transforms (2/tick, not 3/tick), 6 ROI readbacks
    expect(metrics.canvasAllocations).toBe(3);
    expect(metrics.transformCalls).toBe(12);
    expect(metrics.getImageDataCalls).toHaveLength(6);

    surface.release();
    expect(metrics.allocatedCanvases.every((c) => c.width === 0 && c.height === 0)).toBe(true);
  });

  it('matches drawGeometry output dimensions and affine matrix across quarterTurns, mirrors, and straighten angles', () => {
    const cases: Geometry[] = [
      { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 },
      { quarterTurns: 1, mirrorX: false, mirrorY: false, straighten: 0 },
      { quarterTurns: 2, mirrorX: true, mirrorY: false, straighten: -4.5 },
      { quarterTurns: 3, mirrorX: false, mirrorY: true, straighten: 11.2 },
      { quarterTurns: 1, mirrorX: true, mirrorY: true, straighten: -18.75 },
    ];
    for (const [srcW, srcH] of [[2400, 1600], [1600, 2400], [1200, 800]] as const) {
      for (const g of cases) {
        const ref = referenceDrawGeometryMatrix(srcW, srcH, g);
        const fast = computeGeometryOutputMatrix(srcW, srcH, g);
        expect(fast.width).toBe(ref.w);
        expect(fast.height).toBe(ref.h);
        expect(fast.matrix.a).toBeCloseTo(ref.a, 10);
        expect(fast.matrix.b).toBeCloseTo(ref.b, 10);
        expect(fast.matrix.c).toBeCloseTo(ref.c, 10);
        expect(fast.matrix.d).toBeCloseTo(ref.d, 10);
        expect(fast.matrix.e).toBeCloseTo(ref.e, 10);
        expect(fast.matrix.f).toBeCloseTo(ref.f, 10);
      }
    }
  });

  it('keeps ROI coordinates and sampled pixels identical between inverse-matrix ROI mapping and full canvas transform', () => {
    const srcW = 160;
    const srcH = 100;
    const img = makeImage(srcW, srcH, (x, y) => [
      (x * 7 + y * 3) & 255,
      (x * 5 + y * 11) & 255,
      (x * 13 + y * 2) & 255,
    ]);
    const visualRect = { x: 0.2, y: 0.25, w: 0.45, h: 0.5 };
    const exactTurns: Geometry[] = [
      { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 },
      { quarterTurns: 1, mirrorX: false, mirrorY: false, straighten: 0 },
      { quarterTurns: 2, mirrorX: true, mirrorY: false, straighten: 0 },
      { quarterTurns: 3, mirrorX: false, mirrorY: true, straighten: 0 },
      { quarterTurns: 3, mirrorX: true, mirrorY: true, straighten: 0 },
    ];

    for (const g of exactTurns) {
      const { createCanvas, transform } = createInstrumentedCanvasFactory();
      const surface = createGeometryWorkSurface({ createCanvas, transform });
      const fullEntry = surface.ensureTransformed(img, g)!;
      const roiRect = computeTransformedRoiRect(fullEntry.canvas.width, fullEntry.canvas.height, visualRect);
      const roiSample = surface.sampleRoi(img, g, visualRect)!;

      const fullGeom = computeFullGeometryTransform(srcW, srcH, g);
      const geoOut = computeGeometryOutputMatrix(srcW, srcH, g);
      expect(fullEntry.canvas.width).toBe(geoOut.width);
      expect(fullEntry.canvas.height).toBe(geoOut.height);

      // Every pixel in roiSample must match direct inverse-matrix lookup into src AND map back inside visualRect!
      for (let ry = 0; ry < roiRect.h; ry++) {
        for (let rx = 0; rx < roiRect.w; rx++) {
          const ox = roiRect.x + rx;
          const oy = roiRect.y + ry;
          const { sx, sy } = mapTransformedPointToSource(ox + 0.5, oy + 0.5, srcW, srcH, fullGeom);
          const ix = Math.floor(sx);
          const iy = Math.floor(sy);
          const si = (iy * srcW + ix) * 4;
          const ri = (ry * roiRect.w + rx) * 4;
          expect(roiSample.data[ri]).toBe(img.data[si]);
          expect(roiSample.data[ri + 1]).toBe(img.data[si + 1]);
          expect(roiSample.data[ri + 2]).toBe(img.data[si + 2]);

          // Forward transform through LinearAnalysisRegion.matrix lands strictly inside visualRect
          const dx = sx - srcW / 2;
          const dy = sy - srcH / 2;
          const u = (geoOut.matrix.a * dx + geoOut.matrix.c * dy + geoOut.matrix.e) / geoOut.width;
          const v = (geoOut.matrix.b * dx + geoOut.matrix.d * dy + geoOut.matrix.f) / geoOut.height;
          expect(u).toBeGreaterThanOrEqual(visualRect.x - 1e-9);
          expect(u).toBeLessThanOrEqual(visualRect.x + visualRect.w + 1e-9);
          expect(v).toBeGreaterThanOrEqual(visualRect.y - 1e-9);
          expect(v).toBeLessThanOrEqual(visualRect.y + visualRect.h + 1e-9);
        }
      }
    }
  });

  it('produces identical LinearAnalysisRegion output for convertLinearNegativeToneBalanced and convertNegativePhysics without canvas allocation', () => {
    const w = 120;
    const h = 80;
    const linData = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = (y * w + x) * 3;
        const border = x < 15 || x >= w - 15 || y < 12 || y >= h - 12;
        linData[i] = border ? 0.72 : 0.15 + 0.35 * (x / w);
        linData[i + 1] = border ? 0.31 : 0.08 + 0.22 * (y / h);
        linData[i + 2] = border ? 0.14 : 0.04 + 0.12 * ((x + y) / (w + h));
      }
    }
    const lin = { width: w, height: h, data: linData };
    const geom: Geometry = { quarterTurns: 1, mirrorX: true, mirrorY: false, straighten: 3.5 };
    const rect = { x: 0.2, y: 0.2, w: 0.6, h: 0.6 };

    const ref = referenceDrawGeometryMatrix(w, h, geom);
    const refRegion: LinearAnalysisRegion = {
      rect,
      matrix: { a: ref.a, b: ref.b, c: ref.c, d: ref.d, e: ref.e, f: ref.f } as unknown as DOMMatrix,
      outputWidth: ref.w,
      outputHeight: ref.h,
    };

    const opt = computeGeometryOutputMatrix(w, h, geom);
    const optRegion: LinearAnalysisRegion = {
      rect,
      matrix: opt.matrix,
      outputWidth: opt.width,
      outputHeight: opt.height,
    };

    const base: [number, number, number] = [218, 150, 102];
    const linRef = convertLinearNegativeToneBalanced(0.5, 0.2, lin, base, 0.1, 1.0, refRegion);
    const linOpt = convertLinearNegativeToneBalanced(0.5, 0.2, lin, base, 0.1, 1.0, optRegion);
    expect(Array.from(linOpt.image.data)).toEqual(Array.from(linRef.image.data));

    const physRef = convertNegativePhysics(lin, {
      filmBaseSrgb: base,
      exposure: 0.1,
      gamma: 1.0,
      channelBalance: 0.6,
      region: refRegion,
    });
    const physOpt = convertNegativePhysics(lin, {
      filmBaseSrgb: base,
      exposure: 0.1,
      gamma: 1.0,
      channelBalance: 0.6,
      region: optRegion,
    });
    expect(Array.from(physOpt.image.data)).toEqual(Array.from(physRef.image.data));
  });
});
