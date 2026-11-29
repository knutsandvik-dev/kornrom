// d2. Preset-kurve i perseptuelt rom, per kanal (som på film – endrer også metningen litt).
// Kurven er forhåndsberegnet (monoton kubisk) til en 256×1-tekstur av pipelinen.
import type { PixelPass } from "../pass";
import { UNIT_CURVE } from "../units";

export const curvePass: PixelPass = {
  id: "curve",
  glsl: /* glsl */ `
uniform sampler2D uCurve;
uniform float uCurveOn;
float kr_curve(float x) {
  return texture(uCurve, vec2(clamp(x, 0.0, 1.0) * (255.0 / 256.0) + 0.5 / 256.0, 0.5)).r;
}
vec3 pass_curve(vec3 c) {
  if (uCurveOn < 0.5) return c;
  return vec3(kr_curve(c.r), kr_curve(c.g), kr_curve(c.b));
}`,
  setUniforms(gl, loc, ctx) {
    gl.uniform1i(loc("uCurve"), UNIT_CURVE);
    gl.uniform1f(loc("uCurveOn"), ctx.curveActive ? 1 : 0);
  },
};
