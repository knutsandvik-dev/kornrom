// WebGL2-pipeline: laster lineær RGBA16F-tekstur og tegner den gjennom piksel-passene
// direkte til lerretet, med zoom/panorering. Gjengis kun ved behov (ingen animasjonsløkke).
import { CURVE_SAMPLES, isIdentityCurve, sampleCurve } from "../develop/curve";
import type { LutData } from "../develop/lut";
import type { FilmTable } from "../filmsim/filmTable";
import { HalationRenderer } from "./halation";
import type { PassContext, PassStages, PixelPass, RenderInput } from "./pass";
import { disposeBrushState } from "./passes/local";
import { SRGB_GLSL } from "./passes/outputSrgb";
import { UNIT_CURVE, UNIT_HALATION, UNIT_IMAGE, UNIT_LUT } from "./units";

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

/** Bakgrunnsfarge rundt bildet (sRGB, samme som appens --bg). */
const BACKGROUND: [number, number, number] = [0x16 / 255, 0x16 / 255, 0x16 / 255];

const VERTEX = /* glsl */ `#version 300 es
// Én trekant som dekker hele lerretet – ingen vertex-buffere nødvendig.
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

function fragmentSource(stages: PassStages): string {
  const all: PixelPass[] = [...stages.linear, stages.tone, ...stages.display];
  const call = (p: PixelPass): string => `c = pass_${p.id}(c);`;
  return /* glsl */ `#version 300 es
precision highp float;
precision highp int; // kornets hash trenger full 32-bits uint
precision highp sampler2D;
precision highp sampler3D;

uniform sampler2D uImage;
uniform vec2 uTexSize;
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

${SRGB_GLSL}
${all.map((p) => p.glsl).join("\n")}

vec3 fetchLinear(vec2 imgPx) {
  return texture(uImage, imgPx / uTexSize).rgb;
}

