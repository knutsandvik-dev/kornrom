import "./printDialog.css";

import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { api, listPrinters, printPhotoDirect, type FileEntry, type PrinterInfo } from "../api";
import { STAGES, PREVIEW_SIZE } from "../gl/stages";
import type { RenderInput } from "../gl/pass";
import { grainSeedFor } from "../gl/passes/grain";
import { getLocale } from "../i18n";
import { encodeQrMatrix } from "../util/qrCode";
import { gpuMaxTextureSize } from "./batchExport";
import type { Editor } from "./editor";
import { MAX_EXPORT_SIZE, renderToBody } from "./exporter";
import { geometryFor } from "./geometry";
import { LutStore } from "./lut";
import { parsePreview, type PreviewImage } from "./previewData";
import { cloneDefaults, cloneSettings, fromSidecar, type DevelopSettings } from "./settings";

export interface PaperPreset {
  id: string;
  labelNb: string;
  labelEn: string;
  wMm: number;
  hMm: number;
  selphyDefault?: boolean;
}

export const PAPER_PRESETS: readonly PaperPreset[] = [
  { id: "selphy_postcard", labelNb: "Canon SELPHY · Postkort (100 × 148 mm)", labelEn: "Canon SELPHY · Postcard (100 × 148 mm)", wMm: 100, hMm: 148, selphyDefault: true },
  { id: "selphy_l", labelNb: "Canon SELPHY · L-format (89 × 119 mm)", labelEn: "Canon SELPHY · L size (89 × 119 mm)", wMm: 89, hMm: 119, selphyDefault: true },
  { id: "selphy_card", labelNb: "Canon SELPHY · Kort (54 × 86 mm)", labelEn: "Canon SELPHY · Card (54 × 86 mm)", wMm: 54, hMm: 86, selphyDefault: true },
  { id: "selphy_square", labelNb: "Canon SELPHY · Firkantet (54 × 54 mm)", labelEn: "Canon SELPHY · Square (54 × 54 mm)", wMm: 54, hMm: 54, selphyDefault: true },
  { id: "photo_10x15", labelNb: "Foto 10 × 15 cm (102 × 152 mm)", labelEn: "Photo 4 × 6\" (102 × 152 mm)", wMm: 102, hMm: 152 },
  { id: "photo_13x18", labelNb: "Foto 13 × 18 cm (127 × 178 mm)", labelEn: "Photo 5 × 7\" (127 × 178 mm)", wMm: 127, hMm: 178 },
  { id: "a4", labelNb: "A4 (210 × 297 mm)", labelEn: "A4 (210 × 297 mm)", wMm: 210, hMm: 297 },
  { id: "a3", labelNb: "A3 (297 × 420 mm)", labelEn: "A3 (297 × 420 mm)", wMm: 297, hMm: 420 },
  { id: "letter", labelNb: "Letter (216 × 279 mm)", labelEn: "Letter (216 × 279 mm)", wMm: 215.9, hMm: 279.4 },
  { id: "custom", labelNb: "Egendefinert (mm)", labelEn: "Custom (mm)", wMm: 100, hMm: 148 },
];

export interface PrintPrefs {
  presetId: string;
  paperWMm: number;
  paperHMm: number;
  orientation: "auto" | "portrait" | "landscape";
  borderless: boolean;
  fitMode: "cover" | "contain";
  marginMm: number;
  bleedPct: number;
  dpi: number;
  copies: number;
  printer: string;
  qrEnabled: boolean;
  qrUrl: string;
  qrPosition: "br" | "bl" | "tr" | "tl";
  qrSizePct: number;
  qrWhiteBg: boolean;
}

const PREFS_KEY = "kornrom.printPrefs.v1";

const DEFAULT_PREFS: PrintPrefs = {
  presetId: "selphy_postcard",
  paperWMm: 100,
  paperHMm: 148,
  orientation: "auto",
  borderless: true,
  fitMode: "cover",
  marginMm: 5,
  bleedPct: 1.5,
  dpi: 300,
  copies: 1,
  printer: "",
  qrEnabled: false,
  qrUrl: "https://skimre.photo",
  qrPosition: "br",
  qrSizePct: 14,
  qrWhiteBg: true,
};

