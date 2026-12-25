// Pure EXIF-aware helpers for lens correction and noise reduction suggestions.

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

export interface NoiseSuggestion {
  noiseLuma: number;
  noiseColor: number;
  noiseDetail: number;
  iso: number | null;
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

export function suggestNoiseFromIso(isoRaw: string | null | undefined): NoiseSuggestion {
  const iso = parseIso(isoRaw);
  if (iso === null) {
    return { noiseLuma: 16, noiseColor: 24, noiseDetail: 55, iso: null };
  }
  if (iso <= 200) return { noiseLuma: 0, noiseColor: 0, noiseDetail: 50, iso };
  if (iso <= 400) return { noiseLuma: 8, noiseColor: 14, noiseDetail: 60, iso };
  if (iso <= 800) return { noiseLuma: 16, noiseColor: 26, noiseDetail: 58, iso };
  if (iso <= 1600) return { noiseLuma: 26, noiseColor: 38, noiseDetail: 55, iso };
  if (iso <= 3200) return { noiseLuma: 38, noiseColor: 52, noiseDetail: 52, iso };
  if (iso <= 6400) return { noiseLuma: 50, noiseColor: 65, noiseDetail: 48, iso };
  return { noiseLuma: 64, noiseColor: 76, noiseDetail: 44, iso };
}
