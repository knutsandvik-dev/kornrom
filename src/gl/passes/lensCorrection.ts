// Trinn 29: manuell objektivkorrigering, uten ekstern profildatabase.
// Første pass i lineær fase. Kildekoordinater gjør at korrigeringen følger utsnitt og eksport.
import type { PixelPass } from '../pass';

export const lensCorrectionPass: PixelPass = {
  id: 'lens_correction',
  glsl: /* glsl */ `
uniform float uLensDistortion;
uniform float uLensVignette;
uniform float uLensCA;
uniform float uLensEnabled;

vec3 pass_lens_correction(vec3 c) {
  if (uLensEnabled < 0.5) return c;
  vec2 center = uTexSize * 0.5;
  vec2 q = (gSrcPx - center) / max(min(uTexSize.x, uTexSize.y), 1.0);
  float r2 = dot(q, q);
  // Empirisk radial mapping. Positive values pull corner pixels inward.
  vec2 samplePx = center + (gSrcPx - center) * (1.0 + uLensDistortion * r2);
  vec2 uv = samplePx / uTexSize;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);
  vec3 corrected = texture(uImage, uv).rgb;
  if (abs(uLensCA) > 0.00001) {
    vec2 shift = q * (uLensCA * r2) / uTexSize;
    corrected.r = texture(uImage, clamp(uv + shift, vec2(0.0), vec2(1.0))).r;
    corrected.b = texture(uImage, clamp(uv - shift, vec2(0.0), vec2(1.0))).b;
  }
  // Brighten corners to compensate lens falloff. Limit gain to avoid noise explosions.
  float gain = min(2.5, 1.0 + uLensVignette * r2);
  return max(corrected * gain, 0.0);
}`,
  setUniforms(gl, loc, { settings: s }) {
    const d = Math.max(-100, Math.min(100, s.lensDistortion ?? 0));
    const v = Math.max(0, Math.min(100, s.lensVignette ?? 0));
    const ca = Math.max(-100, Math.min(100, s.lensCA ?? 0));
    gl.uniform1f(loc('uLensDistortion'), d / 400);
    gl.uniform1f(loc('uLensVignette'), v / 100);
    gl.uniform1f(loc('uLensCA'), ca * 0.08);
    gl.uniform1f(loc('uLensEnabled'), d || v || ca ? 1 : 0);
  },
};
