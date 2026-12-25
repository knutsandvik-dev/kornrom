// c. Høylys/skygger med kanalbevisst høylysrekonstruksjon, filmisk skulder og fargebevarende skyggeløft.
// Alt skjer i lineært lys relativt til mellomgrå (0,18).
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

vec3 kr_highlight_recover(vec3 c, float pullAmount) {
  float cMax = max(c.r, max(c.g, c.b));
  float cMin = min(c.r, min(c.g, c.b));
  if (cMax <= 0.80 || pullAmount <= 0.0) return c;

  // Kanaler nær klipping (>0.82) får dypere ratio-bevarende rekonstruksjon fra uklippede nabokanaler.
  float clipMask = smoothstep(0.80, 1.02, cMax);
  float asymMask = smoothstep(0.03, 0.25, cMax - cMin);
  float l = max(dot(c, LUMA709), 1e-6);
  float cMid = c.r + c.g + c.b - cMax - cMin;

  // Demper fargestikk (f.eks. magenta/cyan) og bevarer tekstur i delvis klippede sky-/hudtoner.
  float neighborRef = mix(cMin, cMid, 0.65);
  vec3 reconstructed = c * (neighborRef / max(cMax, 1e-4));
  vec3 neutral = vec3(mix(l, (cMin + cMid) * 0.5, 0.35));
  vec3 declip = mix(c, mix(neutral, reconstructed, asymMask * 0.55), clipMask * pullAmount * 0.66);

  // Myk filmisk høylysskulder over 0.72 slik at trukket himmel/hud beholder tekstur i stedet for flatt grått.
  float knee = smoothstep(0.70, 1.65, cMax);
  float shoulder = 1.0 / (1.0 + knee * pullAmount * 0.42);
  vec3 outC = declip * shoulder;

  // Lett naturlig avmetning i de aller lyseste høylysene ved kraftig gjenvinning.
  float outL = dot(outC, LUMA709);
  return mix(outC, vec3(outL), clipMask * pullAmount * 0.18);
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