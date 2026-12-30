/** Pure helpers for Negative Lab 3-mode state, legacy detection, Physics v2 upgrade, and Step 5 override counts. */
import type { NegativeColorMode, NegativeConversionMode, NegativeSettings } from './negativeBatch';
import type { LockedDensityAnchors, NeutralPointPair } from './negativePhysics';

export type { NegativeColorMode, NegativeConversionMode, NegativeSettings };

export type NegativeFilmTypeTab = 'color' | 'bw' | 'slide';

export const VISIBLE_COLOR_CONVERSION_MODES = ['physics', 'calibrated'] as const;
export const LEGACY_COLOR_MODES = ['classic', 'natural', 'density'] as const;
export const LEGACY_CONVERSION_MODES = ['auto', 'profile', 'custom'] as const;

/** Maps a stored `colorMode` to one of the 3 top-level Negative Lab film types. */
export function resolveFilmTypeTab(colorMode?: string): NegativeFilmTypeTab {
  if (colorMode === 'bw') return 'bw';
  if (colorMode === 'slide') return 'slide';
  return 'color';
}

/** Color-negative-only Stock Profile & Roll calibration controls are hidden in B&W and Slide workflows. */
export function shouldShowStockProfileControls(colorMode?: string): boolean {
  return colorMode !== 'bw' && colorMode !== 'slide';
}

/** True when `colorMode` selects one of the legacy/experimental 8-bit motors hidden by default in Step 5. */
export function isLegacyColorMotor(colorMode?: string): boolean {
  return colorMode === 'classic' || colorMode === 'natural' || colorMode === 'density';
}

/**
 * True when an open negative uses a legacy conversion motor (`natural`, `density`, `classic`,
 * standalone 8-bit `profile`, `custom`, or pre-Physics `auto`) in color-negative mode.
 * Never flags `bw` or `slide`, nor unified `physics` / `calibrated`.
 */
export function isLegacyConversionMode(state: {
  colorMode?: NegativeColorMode | string;
  conversionMode?: NegativeConversionMode | string;
}): boolean {
  if (state.colorMode === 'bw' || state.colorMode === 'slide') return false;
  if (isLegacyColorMotor(state.colorMode)) return true;
  return state.conversionMode === 'profile' || state.conversionMode === 'custom' || state.conversionMode === 'auto';
}

export interface AdvancedOverrideInput {
  colorMode?: NegativeColorMode | string;
  conversionMode?: NegativeConversionMode | string;
  hasNeutralPair?: boolean;
  neutralPair?: NeutralPointPair | null;
  hasFlatField?: boolean;
  hasColorChecker?: boolean;
  hasLockedAnchors?: boolean;
  lockedAnchors?: LockedDensityAnchors | null;
  shadesOfGrayStrength?: number;
  zoneStrength?: number;
  hasReferenceProfile?: boolean;
  rgbMidtones?: readonly [number, number, number];
  hasToneOverride?: boolean;
}

function hasValidNeutralPair(pair?: NeutralPointPair | null): boolean {
  return Boolean(
    pair &&
    Array.isArray(pair.darkLinear) &&
    pair.darkLinear.length === 3 &&
    Array.isArray(pair.lightLinear) &&
    pair.lightLinear.length === 3,
  );
}

/**
 * Counts active Step 5 / advanced calibration overrides so the UI badge stays accurate
 * and `0` on an untouched default color negative (or in B&W / Slide workflows).
 */
export function countActiveAdvancedOverrides(input: AdvancedOverrideInput): number {
  if (input.colorMode === 'bw' || input.colorMode === 'slide') return 0;
  let count = 0;
  if (input.hasNeutralPair === true || hasValidNeutralPair(input.neutralPair)) count++;
  if (input.hasFlatField === true) count++;
  if (input.hasColorChecker === true) count++;
  if (input.hasLockedAnchors === true || input.lockedAnchors != null) count++;
  if (typeof input.shadesOfGrayStrength === 'number' && Number.isFinite(input.shadesOfGrayStrength) && input.shadesOfGrayStrength > 0) {
    count++;
  }
  if (typeof input.zoneStrength === 'number' && Number.isFinite(input.zoneStrength) && input.zoneStrength > 0) {
    count++;
  }
  if (input.hasReferenceProfile === true) count++;
  if (Array.isArray(input.rgbMidtones) && input.rgbMidtones.some((v) => typeof v === 'number' && Math.abs(v) > 0.001)) {
    count++;
  }
  if (input.hasToneOverride === true) count++;
  if (isLegacyConversionMode({ colorMode: input.colorMode, conversionMode: input.conversionMode })) {
    count++;
  }
  return count;
}

/**
 * Upgrades a legacy negative sidecar/settings object to unified `physics` (Physics v2)
 * while preserving the selected stock profile (`filmProfileId`) and non-motor user edits.
 */
export function upgradeSettingsToPhysicsV2(
  settings: NegativeSettings,
  fallbackProfileId?: string,
): NegativeSettings {
  const filmProfileId = settings.filmProfileId ?? fallbackProfileId;
  const rawChannelBalance =
    typeof settings.rawChannelBalance === 'number' && Number.isFinite(settings.rawChannelBalance) && settings.rawChannelBalance > 5
      ? settings.rawChannelBalance
      : 75;
  const next: NegativeSettings = {
    ...settings,
    colorMode: 'rawlinear',
    conversionMode: 'physics',
    rollCheck: false,
    autoBalance: 0,
    rawRoiCheck: true,
    useMotifBox: true,
    rawChannelBalance,
  };
  if (filmProfileId) {
    next.filmProfileId = filmProfileId;
  }
  return next;
}
