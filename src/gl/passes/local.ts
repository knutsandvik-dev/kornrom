// Lokale justeringer (trinn 19, pensel i trinn 23): gradert, radielt og pensel.
//   local_linear  (lineært lys, etter høylys/skygger): eksponering og temperatur
//   local_display (perseptuelt rom, etter HSL): kontrast og metning
// Maskevekten regnes ut én gang per piksel i local_linear og gjenbrukes (gLocW).
// Posisjonen er gSrcPx (kildebildet), så maskene følger motivet ved beskjæring og eksport.
// Penselmasker tegnes til en 2D-tekstur-array (én lag per maske) på teksturenhet 4.
import { getCachedAiMask, resampleMaskR8 } from "../../develop/aiMaskCache";
import { brushSize, rasterizeBrush } from "../../develop/brushRaster";
import { MAX_MASKS } from "../../develop/localMasks";
import type { PixelPass } from "../pass";
import { whiteBalanceGains } from "./whiteBalance";

const N = MAX_MASKS;
const UNIT_BRUSH = 4;
const types = new Int32Array(N);
const geo = new Float32Array(N * 4);
const feather = new Float32Array(N);
const invert = new Float32Array(N);
const exposure = new Float32Array(N);
const highlights = new Float32Array(N);
const shadows = new Float32Array(N);
const wb = new Float32Array(N * 3);
const contrast = new Float32Array(N);
const saturation = new Float32Array(N);

interface BrushState {
  tex: WebGLTexture;
  w: number;
  h: number;
  keys: string[];
}
const brushStates = new WeakMap<WebGL2RenderingContext, BrushState>();
const strokeKeyCache = new WeakMap<readonly unknown[], string>();

function strokesKey(strokes: readonly unknown[]): string {
  let cached = strokeKeyCache.get(strokes);
  if (cached === undefined) {
    cached = JSON.stringify(strokes);
    strokeKeyCache.set(strokes, cached);
  }
  return cached;
}

export function disposeBrushState(gl: WebGL2RenderingContext): void {
  const state = brushStates.get(gl);
  if (state) {
    if (gl.isTexture(state.tex)) gl.deleteTexture(state.tex);
    brushStates.delete(gl);
  }
}

function brushState(gl: WebGL2RenderingContext, w: number, h: number): BrushState | null {
  const old = brushStates.get(gl);
  if (old && old.w === w && old.h === h && gl.isTexture(old.tex)) return old;
  if (old && gl.isTexture(old.tex)) gl.deleteTexture(old.tex);
  const tex = gl.createTexture();
  if (!tex) return null;
  gl.activeTexture(gl.TEXTURE0 + UNIT_BRUSH);
  gl.bindTexture(gl.TEXTURE_2D_ARRAY, tex);
  gl.texStorage3D(gl.TEXTURE_2D_ARRAY, 1, gl.R8, w, h, N);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D_ARRAY, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  const state: BrushState = { tex, w, h, keys: [] };
  brushStates.set(gl, state);
  return state;
}

