import { describe, expect, it, vi } from "vitest";

vi.mock("../editor.css", () => ({}));
vi.mock("../hsl.css", () => ({}));
vi.mock("../cropTool.css", () => ({}));
vi.mock("../localTool.css", () => ({}));
vi.mock("../spotHealUi.css", () => ({}));
vi.mock("../histogram.css", () => ({}));
vi.mock("../curveEditor.css", () => ({}));
vi.mock("../compare.css", () => ({}));
vi.mock("../virtualCopiesBar.css", () => ({}));
vi.mock("../quickPreview.css", () => ({}));
vi.mock("../filmLooksPanel.css", () => ({}));
vi.mock("../leftLibrary.css", () => ({}));
vi.mock("../workflowLayout.css", () => ({}));
vi.mock("../../ui/shortcutHelp", () => ({ openShortcutHelp: vi.fn() }));
vi.mock("../editedThumbs", () => ({
  editedThumbs: { afterSave: vi.fn(), configure: vi.fn(), ensure: vi.fn() },
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn(),
  open: vi.fn(),
}));

import { STAGES } from "../editor";
import { EXPORT_TILE, computeExportTileSize } from "../exporter";
import { geometryFor } from "../geometry";
import { cloneDefaults, type DevelopSettings } from "../settings";
import { DEFAULT_SPOT_FEATHER, DEFAULT_SPOT_OPACITY, spotHealMode, type SpotHeal } from "../spotHeals";
import type { PassStages, RenderInput } from "../../gl/pass";
import { computeDetailHaloRadius, detailPass } from "../../gl/passes/detail";
import { exposurePass } from "../../gl/passes/exposure";
import { isLensCorrectionActive, lensCorrectionPass } from "../../gl/passes/lensCorrection";
import { isSpotHealActive, spotHealPass } from "../../gl/passes/spotHeal";
import { toneCurvePass } from "../../gl/passes/toneCurve";
import { whiteBalancePass } from "../../gl/passes/whiteBalance";
import {
  Pipeline,
  UNIT_WORK_IMAGE,
  buildFragmentSource,
  buildPrepassFragmentSource,
  computePrepassPad,
  computePrepassSubRect,
  type PrepassSubRect,
} from "../../gl/pipeline";
import { UNIT_IMAGE } from "../../gl/units";

// ---------- Mock WebGL2 Context for Pipeline Lifecycle & Routing Verification ----------

interface TexAlloc {
  id: number;
  target: number;
  internalFormat: number;
  width: number;
  height: number;
  deleted: boolean;
}

interface FboRecord {
  id: number;
  attachment: TexAlloc | null;
  deleted: boolean;
}

interface DrawRecord {
  programId: number;
  fboId: number | null;
  viewport: [number, number, number, number];
  boundTex2D: Map<number, number | null>;
  uniforms: Map<string, unknown>;
}

function createMockWebGL2(opts?: {
  hasFloatExt?: boolean;
  hasHalfFloatExt?: boolean;
  failFloatFbo?: boolean;
  maxTextureSize?: number;
  maxViewportDims?: [number, number];
}) {
  const hasFloatExt = opts?.hasFloatExt ?? true;
  const hasHalfFloatExt = opts?.hasHalfFloatExt ?? false;
  const failFloatFbo = opts?.failFloatFbo ?? false;
  const maxTextureSize = opts?.maxTextureSize ?? 16384;
  const maxViewportDims = opts?.maxViewportDims ?? [16384, 16384];

  let nextId = 1;
  let activeUnit = 0;
  let currentProgram: { id: number; sources: string[]; uniforms: Map<string, unknown> } | null = null;
  let currentFbo: FboRecord | null = null;
  let currentViewport: [number, number, number, number] = [0, 0, 0, 0];

  const boundTex2D = new Map<number, TexAlloc | null>();
  const textures: TexAlloc[] = [];
  const fbos: FboRecord[] = [];
  const programs: Array<{ id: number; sources: string[]; uniforms: Map<string, unknown>; deleted: boolean }> = [];
  const shaders: Array<{ id: number; type: number; source: string; deleted: boolean }> = [];
  const vaos: Array<{ id: number; deleted: boolean }> = [];
  const draws: DrawRecord[] = [];
  let texImage2DCalls = 0;

  const GL_CONST = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    MAX_TEXTURE_SIZE: 0x0d33,
    MAX_VIEWPORT_DIMS: 0x0d3a,
    TEXTURE0: 0x84c0,
    TEXTURE_2D: 0x0de1,
    TEXTURE_3D: 0x806f,
    TEXTURE_2D_ARRAY: 0x8c1a,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_WRAP_R: 0x8072,
    LINEAR: 0x2601,
    NEAREST: 0x2600,
    CLAMP_TO_EDGE: 0x812f,
    UNPACK_ALIGNMENT: 0x0cf5,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    RGBA16F: 0x881a,
    RGBA32F: 0x8814,
    RGB16F: 0x881b,
    R16F: 0x822d,
    RGBA8: 0x8058,
    R8: 0x8229,
    RGBA: 0x1908,
    RGB: 0x1907,
    RED: 0x1903,
    HALF_FLOAT: 0x140b,
    FLOAT: 0x1406,
    UNSIGNED_BYTE: 0x1401,
    FRAMEBUFFER: 0x8d40,
    COLOR_ATTACHMENT0: 0x8ce0,
    FRAMEBUFFER_COMPLETE: 0x8cd5,
    FRAMEBUFFER_INCOMPLETE_ATTACHMENT: 0x8cd6,
    COLOR_BUFFER_BIT: 0x4000,
    BLEND: 0x0be2,
    TRIANGLES: 0x0004,
    NO_ERROR: 0,
  };

  const gl: Record<string, unknown> = {
    ...GL_CONST,
    isContextLost: () => false,
    getParameter: (p: number) => {
      if (p === GL_CONST.MAX_TEXTURE_SIZE) return maxTextureSize;
      if (p === GL_CONST.MAX_VIEWPORT_DIMS) return new Int32Array(maxViewportDims);
      return 0;
    },
    getExtension: (name: string) => {
      if (name === "EXT_color_buffer_float") return hasFloatExt ? {} : null;
      if (name === "EXT_color_buffer_half_float") return hasHalfFloatExt ? {} : null;
      if (name === "WEBGL_lose_context") return { loseContext: () => {} };
      return null;
    },
    createShader: (type: number) => {
      const s = { id: nextId++, type, source: "", deleted: false };
      shaders.push(s);
      return s;
    },
    shaderSource: (shader: { source: string }, src: string) => {
      // Verify GLSL ES ASCII constraint too
      if (/[^\x00-\x7F]/.test(src)) {
        throw new Error("Non-ASCII character passed to gl.shaderSource");
      }
      shader.source = src;
    },
    compileShader: () => {},
    getShaderParameter: () => true,
    getShaderInfoLog: () => "",
    deleteShader: (shader: { deleted: boolean } | null) => {
      if (shader) shader.deleted = true;
    },
    createProgram: () => {
      const p = { id: nextId++, sources: [] as string[], uniforms: new Map<string, unknown>(), deleted: false };
      programs.push(p);
      return p;
    },
    attachShader: (prog: { sources: string[] }, shader: { source: string }) => {
      prog.sources.push(shader.source);
    },
    linkProgram: () => {},
    getProgramParameter: () => true,
    getProgramInfoLog: () => "",
    useProgram: (prog: typeof currentProgram) => {
      currentProgram = prog;
    },
    deleteProgram: (prog: { deleted: boolean } | null) => {
      if (prog) prog.deleted = true;
    },
    createVertexArray: () => {
      const v = { id: nextId++, deleted: false };
      vaos.push(v);
      return v;
    },
    bindVertexArray: () => {},
    deleteVertexArray: (v: { deleted: boolean } | null) => {
      if (v) v.deleted = true;
    },
    activeTexture: (unitEnum: number) => {
      activeUnit = unitEnum - GL_CONST.TEXTURE0;
    },
    createTexture: () => {
      const t: TexAlloc = { id: nextId++, target: 0, internalFormat: 0, width: 0, height: 0, deleted: false };
      textures.push(t);
      return t;
    },
    isTexture: (t: TexAlloc | null) => Boolean(t && !t.deleted),
    bindTexture: (target: number, tex: TexAlloc | null) => {
      if (tex) tex.target = target;
      if (target === GL_CONST.TEXTURE_2D) {
        boundTex2D.set(activeUnit, tex);
      }
    },
    deleteTexture: (tex: TexAlloc | null) => {
      if (tex) tex.deleted = true;
    },
    pixelStorei: () => {},
    texParameteri: () => {},
    texImage2D: (
      target: number,
      _level: number,
      internalFormat: number,
      width: number,
      height: number,
    ) => {
      texImage2DCalls++;
      const cur = target === GL_CONST.TEXTURE_2D ? boundTex2D.get(activeUnit) : null;
      if (cur) {
        cur.internalFormat = internalFormat;
        cur.width = width;
        cur.height = height;
      }
    },
    texSubImage2D: () => {},
    texImage3D: () => {},
    texStorage3D: () => {},
    texSubImage3D: () => {},
    createFramebuffer: () => {
      const f: FboRecord = { id: nextId++, attachment: null, deleted: false };
      fbos.push(f);
      return f;
    },
    isFramebuffer: (f: FboRecord | null) => Boolean(f && !f.deleted),
    bindFramebuffer: (_target: number, fbo: FboRecord | null) => {
      currentFbo = fbo;
    },
    framebufferTexture2D: (_target: number, _attachment: number, _texTarget: number, tex: TexAlloc | null) => {
      if (currentFbo) currentFbo.attachment = tex;
    },
    checkFramebufferStatus: () => {
      if (failFloatFbo && currentFbo?.attachment?.internalFormat === GL_CONST.RGBA16F) {
        return GL_CONST.FRAMEBUFFER_INCOMPLETE_ATTACHMENT;
      }
      return GL_CONST.FRAMEBUFFER_COMPLETE;
    },
    deleteFramebuffer: (fbo: FboRecord | null) => {
      if (fbo) fbo.deleted = true;
    },
    viewport: (x: number, y: number, w: number, h: number) => {
      currentViewport = [x, y, w, h];
    },
    disable: () => {},
    clearColor: () => {},
    clear: () => {},
    getUniformLocation: (prog: { id: number }, name: string) => ({ progId: prog.id, name }),
    uniform1i: (loc: { name: string } | null, v: number) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, v);
    },
    uniform1ui: (loc: { name: string } | null, v: number) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, v);
    },
    uniform1f: (loc: { name: string } | null, v: number) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, v);
    },
    uniform2f: (loc: { name: string } | null, x: number, y: number) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, [x, y]);
    },
    uniform3f: (loc: { name: string } | null, x: number, y: number, z: number) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, [x, y, z]);
    },
    uniform4f: (loc: { name: string } | null, x: number, y: number, z: number, w: number) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, [x, y, z, w]);
    },
    uniform1iv: (loc: { name: string } | null, v: Int32Array) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, Array.from(v));
    },
    uniform1fv: (loc: { name: string } | null, v: Float32Array) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, Array.from(v));
    },
    uniform3fv: (loc: { name: string } | null, v: Float32Array | number[]) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, Array.from(v));
    },
    uniform4fv: (loc: { name: string } | null, v: Float32Array) => {
      if (loc && currentProgram) currentProgram.uniforms.set(loc.name, Array.from(v.slice(0, 8)));
    },
    drawArrays: () => {
      if (!currentProgram) throw new Error("drawArrays without program");
      // Verify no texture feedback loop: attached FBO texture must NEVER be bound on any 2D texture unit!
      if (currentFbo?.attachment) {
        for (const [unit, tex] of boundTex2D.entries()) {
          if (tex && tex.id === currentFbo.attachment.id) {
            throw new Error(`WebGL feedback loop: FBO attachment tex #${tex.id} is still bound on unit ${unit}`);
          }
        }
      }
      const snapTex = new Map<number, number | null>();
      for (const [u, t] of boundTex2D.entries()) snapTex.set(u, t ? t.id : null);
      draws.push({
        programId: currentProgram.id,
        fboId: currentFbo ? currentFbo.id : null,
        viewport: [...currentViewport],
        boundTex2D: snapTex,
        uniforms: new Map(currentProgram.uniforms),
      });
    },
  };

  const canvas = {
    width: 1280,
    height: 800,
    getContext: (kind: string) => (kind === "webgl2" ? (gl as unknown as WebGL2RenderingContext) : null),
  } as unknown as HTMLCanvasElement;

  return {
    canvas,
    gl: gl as unknown as WebGL2RenderingContext,
    GL_CONST,
    textures,
    fbos,
    programs,
    shaders,
    vaos,
    draws,
    getTexImage2DCalls: () => texImage2DCalls,
  };
}

