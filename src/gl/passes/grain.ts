// i. Filmkorn – siste kreative pass, i perseptuelt rom (etter tonekurven).
//
// Krav (fra spesifikasjonen):
// - Ser ut som film, ikke digital støy: gradientstøy (Perlin) i tre oktaver, ikke hvit støy per piksel.
// - Deterministisk: seed fra hash av filstien. Samme bilde + innstillinger = identisk korn. Ingen animasjon.
// - Størrelse i BILDEPIKSLER (pikslene i forhåndsvisningen = lengste side ≤ 2560), slik at kornet
//   følger bildet ved zoom. Ved 100 % zoom evalueres kornet i pikselsentre – nøyaktig slik eksport gjør.
//   Eksport i annen oppløsning skalerer koordinatene (uGrainCoordScale), så kornet blir likt relativt
//   til bildet – som på ekte film, der kornet er en del av negativet.
// - Luminansrespons: mest i mellomtoner, mindre i dype skygger, nesten ingen i rene høylys.
// - Overlay-lignende: amplituden skaleres med en L·(1−L)-formet vekt, så svart og hvitt forblir rene
//   (ikke additiv grå støy som løfter svartnivået).
// - Ved utzooming (én skjermpiksel dekker flere bildepiksler) dempes de fineste oktavene i samme grad
//   som de ville blitt midlet bort. Tilpasset visning er derfor en tilnærming; 100 % er eksakt.
import type { PixelPass } from "../pass";

/** amount 100 → standardavvik i perseptuelle enheter ved maks luminansvekt. */
const MAX_STRENGTH = 0.085;
/** Normaliserer Perlin-støy (std ≈ 0,2155) til std ≈ 1. */
const NOISE_NORM = 1 / 0.2155;

export const grainPass: PixelPass = {
  id: "grain",
  glsl: /* glsl */ `
uniform float uGrainStrength;   // 0 = av
uniform float uGrainSize;       // kornstørrelse i bildepiksler
uniform float uGrainRoughness;  // 0 = mykt, 1 = grovt/skarpt
uniform float uGrainColor;      // 0 = monokromt, 1 = uavhengig per kanal
uniform uint  uGrainSeed;
uniform float uGrainCoordScale; // 1 i forhåndsvisning; eksport: forhåndsvisningsstørrelse / eksportstørrelse

const float GRAIN_NORM = ${NOISE_NORM.toFixed(5)};
// Luminansvekt L^a·(1−L)^b, normalisert til maks 1. a < b → mer korn i skygger enn i høylys.
const float GRAIN_A = 0.85;
const float GRAIN_B = 1.25;
const float GRAIN_PEAK = GRAIN_A / (GRAIN_A + GRAIN_B);

uint kr_pcg3d(uvec3 v) {
  v = v * 1664525u + 1013904223u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  v ^= v >> 16u;
  v.x += v.y * v.z; v.y += v.z * v.x; v.z += v.x * v.y;
  return v.x;
}

vec2 kr_grad(ivec2 cell, uint seed) {
  float a = float(kr_pcg3d(uvec3(uvec2(cell), seed))) * (6.28318530718 / 4294967296.0);
  return vec2(cos(a), sin(a));
}

// 2D gradientstøy (Perlin) med kvintisk interpolasjon. Gjennomsnitt 0.
float kr_gnoise(vec2 p, uint seed) {
  vec2 i = floor(p);
  vec2 f = p - i;
  ivec2 c = ivec2(i);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n00 = dot(kr_grad(c, seed), f);
  float n10 = dot(kr_grad(c + ivec2(1, 0), seed), f - vec2(1.0, 0.0));
  float n01 = dot(kr_grad(c + ivec2(0, 1), seed), f - vec2(0.0, 1.0));
  float n11 = dot(kr_grad(c + ivec2(1, 1), seed), f - vec2(1.0, 1.0));
  return mix(mix(n00, n10, u.x), mix(n01, n11, u.x), u.y);
}

// Tre oktaver (2×, 1×, ½× størrelse). Ruhet flytter vekt fra grov til fin oktav.
// footprint = bildepiksler per skjermpiksel; oktaver mindre enn dette dempes (midling).
float kr_grainNoise(vec2 p, uint seed, float footprint) {
  float s0 = uGrainSize * 2.0;
  float s1 = uGrainSize;
  float s2 = uGrainSize * 0.5;
  float w0 = 0.6 * (1.0 - uGrainRoughness);
  float w1 = 1.0;
  float w2 = 0.9 * uGrainRoughness;
  float norm = inversesqrt(w0 * w0 + w1 * w1 + w2 * w2);
  float n = w0 * min(1.0, s0 / footprint) * kr_gnoise(p / s0, seed)
          + w1 * min(1.0, s1 / footprint) * kr_gnoise(p / s1 + 17.31, seed + 101u)
          + w2 * min(1.0, s2 / footprint) * kr_gnoise(p / s2 + 43.77, seed + 211u);
  return n * norm * GRAIN_NORM;
}

vec3 pass_grain(vec3 c) {
  if (uGrainStrength <= 0.0) return c;
  // Ved forstørrelse: evaluer i pikselsenteret, slik at kornet er pikselnøyaktig som i eksport.
  vec2 px = gImgScale >= 1.0 ? floor(gSrcPx) + 0.5 : gSrcPx;
  vec2 p = px * uGrainCoordScale;
  float footprint = max(1.0, uGrainCoordScale / gImgScale);

  float mono = kr_grainNoise(p, uGrainSeed, footprint);
  vec3 n = vec3(mono);
  if (uGrainColor > 0.0) {
    vec3 rgb = vec3(
      kr_grainNoise(p, uGrainSeed + 1000u, footprint),
      kr_grainNoise(p, uGrainSeed + 2000u, footprint),
      kr_grainNoise(p, uGrainSeed + 3000u, footprint));
    float k = uGrainColor;
    // Blanding av uavhengig støy reduserer variansen – kompenser slik at styrken er lik.
    n = (mono * (1.0 - k) + rgb * k) * inversesqrt((1.0 - k) * (1.0 - k) + k * k);
  }

  float l = clamp(dot(c, LUMA709), 0.0, 1.0);
  float peak = pow(GRAIN_PEAK, GRAIN_A) * pow(1.0 - GRAIN_PEAK, GRAIN_B);
  float weight = pow(max(l, 1.0e-6), GRAIN_A) * pow(max(1.0 - l, 1.0e-6), GRAIN_B) / peak;
  return clamp(c + n * (uGrainStrength * weight), 0.0, 1.0);
}`,
  setUniforms(gl, loc, { settings, grainSeed, grainCoordScale }) {
    gl.uniform1f(loc("uGrainStrength"), (settings.grainAmount / 100) * MAX_STRENGTH);
    gl.uniform1f(loc("uGrainSize"), settings.grainSize);
    gl.uniform1f(loc("uGrainRoughness"), settings.grainRoughness);
    gl.uniform1f(loc("uGrainColor"), settings.grainColor);
    gl.uniform1ui(loc("uGrainSeed"), grainSeed >>> 0);
    gl.uniform1f(loc("uGrainCoordScale"), grainCoordScale);
  },
};

/** FNV-1a (32 bit) av en streng – seed for kornet. Brukes også av eksport (trinn 7). */
export function grainSeedFor(key: string): number {
  let h = 0x811c9dc5;
  const bytes = new TextEncoder().encode(key);
  for (const b of bytes) {
    h ^= b;
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}
