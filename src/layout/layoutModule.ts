// Blog, Print Layout & Multi-page Zine Module — CMYK/RGB, bleed, crop/reg marks, fold imposition,
// project save/load, undo/redo, per-slot framing/captions, pagination, running headers/footers,
// drag-and-drop, custom paper sizes, binding gutter, whole-document preflight, and PDF export.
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
} from "../api";
import { t } from "../i18n";
import { createHelpBadge } from "../ui/helpDialog";
import { PUBLICATION_PRESETS, type PageTemplateId, type PublicationPreset } from "./layoutPresets";
import "./layoutModule.css";

type TemplateId = PageTemplateId;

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
  zoom?: number;     // 1.0..3.0
  focalX?: number;   // 0..1
  focalY?: number;   // 0..1
  rotateDeg?: number; // 0 | 90 | 180 | 270
  caption?: string;
}

interface PageState {
  template: TemplateId;
  title: string;
  subtitle: string;
  body: string;
  slotFiles: Array<number | null>;
  slotMeta: SlotMeta[];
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
  row: number; // 0 = top in DOM preview (note PDF row=0 is bottom!)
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

export interface LayoutHost {
  files(): FileEntry[];
  selected(): FileEntry[];
  status(msg: string, isError?: boolean): void;
}

export class LayoutModule {
  private readonly dialog = document.createElement("dialog");
  private readonly stage = document.createElement("div");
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

  // Pagination & running header/footer inputs
  private readonly pageNumsCb = document.createElement("input");
  private readonly numPosSel = document.createElement("select");
  private readonly skipCoversCb = document.createElement("input");
  private readonly headerIn = document.createElement("input");
  private readonly footerIn = document.createElement("input");

  // Per-slot inspector controls
  private readonly slotInspector = document.createElement("div");
  private readonly slotInspTitle = document.createElement("div");
  private readonly slotFitSel = document.createElement("select");
  private readonly slotZoomIn = document.createElement("input");
  private readonly slotZoomVal = document.createElement("span");
  private readonly slotFxIn = document.createElement("input");
  private readonly slotFxVal = document.createElement("span");
  private readonly slotFyIn = document.createElement("input");
  private readonly slotFyVal = document.createElement("span");
  private readonly slotCapIn = document.createElement("input");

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

    // Header: title + view switcher + project/undo + help + close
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
    this.viewPageBtn.addEventListener("click", () => {
      this.viewMode = "page";
      this.syncViewBtns();
      this.renderAll();
    });
    this.viewSheetBtn.addEventListener("click", () => {
      this.viewMode = "sheet";
      this.syncViewBtns();
      this.renderAll();
    });
    this.viewFlipBtn.addEventListener("click", () => {
      this.viewMode = "flip";
      this.activeSpread = 0;
      this.syncViewBtns();
      this.renderAll();
    });
    headMid.append(this.viewPageBtn, this.viewSheetBtn, this.viewFlipBtn);

    const headTools = document.createElement("div");
    headTools.className = "kr-lay-head-tools";
    this.undoBtn.type = "button";
    this.undoBtn.className = "kr-lay-btn";
    this.undoBtn.textContent = "↶";
    this.undoBtn.title = `${t("lay.undo")} (Ctrl+Z)`;
    this.undoBtn.addEventListener("click", () => this.undo());

    this.redoBtn.type = "button";
    this.redoBtn.className = "kr-lay-btn";
    this.redoBtn.textContent = "↷";
    this.redoBtn.title = `${t("lay.redo")} (Ctrl+Shift+Z)`;
    this.redoBtn.addEventListener("click", () => this.redo());

    const loadBtn = document.createElement("button");
    loadBtn.type = "button";
    loadBtn.className = "kr-lay-btn";
    loadBtn.textContent = t("lay.loadProj");
    loadBtn.addEventListener("click", () => { void this.loadProject(); });

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "kr-lay-btn";
    saveBtn.textContent = t("lay.saveProj");
    saveBtn.addEventListener("click", () => { void this.saveProject(); });

    const closeTop = document.createElement("button");
    closeTop.type = "button";
    closeTop.className = "kr-lay-btn";
    closeTop.textContent = t("action.cancel");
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
    const impSel = this.impSel;
    impSel.append(
      new Option(t("lay.imp.single"), "single"),
      new Option(t("lay.imp.booklet"), "booklet"),
      new Option(t("lay.imp.mini8"), "mini_zine_8"),
      new Option(t("lay.imp.trifold"), "trifold"),
      new Option(t("lay.imp.half"), "half_fold"),
    );
    impSel.addEventListener("change", () => {
      this.pushUndo();
      this.imposition = impSel.value as PrintImposition;
      this.activeSheet = 0;
      if (this.imposition !== "single") {
        this.viewMode = "sheet";
        this.syncViewBtns();
      }
      this.renderAll();
    });
    impLbl.append(impSel);

    const paperLbl = document.createElement("label");
    paperLbl.textContent = t("lay.paper");
    const paperSel = this.paperSel;
    for (const p of PAPERS) {
      paperSel.append(new Option(p.id === "custom" ? t("lay.customSize") : p.label, p.id));
    }
    paperSel.addEventListener("change", () => {
      this.pushUndo();
      this.paper = PAPERS.find((p) => p.id === paperSel.value) ?? PAPERS[0]!;
      this.renderAll();
    });
    paperLbl.append(paperSel);

    // Custom paper width/height inputs
    this.customSizeRow.className = "kr-lay-pair";
    const cwLbl = document.createElement("label");
    cwLbl.textContent = t("lay.widthMm");
    this.customWIn.type = "number";
    this.customWIn.min = "50"; this.customWIn.max = "600"; this.customWIn.step = "1";
    this.customWIn.addEventListener("change", () => {
      this.pushUndo();
      this.customWMm = Math.max(50, Math.min(600, Number(this.customWIn.value) || 210));
      this.renderAll();
    });
    cwLbl.append(this.customWIn);
    const chLbl = document.createElement("label");
    chLbl.textContent = t("lay.heightMm");
    this.customHIn.type = "number";
    this.customHIn.min = "50"; this.customHIn.max = "600"; this.customHIn.step = "1";
    this.customHIn.addEventListener("change", () => {
      this.pushUndo();
      this.customHMm = Math.max(50, Math.min(600, Number(this.customHIn.value) || 297));
      this.renderAll();
    });
    chLbl.append(this.customHIn);
    this.customSizeRow.append(cwLbl, chLbl);

