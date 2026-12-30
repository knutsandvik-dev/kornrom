import { afterEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.fn();
vi.mock('@tauri-apps/api/core', () => ({ invoke: (...args: unknown[]) => invokeMock(...args) }));
vi.mock('./negativeRoll.css', () => ({}));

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

import { sanitizeNegativeSettings } from './negativeBatch';
import {
  buildPipelineInputFromSettings,
  computeSettingsSignature,
  invalidateRollFrameSettingsCache,
  loadRollFrameSettings,
  primeRollFrameSettingsCache,
  getNegativeLibraryCopyFormat,
  saveRenderedBlobToLibrary,
  setNegativeLibraryCopyFormat,
} from './negativeRollPreview';
import { computeNegativeReadiness, srgbImageDataToLinearRgb } from './negativePipelineCore';
import { installNegativeRoll, setNegativeRoll } from './negativeRoll';

class FakeEl {
  tagName: string;
  children: FakeEl[] = [];
  parent: FakeEl | null = null;
  attrs = new Map<string, string>();
  listeners = new Map<string, Array<(ev: unknown) => void>>();
  _text = '';
  _className = '';
  disabled = false;
  hidden = false;
  src = '';
  alt = '';
  loading = '';
  title = '';
  type = '';
  value = '';
  open = true;
  dataset: Record<string, string> = {};
  scrollIntoView = vi.fn();

  constructor(tag: string) {
    this.tagName = tag.toLowerCase();
  }

  get isConnected(): boolean {
    return true;
  }

  get childElementCount(): number {
    return this.children.length;
  }

  get className(): string {
    return this._className;
  }

  set className(v: string) {
    this._className = v;
  }

  get classList() {
    const self = this;
    const set = (): Set<string> => new Set(self._className.split(/\s+/).filter(Boolean));
    const save = (s: Set<string>): void => {
      self._className = [...s].join(' ');
    };
    return {
      add: (...cls: string[]) => { const s = set(); cls.forEach((c) => s.add(c)); save(s); },
      remove: (...cls: string[]) => { const s = set(); cls.forEach((c) => s.delete(c)); save(s); },
      toggle: (c: string, force?: boolean) => {
        const s = set();
        const on = force === undefined ? !s.has(c) : force;
        if (on) s.add(c);
        else s.delete(c);
        save(s);
        return on;
      },
      contains: (c: string) => set().has(c),
    };
  }

  get textContent(): string {
    return this._text || this.children.map((c) => c.textContent).join('');
  }

  set textContent(v: string) {
    this._text = String(v);
  }

  append(...nodes: FakeEl[]): void {
    for (const n of nodes) {
      n.parent = this;
      this.children.push(n);
    }
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, String(v));
  }

  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(type, arr.filter((f) => f !== fn));
  }

  dispatchEvent(ev: { type: string; detail?: unknown }): boolean {
    const arr = [...(this.listeners.get(ev.type) ?? [])];
    for (const fn of arr) fn(ev);
    return true;
  }

  click(): void {
    this.dispatchEvent({ type: 'click' });
  }

  close(): void {
    this.open = false;
    this.dispatchEvent({ type: 'close' });
  }

  findAll(pred: (el: FakeEl) => boolean): FakeEl[] {
    const out: FakeEl[] = [];
    const walk = (node: FakeEl): void => {
      if (pred(node)) out.push(node);
      for (const ch of node.children) walk(ch);
    };
    walk(this);
    return out;
  }
}

function setupFakeDom() {
  const store = new Map<string, string>();
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  (globalThis as unknown as Record<string, unknown>).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v); },
    removeItem: (k: string) => { store.delete(k); },
  };
  (globalThis as unknown as Record<string, unknown>).document = {
    createElement: (tag: string) => new FakeEl(tag),
    querySelector: () => null,
  };
  (globalThis as unknown as Record<string, unknown>).window = {
    addEventListener: (t: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(t) ?? [];
      arr.push(fn);
      winListeners.set(t, arr);
    },
    removeEventListener: (t: string, fn: (ev: unknown) => void) => {
      const arr = winListeners.get(t);
      if (arr) winListeners.set(t, arr.filter((f) => f !== fn));
    },
    dispatchEvent: () => true,
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
  };
  (globalThis as unknown as Record<string, unknown>).requestAnimationFrame = (cb: () => void) => {
    cb();
    return 1;
  };
  (globalThis as unknown as Record<string, unknown>).CustomEvent = class {
    type: string;
    detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  return { store };
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise((r) => setTimeout(r, 0));
};

afterEach(() => {
  invokeMock.mockReset();
  invalidateRollFrameSettingsCache(undefined, true);
  setNegativeRoll([]);
});

