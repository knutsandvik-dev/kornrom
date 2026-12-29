// WebGL2-pipeline: laster lineær RGBA16F-tekstur og tegner den gjennom piksel-passene
// direkte til lerretet, med zoom/panorering. Gjengis kun ved behov (ingen animasjonsløkke).
import { CURVE_SAMPLES, isIdentityCurve, sampleCurve } from "../develop/curve";
import type { Geometry } from "../develop/geometry";
import type { LutData } from "../develop/lut";
import type { DevelopSettings } from "../develop/settings";
import { DEFAULT_SPOT_FEATHER, DEFAULT_SPOT_OPACITY, MAX_SPOT_HEALS, spotHealMode } from "../develop/spotHeals";
import type { FilmTable } from "../filmsim/filmTable";
import { t } from "../i18n";
import { HalationRenderer } from "./halation";
import type { PassContext, PassStages, PixelPass, RenderInput } from "./pass";
import { computeDetailHaloRadius } from "./passes/detail";
import { isLensCorrectionActive } from "./passes/lensCorrection";
import { disposeBrushState } from "./passes/local";
import { SRGB_GLSL } from "./passes/outputSrgb";
import { isSpotHealActive } from "./passes/spotHeal";
import { UNIT_CURVE, UNIT_HALATION, UNIT_IMAGE, UNIT_LUT } from "./units";

/** Teksturenhet for forhåndsberegnet lineært bilde (lensCorrection -> spotHeal) når aktivt. */
export const UNIT_WORK_IMAGE = 6;
/** Forhåndsvisningsbilder opptil 4096×4096 caches som full ramme; større eksportbilder flislegges med halo. */
export const FULL_PREPASS_MAX_PIXELS = 4096 * 4096;

/** Tegn til en egen framebuffer (eksport) i stedet for lerretet. */
export interface RenderTarget {
  framebuffer: WebGLFramebuffer;
  width: number;
  height: number;
}

export interface ViewTransform {
  /** Enhetspiksler per bildepiksel. */
  scale: number;
  /** Bildets øvre venstre hjørne i lerretet (enhetspiksler). */
  offsetX: number;
  offsetY: number;
}

export interface PrepassSubRect {
  x: number;
  y: number;
  width: number;
  height: number;
  pad: number;
}

/** Halo-margin i kildepiksler rundt et utsnitt/flis slik at bilateral NR, skarphet og nedskalering blir sømløs. */
export function computePrepassPad(
  settings: Pick<DevelopSettings, "sharpAmount" | "sharpRadius" | "noiseLuma" | "noiseColor">,
  pixelScale = 1,
  viewScale = 1,
): number {
  const detailR = computeDetailHaloRadius(settings, pixelScale);
  const sampleD = viewScale < 1 ? 0.25 / Math.max(viewScale, 1e-3) : 0;
  return Math.ceil(detailR + sampleD) + 3;
}

/**
 * Beregner heltallsjustert underrektangel `[x, x + width) × [y, y + height)` i kildebildets pikselrom (`gSrcPx`)
 * som dekker alle piksler + halo-naboer som hovedpasset kan lese i dette tegnekallet.
 */
export function computePrepassSubRect(
  imgW: number,
  imgH: number,
  view: ViewTransform,
  outW: number,
  outH: number,
  geometry: Geometry | undefined,
  pad: number,
  preferFullImage: boolean,
): PrepassSubRect | null {
  if (imgW <= 0 || imgH <= 0 || outW <= 0 || outH <= 0 || !(view.scale > 0)) return null;
  if (preferFullImage) {
    return { x: 0, y: 0, width: imgW, height: imgH, pad };
  }
  const gOutW = geometry ? geometry.outW : imgW;
  const gOutH = geometry ? geometry.outH : imgH;
  const ix0 = Math.max(0, (0 - view.offsetX) / view.scale);
  const iy0 = Math.max(0, (0 - view.offsetY) / view.scale);
  const ix1 = Math.min(gOutW, (outW - view.offsetX) / view.scale);
  const iy1 = Math.min(gOutH, (outH - view.offsetY) / view.scale);
  if (ix0 >= ix1 || iy0 >= iy1) return null;

  const gm: readonly number[] = geometry ? geometry.m : [1, 0, 0, 0, 1, 0];
  const m0 = gm[0] ?? 1;
  const m1 = gm[1] ?? 0;
  const m2 = gm[2] ?? 0;
  const m3 = gm[3] ?? 0;
  const m4 = gm[4] ?? 1;
  const m5 = gm[5] ?? 0;

  const sxA = m0 * ix0 + m1 * iy0 + m2;
  const syA = m3 * ix0 + m4 * iy0 + m5;
  const sxB = m0 * ix1 + m1 * iy0 + m2;
  const syB = m3 * ix1 + m4 * iy0 + m5;
  const sxC = m0 * ix0 + m1 * iy1 + m2;
  const syC = m3 * ix0 + m4 * iy1 + m5;
  const sxD = m0 * ix1 + m1 * iy1 + m2;
  const syD = m3 * ix1 + m4 * iy1 + m5;

  const minSx = Math.min(sxA, sxB, sxC, sxD);
  const maxSx = Math.max(sxA, sxB, sxC, sxD);
  const minSy = Math.min(syA, syB, syC, syD);
  const maxSy = Math.max(syA, syB, syC, syD);
  if (maxSx <= 0 || minSx >= imgW || maxSy <= 0 || minSy >= imgH) return null;

  const x0 = Math.max(0, Math.floor(minSx - pad));
  const y0 = Math.max(0, Math.floor(minSy - pad));
  const x1 = Math.min(imgW, Math.ceil(maxSx + pad));
  const y1 = Math.min(imgH, Math.ceil(maxSy + pad));
  if (x1 <= x0 || y1 <= y0) return null;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0, pad };
}

