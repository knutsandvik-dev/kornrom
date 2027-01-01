// Pure offline ISO/IEC 18004 QR Code Model 2 generator (Byte mode, ECC Level M, Versions 1..8).

export interface QrMatrix {
  size: number;
  /** Row-major boolean array (`true` = dark module). */
  modules: boolean[];
}

// Capacity & EC table for Versions 1..8 at Error Correction Level M:
// [totalCodewords, ecCodewordsPerBlock, numBlocksGroup1, dataCwGroup1, numBlocksGroup2, dataCwGroup2]
const EC_TABLE_M: readonly (readonly [number, number, number, number, number, number])[] = [
  [0, 0, 0, 0, 0, 0], // unused 0
  [26, 10, 1, 16, 0, 0], // V1: 16 data cw (14 byte payload)
  [44, 16, 1, 28, 0, 0], // V2: 28 data cw (26 byte payload)
  [70, 26, 1, 44, 0, 0], // V3: 44 data cw (42 byte payload)
  [100, 18, 2, 32, 0, 0], // V4: 64 data cw (62 byte payload)
  [134, 24, 2, 43, 0, 0], // V5: 86 data cw (84 byte payload)
  [172, 16, 4, 27, 0, 0], // V6: 108 data cw (106 byte payload)
  [196, 18, 4, 31, 0, 0], // V7: 124 data cw (122 byte payload)
  [242, 22, 2, 38, 2, 39], // V8: 154 data cw (152 byte payload)
];

const ALIGN_POS: readonly (readonly number[])[] = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255]!;
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a]! + GF_LOG[b]!]!;
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i]!;
    for (let j = 0; j < poly.length; j++) {
      next[j] = (next[j] ?? 0) ^ poly[j]!;
      next[j + 1] = (next[j + 1] ?? 0) ^ gfMul(poly[j]!, root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data: Uint8Array, ecCount: number): Uint8Array {
  const gen = rsGeneratorPoly(ecCount);
  const res = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i]! ^ res[0]!;
    res.copyWithin(0, 1);
    res[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j++) {
        res[j] = res[j]! ^ gfMul(gen[j + 1]!, factor);
      }
    }
  }
  return res;
}

function bchFormatBits(mask: number): number {
  // ECC Level M = 0b00
  const data = (0b00 << 3) | (mask & 7);
  let rem = data << 10;
  const gen = 0x537;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= gen << (i - 10);
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function bchVersionBits(version: number): number {
  let rem = version << 12;
  const gen = 0x1f25;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= gen << (i - 12);
  }
  return (version << 12) | rem;
}

