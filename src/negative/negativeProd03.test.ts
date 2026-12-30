import { afterEach, describe, expect, it, vi } from 'vitest';

/* eslint-disable @typescript-eslint/no-explicit-any */
const domShim = vi.hoisted(() => {
  type Listener = (ev: any) => void;

  class FakeText {
    parentElement: any = null;
    constructor(public data: string) {}
    get textContent(): string { return this.data; }
    set textContent(v: string) { this.data = String(v); }
  }

  interface Compound { tag: string | null; id: string | null; classes: string[]; attrs: Array<{ name: string; value: string | null }> }
  const parseCompound = (s: string): Compound => {
    const c: Compound = { tag: null, id: null, classes: [], attrs: [] };
    const re = /(^[a-zA-Z][a-zA-Z0-9-]*)|#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(s))) {
      if (m[1]) c.tag = m[1].toLowerCase();
      else if (m[2]) c.id = m[2];
      else if (m[3]) c.classes.push(m[3]);
      else if (m[4]) c.attrs.push({ name: m[4], value: m[5] ?? m[6] ?? m[7] ?? null });
    }
    return c;
  };

  const toCamel = (s: string): string => s.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());

  const matchCompound = (el: any, c: Compound): boolean => {
    if (!(el instanceof FakeElement)) return false;
    if (c.tag && el.tagName.toLowerCase() !== c.tag) return false;
    if (c.id && el.id !== c.id) return false;
    for (const cls of c.classes) if (!el.classList.contains(cls)) return false;
    for (const a of c.attrs) {
      if (a.name.startsWith('data-')) {
        const key = toCamel(a.name.slice(5));
        const val = el.dataset[key];
        if (val === undefined) return false;
        if (a.value !== null && val !== a.value) return false;
      } else {
        if (!el.hasAttribute(a.name)) return false;
        if (a.value !== null && el.getAttribute(a.name) !== a.value) return false;
      }
    }
    return true;
  };

  class FakeElement {
    [key: string]: any;
    tagName: string;
    childNodes: any[] = [];
    parentElement: any = null;
    attrs = new Map<string, string>();
    dataset: Record<string, string> = {};
    listeners = new Map<string, Listener[]>();
    style: any = { cssText: '', setProperty() {}, removeProperty() {}, getPropertyValue() { return ''; } };
    hidden = false;
    disabled = false;
    value = '';
    placeholder = '';
    title = '';
    min = '';
    max = '';
    step = '';
    checked = false;
    tabIndex = -1;
    label = '';
    width = 120;
    height = 80;
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get id(): string { return this.attrs.get('id') ?? ''; }
    set id(v: string) { this.attrs.set('id', String(v)); }
    get className(): string { return this.attrs.get('class') ?? ''; }
    set className(v: string) { this.attrs.set('class', String(v)); }
    get type(): string { return this.attrs.get('type') ?? ''; }
    set type(v: string) { this.attrs.set('type', String(v)); }
    get open(): boolean { return this.attrs.has('open'); }
    set open(v: boolean) { if (v) this.attrs.set('open', ''); else this.attrs.delete('open'); }
    get classList() {
      const self = this;
      const list = (): string[] => self.className.split(/\s+/).filter(Boolean);
      return {
        add: (...c: string[]) => { const s = new Set(list()); c.forEach((x) => s.add(x)); self.className = [...s].join(' '); },
        remove: (...c: string[]) => { const s = new Set(list()); c.forEach((x) => s.delete(x)); self.className = [...s].join(' '); },
        contains: (c: string) => list().includes(c),
        toggle: (c: string, force?: boolean) => {
          const has = list().includes(c);
          const want = force === undefined ? !has : force;
          if (want && !has) self.classList.add(c);
          if (!want && has) self.classList.remove(c);
          return want;
        },
      };
    }
    setAttribute(n: string, v: string) {
      this.attrs.set(n, String(v));
      if (n.startsWith('data-')) this.dataset[toCamel(n.slice(5))] = String(v);
    }
    getAttribute(n: string) { return this.attrs.has(n) ? this.attrs.get(n)! : null; }
    hasAttribute(n: string) { return this.attrs.has(n); }
    removeAttribute(n: string) { this.attrs.delete(n); }
    get children(): any[] { return this.childNodes.filter((n) => n instanceof FakeElement); }
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] ?? null; }
    get firstChild() { return this.childNodes[0] ?? null; }
    get parentNode() { return this.parentElement; }
    get options() { return this.querySelectorAll('option'); }
    get previousElementSibling() {
      const p = this.parentElement; if (!p) return null;
      const sib = p.children; const i = sib.indexOf(this); return i > 0 ? sib[i - 1] : null;
    }
    get nextElementSibling() {
      const p = this.parentElement; if (!p) return null;
      const sib = p.children; const i = sib.indexOf(this); return i >= 0 && i < sib.length - 1 ? sib[i + 1] : null;
    }
    get textContent(): string { return this.childNodes.map((n) => n.textContent).join(''); }
    set textContent(v: string) {
      for (const n of this.childNodes) n.parentElement = null;
      this.childNodes = v === '' || v == null ? [] : [new FakeText(String(v))];
      for (const n of this.childNodes) n.parentElement = this;
    }
    get isConnected(): boolean {
      let cur: any = this;
      while (cur) { if (cur === doc.body || cur === doc.documentElement) return true; cur = cur.parentElement; }
      return false;
    }
    append(...nodes: any[]) {
      for (const n of nodes) {
        if (n == null) continue;
        const node = typeof n === 'string' ? new FakeText(n) : n;
        if (node.parentElement) node.parentElement.removeChild(node);
        node.parentElement = this;
        this.childNodes.push(node);
      }
      if (this.tagName === 'SELECT' && !this.value) {
        const firstOpt = this.options[0];
        if (firstOpt) this.value = firstOpt.value;
      }
    }
    prepend(...nodes: any[]) {
      for (let i = nodes.length - 1; i >= 0; i--) {
        const n = nodes[i];
        if (n == null) continue;
        const node = typeof n === 'string' ? new FakeText(n) : n;
        if (node.parentElement) node.parentElement.removeChild(node);
        node.parentElement = this;
        this.childNodes.unshift(node);
      }
    }
    removeChild(node: any) {
      const idx = this.childNodes.indexOf(node);
      if (idx >= 0) { this.childNodes.splice(idx, 1); node.parentElement = null; }
      return node;
    }
    replaceChildren(...nodes: any[]) {
      for (const n of this.childNodes) n.parentElement = null;
      this.childNodes = [];
      this.append(...nodes);
    }
    insertBefore(node: any, ref: any) {
      if (node.parentElement) node.parentElement.removeChild(node);
      const idx = ref ? this.childNodes.indexOf(ref) : -1;
      node.parentElement = this;
      if (idx >= 0) this.childNodes.splice(idx, 0, node);
      else this.childNodes.push(node);
      return node;
    }
    insertAdjacentElement(pos: string, el: any) {
      const p = this.parentElement;
      if (!p) return el;
      if (pos === 'afterend') {
        const idx = p.childNodes.indexOf(this);
        if (el.parentElement) el.parentElement.removeChild(el);
        el.parentElement = p;
        p.childNodes.splice(idx + 1, 0, el);
      }
      return el;
    }
    remove() { this.parentElement?.removeChild(this); }
    contains(node: any) {
      let cur = node;
      while (cur) { if (cur === this) return true; cur = cur.parentElement; }
      return false;
    }
    addEventListener(type: string, fn: Listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    }
    removeEventListener(type: string, fn: Listener) {
      const list = this.listeners.get(type);
      if (!list) return;
      const i = list.indexOf(fn);
      if (i >= 0) list.splice(i, 1);
    }
    dispatchEvent(ev: any) {
      if (!ev.target) ev.target = this;
      if (!ev.preventDefault) ev.preventDefault = () => {};
      if (!ev.stopPropagation) ev.stopPropagation = () => {};
      for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    }
    click() {
      if (!this.disabled) this.dispatchEvent({ type: 'click', target: this });
    }
    show() { this.open = true; }
    showModal() { this.open = true; }
    close() {
      const was = this.open;
      this.open = false;
      if (was) this.dispatchEvent({ type: 'close', target: this });
    }
    focus() {}
    scrollIntoView() {}
    getContext() {
      return {
        clearRect() {},
        drawImage() {},
        putImageData() {},
        getImageData: (_x: number, _y: number, w: number, h: number) => ({
          width: Math.max(1, w),
          height: Math.max(1, h),
          data: new Uint8ClampedArray(Math.max(1, w) * Math.max(1, h) * 4),
        }),
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        scale() {},
        setTransform() {},
      };
    }
    getBoundingClientRect() { return { left: 0, top: 0, width: 100, height: 100, right: 100, bottom: 100 }; }
    closest(sel: string) {
      const c = parseCompound(sel);
      let cur: any = this;
      while (cur) { if (matchCompound(cur, c)) return cur; cur = cur.parentElement; }
      return null;
    }
    querySelectorAll(sel: string): any[] {
      const parts = sel.trim().split(/\s+/).map(parseCompound);
      const out: any[] = [];
      const walk = (root: any) => {
        for (const ch of root.children) {
          if (matchCompound(ch, parts[parts.length - 1]!)) {
            if (parts.length === 1) out.push(ch);
            else {
              let idx = parts.length - 2;
              let anc = ch.parentElement;
              while (anc && idx >= 0) {
                if (matchCompound(anc, parts[idx]!)) idx--;
                if (anc === this) break;
                anc = anc.parentElement;
              }
              if (idx < 0) out.push(ch);
            }
          }
          walk(ch);
        }
      };
      walk(this);
      return out;
    }
    querySelector(sel: string) { return this.querySelectorAll(sel)[0] ?? null; }
  }

  const doc: any = {
    body: new FakeElement('body'),
    documentElement: new FakeElement('html'),
    listeners: new Map<string, Listener[]>(),
    createElement(tag: string) { return new FakeElement(tag); },
    createTextNode(text: string) { return new FakeText(text); },
    getElementById(id: string) { return this.body.querySelector(`#${id}`); },
    querySelector(sel: string) { return this.body.querySelector(sel); },
    querySelectorAll(sel: string) { return this.body.querySelectorAll(sel); },
    addEventListener(type: string, fn: Listener) {
      const list = this.listeners.get(type) ?? [];
      list.push(fn);
      this.listeners.set(type, list);
    },
    removeEventListener() {},
  };
  doc.documentElement.append(doc.body);

  const storage = new Map<string, string>();
  const ls = {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => { storage.set(k, String(v)); },
    removeItem: (k: string) => { storage.delete(k); },
    clear: () => { storage.clear(); },
  };

  (globalThis as any).document = doc;
  (globalThis as any).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    requestAnimationFrame: (fn: () => void) => globalThis.setTimeout(fn, 0),
    cancelAnimationFrame: (id: number) => globalThis.clearTimeout(id),
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  (globalThis as any).localStorage = ls;
  (globalThis as any).HTMLElement = FakeElement;
  (globalThis as any).HTMLButtonElement = FakeElement;
  (globalThis as any).HTMLInputElement = FakeElement;
  (globalThis as any).HTMLSelectElement = FakeElement;
  (globalThis as any).HTMLOutputElement = FakeElement;
  (globalThis as any).HTMLDialogElement = FakeElement;
  (globalThis as any).HTMLDetailsElement = FakeElement;
  (globalThis as any).Option = class extends FakeElement {
    constructor(text = '', val = '') { super('option'); this.textContent = text; this.value = val; }
  };
  (globalThis as any).CustomEvent = class {
    type: string; detail: any;
    constructor(type: string, init?: { detail?: any }) { this.type = type; this.detail = init?.detail; }
  };
  (globalThis as any).Event = class {
    type: string; bubbles: boolean;
    constructor(type: string, init?: { bubbles?: boolean }) { this.type = type; this.bubbles = Boolean(init?.bubbles); }
  };
  (globalThis as any).DOMMatrix = class {
    a = 1; b = 0; c = 0; d = 1; e = 0; f = 0;
    constructor(arr?: number[]) { if (arr) [this.a, this.b, this.c, this.d, this.e, this.f] = arr as [number, number, number, number, number, number]; }
    inverse() { return new (globalThis as any).DOMMatrix(); }
  };
  (globalThis as any).DOMPoint = class {
    constructor(public x = 0, public y = 0) {}
    matrixTransform() { return this; }
  };
  (globalThis as any).MutationObserver = class {
    observe() {}
    disconnect() {}
  };
  (globalThis as any).ImageData = class {
    data: Uint8ClampedArray; width: number; height: number;
    constructor(data: Uint8ClampedArray, width: number, height: number) { this.data = data; this.width = width; this.height = height; }
  };

  return { doc, FakeElement, storage };
});

