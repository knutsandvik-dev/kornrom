// e. Metning og vibrance i perseptuelt rom.
// Vibrance løfter mest i umettede farger og lite i allerede mettede (beskytter hud og himmel mot overdrivelse).
import type { PixelPass } from "../pass";

// Lineær RAW får et diskret grunnfargeløft så den ligger nærmere kameraets egen JPEG ved 0.
const BASE_RAW_SAT = 0.04;
const BASE_RAW_VIBRANCE = 0.14;

export const saturationPass: PixelPass = {
  id: "saturation",
  glsl: /* glsl */ `
uniform float uSaturation; // −1 … +1
uniform float uVibrance;   // −1 … +1
vec3 pass_saturation(vec3 c) {
  float luma = dot(c, LUMA709);
  float sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
  float vib = uVibrance >= 0.0 ? uVibrance * (1.0 - sat) * (1.0 - sat) : uVibrance;
  float factor = max(0.0, (1.0 + uSaturation) * (1.0 + vib));
  return clamp(luma + (c - luma) * factor, 0.0, 1.0);
}`,
  setUniforms(gl, loc, { settings, sourceIsRaw }) {
    const rawSat = sourceIsRaw ? BASE_RAW_SAT : 0;
    const rawVib = sourceIsRaw ? BASE_RAW_VIBRANCE : 0;
    gl.uniform1f(loc("uSaturation"), settings.saturation / 100 + rawSat);
    gl.uniform1f(loc("uVibrance"), settings.vibrance / 100 + rawVib);
  },
};
