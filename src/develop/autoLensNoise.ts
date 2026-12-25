// Pure EXIF-aware helpers for lens correction and camera-profiled noise reduction.

export interface LensSuggestion {
  lensDistortion: number;
  lensVignette: number;
  lensVignetteMid: number;
  lensCA: number;
  lensDefringe: number;
  lensAutoCrop: number;
  focalMm: number | null;
  apertureF: number | null;
}

export interface CameraNoiseProfile {
  id: string;
  label: string;
  /** Multiplicative factor on luminance denoise relative to generic APS-C (1.0). */
  lumaScale: number;
  /** Multiplicative factor on chroma denoise relative to generic APS-C (1.0). */
  colorScale: number;
  /** Preferred detail preservation bias (added to base detail value). */
  detailOffset: number;
  /** Base ISO threshold below which denoise stays off (0). */
  baseIso: number;
}

export interface NoiseSuggestion {
  noiseLuma: number;
  noiseColor: number;
  noiseDetail: number;
  iso: number | null;
  profileId: string;
  profileLabel: string;
}

const CAMERA_NOISE_PROFILES: Array<{ match: RegExp; profile: CameraNoiseProfile }> = [
  {
    match: /fujifilm.*\bgfx\b|\bgfx\s*\d/i,
    profile: { id: "fujifilm_gfx", label: "Fujifilm GFX (mellomformat)", lumaScale: 0.72, colorScale: 0.76, detailOffset: 8, baseIso: 400 },
  },
  {
    match: /fujifilm|\bx-t\d|\bx-pro\d|\bx-h\d|\bx-e\d|\bx-s\d|\bx100|\bx-m\d/i,
    profile: { id: "fujifilm_apsc", label: "Fujifilm X-Trans (APS-C)", lumaScale: 0.88, colorScale: 0.85, detailOffset: 7, baseIso: 320 },
  },
  {
    match: /sony.*\b(ilce-7|a7|ilce-9|a9|ilce-1|a1|ilme-fx)/i,
    profile: { id: "sony_ff", label: "Sony fullformat", lumaScale: 0.78, colorScale: 0.80, detailOffset: 6, baseIso: 400 },
  },
  {
    match: /sony.*\b(ilce-6|a6\d{3}|zv-e10|fx30)/i,
    profile: { id: "sony_apsc", label: "Sony APS-C", lumaScale: 0.96, colorScale: 0.94, detailOffset: 3, baseIso: 250 },
  },
  {
    match: /canon.*\b(eos\s*r[13568]?\b|eos\s*r\b|eos\s*rp\b|5d|6d|1d)/i,
    profile: { id: "canon_ff", label: "Canon EOS fullformat", lumaScale: 0.82, colorScale: 0.84, detailOffset: 5, baseIso: 320 },
  },
  {
    match: /nikon.*\b(z\s*[56789]|z\s*f\b|d850|d810|d780|d750|d6|d5|d4)/i,
    profile: { id: "nikon_ff", label: "Nikon fullformat", lumaScale: 0.79, colorScale: 0.80, detailOffset: 6, baseIso: 400 },
  },
  {
    match: /leica.*\b(m1[01]|q[23]?|sl[23]?)/i,
    profile: { id: "leica_ff", label: "Leica fullformat", lumaScale: 0.82, colorScale: 0.86, detailOffset: 7, baseIso: 320 },
  },
  {
    match: /ricoh.*\bgr\b/i,
    profile: { id: "ricoh_gr", label: "Ricoh GR (APS-C)", lumaScale: 0.94, colorScale: 0.92, detailOffset: 5, baseIso: 250 },
  },
  {
    match: /olympus|om\s*digital|om-\d|panasonic.*\b(gh\d|g9|gx\d|g100|em\d|e-m\d)/i,
    profile: { id: "mft", label: "Micro Four Thirds", lumaScale: 1.18, colorScale: 1.15, detailOffset: -2, baseIso: 200 },
  },
  {
    match: /panasonic.*\b(dc-s\d|s1|s5|s9)/i,
    profile: { id: "lumix_ff", label: "Panasonic Lumix fullformat", lumaScale: 0.80, colorScale: 0.82, detailOffset: 5, baseIso: 400 },
  },
  {
    match: /hasselblad|\bx[12]d\b|\b907x\b/i,
    profile: { id: "hasselblad_mf", label: "Hasselblad (mellomformat)", lumaScale: 0.70, colorScale: 0.74, detailOffset: 9, baseIso: 400 },
  },
  {
    match: /nikon.*\b(z\s*50|z\s*fc|z\s*30|d7\d{3}|d5\d{3}|d500)\b/i,
    profile: { id: "nikon_apsc", label: "Nikon DX (APS-C)", lumaScale: 0.96, colorScale: 0.94, detailOffset: 3, baseIso: 250 },
  },
  {
    match: /canon.*\b(eos\s*r7|eos\s*r10|eos\s*r50|eos\s*r100|eos\s*m\d|90d|80d|7d)\b/i,
    profile: { id: "canon_apsc", label: "Canon EOS (APS-C)", lumaScale: 1.02, colorScale: 0.98, detailOffset: 2, baseIso: 200 },
  },
  {
    match: /sony.*\b(dsc-rx100|zv-1)\b/i,
    profile: { id: "sony_1in", label: "Sony 1″ kompaktkamera", lumaScale: 1.18, colorScale: 1.16, detailOffset: -2, baseIso: 160 },
  },
  {
    match: /\bdji\b|fc\d{4}|mavic|mini\s*\d\s*pro/i,
    profile: { id: "drone_small", label: "DJI / dronekamera", lumaScale: 1.24, colorScale: 1.28, detailOffset: -4, baseIso: 100 },
  },
  {
    match: /iphone|apple|pixel|samsung|sm-s|xiaomi|oneplus/i,
    profile: { id: "smartphone", label: "Mobilkamera (liten sensor)", lumaScale: 1.28, colorScale: 1.32, detailOffset: -5, baseIso: 100 },
  },
];

