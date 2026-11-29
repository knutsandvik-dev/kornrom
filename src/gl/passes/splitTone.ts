// e2. Splitt-toning: farget løft i skygger og høylys, luminansbevarende forskyvning.
// Rene svarte og hvite holdes nøytrale.
import type { PixelPass } from "../pass";

/** Forskyvningens størrelse ved styrke 100. */
const MAX_OFFSET = 0.2;

/** Ren fargetone (HSV, full metning) minus luminansen → forskyvning som ikke endrer lysstyrken. */
export function splitOffset(hueDeg: number, strength: number): [number, number, number] {
  const h = (((hueDeg % 360) + 360) % 360) / 60;
  const x = 1 - Math.abs((h % 2) - 1);
  const [r, g, b] =
    h < 1 ? [1, x, 0] : h < 2 ? [x, 1, 0] : h < 3 ? [0, 1, x] : h < 4 ? [0, x, 1] : h < 5 ? [x, 0, 1] : [1, 0, x];
  const y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const k = (strength / 100) * MAX_OFFSET;
  return [(r - y) * k, (g - y) * k, (b - y) * k];
}

export const splitTonePass: PixelPass = {
  id: "split_tone",
  glsl: /* glsl */ `
uniform vec3 uSplitShadow;
uniform vec3 uSplitHighlight;
vec3 pass_split_tone(vec3 c) {
  float l = clamp(dot(c, LUMA709), 0.0, 1.0);
  float ws = (1.0 - smoothstep(0.05, 0.55, l)) * smoothstep(0.0, 0.08, l);
  float wh = smoothstep(0.45, 0.95, l) * (1.0 - smoothstep(0.97, 1.0, l));
  return clamp(c + uSplitShadow * ws + uSplitHighlight * wh, 0.0, 1.0);
}`,
  setUniforms(gl, loc, { settings: s }) {
    gl.uniform3fv(loc("uSplitShadow"), splitOffset(s.splitShadowHue, s.splitShadowSat));
    gl.uniform3fv(loc("uSplitHighlight"), splitOffset(s.splitHighlightHue, s.splitHighlightSat));
  },
};
