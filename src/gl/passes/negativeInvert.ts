// Ikke-destruktiv GPU-negativinvertering i Rediger (WebGL2, uten mellomfil).
// Kjører i lineært lys rett etter støvfjerning og før WB/eksponering/tonekurve/fargegradering.
import type { PixelPass } from "../pass";

export const negativeInvertPass: PixelPass = {
  id: "negativeInvert",
  glsl: /* glsl */ `
uniform int uNegInvert;     // 0 = av, 1 = fargenegativ, 2 = svart-hvitt-negativ
uniform vec3 uNegBase;      // målt filmbase (lineær RGB, 0.05..1.0)
uniform float uNegGamma;    // kontrast/gamma (0.4..2.5)

vec3 pass_negativeInvert(vec3 c) {
  if (uNegInvert <= 0) return c;
  float invG = 2.2 / max(uNegGamma, 0.25);
  if (uNegInvert == 2) {
    float lum = max(dot(c, vec3(0.2126, 0.7152, 0.0722)), 1e-4);
    float d = -log2(clamp(lum / max(dot(uNegBase, vec3(0.2126, 0.7152, 0.0722)), 0.05), 1e-4, 2.0)) * 0.30103;
    float norm = clamp((d - 0.08) / 1.85, 0.0, 1.0);
    float v = pow(norm, invG);
    return vec3(v);
  }
  vec3 t = max(c, vec3(1e-4)) / max(uNegBase, vec3(0.05));
  vec3 d = -log2(clamp(t, vec3(1e-4), vec3(2.0))) * 0.30103;
  vec3 norm = clamp((d - vec3(0.08)) / vec3(1.85), vec3(0.0), vec3(1.0));
  return pow(norm, vec3(invG));
}`,
  setUniforms(gl, loc, { settings }) {
    const mode = Math.round(settings.negInvert ?? 0);
    gl.uniform1i(loc("uNegInvert"), mode);
    if (mode <= 0) return;
    gl.uniform3f(
      loc("uNegBase"),
      Math.max(0.05, Math.min(1, settings.negBaseR ?? 0.92)),
      Math.max(0.05, Math.min(1, settings.negBaseG ?? 0.72)),
      Math.max(0.05, Math.min(1, settings.negBaseB ?? 0.50)),
    );
    gl.uniform1f(loc("uNegGamma"), Math.max(0.4, Math.min(2.5, settings.negGamma ?? 1.0)));
  },
};