export function encodeQrMatrix(text: string): QrMatrix {
  const bytes = new TextEncoder().encode(text.trim() || "https://skimre.photo");
  let version = 0;
  for (let v = 1; v <= 8; v++) {
    const row = EC_TABLE_M[v]!;
    const dataCw = row[2] * row[3] + row[4] * row[5];
    // 4 bits mode + 8 bits len (for V1..9) + 8*bytes.length <= dataCw*8
    if (12 + bytes.length * 8 <= dataCw * 8) {
      version = v;
      break;
    }
  }
  if (version === 0) {
    throw new Error("QR URL too long (max 152 bytes)");
  }

  const [, ecPerBlock, b1, d1, b2, d2] = EC_TABLE_M[version]!;
  const totalDataCw = b1 * d1 + b2 * d2;

  // Build bit stream
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);
  const maxBits = totalDataCw * 8;
  const term = Math.min(4, maxBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);
  const dataCw = new Uint8Array(totalDataCw);
  for (let i = 0; i < bits.length / 8; i++) {
    let v = 0;
    for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b]!;
    dataCw[i] = v;
  }
  let padIdx = 0;
  for (let i = bits.length / 8; i < totalDataCw; i++) {
    dataCw[i] = padIdx % 2 === 0 ? 0xec : 0x11;
    padIdx++;
  }

  // Split blocks & compute RS EC
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let off = 0;
  for (let i = 0; i < b1; i++) {
    const blk = dataCw.subarray(off, off + d1);
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ecPerBlock));
    off += d1;
  }
  for (let i = 0; i < b2; i++) {
    const blk = dataCw.subarray(off, off + d2);
    dataBlocks.push(blk);
    ecBlocks.push(rsComputeEc(blk, ecPerBlock));
    off += d2;
  }

  // Interleave
  const finalBytes: number[] = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) finalBytes.push(blk[i]!);
    }
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const ec of ecBlocks) finalBytes.push(ec[i]!);
  }

  const size = version * 4 + 17;
  const isFunc = new Uint8Array(size * size);
  const baseModules = new Uint8Array(size * size);
  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    isFunc[r * size + c] = 1;
    baseModules[r * size + c] = dark ? 1 : 0;
  };

  const drawFinder = (r0: number, c0: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = r0 + dr;
        const c = c0 + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inInner = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inInner));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment
  const align = ALIGN_POS[version]!;
  for (const ar of align) {
    for (const ac of align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.abs(dr) === 2 || Math.abs(dc) === 2 || (dr === 0 && dc === 0);
          setFunc(ar + dr, ac + dc, dark);
        }
      }
    }
  }

  // Dark module & format placeholders
  setFunc(4 * version + 9, 8, true);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      setFunc(8, i, false);
      setFunc(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
    if (i < 7) setFunc(size - 1 - i, 8, false);
  }

  // Version info (V7+)
  if (version >= 7) {
    const vbits = bchVersionBits(version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vbits >> i) & 1) === 1;
      const r = Math.floor(i / 3);
      const c = size - 11 + (i % 3);
      setFunc(r, c, dark);
      setFunc(c, r, dark);
    }
  }

  // Place data bits in zig-zag
  let bitIdx = 0;
  const totalBits = finalBytes.length * 8;
  let upward = true;
  for (let col = size - 1; col >= 1; col -= 2) {
    if (col === 6) col = 5;
    for (let i = 0; i < size; i++) {
      const r = upward ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (!isFunc[r * size + c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((finalBytes[bitIdx >> 3]! >> (7 - (bitIdx & 7))) & 1) === 1;
          }
          baseModules[r * size + c] = dark ? 1 : 0;
          bitIdx++;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks
  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestGrid = baseModules;

  for (let mask = 0; mask < 8; mask++) {
    const g = baseModules.slice();
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (isFunc[r * size + c]) continue;
        let inv = false;
        switch (mask) {
          case 0: inv = (r + c) % 2 === 0; break;
          case 1: inv = r % 2 === 0; break;
          case 2: inv = c % 3 === 0; break;
          case 3: inv = (r + c) % 3 === 0; break;
          case 4: inv = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; break;
          case 5: inv = ((r * c) % 2) + ((r * c) % 3) === 0; break;
          case 6: inv = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; break;
          case 7: inv = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; break;
        }
        if (inv) g[r * size + c] ^= 1;
      }
    }
    // Write format info
    const fbits = bchFormatBits(mask);
    for (let i = 0; i < 15; i++) {
      const dark = ((fbits >> i) & 1) === 1 ? 1 : 0;
      if (i < 6) g[i * size + 8] = dark;
      else if (i < 8) g[(i + 1) * size + 8] = dark;
      else g[(size - 15 + i) * size + 8] = dark;

      if (i < 8) g[8 * size + (size - 1 - i)] = dark;
      else if (i < 9) g[8 * size + 7] = dark;
      else g[8 * size + (14 - i)] = dark;
    }

    const pen = penaltyScore(g, size);
    if (pen < bestPenalty) {
      bestPenalty = pen;
      bestMask = mask;
      bestGrid = g;
    }
  }
  void bestMask;

  return {
    size,
    modules: Array.from(bestGrid, (v) => v === 1),
  };
}

function penaltyScore(g: Uint8Array, size: number): number {
  let score = 0;
  // Rule 1: 5+ consecutive same-color modules
  for (let r = 0; r < size; r++) {
    let run = 1;
    for (let c = 1; c < size; c++) {
      if (g[r * size + c] === g[r * size + c - 1]) run++;
      else { if (run >= 5) score += run - 2; run = 1; }
    }
    if (run >= 5) score += run - 2;
  }
  for (let c = 0; c < size; c++) {
    let run = 1;
    for (let r = 1; r < size; r++) {
      if (g[r * size + c] === g[(r - 1) * size + c]) run++;
      else { if (run >= 5) score += run - 2; run = 1; }
    }
    if (run >= 5) score += run - 2;
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = g[r * size + c];
      if (v === g[r * size + c + 1] && v === g[(r + 1) * size + c] && v === g[(r + 1) * size + c + 1]) {
        score += 3;
      }
    }
  }
  // Rule 4: dark ratio
  let dark = 0;
  for (let i = 0; i < g.length; i++) dark += g[i]!;
  const pct = (dark * 100) / (size * size);
  score += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return score;
}
