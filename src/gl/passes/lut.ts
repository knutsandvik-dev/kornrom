// f. 3D-LUT (.cube) som 3D-tekstur med trilineær filtrering + styrke.
// Brukes på sRGB-kodede verdier (perseptuelt rom), som de fleste kreative LUT-er forventer.
import type { PixelPass } from "../pass";
import { UNIT_LUT } from "../units";

export const lutPass: PixelPass = {
  id: "lut",
  glsl: /* glsl */ `
uniform highp sampler3D uLut;
uniform float uLutOn;
uniform float uLutStrength;
uniform float uLutSize;
vec3 pass_lut(vec3 c) {
  if (uLutOn < 0.5) return c;
  vec3 coord = clamp(c, 0.0, 1.0) * ((uLutSize - 1.0) / uLutSize) + 0.5 / uLutSize;
  vec3 graded = clamp(texture(uLut, coord).rgb, 0.0, 1.0);
  return mix(c, graded, uLutStrength);
}`,
  setUniforms(gl, loc, ctx) {
    gl.uniform1i(loc("uLut"), UNIT_LUT);
    const on = ctx.lutActive && ctx.settings.lutStrength > 0;
    gl.uniform1f(loc("uLutOn"), on ? 1 : 0);
    gl.uniform1f(loc("uLutStrength"), ctx.settings.lutStrength / 100);
    gl.uniform1f(loc("uLutSize"), Math.max(2, ctx.lutSize));
  },
};
