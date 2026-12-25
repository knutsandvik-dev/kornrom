// Blog, Print Layout & Multi-page Zine Module — Interactive Canvas with drag/resize photo frames,
// inline-editable freeform text blocks, smart snap guides, grid overlay, Z-order, exact mm inspector,
// project save/load, undo/redo, CMYK/RGB, bleed, crop/reg marks, fold imposition, pagination & PDF export.
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  exportPrintLayoutPdf,
  loadLayoutProject,
  saveLayoutProject,
  thumbUrl,
  type FileEntry,
  type PrintFontFamily,
  type PrintImposition,
  type PrintPageInput,
  type PrintPageNumPos,
  type PrintSlotInput,
  type PrintStyleKind,
  type PrintTextBlockInput,
} from "../api";
import { t } from "../i18n";
import { createHelpBadge } from "../ui/helpDialog";
import { PUBLICATION_PRESETS, type PageTemplateId, type PublicationPreset } from "./layoutPresets";
import "./layoutModule.css";

type TemplateId = PageTemplateId;
type TextAlign = "left" | "center" | "right";
type SelectionKind = "slot" | "mainText" | "extraText";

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
  { id: "13x18", label: "13×18 cm", wMm: 130, hMm: 180 },
  { id: "15x15", label: "15×15 cm (kvadrat)", wMm: 150, hMm: 150 },
  { id: "20x30", label: "20×30 cm", wMm: 200, hMm: 300 },
  { id: "21x21", label: "21×21 cm (kvadrat)", wMm: 210, hMm: 210 },
  { id: "30x40", label: "30×40 cm", wMm: 300, hMm: 400 },
  { id: "40x50", label: "40×50 cm", wMm: 400, hMm: 500 },
  { id: "custom", label: "Egendefinert (mm)", wMm: 210, hMm: 297 },
] as const;

interface SlotDef { x: number; y: number; w: number; h: number } // normalized 0..1 of trim page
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
  paperHex?: string; // per-page background override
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

