import { describe, expect, it } from "vitest";
import {
  autoDistribute,
  buildScribusSla,
  computeSpineMm,
  emptyPlan,
  placePhoto,
  placedIds,
  planToPageList,
  removeFromPlan,
  sanitizePlan,
  setPageTemplate,
} from "./bookPlanner";

describe("bookPlanner – lysbord og bokplan", () => {
  it("places photos on pages, moves them between pages and back to the table", () => {
    const p = emptyPlan(2);
    expect(placePhoto(p, 1, { zone: "front" })).toBe(true);
    expect(placePhoto(p, 2, { zone: "left", spread: 0 })).toBe(true);
    expect(placePhoto(p, 2, { zone: "right", spread: 1 })).toBe(true);
    expect(p.spreads[0]!.left).toEqual([]);
    expect(p.spreads[1]!.right).toEqual([2]);
    placePhoto(p, 2, { zone: "table" });
    expect(placedIds(p).has(2)).toBe(false);
    expect(placedIds(p).has(1)).toBe(true);
  });

  it("a photo across the spine replaces the two pages and keeps unique placement", () => {
    const p = emptyPlan(1);
    placePhoto(p, 1, { zone: "left", spread: 0 });
    placePhoto(p, 2, { zone: "right", spread: 0 });
    placePhoto(p, 3, { zone: "span", spread: 0 });
    expect(p.spreads[0]).toMatchObject({ left: [], right: [], span: 3 });
    const pages = planToPageList(p);
    expect(pages.map((x) => x.kind)).toEqual(["front", "inner", "inner", "back"]);
    expect(pages[1]).toMatchObject({ spanPhoto: 3, spanSide: "left", number: 1 });
    expect(pages[2]).toMatchObject({ spanPhoto: 3, spanSide: "right", number: 2 });
  });

  it("respects template capacity and rolls back when a page is full", () => {
    const p = emptyPlan(1);
    const cap = (tpl: string | undefined) => (tpl === "full" ? 1 : 4);
    setPageTemplate(p, { zone: "left", spread: 0 }, "full", cap);
    expect(placePhoto(p, 1, { zone: "left", spread: 0 }, cap)).toBe(true);
    expect(placePhoto(p, 2, { zone: "right", spread: 0 }, cap)).toBe(true);
    // Fullt: bilde 2 skal bli liggende der det var.
    expect(placePhoto(p, 2, { zone: "left", spread: 0 }, cap)).toBe(false);
    expect(p.spreads[0]!.right).toEqual([2]);
    // Bytt til en mal med plass til færre bilder: overskudd går til lysbordet.
    placePhoto(p, 3, { zone: "right", spread: 0 }, cap);
    expect(setPageTemplate(p, { zone: "right", spread: 0 }, "full", cap)).toBe(1);
    expect(p.spreads[0]!.right).toEqual([2]);
  });

  it("auto-distributes loose photos one per page and adds spreads as needed", () => {
    const p = emptyPlan(1);
    const n = autoDistribute(p, [1, 2, 3, 4, 5, 6], 1);
    expect(n).toBe(6);
    expect(p.front).toEqual([1]);
    expect(p.spreads.length).toBe(3);
    removeFromPlan(p, 4);
    expect(placedIds(p).size).toBe(5);
  });

  it("computes a plausible spine width for soft and hard covers", () => {
    expect(computeSpineMm(40, "silk170", "soft")).toBe(3.5);
    expect(computeSpineMm(40, "silk170", "hard")).toBeGreaterThan(computeSpineMm(40, "silk170", "soft"));
  });

  it("sanitizes stored plans and drops duplicates", () => {
    const p = sanitizePlan({ front: [1, 1], spreads: [{ left: [1, 2], right: [3], span: 9, leftTpl: "full" }], settings: { cover: "hard", sharpening: "high" } });
    expect(p?.front).toEqual([1]);
    expect(p?.spreads[0]!.left).toEqual([2]);
    expect(p?.spreads[0]!.leftTpl).toBe("full");
    expect(p?.settings?.cover).toBe("hard");
    expect(p?.settings?.sharpening).toBe("high");
  });

  it("builds a Scribus document with one page per book page and image frames", () => {
    const p = emptyPlan(1);
    placePhoto(p, 1, { zone: "front" });
    placePhoto(p, 2, { zone: "span", spread: 0 });
    const sla = buildScribusSla(planToPageList(p), (id) => `bilder/${id}.jpg`, 210, 297, "Test & bok");
    expect(sla).toContain("<SCRIBUSUTF8NEW");
    expect(sla).toContain('ANZPAGES="4"');
    expect((sla.match(/<PAGE /g) ?? []).length).toBe(4);
    expect(sla).toContain('PFILE="bilder/1.jpg"');
    // Bildet over ryggen: to rammer, hver to sider bred.
    expect((sla.match(/PFILE="bilder\/2.jpg"/g) ?? []).length).toBe(2);
    expect(sla).toContain("Test &amp; bok");
  });
});
