import { describe, expect, it, vi } from "vitest";
vi.mock("../editedThumbs", () => ({ editedThumbs: { invalidate: () => {}, mark: () => {} } }));
vi.mock("../settingsClipboard.css", () => ({}));
import { cloneDefaults, fromSidecar, toSidecar } from "../settings";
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
});
