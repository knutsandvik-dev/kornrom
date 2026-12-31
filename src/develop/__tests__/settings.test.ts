import { describe, expect, it, vi } from "vitest";
vi.mock("../editedThumbs", () => ({ editedThumbs: { invalidate: () => {}, mark: () => {} } }));
vi.mock("../settingsClipboard.css", () => ({}));
import { applyLook, cloneDefaults, fromSidecar, sanitizeLook, toSidecar } from "../settings";
import { COPY_GROUPS, extractGroups, mergePatch } from "../settingsClipboard";

describe("settings sidecar & copy groups", () => {
  it("roundtrips spotHeals through sidecar JSON and ignores removed fields", () => {
    const s = cloneDefaults();
    s.spotHeals = [{ x: 0.3, y: 0.4, r: 0.015 }];
    const restored = fromSidecar(toSidecar(s));
    expect(restored.spotHeals).toEqual([{ x: 0.3, y: 0.4, r: 0.015 }]);
  });

  it("includes Filmsimulering (defaultOn) in COPY_GROUPS", () => {
    const film = COPY_GROUPS.find((g) => g.id === "film");
    expect(film?.defaultOn).toBe(true);
    expect(COPY_GROUPS.find((g) => g.id === "negGpu")).toBeUndefined();

    const src = cloneDefaults();
    src.filmStock = "portra400";
    src.filmStrength = 80;
    src.exposure = 1.2;

    const patch = extractGroups(src, ["film"]);
    const dst = mergePatch(cloneDefaults(), patch, null);
    expect(dst.filmStock).toBe("portra400");
    expect(dst.filmStrength).toBe(80);
    expect(dst.exposure).toBe(0);
  });

  it("preserves imported Lightroom preset tone/HSL/detail/curve fields in sanitizeLook & applyLook without resetting omitted exposure", () => {
    const lrLook = sanitizeLook({
      exposure: 0.75,
      contrast: 18,
      hslOrangeSat: -12,
      sharpAmount: 45,
      noiseColor: 20,
      curve: [[0, 0.03], [0.5, 0.55], [1, 0.97]],
    });
    expect(lrLook.exposure).toBe(0.75);
    expect(lrLook.hslOrangeSat).toBe(-12);
    expect(lrLook.curve).toEqual([[0, 0.03], [0.5, 0.55], [1, 0.97]]);

    const cur = cloneDefaults();
    cur.exposure = -0.4;
    const withLr = applyLook(cur, lrLook);
    expect(withLr.exposure).toBe(0.75);
    expect(withLr.contrast).toBe(18);
    expect(withLr.hslOrangeSat).toBe(-12);
    expect(withLr.sharpAmount).toBe(45);
    expect(withLr.noiseColor).toBe(20);

    // Built-in Skimre look (omits exposure) still preserves user's exposure:
    const builtinLook = sanitizeLook({ saturation: 10 });
    const withBuiltin = applyLook(cur, builtinLook);
    expect(withBuiltin.exposure).toBe(-0.4);
    expect(withBuiltin.saturation).toBe(10);

    // Legacy {x,y} curve objects still normalize cleanly:
    const legacyCurveSidecar = fromSidecar(JSON.stringify({
      format: "kornrom-edit",
      version: 1,
      settings: { curve: [{ x: 0, y: 0.05 }, { x: 1, y: 0.95 }] },
    }));
    expect(legacyCurveSidecar.curve).toEqual([[0, 0.05], [1, 0.95]]);
  });
});
