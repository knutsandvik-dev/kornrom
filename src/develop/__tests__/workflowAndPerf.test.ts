import { describe, expect, it, vi } from "vitest";

vi.mock("../editedThumbs", () => ({ editedThumbs: { invalidate: () => {}, mark: () => {}, ensure: async () => {} } }));
vi.mock("../settingsClipboard.css", () => ({}));
vi.mock("../workflowLayout.css", () => ({}));

import { computeAutoTone } from "../autoTone";
import { CROP_ASPECTS, fitAspectInRect } from "../cropAspects";
import { HSL_CHANNELS, HSL_COLORS, HSL_SLIDERS } from "../hsl";
import { cloneDefaults, cloneSettings, fromSidecar, SLIDER_GROUPS, toSidecar } from "../settings";
import { COPY_GROUPS, extractGroups, mergePatch } from "../settingsClipboard";
import { routeWorkflowSection, WORKFLOW_SIMPLE_GROUPS } from "../workflowLayout";
import { inferColorModeFromRoll } from "../../negative/negativeRollMode";

function encodeF16(val: number): number {
  if (val <= 0) return 0;
  const f32 = new Float32Array([val]);
  const u32 = new Uint32Array(f32.buffer)[0]!;
  const sign = (u32 >>> 16) & 0x8000;
  const exp = ((u32 >>> 23) & 0xff) - 127 + 15;
  const mant = (u32 >>> 13) & 0x03ff;
  if (exp <= 0) return sign;
  if (exp >= 31) return sign | 0x7c00;
  return sign | (exp << 10) | mant;
}

function makeSyntheticImage(w: number, h: number) {
  const data = new Uint16Array(w * h * 4);
  const f1 = encodeF16(0.12);
  const f2 = encodeF16(0.28);
  const f3 = encodeF16(0.65);
  const one = encodeF16(1.0);
  const step = Math.max(1, Math.floor(Math.sqrt((w * h) / 16000)));
  for (let y = 0; y < h; y += step) {
    for (let x = 0; x < w; x += step) {
      const i = (y * w + x) * 4;
      const v = ((x + y) & 3) === 0 ? f1 : ((x + y) & 3) === 1 ? f2 : f3;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = one;
    }
  }
  return { width: w, height: h, data, sourceIsRaw: true };
}

describe("arbeidsflyt", () => {
  it("plasserer alle 17 redigeringsseksjoner i riktig gruppe uten usorterte rester", () => {
    const expected: Record<string, string> = {
      Presets: "film",
      "Beskjær og rett opp": "geometry",
      Hvitbalanse: "basic",
      Tone: "basic",
      Kurve: "basic",
      Farge: "basic",
      "HSL-farger": "basic",
      "Lokale justeringer": "local",
      "RAW-fremkalling": "raw",
      Objektivkorrigering: "raw",
      Detalj: "detail",
      "Splitt-toning": "film",
      Filmsimulering: "film",
      "Fargeprofil (LUT)": "film",
      Halation: "film",
      Vignett: "film",
      Korn: "film",
    };

    const titles = ["Presets", ...SLIDER_GROUPS.map((g) => g.title)];
    expect(titles.length).toBe(17);
    for (const title of titles) {
      const group = routeWorkflowSection(title);
      expect(group, `${title} skal ikke havne i Flere verktøy`).not.toBe("other");
      expect(group, `feil gruppe for ${title}`).toBe(expected[title]);
    }
    expect(WORKFLOW_SIMPLE_GROUPS.has("basic")).toBe(true);
    expect(WORKFLOW_SIMPLE_GROUPS.has("film")).toBe(true);
    expect(WORKFLOW_SIMPLE_GROUPS.has("geometry")).toBe(true);
    expect(WORKFLOW_SIMPLE_GROUPS.has("raw")).toBe(false);
  });

  it("holder kompakt HSL-filtrering konsistent (3 glidere for én farge, 8 for Alle)", () => {
    expect(HSL_COLORS).toHaveLength(8);
    expect(HSL_CHANNELS).toHaveLength(3);
    expect(HSL_SLIDERS).toHaveLength(24);

    const singleOrange = HSL_SLIDERS.filter((s) => `slider-${s.key}`.startsWith("slider-hslOrange"));
    const allSat = HSL_SLIDERS.filter((s) => `slider-${s.key}`.endsWith("Sat"));
    expect(singleOrange).toHaveLength(3);
    expect(allSat).toHaveLength(8);
  });

  it("bevarer rene COPY_GROUPS, filmrull-arv og beskjæringsformater", () => {
    const ids = new Set(COPY_GROUPS.map((g) => g.id));
    expect(ids.has("film")).toBe(true);
    expect(ids.has("lut")).toBe(true);
    expect(ids.has("hsl")).toBe(true);
    expect(ids.has("negGpu")).toBe(false);

    expect(inferColorModeFromRoll("B&W")).toBe("bw");
    expect(inferColorModeFromRoll("E-6")).toBe("slide");
    expect(inferColorModeFromRoll("C-41")).toBeNull();

    expect(CROP_ASPECTS.some((a) => /xpan/i.test(a.label))).toBe(true);
    expect(CROP_ASPECTS.some((a) => /4[×x]5/i.test(a.label))).toBe(true);
    expect(CROP_ASPECTS.some((a) => /8[×x]10/i.test(a.label))).toBe(true);
    const rect = fitAspectInRect({ x: 0, y: 0, w: 1, h: 1 }, 3, 2, 65 / 24);
    expect(rect.w).toBeGreaterThan(0);
    expect(rect.h).toBeGreaterThan(0);
  });
});