function prepassSettingsKey(
  imageId: number,
  s: DevelopSettings,
  lensOn: boolean,
  spotOn: boolean,
): string {
  let lensPart = "0";
  if (lensOn) {
    const lf = s.lensProfile;
    const lfPart = lf
      ? `${lf.id}:${lf.focalMm}:${lf.a}:${lf.b}:${lf.c}:${lf.tcaVr}:${lf.tcaBr}:${lf.tcaVb}:${lf.tcaBb}:${lf.vigK1}:${lf.vigK2}:${lf.vigK3}`
      : "";
    lensPart = [
      s.lensDistortion ?? 0,
      s.lensVignette ?? 0,
      s.lensVignetteMid ?? 50,
      s.lensCA ?? 0,
      s.lensDefringe ?? 0,
      (s.lensAutoCrop ?? 1) >= 0.5 ? 1 : 0,
      lfPart,
    ].join(",");
  }
  let spotPart = "0";
  if (spotOn) {
    const spots = (s.spotHeals ?? []).slice(0, MAX_SPOT_HEALS);
    spotPart = spots
      .map((p) =>
        [
          p.x,
          p.y,
          p.x2 ?? p.x,
          p.y2 ?? p.y,
          p.r,
          spotHealMode(p),
          p.sx ?? -1,
          p.sy ?? -1,
          p.feather ?? DEFAULT_SPOT_FEATHER,
          p.opacity ?? DEFAULT_SPOT_OPACITY,
        ].join(":"),
      )
      .join(";");
  }
  return `${imageId}|${lensPart}|${spotPart}`;
}

/** Bakgrunnsfarge rundt bildet (sRGB, samme som appens --bg). */
const BACKGROUND: [number, number, number] = [0x16 / 255, 0x16 / 255, 0x16 / 255];

const VERTEX = /* glsl */ `#version 300 es
// Én trekant som dekker hele lerretet – ingen vertex-buffere nødvendig.
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Forberedende lineært pass: `lens_correction -> spotHeal` i kildebildets pikselrom (`gSrcPx`).
 * Sørger for at retusjering opererer på objektivkorrigert geometri uten at objektivkorrigering
 * visker ut retusjering/detalj, og at `detail` (bilateral NR + USM) leser ferdig retusjerte naboer
 * uten å blø uretusjert støv tilbake som glorie, mens `uImage` forblir urørt for Før/Etter (`uSplitX`/`uBypass`).
 */
export function buildPrepassFragmentSource(stages: PassStages): string | null {
  const lens = stages.linear.find((p) => p.id === "lens_correction");
  const spot = stages.linear.find((p) => p.id === "spotHeal");
  if (!lens && !spot) return null;
  return /* glsl */ `#version 300 es
precision highp float;
precision highp int;
precision highp sampler2D;

uniform sampler2D uImage;
uniform vec2 uTexSize;
uniform vec2 uWorkOrigin;
out vec4 outColor;

vec2 gSrcPx;

${SRGB_GLSL}
${lens ? lens.glsl : ""}
${lens ? "#define KR_SPOT_SAMPLE(px) kr_lens_sample(px)" : ""}
${spot ? spot.glsl : ""}

