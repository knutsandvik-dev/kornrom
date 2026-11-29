// g. Halation: rødoransje glød rundt sterke lyskilder (lys som reflekteres fra filmens bakside
// tilbake gjennom det røde laget). Selve uskarpheten beregnes av HalationRenderer i lav
// oppløsning; her legges den til med «screen»-blanding, så hvite områder ikke klipper.
import type { PixelPass } from "../pass";
import { UNIT_HALATION } from "../units";

export const HALATION_TINT: [number, number, number] = [1.0, 0.32, 0.12];
/** Mengde 100 → eksponentiell styrke. */
const MAX_GAIN = 1.6;

export const halationPass: PixelPass = {
  id: "halation",
  glsl: /* glsl */ `
uniform sampler2D uHalationTex;
uniform float uHalationOn;
uniform float uHalationScale;
uniform float uHalationGain;
uniform vec3 uHalationTint;
vec3 pass_halation(vec3 c) {
  if (uHalationOn < 0.5) return c;
  float h = texture(uHalationTex, gImgPx / uTexSize).r * uHalationScale;
  vec3 add = clamp(uHalationTint * (1.0 - exp(-h * uHalationGain)), 0.0, 1.0);
  return 1.0 - (1.0 - c) * (1.0 - add);
}`,
  setUniforms(gl, loc, ctx) {
    gl.uniform1i(loc("uHalationTex"), UNIT_HALATION);
    gl.uniform1f(loc("uHalationOn"), ctx.halationActive ? 1 : 0);
    gl.uniform1f(loc("uHalationScale"), ctx.halationScale);
    gl.uniform1f(loc("uHalationGain"), (ctx.settings.halationAmount / 100) * MAX_GAIN);
    gl.uniform3fv(loc("uHalationTint"), HALATION_TINT);
  },
};
