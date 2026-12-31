// Lineært retusjeringspass (WebGL2): støv, flekker, hår og riper.
// Kjører før detalj/WB/tonekurve slik at reparerte områder automatisk får samme farge, lys og korn.
// Støtter fire moduser pakket i to vec4[64]-uniformer (128 slots — trygt innenfor WebGL2-grensen):
//   0 = heal   (auto-ring / vinkelrett langs linjestrøk)
//   1 = clone  (direkte kopi fra valgt kilde (sx, sy))
//   2 = patch  (tekstur fra kilde (sx, sy), farge-/lystilpasset til målets omgivelser)
//   3 = redeye (demper blits-rødt i pupill til mørk nøytral pupilltone, skåner gjenskinn/hud)
import type { DevelopSettings } from "../../develop/settings";
import {
  DEFAULT_SPOT_FEATHER,
  DEFAULT_SPOT_OPACITY,
  MAX_SPOT_HEALS,
  spotHealMode,
} from "../../develop/spotHeals";
import type { PixelPass } from "../pass";

export function isSpotHealActive(s: Pick<DevelopSettings, "spotHeals">): boolean {
  return (s.spotHeals?.length ?? 0) > 0;
}

const segBuf = new Float32Array(MAX_SPOT_HEALS * 4);
const srcBuf = new Float32Array(MAX_SPOT_HEALS * 4);

function packMeta(modeCode: number, feather: number, opacity: number): number {
  const fByte = Math.max(0, Math.min(255, Math.round(feather * 255)));
  const oByte = Math.max(0, Math.min(255, Math.round(opacity * 255)));
  // Eksakt heltall i IEEE float32 (18 av 24 mantissabit).
  return modeCode * 65536 + fByte * 256 + oByte;
}

