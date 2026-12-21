// c. Høylys/skygger: myke luminansmasker i log-rom (stopp relativt til mellomgrå 0,18).
// Gevinsten brukes likt på alle kanaler, så fargetonen bevares.
import type { PixelPass } from "../pass";

/** Maks endring i stopp ved glider på ±100. */
const MAX_EV = 1.5;
const MAX_WHITES_EV = 1.2;
const MAX_BLACKS_EV = 1.5;

export const highlightsShadowsPass: PixelPass = {
  id: "highlights_shadows",
  glsl: /* glsl */ `
uniform float uHighlightsEv;
uniform float uShadowsEv;
uniform float uWhitesEv;
uniform float uBlacksEv;
vec3 pass_highlights_shadows(vec3 c) {
  float l = max(dot(c, LUMA709), 1e-6);
  float ev = log2(l / 0.18);
  // Skygger: full effekt ≤ −4 EV, ingen over mellomgrå. Høylys: fra mellomgrå til +2 EV.
  float shadowMask = 1.0 - smoothstep(-4.0, 0.0, ev);
  float highlightMask = smoothstep(-0.5, 2.0, ev);
  // Hvitt og svart punkt: strammere ytterpunktsmasker.
  float whiteMask = smoothstep(0.5, 2.5, ev);
  float blackMask = 1.0 - smoothstep(-5.5, -2.5, ev);
  float gainEv = uShadowsEv * shadowMask + uHighlightsEv * highlightMask
    + uBlacksEv * blackMask + uWhitesEv * whiteMask;
  return c * exp2(gainEv);
}`,
  setUniforms(gl, loc, { settings }) {
    gl.uniform1f(loc("uHighlightsEv"), (settings.highlights / 100) * MAX_EV);
    gl.uniform1f(loc("uShadowsEv"), (settings.shadows / 100) * MAX_EV);
    gl.uniform1f(loc("uWhitesEv"), (settings.whites / 100) * MAX_WHITES_EV);
    gl.uniform1f(loc("uBlacksEv"), (settings.blacks / 100) * MAX_BLACKS_EV);
  },
};
