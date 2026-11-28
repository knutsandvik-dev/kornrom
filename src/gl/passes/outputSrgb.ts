// j. Lineært lys → sRGB-kodet (IEC 61966-2-1) for visning. Klipper til [0, 1].
import type { PixelPass } from "../pass";

export const outputSrgbPass: PixelPass = {
  id: "output_srgb",
  glsl: /* glsl */ `
vec3 pass_output_srgb(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, vec3(lessThanEqual(c, vec3(0.0031308))));
}`,
  setUniforms() {
    // ingen parametre
  },
};