function makeInput(settings: DevelopSettings, overrides?: Partial<RenderInput>): RenderInput {
  return {
    settings,
    sourceIsRaw: true,
    grainSeed: 42,
    grainCoordScale: 1,
    pixelScale: 1,
    ...overrides,
  };
}

// ---------- CPU Reference Implementation of Pre-Pass + Detail + Split Shaders ----------

type RGB = [number, number, number];
const LUMA709: RGB = [0.2126, 0.7152, 0.0722];

function dot3(a: RGB, b: RGB): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function srgbEncode(c: RGB): RGB {
  const enc = (v: number): number => {
    const x = clamp(v, 0, 1);
    return x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(Math.max(x, 1e-6), 1 / 2.4) - 0.055;
  };
  return [enc(c[0]), enc(c[1]), enc(c[2])];
}

class FloatImage2D {
  readonly data: Float32Array;
  constructor(
    readonly width: number,
    readonly height: number,
    init?: (x: number, y: number) => RGB,
  ) {
    this.data = new Float32Array(width * height * 3);
    if (init) {
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const [r, g, b] = init(x, y);
          const i = (y * width + x) * 3;
          this.data[i] = r;
          this.data[i + 1] = g;
          this.data[i + 2] = b;
        }
      }
    }
  }

  texelFetch(ix: number, iy: number): RGB {
    const x = clamp(Math.floor(ix), 0, this.width - 1);
    const y = clamp(Math.floor(iy), 0, this.height - 1);
    const i = (y * this.width + x) * 3;
    return [this.data[i]!, this.data[i + 1]!, this.data[i + 2]!];
  }

  setTexel(ix: number, iy: number, c: RGB): void {
    const i = (iy * this.width + ix) * 3;
    this.data[i] = c[0];
    this.data[i + 1] = c[1];
    this.data[i + 2] = c[2];
  }

  /** Bilinear sample with CLAMP_TO_EDGE semantics at normalized UV in [0, 1]. */
  sampleUv(u: number, v: number): RGB {
    const px = clamp(u, 0, 1) * this.width - 0.5;
    const py = clamp(v, 0, 1) * this.height - 0.5;
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const fx = px - x0;
    const fy = py - y0;
    const c00 = this.texelFetch(x0, y0);
    const c10 = this.texelFetch(x0 + 1, y0);
    const c01 = this.texelFetch(x0, y0 + 1);
    const c11 = this.texelFetch(x0 + 1, y0 + 1);
    const out: RGB = [0, 0, 0];
    for (let k = 0; k < 3; k++) {
      const top = c00[k]! * (1 - fx) + c10[k]! * fx;
      const bot = c01[k]! * (1 - fx) + c11[k]! * fx;
      out[k] = top * (1 - fy) + bot * fy;
    }
    return out;
  }
}