const tauriMocks = vi.hoisted(() => ({
  sidecars: new Map<number, string>(),
  invoke: vi.fn(async (cmd: string, args?: Record<string, unknown>) => {
    if (cmd === 'load_negative_sidecar') {
      return tauriMocks.sidecars.get(Number(args?.fileId)) ?? null;
    }
    if (cmd === 'save_negative_sidecar') {
      tauriMocks.sidecars.set(Number(args?.fileId), String(args?.json ?? ''));
      return undefined;
    }
    if (cmd === 'get_file_film_meta') {
      return { keywords: [], rollName: null, rollStock: null, rollDevMethod: null };
    }
    return null;
  }),
}));

vi.mock('./negativeConverter.css', () => ({}));
vi.mock('./negativeLabLayout.css', () => ({}));
vi.mock('./negativeV2.css', () => ({}));
vi.mock('./negativeCrop.css', () => ({}));
vi.mock('./negativeCrop31.css', () => ({}));
vi.mock('./negativeRoll.css', () => ({}));
vi.mock('./negativeHistoryPanel.css', () => ({}));
vi.mock('./negativeSaveQueue.css', () => ({}));
vi.mock('../develop/spotHealUi.css', () => ({}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: tauriMocks.invoke }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ ask: vi.fn(async () => true) }));