describe("ytelsesbudsjett", () => {
  it("beregner Auto-tone raskt på forhåndsvisning og 24 MP", () => {
    const preview = makeSyntheticImage(2560, 1707);
    expect(computeAutoTone(preview)).not.toBeNull();
    const t0 = performance.now();
    for (let i = 0; i < 40; i++) computeAutoTone(preview);
    const previewMs = (performance.now() - t0) / 40;
    expect(previewMs, `Auto-tone 2560×1707: ${previewMs.toFixed(2)} ms/bilde`).toBeLessThan(10);

    const full = makeSyntheticImage(6000, 4000);
    expect(computeAutoTone(full)).not.toBeNull();
    const t1 = performance.now();
    for (let i = 0; i < 20; i++) computeAutoTone(full);
    const fullMs = (performance.now() - t1) / 20;
    expect(fullMs, `Auto-tone 24 MP: ${fullMs.toFixed(2)} ms/bilde`).toBeLessThan(15);
  });

  it("serialiserer sidecars, kopierer batch-innstillinger og kloner raskt", () => {
    const sample = cloneDefaults();
    sample.exposure = 0.7;
    sample.contrast = 12;
    sample.filmStock = "portra400";
    sample.filmStrength = 75;
    sample.spotHeals = [{ x: 0.2, y: 0.3, r: 0.01 }, { x: 0.6, y: 0.7, r: 0.02, x2: 0.65, y2: 0.72 }];

    const tSer = performance.now();
    let json = "";
    for (let i = 0; i < 500; i++) {
      json = toSidecar(sample);
      fromSidecar(json);
    }
    const serMs = performance.now() - tSer;
    expect(serMs, `500 sidecar-rundeturer: ${serMs.toFixed(1)} ms`).toBeLessThan(200);
    expect(json.length).toBeLessThan(4096);

    const defaultIds = COPY_GROUPS.filter((g) => g.defaultOn).map((g) => g.id);
    const targets = Array.from({ length: 500 }, () => cloneSettings(sample));
    const tBatch = performance.now();
    const patch = extractGroups(sample, defaultIds);
    for (let i = 0; i < 500; i++) {
      mergePatch(targets[i]!, patch, { w: 6000, h: 4000 });
    }
    const batchMs = performance.now() - tBatch;
    expect(batchMs, `500 batch-innliminger: ${batchMs.toFixed(1)} ms`).toBeLessThan(150);

    const tClone = performance.now();
    for (let i = 0; i < 1000; i++) cloneSettings(sample);
    const cloneMs = performance.now() - tClone;
    expect(cloneMs, `1000 kloninger: ${cloneMs.toFixed(1)} ms`).toBeLessThan(100);
  });
});
