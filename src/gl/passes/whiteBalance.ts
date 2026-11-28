// a. Hvitbalanse: temperatur/tint som multiplikatorer i lineært RGB.
// Relativ til utgangspunktet (kamera-WB for RAW). Gevinstene normaliseres slik at
// luminansen til nøytral grå er uendret – WB skal ikke endre eksponeringen.
import type { PixelPass } from "../pass";

/** Maks endring i stopp (EV) per kanal ved glider på ±100. */
const TEMP_EV = 0.6;
const TINT_EV = 0.4;

export function whiteBalanceGains(temperature: number, tint: number): [number, number, number] {
  const t = (temperature / 100) * TEMP_EV;
  const g = (tint / 100) * TINT_EV;
  const r = Math.pow(2, t);
  const gg = Math.pow(2, -g); // positiv tint = magenta (mindre grønt)
  const b = Math.pow(2, -t);
  const luma = 0.2126 * r + 0.7152 * gg + 0.0722 * b;
  return [r / luma, gg / luma, b / luma];
}

export const whiteBalancePass: PixelPass = {
  id: "white_balance",
  glsl: /* glsl */ `
uniform vec3 uWbGains;
vec3 pass_white_balance(vec3 c) {
  return c * uWbGains;
}`,
  setUniforms(gl, loc, { settings }) {
    const [r, g, b] = whiteBalanceGains(settings.temperature, settings.tint);
    gl.uniform3f(loc("uWbGains"), r, g, b);
  },
};