export function sanitizePrintPrefs(raw: unknown): PrintPrefs {
  const p = { ...DEFAULT_PREFS };
  if (!raw || typeof raw !== "object") return p;
  const r = raw as Record<string, unknown>;
  if (typeof r.presetId === "string" && PAPER_PRESETS.some((x) => x.id === r.presetId)) p.presetId = r.presetId;
  if (typeof r.paperWMm === "number" && Number.isFinite(r.paperWMm)) p.paperWMm = Math.min(600, Math.max(20, r.paperWMm));
  if (typeof r.paperHMm === "number" && Number.isFinite(r.paperHMm)) p.paperHMm = Math.min(600, Math.max(20, r.paperHMm));
  if (r.orientation === "auto" || r.orientation === "portrait" || r.orientation === "landscape") p.orientation = r.orientation;
  if (typeof r.borderless === "boolean") p.borderless = r.borderless;
  if (r.fitMode === "cover" || r.fitMode === "contain") p.fitMode = r.fitMode;
  if (typeof r.marginMm === "number" && Number.isFinite(r.marginMm)) p.marginMm = Math.min(40, Math.max(0, r.marginMm));
  if (typeof r.bleedPct === "number" && Number.isFinite(r.bleedPct)) p.bleedPct = Math.min(4, Math.max(0, r.bleedPct));
  if (typeof r.dpi === "number" && Number.isFinite(r.dpi)) p.dpi = Math.round(Math.min(600, Math.max(150, r.dpi)));
  if (typeof r.copies === "number" && Number.isFinite(r.copies)) p.copies = Math.round(Math.min(99, Math.max(1, r.copies)));
  if (typeof r.printer === "string") p.printer = r.printer;
  if (typeof r.qrEnabled === "boolean") p.qrEnabled = r.qrEnabled;
  if (typeof r.qrUrl === "string") p.qrUrl = r.qrUrl.slice(0, 150);
  if (r.qrPosition === "br" || r.qrPosition === "bl" || r.qrPosition === "tr" || r.qrPosition === "tl") p.qrPosition = r.qrPosition;
  if (typeof r.qrSizePct === "number" && Number.isFinite(r.qrSizePct)) p.qrSizePct = Math.min(35, Math.max(6, r.qrSizePct));
  if (typeof r.qrWhiteBg === "boolean") p.qrWhiteBg = r.qrWhiteBg;
  return p;
}

export function resolveSheetMm(
  paperWMm: number,
  paperHMm: number,
  orientation: "auto" | "portrait" | "landscape",
  imgW: number,
  imgH: number,
): { wMm: number; hMm: number } {
  const shortMm = Math.min(paperWMm, paperHMm);
  const longMm = Math.max(paperWMm, paperHMm);
  if (orientation === "portrait") return { wMm: shortMm, hMm: longMm };
  if (orientation === "landscape") return { wMm: longMm, hMm: shortMm };
  return imgW > imgH ? { wMm: longMm, hMm: shortMm } : { wMm: shortMm, hMm: longMm };
}

export interface SheetPreviewLayout {
  sheetPxW: number;
  sheetPxH: number;
  boxX: number;
  boxY: number;
  boxW: number;
  boxH: number;
  drawX: number;
  drawY: number;
  drawW: number;
  drawH: number;
}

export function computeSheetPreviewLayout(
  canvasW: number,
  canvasH: number,
  wMm: number,
  hMm: number,
  imgW: number,
  imgH: number,
  borderless: boolean,
  fitMode: "cover" | "contain",
  marginMm: number,
  bleedPct: number,
): SheetPreviewLayout {
  const marginPxX = borderless ? 0 : (Math.max(0, marginMm) / Math.max(1, wMm)) * canvasW;
  const marginPxY = borderless ? 0 : (Math.max(0, marginMm) / Math.max(1, hMm)) * canvasH;
  const boxX = marginPxX;
  const boxY = marginPxY;
  const boxW = Math.max(4, canvasW - 2 * marginPxX);
  const boxH = Math.max(4, canvasH - 2 * marginPxY);
  const sx = boxW / Math.max(1, imgW);
  const sy = boxH / Math.max(1, imgH);
  const bleed = borderless && fitMode === "cover" ? 1 + Math.max(0, bleedPct) / 100 : 1;
  const scale = (fitMode === "contain" ? Math.min(sx, sy) : Math.max(sx, sy)) * bleed;
  const drawW = imgW * scale;
  const drawH = imgH * scale;
  const drawX = boxX + (boxW - drawW) / 2;
  const drawY = boxY + (boxH - drawH) / 2;
  return { sheetPxW: canvasW, sheetPxH: canvasH, boxX, boxY, boxW, boxH, drawX, drawY, drawW, drawH };
}

function isEn(): boolean {
  return getLocale() === "en";
}

function tr(nb: string, en: string): string {
  return isEn() ? en : nb;
}

export class PrintDialog {
  private readonly dialog: HTMLDialogElement;
  private readonly form: HTMLFormElement;
  private readonly fileLabel: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly metaEl: HTMLElement;
  private readonly fieldset: HTMLFieldSetElement;
  private readonly printerSelect: HTMLSelectElement;
  private readonly refreshPrintersBtn: HTMLButtonElement;
  private readonly presetSelect: HTMLSelectElement;
  private readonly customRow: HTMLDivElement;
  private readonly customW: HTMLInputElement;
  private readonly customH: HTMLInputElement;
  private readonly orientationSelect: HTMLSelectElement;
  private readonly borderlessCheck: HTMLInputElement;
  private readonly fitSelect: HTMLSelectElement;
  private readonly bleedRow: HTMLDivElement;
  private readonly bleedRange: HTMLInputElement;
  private readonly bleedOut: HTMLOutputElement;
  private readonly marginRow: HTMLDivElement;
  private readonly marginRange: HTMLInputElement;
  private readonly marginOut: HTMLOutputElement;
  private readonly dpiSelect: HTMLSelectElement;
  private readonly copiesInput: HTMLInputElement;
  private readonly qrCheck: HTMLInputElement;
  private readonly qrPanel: HTMLDivElement;
  private readonly qrUrlInput: HTMLInputElement;
  private readonly qrPosSelect: HTMLSelectElement;
  private readonly qrSizeRange: HTMLInputElement;
  private readonly qrSizeOut: HTMLOutputElement;
  private readonly qrBgCheck: HTMLInputElement;
  private readonly noteEl: HTMLElement;
  private readonly errorEl: HTMLElement;
  private readonly statusEl: HTMLElement;
  private readonly printBtn: HTMLButtonElement;
  private readonly openPdfBtn: HTMLButtonElement;
  private readonly savePdfBtn: HTMLButtonElement;
  private readonly closeBtn: HTMLButtonElement;