// Henter lineært lys for én skjermpiksel. Ved nedskalering tas 4 prøver (mindre aliasing),
// ved sterk forstørrelse vises skarpe piksler.
vec3 sampleImage(vec2 imgPx) {
  if (uScale >= 2.0) {
    ivec2 p = clamp(ivec2(floor(imgPx)), ivec2(0), ivec2(uTexSize) - 1);
    return texelFetch(uImage, p, 0).rgb;
  }
  if (uScale < 1.0) {
    float d = 0.25 / uScale;
    return 0.25 * (fetchLinear(imgPx + vec2(-d, -d)) + fetchLinear(imgPx + vec2(d, -d))
                 + fetchLinear(imgPx + vec2(-d, d)) + fetchLinear(imgPx + vec2(d, d)));
  }
  return fetchLinear(imgPx);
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
  vec3 c = sampleImage(srcPx);
  if (uBypass || (uSplitX >= 0.0 && frag.x < uSplitX)) {
    // «Før»: lineært lys rett til sRGB, uten noen justeringer.
    c = srgbEncode(c);
  } else {
    // a–c: lineært lys
    ${stages.linear.map(call).join("\n    ")}
    // d: tonekurve → perseptuelt rom
    ${call(stages.tone)}
    // d2–i: perseptuelt rom
    ${stages.display.map(call).join("\n    ")}
  }
  outColor = vec4(clamp(c, 0.0, 1.0), 1.0);
}`;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Kunne ikke opprette shader");
  // GLSL ES tillater bare ASCII. Norske tegn finnes kun i kommentarer – fjern dem for sikkerhets skyld.
  gl.shaderSource(shader, source.replace(/[^\x00-\x7F]/g, ""));
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "ukjent feil";
    gl.deleteShader(shader);
    console.error(source);
    throw new Error(`Shaderfeil: ${log}`);
  }
  return shader;
}

export class Pipeline {
  readonly gl: WebGL2RenderingContext;
  private program!: WebGLProgram;
  private vao!: WebGLVertexArrayObject;
  private texture: WebGLTexture | null = null;
 private textureWidth = 0;
 private textureHeight = 0;
  private background: [number, number, number] = [...BACKGROUND];
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private image: { width: number; height: number; data: Uint16Array } | null = null;
  /** Økes ved hvert nytt bilde – brukes som nøkkel for halation-cachen. */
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
    if (!gl) throw new Error("WebGL2 er ikke tilgjengelig");
    this.gl = gl;
    this.maxTextureSize = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.init();
  }

  get hasImage(): boolean {
    return this.image !== null;
  }

  /** Bygger GPU-ressurser (også etter tapt grafikkontekst). */
  private init(): void {
    const gl = this.gl;
    const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
    const fs = compile(gl, gl.FRAGMENT_SHADER, fragmentSource(this.stages));
    const program = gl.createProgram();
    if (!program) throw new Error("Kunne ikke opprette shaderprogram");
    gl.attachShader(program, vs);
    gl.attachShader(program, fs);
    gl.linkProgram(program);
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
      const log = gl.getProgramInfoLog(program) ?? "ukjent feil";
      gl.deleteProgram(program);
      throw new Error(`Lenkefeil: ${log}`);
    }
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("Kunne ikke opprette VAO");
    this.program = program;
    this.vao = vao;
    this.uniforms.clear();
    this.texture = null;
 this.textureWidth = 0;
 this.textureHeight = 0;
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
      throw new Error(`Bildet (${width}×${height}) er større enn GPU-en støtter (${this.maxTextureSize})`);
    }
    this.image = { width, height, data };
    this.upload(this.image);
  }

  clearImage(): void {
    this.image = null;
    if (this.texture) this.gl.deleteTexture(this.texture);
    this.texture = null;
 this.textureWidth = 0;
 this.textureHeight = 0;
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
    this.uniforms.clear();
  }

  hasLut(id: string): boolean {
    return this.lutData.has(id);
  }

  /** Registrerer LUT-data. Teksturen lages ved første bruk. */
  setLut(id: string, lut: LutData): void {
    const size = lut.size;
    if (size > 256 || lut.data.length !== size * size * size * 3) throw new Error("Ugyldig LUT-data");
    this.lutData.set(id, lut);
    const old = this.lutTextures.get(id);
    if (old) this.gl.deleteTexture(old);
    this.lutTextures.delete(id);
  }

  hasFilmTable(id: string): boolean { return this.filmData.has(id); }
  setBackground(r: number, g: number, b: number): void {
    this.background = [r, g, b];
  }
  setFilmTable(id: string, film: FilmTable): void { this.filmData.set(id, film); const t = this.filmTextures.get(id); if (t) this.gl.deleteTexture(t); this.filmTextures.delete(id); }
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
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    this.imageId++;
    this.halation.invalidate();
  }

  private createCurveTexture(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("Kunne ikke opprette kurvetekstur");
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
    if (!tex) throw new Error("Kunne ikke opprette LUT-tekstur");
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
      let t = this.lutTextures.get(id);
      if (!t) {
        t = this.createLutTexture(data);
        this.lutTextures.set(id, t);
      }
      tex = t;
    }
    gl.activeTexture(gl.TEXTURE0 + UNIT_LUT);
    gl.bindTexture(gl.TEXTURE_3D, tex);
    return data ? data.size : 0;
  }

  private bindFilm(input: RenderInput): boolean {
    const id = input.settings.filmStock; const data = id ? this.filmData.get(id) : undefined;
    let tex = this.emptyFilm;
    if (id && data) { let t = this.filmTextures.get(id); if (!t) { t = this.createLutTexture({ size: 33, data: data.values }); this.filmTextures.set(id, t); } tex = t; }
    this.gl.activeTexture(this.gl.TEXTURE0 + 5); this.gl.bindTexture(this.gl.TEXTURE_3D, tex); return !!data;
  }
  private loc = (name: string): WebGLUniformLocation | null => {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name) ?? null;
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
    const halationActive =
      !bypass && this.halation.update(this.texture, this.image.width, this.image.height, this.imageId, input.settings, input.pixelScale);

    gl.bindFramebuffer(gl.FRAMEBUFFER, outFbo);
    gl.viewport(0, 0, outW, outH);
    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);

    gl.activeTexture(gl.TEXTURE0 + UNIT_IMAGE);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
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