describe('negativeRollPreview helpers', () => {
  it('converts sRGB ImageData cleanly into linear RGB', () => {
    const img = new ImageData(new Uint8ClampedArray([0, 128, 255, 255]), 1, 1);
    const lin = srgbImageDataToLinearRgb(img);
    expect(lin.width).toBe(1);
    expect(lin.height).toBe(1);
    expect(lin.data[0]).toBeCloseTo(0, 5);
    expect(lin.data[1]).toBeGreaterThan(0.2);
    expect(lin.data[1]).toBeLessThan(0.24);
    expect(lin.data[2]).toBeCloseTo(1, 4);
  });

  it('tracks converted settings signatures & sidecar cache lifecycle', async () => {
    setupFakeDom();
    const s1 = sanitizeNegativeSettings({ filmBase: [160, 100, 75], exposure: 0.3, colorMode: 'rawlinear' });
    const s2 = sanitizeNegativeSettings({ filmBase: [160, 100, 75], exposure: 0.6, colorMode: 'rawlinear' });
    expect(computeSettingsSignature(s1)).not.toBe(computeSettingsSignature(s2));

    invokeMock.mockResolvedValueOnce(JSON.stringify({ version: 2, settings: s1 }));
    const loaded = await loadRollFrameSettings(701);
    expect(loaded?.exposure).toBeCloseTo(0.3, 4);
    expect(invokeMock).toHaveBeenCalledTimes(1);

    // Second call hits cache cleanly without IPC.
    const cached = await loadRollFrameSettings(701);
    expect(cached?.exposure).toBeCloseTo(0.3, 4);
    expect(invokeMock).toHaveBeenCalledTimes(1);

    // Prime & invalidate work as expected.
    primeRollFrameSettingsCache(701, s2);
    expect((await loadRollFrameSettings(701))?.exposure).toBeCloseTo(0.6, 4);
    invalidateRollFrameSettingsCache([701]);
    invokeMock.mockResolvedValueOnce(null);
    expect(await loadRollFrameSettings(701)).toBeNull();
  });

  it('builds valid pipeline input from sanitized roll settings', () => {
    setupFakeDom();
    const src = new ImageData(new Uint8ClampedArray(16), 2, 2);
    const s = sanitizeNegativeSettings({
      filmBase: [170, 105, 80],
      exposure: 0.5,
      gamma: 1.1,
      colorMode: 'rawlinear',
      conversionMode: 'physics',
    });
    const fakeSurface = {} as Parameters<typeof buildPipelineInputFromSettings>[2];
    const pipe = buildPipelineInputFromSettings(src, null, fakeSurface, s);
    expect(pipe.colorMode).toBe('rawlinear');
    expect(pipe.conversionMode).toBe('physics');
    expect(pipe.exposure).toBeCloseTo(0.5, 4);
    expect(pipe.gamma).toBeCloseTo(1.1, 4);
    expect(pipe.filmBaseLinear?.[0]).toBeGreaterThan(pipe.filmBaseLinear?.[2] ?? 0);
  });

  it('computes 100% readiness for Physics v2, Profile, and Clear-base frames without artificial slider nudges', () => {
    const baseState = {
      hasImage: true,
      colorMode: 'rawlinear' as const,
      conversionMode: 'physics' as const,
      filmProfileId: undefined,
      filmBase: [164, 100, 81] as [number, number, number],
      baseSource: 'sampled' as const,
      baseClass: 'orange-mask',
      hasActiveCrop: false,
      cropMode: 'visual' as const,
      visualRect: { w: 0.9, h: 0.88 },
      insetPct: 4,
      exposure: 0,
      gamma: 1,
      autoBalance: 0,
      rgbMidtones: [0, 0, 0] as [number, number, number],
      rawToneCheck: false,
      rawChannelBalance: 0,
      shadesOfGrayStrength: 0,
      zoneStrength: 0,
      hasNeutralPair: false,
      hasColorChecker: false,
      hasLockedAnchors: false,
    };
    const phys = computeNegativeReadiness(baseState);
    expect(phys.hasTone).toBe(true);
    expect(phys.pct).toBe(100);

    const clearBase = computeNegativeReadiness({
      ...baseState,
      filmBase: [255, 255, 255],
      baseSource: 'none',
      baseClass: 'clear',
    });
    expect(clearBase.hasBase).toBe(true);
    expect(clearBase.pct).toBe(100);

    const uncropped = computeNegativeReadiness({
      ...baseState,
      hasActiveCrop: false,
      cropMode: 'none',
      visualRect: null,
      insetPct: 0,
    });
    expect(uncropped.hasCrop).toBe(false);
    expect(uncropped.pct).toBe(75);
  });
});

