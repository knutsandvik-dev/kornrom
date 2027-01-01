// Eksport-rendering: samme shaderpipeline som visningen, men i full oppløsning til en
// offscreen-framebuffer, flis for flis. Pikslene pakkes rett inn i forespørselen til backend:
//
//   [u32 LE: JSON-lengde][JSON-hode (polstret med mellomrom til 8-byte-grense)][RGB-piksler]
//
// Piksler: rad for rad ovenfra, RGB interleaved, 8 bit (u8) eller 16 bit (u16 little-endian).
import type { PassStages, RenderInput } from "../gl/pass";
import { isLensCorrectionActive } from "../gl/passes/lensCorrection";
import { isSpotHealActive } from "../gl/passes/spotHeal";
import { Pipeline, computePrepassPad } from "../gl/pipeline";
import { t } from "../i18n";
import type { LutData } from "./lut";
import { loadFilmTable } from "../filmsim/filmTable";
import type { PreviewImage } from "./previewData";

/** Største lengste side vi ber backend om (begrenses i tillegg av GPU-ens teksturgrense). */
export const MAX_EXPORT_SIZE = 16384;
export const EXPORT_TILE = 2048;
const TILE = EXPORT_TILE;

/**
 * Velger flisstørrelse (standard 2048) slik at et halo-utvidet pre-pass-underrektangel
 * (inkludert eventuell rotasjon i `geometry`) aldri overskrider GPU-ens maks viewport-/teksturstørrelse.
 */
export function computeExportTileSize(
  desiredTile: number,
  maxGpuDim: number,
  input: Pick<RenderInput, "settings" | "pixelScale" | "geometry">,
): number {
  const prepassNeeded = isLensCorrectionActive(input.settings) || isSpotHealActive(input.settings);
  if (!prepassNeeded) {
    return Math.max(128, Math.min(desiredTile, maxGpuDim));
  }
  const pad = computePrepassPad(input.settings, input.pixelScale, 1);
  const gm: readonly number[] = input.geometry ? input.geometry.m : [1, 0, 0, 0, 1, 0];
  const rotExpand = Math.max(
    1,
    Math.abs(gm[0] ?? 1) + Math.abs(gm[1] ?? 0),
    Math.abs(gm[3] ?? 0) + Math.abs(gm[4] ?? 1),
  );
  const maxSafeTile = Math.floor((maxGpuDim - 2 * pad - 4) / rotExpand);
  return Math.max(128, Math.min(desiredTile, maxGpuDim, maxSafeTile));
}

export type ExportFormat = "jpeg" | "tiff" | "png" | "webp" | "avif";

export interface ExportOptions {
  dir: string;
  format: ExportFormat;
  /** JPEG-kvalitet 50–100. */
  quality: number;
  /** Lengste side i piksler. 0 = full oppløsning. */
  maxSize: number;
  /** Fjern EXIF/GPS-metadata ved eksport (personvern). */
  stripMetadata?: boolean;
}

export class ExportCancelled extends Error {
  constructor() {
    super("Eksporten ble avbrutt");
    this.name = "ExportCancelled";
  }
}

export interface RenderBodyOptions {
  /** Felt til JSON-hodet. width/height/bits fylles inn her. */
  header: Record<string, unknown>;
  wantBits: 8 | 16;
  lut: { id: string; data: LutData } | null;
  onProgress(done: number, total: number): void;
  isCancelled(): boolean;
}

export interface RenderedBody {
  body: Uint8Array;
  width: number;
  height: number;
  bits: 8 | 16;
}

interface Target {
  fbo: WebGLFramebuffer;
  tex: WebGLTexture;
  float: boolean;
}

export function encodeHeader(meta: Record<string, unknown>): Uint8Array {
  const enc = new TextEncoder();
  const json = JSON.stringify(meta);
  let bytes = enc.encode(json);
  const pad = (8 - ((4 + bytes.length) % 8)) % 8;
  if (pad > 0) bytes = enc.encode(json + " ".repeat(pad));
  const out = new Uint8Array(4 + bytes.length);
  new DataView(out.buffer).setUint32(0, bytes.length, true);
  out.set(bytes, 4);
  return out;
}

function createTarget(gl: WebGL2RenderingContext, size: number, wantFloat: boolean): Target {
  const tryMake = (float: boolean): Target | null => {
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) return null;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (float) gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA32F, size, size, 0, gl.RGBA, gl.FLOAT, null);
    else gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, size, size, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (!ok) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      return null;
    }
    return { fbo, tex, float };
  };
  // 16-bit TIFF krever float-rendering (EXT_color_buffer_float). Ellers: 8-bit reserve.
  if (wantFloat && gl.getExtension("EXT_color_buffer_float")) {
    const target = tryMake(true);
    if (target) return target;
  }
  const target = tryMake(false);
  if (!target) throw new Error(t("exp.err.gpuBuffer"));
  return target;
}

