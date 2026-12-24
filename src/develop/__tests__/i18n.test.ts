import { describe, expect, it, vi } from "vitest";
vi.mock("../workflowLayout.css", () => ({}));

import { DICTS, t, type I18nKey } from "../../i18n";
import { routeWorkflowSection } from "../workflowLayout";

describe("i18n", () => {
  it("has complete non-empty English and Northern Sami translations for every Norwegian key", () => {
    const nbKeys = Object.keys(DICTS.nb) as I18nKey[];
    expect(nbKeys.length).toBeGreaterThan(80);
    const placeholderRe = /\{[a-zA-Z0-9_]+\}/g;
    for (const key of nbKeys) {
      const nbVal = DICTS.nb[key] ?? "";
      const enVal = DICTS.en[key] ?? "";
      const seVal = DICTS.se[key] ?? "";
      expect(nbVal.trim().length, `nb:${key} mangler`).toBeGreaterThan(0);
      expect(enVal.trim().length, `en:${key} mangler`).toBeGreaterThan(0);
      expect(seVal.trim().length, `se:${key} mangler`).toBeGreaterThan(0);
      const nbPh = (nbVal.match(placeholderRe) ?? []).sort();
      const sePh = (seVal.match(placeholderRe) ?? []).sort();
      expect(sePh, `se:${key} placeholders`).toEqual(nbPh);
    }
  });

  it("interpolates placeholders cleanly", () => {
    expect(t("settings.subfolder.example", { path: "2026/261223/IMG_0001.RAF" }, "en")).toContain("2026/261223/IMG_0001.RAF");
    expect(t("settings.subfolder.example", { path: "2026/261223/IMG_0001.RAF" }, "nb")).toContain("Eksempel: 2026/261223/IMG_0001.RAF");
    expect(t("settings.subfolder.example", { path: "2026/261223/IMG_0001.RAF" }, "se")).toContain("2026/261223/IMG_0001.RAF");
  });

  it("routes all 17 develop sections identically in Norwegian, English and Northern Sami", () => {
    const pairs: Array<[I18nKey, string]> = [
      ["dev.group.presets", "film"],
      ["dev.group.crop", "geometry"],
      ["dev.group.wb", "basic"],
      ["dev.group.tone", "basic"],
      ["dev.group.curve", "basic"],
      ["dev.group.color", "basic"],
      ["dev.group.hsl", "basic"],
      ["dev.group.local", "local"],
      ["dev.group.raw", "raw"],
      ["dev.group.lens", "raw"],
      ["dev.group.detail", "detail"],
      ["dev.group.split", "film"],
      ["dev.group.film", "film"],
      ["dev.group.lut", "film"],
      ["dev.group.halation", "film"],
      ["dev.group.vignette", "film"],
      ["dev.group.grain", "film"],
    ];
    for (const [key, expected] of pairs) {
      expect(routeWorkflowSection(t(key, undefined, "nb")), `nb:${key}`).toBe(expected);
      expect(routeWorkflowSection(t(key, undefined, "en")), `en:${key}`).toBe(expected);
      expect(routeWorkflowSection(t(key, undefined, "se")), `se:${key}`).toBe(expected);
    }
  });
});
