import { describe, expect, it, vi } from "vitest";

vi.mock("../toolbarGroups.css", () => ({}));

import { DICTS, t, type I18nKey, type Locale } from "../../i18n";
import { processToolbar, resolveMenuSection, resolveToolbarPlacement } from "../toolbarGroups";

const LOCALES: Locale[] = ["nb", "en", "se"];

describe("toolbarGroups routing (UX-01 / PROD-06)", () => {
  it("routes explicit data-tb-group attributes identically regardless of locale or label text", () => {
    const arbitraryLabels = [
      "Arbitrary Label",
      "Tilfeldig tekst",
      "Sámi teaksta",
      "Compare / Gjennomgang / Export",
      "Negative / Negatiiva / Filmbase",
    ];

    for (const label of arbitraryLabels) {
      expect(resolveToolbarPlacement("primary", label)).toBe("primary");
      expect(resolveToolbarPlacement("visible", label)).toBe("visible");
      expect(resolveToolbarPlacement("cull", label)).toBe("selection");
      expect(resolveToolbarPlacement("selection", label)).toBe("selection");
      expect(resolveToolbarPlacement("negative", label)).toBe("negative");
      expect(resolveToolbarPlacement("batch", label)).toBe("tools");
      expect(resolveToolbarPlacement("org", label)).toBe("tools");
      expect(resolveToolbarPlacement("tools", label)).toBe("tools");

      expect(resolveMenuSection("cull", label)).toBe("selection");
      expect(resolveMenuSection("negative", label)).toBe("negative");
      expect(resolveMenuSection("batch", label)).toBe("tools");
      expect(resolveMenuSection("org", label)).toBe("tools");
    }
  });

  it("routes every library toolbar button identically across nb, en, and se", () => {
    const buttons: Array<{ key: I18nKey; tbGroup: string; expected: string }> = [
      { key: "main.export", tbGroup: "primary", expected: "primary" },
      { key: "main.review", tbGroup: "visible", expected: "visible" },
      { key: "main.compare", tbGroup: "visible", expected: "visible" },
      { key: "slide.btn", tbGroup: "visible", expected: "visible" },
      { key: "cull.btn", tbGroup: "cull", expected: "selection" },
      { key: "main.series", tbGroup: "cull", expected: "selection" },
      { key: "main.pasteNeg", tbGroup: "negative", expected: "negative" },
      { key: "main.pasteNegAll", tbGroup: "negative", expected: "negative" },
      { key: "main.pasteBase", tbGroup: "negative", expected: "negative" },
      { key: "main.inspectBtn", tbGroup: "negative", expected: "negative" },
      { key: "main.batchNegBtn", tbGroup: "negative", expected: "negative" },
      { key: "main.wizardBtn", tbGroup: "negative", expected: "negative" },
      { key: "main.copyBtn", tbGroup: "batch", expected: "tools" },
      { key: "main.pasteBtn", tbGroup: "batch", expected: "tools" },
      { key: "main.vcBtn", tbGroup: "org", expected: "tools" },
      { key: "main.pairOff", tbGroup: "org", expected: "tools" },
      { key: "smart.btn", tbGroup: "org", expected: "tools" },
    ];

    for (const loc of LOCALES) {
      for (const b of buttons) {
        const label = t(b.key, undefined, loc);
        expect(label.length, `${loc}:${b.key}`).toBeGreaterThan(0);
        expect(resolveToolbarPlacement(b.tbGroup, label), `${loc}:${b.key}`).toBe(b.expected);
      }
    }
  });

  it("retains localized fallback routing only for unannotated buttons", () => {
    expect(resolveToolbarPlacement(undefined, DICTS.nb["main.export"]!)).toBe("primary");
    expect(resolveToolbarPlacement(undefined, DICTS.en["main.export"]!)).toBe("primary");
    expect(resolveToolbarPlacement(undefined, DICTS.se["main.export"]!)).toBe("primary");
    expect(resolveToolbarPlacement(undefined, DICTS.nb["main.review"]!)).toBe("visible");
    expect(resolveToolbarPlacement(undefined, DICTS.en["main.compare"]!)).toBe("visible");
    expect(resolveMenuSection(undefined, "Something generic")).toBe("tools");
  });

  it("processes a mock DOM toolbar using data-tb-group regardless of localized button text", () => {
    type MockBtn = {
      tagName: string;
      type?: string;
      textContent: string;
      dataset: Record<string, string>;
      className: string;
      hidden: boolean;
      attributes: Record<string, string>;
      parentElement: MockBtn | null;
      classList: { add: (...cls: string[]) => void; contains: (c: string) => boolean };
      setAttribute: (k: string, v: string) => void;
      addEventListener: () => void;
      children: MockBtn[];
      append: (...nodes: MockBtn[]) => void;
      replaceChildren: (...nodes: MockBtn[]) => void;
      querySelector: (sel: string) => MockBtn | null;
      querySelectorAll: (sel: string) => MockBtn[];
      insertBefore: (node: MockBtn, ref: MockBtn) => void;
    };

    const makeEl = (tagName: string): MockBtn => {
      const classes = new Set<string>();
      const detach = (node: MockBtn) => {
        if (node.parentElement) {
          node.parentElement.children = node.parentElement.children.filter((c) => c !== node);
        }
      };
      const el: MockBtn = {
        tagName: tagName.toUpperCase(),
        textContent: "",
        dataset: {},
        className: "",
        hidden: false,
        attributes: {},
        parentElement: null,
        classList: {
          add: (...cls) => { for (const c of cls) classes.add(c); el.className = [...classes].join(" "); },
          contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => { el.attributes[k] = v; },
        addEventListener: () => {},
        children: [],
        append: (...nodes) => {
          for (const node of nodes) {
            detach(node);
            node.parentElement = el;
            el.children.push(node);
          }
        },
        replaceChildren: (...nodes) => {
          for (const old of el.children) old.parentElement = null;
          el.children = [];
          for (const node of nodes) {
            detach(node);
            node.parentElement = el;
            el.children.push(node);
          }
        },
        insertBefore: (node, ref) => {
          detach(node);
          node.parentElement = el;
          const i = el.children.indexOf(ref);
          if (i >= 0) el.children.splice(i, 0, node);
          else el.children.push(node);
        },
        querySelector: (sel) => {
          if (sel.includes(".kr-tb-menu")) {
            const group = el.children.find((c) => c.className.includes("kr-tb-group"));
            return group?.children.find((c) => c.className.includes("kr-tb-menu")) ?? null;
          }
          return null;
        },
        querySelectorAll: (sel) => {
          if (sel === "button") return el.children.filter((c) => c.tagName === "BUTTON");
          return [];
        },
      };
      return el;
    };

    const prevDoc = (globalThis as { document?: unknown }).document;
    (globalThis as { document: unknown }).document = {
      createElement: (tag: string) => makeEl(tag),
    };
    try {
      const mkBtn = (text: string, tbGroup: string) => {
        const b = makeEl("button");
        b.textContent = text;
        b.dataset.tbGroup = tbGroup;
        return b;
      };
      const toolbar = makeEl("div");
      const bExp = mkBtn("Sádde olggos…", "primary");
      const bRev = mkBtn("Čađačájehus", "visible");
      const bCull = mkBtn("Unrelated text", "cull");
      const bNeg = mkBtn("Unrelated text", "negative");
      const bBatch = mkBtn("Unrelated text", "batch");
      const bOrg = mkBtn("Unrelated text", "org");
      toolbar.append(bExp, bRev, bCull, bNeg, bBatch, bOrg);

      processToolbar(toolbar as unknown as HTMLElement);

      expect(bExp.classList.contains("kr-tb-primary")).toBe(true);
      expect(toolbar.children).toContain(bExp);
      expect(toolbar.children).toContain(bRev);
      expect(toolbar.children).not.toContain(bCull);

      const menu = toolbar.querySelector(".kr-tb-menu")!;
      expect(menu).not.toBeNull();
      const texts = menu.children.map((c) => (c.className === "kr-tb-section" ? `[SEC:${c.textContent}]` : c.dataset.tbGroup));
      expect(texts).toEqual([
        `[SEC:${t("tb.sec.selection")}]`,
        "cull",
        `[SEC:${t("tb.sec.negative")}]`,
        "negative",
        `[SEC:${t("tb.sec.tools")}]`,
        "batch",
        "org",
      ]);
    } finally {
      (globalThis as { document?: unknown }).document = prevDoc;
    }
  });
});