const yieldToUi = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Rendrer bildet i full oppløsning og returnerer ferdig forespørsel til `export_write`.
 * Bruker en egen WebGL-kontekst, så visningen påvirkes ikke.
 */
export async function renderToBody(
  stages: PassStages,
  img: PreviewImage,
  input: RenderInput,
  opts: RenderBodyOptions,
): Promise<RenderedBody> {
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const pipeline = new Pipeline(canvas, stages);
  const gl = pipeline.gl;
  try {
    pipeline.setImage(img.width, img.height, img.data);
    if (input.settings.filmStock && input.sourceIsRaw) pipeline.setFilmTable(input.settings.filmStock, await loadFilmTable(input.settings.filmStock));
    if (opts.lut) pipeline.setLut(opts.lut.id, opts.lut.data);

    const dims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;
    const maxGpuDim = Math.min(dims[0] ?? TILE, dims[1] ?? TILE, pipeline.maxTextureSize);
    const tile = computeExportTileSize(TILE, maxGpuDim, input);
    const target = createTarget(gl, tile, opts.wantBits === 16);
    const bits: 8 | 16 = target.float ? opts.wantBits : 8;

    const W = input.geometry?.outW ?? img.width;
    const H = input.geometry?.outH ?? img.height;
    const header = encodeHeader({ ...opts.header, width: W, height: H, bits });
    const body = new Uint8Array(header.length + W * H * 3 * (bits / 8));
    body.set(header, 0);
    // Alle støttede plattformer er little-endian, så en Uint16Array gir riktig byte-rekkefølge.
    const out16 = bits === 16 ? new Uint16Array(body.buffer, header.length, W * H * 3) : null;
    const out8 = bits === 8 ? body.subarray(header.length) : null;
    const readF = target.float ? new Float32Array(tile * tile * 4) : null;
    const readU = target.float ? null : new Uint8Array(tile * tile * 4);

    const cols = Math.ceil(W / tile);
    const rows = Math.ceil(H / tile);
    const total = cols * rows;
    let done = 0;

    for (let ty = 0; ty < H; ty += tile) {
      for (let tx = 0; tx < W; tx += tile) {
        if (opts.isCancelled()) throw new ExportCancelled();
        const tw = Math.min(tile, W - tx);
        const th = Math.min(tile, H - ty);
        pipeline.render({ scale: 1, offsetX: -tx, offsetY: -ty }, input, false, {
          framebuffer: target.fbo,
          width: tw,
          height: th,
        });
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.fbo);
        if (readF) gl.readPixels(0, 0, tw, th, gl.RGBA, gl.FLOAT, readF);
        else if (readU) gl.readPixels(0, 0, tw, th, gl.RGBA, gl.UNSIGNED_BYTE, readU);
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);

        // readPixels gir nederste rad først; shaderen har bildets øverste rad øverst.
        for (let r = 0; r < th; r++) {
          const y = ty + th - 1 - r;
          let src = r * tw * 4;
          let dst = (y * W + tx) * 3;
          if (out16 && readF) {
            for (let c = 0; c < tw; c++, src += 4, dst += 3) {
              out16[dst] = to16(readF[src] ?? 0);
              out16[dst + 1] = to16(readF[src + 1] ?? 0);
              out16[dst + 2] = to16(readF[src + 2] ?? 0);
            }
          } else if (out8 && readF) {
            for (let c = 0; c < tw; c++, src += 4, dst += 3) {
              out8[dst] = to8(readF[src] ?? 0);
              out8[dst + 1] = to8(readF[src + 1] ?? 0);
              out8[dst + 2] = to8(readF[src + 2] ?? 0);
            }
          } else if (out8 && readU) {
            for (let c = 0; c < tw; c++, src += 4, dst += 3) {
              out8[dst] = readU[src] ?? 0;
              out8[dst + 1] = readU[src + 1] ?? 0;
              out8[dst + 2] = readU[src + 2] ?? 0;
            }
          }
        }
        done++;
        opts.onProgress(done, total);
        await yieldToUi();
      }
    }
    gl.deleteFramebuffer(target.fbo);
    gl.deleteTexture(target.tex);
    return { body, width: W, height: H, bits };
  } finally {
    // Frigjør GPU-minnet med en gang (store teksturer).
    pipeline.dispose();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  }
}

function to16(v: number): number {
  return Math.round(Math.min(1, Math.max(0, v)) * 65535);
}

function to8(v: number): number {
  return Math.round(Math.min(1, Math.max(0, v)) * 255);
}