describe('installNegativeRoll UX upgrades', () => {
  it('shows conversion progress, quick roll actions, and persists Positive/Negative view switch', async () => {
    const { store } = setupFakeDom();
    const frame1 = { id: 101, fileName: 'IMG_001.CR2', thumb: 'data:image/jpeg;base64,a' };
    const frame2 = { id: 102, fileName: 'IMG_002.CR2', thumb: 'data:image/jpeg;base64,b' };
    const frame3 = { id: 103, fileName: 'IMG_003.CR2', thumb: 'data:image/jpeg;base64,c' };
    setNegativeRoll([frame1, frame2, frame3]);

    // Frame 101 is active, Frame 102 has a saved sidecar, Frame 103 is unconverted.
    const saved102 = sanitizeNegativeSettings({ exposure: 0.2, colorMode: 'rawlinear' });
    invokeMock.mockImplementation(async (cmd: string, args: { fileId?: number }) => {
      if (cmd === 'load_negative_sidecar' && args?.fileId === 102) {
        return JSON.stringify({ version: 2, settings: saved102 });
      }
      return null;
    });

    const onApplyRoll = vi.fn(async () => true);
    const onSaveRollToLibrary = vi.fn(async () => {});
    const dialog = new FakeEl('dialog');
    const activeSettings = sanitizeNegativeSettings({ exposure: 0, colorMode: 'rawlinear' });

    installNegativeRoll(
      dialog as unknown as HTMLDialogElement,
      101,
      async () => true,
      {
        onApplyRoll,
        onSaveRollToLibrary,
        getActiveSettings: () => activeSettings,
      },
    );
    await flushMicrotasks();

    const progress = dialog.findAll((e) => e.classList.contains('kr-neg-roll-progress'))[0];
    expect(progress).toBeTruthy();
    expect(progress.textContent).toContain('2 / 3');
    expect(progress.classList.contains('is-partial')).toBe(true);

    // Header roll action buttons trigger callbacks.
    const actionBtns = dialog.findAll((e) => e.classList.contains('kr-neg-roll-action'));
    expect(actionBtns).toHaveLength(2);
    expect(actionBtns[0].textContent).toContain('2');
    actionBtns[0].click();
    actionBtns[1].click();
    expect(onApplyRoll).toHaveBeenCalledTimes(1);
    expect(onSaveRollToLibrary).toHaveBeenCalledTimes(1);

    // Switch strip to Positiv mode -> persists pref and marks frame 103 as unconverted.
    const viewBtns = dialog.findAll((e) => e.parent?.classList.contains('kr-neg-roll-viewswitch') ?? false);
    expect(viewBtns).toHaveLength(2);
    const posBtn = viewBtns[1];
    posBtn.click();
    await flushMicrotasks();
    expect(store.get('kornrom.neg.rollStripPositives.v1')).toBe('1');
    expect(posBtn.classList.contains('is-active')).toBe(true);

    const rollItems = dialog.findAll((e) => e.classList.contains('kr-neg-roll-item'));
    expect(rollItems).toHaveLength(3);
    expect(rollItems[0].classList.contains('is-converted')).toBe(true);
    expect(rollItems[1].classList.contains('is-converted')).toBe(true);
    expect(rollItems[2].classList.contains('is-unconverted')).toBe(true);

    // Dispatch refresh after frame 103 is converted -> count becomes 3 / 3 and badge marks complete.
    primeRollFrameSettingsCache(103, saved102);
    dialog.dispatchEvent({ type: 'kornrom:negative-roll-refresh', detail: { reload: false } });
    await flushMicrotasks();
    expect(progress.textContent).toContain('3 / 3');
    expect(progress.classList.contains('is-complete')).toBe(true);
    expect(rollItems[2].classList.contains('is-converted')).toBe(true);
    expect(rollItems[2].classList.contains('is-unconverted')).toBe(false);

    dialog.close();
  });

  it('persists library copy format and forwards x-format to save_negative_copy', async () => {
    const { store } = setupFakeDom();
    expect(getNegativeLibraryCopyFormat()).toBe('png');
    setNegativeLibraryCopyFormat('jpeg');
    expect(store.get('kornrom.neg.libraryCopyFormat.v1')).toBe('jpeg');
    expect(getNegativeLibraryCopyFormat()).toBe('jpeg');

    invokeMock.mockImplementation(async (cmd: string) => {
      if (cmd === 'save_negative_copy') return '/photos/IMG_001-positiv.jpg';
      if (cmd === 'register_negative_copy') return { id: 99, file_name: 'IMG_001-positiv.jpg' };
      return null;
    });
    const fakeBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    const saved = await saveRenderedBlobToLibrary(42, fakeBlob, 'tiff16');
    expect(saved.path).toBe('/photos/IMG_001-positiv.jpg');
    expect(saved.registered).toBe(true);
    expect(invokeMock).toHaveBeenCalledWith(
      'save_negative_copy',
      expect.any(Uint8Array),
      { headers: { 'x-file-id': '42', 'x-format': 'tiff16' } },
    );
    setNegativeLibraryCopyFormat('png');
  });
});