function templateSpec(id: TemplateId): { slots: SlotDef[]; text: TextDef | null } {
  switch (id) {
    case "cover":
      return {
        slots: [{ x: 0.08, y: 0.08, w: 0.84, h: 0.62 }],
        text: { x: 0.08, y: 0.74, w: 0.84 },
      };
    case "back":
      return {
        slots: [{ x: 0.25, y: 0.14, w: 0.5, h: 0.42 }],
        text: { x: 0.12, y: 0.62, w: 0.76 },
      };
    case "full":
      return { slots: [{ x: 0, y: 0, w: 1, h: 1 }], text: null };
    case "art":
      return {
        slots: [{ x: 0.1, y: 0.08, w: 0.8, h: 0.68 }],
        text: { x: 0.1, y: 0.8, w: 0.8 },
      };
    case "diptych":
      return {
        slots: [
          { x: 0.06, y: 0.14, w: 0.42, h: 0.62 },
          { x: 0.52, y: 0.14, w: 0.42, h: 0.62 },
        ],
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
          { x: 0.06, y: 0.06, w: 0.42, h: 0.36 },
          { x: 0.52, y: 0.06, w: 0.42, h: 0.36 },
          { x: 0.06, y: 0.45, w: 0.42, h: 0.36 },
          { x: 0.52, y: 0.45, w: 0.42, h: 0.36 },
        ],
        text: { x: 0.06, y: 0.84, w: 0.88 },
      };
    case "text":
      return {
        slots: [],
        text: { x: 0.1, y: 0.14, w: 0.8 },
      };
    case "blog":
      return {
        slots: [
          { x: 0.06, y: 0.06, w: 0.88, h: 0.4 },
          { x: 0.06, y: 0.74, w: 0.42, h: 0.2 },
          { x: 0.52, y: 0.74, w: 0.42, h: 0.2 },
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
        cols: 4,
        rows: 2,
        tag: t("lay.imp.mini8"),
        cutSlitMiddle: true,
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
          cols: 2,
          rows: 1,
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
          cols: 2,
          rows: 1,
          tag: t("lay.spreadN", { n: s + 1 }),
          cutSlitMiddle: false,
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
            cols: 3,
            rows: 1,
            tag: t("lay.trifoldOuter"),
            cutSlitMiddle: false,
            placements: [
              { pageIdx: p(4), col: 0, row: 0, rot180: false },
              { pageIdx: p(5), col: 1, row: 0, rot180: false },
              { pageIdx: p(0), col: 2, row: 0, rot180: false },
            ],
          },
          {
            cols: 3,
            rows: 1,
            tag: t("lay.trifoldInner"),
            cutSlitMiddle: false,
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
        cols: 3,
        rows: 1,
        tag: t("lay.spreadN", { n: g + 1 }),
        cutSlitMiddle: false,
        placements: [
          { pageIdx: p(g * 3), col: 0, row: 0, rot180: false },
          { pageIdx: p(g * 3 + 1), col: 1, row: 0, rot180: false },
          { pageIdx: p(g * 3 + 2), col: 2, row: 0, rot180: false },
        ],
      }));
    }
    default:
      return Array.from({ length: count }, (_, i) => ({
        cols: 1,
        rows: 1,
        tag: t("lay.pageN", { i: i + 1, n: count }),
        cutSlitMiddle: false,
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
  private readonly stage = document.createElement("div");
  private readonly canvasBar = document.createElement("div");
  private readonly gridBtn = document.createElement("button");
  private readonly snapBtn = document.createElement("button");
  private readonly sheetNav = document.createElement("div");
  private readonly sheet = document.createElement("div");
  private readonly preflight = document.createElement("div");
  private readonly foldNote = document.createElement("div");
  private readonly presetsBar = document.createElement("div");
  private readonly pagesList = document.createElement("div");
  private readonly poolGrid = document.createElement("div");
  private readonly statusEl = document.createElement("p");

  private readonly undoBtn = document.createElement("button");
  private readonly redoBtn = document.createElement("button");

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

  // Per-slot inspector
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
  private readonly slotCapIn = document.createElement("input");

  // Extra freeform text inspector
  private readonly textInspector = document.createElement("div");
  private readonly extTextIn = document.createElement("textarea");
  private readonly extSizeIn = document.createElement("input");
  private readonly extBoldCb = document.createElement("input");
  private readonly extAlignSel = document.createElement("select");
  private readonly extColorIn = document.createElement("input");
  private readonly extXIn = document.createElement("input");
  private readonly extYIn = document.createElement("input");
  private readonly extWIn = document.createElement("input");

  private readonly viewPageBtn = document.createElement("button");
  private readonly viewSheetBtn = document.createElement("button");
  private readonly viewFlipBtn = document.createElement("button");
  private readonly readerWrap = document.createElement("div");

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
  private gutterMm = 4;
  private targetDpi = 200;
  private jpegQuality = 90;
  private cropMarks = true;
  private colorBar = true;
  private foldGuides = true;
  private showSafe = true;
  private gridDivisions = 0; // 0 | 8 | 12
  private snapEnabled = true;
  private fit: "cover" | "contain" = "cover";
  private pageNumbers = true;
  private pageNumberPos: PrintPageNumPos = "outer_bottom";
  private skipCoverNumbers = true;
  private runningHeader = "";
  private runningFooter = "";
  private viewMode: "page" | "sheet" | "flip" = "page";
  private activeSpread = 0;

  private pool: FileEntry[] = [];
  private poolLimit = 120;
  private pages: PageState[] = [];
  private activePage = 0;
  private activeSlot = 0;
  private selectionKind: SelectionKind = "slot";
  private activeExtraTextIdx = 0;
  private editingInlineExtraIdx: number | null = null;
  private editingInlineMain = false;
  private activeSheet = 0;
  private draggedFileId: number | null = null;
  private exportBtn!: HTMLButtonElement;

  private undoStack: string[] = [];
  private redoStack: string[] = [];

  constructor(private readonly host: LayoutHost) {
    this.dialog.className = "kr-layout-dlg";
    this.dialog.setAttribute("aria-label", t("lay.title"));

    const shell = document.createElement("div");
    shell.className = "kr-layout-shell";

    // Header
    const head = document.createElement("div");
    head.className = "kr-layout-head";
    const h2 = document.createElement("h2");
    h2.textContent = t("lay.title");

    const headMid = document.createElement("div");
    headMid.className = "kr-layout-head-mid";
    this.viewPageBtn.type = "button";
    this.viewSheetBtn.type = "button";
    this.viewFlipBtn.type = "button";
    this.viewPageBtn.textContent = t("lay.viewPage");
    this.viewSheetBtn.textContent = t("lay.viewSheet");
    this.viewFlipBtn.textContent = t("lay.viewFlip");
    this.viewPageBtn.addEventListener("click", () => { this.viewMode = "page"; this.syncViewBtns(); this.renderAll(); });
    this.viewSheetBtn.addEventListener("click", () => { this.viewMode = "sheet"; this.syncViewBtns(); this.renderAll(); });
    this.viewFlipBtn.addEventListener("click", () => { this.viewMode = "flip"; this.activeSpread = 0; this.syncViewBtns(); this.renderAll(); });
    headMid.append(this.viewPageBtn, this.viewSheetBtn, this.viewFlipBtn);

    const headTools = document.createElement("div");
    headTools.className = "kr-lay-head-tools";
    this.undoBtn.type = "button"; this.undoBtn.className = "kr-lay-btn"; this.undoBtn.textContent = "↶";
    this.undoBtn.title = `${t("lay.undo")} (Ctrl+Z)`;
    this.undoBtn.addEventListener("click", () => this.undo());
    this.redoBtn.type = "button"; this.redoBtn.className = "kr-lay-btn"; this.redoBtn.textContent = "↷";
    this.redoBtn.title = `${t("lay.redo")} (Ctrl+Shift+Z)`;
    this.redoBtn.addEventListener("click", () => this.redo());
    const loadBtn = document.createElement("button");
    loadBtn.type = "button"; loadBtn.className = "kr-lay-btn"; loadBtn.textContent = t("lay.loadProj");
    loadBtn.addEventListener("click", () => { void this.loadProject(); });
    const saveBtn = document.createElement("button");
    saveBtn.type = "button"; saveBtn.className = "kr-lay-btn"; saveBtn.textContent = t("lay.saveProj");
    saveBtn.addEventListener("click", () => { void this.saveProject(); });
    const closeTop = document.createElement("button");
    closeTop.type = "button"; closeTop.className = "kr-lay-btn"; closeTop.textContent = t("action.cancel");
    closeTop.addEventListener("click", () => this.close());
    headTools.append(this.undoBtn, this.redoBtn, loadBtn, saveBtn, createHelpBadge("layout"), closeTop);
    head.append(h2, headMid, headTools);

    const main = document.createElement("div");
    main.className = "kr-layout-main";

    // LEFT SIDEBAR
    const side = document.createElement("aside");
    side.className = "kr-layout-side";

    const impLbl = document.createElement("label");
    impLbl.textContent = t("lay.imposition");
    this.impSel.append(
      new Option(t("lay.imp.single"), "single"),
      new Option(t("lay.imp.booklet"), "booklet"),
      new Option(t("lay.imp.mini8"), "mini_zine_8"),
      new Option(t("lay.imp.trifold"), "trifold"),
      new Option(t("lay.imp.half"), "half_fold"),
    );
    this.impSel.addEventListener("change", () => {
      this.pushUndo();
      this.imposition = this.impSel.value as PrintImposition;
      this.activeSheet = 0;
      if (this.imposition !== "single") { this.viewMode = "sheet"; this.syncViewBtns(); }
      this.renderAll();
    });
    impLbl.append(this.impSel);

    const paperLbl = document.createElement("label");
    paperLbl.textContent = t("lay.paper");
    for (const p of PAPERS) {
      this.paperSel.append(new Option(p.id === "custom" ? t("lay.customSize") : p.label, p.id));
    }
    this.paperSel.addEventListener("change", () => {
      this.pushUndo();
      this.paper = PAPERS.find((p) => p.id === this.paperSel.value) ?? PAPERS[0]!;
      this.renderAll();
    });
    paperLbl.append(this.paperSel);

    this.customSizeRow.className = "kr-lay-pair";
    const cwLbl = document.createElement("label"); cwLbl.textContent = t("lay.widthMm");
    this.customWIn.type = "number"; this.customWIn.min = "50"; this.customWIn.max = "600";
    this.customWIn.addEventListener("change", () => {
      this.pushUndo();
      this.customWMm = clamp(Number(this.customWIn.value) || 210, 50, 600);
      this.renderAll();
    });
    cwLbl.append(this.customWIn);
    const chLbl = document.createElement("label"); chLbl.textContent = t("lay.heightMm");
    this.customHIn.type = "number"; this.customHIn.min = "50"; this.customHIn.max = "600";
    this.customHIn.addEventListener("change", () => {
      this.pushUndo();
      this.customHMm = clamp(Number(this.customHIn.value) || 297, 50, 600);
      this.renderAll();
    });
    chLbl.append(this.customHIn);
    this.customSizeRow.append(cwLbl, chLbl);

    const oriRow = document.createElement("div");
    oriRow.className = "kr-layout-row";
    this.portBtn.type = "button"; this.landBtn.type = "button";
    this.portBtn.textContent = t("lay.portrait"); this.landBtn.textContent = t("lay.landscape");
    this.portBtn.addEventListener("click", () => { this.pushUndo(); this.landscape = false; this.renderAll(); });
    this.landBtn.addEventListener("click", () => { this.pushUndo(); this.landscape = true; this.renderAll(); });
    oriRow.append(this.portBtn, this.landBtn);

    const tplLbl = document.createElement("label");
    tplLbl.textContent = t("lay.template");
    const tplItems: Array<[TemplateId, string]> = [
      ["cover", t("lay.tpl.cover")],
      ["back", t("lay.tpl.back")],
      ["blog", t("lay.tpl.blog")],
      ["art", t("lay.tpl.art")],
      ["full", t("lay.tpl.full")],
      ["diptych", t("lay.tpl.diptych")],
      ["triptych", t("lay.tpl.triptych")],
      ["grid2x2", t("lay.tpl.grid2x2")],
      ["text", t("lay.tpl.text")],
    ];
    for (const [id, name] of tplItems) this.tplSel.append(new Option(name, id));
    this.tplSel.addEventListener("change", () => {
      const page = this.currentPage();
      if (!page) return;
      this.pushUndo();
      const prev = page.slotFiles.filter((x): x is number => x != null);
      const prevMeta = [...page.slotMeta];
      page.template = this.tplSel.value as TemplateId;
      delete page.customSlots;
      delete page.textBox;
      const spec = templateSpec(page.template);
      page.slotFiles = spec.slots.map((_, i) => prev[i] ?? this.pool[i % Math.max(1, this.pool.length)]?.id ?? null);
      page.slotMeta = spec.slots.map((_, i) => prevMeta[i] ? { ...prevMeta[i] } : {});
      this.activeSlot = 0;
      this.selectionKind = spec.slots.length ? "slot" : "mainText";
      this.renderAll();
    });
    tplLbl.append(this.tplSel);

    // Per-page background override
    const pageBgRow = document.createElement("div");
    pageBgRow.className = "kr-lay-bg-row";
    const bgLbl = document.createElement("span");
    bgLbl.textContent = t("lay.pageBg");
    this.pageBgIn.type = "color";
    this.pageBgIn.addEventListener("input", () => {
      const pg = this.currentPage();
      if (!pg) return;
      pg.paperHex = this.pageBgIn.value;
      this.renderPreview();
      this.renderPagesList();
    });
    const bgReset = document.createElement("button");
    bgReset.type = "button";
    bgReset.className = "kr-lay-btn";
    bgReset.style.cssText = "padding:3px 7px;font-size:10px;";
    bgReset.textContent = t("lay.pageBgReset");
    bgReset.addEventListener("click", () => {
      const pg = this.currentPage();
      if (!pg) return;
      this.pushUndo();
      delete pg.paperHex;
      this.renderAll();
    });
    pageBgRow.append(bgLbl, this.pageBgIn, bgReset);

    // Per-slot inspector (with exact mm + alignment + z-order + border + framing)
    this.slotInspector.className = "kr-lay-slot-inspector";
    this.slotInspTitle.className = "kr-lay-sec-title";

    const slotMm = document.createElement("div");
    slotMm.className = "kr-lay-mm4";
    const mkMm = (lbl: string, input: HTMLInputElement, onChange: () => void) => {
      const l = document.createElement("label");
      const s = document.createElement("span"); s.textContent = lbl;
      input.type = "number"; input.step = "1";
      input.addEventListener("change", onChange);
      l.append(s, input);
      return l;
    };
    const commitSlotMm = () => {
      const pg = this.currentPage();
      if (!pg) return;
      const slots = this.ensureMutableSlots(pg);
      const sl = slots[this.activeSlot];
      if (!sl) return;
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

    const alignRow = document.createElement("div");
    alignRow.className = "kr-layout-row";
    const mkMiniBtn = (txt: string, fn: () => void) => {
      const b = document.createElement("button");
      b.type = "button"; b.textContent = txt;
      b.addEventListener("click", fn);
      return b;
    };
    alignRow.append(
      mkMiniBtn(t("lay.fitMargins"), () => this.applySlotPreset("margins")),
      mkMiniBtn(t("lay.fillPage"), () => this.applySlotPreset("full")),
      mkMiniBtn(t("lay.bringFront"), () => this.reorderActiveSlot(1)),
      mkMiniBtn(t("lay.sendBack"), () => this.reorderActiveSlot(-1)),
    );

    const sFitLbl = document.createElement("label");
    sFitLbl.textContent = t("lay.slotFit");
    this.slotFitSel.append(
      new Option(t("lay.slotFitDefault"), ""),
      new Option(t("lay.fitCover"), "cover"),
      new Option(t("lay.fitContain"), "contain"),
    );
    this.slotFitSel.addEventListener("change", () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      this.pushUndo();
      meta.fit = this.slotFitSel.value === "cover" || this.slotFitSel.value === "contain"
        ? this.slotFitSel.value : undefined;
      this.renderPreview();
    });
    sFitLbl.append(this.slotFitSel);

    const mkSlider = (
      label: string,
      input: HTMLInputElement,
      valEl: HTMLSpanElement,
      min: number, max: number, step: number,
      onInput: () => void,
    ) => {
      const row = document.createElement("div");
      row.className = "kr-lay-slider-row";
      const sp = document.createElement("span"); sp.textContent = label;
      input.type = "range"; input.min = String(min); input.max = String(max); input.step = String(step);
      input.addEventListener("input", onInput);
      row.append(sp, input, valEl);
      return row;
    };

    const zoomRow = mkSlider(t("lay.slotZoom"), this.slotZoomIn, this.slotZoomVal, 1, 3, 0.05, () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      meta.zoom = Number(this.slotZoomIn.value);
      this.slotZoomVal.textContent = `${meta.zoom.toFixed(1)}×`;
      this.renderPreview();
    });
    const fxRow = mkSlider(t("lay.slotFocalX"), this.slotFxIn, this.slotFxVal, 0, 100, 1, () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      meta.focalX = Number(this.slotFxIn.value) / 100;
      this.slotFxVal.textContent = `${Math.round(meta.focalX * 100)}%`;
      this.renderPreview();
    });
    const fyRow = mkSlider(t("lay.slotFocalY"), this.slotFyIn, this.slotFyVal, 0, 100, 1, () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      meta.focalY = Number(this.slotFyIn.value) / 100;
      this.slotFyVal.textContent = `${Math.round(meta.focalY * 100)}%`;
      this.renderPreview();
    });

    const borderRow = document.createElement("div");
    borderRow.className = "kr-lay-bg-row";
    const bdLbl = document.createElement("span"); bdLbl.textContent = t("lay.borderMm");
    this.slotBorderIn.type = "number"; this.slotBorderIn.min = "0"; this.slotBorderIn.max = "8"; this.slotBorderIn.step = "0.5";
    this.slotBorderIn.style.width = "54px";
    this.slotBorderIn.addEventListener("change", () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      this.pushUndo();
      meta.borderMm = clamp(Number(this.slotBorderIn.value) || 0, 0, 8);
      this.renderPreview();
    });
    this.slotBorderColIn.type = "color";
    this.slotBorderColIn.addEventListener("input", () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      meta.borderHex = this.slotBorderColIn.value;
      this.renderPreview();
    });
    borderRow.append(bdLbl, this.slotBorderIn, this.slotBorderColIn);

    const slotBtns = document.createElement("div");
    slotBtns.className = "kr-layout-row";
    slotBtns.style.flexWrap = "wrap";
    slotBtns.append(
      mkMiniBtn(t("lay.slotRotate"), () => {
        const meta = this.ensureActiveSlotMeta();
        if (!meta) return;
        this.pushUndo();
        meta.rotateDeg = ((meta.rotateDeg ?? 0) + 90) % 360;
        this.renderPreview();
      }),
      mkMiniBtn(t("lay.slotSwap"), () => this.swapActiveSlotNext()),
      mkMiniBtn(t("lay.slotClear"), () => {
        const p = this.currentPage();
        if (!p || this.activeSlot >= p.slotFiles.length) return;
        this.pushUndo();
        p.slotFiles[this.activeSlot] = null;
        p.slotMeta[this.activeSlot] = {};
        this.renderAll();
      }),
      mkMiniBtn(t("lay.deleteFrame"), () => this.deleteActiveSlot()),
    );

    const sCapLbl = document.createElement("label");
    sCapLbl.textContent = t("lay.slotCaption");
    this.slotCapIn.type = "text"; this.slotCapIn.placeholder = t("lay.slotCaptionPh");
    this.slotCapIn.addEventListener("input", () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      meta.caption = this.slotCapIn.value;
      this.renderPreview();
    });
    sCapLbl.append(this.slotCapIn);

    this.slotInspector.append(this.slotInspTitle, slotMm, alignRow, sFitLbl, zoomRow, fxRow, fyRow, borderRow, sCapLbl, slotBtns);

    // Extra freeform text block inspector
    this.textInspector.className = "kr-lay-slot-inspector";
    const extHead = document.createElement("div");
    extHead.className = "kr-lay-sec-title";
    extHead.textContent = t("lay.textInspector");

    this.extTextIn.rows = 3;
    this.extTextIn.addEventListener("input", () => {
      const tb = this.currentExtraText();
      if (!tb) return;
      tb.text = this.extTextIn.value;
      this.renderPreview();
    });

    const extStyleRow = document.createElement("div");
    extStyleRow.className = "kr-lay-pair";
    const eszLbl = document.createElement("label"); eszLbl.textContent = t("lay.textSizePt");
    this.extSizeIn.type = "number"; this.extSizeIn.min = "6"; this.extSizeIn.max = "96";
    this.extSizeIn.addEventListener("change", () => {
      const tb = this.currentExtraText();
      if (!tb) return;
      this.pushUndo();
      tb.fontSizePt = clamp(Number(this.extSizeIn.value) || 12, 6, 96);
      this.renderPreview();
    });
    eszLbl.append(this.extSizeIn);
    const ealLbl = document.createElement("label"); ealLbl.textContent = t("lay.alignLeft");
    this.extAlignSel.append(
      new Option(t("lay.alignLeft"), "left"),
      new Option(t("lay.alignCenter"), "center"),
      new Option(t("lay.alignRight"), "right"),
    );
    this.extAlignSel.addEventListener("change", () => {
      const tb = this.currentExtraText();
      if (!tb) return;
      this.pushUndo();
      tb.align = this.extAlignSel.value as TextAlign;
      this.renderPreview();
    });
    ealLbl.append(this.extAlignSel);
    extStyleRow.append(eszLbl, ealLbl);

    const extOptRow = document.createElement("div");
    extOptRow.className = "kr-lay-bg-row";
    const boldLbl = document.createElement("label"); boldLbl.className = "kr-lay-check";
    this.extBoldCb.type = "checkbox";
    this.extBoldCb.addEventListener("change", () => {
      const tb = this.currentExtraText();
      if (!tb) return;
      this.pushUndo();
      tb.bold = this.extBoldCb.checked;
      this.renderPreview();
    });
    boldLbl.append(this.extBoldCb, document.createTextNode(t("lay.textBold")));
    this.extColorIn.type = "color";
    this.extColorIn.title = t("lay.textColor");
    this.extColorIn.addEventListener("input", () => {
      const tb = this.currentExtraText();
      if (!tb) return;
      tb.colorHex = this.extColorIn.value;
      this.renderPreview();
    });
    const delExtBtn = mkMiniBtn(t("lay.deleteText"), () => this.deleteActiveExtraText());
    delExtBtn.className = "kr-lay-btn";
    delExtBtn.style.cssText = "padding:3px 7px;font-size:10px;";
    extOptRow.append(boldLbl, this.extColorIn, delExtBtn);

    const extMm = document.createElement("div");
    extMm.className = "kr-lay-mm4";
    const commitExtMm = () => {
      const tb = this.currentExtraText();
      if (!tb) return;
      const sz = this.pageSizeMm();
      this.pushUndo();
      tb.x = clamp((Number(this.extXIn.value) || 0) / sz.w, 0, 0.94);
      tb.y = clamp((Number(this.extYIn.value) || 0) / sz.h, 0, 0.94);
      tb.w = clamp((Number(this.extWIn.value) || 60) / sz.w, 0.08, 1);
      this.renderPreview();
    };
    extMm.append(
      mkMm("X mm", this.extXIn, commitExtMm),
      mkMm("Y mm", this.extYIn, commitExtMm),
      mkMm("B mm", this.extWIn, commitExtMm),
    );
    this.textInspector.append(extHead, this.extTextIn, extStyleRow, extOptRow, extMm);

    // Main page text controls
    const txtHead = document.createElement("div");
    txtHead.className = "kr-lay-sec-title";
    txtHead.textContent = t("lay.pageText");

    const mainTextOpts = document.createElement("div");
    mainTextOpts.className = "kr-lay-pair";
    const maLbl = document.createElement("label"); maLbl.textContent = t("lay.mainTextPos");
    this.mainAlignSel.append(
      new Option(t("lay.alignLeft"), "left"),
      new Option(t("lay.alignCenter"), "center"),
      new Option(t("lay.alignRight"), "right"),
    );
    this.mainAlignSel.addEventListener("change", () => {
      const p = this.currentPage();
      if (!p) return;
      this.pushUndo();
      p.textAlign = this.mainAlignSel.value as TextAlign;
      this.renderPreview();
    });
    maLbl.append(this.mainAlignSel);
    const msRow = mkSlider(t("lay.textScale"), this.mainScaleIn, this.mainScaleVal, 0.6, 2.0, 0.05, () => {
      const p = this.currentPage();
      if (!p) return;
      p.textFontScale = Number(this.mainScaleIn.value) || 1;
      this.mainScaleVal.textContent = `${Math.round(p.textFontScale * 100)}%`;
      this.renderPreview();
    });
    mainTextOpts.append(maLbl);

    const titleLbl = document.createElement("label"); titleLbl.textContent = t("lay.heading");
    this.titleIn.type = "text"; this.titleIn.placeholder = t("lay.headingPh");
    this.titleIn.addEventListener("input", () => {
      const p = this.currentPage();
      if (p) { p.title = this.titleIn.value; this.renderPreview(); this.renderPagesList(); }
    });
    titleLbl.append(this.titleIn);

    const subLbl = document.createElement("label"); subLbl.textContent = t("lay.subtitle");
    this.subIn.type = "text"; this.subIn.placeholder = t("lay.subtitlePh");
    this.subIn.addEventListener("input", () => {
      const p = this.currentPage();
      if (p) { p.subtitle = this.subIn.value; this.renderPreview(); }
    });
    subLbl.append(this.subIn);

    const bodyLbl = document.createElement("label"); bodyLbl.textContent = t("lay.body");
    this.bodyIn.placeholder = t("lay.bodyPh");
    this.bodyIn.addEventListener("input", () => {
      const p = this.currentPage();
      if (p) { p.body = this.bodyIn.value; this.renderPreview(); }
    });
    bodyLbl.append(this.bodyIn);

    // Advanced print options
    const csRow = document.createElement("div");
    csRow.className = "kr-layout-row";
    this.cmykBtn.type = "button"; this.rgbBtn.type = "button";
    this.cmykBtn.textContent = t("lay.colorCmyk"); this.rgbBtn.textContent = t("lay.colorRgb");
    this.cmykBtn.addEventListener("click", () => { this.pushUndo(); this.colorMode = "cmyk"; this.renderAll(); });
    this.rgbBtn.addEventListener("click", () => { this.pushUndo(); this.colorMode = "rgb"; this.renderAll(); });
    csRow.append(this.cmykBtn, this.rgbBtn);

    const tintLbl = document.createElement("label"); tintLbl.textContent = t("lay.paperTint");
    this.tintSel.append(
      new Option(t("lay.tint.white"), "#FFFFFF"),
      new Option(t("lay.tint.cotton"), "#F7F3EA"),
      new Option(t("lay.tint.matte"), "#EFECE4"),
      new Option(t("lay.tint.cream"), "#F4F1DE"),
      new Option(t("lay.tint.noir"), "#141416"),
    );
    this.tintSel.addEventListener("change", () => {
      this.pushUndo();
      this.paperHex = this.tintSel.value;
      this.textColorHex = this.tintSel.value.toLowerCase() === "#141416" ? "#F0EFEA" : "#18181C";
      this.renderAll();
    });
    tintLbl.append(this.tintSel);

    const fontLbl = document.createElement("label"); fontLbl.textContent = t("lay.font");
    this.fontSel.append(
      new Option(t("lay.font.sans"), "sans"),
      new Option(t("lay.font.serif"), "serif"),
      new Option(t("lay.font.mono"), "mono"),
    );
    this.fontSel.addEventListener("change", () => {
      this.pushUndo();
      this.fontFamily = this.fontSel.value as PrintFontFamily;
      this.renderAll();
    });
    fontLbl.append(this.fontSel);

    const bleedLbl = document.createElement("label"); bleedLbl.textContent = t("lay.bleed");
    this.bleedSel.append(new Option("0 mm", "0"), new Option("3 mm", "3"), new Option("5 mm", "5"), new Option("8 mm", "8"));
    this.bleedSel.value = "3";
    this.bleedSel.addEventListener("change", () => { this.pushUndo(); this.bleedMm = Number(this.bleedSel.value); this.renderAll(); });
    bleedLbl.append(this.bleedSel);

    const mgRow = document.createElement("div"); mgRow.className = "kr-lay-pair";
    const mLbl = document.createElement("label"); mLbl.textContent = t("lay.marginMm");
    this.marginIn.type = "number"; this.marginIn.min = "0"; this.marginIn.max = "40";
    this.marginIn.addEventListener("change", () => {
      this.pushUndo();
      this.marginMm = clamp(Number(this.marginIn.value) || 0, 0, 40);
      this.renderPreview();
    });
    mLbl.append(this.marginIn);
    const gLbl = document.createElement("label"); gLbl.textContent = t("lay.gutterMm");
    this.gutterIn.type = "number"; this.gutterIn.min = "0"; this.gutterIn.max = "30";
    this.gutterIn.addEventListener("change", () => {
      this.pushUndo();
      this.gutterMm = clamp(Number(this.gutterIn.value) || 0, 0, 30);
      this.renderPreview();
    });
    gLbl.append(this.gutterIn);
    mgRow.append(mLbl, gLbl);

    const dpiLbl = document.createElement("label"); dpiLbl.textContent = t("lay.dpi");
    this.dpiSel.append(
      new Option(t("lay.dpi150"), "150"),
      new Option(t("lay.dpi200"), "200"),
      new Option(t("lay.dpi300"), "300"),
    );
    this.dpiSel.value = "200";
    this.dpiSel.addEventListener("change", () => { this.targetDpi = Number(this.dpiSel.value) || 200; this.renderPreview(); });
    dpiLbl.append(this.dpiSel);

    const jqRow = mkSlider(t("lay.jpegQ"), this.jpegQIn, this.jpegQVal, 70, 98, 1, () => {
      this.jpegQuality = Number(this.jpegQIn.value) || 90;
      this.jpegQVal.textContent = `${this.jpegQuality}`;
    });

    const fitRow = document.createElement("div"); fitRow.className = "kr-layout-row";
    this.coverBtn.type = "button"; this.containBtn.type = "button";
    this.coverBtn.textContent = t("lay.fitCover"); this.containBtn.textContent = t("lay.fitContain");
    this.coverBtn.addEventListener("click", () => { this.pushUndo(); this.fit = "cover"; this.renderAll(); });
    this.containBtn.addEventListener("click", () => { this.pushUndo(); this.fit = "contain"; this.renderAll(); });
    fitRow.append(this.coverBtn, this.containBtn);

    const bwLbl = document.createElement("label"); bwLbl.className = "kr-lay-check";
    this.bwCb.type = "checkbox"; this.bwCb.checked = this.grayscale;
    this.bwCb.addEventListener("change", () => { this.pushUndo(); this.grayscale = this.bwCb.checked; this.renderAll(); });
    bwLbl.append(this.bwCb, document.createTextNode(t("lay.bwMode")));

    const mkCheck = (label: string, initial: boolean, onChange: (v: boolean) => void) => {
      const l = document.createElement("label"); l.className = "kr-lay-check";
      const cb = document.createElement("input"); cb.type = "checkbox"; cb.checked = initial;
      cb.addEventListener("change", () => { onChange(cb.checked); this.renderAll(); });
      l.append(cb, document.createTextNode(label));
      return l;
    };
    const marksCb = mkCheck(t("lay.cropMarks"), this.cropMarks, (v) => { this.cropMarks = v; });
    const barCb = mkCheck(t("lay.colorBar"), this.colorBar, (v) => { this.colorBar = v; });
    const foldCb = mkCheck(t("lay.foldGuides"), this.foldGuides, (v) => { this.foldGuides = v; });
    const safeCb = mkCheck(t("lay.safeZone"), this.showSafe, (v) => { this.showSafe = v; });

    const advDetails = document.createElement("details"); advDetails.className = "kr-lay-adv";
    const advSum = document.createElement("summary"); advSum.textContent = t("lay.advancedPrint");
    const advBody = document.createElement("div"); advBody.className = "kr-lay-adv-body";
    advBody.append(csRow, tintLbl, fontLbl, bleedLbl, mgRow, dpiLbl, jqRow, fitRow, bwLbl, marksCb, barCb, foldCb, safeCb);
    advDetails.append(advSum, advBody);

    // Pagination & Running Header/Footer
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

    this.foldNote.className = "kr-layout-fold-note";
    this.preflight.className = "kr-layout-preflight";

    side.append(
      impLbl, paperLbl, this.customSizeRow, oriRow, tplLbl, pageBgRow,
      this.slotInspector,
      this.textInspector,
      txtHead, mainTextOpts, msRow, titleLbl, subLbl, bodyLbl,
      pagDetails,
      advDetails,
      this.foldNote, this.preflight,
    );

    // CENTER STAGE + interactive canvas quick-toolbar
    this.stage.className = "kr-layout-stage";
    this.canvasBar.className = "kr-lay-canvas-bar";
    const addFrameBtn = mkMiniBtn(t("lay.addFrame"), () => this.addPhotoFrame());
    const addTextBtn = mkMiniBtn(t("lay.addTextBox"), () => this.addFreeTextBox());
    this.gridBtn.type = "button";
    this.gridBtn.addEventListener("click", () => {
      this.gridDivisions = this.gridDivisions === 0 ? 8 : this.gridDivisions === 8 ? 12 : 0;
      this.syncCanvasBar();
      this.renderPreview();
    });
    this.snapBtn.type = "button";
    this.snapBtn.textContent = t("lay.snap");
    this.snapBtn.addEventListener("click", () => {
      this.snapEnabled = !this.snapEnabled;
      this.syncCanvasBar();
    });
    const resetTplBtn = mkMiniBtn(t("lay.resetTpl"), () => this.resetPageToTemplate());
    this.canvasBar.append(addFrameBtn, addTextBtn, this.gridBtn, this.snapBtn, resetTplBtn);
    this.syncCanvasBar();

    this.sheetNav.className = "kr-lay-sheet-nav";
    this.sheet.className = "kr-lay-sheet";
    this.readerWrap.className = "kr-lay-reader";
    this.readerWrap.hidden = true;
    this.stage.append(this.canvasBar, this.sheetNav, this.sheet, this.readerWrap);

    // RIGHT PANEL
    const right = document.createElement("aside");
    right.className = "kr-layout-right";
    const pagesHead = document.createElement("div");
    pagesHead.className = "kr-lay-sec-title"; pagesHead.textContent = t("lay.pages");
    const pagesActs = document.createElement("div");
    pagesActs.className = "kr-layout-row"; pagesActs.style.flexWrap = "wrap";
    pagesActs.append(
      mkMiniBtn(t("lay.addPage"), () => this.addInnerPage()),
      mkMiniBtn(t("lay.dupPage"), () => this.duplicateActivePage()),
      mkMiniBtn(t("lay.addColophon"), () => this.addColophonPage()),
      mkMiniBtn(t("lay.newZine8"), () => {
        this.pushUndo();
        this.buildZinePreset(8);
        this.imposition = "mini_zine_8";
        this.impSel.value = "mini_zine_8";
        this.activeSheet = 0;
        this.viewMode = "sheet";
        this.syncViewBtns();
        this.renderAll();
      }),
    );
    this.pagesList.className = "kr-lay-pages";

    const poolHead = document.createElement("div");
    poolHead.className = "kr-lay-sec-title"; poolHead.textContent = t("lay.photos");
    const autoFillBtn = document.createElement("button");
    autoFillBtn.type = "button"; autoFillBtn.className = "kr-lay-btn";
    autoFillBtn.style.cssText = "padding:3px 7px;font-size:10px;";
    autoFillBtn.textContent = t("lay.autoFill");
    autoFillBtn.addEventListener("click", () => { this.pushUndo(); this.autoFillPages(); });
    poolHead.append(autoFillBtn);
    const poolHint = document.createElement("div");
    poolHint.style.cssText = "font-size:10px;color:#8f8fa0;margin:-4px 0 4px;";
    poolHint.textContent = t("lay.poolDragHint");
    this.poolGrid.className = "kr-lay-pool";
    right.append(pagesHead, pagesActs, this.pagesList, poolHead, poolHint, this.poolGrid);

    main.append(side, this.stage, right);

    // Footer
    const foot = document.createElement("div");
    foot.className = "kr-layout-foot";
    this.statusEl.className = "kr-layout-status";
    const acts = document.createElement("div"); acts.className = "kr-layout-actions";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button"; closeBtn.className = "kr-lay-btn"; closeBtn.textContent = t("action.cancel");
    closeBtn.addEventListener("click", () => this.close());
    this.exportBtn = document.createElement("button");
    this.exportBtn.type = "button"; this.exportBtn.className = "kr-lay-primary"; this.exportBtn.textContent = t("lay.exportPdf");
    this.exportBtn.addEventListener("click", () => { void this.exportPdf(); });
    acts.append(closeBtn, this.exportBtn);
    foot.append(this.statusEl, acts);

    this.presetsBar.className = "kr-lay-presets";
    this.presetsBar.setAttribute("aria-label", t("lay.presets"));
    shell.append(head, this.presetsBar, main, foot);
    this.dialog.append(shell);
    document.body.append(this.dialog);

    // Keyboard shortcuts (undo/redo, delete selected element, nudge arrows)
    this.dialog.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        if (this.editingInlineExtraIdx !== null || this.editingInlineMain) {
          this.editingInlineExtraIdx = null;
          this.editingInlineMain = false;
          this.renderPreview();
          ev.stopPropagation();
          return;
        }
        ev.preventDefault();
        this.close();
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
      if (this.viewMode === "flip") {
        if (ev.key === "ArrowRight" || ev.key === " ") { ev.preventDefault(); this.stepSpread(1); }
        else if (ev.key === "ArrowLeft") { ev.preventDefault(); this.stepSpread(-1); }
        return;
      }
      if (this.viewMode === "page") {
        if (ev.key === "Delete" || ev.key === "Backspace") {
          ev.preventDefault();
          if (this.selectionKind === "extraText") this.deleteActiveExtraText();
          else if (this.selectionKind === "slot") this.deleteActiveSlot();
          return;
        }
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
  }

  open(): void {
    const sel = this.host.selected();
    const all = this.host.files();
    this.pool = sel.length > 0
      ? [...sel, ...all.filter((f) => !sel.some((s) => s.id === f.id))]
      : [...all];
    this.poolLimit = 120;
    if (!this.pool.length) {
      this.host.status(t("lay.empty"), true);
      return;
    }
    if (!this.pages.length) {
      this.applyPreset(PUBLICATION_PRESETS[2]!, false);
    }
    this.activePage = Math.min(this.activePage, this.pages.length - 1);
    this.activeSlot = 0;
    this.selectionKind = this.effectiveSlots(this.pages[this.activePage]!).length ? "slot" : "mainText";
    this.syncViewBtns();
    this.statusEl.textContent = t("lay.canvasTip");
    document.body.classList.add("kr-layout-mode");
    window.dispatchEvent(new CustomEvent("kornrom:layout-opened"));
    this.dialog.showModal();
    this.renderAll();
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
  }

  private effectiveSlots(p: PageState): SlotDef[] {
    return p.customSlots ?? templateSpec(p.template).slots;
  }

  private ensureMutableSlots(p: PageState): SlotDef[] {
    if (!p.customSlots) {
      p.customSlots = templateSpec(p.template).slots.map((s) => ({ ...s }));
    }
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
    if (!p?.extraTexts?.length) return undefined;
    return p.extraTexts[this.activeExtraTextIdx];
  }

  private syncCanvasBar(): void {
    this.gridBtn.textContent =
      this.gridDivisions === 8 ? t("lay.grid8")
      : this.gridDivisions === 12 ? t("lay.grid12")
      : t("lay.gridOff");
    this.gridBtn.setAttribute("aria-pressed", String(this.gridDivisions > 0));
    this.snapBtn.setAttribute("aria-pressed", String(this.snapEnabled));
  }

  private addPhotoFrame(): void {
    const p = this.currentPage();
    if (!p) return;
    this.pushUndo();
    const slots = this.ensureMutableSlots(p);
    const offset = (slots.length % 5) * 0.03;
    slots.push({ x: clamp(0.18 + offset, 0, 0.55), y: clamp(0.18 + offset, 0, 0.55), w: 0.42, h: 0.34 });
    const nextFile = this.pool[(slots.length + this.activePage) % this.pool.length]?.id ?? null;
    p.slotFiles.push(nextFile);
    p.slotMeta.push({});
    this.activeSlot = slots.length - 1;
    this.selectionKind = "slot";
    this.renderAll();
  }

  private addFreeTextBox(): void {
    const p = this.currentPage();
    if (!p) return;
    this.pushUndo();
    if (!p.extraTexts) p.extraTexts = [];
    const offset = (p.extraTexts.length % 5) * 0.03;
    p.extraTexts.push({
      x: clamp(0.12 + offset, 0, 0.5),
      y: clamp(0.12 + offset, 0, 0.7),
      w: 0.45,
      text: t("lay.newTextDefault"),
      fontSizePt: 14,
      bold: false,
      align: "left",
    });
    this.activeExtraTextIdx = p.extraTexts.length - 1;
    this.selectionKind = "extraText";
    this.editingInlineExtraIdx = this.activeExtraTextIdx;
    this.renderAll();
  }

  private deleteActiveSlot(): void {
    const p = this.currentPage();
    if (!p) return;
    const slots = this.ensureMutableSlots(p);
    if (!slots.length || this.activeSlot >= slots.length) return;
    this.pushUndo();
    slots.splice(this.activeSlot, 1);
    p.slotFiles.splice(this.activeSlot, 1);
    p.slotMeta.splice(this.activeSlot, 1);
    this.activeSlot = Math.max(0, Math.min(this.activeSlot, slots.length - 1));
    if (!slots.length) this.selectionKind = "mainText";
    this.renderAll();
  }

  private deleteActiveExtraText(): void {
    const p = this.currentPage();
    if (!p?.extraTexts?.length) return;
    this.pushUndo();
    p.extraTexts.splice(this.activeExtraTextIdx, 1);
    this.editingInlineExtraIdx = null;
    if (p.extraTexts.length === 0) {
      this.selectionKind = this.effectiveSlots(p).length ? "slot" : "mainText";
    } else {
      this.activeExtraTextIdx = Math.max(0, Math.min(this.activeExtraTextIdx, p.extraTexts.length - 1));
    }
    this.renderAll();
  }

  private reorderActiveSlot(dir: 1 | -1): void {
    const p = this.currentPage();
    if (!p) return;
    const slots = this.ensureMutableSlots(p);
    const a = this.activeSlot;
    const b = a + dir;
    if (b < 0 || b >= slots.length) return;
    this.pushUndo();
    [slots[a], slots[b]] = [slots[b]!, slots[a]!];
    [p.slotFiles[a], p.slotFiles[b]] = [p.slotFiles[b]!, p.slotFiles[a]!];
    [p.slotMeta[a], p.slotMeta[b]] = [p.slotMeta[b] ?? {}, p.slotMeta[a] ?? {}];
    this.activeSlot = b;
    this.renderAll();
  }

  private applySlotPreset(kind: "margins" | "full"): void {
    const p = this.currentPage();
    if (!p) return;
    const slots = this.ensureMutableSlots(p);
    const sl = slots[this.activeSlot];
    if (!sl) return;
    this.pushUndo();
    if (kind === "full") {
      sl.x = 0; sl.y = 0; sl.w = 1; sl.h = 1;
    } else {
      const sz = this.pageSizeMm();
      const mx = clamp(this.marginMm / sz.w, 0.02, 0.25);
      const my = clamp(this.marginMm / sz.h, 0.02, 0.25);
      sl.x = mx; sl.y = my; sl.w = 1 - mx * 2; sl.h = 1 - my * 2;
    }
    this.renderAll();
  }

  private resetPageToTemplate(): void {
    const p = this.currentPage();
    if (!p) return;
    this.pushUndo();
    delete p.customSlots;
    delete p.textBox;
    delete p.textAlign;
    delete p.textFontScale;
    const spec = templateSpec(p.template);
    while (p.slotFiles.length < spec.slots.length) p.slotFiles.push(null);
    p.slotFiles.length = spec.slots.length;
    while (p.slotMeta.length < spec.slots.length) p.slotMeta.push({});
    p.slotMeta.length = spec.slots.length;
    this.activeSlot = 0;
    this.renderAll();
  }

  private nudgeSelected(dxMm: number, dyMm: number): void {
    const p = this.currentPage();
    if (!p) return;
    const sz = this.pageSizeMm();
    const dx = dxMm / sz.w;
    const dy = dyMm / sz.h;
    this.pushUndo();
    if (this.selectionKind === "slot") {
      const slots = this.ensureMutableSlots(p);
      const sl = slots[this.activeSlot];
      if (!sl) return;
      sl.x = clamp(sl.x + dx, 0, 1 - sl.w);
      sl.y = clamp(sl.y + dy, 0, 1 - sl.h);
    } else if (this.selectionKind === "mainText") {
      const tb = this.ensureMutableMainText(p);
      tb.x = clamp(tb.x + dx, 0, 1 - tb.w);
      tb.y = clamp(tb.y + dy, 0, 0.96);
    } else if (this.selectionKind === "extraText") {
      const tb = this.currentExtraText();
      if (!tb) return;
      tb.x = clamp(tb.x + dx, 0, 1 - tb.w);
      tb.y = clamp(tb.y + dy, 0, 0.96);
    }
    this.renderAll();
  }

  private snapValue(val: number, targets: number[], thresh = 0.012): { v: number; snapped: number | null } {
    if (!this.snapEnabled) return { v: val, snapped: null };
    let best: number | null = null;
    let bestD = thresh;
    for (const tg of targets) {
      const d = Math.abs(val - tg);
      if (d < bestD) { bestD = d; best = tg; }
    }
    return best != null ? { v: best, snapped: best } : { v: val, snapped: null };
  }

  private collectSnapTargets(page: PageState, skipSlotIdx: number | null): { xs: number[]; ys: number[] } {
    const sz = this.pageSizeMm();
    const mx = this.marginMm / sz.w;
    const my = this.marginMm / sz.h;
    const xs = [0, 0.5, 1, mx, 1 - mx];
    const ys = [0, 0.5, 1, my, 1 - my];
    if (this.gridDivisions > 0) {
      for (let i = 1; i < this.gridDivisions; i++) {
        xs.push(i / this.gridDivisions);
        ys.push(i / this.gridDivisions);
      }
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
    if (vx != null) {
      const g = document.createElement("div");
      g.className = "kr-lay-snap-guide is-v";
      g.style.left = `${vx * 100}%`;
      wrap.append(g);
    }
    if (hy != null) {
      const g = document.createElement("div");
      g.className = "kr-lay-snap-guide is-h";
      g.style.top = `${hy * 100}%`;
      wrap.append(g);
    }
  }

  private snapshotProject(): LayoutProjectFile {
    return {
      version: 1,
      activePresetId: this.activePresetId,
      paperId: this.paper.id,
      customWMm: this.customWMm,
      customHMm: this.customHMm,
      landscape: this.landscape,
      imposition: this.imposition,
      colorMode: this.colorMode,
      paperHex: this.paperHex,
      textColorHex: this.textColorHex,
      accentHex: this.accentHex,
      fontFamily: this.fontFamily,
      styleKind: this.styleKind,
      grayscale: this.grayscale,
      bleedMm: this.bleedMm,
      marginMm: this.marginMm,
      gutterMm: this.gutterMm,
      targetDpi: this.targetDpi,
      jpegQuality: this.jpegQuality,
      cropMarks: this.cropMarks,
      colorBar: this.colorBar,
      foldGuides: this.foldGuides,
      showSafe: this.showSafe,
      fit: this.fit,
      pageNumbers: this.pageNumbers,
      pageNumberPos: this.pageNumberPos,
      skipCoverNumbers: this.skipCoverNumbers,
      runningHeader: this.runningHeader,
      runningFooter: this.runningFooter,
      pages: this.pages.map((p) => ({
        template: p.template,
        title: p.title,
        subtitle: p.subtitle,
        body: p.body,
        slotFiles: [...p.slotFiles],
        slotMeta: p.slotMeta.map((m) => ({ ...m })),
        customSlots: p.customSlots?.map((s) => ({ ...s })),
        textBox: p.textBox ? { ...p.textBox } : undefined,
        textAlign: p.textAlign,
        textFontScale: p.textFontScale,
        extraTexts: p.extraTexts?.map((et) => ({ ...et })),
        paperHex: p.paperHex,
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
    if (Array.isArray(data.pages) && data.pages.length > 0) {
      this.pages = data.pages.map((p) => {
        const count = p.customSlots?.length ?? templateSpec(p.template).slots.length;
        return {
          template: p.template,
          title: p.title ?? "",
          subtitle: p.subtitle ?? "",
          body: p.body ?? "",
          slotFiles: Array.from({ length: count }, (_, i) => p.slotFiles?.[i] ?? null),
          slotMeta: Array.from({ length: count }, (_, i) => ({ ...(p.slotMeta?.[i] ?? {}) })),
          customSlots: p.customSlots?.map((s) => ({ ...s })),
          textBox: p.textBox ? { ...p.textBox } : undefined,
          textAlign: p.textAlign,
          textFontScale: p.textFontScale,
          extraTexts: p.extraTexts?.map((et) => ({ ...et })),
          paperHex: p.paperHex,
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
    const prev = this.undoStack.pop();
    if (!prev) return;
    this.redoStack.push(JSON.stringify(this.snapshotProject()));
    this.restoreProject(JSON.parse(prev) as LayoutProjectFile);
    this.syncUndoBtns();
    this.renderAll();
  }

  private redo(): void {
    const next = this.redoStack.pop();
    if (!next) return;
    this.undoStack.push(JSON.stringify(this.snapshotProject()));
    this.restoreProject(JSON.parse(next) as LayoutProjectFile);
    this.syncUndoBtns();
    this.renderAll();
  }

  private syncUndoBtns(): void {
    this.undoBtn.disabled = this.undoStack.length === 0;
    this.redoBtn.disabled = this.redoStack.length === 0;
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
      title: t("lay.loadProj"),
      multiple: false,
      filters: [{ name: "Skimre Layout (.json)", extensions: ["json"] }],
    });
    if (!sel || typeof sel !== "string") return;
    try {
      const raw = await loadLayoutProject(sel);
      const parsed = JSON.parse(raw) as LayoutProjectFile;
      if (parsed.version !== 1 || !Array.isArray(parsed.pages)) throw new Error("Ukjent prosjektformat");
      this.pushUndo();
      this.restoreProject(parsed);
      const name = sel.split(/[\\/]/).pop() ?? sel;
      this.statusEl.textContent = t("lay.projLoaded", { name });
      this.renderAll();
    } catch (err) {
      this.statusEl.textContent = t("lay.projErr", { err: String(err) });
      this.host.status(t("lay.projErr", { err: String(err) }), true);
    }
  }

  private currentPage(): PageState | undefined {
    return this.pages[this.activePage];
  }

  private ensureActiveSlotMeta(): SlotMeta | null {
    const p = this.currentPage();
    if (!p) return null;
    const slots = this.effectiveSlots(p);
    if (!slots.length) return null;
    const idx = Math.min(this.activeSlot, slots.length - 1);
    while (p.slotMeta.length < slots.length) p.slotMeta.push({});
    return p.slotMeta[idx]!;
  }

  private swapActiveSlotNext(): void {
    const p = this.currentPage();
    if (!p || p.slotFiles.length < 2) return;
    this.pushUndo();
    const a = Math.min(this.activeSlot, p.slotFiles.length - 1);
    const b = (a + 1) % p.slotFiles.length;
    [p.slotFiles[a], p.slotFiles[b]] = [p.slotFiles[b]!, p.slotFiles[a]!];
    [p.slotMeta[a], p.slotMeta[b]] = [p.slotMeta[b] ?? {}, p.slotMeta[a] ?? {}];
    this.activeSlot = b;
    this.renderAll();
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
    const n = Math.max(2, count);
    this.pages = [];
    let cursor = 0;
    for (let i = 0; i < n; i++) {
      if (i === 0) {
        this.pages.push(this.makePage("cover", cursor, t("lay.defaultCoverTitle"), t("lay.defaultCoverSub")));
        cursor += 1;
      } else if (i === n - 1) {
        this.pages.push(this.makePage("back", cursor, t("lay.defaultBackTitle"), "", t("lay.defaultBackBody")));
        cursor += 1;
      } else {
        const tpl: TemplateId = i % 3 === 1 ? "art" : i % 3 === 2 ? "diptych" : "blog";
        this.pages.push(this.makePage(tpl, cursor));
        cursor += templateSpec(tpl).slots.length;
      }
    }
    this.activePage = 0;
    this.activeSlot = 0;
  }

  private addInnerPage(): void {
    this.pushUndo();
    const insertAt = Math.max(1, this.pages.length - 1);
    const pg = this.makePage("art", this.pages.length);
    this.pages.splice(insertAt, 0, pg);
    this.activePage = insertAt;
    this.activeSlot = 0;
    this.renderAll();
  }

  private addColophonPage(): void {
    this.pushUndo();
    const sz = this.pageSizeMm();
    const today = new Date().toISOString().slice(0, 10);
    const body = t("lay.colophonBody", {
      w: Math.round(sz.w), h: Math.round(sz.h),
      paper: this.paper.id === "custom" ? t("lay.customSize") : this.paper.label,
      cs: this.colorMode.toUpperCase(), dpi: this.targetDpi,
      font: this.fontFamily, bleed: this.bleedMm, date: today,
    });
    const pg: PageState = {
      template: "text", title: t("lay.defaultBackTitle"),
      subtitle: this.runningHeader || "Skimre Print", body,
      slotFiles: [], slotMeta: [],
    };
    const insertAt = Math.max(1, this.pages.length - 1);
    this.pages.splice(insertAt, 0, pg);
    this.activePage = insertAt;
    this.activeSlot = 0;
    this.selectionKind = "mainText";
    this.renderAll();
  }

  private duplicateActivePage(): void {
    const p = this.currentPage();
    if (!p) return;
    this.pushUndo();
    const copy: PageState = {
      template: p.template, title: p.title, subtitle: p.subtitle, body: p.body,
      slotFiles: [...p.slotFiles], slotMeta: p.slotMeta.map((m) => ({ ...m })),
      customSlots: p.customSlots?.map((s) => ({ ...s })),
      textBox: p.textBox ? { ...p.textBox } : undefined,
      textAlign: p.textAlign, textFontScale: p.textFontScale,
      extraTexts: p.extraTexts?.map((et) => ({ ...et })),
      paperHex: p.paperHex,
    };
    this.pages.splice(this.activePage + 1, 0, copy);
    this.activePage += 1;
    this.renderAll();
  }

  private movePage(idx: number, delta: number): void {
    const next = idx + delta;
    if (next < 0 || next >= this.pages.length) return;
    this.pushUndo();
    const [item] = this.pages.splice(idx, 1);
    this.pages.splice(next, 0, item!);
    this.activePage = next;
    this.renderAll();
  }

  private removePage(idx: number): void {
    if (this.pages.length <= 1) return;
    this.pushUndo();
    this.pages.splice(idx, 1);
    this.activePage = clamp(this.activePage, 0, this.pages.length - 1);
    this.renderAll();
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
    this.canvasBar.hidden = this.viewMode !== "page";
  }

  private buildBookSpreads(): Array<[number | null, number | null]> {
    const n = this.pages.length;
    if (n <= 1) return [[null, 0]];
    const spreads: Array<[number | null, number | null]> = [[null, 0]];
    let i = 1;
    while (i < n) {
      if (i === n - 1) { spreads.push([i, null]); break; }
      spreads.push([i, i + 1]);
      i += 2;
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
    this.landscape = preset.landscape;
    this.imposition = preset.imposition;
    this.colorMode = preset.colorMode;
    this.paperHex = preset.paperHex;
    this.textColorHex = preset.textColorHex;
    this.accentHex = preset.accentHex;
    this.fontFamily = preset.fontFamily;
    this.styleKind = preset.styleKind;
    this.grayscale = preset.grayscale;
    this.fit = preset.fit;
    this.bleedMm = preset.bleedMm;
    let cursor = 0;
    this.pages = preset.pages.map((pd) => {
      const pg = this.makePage(
        pd.template, cursor,
        pd.titleKey ? t(pd.titleKey) : "",
        pd.subtitleKey ? t(pd.subtitleKey) : "",
        pd.bodyKey ? t(pd.bodyKey) : "",
      );
      cursor += templateSpec(pd.template).slots.length;
      return pg;
    });
    this.activePage = 0;
    this.activeSlot = 0;
    this.activeSheet = 0;
    if (keepView) {
      this.viewMode = preset.imposition === "mini_zine_8" ? "sheet" : "page";
      this.syncViewBtns();
      this.renderAll();
    }
  }

  private renderPresetsBar(): void {
    const cards = PUBLICATION_PRESETS.map((pr) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = `kr-lay-preset-card${this.activePresetId === pr.id ? " is-active" : ""}`;
      b.title = t(pr.descKey);
      const sw = document.createElement("span");
      sw.className = "kr-lay-preset-swatch";
      sw.style.background = pr.paperHex;
      sw.style.setProperty("--pr-accent", pr.accentHex || "#c9a26b");
      const meta = document.createElement("div");
      const nm = document.createElement("strong"); nm.textContent = t(pr.nameKey);
      const ds = document.createElement("span"); ds.textContent = `${pr.pages.length} s · ${pr.grayscale ? "B&W" : pr.fontFamily}`;
      meta.append(nm, ds);
      b.append(sw, meta);
      b.addEventListener("click", () => this.applyPreset(pr, true));
      return b;
    });
    this.presetsBar.replaceChildren(...cards);
  }

  private syncEditorInputs(): void {
    this.syncUndoBtns();
    this.impSel.value = this.imposition;
    this.paperSel.value = this.paper.id;
    this.customSizeRow.hidden = this.paper.id !== "custom";
    this.customWIn.value = String(this.customWMm);
    this.customHIn.value = String(this.customHMm);
    this.portBtn.setAttribute("aria-pressed", String(!this.landscape));
    this.landBtn.setAttribute("aria-pressed", String(this.landscape));
    this.cmykBtn.setAttribute("aria-pressed", String(this.colorMode === "cmyk"));
    this.rgbBtn.setAttribute("aria-pressed", String(this.colorMode === "rgb"));
    if (!Array.from(this.tintSel.options).some((o) => o.value.toLowerCase() === this.paperHex.toLowerCase())) {
      this.tintSel.append(new Option(this.paperHex, this.paperHex));
    }
    this.tintSel.value = Array.from(this.tintSel.options).find((o) => o.value.toLowerCase() === this.paperHex.toLowerCase())?.value ?? this.paperHex;
    this.fontSel.value = this.fontFamily;
    this.bleedSel.value = String(this.bleedMm);
    this.marginIn.value = String(this.marginMm);
    this.gutterIn.value = String(this.gutterMm);
    this.dpiSel.value = String(this.targetDpi);
    this.jpegQIn.value = String(this.jpegQuality);
    this.jpegQVal.textContent = String(this.jpegQuality);
    this.coverBtn.setAttribute("aria-pressed", String(this.fit === "cover"));
    this.containBtn.setAttribute("aria-pressed", String(this.fit === "contain"));
    this.bwCb.checked = this.grayscale;
    this.pageNumsCb.checked = this.pageNumbers;
    this.numPosSel.value = this.pageNumberPos;
    this.skipCoversCb.checked = this.skipCoverNumbers;
    this.headerIn.value = this.runningHeader;
    this.footerIn.value = this.runningFooter;

    const p = this.currentPage();
    if (!p) return;
    this.tplSel.value = p.template;
    this.pageBgIn.value = p.paperHex ?? this.paperHex;
    this.titleIn.value = p.title;
    this.subIn.value = p.subtitle;
    this.bodyIn.value = p.body;
    this.mainAlignSel.value = p.textAlign ?? "left";
    const sc = p.textFontScale ?? 1;
    this.mainScaleIn.value = String(sc);
    this.mainScaleVal.textContent = `${Math.round(sc * 100)}%`;

    // Sync slot inspector
    const slots = this.effectiveSlots(p);
    const sz = this.pageSizeMm();
    if (!slots.length || this.selectionKind === "extraText") {
      this.slotInspector.hidden = true;
    } else {
      this.slotInspector.hidden = false;
      const idx = Math.min(this.activeSlot, slots.length - 1);
      const sl = slots[idx]!;
      const m = p.slotMeta[idx] ?? {};
      const zoom = m.zoom ?? 1;
      const fx = m.focalX ?? 0.5;
      const fy = m.focalY ?? 0.5;
      this.slotInspTitle.textContent = t("lay.slotInspector", { n: idx + 1 });
      this.slotXIn.value = String(Math.round(sl.x * sz.w));
      this.slotYIn.value = String(Math.round(sl.y * sz.h));
      this.slotWIn.value = String(Math.round(sl.w * sz.w));
      this.slotHIn.value = String(Math.round(sl.h * sz.h));
      this.slotFitSel.value = m.fit ?? "";
      this.slotZoomIn.value = String(zoom);
      this.slotZoomVal.textContent = `${zoom.toFixed(1)}×`;
      this.slotFxIn.value = String(Math.round(fx * 100));
      this.slotFxVal.textContent = `${Math.round(fx * 100)}%`;
      this.slotFyIn.value = String(Math.round(fy * 100));
      this.slotFyVal.textContent = `${Math.round(fy * 100)}%`;
      this.slotBorderIn.value = String(m.borderMm ?? 0);
      this.slotBorderColIn.value = m.borderHex ?? this.textColorHex;
      this.slotCapIn.value = m.caption ?? "";
    }

    // Sync freeform extra text inspector
    const tb = this.currentExtraText();
    if (this.selectionKind !== "extraText" || !tb) {
      this.textInspector.hidden = true;
    } else {
      this.textInspector.hidden = false;
      this.extTextIn.value = tb.text;
      this.extSizeIn.value = String(tb.fontSizePt);
      this.extBoldCb.checked = tb.bold;
      this.extAlignSel.value = tb.align;
      this.extColorIn.value = tb.colorHex ?? this.textColorHex;
      this.extXIn.value = String(Math.round(tb.x * sz.w));
      this.extYIn.value = String(Math.round(tb.y * sz.h));
      this.extWIn.value = String(Math.round(tb.w * sz.w));
    }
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
    this.syncEditorInputs();
    this.renderPresetsBar();
    this.renderPagesList();
    this.renderPool();
    this.renderPreview();
  }

  private renderPagesList(): void {
    const nodes: HTMLElement[] = [];
    this.pages.forEach((p, idx) => {
      const card = document.createElement("div");
      card.className = `kr-lay-page-item${idx === this.activePage ? " is-active" : ""}`;
      card.addEventListener("click", () => {
        this.activePage = idx;
        this.activeSlot = 0;
        this.editingInlineExtraIdx = null;
        this.editingInlineMain = false;
        this.selectionKind = this.effectiveSlots(p).length ? "slot" : "mainText";
        this.viewMode = "page";
        this.syncViewBtns();
        this.renderAll();
      });
      const mini = document.createElement("div");
      mini.className = "kr-lay-page-mini";
      mini.style.background = p.paperHex ?? this.paperHex;
      const firstId = p.slotFiles.find((x) => x != null);
      const file = this.pool.find((f) => f.id === firstId);
      if (file) {
        const img = document.createElement("img");
        img.src = thumbUrl(file); img.alt = "";
        mini.append(img);
      } else {
        mini.textContent = String(idx + 1);
      }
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
      btns.append(up, down, del);
      card.append(mini, meta, btns);
      nodes.push(card);
    });
    this.pagesList.replaceChildren(...nodes);
  }

  private renderPool(): void {
    const usedCount = new Map<number, number>();
    for (const p of this.pages) {
      for (const id of p.slotFiles) if (id != null) usedCount.set(id, (usedCount.get(id) ?? 0) + 1);
    }
    const visible = this.pool.slice(0, this.poolLimit);
    const nodes: HTMLElement[] = visible.map((file) => {
      const btn = document.createElement("button");
      btn.type = "button"; btn.draggable = true;
      const count = usedCount.get(file.id) ?? 0;
      btn.className = `kr-lay-pool-item${count > 0 ? " is-used" : ""}`;
      btn.title = `${file.fileName} — ${t("lay.poolTip")}`;
      const img = document.createElement("img");
      img.src = thumbUrl(file); img.loading = "lazy"; img.draggable = false; img.alt = file.fileName;
      btn.append(img);
      if (count > 0) {
        const badge = document.createElement("span"); badge.className = "kr-lay-pool-badge"; badge.textContent = String(count);
        btn.append(badge);
      }
      btn.addEventListener("dragstart", (ev) => {
        this.draggedFileId = file.id;
        ev.dataTransfer?.setData("text/plain", String(file.id));
        if (ev.dataTransfer) ev.dataTransfer.effectAllowed = "copy";
      });
      btn.addEventListener("dragend", () => { this.draggedFileId = null; });
      btn.addEventListener("click", () => {
        const p = this.currentPage();
        if (!p) return;
        const slots = this.effectiveSlots(p);
        if (!slots.length) return;
        this.pushUndo();
        const slotIdx = Math.min(this.activeSlot, slots.length - 1);
        p.slotFiles[slotIdx] = file.id;
        this.selectionKind = "slot";
        this.activeSlot = (slotIdx + 1) % slots.length;
        this.renderAll();
      });
      return btn;
    });
    if (this.pool.length > this.poolLimit) {
      const more = document.createElement("button");
      more.type = "button"; more.className = "kr-lay-btn";
      more.style.cssText = "grid-column:1 / -1;padding:6px;font-size:11px;";
      more.textContent = `+ ${Math.min(120, this.pool.length - this.poolLimit)} / ${this.pool.length - this.poolLimit}`;
      more.addEventListener("click", () => { this.poolLimit += 120; this.renderPool(); });
      nodes.push(more);
    }
    this.poolGrid.replaceChildren(...nodes);
  }

  private attachSlotDragAndResize(
    box: HTMLElement,
    wrap: HTMLElement,
    page: PageState,
    idx: number,
  ): void {
    const startDrag = (ev: PointerEvent, mode: "move" | string) => {
      if (ev.button !== 0) return;
      ev.stopPropagation();
      ev.preventDefault();
      this.activeSlot = idx;
      this.selectionKind = "slot";
      this.editingInlineExtraIdx = null;
      this.editingInlineMain = false;

      const rect = wrap.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const slots = this.ensureMutableSlots(page);
      const sl = slots[idx]!;
      const start = { x: sl.x, y: sl.y, w: sl.w, h: sl.h };
      const startX = ev.clientX;
      const startY = ev.clientY;
      const aspect = start.w / Math.max(0.01, start.h);
      const targets = this.collectSnapTargets(page, idx);
      let pushed = false;

      box.setPointerCapture(ev.pointerId);
      const onMove = (m: PointerEvent) => {
        const dx = (m.clientX - startX) / rect.width;
        const dy = (m.clientY - startY) / rect.height;
        if (Math.abs(dx) > 0.002 || Math.abs(dy) > 0.002) {
          if (!pushed) { this.pushUndo(); pushed = true; }
        }
        let vx: number | null = null;
        let hy: number | null = null;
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
          sl.x = clamp(nx, 0, 1 - start.w);
          sl.y = clamp(ny, 0, 1 - start.h);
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
          if (m.shiftKey && (mode.length === 2)) {
            nh = clamp(nw / aspect, 0.05, 1 - ny);
          }
          sl.x = nx; sl.y = ny; sl.w = nw; sl.h = nh;
        }
        box.style.left = `${sl.x * 100}%`;
        box.style.top = `${sl.y * 100}%`;
        box.style.width = `${sl.w * 100}%`;
        box.style.height = `${sl.h * 100}%`;
        this.showGuides(wrap, vx, hy);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        this.showGuides(wrap, null, null);
        this.renderAll();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    };

    box.addEventListener("pointerdown", (ev) => {
      const target = ev.target as HTMLElement;
      const handle = target.dataset.handle;
      if (handle) startDrag(ev, handle);
      else startDrag(ev, "move");
    });

    if (idx === this.activeSlot && this.selectionKind === "slot") {
      for (const h of ["nw", "n", "ne", "e", "se", "s", "sw", "w"]) {
        const dot = document.createElement("div");
        dot.className = `kr-lay-handle h-${h}`;
        dot.dataset.handle = h;
        box.append(dot);
      }
    }
  }

  private attachTextDrag(
    el: HTMLElement,
    wrap: HTMLElement,
    page: PageState,
    kind: "mainText" | "extraText",
    extraIdx: number,
  ): void {
    const startDrag = (ev: PointerEvent, mode: "move" | "e" | "w") => {
      if (ev.button !== 0) return;
      if (ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLInputElement) return;
      ev.stopPropagation();
      ev.preventDefault();
      this.selectionKind = kind;
      if (kind === "extraText") this.activeExtraTextIdx = extraIdx;
      const rect = wrap.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;
      const box = kind === "mainText" ? this.ensureMutableMainText(page) : page.extraTexts![extraIdx]!;
      const start = { x: box.x, y: box.y, w: box.w };
      const sx = ev.clientX;
      const sy = ev.clientY;
      const targets = this.collectSnapTargets(page, null);
      let pushed = false;

      const onMove = (m: PointerEvent) => {
        const dx = (m.clientX - sx) / rect.width;
        const dy = (m.clientY - sy) / rect.height;
        if (!pushed && (Math.abs(dx) > 0.002 || Math.abs(dy) > 0.002)) {
          this.pushUndo(); pushed = true;
        }
        let vx: number | null = null;
        let hy: number | null = null;
        if (mode === "move") {
          let nx = clamp(start.x + dx, 0, 1 - start.w);
          let ny = clamp(start.y + dy, 0, 0.94);
          const sL = this.snapValue(nx, targets.xs);
          const sC = this.snapValue(nx + start.w * 0.5, targets.xs);
          if (sL.snapped != null) { nx = sL.v; vx = sL.snapped; }
          else if (sC.snapped != null) { nx = sC.v - start.w * 0.5; vx = sC.snapped; }
          const sT = this.snapValue(ny, targets.ys);
          if (sT.snapped != null) { ny = sT.v; hy = sT.snapped; }
          box.x = clamp(nx, 0, 1 - start.w);
          box.y = clamp(ny, 0, 0.94);
        } else if (mode === "e") {
          box.w = clamp(start.w + dx, 0.1, 1 - start.x);
        } else {
          const nx = clamp(start.x + dx, 0, start.x + start.w - 0.1);
          box.w = start.x + start.w - nx;
          box.x = nx;
        }
        el.style.left = `${box.x * 100}%`;
        el.style.top = `${box.y * 100}%`;
        el.style.width = `${box.w * 100}%`;
        this.showGuides(wrap, vx, hy);
      };
      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        this.showGuides(wrap, null, null);
        this.renderAll();
      };
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
    };

    el.addEventListener("pointerdown", (ev) => {
      const target = ev.target as HTMLElement;
      const h = target.dataset.handle;
      if (h === "e" || h === "w") startDrag(ev, h);
      else startDrag(ev, "move");
    });

    const isSelected =
      (kind === "mainText" && this.selectionKind === "mainText") ||
      (kind === "extraText" && this.selectionKind === "extraText" && this.activeExtraTextIdx === extraIdx);
    if (isSelected) {
      for (const h of ["w", "e"]) {
        const dot = document.createElement("div");
        dot.className = `kr-lay-handle h-${h}`;
        dot.dataset.handle = h;
        el.append(dot);
      }
    }
  }

  private buildPageContentEl(page: PageState, pageIdx: number, interactiveSlots: boolean): HTMLElement {
    const bgHex = page.paperHex ?? this.paperHex;
    const wrap = document.createElement("div");
    wrap.className = `kr-lay-page kr-style-${this.styleKind}`;
    wrap.style.cssText = `position:relative;width:100%;height:100%;background-color:${bgHex};overflow:hidden;`;

    // Visual grid overlay when editing
    if (interactiveSlots && this.gridDivisions > 0) {
      const grid = document.createElement("div");
      grid.className = "kr-lay-grid-overlay";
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
      box.className =
        `kr-lay-slot kr-slot-idx-${idx % 4}` +
        `${this.colorMode === "cmyk" ? " is-cmyk" : ""}` +
        `${this.grayscale ? " is-bw" : ""}` +
        `${interactiveSlots ? " is-interactive" : ""}` +
        `${isSelected ? " is-selected" : ""}`;
      box.style.left = `${slot.x * 100}%`;
      box.style.top = `${slot.y * 100}%`;
      box.style.width = `${slot.w * 100}%`;
      box.style.height = `${slot.h * 100}%`;
      if ((meta.borderMm ?? 0) > 0) {
        box.style.border = `${Math.max(1, meta.borderMm! * 1.4)}px solid ${meta.borderHex ?? this.textColorHex}`;
      }
      if (interactiveSlots) box.title = t("lay.canvasTip");

      const fid = page.slotFiles[idx];
      const file = this.pool.find((f) => f.id === fid);
      if (file) {
        const img = document.createElement("img");
        img.src = thumbUrl(file);
        img.draggable = false;
        img.style.objectFit = slotFit;
        const fx = Math.round((meta.focalX ?? 0.5) * 100);
        const fy = Math.round((meta.focalY ?? 0.5) * 100);
        img.style.objectPosition = `${fx}% ${fy}%`;
        const zoom = meta.zoom ?? 1;
        const rot = meta.rotateDeg ?? 0;
        if (zoom !== 1 || rot !== 0) {
          img.style.transform = `scale(${zoom}) rotate(${rot}deg)`;
          img.style.transformOrigin = `${fx}% ${fy}%`;
        }
        img.alt = file.fileName;
        box.append(img);
      }

      if (meta.caption?.trim()) {
        const cap = document.createElement("div");
        cap.className = "kr-lay-slot-caption";
        cap.style.color = this.textColorHex;
        cap.textContent = meta.caption.trim();
        box.append(cap);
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
          ev.preventDefault();
          box.classList.add("is-drop-target");
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
        });
        box.addEventListener("dragleave", () => box.classList.remove("is-drop-target"));
        box.addEventListener("drop", (ev) => {
          ev.preventDefault();
          box.classList.remove("is-drop-target");
          const raw = ev.dataTransfer?.getData("text/plain");
          const id = raw ? Number(raw) : this.draggedFileId;
          if (id != null && Number.isFinite(id) && this.pool.some((f) => f.id === id)) {
            this.pushUndo();
            page.slotFiles[idx] = id;
            this.activeSlot = idx;
            this.selectionKind = "slot";
            this.renderAll();
          }
        });
      }
      wrap.append(box);
    });

    if (interactiveSlots && this.showSafe) {
      const sz = this.pageSizeMm();
      const safe = document.createElement("div");
      safe.className = "kr-lay-safe";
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

    // Main title/subtitle/body block (draggable, width-resizable, double-click inline editable!)
    const mainBox = this.effectiveMainText(page);
    const fontCss =
      this.fontFamily === "serif" ? "Georgia, 'Times New Roman', serif"
      : this.fontFamily === "mono" ? "'Courier New', ui-monospace, monospace"
      : "system-ui, -apple-system, sans-serif";
    if (mainBox && (page.title || page.subtitle || page.body || (interactiveSlots && this.editingInlineMain))) {
      const txt = document.createElement("div");
      const isMainSel = interactiveSlots && this.selectionKind === "mainText";
      txt.className = `kr-lay-text${interactiveSlots ? " is-interactive" : ""}${isMainSel ? " is-selected" : ""}`;
      txt.style.left = `${mainBox.x * 100}%`;
      txt.style.top = `${mainBox.y * 100}%`;
      txt.style.width = `${mainBox.w * 100}%`;
      txt.style.color = this.textColorHex;
      txt.style.textAlign = page.textAlign ?? "left";
      txt.style.fontFamily = fontCss;
      const sc = page.textFontScale ?? 1;
      if (sc !== 1) txt.style.fontSize = `${sc}em`;

      if (interactiveSlots && this.editingInlineMain) {
        const ta = document.createElement("textarea");
        ta.className = "kr-lay-inline-edit";
        ta.value = [page.title, page.body].filter(Boolean).join("\n");
        const commit = () => {
          const lines = ta.value.split("\n");
          this.pushUndo();
          page.title = lines[0] ?? "";
          page.body = lines.slice(1).join("\n");
          this.editingInlineMain = false;
          this.renderAll();
        };
        ta.addEventListener("blur", commit);
        txt.append(ta);
        queueMicrotask(() => ta.focus());
      } else {
        if (this.accentHex && (page.title || page.subtitle)) {
          const bar = document.createElement("div");
          bar.className = "kr-lay-accent-bar";
          bar.style.background = this.accentHex;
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
          this.selectionKind = "mainText";
          this.editingInlineMain = true;
          this.renderPreview();
        });
      }
      wrap.append(txt);
    }

    // Freeform extra text blocks
    (page.extraTexts ?? []).forEach((tb, eIdx) => {
      const el = document.createElement("div");
      const isSel = interactiveSlots && this.selectionKind === "extraText" && this.activeExtraTextIdx === eIdx;
      el.className = `kr-lay-extra-text${interactiveSlots ? " is-interactive" : ""}${isSel ? " is-selected" : ""}`;
      el.style.left = `${tb.x * 100}%`;
      el.style.top = `${tb.y * 100}%`;
      el.style.width = `${tb.w * 100}%`;
      el.style.color = tb.colorHex ?? this.textColorHex;
      el.style.textAlign = tb.align;
      el.style.fontFamily = fontCss;
      el.style.fontWeight = tb.bold ? "700" : "400";
      el.style.fontSize = `${Math.max(8, tb.fontSizePt * 0.9)}px`;

      if (interactiveSlots && this.editingInlineExtraIdx === eIdx) {
        const ta = document.createElement("textarea");
        ta.className = "kr-lay-inline-edit";
        ta.value = tb.text;
        const commit = () => {
          this.pushUndo();
          tb.text = ta.value;
          this.editingInlineExtraIdx = null;
          this.renderAll();
        };
        ta.addEventListener("blur", commit);
        el.append(ta);
        queueMicrotask(() => { ta.focus(); ta.select(); });
      } else {
        el.textContent = tb.text;
      }

      if (interactiveSlots) {
        this.attachTextDrag(el, wrap, page, "extraText", eIdx);
        el.addEventListener("dblclick", (ev) => {
          ev.stopPropagation();
          this.selectionKind = "extraText";
          this.activeExtraTextIdx = eIdx;
          this.editingInlineExtraIdx = eIdx;
          this.renderPreview();
        });
      }
      wrap.append(el);
    });

    // Running header / footer & automatic page numbers
    const isCoverOrBack = this.pages.length >= 2 && (pageIdx === 0 || pageIdx + 1 === this.pages.length);
    const showMeta = !(this.skipCoverNumbers && isCoverOrBack);
    if (showMeta) {
      const isLeftPage = pageIdx % 2 === 1;
      const edgePct = `${Math.max(3, Math.min(12, (this.marginMm / this.pageSizeMm().w) * 100))}%`;
      if (this.runningHeader.trim()) {
        const rh = document.createElement("span");
        rh.className = "kr-lay-running is-header";
        rh.style.color = this.textColorHex;
        if (isLeftPage) rh.style.left = edgePct; else rh.style.right = edgePct;
        rh.textContent = this.runningHeader.trim();
        wrap.append(rh);
      }
      if (this.runningFooter.trim()) {
        const rf = document.createElement("span");
        rf.className = "kr-lay-running is-footer";
        rf.style.color = this.textColorHex;
        if (isLeftPage) rf.style.right = edgePct; else rf.style.left = edgePct;
        rf.textContent = this.runningFooter.trim();
        wrap.append(rf);
      }
      if (this.pageNumbers) {
        const pn = document.createElement("span");
        pn.className = `kr-lay-running is-pnum ${this.pageNumberPos === "outer_top" ? "is-header" : "is-footer"}`;
        pn.style.color = this.textColorHex;
        if (this.pageNumberPos === "center_bottom") {
          pn.style.left = "50%"; pn.style.transform = "translateX(-50%)";
        } else if (isLeftPage) pn.style.left = edgePct;
        else pn.style.right = edgePct;
        pn.textContent = String(pageIdx + 1);
        wrap.append(pn);
      }
    }

    return wrap;
  }

  private renderPreflight(sheetsCount: number): void {
    const pfLines: HTMLElement[] = [];
    const pfHead = document.createElement("strong");
    pfHead.textContent = `${t("lay.preflight")} · ${this.colorMode.toUpperCase()} · ${this.targetDpi} DPI · ${t("lay.sheetsSummary", { p: this.pages.length, s: sheetsCount })}`;
    pfLines.push(pfHead);

    let emptySlots = 0;
    let lowestDpi = Infinity;
    let lowestPage = 0;
    const sz = this.pageSizeMm();
    const minOk = Math.round(this.targetDpi * 0.9);
    const minWarn = Math.round(this.targetDpi * 0.65);

    this.pages.forEach((pg, pidx) => {
      this.effectiveSlots(pg).forEach((slot, sidx) => {
        const fid = pg.slotFiles[sidx];
        const file = this.pool.find((f) => f.id === fid);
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
      s.textContent = t("lay.pfPadding", { n: 4 - (this.pages.length % 4) });
      pfLines.push(s);
    }
    if (this.colorMode === "cmyk" && this.bleedMm === 0) {
      const s = document.createElement("span"); s.className = "kr-layout-pf-warn";
      s.textContent = t("lay.pfBleedWarn");
      pfLines.push(s);
    }
    if (emptySlots > 0) {
      const s = document.createElement("span"); s.className = "kr-layout-pf-warn";
      s.textContent = t("lay.pfEmptySlots", { n: emptySlots });
      pfLines.push(s);
    }
    if (Number.isFinite(lowestDpi)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `kr-lay-pf-link ${lowestDpi >= minOk ? "kr-layout-pf-ok" : lowestDpi >= minWarn ? "kr-layout-pf-warn" : "kr-layout-pf-bad"}`;
      btn.textContent = t("lay.pfLowDpi", { dpi: lowestDpi, p: lowestPage + 1 });
      btn.addEventListener("click", () => {
        this.activePage = lowestPage; this.activeSlot = 0; this.viewMode = "page";
        this.syncViewBtns(); this.renderAll();
      });
      pfLines.push(btn);
    }
    if (emptySlots === 0 && Number.isFinite(lowestDpi) && lowestDpi >= minOk && !(this.colorMode === "cmyk" && this.bleedMm === 0)) {
      const ok = document.createElement("span"); ok.className = "kr-layout-pf-ok";
      ok.textContent = t("lay.pfAllOk", { dpi: this.targetDpi });
      pfLines.push(ok);
    }

    const activePg = this.currentPage();
    if (activePg) {
      this.effectiveSlots(activePg).forEach((slot, idx) => {
        const file = this.pool.find((f) => f.id === activePg.slotFiles[idx]);
        if (!file) return;
        const line = document.createElement("span");
        if (file.width && file.height) {
          const z = activePg.slotMeta[idx]?.zoom ?? 1;
          const dpi = Math.round(Math.min(file.width / z / ((slot.w * sz.w) / 25.4), file.height / z / ((slot.h * sz.h) / 25.4)));
          line.className = dpi >= minOk ? "kr-layout-pf-ok" : dpi >= minWarn ? "kr-layout-pf-warn" : "kr-layout-pf-bad";
          line.textContent = `#${idx + 1} ${file.fileName}: ~${dpi} DPI`;
        } else {
          line.className = "kr-layout-pf-ok"; line.textContent = `#${idx + 1} ${file.fileName}: OK`;
        }
        pfLines.push(line);
      });
    }
    this.preflight.replaceChildren(...pfLines);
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
      this.sheetNav.hidden = false;

      const sz = this.pageSizeMm();
      const aspect = sz.w / sz.h;
      const isPair = leftIdx != null && rightIdx != null;
      const maxH = 540;
      const maxW = isPair ? 390 : 460;
      const pw = Math.min(maxW, maxH * aspect);
      const ph = pw / aspect;

      const makeReaderPage = (idx: number, side: "left" | "right" | "solo"): HTMLElement => {
        const box = document.createElement("div");
        box.className = `kr-lay-reader-page is-${side}`;
        box.style.width = `${pw}px`; box.style.height = `${ph}px`;
        const pg = this.pages[idx];
        box.style.background = pg?.paperHex ?? this.paperHex;
        if (pg) box.append(this.buildPageContentEl(pg, idx, false));
        box.addEventListener("click", () => this.stepSpread(side === "left" ? -1 : 1));
        return box;
      };
      const children: HTMLElement[] = [];
      if (isPair) {
        const gutter = document.createElement("div"); gutter.className = "kr-lay-reader-gutter";
        children.push(makeReaderPage(leftIdx!, "left"), gutter, makeReaderPage(rightIdx!, "right"));
      } else {
        children.push(makeReaderPage(leftIdx ?? rightIdx ?? 0, "solo"));
      }
      this.readerWrap.style.animation = "none";
      void this.readerWrap.offsetWidth;
      this.readerWrap.style.animation = "";
      this.readerWrap.replaceChildren(...children);
      this.sheet.hidden = true;
      this.readerWrap.hidden = false;
      return;
    }

    this.sheet.hidden = false;
    this.readerWrap.hidden = true;

    if (isSheet) {
      const prev = document.createElement("button"); prev.type = "button"; prev.textContent = "‹"; prev.disabled = this.activeSheet === 0;
      prev.addEventListener("click", () => { this.activeSheet--; this.renderPreview(); });
      const lbl = document.createElement("span"); lbl.textContent = `${sheetObj.tag} (${this.activeSheet + 1}/${sheets.length})`;
      const next = document.createElement("button"); next.type = "button"; next.textContent = "›"; next.disabled = this.activeSheet >= sheets.length - 1;
      next.addEventListener("click", () => { this.activeSheet++; this.renderPreview(); });
      this.sheetNav.replaceChildren(prev, lbl, next);
      this.sheetNav.hidden = false;
    } else {
      const lbl = document.createElement("span"); lbl.textContent = `${this.activePage + 1}/${this.pages.length} · ${this.pageLabel(this.activePage)}`;
      const prev = document.createElement("button"); prev.type = "button"; prev.textContent = "‹"; prev.disabled = this.activePage === 0;
      prev.addEventListener("click", () => { this.activePage--; this.activeSlot = 0; this.renderAll(); });
      const next = document.createElement("button"); next.type = "button"; next.textContent = "›"; next.disabled = this.activePage >= this.pages.length - 1;
      next.addEventListener("click", () => { this.activePage++; this.activeSlot = 0; this.renderAll(); });
      this.sheetNav.replaceChildren(prev, lbl, next);
      this.sheetNav.hidden = false;
    }

    const { w: pageW, h: pageH } = isSheet ? this.sheetSizeMm() : this.pageSizeMm();
    const bleed = this.bleedMm;
    const slug = this.cropMarks || this.colorBar ? 10 : 0;
    const totalW = pageW + 2 * (bleed + slug);
    const totalH = pageH + 2 * (bleed + slug);
    const scale = 600 / Math.max(totalW, totalH);
    const px = (mmVal: number) => mmVal * scale;

    this.sheet.style.width = `${px(totalW)}px`;
    this.sheet.style.height = `${px(totalH)}px`;

    const bleedEl = document.createElement("div");
    bleedEl.className = "kr-lay-bleed";
    bleedEl.style.left = `${px(slug)}px`; bleedEl.style.top = `${px(slug)}px`;
    bleedEl.style.width = `${px(pageW + 2 * bleed)}px`; bleedEl.style.height = `${px(pageH + 2 * bleed)}px`;
    bleedEl.style.background = isSheet ? this.paperHex : (this.currentPage()?.paperHex ?? this.paperHex);

    const trimEl = document.createElement("div");
    trimEl.className = "kr-lay-trim";
    trimEl.style.left = `${px(slug + bleed)}px`; trimEl.style.top = `${px(slug + bleed)}px`;
    trimEl.style.width = `${px(pageW)}px`; trimEl.style.height = `${px(pageH)}px`;
    trimEl.style.background = isSheet ? this.paperHex : (this.currentPage()?.paperHex ?? this.paperHex);

    if (isSheet) {
      const cwPct = 100 / sheetObj.cols;
      const chPct = 100 / sheetObj.rows;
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
          cell.addEventListener("click", () => {
            this.activePage = pl.pageIdx!; this.viewMode = "page";
            this.syncViewBtns(); this.renderAll();
          });
        } else {
          tag.textContent = t("lay.blank");
        }
        cell.append(inner, tag);
        trimEl.append(cell);
      }
    } else {
      const page = this.currentPage();
      if (page) trimEl.append(this.buildPageContentEl(page, this.activePage, true));
    }

    const ns = "http://www.w3.org/2000/svg";
    const svg = document.createElementNS(ns, "svg");
    svg.setAttribute("class", "kr-lay-marks");
    svg.setAttribute("viewBox", `0 0 ${totalW} ${totalH}`);
    const ln = (x1: number, y1: number, x2: number, y2: number, color = "#e5e5e5", sw = "0.35", dash = "") => {
      const l = document.createElementNS(ns, "line");
      l.setAttribute("x1", String(x1)); l.setAttribute("y1", String(y1));
      l.setAttribute("x2", String(x2)); l.setAttribute("y2", String(y2));
      l.setAttribute("stroke", color); l.setAttribute("stroke-width", sw);
      if (dash) l.setAttribute("stroke-dasharray", dash);
      return l;
    };
    const tx = slug + bleed;
    const ty = slug + bleed;
    if (isSheet && this.foldGuides) {
      for (let c = 1; c < sheetObj.cols; c++) {
        const fx = tx + (pageW / sheetObj.cols) * c;
        svg.append(ln(fx, ty, fx, ty + pageH, "#4fa3e0", "0.55", "2.5 2"));
      }
      for (let r = 1; r < sheetObj.rows; r++) {
        const fy = ty + (pageH / sheetObj.rows) * r;
        svg.append(ln(tx, fy, tx + pageW, fy, "#4fa3e0", "0.55", "2.5 2"));
      }
      if (sheetObj.cutSlitMiddle && sheetObj.cols === 4 && sheetObj.rows === 2) {
        const cw = pageW / 4; const my = ty + pageH / 2;
        svg.append(ln(tx + cw, my, tx + cw * 3, my, "#ef4444", "1.1", "3 1.5"));
      }
    }
    if (this.cropMarks) {
      const off = bleed + 1.5; const len = 6;
      const corners: Array<[number, number, number, number]> = [
        [tx, ty, -1, -1], [tx + pageW, ty, 1, -1],
        [tx, ty + pageH, -1, 1], [tx + pageW, ty + pageH, 1, 1],
      ];
      for (const [cx, cy, sx, sy] of corners) {
        svg.append(ln(cx + sx * off, cy, cx + sx * (off + len), cy));
        svg.append(ln(cx, cy + sy * off, cx, cy + sy * (off + len)));
      }
      const mids: Array<[number, number]> = [
        [tx + pageW / 2, ty - bleed - 4.5], [tx + pageW / 2, ty + pageH + bleed + 4.5],
        [tx - bleed - 4.5, ty + pageH / 2], [tx + pageW + bleed + 4.5, ty + pageH / 2],
      ];
      for (const [mx, my] of mids) {
        const c = document.createElementNS(ns, "circle");
        c.setAttribute("cx", String(mx)); c.setAttribute("cy", String(my));
        c.setAttribute("r", "1.8"); c.setAttribute("fill", "none");
        c.setAttribute("stroke", "#e5e5e5"); c.setAttribute("stroke-width", "0.3");
        svg.append(c, ln(mx - 2.8, my, mx + 2.8, my), ln(mx, my - 2.8, mx, my + 2.8));
      }
    }
    if (this.colorBar) {
      const colors = ["#00aeef", "#ec008c", "#fff200", "#111111", "#808080", "#cccccc", "#2e3192", "#00a651", "#ed1c24"];
      let bx = tx; const by = totalH - 5.4;
      for (const col of colors) {
        const r = document.createElementNS(ns, "rect");
        r.setAttribute("x", String(bx)); r.setAttribute("y", String(by));
        r.setAttribute("width", "5"); r.setAttribute("height", "3.2");
        r.setAttribute("fill", col);
        svg.append(r);
        bx += 5.8;
      }
    }
    this.sheet.replaceChildren(bleedEl, trimEl, svg);
  }

  private async exportPdf(): Promise<void> {
    const out = await saveDialog({
      title: t("lay.exportPdf"),
      defaultPath: `skimre-${this.imposition}-${this.paper.id}-${this.colorMode}-${this.targetDpi}dpi.pdf`,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (!out) return;
    const { w: pageW, h: pageH } = this.pageSizeMm();
    const pages: PrintPageInput[] = this.pages.map((p, i) => {
      const slotDefs = this.effectiveSlots(p);
      const slots: PrintSlotInput[] = slotDefs.flatMap((s, idx) => {
        const fid = p.slotFiles[idx];
        if (fid == null) return [];
        const meta = p.slotMeta[idx] ?? {};
        return [{
          fileId: fid,
          xMm: s.x * pageW, yMm: s.y * pageH, wMm: s.w * pageW, hMm: s.h * pageH,
          fit: meta.fit ?? this.fit,
          zoom: meta.zoom ?? 1, focalX: meta.focalX ?? 0.5, focalY: meta.focalY ?? 0.5,
          rotateDeg: meta.rotateDeg ?? 0, caption: meta.caption ?? "",
          borderMm: meta.borderMm ?? 0, borderHex: meta.borderHex ?? "",
        }];
      });
      const mainBox = this.effectiveMainText(p);
      const extraTexts: PrintTextBlockInput[] = (p.extraTexts ?? []).map((tb) => ({
        xMm: tb.x * pageW, yMm: tb.y * pageH, wMm: tb.w * pageW,
        text: tb.text, fontSizePt: tb.fontSizePt, bold: tb.bold,
        align: tb.align, colorHex: tb.colorHex ?? "",
      }));
      return {
        label: this.pageLabel(i),
        title: p.title, subtitle: p.subtitle, body: p.body,
        textXMm: (mainBox?.x ?? 0.08) * pageW,
        textYMm: (mainBox?.y ?? 0.8) * pageH,
        textWMm: (mainBox?.w ?? 0.84) * pageW,
        paperHex: p.paperHex ?? "",
        textAlign: p.textAlign ?? "left",
        textFontScale: p.textFontScale ?? 1,
        extraTexts,
        slots,
      };
    });

    this.exportBtn.disabled = true;
    this.statusEl.textContent = t("lay.exporting");
    try {
      const saved = await exportPrintLayoutPdf({
        outputPath: out, pageWMm: pageW, pageHMm: pageH,
        bleedMm: this.bleedMm, cropMarks: this.cropMarks,
        colorBar: this.colorBar, foldGuides: this.foldGuides,
        colorMode: this.colorMode, imposition: this.imposition,
        paperHex: this.paperHex, fontFamily: this.fontFamily,
        styleKind: this.styleKind, grayscale: this.grayscale,
        textColorHex: this.textColorHex, accentHex: this.accentHex,
        targetDpi: this.targetDpi, jpegQuality: this.jpegQuality,
        marginMm: this.marginMm, gutterMm: this.gutterMm,
        pageNumbers: this.pageNumbers, pageNumberPos: this.pageNumberPos,
        skipCoverNumbers: this.skipCoverNumbers,
        runningHeader: this.runningHeader, runningFooter: this.runningFooter,
        pages,
      });
      this.statusEl.textContent = t("lay.exported", { path: saved });
      this.host.status(t("lay.exported", { path: saved }));
    } catch (err) {
      this.statusEl.textContent = t("lay.exportErr", { err: String(err) });
      this.host.status(t("lay.exportErr", { err: String(err) }), true);
    } finally {
      this.exportBtn.disabled = false;
    }
  }
}
