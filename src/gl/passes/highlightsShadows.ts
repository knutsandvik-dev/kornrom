// c. Høylys/skygger med kanalbevisst høylysrekonstruksjon, filmisk skulder og fargebevarende skyggeløft.
// Alt skjer i lineært lys relativt til mellomgrå (0,18).
import type { PixelPass } from "../pass";

/** Maks endring i stopp ved glider på ±100. */
const MAX_EV = 1.5;
const MAX_WHITES_EV = 1.2;
const MAX_BLACKS_EV = 1.5;
const LUMA709: readonly [number, number, number] = [0.2126, 0.7152, 0.0722];

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** Pure TS mirror of GLSL `kr_highlight_recover` for testing and validation. */
export function highlightRecover(
  c: readonly [number, number, number],
  pullAmount: number,
): [number, number, number] {
  const cMax = Math.max(c[0], c[1], c[2]);
  if (cMax <= 0.9 || pullAmount <= 0) return [c[0], c[1], c[2]];
  const clipThresh = 0.9;
  const rEx = Math.max(c[0] - clipThresh, 0);
  const gEx = Math.max(c[1] - clipThresh, 0);
  const bEx = Math.max(c[2] - clipThresh, 0);
  const k = pullAmount * 1.6;
  const outR = c[0] - rEx + rEx / (1 + k * rEx);
  const outG = c[1] - gEx + gEx / (1 + k * gEx);
  const outB = c[2] - bEx + bEx / (1 + k * bEx);
  const clipMask = smoothstep(0.95, 1.5, cMax);
  const outL = outR * LUMA709[0] + outG * LUMA709[1] + outB * LUMA709[2];
  const desat = clipMask * pullAmount * 0.22;
  return [
    outR + (outL - outR) * desat,
    outG + (outL - outG) * desat,
    outB + (outL - outB) * desat,
  ];
}

/** Pure TS mirror of GLSL `pass_highlights_shadows` for testing and validation. */
export function evalHighlightsShadows(
  c: readonly [number, number, number],
  opts: { highlights?: number; shadows?: number; whites?: number; blacks?: number },
): [number, number, number] {
  let r = Math.max(c[0], 0);
  let g = Math.max(c[1], 0);
  let b = Math.max(c[2], 0);
  const uHighlightsEv = ((opts.highlights ?? 0) / 100) * MAX_EV;
  const uShadowsEv = ((opts.shadows ?? 0) / 100) * MAX_EV;
  const uWhitesEv = ((opts.whites ?? 0) / 100) * MAX_WHITES_EV;
  const uBlacksEv = ((opts.blacks ?? 0) / 100) * MAX_BLACKS_EV;

  const l = Math.max(r * LUMA709[0] + g * LUMA709[1] + b * LUMA709[2], 1e-6);
  const ev = Math.log2(l / 0.18);
  const shadowMask = 1 - smoothstep(-4.2, 0.1, ev);
  const highlightMask = smoothstep(-0.6, 2.0, ev);
  const whiteMask = smoothstep(0.45, 2.4, ev);
  const blackMask = 1 - smoothstep(-5.5, -2.5, ev);

  const pull = Math.min(1, Math.max(0, -uHighlightsEv / 1.5));
  if (pull > 0) {
    [r, g, b] = highlightRecover([r, g, b], pull);
  }

  const gainEv =
    uShadowsEv * shadowMask +
    uHighlightsEv * highlightMask +
    uBlacksEv * blackMask +
    uWhitesEv * whiteMask;
  const gain = Math.pow(2, gainEv);
  let outR = r * gain;
  let outG = g * gain;
  let outB = b * gain;

  if (uShadowsEv > 0) {
    const lift = Math.min(1, Math.max(0, uShadowsEv / 1.5)) * shadowMask;
    const outL = outR * LUMA709[0] + outG * LUMA709[1] + outB * LUMA709[2];
    const sat = 1 + lift * 0.1;
    outR = Math.max(outL + (outR - outL) * sat, 0);
    outG = Math.max(outL + (outG - outL) * sat, 0);
    outB = Math.max(outL + (outB - outL) * sat, 0);
  }
  return [outR, outG, outB];
}

export const highlightsShadowsPass: PixelPass = {
  id: "highlights_shadows",
  glsl: /* glsl */ `
uniform float uHighlightsEv;
uniform float uShadowsEv;
uniform float uWhitesEv;
uniform float uBlacksEv;

vec3 kr_highlight_recover(vec3 c, float pullAmount) {
  float cMax = max(c.r, max(c.g, c.b));
  if (cMax <= 0.90 || pullAmount <= 0.0) return c;

  // Komprimer kun overskytende klippede verdier over terskelen så uklippede kanaler (<= 0.90)
  // og mettede farger ikke mørknes aggressivt.
  const float clipThresh = 0.90;
  vec3 excess = max(c - clipThresh, 0.0);
  vec3 outC = c - excess + excess / (1.0 + pullAmount * 1.6 * excess);

  // Myk avmetning kun på kraftig klippede høylys (> 0.95) for å dempe magenta-/cyan-fargestikk.
  float clipMask = smoothstep(0.95, 1.50, cMax);
  float outL = dot(outC, LUMA709);
  return mix(outC, vec3(outL), clipMask * pullAmount * 0.22);
}

vec3 pass_highlights_shadows(vec3 c) {
  c = max(c, 0.0);
  float l = max(dot(c, LUMA709), 1e-6);
  float ev = log2(l / 0.18);

  // Skygger: full effekt ≤ −4 EV, glir mykt ut mot mellomgrå.
  float shadowMask = 1.0 - smoothstep(-4.2, 0.1, ev);
  // Høylys: glir mykt inn fra −0,6 EV til +2,0 EV.
  float highlightMask = smoothstep(-0.6, 2.0, ev);
  // Hvitt og svart punkt: strammere ytterpunktsmasker.
  float whiteMask = smoothstep(0.45, 2.4, ev);
  float blackMask = 1.0 - smoothstep(-5.5, -2.5, ev);

  // Kanalbevisst gjenvinning før eksponeringsmultiplikasjonen når høylys trekkes ned.
  float pull = clamp(-uHighlightsEv / 1.5, 0.0, 1.0);
  if (pull > 0.0) {
    c = kr_highlight_recover(c, pull);
  }

  float gainEv = uShadowsEv * shadowMask + uHighlightsEv * highlightMask
    + uBlacksEv * blackMask + uWhitesEv * whiteMask;
  vec3 outC = c * exp2(gainEv);

  // Diskret fargebevaring når dype skygger løftes, så skyggene ikke blir kalkhvite/flate.
  if (uShadowsEv > 0.0) {
    float lift = clamp(uShadowsEv / 1.5, 0.0, 1.0) * shadowMask;
    float outL = dot(outC, LUMA709);
    outC = max(mix(vec3(outL), outC, 1.0 + lift * 0.10), 0.0);
  }
  return outC;
}`,
  setUniforms(gl, loc, { settings }) {
    gl.uniform1f(loc("uHighlightsEv"), (settings.highlights / 100) * MAX_EV);
    gl.uniform1f(loc("uShadowsEv"), (settings.shadows / 100) * MAX_EV);
    gl.uniform1f(loc("uWhitesEv"), (settings.whites / 100) * MAX_WHITES_EV);
    gl.uniform1f(loc("uBlacksEv"), (settings.blacks / 100) * MAX_BLACKS_EV);
  },
};