void main() {
  gSrcPx = uWorkOrigin + gl_FragCoord.xy;
  ivec2 rawCoord = clamp(ivec2(floor(gSrcPx)), ivec2(0), ivec2(uTexSize) - 1);
  vec3 c = texelFetch(uImage, rawCoord, 0).rgb;
  ${lens ? "c = pass_lens_correction(c);" : ""}
  ${spot ? "c = pass_spotHeal(c);" : ""}
  outColor = vec4(max(c, vec3(0.0)), 1.0);
}`;
}

export function buildFragmentSource(stages: PassStages): string {
  const all: PixelPass[] = [...stages.linear, stages.tone, ...stages.display];
  const call = (p: PixelPass): string => `c = pass_${p.id}(c);`;
  return /* glsl */ `#version 300 es
precision highp float;
precision highp int; // kornets hash trenger full 32-bits uint
precision highp sampler2D;
precision highp sampler3D;

#define KR_MAIN_PASS 1

uniform sampler2D uImage;
uniform sampler2D uWorkImage;
uniform vec2 uTexSize;
uniform vec2 uWorkOrigin;
uniform vec2 uWorkValidSize;
uniform vec2 uWorkTexSize;
uniform float uPrebaked;
uniform vec2 uCanvasSize;
uniform float uScale;
uniform vec2 uOffset;
uniform bool uBypass;
uniform float uSplitX;   // delt for/etter: x i enhetspiksler, < 0 = av
uniform vec3 uBackground;
uniform vec2 uOutSize;   // utsnittets størrelse (utdata-piksler)
uniform vec3 uGeomX;     // utdata -> kilde, x = dot(uGeomX, (x, y, 1))
uniform vec3 uGeomY;
out vec4 outColor;

// Felles for pass som trenger posisjon (halation, vignett, grain): settes i main().
vec2 gImgPx;      // posisjon i forhåndsvisningens bildepiksler
vec2 gSrcPx;      // samme punkt i kildebildet (etter beskjæring/rotasjon)
float gImgScale;  // skjermpiksler per bildepiksel

vec3 kr_work_sample(vec2 srcPx) {
  vec2 clampedSrc = clamp(srcPx, vec2(0.5), max(uTexSize - vec2(0.5), vec2(0.5)));
  vec2 localPx = clamp(clampedSrc - uWorkOrigin, vec2(0.5), max(uWorkValidSize - vec2(0.5), vec2(0.5)));
  return texture(uWorkImage, localPx / max(uWorkTexSize, vec2(1.0))).rgb;
}
#define KR_WORK_SAMPLE(p) kr_work_sample(p)

${SRGB_GLSL}
${all.map((p) => p.glsl).join("\n")}

vec3 fetchRawLinear(vec2 imgPx) {
  return texture(uImage, imgPx / uTexSize).rgb;
}

// Henter uendret rått lineært lys for «Før»-visning / delt sammenligning (uBypass / uSplitX).
vec3 sampleRawImage(vec2 imgPx) {
  if (uScale >= 2.0) {
    ivec2 p = clamp(ivec2(floor(imgPx)), ivec2(0), ivec2(uTexSize) - 1);
    return texelFetch(uImage, p, 0).rgb;
  }
  if (uScale < 1.0) {
    float d = 0.25 / uScale;
    return 0.25 * (fetchRawLinear(imgPx + vec2(-d, -d)) + fetchRawLinear(imgPx + vec2(d, -d))
                 + fetchRawLinear(imgPx + vec2(-d, d)) + fetchRawLinear(imgPx + vec2(d, d)));
  }
  return fetchRawLinear(imgPx);
}

// Henter lineært lys for aktiv arbeidsstrøm (enten uWorkImage fra pre-pass eller rå uImage).
vec3 sampleWorkImage(vec2 srcPx) {
  if (uScale >= 2.0) {
    ivec2 globalP = clamp(ivec2(floor(srcPx)), ivec2(0), ivec2(uTexSize) - 1);
    ivec2 originP = ivec2(floor(uWorkOrigin + 0.5));
    ivec2 validMax = max(ivec2(floor(uWorkValidSize + 0.5)) - 1, ivec2(0));
    ivec2 localP = clamp(globalP - originP, ivec2(0), validMax);
    return texelFetch(uWorkImage, localP, 0).rgb;
  }
  if (uScale < 1.0) {
    float d = 0.25 / uScale;
    return 0.25 * (kr_work_sample(srcPx + vec2(-d, -d)) + kr_work_sample(srcPx + vec2(d, -d))
                 + kr_work_sample(srcPx + vec2(-d, d)) + kr_work_sample(srcPx + vec2(d, d)));
  }
  return kr_work_sample(srcPx);
}

