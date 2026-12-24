// Blog, Print Layout & Multi-page Zine Module — CMYK/RGB, bleed, crop/reg marks, fold imposition, cover/back, photo picker, PDF export.
import { save } from "@tauri-apps/plugin-dialog";
import {
  exportPrintLayoutPdf,
  thumbUrl,
  type FileEntry,
  type PrintFontFamily,
  type PrintImposition,
  type PrintPageInput,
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
  { id: "a5", label: "A5 (148×210 mm)", wMm: 148, hMm: 210 },
  { id: "letter", label: "Letter (216×279 mm)", wMm: 216, hMm: 279 },
  { id: "10x15", label: "10×15 cm", wMm: 100, hMm: 150 },
  { id: "13x18", label: "13×18 cm", wMm: 130, hMm: 180 },
  { id: "20x30", label: "20×30 cm", wMm: 200, hMm: 300 },
] as const;

interface SlotDef { x: number; y: number; w: number; h: number } // normalized 0..1 of trim page
interface TextDef { x: number; y: number; w: number }

interface PageState {
  template: TemplateId;
  title: string;
  subtitle: string;
  body: string;
  slotFiles: Array<number | null>;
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
          // Top row (DOM row 0, rotated 180°): p5, p4, p3, p2
          { pageIdx: p(4), col: 0, row: 0, rot180: true },
          { pageIdx: p(3), col: 1, row: 0, rot180: true },
          { pageIdx: p(2), col: 2, row: 0, rot180: true },
          { pageIdx: p(1), col: 3, row: 0, rot180: true },
          // Bottom row (DOM row 1, upright): p6, p7, p8 (back), p1 (front)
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

  private readonly impSel = document.createElement("select");
  private readonly paperSel = document.createElement("select");
  private readonly portBtn = document.createElement("button");
  private readonly landBtn = document.createElement("button");
  private readonly cmykBtn = document.createElement("button");
  private readonly rgbBtn = document.createElement("button");
  private readonly tintSel = document.createElement("select");
  private readonly bleedSel = document.createElement("select");
  private readonly coverBtn = document.createElement("button");
  private readonly containBtn = document.createElement("button");
  private readonly fontSel = document.createElement("select");
  private readonly bwCb = document.createElement("input");
  private readonly tplSel = document.createElement("select");
  private readonly titleIn = document.createElement("input");
  private readonly subIn = document.createElement("input");
  private readonly bodyIn = document.createElement("textarea");
  private readonly viewPageBtn = document.createElement("button");
  private readonly viewSheetBtn = document.createElement("button");
  private readonly viewFlipBtn = document.createElement("button");
  private readonly readerWrap = document.createElement("div");

  private activePresetId = "";
  private paper: PaperSize = PAPERS[0]!;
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
  private cropMarks = true;
  private colorBar = true;
  private foldGuides = true;
  private showSafe = true;
  private fit: "cover" | "contain" = "cover";
  private viewMode: "page" | "sheet" | "flip" = "page";
  private activeSpread = 0;

  private pool: FileEntry[] = [];
  private poolLimit = 120;
  private pages: PageState[] = [];
  private activePage = 0;
  private activeSlot = 0;
  private activeSheet = 0;
  private exportBtn!: HTMLButtonElement;

