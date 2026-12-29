// e1. HSL-fargemikser i perseptuelt rom: fargetone (±30°), metning og lysstyrke per fargeområde.
// Mellom to sentre blandes innstillingene mykt, og nesten-grå piksler påvirkes ikke.
import { HSL_COLORS, hslKey } from "../../develop/hsl";
import type { PixelPass } from "../pass";

const MAX_HUE_SHIFT = 30;
const hue = new Float32Array(8);
const sat = new Float32Array(8);
const lum = new Float32Array(8);

const HSL_CENTERS = [...HSL_COLORS.map((c) => c.hue), 360] as const;

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Pure TS mirror of the HSL band lookup (wrapping h=360.0 -> 0.0). */
export function evalHslBandDeltas(
  hsvX: number,
  hueArr: readonly number[],
  satArr: readonly number[],
  lumArr: readonly number[],
): { dh: number; ds: number; dl: number } {
  const raw = hsvX * 360;
  let h = ((raw % 360) + 360) % 360;
  if (h >= 360) h = 0;
  let dh = 0;
  let ds = 0;
  let dl = 0;
  for (let i = 0; i < 8; i++) {
    const a = HSL_CENTERS[i]!;
    const b = HSL_CENTERS[i + 1]!;
    if (h >= a && h < b) {
      const t = smoothstep(0, 1, (h - a) / (b - a));
      const j = (i + 1) % 8;
      dh = hueArr[i]! + (hueArr[j]! - hueArr[i]!) * t;
      ds = satArr[i]! + (satArr[j]! - satArr[i]!) * t;
      dl = lumArr[i]! + (lumArr[j]! - lumArr[i]!) * t;
    }
  }
  return { dh, ds, dl };
}

export const hslPass: PixelPass = {
  id: "hsl",
  glsl: /* glsl */ `
uniform float uHslOn;
uniform float uHslHue[8];
uniform float uHslSat[8];
uniform float uHslLum[8];
const float HSL_C[9] = float[9](${HSL_CENTERS.map((h) => h.toFixed(1)).join(", ")});

vec3 kr_rgb2hsv(vec3 c) {
  vec4 K = vec4(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g));
  vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
  float d = q.x - min(q.w, q.y);
  float e = 1.0e-10;
  return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

vec3 kr_hsv2rgb(vec3 c) {
  vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0 / 3.0, 1.0 / 3.0)) * 6.0 - 3.0);
  return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y);
}

vec3 pass_hsl(vec3 c) {
  if (uHslOn < 0.5) return c;
  vec3 hsv = kr_rgb2hsv(clamp(c, 0.0, 1.0));
  float s0 = hsv.y;
  if (s0 < 1.0e-4) return c;
  float h = mod(hsv.x * 360.0, 360.0);
  if (h >= 360.0) h = 0.0;
  float dh = 0.0;
  float ds = 0.0;
  float dl = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = HSL_C[i];
    float b = HSL_C[i + 1];
    if (h >= a && h < b) {
      float t = smoothstep(0.0, 1.0, (h - a) / (b - a));
      int j = (i + 1) % 8;
      dh = mix(uHslHue[i], uHslHue[j], t);
      ds = mix(uHslSat[i], uHslSat[j], t);
      dl = mix(uHslLum[i], uHslLum[j], t);
    }
  }
  float w = smoothstep(0.0, 0.2, s0);
  hsv.x = fract(hsv.x + dh * w / 360.0);
  hsv.y = clamp(s0 * (1.0 + ds * w), 0.0, 1.0);
  vec3 outc = kr_hsv2rgb(hsv);
  outc *= exp2(dl * 0.8 * w * s0);
  return clamp(outc, 0.0, 1.0);
}`,
  setUniforms(gl, loc, { settings: s }) {
    let on = false;
    HSL_COLORS.forEach((c, i) => {
      const h = s[hslKey(c.id, "Hue")];
      const sa = s[hslKey(c.id, "Sat")];
      const l = s[hslKey(c.id, "Lum")];
      hue[i] = (h / 100) * MAX_HUE_SHIFT;
      sat[i] = sa / 100;
      lum[i] = l / 100;
      if (h !== 0 || sa !== 0 || l !== 0) on = true;
    });
    gl.uniform1f(loc("uHslOn"), on ? 1 : 0);
    gl.uniform1fv(loc("uHslHue"), hue);
    gl.uniform1fv(loc("uHslSat"), sat);
    gl.uniform1fv(loc("uHslLum"), lum);
  },
};
