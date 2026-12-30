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

  return { doc, storage };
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

const apiMocks = vi.hoisted(() => ({
  loadPreviewCalls: [] as Array<[number, number, number, number, number]>,
  makeKrp1Buffer(w = 4, h = 3): ArrayBuffer {
    const bytes = new ArrayBuffer(16 + w * h * 8);
    const dv = new DataView(bytes);
    dv.setUint8(0, 'K'.charCodeAt(0));
    dv.setUint8(1, 'R'.charCodeAt(0));
    dv.setUint8(2, 'P'.charCodeAt(0));
    dv.setUint8(3, '1'.charCodeAt(0));
    dv.setUint32(4, w, true);
    dv.setUint32(8, h, true);
    dv.setUint32(12, 1, true);
    const u16 = new Uint16Array(bytes, 16);
    for (let i = 0; i < w * h; i++) {
      u16[i * 4] = 0x3800;
      u16[i * 4 + 1] = 0x3400;
      u16[i * 4 + 2] = 0x3000;
      u16[i * 4 + 3] = 0x3c00;
    }
    return bytes;
  },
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

vi.mock('../api', async () => {
  const real = await vi.importActual<typeof import('../api')>('../api');
  return {
    ...real,
    getAppConfig: vi.fn(async () => ({ defaultNegativeMode: 'color' })),
    api: {
      ...real.api,
      loadQuickPreview: vi.fn(async () => new ArrayBuffer(0)),
      loadPreview: vi.fn(async (fileId: number, maxSize: number, rawHighlight = 0, rawWhiteBalance = 0, rawOutputColor = 0) => {
        apiMocks.loadPreviewCalls.push([fileId, maxSize, rawHighlight, rawWhiteBalance, rawOutputColor]);
        return apiMocks.makeKrp1Buffer(4, 3);
      }),
    },
  };
});

import {
  buildNegativeBatchItem,
  sanitizeNegativeSettings,
  type NegativeSettings,
} from './negativeBatch';
import {
  closeNegativeConverter,
  flushOpenNegativeSidecar,
  openNegativeConverter,
} from './negativeConverter';
import {
  convertNegativePhysics,
  linearRec2020ToSrgbMatrix,
  rec2020LinearToSrgbSoftGamut,
} from './negativePhysics';

afterEach(() => {
  closeNegativeConverter();
  domShim.doc.body.replaceChildren();
  domShim.storage.clear();
  tauriMocks.sidecars.clear();
  apiMocks.loadPreviewCalls.length = 0;
  vi.clearAllMocks();
});

describe('IMG-09 Rec.2020 wide-gamut math & batch wiring', () => {
  it('linearRec2020ToSrgbMatrix preserves D65 neutrals and recovers sRGB primaries identically to Rust', () => {
    for (const v of [0, 0.18, 0.5, 1.0]) {
      const out = linearRec2020ToSrgbMatrix(v, v, v);
      expect(out[0]).toBeCloseTo(v, 6);
      expect(out[1]).toBeCloseTo(v, 6);
      expect(out[2]).toBeCloseTo(v, 6);
    }
    const r = linearRec2020ToSrgbMatrix(0.62740390, 0.06909729, 0.01639144);
    const g = linearRec2020ToSrgbMatrix(0.32928304, 0.91954040, 0.08801331);
    const b = linearRec2020ToSrgbMatrix(0.04331307, 0.01136232, 0.89559525);
    expect(r[0]).toBeCloseTo(1.0, 5);
    expect(r[1]).toBeCloseTo(0.0, 5);
    expect(r[2]).toBeCloseTo(0.0, 5);
    expect(g[0]).toBeCloseTo(0.0, 5);
    expect(g[1]).toBeCloseTo(1.0, 5);
    expect(g[2]).toBeCloseTo(0.0, 5);
    expect(b[0]).toBeCloseTo(0.0, 5);
    expect(b[1]).toBeCloseTo(0.0, 5);
    expect(b[2]).toBeCloseTo(1.0, 5);
  });

  it('rec2020LinearToSrgbSoftGamut preserves in-gamut neutrals, preserves luminance on out-of-gamut red, and handles NaN/Inf', () => {
    const neutral = rec2020LinearToSrgbSoftGamut(0.25, 0.25, 0.25);
    expect(neutral[0]).toBeCloseTo(0.25, 6);
    expect(neutral[1]).toBeCloseTo(0.25, 6);
    expect(neutral[2]).toBeCloseTo(0.25, 6);

    const rawSrgb = linearRec2020ToSrgbMatrix(0.8, 0.05, 0.02);
    expect(rawSrgb[1] < 0 || rawSrgb[2] < 0).toBe(true);
    const yExpected = 0.2126 * rawSrgb[0] + 0.7152 * rawSrgb[1] + 0.0722 * rawSrgb[2];

    const rolled = rec2020LinearToSrgbSoftGamut(0.8, 0.05, 0.02);
    expect(rolled.every((c) => Number.isFinite(c) && c >= 0)).toBe(true);
    const yActual = 0.2126 * rolled[0] + 0.7152 * rolled[1] + 0.0722 * rolled[2];
    expect(yActual).toBeCloseTo(yExpected, 5);
    expect(rolled[0]).toBeGreaterThan(rolled[1]);
    expect(rolled[0]).toBeGreaterThan(rolled[2]);

    expect(rec2020LinearToSrgbSoftGamut(Number.NaN, 0.5, 0.5)).toEqual([0, 0, 0]);
    expect(rec2020LinearToSrgbSoftGamut(Number.POSITIVE_INFINITY, 0.5, 0.5)).toEqual([0, 0, 0]);
    expect(rec2020LinearToSrgbSoftGamut(0, 0, 0)).toEqual([0, 0, 0]);
  });

  it('convertNegativePhysics with outputColor=rec2020 converts unclipped orange-mask buffers smoothly and feeds soft-gamut sRGB into preFinish & zones', () => {
    const w = 32;
    const h = 4;
    const base: [number, number, number] = [0.72, 0.42, 0.21];
    const data = new Float32Array(w * h * 3);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const t = x / (w - 1);
        const k = (y * w + x) * 3;
        data[k] = base[0] * (0.06 + 0.90 * (1 - t));
        data[k + 1] = base[1] * (0.06 + 0.90 * (1 - t));
        data[k + 2] = base[2] * (0.06 + 0.90 * (1 - t));
      }
    }

    const outRec2020 = convertNegativePhysics(
      { width: w, height: h, data },
      {
        filmBaseLinear: base,
        baseSource: 'sampled',
        unmixStrength: 0.45,
        channelBalance: 0.55,
        outputColor: 'rec2020',
      },
    );
    expect(outRec2020.info).toContain('Rec.2020');

    const mid = Math.floor(w / 2) * 4;
    expect(Math.abs(outRec2020.image.data[mid]! - outRec2020.image.data[mid + 1]!)).toBeLessThanOrEqual(2);
    expect(Math.abs(outRec2020.image.data[mid + 2]! - outRec2020.image.data[mid + 1]!)).toBeLessThanOrEqual(2);
    expect(outRec2020.image.data[(w - 1) * 4 + 1]!).toBeGreaterThan(outRec2020.image.data[1]! + 115);

    for (let x = 1; x < w; x++) {
      expect(outRec2020.image.data[x * 4 + 1]!).toBeGreaterThanOrEqual(outRec2020.image.data[(x - 1) * 4 + 1]!);
    }

    const chroma = new Float32Array(data.length);
    for (let i = 0; i < data.length; i += 3) {
      chroma[i] = data[i]! * 0.95;
      chroma[i + 1] = data[i + 1]! * 0.55;
      chroma[i + 2] = data[i + 2]!;
    }
    let preSrgb: Float32Array | null = null;
    let pre2020: Float32Array | null = null;
    const resSrgb = convertNegativePhysics(
      { width: w, height: h, data: chroma },
      {
        filmBaseLinear: base,
        baseSource: 'sampled',
        unmixStrength: 0.45,
        channelBalance: 0.55,
        outputColor: 'srgb',
        zoneStrength: 0.5,
        computeZones: true,
        capturePreFinishLinear: (rgb) => {
          preSrgb = rgb;
        },
      },
    );
    const res2020 = convertNegativePhysics(
      { width: w, height: h, data: chroma },
      {
        filmBaseLinear: base,
        baseSource: 'sampled',
        unmixStrength: 0.45,
        channelBalance: 0.55,
        outputColor: 'rec2020',
        zoneStrength: 0.5,
        computeZones: true,
        capturePreFinishLinear: (rgb) => {
          pre2020 = rgb;
        },
      },
    );
    expect(res2020.image.data).not.toEqual(resSrgb.image.data);
    expect(res2020.zoneAnalysis).not.toBeNull();
    expect(preSrgb).not.toBeNull();
    expect(pre2020).not.toBeNull();
    for (let i = 0; i < pre2020!.length; i++) {
      expect(pre2020![i]!).toBeGreaterThanOrEqual(0);
      expect(Number.isFinite(pre2020![i]!)).toBe(true);
    }

    let rawPre: Float32Array | null = null;
    let softPre: Float32Array | null = null;
    convertNegativePhysics(
      { width: w, height: h, data: chroma },
      {
        filmBaseLinear: base,
        baseSource: 'sampled',
        unmixStrength: 0.45,
        channelBalance: 0.55,
        outputColor: 'srgb',
        capturePreFinishLinear: (rgb) => { rawPre = rgb; },
      },
    );
    convertNegativePhysics(
      { width: w, height: h, data: chroma },
      {
        filmBaseLinear: base,
        baseSource: 'sampled',
        unmixStrength: 0.45,
        channelBalance: 0.55,
        outputColor: 'rec2020',
        capturePreFinishLinear: (rgb) => { softPre = rgb; },
      },
    );
    for (let px = 0; px < w * h; px++) {
      const expected = rec2020LinearToSrgbSoftGamut(rawPre![px * 3]!, rawPre![px * 3 + 1]!, rawPre![px * 3 + 2]!);
      expect(softPre![px * 3]!).toBeCloseTo(expected[0], 5);
      expect(softPre![px * 3 + 1]!).toBeCloseTo(expected[1], 5);
      expect(softPre![px * 3 + 2]!).toBeCloseTo(expected[2], 5);
    }
  });

  it('buildNegativeBatchItem forwards outputColor=rec2020 for rawlinear/physics and blocks it on classic/srgb/omitted', () => {
    const baseSettings: NegativeSettings = sanitizeNegativeSettings({
      filmBase: [200, 150, 100],
      exposure: 0,
      gamma: 1,
      autoBalance: 0,
      rgbMidtones: [0, 0, 0],
      quarterTurns: 0,
      mirrorX: false,
      mirrorY: false,
      straighten: 0,
      crop: null,
      colorMode: 'rawlinear',
      conversionMode: 'physics',
      decodeSpace: 'raw-neutral',
      outputColor: 'rec2020',
    });
    expect(baseSettings.outputColor).toBe('rec2020');

    const itemRec2020 = buildNegativeBatchItem({
      fileId: 7,
      settings: baseSettings,
      outputColor: 'rec2020',
    });
    expect(itemRec2020.outputColor).toBe('rec2020');
    expect(itemRec2020.decodeSpace).toBe('raw-neutral');
    expect(itemRec2020.engine).toBe('physics');

    const itemFromSettings = buildNegativeBatchItem({
      fileId: 8,
      settings: baseSettings,
    });
    expect(itemFromSettings.outputColor).toBe('rec2020');

    const classicItem = buildNegativeBatchItem({
      fileId: 9,
      settings: { ...baseSettings, colorMode: 'classic', conversionMode: 'auto' },
      outputColor: 'rec2020',
    });
    expect(classicItem.outputColor).toBeUndefined();

    const oldSidecar = sanitizeNegativeSettings({
      filmBase: [210, 155, 110],
      colorMode: 'rawlinear',
      conversionMode: 'physics',
    });
    expect(oldSidecar.outputColor).toBeUndefined();
    expect(buildNegativeBatchItem({ fileId: 10, settings: oldSidecar }).outputColor).toBeUndefined();

    const badSidecar = sanitizeNegativeSettings({ outputColor: 'adobergb' });
    expect(badSidecar.outputColor).toBeUndefined();
  });
});

describe('IMG-09 negativeConverter Rec.2020 UI & IPC wiring', () => {
  it('reloads preview with rawOutputColor=1 on Rec.2020 / raw-neutral toggle, persists to sidecar, and blocks Rec.2020 in classic mode', async () => {
    openNegativeConverter({ fileId: 301, fileName: 'roll_01.arw' });
    await new Promise((r) => setTimeout(r, 25));

    // Fresh unsaved RAW defaults to srgb-cam + srgb (0, 0) to keep shared PreviewLoader cache
    expect(apiMocks.loadPreviewCalls[0]).toEqual([301, 2048, 0, 0, 0]);

    const dialog = domShim.doc.getElementById('kr-negative-dialog');
    const rec2020Cb = dialog.querySelector('input[data-neg-option="rec2020"]');
    const rawNeutralCb = dialog.querySelector('input[data-neg-option="rawNeutral"]');
    expect(rec2020Cb).not.toBeNull();
    expect(rawNeutralCb).not.toBeNull();
    expect(rec2020Cb.checked).toBe(false);
    expect(rawNeutralCb.checked).toBe(false);

    // Toggling Rec.2020 reloads preview with rawOutputColor=1
    rec2020Cb.checked = true;
    rec2020Cb.dispatchEvent({ type: 'change', target: rec2020Cb });
    await new Promise((r) => setTimeout(r, 20));
    expect(apiMocks.loadPreviewCalls[1]).toEqual([301, 2048, 0, 0, 1]);

    // Toggling raw-neutral reloads preview with rawWhiteBalance=2 and rawOutputColor=1
    rawNeutralCb.checked = true;
    rawNeutralCb.dispatchEvent({ type: 'change', target: rawNeutralCb });
    await new Promise((r) => setTimeout(r, 20));
    expect(apiMocks.loadPreviewCalls[2]).toEqual([301, 2048, 0, 2, 1]);

    // Sidecar persists decodeSpace=raw-neutral and outputColor=rec2020
    await flushOpenNegativeSidecar();
    const savedRaw = tauriMocks.sidecars.get(301);
    expect(savedRaw).toBeDefined();
    const parsed = JSON.parse(savedRaw!);
    expect(parsed.settings.decodeSpace).toBe('raw-neutral');
    expect(parsed.settings.outputColor).toBe('rec2020');

    // Switching to classic 8-bit mode must never pass rawOutputColor=1
    const step5 = dialog.querySelector('[data-step-group="advColor"]');
    const colorSelect = step5.querySelector('select');
    colorSelect.value = 'classic';
    colorSelect.dispatchEvent({ type: 'change', target: colorSelect });
    await new Promise((r) => setTimeout(r, 20));
    expect(apiMocks.loadPreviewCalls[3]).toEqual([301, 2048, 0, 0, 0]);
  });

  it('opens saved Rec.2020 + raw-neutral sidecar directly in wide gamut without double-decoding sRGB', async () => {
    tauriMocks.sidecars.set(402, JSON.stringify({
      version: 2,
      settings: {
        filmBase: [215, 145, 95],
        exposure: 0,
        gamma: 1,
        autoBalance: 0,
        rgbMidtones: [0, 0, 0],
        quarterTurns: 0,
        mirrorX: false,
        mirrorY: false,
        straighten: 0,
        crop: null,
        colorMode: 'rawlinear',
        conversionMode: 'physics',
        decodeSpace: 'raw-neutral',
        outputColor: 'rec2020',
      },
    }));

    openNegativeConverter({ fileId: 402, fileName: 'saved_rec2020.raf' });
    await new Promise((r) => setTimeout(r, 25));

    expect(apiMocks.loadPreviewCalls).toEqual([[402, 2048, 0, 2, 1]]);
    const dialog = domShim.doc.getElementById('kr-negative-dialog');
    const rec2020Cb = dialog.querySelector('input[data-neg-option="rec2020"]');
    const rawNeutralCb = dialog.querySelector('input[data-neg-option="rawNeutral"]');
    expect(rec2020Cb.checked).toBe(true);
    expect(rawNeutralCb.checked).toBe(true);
  });
});