void main() {
  vec2 frag = vec2(gl_FragCoord.x, uCanvasSize.y - gl_FragCoord.y); // origo øverst til venstre
  vec2 imgPx = (frag - uOffset) / uScale;
  if (any(lessThan(imgPx, vec2(0.0))) || any(greaterThanEqual(imgPx, uOutSize))) {
    outColor = vec4(uBackground, 1.0);
    return;
  }
  // Utsnitt/rotasjon: utdata-piksel -> kildepiksel (affin avbildning fra geometry.ts).
  vec3 hp = vec3(imgPx, 1.0);
  vec2 srcPx = vec2(dot(uGeomX, hp), dot(uGeomY, hp));
  if (any(lessThan(srcPx, vec2(0.0))) || any(greaterThanEqual(srcPx, uTexSize))) {
    outColor = vec4(uBackground * 0.6, 1.0);
    return;
  }
  gImgPx = imgPx;
  gSrcPx = srcPx;
  gImgScale = uScale;
  if (uBypass || (uSplitX >= 0.0 && frag.x < uSplitX)) {
    // «Før»: lineært lys rett fra uendret uImage til sRGB, uten noen justeringer.
    vec3 rawC = sampleRawImage(srcPx);
    outColor = vec4(clamp(srgbEncode(rawC), 0.0, 1.0), 1.0);
    return;
  }
  vec3 c = sampleWorkImage(srcPx);
  // a–c: lineært lys
  ${stages.linear.map(call).join("\n  ")}
  // d: tonekurve → perseptuelt rom
  ${call(stages.tone)}
  // d2–i: perseptuelt rom
  ${stages.display.map(call).join("\n  ")}
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error(t("gl.err.shader"));
  // GLSL ES tillater bare ASCII. Norske tegn finnes kun i kommentarer – fjern dem for sikkerhets skyld.
  gl.shaderSource(shader, source.replace(/[^\x00-\x7F]/g, ""));
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "ukjent feil";
    gl.deleteShader(shader);
    console.error(source);
    throw new Error(t("gl.err.shaderLog", { log }));
  }
  return shader;
}

function linkProgram(gl: WebGL2RenderingContext, vs: WebGLShader, fsSource: string): WebGLProgram {
  const fs = compile(gl, gl.FRAGMENT_SHADER, fsSource);
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(fs);
    throw new Error(t("gl.err.program"));
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "ukjent feil";
    gl.deleteProgram(program);
    throw new Error(t("gl.err.linkLog", { log }));
  }
  return program;
}

