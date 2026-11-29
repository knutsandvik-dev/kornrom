// a0. Detalj (trinn 21): støyreduksjon og skarphet, helt først i pipelinen (lineært lys, før WB).
//
// Støyreduksjon
//   lysstyrke: kantbevarende utjevning (bilateral i log-rom) over to ringer naboer
//   farge:     fargen (c / luminans) midles over naboene – fjerner fargeflekker uten å gjøre bildet uskarpt
// Skarphet (uskarp maske på luminans, i stopp)
//   detalj = log2(L) − snitt(log2(L nabo)) → forsterkes; «Maske» demper flate områder (himmel, hud)
//
// Alt måles i forhåndsvisningens piksler og skaleres med pixelScale ved eksport/miniatyrer,
// så resultatet blir likt i full oppløsning. Naboene hentes rett fra kildeteksturen.
import type { PixelPass } from "../pass";

export const detailPass: PixelPass = {
  id: "detail",
  glsl: /* glsl */ `
uniform float uDetOn;
uniform float uSharpAmt;   // 0 – 1,5
uniform float uSharpR;     // radius i kildepiksler
uniform float uSharpMask;  // 0 – 1
uniform float uNrLuma;     // 0 – 1
uniform float uNrColor;    // 0 – 1
uniform float uNrR;        // radius i kildepiksler

const vec2 KR_DIRS[8] = vec2[8](
  vec2(1.0, 0.0), vec2(-1.0, 0.0), vec2(0.0, 1.0), vec2(0.0, -1.0),
  vec2(0.7071, 0.7071), vec2(-0.7071, 0.7071), vec2(0.7071, -0.7071), vec2(-0.7071, -0.7071));

vec3 kr_det_src(vec2 p) {
  return max(texture(uImage, p / uTexSize).rgb, 0.0);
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
    float sigma = 0.08 + 0.7 * uNrLuma;          // toleranse i stopp – høyere = mer utjevning
    float sumW = 1.0;
    float sumL = logC;
    vec3 sumChroma = c / lc;
    float sumWc = 1.0;
    for (int k = 1; k <= 2; k++) {
      float ring = float(k);
      float rw = k == 1 ? 1.0 : 0.6;
      for (int i = 0; i < 8; i++) {
        vec3 s = kr_det_src(p + KR_DIRS[i] * uNrR * ring);
        float ls = kr_det_l(s);
        float d = log2(ls) - logC;
        float w = rw * exp(-0.5 * d * d / (sigma * sigma));
        sumW += w;
        sumL += w * log2(ls);
        sumChroma += rw * (s / ls);
        sumWc += rw;
      }
    }
    float lNew = mix(lc, exp2(sumL / sumW), uNrLuma);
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
    const on = s.sharpAmount > 0 || s.noiseLuma > 0 || s.noiseColor > 0;
    gl.uniform1f(loc("uDetOn"), on ? 1 : 0);
    gl.uniform1f(loc("uSharpAmt"), s.sharpAmount / 100);
    gl.uniform1f(loc("uSharpR"), Math.max(0.5, s.sharpRadius * scale));
    gl.uniform1f(loc("uSharpMask"), s.sharpMasking / 100);
    gl.uniform1f(loc("uNrLuma"), s.noiseLuma / 100);
    gl.uniform1f(loc("uNrColor"), s.noiseColor / 100);
    gl.uniform1f(loc("uNrR"), Math.max(0.75, (1 + Math.max(s.noiseLuma, s.noiseColor) / 50) * scale));
  },
};
