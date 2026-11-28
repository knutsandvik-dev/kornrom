// Tolker binær forhåndsvisning fra backend («KRP1»-format, se src-tauri/src/develop/preview.rs).

export interface PreviewImage {
  width: number;
  height: number;
  /** Kilden er RAW (scene-lineær). */
  sourceIsRaw: boolean;
  /** RGBA half-float (f16) som rå 16-bits mønstre – rett inn i texImage2D(HALF_FLOAT). */
  data: Uint16Array;
}

const HEADER_LEN = 16;
const FLAG_RAW = 1;

export function parsePreview(buf: ArrayBuffer): PreviewImage {
  if (buf.byteLength < HEADER_LEN) throw new Error("Ugyldig forhåndsvisning (for kort)");
  const view = new DataView(buf);
  const magic = String.fromCharCode(view.getUint8(0), view.getUint8(1), view.getUint8(2), view.getUint8(3));
  if (magic !== "KRP1") throw new Error(`Ugyldig forhåndsvisning (format «${magic}»)`);
  const width = view.getUint32(4, true);
  const height = view.getUint32(8, true);
  const flags = view.getUint32(12, true);
  const expected = HEADER_LEN + width * height * 8;
  if (width === 0 || height === 0 || buf.byteLength !== expected) {
    throw new Error(`Ugyldig forhåndsvisning (${width}×${height}, ${buf.byteLength} byte)`);
  }
  return {
    width,
    height,
    sourceIsRaw: (flags & FLAG_RAW) !== 0,
    data: new Uint16Array(buf, HEADER_LEN, width * height * 4),
  };
}
