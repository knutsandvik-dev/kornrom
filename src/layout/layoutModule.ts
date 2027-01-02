// Professional DTP Print Layout Studio for Skimre — Vertical Toolbox, Command Ribbon,
// Pixel-aligned mm Rulers with live cursor hairlines, Drag/8-handle Resize, Direct Inline Text Editing,
// Smart Snap Guides, Grid Overlay, Z-order, Tabbed Inspector, Save/Load, Undo/Redo, CMYK/RGB & PDF Export.
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  api,
  deleteLayoutProjectDb,
  layoutPdfWithPixels,
  listLayoutProjects,
  listPrinters,
  loadLayoutProject,
  loadLayoutProjectDb,
  saveLayoutProject,
  saveLayoutProjectDb,
  thumbUrl,
  type CollectionInfo,
  type FileEntry,
  type LayoutProjectSummary,
  type PrintFontFamily,
  type PrintImposition,
  type PrintLayoutRequest,
  type PrintPageInput,
  type PrintPageNumPos,
  type PrintSlotInput,
  type PrintStyleKind,
  type PrintTextBlockInput,
} from "../api";
import { getLocale, t } from "../i18n";
import { STAGES, PREVIEW_SIZE } from "../gl/stages";
import type { RenderInput } from "../gl/pass";
import { grainSeedFor } from "../gl/passes/grain";
import { gpuMaxTextureSize } from "../develop/batchExport";
import { MAX_EXPORT_SIZE, renderToBody } from "../develop/exporter";
import { geometryFor } from "../develop/geometry";
import { LutStore } from "../develop/lut";
import { parsePreview } from "../develop/previewData";
import { cloneDefaults, fromSidecar } from "../develop/settings";
import { createHelpBadge } from "../ui/helpDialog";
import { darkConfirm } from "../ui/darkDialogs";
import { encodeQrMatrix } from "../util/qrCode";
import { PUBLICATION_PRESETS, type PageTemplateId, type PublicationPreset } from "./layoutPresets";
import {
  defaultSettings as defaultBookSettings,
  openBookPlanner,
  planToPageList,
  sanitizePlan,
  type BookPlan,
  type BookSettings,
  type PlannedPage,
  type PlannerTemplate,
  type SharpenLevel,
} from "./bookPlanner";
import "./layoutModule.css";

type TemplateId = PageTemplateId;
type TextAlign = "left" | "center" | "right";
type SelectionKind = "slot" | "mainText" | "extraText";
type ToolId = "select" | "text" | "frame" | "edit";
type RightTab = "props" | "pages" | "photos";

interface PaperSize {
  id: string;
  label: string;
  wMm: number;
  hMm: number;
}

const PAPERS: readonly PaperSize[] = [
  { id: "a4", label: "A4 (210×297 mm)", wMm: 210, hMm: 297 },
  { id: "a3", label: "A3 (297×420 mm)", wMm: 297, hMm: 420 },
  { id: "a3p", label: "A3+ (329×483 mm)", wMm: 329, hMm: 483 },
  { id: "a2", label: "A2 (420×594 mm)", wMm: 420, hMm: 594 },
  { id: "a5", label: "A5 (148×210 mm)", wMm: 148, hMm: 210 },
  { id: "a6", label: "A6 / Postkort (105×148 mm)", wMm: 105, hMm: 148 },
  { id: "b5", label: "B5 (176×250 mm)", wMm: 176, hMm: 250 },
  { id: "letter", label: "Letter (216×279 mm)", wMm: 216, hMm: 279 },
  { id: "10x15", label: "10×15 cm", wMm: 100, hMm: 150 },
  { id: "selphy_postcard", label: "Canon SELPHY · Postkort (100×148 mm)", wMm: 100, hMm: 148 },
  { id: "selphy_l", label: "Canon SELPHY · L-format (89×119 mm)", wMm: 89, hMm: 119 },
  { id: "selphy_card", label: "Canon SELPHY · Kort (54×86 mm)", wMm: 54, hMm: 86 },
  { id: "selphy_square", label: "Canon SELPHY · Firkantet (54×54 mm)", wMm: 54, hMm: 54 },
  { id: "13x18", label: "13×18 cm", wMm: 130, hMm: 180 },
  { id: "15x15", label: "15×15 cm (kvadrat)", wMm: 150, hMm: 150 },
  { id: "20x30", label: "20×30 cm", wMm: 200, hMm: 300 },
  { id: "21x21", label: "21×21 cm (kvadrat)", wMm: 210, hMm: 210 },
  { id: "30x40", label: "30×40 cm", wMm: 300, hMm: 400 },
  { id: "40x50", label: "40×50 cm", wMm: 400, hMm: 500 },
  { id: "custom", label: "Egendefinert (mm)", wMm: 210, hMm: 297 },
] as const;

interface SlotDef { x: number; y: number; w: number; h: number }
interface TextDef { x: number; y: number; w: number }

interface SlotMeta {
  fit?: "cover" | "contain";
  zoom?: number;
  focalX?: number;
  focalY?: number;
  rotateDeg?: number;
  caption?: string;
  borderMm?: number;
  borderHex?: string;
  framePadMm?: number;
  frameHex?: string;
}

