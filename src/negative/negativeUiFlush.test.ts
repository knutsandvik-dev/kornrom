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

import { convertNegativePhysics } from './negativePhysics';
import { insetRect, type CropRect } from './negativeCrop';
import {
  FAST_PREVIEW_MAX_SIDE,
  FAST_SETTLE_MS,
  buildDownsampledPreviewBuffers,
  computeFullGeometryTransform,
  createFastSettleScheduler,
  createNegativeSaveGuard,
  flushOpenNegativeSidecar,
  isRawNegativeFileName,
} from './negativeConverter';

function makeSyntheticNegative(w: number, h: number) {
  const n = w * h;
  const lin = new Float32Array(n * 3);
  const bytes = new Uint8ClampedArray(n * 4);
  for (let y = 0; y < h; y++) {
    const ny = y / Math.max(1, h - 1);
    for (let x = 0; x < w; x++) {
      const nx = x / Math.max(1, w - 1);
      const i = y * w + x;
      // Simulated orange-masked C-41 negative transmittance gradient
      const lr = 0.08 + 0.55 * (1 - 0.65 * nx - 0.25 * ny);
      const lg = 0.03 + 0.28 * (1 - 0.60 * nx - 0.30 * ny);
      const lb = 0.015 + 0.13 * (1 - 0.55 * nx - 0.35 * ny);
      lin[i * 3] = lr;
      lin[i * 3 + 1] = lg;
      lin[i * 3 + 2] = lb;
      bytes[i * 4] = Math.round(Math.pow(lr, 1 / 2.2) * 255);
      bytes[i * 4 + 1] = Math.round(Math.pow(lg, 1 / 2.2) * 255);
      bytes[i * 4 + 2] = Math.round(Math.pow(lb, 1 / 2.2) * 255);
      bytes[i * 4 + 3] = 255;
    }
  }
  return {
    source: { width: w, height: h, data: bytes },
    rawLinear: { width: w, height: h, data: lin },
  };
}

/** Deterministic manual clock for testing debounce/throttle/settle timers. */
function makeFakeClock() {
  let now = 0;
  let nextId = 1;
  const tasks = new Map<number, { at: number; fn: () => void }>();
  return {
    setTimer(fn: () => void, ms: number): number {
      const id = nextId++;
      tasks.set(id, { at: now + ms, fn });
      return id;
    },
    clearTimer(id: number): void {
      tasks.delete(id);
    },
    advance(ms: number): void {
      const target = now + ms;
      while (true) {
        let earliestId = 0;
        let earliestAt = Infinity;
        for (const [id, task] of tasks) {
          if (task.at <= target && task.at < earliestAt) {
            earliestAt = task.at;
            earliestId = id;
          }
        }
        if (!earliestId) break;
        const hit = tasks.get(earliestId)!;
        tasks.delete(earliestId);
        now = hit.at;
        hit.fn();
      }
      now = target;
    },
    pendingCount: () => tasks.size,
  };
}

