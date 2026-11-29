// Trinn 22: klippevarsel (J) – rødt = minst én kanal utbrent, blått = helt svart.
// Bare i visningen; eksport, miniatyrer og histogram setter aldri clipWarn.
import type { PixelPass } from "../pass";

export const clipWarnPass: PixelPass = {
  id: "clip_warn",
  glsl: /* glsl */ `
uniform float uClipWarn;
vec3 pass_clip_warn(vec3 c) {
  if (uClipWarn < 0.5) return c;
  if (any(greaterThanEqual(c, vec3(0.998)))) return vec3(1.0, 0.12, 0.12);
  if (all(lessThanEqual(c, vec3(0.002)))) return vec3(0.2, 0.4, 1.0);
  return c;
}`,
  setUniforms(gl, loc, ctx) {
    gl.uniform1f(loc("uClipWarn"), ctx.clipWarn ? 1 : 0);
  },
};
