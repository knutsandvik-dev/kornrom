// Et «piksel-pass» er én GLSL-funksjon `vec3 pass_<id>(vec3 c)` + uniforms.
// Pipelinen setter passene sammen til ÉN fragment-shader (ingen mellombuffere = rask).
// Pass som trenger naboer (halation) får forberedt en tekstur av pipelinen før hovedpasset.
import type { Geometry } from "../develop/geometry";
import type { DevelopSettings } from "../develop/settings";

export type UniformLookup = (name: string) => WebGLUniformLocation | null;

/** Det editoren gir pipelinen for hver tegning. */
export interface RenderInput {
  settings: DevelopSettings;
  /** Kilden er RAW (scene-lineær) → filmisk grunnkurve. JPEG/PNG/TIFF er allerede ferdig tonet. */
  sourceIsRaw: boolean;
  /** Deterministisk seed for kornet (hash av filstien). */
  grainSeed: number;
  /** Skalering fra rendrede piksler til kornkoordinater. 1 i forhåndsvisning. */
  grainCoordScale: number;
  /** Rendrede bildepiksler per forhåndsvisningspiksel (1 i visning, f.eks. 2,4 ved eksport). */
  pixelScale: number;
  /** Beskjæring/rotasjon (utdata → kilde). Mangler = hele bildet uendret (f.eks. korntest). */
  geometry?: Geometry;
  /** Trinn 16: delt før/etter – x-posisjon i enhetspiksler (venstre = før). Mangler/negativ = av. */
  splitX?: number;
  /** Trinn 20: indeks for lokal maske som vises i rødt (bare i visningen). Mangler/−1 = av. */
  maskView?: number;
  /** Trinn 22: klippevarsel i visningen (J). */
  clipWarn?: boolean;
}

/** RenderInput + tilstand for GPU-ressurser som pipelinen har forberedt. */
export interface PassContext extends RenderInput {
  /** LUT-tekstur er lastet og bundet (ellers hoppes LUT over). */
  lutActive: boolean;
  lutSize: number;
  /** Kurve-tekstur er ikke identitet. */
  curveActive: boolean;
  /** Halation-tekstur er beregnet for gjeldende innstillinger. */
  halationActive: boolean;
  /** Dekoder halation-teksturen (1 for float-teksturer, 8 for 8-bits reserve). */
  halationScale: number;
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
  /** d2–i: i perseptuelt rom. */
  display: readonly PixelPass[];
}