const FALLBACK_PROFILE: CameraNoiseProfile = {
  id: "generic_apsc",
  label: "Standard (APS-C / generell)",
  lumaScale: 1.0,
  colorScale: 1.0,
  detailOffset: 0,
  baseIso: 200,
};

export function detectNoiseProfile(cameraRaw: string | null | undefined): CameraNoiseProfile {
  if (!cameraRaw || !cameraRaw.trim()) return FALLBACK_PROFILE;
  for (const entry of CAMERA_NOISE_PROFILES) {
    if (entry.match.test(cameraRaw)) return entry.profile;
  }
  return FALLBACK_PROFILE;
}

export function parseFocalMm(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.replace(",", ".").match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n > 0 && n <= 2000 ? n : null;
}

export function parseApertureF(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.replace(",", ".").match(/(\d+(?:\.\d+)?)/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 0.7 && n <= 64 ? n : null;
}

export function parseIso(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const m = raw.match(/(\d{2,6})/);
  if (!m) return null;
  const n = Number(m[1]);
  return Number.isFinite(n) && n >= 25 && n <= 1_000_000 ? n : null;
}

export function suggestLensFromExif(meta: {
  focalLength?: string | null;
  aperture?: string | null;
}): LensSuggestion {
  const focalMm = parseFocalMm(meta.focalLength);
  const apertureF = parseApertureF(meta.aperture);

  let lensDistortion = 8;
  let lensVignette = 22;
  let lensVignetteMid = 50;
  let lensCA = 10;
  let lensDefringe = 10;

  if (focalMm !== null) {
    if (focalMm <= 20) {
      lensDistortion = 24;
      lensVignette = 38;
      lensVignetteMid = 45;
      lensCA = 18;
      lensDefringe = 18;
    } else if (focalMm <= 28) {
      lensDistortion = 16;
      lensVignette = 30;
      lensVignetteMid = 48;
      lensCA = 14;
      lensDefringe = 12;
    } else if (focalMm <= 40) {
      lensDistortion = 8;
      lensVignette = 22;
      lensVignetteMid = 50;
      lensCA = 10;
      lensDefringe = 8;
    } else if (focalMm <= 70) {
      lensDistortion = 2;
      lensVignette = 18;
      lensVignetteMid = 52;
      lensCA = 6;
      lensDefringe = 5;
    } else {
      lensDistortion = -4;
      lensVignette = 16;
      lensVignetteMid = 55;
      lensCA = 8;
      lensDefringe = 10;
    }
  }

  if (apertureF !== null) {
    if (apertureF <= 1.8) {
      lensVignette = Math.min(100, lensVignette + 24);
      lensDefringe = Math.min(100, lensDefringe + 16);
    } else if (apertureF <= 2.8) {
      lensVignette = Math.min(100, lensVignette + 12);
      lensDefringe = Math.min(100, lensDefringe + 8);
    }
  }

  return {
    lensDistortion,
    lensVignette,
    lensVignetteMid,
    lensCA,
    lensDefringe,
    lensAutoCrop: 1,
    focalMm,
    apertureF,
  };
}

function clampInt(v: number, min = 0, max = 100): number {
  return Math.max(min, Math.min(max, Math.round(v)));
}

export function suggestNoiseFromCameraAndIso(
  cameraRaw: string | null | undefined,
  isoRaw: string | null | undefined,
): NoiseSuggestion {
  const profile = detectNoiseProfile(cameraRaw);
  const iso = parseIso(isoRaw);
  if (iso === null) {
    return {
      noiseLuma: clampInt(16 * profile.lumaScale),
      noiseColor: clampInt(24 * profile.colorScale),
      noiseDetail: clampInt(55 + profile.detailOffset, 20, 90),
      iso: null,
      profileId: profile.id,
      profileLabel: profile.label,
    };
  }
  if (iso <= profile.baseIso) {
    return {
      noiseLuma: 0,
      noiseColor: 0,
      noiseDetail: clampInt(52 + profile.detailOffset, 20, 90),
      iso,
      profileId: profile.id,
      profileLabel: profile.label,
    };
  }

  // Smooth Poisson/read-noise log-EV curve above sensor base ISO.
  const stops = Math.log2(iso / Math.max(50, profile.baseIso));
  const rawLuma = Math.max(0, stops * 10.2 + Math.max(0, stops - 2.5) * 2.8);
  const rawColor = Math.max(0, stops * 13.8 + Math.max(0, stops - 2.0) * 3.1);
  const rawDetail = 62 - stops * 2.6 + profile.detailOffset;

  return {
    noiseLuma: clampInt(rawLuma * profile.lumaScale),
    noiseColor: clampInt(rawColor * profile.colorScale),
    noiseDetail: clampInt(rawDetail, 20, 90),
    iso,
    profileId: profile.id,
    profileLabel: profile.label,
  };
}

export function suggestNoiseFromIso(isoRaw: string | null | undefined): NoiseSuggestion {
  return suggestNoiseFromCameraAndIso(null, isoRaw);
}
