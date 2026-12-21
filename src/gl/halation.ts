// Forbereder halation-teksturen: trekk ut lysenergi over en terskel (i lineært lys, etter
// hvitbalanse og eksponering) i ¼ oppløsning, og gjør den uskarp med separabel Gauss-blur.
// Beregnes bare på nytt når bildet eller relevante innstillinger endres – ikke ved zoom/panorering.
import type { DevelopSettings } from "../develop/settings";
import { whiteBalanceGains } from "./passes/whiteBalance";

const DOWNSCALE = 4;
const MAX_TAPS = 48;
/** 8-bits reserve: lagrer energi/8 (energi klippes ved 8). */
const RGBA8_SCALE = 8;

const VERTEX = /* glsl */ `#version 300 es
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

const EXTRACT = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform vec2 uDstSize;
uniform vec3 uGain;
uniform float uThreshold;
uniform float uEncode;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uDstSize;
  vec2 d = 0.25 / uDstSize;
  vec3 c = 0.25 * (texture(uSrc, uv + vec2(-d.x, -d.y)).rgb + texture(uSrc, uv + vec2(d.x, -d.y)).rgb
                 + texture(uSrc, uv + vec2(-d.x, d.y)).rgb + texture(uSrc, uv + vec2(d.x, d.y)).rgb);
  float l = dot(max(c, 0.0) * uGain, vec3(0.2126, 0.7152, 0.0722));
  float e = clamp((l - uThreshold) / max(1.0 - uThreshold, 0.05), 0.0, 8.0);
  outColor = vec4(e * uEncode, 0.0, 0.0, 1.0);
}`;

const BLUR = /* glsl */ `#version 300 es
precision highp float;
precision highp sampler2D;
uniform sampler2D uSrc;
uniform vec2 uDstSize;
uniform vec2 uDir;
uniform float uSigma;
uniform int uTaps;
out vec4 outColor;
void main() {
  vec2 uv = gl_FragCoord.xy / uDstSize;
  float sum = texture(uSrc, uv).r;
  float wsum = 1.0;
  for (int i = 1; i <= ${MAX_TAPS}; i++) {
    if (i > uTaps) break;
    float fi = float(i);
    float w = exp(-0.5 * fi * fi / (uSigma * uSigma));
    sum += w * (texture(uSrc, uv + uDir * fi).r + texture(uSrc, uv - uDir * fi).r);
    wsum += 2.0 * w;
  }
  outColor = vec4(sum / wsum, 0.0, 0.0, 1.0);
}`;

interface Target {
  tex: WebGLTexture;
  fbo: WebGLFramebuffer;
}

function compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Kunne ikke opprette shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const log = gl.getShaderInfoLog(shader) ?? "ukjent feil";
    gl.deleteShader(shader);
    throw new Error(`Halation-shaderfeil: ${log}`);
  }
  return shader;
}

function link(gl: WebGL2RenderingContext, fragment: string): WebGLProgram {
  const program = gl.createProgram();
  if (!program) throw new Error("Kunne ikke opprette shaderprogram");
  const vs = compile(gl, gl.VERTEX_SHADER, VERTEX);
  const fs = compile(gl, gl.FRAGMENT_SHADER, fragment);
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    const log = gl.getProgramInfoLog(program) ?? "ukjent feil";
    gl.deleteProgram(program);
    throw new Error(`Halation-lenkefeil: ${log}`);
  }
  return program;
}

/** Radius-glider (0–100) → Gauss-sigma i forhåndsvisningens bildepiksler. */
export function halationSigma(radius: number): number {
  return 2 + radius * 0.6;
}

/** Terskel-glider (0–100) → lineær luminans der gløden starter. */
export function halationThreshold(threshold: number): number {
  return 0.35 + 0.6 * (threshold / 100);
}

export class HalationRenderer {
  private readonly extract: WebGLProgram;
  private readonly blur: WebGLProgram;
  private readonly extractLoc: {
    src: WebGLUniformLocation | null;
    dstSize: WebGLUniformLocation | null;
    gain: WebGLUniformLocation | null;
    threshold: WebGLUniformLocation | null;
    encode: WebGLUniformLocation | null;
  };
  private readonly blurLoc: {
    src: WebGLUniformLocation | null;
    dstSize: WebGLUniformLocation | null;
    sigma: WebGLUniformLocation | null;
    taps: WebGLUniformLocation | null;
    dir: WebGLUniformLocation | null;
  };
  private readonly vao: WebGLVertexArrayObject;
  private targets: [Target, Target] | null = null;
  private width = 0;
  private height = 0;
  private floatTargets: boolean;
  private key = "";
  readonly empty: WebGLTexture;

  constructor(private readonly gl: WebGL2RenderingContext) {
    this.extract = link(gl, EXTRACT);
    this.blur = link(gl, BLUR);
    this.extractLoc = {
      src: gl.getUniformLocation(this.extract, "uSrc"),
      dstSize: gl.getUniformLocation(this.extract, "uDstSize"),
      gain: gl.getUniformLocation(this.extract, "uGain"),
      threshold: gl.getUniformLocation(this.extract, "uThreshold"),
      encode: gl.getUniformLocation(this.extract, "uEncode"),
    };
    this.blurLoc = {
      src: gl.getUniformLocation(this.blur, "uSrc"),
      dstSize: gl.getUniformLocation(this.blur, "uDstSize"),
      sigma: gl.getUniformLocation(this.blur, "uSigma"),
      taps: gl.getUniformLocation(this.blur, "uTaps"),
      dir: gl.getUniformLocation(this.blur, "uDir"),
    };
    const vao = gl.createVertexArray();
    if (!vao) throw new Error("Kunne ikke opprette VAO");
    this.vao = vao;
    this.floatTargets = gl.getExtension("EXT_color_buffer_float") !== null;
    this.empty = this.makeEmpty();
  }