export const spotHealPass: PixelPass = {
  id: "spotHeal",
  glsl: /* glsl */ `
uniform int uSpotHealCount;
uniform vec4 uSpotHealSeg[${MAX_SPOT_HEALS}]; // (x1, y1, x2, y2) normalisert 0..1
uniform vec4 uSpotHealSrc[${MAX_SPOT_HEALS}]; // (sx, sy, r, packedMeta)

vec3 _spotHealSample(vec2 px) {
#ifdef KR_SPOT_SAMPLE
  return KR_SPOT_SAMPLE(px);
#else
  vec2 clampedPx = clamp(px, vec2(0.5), max(uTexSize - vec2(0.5), vec2(0.5)));
  return texture(uImage, clampedPx / max(uTexSize, vec2(1.0))).rgb;
#endif
}

vec3 _spotRingAvg(vec2 centerPx, float radPx, bool isLine, vec2 tang, vec2 perp) {
  vec3 samples[8];
  vec3 ringMean = vec3(0.0);
  for (int k = 0; k < 8; k++) {
    vec2 dir;
    if (isLine) {
      float sgn = (k < 4) ? 1.0 : -1.0;
      float off = (float(k < 4 ? k : k - 4) - 1.5) * 0.45;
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
  return acc / max(wsum, 1e-4);
}

vec3 pass_spotHeal(vec3 c) {
  if (uSpotHealCount <= 0) return c;
#ifdef KR_MAIN_PASS
  if (uPrebaked > 0.5) return c;
#endif
  float longSide = max(uTexSize.x, uTexSize.y);
  for (int i = 0; i < ${MAX_SPOT_HEALS}; i++) {
    if (i >= uSpotHealCount) break;
    vec4 seg = uSpotHealSeg[i];
    vec4 srcMeta = uSpotHealSrc[i];
    vec2 a = seg.xy * uTexSize;
    vec2 b = seg.zw * uTexSize;
    vec2 ba = b - a;
    float baLen2 = dot(ba, ba);
    float h = baLen2 > 1e-4 ? clamp(dot(gSrcPx - a, ba) / baLen2, 0.0, 1.0) : 0.0;
    vec2 centerPx = a + ba * h;
    float radPx = max(1.5, srcMeta.z * longSide);
    vec2 diff = gSrcPx - centerPx;
    float distSq = dot(diff, diff);
    float radSq = radPx * radPx;
    if (distSq < radSq) {
      float dist = sqrt(distSq);
      float mVal = srcMeta.w;
      float modeCode = floor(mVal / 65536.0);
      float rem = mVal - modeCode * 65536.0;
      float fByte = floor(rem / 256.0);
      float oByte = rem - fByte * 256.0;
      float feather = clamp(fByte / 255.0, 0.0, 1.0);
      float opacity = clamp(oByte / 255.0, 0.0, 1.0);

      bool isLine = baLen2 > 4.0;
      vec2 tang = isLine ? normalize(ba) : vec2(1.0, 0.0);
      vec2 perp = vec2(-tang.y, tang.x);

      float innerFrac = mix(0.96, 0.05, feather);
      float mask = smoothstep(radPx, radPx * innerFrac, dist) * opacity;

      if (modeCode >= 2.5) {
        // Fjerning av røde øyne i lineært RGB-rom: vurderer perseptuelt rødfargeoverskudd
        // slik at hvite øyegjenskinn (catchlights), brun iris og varm hudtone rundt øyet skånes.
        vec3 lin = max(c, vec3(0.0));
        vec3 p = pow(min(lin, vec3(4.0)), vec3(0.4545));
        float bgAvg = 0.5 * (p.g + p.b);
        float bgMax = max(p.g, p.b);
        float ratio = p.r / max(bgAvg, 0.008);
        float gRatio = p.r / max(p.g, 0.008);
        float excess = (p.r - bgMax) / max(p.r, 0.02);
        float neutralGb = 1.0 - smoothstep(0.14, 0.34, max(0.0, p.g - p.b) / max(p.r - p.b, 0.02));
        float catchlightGuard = 1.0 - smoothstep(0.72, 0.92, min(p.r, min(p.g, p.b)));
        float redMask = smoothstep(1.38, 2.05, ratio)
                      * smoothstep(1.28, 1.85, gRatio)
                      * smoothstep(0.16, 0.40, excess)
                      * mix(0.25, 1.0, neutralGb)
                      * catchlightGuard;
        float pupilLum = min(lin.g, lin.b) * 0.55 + (lin.g + lin.b) * 0.14;
        vec3 fixedCol = vec3(pupilLum * 0.94, min(lin.g, pupilLum * 1.06), min(lin.b, pupilLum * 1.06));
        c = mix(c, fixedCol, mask * redMask);
      } else {
        vec3 fill;
        if (modeCode >= 0.5 && srcMeta.x >= 0.0 && srcMeta.y >= 0.0) {
          vec2 srcAnchorPx = srcMeta.xy * uTexSize;
          vec2 offsetPx = srcAnchorPx - a;
          vec2 samplePx = gSrcPx + offsetPx;
          vec3 srcCol = _spotHealSample(samplePx);
          if (modeCode >= 1.5) {
            // Patch / Texture Heal: overfør høyfrekvent tekstur fra kilde, tilpass lavfrekvent farge/lys til mål.
            vec2 srcCenterPx = centerPx + offsetPx;
            vec3 dstRing = _spotRingAvg(centerPx, radPx, isLine, tang, perp);
            vec3 srcRing = _spotRingAvg(srcCenterPx, radPx, isLine, tang, perp);
            // Lineær eksponering/fargetilpasning (forhold med trygg klemme).
            vec3 ratio = clamp((dstRing + vec3(0.015)) / (srcRing + vec3(0.015)), vec3(0.35), vec3(2.8));
            fill = max(vec3(0.0), srcCol * ratio);
          } else {
            // Ren Klone.
            fill = srcCol;
          }
        } else {
          fill = _spotRingAvg(centerPx, radPx, isLine, tang, perp);
        }
        c = mix(c, fill, mask);
      }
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
      const mode = spotHealMode(s);
      const modeCode = mode === "clone" ? 1 : mode === "patch" ? 2 : mode === "redeye" ? 3 : 0;
      const hasSrc = (mode === "clone" || mode === "patch") && s.sx !== undefined && s.sy !== undefined;
      segBuf[i * 4] = s.x;
      segBuf[i * 4 + 1] = s.y;
      segBuf[i * 4 + 2] = s.x2 ?? s.x;
      segBuf[i * 4 + 3] = s.y2 ?? s.y;
      srcBuf[i * 4] = hasSrc ? s.sx! : -1;
      srcBuf[i * 4 + 1] = hasSrc ? s.sy! : -1;
      srcBuf[i * 4 + 2] = s.r;
      srcBuf[i * 4 + 3] = packMeta(
        modeCode,
        s.feather ?? DEFAULT_SPOT_FEATHER,
        s.opacity ?? DEFAULT_SPOT_OPACITY,
      );
    }
    gl.uniform4fv(loc("uSpotHealSeg[0]"), segBuf);
    gl.uniform4fv(loc("uSpotHealSrc[0]"), srcBuf);
  },
};
