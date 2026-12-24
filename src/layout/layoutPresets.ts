// Curated publication presets for Zines, Photo Books, Coffee Table Books, Exhibition Catalogs & Editorial Blogs.
import type { PrintFontFamily, PrintImposition, PrintStyleKind } from "../api";
import type { I18nKey } from "../i18n";

export type PageTemplateId =
  | "cover"
  | "back"
  | "blog"
  | "art"
  | "full"
  | "diptych"
  | "triptych"
  | "grid2x2"
  | "text";

export interface PresetPageDef {
  template: PageTemplateId;
  titleKey?: I18nKey;
  subtitleKey?: I18nKey;
  bodyKey?: I18nKey;
}

export interface PublicationPreset {
  id: string;
  nameKey: I18nKey;
  descKey: I18nKey;
  paperId: string;
  landscape: boolean;
  imposition: PrintImposition;
  colorMode: "rgb" | "cmyk";
  paperHex: string;
  textColorHex: string;
  accentHex: string;
  fontFamily: PrintFontFamily;
  styleKind: PrintStyleKind;
  grayscale: boolean;
  fit: "cover" | "contain";
  bleedMm: number;
  pages: PresetPageDef[];
}

export const PUBLICATION_PRESETS: readonly PublicationPreset[] = [
  {
    id: "zine_punk",
    nameKey: "lay.pr.punk",
    descKey: "lay.pr.punkDesc",
    paperId: "a3",
    landscape: false,
    imposition: "mini_zine_8",
    colorMode: "cmyk",
    paperHex: "#F4F1DE",
    textColorHex: "#111113",
    accentHex: "#D92B2B",
    fontFamily: "mono",
    styleKind: "punk",
    grayscale: false,
    fit: "cover",
    bleedMm: 0,
    pages: [
      { template: "cover", titleKey: "lay.tx.punkCover", subtitleKey: "lay.tx.punkSub" },
      { template: "full" },
      { template: "grid2x2", titleKey: "lay.tx.punkP3" },
      { template: "text", titleKey: "lay.tx.punkManifesto", bodyKey: "lay.tx.punkBody" },
      { template: "diptych" },
      { template: "full" },
      { template: "triptych" },
      { template: "back", titleKey: "lay.tx.punkBack", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "zine_bw",
    nameKey: "lay.pr.bw",
    descKey: "lay.pr.bwDesc",
    paperId: "a4",
    landscape: false,
    imposition: "booklet",
    colorMode: "cmyk",
    paperHex: "#FFFFFF",
    textColorHex: "#111113",
    accentHex: "#1A1A1D",
    fontFamily: "sans",
    styleKind: "bw",
    grayscale: true,
    fit: "contain",
    bleedMm: 3,
    pages: [
      { template: "cover", titleKey: "lay.tx.bwCover", subtitleKey: "lay.tx.bwSub" },
      { template: "art" },
      { template: "diptych" },
      { template: "full" },
      { template: "art" },
      { template: "text", titleKey: "lay.tx.bwNote", bodyKey: "lay.tx.bwBody" },
      { template: "full" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "zine_elegant",
    nameKey: "lay.pr.elegant",
    descKey: "lay.pr.elegantDesc",
    paperId: "a4",
    landscape: false,
    imposition: "booklet",
    colorMode: "cmyk",
    paperHex: "#F7F3EA",
    textColorHex: "#23201C",
    accentHex: "#9C7A4C",
    fontFamily: "serif",
    styleKind: "elegant",
    grayscale: false,
    fit: "contain",
    bleedMm: 3,
    pages: [
      { template: "cover", titleKey: "lay.tx.elCover", subtitleKey: "lay.tx.elSub" },
      { template: "text", titleKey: "lay.tx.elIntro", bodyKey: "lay.tx.elBody" },
      { template: "art" },
      { template: "diptych" },
      { template: "art" },
      { template: "triptych" },
      { template: "art" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "zine_landscape",
    nameKey: "lay.pr.land",
    descKey: "lay.pr.landDesc",
    paperId: "a4",
    landscape: true,
    imposition: "single",
    colorMode: "cmyk",
    paperHex: "#F2F1EC",
    textColorHex: "#1C1E22",
    accentHex: "#4E6B7A",
    fontFamily: "sans",
    styleKind: "landscape",
    grayscale: false,
    fit: "cover",
    bleedMm: 3,
    pages: [
      { template: "cover", titleKey: "lay.tx.landCover", subtitleKey: "lay.tx.landSub" },
      { template: "full" },
      { template: "diptych" },
      { template: "art" },
      { template: "triptych" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "zine_diary",
    nameKey: "lay.pr.diary",
    descKey: "lay.pr.diaryDesc",
    paperId: "a3",
    landscape: false,
    imposition: "mini_zine_8",
    colorMode: "cmyk",
    paperHex: "#F6F0E4",
    textColorHex: "#2C251F",
    accentHex: "#8C6248",
    fontFamily: "serif",
    styleKind: "diary",
    grayscale: false,
    fit: "contain",
    bleedMm: 0,
    pages: [
      { template: "cover", titleKey: "lay.tx.diaryCover", subtitleKey: "lay.tx.diarySub" },
      { template: "art", subtitleKey: "lay.tx.diaryDay1" },
      { template: "text", titleKey: "lay.tx.diaryDay2", bodyKey: "lay.tx.diaryBody" },
      { template: "diptych", subtitleKey: "lay.tx.diaryDay3" },
      { template: "art", subtitleKey: "lay.tx.diaryDay4" },
      { template: "grid2x2" },
      { template: "art" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "coffee_table",
    nameKey: "lay.pr.coffee",
    descKey: "lay.pr.coffeeDesc",
    paperId: "a3",
    landscape: true,
    imposition: "single",
    colorMode: "cmyk",
    paperHex: "#FFFFFF",
    textColorHex: "#18181C",
    accentHex: "#8B7355",
    fontFamily: "serif",
    styleKind: "coffee",
    grayscale: false,
    fit: "contain",
    bleedMm: 5,
    pages: [
      { template: "cover", titleKey: "lay.tx.coffeeCover", subtitleKey: "lay.tx.coffeeSub" },
      { template: "text", titleKey: "lay.tx.coffeeChap", bodyKey: "lay.tx.coffeeBody" },
      { template: "full" },
      { template: "art" },
      { template: "diptych" },
      { template: "full" },
      { template: "triptych" },
      { template: "art" },
      { template: "grid2x2" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "coffee_noir",
    nameKey: "lay.pr.noir",
    descKey: "lay.pr.noirDesc",
    paperId: "a3",
    landscape: true,
    imposition: "single",
    colorMode: "cmyk",
    paperHex: "#141416",
    textColorHex: "#F0EFEA",
    accentHex: "#C9A26B",
    fontFamily: "serif",
    styleKind: "noir",
    grayscale: false,
    fit: "contain",
    bleedMm: 5,
    pages: [
      { template: "cover", titleKey: "lay.tx.noirCover", subtitleKey: "lay.tx.noirSub" },
      { template: "full" },
      { template: "art" },
      { template: "diptych" },
      { template: "full" },
      { template: "art" },
      { template: "triptych" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "photo_book",
    nameKey: "lay.pr.book",
    descKey: "lay.pr.bookDesc",
    paperId: "20x30",
    landscape: false,
    imposition: "single",
    colorMode: "cmyk",
    paperHex: "#F3F1EC",
    textColorHex: "#1B1B1F",
    accentHex: "#5B554E",
    fontFamily: "serif",
    styleKind: "book",
    grayscale: false,
    fit: "contain",
    bleedMm: 3,
    pages: [
      { template: "cover", titleKey: "lay.tx.bookCover", subtitleKey: "lay.tx.bookSub" },
      { template: "text", titleKey: "lay.tx.bookIntro", bodyKey: "lay.tx.bookBody" },
      { template: "art" },
      { template: "diptych" },
      { template: "full" },
      { template: "triptych" },
      { template: "art" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "exhibition",
    nameKey: "lay.pr.exh",
    descKey: "lay.pr.exhDesc",
    paperId: "a4",
    landscape: false,
    imposition: "single",
    colorMode: "cmyk",
    paperHex: "#FAFAFA",
    textColorHex: "#161618",
    accentHex: "#2F3542",
    fontFamily: "sans",
    styleKind: "exhibition",
    grayscale: false,
    fit: "contain",
    bleedMm: 3,
    pages: [
      { template: "cover", titleKey: "lay.tx.exhCover", subtitleKey: "lay.tx.exhSub" },
      { template: "text", titleKey: "lay.tx.exhIntro", bodyKey: "lay.tx.exhBody" },
      { template: "art", titleKey: "lay.tx.exhW1" },
      { template: "art", titleKey: "lay.tx.exhW2" },
      { template: "diptych" },
      { template: "grid2x2", titleKey: "lay.tx.exhIndex" },
      { template: "art", titleKey: "lay.tx.exhW3" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
  {
    id: "magazine",
    nameKey: "lay.pr.mag",
    descKey: "lay.pr.magDesc",
    paperId: "a4",
    landscape: false,
    imposition: "single",
    colorMode: "rgb",
    paperHex: "#FFFFFF",
    textColorHex: "#1A1A1F",
    accentHex: "#C85A3A",
    fontFamily: "sans",
    styleKind: "magazine",
    grayscale: false,
    fit: "cover",
    bleedMm: 3,
    pages: [
      { template: "cover", titleKey: "lay.tx.magCover", subtitleKey: "lay.tx.magSub" },
      { template: "blog", titleKey: "lay.tx.magLead", bodyKey: "lay.tx.magBody" },
      { template: "diptych" },
      { template: "blog", titleKey: "lay.tx.magSec2", bodyKey: "lay.tx.magBody" },
      { template: "grid2x2" },
      { template: "back", titleKey: "lay.defaultBackTitle", bodyKey: "lay.defaultBackBody" },
    ],
  },
];