  /** Verdien hovedshaderen må gange teksturen med. */
  get scale(): number {
    return this.floatTargets ? 1 : RGBA8_SCALE;
  }

  get texture(): WebGLTexture {
    return this.targets?.[0].tex ?? this.empty;
  }

  invalidate(): void {
    this.key = "";
  }

  dispose(): void {
    this.deleteTargets();
    this.gl.deleteTexture(this.empty);
    this.gl.deleteVertexArray(this.vao);
    this.gl.deleteProgram(this.extract);
    this.gl.deleteProgram(this.blur);
  }

  /**
   * Oppdaterer halation for et nytt bilde/innstillinger. `imageId` endres når bildet byttes.
   * Returnerer om halation er aktiv. Ødelegger framebuffer- og viewport-tilstand.
   */
  update(
    image: WebGLTexture,
    imageW: number,
    imageH: number,
    imageId: number,
    s: DevelopSettings,
    pixelScale = 1,
  ): boolean {
    if (s.halationAmount <= 0) return false;
    const gl = this.gl;
    // Ved eksport i høyere oppløsning skaleres nedskaleringen med, så gløden blir lik som i visningen.
    const downscale = Math.max(DOWNSCALE, Math.round(DOWNSCALE * pixelScale));
    const w = Math.max(1, Math.ceil(imageW / downscale));
    const h = Math.max(1, Math.ceil(imageH / downscale));
    const wb = whiteBalanceGains(s.temperature, s.tint);
    const exposure = Math.pow(2, s.exposure);
    const key = [imageId, w, h, s.temperature, s.tint, s.exposure, s.halationRadius, s.halationThreshold].join("|");
    if (key === this.key && this.targets) return true;

    this.ensureTargets(w, h);
    const targets = this.targets;
    if (!targets) return false;
    const [a, b] = targets;

    gl.disable(gl.BLEND);
    gl.viewport(0, 0, w, h);
    gl.bindVertexArray(this.vao);
    gl.activeTexture(gl.TEXTURE0);

    // 1. Uttrekk av lysenergi → A
    gl.useProgram(this.extract);
    gl.bindFramebuffer(gl.FRAMEBUFFER, a.fbo);
    gl.bindTexture(gl.TEXTURE_2D, image);
    gl.uniform1i(this.extractLoc.src, 0);
    gl.uniform2f(this.extractLoc.dstSize, w, h);
    gl.uniform3f(this.extractLoc.gain, wb[0] * exposure, wb[1] * exposure, wb[2] * exposure);
    gl.uniform1f(this.extractLoc.threshold, halationThreshold(s.halationThreshold));
    gl.uniform1f(this.extractLoc.encode, 1 / this.scale);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    // 2. Gauss-blur horisontalt (A → B) og vertikalt (B → A)
    const sigma = (halationSigma(s.halationRadius) * pixelScale) / downscale;
    const taps = Math.min(MAX_TAPS, Math.ceil(sigma * 3));
    gl.useProgram(this.blur);
    gl.uniform1i(this.blurLoc.src, 0);
    gl.uniform2f(this.blurLoc.dstSize, w, h);
    gl.uniform1f(this.blurLoc.sigma, Math.max(0.5, sigma));
    gl.uniform1i(this.blurLoc.taps, Math.max(1, taps));
    const dir = this.blurLoc.dir;

    gl.bindFramebuffer(gl.FRAMEBUFFER, b.fbo);
    gl.bindTexture(gl.TEXTURE_2D, a.tex);
    gl.uniform2f(dir, 1 / w, 0);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, a.fbo);
    gl.bindTexture(gl.TEXTURE_2D, b.tex);
    gl.uniform2f(dir, 0, 1 / h);
    gl.drawArrays(gl.TRIANGLES, 0, 3);

    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    this.key = key;
    return true;
  }

  private ensureTargets(w: number, h: number): void {
    if (this.targets && this.width === w && this.height === h) return;
    this.deleteTargets();
    try {
      this.targets = [this.makeTarget(w, h), this.makeTarget(w, h)];
    } catch (err) {
      if (!this.floatTargets) throw err;
      // Float-rendering ikke støttet likevel → 8-bits reserve.
      this.deleteTargets();
      this.floatTargets = false;
      this.targets = [this.makeTarget(w, h), this.makeTarget(w, h)];
    }
    this.width = w;
    this.height = h;
  }

  private makeTarget(w: number, h: number): Target {
    const gl = this.gl;
    const tex = gl.createTexture();
    const fbo = gl.createFramebuffer();
    if (!tex || !fbo) {
      if (tex) gl.deleteTexture(tex);
      if (fbo) gl.deleteFramebuffer(fbo);
      throw new Error("Kunne ikke opprette halation-buffer");
    }
    gl.bindTexture(gl.TEXTURE_2D, tex);
    if (this.floatTargets) {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
    } else {
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    }
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
    const status = gl.checkFramebufferStatus(gl.FRAMEBUFFER);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    if (status !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteTexture(tex);
      gl.deleteFramebuffer(fbo);
      throw new Error(`Halation-buffer ufullstendig (0x${status.toString(16)})`);
    }
    return { tex, fbo };
  }

  private deleteTargets(): void {
    if (!this.targets) return;
    for (const t of this.targets) {
      this.gl.deleteTexture(t.tex);
      this.gl.deleteFramebuffer(t.fbo);
    }
    this.targets = null;
    this.key = "";
  }

  private makeEmpty(): WebGLTexture {
    const gl = this.gl;
    const tex = gl.createTexture();
    if (!tex) throw new Error("Kunne ikke opprette tekstur");
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, new Uint8Array([0, 0, 0, 255]));
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
    return tex;
  }
}