// Provide a minimal valid KRP1 half-float preview response (4x3 pixels, 16-byte header) for openNegativeConverter tests.
function makeKrp1Buffer(w = 4, h = 3): ArrayBuffer {
  const bytes = new ArrayBuffer(16 + w * h * 8);
  const dv = new DataView(bytes);
  dv.setUint8(0, 'K'.charCodeAt(0));
  dv.setUint8(1, 'R'.charCodeAt(0));
  dv.setUint8(2, 'P'.charCodeAt(0));
  dv.setUint8(3, '1'.charCodeAt(0));
  dv.setUint32(4, w, true);
  dv.setUint32(8, h, true);
  dv.setUint32(12, 1, true); // FLAG_RAW
  const u16 = new Uint16Array(bytes, 16);
  for (let i = 0; i < w * h; i++) {
    // 0x3800 = 0.5, 0x3400 = 0.25, 0x3000 = 0.125 (orange-tinted negative values)
    u16[i * 4] = 0x3800;
    u16[i * 4 + 1] = 0x3400;
    u16[i * 4 + 2] = 0x3000;
    u16[i * 4 + 3] = 0x3c00;
  }
  return bytes;
}

vi.mock('../api', async () => {
  const real = await vi.importActual<typeof import('../api')>('../api');
  return {
    ...real,
    getAppConfig: vi.fn(async () => ({ defaultNegativeMode: 'color' })),
    api: {
      ...real.api,
      loadQuickPreview: vi.fn(async () => new ArrayBuffer(0)),
      loadPreview: vi.fn(async () => makeKrp1Buffer(4, 3)),
    },
  };
});

