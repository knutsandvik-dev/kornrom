// WebGL2-pipeline: laster lineær RGBA16F-tekstur og tegner den gjennom piksel-passene
// direkte til lerretet, med zoom/panorering. Gjengis kun ved behov (ingen animasjonsløkke).
import type { PassContext, PassStages, PixelPass } from "./pass";
import { SRGB_GLSL } from "./passes/outputSrgb";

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

uniform sampler2D uImage;
uniform vec2 uTexSize;
uniform vec2 uCanvasSize;
uniform float uScale;
uniform vec2 uOffset;
uniform bool uBypass;
uniform vec3 uBackground;
out vec4 outColor;

// Felles for pass som trenger posisjon (grain, senere vignett): settes i main().
vec2 gImgPx;      // posisjon i forhåndsvisningens bildepiksler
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
  if (any(lessThan(imgPx, vec2(0.0))) || any(greaterThanEqual(imgPx, uTexSize))) {
    outColor = vec4(uBackground, 1.0);
    return;
  }
  gImgPx = imgPx;
  gImgScale = uScale;
  vec3 c = sampleImage(imgPx);
  if (uBypass) {
    // «Før»: lineært lys rett til sRGB, uten noen justeringer.
    c = srgbEncode(c);
  } else {
    // a–c: lineært lys
    ${stages.linear.map(call).join("\n    ")}
    // d: tonekurve → perseptuelt rom
    ${call(stages.tone)}
    // e–i: perseptuelt rom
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
  private uniforms = new Map<string, WebGLUniformLocation | null>();
  private image: { width: number; height: number; data: Uint16Array } | null = null;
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
      throw new Error(`Lenkefeil: ${gl.getProgramInfoLog(program) ?? "ukjent feil"}`);
    }
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("Kunne ikke opprette VAO");
    this.program = program;
    this.vao = vao;
    this.uniforms.clear();
    this.texture = null;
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
  }

  private upload(img: { width: number; height: number; data: Uint16Array }): void {
    const gl = this.gl;
    if (!this.texture) this.texture = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, img.width, img.height, 0, gl.RGBA, gl.HALF_FLOAT, img.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  }

  private loc = (name: string): WebGLUniformLocation | null => {
    if (!this.uniforms.has(name)) this.uniforms.set(name, this.gl.getUniformLocation(this.program, name));
    return this.uniforms.get(name) ?? null;
  };

  render(view: ViewTransform, ctx: PassContext, bypass: boolean): void {
    const gl = this.gl;
    if (gl.isContextLost()) return;
    gl.viewport(0, 0, this.canvas.width, this.canvas.height);

    if (!this.image || !this.texture) {
      gl.clearColor(BACKGROUND[0], BACKGROUND[1], BACKGROUND[2], 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      return;
    }

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, this.texture);
    gl.uniform1i(this.loc("uImage"), 0);
    gl.uniform2f(this.loc("uTexSize"), this.image.width, this.image.height);
    gl.uniform2f(this.loc("uCanvasSize"), this.canvas.width, this.canvas.height);
    gl.uniform1f(this.loc("uScale"), view.scale);
    gl.uniform2f(this.loc("uOffset"), view.offsetX, view.offsetY);
    gl.uniform1i(this.loc("uBypass"), bypass ? 1 : 0);
    gl.uniform3f(this.loc("uBackground"), BACKGROUND[0], BACKGROUND[1], BACKGROUND[2]);
    for (const pass of [...this.stages.linear, this.stages.tone, ...this.stages.display]) {
      pass.setUniforms(gl, this.loc, ctx);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }
}