type BgPattern = "auto" | "none" | "lines" | "grid" | "dots" | "linen" | "stripes" | "topo";

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace("#", "");
  const full = clean.length === 3 ? clean.split("").map((c) => c + c).join("") : clean;
  const n = parseInt(full, 16);
  if (Number.isNaN(n)) return `rgba(120, 110, 96, ${alpha.toFixed(2)})`;
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha.toFixed(2)})`;
}

function buildCustomBgStyle(
  pattern: BgPattern,
  colorHex: string,
  opacityPct: number,
  scale: number,
): { image: string; size: string } {
  const a = clamp(opacityPct / 100, 0, 1);
  const c = hexToRgba(colorHex, a);
  const cSoft = hexToRgba(colorHex, a * 0.5);
  const px = (base: number) => Math.max(4, Math.round(base * scale));
  switch (pattern) {
    case "lines":
      return {
        image: `repeating-linear-gradient(180deg, transparent 0 ${px(18) - 1}px, ${c} ${px(18) - 1}px ${px(18)}px)`,
        size: `100% ${px(18)}px`,
      };
    case "grid":
      return {
        image: `linear-gradient(${c} 1px, transparent 1px), linear-gradient(90deg, ${c} 1px, transparent 1px)`,
        size: `${px(18)}px ${px(18)}px`,
      };
    case "dots":
      return {
        image: `radial-gradient(${c} ${Math.max(0.8, 1.1 * scale).toFixed(1)}px, transparent ${Math.max(1.2, 1.5 * scale).toFixed(1)}px)`,
        size: `${px(12)}px ${px(12)}px`,
      };
    case "linen":
      return {
        image: `repeating-linear-gradient(0deg, ${cSoft} 0 1px, transparent 1px ${px(4)}px), repeating-linear-gradient(90deg, ${cSoft} 0 1px, transparent 1px ${px(4)}px)`,
        size: `${px(4)}px ${px(4)}px`,
      };
    case "stripes":
      return {
        image: `repeating-linear-gradient(-45deg, transparent 0 ${px(16)}px, ${cSoft} ${px(16)}px ${px(18)}px)`,
        size: `100% 100%`,
      };
    case "topo":
      return {
        image: `radial-gradient(ellipse 140% ${Math.round(24 * scale)}% at 25% 100%, transparent 62%, ${c} 63%, transparent 64%), radial-gradient(ellipse 120% ${Math.round(28 * scale)}% at 78% 100%, transparent 68%, ${cSoft} 69%, transparent 70%)`,
        size: `100% 100%`,
      };
    default:
      return { image: "none", size: "auto" };
  }
}

interface ExtraTextBlock {
  x: number;
  y: number;
  w: number;
  text: string;
  fontSizePt: number;
  bold: boolean;
  align: TextAlign;
  colorHex?: string;
}

interface PageState {
  template: TemplateId;
  title: string;
  subtitle: string;
  body: string;
  slotFiles: Array<number | null>;
  slotMeta: SlotMeta[];
  customSlots?: SlotDef[];
  textBox?: TextDef;
  textAlign?: TextAlign;
  textFontScale?: number;
  extraTexts?: ExtraTextBlock[];
  paperHex?: string;
}

interface LayoutProjectFile {
  version: 1;
  activePresetId: string;
  paperId: string;
  customWMm: number;
  customHMm: number;
  landscape: boolean;
  imposition: PrintImposition;
  colorMode: "rgb" | "cmyk";
  paperHex: string;
  textColorHex: string;
  accentHex: string;
  fontFamily: PrintFontFamily;
  styleKind: PrintStyleKind;
  grayscale: boolean;
  bleedMm: number;
  marginMm: number;
  gutterMm: number;
  targetDpi: number;
  jpegQuality: number;
  cropMarks: boolean;
  colorBar: boolean;
  foldGuides: boolean;
  showSafe: boolean;
  fit: "cover" | "contain";
  pageNumbers: boolean;
  pageNumberPos: PrintPageNumPos;
  skipCoverNumbers: boolean;
  runningHeader: string;
  runningFooter: string;
  bgPattern?: BgPattern;
  bgPatternOpacity?: number;
  bgPatternScale?: number;
  bgPatternHex?: string;
  qrEnabled?: boolean;
  qrUrl?: string;
  qrPosition?: "br" | "bl" | "tr" | "tl";
  qrSizeMm?: number;
  qrWhiteBg?: boolean;
  qrOnTop?: boolean;
  outputSharpening?: SharpenLevel;
  bookPlan?: BookPlan;
  pages: PageState[];
}

interface Placement {
  pageIdx: number | null;
  col: number;
  row: number;
  rot180: boolean;
}

interface ImposedSheetPreview {
  cols: number;
  rows: number;
  tag: string;
  cutSlitMiddle: boolean;
  placements: Placement[];
}

const SVG_NS = "http://www.w3.org/2000/svg";

function svgIcon(paths: string[]): SVGSVGElement {
  const s = document.createElementNS(SVG_NS, "svg");
  s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("fill", "none");
  s.setAttribute("stroke", "currentColor");
  s.setAttribute("stroke-width", "1.9");
  s.setAttribute("stroke-linecap", "round");
  s.setAttribute("stroke-linejoin", "round");
  for (const d of paths) {
    const p = document.createElementNS(SVG_NS, "path");
    p.setAttribute("d", d);
    s.append(p);
  }
  return s;
}

const ICONS = {
  select: ["M5 3l14 8-6 2-2 6z"],
  text: ["M4 6h16", "M12 6v13", "M9 19h6"],
  frame: ["M4 5h16v14H4z", "M4 16l5-5 4 4 3-3 4 4", "M15 9h.01"],
  edit: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z"],
  grid: ["M3 3h18v18H3z", "M3 9h18", "M3 15h18", "M9 3v18", "M15 3v18"],
  snap: ["M6 3v7a6 6 0 0 0 12 0V3", "M6 8h4", "M14 8h4"],
  ruler: ["M3 8h18v8H3z", "M7 8v3", "M11 8v4", "M15 8v3", "M19 8v4"],
  open: ["M3 7h5l2 2h11v10H3z"],
  save: ["M5 3h11l4 4v14H5z", "M8 3v5h8", "M8 21v-6h8v6"],
  undo: ["M9 14L4 9l5-5", "M20 20v-7a4 4 0 0 0-4-4H4"],
  redo: ["M15 14l5-5-5-5", "M4 20v-7a4 4 0 0 1 4-4h12"],
  addPage: ["M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z", "M14 3v6h6", "M12 12v6", "M9 15h6"],
  colophon: ["M4 6h16", "M4 10h16", "M4 14h10", "M4 18h12"],
  alignL: ["M4 4v16", "M8 7h12v4H8z", "M8 14h8v4H8z"],
  alignC: ["M12 3v18", "M5 7h14v4H5z", "M8 14h8v4H8z"],
  alignR: ["M20 4v16", "M4 7h12v4H4z", "M8 14h8v4H8z"],
  margins: ["M4 4h16v16H4z", "M8 8h8v8H8z"],
  full: ["M3 3h18v18H3z", "M3 9l6-6", "M21 15l-6 6"],
  front: ["M8 8h12v12H8z", "M4 16V4h12"],
  back: ["M4 4h12v12H4z", "M16 8h4v12H8v-4"],
  trash: ["M3 6h18", "M8 6V4h8v2", "M6 6l1 14h10l1-14"],
  pdf: ["M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z", "M14 3v6h6", "M9 15h6", "M12 12v6"],
  book: ["M3 5a2 2 0 0 1 2-2h6v18H5a2 2 0 0 1-2-2z", "M21 5a2 2 0 0 0-2-2h-6v18h6a2 2 0 0 0 2-2z", "M11 3v18"],
};

function templateSpec(id: TemplateId): { slots: SlotDef[]; text: TextDef | null } {
  switch (id) {
    case "cover":
      return { slots: [{ x: 0.08, y: 0.08, w: 0.84, h: 0.62 }], text: { x: 0.08, y: 0.74, w: 0.84 } };
    case "back":
      return { slots: [{ x: 0.25, y: 0.14, w: 0.5, h: 0.42 }], text: { x: 0.12, y: 0.62, w: 0.76 } };
    case "full":
      return { slots: [{ x: 0, y: 0, w: 1, h: 1 }], text: null };
    case "art":
      return { slots: [{ x: 0.1, y: 0.08, w: 0.8, h: 0.68 }], text: { x: 0.1, y: 0.8, w: 0.8 } };
    case "diptych":
      return {
        slots: [{ x: 0.06, y: 0.14, w: 0.42, h: 0.62 }, { x: 0.52, y: 0.14, w: 0.42, h: 0.62 }],
        text: { x: 0.06, y: 0.8, w: 0.88 },
      };
    case "triptych":
      return {
        slots: [
          { x: 0.05, y: 0.2, w: 0.28, h: 0.5 },
          { x: 0.36, y: 0.2, w: 0.28, h: 0.5 },
          { x: 0.67, y: 0.2, w: 0.28, h: 0.5 },
        ],
        text: { x: 0.05, y: 0.74, w: 0.9 },
      };
    case "grid2x2":
      return {
        slots: [
          { x: 0.06, y: 0.06, w: 0.42, h: 0.36 }, { x: 0.52, y: 0.06, w: 0.42, h: 0.36 },
          { x: 0.06, y: 0.45, w: 0.42, h: 0.36 }, { x: 0.52, y: 0.45, w: 0.42, h: 0.36 },
        ],
        text: { x: 0.06, y: 0.84, w: 0.88 },
      };
    case "polaroid":
      return { slots: [{ x: 0.07, y: 0.06, w: 0.86, h: 0.72 }], text: { x: 0.07, y: 0.81, w: 0.86 } };
    case "postcard_msg":
      return { slots: [{ x: 0.05, y: 0.06, w: 0.56, h: 0.88 }], text: { x: 0.65, y: 0.10, w: 0.30 } };
    case "filmstrip_3":
      return {
        slots: [
          { x: 0.04, y: 0.10, w: 0.29, h: 0.80 },
          { x: 0.355, y: 0.10, w: 0.29, h: 0.80 },
          { x: 0.67, y: 0.10, w: 0.29, h: 0.80 },
        ],
        text: null,
      };
    case "gallery_4":
      return {
        slots: [
          { x: 0.04, y: 0.06, w: 0.58, h: 0.88 },
          { x: 0.65, y: 0.06, w: 0.31, h: 0.27 },
          { x: 0.65, y: 0.365, w: 0.31, h: 0.27 },
          { x: 0.65, y: 0.67, w: 0.31, h: 0.27 },
        ],
        text: null,
      };
    case "text":
      return { slots: [], text: { x: 0.1, y: 0.14, w: 0.8 } };
    case "blog":
      return {
        slots: [
          { x: 0.06, y: 0.06, w: 0.88, h: 0.4 },
          { x: 0.06, y: 0.74, w: 0.42, h: 0.2 }, { x: 0.52, y: 0.74, w: 0.42, h: 0.2 },
        ],
        text: { x: 0.06, y: 0.49, w: 0.88 },
      };
  }
}

function imposeSheetsPreview(n: number, mode: PrintImposition): ImposedSheetPreview[] {
  const count = Math.max(1, n);
  const p = (idx: number) => (idx < count ? idx : null);
  switch (mode) {
    case "mini_zine_8":
      return [{
        cols: 4, rows: 2, tag: t("lay.imp.mini8"), cutSlitMiddle: true,
        placements: [
          { pageIdx: p(4), col: 0, row: 0, rot180: true },
          { pageIdx: p(3), col: 1, row: 0, rot180: true },
          { pageIdx: p(2), col: 2, row: 0, rot180: true },
          { pageIdx: p(1), col: 3, row: 0, rot180: true },
          { pageIdx: p(5), col: 0, row: 1, rot180: false },
          { pageIdx: p(6), col: 1, row: 1, rot180: false },
          { pageIdx: p(7), col: 2, row: 1, rot180: false },
          { pageIdx: p(0), col: 3, row: 1, rot180: false },
        ],
      }];
    case "booklet": {
      const total = Math.ceil(count / 4) * 4;
      const out: ImposedSheetPreview[] = [];
      for (let s = 0; s < total / 2; s++) {
        const left = s % 2 === 0 ? total - 1 - s : s;
        const right = s % 2 === 0 ? s : total - 1 - s;
        const sheetNo = Math.floor(s / 2) + 1;
        out.push({
          cols: 2, rows: 1,
          tag: t("lay.sheetSide", { n: sheetNo, side: s % 2 === 0 ? t("lay.front") : t("lay.back") }),
          cutSlitMiddle: false,
          placements: [
            { pageIdx: p(left), col: 0, row: 0, rot180: false },
            { pageIdx: p(right), col: 1, row: 0, rot180: false },
          ],
        });
      }
      return out;
    }
    case "half_fold": {
      const total = Math.ceil(count / 2) * 2;
      const out: ImposedSheetPreview[] = [];
      for (let s = 0; s < total / 2; s++) {
        out.push({
          cols: 2, rows: 1, tag: t("lay.spreadN", { n: s + 1 }), cutSlitMiddle: false,
          placements: [
            { pageIdx: p(s * 2), col: 0, row: 0, rot180: false },
            { pageIdx: p(s * 2 + 1), col: 1, row: 0, rot180: false },
          ],
        });
      }
      return out;
    }
    case "trifold": {
      if (count <= 6) {
        return [
          {
            cols: 3, rows: 1, tag: t("lay.trifoldOuter"), cutSlitMiddle: false,
            placements: [
              { pageIdx: p(4), col: 0, row: 0, rot180: false },
              { pageIdx: p(5), col: 1, row: 0, rot180: false },
              { pageIdx: p(0), col: 2, row: 0, rot180: false },
            ],
          },
          {
            cols: 3, rows: 1, tag: t("lay.trifoldInner"), cutSlitMiddle: false,
            placements: [
              { pageIdx: p(1), col: 0, row: 0, rot180: false },
              { pageIdx: p(2), col: 1, row: 0, rot180: false },
              { pageIdx: p(3), col: 2, row: 0, rot180: false },
            ],
          },
        ];
      }
      const groups = Math.ceil(count / 3);
      return Array.from({ length: groups }, (_, g) => ({
        cols: 3, rows: 1, tag: t("lay.spreadN", { n: g + 1 }), cutSlitMiddle: false,
        placements: [
          { pageIdx: p(g * 3), col: 0, row: 0, rot180: false },
          { pageIdx: p(g * 3 + 1), col: 1, row: 0, rot180: false },
          { pageIdx: p(g * 3 + 2), col: 2, row: 0, rot180: false },
        ],
      }));
    }
    default:
      return Array.from({ length: count }, (_, i) => ({
        cols: 1, rows: 1, tag: t("lay.pageN", { i: i + 1, n: count }), cutSlitMiddle: false,
        placements: [{ pageIdx: i, col: 0, row: 0, rot180: false }],
      }));
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

export interface LayoutHost {
  files(): FileEntry[];
  selected(): FileEntry[];
  status(msg: string, isError?: boolean): void;
}

export class LayoutModule {
  private readonly dialog = document.createElement("dialog");
  private readonly presetsBar = document.createElement("div");
  private readonly stage = document.createElement("div");
  private readonly pasteboard = document.createElement("div");
  private readonly rulerTop = document.createElement("div");
  private readonly rulerLeft = document.createElement("div");
  private readonly rulerCursorX = document.createElement("div");
  private readonly rulerCursorY = document.createElement("div");
  private readonly sheetNav = document.createElement("div");
  private readonly sheet = document.createElement("div");
  private readonly readerWrap = document.createElement("div");
  private readonly preflight = document.createElement("div");
  private readonly foldNote = document.createElement("div");
  private readonly pagesList = document.createElement("div");
  private readonly poolGrid = document.createElement("div");
  private readonly statusEl = document.createElement("p");
  private readonly coordsEl = document.createElement("span");

  // Ribbon / toolbox buttons
  private readonly undoBtn = document.createElement("button");
  private readonly redoBtn = document.createElement("button");
  private readonly zoomValEl = document.createElement("span");
  private readonly exportBtn = document.createElement("button");
  private readonly printBtn = document.createElement("button");
  private readonly toolBtns = new Map<ToolId, HTMLButtonElement>();
  private readonly gridToolBtn = document.createElement("button");
  private readonly snapToolBtn = document.createElement("button");
  private readonly rulerToolBtn = document.createElement("button");

  // Tabs
  private readonly tabBtns = new Map<RightTab, HTMLButtonElement>();
  private readonly tabPanes = new Map<RightTab, HTMLElement>();

  // View toggle & shell controls
  private readonly viewPageBtn = document.createElement("button");
  private readonly viewSheetBtn = document.createElement("button");
  private readonly viewFlipBtn = document.createElement("button");
  private readonly presetsToggleBtn = document.createElement("button");
  private readonly pfPillBtn = document.createElement("button");
  private presetsOpen = false;
  private dragPageIdx: number | null = null;
  private readonly quickPoolStrip = document.createElement("div");
  private readonly txtDetailsEl = document.createElement("details");
  private readonly fmtDetailsEl = document.createElement("details");
  private readonly advDetailsEl = document.createElement("details");

  // Inspector inputs
  private readonly impSel = document.createElement("select");
  private readonly paperSel = document.createElement("select");
  private readonly customSizeRow = document.createElement("div");
  private readonly customWIn = document.createElement("input");
  private readonly customHIn = document.createElement("input");
  private readonly portBtn = document.createElement("button");
  private readonly landBtn = document.createElement("button");
  private readonly cmykBtn = document.createElement("button");
  private readonly rgbBtn = document.createElement("button");
  private readonly tintSel = document.createElement("select");
  private readonly pageBgIn = document.createElement("input");
  private readonly bleedSel = document.createElement("select");
  private readonly marginIn = document.createElement("input");
  private readonly gutterIn = document.createElement("input");
  private readonly dpiSel = document.createElement("select");
  private readonly jpegQIn = document.createElement("input");
  private readonly jpegQVal = document.createElement("span");
  private readonly coverBtn = document.createElement("button");
  private readonly containBtn = document.createElement("button");
  private readonly fontSel = document.createElement("select");
  private readonly bwCb = document.createElement("input");
  private readonly tplSel = document.createElement("select");
  private readonly titleIn = document.createElement("input");
  private readonly subIn = document.createElement("input");
  private readonly bodyIn = document.createElement("textarea");
  private readonly mainAlignSel = document.createElement("select");
  private readonly mainScaleIn = document.createElement("input");
  private readonly mainScaleVal = document.createElement("span");

  private readonly pageNumsCb = document.createElement("input");
  private readonly numPosSel = document.createElement("select");
  private readonly skipCoversCb = document.createElement("input");
  private readonly headerIn = document.createElement("input");
  private readonly footerIn = document.createElement("input");

  private readonly slotInspector = document.createElement("div");
  private readonly slotInspTitle = document.createElement("div");
  private readonly slotXIn = document.createElement("input");
  private readonly slotYIn = document.createElement("input");
  private readonly slotWIn = document.createElement("input");
  private readonly slotHIn = document.createElement("input");
  private readonly slotFitSel = document.createElement("select");
  private readonly slotZoomIn = document.createElement("input");
  private readonly slotZoomVal = document.createElement("span");
  private readonly slotFxIn = document.createElement("input");
  private readonly slotFxVal = document.createElement("span");
  private readonly slotFyIn = document.createElement("input");
  private readonly slotFyVal = document.createElement("span");
  private readonly slotBorderIn = document.createElement("input");
  private readonly slotBorderColIn = document.createElement("input");
  private readonly slotFramePadIn = document.createElement("input");
  private readonly slotFrameColIn = document.createElement("input");
  private readonly slotCapIn = document.createElement("input");

  private readonly bgPatternSel = document.createElement("select");
  private readonly bgOpacityIn = document.createElement("input");
  private readonly bgOpacityVal = document.createElement("span");
  private readonly bgScaleIn = document.createElement("input");
  private readonly bgScaleVal = document.createElement("span");
  private readonly bgPatternColIn = document.createElement("input");
  private readonly qrCb = document.createElement("input");
  private readonly qrUrlIn = document.createElement("input");
  private readonly qrPosSel = document.createElement("select");
  private readonly qrSizeIn = document.createElement("input");
  private readonly qrSizeVal = document.createElement("span");
  private readonly qrBgCb = document.createElement("input");
  private readonly qrTopCb = document.createElement("input");

  private readonly textInspector = document.createElement("div");
  private readonly extTextIn = document.createElement("textarea");
  private readonly extSizeIn = document.createElement("input");
  private readonly extBoldCb = document.createElement("input");
  private readonly extAlignSel = document.createElement("select");
  private readonly extColorIn = document.createElement("input");
  private readonly extXIn = document.createElement("input");
  private readonly extYIn = document.createElement("input");
  private readonly extWIn = document.createElement("input");

  // State
  private activePresetId = "";
  private paper: PaperSize = PAPERS[0]!;
  private customWMm = 210;
  private customHMm = 297;
  private landscape = false;
  private imposition: PrintImposition = "single";
  private colorMode: "rgb" | "cmyk" = "cmyk";
  private paperHex = "#FFFFFF";
  private textColorHex = "#18181C";
  private accentHex = "";
  private fontFamily: PrintFontFamily = "sans";
  private styleKind: PrintStyleKind = "elegant";
  private grayscale = false;
  private bleedMm = 3;
  private marginMm = 10;
  private qrEnabled = false;
  private qrUrl = "https://skimre.photo";
  private qrPosition: "br" | "bl" | "tr" | "tl" = "br";
  private qrSizeMm = 16;
  private qrWhiteBg = true;
  private qrOnTop = true;
  private gutterMm = 4;
  private targetDpi = 200;
  private jpegQuality = 90;
  private cropMarks = true;
  private colorBar = true;
  private foldGuides = true;
  private showSafe = true;
  private gridDivisions = 0; // 0 | 8 | 12
  private snapEnabled = true;
  private showRulers = true;
  private zoomFactor = 1.0;
  private fit: "cover" | "contain" = "cover";
  private pageNumbers = true;
  private outputSharpening: SharpenLevel = "standard";
  private bookPlan: BookPlan | null = null;
  private pageNumberPos: PrintPageNumPos = "outer_bottom";
  private skipCoverNumbers = true;
  private runningHeader = "";
  private runningFooter = "";
  private bgPattern: BgPattern = "auto";
  private bgPatternOpacity = 40;
  private bgPatternScale = 1.0;
  private bgPatternHex = "#8f7e68";
  private viewMode: "page" | "sheet" | "flip" = "page";
  private activeTool: ToolId = "select";
  private activeSpread = 0;

  private pool: FileEntry[] = [];
  private poolMap = new Map<number, FileEntry>();
  private poolLimit = 120;
  private collections: CollectionInfo[] = [];
  private activeCollectionId: number | null = null;
  private collectionFileIds: Set<number> | null = null;
  private collectionFilesMap = new Map<number, FileEntry>();
  private poolMinRating = 0;
  private poolPickedOnly = false;
  private readonly poolColSel = document.createElement("select");
  private readonly poolCountEl = document.createElement("span");
  private readonly poolNewColRow = document.createElement("div");
  private readonly poolNewColInput = document.createElement("input");
  private readonly poolFilterBtns: HTMLButtonElement[] = [];
  private readonly poolSaveUsedBtn = document.createElement("button");
  private pages: PageState[] = [];
  private activePage = 0;
  private activeSlot = 0;
  private selectionKind: SelectionKind = "slot";
  private activeExtraTextIdx = 0;
  private editingInlineExtraIdx: number | null = null;
  private editingInlineMain = false;
  private activeSheet = 0;
  private draggedFileId: number | null = null;

  private lastTrimEl: HTMLElement | null = null;
  private lastScalePxPerMm = 1;

  private readonly scopeNotice = document.createElement("div");
  private readonly scopeFootNote = document.createElement("span");
  private undoStack: string[] = [];
  private redoStack: string[] = [];
  private activeCatalogProjectId: number | null = null;
  private activeCatalogProjectName = "";

  constructor(private readonly host: LayoutHost) {
    this.dialog.className = "kr-layout-dlg";
    this.dialog.setAttribute("aria-label", t("lay.title"));

    const shell = document.createElement("div");
    shell.className = "kr-layout-shell";

    // 1. HEADER
    const head = document.createElement("div");
    head.className = "kr-layout-head";
    const h2 = document.createElement("h2");
    h2.textContent = t("lay.title");

    const headMid = document.createElement("div");
    headMid.className = "kr-layout-head-mid";
    for (const [btn, mode, key] of [
      [this.viewPageBtn, "page", "lay.viewPage"],
      [this.viewSheetBtn, "sheet", "lay.viewSheet"],
      [this.viewFlipBtn, "flip", "lay.viewFlip"],
    ] as const) {
      btn.type = "button";
      btn.textContent = t(key);
      btn.addEventListener("click", () => {
        this.viewMode = mode;
        if (mode === "flip") this.activeSpread = 0;
        this.refreshScopeNotice();
    this.syncViewBtns();
        this.renderAll();
      });
      headMid.append(btn);
    }

    this.presetsToggleBtn.type = "button";
    this.presetsToggleBtn.className = "kr-lay-btn";
    this.presetsToggleBtn.textContent = t("lay.presetsToggle");
    this.presetsToggleBtn.setAttribute("aria-pressed", "false");
    this.presetsToggleBtn.addEventListener("click", () => {
      this.presetsOpen = !this.presetsOpen;
      this.presetsBar.hidden = !this.presetsOpen;
      this.presetsToggleBtn.setAttribute("aria-pressed", String(this.presetsOpen));
    });

    const closeTop = document.createElement("button");
    closeTop.type = "button"; closeTop.className = "kr-lay-btn";
    closeTop.textContent = t("lay.close");
    closeTop.addEventListener("click", () => this.close());
    const headRight = document.createElement("div");
    headRight.style.cssText = "display:flex;align-items:center;gap:8px;";
    headRight.append(this.presetsToggleBtn, createHelpBadge("layout"), closeTop);
    head.append(h2, headMid, headRight);

    // 2. COMMAND RIBBON (grouped horizontal button bar)
    const ribbon = document.createElement("div");
    ribbon.className = "kr-lay-ribbon";
    const mkRBtn = (icon: string[], label: string, onClick: () => void, cls = "", target?: HTMLButtonElement) => {
      const b = target ?? document.createElement("button");
      b.type = "button";
      b.className = `kr-lay-rbtn${cls ? " " + cls : ""}`;
      b.replaceChildren(svgIcon(icon));
      if (label) {
        const sp = document.createElement("span");
        sp.textContent = label;
        b.append(sp);
      }
      b.addEventListener("click", onClick);
      return b;
    };
    const mkGroup = (...items: HTMLElement[]) => {
      const g = document.createElement("div");
      g.className = "kr-lay-rgroup";
      g.append(...items);
      return g;
    };

    const gProj = mkGroup(
      mkRBtn(ICONS.open, t("lay.cat.btn"), () => { void this.openCatalogProjectsDialog(); }),
      mkRBtn(ICONS.open, t("lay.loadProj"), () => { void this.loadProject(); }),
      mkRBtn(ICONS.save, t("lay.saveProj"), () => { void this.saveProject(); }),
      mkRBtn(ICONS.undo, "", () => this.undo(), "", this.undoBtn),
      mkRBtn(ICONS.redo, "", () => this.redo(), "", this.redoBtn),
    );
    this.undoBtn.title = `${t("lay.undo")} (Ctrl+Z)`;
    this.redoBtn.title = `${t("lay.redo")} (Ctrl+Shift+Z)`;

    const gInsert = mkGroup(
      mkRBtn(ICONS.book, getLocale() === "en" ? "Light table" : "Lysbord", () => this.openLightTable(), "is-primary"),
      mkRBtn(ICONS.frame, t("lay.addFrame"), () => this.addPhotoFrame()),
      mkRBtn(ICONS.text, t("lay.addTextBox"), () => this.addFreeTextBox()),
      mkRBtn(ICONS.addPage, t("lay.addPage"), () => this.addInnerPage()),
      mkRBtn(ICONS.colophon, t("lay.addColophon"), () => this.addColophonPage()),
    );

    const withTitle = (b: HTMLButtonElement, title: string) => { b.title = title; return b; };
    const gArrange = mkGroup(
      withTitle(mkRBtn(ICONS.alignL, "", () => this.alignSelected("left")), t("lay.alignLeft")),
      withTitle(mkRBtn(ICONS.alignC, "", () => this.alignSelected("center")), t("lay.alignHCenter")),
      withTitle(mkRBtn(ICONS.alignR, "", () => this.alignSelected("right")), t("lay.alignRight")),
      mkRBtn(ICONS.margins, t("lay.fitMargins"), () => this.applySlotPreset("margins")),
      mkRBtn(ICONS.full, t("lay.fillPage"), () => this.applySlotPreset("full")),
      withTitle(mkRBtn(ICONS.front, "", () => this.reorderActiveSlot(1)), t("lay.bringFront")),
      withTitle(mkRBtn(ICONS.back, "", () => this.reorderActiveSlot(-1)), t("lay.sendBack")),
      withTitle(mkRBtn(ICONS.trash, "", () => this.deleteSelected(), "is-danger"), t("lay.deleteFrame")),
    );

    const zOut = mkRBtn([], "−", () => this.setZoom(this.zoomFactor - 0.2));
    zOut.title = t("lay.zoomOut");
    this.zoomValEl.className = "kr-lay-zoom-val";
    this.zoomValEl.textContent = "100%";
    const zIn = mkRBtn([], "+", () => this.setZoom(this.zoomFactor + 0.2));
    zIn.title = t("lay.zoomIn");
    const zFit = mkRBtn([], t("lay.zoomFit"), () => this.setZoom(1.0));
    const gZoom = mkGroup(zOut, this.zoomValEl, zIn, zFit);

    this.pfPillBtn.type = "button";
    this.pfPillBtn.className = "kr-lay-pf-pill is-ok";
    this.pfPillBtn.textContent = t("lay.pfPillOk");
    this.pfPillBtn.addEventListener("click", () => {
      this.setRightTab("props");
      this.preflight.scrollIntoView({ block: "nearest", behavior: "smooth" });
    });

    const gExport = mkGroup(
      this.pfPillBtn,
      mkRBtn([], t("lay.printDirect"), () => { void this.printDirect(); }, "", this.printBtn),
      mkRBtn(ICONS.pdf, t("lay.exportPdf"), () => { void this.exportPdf(); }, "is-primary", this.exportBtn),
    );
    ribbon.append(gProj, gInsert, gArrange, gZoom, gExport);

    // 3. PRESETS BAR (collapsed by default for +70px more room for the sheet)
    this.presetsBar.className = "kr-lay-presets";
    this.presetsBar.hidden = !this.presetsOpen;
    this.presetsBar.setAttribute("aria-label", t("lay.presets"));

    // 4. MAIN 3-COLUMN DTP WORKSPACE: Toolbox | Rulers+Canvas | Tabbed Inspector
    const main = document.createElement("div");
    main.className = "kr-layout-main";

    // LEFT VERTICAL TOOLBOX
    const toolbox = document.createElement("nav");
    toolbox.className = "kr-lay-toolbox";
    const mkTool = (id: ToolId, icon: string[], title: string) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "kr-lay-tool-btn";
      b.title = title;
      b.append(svgIcon(icon));
      b.addEventListener("click", () => this.setTool(id));
      this.toolBtns.set(id, b);
      return b;
    };
    const sep = () => { const d = document.createElement("div"); d.className = "kr-lay-tool-sep"; return d; };

    this.gridToolBtn.type = "button"; this.gridToolBtn.className = "kr-lay-tool-btn";
    this.gridToolBtn.title = t("lay.grid8");
    this.gridToolBtn.append(svgIcon(ICONS.grid));
    this.gridToolBtn.addEventListener("click", () => {
      this.gridDivisions = this.gridDivisions === 0 ? 8 : this.gridDivisions === 8 ? 12 : 0;
      this.syncToolbox();
      this.renderPreview();
    });
    this.snapToolBtn.type = "button"; this.snapToolBtn.className = "kr-lay-tool-btn";
    this.snapToolBtn.title = t("lay.snap");
    this.snapToolBtn.append(svgIcon(ICONS.snap));
    this.snapToolBtn.addEventListener("click", () => {
      this.snapEnabled = !this.snapEnabled;
      this.syncToolbox();
    });
    this.rulerToolBtn.type = "button"; this.rulerToolBtn.className = "kr-lay-tool-btn";
    this.rulerToolBtn.title = t("lay.rulers");
    this.rulerToolBtn.append(svgIcon(ICONS.ruler));
    this.rulerToolBtn.addEventListener("click", () => {
      this.showRulers = !this.showRulers;
      this.stage.classList.toggle("no-rulers", !this.showRulers);
      this.syncToolbox();
      this.renderRulers();
    });
    toolbox.append(
      mkTool("select", ICONS.select, t("lay.tool.select")),
      mkTool("text", ICONS.text, t("lay.tool.text")),
      mkTool("frame", ICONS.frame, t("lay.tool.frame")),
      mkTool("edit", ICONS.edit, t("lay.tool.edit")),
      sep(),
      this.gridToolBtn,
      this.snapToolBtn,
      this.rulerToolBtn,
    );

    // CENTER STAGE: MM Rulers + Pasteboard
    this.stage.className = "kr-layout-stage";
    const corner = document.createElement("div");
    corner.className = "kr-lay-ruler-corner";
    corner.textContent = "mm";
    this.rulerTop.className = "kr-lay-ruler-top";
    this.rulerLeft.className = "kr-lay-ruler-left";
    this.rulerCursorX.className = "kr-lay-ruler-cursor-x";
    this.rulerCursorY.className = "kr-lay-ruler-cursor-y";
    this.rulerTop.append(this.rulerCursorX);
    this.rulerLeft.append(this.rulerCursorY);

    this.pasteboard.className = "kr-lay-pasteboard";
    this.sheetNav.className = "kr-lay-sheet-nav";
    this.sheet.className = "kr-lay-sheet";
    this.readerWrap.className = "kr-lay-reader";
    this.readerWrap.hidden = true;
    this.scopeNotice.className = "kr-lay-scope-notice";
    this.scopeNotice.setAttribute("role", "note");
    this.scopeNotice.style.cssText =
      "width:min(760px,100%);box-sizing:border-box;padding:7px 12px;border-radius:6px;border:1px solid rgba(201,162,107,0.42);background:rgba(201,162,107,0.12);color:#f0d7ae;font-size:12px;line-height:1.4;flex-shrink:0;";
    this.refreshScopeNotice();
    this.pasteboard.append(this.scopeNotice, this.sheetNav, this.sheet, this.readerWrap);
    this.pasteboard.addEventListener("scroll", () => this.renderRulers());
    this.pasteboard.addEventListener("pointermove", (ev) => this.updateRulerCursor(ev));
    this.pasteboard.addEventListener("pointerleave", () => {
      this.rulerCursorX.style.display = "none";
      this.rulerCursorY.style.display = "none";
    });
    this.stage.append(corner, this.rulerTop, this.rulerLeft, this.pasteboard);

    // RIGHT PANEL: Sleek 3-Tab Inspector
    const right = document.createElement("aside");
    right.className = "kr-layout-right";
    const tabBar = document.createElement("div");
    tabBar.className = "kr-lay-tabs";
    for (const [id, key] of [
      ["props", "lay.tab.props"],
      ["pages", "lay.tab.pages"],
      ["photos", "lay.tab.photos"],
    ] as const) {
      const b = document.createElement("button");
      b.type = "button"; b.className = "kr-lay-tab"; b.textContent = t(key);
      b.addEventListener("click", () => this.setRightTab(id));
      this.tabBtns.set(id, b);
      tabBar.append(b);
    }

    const propsPane = this.buildPropsPane();
    const pagesPane = this.buildPagesPane();
    const photosPane = this.buildPhotosPane();
    this.tabPanes.set("props", propsPane);
    this.tabPanes.set("pages", pagesPane);
    this.tabPanes.set("photos", photosPane);
    right.append(tabBar, propsPane, pagesPane, photosPane);

    main.append(toolbox, this.stage, right);

    // 5. FOOTER STATUS BAR
    const foot = document.createElement("div");
    foot.className = "kr-layout-foot";
    const leftFoot = document.createElement("div");
    leftFoot.style.cssText = "display:flex;align-items:center;gap:10px;min-width:0;";
    this.coordsEl.className = "kr-lay-coords";
    this.coordsEl.textContent = "X: —  Y: —";
    this.statusEl.className = "kr-layout-status";
    leftFoot.append(this.coordsEl, this.statusEl);
    this.scopeFootNote.style.cssText = "font-size:11.5px;color:#d6b889;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;";
    foot.append(leftFoot, this.scopeFootNote);

    shell.append(head, ribbon, this.presetsBar, main, foot);
    this.dialog.append(shell);
    document.body.append(this.dialog);

    // Shortcuts
    this.dialog.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (this.editingInlineExtraIdx !== null || this.editingInlineMain) {
          this.editingInlineExtraIdx = null;
          this.editingInlineMain = false;
          this.renderPreview();
          ev.stopPropagation();
          return;
        }
        if (this.activeTool !== "select") {
          this.setTool("select");
          ev.stopPropagation();
          return;
        }
        ev.preventDefault();
        if (this.undoStack.length > 0) {
          void darkConfirm(
            t("lay.close"),
            "Du har ulagrede endringer i Layout. Vil du lukke uten å lagre?",
            { danger: true },
          ).then((ok) => { if (ok) this.close(); });
        } else {
          this.close();
        }
        return;
      }
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLSelectElement) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        if (ev.shiftKey) this.redo(); else this.undo();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "y") {
        ev.preventDefault(); this.redo(); return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "s") {
        ev.preventDefault();
        this.openCatalogProjectsDialog();
        return;
      }
      const k = ev.key.toLowerCase();
      if (k === "v") { this.setTool("select"); return; }
      if (k === "t") { this.setTool("text"); return; }
      if (k === "f") { this.setTool("frame"); return; }
      if (k === "e") { this.setTool("edit"); return; }
      if (k === "g") { this.gridToolBtn.click(); return; }
      if (k === "r") { this.rulerToolBtn.click(); return; }
      if (k === "s") { this.snapToolBtn.click(); return; }

      if (this.viewMode === "flip") {
        if (ev.key === "ArrowRight" || ev.key === " ") { ev.preventDefault(); this.stepSpread(1); }
        else if (ev.key === "ArrowLeft") { ev.preventDefault(); this.stepSpread(-1); }
        return;
      }
      if (this.viewMode === "page") {
        if (ev.key === "Delete" || ev.key === "Backspace") { ev.preventDefault(); this.deleteSelected(); return; }
        const stepMm = ev.shiftKey ? 5 : 1;
        if (ev.key === "ArrowLeft") { ev.preventDefault(); this.nudgeSelected(-stepMm, 0); }
        else if (ev.key === "ArrowRight") { ev.preventDefault(); this.nudgeSelected(stepMm, 0); }
        else if (ev.key === "ArrowUp") { ev.preventDefault(); this.nudgeSelected(0, -stepMm); }
        else if (ev.key === "ArrowDown") { ev.preventDefault(); this.nudgeSelected(0, stepMm); }
      }
    });
    this.dialog.addEventListener("close", () => {
      document.body.classList.remove("kr-layout-mode");
      window.dispatchEvent(new CustomEvent("kornrom:layout-closed"));
    });
    this.setRightTab("props");
    this.syncToolbox();
  }

  private buildPropsPane(): HTMLElement {
    const pane = document.createElement("div");
    pane.className = "kr-lay-tab-pane";

    const mkMiniBtn = (txt: string, fn: () => void) => {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = txt;
      b.addEventListener("click", fn);
      return b;
    };
    const mkMm = (lbl: string, input: HTMLInputElement, onChange: () => void) => {
      const l = document.createElement("label");
      const s = document.createElement("span"); s.textContent = lbl;
      input.type = "number"; input.step = "1";
      input.addEventListener("change", onChange);
      l.append(s, input);
      return l;
    };
    const mkSlider = (
      label: string, input: HTMLInputElement, valEl: HTMLSpanElement,
      min: number, max: number, step: number, onInput: () => void,
    ) => {
      const row = document.createElement("div"); row.className = "kr-lay-slider-row";
      const sp = document.createElement("span"); sp.textContent = label;
      input.type = "range"; input.min = String(min); input.max = String(max); input.step = String(step);
      input.addEventListener("input", onInput);
      row.append(sp, input, valEl);
      return row;
    };

    // Selected Photo Frame Inspector
    this.slotInspector.className = "kr-lay-slot-inspector";
    this.slotInspTitle.className = "kr-lay-sec-title";
    const slotMm = document.createElement("div"); slotMm.className = "kr-lay-mm4";
    const commitSlotMm = () => {
      const pg = this.currentPage(); if (!pg) return;
      const sl = this.ensureMutableSlots(pg)[this.activeSlot]; if (!sl) return;
      const sz = this.pageSizeMm();
      this.pushUndo();
      sl.x = clamp((Number(this.slotXIn.value) || 0) / sz.w, 0, 0.96);
      sl.y = clamp((Number(this.slotYIn.value) || 0) / sz.h, 0, 0.96);
      sl.w = clamp((Number(this.slotWIn.value) || 20) / sz.w, 0.04, 1);
      sl.h = clamp((Number(this.slotHIn.value) || 20) / sz.h, 0.04, 1);
      this.renderPreview();
    };
    slotMm.append(
      mkMm("X mm", this.slotXIn, commitSlotMm),
      mkMm("Y mm", this.slotYIn, commitSlotMm),
      mkMm("B mm", this.slotWIn, commitSlotMm),
      mkMm("H mm", this.slotHIn, commitSlotMm),
    );
    const sFitLbl = document.createElement("label"); sFitLbl.textContent = t("lay.slotFit");
    this.slotFitSel.append(
      new Option(t("lay.slotFitDefault"), ""),
      new Option(t("lay.fitCover"), "cover"),
      new Option(t("lay.fitContain"), "contain"),
    );
    this.slotFitSel.addEventListener("change", () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      this.pushUndo();
      m.fit = this.slotFitSel.value === "cover" || this.slotFitSel.value === "contain" ? this.slotFitSel.value : undefined;
      this.renderPreview();
    });
    sFitLbl.append(this.slotFitSel);
    const zoomRow = mkSlider(t("lay.slotZoom"), this.slotZoomIn, this.slotZoomVal, 1, 3, 0.05, () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      m.zoom = Number(this.slotZoomIn.value); this.slotZoomVal.textContent = `${m.zoom.toFixed(1)}×`;
      this.renderPreview();
    });
    const fxRow = mkSlider(t("lay.slotFocalX"), this.slotFxIn, this.slotFxVal, 0, 100, 1, () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      m.focalX = Number(this.slotFxIn.value) / 100; this.slotFxVal.textContent = `${Math.round(m.focalX * 100)}%`;
      this.renderPreview();
    });
    const fyRow = mkSlider(t("lay.slotFocalY"), this.slotFyIn, this.slotFyVal, 0, 100, 1, () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      m.focalY = Number(this.slotFyIn.value) / 100; this.slotFyVal.textContent = `${Math.round(m.focalY * 100)}%`;
      this.renderPreview();
    });
    const framePadRow = document.createElement("div"); framePadRow.className = "kr-lay-bg-row";
    const fpLbl = document.createElement("span"); fpLbl.textContent = t("lay.framePadMm");
    this.slotFramePadIn.type = "number"; this.slotFramePadIn.min = "0"; this.slotFramePadIn.max = "25"; this.slotFramePadIn.step = "0.5";
    this.slotFramePadIn.style.width = "54px";
    this.slotFramePadIn.addEventListener("change", () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      this.pushUndo(); m.framePadMm = clamp(Number(this.slotFramePadIn.value) || 0, 0, 25);
      this.renderPreview();
    });
    this.slotFrameColIn.type = "color";
    this.slotFrameColIn.addEventListener("input", () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      m.frameHex = this.slotFrameColIn.value; this.renderPreview();
    });
    framePadRow.append(fpLbl, this.slotFramePadIn, this.slotFrameColIn);
    const borderRow = document.createElement("div"); borderRow.className = "kr-lay-bg-row";
    const bdLbl = document.createElement("span"); bdLbl.textContent = t("lay.borderMm");
    this.slotBorderIn.type = "number"; this.slotBorderIn.min = "0"; this.slotBorderIn.max = "8"; this.slotBorderIn.step = "0.5";
    this.slotBorderIn.style.width = "54px";
    this.slotBorderIn.addEventListener("change", () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      this.pushUndo(); m.borderMm = clamp(Number(this.slotBorderIn.value) || 0, 0, 8);
      this.renderPreview();
    });
    this.slotBorderColIn.type = "color";
    this.slotBorderColIn.addEventListener("input", () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      m.borderHex = this.slotBorderColIn.value; this.renderPreview();
    });
    borderRow.append(bdLbl, this.slotBorderIn, this.slotBorderColIn);
    const sCapLbl = document.createElement("label"); sCapLbl.textContent = t("lay.slotCaption");
    this.slotCapIn.type = "text"; this.slotCapIn.placeholder = t("lay.slotCaptionPh");
    this.slotCapIn.addEventListener("input", () => {
      const m = this.ensureActiveSlotMeta(); if (!m) return;
      m.caption = this.slotCapIn.value; this.renderPreview();
    });
    sCapLbl.append(this.slotCapIn);
    const slotBtns = document.createElement("div"); slotBtns.className = "kr-layout-row"; slotBtns.style.flexWrap = "wrap";
    slotBtns.append(
      mkMiniBtn(t("lay.slotRotate"), () => {
        const m = this.ensureActiveSlotMeta(); if (!m) return;
        this.pushUndo(); m.rotateDeg = ((m.rotateDeg ?? 0) + 90) % 360; this.renderPreview();
      }),
      mkMiniBtn(t("lay.slotSwap"), () => this.swapActiveSlotNext()),
      mkMiniBtn(t("lay.slotClear"), () => {
        const p = this.currentPage(); if (!p || this.activeSlot >= p.slotFiles.length) return;
        this.pushUndo(); p.slotFiles[this.activeSlot] = null; p.slotMeta[this.activeSlot] = {}; this.renderAll();
      }),
    );
    const quickPoolWrap = document.createElement("div");
    quickPoolWrap.className = "kr-lay-quick-pool-wrap";
    const quickLbl = document.createElement("div");
    quickLbl.className = "kr-lay-sec-title";
    quickLbl.textContent = t("lay.quickPhotos");
    this.quickPoolStrip.className = "kr-lay-quick-pool";
    quickPoolWrap.append(quickLbl, this.quickPoolStrip);
    this.slotInspector.append(this.slotInspTitle, slotMm, sFitLbl, zoomRow, fxRow, fyRow, framePadRow, borderRow, sCapLbl, slotBtns, quickPoolWrap);

    // Extra freeform text inspector
    this.textInspector.className = "kr-lay-slot-inspector";
    const extHead = document.createElement("div"); extHead.className = "kr-lay-sec-title"; extHead.textContent = t("lay.textInspector");
    this.extTextIn.rows = 3;
    this.extTextIn.addEventListener("input", () => {
      const tb = this.currentExtraText(); if (!tb) return;
      tb.text = this.extTextIn.value; this.renderPreview();
    });
    const extStyleRow = document.createElement("div"); extStyleRow.className = "kr-lay-pair";
    const eszLbl = document.createElement("label"); eszLbl.textContent = t("lay.textSizePt");
    this.extSizeIn.type = "number"; this.extSizeIn.min = "6"; this.extSizeIn.max = "96";
    this.extSizeIn.addEventListener("change", () => {
      const tb = this.currentExtraText(); if (!tb) return;
      this.pushUndo(); tb.fontSizePt = clamp(Number(this.extSizeIn.value) || 12, 6, 96); this.renderPreview();
    });
    eszLbl.append(this.extSizeIn);
    const ealLbl = document.createElement("label"); ealLbl.textContent = t("lay.alignLabel");
    this.extAlignSel.append(
      new Option(t("lay.alignLeft"), "left"),
      new Option(t("lay.alignCenter"), "center"),
      new Option(t("lay.alignRight"), "right"),
    );
    this.extAlignSel.addEventListener("change", () => {
      const tb = this.currentExtraText(); if (!tb) return;
      this.pushUndo(); tb.align = this.extAlignSel.value as TextAlign; this.renderPreview();
    });
    ealLbl.append(this.extAlignSel);
    extStyleRow.append(eszLbl, ealLbl);
    const extOptRow = document.createElement("div"); extOptRow.className = "kr-lay-bg-row";
    const boldLbl = document.createElement("label"); boldLbl.className = "kr-lay-check";
    this.extBoldCb.type = "checkbox";
    this.extBoldCb.addEventListener("change", () => {
      const tb = this.currentExtraText(); if (!tb) return;
      this.pushUndo(); tb.bold = this.extBoldCb.checked; this.renderPreview();
    });
    boldLbl.append(this.extBoldCb, document.createTextNode(t("lay.textBold")));
    this.extColorIn.type = "color"; this.extColorIn.title = t("lay.textColor");
    this.extColorIn.addEventListener("input", () => {
      const tb = this.currentExtraText(); if (!tb) return;
      tb.colorHex = this.extColorIn.value; this.renderPreview();
    });
    const delExtBtn = mkMiniBtn(t("lay.deleteText"), () => this.deleteActiveExtraText());
    delExtBtn.className = "kr-lay-btn"; delExtBtn.style.cssText = "padding:3px 7px;font-size:10px;";
    extOptRow.append(boldLbl, this.extColorIn, delExtBtn);
    const extMm = document.createElement("div"); extMm.className = "kr-lay-mm3";
    const commitExtMm = () => {
      const tb = this.currentExtraText(); if (!tb) return;
      const sz = this.pageSizeMm();
      this.pushUndo();
      tb.x = clamp((Number(this.extXIn.value) || 0) / sz.w, 0, 0.94);
      tb.y = clamp((Number(this.extYIn.value) || 0) / sz.h, 0, 0.94);
      tb.w = clamp((Number(this.extWIn.value) || 60) / sz.w, 0.08, 1);
      this.renderPreview();
    };
    extMm.append(mkMm("X mm", this.extXIn, commitExtMm), mkMm("Y mm", this.extYIn, commitExtMm), mkMm("B mm", this.extWIn, commitExtMm));
    this.textInspector.append(extHead, this.extTextIn, extStyleRow, extOptRow, extMm);

    // Main text section (contextual: expands when main text is selected)
    const txtDetails = this.txtDetailsEl; txtDetails.className = "kr-lay-adv"; txtDetails.open = false;
    const txtSum = document.createElement("summary"); txtSum.textContent = t("lay.pageText");
    const txtBody = document.createElement("div"); txtBody.className = "kr-lay-adv-body";
    const maLbl = document.createElement("label"); maLbl.textContent = t("lay.mainTextPos");
    this.mainAlignSel.append(
      new Option(t("lay.alignLeft"), "left"),
      new Option(t("lay.alignCenter"), "center"),
      new Option(t("lay.alignRight"), "right"),
    );
    this.mainAlignSel.addEventListener("change", () => {
      const p = this.currentPage(); if (!p) return;
      this.pushUndo(); p.textAlign = this.mainAlignSel.value as TextAlign; this.renderPreview();
    });
    maLbl.append(this.mainAlignSel);
    const msRow = mkSlider(t("lay.textScale"), this.mainScaleIn, this.mainScaleVal, 0.6, 2.0, 0.05, () => {
      const p = this.currentPage(); if (!p) return;
      p.textFontScale = Number(this.mainScaleIn.value) || 1;
      this.mainScaleVal.textContent = `${Math.round(p.textFontScale * 100)}%`;
      this.renderPreview();
    });
    const titleLbl = document.createElement("label"); titleLbl.textContent = t("lay.heading");
    this.titleIn.type = "text"; this.titleIn.placeholder = t("lay.headingPh");
    this.titleIn.addEventListener("input", () => {
      const p = this.currentPage(); if (p) { p.title = this.titleIn.value; this.renderPreview(); this.renderPagesList(); }
    });
    titleLbl.append(this.titleIn);
    const subLbl = document.createElement("label"); subLbl.textContent = t("lay.subtitle");
    this.subIn.type = "text"; this.subIn.placeholder = t("lay.subtitlePh");
    this.subIn.addEventListener("input", () => {
      const p = this.currentPage(); if (p) { p.subtitle = this.subIn.value; this.renderPreview(); }
    });
    subLbl.append(this.subIn);
    const bodyLbl = document.createElement("label"); bodyLbl.textContent = t("lay.body");
    this.bodyIn.placeholder = t("lay.bodyPh");
    this.bodyIn.addEventListener("input", () => {
      const p = this.currentPage(); if (p) { p.body = this.bodyIn.value; this.renderPreview(); }
    });
    bodyLbl.append(this.bodyIn);
    const delMainBtn = mkMiniBtn(t("lay.deleteText"), () => this.deleteMainText());
    delMainBtn.className = "kr-lay-btn is-danger";
    delMainBtn.style.cssText = "padding:4px 8px;font-size:11px;align-self:flex-start;";
    txtBody.append(maLbl, msRow, titleLbl, subLbl, bodyLbl, delMainBtn);
    txtDetails.append(txtSum, txtBody);

    // Page & Format section
    const fmtDetails = this.fmtDetailsEl; fmtDetails.className = "kr-lay-adv"; fmtDetails.open = true;
    const fmtSum = document.createElement("summary"); fmtSum.textContent = t("lay.propSection.page");
    const fmtBody = document.createElement("div"); fmtBody.className = "kr-lay-adv-body";

    const impLbl = document.createElement("label"); impLbl.textContent = t("lay.imposition");
    this.impSel.append(
      new Option(t("lay.imp.single"), "single"),
      new Option(t("lay.imp.booklet"), "booklet"),
      new Option(t("lay.imp.mini8"), "mini_zine_8"),
      new Option(t("lay.imp.trifold"), "trifold"),
      new Option(t("lay.imp.half"), "half_fold"),
    );
    this.impSel.addEventListener("change", () => {
      this.pushUndo(); this.imposition = this.impSel.value as PrintImposition; this.activeSheet = 0;
      if (this.imposition !== "single") { this.viewMode = "sheet"; this.syncViewBtns(); }
      this.renderAll();
    });
    impLbl.append(this.impSel);

    const paperLbl = document.createElement("label"); paperLbl.textContent = t("lay.paper");
    for (const p of PAPERS) this.paperSel.append(new Option(p.id === "custom" ? t("lay.customSize") : p.label, p.id));
    this.paperSel.addEventListener("change", () => {
      this.pushUndo(); this.paper = PAPERS.find((p) => p.id === this.paperSel.value) ?? PAPERS[0]!; this.renderAll();
    });
    paperLbl.append(this.paperSel);

    this.customSizeRow.className = "kr-lay-pair";
    const cwLbl = document.createElement("label"); cwLbl.textContent = t("lay.widthMm");
    this.customWIn.type = "number"; this.customWIn.min = "50"; this.customWIn.max = "600";
    this.customWIn.addEventListener("change", () => { this.pushUndo(); this.customWMm = clamp(Number(this.customWIn.value) || 210, 50, 600); this.renderAll(); });
    cwLbl.append(this.customWIn);
    const chLbl = document.createElement("label"); chLbl.textContent = t("lay.heightMm");
    this.customHIn.type = "number"; this.customHIn.min = "50"; this.customHIn.max = "600";
    this.customHIn.addEventListener("change", () => { this.pushUndo(); this.customHMm = clamp(Number(this.customHIn.value) || 297, 50, 600); this.renderAll(); });
    chLbl.append(this.customHIn);
    this.customSizeRow.append(cwLbl, chLbl);

    const oriRow = document.createElement("div"); oriRow.className = "kr-layout-row";
    this.portBtn.type = "button"; this.landBtn.type = "button";
    this.portBtn.textContent = t("lay.portrait"); this.landBtn.textContent = t("lay.landscape");
    this.portBtn.addEventListener("click", () => { this.pushUndo(); this.landscape = false; this.renderAll(); });
    this.landBtn.addEventListener("click", () => { this.pushUndo(); this.landscape = true; this.renderAll(); });
    oriRow.append(this.portBtn, this.landBtn);

    const tplLbl = document.createElement("label"); tplLbl.textContent = t("lay.template");
    for (const [id, name] of [
      ["cover", t("lay.tpl.cover")], ["back", t("lay.tpl.back")], ["blog", t("lay.tpl.blog")],
      ["art", t("lay.tpl.art")], ["full", t("lay.tpl.full")], ["diptych", t("lay.tpl.diptych")],
      ["triptych", t("lay.tpl.triptych")], ["grid2x2", t("lay.tpl.grid2x2")],
      ["polaroid", getLocale() === "en" ? "Polaroid frame" : "Polaroid-ramme"],
      ["postcard_msg", getLocale() === "en" ? "Postcard + message" : "Postkort + hilsen"],
      ["filmstrip_3", getLocale() === "en" ? "Filmstrip (3 frames)" : "Filmstripe (3 ruter)"],
      ["gallery_4", getLocale() === "en" ? "Gallery collage (1+3)" : "Gallerikollasj (1+3)"],
      ["text", t("lay.tpl.text")],
    ] as Array<[TemplateId, string]>) this.tplSel.append(new Option(name, id));
    this.tplSel.addEventListener("change", () => {
      const page = this.currentPage(); if (!page) return;
      this.pushUndo();
      const prev = page.slotFiles.filter((x): x is number => x != null);
      const prevMeta = [...page.slotMeta];
      page.template = this.tplSel.value as TemplateId;
      delete page.customSlots; delete page.textBox;
      const spec = templateSpec(page.template);
      page.slotFiles = spec.slots.map((_, i) => prev[i] ?? this.pool[i % Math.max(1, this.pool.length)]?.id ?? null);
      page.slotMeta = spec.slots.map((_, i) => prevMeta[i] ? { ...prevMeta[i] } : {});
      this.activeSlot = 0; this.selectionKind = spec.slots.length ? "slot" : "mainText";
      this.renderAll();
    });
    tplLbl.append(this.tplSel);

    const pageBgRow = document.createElement("div"); pageBgRow.className = "kr-lay-bg-row";
    const bgLbl = document.createElement("span"); bgLbl.textContent = t("lay.pageBg");
    this.pageBgIn.type = "color";
    this.pageBgIn.addEventListener("input", () => {
      const pg = this.currentPage(); if (!pg) return;
      pg.paperHex = this.pageBgIn.value; this.renderPreview(); this.renderPagesList();
    });
    const bgReset = mkMiniBtn(t("lay.pageBgReset"), () => {
      const pg = this.currentPage(); if (!pg) return;
      this.pushUndo(); delete pg.paperHex; this.renderAll();
    });
    bgReset.className = "kr-lay-btn"; bgReset.style.cssText = "padding:3px 7px;font-size:10px;";
    pageBgRow.append(bgLbl, this.pageBgIn, bgReset);

    const resetTplBtn = mkMiniBtn(t("lay.resetTpl"), () => { void this.resetPageToTemplate(); });
    resetTplBtn.className = "kr-lay-btn";
    fmtBody.append(impLbl, paperLbl, this.customSizeRow, oriRow, tplLbl, pageBgRow, resetTplBtn);
    fmtDetails.append(fmtSum, fmtBody);

    // Background & pattern parameters section
    const bgDetails = document.createElement("details"); bgDetails.className = "kr-lay-adv";
    const bgSum = document.createElement("summary"); bgSum.textContent = t("lay.bgSection");
    const bgBody = document.createElement("div"); bgBody.className = "kr-lay-adv-body";
    const bpLbl = document.createElement("label"); bpLbl.textContent = t("lay.bgPattern");
    for (const [val, key] of [
      ["auto", "lay.bgPat.auto"],
      ["none", "lay.bgPat.none"],
      ["lines", "lay.bgPat.lines"],
      ["grid", "lay.bgPat.grid"],
      ["dots", "lay.bgPat.dots"],
      ["linen", "lay.bgPat.linen"],
      ["stripes", "lay.bgPat.stripes"],
      ["topo", "lay.bgPat.topo"],
    ] as const) this.bgPatternSel.append(new Option(t(key), val));
    this.bgPatternSel.addEventListener("change", () => {
      this.pushUndo();
      this.bgPattern = this.bgPatternSel.value as BgPattern;
      this.renderPreview();
    });
    bpLbl.append(this.bgPatternSel);
    const bpOpRow = mkSlider(t("lay.bgOpacity"), this.bgOpacityIn, this.bgOpacityVal, 5, 100, 1, () => {
      this.bgPatternOpacity = Number(this.bgOpacityIn.value) || 40;
      this.bgOpacityVal.textContent = `${this.bgPatternOpacity}%`;
      this.renderPreview();
    });
    const bpScRow = mkSlider(t("lay.bgScale"), this.bgScaleIn, this.bgScaleVal, 0.5, 2.5, 0.1, () => {
      this.bgPatternScale = Number(this.bgScaleIn.value) || 1;
      this.bgScaleVal.textContent = `${this.bgPatternScale.toFixed(1)}×`;
      this.renderPreview();
    });
    const bpColRow = document.createElement("div"); bpColRow.className = "kr-lay-bg-row";
    const bpColLbl = document.createElement("span"); bpColLbl.textContent = t("lay.bgColor");
    this.bgPatternColIn.type = "color";
    this.bgPatternColIn.addEventListener("input", () => {
      this.bgPatternHex = this.bgPatternColIn.value;
      if (this.bgPattern === "auto") {
        this.bgPattern = "lines";
        this.bgPatternSel.value = "lines";
      }
      this.renderPreview();
    });
    const bpResetBtn = mkMiniBtn(t("lay.bgReset"), () => {
      this.pushUndo();
      this.bgPattern = "auto";
      this.bgPatternOpacity = 40;
      this.bgPatternScale = 1.0;
      this.bgPatternHex = "#8f7e68";
      this.syncEditorInputs();
      this.renderPreview();
    });
    bpResetBtn.className = "kr-lay-btn"; bpResetBtn.style.cssText = "padding:3px 7px;font-size:10px;";
    bpColRow.append(bpColLbl, this.bgPatternColIn, bpResetBtn);
    bgBody.append(bpLbl, bpOpRow, bpScRow, bpColRow);
    bgDetails.append(bgSum, bgBody);

    // Pagination & Print sections
    const pagDetails = document.createElement("details"); pagDetails.className = "kr-lay-adv";
    const pagSum = document.createElement("summary"); pagSum.textContent = t("lay.pagination");
    const pagBody = document.createElement("div"); pagBody.className = "kr-lay-adv-body";
    const pnLbl = document.createElement("label"); pnLbl.className = "kr-lay-check";
    this.pageNumsCb.type = "checkbox";
    this.pageNumsCb.addEventListener("change", () => { this.pageNumbers = this.pageNumsCb.checked; this.renderPreview(); });
    pnLbl.append(this.pageNumsCb, document.createTextNode(t("lay.pageNums")));
    const npLbl = document.createElement("label"); npLbl.textContent = t("lay.numPos");
    this.numPosSel.append(
      new Option(t("lay.numOuterBottom"), "outer_bottom"),
      new Option(t("lay.numCenterBottom"), "center_bottom"),
      new Option(t("lay.numOuterTop"), "outer_top"),
    );
    this.numPosSel.addEventListener("change", () => { this.pageNumberPos = this.numPosSel.value as PrintPageNumPos; this.renderPreview(); });
    npLbl.append(this.numPosSel);
    const scLbl = document.createElement("label"); scLbl.className = "kr-lay-check";
    this.skipCoversCb.type = "checkbox";
    this.skipCoversCb.addEventListener("change", () => { this.skipCoverNumbers = this.skipCoversCb.checked; this.renderPreview(); });
    scLbl.append(this.skipCoversCb, document.createTextNode(t("lay.skipCovers")));
    const rhLbl = document.createElement("label"); rhLbl.textContent = t("lay.runningHeader");
    this.headerIn.type = "text"; this.headerIn.placeholder = t("lay.runningHeaderPh");
    this.headerIn.addEventListener("input", () => { this.runningHeader = this.headerIn.value; this.renderPreview(); });
    rhLbl.append(this.headerIn);
    const rfLbl = document.createElement("label"); rfLbl.textContent = t("lay.runningFooter");
    this.footerIn.type = "text"; this.footerIn.placeholder = t("lay.runningFooterPh");
    this.footerIn.addEventListener("input", () => { this.runningFooter = this.footerIn.value; this.renderPreview(); });
    rfLbl.append(this.footerIn);
    pagBody.append(pnLbl, npLbl, scLbl, rhLbl, rfLbl);
    pagDetails.append(pagSum, pagBody);

    const advDetails = this.advDetailsEl; advDetails.className = "kr-lay-adv";
    const advSum = document.createElement("summary"); advSum.textContent = t("lay.propSection.print");
    const advBody = document.createElement("div"); advBody.className = "kr-lay-adv-body";
    const csRow = document.createElement("div"); csRow.className = "kr-layout-row";
    this.cmykBtn.type = "button"; this.rgbBtn.type = "button";
    this.cmykBtn.textContent = t("lay.colorCmyk"); this.rgbBtn.textContent = t("lay.colorRgb");
    this.cmykBtn.addEventListener("click", () => { this.pushUndo(); this.colorMode = "cmyk"; this.renderAll(); });
    this.rgbBtn.addEventListener("click", () => { this.pushUndo(); this.colorMode = "rgb"; this.renderAll(); });
    csRow.append(this.cmykBtn, this.rgbBtn);
    const tintLbl = document.createElement("label"); tintLbl.textContent = t("lay.paperTint");
    this.tintSel.append(
      new Option(t("lay.tint.white"), "#FFFFFF"), new Option(t("lay.tint.cotton"), "#F7F3EA"),
      new Option(t("lay.tint.matte"), "#EFECE4"), new Option(t("lay.tint.cream"), "#F4F1DE"),
      new Option(t("lay.tint.noir"), "#141416"),
    );
    this.tintSel.addEventListener("change", () => {
      this.pushUndo(); this.paperHex = this.tintSel.value;
      this.textColorHex = this.tintSel.value.toLowerCase() === "#141416" ? "#F0EFEA" : "#18181C";
      this.renderAll();
    });
    tintLbl.append(this.tintSel);
    const fontLbl = document.createElement("label"); fontLbl.textContent = t("lay.font");
    this.fontSel.append(
      new Option(t("lay.font.sans"), "sans"), new Option(t("lay.font.serif"), "serif"), new Option(t("lay.font.mono"), "mono"),
    );
    this.fontSel.addEventListener("change", () => { this.pushUndo(); this.fontFamily = this.fontSel.value as PrintFontFamily; this.renderAll(); });
    fontLbl.append(this.fontSel);
    const bleedLbl = document.createElement("label"); bleedLbl.textContent = t("lay.bleed");
    this.bleedSel.append(new Option("0 mm", "0"), new Option("3 mm", "3"), new Option("5 mm", "5"), new Option("8 mm", "8"));
    this.bleedSel.addEventListener("change", () => { this.pushUndo(); this.bleedMm = Number(this.bleedSel.value); this.renderAll(); });
    bleedLbl.append(this.bleedSel);
    const mgRow = document.createElement("div"); mgRow.className = "kr-lay-pair";
    const mLbl = document.createElement("label"); mLbl.textContent = t("lay.marginMm");
    this.marginIn.type = "number"; this.marginIn.min = "0"; this.marginIn.max = "40";
    this.marginIn.addEventListener("change", () => { this.pushUndo(); this.marginMm = clamp(Number(this.marginIn.value) || 0, 0, 40); this.renderPreview(); });
    mLbl.append(this.marginIn);
    const gLbl = document.createElement("label"); gLbl.textContent = t("lay.gutterMm");
    this.gutterIn.type = "number"; this.gutterIn.min = "0"; this.gutterIn.max = "30";
    this.gutterIn.addEventListener("change", () => { this.pushUndo(); this.gutterMm = clamp(Number(this.gutterIn.value) || 0, 0, 30); this.renderPreview(); });
    gLbl.append(this.gutterIn);
    mgRow.append(mLbl, gLbl);
    const dpiLbl = document.createElement("label"); dpiLbl.textContent = t("lay.dpi");
    this.dpiSel.append(new Option(t("lay.dpi150"), "150"), new Option(t("lay.dpi200"), "200"), new Option(t("lay.dpi300"), "300"));
    this.dpiSel.addEventListener("change", () => { this.targetDpi = Number(this.dpiSel.value) || 200; this.renderPreview(); });
    dpiLbl.append(this.dpiSel);
    const jqRow = mkSlider(t("lay.jpegQ"), this.jpegQIn, this.jpegQVal, 70, 98, 1, () => {
      this.jpegQuality = Number(this.jpegQIn.value) || 90; this.jpegQVal.textContent = String(this.jpegQuality);
    });
    const fitRow = document.createElement("div"); fitRow.className = "kr-layout-row";
    this.coverBtn.type = "button"; this.containBtn.type = "button";
    this.coverBtn.textContent = t("lay.fitCover"); this.containBtn.textContent = t("lay.fitContain");
    this.coverBtn.addEventListener("click", () => { this.pushUndo(); this.fit = "cover"; this.renderAll(); });
    this.containBtn.addEventListener("click", () => { this.pushUndo(); this.fit = "contain"; this.renderAll(); });
    fitRow.append(this.coverBtn, this.containBtn);
    const bwLbl = document.createElement("label"); bwLbl.className = "kr-lay-check";
    this.bwCb.type = "checkbox";
    this.bwCb.addEventListener("change", () => { this.pushUndo(); this.grayscale = this.bwCb.checked; this.renderAll(); });
    bwLbl.append(this.bwCb, document.createTextNode(t("lay.bwMode")));
    const mkCheck = (label: string, initial: boolean, onChange: (v: boolean) => void) => {
      const l = document.createElement("label"); l.className = "kr-lay-check";
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = initial;
      cb.addEventListener("change", () => { onChange(cb.checked); this.renderAll(); });
      l.append(cb, document.createTextNode(label)); return l;
    };
    advBody.append(
      csRow, tintLbl, fontLbl, bleedLbl, mgRow, dpiLbl, jqRow, fitRow, bwLbl,
      mkCheck(t("lay.cropMarks"), this.cropMarks, (v) => { this.cropMarks = v; }),
      mkCheck(t("lay.colorBar"), this.colorBar, (v) => { this.colorBar = v; }),
      mkCheck(t("lay.foldGuides"), this.foldGuides, (v) => { this.foldGuides = v; }),
      mkCheck(t("lay.safeZone"), this.showSafe, (v) => { this.showSafe = v; }),
    );
    advDetails.append(advSum, advBody);

    // QR Code Website Overlay section
    const qrDetails = document.createElement("details"); qrDetails.className = "kr-lay-adv";
    const qrSum = document.createElement("summary"); qrSum.textContent = t("lay.qr.title");
    const qrBody = document.createElement("div"); qrBody.className = "kr-lay-adv-body";
    const qrEnLbl = document.createElement("label"); qrEnLbl.className = "kr-lay-check";
    this.qrCb.type = "checkbox";
    this.qrCb.checked = this.qrEnabled;
    this.qrCb.addEventListener("change", () => {
      this.qrEnabled = this.qrCb.checked;
      this.renderPreview();
    });
    qrEnLbl.append(this.qrCb, document.createTextNode(t("lay.qr.enable")));
    const qrUrlLbl = document.createElement("label"); qrUrlLbl.textContent = t("lay.qr.url");
    this.qrUrlIn.type = "url"; this.qrUrlIn.maxLength = 150; this.qrUrlIn.value = this.qrUrl;
    this.qrUrlIn.placeholder = "https://skimre.photo";
    this.qrUrlIn.addEventListener("input", () => {
      this.qrUrl = this.qrUrlIn.value.slice(0, 150);
      if (this.qrEnabled) this.renderPreview();
    });
    qrUrlLbl.append(this.qrUrlIn);
    const qrPosLbl = document.createElement("label"); qrPosLbl.textContent = t("lay.qr.pos");
    this.qrPosSel.append(
      new Option(getLocale() === "en" ? "Bottom right" : "Nede til høyre", "br"),
      new Option(getLocale() === "en" ? "Bottom left" : "Nede til venstre", "bl"),
      new Option(getLocale() === "en" ? "Top right" : "Oppe til høyre", "tr"),
      new Option(getLocale() === "en" ? "Top left" : "Oppe til venstre", "tl"),
    );
    this.qrPosSel.value = this.qrPosition;
    this.qrPosSel.addEventListener("change", () => {
      this.qrPosition = this.qrPosSel.value as "br" | "bl" | "tr" | "tl";
      if (this.qrEnabled) this.renderPreview();
    });
    qrPosLbl.append(this.qrPosSel);
    const qrSzRow = mkSlider(t("lay.qr.size"), this.qrSizeIn, this.qrSizeVal, 8, 40, 1, () => {
      this.qrSizeMm = Number(this.qrSizeIn.value) || 16;
      this.qrSizeVal.textContent = `${this.qrSizeMm} mm`;
      if (this.qrEnabled) this.renderPreview();
    });
    this.qrSizeIn.value = String(this.qrSizeMm);
    this.qrSizeVal.textContent = `${this.qrSizeMm} mm`;
    const qrBgLbl = document.createElement("label"); qrBgLbl.className = "kr-lay-check";
    this.qrBgCb.type = "checkbox"; this.qrBgCb.checked = this.qrWhiteBg;
    this.qrBgCb.addEventListener("change", () => {
      this.qrWhiteBg = this.qrBgCb.checked;
      if (this.qrEnabled) this.renderPreview();
    });
    qrBgLbl.append(this.qrBgCb, document.createTextNode(t("lay.qr.bg")));
    const qrTopLbl = document.createElement("label"); qrTopLbl.className = "kr-lay-check";
    this.qrTopCb.type = "checkbox"; this.qrTopCb.checked = this.qrOnTop;
    this.qrTopCb.addEventListener("change", () => {
      this.qrOnTop = this.qrTopCb.checked;
      if (this.qrEnabled) this.renderPreview();
    });
    qrTopLbl.append(this.qrTopCb, document.createTextNode(t("lay.qr.onTop")));
    qrBody.append(qrEnLbl, qrUrlLbl, qrPosLbl, qrSzRow, qrBgLbl, qrTopLbl);
    qrDetails.append(qrSum, qrBody);

    this.foldNote.className = "kr-layout-fold-note";
    this.preflight.className = "kr-layout-preflight";
    pane.append(this.slotInspector, this.textInspector, txtDetails, fmtDetails, bgDetails, pagDetails, qrDetails, advDetails, this.foldNote, this.preflight);
    return pane;
  }

  private buildPagesPane(): HTMLElement {
    const pane = document.createElement("div");
    pane.className = "kr-lay-tab-pane";
    const acts = document.createElement("div"); acts.className = "kr-layout-row"; acts.style.flexWrap = "wrap";
    const mk = (txt: string, fn: () => void) => {
      const b = document.createElement("button"); b.type = "button"; b.textContent = txt; b.addEventListener("click", fn); return b;
    };
    acts.append(
      mk(t("lay.addPage"), () => this.addInnerPage()),
      mk(t("lay.dupPage"), () => this.duplicateActivePage()),
      mk(t("lay.addColophon"), () => this.addColophonPage()),
      mk(t("lay.newZine8"), () => {
        this.pushUndo(); this.buildZinePreset(8);
        this.imposition = "mini_zine_8"; this.impSel.value = "mini_zine_8";
        this.activeSheet = 0; this.viewMode = "sheet"; this.syncViewBtns(); this.renderAll();
      }),
    );
    this.pagesList.className = "kr-lay-pages";
    pane.append(acts, this.pagesList);
    return pane;
  }

  private buildPhotosPane(): HTMLElement {
    const pane = document.createElement("div");
    pane.className = "kr-lay-tab-pane";

    // Samlingsvelger + "+ Ny" + "Lagre brukte"
    const colBar = document.createElement("div");
    colBar.className = "kr-lay-col-bar";
    this.poolColSel.className = "kr-lay-col-select";
    this.poolColSel.setAttribute("aria-label", t("lay.col.label"));
    this.poolColSel.addEventListener("change", () => {
      const val = this.poolColSel.value;
      void this.selectCollection(val ? Number(val) : null);
    });
    const newColBtn = document.createElement("button");
    newColBtn.type = "button";
    newColBtn.className = "kr-lay-btn kr-lay-col-btn";
    newColBtn.textContent = t("lay.col.new");
    newColBtn.title = t("lay.col.newTip");
    newColBtn.addEventListener("click", () => {
      this.poolNewColRow.hidden = !this.poolNewColRow.hidden;
      if (!this.poolNewColRow.hidden) {
        this.poolNewColInput.value = "";
        this.poolNewColInput.focus();
      }
    });
    colBar.append(this.poolColSel, newColBtn);

    // Inline "+ Ny samling" (ingen window.prompt)
    this.poolNewColRow.className = "kr-lay-col-new-row";
    this.poolNewColRow.hidden = true;
    this.poolNewColInput.type = "text";
    this.poolNewColInput.placeholder = t("lay.col.namePh");
    this.poolNewColInput.className = "kr-lay-col-input";
    const createColBtn = document.createElement("button");
    createColBtn.type = "button";
    createColBtn.className = "kr-lay-btn is-primary kr-lay-col-btn";
    createColBtn.textContent = t("lay.col.create");
    const doCreateCol = async () => {
      const name = this.poolNewColInput.value.trim();
      if (!name) return;
      createColBtn.disabled = true;
      try {
        const created = await api.createCollection(name);
        this.poolNewColRow.hidden = true;
        await this.refreshCollections();
        await this.selectCollection(created.id);
        this.statusEl.textContent = t("lay.col.created", { name: created.name });
      } catch (err) {
        this.statusEl.textContent = String(err);
      } finally {
        createColBtn.disabled = false;
      }
    };
    createColBtn.addEventListener("click", () => void doCreateCol());
    this.poolNewColInput.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); void doCreateCol(); }
      else if (ev.key === "Escape") { ev.stopPropagation(); this.poolNewColRow.hidden = true; }
    });
    this.poolNewColRow.append(this.poolNewColInput, createColBtn);

    // Filterrad: Alle · Plukket · ≥1★ · ≥3★ · ≥5★
    const filterBar = document.createElement("div");
    filterBar.className = "kr-lay-filter-bar";
    this.poolFilterBtns.length = 0;
    const mkFilter = (label: string, title: string, isActive: () => boolean, onClick: () => void) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "kr-lay-filter-pill";
      b.textContent = label;
      b.title = title;
      b.addEventListener("click", () => { onClick(); this.syncPoolFilterBtns(); this.renderPool(); });
      b.dataset.active = String(isActive());
      this.poolFilterBtns.push(b);
      return b;
    };
    filterBar.append(
      mkFilter(t("lay.filter.all"), t("lay.filter.all"), () => !this.poolPickedOnly && this.poolMinRating === 0, () => { this.poolPickedOnly = false; this.poolMinRating = 0; }),
      mkFilter("⚑", t("lay.filter.picked"), () => this.poolPickedOnly, () => { this.poolPickedOnly = !this.poolPickedOnly; }),
      mkFilter("≥1★", t("lay.filter.stars", { n: 1 }), () => this.poolMinRating === 1, () => { this.poolMinRating = this.poolMinRating === 1 ? 0 : 1; }),
      mkFilter("≥3★", t("lay.filter.stars", { n: 3 }), () => this.poolMinRating === 3, () => { this.poolMinRating = this.poolMinRating === 3 ? 0 : 3; }),
      mkFilter("5★", t("lay.filter.stars", { n: 5 }), () => this.poolMinRating === 5, () => { this.poolMinRating = this.poolMinRating === 5 ? 0 : 5; }),
    );
    this.syncPoolFilterBtns();

    // Handlingsrad: antall + "Lagre brukte i samling" + "Auto-fyll"
    const top = document.createElement("div");
    top.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:5px;flex-wrap:wrap;";
    this.poolCountEl.style.cssText = "font-size:10.5px;color:var(--muted);";
    this.poolCountEl.textContent = t("lay.poolDragHint");
    const acts = document.createElement("div");
    acts.style.cssText = "display:flex;gap:4px;";
    this.poolSaveUsedBtn.type = "button";
    this.poolSaveUsedBtn.className = "kr-lay-btn";
    this.poolSaveUsedBtn.style.cssText = "padding:3px 7px;font-size:10px;";
    this.poolSaveUsedBtn.textContent = t("lay.col.addUsed");
    this.poolSaveUsedBtn.title = t("lay.col.addUsedTip");
    this.poolSaveUsedBtn.addEventListener("click", () => void this.addUsedToActiveCollection());
    const autoFillBtn = document.createElement("button");
    autoFillBtn.type = "button"; autoFillBtn.className = "kr-lay-btn";
    autoFillBtn.style.cssText = "padding:3px 7px;font-size:10px;";
    autoFillBtn.textContent = t("lay.autoFill");
    autoFillBtn.addEventListener("click", () => { this.pushUndo(); this.autoFillPages(); });
    acts.append(this.poolSaveUsedBtn, autoFillBtn);
    top.append(this.poolCountEl, acts);

    this.poolGrid.className = "kr-lay-pool";
    pane.append(colBar, this.poolNewColRow, filterBar, top, this.poolGrid);
    return pane;
  }

  private syncPoolFilterBtns(): void {
    const states = [
      !this.poolPickedOnly && this.poolMinRating === 0,
      this.poolPickedOnly,
      this.poolMinRating === 1,
      this.poolMinRating === 3,
      this.poolMinRating === 5,
    ];
    this.poolFilterBtns.forEach((b, i) => {
      b.classList.toggle("is-active", Boolean(states[i]));
    });
  }

  private async refreshCollections(): Promise<void> {
    try {
      this.collections = await api.listCollections();
    } catch {
      this.collections = [];
    }
    this.poolColSel.replaceChildren();
    const allOpt = document.createElement("option");
    allOpt.value = "";
    allOpt.textContent = t("lay.col.allPhotos", { n: this.pool.length });
    this.poolColSel.append(allOpt);
    for (const c of this.collections) {
      const opt = document.createElement("option");
      opt.value = String(c.id);
      opt.textContent = `${c.name} (${c.count})`;
      this.poolColSel.append(opt);
    }
    this.poolColSel.value =
      this.activeCollectionId !== null && this.collections.some((c) => c.id === this.activeCollectionId)
        ? String(this.activeCollectionId)
        : "";
    this.poolSaveUsedBtn.disabled = !this.poolColSel.value;
  }

  private async selectCollection(id: number | null): Promise<void> {
    this.activeCollectionId = id;
    this.poolColSel.value = id !== null ? String(id) : "";
    this.poolSaveUsedBtn.disabled = id === null;
    if (id === null) {
      this.collectionFileIds = null;
      this.collectionFilesMap.clear();
      this.renderPool();
      return;
    }
    try {
      const files = await api.listCollectionFiles(id, "name");
      this.collectionFileIds = new Set(files.map((f) => f.id));
      this.collectionFilesMap = new Map(files.map((f) => [f.id, f]));
      // Sørg for at bilder fra samlingen også er slått opp i pool ved dra-og-slipp!
      for (const f of files) {
        if (!this.poolMap.has(f.id)) {
          this.pool.push(f);
          this.poolMap.set(f.id, f);
        }
      }
    } catch (err) {
      this.collectionFileIds = null;
      this.collectionFilesMap.clear();
      this.statusEl.textContent = String(err);
    }
    this.poolLimit = 120;
    this.renderPool();
  }

  private async addUsedToActiveCollection(): Promise<void> {
    if (this.activeCollectionId === null) {
      this.statusEl.textContent = t("lay.col.pickFirst");
      return;
    }
    const ids = Array.from(new Set(this.pages.flatMap((p) => p.slotFiles.filter((x): x is number => x != null))));
    if (!ids.length) return;
    try {
      const added = await api.collectionAdd(this.activeCollectionId, ids);
      await this.refreshCollections();
      await this.selectCollection(this.activeCollectionId);
      this.statusEl.textContent = t("lay.col.addedCount", { n: added });
    } catch (err) {
      this.statusEl.textContent = String(err);
    }
  }

  private visiblePool(): FileEntry[] {
    let base: FileEntry[] =
      this.collectionFileIds !== null
        ? Array.from(this.collectionFileIds)
            .map((id) => this.poolMap.get(id) ?? this.collectionFilesMap.get(id))
            .filter((f): f is FileEntry => Boolean(f))
        : this.pool;
    if (this.poolPickedOnly) base = base.filter((f) => f.flag === 1);
    if (this.poolMinRating > 0) base = base.filter((f) => f.rating >= this.poolMinRating);
    return base;
  }

  private async updateFileMark(file: FileEntry, patch: { rating?: number; flag?: number }): Promise<void> {
    try {
      await api.setFileMarks([file.id], patch);
      if (patch.rating !== undefined) file.rating = patch.rating;
      if (patch.flag !== undefined) file.flag = patch.flag;
      const inCol = this.collectionFilesMap.get(file.id);
      if (inCol) {
        if (patch.rating !== undefined) inCol.rating = patch.rating;
        if (patch.flag !== undefined) inCol.flag = patch.flag;
      }
      this.renderPool();
    } catch (err) {
      this.statusEl.textContent = String(err);
    }
  }

  private setTool(tool: ToolId): void {
    this.activeTool = tool;
    this.syncToolbox();
    const key =
      tool === "text" ? "lay.toolHint.text"
      : tool === "frame" ? "lay.toolHint.frame"
      : tool === "edit" ? "lay.toolHint.edit"
      : "lay.toolHint.select";
    this.statusEl.textContent = t(key);
    this.renderPreview();
  }

  private syncToolbox(): void {
    for (const [id, b] of this.toolBtns) {
      b.setAttribute("aria-pressed", String(this.activeTool === id));
    }
    this.gridToolBtn.setAttribute("aria-pressed", String(this.gridDivisions > 0));
    this.gridToolBtn.title = this.gridDivisions === 8 ? t("lay.grid8") : this.gridDivisions === 12 ? t("lay.grid12") : t("lay.gridOff");
    this.snapToolBtn.setAttribute("aria-pressed", String(this.snapEnabled));
    this.rulerToolBtn.setAttribute("aria-pressed", String(this.showRulers));
  }

  private setRightTab(tab: RightTab): void {
    for (const [id, b] of this.tabBtns) b.setAttribute("aria-selected", String(id === tab));
    for (const [id, p] of this.tabPanes) p.hidden = id !== tab;
  }

  private setZoom(next: number): void {
    this.zoomFactor = clamp(Math.round(next * 10) / 10, 0.5, 2.5);
    this.zoomValEl.textContent = `${Math.round(this.zoomFactor * 100)}%`;
    this.renderPreview();
  }

  private refreshScopeNotice(): void {
    const loc = getLocale();
    const full = loc === "en"
      ? "Beta limitation: Layout Print PDF currently prints original source files without Develop or Negative adjustments."
      : loc === "se"
        ? "Beta-ráddjehus: Hábmen-PDF čállá dál olggos álgofiillaid almmá Rievdadit- dahje Negatiiva-heivehemiid haga."
        : "Beta-begrensning: Layout PDF skriver foreløpig ut originale bildefiler uten justeringer fra Rediger eller Negativ.";
    const short = loc === "en"
      ? "PDF prints original files (without Develop/Negative edits)"
      : loc === "se"
        ? "PDF čállá álgofiillaid (almmá heivehemiid haga)"
        : "PDF bruker originalfiler (uten Rediger-/Negativ-justeringer)";
    this.scopeNotice.textContent = full;
    this.scopeFootNote.textContent = short;
    this.exportBtn.title = `${t("lay.exportPdf")} — ${full}`;
  }

  open(): void {
    const sel = this.host.selected();
    const all = this.host.files();
    this.pool = sel.length > 0 ? [...sel, ...all.filter((f) => !sel.some((s) => s.id === f.id))] : [...all];
    this.poolMap = new Map(this.pool.map((f) => [f.id, f]));
    this.poolLimit = 120;
    if (!this.pool.length) { this.host.status(t("lay.empty"), true); return; }
    if (!this.pages.length) this.applyPreset(PUBLICATION_PRESETS[2]!, false);
    this.activePage = clamp(this.activePage, 0, this.pages.length - 1);
    this.activeSlot = 0;
    this.selectionKind = this.effectiveSlots(this.pages[this.activePage]!).length ? "slot" : "mainText";
    this.refreshScopeNotice();
    this.syncViewBtns();
    this.statusEl.textContent = t("lay.toolHint.select");
    document.body.classList.add("kr-layout-mode");
    window.dispatchEvent(new CustomEvent("kornrom:layout-opened"));
    this.dialog.showModal();
    this.renderAll();
    void this.refreshCollections().then(() => {
      if (this.activeCollectionId !== null && this.collections.some((c) => c.id === this.activeCollectionId)) {
        return this.selectCollection(this.activeCollectionId);
      }
      return undefined;
    });
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
  }

  private effectiveSlots(p: PageState): SlotDef[] {
    return p.customSlots ?? templateSpec(p.template).slots;
  }
  private ensureMutableSlots(p: PageState): SlotDef[] {
    if (!p.customSlots) p.customSlots = templateSpec(p.template).slots.map((s) => ({ ...s }));
    return p.customSlots;
  }
  private effectiveMainText(p: PageState): TextDef | null {
    return p.textBox ?? templateSpec(p.template).text;
  }
  private ensureMutableMainText(p: PageState): TextDef {
    if (!p.textBox) {
      const def = templateSpec(p.template).text ?? { x: 0.08, y: 0.78, w: 0.84 };
      p.textBox = { ...def };
    }
    return p.textBox;
  }
  private currentExtraText(): ExtraTextBlock | undefined {
    const p = this.currentPage();
    return p?.extraTexts?.[this.activeExtraTextIdx];
  }
  private currentPage(): PageState | undefined {
    return this.pages[this.activePage];
  }

  private alignSelected(align: TextAlign): void {
    const p = this.currentPage(); if (!p) return;
    this.pushUndo();
    if (this.selectionKind === "slot") {
      const sl = this.ensureMutableSlots(p)[this.activeSlot]; if (!sl) return;
      const sz = this.pageSizeMm();
      const mx = clamp(this.marginMm / sz.w, 0, 0.2);
      sl.x = align === "left" ? mx : align === "center" ? (1 - sl.w) * 0.5 : 1 - mx - sl.w;
    } else if (this.selectionKind === "mainText") {
      p.textAlign = align;
    } else if (this.selectionKind === "extraText") {
      const tb = this.currentExtraText(); if (tb) tb.align = align;
    }
    this.renderAll();
  }

  private deleteSelected(): void {
    if (this.selectionKind === "extraText") this.deleteActiveExtraText();
    else if (this.selectionKind === "mainText") this.deleteMainText();
    else if (this.selectionKind === "slot") this.deleteActiveSlot();
  }

  private deleteMainText(): void {
    const p = this.currentPage(); if (!p) return;
    if (!p.title && !p.subtitle && !p.body) return;
    this.pushUndo();
    p.title = "";
    p.subtitle = "";
    p.body = "";
    this.editingInlineMain = false;
    this.selectionKind = this.effectiveSlots(p).length ? "slot" : "mainText";
    this.renderAll();
  }

  private addPhotoFrame(x = 0.2, y = 0.2): void {
    const p = this.currentPage(); if (!p) return;
    this.pushUndo();
    const slots = this.ensureMutableSlots(p);
    const w = 0.42; const h = 0.34;
    slots.push({ x: clamp(x, 0, 1 - w), y: clamp(y, 0, 1 - h), w, h });
    p.slotFiles.push(this.pool[(slots.length + this.activePage) % this.pool.length]?.id ?? null);
    p.slotMeta.push({});
    this.activeSlot = slots.length - 1;
    this.selectionKind = "slot";
    this.activeTool = "select";
    this.syncToolbox();
    this.setRightTab("props");
    this.renderAll();
  }

  private addFreeTextBox(x = 0.14, y = 0.14): void {
    const p = this.currentPage(); if (!p) return;
    this.pushUndo();
    if (!p.extraTexts) p.extraTexts = [];
    const w = 0.46;
    p.extraTexts.push({
      x: clamp(x, 0, 1 - w), y: clamp(y, 0, 0.85), w,
      text: t("lay.newTextDefault"), fontSizePt: 15, bold: false, align: "left",
    });
    this.activeExtraTextIdx = p.extraTexts.length - 1;
    this.selectionKind = "extraText";
    this.editingInlineExtraIdx = this.activeExtraTextIdx;
    this.activeTool = "select";
    this.syncToolbox();
    this.setRightTab("props");
    this.renderAll();
  }

  private deleteActiveSlot(): void {
    const p = this.currentPage(); if (!p) return;
    const slots = this.ensureMutableSlots(p);
    if (!slots.length || this.activeSlot >= slots.length) return;
    this.pushUndo();
    slots.splice(this.activeSlot, 1); p.slotFiles.splice(this.activeSlot, 1); p.slotMeta.splice(this.activeSlot, 1);
    this.activeSlot = clamp(this.activeSlot, 0, Math.max(0, slots.length - 1));
    if (!slots.length) this.selectionKind = "mainText";
    this.renderAll();
  }

  private deleteActiveExtraText(): void {
    const p = this.currentPage(); if (!p?.extraTexts?.length) return;
    this.pushUndo();
    p.extraTexts.splice(this.activeExtraTextIdx, 1);
    this.editingInlineExtraIdx = null;
    if (!p.extraTexts.length) this.selectionKind = this.effectiveSlots(p).length ? "slot" : "mainText";
    else this.activeExtraTextIdx = clamp(this.activeExtraTextIdx, 0, p.extraTexts.length - 1);
    this.renderAll();
  }

  private reorderActiveSlot(dir: 1 | -1): void {
    const p = this.currentPage(); if (!p) return;
    const slots = this.ensureMutableSlots(p);
    const a = this.activeSlot; const b = a + dir;
    if (b < 0 || b >= slots.length) return;
    this.pushUndo();
    [slots[a], slots[b]] = [slots[b]!, slots[a]!];
    [p.slotFiles[a], p.slotFiles[b]] = [p.slotFiles[b]!, p.slotFiles[a]!];
    [p.slotMeta[a], p.slotMeta[b]] = [p.slotMeta[b] ?? {}, p.slotMeta[a] ?? {}];
    this.activeSlot = b;
    this.renderAll();
  }

  private applySlotPreset(kind: "margins" | "full"): void {
    const p = this.currentPage(); if (!p) return;
    const sl = this.ensureMutableSlots(p)[this.activeSlot]; if (!sl) return;
    this.pushUndo();
    if (kind === "full") { sl.x = 0; sl.y = 0; sl.w = 1; sl.h = 1; }
    else {
      const sz = this.pageSizeMm();
      const mx = clamp(this.marginMm / sz.w, 0.02, 0.25);
      const my = clamp(this.marginMm / sz.h, 0.02, 0.25);
      sl.x = mx; sl.y = my; sl.w = 1 - mx * 2; sl.h = 1 - my * 2;
    }
    this.renderAll();
  }

  private async resetPageToTemplate(): Promise<void> {
    const p = this.currentPage(); if (!p) return;
    const ok = await darkConfirm(
      t("lay.resetConfirmTitle"),
      t("lay.resetConfirmBody"),
      { confirmLabel: t("lay.resetTpl"), cancelLabel: t("lay.close"), danger: true },
    );
    if (!ok) return;
    this.pushUndo();
    delete p.customSlots; delete p.textBox; delete p.textAlign; delete p.textFontScale;
    const spec = templateSpec(p.template);
    while (p.slotFiles.length < spec.slots.length) p.slotFiles.push(null);
    p.slotFiles.length = spec.slots.length;
    while (p.slotMeta.length < spec.slots.length) p.slotMeta.push({});
    p.slotMeta.length = spec.slots.length;
    this.activeSlot = 0;
    this.renderAll();
  }

  private nudgeSelected(dxMm: number, dyMm: number): void {
    const p = this.currentPage(); if (!p) return;
    const sz = this.pageSizeMm();
    const dx = dxMm / sz.w; const dy = dyMm / sz.h;
    this.pushUndo();
    if (this.selectionKind === "slot") {
      const sl = this.ensureMutableSlots(p)[this.activeSlot]; if (!sl) return;
      sl.x = clamp(sl.x + dx, 0, 1 - sl.w); sl.y = clamp(sl.y + dy, 0, 1 - sl.h);
    } else if (this.selectionKind === "mainText") {
      const tb = this.ensureMutableMainText(p);
      tb.x = clamp(tb.x + dx, 0, 1 - tb.w); tb.y = clamp(tb.y + dy, 0, 0.96);
    } else if (this.selectionKind === "extraText") {
      const tb = this.currentExtraText(); if (!tb) return;
      tb.x = clamp(tb.x + dx, 0, 1 - tb.w); tb.y = clamp(tb.y + dy, 0, 0.96);
    }
    this.renderAll();
  }

  private snapValue(val: number, targets: number[], thresh = 0.012): { v: number; snapped: number | null } {
    if (!this.snapEnabled) return { v: val, snapped: null };
    let best: number | null = null; let bestD = thresh;
    for (const tg of targets) {
      const d = Math.abs(val - tg);
      if (d < bestD) { bestD = d; best = tg; }
    }
    return best != null ? { v: best, snapped: best } : { v: val, snapped: null };
  }

  private collectSnapTargets(page: PageState, skipSlotIdx: number | null): { xs: number[]; ys: number[] } {
    const sz = this.pageSizeMm();
    const mx = this.marginMm / sz.w; const my = this.marginMm / sz.h;
    const xs = [0, 0.5, 1, mx, 1 - mx];
    const ys = [0, 0.5, 1, my, 1 - my];
    if (this.gridDivisions > 0) {
      for (let i = 1; i < this.gridDivisions; i++) { xs.push(i / this.gridDivisions); ys.push(i / this.gridDivisions); }
    }
    this.effectiveSlots(page).forEach((s, i) => {
      if (i === skipSlotIdx) return;
      xs.push(s.x, s.x + s.w * 0.5, s.x + s.w);
      ys.push(s.y, s.y + s.h * 0.5, s.y + s.h);
    });
    return { xs, ys };
  }

  private showGuides(wrap: HTMLElement, vx: number | null, hy: number | null): void {
    wrap.querySelectorAll(".kr-lay-snap-guide").forEach((n) => n.remove());
    if (vx != null) { const g = document.createElement("div"); g.className = "kr-lay-snap-guide is-v"; g.style.left = `${vx * 100}%`; wrap.append(g); }
    if (hy != null) { const g = document.createElement("div"); g.className = "kr-lay-snap-guide is-h"; g.style.top = `${hy * 100}%`; wrap.append(g); }
  }

  /** Renders pixel-accurate top & left millimeter rulers aligned to the trim page (0,0). */
  private renderRulers(): void {
    if (!this.showRulers || !this.lastTrimEl || this.viewMode === "flip") {
      this.rulerTop.querySelectorAll("svg").forEach((n) => n.remove());
      this.rulerLeft.querySelectorAll("svg").forEach((n) => n.remove());
      return;
    }
    const trimRect = this.lastTrimEl.getBoundingClientRect();
    const topRect = this.rulerTop.getBoundingClientRect();
    const leftRect = this.rulerLeft.getBoundingClientRect();
    if (topRect.width < 10 || leftRect.height < 10) return;

    const scale = this.lastScalePxPerMm;
    const isSheet = this.viewMode === "sheet" && this.imposition !== "single";
    const sz = isSheet ? this.sheetSizeMm() : this.pageSizeMm();
    const ox = trimRect.left - topRect.left;
    const oy = trimRect.top - leftRect.top;

    // Highlight active selection band on rulers (in page edit mode)
    let selX: [number, number] | null = null;
    let selY: [number, number] | null = null;
    const pg = this.currentPage();
    if (!isSheet && pg) {
      if (this.selectionKind === "slot") {
        const sl = this.effectiveSlots(pg)[this.activeSlot];
        if (sl) { selX = [sl.x * sz.w, (sl.x + sl.w) * sz.w]; selY = [sl.y * sz.h, (sl.y + sl.h) * sz.h]; }
      } else if (this.selectionKind === "mainText") {
        const tb = this.effectiveMainText(pg);
        if (tb) { selX = [tb.x * sz.w, (tb.x + tb.w) * sz.w]; selY = [tb.y * sz.h, tb.y * sz.h + 24]; }
      } else if (this.selectionKind === "extraText") {
        const tb = this.currentExtraText();
        if (tb) { selX = [tb.x * sz.w, (tb.x + tb.w) * sz.w]; selY = [tb.y * sz.h, tb.y * sz.h + 16]; }
      }
    }

    const majorStep = scale >= 3.2 ? 10 : scale >= 1.7 ? 20 : 50;
    const minorStep = majorStep / 2;

    // Top horizontal ruler
    const sTop = document.createElementNS(SVG_NS, "svg");
    if (selX) {
      const band = document.createElementNS(SVG_NS, "rect");
      band.setAttribute("x", String(ox + selX[0] * scale));
      band.setAttribute("y", "0");
      band.setAttribute("width", String(Math.max(1, (selX[1] - selX[0]) * scale)));
      band.setAttribute("height", "22");
      band.setAttribute("fill", "rgba(201,162,107,0.28)");
      sTop.append(band);
    }
    const minMmX = Math.floor(-ox / scale / minorStep) * minorStep;
    const maxMmX = Math.ceil((topRect.width - ox) / scale / minorStep) * minorStep;
    for (let mm = minMmX; mm <= maxMmX; mm += minorStep) {
      const x = ox + mm * scale;
      if (x < 0 || x > topRect.width) continue;
      const isMajor = Math.abs(mm % majorStep) < 0.01;
      const ln = document.createElementNS(SVG_NS, "line");
      ln.setAttribute("x1", String(x)); ln.setAttribute("x2", String(x));
      ln.setAttribute("y1", isMajor ? "8" : "15"); ln.setAttribute("y2", "22");
      ln.setAttribute("stroke", mm >= 0 && mm <= sz.w ? "#c8cdd8" : "#5e6472");
      ln.setAttribute("stroke-width", "1");
      sTop.append(ln);
      if (isMajor) {
        const tx = document.createElementNS(SVG_NS, "text");
        tx.setAttribute("x", String(x + 2.5)); tx.setAttribute("y", "10");
        tx.setAttribute("fill", mm >= 0 && mm <= sz.w ? "#b8becb" : "#676e7d");
        tx.setAttribute("font-size", "8.5");
        tx.setAttribute("font-family", "ui-monospace, monospace");
        tx.textContent = String(Math.round(mm));
        sTop.append(tx);
      }
    }
    this.rulerTop.querySelectorAll("svg").forEach((n) => n.remove());
    this.rulerTop.prepend(sTop);

    // Left vertical ruler
    const sLeft = document.createElementNS(SVG_NS, "svg");
    if (selY) {
      const band = document.createElementNS(SVG_NS, "rect");
      band.setAttribute("x", "0");
      band.setAttribute("y", String(oy + selY[0] * scale));
      band.setAttribute("width", "22");
      band.setAttribute("height", String(Math.max(1, (selY[1] - selY[0]) * scale)));
      band.setAttribute("fill", "rgba(201,162,107,0.28)");
      sLeft.append(band);
    }
    const minMmY = Math.floor(-oy / scale / minorStep) * minorStep;
    const maxMmY = Math.ceil((leftRect.height - oy) / scale / minorStep) * minorStep;
    for (let mm = minMmY; mm <= maxMmY; mm += minorStep) {
      const y = oy + mm * scale;
      if (y < 0 || y > leftRect.height) continue;
      const isMajor = Math.abs(mm % majorStep) < 0.01;
      const ln = document.createElementNS(SVG_NS, "line");
      ln.setAttribute("x1", isMajor ? "8" : "15"); ln.setAttribute("x2", "22");
      ln.setAttribute("y1", String(y)); ln.setAttribute("y2", String(y));
      ln.setAttribute("stroke", mm >= 0 && mm <= sz.h ? "#c8cdd8" : "#5e6472");
      ln.setAttribute("stroke-width", "1");
      sLeft.append(ln);
      if (isMajor) {
        const tx = document.createElementNS(SVG_NS, "text");
        tx.setAttribute("x", "9"); tx.setAttribute("y", String(y - 2));
        tx.setAttribute("fill", mm >= 0 && mm <= sz.h ? "#b8becb" : "#676e7d");
        tx.setAttribute("font-size", "8.5");
        tx.setAttribute("font-family", "ui-monospace, monospace");
        tx.setAttribute("transform", `rotate(-90 9 ${y - 2})`);
        tx.textContent = String(Math.round(mm));
        sLeft.append(tx);
      }
    }
    this.rulerLeft.querySelectorAll("svg").forEach((n) => n.remove());
    this.rulerLeft.prepend(sLeft);
  }

  private updateRulerCursor(ev: PointerEvent): void {
    if (!this.showRulers || !this.lastTrimEl || this.viewMode === "flip") return;
    const trimRect = this.lastTrimEl.getBoundingClientRect();
    const topRect = this.rulerTop.getBoundingClientRect();
    const leftRect = this.rulerLeft.getBoundingClientRect();
    const cx = ev.clientX - topRect.left;
    const cy = ev.clientY - leftRect.top;
    this.rulerCursorX.style.display = "block";
    this.rulerCursorX.style.left = `${cx}px`;
    this.rulerCursorY.style.display = "block";
    this.rulerCursorY.style.top = `${cy}px`;
    const xMm = Math.round((ev.clientX - trimRect.left) / this.lastScalePxPerMm);
    const yMm = Math.round((ev.clientY - trimRect.top) / this.lastScalePxPerMm);
    this.coordsEl.textContent = `X: ${xMm} mm  Y: ${yMm} mm`;
  }

  private snapshotProject(): LayoutProjectFile {
    return {
      version: 1, activePresetId: this.activePresetId, paperId: this.paper.id,
      customWMm: this.customWMm, customHMm: this.customHMm, landscape: this.landscape,
      imposition: this.imposition, colorMode: this.colorMode, paperHex: this.paperHex,
      textColorHex: this.textColorHex, accentHex: this.accentHex, fontFamily: this.fontFamily,
      styleKind: this.styleKind, grayscale: this.grayscale, bleedMm: this.bleedMm,
      marginMm: this.marginMm, gutterMm: this.gutterMm, targetDpi: this.targetDpi,
      jpegQuality: this.jpegQuality, cropMarks: this.cropMarks, colorBar: this.colorBar,
      foldGuides: this.foldGuides, showSafe: this.showSafe, fit: this.fit,
      pageNumbers: this.pageNumbers, pageNumberPos: this.pageNumberPos,
      skipCoverNumbers: this.skipCoverNumbers, runningHeader: this.runningHeader,
      runningFooter: this.runningFooter, bgPattern: this.bgPattern,
      bgPatternOpacity: this.bgPatternOpacity, bgPatternScale: this.bgPatternScale,
      bgPatternHex: this.bgPatternHex,
      qrEnabled: this.qrEnabled, qrUrl: this.qrUrl, qrPosition: this.qrPosition,
      qrSizeMm: this.qrSizeMm, qrWhiteBg: this.qrWhiteBg, qrOnTop: this.qrOnTop,
      outputSharpening: this.outputSharpening,
      bookPlan: this.bookPlan ?? undefined,
      pages: this.pages.map((p) => ({
        template: p.template, title: p.title, subtitle: p.subtitle, body: p.body,
        slotFiles: [...p.slotFiles], slotMeta: p.slotMeta.map((m) => ({ ...m })),
        customSlots: p.customSlots?.map((s) => ({ ...s })),
        textBox: p.textBox ? { ...p.textBox } : undefined,
        textAlign: p.textAlign, textFontScale: p.textFontScale,
        extraTexts: p.extraTexts?.map((et) => ({ ...et })), paperHex: p.paperHex,
      })),
    };
  }

  private restoreProject(data: Partial<LayoutProjectFile>): void {
    if (data.activePresetId !== undefined) this.activePresetId = data.activePresetId;
    if (typeof data.customWMm === "number") this.customWMm = clamp(data.customWMm, 50, 600);
    if (typeof data.customHMm === "number") this.customHMm = clamp(data.customHMm, 50, 600);
    if (data.paperId) this.paper = PAPERS.find((p) => p.id === data.paperId) ?? PAPERS[0]!;
    if (typeof data.landscape === "boolean") this.landscape = data.landscape;
    if (data.imposition) this.imposition = data.imposition;
    if (data.colorMode === "rgb" || data.colorMode === "cmyk") this.colorMode = data.colorMode;
    if (data.paperHex) this.paperHex = data.paperHex;
    if (data.textColorHex) this.textColorHex = data.textColorHex;
    if (typeof data.accentHex === "string") this.accentHex = data.accentHex;
    if (data.fontFamily) this.fontFamily = data.fontFamily;
    if (data.styleKind) this.styleKind = data.styleKind;
    if (typeof data.grayscale === "boolean") this.grayscale = data.grayscale;
    if (typeof data.bleedMm === "number") this.bleedMm = clamp(data.bleedMm, 0, 12);
    if (typeof data.marginMm === "number") this.marginMm = clamp(data.marginMm, 0, 40);
    if (typeof data.gutterMm === "number") this.gutterMm = clamp(data.gutterMm, 0, 30);
    if (typeof data.targetDpi === "number") this.targetDpi = [150, 200, 300].includes(data.targetDpi) ? data.targetDpi : 200;
    if (typeof data.jpegQuality === "number") this.jpegQuality = clamp(data.jpegQuality, 70, 98);
    if (typeof data.cropMarks === "boolean") this.cropMarks = data.cropMarks;
    if (typeof data.colorBar === "boolean") this.colorBar = data.colorBar;
    if (typeof data.foldGuides === "boolean") this.foldGuides = data.foldGuides;
    if (typeof data.showSafe === "boolean") this.showSafe = data.showSafe;
    if (data.fit === "cover" || data.fit === "contain") this.fit = data.fit;
    if (typeof data.pageNumbers === "boolean") this.pageNumbers = data.pageNumbers;
    if (data.pageNumberPos) this.pageNumberPos = data.pageNumberPos;
    if (typeof data.skipCoverNumbers === "boolean") this.skipCoverNumbers = data.skipCoverNumbers;
    if (typeof data.runningHeader === "string") this.runningHeader = data.runningHeader;
    if (typeof data.runningFooter === "string") this.runningFooter = data.runningFooter;
    if (data.bgPattern) this.bgPattern = data.bgPattern;
    if (typeof data.bgPatternOpacity === "number") this.bgPatternOpacity = clamp(data.bgPatternOpacity, 5, 100);
    if (typeof data.bgPatternScale === "number") this.bgPatternScale = clamp(data.bgPatternScale, 0.5, 2.5);
    if (typeof data.bgPatternHex === "string") this.bgPatternHex = data.bgPatternHex;
    if (typeof data.qrEnabled === "boolean") this.qrEnabled = data.qrEnabled;
    if (typeof data.qrUrl === "string") this.qrUrl = data.qrUrl.slice(0, 150);
    if (data.qrPosition === "br" || data.qrPosition === "bl" || data.qrPosition === "tr" || data.qrPosition === "tl") this.qrPosition = data.qrPosition;
    if (typeof data.qrSizeMm === "number") this.qrSizeMm = clamp(data.qrSizeMm, 8, 40);
    if (typeof data.qrWhiteBg === "boolean") this.qrWhiteBg = data.qrWhiteBg;
    if (typeof data.qrOnTop === "boolean") this.qrOnTop = data.qrOnTop;
    if (data.outputSharpening === "off" || data.outputSharpening === "low" || data.outputSharpening === "standard" || data.outputSharpening === "high") {
      this.outputSharpening = data.outputSharpening;
    }
    this.bookPlan = data.bookPlan ? sanitizePlan(data.bookPlan) : null;
    this.qrCb.checked = this.qrEnabled;
    this.qrUrlIn.value = this.qrUrl;
    this.qrPosSel.value = this.qrPosition;
    this.qrSizeIn.value = String(this.qrSizeMm);
    this.qrSizeVal.textContent = `${this.qrSizeMm} mm`;
    this.qrBgCb.checked = this.qrWhiteBg;
    this.qrTopCb.checked = this.qrOnTop;
    if (Array.isArray(data.pages) && data.pages.length > 0) {
      this.pages = data.pages.map((p) => {
        const count = p.customSlots?.length ?? templateSpec(p.template).slots.length;
        return {
          template: p.template, title: p.title ?? "", subtitle: p.subtitle ?? "", body: p.body ?? "",
          slotFiles: Array.from({ length: count }, (_, i) => p.slotFiles?.[i] ?? null),
          slotMeta: Array.from({ length: count }, (_, i) => ({ ...(p.slotMeta?.[i] ?? {}) })),
          customSlots: p.customSlots?.map((s) => ({ ...s })),
          textBox: p.textBox ? { ...p.textBox } : undefined,
          textAlign: p.textAlign, textFontScale: p.textFontScale,
          extraTexts: p.extraTexts?.map((et) => ({ ...et })), paperHex: p.paperHex,
        };
      });
      this.activePage = clamp(this.activePage, 0, this.pages.length - 1);
      this.activeSlot = 0;
    }
  }

  private pushUndo(): void {
    const snap = JSON.stringify(this.snapshotProject());
    if (this.undoStack[this.undoStack.length - 1] === snap) return;
    this.undoStack.push(snap);
    if (this.undoStack.length > 40) this.undoStack.shift();
    this.redoStack.length = 0;
    this.syncUndoBtns();
  }
  private undo(): void {
    const prev = this.undoStack.pop(); if (!prev) return;
    this.redoStack.push(JSON.stringify(this.snapshotProject()));
    this.restoreProject(JSON.parse(prev) as LayoutProjectFile);
    this.syncUndoBtns(); this.renderAll();
  }
  private redo(): void {
    const next = this.redoStack.pop(); if (!next) return;
    this.undoStack.push(JSON.stringify(this.snapshotProject()));
    this.restoreProject(JSON.parse(next) as LayoutProjectFile);
    this.syncUndoBtns(); this.renderAll();
  }
  private syncUndoBtns(): void {
    this.undoBtn.disabled = this.undoStack.length === 0;
    this.redoBtn.disabled = this.redoStack.length === 0;
  }

  private async openCatalogProjectsDialog(): Promise<void> {
    const dlg = document.createElement("dialog");
    dlg.className = "kr-lay-cat-dlg";
    dlg.setAttribute("aria-label", t("lay.cat.title"));

    const head = document.createElement("div");
    head.className = "kr-lay-cat-head";
    const h3 = document.createElement("h3");
    h3.textContent = t("lay.cat.title");
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "kr-lay-btn";
    closeBtn.textContent = t("lay.close");
    closeBtn.addEventListener("click", () => dlg.close());
    head.append(h3, closeBtn);

    const saveRow = document.createElement("div");
    saveRow.className = "kr-lay-cat-save";
    const nameInput = document.createElement("input");
    nameInput.type = "text";
    nameInput.maxLength = 100;
    nameInput.placeholder = t("lay.cat.namePh");
    nameInput.value = this.activeCatalogProjectName || this.pages[0]?.title || "";
    const saveNewBtn = document.createElement("button");
    saveNewBtn.type = "button";
    saveNewBtn.className = "kr-lay-btn is-primary";
    saveNewBtn.textContent = t("lay.cat.saveNew");
    const updateBtn = document.createElement("button");
    updateBtn.type = "button";
    updateBtn.className = "kr-lay-btn";
    updateBtn.textContent = t("lay.cat.update");
    updateBtn.hidden = this.activeCatalogProjectId === null;
    saveRow.append(nameInput, updateBtn, saveNewBtn);

    const listEl = document.createElement("div");
    listEl.className = "kr-lay-cat-list";
    const msgEl = document.createElement("div");
    msgEl.className = "kr-lay-cat-msg";

    const renderList = async (): Promise<void> => {
      try {
        const items: LayoutProjectSummary[] = await listLayoutProjects();
        if (!items.length) {
          const empty = document.createElement("p");
          empty.className = "kr-lay-cat-empty";
          empty.textContent = t("lay.cat.empty");
          listEl.replaceChildren(empty);
          return;
        }
        listEl.replaceChildren(
          ...items.map((item) => {
            const row = document.createElement("div");
            row.className = `kr-lay-cat-row${item.id === this.activeCatalogProjectId ? " is-active" : ""}`;
            const meta = document.createElement("div");
            meta.className = "kr-lay-cat-meta";
            const nm = document.createElement("strong");
            nm.textContent = item.name;
            const sub = document.createElement("span");
            const dt = new Date(item.updatedAt * 1000).toLocaleDateString();
            sub.textContent = `${item.pageCount} s · ${item.presetId || "—"} · ${dt}`;
            meta.append(nm, sub);
            const openB = document.createElement("button");
            openB.type = "button";
            openB.className = "kr-lay-btn";
            openB.textContent = t("lay.cat.open");
            openB.addEventListener("click", async () => {
              try {
                const rec = await loadLayoutProjectDb(item.id);
                const parsed = JSON.parse(rec.jsonData) as LayoutProjectFile;
                if (parsed.version !== 1 || !Array.isArray(parsed.pages)) throw new Error("Ukjent prosjektformat");
                this.pushUndo();
                this.restoreProject(parsed);
                this.activeCatalogProjectId = rec.id;
                this.activeCatalogProjectName = rec.name;
                this.statusEl.textContent = t("lay.projLoaded", { name: rec.name });
                this.renderAll();
                dlg.close();
              } catch (err) {
                msgEl.textContent = String(err);
              }
            });
            const delB = document.createElement("button");
            delB.type = "button";
            delB.className = "kr-lay-btn is-danger";
            delB.textContent = t("lay.cat.delete");
            delB.addEventListener("click", async () => {
              const ok = await darkConfirm(t("lay.cat.title"), t("lay.cat.confirmDel", { name: item.name }), { danger: true });
              if (!ok) return;
              try {
                await deleteLayoutProjectDb(item.id);
                if (this.activeCatalogProjectId === item.id) {
                  this.activeCatalogProjectId = null;
                  this.activeCatalogProjectName = "";
                  updateBtn.hidden = true;
                }
                await renderList();
              } catch (err) {
                msgEl.textContent = String(err);
              }
            });
            row.append(meta, openB, delB);
            return row;
          }),
        );
      } catch (err) {
        msgEl.textContent = String(err);
      }
    };

    const doSave = async (existingId: number | null): Promise<void> => {
      const name = nameInput.value.trim();
      if (!name) {
        msgEl.textContent = t("lay.cat.needName");
        return;
      }
      try {
        const saved = await saveLayoutProjectDb({
          id: existingId,
          name,
          presetId: this.activePresetId,
          jsonData: JSON.stringify(this.snapshotProject()),
        });
        this.activeCatalogProjectId = saved.id;
        this.activeCatalogProjectName = saved.name;
        updateBtn.hidden = false;
        msgEl.textContent = t("lay.cat.saved", { name: saved.name });
        this.statusEl.textContent = t("lay.cat.saved", { name: saved.name });
        await renderList();
      } catch (err) {
        msgEl.textContent = String(err);
      }
    };

    saveNewBtn.addEventListener("click", () => { void doSave(null); });
    updateBtn.addEventListener("click", () => { void doSave(this.activeCatalogProjectId); });
    dlg.addEventListener("close", () => dlg.remove(), { once: true });
    dlg.append(head, saveRow, msgEl, listEl);
    this.dialog.append(dlg);
    dlg.showModal();
    await renderList();
  }

  private async saveProject(): Promise<void> {
    const out = await saveDialog({
      title: t("lay.saveProj"),
      defaultPath: `skimre-${this.activePresetId || "layout"}.skimre-layout.json`,
      filters: [{ name: "Skimre Layout (.json)", extensions: ["json"] }],
    });
    if (!out) return;
    try {
      const saved = await saveLayoutProject(out, JSON.stringify(this.snapshotProject(), null, 2));
      this.statusEl.textContent = t("lay.projSaved", { path: saved });
      this.host.status(t("lay.projSaved", { path: saved }));
    } catch (err) {
      this.statusEl.textContent = t("lay.projErr", { err: String(err) });
      this.host.status(t("lay.projErr", { err: String(err) }), true);
    }
  }
  private async loadProject(): Promise<void> {
    const sel = await openDialog({
      title: t("lay.loadProj"), multiple: false,
      filters: [{ name: "Skimre Layout (.json)", extensions: ["json"] }],
    });
    if (!sel || typeof sel !== "string") return;
    try {
      const raw = await loadLayoutProject(sel);
      const parsed = JSON.parse(raw) as LayoutProjectFile;
      if (parsed.version !== 1 || !Array.isArray(parsed.pages)) throw new Error("Ukjent prosjektformat");
      this.pushUndo(); this.restoreProject(parsed);
      this.statusEl.textContent = t("lay.projLoaded", { name: sel.split(/[\\/]/).pop() ?? sel });
      this.renderAll();
    } catch (err) {
      this.statusEl.textContent = t("lay.projErr", { err: String(err) });
      this.host.status(t("lay.projErr", { err: String(err) }), true);
    }
  }

  private ensureActiveSlotMeta(): SlotMeta | null {
    const p = this.currentPage(); if (!p) return null;
    const slots = this.effectiveSlots(p); if (!slots.length) return null;
    const idx = Math.min(this.activeSlot, slots.length - 1);
    while (p.slotMeta.length < slots.length) p.slotMeta.push({});
    return p.slotMeta[idx]!;
  }
  private swapActiveSlotNext(): void {
    const p = this.currentPage(); if (!p || p.slotFiles.length < 2) return;
    this.pushUndo();
    const a = Math.min(this.activeSlot, p.slotFiles.length - 1);
    const b = (a + 1) % p.slotFiles.length;
    [p.slotFiles[a], p.slotFiles[b]] = [p.slotFiles[b]!, p.slotFiles[a]!];
    [p.slotMeta[a], p.slotMeta[b]] = [p.slotMeta[b] ?? {}, p.slotMeta[a] ?? {}];
    this.activeSlot = b; this.renderAll();
  }
  /** Lysbord: plasser bilder i en bok (omslag, rygg, oppslag) før layout. */
  private openLightTable(): void {
    if (!this.pool.length) { this.host.status(t("lay.empty"), true); return; }
    const en = getLocale() === "en";
    const tplIds: Array<[TemplateId, string]> = [
      ["full", t("lay.tpl.full")], ["art", t("lay.tpl.art")], ["polaroid", en ? "Polaroid" : "Polaroid"],
      ["diptych", t("lay.tpl.diptych")], ["triptych", t("lay.tpl.triptych")], ["grid2x2", t("lay.tpl.grid2x2")],
      ["gallery_4", en ? "Gallery 1+3" : "Galleri 1+3"], ["filmstrip_3", en ? "Filmstrip" : "Filmstripe"],
      ["postcard_msg", en ? "Photo + text" : "Bilde + tekst"], ["blog", t("lay.tpl.blog")],
      ["cover", t("lay.tpl.cover")], ["back", t("lay.tpl.back")], ["text", t("lay.tpl.text")],
    ];
    const templates: PlannerTemplate[] = tplIds.map(([id, label]) => {
      const spec = templateSpec(id);
      return { id, label, slots: spec.slots.map((r) => ({ ...r })), text: spec.text ? { x: spec.text.x, y: spec.text.y, w: spec.text.w, h: 0.08 } : null };
    });
    const settings: BookSettings = {
      ...defaultBookSettings(this.paper.id),
      pageNumbers: this.pageNumbers,
      pageNumberPos: this.pageNumberPos,
      sharpening: this.outputSharpening,
    };
    openBookPlanner({
      pool: () => this.pool,
      papers: () => PAPERS.filter((p) => p.id !== "custom").map((p) => ({ id: p.id, label: p.label, wMm: p.wMm, hMm: p.hMm })),
      landscape: () => this.landscape,
      templates: () => templates,
      initialPlan: () => this.bookPlan ?? this.planFromPages(),
      initialSettings: () => settings,
      save: (plan) => { this.bookPlan = plan; },
      apply: (plan, st) => this.applyBookPlan(plan, st),
      status: (text, isError) => { this.statusEl.textContent = text; this.host.status(text, isError); },
      parent: this.dialog,
    });
  }

  /** Lager en bokplan fra sidene som finnes i layouten nå. */
  private planFromPages(): BookPlan {
    const ids = (p: PageState | undefined): number[] => (p ? p.slotFiles.filter((x): x is number => x != null).slice(0, 4) : []);
    const pages = this.pages;
    const inner = pages.slice(1, Math.max(1, pages.length - 1));
    const spreads = [];
    for (let i = 0; i < inner.length; i += 2) spreads.push({ left: ids(inner[i]), right: ids(inner[i + 1]), span: null });
    if (!spreads.length) spreads.push({ left: [], right: [], span: null });
    return sanitizePlan({ version: 1, front: ids(pages[0]), back: pages.length > 1 ? ids(pages[pages.length - 1]) : [], wrap: null, spreads })
      ?? { version: 1, front: [], back: [], wrap: null, spreads };
  }

  /** Bygger layoutsidene fra bokplanen (kan angres). */
  private applyBookPlan(plan: BookPlan, st: BookSettings): void {
    this.pushUndo();
    const paper = PAPERS.find((p) => p.id === st.paperId);
    if (paper) this.paper = paper;
    this.pageNumbers = st.pageNumbers;
    this.pageNumberPos = st.pageNumberPos;
    this.outputSharpening = st.sharpening;
    this.skipCoverNumbers = true;
    if (st.fullBleed) this.bleedMm = Math.max(this.bleedMm, 3);
    const oldFront = this.pages[0];
    const oldBack = this.pages.length > 1 ? this.pages[this.pages.length - 1] : undefined;
    const autoTpl = (pg: PlannedPage): TemplateId => {
      const n = pg.photos.length;
      if (pg.kind === "front") return n <= 1 ? "cover" : n === 2 ? "diptych" : n === 3 ? "triptych" : "grid2x2";
      if (pg.kind === "back") return n <= 1 ? "back" : n === 2 ? "diptych" : n === 3 ? "triptych" : "grid2x2";
      if (n === 0) return "text";
      if (n === 1) return st.fullBleed ? "full" : "art";
      return n === 2 ? "diptych" : n === 3 ? "triptych" : "grid2x2";
    };
    const build = (pg: PlannedPage): PageState => {
      const across = pg.spanPhoto ?? pg.wrapPhoto;
      if (across !== undefined) {
        const rightHalf = pg.spanPhoto !== undefined ? pg.spanSide === "right" : pg.kind === "front";
        return {
          template: "full", title: "", subtitle: "", body: "",
          slotFiles: [across],
          slotMeta: [{ fit: "cover", zoom: 1, focalX: rightHalf ? 1 : 0, focalY: 0.5 }],
        };
      }
      const tpl = (pg.tpl && pg.tpl !== "auto" ? pg.tpl : autoTpl(pg)) as TemplateId;
      const spec = templateSpec(tpl);
      const src = pg.kind === "front" ? oldFront : pg.kind === "back" ? oldBack : undefined;
      return {
        template: tpl,
        title: src?.title ?? (pg.kind === "front" ? t("lay.defaultCoverTitle") : pg.kind === "back" ? t("lay.defaultBackTitle") : ""),
        subtitle: src?.subtitle ?? (pg.kind === "front" ? t("lay.defaultCoverSub") : ""),
        body: src?.body ?? (pg.kind === "back" ? t("lay.defaultBackBody") : ""),
        slotFiles: spec.slots.map((_, i) => pg.photos[i] ?? null),
        slotMeta: spec.slots.map(() => ({})),
      };
    };
    this.pages = planToPageList(plan).map(build);
    this.bookPlan = plan;
    this.activePage = 0; this.activeSlot = 0;
    this.renderAll();
    const en = getLocale() === "en";
    const msg = en
      ? `Book built: ${this.pages.length} pages from the light table (undo with Ctrl+Z).`
      : `Boken er bygget: ${this.pages.length} sider fra lysbordet (angre med Ctrl+Z).`;
    this.statusEl.textContent = msg;
    this.host.status(msg);
  }

  private pageLabel(idx: number): string {
    if (idx === 0) return t("lay.cover");
    if (this.pages.length >= 2 && idx === this.pages.length - 1) return t("lay.backCover");
    return t("lay.pageShort", { i: idx + 1 });
  }
  private makePage(template: TemplateId, cursor: number, title = "", subtitle = "", body = ""): PageState {
    const spec = templateSpec(template);
    const slotFiles = spec.slots.map((_, i) => this.pool[(cursor + i) % this.pool.length]?.id ?? null);
    return { template, title, subtitle, body, slotFiles, slotMeta: spec.slots.map(() => ({})) };
  }
  private buildZinePreset(count: number): void {
    const n = Math.max(2, count); this.pages = []; let cursor = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0) { this.pages.push(this.makePage("cover", cursor, t("lay.defaultCoverTitle"), t("lay.defaultCoverSub"))); cursor += 1; }
      else if (i === n - 1) { this.pages.push(this.makePage("back", cursor, t("lay.defaultBackTitle"), "", t("lay.defaultBackBody"))); cursor += 1; }
      else {
        const tpl: TemplateId = i % 3 === 1 ? "art" : i % 3 === 2 ? "diptych" : "blog";
        this.pages.push(this.makePage(tpl, cursor)); cursor += templateSpec(tpl).slots.length;
      }
    }
    this.activePage = 0; this.activeSlot = 0;
  }
  private addInnerPage(): void {
    this.pushUndo();
    const insertAt = Math.max(1, this.pages.length - 1);
    this.pages.splice(insertAt, 0, this.makePage("art", this.pages.length));
    this.activePage = insertAt; this.activeSlot = 0; this.renderAll();
  }
  private addColophonPage(): void {
    this.pushUndo();
    const sz = this.pageSizeMm();
    const body = t("lay.colophonBody", {
      w: Math.round(sz.w), h: Math.round(sz.h),
      paper: this.paper.id === "custom" ? t("lay.customSize") : this.paper.label,
      cs: this.colorMode.toUpperCase(), dpi: this.targetDpi,
      font: this.fontFamily, bleed: this.bleedMm, date: new Date().toISOString().slice(0, 10),
    });
    const pg: PageState = {
      template: "text", title: t("lay.defaultBackTitle"), subtitle: this.runningHeader || "Skimre Print",
      body, slotFiles: [], slotMeta: [],
    };
    const insertAt = Math.max(1, this.pages.length - 1);
    this.pages.splice(insertAt, 0, pg);
    this.activePage = insertAt; this.activeSlot = 0; this.selectionKind = "mainText"; this.renderAll();
  }
  private duplicateActivePage(): void {
    const p = this.currentPage(); if (!p) return;
    this.pushUndo();
    this.pages.splice(this.activePage + 1, 0, {
      template: p.template, title: p.title, subtitle: p.subtitle, body: p.body,
      slotFiles: [...p.slotFiles], slotMeta: p.slotMeta.map((m) => ({ ...m })),
      customSlots: p.customSlots?.map((s) => ({ ...s })),
      textBox: p.textBox ? { ...p.textBox } : undefined,
      textAlign: p.textAlign, textFontScale: p.textFontScale,
      extraTexts: p.extraTexts?.map((et) => ({ ...et })), paperHex: p.paperHex,
    });
    this.activePage += 1; this.renderAll();
  }
  private movePage(idx: number, delta: number): void {
    const next = idx + delta; if (next < 0 || next >= this.pages.length) return;
    this.pushUndo();
    const [item] = this.pages.splice(idx, 1); this.pages.splice(next, 0, item!);
    this.activePage = next; this.renderAll();
  }
  private removePage(idx: number): void {
    if (this.pages.length <= 1) return;
    this.pushUndo(); this.pages.splice(idx, 1);
    this.activePage = clamp(this.activePage, 0, this.pages.length - 1); this.renderAll();
  }
  private autoFillPages(): void {
    let cursor = 0;
    for (const p of this.pages) {
      const slots = this.effectiveSlots(p);
      p.slotFiles = slots.map((_, i) => this.pool[(cursor + i) % this.pool.length]?.id ?? null);
      while (p.slotMeta.length < slots.length) p.slotMeta.push({});
      cursor += slots.length;
    }
    this.renderAll();
  }
  private syncViewBtns(): void {
    this.viewPageBtn.setAttribute("aria-pressed", String(this.viewMode === "page"));
    this.viewSheetBtn.setAttribute("aria-pressed", String(this.viewMode === "sheet"));
    this.viewFlipBtn.setAttribute("aria-pressed", String(this.viewMode === "flip"));
  }
  private buildBookSpreads(): Array<[number | null, number | null]> {
    const n = this.pages.length; if (n <= 1) return [[null, 0]];
    const spreads: Array<[number | null, number | null]> = [[null, 0]];
    let i = 1;
    while (i < n) {
      if (i === n - 1) { spreads.push([i, null]); break; }
      spreads.push([i, i + 1]); i += 2;
    }
    return spreads;
  }
  private stepSpread(delta: number): void {
    const total = this.buildBookSpreads().length;
    const next = clamp(this.activeSpread + delta, 0, total - 1);
    if (next !== this.activeSpread) { this.activeSpread = next; this.renderPreview(); }
  }
  private applyPreset(preset: PublicationPreset, keepView = true): void {
    if (keepView) this.pushUndo();
    this.activePresetId = preset.id;
    this.paper = PAPERS.find((p) => p.id === preset.paperId) ?? PAPERS[0]!;
    this.landscape = preset.landscape; this.imposition = preset.imposition;
    this.colorMode = preset.colorMode; this.paperHex = preset.paperHex;
    this.textColorHex = preset.textColorHex; this.accentHex = preset.accentHex;
    this.fontFamily = preset.fontFamily; this.styleKind = preset.styleKind;
    this.grayscale = preset.grayscale; this.fit = preset.fit; this.bleedMm = preset.bleedMm;
    let cursor = 0;
    this.pages = preset.pages.map((pd) => {
      const pg = this.makePage(
        pd.template, cursor,
        pd.titleKey ? t(pd.titleKey) : "", pd.subtitleKey ? t(pd.subtitleKey) : "", pd.bodyKey ? t(pd.bodyKey) : "",
      );
      cursor += templateSpec(pd.template).slots.length; return pg;
    });
    this.activePage = 0; this.activeSlot = 0; this.activeSheet = 0;
    if (keepView) {
      this.viewMode = preset.imposition === "mini_zine_8" ? "sheet" : "page";
      this.refreshScopeNotice();
    this.syncViewBtns(); this.renderAll();
    }
  }
  private renderPresetsBar(): void {
    const cards = PUBLICATION_PRESETS.map((pr) => {
      const b = document.createElement("button"); b.type = "button";
      b.className = `kr-lay-preset-card${this.activePresetId === pr.id ? " is-active" : ""}`;
      b.title = t(pr.descKey);
      const sw = document.createElement("span"); sw.className = "kr-lay-preset-swatch";
      sw.style.background = pr.paperHex; sw.style.setProperty("--pr-accent", pr.accentHex || "#c9a26b");
      const meta = document.createElement("div");
      const nm = document.createElement("strong"); nm.textContent = t(pr.nameKey);
      const ds = document.createElement("span"); ds.textContent = `${pr.pages.length} s · ${pr.grayscale ? "B&W" : pr.fontFamily}`;
      meta.append(nm, ds); b.append(sw, meta);
      b.addEventListener("click", () => this.applyPreset(pr, true));
      return b;
    });
    this.presetsBar.replaceChildren(...cards);
  }
  private syncEditorInputs(): void {
    this.syncUndoBtns();
    this.impSel.value = this.imposition; this.paperSel.value = this.paper.id;
    this.customSizeRow.hidden = this.paper.id !== "custom";
    this.customWIn.value = String(this.customWMm); this.customHIn.value = String(this.customHMm);
    this.portBtn.setAttribute("aria-pressed", String(!this.landscape));
    this.landBtn.setAttribute("aria-pressed", String(this.landscape));
    this.cmykBtn.setAttribute("aria-pressed", String(this.colorMode === "cmyk"));
    this.rgbBtn.setAttribute("aria-pressed", String(this.colorMode === "rgb"));
    if (!Array.from(this.tintSel.options).some((o) => o.value.toLowerCase() === this.paperHex.toLowerCase())) {
      this.tintSel.append(new Option(this.paperHex, this.paperHex));
    }
    this.tintSel.value = Array.from(this.tintSel.options).find((o) => o.value.toLowerCase() === this.paperHex.toLowerCase())?.value ?? this.paperHex;
    this.fontSel.value = this.fontFamily; this.bleedSel.value = String(this.bleedMm);
    this.marginIn.value = String(this.marginMm); this.gutterIn.value = String(this.gutterMm);
    this.dpiSel.value = String(this.targetDpi);
    this.jpegQIn.value = String(this.jpegQuality); this.jpegQVal.textContent = String(this.jpegQuality);
    this.coverBtn.setAttribute("aria-pressed", String(this.fit === "cover"));
    this.containBtn.setAttribute("aria-pressed", String(this.fit === "contain"));
    this.bwCb.checked = this.grayscale;
    this.pageNumsCb.checked = this.pageNumbers; this.numPosSel.value = this.pageNumberPos;
    this.skipCoversCb.checked = this.skipCoverNumbers;
    this.headerIn.value = this.runningHeader; this.footerIn.value = this.runningFooter;
    this.bgPatternSel.value = this.bgPattern;
    this.bgOpacityIn.value = String(this.bgPatternOpacity); this.bgOpacityVal.textContent = `${this.bgPatternOpacity}%`;
    this.bgScaleIn.value = String(this.bgPatternScale); this.bgScaleVal.textContent = `${this.bgPatternScale.toFixed(1)}×`;
    this.bgPatternColIn.value = this.bgPatternHex;
    const p = this.currentPage(); if (!p) return;
    this.tplSel.value = p.template; this.pageBgIn.value = p.paperHex ?? this.paperHex;
    this.titleIn.value = p.title; this.subIn.value = p.subtitle; this.bodyIn.value = p.body;
    this.mainAlignSel.value = p.textAlign ?? "left";
    const sc = p.textFontScale ?? 1;
    this.mainScaleIn.value = String(sc); this.mainScaleVal.textContent = `${Math.round(sc * 100)}%`;

    const slots = this.effectiveSlots(p);
    const sz = this.pageSizeMm();
    if (!slots.length || this.selectionKind === "extraText") this.slotInspector.hidden = true;
    else {
      this.slotInspector.hidden = false;
      const idx = Math.min(this.activeSlot, slots.length - 1);
      const sl = slots[idx]!; const m = p.slotMeta[idx] ?? {};
      const zoom = m.zoom ?? 1; const fx = m.focalX ?? 0.5; const fy = m.focalY ?? 0.5;
      this.slotInspTitle.textContent = t("lay.slotInspector", { n: idx + 1 });
      this.slotXIn.value = String(Math.round(sl.x * sz.w)); this.slotYIn.value = String(Math.round(sl.y * sz.h));
      this.slotWIn.value = String(Math.round(sl.w * sz.w)); this.slotHIn.value = String(Math.round(sl.h * sz.h));
      this.slotFitSel.value = m.fit ?? "";
      this.slotZoomIn.value = String(zoom); this.slotZoomVal.textContent = `${zoom.toFixed(1)}×`;
      this.slotFxIn.value = String(Math.round(fx * 100)); this.slotFxVal.textContent = `${Math.round(fx * 100)}%`;
      this.slotFyIn.value = String(Math.round(fy * 100)); this.slotFyVal.textContent = `${Math.round(fy * 100)}%`;
      this.slotBorderIn.value = String(m.borderMm ?? 0);
      this.slotBorderColIn.value = m.borderHex ?? this.textColorHex;
      const defaultPad = this.styleKind === "diary" || this.styleKind === "coffee" || this.styleKind === "elegant" ? 5 : 0;
      this.slotFramePadIn.value = String(m.framePadMm ?? defaultPad);
      this.slotFrameColIn.value = m.frameHex ?? "#ffffff";
      this.slotCapIn.value = m.caption ?? "";
    }
    const tb = this.currentExtraText();
    if (this.selectionKind !== "extraText" || !tb) this.textInspector.hidden = true;
    else {
      this.textInspector.hidden = false;
      this.extTextIn.value = tb.text; this.extSizeIn.value = String(tb.fontSizePt);
      this.extBoldCb.checked = tb.bold; this.extAlignSel.value = tb.align;
      this.extColorIn.value = tb.colorHex ?? this.textColorHex;
      this.extXIn.value = String(Math.round(tb.x * sz.w)); this.extYIn.value = String(Math.round(tb.y * sz.h));
      this.extWIn.value = String(Math.round(tb.w * sz.w));
    }
    if (this.selectionKind === "mainText") {
      this.txtDetailsEl.open = true;
    } else if (this.selectionKind === "extraText" && tb) {
      this.txtDetailsEl.open = false;
      this.fmtDetailsEl.open = false;
    }
    this.renderQuickPool();
  }

  private renderQuickPool(): void {
    const page = this.currentPage();
    const activeId = page?.slotFiles[this.activeSlot] ?? null;
    const quick = this.pool.slice(0, 18);
    this.quickPoolStrip.replaceChildren(
      ...quick.map((file) => {
        const b = document.createElement("button");
        b.type = "button";
        b.className = `kr-lay-qthumb${file.id === activeId ? " is-active" : ""}`;
        b.title = file.fileName;
        const img = document.createElement("img");
        img.src = thumbUrl(file);
        img.loading = "lazy";
        img.alt = "";
        b.append(img);
        b.addEventListener("click", () => {
          const pg = this.currentPage();
          if (!pg) return;
          const slots = this.effectiveSlots(pg);
          if (!slots.length) return;
          this.pushUndo();
          const idx = Math.min(this.activeSlot, slots.length - 1);
          pg.slotFiles[idx] = file.id;
          this.renderAll();
        });
        return b;
      }),
    );
  }
  private pageSizeMm(): { w: number; h: number } {
    const baseW = this.paper.id === "custom" ? this.customWMm : this.paper.wMm;
    const baseH = this.paper.id === "custom" ? this.customHMm : this.paper.hMm;
    return this.landscape ? { w: baseH, h: baseW } : { w: baseW, h: baseH };
  }
  private sheetSizeMm(): { w: number; h: number } {
    const { w, h } = this.pageSizeMm();
    return this.imposition === "single" ? { w, h } : { w: Math.max(w, h), h: Math.min(w, h) };
  }
  private renderAll(): void {
    this.syncEditorInputs(); this.renderPresetsBar(); this.renderPagesList(); this.renderPool(); this.renderPreview();
  }
  private renderPagesList(): void {
    const nodes: HTMLElement[] = [];
    this.pages.forEach((p, idx) => {
      const card = document.createElement("div");
      card.className = `kr-lay-page-item${idx === this.activePage ? " is-active" : ""}`;
      card.draggable = true;
      card.title = t("lay.dragPageTip");
      card.addEventListener("dragstart", (ev) => {
        this.dragPageIdx = idx;
        ev.dataTransfer?.setData("text/plain", String(idx));
        card.classList.add("is-dragging");
      });
      card.addEventListener("dragend", () => {
        this.dragPageIdx = null;
        card.classList.remove("is-dragging");
      });
      card.addEventListener("dragover", (ev) => {
        if (this.dragPageIdx === null || this.dragPageIdx === idx) return;
        ev.preventDefault();
        card.classList.add("is-drag-over");
      });
      card.addEventListener("dragleave", () => card.classList.remove("is-drag-over"));
      card.addEventListener("drop", (ev) => {
        ev.preventDefault();
        card.classList.remove("is-drag-over");
        const from = this.dragPageIdx;
        this.dragPageIdx = null;
        if (from === null || from === idx) return;
        this.pushUndo();
        const [item] = this.pages.splice(from, 1);
        this.pages.splice(idx, 0, item!);
        this.activePage = idx;
        this.renderAll();
      });
      card.addEventListener("click", () => {
        this.activePage = idx; this.activeSlot = 0;
        this.editingInlineExtraIdx = null; this.editingInlineMain = false;
        this.selectionKind = this.effectiveSlots(p).length ? "slot" : "mainText";
        this.viewMode = "page"; this.syncViewBtns(); this.renderAll();
      });
      const mini = document.createElement("div"); mini.className = "kr-lay-page-mini";
      mini.style.background = p.paperHex ?? this.paperHex;
      const firstId = p.slotFiles.find((x) => x != null);
      const file = firstId != null ? this.poolMap.get(firstId) : undefined;
      if (file) { const img = document.createElement("img"); img.src = thumbUrl(file); img.alt = ""; mini.append(img); }
      else mini.textContent = String(idx + 1);
      const meta = document.createElement("div"); meta.className = "kr-lay-page-meta";
      const lbl = document.createElement("strong"); lbl.textContent = `${idx + 1}. ${this.pageLabel(idx)}`;
      const sub = document.createElement("span"); sub.textContent = p.title || t(`lay.tpl.${p.template}` as "lay.tpl.art");
      meta.append(lbl, sub);
      const btns = document.createElement("div"); btns.className = "kr-lay-page-btns";
      const up = document.createElement("button"); up.type = "button"; up.textContent = "↑"; up.disabled = idx === 0;
      up.title = t("lay.moveUp"); up.addEventListener("click", (e) => { e.stopPropagation(); this.movePage(idx, -1); });
      const down = document.createElement("button"); down.type = "button"; down.textContent = "↓"; down.disabled = idx === this.pages.length - 1;
      down.title = t("lay.moveDown"); down.addEventListener("click", (e) => { e.stopPropagation(); this.movePage(idx, 1); });
      const del = document.createElement("button"); del.type = "button"; del.textContent = "×"; del.disabled = this.pages.length <= 1;
      del.title = t("lay.deletePage"); del.addEventListener("click", (e) => { e.stopPropagation(); this.removePage(idx); });
      btns.append(up, down, del); card.append(mini, meta, btns); nodes.push(card);
    });
    this.pagesList.replaceChildren(...nodes);
  }
  private renderPool(): void {
    const usedCount = new Map<number, number>();
    for (const p of this.pages) for (const id of p.slotFiles) if (id != null) usedCount.set(id, (usedCount.get(id) ?? 0) + 1);
    const filtered = this.visiblePool();
    this.poolCountEl.textContent = t("lay.poolCount", { n: filtered.length });
    const visible = filtered.slice(0, this.poolLimit);
    const nodes: HTMLElement[] = [];

    if (!visible.length) {
      const empty = document.createElement("div");
      empty.className = "kr-lay-pool-empty";
      empty.textContent = t("lay.poolEmptyFiltered");
      nodes.push(empty);
    }

    for (const file of visible) {
      const card = document.createElement("div");
      card.className = `kr-lay-pool-card${file.flag === 1 ? " is-picked" : file.flag === -1 ? " is-rejected" : ""}`;

      const btn = document.createElement("button"); btn.type = "button"; btn.draggable = true;
      const count = usedCount.get(file.id) ?? 0;
      btn.className = `kr-lay-pool-item${count > 0 ? " is-used" : ""}`;
      btn.title = `${file.fileName} — ${t("lay.poolTip")}`;
      const img = document.createElement("img"); img.src = thumbUrl(file); img.loading = "lazy"; img.draggable = false; img.alt = file.fileName;
      btn.append(img);
      if (count > 0) {
        const badge = document.createElement("span"); badge.className = "kr-lay-pool-badge"; badge.textContent = String(count); btn.append(badge);
      }
      btn.addEventListener("dragstart", (ev) => {
        this.draggedFileId = file.id; ev.dataTransfer?.setData("text/plain", String(file.id));
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "copy";
      });
      btn.addEventListener("dragend", () => { this.draggedFileId = null; });
      btn.addEventListener("click", () => {
        const p = this.currentPage(); if (!p) return;
        const slots = this.effectiveSlots(p); if (!slots.length) return;
        this.pushUndo();
        const slotIdx = Math.min(this.activeSlot, slots.length - 1);
        p.slotFiles[slotIdx] = file.id;
        this.selectionKind = "slot";
        this.activeSlot = (slotIdx + 1) % slots.length;
        this.renderAll();
      });

      // Kompakt vurderingslinje: 1–5★ + Plukk-flagg + legg i/fjern fra aktiv samling
      const meta = document.createElement("div");
      meta.className = "kr-lay-pool-meta";
      const stars = document.createElement("span");
      stars.className = "kr-lay-stars";
      for (let s = 1; s <= 5; s++) {
        const sb = document.createElement("button");
        sb.type = "button";
        sb.className = `kr-lay-star${file.rating >= s ? " is-on" : ""}`;
        sb.textContent = "★";
        sb.title = `${s}★`;
        sb.addEventListener("click", (ev) => {
          ev.stopPropagation();
          void this.updateFileMark(file, { rating: file.rating === s ? 0 : s });
        });
        stars.append(sb);
      }
      const actions = document.createElement("span");
      actions.className = "kr-lay-pool-acts";
      const flagBtn = document.createElement("button");
      flagBtn.type = "button";
      flagBtn.className = `kr-lay-mini-act${file.flag === 1 ? " is-picked" : ""}`;
      flagBtn.textContent = "⚑";
      flagBtn.title = t("lay.filter.picked");
      flagBtn.addEventListener("click", (ev) => {
        ev.stopPropagation();
        void this.updateFileMark(file, { flag: file.flag === 1 ? 0 : 1 });
      });
      actions.append(flagBtn);
      if (this.activeCollectionId !== null) {
        const inCol = this.collectionFileIds?.has(file.id) ?? false;
        const colBtn = document.createElement("button");
        colBtn.type = "button";
        colBtn.className = `kr-lay-mini-act${inCol ? " is-on" : ""}`;
        colBtn.textContent = inCol ? "−" : "+";
        colBtn.title = inCol ? t("lay.col.removeOne") : t("lay.col.addOne");
        colBtn.addEventListener("click", async (ev) => {
          ev.stopPropagation();
          if (this.activeCollectionId === null) return;
          try {
            if (inCol) await api.collectionRemove(this.activeCollectionId, [file.id]);
            else await api.collectionAdd(this.activeCollectionId, [file.id]);
            await this.refreshCollections();
            await this.selectCollection(this.activeCollectionId);
          } catch (err) {
            this.statusEl.textContent = String(err);
          }
        });
        actions.append(colBtn);
      }
      meta.append(stars, actions);
      card.append(btn, meta);
      nodes.push(card);
    }

    if (filtered.length > this.poolLimit) {
      const more = document.createElement("button"); more.type = "button"; more.className = "kr-lay-btn";
      more.style.cssText = "grid-column:1 / -1;padding:6px;font-size:11px;";
      more.textContent = `+ ${Math.min(120, filtered.length - this.poolLimit)} / ${filtered.length - this.poolLimit}`;
      more.addEventListener("click", () => { this.poolLimit += 120; this.renderPool(); });
      nodes.push(more);
    }
    this.poolGrid.replaceChildren(...nodes);
  }

  /** Attaches drag/resize with NO destructive DOM rebuild on a plain click (keeps dblclick working 100%!). */
  private attachSlotDragAndResize(box: HTMLElement, wrap: HTMLElement, page: PageState, idx: number): void {
    const startDrag = (ev: PointerEvent, mode: "move" | string) => {
      if (ev.button !== 0 || this.activeTool === "text" || this.activeTool === "frame") return;
      ev.stopPropagation();
      ev.preventDefault();
      const rect = wrap.getBoundingClientRect(); if (rect.width < 10 || rect.height < 10) return;
      const slots = this.ensureMutableSlots(page); const sl = slots[idx]!;
      const start = { x: sl.x, y: sl.y, w: sl.w, h: sl.h };
      const sx = ev.clientX; const sy = ev.clientY;
      const aspect = start.w / Math.max(0.01, start.h);
      const targets = this.collectSnapTargets(page, idx);
      let moved = false;

      const onMove = (m: PointerEvent) => {
        const dx = (m.clientX - sx) / rect.width;
        const dy = (m.clientY - sy) / rect.height;
        if (!moved && Math.abs(m.clientX - sx) + Math.abs(m.clientY - sy) > 3) {
          this.pushUndo(); moved = true;
        }
        if (!moved) return;
        let vx: number | null = null; let hy: number | null = null;
        if (mode === "move") {
          let nx = clamp(start.x + dx, 0, 1 - start.w);
          let ny = clamp(start.y + dy, 0, 1 - start.h);
          const sL = this.snapValue(nx, targets.xs);
          const sC = this.snapValue(nx + start.w * 0.5, targets.xs);
          if (sL.snapped != null) { nx = sL.v; vx = sL.snapped; }
          else if (sC.snapped != null) { nx = sC.v - start.w * 0.5; vx = sC.snapped; }
          const sT = this.snapValue(ny, targets.ys);
          const sM = this.snapValue(ny + start.h * 0.5, targets.ys);
          if (sT.snapped != null) { ny = sT.v; hy = sT.snapped; }
          else if (sM.snapped != null) { ny = sM.v - start.h * 0.5; hy = sM.snapped; }
          sl.x = clamp(nx, 0, 1 - start.w); sl.y = clamp(ny, 0, 1 - start.h);
        } else {
          let nx = start.x; let ny = start.y; let nw = start.w; let nh = start.h;
          if (mode.includes("e")) {
            nw = clamp(start.w + dx, 0.05, 1 - start.x);
            const sR = this.snapValue(nx + nw, targets.xs);
            if (sR.snapped != null) { nw = clamp(sR.v - nx, 0.05, 1 - nx); vx = sR.snapped; }
          }
          if (mode.includes("w")) {
            const rawX = clamp(start.x + dx, 0, start.x + start.w - 0.05);
            const sL = this.snapValue(rawX, targets.xs);
            nx = sL.snapped != null ? clamp(sL.v, 0, start.x + start.w - 0.05) : rawX;
            if (sL.snapped != null) vx = sL.snapped;
            nw = start.x + start.w - nx;
          }
          if (mode.includes("s")) {
            nh = clamp(start.h + dy, 0.05, 1 - start.y);
            const sB = this.snapValue(ny + nh, targets.ys);
            if (sB.snapped != null) { nh = clamp(sB.v - ny, 0.05, 1 - ny); hy = sB.snapped; }
          }
          if (mode.includes("n")) {
            const rawY = clamp(start.y + dy, 0, start.y + start.h - 0.05);
            const sT = this.snapValue(rawY, targets.ys);
            ny = sT.snapped != null ? clamp(sT.v, 0, start.y + start.h - 0.05) : rawY;
            if (sT.snapped != null) hy = sT.snapped;
            nh = start.y + start.h - ny;
          }
          if (m.shiftKey && mode.length === 2) nh = clamp(nw / aspect, 0.05, 1 - ny);
          sl.x = nx; sl.y = ny; sl.w = nw; sl.h = nh;
        }
        box.style.left = `${sl.x * 100}%`; box.style.top = `${sl.y * 100}%`;
        box.style.width = `${sl.w * 100}%`; box.style.height = `${sl.h * 100}%`;
        this.showGuides(wrap, vx, hy);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        this.showGuides(wrap, null, null);
        const selChanged = this.activeSlot !== idx || this.selectionKind !== "slot";
        this.activeSlot = idx; this.selectionKind = "slot";
        this.editingInlineExtraIdx = null; this.editingInlineMain = false;
        if (moved || selChanged) this.renderAll();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    };

    box.addEventListener("pointerdown", (ev) => {
      const h = (ev.target as HTMLElement).dataset.handle;
      startDrag(ev, h || "move");
    });
    if (idx === this.activeSlot && this.selectionKind === "slot") {
      for (const h of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
        const dot = document.createElement("div");
        dot.className = `kr-lay-handle h-${h}`; dot.dataset.handle = h;
        box.append(dot);
      }
    }
  }

  /** Attaches text drag/resize without breaking dblclick or single-click Edit tool! */
  private attachTextDrag(
    el: HTMLElement, wrap: HTMLElement, page: PageState,
    kind: "mainText" | "extraText", extraIdx: number,
  ): void {
    const startDrag = (ev: PointerEvent, mode: "move" | "e" | "w") => {
      if (ev.button !== 0) return;
      if (ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLInputElement || ev.target instanceof HTMLButtonElement) return;
      if (this.activeTool === "text" || this.activeTool === "frame") return;
      if (this.activeTool === "edit") {
        // Single click in Edit tool opens inline editor right away!
        ev.stopPropagation();
        this.selectionKind = kind;
        if (kind === "mainText") this.editingInlineMain = true;
        else { this.activeExtraTextIdx = extraIdx; this.editingInlineExtraIdx = extraIdx; }
        this.syncEditorInputs();
        this.renderPreview();
        return;
      }
      ev.stopPropagation();
      const rect = wrap.getBoundingClientRect(); if (rect.width < 10 || rect.height < 10) return;
      const box = kind === "mainText" ? this.ensureMutableMainText(page) : page.extraTexts![extraIdx]!;
      const start = { x: box.x, y: box.y, w: box.w };
      const sx = ev.clientX; const sy = ev.clientY;
      const targets = this.collectSnapTargets(page, null);
      let moved = false;

      const onMove = (m: PointerEvent) => {
        if (!moved && Math.abs(m.clientX - sx) + Math.abs(m.clientY - sy) > 4) {
          this.pushUndo(); moved = true;
        }
        if (!moved) return;
        const dx = (m.clientX - sx) / rect.width;
        const dy = (m.clientY - sy) / rect.height;
        let vx: number | null = null; let hy: number | null = null;
        if (mode === "move") {
          let nx = clamp(start.x + dx, 0, 1 - start.w);
          let ny = clamp(start.y + dy, 0, 0.94);
          const sL = this.snapValue(nx, targets.xs);
          const sC = this.snapValue(nx + start.w * 0.5, targets.xs);
          if (sL.snapped != null) { nx = sL.v; vx = sL.snapped; }
          else if (sC.snapped != null) { nx = sC.v - start.w * 0.5; vx = sC.snapped; }
          const sT = this.snapValue(ny, targets.ys);
          if (sT.snapped != null) { ny = sT.v; hy = sT.snapped; }
          box.x = clamp(nx, 0, 1 - start.w); box.y = clamp(ny, 0, 0.94);
        } else if (mode === "e") {
          box.w = clamp(start.w + dx, 0.1, 1 - start.x);
        } else {
          const nx = clamp(start.x + dx, 0, start.x + start.w - 0.1);
          box.w = start.x + start.w - nx; box.x = nx;
        }
        el.style.left = `${box.x * 100}%`; el.style.top = `${box.y * 100}%`; el.style.width = `${box.w * 100}%`;
        this.showGuides(wrap, vx, hy);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        this.showGuides(wrap, null, null);
        const selChanged =
          this.selectionKind !== kind || (kind === "extraText" && this.activeExtraTextIdx !== extraIdx);
        this.selectionKind = kind;
        if (kind === "extraText") this.activeExtraTextIdx = extraIdx;
        if (moved) {
          this.renderAll();
        } else if (selChanged) {
          // Update selection visuals in-place so dblclick keeps firing on the exact same DOM node!
          wrap.querySelectorAll(".kr-lay-text.is-selected, .kr-lay-extra-text.is-selected, .kr-lay-slot.is-selected").forEach((n) => {
            n.classList.remove("is-selected");
            n.querySelectorAll(".kr-lay-handle, .kr-lay-text-pills").forEach((c) => c.remove());
          });
          el.classList.add("is-selected");
          this.mountTextControls(el, kind, extraIdx);
          this.syncEditorInputs();
        }
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    };

    el.addEventListener("pointerdown", (ev) => {
      const h = (ev.target as HTMLElement).dataset.handle;
      startDrag(ev, h === "e" || h === "w" ? h : "move");
    });

    const isSelected =
      (kind === "mainText" && this.selectionKind === "mainText") ||
      (kind === "extraText" && this.selectionKind === "extraText" && this.activeExtraTextIdx === extraIdx);
    if (isSelected) {
      this.mountTextControls(el, kind, extraIdx);
    }
  }

  private mountTextControls(el: HTMLElement, kind: "mainText" | "extraText", extraIdx: number): void {
    for (const h of ["w", "e"]) {
      const dot = document.createElement("div");
      dot.className = `kr-lay-handle h-${h}`; dot.dataset.handle = h;
      el.append(dot);
    }
    const isEditing = kind === "mainText" ? this.editingInlineMain : this.editingInlineExtraIdx === extraIdx;
    if (!isEditing) {
      const pills = document.createElement("div");
      const topPct = parseFloat(el.style.top) || 0;
      pills.className = `kr-lay-text-pills${topPct < 7 ? " is-below" : ""}`;
      const editPill = document.createElement("button");
      editPill.type = "button";
      editPill.className = "kr-lay-edit-pill";
      editPill.textContent = `✎ ${t("lay.editInline")}`;
      editPill.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (kind === "mainText") this.editingInlineMain = true;
        else { this.activeExtraTextIdx = extraIdx; this.editingInlineExtraIdx = extraIdx; }
        this.renderPreview();
      });
      const delPill = document.createElement("button");
      delPill.type = "button";
      delPill.className = "kr-lay-edit-pill is-del";
      delPill.title = t("lay.deleteText");
      delPill.setAttribute("aria-label", t("lay.deleteText"));
      delPill.textContent = "×";
      delPill.addEventListener("click", (ev) => {
        ev.stopPropagation();
        if (kind === "mainText") this.deleteMainText();
        else { this.activeExtraTextIdx = extraIdx; this.deleteActiveExtraText(); }
      });
      pills.append(editPill, delPill);
      el.append(pills);
    }
  }

  private buildPageContentEl(page: PageState, pageIdx: number, interactiveSlots: boolean): HTMLElement {
    const bgHex = page.paperHex ?? this.paperHex;
    const wrap = document.createElement("div");
    const hasCustomBg = this.bgPattern !== "auto";
    wrap.className = `kr-lay-page kr-style-${this.styleKind}${hasCustomBg ? " has-custom-bg" : ""}${interactiveSlots ? ` tool-${this.activeTool}` : ""}`;
    wrap.style.cssText = `position:relative;width:100%;height:100%;background-color:${bgHex};overflow:hidden;`;
    if (hasCustomBg) {
      const st = buildCustomBgStyle(this.bgPattern, this.bgPatternHex, this.bgPatternOpacity, this.bgPatternScale);
      wrap.style.backgroundImage = st.image;
      wrap.style.backgroundSize = st.size;
      wrap.style.backgroundRepeat = this.bgPattern === "stripes" || this.bgPattern === "topo" ? "no-repeat" : "repeat";
    }

    // Click empty sheet when using Text (T) or Frame (F) tool to place directly where clicked!
    if (interactiveSlots) {
      wrap.addEventListener("click", (ev) => {
        if (ev.target !== wrap && !(ev.target as HTMLElement).classList.contains("kr-lay-grid-overlay")) return;
        const rect = wrap.getBoundingClientRect();
        const nx = (ev.clientX - rect.left) / Math.max(1, rect.width);
        const ny = (ev.clientY - rect.top) / Math.max(1, rect.height);
        if (this.activeTool === "text") { this.addFreeTextBox(nx, ny); }
        else if (this.activeTool === "frame") { this.addPhotoFrame(nx - 0.1, ny - 0.1); }
      });
      // Fallback: dropping a photo anywhere on the page fills the first empty frame (or active slot).
      wrap.addEventListener("dragover", (ev) => {
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
      });
      wrap.addEventListener("drop", (ev) => {
        ev.preventDefault();
        const pageSlots = this.effectiveSlots(page);
        if (!pageSlots.length) return;
        const raw = ev.dataTransfer?.getData("text/plain");
        const id = raw ? Number(raw) : this.draggedFileId;
        if (id == null || !Number.isFinite(id) || !this.poolMap.has(id)) return;
        const emptyIdx = page.slotFiles.findIndex((fid, i) => i < pageSlots.length && (fid == null || !this.poolMap.has(fid)));
        const targetIdx = emptyIdx >= 0 ? emptyIdx : (page.slotFiles.length < pageSlots.length ? page.slotFiles.length : clamp(this.activeSlot, 0, pageSlots.length - 1));
        this.pushUndo();
        page.slotFiles[targetIdx] = id;
        this.activeSlot = targetIdx;
        this.selectionKind = "slot";
        this.renderAll();
      });
    }

    if (interactiveSlots && this.gridDivisions > 0) {
      const grid = document.createElement("div"); grid.className = "kr-lay-grid-overlay";
      const pct = 100 / this.gridDivisions;
      grid.style.backgroundImage =
        `linear-gradient(to right, rgba(79,163,224,0.22) 1px, transparent 1px),` +
        `linear-gradient(to bottom, rgba(79,163,224,0.22) 1px, transparent 1px)`;
      grid.style.backgroundSize = `${pct}% ${pct}%`;
      wrap.append(grid);
    }

    const slots = this.effectiveSlots(page);
    slots.forEach((slot, idx) => {
      const box = document.createElement("div");
      const meta = page.slotMeta[idx] ?? {};
      const slotFit = meta.fit ?? this.fit;
      const isSelected = interactiveSlots && this.selectionKind === "slot" && idx === this.activeSlot;
      const fid = page.slotFiles[idx];
      const file = fid != null ? this.poolMap.get(fid) : undefined;
      const szMm = this.pageSizeMm();
      const defaultPadMm = this.styleKind === "diary" || this.styleKind === "coffee" || this.styleKind === "elegant" ? 5 : 0;
      const framePadMm = meta.framePadMm ?? defaultPadMm;
      const useTightFrame = Boolean(file) && (framePadMm > 0 || slotFit === "contain");
      box.className =
        `kr-lay-slot kr-slot-idx-${idx % 4}` +
        `${useTightFrame ? " has-tight-frame" : ""}` +
        `${this.colorMode === "cmyk" ? " is-cmyk" : ""}` +
        `${this.grayscale ? " is-bw" : ""}` +
        `${interactiveSlots ? " is-interactive" : ""}` +
        `${isSelected ? " is-selected" : ""}`;
      box.style.left = `${slot.x * 100}%`; box.style.top = `${slot.y * 100}%`;
      box.style.width = `${slot.w * 100}%`; box.style.height = `${slot.h * 100}%`;
      if (!useTightFrame && (meta.borderMm ?? 0) > 0) {
        box.style.border = `${Math.max(1, meta.borderMm! * 1.4)}px solid ${meta.borderHex ?? this.textColorHex}`;
      }
      if (file) {
        const img = document.createElement("img");
        img.src = thumbUrl(file); img.draggable = false; img.style.objectFit = useTightFrame ? "cover" : slotFit;
        const fx = Math.round((meta.focalX ?? 0.5) * 100);
        const fy = Math.round((meta.focalY ?? 0.5) * 100);
        img.style.objectPosition = `${fx}% ${fy}%`;
        const zoom = meta.zoom ?? 1; const rot = meta.rotateDeg ?? 0;
        if (zoom !== 1 || rot !== 0) {
          img.style.transform = `scale(${zoom}) rotate(${rot}deg)`;
          img.style.transformOrigin = `${fx}% ${fy}%`;
        }
        img.alt = file.fileName;

        if (useTightFrame) {
          const frame = document.createElement("div");
          frame.className = "kr-lay-photo-frame";
          frame.style.backgroundColor = meta.frameHex ?? "#ffffff";
          if ((meta.borderMm ?? 0) > 0) {
            frame.style.border = `${Math.max(1, meta.borderMm! * 1.4)}px solid ${meta.borderHex ?? this.textColorHex}`;
          }
          const slotWmm = Math.max(1, slot.w * szMm.w);
          const slotHmm = Math.max(1, slot.h * szMm.h);
          const applyTightSize = (natW: number, natH: number) => {
            const availW = Math.max(4, slotWmm - framePadMm * 2);
            const availH = Math.max(4, slotHmm - framePadMm * 2);
            let iw = availW;
            let ih = availH;
            if (slotFit === "contain" && natW > 0 && natH > 0) {
              const s = Math.min(availW / natW, availH / natH);
              iw = natW * s;
              ih = natH * s;
            }
            const fw = iw + framePadMm * 2;
            const fh = ih + framePadMm * 2;
            frame.style.width = `${(fw / slotWmm) * 100}%`;
            frame.style.height = `${(fh / slotHmm) * 100}%`;
            // CSS % padding resolves against containing block (slot) width
            frame.style.padding = `${(framePadMm / Math.max(1, slotWmm)) * 100}%`;
          };
          applyTightSize(file.width || 0, file.height || 0);
          if (!(file.width && file.height)) {
            img.addEventListener("load", () => applyTightSize(img.naturalWidth, img.naturalHeight));
          }
          frame.append(img);
          box.append(frame);
        } else {
          box.append(img);
        }
      }
      if (meta.caption?.trim()) {
        const cap = document.createElement("div"); cap.className = "kr-lay-slot-caption";
        cap.style.color = this.textColorHex; cap.textContent = meta.caption.trim(); box.append(cap);
      }
      if (interactiveSlots) {
        this.attachSlotDragAndResize(box, wrap, page, idx);
        box.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          if (this.pool.length) {
            this.pushUndo();
            const curIdx = this.pool.findIndex((f) => f.id === page.slotFiles[idx]);
            page.slotFiles[idx] = this.pool[(curIdx + 1) % this.pool.length]!.id;
            this.renderAll();
          }
        });
        box.addEventListener("dragover", (ev) => {
          ev.preventDefault(); ev.stopPropagation(); box.classList.add("is-drop-target");
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
        });
        box.addEventListener("dragleave", () => box.classList.remove("is-drop-target"));
        box.addEventListener("drop", (ev) => {
          ev.preventDefault(); ev.stopPropagation(); box.classList.remove("is-drop-target");
          const raw = ev.dataTransfer?.getData("text/plain");
          const id = raw ? Number(raw) : this.draggedFileId;
          if (id != null && Number.isFinite(id) && this.poolMap.has(id)) {
            this.pushUndo(); page.slotFiles[idx] = id; this.activeSlot = idx; this.selectionKind = "slot"; this.renderAll();
          }
        });
      }
      wrap.append(box);
    });

    if (interactiveSlots && this.showSafe) {
      const sz = this.pageSizeMm();
      const safe = document.createElement("div"); safe.className = "kr-lay-safe";
      if (this.marginMm > 0) {
        safe.style.inset = `${Math.min(25, (this.marginMm / sz.h) * 100)}% ${Math.min(25, (this.marginMm / sz.w) * 100)}%`;
      }
      wrap.append(safe);
      if (this.gutterMm > 0 && this.pages.length >= 2) {
        const isLeftPage = pageIdx % 2 === 1;
        const gut = document.createElement("div");
        gut.className = `kr-lay-gutter-guide ${isLeftPage ? "is-right" : "is-left"}`;
        gut.style.width = `${Math.min(22, (this.gutterMm / sz.w) * 100)}%`;
        wrap.append(gut);
      }
    }

    const mainBox = this.effectiveMainText(page);
    const fontCss =
      this.fontFamily === "serif" ? "Georgia, 'Times New Roman', serif"
      : this.fontFamily === "mono" ? "'Courier New', ui-monospace, monospace"
      : "system-ui, -apple-system, sans-serif";
    if (mainBox && (page.title || page.subtitle || page.body || (interactiveSlots && this.editingInlineMain))) {
      const txt = document.createElement("div");
      const isMainSel = interactiveSlots && this.selectionKind === "mainText";
      txt.className = `kr-lay-text${interactiveSlots ? " is-interactive" : ""}${isMainSel ? " is-selected" : ""}`;
      txt.style.left = `${mainBox.x * 100}%`; txt.style.top = `${mainBox.y * 100}%`; txt.style.width = `${mainBox.w * 100}%`;
      txt.style.color = this.textColorHex; txt.style.textAlign = page.textAlign ?? "left"; txt.style.fontFamily = fontCss;
      const sc = page.textFontScale ?? 1;
      if (interactiveSlots && this.editingInlineMain) {
        const ed = document.createElement("div");
        ed.className = "kr-lay-inline-main-editor";
        ed.addEventListener("pointerdown", (ev) => ev.stopPropagation());
        const tIn = document.createElement("input");
        tIn.type = "text"; tIn.value = page.title; tIn.placeholder = t("lay.headingPh");
        const sIn = document.createElement("input");
        sIn.type = "text"; sIn.value = page.subtitle; sIn.placeholder = t("lay.subtitlePh");
        const bIn = document.createElement("textarea");
        bIn.value = page.body; bIn.placeholder = t("lay.bodyPh");
        const actRow = document.createElement("div");
        actRow.className = "kr-lay-inline-main-actions";
        const delBtn = document.createElement("button");
        delBtn.type = "button"; delBtn.className = "is-danger"; delBtn.textContent = t("lay.deleteText");
        delBtn.addEventListener("click", (ev) => { ev.stopPropagation(); this.deleteMainText(); });
        const cancelBtn = document.createElement("button");
        cancelBtn.type = "button"; cancelBtn.textContent = t("lay.close");
        cancelBtn.addEventListener("click", (ev) => {
          ev.stopPropagation(); this.editingInlineMain = false; this.renderPreview();
        });
        const saveBtn = document.createElement("button");
        saveBtn.type = "button"; saveBtn.className = "is-primary"; saveBtn.textContent = t("faces.save");
        const commit = () => {
          this.pushUndo();
          page.title = tIn.value;
          page.subtitle = sIn.value;
          page.body = bIn.value;
          this.editingInlineMain = false;
          this.renderAll();
        };
        saveBtn.addEventListener("click", (ev) => { ev.stopPropagation(); commit(); });
        const onKey = (ev: KeyboardEvent) => {
          if (ev.key === "Escape") { ev.stopPropagation(); this.editingInlineMain = false; this.renderPreview(); }
          else if ((ev.ctrlKey || ev.metaKey) && ev.key === "Enter") { ev.preventDefault(); ev.stopPropagation(); commit(); }
        };
        tIn.addEventListener("keydown", onKey);
        sIn.addEventListener("keydown", onKey);
        bIn.addEventListener("keydown", onKey);
        actRow.append(delBtn, cancelBtn, saveBtn);
        ed.append(tIn, sIn, bIn, actRow);
        txt.append(ed);
        queueMicrotask(() => { tIn.focus(); tIn.select(); });
      } else {
        if (this.accentHex && (page.title || page.subtitle)) {
          const bar = document.createElement("div"); bar.className = "kr-lay-accent-bar"; bar.style.background = this.accentHex;
          if (page.textAlign === "center") bar.style.margin = "0 auto 4px";
          else if (page.textAlign === "right") bar.style.marginLeft = "auto";
          txt.append(bar);
        }
        if (page.title) { const h = document.createElement("h3"); h.textContent = page.title; h.style.fontSize = `${14 * sc}px`; txt.append(h); }
        if (page.subtitle) { const s = document.createElement("div"); s.className = "sub"; s.textContent = page.subtitle; s.style.fontSize = `${10.5 * sc}px`; txt.append(s); }
        if (page.body) { const pEl = document.createElement("p"); pEl.textContent = page.body; pEl.style.fontSize = `${9.5 * sc}px`; txt.append(pEl); }
      }
      if (interactiveSlots) {
        this.attachTextDrag(txt, wrap, page, "mainText", -1);
        txt.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          this.selectionKind = "mainText"; this.editingInlineMain = true;
          this.renderPreview();
        });
      }
      wrap.append(txt);
    }

    (page.extraTexts ?? []).forEach((tb, eIdx) => {
      const el = document.createElement("div");
      const isSel = interactiveSlots && this.selectionKind === "extraText" && this.activeExtraTextIdx === eIdx;
      el.className = `kr-lay-extra-text${interactiveSlots ? " is-interactive" : ""}${isSel ? " is-selected" : ""}`;
      el.style.left = `${tb.x * 100}%`; el.style.top = `${tb.y * 100}%`; el.style.width = `${tb.w * 100}%`;
      el.style.color = tb.colorHex ?? this.textColorHex; el.style.textAlign = tb.align;
      el.style.fontFamily = fontCss; el.style.fontWeight = tb.bold ? "700" : "400";
      el.style.fontSize = `${Math.max(8, tb.fontSizePt * 0.9)}px`;
      if (interactiveSlots && this.editingInlineExtraIdx === eIdx) {
        const ta = document.createElement("textarea"); ta.className = "kr-lay-inline-edit"; ta.value = tb.text;
        const commit = () => {
          this.pushUndo(); tb.text = ta.value; this.editingInlineExtraIdx = null; this.renderAll();
        };
        ta.addEventListener("blur", commit);
        ta.addEventListener("keydown", (ev) => {
          if (ev.key === "Escape") { ev.stopPropagation(); this.editingInlineExtraIdx = null; this.renderPreview(); }
        });
        el.append(ta);
        queueMicrotask(() => { ta.focus(); ta.select(); });
      } else {
        el.textContent = tb.text;
      }
      if (interactiveSlots) {
        this.attachTextDrag(el, wrap, page, "extraText", eIdx);
        el.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          this.selectionKind = "extraText"; this.activeExtraTextIdx = eIdx; this.editingInlineExtraIdx = eIdx;
          this.renderPreview();
        });
      }
      wrap.append(el);
    });

    const isCoverOrBack = this.pages.length >= 2 && (pageIdx === 0 || pageIdx + 1 === this.pages.length);
    if (!(this.skipCoverNumbers && isCoverOrBack)) {
      const isLeftPage = pageIdx % 2 === 1;
      const edgePct = `${Math.max(3, Math.min(12, (this.marginMm / this.pageSizeMm().w) * 100))}%`;
      if (this.runningHeader.trim()) {
        const rh = document.createElement("span"); rh.className = "kr-lay-running is-header";
        rh.style.color = this.textColorHex;
        if (isLeftPage) rh.style.left = edgePct; else rh.style.right = edgePct;
        rh.textContent = this.runningHeader.trim(); wrap.append(rh);
      }
      if (this.runningFooter.trim()) {
        const rf = document.createElement("span"); rf.className = "kr-lay-running is-footer";
        rf.style.color = this.textColorHex;
        if (isLeftPage) rf.style.right = edgePct; else rf.style.left = edgePct;
        rf.textContent = this.runningFooter.trim(); wrap.append(rf);
      }
      if (this.pageNumbers) {
        const pn = document.createElement("span");
        pn.className = `kr-lay-running is-pnum ${this.pageNumberPos === "outer_top" ? "is-header" : "is-footer"}`;
        pn.style.color = this.textColorHex;
        if (this.pageNumberPos === "center_bottom") { pn.style.left = "50%"; pn.style.transform = "translateX(-50%)"; }
        else if (isLeftPage) pn.style.left = edgePct; else pn.style.right = edgePct;
        pn.textContent = String(pageIdx + 1); wrap.append(pn);
      }
    }
    if (this.qrEnabled && this.qrUrl.trim()) {
      try {
        const qr = encodeQrMatrix(this.qrUrl.trim());
        const sz = this.pageSizeMm();
        const wPct = Math.min(45, (this.qrSizeMm / Math.max(1, sz.w)) * 100);
        const padX = (4 / Math.max(1, sz.w)) * 100;
        const padY = (4 / Math.max(1, sz.h)) * 100;
        const qSvg = document.createElementNS(SVG_NS, "svg");
        const quiet = this.qrWhiteBg ? 2 : 0;
        const total = qr.size + quiet * 2;
        qSvg.setAttribute("viewBox", `0 0 ${total} ${total}`);
        qSvg.style.position = "absolute";
        qSvg.style.width = `${wPct.toFixed(2)}%`;
        qSvg.style.aspectRatio = "1 / 1";
        qSvg.style.pointerEvents = "none";
        qSvg.style.zIndex = this.qrOnTop ? "60" : "1";
        if (this.qrPosition === "bl" || this.qrPosition === "tl") qSvg.style.left = `${padX.toFixed(2)}%`;
        else qSvg.style.right = `${padX.toFixed(2)}%`;
        if (this.qrPosition === "tl" || this.qrPosition === "tr") qSvg.style.top = `${padY.toFixed(2)}%`;
        else qSvg.style.bottom = `${padY.toFixed(2)}%`;
        if (this.qrWhiteBg) {
          const bg = document.createElementNS(SVG_NS, "rect");
          bg.setAttribute("x", "0"); bg.setAttribute("y", "0"); bg.setAttribute("width", String(total)); bg.setAttribute("height", String(total));
          bg.setAttribute("fill", "#ffffff");
          qSvg.append(bg);
        }
        for (let r = 0; r < qr.size; r++) {
          for (let c = 0; c < qr.size; c++) {
            if (qr.modules[r * qr.size + c]) {
              const rect = document.createElementNS(SVG_NS, "rect");
              rect.setAttribute("x", String(c + quiet));
              rect.setAttribute("y", String(r + quiet));
              rect.setAttribute("width", "1");
              rect.setAttribute("height", "1");
              rect.setAttribute("fill", "#111113");
              qSvg.append(rect);
            }
          }
        }
        wrap.append(qSvg);
      } catch {
        // ignore URL too long
      }
    }
    return wrap;
  }

  private renderPreflight(sheetsCount: number): void {
    const pfLines: HTMLElement[] = [];
    const pfHead = document.createElement("strong");
    pfHead.textContent = `${t("lay.preflight")} · ${this.colorMode.toUpperCase()} · ${this.targetDpi} DPI · ${t("lay.sheetsSummary", { p: this.pages.length, s: sheetsCount })}`;
    pfLines.push(pfHead);
    let emptySlots = 0; let lowestDpi = Infinity; let lowestPage = 0;
    const sz = this.pageSizeMm();
    const minOk = Math.round(this.targetDpi * 0.9); const minWarn = Math.round(this.targetDpi * 0.65);
    this.pages.forEach((pg, pidx) => {
      this.effectiveSlots(pg).forEach((slot, sidx) => {
        const sFid = pg.slotFiles[sidx];
        const file = sFid != null ? this.poolMap.get(sFid) : undefined;
        if (!file) { emptySlots++; return; }
        if (file.width && file.height) {
          const z = pg.slotMeta[sidx]?.zoom ?? 1;
          const dpi = Math.round(Math.min(file.width / z / ((slot.w * sz.w) / 25.4), file.height / z / ((slot.h * sz.h) / 25.4)));
          if (dpi < lowestDpi) { lowestDpi = dpi; lowestPage = pidx; }
        }
      });
    });
    if (this.imposition === "booklet" && this.pages.length % 4 !== 0) {
      const s = document.createElement("span"); s.className = "kr-layout-pf-warn";
      s.textContent = t("lay.pfPadding", { n: 4 - (this.pages.length % 4) }); pfLines.push(s);
    }
    if (this.colorMode === "cmyk" && this.bleedMm === 0) {
      const s = document.createElement("span"); s.className = "kr-layout-pf-warn";
      s.textContent = t("lay.pfBleedWarn"); pfLines.push(s);
    }
    if (emptySlots > 0) {
      const s = document.createElement("span"); s.className = "kr-layout-pf-warn";
      s.textContent = t("lay.pfEmptySlots", { n: emptySlots }); pfLines.push(s);
    }
    if (Number.isFinite(lowestDpi)) {
      const btn = document.createElement("button"); btn.type = "button";
      btn.className = `kr-lay-pf-link ${lowestDpi >= minOk ? "kr-layout-pf-ok" : lowestDpi >= minWarn ? "kr-layout-pf-warn" : "kr-layout-pf-bad"}`;
      btn.textContent = t("lay.pfLowDpi", { dpi: lowestDpi, p: lowestPage + 1 });
      btn.addEventListener("click", () => {
        this.activePage = lowestPage; this.activeSlot = 0; this.viewMode = "page"; this.syncViewBtns(); this.renderAll();
      });
      pfLines.push(btn);
    }
    if (emptySlots === 0 && Number.isFinite(lowestDpi) && lowestDpi >= minOk && !(this.colorMode === "cmyk" && this.bleedMm === 0)) {
      const ok = document.createElement("span"); ok.className = "kr-layout-pf-ok";
      ok.textContent = t("lay.pfAllOk", { dpi: this.targetDpi }); pfLines.push(ok);
    }
    this.preflight.replaceChildren(...pfLines);

    // Sync live preflight status pill right beside "Eksporter PDF" in the ribbon
    let warnCount = 0;
    if (this.imposition === "booklet" && this.pages.length % 4 !== 0) warnCount++;
    if (this.colorMode === "cmyk" && this.bleedMm === 0) warnCount++;
    if (emptySlots > 0) warnCount++;
    if (Number.isFinite(lowestDpi) && lowestDpi < minWarn) {
      this.pfPillBtn.className = "kr-lay-pf-pill is-bad";
      this.pfPillBtn.textContent = `● ${t("lay.pfPillBad")} (${lowestDpi})`;
    } else if (warnCount > 0 || (Number.isFinite(lowestDpi) && lowestDpi < minOk)) {
      if (Number.isFinite(lowestDpi) && lowestDpi < minOk) warnCount++;
      this.pfPillBtn.className = "kr-lay-pf-pill is-warn";
      this.pfPillBtn.textContent = `▲ ${t("lay.pfPillWarn", { n: warnCount })}`;
    } else {
      this.pfPillBtn.className = "kr-lay-pf-pill is-ok";
      this.pfPillBtn.textContent = `● ${t("lay.pfPillOk")}`;
    }
  }

  private renderPreview(): void {
    const sheets = imposeSheetsPreview(this.pages.length, this.imposition);
    this.activeSheet = clamp(this.activeSheet, 0, sheets.length - 1);
    const isFlip = this.viewMode === "flip";
    const isSheet = this.viewMode === "sheet" && this.imposition !== "single";
    const sheetObj = sheets[this.activeSheet]!;

    const noteKey =
      this.imposition === "mini_zine_8" ? "lay.note.mini8"
      : this.imposition === "booklet" ? "lay.note.booklet"
      : this.imposition === "trifold" ? "lay.note.trifold"
      : this.imposition === "half_fold" ? "lay.note.half"
      : "lay.note.single";
    this.foldNote.textContent = t(noteKey);
    this.renderPreflight(sheets.length);

    if (isFlip) {
      this.lastTrimEl = null;
      const spreads = this.buildBookSpreads();
      this.activeSpread = clamp(this.activeSpread, 0, spreads.length - 1);
      const [leftIdx, rightIdx] = spreads[this.activeSpread]!;
      const labelTxt =
        leftIdx == null && rightIdx === 0 ? t("lay.cover")
        : rightIdx == null && leftIdx === this.pages.length - 1 ? t("lay.backCover")
        : leftIdx != null && rightIdx != null ? t("lay.flipRange", { a: leftIdx + 1, b: rightIdx + 1 })
        : this.pageLabel((leftIdx ?? rightIdx ?? 0));
      const prev = document.createElement("button"); prev.type = "button"; prev.textContent = "‹"; prev.disabled = this.activeSpread === 0;
      prev.addEventListener("click", () => this.stepSpread(-1));
      const lbl = document.createElement("span"); lbl.textContent = `${labelTxt} (${this.activeSpread + 1}/${spreads.length})`;
      const next = document.createElement("button"); next.type = "button"; next.textContent = "›"; next.disabled = this.activeSpread >= spreads.length - 1;
      next.addEventListener("click", () => this.stepSpread(1));
      this.sheetNav.replaceChildren(prev, lbl, next);
      const sz = this.pageSizeMm(); const aspect = sz.w / sz.h; const isPair = leftIdx != null && rightIdx != null;
      const maxH = 560; const maxW = isPair ? 400 : 480;
      const pw = Math.min(maxW, maxH * aspect); const ph = pw / aspect;
      const makeReaderPage = (idx: number, side: "left" | "right" | "solo"): HTMLElement => {
        const box = document.createElement("div"); box.className = `kr-lay-reader-page is-${side}`;
        box.style.width = `${pw}px`; box.style.height = `${ph}px`;
        const pg = this.pages[idx]; box.style.background = pg?.paperHex ?? this.paperHex;
        if (pg) box.append(this.buildPageContentEl(pg, idx, false));
        box.addEventListener("click", () => this.stepSpread(side === "left" ? -1 : 1));
        return box;
      };
      const children: HTMLElement[] = [];
      if (isPair) {
        const gutter = document.createElement("div"); gutter.className = "kr-lay-reader-gutter";
        children.push(makeReaderPage(leftIdx!, "left"), gutter, makeReaderPage(rightIdx!, "right"));
      } else children.push(makeReaderPage(leftIdx ?? rightIdx ?? 0, "solo"));
      this.readerWrap.style.animation = "none"; void this.readerWrap.offsetWidth; this.readerWrap.style.animation = "";
      this.readerWrap.replaceChildren(...children);
      this.sheet.hidden = true; this.readerWrap.hidden = false;
      this.renderRulers();
      return;
    }

    this.sheet.hidden = false; this.readerWrap.hidden = true;
    if (isSheet) {
      const prev = document.createElement("button"); prev.type = "button"; prev.textContent = "‹"; prev.disabled = this.activeSheet === 0;
      prev.addEventListener("click", () => { this.activeSheet--; this.renderPreview(); });
      const lbl = document.createElement("span"); lbl.textContent = `${sheetObj.tag} (${this.activeSheet + 1}/${sheets.length})`;
      const next = document.createElement("button"); next.type = "button"; next.textContent = "›"; next.disabled = this.activeSheet >= sheets.length - 1;
      next.addEventListener("click", () => { this.activeSheet++; this.renderPreview(); });
      this.sheetNav.replaceChildren(prev, lbl, next);
    } else {
      const lbl = document.createElement("span"); lbl.textContent = `${this.activePage + 1}/${this.pages.length} · ${this.pageLabel(this.activePage)}`;
      const prev = document.createElement("button"); prev.type = "button"; prev.textContent = "‹"; prev.disabled = this.activePage === 0;
      prev.addEventListener("click", () => { this.activePage--; this.activeSlot = 0; this.renderAll(); });
      const next = document.createElement("button"); next.type = "button"; next.textContent = "›"; next.disabled = this.activePage >= this.pages.length - 1;
      next.addEventListener("click", () => { this.activePage++; this.activeSlot = 0; this.renderAll(); });
      this.sheetNav.replaceChildren(prev, lbl, next);
    }

    const { w: pageW, h: pageH } = isSheet ? this.sheetSizeMm() : this.pageSizeMm();
    const bleed = this.bleedMm;
    const slug = this.cropMarks || this.colorBar ? 10 : 0;
    const totalW = pageW + 2 * (bleed + slug);
    const totalH = pageH + 2 * (bleed + slug);
    const baseScale = 640 / Math.max(totalW, totalH);
    const scale = baseScale * this.zoomFactor;
    this.lastScalePxPerMm = scale;
    const px = (mmVal: number) => mmVal * scale;

    this.sheet.style.width = `${px(totalW)}px`; this.sheet.style.height = `${px(totalH)}px`;
    const bleedEl = document.createElement("div"); bleedEl.className = "kr-lay-bleed";
    bleedEl.style.left = `${px(slug)}px`; bleedEl.style.top = `${px(slug)}px`;
    bleedEl.style.width = `${px(pageW + 2 * bleed)}px`; bleedEl.style.height = `${px(pageH + 2 * bleed)}px`;
    bleedEl.style.background = isSheet ? this.paperHex : (this.currentPage()?.paperHex ?? this.paperHex);

    const trimEl = document.createElement("div"); trimEl.className = "kr-lay-trim";
    trimEl.style.left = `${px(slug + bleed)}px`; trimEl.style.top = `${px(slug + bleed)}px`;
    trimEl.style.width = `${px(pageW)}px`; trimEl.style.height = `${px(pageH)}px`;
    trimEl.style.background = isSheet ? this.paperHex : (this.currentPage()?.paperHex ?? this.paperHex);
    this.lastTrimEl = trimEl;

    if (isSheet) {
      const cwPct = 100 / sheetObj.cols; const chPct = 100 / sheetObj.rows;
      for (const pl of sheetObj.placements) {
        const cell = document.createElement("div");
        cell.className = `kr-lay-panel-cell${pl.rot180 ? " is-rot180" : ""}${pl.pageIdx === this.activePage ? " is-active-panel" : ""}`;
        cell.style.left = `${pl.col * cwPct}%`; cell.style.top = `${pl.row * chPct}%`;
        cell.style.width = `${cwPct}%`; cell.style.height = `${chPct}%`;
        const inner = document.createElement("div"); inner.className = "kr-lay-panel-inner";
        const tag = document.createElement("span"); tag.className = "kr-lay-panel-tag";
        if (pl.pageIdx != null && this.pages[pl.pageIdx]) {
          inner.append(this.buildPageContentEl(this.pages[pl.pageIdx]!, pl.pageIdx, false));
          tag.textContent = `${pl.pageIdx + 1} · ${this.pageLabel(pl.pageIdx)}${pl.rot180 ? " ↻" : ""}`;
          cell.addEventListener("click", () => { this.activePage = pl.pageIdx!; this.viewMode = "page"; this.syncViewBtns(); this.renderAll(); });
        } else tag.textContent = t("lay.blank");
        cell.append(inner, tag); trimEl.append(cell);
      }
    } else {
      const page = this.currentPage();
      if (page) trimEl.append(this.buildPageContentEl(page, this.activePage, true));
    }

    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("class", "kr-lay-marks");
    svg.setAttribute("viewBox", `0 0 ${totalW} ${totalH}`);
    const ln = (x1: number, y1: number, x2: number, y2: number, color = "#e5e5e5", sw = "0.35", dash = "") => {
      const l = document.createElementNS(SVG_NS, "line");
      l.setAttribute("x1", String(x1)); l.setAttribute("y1", String(y1));
      l.setAttribute("x2", String(x2)); l.setAttribute("y2", String(y2));
      l.setAttribute("stroke", color); l.setAttribute("stroke-width", sw);
      if (dash) l.setAttribute("stroke-dasharray", dash);
      return l;
    };
    const tx = slug + bleed; const ty = slug + bleed;
    if (isSheet && this.foldGuides) {
      for (let c = 1; c < sheetObj.cols; c++) svg.append(ln(tx + (pageW / sheetObj.cols) * c, ty, tx + (pageW / sheetObj.cols) * c, ty + pageH, "#4fa3e0", "0.55", "2.5 2"));
      for (let r = 1; r < sheetObj.rows; r++) svg.append(ln(tx, ty + (pageH / sheetObj.rows) * r, tx + pageW, ty + (pageH / sheetObj.rows) * r, "#4fa3e0", "0.55", "2.5 2"));
      if (sheetObj.cutSlitMiddle && sheetObj.cols === 4 && sheetObj.rows === 2) {
        const cw = pageW / 4; const my = ty + pageH / 2;
        svg.append(ln(tx + cw, my, tx + cw * 3, my, "#ef4444", "1.1", "3 1.5"));
      }
    }
    if (this.cropMarks) {
      const off = bleed + 1.5; const len = 6;
      for (const [cx, cy, sx, sy] of [[tx, ty, -1, -1], [tx + pageW, ty, 1, -1], [tx, ty + pageH, -1, 1], [tx + pageW, ty + pageH, 1, 1]] as Array<[number, number, number, number]>) {
        svg.append(ln(cx + sx * off, cy, cx + sx * (off + len), cy), ln(cx, cy + sy * off, cx, cy + sy * (off + len)));
      }
      for (const [mx, my] of [[tx + pageW / 2, ty - bleed - 4.5], [tx + pageW / 2, ty + pageH + bleed + 4.5], [tx - bleed - 4.5, ty + pageH / 2], [tx + pageW + bleed + 4.5, ty + pageH / 2]] as Array<[number, number]>) {
        const c = document.createElementNS(SVG_NS, "circle");
        c.setAttribute("cx", String(mx)); c.setAttribute("cy", String(my)); c.setAttribute("r", "1.8");
        c.setAttribute("fill", "none"); c.setAttribute("stroke", "#e5e5e5"); c.setAttribute("stroke-width", "0.3");
        svg.append(c, ln(mx - 2.8, my, mx + 2.8, my), ln(mx, my - 2.8, mx, my + 2.8));
      }
    }
    if (this.colorBar) {
      const colors = ["#00aeef", "#ec008c", "#fff200", "#111111", "#808080", "#cccccc", "#2e3192", "#00a651", "#ed1c24"];
      let bx = tx; const by = totalH - 5.4;
      for (const col of colors) {
        const r = document.createElementNS(SVG_NS, "rect");
        r.setAttribute("x", String(bx)); r.setAttribute("y", String(by)); r.setAttribute("width", "5"); r.setAttribute("height", "3.2"); r.setAttribute("fill", col);
        svg.append(r); bx += 5.8;
      }
    }
    this.sheet.replaceChildren(bleedEl, trimEl, svg);
    requestAnimationFrame(() => this.renderRulers());
  }

  private buildPrintRequest(outputPath: string) {
    const { w: pageW, h: pageH } = this.pageSizeMm();
    const pages: PrintPageInput[] = this.pages.map((p, i) => {
      const slotDefs = this.effectiveSlots(p);
      const slots: PrintSlotInput[] = slotDefs.flatMap((s, idx) => {
        const fid = p.slotFiles[idx]; if (fid == null) return [];
        const meta = p.slotMeta[idx] ?? {};
        return [{
          fileId: fid, xMm: s.x * pageW, yMm: s.y * pageH, wMm: s.w * pageW, hMm: s.h * pageH,
          fit: meta.fit ?? this.fit, zoom: meta.zoom ?? 1, focalX: meta.focalX ?? 0.5, focalY: meta.focalY ?? 0.5,
          rotateDeg: meta.rotateDeg ?? 0, caption: meta.caption ?? "",
          borderMm: meta.borderMm ?? 0, borderHex: meta.borderHex ?? "",
        }];
      });
      const mainBox = this.effectiveMainText(p);
      const extraTexts: PrintTextBlockInput[] = (p.extraTexts ?? []).map((tb) => ({
        xMm: tb.x * pageW, yMm: tb.y * pageH, wMm: tb.w * pageW, text: tb.text,
        fontSizePt: tb.fontSizePt, bold: tb.bold, align: tb.align, colorHex: tb.colorHex ?? "",
      }));
      return {
        label: this.pageLabel(i), title: p.title, subtitle: p.subtitle, body: p.body,
        textXMm: (mainBox?.x ?? 0.08) * pageW, textYMm: (mainBox?.y ?? 0.8) * pageH, textWMm: (mainBox?.w ?? 0.84) * pageW,
        paperHex: p.paperHex ?? "", textAlign: p.textAlign ?? "left", textFontScale: p.textFontScale ?? 1,
        extraTexts, slots,
      };
    });
    return {
      outputPath, pageWMm: pageW, pageHMm: pageH, bleedMm: this.bleedMm,
      cropMarks: this.cropMarks, colorBar: this.colorBar, foldGuides: this.foldGuides,
      colorMode: this.colorMode, imposition: this.imposition, paperHex: this.paperHex,
      fontFamily: this.fontFamily, styleKind: this.styleKind, grayscale: this.grayscale,
      textColorHex: this.textColorHex, accentHex: this.accentHex, targetDpi: this.targetDpi,
      jpegQuality: this.jpegQuality, marginMm: this.marginMm, gutterMm: this.gutterMm,
      pageNumbers: this.pageNumbers, pageNumberPos: this.pageNumberPos,
      skipCoverNumbers: this.skipCoverNumbers, runningHeader: this.runningHeader,
      runningFooter: this.runningFooter,
      qrEnabled: this.qrEnabled, qrUrl: this.qrUrl, qrPosition: this.qrPosition,
      qrSizeMm: this.qrSizeMm, qrWhiteBg: this.qrWhiteBg, qrOnTop: this.qrOnTop,
      outputSharpening: this.outputSharpening,
      pages,
    };
  }

  private async buildRenderedLayoutPayload(
    req: PrintLayoutRequest,
    mode: "export_pdf" | "open_pdf" | "print",
    printer: string | null,
    borderless: boolean,
    copies: number,
  ): Promise<Uint8Array> {
    const uniqueIds = new Set<number>();
    for (const pg of req.pages) {
      for (const sl of pg.slots) uniqueIds.add(sl.fileId);
    }

    const luts = new LutStore(api);
    const limit = Math.min(MAX_EXPORT_SIZE, gpuMaxTextureSize());
    const renderMax = Math.min(2400, limit);
    const imagesMeta: Array<{ fileId: number; width: number; height: number; byteLen: number }> = [];
    const rgbChunks: Uint8Array[] = [];

    for (const fid of uniqueIds) {
      const file = this.poolMap.get(fid);
      if (!file) continue;
      try {
        const json = await api.loadEdits(fid);
        const settings = json ? fromSidecar(json) : cloneDefaults();
        const img = parsePreview(
          await api.loadExportSource(fid, renderMax, settings.rawHighlight, settings.rawWhiteBalance),
        );
        let lut: { id: string; data: Awaited<ReturnType<LutStore["get"]>> } | null = null;
        if (settings.lut) {
          lut = { id: settings.lut, data: await luts.get(settings.lut) };
        }
        const imgLong = Math.max(img.width, img.height);
        const srcLong = Math.max(file.width ?? 0, file.height ?? 0, imgLong);
        const previewLong = Math.max(1, Math.min(PREVIEW_SIZE, limit, srcLong));
        const pixelScale = imgLong / previewLong;
        const input: RenderInput = {
          settings,
          sourceIsRaw: img.sourceIsRaw,
          grainSeed: grainSeedFor(file.folder ? `${file.folder}/${file.fileName}` : file.fileName),
          grainCoordScale: 1 / pixelScale,
          pixelScale,
          geometry: geometryFor(settings, img.width, img.height),
        };
        const rendered = await renderToBody(STAGES, img, input, {
          header: {},
          wantBits: 8,
          lut,
          onProgress: () => {},
          isCancelled: () => false,
        });
        const oldLen = new DataView(rendered.body.buffer, rendered.body.byteOffset, 4).getUint32(0, true);
        const rgb = rendered.body.subarray(4 + oldLen);
        imagesMeta.push({ fileId: fid, width: rendered.width, height: rendered.height, byteLen: rgb.length });
        rgbChunks.push(rgb);
      } catch {
        // fallback to Rust decode if WebGL render fails for an item
      }
    }

    const header = { req, mode, printer, borderless, copies, imagesMeta };
    const hdrBytes = new TextEncoder().encode(JSON.stringify(header));
    const totalPixels = rgbChunks.reduce((s, c) => s + c.length, 0);
    const out = new Uint8Array(4 + hdrBytes.length + totalPixels);
    new DataView(out.buffer).setUint32(0, hdrBytes.length, true);
    out.set(hdrBytes, 4);
    let off = 4 + hdrBytes.length;
    for (const chunk of rgbChunks) {
      out.set(chunk, off);
      off += chunk.length;
    }
    return out;
  }

  private async printDirect(): Promise<void> {
    const en = getLocale() === "en";
    const info = await listPrinters().catch(() => ({ printers: [], defaultPrinter: null, schedulerRunning: false, platform: "linux" }));

    const modal = document.createElement("dialog");
    modal.className = "kr-print-dialog";
    modal.style.width = "min(440px, 94vw)";
    const form = document.createElement("form");
    form.className = "kr-print-form";
    form.method = "dialog";

    const head = document.createElement("div");
    head.className = "kr-print-head";
    const h2 = document.createElement("h2");
    h2.textContent = en ? "Layout Print Settings" : "Utskriftsinnstillinger for Layout";
    head.append(h2);

    const body = document.createElement("div");
    body.style.cssText = "padding:14px 18px;display:flex;flex-direction:column;gap:10px;";

    const mkField = (label: string, ctrl: HTMLElement) => {
      const f = document.createElement("div");
      f.className = "kr-print-field";
      const l = document.createElement("label");
      l.textContent = label;
      f.append(l, ctrl);
      return f;
    };

    const printerSel = document.createElement("select");
    if (info.printers.length === 0) {
      printerSel.append(new Option(en ? "No printer found (use Open PDF)" : "Ingen skriver funnet (bruk Åpne PDF)", ""));
    } else {
      for (const p of info.printers) {
        const tag = p.isSelphy ? " · SELPHY" : p.isDefault ? (en ? " · Default" : " · Standard") : "";
        printerSel.append(new Option(`${p.name}${tag}`, p.name));
      }
      const pref = info.printers.find((p) => p.isSelphy)?.name ?? info.defaultPrinter ?? info.printers[0]?.name ?? "";
      printerSel.value = pref;
    }

    const borderlessCb = document.createElement("input");
    borderlessCb.type = "checkbox";
    borderlessCb.checked = true;
    const borderlessLbl = document.createElement("label");
    borderlessLbl.className = "kr-print-check";
    borderlessLbl.append(borderlessCb, document.createTextNode(en ? "Borderless print (no white edges / marks)" : "Kantløs utskrift (Borderless, uten marger/merker)"));

    const colorSel = document.createElement("select");
    colorSel.append(
      new Option(en ? "RGB (Photo / SELPHY — recommended)" : "RGB (Foto / SELPHY — anbefalt)", "rgb"),
      new Option("CMYK (Trykk)", "cmyk"),
    );
    colorSel.value = "rgb";

    const dpiSel = document.createElement("select");
    dpiSel.append(new Option("300 DPI (SELPHY / Foto)", "300"), new Option("600 DPI", "600"));
    dpiSel.value = "300";

    const copiesIn = document.createElement("input");
    copiesIn.type = "number";
    copiesIn.min = "1";
    copiesIn.max = "99";
    copiesIn.value = "1";

    const errEl = document.createElement("div");
    errEl.className = "kr-print-error";
    errEl.hidden = true;

    body.append(
      mkField(en ? "Printer" : "Skriver", printerSel),
      borderlessLbl,
      mkField(en ? "Color mode" : "Fargemodus", colorSel),
      mkField(en ? "Resolution" : "Oppløsning", dpiSel),
      mkField(en ? "Copies" : "Antall kopier", copiesIn),
      errEl,
    );

    const foot = document.createElement("div");
    foot.className = "kr-print-foot";
    const openBtn = document.createElement("button");
    openBtn.type = "button";
    openBtn.className = "small";
    openBtn.textContent = en ? "Open print PDF" : "Åpne utskrifts-PDF";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "small";
    closeBtn.textContent = en ? "Close" : "Lukk";
    const goBtn = document.createElement("button");
    goBtn.type = "submit";
    goBtn.className = "primary";
    goBtn.textContent = en ? "Print" : "Skriv ut";
    goBtn.disabled = info.printers.length === 0;
    const right = document.createElement("div");
    right.className = "kr-print-foot-right";
    right.append(closeBtn, goBtn);
    foot.append(openBtn, right);

    form.append(head, body, foot);
    modal.append(form);
    this.dialog.append(modal);
    modal.showModal();

    const runLayoutPrint = async (mode: "print" | "open_pdf") => {
      goBtn.disabled = true;
      openBtn.disabled = true;
      closeBtn.disabled = true;
      errEl.hidden = true;
      this.statusEl.textContent = en ? "Rendering edited photos for print…" : "Rendrer redigerte bilder for utskrift…";
      try {
        const req = this.buildPrintRequest("");
        req.colorMode = colorSel.value as "rgb" | "cmyk";
        req.targetDpi = Number(dpiSel.value) || 300;
        const borderless = borderlessCb.checked;
        if (borderless) {
          req.bleedMm = 0;
          req.marginMm = 0;
          req.cropMarks = false;
          req.colorBar = false;
          req.foldGuides = false;
        }
        const copies = Math.min(99, Math.max(1, Math.round(Number(copiesIn.value) || 1)));
        const payload = await this.buildRenderedLayoutPayload(req, mode, printerSel.value || null, borderless, copies);
        const res = await layoutPdfWithPixels(payload);
        const statusMsg = mode === "print" ? `${printerSel.value}: ${res}` : (en ? "Opened print PDF." : "Åpnet utskrifts-PDF.");
        this.statusEl.textContent = statusMsg;
        this.host.status(statusMsg);
        modal.close();
      } catch (err) {
        errEl.hidden = false;
        errEl.textContent = String(err);
      } finally {
        goBtn.disabled = info.printers.length === 0;
        openBtn.disabled = false;
        closeBtn.disabled = false;
      }
    };

    closeBtn.addEventListener("click", () => modal.close());
    openBtn.addEventListener("click", () => { void runLayoutPrint("open_pdf"); });
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void runLayoutPrint("print");
    });
    modal.addEventListener("close", () => modal.remove());
  }

  private async exportPdf(): Promise<void> {
    const out = await saveDialog({
      title: t("lay.exportPdf"),
      defaultPath: `skimre-${this.imposition}-${this.paper.id}-${this.colorMode}-${this.targetDpi}dpi.pdf`,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (!out) return;
    const req = this.buildPrintRequest(out);
    this.exportBtn.disabled = true;
    this.statusEl.textContent = t("lay.exporting");
    this.dialog.setAttribute("aria-busy", "true");
    const pdfProg = document.createElement("progress");
    pdfProg.style.width = "120px";
    pdfProg.style.verticalAlign = "middle";
    pdfProg.style.marginLeft = "8px";
    this.statusEl.after(pdfProg);
    try {
      const payload = await this.buildRenderedLayoutPayload(req, "export_pdf", null, false, 1);
      const saved = await layoutPdfWithPixels(payload);
      this.statusEl.textContent = t("lay.exported", { path: saved });
      this.host.status(t("lay.exported", { path: saved }));
    } catch (err) {
      this.statusEl.textContent = t("lay.exportErr", { err: String(err) });
      this.host.status(t("lay.exportErr", { err: String(err) }), true);
    } finally {
      pdfProg.remove();
      this.dialog.removeAttribute("aria-busy");
      this.exportBtn.disabled = false;
    }
  }
}
