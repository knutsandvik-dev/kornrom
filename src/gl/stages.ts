// Felles pipeline-definisjon og forhåndsvisningsstørrelse for editor, miniatyrer, eksport og andre skjerm.
import type { PassStages } from "./pass";
import { clipWarnPass } from "./passes/clipWarn";
import { curvePass } from "./passes/curve";
import { detailPass } from "./passes/detail";
import { exposurePass } from "./passes/exposure";
import { grainPass } from "./passes/grain";
import { halationPass } from "./passes/halation";
import { highlightsShadowsPass } from "./passes/highlightsShadows";
import { hslPass } from "./passes/hsl";
import { lensCorrectionPass } from "./passes/lensCorrection";
import { localDisplayPass, localLinearPass } from "./passes/local";
import { lutPass } from "./passes/lut";
import { maskViewPass } from "./passes/maskView";
import { saturationPass } from "./passes/saturation";
import { splitTonePass } from "./passes/splitTone";
import { spotHealPass } from "./passes/spotHeal";
import { toneCurvePass } from "./passes/toneCurve";
import { vignettePass } from "./passes/vignette";
import { whiteBalancePass } from "./passes/whiteBalance";

/** Lengste side på forhåndsvisningen (begrenses også av GPU-ens maks teksturstørrelse).
 *  PERF-07: Negativlab bruker samme størrelse (`NEGATIVE_PREVIEW_SIZE`) slik at PreviewLoader-cachen deles. */
export const PREVIEW_SIZE = 2048;

/**
 * Rekkefølgen her ER fargepipelinen:
 * a WB → b eksponering → c høylys/skygger → d tonekurve → d2 preset-kurve → e metning/vibrance
 * → e2 splitt-toning → f LUT → g halation → h vignett → i korn → j sRGB (i tonekurven).
 */
export const STAGES: PassStages = {
  linear: [lensCorrectionPass, spotHealPass, detailPass, whiteBalancePass, exposurePass, highlightsShadowsPass, localLinearPass],
  tone: toneCurvePass,
  display: [curvePass, saturationPass, hslPass, localDisplayPass, splitTonePass, lutPass, halationPass, vignettePass, grainPass, maskViewPass, clipWarnPass],
};
