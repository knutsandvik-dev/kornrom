// Delte standardvalg for beskjæring (brukes i både Rediger og Negativlab).

export type CropAspectDef = {
  id: string;
  label: string;
  /** Bredde / høyde (>= 1 for liggende grunnform), "original", eller null = fritt. */
  ratio: number | "original" | null;
  group?: string;
};

export const CROP_ASPECTS: CropAspectDef[] = [
  { id: "free", label: "Fritt", ratio: null },
  { id: "original", label: "Original", ratio: "original" },
  { id: "1:1", label: "1:1 · Kvadrat (6×6)", ratio: 1, group: "Foto og film" },
  { id: "4:5", label: "4×5 · Storformat (4:5)", ratio: 5 / 4, group: "Foto og film" },
  { id: "6:7", label: "6:7 · Mellomformat", ratio: 7 / 6, group: "Foto og film" },
  { id: "4:3", label: "4:3 · Standard / Digital", ratio: 4 / 3, group: "Foto og film" },
  { id: "5:7", label: "5×7 · Utskrift / Ramme", ratio: 7 / 5, group: "Foto og film" },
  { id: "3:2", label: "3:2 · 35mm / Klassisk", ratio: 3 / 2, group: "Foto og film" },
  { id: "8x10", label: "8×10 · Utskrift / Portrett (4:5)", ratio: 5 / 4, group: "Skjerm og print" },
  { id: "a-series", label: "1:1,41 · A-format (A4)", ratio: Math.SQRT2, group: "Skjerm og print" },
  { id: "16:10", label: "16:10 · Skjerm", ratio: 16 / 10, group: "Skjerm og print" },
  { id: "16:9", label: "16:9 · Bredskjerm / Video", ratio: 16 / 9, group: "Skjerm og print" },
  { id: "2.39:1", label: "2,39:1 · Kinobredde (CinemaScope)", ratio: 2.39, group: "Panorama og kino" },
  { id: "65:24", label: "65:24 · XPan Panorama", ratio: 65 / 24, group: "Panorama og kino" },
  { id: "3:1", label: "3:1 · Bredt panorama", ratio: 3, group: "Panorama og kino" },
];

export function populateAspectSelect(select: HTMLSelectElement): void {
  select.replaceChildren();
  const groups = new Map<string, HTMLOptGroupElement>();
  for (const a of CROP_ASPECTS) {
    const o = document.createElement("option");
    o.value = a.id;
    o.textContent = a.label;
    if (a.group) {
      let og = groups.get(a.group);
      if (!og) {
        og = document.createElement("optgroup");
        og.label = a.group;
        groups.set(a.group, og);
        select.append(og);
      }
      og.append(o);
    } else {
      select.append(o);
    }
  }
}

/**
 * Beregner størst mulige sentrerte rektangel med gitt sideforhold (bredde/høyde)
 * inne i `bounds` (normalisert 0..1), gitt hele bildets pikselstørrelse `imgW × imgH`.
 */
export function fitAspectInRect(
  bounds: { x: number; y: number; w: number; h: number },
  imgW: number,
  imgH: number,
  ratio: number,
): { x: number; y: number; w: number; h: number } {
  const bw = bounds.w * Math.max(1, imgW);
  const bh = bounds.h * Math.max(1, imgH);
  const boxRatio = bw / Math.max(1, bh);
  let nw = bounds.w;
  let nh = bounds.h;
  if (ratio >= boxRatio) {
    nh = bw / ratio / Math.max(1, imgH);
  } else {
    nw = (bh * ratio) / Math.max(1, imgW);
  }
  return {
    x: bounds.x + (bounds.w - nw) / 2,
    y: bounds.y + (bounds.h - nh) / 2,
    w: nw,
    h: nh,
  };
}
