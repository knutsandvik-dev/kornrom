// Trinn 29+: objektivkorrigering med ekte Lensfun-matematikk (ptlens / poly3 / pa)
// kombinert med manuelle finjusteringer (auto-skalering mot svarte hjørner, lilla/grønn defringe).
// Kjører i lineær fase så korrigeringen følger utsnitt og eksport.
import type { DevelopSettings } from '../../develop/settings';
import type { PixelPass } from '../pass';

export function isLensCorrectionActive(
  s: Pick<DevelopSettings, 'lensDistortion' | 'lensVignette' | 'lensCA' | 'lensDefringe' | 'lensProfile'>,
): boolean {
  const d = Math.max(-100, Math.min(100, s.lensDistortion ?? 0));
  const v = Math.max(0, Math.min(100, s.lensVignette ?? 0));
  const ca = Math.max(-100, Math.min(100, s.lensCA ?? 0));
  const df = Math.max(0, Math.min(100, s.lensDefringe ?? 0));
  const lfActive = s.lensProfile ? 1 : 0;
  return Boolean(d || v || ca || df || lfActive);
}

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
// Lensfun exact profile uniforms
uniform float uLfActive;
uniform vec3 uLfDist;     // ptlens (a, b, c)
uniform vec4 uLfTca;      // poly3 (vr, br, vb, bb)
uniform vec3 uLfVig;      // pa (k1, k2, k3)