  private prefs: PrintPrefs;
  private printers: PrinterInfo[] = [];
  private schedulerRunning = true;
  private targetFile: FileEntry | null = null;
  private targetSettings: DevelopSettings = cloneDefaults();
  private previewBitmap: ImageBitmap | null = null;
  private previewImgW = 1500;
  private previewImgH = 1000;
  private busy = false;

  constructor(
    private readonly editor: Editor,
    private readonly setAppStatus: (text: string, isError?: boolean) => void,
  ) {
    this.prefs = this.loadPrefs();

    this.dialog = document.createElement("dialog");
    this.dialog.className = "kr-print-dialog";
    this.dialog.setAttribute("aria-labelledby", "kr-print-title");

    this.form = document.createElement("form");
    this.form.className = "kr-print-form";
    this.form.method = "dialog";

    const head = document.createElement("div");
    head.className = "kr-print-head";
    const title = document.createElement("h2");
    title.id = "kr-print-title";
    title.textContent = tr("Skriv ut bilde", "Print photo");
    this.fileLabel = document.createElement("span");
    this.fileLabel.className = "kr-print-file";
    head.append(title, this.fileLabel);

    const body = document.createElement("div");
    body.className = "kr-print-body";

    const previewPane = document.createElement("div");
    previewPane.className = "kr-print-preview-pane";
    const previewLbl = document.createElement("div");
    previewLbl.style.cssText = "font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;color:var(--muted,#9a9a9a);";
    previewLbl.textContent = tr("Forhåndsvisning av utskrift", "Print preview");
    this.canvas = document.createElement("canvas");
    this.canvas.className = "kr-print-canvas";
    this.metaEl = document.createElement("div");
    this.metaEl.className = "kr-print-meta";
    previewPane.append(previewLbl, this.canvas, this.metaEl);

    this.fieldset = document.createElement("fieldset");
    this.fieldset.className = "kr-print-controls";

    // Printer selector
    const printerField = document.createElement("div");
    printerField.className = "kr-print-field";
    const printerLbl = document.createElement("label");
    printerLbl.textContent = tr("Skriver", "Printer");
    const printerRow = document.createElement("div");
    printerRow.className = "kr-print-range-row";
    this.printerSelect = document.createElement("select");
    this.refreshPrintersBtn = document.createElement("button");
    this.refreshPrintersBtn.type = "button";
    this.refreshPrintersBtn.className = "small";
    this.refreshPrintersBtn.textContent = "↻";
    this.refreshPrintersBtn.title = tr("Oppdater skriverliste", "Refresh printers");
    printerRow.append(this.printerSelect, this.refreshPrintersBtn);
    printerField.append(printerLbl, printerRow);

    // Paper preset
    const presetField = document.createElement("div");
    presetField.className = "kr-print-field";
    const presetLbl = document.createElement("label");
    presetLbl.textContent = tr("Papirformat", "Paper size");
    this.presetSelect = document.createElement("select");
    for (const p of PAPER_PRESETS) {
      const opt = document.createElement("option");
      opt.value = p.id;
      opt.textContent = isEn() ? p.labelEn : p.labelNb;
      this.presetSelect.append(opt);
    }
    presetField.append(presetLbl, this.presetSelect);

    // Custom dimensions
    this.customRow = document.createElement("div");
    this.customRow.className = "kr-print-row2";
    const cwField = document.createElement("div");
    cwField.className = "kr-print-field";
    const cwLbl = document.createElement("label");
    cwLbl.textContent = tr("Bredde (mm)", "Width (mm)");
    this.customW = document.createElement("input");
    this.customW.type = "number";
    this.customW.min = "20";
    this.customW.max = "600";
    this.customW.step = "0.5";
    cwField.append(cwLbl, this.customW);

    const chField = document.createElement("div");
    chField.className = "kr-print-field";
    const chLbl = document.createElement("label");
    chLbl.textContent = tr("Høyde (mm)", "Height (mm)");
    this.customH = document.createElement("input");
    this.customH.type = "number";
    this.customH.min = "20";
    this.customH.max = "600";
    this.customH.step = "0.5";
    chField.append(chLbl, this.customH);
    this.customRow.append(cwField, chField);

    // Borderless toggle
    const borderlessLbl = document.createElement("label");
    borderlessLbl.className = "kr-print-check";
    this.borderlessCheck = document.createElement("input");
    this.borderlessCheck.type = "checkbox";
    borderlessLbl.append(
      this.borderlessCheck,
      document.createTextNode(tr("Kantløs utskrift (Borderless)", "Borderless print")),
    );

    // Orientation + Fit
    const rowOriFit = document.createElement("div");
    rowOriFit.className = "kr-print-row2";
    const oriField = document.createElement("div");
    oriField.className = "kr-print-field";
    const oriLbl = document.createElement("label");
    oriLbl.textContent = tr("Orientering", "Orientation");
    this.orientationSelect = document.createElement("select");
    this.orientationSelect.innerHTML = isEn()
      ? `<option value="auto">Auto (match photo)</option><option value="portrait">Portrait</option><option value="landscape">Landscape</option>`
      : `<option value="auto">Automatisk (følg bilde)</option><option value="portrait">Stående</option><option value="landscape">Liggende</option>`;
    oriField.append(oriLbl, this.orientationSelect);

    const fitField = document.createElement("div");
    fitField.className = "kr-print-field";
    const fitLbl = document.createElement("label");
    fitLbl.textContent = tr("Tilpasning", "Fit");
    this.fitSelect = document.createElement("select");
    this.fitSelect.innerHTML = isEn()
      ? `<option value="cover">Fill sheet (crop edges)</option><option value="contain">Fit whole photo</option>`
      : `<option value="cover">Fyll arket (beskjær)</option><option value="contain">Tilpass hele bildet</option>`;
    fitField.append(fitLbl, this.fitSelect);
    rowOriFit.append(oriField, fitField);

    // Bleed slider (when borderless + cover)
    this.bleedRow = document.createElement("div");
    this.bleedRow.className = "kr-print-field";
    const bleedLbl = document.createElement("label");
    bleedLbl.textContent = tr("Kantløst utfall (hindrer hvit stripe)", "Borderless overscan (bleed)");
    const bleedWrap = document.createElement("div");
    bleedWrap.className = "kr-print-range-row";
    this.bleedRange = document.createElement("input");
    this.bleedRange.type = "range";
    this.bleedRange.min = "0";
    this.bleedRange.max = "3.5";
    this.bleedRange.step = "0.5";
    this.bleedOut = document.createElement("output");
    bleedWrap.append(this.bleedRange, this.bleedOut);
    this.bleedRow.append(bleedLbl, bleedWrap);

    // Margin slider (when !borderless)
    this.marginRow = document.createElement("div");
    this.marginRow.className = "kr-print-field";
    const marginLbl = document.createElement("label");
    marginLbl.textContent = tr("Hvit marg (mm)", "White margin (mm)");
    const marginWrap = document.createElement("div");
    marginWrap.className = "kr-print-range-row";
    this.marginRange = document.createElement("input");
    this.marginRange.type = "range";
    this.marginRange.min = "0";
    this.marginRange.max = "25";
    this.marginRange.step = "1";
    this.marginOut = document.createElement("output");
    marginWrap.append(this.marginRange, this.marginOut);
    this.marginRow.append(marginLbl, marginWrap);

    // DPI & Copies
    const rowDpiCop = document.createElement("div");
    rowDpiCop.className = "kr-print-row2";
    const dpiField = document.createElement("div");
    dpiField.className = "kr-print-field";
    const dpiLbl = document.createElement("label");
    dpiLbl.textContent = tr("Oppløsning (DPI)", "Resolution (DPI)");
    this.dpiSelect = document.createElement("select");
    this.dpiSelect.innerHTML = `<option value="300">300 DPI (SELPHY / Foto)</option><option value="600">600 DPI</option>`;
    dpiField.append(dpiLbl, this.dpiSelect);

    const copField = document.createElement("div");
    copField.className = "kr-print-field";
    const copLbl = document.createElement("label");
    copLbl.textContent = tr("Antall kopier", "Copies");
    this.copiesInput = document.createElement("input");
    this.copiesInput.type = "number";
    this.copiesInput.min = "1";
    this.copiesInput.max = "99";
    copField.append(copLbl, this.copiesInput);
    rowDpiCop.append(dpiField, copField);

    this.noteEl = document.createElement("div");
    this.noteEl.className = "kr-print-note";
    this.noteEl.hidden = true;

    // QR Code Overlay
    const qrCheckLbl = document.createElement("label");
    qrCheckLbl.className = "kr-print-check";
    this.qrCheck = document.createElement("input");
    this.qrCheck.type = "checkbox";
    qrCheckLbl.append(
      this.qrCheck,
      document.createTextNode(tr("Legg til QR-kode på bildet", "Add QR code overlay")),
    );

    this.qrPanel = document.createElement("div");
    this.qrPanel.className = "kr-print-qr-box";

    const qrUrlField = document.createElement("div");
    qrUrlField.className = "kr-print-field";
    const qrUrlLbl = document.createElement("label");
    qrUrlLbl.textContent = tr("Nettside / URL for QR-kode", "Website / URL for QR code");
    this.qrUrlInput = document.createElement("input");
    this.qrUrlInput.type = "url";
    this.qrUrlInput.maxLength = 150;
    this.qrUrlInput.placeholder = "https://skimre.photo";
    qrUrlField.append(qrUrlLbl, this.qrUrlInput);

    const qrRow = document.createElement("div");
    qrRow.className = "kr-print-row2";
    const qrPosField = document.createElement("div");
    qrPosField.className = "kr-print-field";
    const qrPosLbl = document.createElement("label");
    qrPosLbl.textContent = tr("Plassering", "Position");
    this.qrPosSelect = document.createElement("select");
    this.qrPosSelect.innerHTML = isEn()
      ? `<option value="br">Bottom right</option><option value="bl">Bottom left</option><option value="tr">Top right</option><option value="tl">Top left</option>`
      : `<option value="br">Nede til høyre</option><option value="bl">Nede til venstre</option><option value="tr">Oppe til høyre</option><option value="tl">Oppe til venstre</option>`;
    qrPosField.append(qrPosLbl, this.qrPosSelect);

    const qrSizeField = document.createElement("div");
    qrSizeField.className = "kr-print-field";
    const qrSizeLbl = document.createElement("label");
    qrSizeLbl.textContent = tr("Størrelse", "Size");
    const qrSizeWrap = document.createElement("div");
    qrSizeWrap.className = "kr-print-range-row";
    this.qrSizeRange = document.createElement("input");
    this.qrSizeRange.type = "range";
    this.qrSizeRange.min = "6";
    this.qrSizeRange.max = "30";
    this.qrSizeRange.step = "1";
    this.qrSizeOut = document.createElement("output");
    qrSizeWrap.append(this.qrSizeRange, this.qrSizeOut);
    qrSizeField.append(qrSizeLbl, qrSizeWrap);
    qrRow.append(qrPosField, qrSizeField);

    const qrBgLbl = document.createElement("label");
    qrBgLbl.className = "kr-print-check";
    this.qrBgCheck = document.createElement("input");
    this.qrBgCheck.type = "checkbox";
    qrBgLbl.append(
      this.qrBgCheck,
      document.createTextNode(tr("Hvit ramme bak QR-koden", "White quiet-zone card")),
    );
    this.qrPanel.append(qrUrlField, qrRow, qrBgLbl);

    this.fieldset.append(
      printerField,
      presetField,
      this.customRow,
      borderlessLbl,
      rowOriFit,
      this.bleedRow,
      this.marginRow,
      rowDpiCop,
      qrCheckLbl,
      this.qrPanel,
      this.noteEl,
    );

    body.append(previewPane, this.fieldset);

    this.errorEl = document.createElement("div");
    this.errorEl.className = "kr-print-error";
    this.errorEl.hidden = true;

    this.statusEl = document.createElement("div");
    this.statusEl.className = "kr-print-status";
    this.statusEl.hidden = true;

    const foot = document.createElement("div");
    foot.className = "kr-print-foot";
    const footLeft = document.createElement("div");
    footLeft.className = "kr-print-foot-left";
    this.openPdfBtn = document.createElement("button");
    this.openPdfBtn.type = "button";
    this.openPdfBtn.className = "small";
    this.openPdfBtn.textContent = tr("Åpne utskrifts-PDF", "Open print PDF");
    this.savePdfBtn = document.createElement("button");
    this.savePdfBtn.type = "button";
    this.savePdfBtn.className = "small";
    this.savePdfBtn.textContent = tr("Lagre PDF…", "Save PDF…");
    footLeft.append(this.openPdfBtn, this.savePdfBtn);

    const footRight = document.createElement("div");
    footRight.className = "kr-print-foot-right";
    this.closeBtn = document.createElement("button");
    this.closeBtn.type = "button";
    this.closeBtn.className = "small";
    this.closeBtn.textContent = tr("Lukk", "Close");
    this.printBtn = document.createElement("button");
    this.printBtn.type = "submit";
    this.printBtn.className = "primary";
    this.printBtn.textContent = tr("Skriv ut", "Print");
    footRight.append(this.closeBtn, this.printBtn);
    foot.append(footLeft, footRight);

    this.form.append(head, body, this.errorEl, this.statusEl, foot);
    this.dialog.append(this.form);
    document.body.append(this.dialog);

    this.wireEvents();
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  private wireEvents(): void {
    this.refreshPrintersBtn.addEventListener("click", () => { void this.loadPrinters(); });
    this.presetSelect.addEventListener("change", () => {
      const p = PAPER_PRESETS.find((x) => x.id === this.presetSelect.value);
      if (p && p.id !== "custom") {
        this.prefs.paperWMm = p.wMm;
        this.prefs.paperHMm = p.hMm;
        this.customW.value = String(p.wMm);
        this.customH.value = String(p.hMm);
        if (p.selphyDefault) {
          this.prefs.borderless = true;
          this.borderlessCheck.checked = true;
        }
      }
      this.syncControls();
      this.drawPreview();
    });

    const onControlChange = () => {
      this.readControls();
      this.syncControls();
      this.drawPreview();
    };
    for (const el of [
      this.customW,
      this.customH,
      this.orientationSelect,
      this.borderlessCheck,
      this.fitSelect,
      this.bleedRange,
      this.marginRange,
      this.dpiSelect,
      this.copiesInput,
      this.printerSelect,
      this.qrCheck,
      this.qrUrlInput,
      this.qrPosSelect,
      this.qrSizeRange,
      this.qrBgCheck,
    ]) {
      el.addEventListener("input", onControlChange);
      el.addEventListener("change", onControlChange);
    }

    this.closeBtn.addEventListener("click", () => {
      if (!this.busy) this.dialog.close();
    });
    this.openPdfBtn.addEventListener("click", () => { void this.execute("open_pdf"); });
    this.savePdfBtn.addEventListener("click", () => { void this.execute("save_pdf"); });
    this.form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void this.execute("print");
    });
    this.dialog.addEventListener("close", () => {
      if (this.previewBitmap) {
        this.previewBitmap.close();
        this.previewBitmap = null;
      }
    });
  }

  private loadPrefs(): PrintPrefs {
    try {
      const raw = localStorage.getItem(PREFS_KEY);
      return raw ? sanitizePrintPrefs(JSON.parse(raw)) : { ...DEFAULT_PREFS };
    } catch {
      return { ...DEFAULT_PREFS };
    }
  }

  private savePrefs(): void {
    try {
      localStorage.setItem(PREFS_KEY, JSON.stringify(this.prefs));
    } catch {
      // ignore storage errors
    }
  }

  private applyPrefsToControls(): void {
    this.presetSelect.value = this.prefs.presetId;
    this.customW.value = String(this.prefs.paperWMm);
    this.customH.value = String(this.prefs.paperHMm);
    this.orientationSelect.value = this.prefs.orientation;
    this.borderlessCheck.checked = this.prefs.borderless;
    this.fitSelect.value = this.prefs.fitMode;
    this.bleedRange.value = String(this.prefs.bleedPct);
    this.marginRange.value = String(this.prefs.marginMm);
    this.dpiSelect.value = String(this.prefs.dpi);
    this.copiesInput.value = String(this.prefs.copies);
    this.qrCheck.checked = this.prefs.qrEnabled;
    this.qrUrlInput.value = this.prefs.qrUrl;
    this.qrPosSelect.value = this.prefs.qrPosition;
    this.qrSizeRange.value = String(this.prefs.qrSizePct);
    this.qrBgCheck.checked = this.prefs.qrWhiteBg;
    this.syncControls();
  }

  private readControls(): void {
    this.prefs.presetId = this.presetSelect.value;
    if (this.prefs.presetId === "custom") {
      this.prefs.paperWMm = Math.min(600, Math.max(20, Number(this.customW.value) || 100));
      this.prefs.paperHMm = Math.min(600, Math.max(20, Number(this.customH.value) || 148));
    }
    this.prefs.orientation = (this.orientationSelect.value as PrintPrefs["orientation"]) || "auto";
    this.prefs.borderless = this.borderlessCheck.checked;
    this.prefs.fitMode = (this.fitSelect.value as PrintPrefs["fitMode"]) || "cover";
    this.prefs.bleedPct = Number(this.bleedRange.value) || 0;
    this.prefs.marginMm = Number(this.marginRange.value) || 0;
    this.prefs.dpi = Number(this.dpiSelect.value) || 300;
    this.prefs.copies = Math.min(99, Math.max(1, Math.round(Number(this.copiesInput.value) || 1)));
    this.prefs.printer = this.printerSelect.value;
    this.prefs.qrEnabled = this.qrCheck.checked;
    this.prefs.qrUrl = this.qrUrlInput.value.slice(0, 150);
    this.prefs.qrPosition = (this.qrPosSelect.value as PrintPrefs["qrPosition"]) || "br";
    this.prefs.qrSizePct = Number(this.qrSizeRange.value) || 14;
    this.prefs.qrWhiteBg = this.qrBgCheck.checked;
    this.savePrefs();
  }

  private syncControls(): void {
    this.customRow.hidden = this.presetSelect.value !== "custom";
    const borderless = this.borderlessCheck.checked;
    const isCover = this.fitSelect.value === "cover";
    this.bleedRow.hidden = !(borderless && isCover);
    this.marginRow.hidden = borderless;
    this.bleedOut.textContent = `${this.bleedRange.value} %`;
    this.marginOut.textContent = `${this.marginRange.value} mm`;
    this.qrPanel.hidden = !this.qrCheck.checked;
    this.qrSizeOut.textContent = `${this.qrSizeRange.value} %`;
    if (this.qrCheck.checked && this.dialog.open) {
      this.qrPanel.scrollIntoView({ block: "nearest", behavior: "smooth" });
    }
  }

  private async loadPrinters(): Promise<void> {
    try {
      const info = await listPrinters();
      this.printers = info.printers;
      this.schedulerRunning = info.schedulerRunning;
      this.printerSelect.replaceChildren();

      if (this.printers.length === 0) {
        const opt = document.createElement("option");
        opt.value = "";
        opt.textContent = tr("Ingen skriver funnet", "No printer found");
        this.printerSelect.append(opt);
        this.noteEl.hidden = false;
        this.noteEl.textContent = !this.schedulerRunning
          ? tr(
              "CUPS utskriftstjeneste kjører ikke eller ingen skriver er lagt til. Du kan fortsatt bruke «Åpne utskrifts-PDF» eller «Lagre PDF…» i 300 DPI kantløs format.",
              "CUPS print service is not running or no printer is configured. You can still use “Open print PDF” or “Save PDF…” at 300 DPI borderless.",
            )
          : tr(
              "Ingen skriver registrert i systemet ennå. Koble til Canon SELPHY CP1500 (USB/Wi-Fi) eller bruk «Åpne utskrifts-PDF».",
              "No system printer configured yet. Connect your Canon SELPHY CP1500 (USB/Wi-Fi) or use “Open print PDF”.",
            );
      } else {
        for (const p of this.printers) {
          const opt = document.createElement("option");
          opt.value = p.name;
          const tag = p.isSelphy ? " · SELPHY" : p.isDefault ? ` · ${tr("Standard", "Default")}` : "";
          opt.textContent = `${p.name}${tag}`;
          this.printerSelect.append(opt);
        }
        const preferred =
          (this.prefs.printer && this.printers.some((p) => p.name === this.prefs.printer) && this.prefs.printer) ||
          this.printers.find((p) => p.isSelphy)?.name ||
          info.defaultPrinter ||
          this.printers[0]?.name ||
          "";
        this.printerSelect.value = preferred;
        this.prefs.printer = preferred;
        this.noteEl.hidden = true;
      }
      this.printBtn.disabled = this.busy || this.printers.length === 0;
    } catch (err) {
      this.noteEl.hidden = false;
      this.noteEl.textContent = String(err);
    }
  }

  async openFromEditor(): Promise<void> {
    const file = this.editor.currentFile;
    if (!file) {
      this.setAppStatus(tr("Åpne et bilde før du skriver ut.", "Open a photo before printing."), true);
      return;
    }
    await this.editor.flushSave();
    this.targetFile = file;
    this.targetSettings = cloneSettings(this.editor.currentSettings);
    await this.openInternal();
  }

  async openForFile(file: FileEntry): Promise<void> {
    this.targetFile = file;
    const json = await api.loadEdits(file.id);
    this.targetSettings = json ? fromSidecar(json) : cloneDefaults();
    await this.openInternal();
  }

  private async openInternal(): Promise<void> {
    if (!this.targetFile) return;
    this.errorEl.hidden = true;
    this.statusEl.hidden = true;
    this.fileLabel.textContent = this.targetFile.fileName;
    this.applyPrefsToControls();
    if (!this.dialog.open) this.dialog.showModal();
    void this.loadPrinters();
    await this.renderPreviewBitmap();
  }

  private async renderSourceBody(maxLongSide: number): Promise<{ body: Uint8Array; width: number; height: number }> {
    const file = this.targetFile;
    if (!file) throw new Error("Ingen fil valgt.");
    const settings = this.targetSettings;
    const limit = Math.min(MAX_EXPORT_SIZE, gpuMaxTextureSize());
    const maxSize = Math.min(maxLongSide, limit);
    const img: PreviewImage = parsePreview(
      await api.loadExportSource(file.id, maxSize, settings.rawHighlight, settings.rawWhiteBalance),
    );
    const luts = new LutStore(api);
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
    const res = await renderToBody(STAGES, img, input, {
      header: {},
      wantBits: 8,
      lut,
      onProgress: () => {},
      isCancelled: () => false,
    });
    return { body: res.body, width: res.width, height: res.height };
  }

  private async renderPreviewBitmap(): Promise<void> {
    try {
      const { body, width, height } = await this.renderSourceBody(1200);
      const headerLen = new DataView(body.buffer, body.byteOffset, 4).getUint32(0, true);
      const rgb = body.subarray(4 + headerLen);
      const rgba = new Uint8ClampedArray(width * height * 4);
      for (let i = 0, j = 0; i < rgb.length; i += 3, j += 4) {
        rgba[j] = rgb[i]!;
        rgba[j + 1] = rgb[i + 1]!;
        rgba[j + 2] = rgb[i + 2]!;
        rgba[j + 3] = 255;
      }
      const imgData = new ImageData(rgba, width, height);
      if (this.previewBitmap) this.previewBitmap.close();
      this.previewBitmap = await createImageBitmap(imgData);
      this.previewImgW = width;
      this.previewImgH = height;
      this.drawPreview();
    } catch (err) {
      this.errorEl.hidden = false;
      this.errorEl.textContent = String(err);
    }
  }

  private drawPreview(): void {
    const { wMm, hMm } = resolveSheetMm(
      this.prefs.paperWMm,
      this.prefs.paperHMm,
      this.prefs.orientation,
      this.previewImgW,
      this.previewImgH,
    );
    const maxDisp = 360;
    const aspect = wMm / Math.max(1, hMm);
    const cw = aspect >= 1 ? maxDisp : Math.max(80, Math.round(maxDisp * aspect));
    const ch = aspect >= 1 ? Math.max(80, Math.round(maxDisp / aspect)) : maxDisp;
    this.canvas.width = cw;
    this.canvas.height = ch;

    const ctx = this.canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, cw, ch);

    const layout = computeSheetPreviewLayout(
      cw,
      ch,
      wMm,
      hMm,
      this.previewImgW,
      this.previewImgH,
      this.prefs.borderless,
      this.prefs.fitMode,
      this.prefs.marginMm,
      this.prefs.bleedPct,
    );

    if (this.previewBitmap) {
      ctx.save();
      ctx.beginPath();
      ctx.rect(layout.boxX, layout.boxY, layout.boxW, layout.boxH);
      ctx.clip();
      ctx.drawImage(this.previewBitmap, layout.drawX, layout.drawY, layout.drawW, layout.drawH);
      ctx.restore();
    }

    if (this.prefs.qrEnabled && this.prefs.qrUrl.trim()) {
      try {
        const qr = encodeQrMatrix(this.prefs.qrUrl.trim());
        const shortSide = Math.min(cw, ch);
        const totalPx = Math.max(qr.size + 4, Math.round(shortSide * (this.prefs.qrSizePct / 100)));
        const quiet = this.prefs.qrWhiteBg ? 2 : 0;
        const gridMods = qr.size + quiet * 2;
        const modPx = totalPx / gridMods;
        const boxPx = modPx * gridMods;
        const marginPxX = this.prefs.borderless ? 0 : (Math.max(0, this.prefs.marginMm) / Math.max(1, wMm)) * cw;
        const pad = marginPxX + Math.max(6, Math.round(shortSide * 0.03));
        const x0 = this.prefs.qrPosition === "bl" || this.prefs.qrPosition === "tl" ? pad : cw - pad - boxPx;
        const y0 = this.prefs.qrPosition === "tl" || this.prefs.qrPosition === "tr" ? pad : ch - pad - boxPx;
        if (this.prefs.qrWhiteBg) {
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(x0, y0, boxPx, boxPx);
        }
        ctx.fillStyle = "#0e0e10";
        for (let r = 0; r < qr.size; r++) {
          for (let c = 0; c < qr.size; c++) {
            if (qr.modules[r * qr.size + c]) {
              ctx.fillRect(x0 + (c + quiet) * modPx, y0 + (r + quiet) * modPx, Math.ceil(modPx), Math.ceil(modPx));
            }
          }
        }
      } catch {
        // ignore URL too long in preview
      }
    }

    const pxW = Math.round((wMm / 25.4) * this.prefs.dpi);
    const pxH = Math.round((hMm / 25.4) * this.prefs.dpi);
    const modeTxt = this.prefs.borderless
      ? tr(`Kantløs · ${this.prefs.bleedPct}% utfall`, `Borderless · ${this.prefs.bleedPct}% bleed`)
      : tr(`Marg ${this.prefs.marginMm} mm`, `Margin ${this.prefs.marginMm} mm`);
    this.metaEl.innerHTML = `<strong>${wMm.toFixed(0)} × ${hMm.toFixed(0)} mm</strong> · ${pxW} × ${pxH} px @ ${this.prefs.dpi} DPI<br>${modeTxt}`;
  }

  private setBusy(busy: boolean, statusText?: string): void {
    this.busy = busy;
    this.fieldset.disabled = busy;
    this.openPdfBtn.disabled = busy;
    this.savePdfBtn.disabled = busy;
    this.closeBtn.disabled = busy;
    this.printBtn.disabled = busy || this.printers.length === 0;
    if (statusText) {
      this.statusEl.hidden = false;
      this.statusEl.textContent = statusText;
    } else {
      this.statusEl.hidden = true;
    }
  }

  private async execute(mode: "print" | "open_pdf" | "save_pdf"): Promise<void> {
    if (this.busy || !this.targetFile) return;
    this.readControls();
    this.errorEl.hidden = true;

    let outputPath: string | undefined;
    if (mode === "save_pdf") {
      const base = this.targetFile.fileName.replace(/\.[^.]+$/, "");
      const picked = await saveDialog({
        defaultPath: `${base}-print.pdf`,
        filters: [{ name: "PDF", extensions: ["pdf"] }],
      });
      if (!picked) return;
      outputPath = picked;
    }

    this.setBusy(true, tr("Klargjør 300 DPI utskriftsark …", "Preparing 300 DPI print sheet …"));
    try {
      const { wMm, hMm } = resolveSheetMm(
        this.prefs.paperWMm,
        this.prefs.paperHMm,
        this.prefs.orientation,
        this.previewImgW,
        this.previewImgH,
      );
      const targetLongPx = Math.ceil((Math.max(wMm, hMm) / 25.4) * this.prefs.dpi * 1.08);
      const renderMax = Math.max(1800, Math.min(4800, targetLongPx));
      const { body, width, height } = await this.renderSourceBody(renderMax);
      const oldHeaderLen = new DataView(body.buffer, body.byteOffset, 4).getUint32(0, true);
      const rgbPixels = body.subarray(4 + oldHeaderLen);

      const header = {
        width,
        height,
        bits: 8,
        mode,
        printer: this.prefs.printer || null,
        paperWMm: this.prefs.paperWMm,
        paperHMm: this.prefs.paperHMm,
        orientation: this.prefs.orientation,
        borderless: this.prefs.borderless,
        fitMode: this.prefs.fitMode,
        marginMm: this.prefs.marginMm,
        bleedPct: this.prefs.bleedPct,
        dpi: this.prefs.dpi,
        copies: this.prefs.copies,
        outputPath: outputPath ?? null,
        jobTitle: `Skimre - ${this.targetFile.fileName}`,
        qrEnabled: this.prefs.qrEnabled,
        qrUrl: this.prefs.qrUrl,
        qrPosition: this.prefs.qrPosition,
        qrSizePct: this.prefs.qrSizePct,
        qrWhiteBg: this.prefs.qrWhiteBg,
      };
      const enc = new TextEncoder();
      const hdrBytes = enc.encode(JSON.stringify(header));
      const payload = new Uint8Array(4 + hdrBytes.length + rgbPixels.length);
      new DataView(payload.buffer).setUint32(0, hdrBytes.length, true);
      payload.set(hdrBytes, 4);
      payload.set(rgbPixels, 4 + hdrBytes.length);

      this.setBusy(
        true,
        mode === "print"
          ? tr("Sender til skriver …", "Sending to printer …")
          : tr("Lager utskrifts-PDF …", "Building print PDF …"),
      );
      const res = await printPhotoDirect(payload);
      this.setAppStatus(res.message);
      this.setBusy(false, res.message);
      if (mode === "print" || mode === "open_pdf") {
        this.dialog.close();
      }
    } catch (err) {
      this.setBusy(false);
      this.errorEl.hidden = false;
      this.errorEl.textContent = String(err);
    }
  }
}
