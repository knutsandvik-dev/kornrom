// h. Vignett: elliptisk (følger bildeformatet), myk overgang. Negativ = mørkere hjørner.
import type { PixelPass } from "../pass";

export const vignettePass: PixelPass = {
  id: "vignette",
  glsl: /* glsl */ `
uniform float uVignetteAmount; // −1 … +1
uniform float uVignetteStart;  // radius der vignetten begynner (0 = senter, 1 = hjørne)
vec3 pass_vignette(vec3 c) {
  if (uVignetteAmount == 0.0) return c;
  vec2 v = (gImgPx / uTexSize - 0.5) * 2.0;
  float r = length(v) * 0.70710678; // hjørne = 1
  float mask = smoothstep(uVignetteStart, uVignetteStart + 0.55, r);
  if (uVignetteAmount < 0.0) return c * (1.0 + uVignetteAmount * mask);
  return c + (1.0 - c) * (uVignetteAmount * mask);
}`,
  setUniforms(gl, loc, { settings: s }) {
    gl.uniform1f(loc("uVignetteAmount"), s.vignetteAmount / 100);
    gl.uniform1f(loc("uVignetteStart"), 0.1 + 0.6 * (s.vignetteMidpoint / 100));
  },
};
