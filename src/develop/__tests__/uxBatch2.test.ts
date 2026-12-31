// UX batch 2 (0.4.0): UX-03, UX-06, UX-07, UX-08, UX-12, PERF-07, PERF-09, PERF-12.
// Runs in plain Node (no jsdom/happy-dom installed) using a small, explicit DOM shim below.
import { afterEach, describe, expect, it, vi } from "vitest";

/* eslint-disable @typescript-eslint/no-explicit-any */
const shim = vi.hoisted(() => {
  type Listener = (ev: any) => void;
  const moRegistry: Array<{ mo: any; target: any; options: any }> = [];
  let qsaCalls = 0;

  class FakeText {
    parentElement: any = null;
    constructor(public data: string) {}
    get textContent(): string { return this.data; }
    set textContent(v: string) { this.data = String(v); }
  }

  const splitTopLevel = (sel: string): string[] => {
    const out: string[] = [];
    let depth = 0;
    let cur = "";
    for (const ch of sel) {
      if (ch === "[") depth++;
      if (ch === "]") depth--;
      if (ch === " " && depth === 0) {
        if (cur) out.push(cur);
        cur = "";
      } else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  };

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
  const matchCompound = (el: any, c: Compound): boolean => {
    if (!(el instanceof FakeElement)) return false;
    if (c.tag && el.tagName.toLowerCase() !== c.tag) return false;
    if (c.id && el.id !== c.id) return false;
    for (const cls of c.classes) if (!el.classList.contains(cls)) return false;
    for (const a of c.attrs) {
      if (!el.hasAttribute(a.name)) return false;
      if (a.value !== null && el.getAttribute(a.name) !== a.value) return false;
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
    style: any = { cssText: "", setProperty() {}, removeProperty() {}, getPropertyValue() { return ""; } };
    hidden = false;
    disabled = false;
    value = "";
    placeholder = "";
    title = "";
    min = "";
    max = "";
    step = "";
    checked = false;
    inputMode = "";
    autocomplete = "";
    maxLength = -1;
    tabIndex = -1;
    htmlFor: any = { add() {}, value: "" };
    loading = "";
    src = "";
    alt = "";
    decoding = "";
    draggable = false;
    label = "";
    constructor(tag: string) {
      this.tagName = tag.toUpperCase();
    }
    get id(): string { return this.attrs.get("id") ?? ""; }
    set id(v: string) { this.attrs.set("id", String(v)); }
    get className(): string { return this.attrs.get("class") ?? ""; }
    set className(v: string) { this.attrs.set("class", String(v)); }
    get type(): string { return this.attrs.get("type") ?? ""; }
    set type(v: string) { this.attrs.set("type", String(v)); }
    get open(): boolean { return this.attrs.has("open"); }
    set open(v: boolean) { if (v) this.attrs.set("open", ""); else this.attrs.delete("open"); }
    get classList() {
      const self = this;
      const list = (): string[] => self.className.split(/\s+/).filter(Boolean);
      return {
        add: (...c: string[]) => { const s = new Set(list()); c.forEach((x) => s.add(x)); self.className = [...s].join(" "); },
        remove: (...c: string[]) => { const s = new Set(list()); c.forEach((x) => s.delete(x)); self.className = [...s].join(" "); },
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
    setAttribute(n: string, v: string) { this.attrs.set(n, String(v)); }
    getAttribute(n: string) { return this.attrs.has(n) ? this.attrs.get(n)! : null; }
    hasAttribute(n: string) { return this.attrs.has(n); }
    removeAttribute(n: string) { this.attrs.delete(n); }
    toggleAttribute(n: string, force?: boolean) { const want = force ?? !this.attrs.has(n); if (want) this.attrs.set(n, ""); else this.attrs.delete(n); return want; }
    get children(): any[] { return this.childNodes.filter((n) => n instanceof FakeElement); }
    get childElementCount() { return this.children.length; }
    get firstElementChild() { return this.children[0] ?? null; }
    get firstChild() { return this.childNodes[0] ?? null; }
    get parentNode() { return this.parentElement; }
    get options() { return this.querySelectorAll("option"); }
    get previousElementSibling() {
      const p = this.parentElement; if (!p) return null;
      const sib = p.children; const i = sib.indexOf(this); return i > 0 ? sib[i - 1] : null;
    }
    get nextElementSibling() {
      const p = this.parentElement; if (!p) return null;
      const sib = p.children; const i = sib.indexOf(this); return i >= 0 && i < sib.length - 1 ? sib[i + 1] : null;
    }
    get textContent(): string { return this.childNodes.map((n) => n.textContent).join(""); }
    set textContent(v: string) {
      for (const n of this.childNodes) n.parentElement = null;
      this.childNodes = v === "" || v == null ? [] : [new FakeText(String(v))];
      for (const n of this.childNodes) n.parentElement = this;
    }
    get isConnected(): boolean {
      let n: any = this;
      while (n) { if (n === doc.documentElement) return true; n = n.parentElement; }
      return false;
    }
    private adopt(nodes: any[]): any[] {
      const out: any[] = [];
      for (const n of nodes) {
        if (n == null) continue;
        if (typeof n === "string") out.push(new FakeText(n));
        else if (n instanceof FakeElement && n.tagName === "#FRAGMENT") { out.push(...n.childNodes); n.childNodes = []; }
        else out.push(n);
      }
      for (const n of out) { if (n.parentElement && n.parentElement !== this) n.parentElement.removeChild(n); else if (n.parentElement === this) this.removeChild(n); n.parentElement = this; }
      return out;
    }
    removeChild(n: any) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); n.parentElement = null; return n; }
    append(...nodes: any[]) { const a = this.adopt(nodes); this.childNodes.push(...a); }
    appendChild(n: any) { this.append(n); return n; }
    prepend(...nodes: any[]) { const a = this.adopt(nodes); this.childNodes.unshift(...a); }
    replaceChildren(...nodes: any[]) { for (const n of this.childNodes) n.parentElement = null; this.childNodes = []; this.append(...nodes); }
    remove() { this.parentElement?.removeChild(this); }
    insertBefore(node: any, ref: any) {
      if (!ref) { this.append(node); return node; }
      const [a] = this.adopt([node]);
      const i = this.childNodes.indexOf(ref);
      this.childNodes.splice(i < 0 ? this.childNodes.length : i, 0, a);
      return node;
    }
    after(...nodes: any[]) {
      const p = this.parentElement; if (!p) return;
      const next = this.nextElementSibling;
      for (const n of nodes) p.insertBefore(n, next);
    }
    insertAdjacentElement(pos: string, node: any) {
      if (pos === "afterend") this.after(node);
      else if (pos === "beforeend") this.append(node);
      else if (pos === "afterbegin") this.prepend(node);
      else this.parentElement?.insertBefore(node, this);
      return node;
    }
    contains(node: any): boolean { let n = node; while (n) { if (n === this) return true; n = n.parentElement; } return false; }
    private descendants(): any[] {
      const out: any[] = [];
      const walk = (el: any) => { for (const c of el.children) { out.push(c); walk(c); } };
      walk(this);
      return out;
    }
    matches(sel: string): boolean {
      const parts = splitTopLevel(sel.trim()).map(parseCompound);
      if (!matchCompound(this, parts[parts.length - 1]!)) return false;
      let anc = this.parentElement;
      for (let i = parts.length - 2; i >= 0; i--) {
        while (anc && !matchCompound(anc, parts[i]!)) anc = anc.parentElement;
        if (!anc) return false;
        anc = anc.parentElement;
      }
      return true;
    }
    querySelectorAll(sel: string): any[] {
      qsaCalls++;
      const s = sel.trim();
      if (s.startsWith(":scope")) {
        const rest = s.slice(6).trim();
        if (rest.startsWith(">")) {
          const c = parseCompound(rest.slice(1).trim());
          return this.children.filter((el: any) => matchCompound(el, c));
        }
      }
      return this.descendants().filter((el) => el.matches(s));
    }
    querySelector(sel: string): any { const r = this.querySelectorAll(sel); return r[0] ?? null; }
    getElementsByTagName(tag: string) { return this.querySelectorAll(tag); }
    closest(sel: string): any { let n: any = this; while (n instanceof FakeElement) { if (n.matches(sel)) return n; n = n.parentElement; } return null; }
    addEventListener(type: string, fn: any) { if (!fn) return; const l = this.listeners.get(type) ?? []; l.push(typeof fn === "function" ? fn : (e: any) => fn.handleEvent(e)); this.listeners.set(type, l); }
    removeEventListener(type: string, fn: any) { const l = this.listeners.get(type); if (l) this.listeners.set(type, l.filter((x) => x !== fn)); }
    dispatchEvent(ev: any): boolean {
      try { if (!ev.target) Object.defineProperty(ev, "target", { value: this, configurable: true }); } catch { /* ignore */ }
      if (typeof ev.preventDefault !== "function") ev.preventDefault = () => { ev.defaultPrevented = true; };
      if (typeof ev.stopPropagation !== "function") ev.stopPropagation = () => { ev.__stopped = true; };
      let node: any = this;
      while (node) {
        const ls = node.listeners?.get(ev.type) ?? [];
        try { Object.defineProperty(ev, "currentTarget", { value: node, configurable: true }); } catch { /* ignore */ }
        for (const fn of [...ls]) fn(ev);
        if (ev.__stopped || ev.bubbles === false) break;
        node = node.parentElement;
      }
      return !ev.defaultPrevented;
    }
    click() { if (!this.disabled) this.dispatchEvent({ type: "click", bubbles: true, button: 0 }); }
    focus() { doc.activeElement = this; }
    blur() { if (doc.activeElement === this) doc.activeElement = doc.body; this.dispatchEvent({ type: "blur", bubbles: false }); }
    select() {}
    getBoundingClientRect() { return { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0, x: 0, y: 0 }; }
    get clientWidth() { return 0; }
    get clientHeight() { return 0; }
    getContext() { return null; }
    showModal() { this.open = true; }
    show() { this.open = true; }
    close() { if (!this.open) return; this.open = false; this.dispatchEvent({ type: "close", bubbles: false }); }
  }

  const doc: any = {
    readyState: "complete",
    activeElement: null as any,
    documentElement: new FakeElement("html"),
    body: new FakeElement("body"),
    createElement: (tag: string) => new FakeElement(tag),
    createElementNS: (_ns: string, tag: string) => new FakeElement(tag),
    createDocumentFragment: () => new FakeElement("#fragment"),
    createTextNode: (s: string) => new FakeText(s),
    getElementById: (id: string) => doc.documentElement.querySelector(`#${id}`),
    querySelector: (sel: string) => doc.documentElement.querySelector(sel),
    querySelectorAll: (sel: string) => doc.documentElement.querySelectorAll(sel),
    addEventListener() {},
    removeEventListener() {},
  };
  doc.documentElement.append(doc.body);
  doc.activeElement = doc.body;

  const winListeners = new Map<string, Listener[]>();
  const win: any = {
    devicePixelRatio: 1,
    addEventListener(type: string, fn: Listener) { const l = winListeners.get(type) ?? []; l.push(fn); winListeners.set(type, l); },
    removeEventListener(type: string, fn: Listener) { const l = winListeners.get(type); if (l) winListeners.set(type, l.filter((x) => x !== fn)); },
    dispatchEvent(ev: any) { for (const fn of winListeners.get(ev.type) ?? []) fn(ev); return true; },
    setTimeout: (fn: () => void, ms?: number) => setTimeout(fn, ms),
    clearTimeout: (id: any) => clearTimeout(id),
    setInterval: (fn: () => void, ms?: number) => setInterval(fn, ms),
    clearInterval: (id: any) => clearInterval(id),
    requestAnimationFrame: (fn: (t: number) => void) => setTimeout(() => fn(Date.now()), 0),
    cancelAnimationFrame: (id: any) => clearTimeout(id),
  };

  class FakeMutationObserver {
    constructor(public cb: (records: any[], mo: any) => void) {}
    observe(target: any, options: any) { moRegistry.push({ mo: this, target, options }); }
    disconnect() { for (let i = moRegistry.length - 1; i >= 0; i--) if (moRegistry[i]!.mo === this) moRegistry.splice(i, 1); }
    takeRecords() { return []; }
  }

  const store = new Map<string, string>();
  const g = globalThis as any;
  g.document = doc;
  g.window = win;
  g.localStorage = {
    getItem: (k: string) => (store.has(k) ? store.get(k)! : null),
    setItem: (k: string, v: string) => { store.set(k, String(v)); },
    removeItem: (k: string) => { store.delete(k); },
    clear: () => store.clear(),
  };
  g.MutationObserver = FakeMutationObserver;
  g.ResizeObserver = class { observe() {} disconnect() {} unobserve() {} };
  g.HTMLElement = FakeElement;
  g.HTMLButtonElement = FakeElement;
  g.HTMLInputElement = FakeElement;
  g.HTMLDialogElement = FakeElement;
  g.HTMLOutputElement = class extends FakeElement {};
  g.Node = FakeElement;
  g.requestAnimationFrame = win.requestAnimationFrame;
  g.cancelAnimationFrame = win.cancelAnimationFrame;
  if (typeof g.CustomEvent === "undefined") {
    g.CustomEvent = class { type: string; detail: unknown; constructor(type: string, init?: { detail?: unknown }) { this.type = type; this.detail = init?.detail; } };
  }
  if (typeof g.ImageData === "undefined") {
    g.ImageData = class { constructor(public data: Uint8ClampedArray, public width: number, public height: number) {} };
  }

  return {
    doc,
    FakeElement,
    moRegistry,
    resetQsa: () => { qsaCalls = 0; },
    qsa: () => qsaCalls,
    triggerObservers(target: any) {
      for (const r of [...moRegistry]) if (r.target === target) r.mo.cb([], r.mo);
    },
  };
});

vi.mock("../workflowLayout.css", () => ({}));
vi.mock("../editor.css", () => ({}));
vi.mock("../hsl.css", () => ({}));
vi.mock("../filmLooksPanel.css", () => ({}));
vi.mock("../leftLibrary.css", () => ({}));
vi.mock("../spotHealUi.css", () => ({}));
vi.mock("../../ui/commandPalette.css", () => ({}));
vi.mock("../../ui/filmstrip.css", () => ({}));
vi.mock("../../ui/filmstrip33b.css", () => ({}));
vi.mock("../../negative/negativeLabLayout.css", () => ({}));
vi.mock("../../library/grid.css", () => ({}));
vi.mock("../../library/grid31c.css", () => ({}));
vi.mock("../../library/grid31d.css", () => ({}));
vi.mock("../../ui/shortcutHelp", () => ({ openShortcutHelp: vi.fn() }));
vi.mock("../../ui/helpDialog", () => ({ createHelpBadge: () => document.createElement("button") }));
vi.mock("../../ui/negativeStatus", () => ({
  addNegativeBadge: vi.fn(async () => {}),
  buildPositiveStemSet: () => new Set<string>(),
}));
vi.mock("../../util/catalogSettings", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  persistCatalogSetting: vi.fn(),
}));
vi.mock("../../api", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown> & { api: Record<string, unknown> };
  return {
    ...real,
    thumbUrl: (f: { id: number }) => `thumb://${f.id}`,
    thumbUrlById: (id: number) => `thumb://${id}`,
    api: { ...real.api, setFileMarks: vi.fn() },
  };
});