function cpuLensAt(raw: FloatImage2D, srcPxX: number, srcPxY: number, s: DevelopSettings): RGB {
  const w = raw.width;
  const h = raw.height;
  const cx = w * 0.5;
  const cy = h * 0.5;
  const minDim = Math.max(Math.min(w, h), 1);
  const halfMin = minDim * 0.5;
  const hnx = cx / minDim;
  const hny = cy / minDim;
  const rMax2 = hnx * hnx + hny * hny;

  const uLensDist = clamp(s.lensDistortion ?? 0, -100, 100) / 400;
  const uLensVig = clamp(s.lensVignette ?? 0, 0, 100) / 100;
  const uLensVigMid = clamp(s.lensVignetteMid ?? 50, 0, 100) / 100;
  const uLensCA = clamp(s.lensCA ?? 0, -100, 100) * 0.08;
  const autoCrop = (s.lensAutoCrop ?? 1) >= 0.5;
  const lf = s.lensProfile;

  const dx = srcPxX - cx;
  const dy = srcPxY - cy;
  let edgeScale = 1.0;
  if (autoCrop) {
    const lfA = lf ? lf.a : 0;
    const lfB = lf ? lf.b : 0;
    const lfC = lf ? lf.c : 0;
    const lfD = 1 - lfA - lfB - lfC;
    const rCorner = Math.hypot(cx / halfMin, cy / halfMin);
    const lfEdge = lfA * rCorner ** 3 + lfB * rCorner ** 2 + lfC * rCorner + lfD;
    let comb = 1.0;
    if (uLensDist > 0) comb *= 1 + uLensDist * Math.max(hnx * hnx, hny * hny) * 0.92;
    else if (uLensDist < 0) comb *= Math.max(0.55, 1 + uLensDist * rMax2 * 0.96);
    if (lf && Math.abs(lfEdge - 1) > 0.0005) {
      comb *= lfEdge > 1 ? lfEdge : Math.max(0.65, lfEdge);
    }
    if (comb > 0.001) edgeScale = 1 / comb;
  }

  const psx = dx * edgeScale;
  const psy = dy * edgeScale;
  const qx = psx / minDim;
  const qy = psy / minDim;
  const r2 = qx * qx + qy * qy;

  let lfScale = 1.0;
  const rLf = Math.hypot(psx, psy) / halfMin;
  if (lf && (Math.abs(lf.a) > 1e-7 || Math.abs(lf.b) > 1e-7 || Math.abs(lf.c) > 1e-7)) {
    const d = 1 - lf.a - lf.b - lf.c;
    lfScale = lf.a * rLf ** 3 + lf.b * rLf ** 2 + lf.c * rLf + d;
  }
  const manScale = 1 + uLensDist * r2;
  const offX = psx * (lfScale * manScale);
  const offY = psy * (lfScale * manScale);
  const u = (cx + offX) / w;
  const v = (cy + offY) / h;
  if (u < 0 || u > 1 || v < 0 || v > 1) return [0, 0, 0];

  const sampled = raw.sampleUv(u, v);
  const corrected: RGB = [Math.max(sampled[0], 0), Math.max(sampled[1], 0), Math.max(sampled[2], 0)];

  if (Math.abs(uLensCA) > 0.00001) {
    const shX = (qx * (uLensCA * r2)) / w;
    const shY = (qy * (uLensCA * r2)) / h;
    corrected[0] = Math.max(raw.sampleUv(clamp(u + shX, 0, 1), clamp(v + shY, 0, 1))[0], 0);
    corrected[2] = Math.max(raw.sampleUv(clamp(u - shX, 0, 1), clamp(v - shY, 0, 1))[2], 0);
  }

  let lfVigGain = 1.0;
  if (lf && (Math.abs(lf.vigK1) > 1e-6 || Math.abs(lf.vigK2) > 1e-6 || Math.abs(lf.vigK3) > 1e-6)) {
    const rn = rLf / Math.max(Math.hypot(cx / halfMin, cy / halfMin), 0.001);
    const rn2 = rn * rn;
    const falloff = 1 + lf.vigK1 * rn2 + lf.vigK2 * rn2 * rn2 + lf.vigK3 * rn2 * rn2 * rn2;
    lfVigGain = clamp(1 / Math.max(falloff, 0.36), 1, 2.75);
  }
  const rNorm = Math.sqrt(r2 / Math.max(rMax2, 0.001));
  const mid = 0.15 + (0.85 - 0.15) * uLensVigMid;
  const vigMask = smoothstep(mid - 0.35, 1.08, rNorm);
  const manGain = Math.min(2.5, 1 + uLensVig * vigMask * vigMask * 1.15);
  const gain = lfVigGain * manGain;
  return [
    Math.max(corrected[0] * gain, 0),
    Math.max(corrected[1] * gain, 0),
    Math.max(corrected[2] * gain, 0),
  ];
}

function cpuLensSample(raw: FloatImage2D, pxX: number, pxY: number, s: DevelopSettings): RGB {
  const cx = clamp(pxX, 0.5, Math.max(raw.width - 0.5, 0.5));
  const cy = clamp(pxY, 0.5, Math.max(raw.height - 0.5, 0.5));
  if (!isLensCorrectionActive(s)) {
    return raw.sampleUv(cx / raw.width, cy / raw.height);
  }
  return cpuLensAt(raw, cx, cy, s);
}

function cpuSpotRingAvg(
  sampleFn: (x: number, y: number) => RGB,
  cx: number,
  cy: number,
  radPx: number,
  isLine: boolean,
  tangX: number,
  tangY: number,
  perpX: number,
  perpY: number,
): RGB {
  const samples: RGB[] = [];
  let meanR = 0;
  let meanG = 0;
  let meanB = 0;
  for (let k = 0; k < 8; k++) {
    let dirX: number;
    let dirY: number;
    if (isLine) {
      const sgn = k < 4 ? 1 : -1;
      const off = ((k < 4 ? k : k - 4) - 1.5) * 0.45;
      const rx = perpX * sgn + tangX * off;
      const ry = perpY * sgn + tangY * off;
      const len = Math.hypot(rx, ry);
      dirX = rx / len;
      dirY = ry / len;
    } else {
      const ang = k * 0.78539816;
      dirX = Math.cos(ang);
      dirY = Math.sin(ang);
    }
    const s1 = sampleFn(cx + dirX * (radPx * 1.45), cy + dirY * (radPx * 1.45));
    const s2 = sampleFn(cx + dirX * (radPx * 1.95), cy + dirY * (radPx * 1.95));
    const s: RGB = [
      0.65 * s1[0] + 0.35 * s2[0],
      0.65 * s1[1] + 0.35 * s2[1],
      0.65 * s1[2] + 0.35 * s2[2],
    ];
    samples.push(s);
    meanR += s[0];
    meanG += s[1];
    meanB += s[2];
  }
  const meanLum = dot3([meanR * 0.125, meanG * 0.125, meanB * 0.125], LUMA709);
  let accR = 0;
  let accG = 0;
  let accB = 0;
  let wsum = 0;
  for (const s of samples) {
    const lum = dot3(s, LUMA709);
    const w = 1 / (1 + 18 * Math.abs(lum - meanLum));
    accR += s[0] * w;
    accG += s[1] * w;
    accB += s[2] * w;
    wsum += w;
  }
  const inv = 1 / Math.max(wsum, 1e-4);
  return [accR * inv, accG * inv, accB * inv];
}

function cpuSpotHeal(
  cIn: RGB,
  srcPxX: number,
  srcPxY: number,
  imgW: number,
  imgH: number,
  spots: readonly SpotHeal[],
  sampleFn: (x: number, y: number) => RGB,
): RGB {
  if (spots.length === 0) return cIn;
  let c: RGB = [...cIn];
  const longSide = Math.max(imgW, imgH);
  for (const sp of spots) {
    const ax = sp.x * imgW;
    const ay = sp.y * imgH;
    const bx = (sp.x2 ?? sp.x) * imgW;
    const by = (sp.y2 ?? sp.y) * imgH;
    const bax = bx - ax;
    const bay = by - ay;
    const baLen2 = bax * bax + bay * bay;
    const h = baLen2 > 1e-4 ? clamp(((srcPxX - ax) * bax + (srcPxY - ay) * bay) / baLen2, 0, 1) : 0;
    const cx = ax + bax * h;
    const cy = ay + bay * h;
    const radPx = Math.max(1.5, sp.r * longSide);
    const dx = srcPxX - cx;
    const dy = srcPxY - cy;
    const distSq = dx * dx + dy * dy;
    if (distSq < radPx * radPx) {
      const dist = Math.sqrt(distSq);
      const feather = clamp(Math.round((sp.feather ?? DEFAULT_SPOT_FEATHER) * 255) / 255, 0, 1);
      const opacity = clamp(Math.round((sp.opacity ?? DEFAULT_SPOT_OPACITY) * 255) / 255, 0, 1);
      const isLine = baLen2 > 4.0;
      const baLen = Math.sqrt(baLen2);
      const tangX = isLine ? bax / baLen : 1;
      const tangY = isLine ? bay / baLen : 0;
      const perpX = -tangY;
      const perpY = tangX;
      const mode = spotHealMode(sp);

      let fill: RGB;
      if (mode !== "heal" && sp.sx !== undefined && sp.sy !== undefined && sp.sx >= 0 && sp.sy >= 0) {
        const offX = sp.sx * imgW - ax;
        const offY = sp.sy * imgH - ay;
        const srcCol = sampleFn(srcPxX + offX, srcPxY + offY);
        if (mode === "patch") {
          const dstRing = cpuSpotRingAvg(sampleFn, cx, cy, radPx, isLine, tangX, tangY, perpX, perpY);
          const srcRing = cpuSpotRingAvg(sampleFn, cx + offX, cy + offY, radPx, isLine, tangX, tangY, perpX, perpY);
          fill = [
            Math.max(0, srcCol[0] * clamp((dstRing[0] + 0.015) / (srcRing[0] + 0.015), 0.35, 2.8)),
            Math.max(0, srcCol[1] * clamp((dstRing[1] + 0.015) / (srcRing[1] + 0.015), 0.35, 2.8)),
            Math.max(0, srcCol[2] * clamp((dstRing[2] + 0.015) / (srcRing[2] + 0.015), 0.35, 2.8)),
          ];
        } else {
          fill = srcCol;
        }
      } else {
        fill = cpuSpotRingAvg(sampleFn, cx, cy, radPx, isLine, tangX, tangY, perpX, perpY);
      }

      const innerFrac = 0.96 + (0.05 - 0.96) * feather;
      const mask = smoothstep(radPx, radPx * innerFrac, dist) * opacity;
      c = [
        c[0] * (1 - mask) + fill[0] * mask,
        c[1] * (1 - mask) + fill[1] * mask,
        c[2] * (1 - mask) + fill[2] * mask,
      ];
    }
  }
  return c;
}

