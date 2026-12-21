// j. sRGB-koding (IEC 61966-2-1). Felles GLSL-hjelpere som tas med én gang i shaderen.
// Tonekurven (d) bruker srgbEncode; «før»-visningen bruker den direkte på lineært lys.

export const SRGB_GLSL = /* glsl */ `
vec3 srgbEncode(vec3 c) {
  c = clamp(c, 0.0, 1.0);
  vec3 lo = c * 12.92;
  vec3 hi = 1.055 * pow(max(c, vec3(1.0e-6)), vec3(1.0 / 2.4)) - 0.055;
  return mix(hi, lo, vec3(lessThanEqual(c, vec3(0.0031308))));
}
const vec3 LUMA709 = vec3(0.2126, 0.7152, 0.0722);
`;
