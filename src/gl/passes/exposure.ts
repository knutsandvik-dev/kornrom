// b. Eksponering: lineær forsterkning 2^EV. Må ligge i lineært lys (før tonekurven).
import type { PixelPass } from "../pass";

export const exposurePass: PixelPass = {
  id: "exposure",
  glsl: /* glsl */ `
uniform float uExposureGain;
vec3 pass_exposure(vec3 c) {
  return c * uExposureGain;
}`,
  setUniforms(gl, loc, { settings }) {
    gl.uniform1f(loc("uExposureGain"), Math.pow(2, settings.exposure));
  },
};