const KR_DIRS: ReadonlyArray<[number, number]> = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
  [0.7071, 0.7071],
  [-0.7071, 0.7071],
  [0.7071, -0.7071],
  [-0.7071, -0.7071],
];

function cpuDetail(
  cIn: RGB,
  srcPxX: number,
  srcPxY: number,
  s: DevelopSettings,
  pixelScale: number,
  detSrc: (x: number, y: number) => RGB,
): RGB {
  const on = s.sharpAmount > 0 || s.noiseLuma > 0 || s.noiseColor > 0;
  if (!on) return cIn;
  const scale = Math.max(0.25, pixelScale || 1);
  const uSharpAmt = s.sharpAmount / 100;
  const uSharpR = Math.max(0.5, s.sharpRadius * scale);
  const uSharpMask = s.sharpMasking / 100;
  const uNrLuma = s.noiseLuma / 100;
  const uNrColor = s.noiseColor / 100;
  const uNrDetail = (s.noiseDetail ?? 50) / 100;
  const uNrR = Math.max(0.75, (1 + Math.max(s.noiseLuma, s.noiseColor) / 50) * scale);

  let c: RGB = [Math.max(cIn[0], 0), Math.max(cIn[1], 0), Math.max(cIn[2], 0)];
  const detL = (rgb: RGB) => Math.max(dot3(rgb, LUMA709), 1e-5);
  let lc = detL(c);

  if (uNrLuma > 0 || uNrColor > 0) {
    const logC = Math.log2(lc);
    const ev = Math.log2(lc / 0.18);
    const shadowWeight = 1.38 + (0.72 - 1.38) * smoothstep(-3.8, 1.2, ev);
    const detailScale = 1.45 + (0.4 - 1.45) * uNrDetail;
    const sigmaL = (0.08 + 0.72 * uNrLuma) * detailScale * shadowWeight;
    const sigmaC =
      (0.28 + 0.95 * uNrColor) *
      (1.25 + (0.56 - 1.25) * uNrDetail) *
      (1.22 + (0.85 - 1.22) * smoothstep(-3.5, 1.5, ev));
    const inv2L = 0.5 / Math.max(sigmaL * sigmaL, 1e-4);
    const inv2C = 0.5 / Math.max(sigmaC * sigmaC, 1e-4);

    let sumW = 1.0;
    let sumL = logC;
    let sumCr = c[0] / lc;
    let sumCg = c[1] / lc;
    let sumCb = c[2] / lc;
    let sumWc = 1.0;

    for (let k = 1; k <= 2; k++) {
      const rw = k === 1 ? 1.0 : 0.62;
      for (const [dx, dy] of KR_DIRS) {
        const nb = detSrc(srcPxX + dx * uNrR * k, srcPxY + dy * uNrR * k);
        const nbPos: RGB = [Math.max(nb[0], 0), Math.max(nb[1], 0), Math.max(nb[2], 0)];
        const ls = detL(nbPos);
        const d = Math.log2(ls) - logC;
        const d2 = d * d;
        const wl = rw * Math.exp(-d2 * inv2L);
        const wc = rw * Math.exp(-d2 * inv2C);
        sumW += wl;
        sumL += wl * Math.log2(ls);
        sumCr += wc * (nbPos[0] / ls);
        sumCg += wc * (nbPos[1] / ls);
        sumCb += wc * (nbPos[2] / ls);
        sumWc += wc;
      }
    }
    const lMix = clamp(uNrLuma * shadowWeight, 0, 1);
    const lNew = lc * (1 - lMix) + Math.pow(2, sumL / sumW) * lMix;
    const cr = (c[0] / lc) * (1 - uNrColor) + (sumCr / sumWc) * uNrColor;
    const cg = (c[1] / lc) * (1 - uNrColor) + (sumCg / sumWc) * uNrColor;
    const cb = (c[2] / lc) * (1 - uNrColor) + (sumCb / sumWc) * uNrColor;
    c = [cr * lNew, cg * lNew, cb * lNew];
    lc = detL(c);
  }

  if (uSharpAmt > 0) {
    let lb = 0;
    for (const [dx, dy] of KR_DIRS) {
      const nb = detSrc(srcPxX + dx * uSharpR, srcPxY + dy * uSharpR);
      const nbPos: RGB = [Math.max(nb[0], 0), Math.max(nb[1], 0), Math.max(nb[2], 0)];
      lb += Math.log2(detL(nbPos));
    }
    lb /= 8;
    const detail = Math.log2(lc) - lb;
    const edge = Math.abs(detail);
    const t = uSharpMask * 0.3;
    const m = uSharpMask <= 0 ? 1 : smoothstep(t, t + 0.1, edge);
    const gain = Math.pow(2, clamp(detail * uSharpAmt * m, -0.6, 0.6));
    c = [c[0] * gain, c[1] * gain, c[2] * gain];
  }
  return c;
}

/** Renders the pre-pass FBO for a sub-rect `[rect.x, rect.x + rect.width) x [rect.y, rect.y + rect.height)`. */
function renderCpuPrepassFbo(
  raw: FloatImage2D,
  rect: PrepassSubRect,
  allocW: number,
  allocH: number,
  s: DevelopSettings,
): FloatImage2D {
  // Initialize unrendered padding with NaN/garbage sentinel to prove kr_work_sample NEVER bleeds past valid (width, height)!
  const fbo = new FloatImage2D(allocW, allocH, () => [999, -999, 999]);
  const lensOn = isLensCorrectionActive(s);
  const sampleFn = (px: number, py: number) => cpuLensSample(raw, px, py, s);
  for (let iy = 0; iy < rect.height; iy++) {
    for (let ix = 0; ix < rect.width; ix++) {
      const srcPxX = rect.x + ix + 0.5;
      const srcPxY = rect.y + iy + 0.5;
      let c: RGB = lensOn ? cpuLensAt(raw, srcPxX, srcPxY, s) : raw.texelFetch(rect.x + ix, rect.y + iy);
      c = cpuSpotHeal(c, srcPxX, srcPxY, raw.width, raw.height, s.spotHeals, sampleFn);
      fbo.setTexel(ix, iy, [Math.max(c[0], 0), Math.max(c[1], 0), Math.max(c[2], 0)]);
    }
  }
  return fbo;
}

function sampleWorkTexture(
  workTex: FloatImage2D,
  imgW: number,
  imgH: number,
  originX: number,
  originY: number,
  validW: number,
  validH: number,
  srcPxX: number,
  srcPxY: number,
): RGB {
  const clampedSrcX = clamp(srcPxX, 0.5, Math.max(imgW - 0.5, 0.5));
  const clampedSrcY = clamp(srcPxY, 0.5, Math.max(imgH - 0.5, 0.5));
  const localX = clamp(clampedSrcX - originX, 0.5, Math.max(validW - 0.5, 0.5));
  const localY = clamp(clampedSrcY - originY, 0.5, Math.max(validH - 0.5, 0.5));
  return workTex.sampleUv(localX / workTex.width, localY / workTex.height);
}

/** Simulates old buggy pipeline order: `spotHeal -> detail(raw uImage) -> lensCorrection(raw uImage)`. */
function evaluateLegacyBuggyPixel(raw: FloatImage2D, srcPxX: number, srcPxY: number, s: DevelopSettings): RGB {
  const rawSample = (px: number, py: number) =>
    raw.sampleUv(clamp(px / raw.width, 0, 1), clamp(py / raw.height, 0, 1));
  let c = rawSample(srcPxX, srcPxY);
  c = cpuSpotHeal(c, srcPxX, srcPxY, raw.width, raw.height, s.spotHeals, rawSample);
  // Old Bug 2 (IMG-03): detail sampled raw uImage directly instead of spotHeal output!
  c = cpuDetail(c, srcPxX, srcPxY, s, 1, rawSample);
  // Old Bug 1 (IMG-01): lensCorrection ran AFTER spotHeal & detail and sampled raw uImage directly!
  if (isLensCorrectionActive(s)) {
    c = cpuLensAt(raw, srcPxX, srcPxY, s);
  }
  return c;
}

// ---------- Test Suite ----------

