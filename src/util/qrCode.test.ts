import { describe, expect, it } from "vitest";
import { encodeQrMatrix } from "./qrCode";

describe("qrCode offline ISO/IEC 18004 encoder", () => {
  it("encodes short URLs into Version 2 (25x25) with valid finder patterns", () => {
    const qr = encodeQrMatrix("https://skimre.photo");
    expect(qr.size).toBe(25);
    expect(qr.modules.length).toBe(625);
    // Top-left finder corners (0,0) and (6,6) must be dark, (1,1) light, (3,3) dark
    expect(qr.modules[0]).toBe(true);
    expect(qr.modules[1 * 25 + 1]).toBe(false);
    expect(qr.modules[3 * 25 + 3]).toBe(true);
    // Separator around finder at (7,0..7) must be light
    for (let c = 0; c < 8; c++) expect(qr.modules[7 * 25 + c]).toBe(false);
  });

  it("scales up to larger versions for longer URLs", () => {
    const qr = encodeQrMatrix("https://skimre.photo/gallery/summer-2026-portra-400-oslo-fjord-collection");
    expect(qr.size).toBeGreaterThanOrEqual(37);
    expect(qr.modules.length).toBe(qr.size * qr.size);
  });
});