    const oriRow = document.createElement("div");
    oriRow.className = "kr-layout-row";
    this.portBtn.type = "button"; this.landBtn.type = "button";
    this.portBtn.textContent = t("lay.portrait");
    this.landBtn.textContent = t("lay.landscape");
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
      const spec = templateSpec(page.template);
      page.slotFiles = spec.slots.map((_, i) => prev[i] ?? this.pool[i % Math.max(1, this.pool.length)]?.id ?? null);
      page.slotMeta = spec.slots.map((_, i) => prevMeta[i] ? { ...prevMeta[i] } : {});
      this.activeSlot = 0;
      this.renderAll();
    });
    tplLbl.append(this.tplSel);

    // Per-slot Inspector
    this.slotInspector.className = "kr-lay-slot-inspector";
    this.slotInspTitle.className = "kr-lay-sec-title";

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
        ? this.slotFitSel.value
        : undefined;
      this.renderPreview();
    });
    sFitLbl.append(this.slotFitSel);

    const mkSlider = (
      label: string,
      input: HTMLInputElement,
      valEl: HTMLSpanElement,
      min: number,
      max: number,
      step: number,
      onInput: () => void,
    ) => {
      const row = document.createElement("div");
      row.className = "kr-lay-slider-row";
      const sp = document.createElement("span");
      sp.textContent = label;
      input.type = "range";
      input.min = String(min);
      input.max = String(max);
      input.step = String(step);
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

    const slotBtns = document.createElement("div");
    slotBtns.className = "kr-layout-row";
    const rotBtn = document.createElement("button");
    rotBtn.type = "button";
    rotBtn.textContent = t("lay.slotRotate");
    rotBtn.addEventListener("click", () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      this.pushUndo();
      meta.rotateDeg = ((meta.rotateDeg ?? 0) + 90) % 360;
      this.renderPreview();
    });
    const swapBtn = document.createElement("button");
    swapBtn.type = "button";
    swapBtn.textContent = t("lay.slotSwap");
    swapBtn.addEventListener("click", () => this.swapActiveSlotNext());
    const clearBtn = document.createElement("button");
    clearBtn.type = "button";
    clearBtn.textContent = t("lay.slotClear");
    clearBtn.addEventListener("click", () => {
      const p = this.currentPage();
      if (!p || this.activeSlot >= p.slotFiles.length) return;
      this.pushUndo();
      p.slotFiles[this.activeSlot] = null;
      p.slotMeta[this.activeSlot] = {};
      this.renderAll();
    });
    slotBtns.append(rotBtn, swapBtn, clearBtn);

    const sCapLbl = document.createElement("label");
    sCapLbl.textContent = t("lay.slotCaption");
    this.slotCapIn.type = "text";
    this.slotCapIn.placeholder = t("lay.slotCaptionPh");
    this.slotCapIn.addEventListener("input", () => {
      const meta = this.ensureActiveSlotMeta();
      if (!meta) return;
      meta.caption = this.slotCapIn.value;
      this.renderPreview();
    });
    sCapLbl.append(this.slotCapIn);

    this.slotInspector.append(this.slotInspTitle, sFitLbl, zoomRow, fxRow, fyRow, sCapLbl, slotBtns);

    // Page text controls
    const txtHead = document.createElement("div");
    txtHead.className = "kr-lay-sec-title";
    txtHead.textContent = t("lay.pageText");

    const titleLbl = document.createElement("label");
    titleLbl.textContent = t("lay.heading");
    this.titleIn.type = "text";
    this.titleIn.placeholder = t("lay.headingPh");
    this.titleIn.addEventListener("input", () => {
      const p = this.currentPage();
      if (p) { p.title = this.titleIn.value; this.renderPreview(); this.renderPagesList(); }
    });
    titleLbl.append(this.titleIn);

    const subLbl = document.createElement("label");
    subLbl.textContent = t("lay.subtitle");
    this.subIn.type = "text";
    this.subIn.placeholder = t("lay.subtitlePh");
    this.subIn.addEventListener("input", () => {
      const p = this.currentPage();
      if (p) { p.subtitle = this.subIn.value; this.renderPreview(); }
    });
    subLbl.append(this.subIn);

    const bodyLbl = document.createElement("label");
    bodyLbl.textContent = t("lay.body");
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
    this.cmykBtn.textContent = t("lay.colorCmyk");
    this.rgbBtn.textContent = t("lay.colorRgb");
    this.cmykBtn.addEventListener("click", () => { this.pushUndo(); this.colorMode = "cmyk"; this.renderAll(); });
    this.rgbBtn.addEventListener("click", () => { this.pushUndo(); this.colorMode = "rgb"; this.renderAll(); });
    csRow.append(this.cmykBtn, this.rgbBtn);

    const tintLbl = document.createElement("label");
    tintLbl.textContent = t("lay.paperTint");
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

    const fontLbl = document.createElement("label");
    fontLbl.textContent = t("lay.font");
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

    const bleedLbl = document.createElement("label");
    bleedLbl.textContent = t("lay.bleed");
    this.bleedSel.append(new Option("0 mm", "0"), new Option("3 mm", "3"), new Option("5 mm", "5"), new Option("8 mm", "8"));
    this.bleedSel.value = "3";
    this.bleedSel.addEventListener("change", () => { this.pushUndo(); this.bleedMm = Number(this.bleedSel.value); this.renderAll(); });
    bleedLbl.append(this.bleedSel);

    const mgRow = document.createElement("div");
    mgRow.className = "kr-lay-pair";
    const mLbl = document.createElement("label");
    mLbl.textContent = t("lay.marginMm");
    this.marginIn.type = "number"; this.marginIn.min = "0"; this.marginIn.max = "40"; this.marginIn.step = "1";
    this.marginIn.addEventListener("change", () => {
      this.pushUndo();
      this.marginMm = Math.max(0, Math.min(40, Number(this.marginIn.value) || 0));
      this.renderPreview();
    });
    mLbl.append(this.marginIn);
    const gLbl = document.createElement("label");
    gLbl.textContent = t("lay.gutterMm");
    this.gutterIn.type = "number"; this.gutterIn.min = "0"; this.gutterIn.max = "30"; this.gutterIn.step = "1";
    this.gutterIn.addEventListener("change", () => {
      this.pushUndo();
      this.gutterMm = Math.max(0, Math.min(30, Number(this.gutterIn.value) || 0));
      this.renderPreview();
    });
    gLbl.append(this.gutterIn);
    mgRow.append(mLbl, gLbl);

    const dpiLbl = document.createElement("label");
    dpiLbl.textContent = t("lay.dpi");
    this.dpiSel.append(
      new Option(t("lay.dpi150"), "150"),
      new Option(t("lay.dpi200"), "200"),
      new Option(t("lay.dpi300"), "300"),
    );
    this.dpiSel.value = "200";
    this.dpiSel.addEventListener("change", () => {
      this.targetDpi = Number(this.dpiSel.value) || 200;
      this.renderPreview();
    });
    dpiLbl.append(this.dpiSel);

    const jqRow = mkSlider(t("lay.jpegQ"), this.jpegQIn, this.jpegQVal, 70, 98, 1, () => {
      this.jpegQuality = Number(this.jpegQIn.value) || 90;
      this.jpegQVal.textContent = `${this.jpegQuality}`;
    });

    const fitRow = document.createElement("div");
    fitRow.className = "kr-layout-row";
    this.coverBtn.type = "button"; this.containBtn.type = "button";
    this.coverBtn.textContent = t("lay.fitCover");
    this.containBtn.textContent = t("lay.fitContain");
    this.coverBtn.addEventListener("click", () => { this.pushUndo(); this.fit = "cover"; this.renderAll(); });
    this.containBtn.addEventListener("click", () => { this.pushUndo(); this.fit = "contain"; this.renderAll(); });
    fitRow.append(this.coverBtn, this.containBtn);

    const bwLbl = document.createElement("label");
    bwLbl.className = "kr-lay-check";
    this.bwCb.type = "checkbox";
    this.bwCb.checked = this.grayscale;
    this.bwCb.addEventListener("change", () => { this.pushUndo(); this.grayscale = this.bwCb.checked; this.renderAll(); });
    bwLbl.append(this.bwCb, document.createTextNode(t("lay.bwMode")));

    const mkCheck = (label: string, initial: boolean, onChange: (v: boolean) => void) => {
      const l = document.createElement("label");
      l.className = "kr-lay-check";
      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.checked = initial;
      cb.addEventListener("change", () => { onChange(cb.checked); this.renderAll(); });
      l.append(cb, document.createTextNode(label));
      return l;
    };
    const marksCb = mkCheck(t("lay.cropMarks"), this.cropMarks, (v) => { this.cropMarks = v; });
    const barCb = mkCheck(t("lay.colorBar"), this.colorBar, (v) => { this.colorBar = v; });
    const foldCb = mkCheck(t("lay.foldGuides"), this.foldGuides, (v) => { this.foldGuides = v; });
    const safeCb = mkCheck(t("lay.safeZone"), this.showSafe, (v) => { this.showSafe = v; });

    const advDetails = document.createElement("details");
    advDetails.className = "kr-lay-adv";
    const advSum = document.createElement("summary");
    advSum.textContent = t("lay.advancedPrint");
    const advBody = document.createElement("div");
    advBody.className = "kr-lay-adv-body";
    advBody.append(csRow, tintLbl, fontLbl, bleedLbl, mgRow, dpiLbl, jqRow, fitRow, bwLbl, marksCb, barCb, foldCb, safeCb);
    advDetails.append(advSum, advBody);

    // Pagination & Running Header/Footer collapsible section
    const pagDetails = document.createElement("details");
    pagDetails.className = "kr-lay-adv";
    const pagSum = document.createElement("summary");
    pagSum.textContent = t("lay.pagination");
    const pagBody = document.createElement("div");
    pagBody.className = "kr-lay-adv-body";

    const pnLbl = document.createElement("label");
    pnLbl.className = "kr-lay-check";
    this.pageNumsCb.type = "checkbox";
    this.pageNumsCb.addEventListener("change", () => { this.pageNumbers = this.pageNumsCb.checked; this.renderPreview(); });
    pnLbl.append(this.pageNumsCb, document.createTextNode(t("lay.pageNums")));

    const npLbl = document.createElement("label");
    npLbl.textContent = t("lay.numPos");
    this.numPosSel.append(
      new Option(t("lay.numOuterBottom"), "outer_bottom"),
      new Option(t("lay.numCenterBottom"), "center_bottom"),
      new Option(t("lay.numOuterTop"), "outer_top"),
    );
    this.numPosSel.addEventListener("change", () => {
      this.pageNumberPos = this.numPosSel.value as PrintPageNumPos;
      this.renderPreview();
    });
    npLbl.append(this.numPosSel);

    const scLbl = document.createElement("label");
    scLbl.className = "kr-lay-check";
    this.skipCoversCb.type = "checkbox";
    this.skipCoversCb.addEventListener("change", () => { this.skipCoverNumbers = this.skipCoversCb.checked; this.renderPreview(); });
    scLbl.append(this.skipCoversCb, document.createTextNode(t("lay.skipCovers")));

    const rhLbl = document.createElement("label");
    rhLbl.textContent = t("lay.runningHeader");
    this.headerIn.type = "text";
    this.headerIn.placeholder = t("lay.runningHeaderPh");
    this.headerIn.addEventListener("input", () => { this.runningHeader = this.headerIn.value; this.renderPreview(); });
    rhLbl.append(this.headerIn);

    const rfLbl = document.createElement("label");
    rfLbl.textContent = t("lay.runningFooter");
    this.footerIn.type = "text";
    this.footerIn.placeholder = t("lay.runningFooterPh");
    this.footerIn.addEventListener("input", () => { this.runningFooter = this.footerIn.value; this.renderPreview(); });
    rfLbl.append(this.footerIn);

    pagBody.append(pnLbl, npLbl, scLbl, rhLbl, rfLbl);
    pagDetails.append(pagSum, pagBody);

    this.foldNote.className = "kr-layout-fold-note";
    this.preflight.className = "kr-layout-preflight";

    side.append(
      impLbl, paperLbl, this.customSizeRow, oriRow, tplLbl,
      this.slotInspector,
      txtHead, titleLbl, subLbl, bodyLbl,
      pagDetails,
      advDetails,
      this.foldNote, this.preflight,
    );

    // CENTER STAGE
    this.stage.className = "kr-layout-stage";
    this.sheetNav.className = "kr-lay-sheet-nav";
    this.sheet.className = "kr-lay-sheet";
    this.readerWrap.className = "kr-lay-reader";
    this.readerWrap.hidden = true;
    this.stage.append(this.sheetNav, this.sheet, this.readerWrap);

    // RIGHT PANEL: Multi-page manager + Photo pool
    const right = document.createElement("aside");
    right.className = "kr-layout-right";

    const pagesHead = document.createElement("div");
    pagesHead.className = "kr-lay-sec-title";
    pagesHead.textContent = t("lay.pages");

    const pagesActs = document.createElement("div");
    pagesActs.className = "kr-layout-row";
    pagesActs.style.flexWrap = "wrap";
    const addPageBtn = document.createElement("button");
    addPageBtn.type = "button";
    addPageBtn.textContent = t("lay.addPage");
    addPageBtn.addEventListener("click", () => this.addInnerPage());

    const dupPageBtn = document.createElement("button");
    dupPageBtn.type = "button";
    dupPageBtn.textContent = t("lay.dupPage");
    dupPageBtn.addEventListener("click", () => this.duplicateActivePage());

    const colBtn = document.createElement("button");
    colBtn.type = "button";
    colBtn.textContent = t("lay.addColophon");
    colBtn.addEventListener("click", () => this.addColophonPage());

    const zineBtn = document.createElement("button");
    zineBtn.type = "button";
    zineBtn.textContent = t("lay.newZine8");
    zineBtn.addEventListener("click", () => {
      this.pushUndo();
      this.buildZinePreset(8);
      this.imposition = "mini_zine_8";
      impSel.value = "mini_zine_8";
      this.activeSheet = 0;
      this.viewMode = "sheet";
      this.syncViewBtns();
      this.renderAll();
    });
    pagesActs.append(addPageBtn, dupPageBtn, colBtn, zineBtn);

    this.pagesList.className = "kr-lay-pages";

    const poolHead = document.createElement("div");
    poolHead.className = "kr-lay-sec-title";
    poolHead.textContent = t("lay.photos");
    const autoFillBtn = document.createElement("button");
    autoFillBtn.type = "button";
    autoFillBtn.className = "kr-lay-btn";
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
    const acts = document.createElement("div");
    acts.className = "kr-layout-actions";
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = "kr-lay-btn";
    closeBtn.textContent = t("action.cancel");
    closeBtn.addEventListener("click", () => this.close());
    this.exportBtn = document.createElement("button");
    this.exportBtn.type = "button";
    this.exportBtn.className = "kr-lay-primary";
    this.exportBtn.textContent = t("lay.exportPdf");
    this.exportBtn.addEventListener("click", () => { void this.exportPdf(); });
    acts.append(closeBtn, this.exportBtn);
    foot.append(this.statusEl, acts);

    this.presetsBar.className = "kr-lay-presets";
    this.presetsBar.setAttribute("aria-label", t("lay.presets"));
    shell.append(head, this.presetsBar, main, foot);
    this.dialog.append(shell);
    document.body.append(this.dialog);

    this.dialog.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") { ev.preventDefault(); this.close(); return; }
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLTextAreaElement || ev.target instanceof HTMLSelectElement) return;
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "z") {
        ev.preventDefault();
        if (ev.shiftKey) this.redo();
        else this.undo();
        return;
      }
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "y") {
        ev.preventDefault();
        this.redo();
        return;
      }
      if (this.viewMode === "flip") {
        if (ev.key === "ArrowRight" || ev.key === " ") { ev.preventDefault(); this.stepSpread(1); }
        else if (ev.key === "ArrowLeft") { ev.preventDefault(); this.stepSpread(-1); }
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
    this.syncViewBtns();
    this.statusEl.textContent = t("lay.hint");
    document.body.classList.add("kr-layout-mode");
    window.dispatchEvent(new CustomEvent("kornrom:layout-opened"));
    this.dialog.showModal();
    this.renderAll();
  }

  close(): void {
    if (this.dialog.open) this.dialog.close();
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
      })),
    };
  }

  private restoreProject(data: Partial<LayoutProjectFile>): void {
    if (data.activePresetId !== undefined) this.activePresetId = data.activePresetId;
    if (typeof data.customWMm === "number") this.customWMm = Math.max(50, Math.min(600, data.customWMm));
    if (typeof data.customHMm === "number") this.customHMm = Math.max(50, Math.min(600, data.customHMm));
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
    if (typeof data.bleedMm === "number") this.bleedMm = Math.max(0, Math.min(12, data.bleedMm));
    if (typeof data.marginMm === "number") this.marginMm = Math.max(0, Math.min(40, data.marginMm));
    if (typeof data.gutterMm === "number") this.gutterMm = Math.max(0, Math.min(30, data.gutterMm));
    if (typeof data.targetDpi === "number") this.targetDpi = [150, 200, 300].includes(data.targetDpi) ? data.targetDpi : 200;
    if (typeof data.jpegQuality === "number") this.jpegQuality = Math.max(70, Math.min(98, data.jpegQuality));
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
        const spec = templateSpec(p.template);
        return {
          template: p.template,
          title: p.title ?? "",
          subtitle: p.subtitle ?? "",
          body: p.body ?? "",
          slotFiles: spec.slots.map((_, i) => p.slotFiles?.[i] ?? null),
          slotMeta: spec.slots.map((_, i) => ({ ...(p.slotMeta?.[i] ?? {}) })),
        };
      });
      this.activePage = Math.max(0, Math.min(this.activePage, this.pages.length - 1));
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
      if (parsed.version !== 1 || !Array.isArray(parsed.pages)) {
        throw new Error("Ukjent prosjektformat");
      }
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
    const spec = templateSpec(p.template);
    if (!spec.slots.length) return null;
    const idx = Math.min(this.activeSlot, spec.slots.length - 1);
    while (p.slotMeta.length < spec.slots.length) p.slotMeta.push({});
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
    const slotMeta = spec.slots.map(() => ({}));
    return { template, title, subtitle, body, slotFiles, slotMeta };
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
      w: Math.round(sz.w),
      h: Math.round(sz.h),
      paper: this.paper.id === "custom" ? t("lay.customSize") : this.paper.label,
      cs: this.colorMode.toUpperCase(),
      dpi: this.targetDpi,
      font: this.fontFamily,
      bleed: this.bleedMm,
      date: today,
    });
    const pg: PageState = {
      template: "text",
      title: t("lay.defaultBackTitle"),
      subtitle: this.runningHeader || "Skimre Print",
      body,
      slotFiles: [],
      slotMeta: [],
    };
    const insertAt = Math.max(1, this.pages.length - 1);
    this.pages.splice(insertAt, 0, pg);
    this.activePage = insertAt;
    this.activeSlot = 0;
    this.renderAll();
  }

  private duplicateActivePage(): void {
    const p = this.currentPage();
    if (!p) return;
    this.pushUndo();
    const copy: PageState = {
      template: p.template,
      title: p.title,
      subtitle: p.subtitle,
      body: p.body,
      slotFiles: [...p.slotFiles],
      slotMeta: p.slotMeta.map((m) => ({ ...m })),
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
    this.activePage = Math.max(0, Math.min(this.activePage, this.pages.length - 1));
    this.renderAll();
  }

  private autoFillPages(): void {
    let cursor = 0;
    for (const p of this.pages) {
      const spec = templateSpec(p.template);
      p.slotFiles = spec.slots.map((_, i) => this.pool[(cursor + i) % this.pool.length]?.id ?? null);
      while (p.slotMeta.length < spec.slots.length) p.slotMeta.push({});
      cursor += spec.slots.length;
    }
    this.renderAll();
  }

  private syncViewBtns(): void {
    this.viewPageBtn.setAttribute("aria-pressed", String(this.viewMode === "page"));
    this.viewSheetBtn.setAttribute("aria-pressed", String(this.viewMode === "sheet"));
    this.viewFlipBtn.setAttribute("aria-pressed", String(this.viewMode === "flip"));
  }

  private buildBookSpreads(): Array<[number | null, number | null]> {
    const n = this.pages.length;
    if (n <= 1) return [[null, 0]];
    const spreads: Array<[number | null, number | null]> = [[null, 0]];
    let i = 1;
    while (i < n) {
      if (i === n - 1) {
        spreads.push([i, null]);
        break;
      }
      spreads.push([i, i + 1]);
      i += 2;
    }
    return spreads;
  }

  private stepSpread(delta: number): void {
    const total = this.buildBookSpreads().length;
    const next = Math.max(0, Math.min(total - 1, this.activeSpread + delta));
    if (next !== this.activeSpread) {
      this.activeSpread = next;
      this.renderPreview();
    }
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
        pd.template,
        cursor,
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
      const nm = document.createElement("strong");
      nm.textContent = t(pr.nameKey);
      const ds = document.createElement("span");
      ds.textContent = `${pr.pages.length} s · ${pr.grayscale ? "B&W" : pr.fontFamily}`;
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
    this.titleIn.value = p.title;
    this.subIn.value = p.subtitle;
    this.bodyIn.value = p.body;

    // Sync active slot inspector
    const spec = templateSpec(p.template);
    if (!spec.slots.length) {
      this.slotInspector.hidden = true;
    } else {
      this.slotInspector.hidden = false;
      const idx = Math.min(this.activeSlot, spec.slots.length - 1);
      const m = p.slotMeta[idx] ?? {};
      const zoom = m.zoom ?? 1;
      const fx = m.focalX ?? 0.5;
      const fy = m.focalY ?? 0.5;
      this.slotInspTitle.textContent = t("lay.slotInspector", { n: idx + 1 });
      this.slotFitSel.value = m.fit ?? "";
      this.slotZoomIn.value = String(zoom);
      this.slotZoomVal.textContent = `${zoom.toFixed(1)}×`;
      this.slotFxIn.value = String(Math.round(fx * 100));
      this.slotFxVal.textContent = `${Math.round(fx * 100)}%`;
      this.slotFyIn.value = String(Math.round(fy * 100));
      this.slotFyVal.textContent = `${Math.round(fy * 100)}%`;
      this.slotCapIn.value = m.caption ?? "";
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
        this.viewMode = "page";
        this.syncViewBtns();
        this.renderAll();
      });

      const mini = document.createElement("div");
      mini.className = "kr-lay-page-mini";
      mini.style.background = this.paperHex;
      const firstId = p.slotFiles.find((x) => x != null);
      const file = this.pool.find((f) => f.id === firstId);
      if (file) {
        const img = document.createElement("img");
        img.src = thumbUrl(file);
        img.alt = "";
        mini.append(img);
      } else {
        mini.textContent = String(idx + 1);
      }

      const meta = document.createElement("div");
      meta.className = "kr-lay-page-meta";
      const lbl = document.createElement("strong");
      lbl.textContent = `${idx + 1}. ${this.pageLabel(idx)}`;
      const sub = document.createElement("span");
      sub.textContent = p.title || t(`lay.tpl.${p.template}` as "lay.tpl.art");
      meta.append(lbl, sub);

      const btns = document.createElement("div");
      btns.className = "kr-lay-page-btns";
      const up = document.createElement("button");
      up.type = "button"; up.textContent = "↑"; up.disabled = idx === 0;
      up.title = t("lay.moveUp");
      up.addEventListener("click", (e) => { e.stopPropagation(); this.movePage(idx, -1); });
      const down = document.createElement("button");
      down.type = "button"; down.textContent = "↓"; down.disabled = idx === this.pages.length - 1;
      down.title = t("lay.moveDown");
      down.addEventListener("click", (e) => { e.stopPropagation(); this.movePage(idx, 1); });
      const del = document.createElement("button");
      del.type = "button"; del.textContent = "×"; del.disabled = this.pages.length <= 1;
      del.title = t("lay.deletePage");
      del.addEventListener("click", (e) => { e.stopPropagation(); this.removePage(idx); });
      btns.append(up, down, del);

      card.append(mini, meta, btns);
      nodes.push(card);
    });
    this.pagesList.replaceChildren(...nodes);
  }

  private renderPool(): void {
    const usedCount = new Map<number, number>();
    for (const p of this.pages) {
      for (const id of p.slotFiles) {
        if (id != null) usedCount.set(id, (usedCount.get(id) ?? 0) + 1);
      }
    }
    const visible = this.pool.slice(0, this.poolLimit);
    const nodes: HTMLElement[] = visible.map((file) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.draggable = true;
      const count = usedCount.get(file.id) ?? 0;
      btn.className = `kr-lay-pool-item${count > 0 ? " is-used" : ""}`;
      btn.title = `${file.fileName} — ${t("lay.poolTip")}`;
      const img = document.createElement("img");
      img.src = thumbUrl(file);
      img.loading = "lazy";
      img.draggable = false;
      img.alt = file.fileName;
      btn.append(img);
      if (count > 0) {
        const badge = document.createElement("span");
        badge.className = "kr-lay-pool-badge";
        badge.textContent = String(count);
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
        const spec = templateSpec(p.template);
        if (!spec.slots.length) return;
        this.pushUndo();
        const slotIdx = Math.min(this.activeSlot, spec.slots.length - 1);
        p.slotFiles[slotIdx] = file.id;
        this.activeSlot = (slotIdx + 1) % spec.slots.length;
        this.renderAll();
      });
      return btn;
    });
    if (this.pool.length > this.poolLimit) {
      const more = document.createElement("button");
      more.type = "button";
      more.className = "kr-lay-btn";
      more.style.cssText = "grid-column:1 / -1;padding:6px;font-size:11px;";
      more.textContent = `+ ${Math.min(120, this.pool.length - this.poolLimit)} / ${this.pool.length - this.poolLimit}`;
      more.addEventListener("click", () => {
        this.poolLimit += 120;
        this.renderPool();
      });
      nodes.push(more);
    }
    this.poolGrid.replaceChildren(...nodes);
  }

  private buildPageContentEl(page: PageState, pageIdx: number, interactiveSlots: boolean): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = `kr-lay-page kr-style-${this.styleKind}`;
    wrap.style.cssText = `position:relative;width:100%;height:100%;background-color:${this.paperHex};overflow:hidden;`;
    const spec = templateSpec(page.template);

    spec.slots.forEach((slot, idx) => {
      const box = document.createElement("div");
      const meta = page.slotMeta[idx] ?? {};
      const slotFit = meta.fit ?? this.fit;
      const isSelected = interactiveSlots && idx === this.activeSlot;
      box.className = `kr-lay-slot kr-slot-idx-${idx % 4}${this.colorMode === "cmyk" ? " is-cmyk" : ""}${this.grayscale ? " is-bw" : ""}${isSelected ? " is-selected" : ""}`;
      box.style.left = `${slot.x * 100}%`;
      box.style.top = `${slot.y * 100}%`;
      box.style.width = `${slot.w * 100}%`;
      box.style.height = `${slot.h * 100}%`;
      if (interactiveSlots) box.title = t("lay.slotTip");

      const fid = page.slotFiles[idx];
      const file = this.pool.find((f) => f.id === fid);
      if (file) {
        const img = document.createElement("img");
        img.src = thumbUrl(file);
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
        box.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (this.activeSlot === idx && this.pool.length) {
            this.pushUndo();
            const curIdx = this.pool.findIndex((f) => f.id === page.slotFiles[idx]);
            page.slotFiles[idx] = this.pool[(curIdx + 1) % this.pool.length]!.id;
          } else {
            this.activeSlot = idx;
          }
          this.renderAll();
        });
        box.addEventListener("dragover", (ev) => {
          ev.preventDefault();
          box.classList.add("is-drop-target");
          if (ev.dataTransfer) ev.dataTransfer.dropEffect = "copy";
        });
        box.addEventListener("dragleave", () => {
          box.classList.remove("is-drop-target");
        });
        box.addEventListener("drop", (ev) => {
          ev.preventDefault();
          box.classList.remove("is-drop-target");
          const raw = ev.dataTransfer?.getData("text/plain");
          const id = raw ? Number(raw) : this.draggedFileId;
          if (id != null && Number.isFinite(id) && this.pool.some((f) => f.id === id)) {
            this.pushUndo();
            page.slotFiles[idx] = id;
            this.activeSlot = idx;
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
      const mPctX = Math.min(25, (this.marginMm / sz.w) * 100);
      const mPctY = Math.min(25, (this.marginMm / sz.h) * 100);
      if (this.marginMm > 0) {
        safe.style.inset = `${mPctY}% ${mPctX}%`;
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

    if (spec.text && (page.title || page.subtitle || page.body)) {
      const txt = document.createElement("div");
      txt.className = "kr-lay-text";
      txt.style.left = `${spec.text.x * 100}%`;
      txt.style.top = `${spec.text.y * 100}%`;
      txt.style.width = `${spec.text.w * 100}%`;
      txt.style.color = this.textColorHex;
      txt.style.fontFamily =
        this.fontFamily === "serif" ? "Georgia, 'Times New Roman', serif"
        : this.fontFamily === "mono" ? "'Courier New', ui-monospace, monospace"
        : "system-ui, -apple-system, sans-serif";
      if (this.accentHex && (page.title || page.subtitle)) {
        const bar = document.createElement("div");
        bar.className = "kr-lay-accent-bar";
        bar.style.background = this.accentHex;
        txt.append(bar);
      }
      if (page.title) { const h = document.createElement("h3"); h.textContent = page.title; txt.append(h); }
      if (page.subtitle) { const s = document.createElement("div"); s.className = "sub"; s.textContent = page.subtitle; txt.append(s); }
      if (page.body) { const p = document.createElement("p"); p.textContent = page.body; txt.append(p); }
      wrap.append(txt);
    }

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
        if (isLeftPage) rh.style.left = edgePct;
        else rh.style.right = edgePct;
        rh.textContent = this.runningHeader.trim();
        wrap.append(rh);
      }
      if (this.runningFooter.trim()) {
        const rf = document.createElement("span");
        rf.className = "kr-lay-running is-footer";
        rf.style.color = this.textColorHex;
        if (isLeftPage) rf.style.right = edgePct;
        else rf.style.left = edgePct;
        rf.textContent = this.runningFooter.trim();
        wrap.append(rf);
      }
      if (this.pageNumbers) {
        const pn = document.createElement("span");
        pn.className = `kr-lay-running is-pnum ${this.pageNumberPos === "outer_top" ? "is-header" : "is-footer"}`;
        pn.style.color = this.textColorHex;
        if (this.pageNumberPos === "center_bottom") {
          pn.style.left = "50%";
          pn.style.transform = "translateX(-50%)";
        } else if (isLeftPage) {
          pn.style.left = edgePct;
        } else {
          pn.style.right = edgePct;
        }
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
      const spec = templateSpec(pg.template);
      spec.slots.forEach((slot, sidx) => {
        const fid = pg.slotFiles[sidx];
        const file = this.pool.find((f) => f.id === fid);
        if (!file) {
          emptySlots++;
          return;
        }
        if (file.width && file.height) {
          const z = pg.slotMeta[sidx]?.zoom ?? 1;
          const dpi = Math.round(
            Math.min(
              file.width / z / ((slot.w * sz.w) / 25.4),
              file.height / z / ((slot.h * sz.h) / 25.4),
            ),
          );
          if (dpi < lowestDpi) {
            lowestDpi = dpi;
            lowestPage = pidx;
          }
        }
      });
    });

    if (this.imposition === "booklet" && this.pages.length % 4 !== 0) {
      const pad = 4 - (this.pages.length % 4);
      const s = document.createElement("span");
      s.className = "kr-layout-pf-warn";
      s.textContent = t("lay.pfPadding", { n: pad });
      pfLines.push(s);
    }

    if (this.colorMode === "cmyk" && this.bleedMm === 0) {
      const s = document.createElement("span");
      s.className = "kr-layout-pf-warn";
      s.textContent = t("lay.pfBleedWarn");
      pfLines.push(s);
    }

    if (emptySlots > 0) {
      const s = document.createElement("span");
      s.className = "kr-layout-pf-warn";
      s.textContent = t("lay.pfEmptySlots", { n: emptySlots });
      pfLines.push(s);
    }

    if (Number.isFinite(lowestDpi)) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `kr-lay-pf-link ${lowestDpi >= minOk ? "kr-layout-pf-ok" : lowestDpi >= minWarn ? "kr-layout-pf-warn" : "kr-layout-pf-bad"}`;
      btn.textContent = t("lay.pfLowDpi", { dpi: lowestDpi, p: lowestPage + 1 });
      btn.addEventListener("click", () => {
        this.activePage = lowestPage;
        this.activeSlot = 0;
        this.viewMode = "page";
        this.syncViewBtns();
        this.renderAll();
      });
      pfLines.push(btn);
    }

    if (emptySlots === 0 && Number.isFinite(lowestDpi) && lowestDpi >= minOk && !(this.colorMode === "cmyk" && this.bleedMm === 0)) {
      const ok = document.createElement("span");
      ok.className = "kr-layout-pf-ok";
      ok.textContent = t("lay.pfAllOk", { dpi: this.targetDpi });
      pfLines.push(ok);
    }

    // Active page slot list
    const activePg = this.currentPage();
    if (activePg) {
      const spec = templateSpec(activePg.template);
      spec.slots.forEach((slot, idx) => {
        const file = this.pool.find((f) => f.id === activePg.slotFiles[idx]);
        if (!file) return;
        const line = document.createElement("span");
        if (file.width && file.height) {
          const z = activePg.slotMeta[idx]?.zoom ?? 1;
          const dpi = Math.round(
            Math.min(
              file.width / z / ((slot.w * sz.w) / 25.4),
              file.height / z / ((slot.h * sz.h) / 25.4),
            ),
          );
          line.className = dpi >= minOk ? "kr-layout-pf-ok" : dpi >= minWarn ? "kr-layout-pf-warn" : "kr-layout-pf-bad";
          line.textContent = `#${idx + 1} ${file.fileName}: ~${dpi} DPI`;
        } else {
          line.className = "kr-layout-pf-ok";
          line.textContent = `#${idx + 1} ${file.fileName}: OK`;
        }
        pfLines.push(line);
      });
    }
    this.preflight.replaceChildren(...pfLines);
  }

  private renderPreview(): void {
    const sheets = imposeSheetsPreview(this.pages.length, this.imposition);
    this.activeSheet = Math.max(0, Math.min(this.activeSheet, sheets.length - 1));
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
      this.activeSpread = Math.max(0, Math.min(this.activeSpread, spreads.length - 1));
      const [leftIdx, rightIdx] = spreads[this.activeSpread]!;
      const labelTxt =
        leftIdx == null && rightIdx === 0 ? t("lay.cover")
        : rightIdx == null && leftIdx === this.pages.length - 1 ? t("lay.backCover")
        : leftIdx != null && rightIdx != null ? t("lay.flipRange", { a: leftIdx + 1, b: rightIdx + 1 })
        : this.pageLabel((leftIdx ?? rightIdx ?? 0));
      const prev = document.createElement("button");
      prev.type = "button"; prev.textContent = "‹"; prev.disabled = this.activeSpread === 0;
      prev.addEventListener("click", () => this.stepSpread(-1));
      const lbl = document.createElement("span");
      lbl.textContent = `${labelTxt} (${this.activeSpread + 1}/${spreads.length})`;
      const next = document.createElement("button");
      next.type = "button"; next.textContent = "›"; next.disabled = this.activeSpread >= spreads.length - 1;
      next.addEventListener("click", () => this.stepSpread(1));
      this.sheetNav.replaceChildren(prev, lbl, next);
      this.sheetNav.hidden = false;

      const sz = this.pageSizeMm();
      const aspect = sz.w / sz.h;
      const isPair = leftIdx != null && rightIdx != null;
      const maxH = 560;
      const maxW = isPair ? 400 : 480;
      const pw = Math.min(maxW, maxH * aspect);
      const ph = pw / aspect;

      const makeReaderPage = (idx: number, side: "left" | "right" | "solo"): HTMLElement => {
        const box = document.createElement("div");
        box.className = `kr-lay-reader-page is-${side}`;
        box.style.width = `${pw}px`;
        box.style.height = `${ph}px`;
        box.style.background = this.paperHex;
        const pg = this.pages[idx];
        if (pg) box.append(this.buildPageContentEl(pg, idx, false));
        box.addEventListener("click", () => this.stepSpread(side === "left" ? -1 : 1));
        return box;
      };

      const children: HTMLElement[] = [];
      if (isPair) {
        const gutter = document.createElement("div");
        gutter.className = "kr-lay-reader-gutter";
        children.push(makeReaderPage(leftIdx!, "left"), gutter, makeReaderPage(rightIdx!, "right"));
      } else {
        const soloIdx = leftIdx ?? rightIdx ?? 0;
        children.push(makeReaderPage(soloIdx, "solo"));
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
      const prev = document.createElement("button");
      prev.type = "button"; prev.textContent = "‹"; prev.disabled = this.activeSheet === 0;
      prev.addEventListener("click", () => { this.activeSheet--; this.renderPreview(); });
      const lbl = document.createElement("span");
      lbl.textContent = `${sheetObj.tag} (${this.activeSheet + 1}/${sheets.length})`;
      const next = document.createElement("button");
      next.type = "button"; next.textContent = "›"; next.disabled = this.activeSheet >= sheets.length - 1;
      next.addEventListener("click", () => { this.activeSheet++; this.renderPreview(); });
      this.sheetNav.replaceChildren(prev, lbl, next);
      this.sheetNav.hidden = false;
    } else {
      const lbl = document.createElement("span");
      lbl.textContent = `${this.activePage + 1}/${this.pages.length} · ${this.pageLabel(this.activePage)}`;
      const prev = document.createElement("button");
      prev.type = "button"; prev.textContent = "‹"; prev.disabled = this.activePage === 0;
      prev.addEventListener("click", () => { this.activePage--; this.activeSlot = 0; this.renderAll(); });
      const next = document.createElement("button");
      next.type = "button"; next.textContent = "›"; next.disabled = this.activePage >= this.pages.length - 1;
      next.addEventListener("click", () => { this.activePage++; this.activeSlot = 0; this.renderAll(); });
      this.sheetNav.replaceChildren(prev, lbl, next);
      this.sheetNav.hidden = false;
    }

    const { w: pageW, h: pageH } = isSheet ? this.sheetSizeMm() : this.pageSizeMm();
    const bleed = this.bleedMm;
    const slug = this.cropMarks || this.colorBar ? 10 : 0;
    const totalW = pageW + 2 * (bleed + slug);
    const totalH = pageH + 2 * (bleed + slug);

    const maxPx = 650;
    const scale = maxPx / Math.max(totalW, totalH);
    const px = (mmVal: number) => mmVal * scale;

    this.sheet.style.width = `${px(totalW)}px`;
    this.sheet.style.height = `${px(totalH)}px`;

    const bleedEl = document.createElement("div");
    bleedEl.className = "kr-lay-bleed";
    bleedEl.style.left = `${px(slug)}px`;
    bleedEl.style.top = `${px(slug)}px`;
    bleedEl.style.width = `${px(pageW + 2 * bleed)}px`;
    bleedEl.style.height = `${px(pageH + 2 * bleed)}px`;
    bleedEl.style.background = this.paperHex;

    const trimEl = document.createElement("div");
    trimEl.className = "kr-lay-trim";
    trimEl.style.left = `${px(slug + bleed)}px`;
    trimEl.style.top = `${px(slug + bleed)}px`;
    trimEl.style.width = `${px(pageW)}px`;
    trimEl.style.height = `${px(pageH)}px`;
    trimEl.style.background = this.paperHex;

    if (isSheet) {
      const cwPct = 100 / sheetObj.cols;
      const chPct = 100 / sheetObj.rows;
      for (const pl of sheetObj.placements) {
        const cell = document.createElement("div");
        cell.className = `kr-lay-panel-cell${pl.rot180 ? " is-rot180" : ""}${pl.pageIdx === this.activePage ? " is-active-panel" : ""}`;
        cell.style.left = `${pl.col * cwPct}%`;
        cell.style.top = `${pl.row * chPct}%`;
        cell.style.width = `${cwPct}%`;
        cell.style.height = `${chPct}%`;

        const inner = document.createElement("div");
        inner.className = "kr-lay-panel-inner";
        const tag = document.createElement("span");
        tag.className = "kr-lay-panel-tag";
        if (pl.pageIdx != null && this.pages[pl.pageIdx]) {
          inner.append(this.buildPageContentEl(this.pages[pl.pageIdx]!, pl.pageIdx, false));
          tag.textContent = `${pl.pageIdx + 1} · ${this.pageLabel(pl.pageIdx)}${pl.rot180 ? " ↻" : ""}`;
          cell.addEventListener("click", () => {
            this.activePage = pl.pageIdx!;
            this.viewMode = "page";
            this.syncViewBtns();
            this.renderAll();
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

    // SVG print marks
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
        const cw = pageW / 4;
        const my = ty + pageH / 2;
        svg.append(ln(tx + cw, my, tx + cw * 3, my, "#ef4444", "1.1", "3 1.5"));
      }
    }

    if (this.cropMarks) {
      const off = bleed + 1.5;
      const len = 6;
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
      let bx = tx;
      const by = totalH - 5.4;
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
      const spec = templateSpec(p.template);
      const slots: PrintSlotInput[] = spec.slots.flatMap((s, idx) => {
        const fid = p.slotFiles[idx];
        if (fid == null) return [];
        const meta = p.slotMeta[idx] ?? {};
        return [{
          fileId: fid,
          xMm: s.x * pageW,
          yMm: s.y * pageH,
          wMm: s.w * pageW,
          hMm: s.h * pageH,
          fit: meta.fit ?? this.fit,
          zoom: meta.zoom ?? 1,
          focalX: meta.focalX ?? 0.5,
          focalY: meta.focalY ?? 0.5,
          rotateDeg: meta.rotateDeg ?? 0,
          caption: meta.caption ?? "",
        }];
      });
      return {
        label: this.pageLabel(i),
        title: p.title,
        subtitle: p.subtitle,
        body: p.body,
        textXMm: (spec.text?.x ?? 0.08) * pageW,
        textYMm: (spec.text?.y ?? 0.8) * pageH,
        textWMm: (spec.text?.w ?? 0.84) * pageW,
        slots,
      };
    });

    this.exportBtn.disabled = true;
    this.statusEl.textContent = t("lay.exporting");
    try {
      const saved = await exportPrintLayoutPdf({
        outputPath: out,
        pageWMm: pageW,
        pageHMm: pageH,
        bleedMm: this.bleedMm,
        cropMarks: this.cropMarks,
        colorBar: this.colorBar,
        foldGuides: this.foldGuides,
        colorMode: this.colorMode,
        imposition: this.imposition,
        paperHex: this.paperHex,
        fontFamily: this.fontFamily,
        styleKind: this.styleKind,
        grayscale: this.grayscale,
        textColorHex: this.textColorHex,
        accentHex: this.accentHex,
        targetDpi: this.targetDpi,
        jpegQuality: this.jpegQuality,
        marginMm: this.marginMm,
        gutterMm: this.gutterMm,
        pageNumbers: this.pageNumbers,
        pageNumberPos: this.pageNumberPos,
        skipCoverNumbers: this.skipCoverNumbers,
        runningHeader: this.runningHeader,
        runningFooter: this.runningFooter,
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
