// Delte standardvalg for beskjæring (brukes i både Rediger og Negativlab).
import { t } from "../i18n";

export type CropAspectDef = {
  id: string;
  readonly label: string;
  /** Bredde / høyde (>= 1 for liggende grunnform), "original", eller null = fritt. */
  ratio: number | "original" | null;
  readonly group?: string;
};

export const CROP_ASPECTS: CropAspectDef[] = [
  { id: "free", get label() { return t("aspect.free"); }, ratio: null },
  { id: "original", get label() { return t("aspect.original"); }, ratio: "original" },
  { id: "1:1", get label() { return t("aspect.1_1"); }, ratio: 1, get group() { return t("aspect.group.photo"); } },
  { id: "4:5", get label() { return t("aspect.4_5"); }, ratio: 5 / 4, get group() { return t("aspect.group.photo"); } },
  { id: "6:7", get label() { return t("aspect.6_7"); }, ratio: 7 / 6, get group() { return t("aspect.group.photo"); } },
  { id: "4:3", get label() { return t("aspect.4_3"); }, ratio: 4 / 3, get group() { return t("aspect.group.photo"); } },
  { id: "5:7", get label() { return t("aspect.5_7"); }, ratio: 7 / 5, get group() { return t("aspect.group.photo"); } },
  { id: "3:2", get label() { return t("aspect.3_2"); }, ratio: 3 / 2, get group() { return t("aspect.group.photo"); } },
  { id: "8x10", get label() { return t("aspect.8x10"); }, ratio: 5 / 4, get group() { return t("aspect.group.screen"); } },
  { id: "a-series", get label() { return t("aspect.aSeries"); }, ratio: Math.SQRT2, get group() { return t("aspect.group.screen"); } },
  { id: "16:10", get label() { return t("aspect.16_10"); }, ratio: 16 / 10, get group() { return t("aspect.group.screen"); } },
  { id: "16:9", get label() { return t("aspect.16_9"); }, ratio: 16 / 9, get group() { return t("aspect.group.screen"); } },
  { id: "2.39:1", get label() { return t("aspect.239"); }, ratio: 2.39, get group() { return t("aspect.group.cinema"); } },
  { id: "65:24", get label() { return t("aspect.xpan"); }, ratio: 65 / 24, get group() { return t("aspect.group.cinema"); } },
  { id: "3:1", get label() { return t("aspect.3_1"); }, ratio: 3, get group() { return t("aspect.group.cinema"); } },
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