vec3 kr_lens_defringe(vec3 c, vec2 uv) {
  if (uLensDefringe <= 0.001) return c;
  vec2 px = vec2(1.0) / max(uTexSize, vec2(1.0));
  float lc = dot(c, LUMA709);
  float l1 = dot(max(texture(uImage, clamp(uv + vec2(px.x, 0.0), 0.0, 1.0)).rgb, 0.0), LUMA709);
  float l2 = dot(max(texture(uImage, clamp(uv - vec2(px.x, 0.0), 0.0, 1.0)).rgb, 0.0), LUMA709);
  float l3 = dot(max(texture(uImage, clamp(uv + vec2(0.0, px.y), 0.0, 1.0)).rgb, 0.0), LUMA709);
  float l4 = dot(max(texture(uImage, clamp(uv - vec2(0.0, px.y), 0.0, 1.0)).rgb, 0.0), LUMA709);
  float edge = max(max(abs(l1 - l2), abs(l3 - l4)), abs(lc - 0.25 * (l1 + l2 + l3 + l4)) * 1.6);
  float edgeMask = smoothstep(0.03, 0.22, edge / max(lc + 0.08, 0.08));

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

vec3 kr_lens_at(vec2 srcPx) {
  vec2 center = uTexSize * 0.5;
  float minDim = max(min(uTexSize.x, uTexSize.y), 1.0);
  float halfMin = minDim * 0.5;
  vec2 halfNorm = center / minDim;
  float rMax2 = dot(halfNorm, halfNorm);

  vec2 dPx = srcPx - center;
  float edgeScale = 1.0;
  if (uLensAutoCrop > 0.5) {
    // Estimate max radial pull from manual distortion + Lensfun ptlens so corners stay filled.
    float lfA = uLfActive > 0.5 ? uLfDist.x : 0.0;
    float lfB = uLfActive > 0.5 ? uLfDist.y : 0.0;
    float lfC = uLfActive > 0.5 ? uLfDist.z : 0.0;
    float lfD = 1.0 - lfA - lfB - lfC;
    float rCorner = length(center / halfMin);
    float lfEdge = lfA * rCorner * rCorner * rCorner + lfB * rCorner * rCorner + lfC * rCorner + lfD;
    float comb = 1.0;
    if (uLensDistortion > 0.0) comb *= 1.0 + uLensDistortion * max(halfNorm.x * halfNorm.x, halfNorm.y * halfNorm.y) * 0.92;
    else if (uLensDistortion < 0.0) comb *= max(0.55, 1.0 + uLensDistortion * rMax2 * 0.96);
    if (uLfActive > 0.5 && abs(lfEdge - 1.0) > 0.0005) {
      comb *= lfEdge > 1.0 ? lfEdge : max(0.65, lfEdge);
    }
    if (comb > 0.001) edgeScale = 1.0 / comb;
  }

  vec2 pScaled = dPx * edgeScale;
  vec2 q = pScaled / minDim;
  float r2 = dot(q, q);

  // Apply Lensfun ptlens radial distortion in half-min-dimension units.
  float lfScale = 1.0;
  float rLf = length(pScaled) / halfMin;
  if (uLfActive > 0.5 && (abs(uLfDist.x) > 1e-7 || abs(uLfDist.y) > 1e-7 || abs(uLfDist.z) > 1e-7)) {
    float a = uLfDist.x;
    float b = uLfDist.y;
    float cc = uLfDist.z;
    float d = 1.0 - a - b - cc;
    lfScale = a * rLf * rLf * rLf + b * rLf * rLf + cc * rLf + d;
  }
  float manScale = 1.0 + uLensDistortion * r2;
  vec2 srcOffset = pScaled * (lfScale * manScale);
  vec2 samplePx = center + srcOffset;
  vec2 uv = samplePx / uTexSize;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec3(0.0);

  vec3 corrected = max(texture(uImage, uv).rgb, 0.0);

  // Lensfun poly3 transverse chromatic aberration (TCA)
  if (uLfActive > 0.5) {
    float rRd2 = dot(srcOffset / halfMin, srcOffset / halfMin);
    float sR = uLfTca.y * rRd2 + uLfTca.x;
    float sB = uLfTca.w * rRd2 + uLfTca.z;
    if (abs(sR - 1.0) > 1e-5) {
      vec2 uvR = clamp((center + srcOffset * sR) / uTexSize, vec2(0.0), vec2(1.0));
      corrected.r = max(texture(uImage, uvR).r, 0.0);
    }
    if (abs(sB - 1.0) > 1e-5) {
      vec2 uvB = clamp((center + srcOffset * sB) / uTexSize, vec2(0.0), vec2(1.0));
      corrected.b = max(texture(uImage, uvB).b, 0.0);
    }
  }

  // Manual R/B CA fine-tuning
  if (abs(uLensCA) > 0.00001) {
    vec2 shift = q * (uLensCA * r2) / uTexSize;
    corrected.r = max(texture(uImage, clamp(uv + shift, vec2(0.0), vec2(1.0))).r, 0.0);
    corrected.b = max(texture(uImage, clamp(uv - shift, vec2(0.0), vec2(1.0))).b, 0.0);
  }
  corrected = kr_lens_defringe(corrected, uv);

  // Lensfun pa vignetting compensation: divide by (1 + k1*r^2 + k2*r^4 + k3*r^6)
  float lfVigGain = 1.0;
  if (uLfActive > 0.5 && (abs(uLfVig.x) > 1e-6 || abs(uLfVig.y) > 1e-6 || abs(uLfVig.z) > 1e-6)) {
    float rn = rLf / max(length(center / halfMin), 0.001);
    float rn2 = rn * rn;
    float rn4 = rn2 * rn2;
    float rn6 = rn4 * rn2;
    float falloff = 1.0 + uLfVig.x * rn2 + uLfVig.y * rn4 + uLfVig.z * rn6;
    lfVigGain = clamp(1.0 / max(falloff, 0.36), 1.0, 2.75);
  }

  // Manual vignette fine-tuning
  float rNorm = sqrt(r2 / max(rMax2, 0.001));
  float mid = mix(0.15, 0.85, uLensVignetteMid);
  float vigMask = smoothstep(mid - 0.35, 1.08, rNorm);
  float manGain = min(2.5, 1.0 + uLensVignette * vigMask * vigMask * 1.15);

  return max(corrected * (lfVigGain * manGain), 0.0);
}

vec3 kr_lens_sample(vec2 srcPx) {
  vec2 clampedPx = clamp(srcPx, vec2(0.5), max(uTexSize - vec2(0.5), vec2(0.5)));
  if (uLensEnabled < 0.5) {
    return texture(uImage, clampedPx / max(uTexSize, vec2(1.0))).rgb;
  }
  return kr_lens_at(clampedPx);
}

vec3 pass_lens_correction(vec3 c) {
  if (uLensEnabled < 0.5) return c;
#ifdef KR_MAIN_PASS
  if (uPrebaked > 0.5) return c;
#endif
  return kr_lens_at(gSrcPx);
}`,
  setUniforms(gl, loc, { settings: s }) {
    const d = Math.max(-100, Math.min(100, s.lensDistortion ?? 0));
    const v = Math.max(0, Math.min(100, s.lensVignette ?? 0));
    const vMid = Math.max(0, Math.min(100, s.lensVignetteMid ?? 50));
    const ca = Math.max(-100, Math.min(100, s.lensCA ?? 0));
    const df = Math.max(0, Math.min(100, s.lensDefringe ?? 0));
    const autoCrop = (s.lensAutoCrop ?? 1) >= 0.5 ? 1 : 0;
    const lf = s.lensProfile ?? null;
    const lfActive = lf ? 1 : 0;
    gl.uniform1f(loc('uLensDistortion'), d / 400);
    gl.uniform1f(loc('uLensVignette'), v / 100);
    gl.uniform1f(loc('uLensVignetteMid'), vMid / 100);
    gl.uniform1f(loc('uLensCA'), ca * 0.08);
    gl.uniform1f(loc('uLensDefringe'), df / 100);
    gl.uniform1f(loc('uLensAutoCrop'), autoCrop);
    gl.uniform1f(loc('uLfActive'), lfActive);
    gl.uniform3f(loc('uLfDist'), lf?.a ?? 0, lf?.b ?? 0, lf?.c ?? 0);
    gl.uniform4f(loc('uLfTca'), lf?.tcaVr ?? 1, lf?.tcaBr ?? 0, lf?.tcaVb ?? 1, lf?.tcaBb ?? 0);
    gl.uniform3f(loc('uLfVig'), lf?.vigK1 ?? 0, lf?.vigK2 ?? 0, lf?.vigK3 ?? 0);
    gl.uniform1f(loc('uLensEnabled'), isLensCorrectionActive(s) ? 1 : 0);
  },
};
