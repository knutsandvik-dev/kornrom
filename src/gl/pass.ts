// Et «piksel-pass» er én GLSL-funksjon `vec3 pass_<id>(vec3 c)` + uniforms.
// Pipelinen setter passene sammen til ÉN fragment-shader (ingen mellombuffere = rask).
// Pass som trenger naboer (halation, blur) får egne render-pass senere.
import type { DevelopSettings } from "../develop/settings";

export type UniformLookup = (name: string) => WebGLUniformLocation | null;

export interface PixelPass {
  /** Unikt navn (bokstaver/understrek). Funksjonen må hete `pass_<id>`. */
  readonly id: string;
  /** GLSL: uniforms (prefikset med passets navn) og funksjonen. */
  readonly glsl: string;
  setUniforms(gl: WebGL2RenderingContext, loc: UniformLookup, settings: DevelopSettings): void;
}