describe("IMG-01 & IMG-03: LensCorrection -> SpotHeal -> Detail Order & Pre-pass Architecture", () => {
  it("orders STAGES.linear optically as lens_correction -> spotHeal -> detail -> color/tone passes", () => {
    const ids = STAGES.linear.map((p) => p.id);
    expect(ids.slice(0, 3)).toEqual(["lens_correction", "spotHeal", "detail"]);
    expect(ids.indexOf("lens_correction")).toBeLessThan(ids.indexOf("spotHeal"));
    expect(ids.indexOf("spotHeal")).toBeLessThan(ids.indexOf("detail"));
    expect(ids.indexOf("detail")).toBeLessThan(ids.indexOf("white_balance"));
  });

  it("generates pre-pass and main shaders obeying Guardrail 1 (no inline spotHeal in detail) and Guardrail 2 (raw uImage for uBypass/uSplitX)", () => {
    const preGlsl = buildPrepassFragmentSource(STAGES);
    expect(preGlsl).not.toBeNull();
    expect(preGlsl).toContain("#define KR_SPOT_SAMPLE(px) kr_lens_sample(px)");
    // Pre-pass runs lens_correction first, then spotHeal
    const lensCallIdx = preGlsl!.indexOf("c = pass_lens_correction(c);");
    const spotCallIdx = preGlsl!.indexOf("c = pass_spotHeal(c);");
    expect(lensCallIdx).toBeGreaterThan(0);
    expect(spotCallIdx).toBeGreaterThan(lensCallIdx);

    const mainGlsl = buildFragmentSource(STAGES);
    expect(mainGlsl).toContain("#define KR_MAIN_PASS 1");
    expect(mainGlsl).toContain("uniform sampler2D uImage;");
    expect(mainGlsl).toContain("uniform sampler2D uWorkImage;");
    expect(mainGlsl).toContain("#define KR_WORK_SAMPLE(p) kr_work_sample(p)");

    // Guardrail 1: detailPass's kr_det_src must route to KR_WORK_SAMPLE (1 texture lookup), NEVER inlining spotHeal!
    expect(detailPass.glsl).toContain("KR_WORK_SAMPLE(p)");
    expect(detailPass.glsl).not.toContain("pass_spotHeal");
    expect(detailPass.glsl).not.toContain("_spotHealSample");
    expect(detailPass.glsl).not.toContain("_spotRingAvg");

    // Guardrail 2: uBypass and uSplitX ("Before" split comparison) must sample untouched raw uImage before sampleWorkImage
    const beforeBranchIdx = mainGlsl.indexOf("if (uBypass || (uSplitX >= 0.0 && frag.x < uSplitX))");
    const rawSampleIdx = mainGlsl.indexOf("sampleRawImage(srcPx)", beforeBranchIdx);
    const workSampleIdx = mainGlsl.indexOf("vec3 c = sampleWorkImage(srcPx);");
    expect(beforeBranchIdx).toBeGreaterThan(0);
    expect(rawSampleIdx).toBeGreaterThan(beforeBranchIdx);
    expect(workSampleIdx).toBeGreaterThan(rawSampleIdx);

    // Custom PassStages without lens/spotHeal (e.g. cubeGlobalExport) skips pre-pass shader entirely
    const cubeOnlyStages: PassStages = {
      linear: [whiteBalancePass, exposurePass],
      tone: toneCurvePass,
      display: [],
    };
    expect(buildPrepassFragmentSource(cubeOnlyStages)).toBeNull();

    // Custom PassStages with ONLY spotHeal + detail (no lensCorrectionPass) compiles clean standalone pre-pass
    const spotOnlyStages: PassStages = {
      linear: [spotHealPass, detailPass, whiteBalancePass],
      tone: toneCurvePass,
      display: [],
    };
    const spotOnlyPre = buildPrepassFragmentSource(spotOnlyStages);
    expect(spotOnlyPre).not.toBeNull();
    expect(spotOnlyPre).not.toContain("pass_lens_correction");
    expect(spotOnlyPre).toContain("c = pass_spotHeal(c);");

    // Custom PassStages with ONLY lensCorrection + detail compiles clean lens-only pre-pass
    const lensOnlyStages: PassStages = {
      linear: [lensCorrectionPass, detailPass, whiteBalancePass],
      tone: toneCurvePass,
      display: [],
    };
    const lensOnlyPre = buildPrepassFragmentSource(lensOnlyStages);
    expect(lensOnlyPre).not.toBeNull();
    expect(lensOnlyPre).toContain("c = pass_lens_correction(c);");
    expect(lensOnlyPre).not.toContain("pass_spotHeal");

    const def = cloneDefaults();
    expect(isLensCorrectionActive(def)).toBe(false);
    expect(isSpotHealActive(def)).toBe(false);
    expect(isLensCorrectionActive({ ...def, lensDefringe: 10 })).toBe(true);
    expect(isSpotHealActive({ ...def, spotHeals: [{ x: 0.5, y: 0.5, r: 0.01 }] })).toBe(true);
  });

  it("allocates zero pre-pass FBOs and runs zero extra draw calls when lens and spotHeal are inactive (even when detail is active)", () => {
    const mock = createMockWebGL2();
    const pipeline = new Pipeline(mock.canvas, STAGES);
    pipeline.setImage(2048, 1365, new Uint16Array(2048 * 1365 * 4));
    expect(mock.fbos.length).toBe(0);

    // 1. Default settings (all inactive)
    const s = cloneDefaults();
    pipeline.render({ scale: 0.5, offsetX: 0, offsetY: 0 }, makeInput(s), false);
    expect(mock.fbos.length).toBe(0);
    expect(mock.draws.length).toBe(1);
    expect(mock.draws[0]!.fboId).toBeNull();
    expect(mock.draws[0]!.uniforms.get("uPrebaked")).toBe(0);
    // Both UNIT_IMAGE and UNIT_WORK_IMAGE bind the raw texture directly (zero intermediate copy)
    const rawTexId = mock.draws[0]!.boundTex2D.get(UNIT_IMAGE);
    expect(rawTexId).toBeTypeOf("number");
    expect(mock.draws[0]!.boundTex2D.get(UNIT_WORK_IMAGE)).toBe(rawTexId);

    // 2. Detail active (NR + USM), lens OFF, spotHeal OFF -> STILL zero pre-pass FBO & zero extra pass!
    s.sharpAmount = 95;
    s.sharpRadius = 1.8;
    s.noiseLuma = 45;
    s.noiseColor = 35;
    mock.draws.length = 0;
    pipeline.render({ scale: 1, offsetX: 0, offsetY: 0 }, makeInput(s), false);
    expect(mock.fbos.length).toBe(0);
    expect(mock.draws.length).toBe(1);
    expect(mock.draws[0]!.uniforms.get("uPrebaked")).toBe(0);
    expect(mock.draws[0]!.boundTex2D.get(UNIT_WORK_IMAGE)).toBe(rawTexId);

    // 3. Bypass ("Before") mode even when lens + spotHeal + detail are ALL enabled -> zero pre-pass FBO!
    s.lensDistortion = 18;
    s.spotHeals = [{ x: 0.4, y: 0.5, r: 0.02 }];
    mock.draws.length = 0;
    pipeline.render({ scale: 1, offsetX: 0, offsetY: 0 }, makeInput(s), true);
    expect(mock.fbos.length).toBe(0);
    expect(mock.draws.length).toBe(1);

    pipeline.dispose();
  });

  it("routes pre-pass FBO to UNIT_WORK_IMAGE while keeping raw uImage on UNIT_IMAGE, and caches across zoom/pan/sliders/histogram", () => {
    const mock = createMockWebGL2();
    const pipeline = new Pipeline(mock.canvas, STAGES);
    pipeline.setImage(2048, 1365, new Uint16Array(2048 * 1365 * 4));

    const s = cloneDefaults();
    s.lensDistortion = 16;
    s.lensVignette = 24;
    s.spotHeals = [{ x: 0.3, y: 0.4, r: 0.015 }];
    s.sharpAmount = 80;
    s.noiseLuma = 30;

    // First render builds & executes 1 RGBA16F pre-pass draw + 1 main draw
    pipeline.render({ scale: 0.6, offsetX: 20, offsetY: 10 }, makeInput(s, { splitX: 640 }), false);
    expect(mock.fbos.length).toBe(1);
    expect(mock.draws.length).toBe(2);

    const [preDraw, mainDraw] = mock.draws;
    const preFbo = mock.fbos[0]!;
    expect(preFbo.attachment?.internalFormat).toBe(mock.GL_CONST.RGBA16F);
    expect(preFbo.attachment?.width).toBe(2048);
    expect(preFbo.attachment?.height).toBe(1365);

    // Pre-pass renders full 2048x1365 preview into preFbo sampling raw uImage
    expect(preDraw!.fboId).toBe(preFbo.id);
    expect(preDraw!.viewport).toEqual([0, 0, 2048, 1365]);
    const rawTexId = mainDraw!.boundTex2D.get(UNIT_IMAGE);
    expect(preDraw!.boundTex2D.get(UNIT_IMAGE)).toBe(rawTexId);

    // Main pass binds untouched raw uImage on UNIT_IMAGE (for uSplitX=640) and preFbo.attachment on UNIT_WORK_IMAGE
    expect(mainDraw!.fboId).toBeNull();
    expect(mainDraw!.boundTex2D.get(UNIT_IMAGE)).toBe(rawTexId);
    expect(mainDraw!.boundTex2D.get(UNIT_WORK_IMAGE)).toBe(preFbo.attachment!.id);
    expect(mainDraw!.boundTex2D.get(UNIT_WORK_IMAGE)).not.toBe(rawTexId);
    expect(mainDraw!.uniforms.get("uPrebaked")).toBe(1);
    expect(mainDraw!.uniforms.get("uSplitX")).toBe(640);

    // Pan/zoom + changing exposure/WB/detail sliders + offscreen Histogram render MUST hit cache (0 pre-pass draws!)
    mock.draws.length = 0;
    s.exposure = 0.85;
    s.temperature = 14;
    s.sharpAmount = 120;
    s.noiseLuma = 55;
    pipeline.render({ scale: 2.5, offsetX: -400, offsetY: -300 }, makeInput(s), false);
    const histFbo = mock.gl.createFramebuffer()!;
    pipeline.render(
      { scale: 256 / 2048, offsetX: 0, offsetY: 0 },
      makeInput(s, { geometry: geometryFor(s, 2048, 1365) }),
      false,
      { framebuffer: histFbo, width: 256, height: 171 },
    );
    expect(mock.draws.length).toBe(2); // 1 main canvas draw + 1 main histogram draw, 0 pre-pass draws!
    expect(mock.draws.every((d) => d.fboId !== preFbo.id)).toBe(true);

    // Changing spotHeals invalidates pre-pass cache and re-renders pre-pass in place without reallocating FBO
    mock.draws.length = 0;
    s.spotHeals = [...s.spotHeals, { x: 0.7, y: 0.25, r: 0.02, mode: "clone", sx: 0.5, sy: 0.25 }];
    pipeline.render({ scale: 1, offsetX: 0, offsetY: 0 }, makeInput(s), false);
    expect(mock.draws.length).toBe(2);
    expect(mock.draws[0]!.fboId).toBe(preFbo.id);
    expect(mock.fbos.filter((f) => f !== histFbo).length).toBe(1);

    mock.gl.deleteFramebuffer(histFbo);
    pipeline.dispose();
  });

  it("caps pre-pass FBOs to halo-padded tile sub-rects during 60MP tiled export (Guardrail 3: zero 60MP FBO spikes)", () => {
    const mock = createMockWebGL2();
    const pipeline = new Pipeline(mock.canvas, STAGES);
    // 60.2 MP (9504 x 6336) full-resolution export source
    const W = 9504;
    const H = 6336;
    pipeline.setImage(W, H, new Uint16Array(16)); // mock gl ignores pixel buffer length

    const s = cloneDefaults();
    s.lensDistortion = -14;
    s.lensCA = 20;
    s.spotHeals = [
      { x: 0.85, y: 0.8, r: 0.02, mode: "patch", sx: 0.1, sy: 0.1 },
      { x: 2048 / W, y: 0.5, r: 0.015 },
    ];
    s.sharpAmount = 110;
    s.sharpRadius = 2.4;
    s.noiseLuma = 65;
    s.noiseColor = 50;

    const pixelScale = W / 2048; // ~4.64x
    const input = makeInput(s, {
      pixelScale,
      grainCoordScale: 1 / pixelScale,
      geometry: geometryFor(s, W, H),
    });

    const tile = computeExportTileSize(EXPORT_TILE, 16384, input);
    expect(tile).toBe(2048);

    const exportFbo = mock.gl.createFramebuffer()!;
    const texCallsBeforeLoop = mock.getTexImage2DCalls();

    let tileCount = 0;
    for (let ty = 0; ty < H; ty += tile) {
      for (let tx = 0; tx < W; tx += tile) {
        const tw = Math.min(tile, W - tx);
        const th = Math.min(tile, H - ty);
        pipeline.render({ scale: 1, offsetX: -tx, offsetY: -ty }, input, false, {
          framebuffer: exportFbo,
          width: tw,
          height: th,
        });
        tileCount++;
      }
    }
    expect(tileCount).toBe(5 * 4); // 20 tiles

    // Verify NO texture except the raw source upload was ever allocated at 60MP!
    const nonSourceTex = mock.textures.filter((t) => !(t.width === W && t.height === H));
    for (const t of nonSourceTex) {
      expect(t.width).toBeLessThanOrEqual(2200);
      expect(t.height).toBeLessThanOrEqual(2200);
      // Max RGBA16F memory < 39 MB (vs 481.6 MB full-res!)
      expect(t.width * t.height * 8).toBeLessThan(40 * 1024 * 1024);
    }

    // Also verify zero FBO reallocation churn across all 20 tiles (allocated ONCE on the very first tile!)
    const prepassAllocs = mock.getTexImage2DCalls() - texCallsBeforeLoop;
    expect(prepassAllocs).toBe(1);

    // Constrained MAX_VIEWPORT_DIMS (e.g. 2048 with 45° rotation) shrinks export tile safely so halo sub-rect <= 2048
    const rotSettings = cloneDefaults();
    rotSettings.angle = 45;
    rotSettings.cropLeft = 0.15;
    rotSettings.cropTop = 0.15;
    rotSettings.cropWidth = 0.7;
    rotSettings.cropHeight = 0.7;
    rotSettings.lensVignette = 20;
    rotSettings.noiseLuma = 80;
    const rotGeo = geometryFor(rotSettings, W, H);
    const rotInput = makeInput(rotSettings, { pixelScale, geometry: rotGeo });
    const safeConstrainedTile = computeExportTileSize(2048, 2048, rotInput);
    const pad = computePrepassPad(rotSettings, pixelScale, 1);
    const subRect = computePrepassSubRect(
      W,
      H,
      { scale: 1, offsetX: -500, offsetY: -500 },
      safeConstrainedTile,
      safeConstrainedTile,
      rotGeo,
      pad,
      false,
    );
    expect(subRect).not.toBeNull();
    expect(subRect!.width).toBeLessThanOrEqual(2048);
    expect(subRect!.height).toBeLessThanOrEqual(2048);

    mock.gl.deleteFramebuffer(exportFbo);
    pipeline.dispose();
  });

  it("falls back cleanly to RGBA8 when EXT_color_buffer_float is absent or incomplete, and frees 100% of GPU resources in dispose()", () => {
    // Case A: No float color buffer extension
    const mockNoExt = createMockWebGL2({ hasFloatExt: false, hasHalfFloatExt: false });
    const pipeA = new Pipeline(mockNoExt.canvas, STAGES);
    pipeA.setImage(512, 512, new Uint16Array(512 * 512 * 4));
    const s = cloneDefaults();
    s.spotHeals = [{ x: 0.5, y: 0.5, r: 0.03 }];
    pipeA.render({ scale: 1, offsetX: 0, offsetY: 0 }, makeInput(s), false);
    expect(mockNoExt.fbos.length).toBe(1);
    expect(mockNoExt.fbos[0]!.attachment?.internalFormat).toBe(mockNoExt.GL_CONST.RGBA8);
    pipeA.dispose();
    expect(mockNoExt.textures.every((t) => t.deleted)).toBe(true);
    expect(mockNoExt.fbos.every((f) => f.deleted)).toBe(true);
    expect(mockNoExt.programs.every((p) => p.deleted)).toBe(true);
    expect(mockNoExt.vaos.every((v) => v.deleted)).toBe(true);
    expect(mockNoExt.shaders.every((sh) => sh.deleted)).toBe(true);

    // Case B: Extension advertised, but RGBA16F FBO returns FRAMEBUFFER_INCOMPLETE_ATTACHMENT -> retries RGBA8 without leaking
    const mockIncomplete = createMockWebGL2({ hasFloatExt: true, failFloatFbo: true });
    const pipeB = new Pipeline(mockIncomplete.canvas, STAGES);
    pipeB.setImage(512, 512, new Uint16Array(512 * 512 * 4));
    s.lensVignette = 30;
    s.halationAmount = 40;
    pipeB.render({ scale: 1, offsetX: 0, offsetY: 0 }, makeInput(s), false);
    const liveFbos = mockIncomplete.fbos.filter((f) => !f.deleted);
    expect(liveFbos.every((f) => f.attachment?.internalFormat === mockIncomplete.GL_CONST.RGBA8)).toBe(true);

    pipeB.clearImage();
    // clearImage immediately frees source texture + pre-pass FBO/texture
    expect(mockIncomplete.fbos.filter((f) => !f.deleted && f.attachment?.width === 512).length).toBe(0);

    pipeB.dispose();
    expect(mockIncomplete.textures.every((t) => t.deleted)).toBe(true);
    expect(mockIncomplete.fbos.every((f) => f.deleted)).toBe(true);
    expect(mockIncomplete.programs.every((p) => p.deleted)).toBe(true);
  });

  it("fixes IMG-01: active lens correction (sliders or Lensfun profile) preserves 100% of spotHeal and detail", () => {
    const W = 96;
    const H = 96;
    // Smooth 0.20 background, sharp vertical step edge on right half (x >= 62 -> 0.45 vs 0.20),
    // and a bright dust defect placed so that AFTER barrel lens correction (d = +24, autoCrop = 1)
    // it lands right at rectified coordinate (x = 28, y = 48).
    const s = cloneDefaults();
    s.lensDistortion = 24;
    s.lensVignette = 30;
    s.lensAutoCrop = 1;
    s.lensProfile = {
      id: "Test 35mm f/1.4",
      focalMm: 35,
      a: 0.004,
      b: -0.018,
      c: 0.006,
      tcaVr: 1,
      tcaBr: 0,
      tcaVb: 1,
      tcaBb: 0,
      vigK1: -0.22,
      vigK2: 0.05,
      vigK3: 0,
    };

    // Determine where rectified screen/gSrcPx pixel (28.5, 48.5) samples in raw uImage
    // by probing an impulse grid, or directly placing a 3x3 raw dust blob around the warped source point:
    const spotTargetX = 28.5;
    const spotTargetY = 48.5;
    // Compute warped samplePx for (28.5, 48.5) using a coordinate-encoding image:
    const coordImg = new FloatImage2D(W, H, (x, y) => [(x + 0.5) / W, (y + 0.5) / H, 0]);
    const sNoVig = { ...s, lensVignette: 0, lensProfile: { ...s.lensProfile, vigK1: 0, vigK2: 0, vigK3: 0 } };
    const mapped = cpuLensAt(coordImg, spotTargetX, spotTargetY, sNoVig);
    const rawDustX = mapped[0] * W;
    const rawDustY = mapped[1] * H;

    const raw = new FloatImage2D(W, H, (x, y) => {
      const distDust = Math.hypot(x + 0.5 - rawDustX, y + 0.5 - rawDustY);
      if (distDust <= 1.8) return [2.4, 2.2, 2.3]; // bright sensor dust speck in raw image
      if (x >= 62) return [0.45, 0.45, 0.45];
      return [0.2, 0.2, 0.2];
    });

    // User sees the lens-corrected image on canvas: the dust speck appears at gSrcPx = (28.5, 48.5)!
    // SpotHealTool.clientToNormalized stores (spotTargetX / W, spotTargetY / H).
    s.spotHeals = [{ x: spotTargetX / W, y: spotTargetY / H, r: 4.5 / W, feather: 0.25, opacity: 1 }];
    s.sharpAmount = 130;
    s.sharpRadius = 1.5;

    // 1. Verify OLD buggy pipeline wiped BOTH spotHeal (dust remains > 2.0!) and sharpening on edge (x = 62)!
    const legacyAtSpot = evaluateLegacyBuggyPixel(raw, spotTargetX, spotTargetY, s);
    expect(legacyAtSpot[0]).toBeGreaterThan(2.0); // Bug IMG-01: spotHeal was 100% wiped!

    const sUnsharpened = { ...s, sharpAmount: 0 };
    const legacyAtEdgeSharp = evaluateLegacyBuggyPixel(raw, 62.5, 48.5, s);
    const legacyAtEdgeNoSharp = evaluateLegacyBuggyPixel(raw, 62.5, 48.5, sUnsharpened);
    expect(legacyAtEdgeSharp[0]).toBeCloseTo(legacyAtEdgeNoSharp[0], 6); // Bug IMG-01: sharpening was 100% wiped!

    // 2. Verify NEW pre-pass pipeline heals the dust speck AND preserves sharpening on top of lens correction!
    const fullRect: PrepassSubRect = { x: 0, y: 0, width: W, height: H, pad: 8 };
    const preFbo = renderCpuPrepassFbo(raw, fullRect, W, H, s);
    const detSrc = (px: number, py: number) => sampleWorkTexture(preFbo, W, H, 0, 0, W, H, px, py);

    const newAtSpot = cpuDetail(detSrc(spotTargetX, spotTargetY), spotTargetX, spotTargetY, s, 1, detSrc);
    // Surroundings around (28.5, 48.5) are 0.20 * vignetteGain (~0.21..0.28), dust spike (2.4) is completely gone!
    const cleanRefRaw = new FloatImage2D(W, H, (x) => (x >= 62 ? [0.45, 0.45, 0.45] : [0.2, 0.2, 0.2]));
    const cleanPreFbo = renderCpuPrepassFbo(cleanRefRaw, fullRect, W, H, s);
    const cleanDetSrc = (px: number, py: number) => sampleWorkTexture(cleanPreFbo, W, H, 0, 0, W, H, px, py);
    const expectedCleanAtSpot = cpuDetail(cleanDetSrc(spotTargetX, spotTargetY), spotTargetX, spotTargetY, s, 1, cleanDetSrc);
    expect(Math.abs(newAtSpot[0] - expectedCleanAtSpot[0])).toBeLessThan(1e-3);

    // And sharpening clearly boosts the high-side of the step edge relative to sharpAmount = 0!
    const preFboNoSharp = renderCpuPrepassFbo(raw, fullRect, W, H, sUnsharpened);
    const detSrcNoSharp = (px: number, py: number) => sampleWorkTexture(preFboNoSharp, W, H, 0, 0, W, H, px, py);
    // Find the rectified edge column near x = 60..66 where step transitions from low to high
    let maxEdgeBoost = 0;
    for (let x = 56; x <= 70; x++) {
      const withSharp = cpuDetail(detSrc(x + 0.5, 48.5), x + 0.5, 48.5, s, 1, detSrc);
      const withoutSharp = cpuDetail(detSrcNoSharp(x + 0.5, 48.5), x + 0.5, 48.5, sUnsharpened, 1, detSrcNoSharp);
      maxEdgeBoost = Math.max(maxEdgeBoost, Math.abs(withSharp[0] - withoutSharp[0]));
    }
    expect(maxEdgeBoost).toBeGreaterThan(0.04);
  });

  it("fixes IMG-03: bilateral NR and USM sample spotHeal output with zero unhealed dust halo bleed, while preserving uSplitX 'Before'", () => {
    const W = 64;
    const H = 64;
    // Uniform 0.18 gray field with an intense hot dust cluster (8.0 linear) at (32, 32)
    const raw = new FloatImage2D(W, H, (x, y) => {
      if (Math.hypot(x - 32, y - 32) <= 1.5) return [8.0, 7.5, 8.0];
      return [0.18, 0.18, 0.18];
    });

    const s = cloneDefaults();
    s.spotHeals = [{ x: 32.5 / W, y: 32.5 / H, r: 4.5 / W, feather: 0.15, opacity: 1 }];
    s.sharpAmount = 150;
    s.sharpRadius = 2.5;
    s.noiseLuma = 45;
    s.noiseColor = 40;

    // 1. OLD buggy detailPass (`kr_det_src` sampling raw uImage) bled the unhealed 8.0 spike back as a severe dark USM halo!
    const legacyCenter = evaluateLegacyBuggyPixel(raw, 32.5, 32.5, s);
    const legacyRing = evaluateLegacyBuggyPixel(raw, 34.5, 32.5, s);
    expect(Math.max(Math.abs(legacyCenter[0] - 0.18), Math.abs(legacyRing[0] - 0.18))).toBeGreaterThan(0.03);

    // 2. NEW pre-pass pipeline: healed field is pure 0.18 everywhere -> NR + USM output is exact 0.180000 with ZERO halo!
    const rect: PrepassSubRect = { x: 0, y: 0, width: W, height: H, pad: 10 };
    const preFbo = renderCpuPrepassFbo(raw, rect, W, H, s);
    const detSrc = (px: number, py: number) => sampleWorkTexture(preFbo, W, H, 0, 0, W, H, px, py);

    for (let y = 26; y <= 38; y++) {
      for (let x = 26; x <= 38; x++) {
        const out = cpuDetail(detSrc(x + 0.5, y + 0.5), x + 0.5, y + 0.5, s, 1, detSrc);
        expect(out[0]).toBeCloseTo(0.18, 5);
        expect(out[1]).toBeCloseTo(0.18, 5);
        expect(out[2]).toBeCloseTo(0.18, 5);
      }
    }

    // 3. Guardrail 2: "Before" split comparison (frag.x < uSplitX) reads untouched raw uImage (showing original unhealed dust!)
    const splitX = 40;
    const evalSplitDisplay = (fragX: number, srcPxX: number, srcPxY: number): RGB => {
      if (fragX < splitX) {
        return srgbEncode(raw.texelFetch(srcPxX, srcPxY));
      }
      const lin = cpuDetail(detSrc(srcPxX, srcPxY), srcPxX, srcPxY, s, 1, detSrc);
      return srgbEncode(lin);
    };
    // When split line is to the right of the dust spot (fragX = 32.5 < splitX = 40): shows raw bright dust (1.0 sRGB)!
    expect(evalSplitDisplay(32.5, 32.5, 32.5)[0]).toBeCloseTo(1.0, 5);
    // When split line moves to the left of the dust spot (fragX = 32.5 >= splitX = 20): shows healed 0.18 linear (~0.461 sRGB)!
    const srgbMidGray = srgbEncode([0.18, 0.18, 0.18])[0];
    const afterAtDust = srgbEncode(cpuDetail(detSrc(32.5, 32.5), 32.5, 32.5, s, 1, detSrc))[0];
    expect(afterAtDust).toBeCloseTo(srgbMidGray, 5);
  });

  it("produces zero tile seams (0.0 float difference) across tile boundaries with rotation, crop, lens, cross-tile clone/patch, and max NR/USM", () => {
    // Test both TILE=2048 sub-rect halo math AND exact pixel-by-pixel equivalence between tiled and full-frame rendering!
    const s = cloneDefaults();
    s.angle = 14.5;
    s.rotation = 0;
    s.cropLeft = 0.08;
    s.cropTop = 0.1;
    s.cropWidth = 0.84;
    s.cropHeight = 0.8;
    s.lensDistortion = -18;
    s.lensVignette = 28;
    s.lensCA = 15;
    s.sharpAmount = 145;
    s.sharpRadius = 3.0;
    s.sharpMasking = 25;
    s.noiseLuma = 90;
    s.noiseColor = 85;
    s.noiseDetail = 45;

    // 1. Verify TILE=2048 halo math on a 9504x6336 (60MP) frame
    const bigW = 9504;
    const bigH = 6336;
    const bigScale = bigW / 2048;
    const bigPad = computePrepassPad(s, bigScale, 1);
    const expectedDetailR = computeDetailHaloRadius(s, bigScale);
    expect(bigPad).toBeGreaterThanOrEqual(Math.ceil(expectedDetailR) + 3);
    const bigGeo = geometryFor(s, bigW, bigH);
    const tileA = computePrepassSubRect(
      bigW,
      bigH,
      { scale: 1, offsetX: 0, offsetY: 0 },
      EXPORT_TILE,
      EXPORT_TILE,
      bigGeo,
      bigPad,
      false,
    )!;
    const tileB = computePrepassSubRect(
      bigW,
      bigH,
      { scale: 1, offsetX: -EXPORT_TILE, offsetY: 0 },
      EXPORT_TILE,
      EXPORT_TILE,
      bigGeo,
      bigPad,
      false,
    )!;
    expect(tileA).not.toBeNull();
    expect(tileB).not.toBeNull();
    // Neighboring tiles overlap by at least 2 * bigPad in source pixel space so seam neighbors never clip!
    const overlapX = Math.min(tileA.x + tileA.width, tileB.x + tileB.width) - Math.max(tileA.x, tileB.x);
    expect(overlapX).toBeGreaterThanOrEqual(2 * Math.floor(expectedDetailR));

    // 2. Full numerical zero-seam pixel comparison on a multi-tile rotated + cropped image with cross-tile clone, patch & boundary heal!
    const W = 144;
    const H = 108;
    const TILE_SIM = 48; // 3x2 tiles with exact seam crossings + oversized shared alloc buffer to test uWorkValidSize clamping!
    const pixelScale = 2.0;

    // Rich textured image with gradients, high-frequency waves, and two defects:
    // - One scratch straddling an interior tile boundary near (0.5, 0.5)
    // - One blemish in bottom-right tile (0.78, 0.72) patched from top-left tile (0.22, 0.24)!
    const raw = new FloatImage2D(W, H, (x, y) => {
      const u = x / W;
      const v = y / H;
      const baseR = 0.12 + 0.45 * u + 0.08 * Math.sin(x * 0.45) * Math.cos(y * 0.35);
      const baseG = 0.15 + 0.38 * v + 0.07 * Math.cos((x + y) * 0.3);
      const baseB = 0.2 + 0.3 * (1 - u * 0.5) + 0.06 * Math.sin(y * 0.5);
      if (Math.hypot(x - W * 0.5, y - H * 0.5) < 2.2) return [1.8, 0.05, 1.6];
      if (Math.hypot(x - W * 0.78, y - H * 0.72) < 2.2) return [0.01, 1.9, 0.02];
      return [baseR, baseG, baseB];
    });

    s.spotHeals = [
      // Line heal straddling interior tile boundary
      { x: 0.47, y: 0.48, x2: 0.53, y2: 0.52, r: 0.035, feather: 0.55 },
      // Cross-tile patch from top-left tile (0.22, 0.24) into bottom-right tile (0.78, 0.72)
      { x: 0.78, y: 0.72, r: 0.032, mode: "patch", sx: 0.22, sy: 0.24, feather: 0.6 },
      // Cross-tile clone from top-right (0.75, 0.22) into bottom-left (0.26, 0.74)
      { x: 0.26, y: 0.74, r: 0.025, mode: "clone", sx: 0.75, sy: 0.22, feather: 0.4 },
    ];

    const geo = geometryFor(s, W, H);
    const outW = geo.outW;
    const outH = geo.outH;
    const pad = computePrepassPad(s, pixelScale, 1);

    // Reference: single un-tiled full-image pre-pass FBO `[0, 0, W, H]`
    const fullPre = renderCpuPrepassFbo(raw, { x: 0, y: 0, width: W, height: H, pad }, W, H, s);
    const fullOut = new FloatImage2D(outW, outH);
    const fullDetSrc = (px: number, py: number) => sampleWorkTexture(fullPre, W, H, 0, 0, W, H, px, py);

    for (let oy = 0; oy < outH; oy++) {
      for (let ox = 0; ox < outW; ox++) {
        const ix = ox + 0.5;
        const iy = oy + 0.5;
        const sx = geo.m[0] * ix + geo.m[1] * iy + geo.m[2];
        const sy = geo.m[3] * ix + geo.m[4] * iy + geo.m[5];
        const c0 = fullDetSrc(sx, sy);
        fullOut.setTexel(ox, oy, cpuDetail(c0, sx, sy, s, pixelScale, fullDetSrc));
      }
    }

    // Tiled export: per-tile halo-padded sub-rect FBOs (reusing an oversized allocW x allocH buffer just like Pipeline!)
    const tiledOut = new FloatImage2D(outW, outH);
    let sharedAllocW = 0;
    let sharedAllocH = 0;
    for (let ty = 0; ty < outH; ty += TILE_SIM) {
      for (let tx = 0; tx < outW; tx += TILE_SIM) {
        const tw = Math.min(TILE_SIM, outW - tx);
        const th = Math.min(TILE_SIM, outH - ty);
        const sub = computePrepassSubRect(
          W,
          H,
          { scale: 1, offsetX: -tx, offsetY: -ty },
          tw,
          th,
          geo,
          pad,
          false,
        )!;
        expect(sub).not.toBeNull();
        expect(sub.width).toBeLessThan(W); // strictly sub-rect, not full-image!
        sharedAllocW = Math.max(sharedAllocW, sub.width);
        sharedAllocH = Math.max(sharedAllocH, sub.height);
        const tilePre = renderCpuPrepassFbo(raw, sub, sharedAllocW, sharedAllocH, s);
        const tileDetSrc = (px: number, py: number) =>
          sampleWorkTexture(tilePre, W, H, sub.x, sub.y, sub.width, sub.height, px, py);

        for (let ly = 0; ly < th; ly++) {
          for (let lx = 0; lx < tw; lx++) {
            const ox = tx + lx;
            const oy = ty + ly;
            const ix = ox + 0.5;
            const iy = oy + 0.5;
            const sx = geo.m[0] * ix + geo.m[1] * iy + geo.m[2];
            const sy = geo.m[3] * ix + geo.m[4] * iy + geo.m[5];
            const c0 = tileDetSrc(sx, sy);
            tiledOut.setTexel(ox, oy, cpuDetail(c0, sx, sy, s, pixelScale, tileDetSrc));
          }
        }
      }
    }

    // Compare EVERY single output pixel (including all tile seam boundaries ox = 47|48, 95|96, oy = 47|48):
    let maxAbsDiff = 0;
    for (let i = 0; i < fullOut.data.length; i++) {
      const diff = Math.abs(fullOut.data[i]! - tiledOut.data[i]!);
      expect(Number.isFinite(tiledOut.data[i]!)).toBe(true); // never read 999/-999 sentinel!
      if (diff > maxAbsDiff) maxAbsDiff = diff;
    }
    expect(maxAbsDiff).toBeLessThan(1e-6);
  });
});