export class Pipeline {
  readonly gl: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private prepassProgram: WebGLProgram | null = null;
  private readonly lensPass: PixelPass | null;
  private readonly spotPass: PixelPass | null;
  private vao!: WebGLVertexArrayObject;
  private texture: WebGLTexture | null = null;
  private textureWidth = 0;
  private textureHeight = 0;
  private prepassFbo: WebGLFramebuffer | null = null;
  private prepassTex: WebGLTexture | null = null;
  private prepassAllocW = 0;
  private prepassAllocH = 0;
  private prepassFloat = true;
  private prepassKey = "";
  private prepassValid: { x: number; y: number; w: number; h: number } | null = null;
  private maxViewportW = 16384;
  private maxViewportH = 16384;
  private background: [number, number, number] = [...BACKGROUND];
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private prepassUniforms = new Map<string, WebGLUniformLocation | null>();
  private image: { width: number; height: number; data: Uint16Array } | null = null;
  /** Økes ved hvert nytt bilde – brukes som nøkkel for halation- og pre-pass-cachen. */
  private imageId = 0;
  private halation!: HalationRenderer;
  private curveTex!: WebGLTexture;
  private curveKey = "";
  private lastCurveRef: unknown = null;
  private emptyLut!: WebGLTexture;
  /** LUT-data beholdes på CPU, slik at teksturene kan gjenskapes etter tapt grafikkontekst. */
  private readonly lutData = new Map<string, LutData>();
  private lutTextures = new Map<string, WebGLTexture>();
  private readonly filmData = new Map<string, FilmTable>();
  private filmTextures = new Map<string, WebGLTexture>();
  private emptyFilm!: WebGLTexture;
  readonly maxTextureSize: number;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly stages: PassStages,
  ) {
    const gl = canvas.getContext("webgl2", {
      alpha: false,
      antialias: false,
      depth: false,
      stencil: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: false,
      powerPreference: "high-performance",
    });
    if (!gl) throw new Error(t("gl.err.noWebgl2"));
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.lensPass = stages.linear.find((p) => p.id === "lens_correction") ?? null;
    this.spotPass = stages.linear.find((p) => p.id === "spotHeal") ?? null;
    this.init();
  }

  get hasImage(): boolean {
    return this.image !== null;
  }

  /** Bygger GPU-ressurser (også etter tapt grafikkontekst). */
  private init(): void {
    const gl = this.gl;
    const vpDims = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array | number[] | null;
    this.maxViewportW = vpDims?.[0] ?? this.maxTextureSize;
    this.maxViewportH = vpDims?.[1] ?? this.maxTextureSize;
    this.prepassFloat =
      gl.getExtension("EXT_color_buffer_float") !== null ||
      gl.getExtension("EXT_color_buffer_half_float") !== null;

    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
    let mainProg: WebGLProgram | null = null;
    let preProg: WebGLProgram | null = null;
    try {
      mainProg = linkProgram(gl, vs, buildFragmentSource(this.stages));
      const preSource = buildPrepassFragmentSource(this.stages);
      if (preSource !== null) {
        preProg = linkProgram(gl, vs, preSource);
      }
    } catch (err) {
      if (mainProg) gl.deleteProgram(mainProg);
      if (preProg) gl.deleteProgram(preProg);
      throw err;
    } finally {
      gl.deleteShader(vs);
    }

    const vao = gl.createVertexArray();
    if (!vao) {
      gl.deleteProgram(mainProg);
      if (preProg) gl.deleteProgram(preProg);
      throw new Error(t("gl.err.vao"));
    }
    this.program = mainProg;
    this.prepassProgram = preProg;
    this.vao = vao;
    this.uniforms.clear();
    this.prepassUniforms.clear();
    this.texture = null;
    this.textureWidth = 0;
    this.textureHeight = 0;
    this.prepassFbo = null;
    this.prepassTex = null;
    this.prepassAllocW = 0;
    this.prepassAllocH = 0;
    this.prepassKey = "";
    this.prepassValid = null;
    this.halation = new HalationRenderer(gl);
    this.curveTex = this.createCurveTexture();
    this.curveKey = "";
    this.emptyLut = this.createLutTexture({ size: 2, data: identityLut(2) });
    this.lutTextures = new Map();
    this.filmTextures = new Map();
    this.emptyFilm = this.createLutTexture({ size: 2, data: identityLut(2) });
    if (this.image) this.upload(this.image);
  }

  restore(): void {
    this.init();
  }

  setImage(width: number, height: number, data: Uint16Array): void {
    if (width > this.maxTextureSize || height > this.maxTextureSize) {
      throw new Error(t("gl.err.tooBig", { w: width, h: height, max: this.maxTextureSize }));
    }
    this.image = { width, height, data };
    this.upload(this.image);
  }

  private deletePrepassTarget(): void {
    const gl = this.gl;
    if (this.prepassTex) gl.deleteTexture(this.prepassTex);
    if (this.prepassFbo) gl.deleteFramebuffer(this.prepassFbo);
    this.prepassTex = null;
    this.prepassFbo = null;
    this.prepassAllocW = 0;
    this.prepassAllocH = 0;
    this.prepassKey = "";
    this.prepassValid = null;
  }

  clearImage(): void {
    this.image = null;
    if (this.texture) this.gl.deleteTexture(this.texture);
    this.texture = null;
    this.textureWidth = 0;
    this.textureHeight = 0;
    this.deletePrepassTarget();
    this.halation.invalidate();
  }

  dispose(): void {
    const gl = this.gl;
    this.clearImage();
    this.halation.dispose();
    gl.deleteTexture(this.curveTex);
    gl.deleteTexture(this.emptyLut);
    gl.deleteTexture(this.emptyFilm);
    for (const tex of this.lutTextures.values()) gl.deleteTexture(tex);
    this.lutTextures.clear();
    for (const tex of this.filmTextures.values()) gl.deleteTexture(tex);
    this.filmTextures.clear();
    disposeBrushState(gl);
    gl.deleteVertexArray(this.vao);
    gl.deleteProgram(this.program);
    if (this.prepassProgram) {
      gl.deleteProgram(this.prepassProgram);
      this.prepassProgram = null;
    }
    this.uniforms.clear();
    this.prepassUniforms.clear();
  }

  hasLut(id: string): boolean {
    return this.lutData.has(id);
  }

  /** Registrerer LUT-data. Teksturen lages ved første bruk. */
  setLut(id: string, lut: LutData): void {
    const size = lut.size;
    if (size > 256 || lut.data.length !== size * size * size * 3) throw new Error(t("gl.err.badLut"));
    this.lutData.set(id, lut);
    const old = this.lutTextures.get(id);
    if (old) this.gl.deleteTexture(old);
    this.lutTextures.delete(id);
  }

  hasFilmTable(id: string): boolean {
    return this.filmData.has(id);
  }

  setBackground(r: number, g: number, b: number): void {
    this.background = [r, g, b];
  }

  setFilmTable(id: string, film: FilmTable): void {
    this.filmData.set(id, film);
    const tex = this.filmTextures.get(id);
    if (tex) this.gl.deleteTexture(tex);
    this.filmTextures.delete(id);
  }

  private upload(img: { width: number; height: number; data: Uint16Array }): void {
    const gl = this.gl;
    if (!this.texture) this.texture = gl.createTexture();
    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGE);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    if (this.textureWidth === img.width && this.textureHeight === img.height) {
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, img.width, img.height, gl.RGBA, gl.HALF_FLOAT, img.data);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, img.width, img.height, 0, gl.RGBA, gl.HALF_FLOAT, img.data);
      this.textureWidth = img.width;
      this.textureHeight = img.height;
      if (this.prepassAllocW > img.width || this.prepassAllocH > img.height) {
        this.deletePrepassTarget();
      }
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.imageId++;
    this.prepassKey = "";
    this.prepassValid = null;
    this.halation.invalidate();
  }

  private ensurePrepassTarget(minW: number, minH: number): boolean {
    if (this.prepassFbo && this.prepassTex && this.prepassAllocW >= minW && this.prepassAllocH >= minH) {
      return true;
    }
    const nextW = Math.max(this.prepassAllocW, minW);
    const nextH = Math.max(this.prepassAllocH, minH);
    this.deletePrepassTarget();

    const tryAlloc = (useFloat: boolean): boolean => {
      const gl = this.gl;
      const tex = gl.createTexture();
      const fbo = gl.createFramebuffer();
      if (!tex || !fbo) {
        if (tex) gl.deleteTexture(tex);
        if (fbo) gl.deleteFramebuffer(fbo);
        return false;
      }
      gl.activeTexture(gl.TEXTURE0 + UNIT_WORK_IMAGE);
      gl.bindTexture(gl.TEXTURE_2D, tex);
      try {
        if (useFloat) {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, nextW, nextH, 0, gl.RGBA, gl.HALF_FLOAT, null);
        } else {
          gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, nextW, nextH, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        }
      } catch {
        gl.bindTexture(gl.TEXTURE_2D, null);
        gl.deleteTexture(tex);
        gl.deleteFramebuffer(fbo);
        return false;
      }
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.bindTexture(gl.TEXTURE_2D, null);
      gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      if (status !== gl.FRAMEBUFFER_COMPLETE) {
        gl.deleteTexture(tex);
        gl.deleteFramebuffer(fbo);
        return false;
      }
      this.prepassTex = tex;
      this.prepassFbo = fbo;
      this.prepassAllocW = nextW;
      this.prepassAllocH = nextH;
      this.prepassFloat = useFloat;
      return true;
    };

    if (this.prepassFloat && tryAlloc(true)) return true;
    this.prepassFloat = false;
    return tryAlloc(false);
  }

  private updatePrepass(
    view: ViewTransform,
    input: RenderInput,
    outW: number,
    outH: number,
    hasTarget: boolean,
  ): { x: number; y: number; w: number; h: number } | null {
    const lensOn = this.lensPass !== null && isLensCorrectionActive(input.settings);
    const spotOn = this.spotPass !== null && isSpotHealActive(input.settings);
    if (!this.prepassProgram || (!lensOn && !spotOn) || !this.image || !this.texture) {
      return null;
    }

    const imgW = this.image.width;
    const imgH = this.image.height;
    const maxDimW = Math.min(this.maxTextureSize, this.maxViewportW);
    const maxDimH = Math.min(this.maxTextureSize, this.maxViewportH);
    const pad = computePrepassPad(input.settings, input.pixelScale, view.scale);
    const preferFull =
      !hasTarget &&
      imgW * imgH <= FULL_PREPASS_MAX_PIXELS &&
      imgW <= maxDimW &&
      imgH <= maxDimH;
    const rect = computePrepassSubRect(imgW, imgH, view, outW, outH, input.geometry, pad, preferFull);
    if (!rect) return null;
    const drawW = Math.min(rect.width, maxDimW);
    const drawH = Math.min(rect.height, maxDimH);

    const settingsKey = prepassSettingsKey(this.imageId, input.settings, lensOn, spotOn);
    if (
      settingsKey === this.prepassKey &&
      this.prepassValid &&
      this.prepassTex &&
      this.prepassValid.x <= rect.x &&
      this.prepassValid.y <= rect.y &&
      this.prepassValid.x + this.prepassValid.w >= rect.x + drawW &&
      this.prepassValid.y + this.prepassValid.h >= rect.y + drawH
    ) {
      return this.prepassValid;
    }

    const allocMinW = hasTarget ? Math.max(drawW, Math.min(imgW, maxDimW, outW + 2 * pad)) : drawW;
    const allocMinH = hasTarget ? Math.max(drawH, Math.min(imgH, maxDimH, outH + 2 * pad)) : drawH;
    if (!this.ensurePrepassTarget(allocMinW, allocMinH) || !this.prepassFbo || !this.prepassTex) {
      return null;
    }

    const gl = this.gl;
    gl.activeTexture(gl.TEXTURE0 + UNIT_WORK_IMAGE);
    gl.bindTexture(gl.TEXTURE_2D, null);
    gl.disable(gl.BLEND);
    gl.bindFramebuffer(gl.FRAMEBUFFER, this.prepassFbo);
    gl.viewport(0, 0, drawW, drawH);
    gl.useProgram(this.prepassProgram);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGE);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.preLoc("uImage"), UNIT_IMAGE);
    gl.uniform2f(this.preLoc("uTexSize"), imgW, imgH);
    gl.uniform2f(this.preLoc("uWorkOrigin"), rect.x, rect.y);

    const preCtx: PassContext = {
      ...input,
      lutActive: false,
      lutSize: 0,
      curveActive: false,
      halationActive: false,
      halationScale: 1,
    };
    this.lensPass?.setUniforms(gl, this.preLoc, preCtx);
    this.spotPass?.setUniforms(gl, this.preLoc, preCtx);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);

    this.prepassKey = settingsKey;
    this.prepassValid = { x: rect.x, y: rect.y, w: drawW, h: drawH };
    return this.prepassValid;
  }

  private createCurveTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error(t("gl.err.curveTex"));
    gl.activeTexture(gl.TEXTURE0 + UNIT_CURVE);
    gl.bindTexture(gl.TEXTURE_2D, tex);
    const identity = new Float32Array(CURVE_SAMPLES).map((_, i) => i / (CURVE_SAMPLES - 1));
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.R16F, CURVE_SAMPLES, 1, 0, gl.RED, gl.FLOAT, identity);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    return tex;
  }

  private createLutTexture(lut: LutData): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error(t("gl.err.lutTex"));
    gl.activeTexture(gl.TEXTURE0 + UNIT_LUT);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texImage3D(gl.TEXTURE_3D, 0, gl.RGB16F, lut.size, lut.size, lut.size, 0, gl.RGB, gl.FLOAT, lut.data);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_3D, gl.TEXTURE_WRAP_R, gl.CLAMP_TO_EDGE);
    return tex;
  }

  /** Binder kurve-teksturen (oppdatert ved behov). Returnerer om kurven er aktiv. */
  private bindCurve(input: RenderInput): boolean {
    const gl = this.gl;
    const curve = input.settings.curve;
    const active = !isIdentityCurve(curve);
    gl.activeTexture(gl.TEXTURE0 + UNIT_CURVE);
    gl.bindTexture(gl.TEXTURE_2D, this.curveTex);
    if (active) {
      if (curve !== this.lastCurveRef) {
        const key = JSON.stringify(curve);
        if (key !== this.curveKey) {
          gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, CURVE_SAMPLES, 1, gl.RED, gl.FLOAT, sampleCurve(curve));
          this.curveKey = key;
        }
        this.lastCurveRef = curve;
      }
    }
    return active;
  }

  /** Binder LUT-teksturen. Returnerer størrelsen, eller 0 hvis ingen LUT er aktiv/lastet. */
  private bindLut(input: RenderInput): number {
    const gl = this.gl;
    const id = input.settings.lut;
    const data = id ? this.lutData.get(id) : undefined;
    let tex = this.emptyLut;
    if (id && data) {
      let lutTex = this.lutTextures.get(id);
      if (!lutTex) {
        lutTex = this.createLutTexture(data);
        this.lutTextures.set(id, lutTex);
      }
      tex = lutTex;
    }
    gl.activeTexture(gl.TEXTURE0 + UNIT_LUT);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    return data ? data.size : 0;
  }

  private bindFilm(input: RenderInput): boolean {
    const id = input.settings.filmStock;
    const data = id ? this.filmData.get(id) : undefined;
    let tex = this.emptyFilm;
    if (id && data) {
      let filmTex = this.filmTextures.get(id);
      if (!filmTex) {
        filmTex = this.createLutTexture({ size: 33, data: data.values });
        this.filmTextures.set(id, filmTex);
      }
      tex = filmTex;
    }
    this.gl.activeTexture(this.gl.TEXTURE0 + 5);
    this.gl.bindTexture(this.gl.TEXTURE_3D, tex);
    return !!data;
  }

  private loc = (name: string): WebGLUniformLocation | null => {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name) ?? null;
  };

  private preLoc = (name: string): WebGLUniformLocation | null => {
    if (!this.prepassProgram) return null;
    if (!this.prepassUniforms.has(name)) {
      this.prepassUniforms.set(name, this.gl.getUniformLocation(this.prepassProgram, name));
    }
    return this.prepassUniforms.get(name) ?? null;
  };

  render(view: ViewTransform, input: RenderInput, bypass: boolean, target?: RenderTarget): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    const outW = target ? target.width : this.canvas.width;
    const outH = target ? target.height : this.canvas.height;
    const outFbo = target ? target.framebuffer : null;

    if (!this.image || !this.texture) {
      gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
      gl.viewport(0, 0, outW, outH);
      gl.clearColor(this.background[0], this.background[1], this.background[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }

    // Forberedende pass (egne framebuffere) før hovedtegningen.
    const prepassRect = !bypass ? this.updatePrepass(view, input, outW, outH, Boolean(target)) : null;
    const halationActive =
      !bypass && this.halation.update(this.texture, this.image.width, this.image.height, this.imageId, input.settings, input.pixelScale);

    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGE);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.activeTexture(gl.TEXTURE0 + UNIT_WORK_IMAGE);
    if (prepassRect && this.prepassTex) {
      gl.bindTexture(gl.TEXTURE_2D, this.prepassTex);
      gl.uniform2f(this.loc("uWorkOrigin"), prepassRect.x, prepassRect.y);
      gl.uniform2f(this.loc("uWorkValidSize"), prepassRect.w, prepassRect.h);
      gl.uniform2f(this.loc("uWorkTexSize"), this.prepassAllocW, this.prepassAllocH);
      gl.uniform1f(this.loc("uPrebaked"), 1);
    } else {
      gl.bindTexture(gl.TEXTURE_2D, this.texture);
      gl.uniform2f(this.loc("uWorkOrigin"), 0, 0);
      gl.uniform2f(this.loc("uWorkValidSize"), this.image.width, this.image.height);
      gl.uniform2f(this.loc("uWorkTexSize"), this.image.width, this.image.height);
      gl.uniform1f(this.loc("uPrebaked"), 0);
    }
    gl.activeTexture(gl.TEXTURE0 + UNIT_HALATION);
    gl.bindTexture(gl.TEXTURE_2D, halationActive ? this.halation.texture : this.halation.empty);
    const curveActive = this.bindCurve(input);
    const lutSize = this.bindLut(input);
    const filmActive = this.bindFilm(input);

    const ctx: PassContext = {
      ...input,
      lutActive: lutSize > 0,
      lutSize,
      curveActive,
      halationActive,
      halationScale: this.halation.scale,
    };

    gl.uniform1i(this.loc("uFilmTex"), 5);
    gl.uniform1f(this.loc("uFilmOn"), filmActive && input.sourceIsRaw && input.settings.filmStrength > 0 ? 1 : 0);
    gl.uniform1f(this.loc("uFilmStrength"), input.settings.filmStrength / 100);
    gl.uniform1f(this.loc("uFilmExposure"), Math.pow(2, input.settings.filmExposure));
    gl.uniform1i(this.loc("uImage"), UNIT_IMAGE);
    gl.uniform1i(this.loc("uWorkImage"), UNIT_WORK_IMAGE);
    gl.uniform2f(this.loc("uTexSize"), this.image.width, this.image.height);
    const geo = input.geometry;
    gl.uniform2f(this.loc("uOutSize"), geo ? geo.outW : this.image.width, geo ? geo.outH : this.image.height);
    const gm: readonly number[] = geo ? geo.m : [1, 0, 0, 0, 1, 0];
    gl.uniform3f(this.loc("uGeomX"), gm[0] ?? 1, gm[1] ?? 0, gm[2] ?? 0);
    gl.uniform3f(this.loc("uGeomY"), gm[3] ?? 0, gm[4] ?? 1, gm[5] ?? 0);
    gl.uniform2f(this.loc("uCanvasSize"), outW, outH);
    gl.uniform1f(this.loc("uScale"), view.scale);
    gl.uniform2f(this.loc("uOffset"), view.offsetX, view.offsetY);
    gl.uniform1i(this.loc("uBypass"), bypass ? 1 : 0);
    gl.uniform1f(this.loc("uSplitX"), target ? -1 : (input.splitX ?? -1));
    gl.uniform3f(this.loc("uBackground"), this.background[0], this.background[1], this.background[2]);
    for (const pass of [...this.stages.linear, this.stages.tone, ...this.stages.display]) {
      pass.setUniforms(gl, this.loc, ctx);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}

function identityLut(size: number): Float32Array {
  const data = new Float32Array(size * size * size * 3);
  let i = 0;
  for (let b = 0; b < size; b++) {
    for (let g = 0; g < size; g++) {
      for (let r = 0; r < size; r++) {
        data[i++] = r / (size - 1);
        data[i++] = g / (size - 1);
        data[i++] = b / (size - 1);
      }
    }
  }
  return data;
}
