// Trinn 20: viser valgt lokal maske som rødt overlegg (bare i visningen – aldri i eksport/miniatyrer,
// der `maskView` ikke settes). Bruker vektene gLocW fra local_linear.
import type { PixelPass } from "../pass";

export const maskViewPass: PixelPass = {
  id: "mask_view",
  glsl: /* glsl */ `
uniform int uMaskView;
vec3 pass_mask_view(vec3 c) {
  if (uMaskView < 0) return c;
  float w = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i == uMaskView) w = gLocW[i];
  }
  return mix(c, vec3(1.0, 0.12, 0.08), clamp(w, 0.0, 1.0) * 0.55);
}`,
  setUniforms(gl, loc, ctx) {
    gl.uniform1i(loc("uMaskView"), ctx.maskView ?? -1);
  },
};