describe('PERF-14 UI: downsampled fast-preview buffer & settle scheduler', () => {
  it('returns null when image already fits within FAST_PREVIEW_MAX_SIDE (960px)', () => {
    const small = makeSyntheticNegative(960, 640);
    expect(buildDownsampledPreviewBuffers(small.source, small.rawLinear)).toBeNull();
  });

  it('downsamples 2400x1600 linear & sRGB buffers to 960x640 preserving linear mean and matching physics output faster', () => {
    const full = makeSyntheticNegative(2400, 1600);
    const built = buildDownsampledPreviewBuffers(full.source, full.rawLinear, FAST_PREVIEW_MAX_SIDE);
    expect(built).not.toBeNull();
    expect(built!.source.width).toBe(960);
    expect(built!.source.height).toBe(640);
    expect(built!.rawLinear?.width).toBe(960);
    expect(built!.rawLinear?.height).toBe(640);

    // Linear energy conservation across downsampling
    const meanChannel = (arr: Float32Array, ch: number) => {
      let s = 0;
      const count = arr.length / 3;
      for (let i = ch; i < arr.length; i += 3) s += arr[i]!;
      return s / count;
    };
    for (let c = 0; c < 3; c++) {
      expect(meanChannel(built!.rawLinear!.data, c)).toBeCloseTo(meanChannel(full.rawLinear.data, c), 3);
    }

    // Also works on sRGB-only raster without rawLinear
    const srgbOnly = buildDownsampledPreviewBuffers(full.source, null, FAST_PREVIEW_MAX_SIDE);
    expect(srgbOnly).not.toBeNull();
    expect(srgbOnly!.rawLinear).toBeNull();
    expect(srgbOnly!.source.width).toBe(960);

    // Verify convertNegativePhysics output consistency & interactive speedup
    const mid = makeSyntheticNegative(720, 480);
    const midFast = buildDownsampledPreviewBuffers(mid.source, mid.rawLinear, 360)!;
    const opts = {
      filmBaseSrgb: [215, 138, 92] as [number, number, number],
      filmBaseLinear: [0.68, 0.25, 0.11] as [number, number, number],
      baseSource: 'sampled' as const,
      exposure: 0.25,
      gamma: 1.05,
      channelBalance: 0.75,
    };
    // Warm up JIT & one-time module LUTs before measuring warm best-of-3 timings
    convertNegativePhysics(midFast.rawLinear!, opts);
    convertNegativePhysics(mid.rawLinear, opts);

    let fastPhys = convertNegativePhysics(midFast.rawLinear!, opts);
    let fastMs = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      fastPhys = convertNegativePhysics(midFast.rawLinear!, opts);
      fastMs = Math.min(fastMs, performance.now() - t0);
    }

    let fullPhys = convertNegativePhysics(mid.rawLinear, opts);
    let fullMs = Infinity;
    for (let k = 0; k < 3; k++) {
      const t0 = performance.now();
      fullPhys = convertNegativePhysics(mid.rawLinear, opts);
      fullMs = Math.min(fullMs, performance.now() - t0);
    }

    expect(fastPhys.image.width * fastPhys.image.height).toBe((fullPhys.image.width * fullPhys.image.height) / 4);
    expect(fastMs).toBeLessThan(fullMs);

    const meanSrgb = (data: Uint8ClampedArray, ch: number) => {
      let s = 0;
      const count = data.length / 4;
      for (let i = ch; i < data.length; i += 4) s += data[i]!;
      return s / count;
    };
    for (let c = 0; c < 3; c++) {
      expect(Math.abs(meanSrgb(fastPhys.image.data, c) - meanSrgb(fullPhys.image.data, c))).toBeLessThan(2.0);
    }
  });

  it('keeps geometry, crop overlay, and pipette coordinates invariant across all rotations, mirrors, and straighten angles', () => {
    const srcW = 2400;
    const srcH = 1600;
    const geometries = [
      { quarterTurns: 0, mirrorX: false, mirrorY: false, straighten: 0 },
      { quarterTurns: 1, mirrorX: false, mirrorY: false, straighten: -4.2 },
      { quarterTurns: 2, mirrorX: true, mirrorY: false, straighten: 12.5 },
      { quarterTurns: 3, mirrorX: false, mirrorY: true, straighten: 7.3 },
      { quarterTurns: 1, mirrorX: true, mirrorY: true, straighten: -18.0 },
    ];
    for (const g of geometries) {
      const m = computeFullGeometryTransform(srcW, srcH, g);
      const det = m.a * m.d - m.b * m.c;
      expect(Math.abs(Math.abs(det) - 1)).toBeLessThan(1e-9);

      const activeCrop: CropRect = insetRect(m.w, m.h, 0.08);
      // Forward (heal overlay toPx) -> Inverse (clientToNegNorm pipette) roundtrip
      for (const [nx, ny] of [[0.2, 0.3], [0.5, 0.5], [0.78, 0.64]] as const) {
        const sx = nx * srcW - srcW / 2;
        const sy = ny * srcH - srcH / 2;
        const canvasPx = m.a * sx + m.c * sy + m.e - activeCrop.x;
        const canvasPy = m.b * sx + m.d * sy + m.f - activeCrop.y;

        // Normalized overlay percentage on canvas
        const pctX = canvasPx / activeCrop.w;
        const pctY = canvasPy / activeCrop.h;

        // Inverse map from normalized click on canvas back to original negative normalized coords
        const clickX = pctX * activeCrop.w + activeCrop.x - m.e;
        const clickY = pctY * activeCrop.h + activeCrop.y - m.f;
        const invX = (m.d * clickX - m.c * clickY) / det;
        const invY = (-m.b * clickX + m.a * clickY) / det;
        const recNx = (invX + srcW / 2) / srcW;
        const recNy = (invY + srcH / 2) / srcH;

        expect(recNx).toBeCloseTo(nx, 6);
        expect(recNy).toBeCloseTo(ny, 6);
      }
    }
  });

  it('renders live fast previews during rapid slider input and settles at full 2400px after 140ms or immediately on change/pointerup', () => {
    const clock = makeFakeClock();
    const calls: boolean[] = [];
    const sched = createFastSettleScheduler({
      onRender: (fast) => calls.push(fast),
      normalDebounceMs: 35,
      fastThrottleMs: 25,
      settleMs: FAST_SETTLE_MS,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    // Simulate continuous 10ms slider input events for 60ms
    for (let t = 0; t < 6; t++) {
      sched.schedule(true);
      clock.advance(10);
    }
    // Live fast previews rendered DURING drag without waiting for drag to stop
    expect(calls.length).toBeGreaterThanOrEqual(2);
    expect(calls.every((f) => f === true)).toBe(true);
    expect(sched.isFastPending()).toBe(true);

    // Pause drag without releasing pointer: 140ms after last input -> automatic full-res settle (false)
    const countBeforeSettle = calls.length;
    clock.advance(FAST_SETTLE_MS + 10);
    expect(calls.length).toBe(countBeforeSettle + 1);
    expect(calls[calls.length - 1]).toBe(false);
    expect(sched.isFastPending()).toBe(false);
    expect(clock.pendingCount()).toBe(0);

    // Drag again, then release pointer (pointerup + change firing back-to-back)
    calls.length = 0;
    sched.schedule(true);
    clock.advance(30); // one fast render
    expect(calls).toEqual([true]);
    expect(sched.settleNow()).toBe(true); // pointerup -> immediate full settle
    expect(sched.settleNow()).toBe(false); // change right after -> no duplicate full render!
    expect(calls).toEqual([true, false]);
    expect(clock.pendingCount()).toBe(0);

    // Numeric input box (synchronous input + change): skips fast render, runs single full render
    calls.length = 0;
    sched.schedule(true);
    expect(sched.settleNow()).toBe(true);
    clock.advance(300);
    expect(calls).toEqual([false]);
  });
});

describe('REL-04 & UX-02: Negative Lab sidecar flush, data-loss guards & non-RAW library routing', () => {
  it('distinguishes RAW extensions from raster library items (TIFF/JPEG/PNG/WebP) while allowing both via { fileId, fileName }', () => {
    expect(isRawNegativeFileName('DSC01234.ARW')).toBe(true);
    expect(isRawNegativeFileName('frame_01.NEF')).toBe(true);
    expect(isRawNegativeFileName('roll04.dng')).toBe(true);
    expect(isRawNegativeFileName('plustek-scan-01.tif')).toBe(false);
    expect(isRawNegativeFileName('epson-v600.TIFF')).toBe(false);
    expect(isRawNegativeFileName('noritsu-scan.jpg')).toBe(false);
    expect(isRawNegativeFileName('frontier.png')).toBe(false);
    expect(isRawNegativeFileName('archive.webp')).toBe(false);
  });

  it('flushOpenNegativeSidecar is a safe no-op when no Negative Lab dialog is open', async () => {
    await expect(flushOpenNegativeSidecar()).resolves.toBeUndefined();
  });

  it('flushes active RAW sidecarTimer synchronously on window hide/unload and closes with zero extra clicks when healthy', async () => {
    const clock = makeFakeClock();
    const savedCalls: Array<{ fileId: number; json: string }> = [];
    const confirmFailure = vi.fn(async () => false);
    const confirmNonRaw = vi.fn(async () => false);
    let exposure = 0;

    const guard = createNegativeSaveGuard({
      getRaw: () => ({ fileId: 77, fileName: 'DSC0077.ARW' }),
      hasSource: () => true,
      isDialogOpen: () => true,
      isApplyingStored: () => false,
      isSidecarEnabled: () => true,
      getSidecarLoadError: () => null,
      serializePayload: () => JSON.stringify({ version: 2, exposure }),
      saveSidecarIpc: async (fileId, json) => {
        savedCalls.push({ fileId, json });
      },
      onSidecarStatus: () => {},
      confirmSidecarFailure: confirmFailure,
      confirmNonRawDiscard: confirmNonRaw,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    // Untouched RAW closes with 0 disk writes and 0 confirm prompts
    expect(await guard.flushBeforeNavigate(false)).toBe(true);
    expect(savedCalls).toHaveLength(0);
    expect(confirmFailure).not.toHaveBeenCalled();

    // Edit slider -> debounced 900ms timer is pending -> window blur/pagehide calls flushActive()
    exposure = 0.6;
    guard.markEdited();
    expect(guard.isSidecarDirty()).toBe(true);
    expect(savedCalls).toHaveLength(0);

    // Synchronous IPC dispatch inside flushActive() before awaiting microtasks!
    const flushPromise = guard.flushActive();
    expect(savedCalls).toHaveLength(1);
    expect(savedCalls[0]).toEqual({ fileId: 77, json: JSON.stringify({ version: 2, exposure: 0.6 }) });
    await flushPromise;
    expect(guard.isSidecarDirty()).toBe(false);
    expect(clock.pendingCount()).toBe(0);

    // Another edit followed immediately by Close / Escape -> flushes cleanly with 0 confirm prompts
    exposure = -0.3;
    guard.markEdited();
    expect(await guard.flushBeforeNavigate(false)).toBe(true);
    expect(savedCalls).toHaveLength(2);
    expect(savedCalls[1]).toEqual({ fileId: 77, json: JSON.stringify({ version: 2, exposure: -0.3 }) });
    expect(confirmFailure).not.toHaveBeenCalled();
    expect(confirmNonRaw).not.toHaveBeenCalled();
  });

  it('surfaces darkConfirm warning when RAW sidecar write fails before allowing close or roll navigation', async () => {
    const clock = makeFakeClock();
    let shouldFail = true;
    let userDecision = false;
    const confirmFailure = vi.fn(async (_err: unknown) => userDecision);

    const guard = createNegativeSaveGuard({
      getRaw: () => ({ fileId: 88, fileName: 'DSC0088.ARW' }),
      hasSource: () => true,
      isDialogOpen: () => true,
      isApplyingStored: () => false,
      isSidecarEnabled: () => true,
      getSidecarLoadError: () => null,
      serializePayload: () => '{"version":2}',
      saveSidecarIpc: async () => {
        if (shouldFail) throw new Error('Read-only file system');
      },
      onSidecarStatus: () => {},
      confirmSidecarFailure: confirmFailure,
      confirmNonRawDiscard: async () => false,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    guard.markEdited();

    // User cancels discard -> close/navigate is blocked so work is preserved
    userDecision = false;
    expect(await guard.flushBeforeNavigate(false)).toBe(false);
    expect(confirmFailure).toHaveBeenCalledTimes(1);
    expect(String(confirmFailure.mock.calls[0]?.[0])).toContain('Read-only file system');

    // Disk recovers -> next close succeeds with 0 prompts!
    shouldFail = false;
    expect(await guard.flushBeforeNavigate(false)).toBe(true);
    expect(confirmFailure).toHaveBeenCalledTimes(1);

    // Disk fails again, user explicitly confirms discard -> close proceeds
    shouldFail = true;
    guard.markEdited();
    userDecision = true;
    expect(await guard.flushBeforeNavigate(true)).toBe(true);
    expect(confirmFailure).toHaveBeenCalledTimes(2);
  });

  it('tracks nonRawDirty on non-RAW external scans (!raw), clears after exportPng/saveCopy, and confirms before discarding unsaved edits', async () => {
    const clock = makeFakeClock();
    let userDiscard = false;
    const confirmNonRaw = vi.fn(async () => userDiscard);

    const guard = createNegativeSaveGuard({
      getRaw: () => undefined,
      hasSource: () => true,
      isDialogOpen: () => true,
      isApplyingStored: () => false,
      isSidecarEnabled: () => false,
      getSidecarLoadError: () => null,
      serializePayload: () => '{}',
      saveSidecarIpc: async () => {},
      onSidecarStatus: () => {},
      confirmSidecarFailure: async () => false,
      confirmNonRawDiscard: confirmNonRaw,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    // Clean initial load: 0 extra clicks on close
    guard.resetClean();
    expect(guard.isNonRawDirty()).toBe(false);
    expect(await guard.flushBeforeNavigate(false)).toBe(true);
    expect(confirmNonRaw).not.toHaveBeenCalled();

    // User adjusts negative control/crop/base -> nonRawDirty = true
    guard.markEdited();
    expect(guard.isNonRawDirty()).toBe(true);

    // Attempt close -> user cancels discard -> stays open
    userDiscard = false;
    expect(await guard.flushBeforeNavigate(false)).toBe(false);
    expect(confirmNonRaw).toHaveBeenCalledTimes(1);
    expect(guard.isNonRawDirty()).toBe(true);

    // User clicks exportPng or saveCopy -> clears nonRawDirty -> closes with 0 extra clicks!
    guard.markSavedOrExported();
    expect(guard.isNonRawDirty()).toBe(false);
    expect(await guard.flushBeforeNavigate(false)).toBe(true);
    expect(confirmNonRaw).toHaveBeenCalledTimes(1);

    // User edits again and explicitly confirms discard -> closes cleanly
    guard.markEdited();
    userDiscard = true;
    expect(await guard.flushBeforeNavigate(false)).toBe(true);
    expect(confirmNonRaw).toHaveBeenCalledTimes(2);
    expect(guard.isNonRawDirty()).toBe(false);
  });

  it('serializes overlapping sidecar writes and keeps sidecarDirty true until the latest generation finishes', async () => {
    const clock = makeFakeClock();
    const resolvers: Array<() => void> = [];
    const payloads: string[] = [];
    let rev = 0;

    const guard = createNegativeSaveGuard({
      getRaw: () => ({ fileId: 99, fileName: 'scan01.tif' }),
      hasSource: () => true,
      isDialogOpen: () => true,
      isApplyingStored: () => false,
      isSidecarEnabled: () => true,
      getSidecarLoadError: () => null,
      serializePayload: () => `rev-${rev}`,
      saveSidecarIpc: (_fileId, json) =>
        new Promise<void>((resolve) => {
          payloads.push(json);
          resolvers.push(resolve);
        }),
      onSidecarStatus: () => {},
      confirmSidecarFailure: async () => false,
      confirmNonRawDiscard: async () => false,
      setTimer: clock.setTimer,
      clearTimer: clock.clearTimer,
    });

    rev = 1;
    guard.markEdited();
    const p1 = guard.writeSidecar();
    expect(payloads).toEqual(['rev-1']);

    // Edit again while write #1 is still in flight
    rev = 2;
    guard.markEdited();
    const p2 = guard.flushBeforeNavigate(false);
    // Write #2 is serialized behind write #1
    expect(payloads).toEqual(['rev-1']);

    // Resolve write #1: sidecarDirty must stay true until write #2 completes
    resolvers[0]!();
    await p1;
    await Promise.resolve();
    expect(guard.isSidecarDirty()).toBe(true);
    expect(payloads).toEqual(['rev-1', 'rev-2']);

    // Resolve write #2: now clean and navigation resolves true
    resolvers[1]!();
    expect(await p2).toBe(true);
    expect(guard.isSidecarDirty()).toBe(false);
  });
});