import { setLocale } from '../i18n';
import { getFilmProfileById } from './filmProfileEngine';
import { convertNegativePhysics } from './negativePhysics';
import {
  countActiveAdvancedOverrides,
  isLegacyColorMotor,
  isLegacyConversionMode,
  resolveFilmTypeTab,
  shouldShowStockProfileControls,
  upgradeSettingsToPhysicsV2,
} from './negativeSettings';
import { installNegativeLabLayout } from './negativeLabLayout';
import {
  closeNegativeConverter,
  openNegativeConverter,
  countActiveAdvancedOverrides as convCountOverrides,
  isLegacyConversionMode as convIsLegacy,
} from './negativeConverter';

afterEach(() => {
  closeNegativeConverter();
  domShim.doc.body.replaceChildren();
  domShim.storage.clear();
  tauriMocks.sidecars.clear();
  vi.clearAllMocks();
  setLocale('nb');
});

describe('PROD-03 pure helpers (negativeSettings & negativeConverter exports)', () => {
  it('maps 3 top film types and stock-profile visibility cleanly', () => {
    expect(resolveFilmTypeTab('rawlinear')).toBe('color');
    expect(resolveFilmTypeTab('classic')).toBe('color');
    expect(resolveFilmTypeTab('bw')).toBe('bw');
    expect(resolveFilmTypeTab('slide')).toBe('slide');

    expect(shouldShowStockProfileControls('rawlinear')).toBe(true);
    expect(shouldShowStockProfileControls('natural')).toBe(true);
    expect(shouldShowStockProfileControls('bw')).toBe(false);
    expect(shouldShowStockProfileControls('slide')).toBe(false);
  });

  it('detects legacy conversion motors accurately without flagging Physics v2, Calibrated, B&W, or Slide', () => {
    expect(isLegacyColorMotor('classic')).toBe(true);
    expect(isLegacyColorMotor('natural')).toBe(true);
    expect(isLegacyColorMotor('density')).toBe(true);
    expect(isLegacyColorMotor('rawlinear')).toBe(false);
    expect(isLegacyColorMotor('bw')).toBe(false);
    expect(isLegacyColorMotor('slide')).toBe(false);

    expect(isLegacyConversionMode({ colorMode: 'rawlinear', conversionMode: 'physics' })).toBe(false);
    expect(isLegacyConversionMode({ colorMode: 'rawlinear', conversionMode: 'calibrated' })).toBe(false);
    expect(isLegacyConversionMode({ colorMode: 'bw', conversionMode: 'auto' })).toBe(false);
    expect(isLegacyConversionMode({ colorMode: 'slide', conversionMode: 'auto' })).toBe(false);

    expect(isLegacyConversionMode({ colorMode: 'natural', conversionMode: 'auto' })).toBe(true);
    expect(isLegacyConversionMode({ colorMode: 'density', conversionMode: 'auto' })).toBe(true);
    expect(isLegacyConversionMode({ colorMode: 'classic', conversionMode: 'auto' })).toBe(true);
    expect(isLegacyConversionMode({ colorMode: 'rawlinear', conversionMode: 'profile' })).toBe(true);
    expect(isLegacyConversionMode({ colorMode: 'rawlinear', conversionMode: 'custom' })).toBe(true);
    expect(isLegacyConversionMode({ colorMode: 'rawlinear', conversionMode: 'auto' })).toBe(true);

    // Re-exported from negativeConverter.ts
    expect(convIsLegacy({ colorMode: 'rawlinear', conversionMode: 'profile' })).toBe(true);
    expect(convIsLegacy({ colorMode: 'rawlinear', conversionMode: 'physics' })).toBe(false);
  });

  it('counts active Step 5 / calibration overrides accurately and returns 0 on default or B&W/Slide', () => {
    expect(countActiveAdvancedOverrides({
      colorMode: 'rawlinear',
      conversionMode: 'physics',
      shadesOfGrayStrength: 0,
      zoneStrength: 0,
      rgbMidtones: [0, 0, 0],
    })).toBe(0);

    expect(countActiveAdvancedOverrides({
      colorMode: 'bw',
      hasFlatField: true,
      shadesOfGrayStrength: 50,
    })).toBe(0);

    expect(countActiveAdvancedOverrides({
      colorMode: 'slide',
      hasColorChecker: true,
      zoneStrength: 30,
    })).toBe(0);

    expect(convCountOverrides({
      colorMode: 'rawlinear',
      conversionMode: 'physics',
      neutralPair: { darkLinear: [0.05, 0.04, 0.03], lightLinear: [0.4, 0.3, 0.2] },
      hasFlatField: true,
      hasColorChecker: true,
      lockedAnchors: { loC: [0.1, 0.1, 0.1], hiC: [1.2, 1.2, 1.2] },
      shadesOfGrayStrength: 45,
      zoneStrength: 60,
      hasReferenceProfile: true,
      rgbMidtones: [0.05, 0, -0.02],
      hasToneOverride: true,
    })).toBe(9);

    // Legacy mode adds 1 override
    expect(countActiveAdvancedOverrides({
      colorMode: 'natural',
      conversionMode: 'auto',
    })).toBe(1);
  });

  it('upgrades legacy settings cleanly to Physics v2 while preserving stock profile', () => {
    const upgraded = upgradeSettingsToPhysicsV2({
      filmBase: [210, 140, 95],
      exposure: 0.2,
      gamma: 1.05,
      autoBalance: 35,
      rgbMidtones: [0.02, 0, -0.01],
      quarterTurns: 1,
      mirrorX: false,
      mirrorY: false,
      straighten: 1.5,
      crop: null,
      colorMode: 'natural',
      conversionMode: 'profile',
      filmProfileId: 'kodak-portra-400',
      rawChannelBalance: 0,
      rollCheck: true,
    });
    expect(upgraded.colorMode).toBe('rawlinear');
    expect(upgraded.conversionMode).toBe('physics');
    expect(upgraded.filmProfileId).toBe('kodak-portra-400');
    expect(upgraded.rollCheck).toBe(false);
    expect(upgraded.autoBalance).toBe(0);
    expect(upgraded.rawChannelBalance).toBe(75);
    expect(upgraded.exposure).toBe(0.2);
    expect(upgraded.quarterTurns).toBe(1);
  });

  it('applies Stock Profile unmixMatrix + invDLogE inside convertNegativePhysics (16-bit export parity)', () => {
    const portra = getFilmProfileById('kodak-portra-400');
    expect(portra).not.toBeNull();
    expect(portra!.unmixMatrix).toHaveLength(9);

    const lin = new Float32Array(8 * 8 * 3);
    for (let i = 0; i < 8 * 8; i++) {
      const t = i / 63;
      lin[i * 3] = 0.08 + 0.45 * t;
      lin[i * 3 + 1] = 0.04 + 0.22 * t;
      lin[i * 3 + 2] = 0.02 + 0.11 * t;
    }
    const neutralOut = convertNegativePhysics({ width: 8, height: 8, data: lin }, {
      filmBaseLinear: [0.65, 0.30, 0.14],
      baseSource: 'sampled',
      channelBalance: 0.35,
    });
    const stockOut = convertNegativePhysics({ width: 8, height: 8, data: lin }, {
      filmBaseLinear: [0.65, 0.30, 0.14],
      baseSource: 'sampled',
      channelBalance: 0.35,
      profile: portra,
    });
    expect(stockOut.info).toContain('Portra 400');
    expect(stockOut.image.data).not.toEqual(neutralOut.image.data);
  });
});

