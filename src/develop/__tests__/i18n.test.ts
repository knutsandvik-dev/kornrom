import { describe, expect, it, vi } from "vitest";
vi.mock("../workflowLayout.css", () => ({}));

import { DICTS, t, type I18nKey } from "../../i18n";
import { routeWorkflowSection } from "../workflowLayout";

describe("i18n", () => {
  it("has complete non-empty English translations for every Norwegian key", () => {
    const nbKeys = Object.keys(DICTS.nb) as I18nKey[];
    expect(nbKeys.length).toBeGreaterThan(80);
    for (const key of nbKeys) {
      expect(DICTS.nb[key]?.trim().length ?? 0, `nb:${key} mangler`).toBeGreaterThan(0);
      expect(DICTS.en[key]?.trim().length ?? 0, `en:${key} mangler`).toBeGreaterThan(0);
    }
  });

  it("includes Northern Sami translations for core navigation, onboarding and help", () => {
    const core: I18nKey[] = [
      "mode.library", "mode.develop", "mode.negative", "ss.btn", "help.btn",
      "tour.s1.title", "tour.s2.title", "tour.s3.title", "tour.s4.title", "tour.s5.title",
      "tour.dontShow", "tour.start", "tour.slogan1", "tour.slogan2",
    ];
    for (const key of core) {
      expect(DICTS.se[key]?.trim().length ?? 0, `se:${key} mangler`).toBeGreaterThan(0);
    }
  });

  it("interpolates placeholders cleanly", () => {
    expect(t("settings.subfolder.example", { path: "2026/261223/IMG_0001.RAF" }, "en")).toContain("2026/261223/IMG_0001.RAF");
    expect(t("settings.subfolder.example", { path: "2026/261223/IMG_0001.RAF" }, "nb")).toContain("Eksempel: 2026/261223/IMG_0001.RAF");
  });

  it("routes all 17 develop sections identically in both Norwegian and English", () => {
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
    }
  });
});