  constructor(private readonly host: LayoutHost) {
    this.dialog.className = "kr-layout-dlg";
    this.dialog.setAttribute("aria-label", t("lay.title"));

    const shell = document.createElement("div");
    shell.className = "kr-layout-shell";

    // Header with view toggle (Page edit vs Fold/Sheet preview)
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

    const closeTop = document.createElement("button");
    closeTop.type = "button";
    closeTop.className = "kr-lay-btn";
    closeTop.textContent = t("action.cancel");
    closeTop.addEventListener("click", () => this.close());
    const headRight = document.createElement("div");
    headRight.style.cssText = "display:flex;align-items:center;gap:8px;";
    headRight.append(createHelpBadge("layout"), closeTop);
    head.append(h2, headMid, headRight);

    const main = document.createElement("div");
    main.className = "kr-layout-main";

    // LEFT SIDEBAR: Print & Folding controls + active page text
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
    for (const p of PAPERS) paperSel.append(new Option(p.label, p.id));
    paperSel.addEventListener("change", () => {
      this.paper = PAPERS.find((p) => p.id === paperSel.value) ?? PAPERS[0]!;
      this.renderAll();
    });
    paperLbl.append(paperSel);

    const oriRow = document.createElement("div");
    oriRow.className = "kr-layout-row";
    const portBtn = this.portBtn;
    const landBtn = this.landBtn;
    portBtn.type = "button"; landBtn.type = "button";
    portBtn.textContent = t("lay.portrait");
    landBtn.textContent = t("lay.landscape");
    const syncOri = () => {
      portBtn.setAttribute("aria-pressed", String(!this.landscape));
      landBtn.setAttribute("aria-pressed", String(this.landscape));
    };
    portBtn.addEventListener("click", () => { this.landscape = false; syncOri(); this.renderAll(); });
    landBtn.addEventListener("click", () => { this.landscape = true; syncOri(); this.renderAll(); });
    syncOri();
    oriRow.append(portBtn, landBtn);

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
      const prev = page.slotFiles.filter((x): x is number => x != null);
      page.template = this.tplSel.value as TemplateId;
      const spec = templateSpec(page.template);
      page.slotFiles = spec.slots.map((_, i) => prev[i] ?? this.pool[i % Math.max(1, this.pool.length)]?.id ?? null);
      this.activeSlot = 0;
      this.renderAll();
    });
    tplLbl.append(this.tplSel);

    const csRow = document.createElement("div");
    csRow.className = "kr-layout-row";
    const cmykBtn = this.cmykBtn;
    const rgbBtn = this.rgbBtn;
    cmykBtn.type = "button"; rgbBtn.type = "button";
    cmykBtn.textContent = t("lay.colorCmyk");
    rgbBtn.textContent = t("lay.colorRgb");
    const syncCs = () => {
      cmykBtn.setAttribute("aria-pressed", String(this.colorMode === "cmyk"));
      rgbBtn.setAttribute("aria-pressed", String(this.colorMode === "rgb"));
    };
    cmykBtn.addEventListener("click", () => { this.colorMode = "cmyk"; syncCs(); this.renderAll(); });
    rgbBtn.addEventListener("click", () => { this.colorMode = "rgb"; syncCs(); this.renderAll(); });
    syncCs();
    csRow.append(cmykBtn, rgbBtn);

    const tintLbl = document.createElement("label");
    tintLbl.textContent = t("lay.paperTint");
    const tintSel = this.tintSel;
    tintSel.append(
      new Option(t("lay.tint.white"), "#FFFFFF"),
      new Option(t("lay.tint.cotton"), "#F7F3EA"),
      new Option(t("lay.tint.matte"), "#EFECE4"),
      new Option(t("lay.tint.cream"), "#F4F1DE"),
      new Option(t("lay.tint.noir"), "#141416"),
    );
    tintSel.addEventListener("change", () => {
      this.paperHex = tintSel.value;
      this.textColorHex = tintSel.value.toLowerCase() === "#141416" ? "#F0EFEA" : "#18181C";
      this.renderAll();
    });
    tintLbl.append(tintSel);

    const fontLbl = document.createElement("label");
    fontLbl.textContent = t("lay.font");
    this.fontSel.append(
      new Option(t("lay.font.sans"), "sans"),
      new Option(t("lay.font.serif"), "serif"),
      new Option(t("lay.font.mono"), "mono"),
    );
    this.fontSel.addEventListener("change", () => {
      this.fontFamily = this.fontSel.value as PrintFontFamily;
      this.renderAll();
    });
    fontLbl.append(this.fontSel);

    const bleedLbl = document.createElement("label");
    bleedLbl.textContent = t("lay.bleed");
    const bleedSel = this.bleedSel;
    bleedSel.append(new Option("0 mm", "0"), new Option("3 mm", "3"), new Option("5 mm", "5"));
    bleedSel.value = "3";
    bleedSel.addEventListener("change", () => { this.bleedMm = Number(bleedSel.value); this.renderAll(); });
    bleedLbl.append(bleedSel);

    const fitRow = document.createElement("div");
    fitRow.className = "kr-layout-row";
    const coverBtn = this.coverBtn;
    const containBtn = this.containBtn;
    coverBtn.type = "button"; containBtn.type = "button";
    coverBtn.textContent = t("lay.fitCover");
    containBtn.textContent = t("lay.fitContain");
    const syncFit = () => {
      coverBtn.setAttribute("aria-pressed", String(this.fit === "cover"));
      containBtn.setAttribute("aria-pressed", String(this.fit === "contain"));
    };
    coverBtn.addEventListener("click", () => { this.fit = "cover"; syncFit(); this.renderAll(); });
    containBtn.addEventListener("click", () => { this.fit = "contain"; syncFit(); this.renderAll(); });
    syncFit();
    fitRow.append(coverBtn, containBtn);

    const bwLbl = document.createElement("label");
    bwLbl.className = "kr-lay-check";
    this.bwCb.type = "checkbox";
    this.bwCb.checked = this.grayscale;
    this.bwCb.addEventListener("change", () => { this.grayscale = this.bwCb.checked; this.renderAll(); });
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

    this.foldNote.className = "kr-layout-fold-note";
    this.preflight.className = "kr-layout-preflight";

    const advDetails = document.createElement("details");
    advDetails.className = "kr-lay-adv";
    const advSum = document.createElement("summary");
    advSum.textContent = t("lay.advancedPrint");
    const advBody = document.createElement("div");
    advBody.className = "kr-lay-adv-body";
    advBody.append(csRow, tintLbl, fontLbl, bleedLbl, fitRow, bwLbl, marksCb, barCb, foldCb, safeCb);
    advDetails.append(advSum, advBody);

    side.append(
      impLbl, paperLbl, oriRow, tplLbl,
      txtHead, titleLbl, subLbl, bodyLbl,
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
    const addPageBtn = document.createElement("button");
    addPageBtn.type = "button";
    addPageBtn.textContent = t("lay.addPage");
    addPageBtn.addEventListener("click", () => this.addInnerPage());

    const dupPageBtn = document.createElement("button");
    dupPageBtn.type = "button";
    dupPageBtn.textContent = t("lay.dupPage");
    dupPageBtn.addEventListener("click", () => this.duplicateActivePage());

    const zineBtn = document.createElement("button");
    zineBtn.type = "button";
    zineBtn.textContent = t("lay.newZine8");
    zineBtn.addEventListener("click", () => {
      this.buildZinePreset(8);
      this.imposition = "mini_zine_8";
      impSel.value = "mini_zine_8";
      this.activeSheet = 0;
      this.viewMode = "sheet";
      this.syncViewBtns();
      this.renderAll();
    });
    pagesActs.append(addPageBtn, dupPageBtn, zineBtn);

    this.pagesList.className = "kr-lay-pages";

    const poolHead = document.createElement("div");
    poolHead.className = "kr-lay-sec-title";
    poolHead.textContent = t("lay.photos");
    const autoFillBtn = document.createElement("button");
    autoFillBtn.type = "button";
    autoFillBtn.className = "kr-lay-btn";
    autoFillBtn.style.cssText = "padding:3px 7px;font-size:10px;";
    autoFillBtn.textContent = t("lay.autoFill");
    autoFillBtn.addEventListener("click", () => this.autoFillPages());
    poolHead.append(autoFillBtn);

    this.poolGrid.className = "kr-lay-pool";

    right.append(pagesHead, pagesActs, this.pagesList, poolHead, this.poolGrid);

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
      this.applyPreset(PUBLICATION_PRESETS[2]!, false); // start cleanly on Zine Elegant or preset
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

  private currentPage(): PageState | undefined {
    return this.pages[this.activePage];
  }

  private pageLabel(idx: number): string {
    if (idx === 0) return t("lay.cover");
    if (this.pages.length >= 2 && idx === this.pages.length - 1) return t("lay.backCover");
    return t("lay.pageShort", { i: idx + 1 });
  }

  private makePage(template: TemplateId, cursor: number, title = "", subtitle = "", body = ""): PageState {
    const spec = templateSpec(template);
    const slotFiles = spec.slots.map((_, i) => this.pool[(cursor + i) % this.pool.length]?.id ?? null);
    return { template, title, subtitle, body, slotFiles };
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
    const insertAt = Math.max(1, this.pages.length - 1);
    const pg = this.makePage("art", this.pages.length);
    this.pages.splice(insertAt, 0, pg);
    this.activePage = insertAt;
    this.activeSlot = 0;
    this.renderAll();
  }

  private duplicateActivePage(): void {
    const p = this.currentPage();
    if (!p) return;
    const copy: PageState = {
      template: p.template,
      title: p.title,
      subtitle: p.subtitle,
      body: p.body,
      slotFiles: [...p.slotFiles],
    };
    this.pages.splice(this.activePage + 1, 0, copy);
    this.activePage += 1;
    this.renderAll();
  }

  private movePage(idx: number, delta: number): void {
    const next = idx + delta;
    if (next < 0 || next >= this.pages.length) return;
    const [item] = this.pages.splice(idx, 1);
    this.pages.splice(next, 0, item!);
    this.activePage = next;
    this.renderAll();
  }

  private removePage(idx: number): void {
    if (this.pages.length <= 1) return;
    this.pages.splice(idx, 1);
    this.activePage = Math.max(0, Math.min(this.activePage, this.pages.length - 1));
    this.renderAll();
  }

  private autoFillPages(): void {
    let cursor = 0;
    for (const p of this.pages) {
      const spec = templateSpec(p.template);
      p.slotFiles = spec.slots.map((_, i) => this.pool[(cursor + i) % this.pool.length]?.id ?? null);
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
    const spreads: Array<[number | null, number | null]> = [[null, 0]]; // Solo front cover
    let i = 1;
    while (i < n) {
      if (i === n - 1) {
        spreads.push([i, null]); // Solo back cover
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
    this.impSel.value = this.imposition;
    this.paperSel.value = this.paper.id;
    this.portBtn.setAttribute("aria-pressed", String(!this.landscape));
    this.landBtn.setAttribute("aria-pressed", String(this.landscape));
    this.cmykBtn.setAttribute("aria-pressed", String(this.colorMode === "cmyk"));
    this.rgbBtn.setAttribute("aria-pressed", String(this.colorMode === "rgb"));
    // Add custom paperHex option if preset uses a unique paper tint
    if (!Array.from(this.tintSel.options).some((o) => o.value.toLowerCase() === this.paperHex.toLowerCase())) {
      this.tintSel.append(new Option(this.paperHex, this.paperHex));
    }
    this.tintSel.value = Array.from(this.tintSel.options).find((o) => o.value.toLowerCase() === this.paperHex.toLowerCase())?.value ?? this.paperHex;
    this.fontSel.value = this.fontFamily;
    this.bleedSel.value = String(this.bleedMm);
    this.coverBtn.setAttribute("aria-pressed", String(this.fit === "cover"));
    this.containBtn.setAttribute("aria-pressed", String(this.fit === "contain"));
    this.bwCb.checked = this.grayscale;
    const p = this.currentPage();
    if (!p) return;
    this.tplSel.value = p.template;
    this.titleIn.value = p.title;
    this.subIn.value = p.subtitle;
    this.bodyIn.value = p.body;
  }

  private pageSizeMm(): { w: number; h: number } {
    return this.landscape
      ? { w: this.paper.hMm, h: this.paper.wMm }
      : { w: this.paper.wMm, h: this.paper.hMm };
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
      const count = usedCount.get(file.id) ?? 0;
      btn.className = `kr-lay-pool-item${count > 0 ? " is-used" : ""}`;
      btn.title = `${file.fileName} — ${t("lay.poolTip")}`;
      const img = document.createElement("img");
      img.src = thumbUrl(file);
      img.loading = "lazy";
      img.alt = file.fileName;
      btn.append(img);
      if (count > 0) {
        const badge = document.createElement("span");
        badge.className = "kr-lay-pool-badge";
        badge.textContent = String(count);
        btn.append(badge);
      }
      btn.addEventListener("click", () => {
        const p = this.currentPage();
        if (!p) return;
        const spec = templateSpec(p.template);
        if (!spec.slots.length) return;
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

  private buildPageContentEl(page: PageState, interactiveSlots: boolean): HTMLElement {
    const wrap = document.createElement("div");
    wrap.className = `kr-lay-page kr-style-${this.styleKind}`;
    wrap.style.cssText = `position:relative;width:100%;height:100%;background-color:${this.paperHex};overflow:hidden;`;
    const spec = templateSpec(page.template);

    spec.slots.forEach((slot, idx) => {
      const box = document.createElement("div");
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
        img.style.objectFit = this.fit;
        img.alt = file.fileName;
        box.append(img);
      }

      if (interactiveSlots) {
        box.addEventListener("click", (ev) => {
          ev.stopPropagation();
          if (this.activeSlot === idx && this.pool.length) {
            const curIdx = this.pool.findIndex((f) => f.id === page.slotFiles[idx]);
            page.slotFiles[idx] = this.pool[(curIdx + 1) % this.pool.length]!.id;
          } else {
            this.activeSlot = idx;
          }
          this.renderAll();
        });
      }
      wrap.append(box);
    });

    if (interactiveSlots && this.showSafe) {
      const safe = document.createElement("div");
      safe.className = "kr-lay-safe";
      wrap.append(safe);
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
    return wrap;
  }

  private renderPreview(): void {
    const sheets = imposeSheetsPreview(this.pages.length, this.imposition);
    this.activeSheet = Math.max(0, Math.min(this.activeSheet, sheets.length - 1));
    const isFlip = this.viewMode === "flip";
    const isSheet = this.viewMode === "sheet" && this.imposition !== "single";
    const sheetObj = sheets[this.activeSheet]!;

    // Fold instruction hint
    const noteKey =
      this.imposition === "mini_zine_8" ? "lay.note.mini8"
      : this.imposition === "booklet" ? "lay.note.booklet"
      : this.imposition === "trifold" ? "lay.note.trifold"
      : this.imposition === "half_fold" ? "lay.note.half"
      : "lay.note.single";
    this.foldNote.textContent = t(noteKey);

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
        if (pg) box.append(this.buildPageContentEl(pg, false));
        const pnum = document.createElement("span");
        pnum.className = "kr-lay-reader-pnum";
        pnum.style.color = this.textColorHex;
        pnum.textContent = String(idx + 1);
        box.append(pnum);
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

    // Sheet navigation bar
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
          inner.append(this.buildPageContentEl(this.pages[pl.pageIdx]!, false));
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
      if (page) trimEl.append(this.buildPageContentEl(page, true));
    }

    // SVG print marks (crop marks, reg targets, CMYK color bar, fold & cut guides)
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

    // Preflight summary for active page + total sheet count
    const pfLines: HTMLElement[] = [];
    const pfHead = document.createElement("strong");
    pfHead.textContent = `${t("lay.preflight")} · ${this.colorMode.toUpperCase()} · ${t("lay.sheetsSummary", { p: this.pages.length, s: sheets.length })}`;
    pfLines.push(pfHead);
    const activePg = this.currentPage();
    if (activePg) {
      const spec = templateSpec(activePg.template);
      const sz = this.pageSizeMm();
      spec.slots.forEach((slot, idx) => {
        const file = this.pool.find((f) => f.id === activePg.slotFiles[idx]);
        if (!file) return;
        const line = document.createElement("span");
        if (file.width && file.height) {
          const dpi = Math.round(Math.min(file.width / ((slot.w * sz.w) / 25.4), file.height / ((slot.h * sz.h) / 25.4)));
          line.className = dpi >= 250 ? "kr-layout-pf-ok" : dpi >= 150 ? "kr-layout-pf-warn" : "kr-layout-pf-bad";
          line.textContent = `#${idx + 1} ${file.fileName}: ~${dpi} DPI`;
        } else {
          line.className = "kr-layout-pf-ok";
          line.textContent = `#${idx + 1} ${file.fileName}: OK`;
        }
        pfLines.push(line);
      });
    }
    this.preflight.replaceChildren(...pfLines);
    this.sheet.replaceChildren(bleedEl, trimEl, svg);
  }

  private async exportPdf(): Promise<void> {
    const out = await save({
      title: t("lay.exportPdf"),
      defaultPath: `skimre-zine-${this.imposition}-${this.paper.id}-${this.colorMode}.pdf`,
      filters: [{ name: "PDF", extensions: ["pdf"] }],
    });
    if (!out) return;
    const { w: pageW, h: pageH } = this.pageSizeMm();
    const pages: PrintPageInput[] = this.pages.map((p, i) => {
      const spec = templateSpec(p.template);
      const slots: PrintSlotInput[] = spec.slots.flatMap((s, idx) => {
        const fid = p.slotFiles[idx];
        if (fid == null) return [];
        return [{
          fileId: fid,
          xMm: s.x * pageW,
          yMm: s.y * pageH,
          wMm: s.w * pageW,
          hMm: s.h * pageH,
          fit: this.fit,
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