describe('PROD-03 layout & Negative Lab UI integration', () => {
  it('installNegativeLabLayout mounts filmTypeBar at top of sidebar, advBoxes in Step 5, and updates Step 5 badges', () => {
    const dialog = domShim.doc.createElement('dialog');
    const filmTypeBar = domShim.doc.createElement('div');
    filmTypeBar.id = 'test-film-type';
    const physBox = domShim.doc.createElement('div');
    physBox.id = 'test-phys-box';
    const selfCalBox = domShim.doc.createElement('div');
    selfCalBox.id = 'test-selfcal-box';
    const controls = domShim.doc.createElement('div');
    const rgb = domShim.doc.createElement('div');
    const geometry = domShim.doc.createElement('div');
    const crop = domShim.doc.createElement('div');
    const advColor = domShim.doc.createElement('div');
    const presets = domShim.doc.createElement('div');
    const actions = domShim.doc.createElement('div');
    const image = domShim.doc.createElement('div');
    dialog.append(image, actions);
    domShim.doc.body.append(dialog);

    const handle = installNegativeLabLayout(dialog, {
      filmTypeBar,
      presets,
      controls,
      rgb,
      geometry,
      crop,
      advColor,
      advBoxes: [physBox, selfCalBox],
      actions,
      image,
    });

    const sidebar = dialog.querySelector('.kr-negative-lab-tools');
    expect(sidebar?.firstElementChild).toBe(filmTypeBar);

    const step5Group = dialog.querySelector('[data-step-group="advColor"]');
    expect(step5Group?.contains(physBox)).toBe(true);
    expect(step5Group?.contains(selfCalBox)).toBe(true);

    const summaryBadge = dialog.querySelector('[data-step-badge="advColor"]');
    const pillBadge = dialog.querySelector('[data-step-pill-badge="advColor"]');
    expect(summaryBadge?.hidden).toBe(true);
    expect(pillBadge?.hidden).toBe(true);

    handle.setStepBadge('advColor', 4, '4 aktive avanserte overstyringer');
    expect(summaryBadge?.hidden).toBe(false);
    expect(summaryBadge?.textContent).toBe('4');
    expect(pillBadge?.hidden).toBe(false);
    expect(pillBadge?.textContent).toBe('4');

    handle.setStepBadge('advColor', 0);
    expect(summaryBadge?.hidden).toBe(true);
    expect(pillBadge?.hidden).toBe(true);
  });

  it('shows 3-mode selector, 2 conversion modes in Step 3, hides Step 3 color controls on B&W/Slide, and folds stock profiles into Physics v2', async () => {
    openNegativeConverter({ fileId: 101, fileName: 'test_roll.raf' });
    await new Promise((r) => setTimeout(r, 20));

    const dialog = domShim.doc.getElementById('kr-negative-dialog');
    expect(dialog).not.toBeNull();

    // 3-mode top film type selector
    const typeBtns = dialog.querySelectorAll('.kr-neg-mode-switch button');
    expect(typeBtns).toHaveLength(3);
    expect(typeBtns[0].getAttribute('aria-pressed')).toBe('true');

    // Step 3 convModeBar: only 2 visible modes by default (physics + calibrated)
    const convBar = dialog.querySelector('.kr-neg-conv-switch');
    expect(convBar).not.toBeNull();
    const convBtns = convBar.querySelectorAll('button');
    const visibleConv = convBtns.filter((b: any) => !b.hidden);
    expect(visibleConv.map((b: any) => b.dataset.convMode)).toEqual(['physics', 'calibrated']);
    expect(visibleConv[0].getAttribute('aria-pressed')).toBe('true');

    // Step 5 holds physicsBox and selfCalBox (NOT Step 3)
    const step3 = dialog.querySelector('[data-step-group="film"]');
    const step5 = dialog.querySelector('[data-step-group="advColor"]');
    expect(step3.querySelectorAll('.kr-neg-selfcal')).toHaveLength(0);
    expect(step5.querySelectorAll('.kr-neg-selfcal')).toHaveLength(2);

    // Step 5 <select> hides legacy motors ('classic', 'natural', 'density') by default
    const colorSelect = step5.querySelector('select');
    expect(colorSelect).not.toBeNull();
    const hiddenOpts = colorSelect.options.filter((o: any) => o.hidden).map((o: any) => o.value);
    expect(hiddenOpts).toEqual(['classic', 'natural', 'density']);

    // Clicking Portra 400 in Step 3 keeps conversionMode === 'physics' (not legacy 'profile')
    const filmBtns = dialog.querySelectorAll('.kr-neg-film-btn');
    const portraBtn = filmBtns.find((b: any) => b.textContent.includes('Portra 400'));
    expect(portraBtn).toBeDefined();
    portraBtn.click();
    const visibleAfterStock = convBar.querySelectorAll('button').filter((b: any) => !b.hidden);
    expect(visibleAfterStock.map((b: any) => b.dataset.convMode)).toEqual(['physics', 'calibrated']);
    expect(visibleAfterStock[0].getAttribute('aria-pressed')).toBe('true');
    const profSrc = step3.querySelector('.kr-neg-profile-src');
    expect(profSrc.textContent).toContain('Portra 400');

    // Switching to B&W hides Step 3 color-negative-only controls and shows only B&W presets
    typeBtns[1].click(); // bw
    expect(convBar.hidden).toBe(true);
    const bwVisibleFilm = filmBtns.filter((b: any) => !b.hidden);
    expect(bwVisibleFilm.length).toBe(2);
    expect(bwVisibleFilm.every((b: any) => b.dataset.filmColorMode === 'bw')).toBe(true);

    // Switching to Slide hides convModeBar and filmGrid
    typeBtns[2].click(); // slide
    expect(convBar.hidden).toBe(true);
    expect(dialog.querySelector('.kr-neg-film-grid').hidden).toBe(true);
  });

  it('preserves legacy sidecar rendering, reveals legacy banner + Step 5 badge, and upgrades cleanly to Physics v2', async () => {
    tauriMocks.sidecars.set(202, JSON.stringify({
      version: 2,
      settings: {
        filmBase: [215, 138, 92],
        exposure: 0.1,
        gamma: 1.05,
        autoBalance: 0,
        rgbMidtones: [0, 0, 0],
        quarterTurns: 0,
        mirrorX: false,
        mirrorY: false,
        straighten: 0,
        crop: null,
        colorMode: 'natural',
        conversionMode: 'profile',
        filmProfileId: 'kodak-portra-400',
      },
    }));

    openNegativeConverter({ fileId: 202, fileName: 'legacy_scan.raf' });
    await new Promise((r) => setTimeout(r, 30));

    const dialog = domShim.doc.getElementById('kr-negative-dialog');
    const step3 = dialog.querySelector('[data-step-group="film"]');
    const step5 = dialog.querySelector('[data-step-group="advColor"]');
    const convBar = dialog.querySelector('.kr-neg-conv-switch');
    const colorSelect = step5.querySelector('select');

    // Legacy option 'natural' is revealed while active; 'classic' and 'density' remain hidden
    const visibleLegacyOpts = colorSelect.options.filter((o: any) => !o.hidden).map((o: any) => o.value);
    expect(visibleLegacyOpts).toContain('natural');
    expect(visibleLegacyOpts).not.toContain('classic');
    expect(visibleLegacyOpts).not.toContain('density');

    // Legacy 'profile' button is revealed while active
    const visibleConv = convBar.querySelectorAll('button').filter((b: any) => !b.hidden).map((b: any) => b.dataset.convMode);
    expect(visibleConv).toContain('profile');

    // Step 5 badge shows active legacy override (>= 1)
    const step5Badge = dialog.querySelector('[data-step-badge="advColor"]');
    expect(step5Badge.hidden).toBe(false);
    expect(Number(step5Badge.textContent)).toBeGreaterThanOrEqual(1);

    // Subtle legacy banner with "Oppgrader til Fysikk v2" is visible in Step 3
    const legacyBanner = step3.querySelector('[role="status"]');
    expect(legacyBanner.hidden).toBe(false);
    const upgradeBtn = legacyBanner.querySelector('button');
    expect(upgradeBtn.textContent).toBe('Oppgrader til Fysikk v2');

    // Clicking Upgrade converts cleanly to unified Physics v2, preserves Portra 400, hides legacy controls & clears badge
    upgradeBtn.click();
    expect(legacyBanner.hidden).toBe(true);
    const visibleConvAfter = convBar.querySelectorAll('button').filter((b: any) => !b.hidden).map((b: any) => b.dataset.convMode);
    expect(visibleConvAfter).toEqual(['physics', 'calibrated']);
    expect(colorSelect.value).toBe('rawlinear');
    expect(colorSelect.options.filter((o: any) => !o.hidden).map((o: any) => o.value)).toEqual(['rawlinear', 'bw', 'slide']);
    expect(step3.querySelector('.kr-neg-profile-src').textContent).toContain('Portra 400');
    expect(step5Badge.hidden).toBe(true);
  });
});
