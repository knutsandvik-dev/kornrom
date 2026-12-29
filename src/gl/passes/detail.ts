// a0. Detalj (trinn 21+): kantbevarende lysstyrke- og fargestøyreduksjon + skarphet.
//
// Støyreduksjon
//   lysstyrke: bilateral utjevning i log-rom styrt av uNrDetail (detaljbevarelse)
//   farge:     kantbevarende bilateral chroma-midling (unngår fargeblødning over skarpe kanter)
// Skarphet (uskarp maske på luminans, i stopp)
//   detalj = log2(L) − snitt(log2(L nabo)) → forsterkes; «Maske» demper flate områder (himmel, hud)
import type { DevelopSettings } from "../../develop/settings";
import type { PixelPass } from "../pass";

export function isDetailActive(
  s: Pick<DevelopSettings, "sharpAmount" | "noiseLuma" | "noiseColor">,
): boolean {
  return s.sharpAmount > 0 || s.noiseLuma > 0 || s.noiseColor > 0;
}

/** Maximum sampling radius in source pixels (`gSrcPx`) needed by `detailPass` (`2 * uNrR` vs `uSharpR`). */
export function computeDetailHaloRadius(
  s: Pick<DevelopSettings, "sharpAmount" | "sharpRadius" | "noiseLuma" | "noiseColor">,
  pixelScale = 1,
): number {
  const scale = Math.max(0.25, pixelScale || 1);
  const sharpR = s.sharpAmount > 0 ? Math.max(0.5, s.sharpRadius * scale) : 0;
  const nrOn = s.noiseLuma > 0 || s.noiseColor > 0;
  const nrR = nrOn ? Math.max(0.75, (1 + Math.max(s.noiseLuma, s.noiseColor) / 50) * scale) : 0;
  return Math.max(2 * nrR, sharpR);
}

export const detailPass: PixelPass = {
  id: "detail",
  glsl: /* glsl */ `
uniform float uDetOn;
uniform float uSharpAmt;   // 0 – 1,5
uniform float uSharpR;     // radius i kildepiksler
uniform float uSharpMask;  // 0 – 1
uniform float uNrLuma;     // 0 – 1
uniform float uNrColor;    // 0 – 1
uniform float uNrDetail;   // 0 – 1 (høyere = strammere kantbevarelse)
uniform float uNrR;        // radius i kildepiksler

const vec2 KR_DIRS[8] = vec2[8](
  vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
  vec2(0.7071, 0.7071), vec2(-0.7071, 0.7071), vec2(0.7071, -0.7071), vec2(-0.7071, -0.7071));

vec3 kr_det_src(vec2 p) {
#ifdef KR_WORK_SAMPLE
  return max(KR_WORK_SAMPLE(p), 0.0);
#else
  return max(texture(uImage, clamp(p / uTexSize, 0.0, 1.0)).rgb, 0.0);
#endif
}

float kr_det_l(vec3 c) {
  return max(dot(c, LUMA709), 1.0e-5);
}

vec3 pass_detail(vec3 c) {
  if (uDetOn < 0.5) return c;
  vec2 p = gSrcPx;
  c = max(c, 0.0);
  float lc = kr_det_l(c);

  if (uNrLuma > 0.0 || uNrColor > 0.0) {
    float logC = log2(lc);
    // Physical shot-noise weighting: shadows have lower SNR than highlights, so smooth shadows more strongly
    // while keeping bright midtones and highlights crisp.
    float ev = log2(lc / 0.18);
    float shadowWeight = mix(1.38, 0.72, smoothstep(-3.8, 1.2, ev));
    float detailScale = mix(1.45, 0.40, uNrDetail);
    float sigmaL = (0.08 + 0.72 * uNrLuma) * detailScale * shadowWeight;
    float sigmaC = (0.28 + 0.95 * uNrColor) * mix(1.25, 0.56, uNrDetail) * mix(1.22, 0.85, smoothstep(-3.5, 1.5, ev));
    float inv2L = 0.5 / max(sigmaL * sigmaL, 1.0e-4);
    float inv2C = 0.5 / max(sigmaC * sigmaC, 1.0e-4);

    float sumW = 1.0;
    float sumL = logC;
    vec3 sumChroma = c / lc;
    float sumWc = 1.0;
    for (int k = 1; k <= 2; k++) {
      float ring = float(k);
      float rw = k == 1 ? 1.0 : 0.62;
      for (int i = 0; i < 8; i++) {
        vec3 s = kr_det_src(p + KR_DIRS[i] * uNrR * ring);
        float ls = kr_det_l(s);
        float d = log2(ls) - logC;
        float d2 = d * d;
        float wl = rw * exp(-d2 * inv2L);
        float wc = rw * exp(-d2 * inv2C);
        sumW += wl;
        sumL += wl * log2(ls);
        sumChroma += wc * (s / ls);
        sumWc += wc;
      }
    }
    float lMix = clamp(uNrLuma * shadowWeight, 0.0, 1.0);
    float lNew = mix(lc, exp2(sumL / sumW), lMix);
    vec3 chroma = mix(c / lc, sumChroma / sumWc, uNrColor);
    c = chroma * lNew;
    lc = kr_det_l(c);
  }

  if (uSharpAmt > 0.0) {
    float lb = 0.0;
    for (int i = 0; i < 8; i++) lb += log2(kr_det_l(kr_det_src(p + KR_DIRS[i] * uSharpR)));
    lb /= 8.0;
    float detail = log2(lc) - lb;               // lokal kontrast i stopp
    float edge = abs(detail);
    float t = uSharpMask * 0.3;
    float m = uSharpMask <= 0.0 ? 1.0 : smoothstep(t, t + 0.1, edge);
    c *= exp2(clamp(detail * uSharpAmt * m, -0.6, 0.6));
  }
  return c;
}`,
  setUniforms(gl, loc, ctx) {
    const s = ctx.settings;
    const scale = Math.max(0.25, ctx.pixelScale || 1);
    const on = isDetailActive(s);
    gl.uniform1f(loc("uDetOn"), on ? 1 : 0);
    gl.uniform1f(loc("uSharpAmt"), s.sharpAmount / 100);
    gl.uniform1f(loc("uSharpR"), Math.max(0.5, s.sharpRadius * scale));
    gl.uniform1f(loc("uSharpMask"), s.sharpMasking / 100);
    gl.uniform1f(loc("uNrLuma"), s.noiseLuma / 100);
    gl.uniform1f(loc("uNrColor"), s.noiseColor / 100);
    gl.uniform1f(loc("uNrDetail"), (s.noiseDetail ?? 50) / 100);
    gl.uniform1f(loc("uNrR"), Math.max(0.75, (1 + Math.max(s.noiseLuma, s.noiseColor) / 50) * scale));
  },
};
