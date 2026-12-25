// Trinn 29+: objektivkorrigering (radial fortegning med auto-fyll av kanter,
// vignettering med midtpunkt, rød/blå CA og lilla/grønn defringe).
// Kjører i lineær fase så korrigeringen følger utsnitt og eksport.
import type { PixelPass } from '../pass';

export const lensCorrectionPass: PixelPass = {
  id: 'lens_correction',
  glsl: /* glsl */ `
uniform float uLensDistortion;
uniform float uLensVignette;
uniform float uLensVignetteMid;
uniform float uLensCA;
uniform float uLensDefringe;
uniform float uLensAutoCrop;
uniform float uLensEnabled;

vec3 kr_lens_defringe(vec3 c, vec2 uv) {
  if (uLensDefringe <= 0.001) return c;
  // Detect high-contrast edge strength using neighboring luminance samples.
  vec2 px = vec2(1.0) / max(uTexSize, vec2(1.0));
  float lc = dot(c, LUMA709);
  float l1 = dot(max(texture(uImage, clamp(uv + vec2(px.x, 0.0), 0.0, 1.0)).rgb, 0.0), LUMA709);
  float l2 = dot(max(texture(uImage, clamp(uv - vec2(px.x, 0.0), 0.0, 1.0)).rgb, 0.0), LUMA709);
  float l3 = dot(max(texture(uImage, clamp(uv + vec2(0.0, px.y), 0.0, 1.0)).rgb, 0.0), LUMA709);
  float l4 = dot(max(texture(uImage, clamp(uv - vec2(0.0, px.y), 0.0, 1.0)).rgb, 0.0), LUMA709);
  float edge = max(max(abs(l1 - l2), abs(l3 - l4)), abs(lc - 0.25 * (l1 + l2 + l3 + l4)) * 1.6);
  float edgeMask = smoothstep(0.03, 0.22, edge / max(lc + 0.08, 0.08));

  // Suppress axial purple (high R & B vs G) and green (high G vs R & B) edge fringes.
  float rbMin = min(c.r, c.b);
  float purple = max(0.0, rbMin - c.g);
  float green = max(0.0, c.g - max(c.r, c.b));
  float strength = uLensDefringe * edgeMask;
  if (purple > 0.0) {
    float pMix = clamp(strength * smoothstep(0.0, 0.14, purple / max(lc + 0.05, 0.05)), 0.0, 0.92);
    c = mix(c, vec3(lc), pMix * 0.78);
  } else if (green > 0.0) {
    float gMix = clamp(strength * smoothstep(0.0, 0.14, green / max(lc + 0.05, 0.05)), 0.0, 0.92);
    c = mix(c, vec3(lc), gMix * 0.65);
  }
  return c;
}

vec3 pass_lens_correction(vec3 c) {
  if (uLensEnabled < 0.5) return c;
  vec2 center = uTexSize * 0.5;
  float minDim = max(min(uTexSize.x, uTexSize.y), 1.0);
  vec2 halfNorm = center / minDim;
  float rMax2 = dot(halfNorm, halfNorm);

  vec2 dPx = gSrcPx - center;
  // Auto-scale so radial distortion keeps all four edges filled without black corners.
  float edgeScale = 1.0;
  if (uLensAutoCrop > 0.5) {
    if (uLensDistortion > 0.0) {
      edgeScale = 1.0 / (1.0 + uLensDistortion * max(halfNorm.x * halfNorm.x, halfNorm.y * halfNorm.y) * 0.92);
    } else if (uLensDistortion < 0.0) {
      edgeScale = 1.0 / max(0.55, 1.0 + uLensDistortion * rMax2 * 0.96);
    }
  }
  vec2 pScaled = dPx * edgeScale;
  vec2 q = pScaled / minDim;
  float r2 = dot(q, q);
  vec2 samplePx = center + pScaled * (1.0 + uLensDistortion * r2);
  vec2 uv = samplePx / uTexSize;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);

  vec3 corrected = max(texture(uImage, uv).rgb, 0.0);
  if (abs(uLensCA) > 0.00001) {
    vec2 shift = q * (uLensCA * r2) / uTexSize;
    corrected.r = max(texture(uImage, clamp(uv + shift, vec2(0.0), vec2(1.0))).r, 0.0);
    corrected.b = max(texture(uImage, clamp(uv - shift, vec2(0.0), vec2(1.0))).b, 0.0);
  }
  corrected = kr_lens_defringe(corrected, uv);

  // Smooth midpoint-controlled radial vignette falloff compensation.
  float rNorm = sqrt(r2 / max(rMax2, 0.001));
  float mid = mix(0.15, 0.85, uLensVignetteMid);
  float vigMask = smoothstep(mid - 0.35, 1.08, rNorm);
  float gain = min(2.5, 1.0 + uLensVignette * vigMask * vigMask * 1.15);
  return max(corrected * gain, 0.0);
}`,
  setUniforms(gl, loc, { settings: s }) {
    const d = Math.max(-100, Math.min(100, s.lensDistortion ?? 0));
    const v = Math.max(0, Math.min(100, s.lensVignette ?? 0));
    const vMid = Math.max(0, Math.min(100, s.lensVignetteMid ?? 50));
    const ca = Math.max(-100, Math.min(100, s.lensCA ?? 0));
    const df = Math.max(0, Math.min(100, s.lensDefringe ?? 0));
    const autoCrop = (s.lensAutoCrop ?? 1) >= 0.5 ? 1 : 0;
    gl.uniform1f(loc('uLensDistortion'), d / 400);
    gl.uniform1f(loc('uLensVignette'), v / 100);
    gl.uniform1f(loc('uLensVignetteMid'), vMid / 100);
    gl.uniform1f(loc('uLensCA'), ca * 0.08);
    gl.uniform1f(loc('uLensDefringe'), df / 100);
    gl.uniform1f(loc('uLensAutoCrop'), autoCrop);
    gl.uniform1f(loc('uLensEnabled'), d || v || ca || df ? 1 : 0);
  },
};
