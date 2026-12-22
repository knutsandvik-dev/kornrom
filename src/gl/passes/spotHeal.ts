// Lineært støv-, hår- og ripefjerningspass (WebGL2). Kjører før detalj/WB/tonekurve
// slik at fjernede merker automatisk får samme farge, lys og korn som resten av bildet.
import { MAX_SPOT_HEALS } from "../../develop/spotHeals";
import type { PixelPass } from "../pass";

const segBuf = new Float32Array(MAX_SPOT_HEALS * 4);
const radiusBuf = new Float32Array(MAX_SPOT_HEALS);

export const spotHealPass: PixelPass = {
  id: "spotHeal",
  glsl: /* glsl */ `
uniform int uSpotHealCount;
uniform vec4 uSpotHealSeg[${MAX_SPOT_HEALS}]; // (x1, y1, x2, y2) normalisert 0..1
uniform float uSpotHealRadius[${MAX_SPOT_HEALS}];

vec3 _spotHealSample(vec2 px) {
  vec2 uv = clamp(px / uTexSize, vec2(0.0), vec2(1.0));
  return texture(uImage, uv).rgb;
}

vec3 pass_spotHeal(vec3 c) {
  if (uSpotHealCount <= 0) return c;
  float longSide = max(uTexSize.x, uTexSize.y);
  for (int i = 0; i < ${MAX_SPOT_HEALS}; i++) {
    if (i >= uSpotHealCount) break;
    vec4 seg = uSpotHealSeg[i];
    vec2 a = seg.xy * uTexSize;
    vec2 b = seg.zw * uTexSize;
    vec2 ba = b - a;
    float baLen2 = dot(ba, ba);
    float h = baLen2 > 1e-4 ? clamp(dot(gSrcPx - a, ba) / baLen2, 0.0, 1.0) : 0.0;
    vec2 centerPx = a + ba * h;
    float radPx = max(1.5, uSpotHealRadius[i] * longSide);
    float dist = length(gSrcPx - centerPx);
    if (dist < radPx) {
      vec3 ringMean = vec3(0.0);
      vec3 samples[8];
      // For linjestrøk (riper/hår) prøver vi primært vinkelrett på strøket så vi unngår selve ripen.
      bool isLine = baLen2 > 4.0;
      vec2 tang = isLine ? normalize(ba) : vec2(1.0, 0.0);
      vec2 perp = vec2(-tang.y, tang.x);
      for (int k = 0; k < 8; k++) {
        vec2 dir;
        if (isLine) {
          float sgn = (k < 4) ? 1.0 : -1.0;
          float off = (float(k % 4) - 1.5) * 0.45;
          dir = normalize(perp * sgn + tang * off);
        } else {
          float ang = float(k) * 0.78539816;
          dir = vec2(cos(ang), sin(ang));
        }
        vec3 s1 = _spotHealSample(centerPx + dir * (radPx * 1.45));
        vec3 s2 = _spotHealSample(centerPx + dir * (radPx * 1.95));
        vec3 s = 0.65 * s1 + 0.35 * s2;
        samples[k] = s;
        ringMean += s;
      }
      ringMean *= 0.125;
      float meanLum = dot(ringMean, vec3(0.2126, 0.7152, 0.0722));
      vec3 acc = vec3(0.0);
      float wsum = 0.0;
      for (int k = 0; k < 8; k++) {
        float lum = dot(samples[k], vec3(0.2126, 0.7152, 0.0722));
        float w = 1.0 / (1.0 + 18.0 * abs(lum - meanLum));
        acc += samples[k] * w;
        wsum += w;
      }
      vec3 fill = acc / max(wsum, 1e-4);
      float mask = smoothstep(radPx, radPx * 0.42, dist);
      c = mix(c, fill, mask);
    }
  }
  return c;
}`,
  setUniforms(gl, loc, { settings }) {
    const spots = settings.spotHeals ?? [];
    const n = Math.min(MAX_SPOT_HEALS, spots.length);
    gl.uniform1i(loc("uSpotHealCount"), n);
    if (n === 0) return;
    for (let i = 0; i < n; i++) {
      const s = spots[i]!;
      segBuf[i * 4] = s.x;
      segBuf[i * 4 + 1] = s.y;
      segBuf[i * 4 + 2] = s.x2 ?? s.x;
      segBuf[i * 4 + 3] = s.y2 ?? s.y;
      radiusBuf[i] = s.r;
    }
    gl.uniform4fv(loc("uSpotHealSeg[0]"), segBuf);
    gl.uniform1fv(loc("uSpotHealRadius[0]"), radiusBuf);
  },
};
