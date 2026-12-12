// Kornrom – filmsimulering: leser og bruker M-Film/spektrafilm-tabeller (.tab)
// Format: 33 x 33 x 33 RGB, 8 bit, rød endres raskest (indeks = (b*33 + g)*33 + r).
// Inn: Cineon-kodet lineær sRGB/Rec.709 (0.18 = mellomgrå). Ut: sRGB for skjerm, 8 bit.
// Tabellene: Derived from spektrafilm by Andrea Volpato, https://github.com/andreavolpato/spektrafilm,
// licensed CC BY-SA 4.0. Modified by the M-Film project.

export const GRID = 33;
const N = GRID;
const TAB_BYTES = N * N * N * 3; // 107 811
const CIN_BLACK = Math.pow(10, ((95 - 685) * 0.002) / 0.6);

export interface FilmLut {
  name: string;
  data: Uint8Array;
}

export const FILM_STOCKS = [
  { key: "portra400", label: "Kodak Portra 400" },
  { key: "gold200", label: "Kodak Gold 200" },
  { key: "ektar100", label: "Kodak Ektar 100" },
] as const;

export function parseTab(name: string, buf: ArrayBuffer): FilmLut {
  let bytes = new Uint8Array(buf);
  if (bytes.length === TAB_BYTES + 8) bytes = bytes.subarray(8); // LOOKnn.LUT med 8-byte header
  if (bytes.length !== TAB_BYTES) {
    throw new Error(`${name}: forventet ${TAB_BYTES} byte, fikk ${bytes.length}`);
  }
  return { name, data: bytes };
}

export async function loadFilmLut(key: string, base = "/filmsim/"): Promise<FilmLut> {
  const res = await fetch(`${base}${key}.tab`);
  if (!res.ok) throw new Error(`Fant ikke ${base}${key}.tab (${res.status})`);
  return parseTab(key, await res.arrayBuffer());
}

/** Scene-lineær -> Cineon-kode 0..1, som M-Film lut.py encode(..., "cineon"). */
export function linearToCineon(lin: number): number {
  const x = Math.max(lin, 0) * (1 - CIN_BLACK) + CIN_BLACK;
  return (685 + 300 * Math.log10(x)) / 1023;
}

/** Tetraedrisk oppslag. r, g, b er Cineon-kode 0..1. Skriver 0..255 til out[o..o+2]. */
export function sampleTetra(
  lut: FilmLut, r: number, g: number, b: number, out: Uint8ClampedArray, o: number,
): void {
  const d = lut.data;
  const fr = Math.min(Math.max(r, 0), 1) * (N - 1);
  const fg = Math.min(Math.max(g, 0), 1) * (N - 1);
  const fb = Math.min(Math.max(b, 0), 1) * (N - 1);
  const ir = Math.min(Math.floor(fr), N - 2);
  const ig = Math.min(Math.floor(fg), N - 2);
  const ib = Math.min(Math.floor(fb), N - 2);
  const dr = fr - ir, dg = fg - ig, db = fb - ib;

  const SR = 3, SG = N * 3, SB = N * N * 3;
  const c000 = (ib * N + ig) * N * 3 + ir * 3;
  const c111 = c000 + SR + SG + SB;
  let a: number, b1: number, w0: number, w1: number, w2: number, w3: number;

  if (dr > dg) {
    if (dg > db)      { a = c000 + SR;      b1 = c000 + SR + SG; w0 = 1 - dr; w1 = dr - dg; w2 = dg - db; w3 = db; }
    else if (dr > db) { a = c000 + SR;      b1 = c000 + SR + SB; w0 = 1 - dr; w1 = dr - db; w2 = db - dg; w3 = dg; }
    else              { a = c000 + SB;      b1 = c000 + SR + SB; w0 = 1 - db; w1 = db - dr; w2 = dr - dg; w3 = dg; }
  } else {
    if (db > dg)      { a = c000 + SB;      b1 = c000 + SG + SB; w0 = 1 - db; w1 = db - dg; w2 = dg - dr; w3 = dr; }
    else if (db > dr) { a = c000 + SG;      b1 = c000 + SG + SB; w0 = 1 - dg; w1 = dg - db; w2 = db - dr; w3 = dr; }
    else              { a = c000 + SG;      b1 = c000 + SR + SG; w0 = 1 - dg; w1 = dg - dr; w2 = dr - db; w3 = db; }
  }
  for (let k = 0; k < 3; k++) {
    out[o + k] = w0 * d[c000 + k] + w1 * d[a + k] + w2 * d[b1 + k] + w3 * d[c111 + k] + 0.5;
  }
}

/**
 * Bruker filmtabellen på scene-lineære RGB-data (Float32, 0.18 = mellomgrå).
 * stride = 3 for RGB, 4 for RGBA. Skriver RGBA (8 bit sRGB) til out.
 * M-Film legger bildets gjennomsnitt rundt 0.11; juster med exposureEV.
 */
export function applyFilmLutLinear(
  lut: FilmLut, lin: Float32Array, stride: number, out: Uint8ClampedArray, exposureEV = 0,
): void {
  const gain = Math.pow(2, exposureEV);
  const px = Math.floor(lin.length / stride);
  for (let i = 0, s = 0, o = 0; i < px; i++, s += stride, o += 4) {
    sampleTetra(lut,
      linearToCineon(lin[s] * gain),
      linearToCineon(lin[s + 1] * gain),
      linearToCineon(lin[s + 2] * gain), out, o);
    out[o + 3] = 255;
  }
}

/** Testvei: bruker tabellen direkte på et vanlig sRGB-bilde (ImageData, RGBA 8 bit). */
export function applyFilmLutToImageData(lut: FilmLut, img: ImageData, exposureEV = 0): ImageData {
  const gain = Math.pow(2, exposureEV);
  const map = new Float32Array(256);
  for (let v = 0; v < 256; v++) {
    const c = v / 255;
    const lin = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
    map[v] = linearToCineon(lin * gain);
  }
  const src = img.data;
  const out = new ImageData(img.width, img.height);
  const dst = out.data;
  for (let o = 0; o < src.length; o += 4) {
    sampleTetra(lut, map[src[o]], map[src[o + 1]], map[src[o + 2]], dst, o);
    dst[o + 3] = src[o + 3];
  }
  return out;
}
