// d. Kontrast + filmisk tonekurve → overgang til perseptuelt (sRGB-kodet) rom.
//
// 1. RAW: myk høylysskulder i lineært lys (verdier over KNEE rulles mykt mot 1 i stedet
//    for å klippe hardt – tåler +EV uten «digitalt» utbrent hvitt). JPEG/PNG: ingen skulder.
// 2. sRGB-koding.
// 3. S-kurve rundt PIVOT (≈ mellomgrå i sRGB). Kontrast ≥ 1: potens-S med myk tå og skulder.
//    Kontrast < 1: lineær utflating rundt pivot (løfter svart, demper hvitt).
// RAW får en kamera-lik grunnkurve (BASE_RAW_EV, BASE_RAW) så bildet ikke ser mørkt og flatt ut ved 0.
import type { PixelPass } from "../pass";

const KNEE = 0.72;
const PIVOT = 0.46;
const BASE_RAW = 1.24;
/** Lett grunnlyft i EV for lineær RAW (LibRaw bruker no_auto_bright = 1). */
const BASE_RAW_EV = 0.28;
/** Kontrast ±100 → faktor 2^(±0.75). */
const CONTRAST_RANGE = 0.75;

export function curveExponent(contrast: number, sourceIsRaw: boolean): number {
  const base = sourceIsRaw ? BASE_RAW : 1;
  return base * Math.pow(2, (contrast / 100) * CONTRAST_RANGE);
}

/** Samme kurve i TypeScript (brukes i tester og senere i eksport-sjekker). */
export function toneCurve(v: number, exponent: number): number {
  const t = Math.min(1, Math.max(0, v));
  if (exponent < 1) return Math.min(1, Math.max(0, PIVOT + (t - PIVOT) * exponent));
  if (t <= PIVOT) return PIVOT * Math.pow(t / PIVOT, exponent);
  return 1 - (1 - PIVOT) * Math.pow((1 - t) / (1 - PIVOT), exponent);
}

export const toneCurvePass: PixelPass = {
  id: "tone_curve",
  glsl: /* glsl */ `
uniform float uShoulder;   // 1 = RAW (myk skulder), 0 = av
uniform float uCurveExp;
uniform highp sampler3D uFilmTex;
uniform float uFilmOn;
uniform float uFilmStrength;
uniform float uFilmExposure;
const float TC_KNEE = ${KNEE.toFixed(4)};
const float TC_PIVOT = ${PIVOT.toFixed(4)};
const float TC_RAW_GAIN = ${Math.pow(2, BASE_RAW_EV).toFixed(4)};

vec3 softShoulder(vec3 c) {
  vec3 over = max(c - TC_KNEE, 0.0);
  vec3 rolled = TC_KNEE + (1.0 - TC_KNEE) * (1.0 - exp(-over / (1.0 - TC_KNEE)));
  return mix(c, rolled, vec3(greaterThan(c, vec3(TC_KNEE))));
}

vec3 pass_tone_curve(vec3 c) {
 c = max(c, 0.0);
 if (uFilmOn > 0.5) {
   const float black = 0.0107977516;
   vec3 density = c * uFilmExposure * (1.0 - black) + black;
   vec3 code = clamp((685.0 + 300.0 * log2(density) / log2(10.0)) / 1023.0, 0.0, 1.0);
   vec3 film = clamp(texture(uFilmTex, code * (32.0 / 33.0) + 0.5 / 33.0).rgb, 0.0, 1.0);
   if (uFilmStrength >= 0.9999) return film;
   vec3 normal = c;
   if (uShoulder > 0.5) normal = softShoulder(normal * TC_RAW_GAIN);
   normal = srgbEncode(normal);
   if (uCurveExp < 1.0) normal = clamp(TC_PIVOT + (normal - TC_PIVOT) * uCurveExp, 0.0, 1.0);
   else {
     vec3 lo = TC_PIVOT * pow(max(normal / TC_PIVOT, vec3(1.0e-6)), vec3(uCurveExp));
     vec3 hi = 1.0 - (1.0 - TC_PIVOT) * pow(max((1.0 - normal) / (1.0 - TC_PIVOT), vec3(1.0e-6)), vec3(uCurveExp));
     normal = mix(hi, lo, vec3(lessThanEqual(normal, vec3(TC_PIVOT))));
   }
   return mix(normal, film, uFilmStrength);
 }
  if (uShoulder > 0.5) c = softShoulder(c * TC_RAW_GAIN);
  vec3 t = srgbEncode(c);
  if (uCurveExp < 1.0) {
    return clamp(TC_PIVOT + (t - TC_PIVOT) * uCurveExp, 0.0, 1.0);
  }
  vec3 lo = TC_PIVOT * pow(max(t / TC_PIVOT, vec3(1.0e-6)), vec3(uCurveExp));
  vec3 hi = 1.0 - (1.0 - TC_PIVOT) * pow(max((1.0 - t) / (1.0 - TC_PIVOT), vec3(1.0e-6)), vec3(uCurveExp));
  return mix(hi, lo, vec3(lessThanEqual(t, vec3(TC_PIVOT))));
}`,
  setUniforms(gl, loc, { settings, sourceIsRaw }) {
    gl.uniform1f(loc("uShoulder"), sourceIsRaw ? 1 : 0);
    gl.uniform1f(loc("uCurveExp"), curveExponent(settings.contrast, sourceIsRaw));
  },
};
