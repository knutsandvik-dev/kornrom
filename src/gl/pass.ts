// Et «piksel-pass» er én GLSL-funksjon `vec3 pass_<id>(vec3 c)` + uniforms.
// Pipelinen setter passene sammen til ÉN fragment-shader (ingen mellombuffere = rask).
// Pass som trenger naboer (halation, blur) får egne render-pass senere.
import type { DevelopSettings } from "../develop/settings";

export type UniformLookup = (name: string) => WebGLUniformLocation | null;

export interface PassContext {
  settings: DevelopSettings;
  /** Kilden er RAW (scene-lineær) → filmisk grunnkurve. JPEG/PNG/TIFF er allerede ferdig tonet. */
  sourceIsRaw: boolean;
  /** Deterministisk seed for kornet (hash av filstien). */
  grainSeed: number;
  /** Skalering fra rendrede piksler til kornkoordinater. 1 i forhåndsvisning. */
  grainCoordScale: number;
}

export interface PixelPass {
  /** Unikt navn (bokstaver/understrek). Funksjonen må hete `pass_<id>`. */
  readonly id: string;
  /** GLSL: uniforms (prefikset med passets navn) og funksjonen. */
  readonly glsl: string;
  setUniforms(gl: WebGL2RenderingContext, loc: UniformLookup, ctx: PassContext): void;
}

/** Fasene i fargepipelinen. Lineære pass kjører før tonekurven, «display»-pass etter. */
export interface PassStages {
  /** a–c: i lineært lys (scene-referert). */
  linear: readonly PixelPass[];
  /** d: tonekurven – går fra lineært lys til perseptuelt (sRGB-kodet) rom, 0–1. */
  tone: PixelPass;
  /** e–i: i perseptuelt rom. */
  display: readonly PixelPass[];
}