import { setLocale } from "../../i18n";
import type { FileEntry } from "../../api";
import { cloneDefaults, SLIDER_GROUPS, type DevelopSettings } from "../settings";
import {
  applyWorkflowLayout,
  countHiddenEdits,
  DEV_GROUP_TO_WORKFLOW,
  devGroupIdFor,
  hiddenEditCategories,
  routeWorkflowSection,
  workflowGroupForSliderGroup,
} from "../workflowLayout";
import { DevelopPanel, decimalSeparator, formatDecimalForLocale, parseLocaleDecimal, type PanelHandlers } from "../panel";
import { initCommandPalette } from "../../ui/commandPalette";
import { Filmstrip, type FilmstripHost } from "../../ui/filmstrip";
import { classifyNegativeActionButton, NEG_ACTION_SLOTS, rankNegativeRightAction } from "../../negative/negativeLabLayout";
import { bindNegativeDialogNumericInputs, syncNegativeNumericInputs } from "../../negative/negativeNumericInputs";
import { VirtualGrid } from "../../library/grid";

afterEach(() => {
  setLocale("nb");
  localStorage.clear();
});

// ---------------------------------------------------------------------------------------------
// UX-08: WCAG AA contrast for --muted
// ---------------------------------------------------------------------------------------------

function relLuminance(hex: string): number {
  const n = parseInt(hex.replace("#", ""), 16);
  const ch = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * ch[0]! + 0.7152 * ch[1]! + 0.0722 * ch[2]!;
}
function contrast(a: string, b: string): number {
  const la = relLuminance(a);
  const lb = relLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

async function readProjectFile(rel: string): Promise<string> {
  const fsMod: { readFileSync(p: string, enc: string): string } = await import(/* @vite-ignore */ ["node", "fs"].join(":"));
  const cwd = (globalThis as unknown as { process: { cwd(): string } }).process.cwd();
  return fsMod.readFileSync(`${cwd}/${rel}`, "utf8");
}

describe("UX-08: WCAG AA muted text contrast", () => {
  it("computes the WCAG contrast ratio correctly (sanity: black/white = 21:1, identical = 1:1)", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrast("#262626", "#262626")).toBeCloseTo(1, 5);
  });

  it("--muted #9e9e9e reaches >= 4.5:1 on --hover (#262626, >= 5.0:1) and selected tree rows (#3a3126)", () => {
    const onHover = contrast("#9e9e9e", "#262626");
    const onSelectedRow = contrast("#9e9e9e", "#3a3126");
    expect(onHover).toBeGreaterThanOrEqual(5.0);
    expect(onSelectedRow).toBeGreaterThanOrEqual(4.5);
    // Also on the base panel surfaces.
    expect(contrast("#9e9e9e", "#1e1e1e")).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#9e9e9e", "#161616")).toBeGreaterThanOrEqual(4.5);
    // The stale values failed AA on the selected tree row.
    expect(contrast("#8a8a8a", "#3a3126")).toBeLessThan(4.5);
    expect(contrast("#969696", "#3a3126")).toBeLessThan(4.5);
  });

  it("tokens.css defines --muted: #9e9e9e and styles.css no longer overrides it with #8a8a8a", async () => {
    const tokens = await readProjectFile("src/ui/tokens.css");
    const styles = await readProjectFile("src/styles.css");
    expect(tokens).toMatch(/--muted:\s*#9e9e9e\s*;/i);
    expect(styles).not.toMatch(/--muted:\s*#8a8a8a/i);
    expect(styles).not.toMatch(/^\s*--muted\s*:/m);
  });
});

// ---------------------------------------------------------------------------------------------
// UX-06: locale-aware decimals
// ---------------------------------------------------------------------------------------------

describe("UX-06: locale decimal formatting and parsing", () => {
  it("formats with '.' in en and ',' in nb/se", () => {
    expect(decimalSeparator("en")).toBe(".");
    expect(decimalSeparator("nb")).toBe(",");
    expect(decimalSeparator("se")).toBe(",");
    expect(formatDecimalForLocale(1.25, "en")).toBe("1.25");
    expect(formatDecimalForLocale(1.25, "nb")).toBe("1,25");
    expect(formatDecimalForLocale(1.25, "se")).toBe("1,25");
    expect(formatDecimalForLocale(-0.5, "en")).toBe("-0.5");
    expect(formatDecimalForLocale(-0.5, "nb")).toBe("-0,5");
    expect(formatDecimalForLocale(42, "nb")).toBe("42");
  });

  it("follows the active UI locale by default", () => {
    setLocale("en");
    expect(formatDecimalForLocale(2.75)).toBe("2.75");
    setLocale("se");
    expect(formatDecimalForLocale(2.75)).toBe("2,75");
    setLocale("nb");
    expect(formatDecimalForLocale(2.75)).toBe("2,75");
  });

  it("accepts both '.' and ',' (plus Unicode minus / spaces) in every locale and rejects garbage", () => {
    for (const l of ["en", "nb", "se"] as const) {
      setLocale(l);
      expect(parseLocaleDecimal("1,25")).toBe(1.25);
      expect(parseLocaleDecimal("1.25")).toBe(1.25);
      expect(parseLocaleDecimal("\u22120,5")).toBe(-0.5);
      expect(parseLocaleDecimal(" +3 ")).toBe(3);
      expect(parseLocaleDecimal(".5")).toBe(0.5);
      expect(Number.isNaN(parseLocaleDecimal(""))).toBe(true);
      expect(Number.isNaN(parseLocaleDecimal("abc"))).toBe(true);
      expect(Number.isNaN(parseLocaleDecimal("1,2,3"))).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------------------------
// UX-03 + UX-12: data-wf-group routing + hidden-edits badge
// ---------------------------------------------------------------------------------------------

function makeSection(title: string, wfGroup?: string): HTMLElement {
  const s = document.createElement("section");
  s.className = "develop-group";
  if (wfGroup) s.dataset.wfGroup = wfGroup;
  const h3 = document.createElement("h3");
  h3.textContent = title;
  s.append(h3);
  return s;
}

function advButton(container: HTMLElement): HTMLButtonElement {
  return container.querySelector(".kr-wf-advanced-btn") as HTMLButtonElement;
}

describe("UX-03: explicit data-wf-group routing", () => {
  it("maps every develop section to a stable dev-group id and the same workflow group as before", () => {
    for (const g of SLIDER_GROUPS) {
      const dev = devGroupIdFor(g);
      expect(dev, `${g.title} must have an explicit id`).not.toBe("other");
      expect(workflowGroupForSliderGroup(g)).toBe(DEV_GROUP_TO_WORKFLOW[dev]);
      // Same result as the legacy title-regex router (in the default nb locale).
      expect(workflowGroupForSliderGroup(g)).toBe(routeWorkflowSection(g.title));
    }
    expect(DEV_GROUP_TO_WORKFLOW.presets).toBe("film");
    expect(DEV_GROUP_TO_WORKFLOW.lens).toBe("raw");
    expect(DEV_GROUP_TO_WORKFLOW.detail).toBe("detail");
  });

  it("routes by dataset first (even with misleading/translated titles) and falls back to the title for unannotated nodes", () => {
    const container = document.createElement("div");
    const byDataset = makeSection("Kurve", "detail"); // title alone would route to "basic"
    const unannotated = makeSection("Objektivkorrigering"); // title fallback -> raw
    const unknownTitle = makeSection("xyz-ukjent", "geometry");
    container.append(byDataset, unannotated, unknownTitle);
    const handle = applyWorkflowLayout(container);
    expect(handle).not.toBeNull();
    expect(byDataset.closest("details")?.dataset.group).toBe("detail");
    expect(byDataset.dataset.wfRouted).toBe("dataset");
    expect(unannotated.closest("details")?.dataset.group).toBe("raw");
    expect(unannotated.dataset.wfRouted).toBe("title");
    expect(unknownTitle.closest("details")?.dataset.group).toBe("geometry");
    // Accordions themselves carry data-wf-group as well.
    for (const d of container.querySelectorAll<HTMLElement>("details.kr31-accordion")) {
      expect(d.dataset.wfGroup).toBe(d.dataset.group);
    }
  });

  it("DevelopPanel annotates every develop-group with data-wf-group / data-dev-group and routes 100% via dataset", () => {
    const handlers = new Proxy({}, { get: () => vi.fn(async () => {}) }) as unknown as PanelHandlers;
    const container = document.createElement("div");
    const panel = new DevelopPanel(container, handlers);
    const groups = container.querySelectorAll<HTMLElement>(".develop-group");
    expect(groups.length).toBe(SLIDER_GROUPS.length + 1); // + Presets
    for (const g of groups) {
      expect(g.dataset.wfGroup, g.querySelector("h3")?.textContent ?? "?").toBeTruthy();
      expect(g.dataset.devGroup).toBeTruthy();
      expect(g.dataset.wfRouted).toBe("dataset");
    }
    const byDev = (id: string) => Array.from(groups).find((g) => g.dataset.devGroup === id)!;
    const detail = byDev("detail");
    expect(detail.closest("details")?.dataset.group).toBe("detail");
    const lens = byDev("lens");
    expect(lens.closest("details")?.dataset.group).toBe("raw");
    expect(panel).toBeTruthy();
  });
});

describe("UX-12: hidden-edits badge on the Enkel / Avansert toggle", () => {
  const edited = (patch: Partial<DevelopSettings>): DevelopSettings => ({ ...cloneDefaults(), ...patch });

  it("counts hidden categories (Detail/NR, Lens, RAW, Local masks/spotHeal) with non-default edits", () => {
    expect(hiddenEditCategories(cloneDefaults())).toEqual([]);
    // Visible-in-simple edits never count.
    expect(hiddenEditCategories(edited({ exposure: 1.2, grainAmount: 30, cropWidth: 0.8 }))).toEqual([]);
    expect(hiddenEditCategories(edited({ sharpAmount: 40 }))).toEqual(["detail"]);
    expect(hiddenEditCategories(edited({ noiseLuma: 20, lensCA: 10 }))).toEqual(["detail", "lens"]);
    expect(hiddenEditCategories(edited({ rawHighlight: 3 }))).toEqual(["raw"]);
    expect(hiddenEditCategories(edited({ spotHeals: [{ x: 0.2, y: 0.3, r: 0.01 }] }))).toEqual(["local"]);
    const lensProfile = { id: "Test 50mm", focalMm: 50, a: 0, b: 0, c: 0, tcaVr: 1, tcaBr: 0, tcaVb: 1, tcaBb: 0, vigK1: 0, vigK2: 0, vigK3: 0 };
    const all = edited({ sharpMasking: 10, lensProfile, rawWhiteBalance: 1, spotHeals: [{ x: 0.5, y: 0.5, r: 0.02 }] });
    expect(hiddenEditCategories(all)).toEqual(["detail", "lens", "raw", "local"]);
    expect(countHiddenEdits(all, "simple")).toBe(4);
    expect(countHiddenEdits(all, "advanced")).toBe(0);
  });

  it("shows «Avansert · N» only in simple mode with N > 0 and hides it in advanced mode", () => {
    const container = document.createElement("div");
    container.append(makeSection("Tone", "basic"), makeSection("Detalj", "detail"), makeSection("RAW-fremkalling", "raw"));
    const handle = applyWorkflowLayout(container)!;
    expect(handle.mode()).toBe("simple");
    const adv = advButton(container);
    const badge = adv.querySelector<HTMLElement>(".kr-wf-hidden-badge")!;
    const sep = adv.querySelector<HTMLElement>(".kr-wf-hidden-sep")!;
    expect(badge.hidden).toBe(true);

    expect(handle.syncHiddenEdits(edited({ sharpAmount: 30, rawHighlight: 1 }))).toBe(2);
    expect(badge.hidden).toBe(false);
    expect(sep.hidden).toBe(false);
    expect(badge.textContent).toBe("2");
    expect(adv.textContent).toBe("Avansert · 2");
    expect(adv.getAttribute("aria-label")).toContain("2");
    expect((container.querySelector(".kr-mode-switch") as HTMLElement).dataset.hiddenEdits).toBe("2");

    adv.click(); // -> advanced: everything visible, no badge
    expect(handle.mode()).toBe("advanced");
    expect(badge.hidden).toBe(true);
    expect(adv.getAttribute("aria-label")).toBeNull();
    expect(handle.syncHiddenEdits(edited({ sharpAmount: 30 }))).toBe(0);

    (container.querySelector(".kr-mode-switch button") as HTMLButtonElement).click(); // back to simple
    expect(handle.mode()).toBe("simple");
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("1");

    handle.syncHiddenEdits(cloneDefaults());
    expect(badge.hidden).toBe(true);
    expect(adv.textContent).toBe("Avansert");
  });

  it("DevelopPanel.setValues / syncHiddenEdits keep the badge in sync with hidden edits", () => {
    const handlers = new Proxy({}, { get: () => vi.fn(async () => {}) }) as unknown as PanelHandlers;
    const container = document.createElement("div");
    const panel = new DevelopPanel(container, handlers);
    const badge = container.querySelector<HTMLElement>(".kr-wf-hidden-badge")!;
    panel.setValues(edited({ noiseColor: 25, lensDistortion: 12, masks: [] }));
    expect(badge.hidden).toBe(false);
    expect(badge.textContent).toBe("2");
    expect(panel.syncHiddenEdits(edited({ spotHeals: [{ x: 0.1, y: 0.1, r: 0.01 }] }))).toBe(1);
    expect(badge.textContent).toBe("1");
    panel.setValues(cloneDefaults());
    expect(badge.hidden).toBe(true);
  });

  it("shows only ONE active category tab pane at a time, tracks edited dots, and collapses secondary sub-cards", () => {
    const handlers = new Proxy({}, { get: () => vi.fn(async () => {}) }) as unknown as PanelHandlers;
    const container = document.createElement("div");
    const panel = new DevelopPanel(container, handlers);

    const visibleTabPanels = () =>
      Array.from(container.querySelectorAll<HTMLElement>("details.kr31-accordion")).filter((d) => !d.hidden);
    expect(visibleTabPanels()).toHaveLength(1);
    expect(visibleTabPanels()[0]!.dataset.group).toBe("basic");

    // In simple mode, only 3 tabs are shown; switching to film hides basic and shows film.
    const visibleTabs = () =>
      Array.from(container.querySelectorAll<HTMLButtonElement>(".kr31-tab-btn")).filter((b) => !b.hidden);
    expect(visibleTabs().map((b) => b.dataset.tab)).toEqual(["basic", "film", "geometry"]);

    visibleTabs().find((b) => b.dataset.tab === "film")!.click();
    expect(visibleTabPanels()).toHaveLength(1);
    expect(visibleTabPanels()[0]!.dataset.group).toBe("film");

    // Inside multi-module tabs (e.g. basic), tone/wb start open while curve starts collapsed and toggles on h3 click.
    visibleTabs().find((b) => b.dataset.tab === "basic")!.click();
    const curve = Array.from(container.querySelectorAll<HTMLElement>(".develop-group")).find(
      (g) => g.dataset.devGroup === "curve",
    )!;
    expect(curve.classList.contains("kr31-sub-collapsed")).toBe(true);
    curve.querySelector<HTMLElement>("h3")!.click();
    expect(curve.classList.contains("kr31-sub-collapsed")).toBe(false);

    // Selecting an advanced tab via selectTab promotes to Advanced mode and tracks edited dots per tab.
    panel.selectTab("detail");
    expect(visibleTabs().map((b) => b.dataset.tab)).toEqual(["basic", "film", "geometry", "detail", "local", "raw"]);
    expect(visibleTabPanels()[0]!.dataset.group).toBe("detail");

    panel.setValues(edited({ exposure: 0.8, sharpAmount: 45, grainAmount: 20 }));
    const tabById = (id: string) =>
      Array.from(container.querySelectorAll<HTMLButtonElement>(".kr31-tab-btn")).find((b) => b.dataset.tab === id)!;
    expect(tabById("basic").querySelector<HTMLElement>(".kr31-tab-dot")?.hidden).toBe(false);
    expect(tabById("film").querySelector<HTMLElement>(".kr31-tab-dot")?.hidden).toBe(false);
    expect(tabById("detail").querySelector<HTMLElement>(".kr31-tab-dot")?.hidden).toBe(false);
    expect(tabById("geometry").querySelector<HTMLElement>(".kr31-tab-dot")?.hidden).toBe(true);
    expect(tabById("basic").classList.contains("is-edited")).toBe(true);
    expect(tabById("geometry").classList.contains("is-edited")).toBe(false);
  });
});

describe("UX-06: DevelopPanel numeric fields follow the UI locale and accept both separators", () => {
  it("shows 1.25 in en, 1,25 in nb/se and parses typed '0,5' / '0.75'", () => {
    for (const [locale, expected] of [["en", "1.25"], ["nb", "1,25"], ["se", "1,25"]] as const) {
      setLocale(locale);
      const onChange = vi.fn();
      const handlers = new Proxy({ onChange } as Record<string, unknown>, {
        get: (target, key: string) => target[key] ?? vi.fn(async () => {}),
      }) as unknown as PanelHandlers;
      const container = document.createElement("div");
      const panel = new DevelopPanel(container, handlers);
      panel.setValues({ ...cloneDefaults(), exposure: 1.25 });
      const range = container.querySelector<HTMLInputElement>("#slider-exposure")!;
      const field = range.parentElement!.querySelector<HTMLInputElement>(".kr17-value")!;
      expect(field.value).toBe(expected);

      field.value = "0,5";
      field.dispatchEvent(new Event("change"));
      expect(onChange).toHaveBeenLastCalledWith("exposure", 0.5);
      field.value = "0.75";
      field.dispatchEvent(new Event("change"));
      expect(onChange).toHaveBeenLastCalledWith("exposure", 0.75);
      // Invalid input reverts to the locale-formatted current value instead of committing 0.
      const calls = onChange.mock.calls.length;
      field.value = "";
      field.dispatchEvent(new Event("change"));
      expect(onChange.mock.calls.length).toBe(calls);
      expect(field.value).toBe(locale === "en" ? "0.75" : "0,75");
    }
  });

  it("translates previously hard-coded Norwegian panel strings", () => {
    setLocale("en");
    const handlers = new Proxy({}, { get: () => vi.fn(async () => {}) }) as unknown as PanelHandlers;
    const container = document.createElement("div");
    new DevelopPanel(container, handlers);
    const text = container.textContent;
    expect(text).toContain("Save as preset…");
    expect(text).toContain("Reset curve");
    expect(text).not.toContain("Lagre som preset");
    expect(text).not.toContain("Nullstill kurve");
    expect(text).not.toContain("Rekonstruer");
    expect(text).not.toContain("Som kamera");
  });
});

// ---------------------------------------------------------------------------------------------
// UX-07: command palette combobox/listbox ARIA
// ---------------------------------------------------------------------------------------------

describe("UX-07: command palette ARIA", () => {
  it("exposes combobox + listbox semantics and keeps aria-activedescendant / aria-selected in sync", () => {
    const run = vi.fn();
    const items = [
      { id: "lib", label: "Bibliotek", category: "Modus", run },
      { id: "dev", label: "Rediger", category: "Modus", run },
      { id: "neg/lab", label: "Negativ", category: "Modus", run },
    ];
    const { open } = initCommandPalette(() => items);
    const dialogs = document.querySelectorAll<HTMLDialogElement>(".kr-cmd-dlg");
    const dialog = dialogs[dialogs.length - 1]!;
    const input = dialog.querySelector<HTMLInputElement>(".kr-cmd-input")!;
    const list = dialog.querySelector<HTMLElement>(".kr-cmd-list")!;

    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-autocomplete")).toBe("list");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(list.getAttribute("role")).toBe("listbox");
    expect(list.id).toBeTruthy();
    expect(input.getAttribute("aria-controls")).toBe(list.id);

    open();
    expect(input.getAttribute("aria-expanded")).toBe("true");
    const opts = list.querySelectorAll<HTMLElement>('[role="option"]');
    expect(opts.length).toBe(3);
    const ids = Array.from(opts).map((o) => o.id);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) expect(id).toMatch(/^[A-Za-z][\w-]*$/);
    expect(opts[0]!.getAttribute("aria-selected")).toBe("true");
    expect(opts[1]!.getAttribute("aria-selected")).toBe("false");
    expect(input.getAttribute("aria-activedescendant")).toBe(opts[0]!.id);

    const key = (k: string) => input.dispatchEvent({ type: "keydown", key: k, preventDefault() {} } as unknown as Event);
    key("ArrowDown");
    const opts2 = list.querySelectorAll<HTMLElement>('[role="option"]');
    expect(opts2[1]!.getAttribute("aria-selected")).toBe("true");
    expect(opts2[0]!.getAttribute("aria-selected")).toBe("false");
    expect(input.getAttribute("aria-activedescendant")).toBe(opts2[1]!.id);

    // Filter to nothing: no dangling active descendant.
    input.value = "zzzz-no-hit";
    input.dispatchEvent({ type: "input" } as unknown as Event);
    expect(list.querySelectorAll('[role="option"]').length).toBe(0);
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);

    input.value = "neg";
    input.dispatchEvent({ type: "input" } as unknown as Event);
    const only = list.querySelectorAll<HTMLElement>('[role="option"]');
    expect(only.length).toBe(1);
    expect(input.getAttribute("aria-activedescendant")).toBe(only[0]!.id);

    key("Enter");
    expect(run).toHaveBeenCalledTimes(1);
    expect(dialog.open).toBe(false);
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// UX-07: library grid listbox semantics
// ---------------------------------------------------------------------------------------------

describe("UX-07: library grid ARIA listbox", () => {
  it("uses role=listbox + aria-multiselectable, stable option ids and tracks aria-activedescendant", () => {
    const host = document.createElement("div");
    const viewport = document.createElement("div");
    viewport.id = "grid";
    host.append(viewport);
    document.body.append(host);
    Object.defineProperty(viewport, "clientWidth", { value: 720, configurable: true });
    Object.defineProperty(viewport, "clientHeight", { value: 600, configurable: true });
    const onSelect = vi.fn();
    const grid = new VirtualGrid(viewport, { onSelect, onOpen: vi.fn() });
    expect(viewport.getAttribute("role")).toBe("listbox");
    expect(viewport.getAttribute("aria-multiselectable")).toBe("true");

    const files = Array.from({ length: 30 }, (_, i) => fileEntry(i + 101, { fileName: `F_${i + 101}.JPG` }));
    grid.setFiles(files, true);
    const cells = () => Array.from(viewport.querySelectorAll<HTMLElement>(".cell")).filter((c) => !c.hidden);
    expect(cells().length).toBeGreaterThan(0);
    for (const c of cells()) {
      expect(c.getAttribute("role")).toBe("option");
      expect(c.id).toMatch(/^grid-opt-\d+$/);
      expect(c.getAttribute("aria-selected")).toBe("false");
    }
    expect(viewport.hasAttribute("aria-activedescendant")).toBe(false);

    expect(grid.selectById(104)).toBe(true);
    expect(viewport.getAttribute("aria-activedescendant")).toBe("grid-opt-104");
    const active = cells().find((c) => c.id === "grid-opt-104")!;
    expect(active.getAttribute("aria-selected")).toBe("true");

    grid.handleKey({ key: "ArrowRight", preventDefault() {}, shiftKey: false, ctrlKey: false, metaKey: false, altKey: false } as unknown as KeyboardEvent);
    expect(viewport.getAttribute("aria-activedescendant")).toBe("grid-opt-105");
    expect(cells().find((c) => c.id === "grid-opt-104")!.getAttribute("aria-selected")).toBe("false");

    grid.selectAll();
    expect(cells().every((c) => c.getAttribute("aria-selected") === "true")).toBe(true);
    expect(viewport.getAttribute("aria-activedescendant")).toBe("grid-opt-105");
    host.remove();
  });
});

// ---------------------------------------------------------------------------------------------
// PERF-09: filmstrip.sync() dirty-check
// ---------------------------------------------------------------------------------------------

function fileEntry(id: number, patch: Partial<FileEntry> = {}): FileEntry {
  return { id, fileName: `IMG_${id}.RAF`, rating: 0, flag: 0, hasEdit: false, label: null, ...patch } as unknown as FileEntry;
}

describe("PERF-09: Filmstrip.sync() dirty check", () => {
  it("is a near-zero-cost no-op when nothing changed and only touches items when state changes", () => {
    const files = Array.from({ length: 12 }, (_, i) => fileEntry(i + 1));
    let current: FileEntry | null = files[0]!;
    const host: FilmstripHost = {
      files: () => files,
      current: () => current,
      open: vi.fn(),
      changed: vi.fn(),
      status: vi.fn(),
    };
    const container = document.createElement("div");
    const strip = new Filmstrip(container, host);
    const track = (strip as unknown as { track: HTMLElement }).track;
    const items = () => track.querySelectorAll<HTMLElement>(".kr-filmstrip-item");
    expect(items().length).toBe(12);
    expect(items()[0]!.getAttribute("aria-selected")).toBe("true");

    const qsaSpy = vi.spyOn(track, "querySelectorAll");
    const rebuildSpy = vi.spyOn(track, "replaceChildren");
    shim.resetQsa();
    for (let i = 0; i < 50; i++) strip.sync();
    expect(qsaSpy).not.toHaveBeenCalled();
    expect(rebuildSpy).not.toHaveBeenCalled();
    expect(shim.qsa()).toBe(0); // no DOM queries anywhere during no-op syncs

    // Navigation: items updated in place (one query), no rebuild.
    current = files[3]!;
    strip.sync();
    expect(qsaSpy).toHaveBeenCalledTimes(1);
    expect(rebuildSpy).not.toHaveBeenCalled();
    qsaSpy.mockRestore();
    expect(items()[3]!.getAttribute("aria-selected")).toBe("true");
    expect(items()[0]!.getAttribute("aria-selected")).toBe("false");

    // Rating change on a visible card: rebuild once, then no-op again.
    const qsa2 = vi.spyOn(track, "querySelectorAll");
    files[5] = { ...files[5]!, rating: 3 } as FileEntry;
    strip.sync();
    expect(rebuildSpy).toHaveBeenCalledTimes(1);
    strip.sync();
    strip.sync();
    expect(rebuildSpy).toHaveBeenCalledTimes(1);
    expect(qsa2).toHaveBeenCalledTimes(1);

    // Hidden (no current image) toggles root once and then stays a no-op.
    current = null;
    strip.sync();
    const root = container.querySelector<HTMLElement>(".kr-filmstrip")!;
    expect(root.hidden).toBe(true);
    shim.resetQsa();
    strip.sync();
    expect(shim.qsa()).toBe(0);
  });

  it("localizes filmstrip ARIA labels (no hard-coded Norwegian in en)", () => {
    setLocale("en");
    const files = [fileEntry(1), fileEntry(2)];
    const host: FilmstripHost = { files: () => files, current: () => files[0]!, open: vi.fn(), changed: vi.fn(), status: vi.fn() };
    const container = document.createElement("div");
    new Filmstrip(container, host);
    const root = container.querySelector<HTMLElement>(".kr-filmstrip")!;
    expect(root.getAttribute("aria-label")).toBe("Filmstrip");
    const track = container.querySelector<HTMLElement>(".kr-filmstrip-track")!;
    expect(track.getAttribute("aria-label")).toBe("Photos in current view");
    expect(track.getAttribute("aria-multiselectable")).toBe("true");
    const check = container.querySelector<HTMLElement>(".kr-filmstrip-check")!;
    expect(check.getAttribute("aria-label")).toContain("Select IMG_1.RAF");
    const navButtons = container.querySelectorAll<HTMLElement>(".kr-filmstrip-head button");
    const labels = Array.from(navButtons).map((b) => b.getAttribute("aria-label"));
    expect(labels).toContain("Previous photo");
    expect(labels).toContain("Next photo");
  });
});

// ---------------------------------------------------------------------------------------------
// UX-03: Negative Lab action routing by dataset
// ---------------------------------------------------------------------------------------------

describe("UX-03: Negative Lab actions route by data-neg-slot / data-neg-action", () => {
  const btn = (text: string, data: Record<string, string> = {}): HTMLButtonElement => {
    const b = document.createElement("button");
    b.textContent = text;
    for (const [k, v] of Object.entries(data)) b.dataset[k] = v;
    return b;
  };

  it("prefers explicit slots, then canonical action slots, and only falls back to labels for unannotated buttons", () => {
    // Label says "Lukk" but the explicit slot wins.
    expect(classifyNegativeActionButton(btn("Lukk", { negSlot: "more", negAction: "custom" }))).toBe("more");
    // Action without slot -> canonical slot (works in any UI language).
    expect(classifyNegativeActionButton(btn("Čuohpa", { negAction: "smartConvert" }))).toBe("left");
    expect(classifyNegativeActionButton(btn("??", { negAction: "saveCopy" }))).toBe("right");
    expect(classifyNegativeActionButton(btn("Close", { negAction: "unknownFutureAction" }))).toBe("more");
    const exp = btn("x", { negAction: "exportPng" });
    expect(classifyNegativeActionButton(exp)).toBe("right");
    expect(exp.classList.contains("is-primary")).toBe(true);
    // Unannotated legacy buttons keep the safe label fallback.
    expect(classifyNegativeActionButton(btn("Close"))).toBe("right");
    expect(classifyNegativeActionButton(btn("Smart convert"))).toBe("left");
    expect(classifyNegativeActionButton(btn("Something else"))).toBe("more");
    expect(NEG_ACTION_SLOTS.measureBase).toBe("left");
  });

  it("orders the right group by action, not by translated label", () => {
    const save = btn("Lagre kopi", { negAction: "saveCopy" });
    const exp = btn("Export", { negAction: "exportPng" });
    const edit = btn("Develop", { negAction: "openInEditor" });
    const close = btn("Lukk", { negAction: "close" });
    const sorted = [close, edit, exp, save].sort((a, b) => rankNegativeRightAction(a) - rankNegativeRightAction(b));
    expect(sorted.map((b) => b.dataset.negAction)).toEqual(["saveCopy", "exportPng", "openInEditor", "close"]);
  });

  it("every action button in negativeConverter carries data-neg-action (and toolbar ones data-neg-slot)", async () => {
    const src = await readProjectFile("src/negative/negativeConverter.ts");
    const appendLine = src.match(/actions\.append\(([^)]*)\);/)![1]!;
    const names = appendLine.split(",").map((s) => s.trim()).filter((n) => n !== "sidecarStatus");
    names.push("copyBaseOnly", "allNegativeButton");
    for (const name of names) {
      expect(src, `${name} needs data-neg-action`).toMatch(new RegExp(`${name}\\.dataset\\.negAction\\s*=`));
      expect(src, `${name} needs data-neg-slot`).toMatch(new RegExp(`${name}\\.dataset\\.negSlot\\s*=`));
    }
    for (const name of ["autoBaseV6Button", "diagnoseBaseButton", "averageButton", "negativeResetButton"]) {
      expect(src, `${name} needs data-neg-action`).toMatch(new RegExp(`${name}\\.dataset\\.negAction\\s*=`));
    }
  });
});

// ---------------------------------------------------------------------------------------------
// PERF-09: Negative Lab numeric inputs bind lazily to the dialog (no body subtree observer / poll)
// ---------------------------------------------------------------------------------------------

describe("PERF-09: negativeNumericInputs targeted observer", () => {
  it("never observes document.body with subtree and binds an open-attribute observer to #kr-negative-dialog", () => {
    const bodySubtree = shim.moRegistry.filter((r) => r.target === document.body && r.options?.subtree);
    expect(bodySubtree).toHaveLength(0);

    const intervalSpy = vi.spyOn(globalThis, "setInterval");
    const dialog = document.createElement("dialog");
    dialog.id = "kr-negative-dialog";
    const label = document.createElement("label");
    const range = document.createElement("input");
    range.type = "range";
    range.min = "0";
    range.max = "3";
    range.step = "0.1";
    range.value = "1.5";
    label.append(range);
    dialog.append(label);
    document.body.append(dialog);

    bindNegativeDialogNumericInputs(dialog as HTMLDialogElement);
    const openObs = shim.moRegistry.find((r) => r.target === dialog && r.options?.attributeFilter);
    expect(openObs?.options).toEqual({ attributes: true, attributeFilter: ["open"] });
    // Closed dialog: no work, no content observer.
    expect(dialog.querySelector(".kr-numeric-value")).toBeNull();
    expect(shim.moRegistry.some((r) => r.target === dialog && r.options?.subtree)).toBe(false);

    // Opening the dialog activates sync + a dialog-scoped content observer.
    (dialog as HTMLDialogElement).show();
    shim.triggerObservers(dialog);
    const field = dialog.querySelector<HTMLInputElement>(".kr-numeric-value")!;
    expect(field).not.toBeNull();
    expect(field.value).toBe("1,5");
    expect(shim.moRegistry.some((r) => r.target === dialog && r.options?.subtree)).toBe(true);

    // Closing tears the active observer down again.
    (dialog as HTMLDialogElement).close();
    shim.triggerObservers(dialog);
    expect(shim.moRegistry.some((r) => r.target === dialog && r.options?.subtree)).toBe(false);
    expect(intervalSpy).not.toHaveBeenCalled();

    // Numeric field remains intact & synced if wrapper was cleared before syncNegativeNumericInputs.
    (dialog as HTMLDialogElement).show();
    shim.triggerObservers(dialog);
    const wrapper = dialog.querySelector<HTMLSpanElement>(".kr-num-control")!;
    wrapper.textContent = "0";
    range.value = "2.2";
    syncNegativeNumericInputs(dialog as HTMLDialogElement);
    const recovered = dialog.querySelector<HTMLInputElement>(".kr-numeric-value")!;
    expect(recovered).not.toBeNull();
    expect(recovered.value).toBe("2,2");

    intervalSpy.mockRestore();
    dialog.remove();
    bindNegativeDialogNumericInputs(null);
  });
});

// ---------------------------------------------------------------------------------------------
// PERF-07 + PERF-12: shared preview size + module-scope sRGB LUT
// ---------------------------------------------------------------------------------------------

describe("PERF-07 / PERF-12: Negative Lab preview decode", () => {
  it("uses the editor's 2048px preview size and a module-scope sRGB LUT", async () => {
    const neg = await import("../../negative/negativeConverter");
    const src = await readProjectFile("src/develop/editor.ts");
    const editorSize = Number(src.match(/export const PREVIEW_SIZE = (\d+);/)![1]);
    expect(neg.NEGATIVE_PREVIEW_SIZE).toBe(2048);
    expect(neg.NEGATIVE_PREVIEW_SIZE).toBe(editorSize);

    const convSrc = await readProjectFile("src/negative/negativeConverter.ts");
    expect(convSrc).not.toMatch(/loadPreview\(raw\.fileId,\s*2400\)/);
    expect(convSrc).not.toMatch(/const srgbLut = new Uint8Array/);

    const lut = neg.getSharedSrgbLut();
    expect(neg.getSharedSrgbLut()).toBe(lut); // identity-stable: hoisted, never rebuilt per image
    expect(lut.length).toBe(4096);
    expect(lut[0]).toBe(0);
    expect(lut[4095]).toBe(255);

    // f16 bit patterns: 0, 1.0, 0.5, 2.0 (clipped), NaN, -1.0
    const px = new Uint16Array([0x0000, 0x3c00, 0x3800, 0x0000, 0x4000, 0x7e00, 0xbc00, 0x0000]);
    const { lin, bytes } = neg.decodeHalfFloatPreview(px, 2, 1);
    expect(Array.from(lin)).toEqual([0, 1, 0.5, 2, 0, 0]);
    expect(Array.from(bytes)).toEqual([0, 255, 188, 255, 255, 0, 0, 255]);
  });
});