export const localLinearPass: PixelPass = {
  id: "local_linear",
  glsl: /* glsl */ `
uniform int uLocCount;
uniform int uLocType[${N}];
uniform vec4 uLocGeo[${N}];
uniform float uLocFeather[${N}];
uniform float uLocInvert[${N}];
uniform float uLocExp[${N}];
uniform float uLocHighlights[${N}];
uniform float uLocShadows[${N}];
uniform vec3 uLocWb[${N}];
uniform float uLocContrast[${N}];
uniform float uLocSat[${N}];
uniform highp sampler2DArray uLocBrush;
float gLocW[${N}];

float kr_rgbHue(vec3 s) {
  float cMax = max(s.r, max(s.g, s.b));
  float cMin = min(s.r, min(s.g, s.b));
  float d = cMax - cMin;
  if (d < 1e-4) return 0.0;
  float h;
  if (cMax == s.r) h = mod((s.g - s.b) / d, 6.0);
  else if (cMax == s.g) h = (s.b - s.r) / d + 2.0;
  else h = (s.r - s.g) / d + 4.0;
  return h / 6.0;
}

float kr_localWeight(int i, vec3 linC) {
  vec4 g = uLocGeo[i];
  float w;
  if (uLocType[i] == 0) {
    vec2 a = g.xy * uTexSize;
    vec2 ab = g.zw * uTexSize - a;
    float t = dot(gSrcPx - a, ab) / max(dot(ab, ab), 1.0);
    w = 1.0 - smoothstep(0.0, 1.0, t);
  } else if (uLocType[i] == 1) {
    vec2 r = max(g.zw * uTexSize, vec2(1.0));
    float d = length((gSrcPx - g.xy * uTexSize) / r);
    float f = clamp(uLocFeather[i], 0.0, 1.0);
    w = 1.0 - smoothstep(1.0 - f, 1.0001, d);
  } else if (uLocType[i] == 2) {
    w = texture(uLocBrush, vec3(gSrcPx / uTexSize, g.x)).r;
  } else if (uLocType[i] == 3) {
    // Lysstyrkemaske: g.x = fra, g.y = til i perseptuell sRGB-luminans.
    vec3 s = pow(clamp(linC, 0.0, 1.0), vec3(1.0 / 2.2));
    float l = dot(s, LUMA709);
    float lo = min(g.x, g.y);
    float hi = max(g.x, g.y);
    float f = max(0.015, clamp(uLocFeather[i], 0.0, 1.0) * 0.35);
    float wLo = smoothstep(lo - f, lo + f * 0.25, l);
    float wHi = 1.0 - smoothstep(hi - f * 0.25, hi + f, l);
    w = wLo * wHi;
  } else {
    // Fargemaske: g.x = hue (0–1), g.y = bredde, g.z = min. metning.
    vec3 s = pow(clamp(linC, 0.0, 1.0), vec3(1.0 / 2.2));
    float cMax = max(s.r, max(s.g, s.b));
    float cMin = min(s.r, min(s.g, s.b));
    float sat = cMax > 1e-4 ? (cMax - cMin) / cMax : 0.0;
    float hue = kr_rgbHue(s);
    float dh = abs(hue - g.x);
    dh = min(dh, 1.0 - dh);
    float hw = max(0.02, g.y);
    float f = max(0.01, clamp(uLocFeather[i], 0.0, 1.0) * hw);
    float wH = 1.0 - smoothstep(max(0.0, hw - f), hw + f * 0.5, dh);
    float wS = smoothstep(g.z - 0.08, g.z + 0.10, sat);
    w = wH * wS;
  }
  return uLocInvert[i] > 0.5 ? 1.0 - w : w;
}

vec3 pass_local_linear(vec3 c) {
  for (int i = 0; i < ${N}; i++) gLocW[i] = 0.0;
  for (int i = 0; i < ${N}; i++) {
    if (i >= uLocCount) break;
    float w = kr_localWeight(i, c);
    gLocW[i] = w;
    if (w <= 0.0) continue;
    float hlEv = uLocHighlights[i];
    float shEv = uLocShadows[i];
    float localEv = uLocExp[i];
    if (abs(hlEv) > 0.001 || abs(shEv) > 0.001) {
      float lum = max(dot(max(c, 0.0), LUMA709), 1e-6);
      float ev = log2(lum / 0.18);
      float sMask = 1.0 - smoothstep(-4.2, 0.1, ev);
      float hMask = smoothstep(-0.6, 2.0, ev);
      localEv += hlEv * hMask + shEv * sMask;
    }
    c *= exp2(localEv * w) * pow(uLocWb[i], vec3(w));
  }
  return c;
}`,
  setUniforms(gl, loc, ctx) {
    const masks = (ctx.settings.masks ?? []).slice(0, N);

    // Kildebildets proporsjoner (rammen er rotert ved 90°/270°).
    const g = ctx.geometry;
    const odd = Math.round(ctx.settings.rotation ?? 0) % 2 !== 0;
    const aspect = g ? (odd ? g.frameH / g.frameW : g.frameW / g.frameH) : 1;
    const { w, h } = brushSize(aspect);
    const state = brushState(gl, w, h);

    let layer = 0;
    masks.forEach((m, i) => {
      if (m.type === "brush") {
        types[i] = 2;
        geo.set([layer, 0, 0, 0], i * 4);
        if (state) {
          const key = strokesKey(m.strokes ?? []);
          if (state.keys[layer] !== key) {
            const data = rasterizeBrush(m.strokes ?? [], w, h);
            gl.activeTexture(gl.TEXTURE0 + UNIT_BRUSH);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, state.tex);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, data);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
            state.keys[layer] = key;
          }
        }
        layer++;
      } else if (m.type === "subject") {
        types[i] = 2;
        geo.set([layer, 0, 0, 0], i * 4);
        if (state) {
          const bmp = m.aiFileId ? getCachedAiMask(m.aiFileId) : null;
          const key = bmp ? `ai:${m.aiFileId}` : `ai-wait:${m.aiFileId ?? 0}`;
          if (state.keys[layer] !== key) {
            const data = bmp ? resampleMaskR8(bmp, w, h) : new Uint8Array(w * h);
            gl.activeTexture(gl.TEXTURE0 + UNIT_BRUSH);
            gl.bindTexture(gl.TEXTURE_2D_ARRAY, state.tex);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
            gl.texSubImage3D(gl.TEXTURE_2D_ARRAY, 0, 0, 0, layer, w, h, 1, gl.RED, gl.UNSIGNED_BYTE, data);
            gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
            state.keys[layer] = key;
          }
        }
        layer++;
      } else {
        types[i] =
          m.type === "radial" ? 1 : m.type === "luminance" ? 3 : m.type === "color" ? 4 : 0;
        geo.set([m.x1, m.y1, m.x2, m.y2], i * 4);
      }
      feather[i] = m.feather / 100;
      invert[i] = m.invert ? 1 : 0;
      exposure[i] = m.exposure;
      highlights[i] = ((m.highlights ?? 0) / 100) * 1.4;
      shadows[i] = ((m.shadows ?? 0) / 100) * 1.4;
      wb.set(whiteBalanceGains(m.temperature, 0), i * 3);
      contrast[i] = (m.contrast / 100) * 0.5;
      saturation[i] = m.saturation / 100;
    });

    // Teksturen må alltid være bundet (samplere av ulik type kan ikke dele enhet).
    if (state) {
      gl.activeTexture(gl.TEXTURE0 + UNIT_BRUSH);
      gl.bindTexture(gl.TEXTURE_2D_ARRAY, state.tex);
    }
    gl.uniform1i(loc("uLocBrush"), UNIT_BRUSH);
    gl.uniform1i(loc("uLocCount"), masks.length);
    gl.uniform1iv(loc("uLocType"), types);
    gl.uniform4fv(loc("uLocGeo"), geo);
    gl.uniform1fv(loc("uLocFeather"), feather);
    gl.uniform1fv(loc("uLocInvert"), invert);
    gl.uniform1fv(loc("uLocExp"), exposure);
    gl.uniform1fv(loc("uLocHighlights"), highlights);
    gl.uniform1fv(loc("uLocShadows"), shadows);
    gl.uniform3fv(loc("uLocWb"), wb);
    gl.uniform1fv(loc("uLocContrast"), contrast);
    gl.uniform1fv(loc("uLocSat"), saturation);
  },
};

export const localDisplayPass: PixelPass = {
  id: "local_display",
  glsl: /* glsl */ `
vec3 pass_local_display(vec3 c) {
  for (int i = 0; i < ${N}; i++) {
    if (i >= uLocCount) break;
    float w = gLocW[i];
    if (w <= 0.0) continue;
    c = 0.46 + (c - 0.46) * max(1.0 + uLocContrast[i] * w, 0.0);
    float l = dot(c, LUMA709);
    c = l + (c - l) * max(1.0 + uLocSat[i] * w, 0.0);
  }
  return clamp(c, 0.0, 1.0);
}`,
  setUniforms() {
    // bruker uniforms og vekter fra local_linear
  },
};
