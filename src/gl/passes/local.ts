// Lokale justeringer (trinn 19): gradert og radielt filter.
//   local_linear  (lineært lys, etter høylys/skygger): eksponering og temperatur
//   local_display (perseptuelt rom, etter HSL): kontrast og metning
// Maskevekten regnes ut én gang per piksel i local_linear og gjenbrukes (gLocW).
// Posisjonen er gSrcPx (kildebildet), så maskene følger motivet ved beskjæring og eksport.
import { MAX_MASKS } from "../../develop/localMasks";
import type { PixelPass } from "../pass";
import { whiteBalanceGains } from "./whiteBalance";

const N = MAX_MASKS;
const types = new Int32Array(N);
const geo = new Float32Array(N * 4);
const feather = new Float32Array(N);
const invert = new Float32Array(N);
const exposure = new Float32Array(N);
const wb = new Float32Array(N * 3);
const contrast = new Float32Array(N);
const saturation = new Float32Array(N);

export const localLinearPass: PixelPass = {
  id: "local_linear",
  glsl: /* glsl */ `
uniform int uLocCount;
uniform int uLocType[${N}];
uniform vec4 uLocGeo[${N}];
uniform float uLocFeather[${N}];
uniform float uLocInvert[${N}];
uniform float uLocExp[${N}];
uniform vec3 uLocWb[${N}];
uniform float uLocContrast[${N}];
uniform float uLocSat[${N}];
float gLocW[${N}];

float kr_localWeight(int i) {
  vec4 g = uLocGeo[i];
  float w;
  if (uLocType[i] == 0) {
    vec2 a = g.xy * uTexSize;
    vec2 ab = g.zw * uTexSize - a;
    float t = dot(gSrcPx - a, ab) / max(dot(ab, ab), 1.0);
    w = 1.0 - smoothstep(0.0, 1.0, t);
  } else {
    vec2 r = max(g.zw * uTexSize, vec2(1.0));
    float d = length((gSrcPx - g.xy * uTexSize) / r);
    float f = clamp(uLocFeather[i], 0.0, 1.0);
    w = 1.0 - smoothstep(1.0 - f, 1.0001, d);
  }
  return uLocInvert[i] > 0.5 ? 1.0 - w : w;
}

vec3 pass_local_linear(vec3 c) {
  for (int i = 0; i < ${N}; i++) gLocW[i] = 0.0;
  for (int i = 0; i < ${N}; i++) {
    if (i >= uLocCount) break;
    float w = kr_localWeight(i);
    gLocW[i] = w;
    if (w <= 0.0) continue;
    c *= exp2(uLocExp[i] * w) * pow(uLocWb[i], vec3(w));
  }
  return c;
}`,
  setUniforms(gl, loc, { settings }) {
    const masks = (settings.masks ?? []).slice(0, N);
    masks.forEach((m, i) => {
      types[i] = m.type === "radial" ? 1 : 0;
      geo.set([m.x1, m.y1, m.x2, m.y2], i * 4);
      feather[i] = m.feather / 100;
      invert[i] = m.invert ? 1 : 0;
      exposure[i] = m.exposure;
      wb.set(whiteBalanceGains(m.temperature, 0), i * 3);
      contrast[i] = (m.contrast / 100) * 0.5;
      saturation[i] = m.saturation / 100;
    });
    gl.uniform1i(loc("uLocCount"), masks.length);
    gl.uniform1iv(loc("uLocType"), types);
    gl.uniform4fv(loc("uLocGeo"), geo);
    gl.uniform1fv(loc("uLocFeather"), feather);
    gl.uniform1fv(loc("uLocInvert"), invert);
    gl.uniform1fv(loc("uLocExp"), exposure);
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
