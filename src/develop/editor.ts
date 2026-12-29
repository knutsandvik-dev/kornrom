// Redigeringsvisningen: laster forhåndsvisning, styrer zoom/panorering, glidere og før/etter.
import "./editor.css";

import { ask, open as openDialog } from "@tauri-apps/plugin-dialog";

import { api, lensfunMatchLens, thumbUrl, type FileEntry } from "../api";
import { parseApertureF, parseFocalMm, suggestLensFromExif, suggestNoiseFromCameraAndIso } from "./autoLensNoise";
import { getLocale, t } from "../i18n";
import { Placeholder, parseQuick } from "./quickPreview";
import type { PassStages, RenderInput } from "../gl/pass";
import { Pipeline } from "../gl/pipeline";
import { generateGlobalCube } from "./cubeGlobalExport";
import { downloadCube } from "./cubeExport";
import { loadFilmTable } from "../filmsim/filmTable";
import { exposurePass } from "../gl/passes/exposure";
import { curvePass } from "../gl/passes/curve";
import { lensCorrectionPass } from "../gl/passes/lensCorrection";
import { persistCatalogSetting } from "../util/catalogSettings";
import { detailPass } from "../gl/passes/detail";
import { spotHealPass } from "../gl/passes/spotHeal";
import { hslPass } from "../gl/passes/hsl";
import { localDisplayPass, localLinearPass } from "../gl/passes/local";
import { maskViewPass } from "../gl/passes/maskView";
import { clipWarnPass } from "../gl/passes/clipWarn";
import { grainPass, grainSeedFor } from "../gl/passes/grain";
import { halationPass } from "../gl/passes/halation";
import { lutPass } from "../gl/passes/lut";
import { splitTonePass } from "../gl/passes/splitTone";
import { vignettePass } from "../gl/passes/vignette";
import { highlightsShadowsPass } from "../gl/passes/highlightsShadows";
import { saturationPass } from "../gl/passes/saturation";
import { toneCurvePass } from "../gl/passes/toneCurve";
import { whiteBalancePass } from "../gl/passes/whiteBalance";
import { PresetStore, type Preset } from "../presets/store";
import { IDENTITY_CURVE, type CurvePoint } from "./curve";
import { LutStore } from "./lut";
import { DevelopPanel } from "./panel";
import { GRAIN_TEST_SEED, makeGrainTestImage } from "./grainTest";
import { parsePreview, type PreviewImage } from "./previewData";
import {
  applyLook,
  cloneDefaults,
  cloneSettings,
  fromSidecar,
  isDefault,
  toSidecar,
  type DevelopSettings,
} from "./settings";
import { Viewport } from "./viewport";
import { Histogram } from "./histogram";
import { LocalTool } from "./localTool";
import { mountHslTabs, type HslColorId, type HslTabsHandle } from "./hsl";
import "./hsl.css";
import { CurveEditor } from "./curveEditor";
import { CompareSplit } from "./compare";
import { EditHistory } from "./history";
import { editedThumbs } from "./editedThumbs";
import { VirtualCopiesBar } from "./virtualCopiesBar";
import { CropTool } from "./cropTool";
import { SpotHealTool } from "./spotHealUi";
import { geometryFor, type Geometry } from "./geometry";
import { computeAutoTone, decodeF16 } from "./autoTone";
import { ExportCancelled, MAX_EXPORT_SIZE, renderToBody, type ExportOptions } from "./exporter";
import type { ExportWriteResult } from "../api";

/** Lengste side på forhåndsvisningen (begrenses også av GPU-ens maks teksturstørrelse).
 *  PERF-07: Negativlab bruker samme størrelse (`NEGATIVE_PREVIEW_SIZE`) slik at PreviewLoader-cachen deles. */
export const PREVIEW_SIZE = 2048;
/**
 * Rekkefølgen her ER fargepipelinen:
 * a WB → b eksponering → c høylys/skygger → d tonekurve → d2 preset-kurve → e metning/vibrance
 * → e2 splitt-toning → f LUT → g halation → h vignett → i korn → j sRGB (i tonekurven).
 */
export const STAGES: PassStages = {
  linear: [lensCorrectionPass, spotHealPass, detailPass, whiteBalancePass, exposurePass, highlightsShadowsPass, localLinearPass],
  tone: toneCurvePass,
  display: [curvePass, saturationPass, hslPass, localDisplayPass, splitTonePass, lutPass, halationPass, vignettePass, grainPass, maskViewPass, clipWarnPass],
};
/** Ventetid etter siste glider-endring før redigeringene skrives til disk. */
const SAVE_DELAY_MS = 300;

export interface EditorElements {
  view: HTMLElement;
  stage: HTMLElement;
  canvas: HTMLCanvasElement;
  loading: HTMLElement;
  error: HTMLElement;
  title: HTMLElement;
  size: HTMLElement;
  zoom: HTMLElement;
  back: HTMLButtonElement;
  fit: HTMLButtonElement;
  zoom100: HTMLButtonElement;
  before: HTMLButtonElement;
  grainTest: HTMLButtonElement;
  panel: HTMLElement;
}

export interface EditorCallbacks {
  onClose(): void;
  onStatus(text: string, isError?: boolean): void;
  /** Piltast i redigeringsvisningen: forrige (−1) / neste (+1) bilde. */
  onNavigate(direction: 1 | -1): void;
  /** Redigeringer lagret (`true`) eller fjernet (`false`) for en fil. */
  onEditsChanged(fileId: number, hasEdit: boolean): void;
  /** Optional hook for dual-monitor secondary preview sync. */
  onPreviewChanged?(file: FileEntry, settings: DevelopSettings, grainSeed: number, bypass: boolean): void;
}

interface Drag {
  id: number;
  x: number;
  y: number;
  moved: boolean;
}

export class Editor {
  private pipeline: Pipeline | null = null;
  private pipelineError: string | null = null;
  private readonly viewport = new Viewport();
  private readonly panel: DevelopPanel;
  private settings: DevelopSettings = cloneDefaults();
  /** Midlertidig forhåndsvisning av en preset (hover). Lagres aldri. */
  private hoverSettings: DevelopSettings | null = null;
  private readonly presets = new PresetStore(api);
  private readonly luts = new LutStore(api);
  /** LUT-er som har feilet – meldes bare én gang. */
  private readonly failedLuts = new Set<string>();
  private sourceIsRaw = false;
  private grainSeed = 0;
  /** Gjeldende forhåndsvisning (beholdes så korntesten kan bytte tilbake uten ny lasting). */
  private preview: PreviewImage | null = null;
  private grainTest = false;
  private compBtn: HTMLButtonElement | null = null;
  private bypass = false;
  /** Redigeringene kunne ikke leses – ikke lagre (ville overskrevet filen). */
  private editsLocked = true;
  private dirty = false;
  private saveTimer = 0;
  /** Lagringer kjøres i rekkefølge, aldri samtidig. */
  private saveChain: Promise<void> = Promise.resolve();
  private file: FileEntry | null = null;
  private loadToken = 0;
  private frame = 0;
  private drag: Drag | null = null;
  private _active = false;
  /** Trinn 22: histogram og klippevarsel. */
  private histo!: Histogram;
  private clipWarn = false;
  /** Trinn 19: lokale justeringer. */
  private local!: LocalTool;
  private spotHeal!: SpotHealTool;
  /** Trinn 17: redigerbar tonekurve. */
  private curveEditor!: CurveEditor;
  /** Trinn 16: delt før/etter. */
  private compare!: CompareSplit;
  /** Trinn 15: angre / gjør om. */
  private wbPicking = false;
  private hslPicking = false;
  private hslTabs: HslTabsHandle | null = null;
  private virtualCopies!: VirtualCopiesBar;
  private primarySettings: DevelopSettings = cloneDefaults();
  private readonly history = new EditHistory<DevelopSettings>(() => this.settings, cloneSettings);
  /** Sant mens et angre-steg settes inn (skal ikke bli et nytt steg). */
  private restoring = false;
  private readonly historyList = document.createElement("div");
  private historyRendering = false;
  private crop!: CropTool;
  private geomKey = "";
  private readonly placeholder: Placeholder;
  private zoomPill: HTMLDivElement | null = null;
  private zoomPillPct: HTMLSpanElement | null = null;
  private zoomPillFitBtn: HTMLButtonElement | null = null;
  private zoomPill100Btn: HTMLButtonElement | null = null;
  private neighborProvider: ((file: FileEntry) => FileEntry[]) | null = null;

  constructor(
    private readonly el: EditorElements,
    private readonly cb: EditorCallbacks,
  ) {
    this.panel = new DevelopPanel(el.panel, {
      onChange: (key, value) => {
        this.hoverSettings = null;
        if (this.settings[key] === value) return;
      this.settings[key] = value;
        this.commit();
          if (key === "rawHighlight" || key === "rawWhiteBalance") this.queueRawPreview();
      },
      onReset: () => {
        this.settings = cloneDefaults();
        this.commit(true);
      },
      onCurveReset: () => {
        this.settings.curve = IDENTITY_CURVE.map((p): CurvePoint => [p[0], p[1]]);
        this.commit(true);
      },
      onCurvePreset: (curve) => {
        this.hoverSettings = null;
        this.settings.curve = curve.map((p): CurvePoint => [p[0], p[1]]);
        this.commit(true);
      },
      onSplitPreset: (sh, ss, hh, hs) => {
        this.hoverSettings = null;
        this.settings.splitShadowHue = sh;
        this.settings.splitShadowSat = ss;
        this.settings.splitHighlightHue = hh;
        this.settings.splitHighlightSat = hs;
        this.commit(true);
      },
      onLutSelect: (id) => {
        this.hoverSettings = null;
        this.settings.lut = id;
        this.ensureLut(id);
        this.commit(true);
      },
      onLutImport: () => void this.importLut(),
      onLutHover: (id) => this.hoverLut(id),
      onFilmSelect: (id) => { this.hoverSettings = null; this.settings.filmStock = id; void this.ensureFilm(id); this.commit(true); },
      onFilmHover: (id) => this.hoverFilm(id),
      onPresetApply: (preset) => {
        this.hoverSettings = null;
        this.settings = applyLook(this.settings, preset.look);
        this.ensureLut(this.settings.lut);
        this.commit(true);
        this.cb.onStatus(`Preset: ${preset.name}`);
      },
      onPresetHover: (preset) => this.hoverPreset(preset),
      onPresetSave: (name) => this.savePreset(name),
      onPresetDelete: (preset) => void this.deletePreset(preset),
      onWbPickToggle: () => this.setWbPicking(!this.wbPicking),
      onAutoTone: () => this.applyAutoTone(),
      onAutoLens: () => { void this.applyAutoLens(); },
      onLensProfileSelect: (lensId) => { void this.applyLensProfileById(lensId); },
      onLensProfileClear: () => {
        if (this.editsLocked) return;
        this.hoverSettings = null;
        this.settings.lensProfile = null;
        this.commit(true);
      },
      onLensPreset: (d, v, mid, ca, df) => {
        if (this.editsLocked) return;
        this.hoverSettings = null;
        this.settings.lensProfile = null;
        this.settings.lensDistortion = d;
        this.settings.lensVignette = v;
        this.settings.lensVignetteMid = mid;
        this.settings.lensCA = ca;
        this.settings.lensDefringe = df;
        if (d !== 0) this.settings.lensAutoCrop = 1;
        this.commit(true);
      },
      onAutoNoise: () => { void this.applyAutoNoise(); },
      onNoisePreset: (l, c, det) => {
        if (this.editsLocked) return;
        this.hoverSettings = null;
        this.settings.noiseLuma = l;
        this.settings.noiseColor = c;
        this.settings.noiseDetail = det;
        this.commit(true);
      },
    });
    void this.loadLibraries();

    el.back.addEventListener("click", () => this.close());
    el.fit.addEventListener("click", () => {
      this.viewport.applyFit();
      this.afterViewChange();
    });
    el.zoom100.addEventListener("click", () => {
      this.viewport.zoom100();
      this.afterViewChange();
      void this.loadRawDetail(); // TRINN30E_DETAIL
    });
    el.before.addEventListener("click", () => this.toggleBypass());
    el.grainTest.addEventListener("click", () => this.toggleGrainTest());
    const compBtn = document.createElement("button");
    this.compBtn = compBtn;
    compBtn.type = "button";
    compBtn.className = "small";
    compBtn.textContent = "⊞";
    compBtn.title = t("comp.cycleTip");
    compBtn.setAttribute("aria-label", t("comp.label"));
    compBtn.setAttribute("aria-pressed", "false");
    compBtn.addEventListener("click", (ev) => {
      if (ev.shiftKey) {
        this.crop.cycleGuide();
        if (!this.crop.active && !this.crop.pinnedOverlay) {
          compBtn.setAttribute("aria-pressed", String(this.crop.togglePinnedOverlay()));
        }
        return;
      }
      const on = this.crop.togglePinnedOverlay();
      compBtn.setAttribute("aria-pressed", String(on));
      compBtn.classList.toggle("active", on);
    });
    el.grainTest.after(compBtn);

    new ResizeObserver(() => this.resize()).observe(el.stage);
    // UX-1: Diskret veksling av proofing-bakgrunn (mørk / nøytral grå / lys papirflate).
    if (!el.stage.querySelector(".kr-proofing-toggle")) {
      const PROOF_KEY = "kornrom.proofingBg.v1";
      const modes: Array<[string, string, string]> = [
        ["dark", t("ed.bg.dark"), t("ed.bg.darkTip")],
        ["gray", t("ed.bg.gray"), t("ed.bg.grayTip")],
        ["light", t("ed.bg.light"), t("ed.bg.lightTip")],
      ];
      let current = "dark";
      try {
        const saved = localStorage.getItem(PROOF_KEY);
        if (saved === "dark" || saved === "gray" || saved === "light") current = saved;
      } catch { /* optional preference */ }
      const proofColors: Record<string, [number, number, number]> = {
        dark: [0x0e / 255, 0x0e / 255, 0x0f / 255],
        gray: [0x77 / 255, 0x77 / 255, 0x77 / 255],
        light: [0xeb / 255, 0xe9 / 255, 0xe4 / 255],
      };
      this.proofBg = proofColors[current] ?? proofColors.dark!;
      el.stage.dataset.proof = current;
      const bar = document.createElement("div");
      bar.className = "kr-proofing-toggle";
      bar.setAttribute("role", "group");
      bar.setAttribute("aria-label", "Bakgrunn for vurdering");
      const buttons: HTMLButtonElement[] = [];
      for (const [value, label, title] of modes) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.textContent = label;
        btn.title = title;
        btn.setAttribute("aria-pressed", String(value === current));
        btn.addEventListener("click", (ev) => {
          ev.stopPropagation();
          current = value;
          el.stage.dataset.proof = value;
          this.proofBg = proofColors[value] ?? proofColors.dark!;
          this.pipeline?.setBackground(this.proofBg[0], this.proofBg[1], this.proofBg[2]);
          this.requestRender();
          for (let i = 0; i < buttons.length; i++) {
            buttons[i]!.setAttribute("aria-pressed", String(modes[i]![0] === value));
          }
          try { localStorage.setItem(PROOF_KEY, value); } catch { /* optional preference */ }
          persistCatalogSetting("proofing_bg", value);
        });
        buttons.push(btn);
        bar.append(btn);
      }
      el.stage.append(bar);
    }
    if (!el.stage.querySelector(".kr-zoom-pill")) {
      const pill = document.createElement("div");
      pill.className = "kr-zoom-pill";
      pill.setAttribute("role", "group");
      pill.setAttribute("aria-label", "Zoom");
      pill.hidden = true;
      const stop = (ev: Event): void => ev.stopPropagation();
      pill.addEventListener("pointerdown", stop);
      pill.addEventListener("pointerup", stop);
      pill.addEventListener("click", stop);

      const mkBtn = (text: string, title: string, onClick: () => void): HTMLButtonElement => {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        b.title = title;
        b.setAttribute("aria-label", title);
        b.addEventListener("click", (ev) => {
          ev.stopPropagation();
          onClick();
        });
        return b;
      };

      const minusBtn = mkBtn("−", "Zoom ut (−)", () => {
        if (!this.viewport.hasImage) return;
        this.viewport.zoomStep(-1);
        this.afterViewChange();
      });
      const pct = document.createElement("span");
      pct.className = "kr-zoom-pill-pct";
      pct.title = t("ed.zoomTip");
      const plusBtn = mkBtn("+", t("cv.zoomIn") + " (+)", () => {
        if (!this.viewport.hasImage) return;
        this.viewport.zoomStep(1);
        this.afterViewChange();
      });
      const fitBtn = mkBtn(t("cv.fit"), t("cv.fitTip") + " (0)", () => {
        if (!this.viewport.hasImage) return;
        this.viewport.applyFit();
        this.afterViewChange();
      });
      const z100Btn = mkBtn("100 %", "100% (Z)", () => {
        if (!this.viewport.hasImage) return;
        this.viewport.zoom100();
        this.afterViewChange();
        void this.loadRawDetail();
      });

      pill.append(minusBtn, pct, plusBtn, fitBtn, z100Btn);
      el.stage.append(pill);
      this.zoomPill = pill;
      this.zoomPillPct = pct;
      this.zoomPillFitBtn = fitBtn;
      this.zoomPill100Btn = z100Btn;
    }
    this.hslTabs = mountHslTabs(this.panel.hslSlot, () => this.setHslPicking(!this.hslPicking));
    this.virtualCopies = new VirtualCopiesBar({
      currentJson: () => toSidecar(this.settings),
      onSelect: (copy) => {
        if (this.editsLocked) return;
        void this.flushSave();
        this.hoverSettings = null;
        try {
          this.settings = copy ? fromSidecar(copy.settingsJson) : cloneSettings(this.primarySettings);
          this.ensureLut(this.settings.lut);
          this.panel.setValues(this.settings);
          this.history.reset(this.settings);
          this.requestRender();
          this.panel.setSaveState(copy ? `Kopi: ${copy.name}` : "Redigeringer lastet");
        } catch (err) {
          this.cb.onStatus(t("ed.copyOpenErr", { err: errorText(err) }), true);
        }
      },
      onPromote: (copy) => {
        if (this.editsLocked) return;
        try {
          const next = fromSidecar(copy.settingsJson);
          this.primarySettings = cloneSettings(next);
          this.settings = next;
          this.ensureLut(this.settings.lut);
          this.commit(true);
          this.cb.onStatus(`Bruker «${copy.name}» som hovedredigering`);
        } catch (err) {
          this.cb.onStatus(`Kunne ikke bruke kopi: ${errorText(err)}`, true);
        }
      },
      onStatus: (text, isError) => this.cb.onStatus(text, isError),
    });
    const histoHost = document.createElement("div");
    el.panel.prepend(this.virtualCopies.root, histoHost);
    this.histo = new Histogram(histoHost, () => this.pipeline, () => this.toggleClipWarn());
    this.local = new LocalTool(el.stage, this.panel.localSlot, {
      settings: () => this.settings,
      source: () => (this.preview && !this.grainTest ? { w: this.preview.width, h: this.preview.height } : null),
      geometry: () => this.currentGeometry(),
      view: () => ({
        scale: this.viewport.scale,
        offsetX: this.viewport.offsetX,
        offsetY: this.viewport.offsetY,
        dpr: this.dpr(),
      }),
      locked: () => this.editsLocked || !this.pipeline?.hasImage,
      cropActive: () => this.crop?.active ?? false,
      fileId: () => this.currentFile?.id ?? null,
      redraw: () => this.requestRender(),
      update: (patch) => {
        this.hoverSettings = null;
        Object.assign(this.settings, patch);
        this.commit();
      },
      status: (text, isError) => this.cb.onStatus(text, isError),
    });
    this.spotHeal = new SpotHealTool(el.stage, {
      spots: () => this.settings.spotHeals,
      source: () => (this.preview && !this.grainTest ? { w: this.preview.width, h: this.preview.height } : null),
      geometry: () => this.currentGeometry(),
      view: () => ({
        scale: this.viewport.scale,
        offsetX: this.viewport.offsetX,
        offsetY: this.viewport.offsetY,
        dpr: this.dpr(),
      }),
      locked: () => this.editsLocked || !this.pipeline?.hasImage,
      canvas: () => this.el.canvas,
      update: (next) => {
        this.hoverSettings = null;
        this.settings.spotHeals = next;
        this.commit(true);
      },
      preview: (next) => {
        this.hoverSettings = null;
        this.settings.spotHeals = next;
        this.requestRender();
      },
      status: (text, isError) => this.cb.onStatus(text, isError),
      onActivate: () => {
        if (this.wbPicking) this.setWbPicking(false);
        if (this.hslPicking) this.setHslPicking(false);
        if (this.crop.active) this.crop.exit();
        this.local?.stopPainting();
      },
    });
    this.panel.localSlot.append(this.spotHeal.element);
    this.compare = new CompareSplit(el.stage, el.before, () => this.requestRender());
    const historyBox = document.createElement("details");
    historyBox.className = "kr-history";
    const historyTitle = document.createElement("summary");
    historyTitle.textContent = t("ed.history");
    this.historyList.setAttribute("aria-label", t("ed.history"));
    historyBox.append(historyTitle, this.historyList);
    el.panel.prepend(historyBox);
    this.history.onChange = () => this.renderHistory();
    this.renderHistory();
    this.curveEditor = new CurveEditor(this.panel.curveHost, (curve) => {
      if (this.editsLocked) return;
      this.hoverSettings = null;
      this.settings.curve = curve;
      this.commit();
    });
    this.panel.curveSync = (curve) => this.curveEditor.set(curve);
    this.panel.curveEnable = (on) => this.curveEditor.setEnabled(on);
    this.crop = new CropTool(el.stage, this.panel.cropSlot, {
      settings: () => this.settings,
      source: () => (this.preview && !this.grainTest ? { w: this.preview.width, h: this.preview.height } : null),
      view: () => ({
        scale: this.viewport.scale,
        offsetX: this.viewport.offsetX,
        offsetY: this.viewport.offsetY,
        dpr: this.dpr(),
      }),
      locked: () => this.editsLocked || !this.pipeline?.hasImage,
      update: (patch) => {
        this.hoverSettings = null;
        Object.assign(this.settings, patch);
        this.commit();
      },
      modeChanged: () => {
        this.geomKey = "";
        this.requestRender();
      },
      status: (text, isError) => this.cb.onStatus(text, isError),
    });
    this.placeholder = new Placeholder(el.stage, el.canvas);

    const canvas = el.canvas;
    canvas.addEventListener("pointerdown", (ev) => this.onPointerDown(ev));
    canvas.addEventListener("pointermove", (ev) => this.onPointerMove(ev));
    canvas.addEventListener("pointerup", (ev) => this.onPointerUp(ev));
    canvas.addEventListener("pointercancel", () => this.endDrag());
    canvas.addEventListener("wheel", (ev) => this.onWheel(ev), { passive: false });
    window.addEventListener("kornrom:pinch-zoom", (ev: Event) => {
      if (!this._active || !this.viewport.hasImage) return;
      const factor = Number((ev as CustomEvent<{ factor?: number }>).detail?.factor);
      if (!Number.isFinite(factor) || factor <= 0) return;
      this.viewport.zoomTo(this.viewport.scale * factor, canvas.width * 0.5, canvas.height * 0.5);
      this.afterViewChange();
    });
    // macOS WKWebView: forward trackpad gesture pinch to the active image canvas
    let lastGestureScale = 1;
    canvas.addEventListener("gesturestart", (ev) => {
      ev.preventDefault();
      lastGestureScale = 1;
    }, { passive: false } as AddEventListenerOptions);
    canvas.addEventListener("gesturechange", (ev) => {
      if (!this._active || !this.viewport.hasImage) return;
      ev.preventDefault();
      const scale = Number((ev as Event & { scale?: number }).scale);
      if (!Number.isFinite(scale) || scale <= 0 || lastGestureScale <= 0) return;
      const factor = Math.max(0.7, Math.min(1.4, scale / lastGestureScale));
      lastGestureScale = scale;
      if (Math.abs(factor - 1) > 0.001) {
        const ge = ev as Event & { clientX?: number; clientY?: number };
        const p = typeof ge.clientX === "number" && typeof ge.clientY === "number"
          ? this.devicePoint({ clientX: ge.clientX, clientY: ge.clientY } as MouseEvent)
          : { x: canvas.width * 0.5, y: canvas.height * 0.5 };
        this.viewport.zoomTo(this.viewport.scale * factor, p.x, p.y);
        this.afterViewChange();
      }
    }, { passive: false } as AddEventListenerOptions);
    canvas.addEventListener("webglcontextlost", (ev) => {
      ev.preventDefault();
      this.showError(t("ed.glLost"));
    });
    canvas.addEventListener("webglcontextrestored", () => {
      try {
        this.pipeline?.restore();
        this.showError(null);
        this.requestRender();
      } catch (err) {
        this.showError(`Kunne ikke gjenopprette grafikken: ${errorText(err)}`);
      }
    });
  }

  get active(): boolean {
    return this._active;
  }

  get currentFile(): FileEntry | null {
    return this.file;
  }

  open(file: FileEntry): void {
    const devLeft = document.getElementById("develop-left");
    if (devLeft) {
      if (!devLeft.hasChildNodes()) this.panel.mountLibraryParts(devLeft);
      devLeft.hidden = false;
    }
    // UI-25A: Faner i venstrepanelet.
    const tabs = document.getElementById("kr25-left-tabs");
    const tree = document.getElementById("tree");
    const panelHead = document.querySelector<HTMLElement>(".panel.left .panel-head");

    if (tabs && devLeft && tree && panelHead) {
      tabs.hidden = false;

      const buttons = Array.from(tabs.querySelectorAll<HTMLButtonElement>("button[data-tab]"));

      const selectTab = (tab: string) => {
        const library = tab === "library";
        tree.hidden = !library;
        panelHead.hidden = !library;
        devLeft.hidden = library;

        for (const button of buttons) {
          button.setAttribute("aria-pressed", String(button.dataset.tab === tab));
        }

        try {
          localStorage.setItem("lumora.ui25.leftTab", tab);
        } catch {
          // Valgfri innstilling.
        }
      };

      for (const button of buttons) {
        button.onclick = () => selectTab(button.dataset.tab ?? "looks");
      }

      let saved = "looks";
      try {
        saved = localStorage.getItem("lumora.ui25.leftTab") ?? "looks";
      } catch {
        // Bruk standardfane.
      }

      selectTab(saved === "library" ? "library" : "looks");
    }

    if (this.file && this.file.id !== file.id) void this.flushSave();
    const wasActive = this._active;
    this._active = true;
    // UI-25H: Vis Juster når et bilde åpnes direkte.
    document.getElementById("kr20-tab-adjust")?.click();

    this.el.view.hidden = false;
    this.file = file;
    this.settings = cloneDefaults();
    this.hoverSettings = null;
    this.editsLocked = true;
    this.history.reset(this.settings);
    this.dirty = false;
    this.panel.setValues(this.settings);
    this.panel.setEnabled(false);
    this.panel.setSaveState("");
    this.setBypass(false);
    this.panel.setPreview(null, STAGES);
    this.preview = null;
    this.setGrainTest(false);
    this.setWbPicking(false);
    this.crop?.reset();
    this.local?.reset();
    this.spotHeal?.reset();
    this.grainSeed = grainSeedFor(file.folder ? `${file.folder}/${file.fileName}` : file.fileName);
    this.el.title.textContent = file.folder ? `${file.folder}/${file.fileName}` : file.fileName;
    this.el.size.textContent = "";
    this.showError(null);
    this.resize();

    const pipeline = this.ensurePipeline();
    if (!pipeline) return;
    if (!wasActive) {
      pipeline.clearImage();
      this.viewport.setImage(0, 0);
      this.requestRender();
    }
    this.updateZoomLabel();
    void this.load(file, pipeline, wasActive);
  }

  close(): void {
    const devLeftEl = document.getElementById("develop-left");
    if (devLeftEl) devLeftEl.hidden = true;

    const tabs = document.getElementById("kr25-left-tabs");
    if (tabs) tabs.hidden = true;

    const tree = document.getElementById("tree");
    if (tree) tree.hidden = false;

    const panelHead = document.querySelector<HTMLElement>(".panel.left .panel-head");
    if (panelHead) panelHead.hidden = false;

    if (!this._active) return;
    void this.flushSave();
    this._active = false;
    this.loadToken++; // ignorer pågående lasting
    if (this.placeholderTimer !== null) {
      clearTimeout(this.placeholderTimer);
      this.placeholderTimer = null;
    }
    if (this.rawReloadTimer !== null) {
      clearTimeout(this.rawReloadTimer);
      this.rawReloadTimer = null;
    }
    if (this.autoDetailTimer !== null) {
      clearTimeout(this.autoDetailTimer);
      this.autoDetailTimer = null;
    }
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    this.endDrag();
    this.el.view.hidden = true;
    this.crop?.reset();
    this.local?.reset();
    this.spotHeal?.reset();
    this.el.loading.hidden = true;
    this.placeholder.clear();
    this.cb.onClose();
  }

  /** Tastatursnarveier – kalles fra main.ts mens redigeringsvisningen er aktiv. */
  handleKey(ev: KeyboardEvent): void {
    const target = ev.target;
    if (target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement) return;
    if (target instanceof HTMLInputElement && target.type !== "range" && target.type !== "checkbox") return;
      // UI4-GEOMETRY: handle modifiers before the existing single-key shortcuts.
      if (ev.ctrlKey || ev.metaKey) {
        if (this._active && !this.editsLocked && !this.grainTest && !document.querySelector("dialog[open]")) {
          this.crop.handleGeometryShortcut(ev);
        }
        return;
      }

    if (this.spotHeal?.handleKey(ev)) return;
    const onSlider = target instanceof HTMLInputElement && target.type === "range";
    switch (ev.key) {
      case "Escape":
        ev.preventDefault();
        if (this.wbPicking) {
          this.setWbPicking(false);
          this.cb.onStatus("Hvitbalanse-pipette avbrutt.");
          return;
        }
        if (this.hslPicking) {
          this.setHslPicking(false);
          this.cb.onStatus(t("hsl.pickCancel"));
          return;
        }
        if (this.local.stopPainting()) return;
        if (this.crop.active) this.crop.exit();
        else this.close();
        return;
      case "\\":
        ev.preventDefault();
        this.toggleBypass();
        return;
      case "j":
      case "J":
        ev.preventDefault();
        this.toggleClipWarn();
        return;
      case "b":
      case "B":
        ev.preventDefault();
        this.local.togglePaint();
        return;
      case "[":
        ev.preventDefault();
        this.local.adjustBrushSize(-1);
        return;
      case "]":
        ev.preventDefault();
        this.local.adjustBrushSize(1);
        return;
      case "o":
      case "O":
        ev.preventDefault();
        if (this.crop.active || this.crop.pinnedOverlay) {
          if (ev.shiftKey) this.crop.rotateGuide();
          else this.crop.cycleGuide();
        } else {
          const on = this.crop.togglePinnedOverlay();
          this.compBtn?.setAttribute("aria-pressed", String(on));
          this.compBtn?.classList.toggle("active", on);
          if (ev.shiftKey) this.crop.rotateGuide();
        }
        return;
      case "m":
      case "M":
        ev.preventDefault();
        this.local.toggleShow();
        return;
      case "Delete":
        if (this.local.deleteSelected()) ev.preventDefault();
        return;
      case "y":
      case "Y":
        ev.preventDefault();
        this.compare.toggle();
        return;
      case "r":
      case "R":
        ev.preventDefault();
        if (!this.crop.active && this.spotHeal?.active) this.spotHeal.setActive(false);
        this.crop.toggle();
        return;
      case "Enter":
        if (this.crop.active) {
          ev.preventDefault();
          this.crop.exit();
          return;
        }
        break;
      case "g":
      case "G":
        ev.preventDefault();
        this.toggleGrainTest();
        return;
    }
    if (onSlider) return;
    if (ev.key === "ArrowLeft" || ev.key === "ArrowRight") {
      ev.preventDefault();
      // Holdt-inne tast blar bare videre når forrige bilde er ferdig lastet.
      if (!ev.repeat || this.el.loading.hidden) this.cb.onNavigate(ev.key === "ArrowRight" ? 1 : -1);
      return;
    }
    if (!this.viewport.hasImage) return;
    switch (ev.key) {
      case "z":
      case "Z": {
        const c = this.canvasCenter();
        this.viewport.toggleFit(c.x, c.y);
        // 30G: detaljlasting styres av faktisk zoom via afterViewChange().
        break;
      }
      case "0":
        this.viewport.applyFit();
        break;
      case "+":
      case "=":
        this.viewport.zoomStep(1);
        break;
      case "-":
        this.viewport.zoomStep(-1);
        break;
      default:
        return;
    }
    ev.preventDefault();
    this.afterViewChange();
  }

  // ---------- Lasting ----------

  private proofBg: [number, number, number] = [0x0e / 255, 0x0e / 255, 0x0f / 255];

  private ensurePipeline(): Pipeline | null {
    if (this.pipeline) return this.pipeline;
    if (this.pipelineError) {
      this.showError(this.pipelineError);
      return null;
    }
    try {
      const p = new Pipeline(this.el.canvas, STAGES);
      p.setBackground(this.proofBg[0], this.proofBg[1], this.proofBg[2]);
      this.pipeline = p;
      return p;
    } catch (err) {
      this.pipelineError =
        `Redigering krever WebGL2, men det kunne ikke startes:\n${errorText(err)}\n\n` +
        t("ed.linuxHint") +
        "og sjekk at grafikkdriveren er installert.";
      this.showError(this.pipelineError);
      return null;
    }
  }

  private placeholderTimer: ReturnType<typeof setTimeout> | null = null;

  private async load(file: FileEntry, pipeline: Pipeline, keepCurrentFrame = false): Promise<void> {
    if (this.rawReloadTimer !== null) {
      clearTimeout(this.rawReloadTimer);
      this.rawReloadTimer = null;
    }
    if (this.placeholderTimer !== null) {
      clearTimeout(this.placeholderTimer);
      this.placeholderTimer = null;
    }
    const token = ++this.loadToken;
    this.el.loading.hidden = false;
    const t0 = performance.now();
    // TRINN30D_FAST_RAW: 2048px target enables LibRaw half_size on 4934px RAF files.
    // Export still uses the original full-resolution path.
    const maxSize = Math.min(PREVIEW_SIZE, pipeline.maxTextureSize);

    // Plassholder: utsett litt ved blaing slik at bufrede bilder bytter uten blink eller uskarpt mellomtrinn.
    let previewReady = false;
    if (!keepCurrentFrame) {
      this.placeholder.clear();
      this.placeholder.show(thumbUrl(file), 0, false);
    } else {
      this.placeholder.resetForNewPhoto();
      this.placeholderTimer = setTimeout(() => {
        this.placeholderTimer = null;
        if (token !== this.loadToken || previewReady) return;
        this.placeholder.show(thumbUrl(file), 0, false);
      }, 90);
    }
    let quickMs: number | null = null;
    api
      .loadQuickPreview(file.id)
      .then((buf) => {
        if (token !== this.loadToken || previewReady || this.el.loading.hidden) return;
        const quick = parseQuick(buf);
        if (!quick) return;
        quickMs = Math.round(performance.now() - t0);
        this.placeholder.show(URL.createObjectURL(quick.blob), quick.flip, true);
      })
      .catch(() => {
        /* bare en plassholder – den ekte forhåndsvisningen kommer uansett */
      });

    // RAW-sidecar leses før dekoding, slik at hvitbalanse/høylys blir korrekt.
    const editsPromise = api.loadEdits(file.id).then(
      (json) => ({ ok: true as const, json }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    try {
      const edits = await editsPromise;
      if (token !== this.loadToken) return;
      this.applyEdits(file, edits.ok ? edits.json : null, edits.ok ? null : edits.err);
      const buf = await api.loadPreview(file.id, maxSize, this.settings.rawHighlight, this.settings.rawWhiteBalance);
      if (token !== this.loadToken) return;
      previewReady = true;
      if (this.placeholderTimer !== null) {
        clearTimeout(this.placeholderTimer);
        this.placeholderTimer = null;
      }
      const img = parsePreview(buf);
      this.preview = img;
      this.panel.setPreview(img, STAGES);
      this.showImage(img, pipeline);
      // Tegn det nye WebGL-bildet synkront FØR plassholderen fjernes → ingen blank/blinkende rute!
      this.renderNow();
      this.placeholder.clear();
      const ms = Math.round(performance.now() - t0);
      if (edits.ok) {
        const parts = [file.fileName, `${img.width}×${img.height}`];
        if (quickMs !== null) parts.push(`kamerabilde etter ${quickMs} ms`);
        parts.push(`klar for redigering etter ${ms} ms`);
        this.cb.onStatus(parts.join(" · "));
      }
      void this.prefetchNeighbors(file, maxSize, token);
    } catch (err) {
      if (token !== this.loadToken) return;
      previewReady = true;
      if (this.placeholderTimer !== null) {
        clearTimeout(this.placeholderTimer);
        this.placeholderTimer = null;
      }
      this.placeholder.clear();
      this.showError(t("ed.openErr", { err: errorText(err) }));
      this.cb.onStatus(t("ed.openStatusErr", { name: file.fileName }), true);
    } finally {
      if (token === this.loadToken) this.el.loading.hidden = true;
    }
  }

  /** Re-decode when RAW settings change. Tokens prevent stale results overwriting new ones. */
  private rawReloadTimer: ReturnType<typeof setTimeout> | null = null;
  /** Wait until user stops dragging before launching expensive LibRaw work. */
  private queueRawPreview(): void {
    if (this.rawReloadTimer !== null) clearTimeout(this.rawReloadTimer);
    this.rawReloadTimer = setTimeout(() => {
      this.rawReloadTimer = null;
      void this.reloadRawPreview();
    }, 350);
  }

  private async reloadRawPreview(): Promise<void> {
    const file = this.file;
    const pipeline = this.pipeline;
    if (!file || !pipeline || !this.sourceIsRaw || this.editsLocked) return;
    const token = ++this.loadToken;
    // TRINN30D_FAST_RAW: 2048px target enables LibRaw half_size on 4934px RAF files.
    // Export still uses the original full-resolution path.
    const maxSize = Math.min(PREVIEW_SIZE, pipeline.maxTextureSize);
    this.el.loading.hidden = false;
    try {
      const buf = await api.loadPreview(file.id, maxSize, this.settings.rawHighlight, this.settings.rawWhiteBalance);
      if (token !== this.loadToken || this.file?.id !== file.id) return;
      const img = parsePreview(buf);
      this.preview = img;
      this.panel.setPreview(img, STAGES);
      if (!this.grainTest) this.showImage(img, pipeline);
      this.cb.onStatus("RAW-fremkalling oppdatert");
    } catch (err) {
      if (token === this.loadToken) this.cb.onStatus(`RAW-dekoding feilet: ${errorText(err)}`, true);
    } finally {
      if (token === this.loadToken) this.el.loading.hidden = true;
    }
  }

  /** Load a sharper RAW preview on demand. Never used by normal browsing/export. */
  private rawDetailInFlight = false;
  private async loadRawDetail(): Promise<void> {
    if (this.rawDetailInFlight) return;
    const file = this.file;
    const pipeline = this.pipeline;
    if (!file || !pipeline || !this.sourceIsRaw || this.grainTest || this.editsLocked) return;
    if (this.preview && Math.max(this.preview.width, this.preview.height) >= 4096) return;
    const maxSize = Math.min(4096, pipeline.maxTextureSize);
    if (maxSize <= 2048) return;
    if (this.rawReloadTimer !== null) {
      clearTimeout(this.rawReloadTimer);
      this.rawReloadTimer = null;
    }
    const token = ++this.loadToken;
    this.rawDetailInFlight = true;
    this.cb.onStatus("Laster detaljvisning for RAW …");
    try {
      const buf = await api.loadPreview(file.id, maxSize, this.settings.rawHighlight, this.settings.rawWhiteBalance);
      if (token !== this.loadToken || this.file?.id !== file.id) return;
      const img = parsePreview(buf);
      // Bevar det samme motivpunktet i midten og samme visuelle forstørrelse.
      const old = this.preview;
      const canvas = this.el.canvas;
      const cx = canvas.width / 2;
      const cy = canvas.height / 2;
      const oldScale = this.viewport.scale;
      const centerX = old ? (cx - this.viewport.offsetX) / Math.max(oldScale * old.width, 1) : 0.5;
      const centerY = old ? (cy - this.viewport.offsetY) / Math.max(oldScale * old.height, 1) : 0.5;
      const scale = old ? oldScale * old.width / img.width : 1;
      this.preview = img;
      this.panel.setPreview(img, STAGES);
      this.showImage(img, pipeline);
      this.viewport.zoomTo(scale, cx, cy);
      this.viewport.panBy(cx - centerX * img.width * this.viewport.scale - this.viewport.offsetX,
                          cy - centerY * img.height * this.viewport.scale - this.viewport.offsetY);
      this.afterViewChange();
      this.cb.onStatus(t("ed.detailView", { w: img.width, h: img.height }));
    } catch (err) {
      if (token === this.loadToken) this.cb.onStatus(`Kunne ikke laste detaljvisning: ${errorText(err)}`, true);
    } finally {
      this.rawDetailInFlight = false;
    }
  }

  /** Gir editoren tilgang til neste/forrige bilde (for forhåndslasting). */
  setNeighborProvider(provider: (file: FileEntry) => FileEntry[]): void {
    this.neighborProvider = provider;
  }

  /** Lager forhåndsvisning av nabobildene i bakgrunnen, så ← / → går raskt. */
  private async prefetchNeighbors(file: FileEntry, maxSize: number, token: number): Promise<void> {
    // UI9B: Unngå forhåndslasting under rask navigering.
    await new Promise<void>((resolve) => setTimeout(resolve, 250));
    if (token !== this.loadToken) return;
    const neighbors = this.neighborProvider?.(file) ?? [];
    for (const next of neighbors) {
      if (token !== this.loadToken) return;
      try {
        await api.prefetchPreview(next.id, maxSize, this.settings.rawHighlight, this.settings.rawWhiteBalance);
      } catch {
        /* forhåndslasting er bare en bonus */
      }
    }
  }

  private showImage(img: PreviewImage, pipeline: Pipeline): void {
    this.sourceIsRaw = img.sourceIsRaw;
    this.histo?.invalidate();
    pipeline.setImage(img.width, img.height, img.data);
    this.viewport.setImage(img.width, img.height);
    this.geomKey = "";
    this.resize();
    this.el.size.textContent = this.grainTest
      ? t("ed.grainTitle")
      : `${img.width} × ${img.height}${img.sourceIsRaw ? " · RAW" : ""}`;
  }

  /** Bytter mellom bildet og en grå testgradient. Innstillingene (inkl. korn) gjelder fortsatt bildet. */
  private toggleGrainTest(): void {
    const pipeline = this.pipeline;
    if (!pipeline || !this.preview) return;
    this.setGrainTest(!this.grainTest);
    this.showImage(this.grainTest ? makeGrainTestImage() : this.preview, pipeline);
    this.cb.onStatus(this.grainTest ? t("ed.grainStatus") : "");
  }

  private setGrainTest(on: boolean): void {
    this.grainTest = on;
    this.el.grainTest.setAttribute("aria-pressed", String(on));
    this.el.grainTest.classList.toggle("active", on);
  }

  /** Setter innstillinger fra sidecar. Ved lesefeil låses redigering så filen ikke overskrives. */
  private applyEdits(file: FileEntry, json: string | null, loadError: unknown): void {
    try {
      if (loadError !== null) throw loadError;
      this.settings = json ? fromSidecar(json) : cloneDefaults();
      this.primarySettings = cloneSettings(this.settings);
      this.editsLocked = false;
      this.panel.setEnabled(true);
      this.virtualCopies.setEnabled(true);
      void this.virtualCopies.setFile(file.id, file.virtualCopyId ?? null);
      this.panel.setSaveState(json ? "Redigeringer lastet" : "");
    } catch (err) {
      this.settings = cloneDefaults();
      this.primarySettings = cloneSettings(this.settings);
      this.editsLocked = true;
      this.panel.setEnabled(false);
      this.virtualCopies.setEnabled(false);
      void this.virtualCopies.setFile(null);
      this.panel.setSaveState(t("ed.locked"), true);
      this.cb.onStatus(t("ed.lockErr", { name: file.fileName, err: errorText(err) }), true);
    }
    this.panel.setValues(this.settings);
    this.ensureLut(this.settings.lut);
    void this.ensureFilm(this.settings.filmStock);
    this.history.reset(this.settings);
    this.crop?.sync();
    this.local?.sync();
    this.spotHeal?.sync();
  }

  // ---------- Presets og LUT-er ----------

  /** Etter en endring: oppdater bilde (og eventuelt panel), lagre etter kort pause. */
  private commit(updatePanel = false): void {
    if (!this.restoring) this.history.touched();
    if (updatePanel) this.panel.setValues(this.settings);
    // UX-12: lokale masker / flekkfjerning / skjulte glidere endres uten full panel-oppdatering –
    // hold «Avansert · N»-merket i Enkel-modus synkront med faktiske redigeringer.
    else this.panel.syncHiddenEdits(this.settings);
    this.crop?.sync();
    this.local?.sync();
    this.spotHeal?.sync();
    this.requestRender();
    this.scheduleSave();
  }

  async reloadPresets(): Promise<void> {
    try {
      this.panel.setPresets(await this.presets.load());
    } catch (err) {
      this.cb.onStatus(`Kunne ikke oppdatere presets: ${errorText(err)}`, true);
    }
  }

  private async loadLibraries(): Promise<void> {
    try {
      this.panel.setPresets(await this.presets.load());
    } catch (err) {
      this.panel.setPresets(this.presets.all());
      this.cb.onStatus(`Kunne ikke lese egne presets: ${errorText(err)}`, true);
    }
    try {
      this.panel.setLuts(await this.luts.refresh());
    } catch (err) {
      this.panel.setLuts(this.luts.list());
      this.cb.onStatus(`Kunne ikke lese importerte LUT-er: ${errorText(err)}`, true);
    }
  }

  /** UI-12: forhåndsvis en LUT ved hover (`null` = avslutt, `""` = uten LUT). Lagres aldri. */
  private hoverFilm(id: string | null): void {
    if (this.editsLocked || !this.pipeline?.hasImage) return;
    if (id === null) {
      this.hoverSettings = null;
    } else {
      const s = cloneSettings(this.settings);
      s.filmStock = id;
      this.hoverSettings = s;
      if (id) void this.ensureFilm(id);
    }
    this.requestRender();
  }

  private hoverLut(id: string | null): void {
    if (this.editsLocked || !this.pipeline?.hasImage) return;
    if (id === null) {
      this.hoverSettings = null;
    } else {
      const s = cloneSettings(this.settings);
      s.lut = id;
      this.hoverSettings = s;
      this.ensureLut(id);
    }
    this.requestRender();
  }

  private hoverPreset(preset: Preset | null): void {
    if (this.editsLocked || !this.pipeline?.hasImage) return;
    this.hoverSettings = preset ? applyLook(this.settings, preset.look) : null;
    if (this.hoverSettings) this.ensureLut(this.hoverSettings.lut);
    this.requestRender();
  }

  /** Laster LUT-data til GPU-en (asynkront) og tegner på nytt når den er klar. */
  private ensureLut(id: string): void {
    const pipeline = this.pipeline;
    if (!id || !pipeline || pipeline.hasLut(id)) return;
    this.luts
      .get(id)
      .then((lut) => {
        pipeline.setLut(id, lut);
        this.requestRender();
      })
      .catch((err: unknown) => {
        if (this.failedLuts.has(id)) return;
        this.failedLuts.add(id);
        this.cb.onStatus(`Fargeprofilen «${this.luts.name(id)}» kunne ikke lastes: ${errorText(err)}`, true);
      });
  }

  private async ensureFilm(id: string): Promise<void> {
    if (!id || !this.pipeline || this.pipeline.hasFilmTable(id)) return;
    try { this.pipeline.setFilmTable(id, await loadFilmTable(id)); this.requestRender(); }
    catch (err) { this.cb.onStatus(`Filmsimulering kunne ikke lastes: ${errorText(err)}`, true); }
  }
  private async importLut(): Promise<void> {
    try {
      const picked = await openDialog({
        multiple: false,
        directory: false,
        title: "Importer 3D-LUT (.cube eller HaldCLUT .png)",
        filters: [{ name: "3D-LUT / HaldCLUT", extensions: ["cube", "png"] }],
      });
      if (typeof picked !== "string") return;
      const info = await api.importLut(picked);
      this.failedLuts.delete(info.id);
      this.panel.setLuts(await this.luts.refresh());
      this.settings.lut = info.id;
      this.ensureLut(info.id);
      this.commit(true);
      this.cb.onStatus(`LUT importert: ${info.name}`);
    } catch (err) {
      this.cb.onStatus(`Kunne ikke importere LUT: ${errorText(err)}`, true);
    }
  }

  private async savePreset(name: string): Promise<void> {
    try {
      const preset = await this.presets.saveCurrent(name, this.settings);
      this.panel.setPresets(this.presets.all());
      this.cb.onStatus(`Preset «${preset.name}» lagret`);
    } catch (err) {
      this.cb.onStatus(errorText(err), true);
      throw err;
    }
  }

  private async deletePreset(preset: Preset): Promise<void> {
    const ok = await ask(`Slette presetet «${preset.name}»?\n\nBilder som allerede er redigert, endres ikke.`, {
      title: "Slette preset?",
      kind: "warning",
      okLabel: "Slett",
      cancelLabel: "Avbryt",
    });
    if (!ok) return;
    try {
      await this.presets.remove(preset.id);
      this.panel.setPresets(this.presets.all());
      this.cb.onStatus(`Preset «${preset.name}» slettet`);
    } catch (err) {
      this.cb.onStatus(`Kunne ikke slette preset: ${errorText(err)}`, true);
    }
  }

  // ---------- Eksport ----------

  /** Kan gjeldende bilde eksporteres nå? */
  get canExport(): boolean {
    return this._active && this.file !== null && this.preview !== null && !this.grainTest && this.el.loading.hidden;
  }

  /**
   * Eksporterer gjeldende bilde med nøyaktig samme shadere som visningen.
   * `maxSize` = lengste side (0 = full oppløsning, begrenset av GPU-en).
   */
  async exportCurrent(
    options: ExportOptions,
    onProgress: (text: string, fraction: number) => void,
    isCancelled: () => boolean,
  ): Promise<ExportWriteResult & { width: number; height: number; bits: 8 | 16 }> {
    const file = this.file;
    const preview = this.preview;
    const pipeline = this.pipeline;
    if (!file || !preview || !pipeline) throw new Error(t("ed.noExport"));
    await this.flushSave();
    const settings = cloneSettings(this.settings);
    const grainSeed = this.grainSeed;

    const limit = Math.min(MAX_EXPORT_SIZE, pipeline.maxTextureSize);
    const maxSize = options.maxSize > 0 ? Math.min(options.maxSize, limit) : limit;
    onProgress("Dekoder originalen …", 0.02);
    const img = parsePreview(await api.loadExportSource(file.id, maxSize, settings.rawHighlight, settings.rawWhiteBalance));
    if (isCancelled()) throw new ExportCancelled();

    let lut: { id: string; data: Awaited<ReturnType<LutStore["get"]>> } | null = null;
    if (settings.lut) {
      try {
        lut = { id: settings.lut, data: await this.luts.get(settings.lut) };
      } catch (err) {
        throw new Error(`Fargeprofilen «${this.luts.name(settings.lut)}» kunne ikke lastes: ${errorText(err)}`);
      }
    }
    // Korn og halation er definert i standard forhåndsvisning (2048 px) – ikke i 4096 px detaljvisning.
    const imgLong = Math.max(img.width, img.height);
    const srcLong = Math.max(file.width ?? 0, file.height ?? 0, imgLong);
    const previewLong = Math.max(1, Math.min(PREVIEW_SIZE, pipeline.maxTextureSize, srcLong));
    const pixelScale = imgLong / previewLong;
    const input: RenderInput = {
      settings,
      sourceIsRaw: img.sourceIsRaw,
      grainSeed,
      grainCoordScale: 1 / pixelScale,
      pixelScale,
      geometry: geometryFor(settings, img.width, img.height),
    };
    const rendered = await renderToBody(STAGES, img, input, {
      header: { fileId: file.id, dir: options.dir, format: options.format, quality: options.quality },
      wantBits: (options.format === "jpeg" || options.format === "webp" || options.format === "avif") ? 8 : 16,
      lut,
      onProgress: (done, total) => onProgress(`Rendrer flis ${done} av ${total} …`, 0.1 + (0.7 * done) / total),
      isCancelled,
    });
    onProgress(options.format === "jpeg" ? "Koder og lagrer JPEG …" : options.format === "png" ? "Skriver PNG …" : options.format === "webp" ? "Skriver WebP …" : options.format === "avif" ? "Koder AVIF …" : "Skriver TIFF …", 0.85);
    const result = await api.exportWrite(rendered.body);
    return { ...result, width: rendered.width, height: rendered.height, bits: rendered.bits };
  }

  // ---------- Geometri (beskjæring og rett opp) ----------

  /** Geometrien som tegnes nå. I beskjæringsmodus vises hele rammen med det roterte bildet. */
  private currentGeometry(): Geometry | undefined {
    const img = this.preview;
    if (!img || this.grainTest) return undefined;
    return geometryFor(this.hoverSettings ?? this.settings, img.width, img.height, this.crop?.active ?? false);
  }

  /** Tilpasser visningen når utsnittet får ny størrelse (beskjæring, 90°, inn/ut av beskjæringsmodus). */
  private syncGeometryView(): void {
    const g = this.currentGeometry();
    if (!g) return;
    const key = `${g.outW}x${g.outH}|${this.crop?.active ? 1 : 0}`;
    if (key === this.geomKey) return;
    this.geomKey = key;
    this.viewport.setImage(g.outW, g.outH);
    this.updateZoomLabel();
    this.el.canvas.classList.toggle("can-pan", this.viewport.canPan);
    this.el.size.textContent = this.crop?.active
      ? t("ed.cropFrame")
      : `${g.outW} × ${g.outH}${this.sourceIsRaw ? " · RAW" : ""}`;
    this.crop?.layout();
    this.local?.layout();
    this.spotHeal?.layout();
  }

  // ---------- Kopier / lim inn (trinn 14) ----------

  /** Gjeldende innstillinger (også ulagrede), eller null hvis bildet ikke kan redigeres nå. */
  get editableSettings(): DevelopSettings | null {
    if (!this._active || this.editsLocked || !this.preview || this.grainTest) return null;
    return cloneSettings(this.settings);
  }

  get previewSize(): { w: number; h: number } | null {
    return this.preview ? { w: this.preview.width, h: this.preview.height } : null;
  }

  /** Setter inn innstillinger (ferdig flettet) og lagrer. */
  applyPastedSettings(next: DevelopSettings): boolean {
    if (!this._active || this.editsLocked || !this.preview || this.grainTest) return false;
    this.hoverSettings = null;
    this.settings = cloneSettings(next);
    this.ensureLut(this.settings.lut);
    this.commit(true);
    return true;
  }

  // ---------- Angre / gjør om (trinn 15) ----------

  undo(): void {
    this.stepHistory(-1);
  }

  redo(): void {
    this.stepHistory(1);
  }

  /** Kalles når «Angre» / «Gjør om» blir tilgjengelig eller ikke. */
  setHistoryListener(listener: (canUndo: boolean, canRedo: boolean) => void): void {
    this.history.onChange = () => { listener(this.history.canUndo, this.history.canRedo); this.renderHistory(); };
    this.history.onChange();
  }

  private describeHistoryStep(before: DevelopSettings, after: DevelopSettings): string {
    const a = before as unknown as Record<string, unknown>;
    const b = after as unknown as Record<string, unknown>;
    const changed = Object.keys(b).filter(
      (key) => JSON.stringify(a[key]) !== JSON.stringify(b[key]),
    );

    if (changed.length === 0) return "Ingen synlig endring";

    const labels: Record<string, string> = {
      exposure: t("slider.exposure"),
      contrast: t("slider.contrast"),
      highlights: t("ed.hist.highlights"),
      shadows: t("slider.shadows"),
      whites: t("slider.whites"),
      blacks: t("slider.blacks"),
      temperature: t("slider.temperature"),
      tint: t("slider.tint"),
      vibrance: t("slider.vibrance"),
      saturation: t("slider.saturation"),
      sharpness: t("slider.sharpAmount"),
      sharpening: t("slider.sharpAmount"),
      noiseReduction: t("ed.hist.noise"),
      grain: t("clip.group.grain"),
      grainAmount: t("clip.group.grain"),
      halation: t("clip.group.halation"),
      vignette: t("clip.group.vignette"),
      lutStrength: "LUT",
    };

    const formatNumber = (key: string, value: number): string => {
      const prefix = value > 0 ? "+" : "";
      const decimals =
        key === "exposure" || key === "temperature" || key === "tint" ? 2 : 0;
      const num = value.toFixed(decimals);
      const formatted = getLocale() === "en" ? num : num.replace(".", ",");
      return `${prefix}${formatted}${key === "exposure" ? " EV" : ""}`;
    };

    if (changed.length === 1) {
      const key = changed[0];
      const value = b[key];

      if (key === "lut") {
        return value ? `LUT: ${String(value)}` : "LUT fjernet";
      }
      if (key === "curve" || key.toLowerCase().includes("curve")) {
        return "Tonekurve";
      }
      if (key === "masks" || key.toLowerCase().includes("mask")) {
        return "Lokale justeringer";
      }
      if (key === "angle" && typeof value === "number") {
        return `Rett opp ${value.toFixed(1).replace(".", ",")}°`;
      }
      if (key === "rotation") return "Rotasjon";
      if (key === "flipH") return "Speilvending";

      const label = labels[key];
      if (label && typeof value === "number") {
        return `${label} ${formatNumber(key, value)}`;
      }
      return label ?? key;
    }

    const cropKeys = new Set([
      "cropLeft", "cropTop", "cropWidth", "cropHeight",
      "angle", "rotation", "flipH",
    ]);

    if (changed.every((key) => cropKeys.has(key))) {
      return t("ed.hist.geometry");
    }
    if (changed.some((key) => key === "masks" || key.toLowerCase().includes("mask"))) {
      return t("clip.group.local");
    }

    return `${changed.length} ${getLocale() === "en" ? "adjustments" : "justeringer"}`;
  }

  private renderHistory(): void {
    if (this.historyRendering) return;
    this.historyRendering = true;
    // This is an in-memory undo timeline, not a permanent sidecar audit log.
    const {states, index} = this.history.snapshots();
    this.historyList.replaceChildren();
    for (let i = 0; i < states.length; i++) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "kr-history-step";
      b.textContent =
        i === 0 ? t("nhist.start") : this.describeHistoryStep(states[i - 1], states[i]);
      b.title = i === index ? t("ed.hist.current") : t("ed.hist.jump");
      b.setAttribute("aria-current", String(i === index));
      b.disabled = i === index || this.editsLocked;
      b.addEventListener("click", () => this.jumpHistory(i));
      this.historyList.append(b);
    }
    this.historyRendering = false;
  }
  private jumpHistory(target: number): void {
    if (!this._active || this.editsLocked || !this.preview || this.grainTest) return;
    this.history.flush();
    const current = this.history.snapshots().index;
    const steps = Math.abs(target - current);
    for (let i = 0; i < steps; i++) this.stepHistory(target < current ? -1 : 1);
  }
  private stepHistory(direction: 1 | -1): void {
    if (!this._active || this.editsLocked || !this.preview || this.grainTest) return;
    const snapshot = direction < 0 ? this.history.undo() : this.history.redo();
    if (!snapshot) {
      this.cb.onStatus(direction < 0 ? t("ed.nothingUndo") : t("ed.nothingRedo"));
      return;
    }
    this.hoverSettings = null;
    this.settings = snapshot;
    this.ensureLut(this.settings.lut);
    this.restoring = true;
    try {
      this.commit(true);
    } finally {
      this.restoring = false;
    }
    const left = this.history.undoCount;
    this.cb.onStatus(direction < 0 ? t("ed.undid", { left }) : t("ed.redid", { left }));
  }

  // ---------- Klippevarsel (trinn 22) ----------

  private toggleClipWarn(): void {
    this.clipWarn = !this.clipWarn;
    this.histo?.setClipWarn(this.clipWarn);
    this.requestRender();
    this.cb.onStatus(this.clipWarn ? t("ed.clipOn") : t("ed.clipOff"));
  }

  // ---------- Lagring ----------

  private scheduleSave(): void {
    if (this.editsLocked || !this.file) return;
    this.dirty = true;
    this.panel.setSaveState("Endret …");
    window.clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.flushSave(), SAVE_DELAY_MS);
  }

  /** Lagrer ventende endringer for gjeldende bilde (kalles også ved bytte av bilde og lukking). */
  flushSave(): Promise<void> {
    window.clearTimeout(this.saveTimer);
    const file = this.file;
    if (!this.dirty || this.editsLocked || !file) return this.saveChain;
    this.dirty = false;
    const snapshot: DevelopSettings = cloneSettings(this.settings);
    const copyId = this.virtualCopies.activeCopyId;
    if (copyId !== null) {
      const json = toSidecar(snapshot);
      this.saveChain = this.saveChain.then(async () => {
        try {
          await this.virtualCopies.saveActive(json);
          if (this.file?.id === file.id) this.panel.setSaveState("Kopi lagret");
        } catch (err) {
          if (this.file?.id === file.id) {
            this.dirty = true;
            this.panel.setSaveState("Ikke lagret", true);
          }
          this.cb.onStatus(`Kunne ikke lagre virtuell kopi: ${errorText(err)}`, true);
        }
      });
      return this.saveChain;
    }
    this.primarySettings = cloneSettings(snapshot);
    const hasEdit = !isDefault(snapshot);
    const thumbPreview = this.preview;

    this.saveChain = this.saveChain.then(async () => {
      try {
        if (hasEdit) await api.saveEdits(file.id, toSidecar(snapshot));
        else await api.deleteEdits(file.id);
        editedThumbs.afterSave(file, hasEdit ? snapshot : null, thumbPreview);
        if (this.file?.id === file.id) this.panel.setSaveState(hasEdit ? "Lagret" : "Ingen redigeringer");
        this.cb.onEditsChanged(file.id, hasEdit);
      } catch (err) {
        if (this.file?.id === file.id) {
          this.dirty = true; // prøv igjen ved neste endring
          this.panel.setSaveState("Ikke lagret", true);
        } else {
          this.cb.onStatus(`ADVARSEL: endringer for ${file.fileName} gikk ikke gjennom (${errorText(err)})`, true);
          return;
        }
        this.cb.onStatus(`Kunne ikke lagre redigeringer for ${file.fileName}: ${errorText(err)}`, true);
      }
    });
    return this.saveChain;
  }

  // ---------- Visning ----------

  private dpr(): number {
    // Cap DPR at 2 (matches secondScreen) so 3x Retina / 4K HiDPI doesn't waste 2.25x RGBA16F GPU fill-rate.
    return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
  }

  private resize(): void {
    const stage = this.el.stage;
    const w = stage.clientWidth;
    const h = stage.clientHeight;
    if (w === 0 || h === 0) return; // skjult
    const dpr = this.dpr();
    const cw = Math.round(w * dpr);
    const ch = Math.round(h * dpr);
    if (this.el.canvas.width !== cw || this.el.canvas.height !== ch) {
      this.el.canvas.width = cw;
      this.el.canvas.height = ch;
    }
    this.viewport.resize(cw, ch, Math.round(16 * dpr));
    this.afterViewChange();
  }

  private afterViewChange(): void {
    this.updateZoomLabel();
    this.crop?.layout();
    this.local?.layout();
    this.spotHeal?.layout();
    this.el.canvas.classList.toggle("can-pan", this.viewport.canPan);
    this.requestRender();
    this.scheduleAutoRawDetail(); // TRINN30G_AUTO_DETAIL
  }

  /** Hent detaljkilde bare når brukeren faktisk zoomer inn, ikke ved tilpasset visning. */
  private autoDetailTimer: ReturnType<typeof setTimeout> | null = null;
  private scheduleAutoRawDetail(): void {
    if (this.autoDetailTimer !== null) clearTimeout(this.autoDetailTimer);
    if (!this.sourceIsRaw || !this.preview || this.viewport.fit || this.grainTest) return;
    if (Math.max(this.preview.width, this.preview.height) >= 4096) return;
    if (this.viewport.scale < this.viewport.fitScale() * 1.5) return;
    this.autoDetailTimer = setTimeout(() => {
      this.autoDetailTimer = null;
      void this.loadRawDetail();
    }, 250);
  }

  private updateZoomLabel(): void {
    this.el.zoom.textContent = this.viewport.label();
    if (!this.zoomPill || !this.zoomPillPct || !this.zoomPillFitBtn || !this.zoomPill100Btn) return;
    this.zoomPill.hidden = !this.viewport.hasImage;
    if (!this.viewport.hasImage) return;
    const pct = Math.round(this.viewport.scale * 100);
    this.zoomPillPct.textContent = `${pct} %`;
    const isFit = this.viewport.fit;
    const is100 = !isFit && Math.abs(this.viewport.scale - 1) < 0.015;
    this.zoomPillFitBtn.setAttribute("aria-pressed", String(isFit));
    this.zoomPill100Btn.setAttribute("aria-pressed", String(is100));
  }

  private cubeExportInstalled = false;
  private installCubeExportButton(): void {
   if (this.cubeExportInstalled) return;
   this.cubeExportInstalled = true;
   if (this.el.panel.querySelector('[data-kr-cube-export="1"]')) return;
   const button = document.createElement("button");
   button.type = "button";
   button.dataset.krCubeExport = "1";
   button.textContent = "Eksporter CUBE LUT (33³)";
   button.title = "Eksporter globale fargejusteringer som sRGB CUBE. Film, importert LUT og bildeavhengige effekter utelates.";
   button.addEventListener("click", () => {
     button.disabled = true;
     try {
       const cube = generateGlobalCube(this.settings);
       downloadCube(cube, "LUMORA-Global-Color.cube");
       this.cb.onStatus("CUBE LUT klargjort for nedlasting (33³, 8-bit GPU-avlesning)");
     } catch (error) {
       this.cb.onStatus(`CUBE-eksport feilet: ${String(error)}`, true);
     } finally {
       button.disabled = false;
     }
   });
   this.el.panel.append(button);
 }
  private renderNow(): void {
    this.installCubeExportButton();
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    if (!this._active) return;
    this.syncGeometryView();
    if (this.settings.filmStock && !this.pipeline?.hasFilmTable(this.settings.filmStock)) void this.ensureFilm(this.settings.filmStock);
    const input: RenderInput = {
      settings: this.hoverSettings ?? this.settings,
      sourceIsRaw: this.sourceIsRaw,
      grainSeed: this.grainTest ? GRAIN_TEST_SEED : this.grainSeed,
      grainCoordScale: 1,
      pixelScale: 1,
      geometry: this.currentGeometry(),
      splitX: this.compare?.active ? this.compare.fraction * this.el.canvas.width : -1,
      maskView: this.local?.maskViewIndex() ?? -1,
      clipWarn: this.clipWarn,
    };
    this.pipeline?.render(this.viewport, input, this.bypass);
    this.histo?.schedule(input, this.bypass);
    if (this.file && !this.grainTest) {
      this.cb.onPreviewChanged?.(this.file, input.settings, input.grainSeed, this.bypass);
    }
  }

  private requestRender(): void {
    this.installCubeExportButton();
    if (this.frame || !this._active) return;
    this.frame = requestAnimationFrame(() => this.renderNow());
  }

  private toggleBypass(): void {
    this.setBypass(!this.bypass);
    this.requestRender();
  }

  private setBypass(on: boolean): void {
    this.bypass = on;
    this.el.before.setAttribute("aria-pressed", String(on));
    this.el.before.classList.toggle("active", on);
    this.el.before.textContent = on ? t("ed.showingBefore") : t("ed.showBefore");
  }

  private showError(message: string | null): void {
    this.el.error.hidden = message === null;
    this.el.error.textContent = message ?? "";
  }

  private canvasCenter(): { x: number; y: number } {
    return { x: this.el.canvas.width / 2, y: this.el.canvas.height / 2 };
  }

  private devicePoint(ev: MouseEvent): { x: number; y: number } {
    const rect = this.el.canvas.getBoundingClientRect();
    const dpr = this.dpr();
    return { x: (ev.clientX - rect.left) * dpr, y: (ev.clientY - rect.top) * dpr };
  }

  // ---------- Mus ----------

  private setWbPicking(on: boolean): void {
    if (this.wbPicking === on) return;
    if (on && (this.editsLocked || !this.preview || this.grainTest)) return;
    if (on && this.hslPicking) this.setHslPicking(false);
    if (on && this.spotHeal?.active) this.spotHeal.setActive(false);
    this.wbPicking = on;
    this.panel.setWbPickActive(on);
    this.el.canvas.classList.toggle("kr-pipette-cursor", on);
    this.el.canvas.style.cursor = "";
    if (on) {
      if (this.crop.active) this.crop.exit();
      this.cb.onStatus(t("ed.wbPickActive"));
    }
  }

  private setHslPicking(on: boolean): void {
    if (this.hslPicking === on) return;
    if (on && (this.editsLocked || !this.preview || this.grainTest)) return;
    if (on && this.wbPicking) this.setWbPicking(false);
    if (on && this.spotHeal?.active) this.spotHeal.setActive(false);
    this.hslPicking = on;
    this.hslTabs?.setPickActive(on);
    this.el.canvas.classList.toggle("kr-pipette-cursor", on);
    this.el.canvas.style.cursor = "";
    if (on) {
      if (this.crop.active) this.crop.exit();
      this.cb.onStatus(t("hsl.pickActive"));
    }
  }

  private sampleHslAt(ev: PointerEvent): void {
    const lin = this.sampleLinearRgbAt(ev);
    this.setHslPicking(false);
    if (!lin) {
      this.cb.onStatus(t("ed.wbPickBad"), true);
      return;
    }
    const toSrgb = (v: number): number => {
      const c = Math.max(0, Math.min(1, v));
      return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
    };
    const r = Math.round(toSrgb(lin[0]) * 255);
    const g = Math.round(toSrgb(lin[1]) * 255);
    const b = Math.round(toSrgb(lin[2]) * 255);
    const hex = `#${r.toString(16).padStart(2, "0")}${g.toString(16).padStart(2, "0")}${b.toString(16).padStart(2, "0")}`.toUpperCase();
    const rn = r / 255, gn = g / 255, bn = b / 255;
    const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn), d = max - min;
    let hue = 0;
    if (d > 1e-4) {
      if (max === rn) hue = ((gn - bn) / d + (gn < bn ? 6 : 0)) * 60;
      else if (max === gn) hue = ((bn - rn) / d + 2) * 60;
      else hue = ((rn - gn) / d + 4) * 60;
    }
    let colorId: HslColorId = "Red";
    if (hue >= 15 && hue < 45) colorId = "Orange";
    else if (hue >= 45 && hue < 75) colorId = "Yellow";
    else if (hue >= 75 && hue < 155) colorId = "Green";
    else if (hue >= 155 && hue < 205) colorId = "Aqua";
    else if (hue >= 205 && hue < 255) colorId = "Blue";
    else if (hue >= 255 && hue < 295) colorId = "Purple";
    else if (hue >= 295 && hue < 345) colorId = "Magenta";
    this.hslTabs?.selectColor(colorId);
    void navigator.clipboard?.writeText(hex).catch(() => {});
    this.cb.onStatus(t("hsl.pickResult", { color: t(`hsl.color.${colorId}`), hex, r, g, b }));
  }

  private applyAutoTone(): void {
    if (this.editsLocked || !this.preview) return;
    const res = computeAutoTone(this.preview);
    if (!res) {
      this.cb.onStatus("Kunne ikke beregne auto-justering for dette bildet.", true);
      return;
    }
    this.hoverSettings = null;
    this.settings.exposure = res.exposure;
    this.settings.whites = res.whites;
    this.settings.blacks = res.blacks;
    this.commit(true);
    const fmtEv = `${res.exposure >= 0 ? "+" : "−"}${Math.abs(res.exposure).toFixed(2).replace(".", ",")} EV`;
    this.cb.onStatus(`Auto: Eksponering ${fmtEv}, Hvit ${res.whites}, Svart ${res.blacks} (Ctrl+Z angrer)`);
  }

  private async applyLensProfileById(lensId: string): Promise<void> {
    if (this.editsLocked || !this.file) return;
    let focalMm: number | null = null;
    let apertureF: number | null = null;
    try {
      const meta = await api.getPhotoInfo(this.file.id);
      focalMm = parseFocalMm(meta.focalLength);
      apertureF = parseApertureF(meta.aperture);
    } catch {
      // Optional EXIF focal length / aperture
    }
    try {
      const m = await lensfunMatchLens(lensId, focalMm, apertureF);
      if (!m) return;
      this.hoverSettings = null;
      this.settings.lensProfile = {
        id: m.id,
        focalMm: m.focalMm,
        a: m.a,
        b: m.b,
        c: m.c,
        tcaVr: m.tcaVr,
        tcaBr: m.tcaBr,
        tcaVb: m.tcaVb,
        tcaBb: m.tcaBb,
        vigK1: m.vigK1,
        vigK2: m.vigK2,
        vigK3: m.vigK3,
      };
      this.settings.lensAutoCrop = 1;
      this.commit(true);
      this.cb.onStatus(`Lensfun: ${m.id} (${Math.round(m.focalMm)}mm)`);
    } catch (err) {
      this.cb.onStatus(String(err), true);
    }
  }

  private async applyAutoLens(): Promise<void> {
    if (this.editsLocked || !this.file) return;
    let lensName = "";
    let focalLength: string | null = null;
    let aperture: string | null = null;
    try {
      const meta = await api.getPhotoInfo(this.file.id);
      lensName = meta.lens ?? "";
      focalLength = meta.focalLength;
      aperture = meta.aperture;
    } catch {
      // Fall back to balanced default suggestion if metadata isn't available.
    }
    const focalMm = parseFocalMm(focalLength);
    const apertureF = parseApertureF(aperture);
    if (lensName) {
      try {
        const m = await lensfunMatchLens(lensName, focalMm, apertureF);
        if (m) {
          this.hoverSettings = null;
          this.settings.lensProfile = {
            id: m.id,
            focalMm: m.focalMm,
            a: m.a,
            b: m.b,
            c: m.c,
            tcaVr: m.tcaVr,
            tcaBr: m.tcaBr,
            tcaVb: m.tcaVb,
            tcaBb: m.tcaBb,
            vigK1: m.vigK1,
            vigK2: m.vigK2,
            vigK3: m.vigK3,
          };
          this.settings.lensAutoCrop = 1;
          this.commit(true);
          this.cb.onStatus(`Lensfun: ${m.id} (${Math.round(m.focalMm)}mm, ${m.source})`);
          return;
        }
      } catch {
        // Fall through to heuristic suggestion
      }
    }
    const res = suggestLensFromExif({ focalLength, aperture });
    this.hoverSettings = null;
    this.settings.lensProfile = null;
    this.settings.lensDistortion = res.lensDistortion;
    this.settings.lensVignette = res.lensVignette;
    this.settings.lensVignetteMid = res.lensVignetteMid;
    this.settings.lensCA = res.lensCA;
    this.settings.lensDefringe = res.lensDefringe;
    this.settings.lensAutoCrop = res.lensAutoCrop;
    this.commit(true);
    const info = [res.focalMm ? `${Math.round(res.focalMm)}mm` : "", res.apertureF ? `f/${res.apertureF}` : ""].filter(Boolean).join(" ");
    this.cb.onStatus(`${t("panel.lens.auto")}${info ? ` (${info})` : ""}: fortegning ${res.lensDistortion}, vignett ${res.lensVignette}, CA ${res.lensCA}`);
  }

  private async applyAutoNoise(): Promise<void> {
    if (this.editsLocked || !this.file) return;
    let isoRaw: string | null = null;
    const cameraRaw: string | null = this.file.camera ?? null;
    try {
      const meta = await api.getPhotoInfo(this.file.id);
      isoRaw = meta.iso;
    } catch {
      // Fall back gracefully when EXIF isn't available.
    }
    const res = suggestNoiseFromCameraAndIso(cameraRaw, isoRaw);
    this.hoverSettings = null;
    this.settings.noiseLuma = res.noiseLuma;
    this.settings.noiseColor = res.noiseColor;
    this.settings.noiseDetail = res.noiseDetail;
    this.commit(true);
    const label = [res.profileLabel, res.iso ? `ISO ${res.iso}` : ""].filter(Boolean).join(" · ");
    this.cb.onStatus(`${t("panel.noise.auto")} (${label}): lys ${res.noiseLuma}, farge ${res.noiseColor}, detalj ${res.noiseDetail}`);
  }

  private sampleLinearRgbAt(ev: PointerEvent): [number, number, number] | null {
    const img = this.preview;
    if (!img || !this.viewport.hasImage) return null;
    const rect = this.el.canvas.getBoundingClientRect();
    const dpr = this.dpr();
    const cx = (ev.clientX - rect.left) * dpr;
    const cy = (ev.clientY - rect.top) * dpr;
    const g = this.currentGeometry();
    if (!g) return null;
    const vx = (cx - this.viewport.offsetX) / this.viewport.scale;
    const vy = (cy - this.viewport.offsetY) / this.viewport.scale;
    // Exact affine mapping from viewport output pixel -> source preview pixel.
    const m = g.m;
    const px = Math.round(m[0] * vx + m[1] * vy + m[2]);
    const py = Math.round(m[3] * vx + m[4] * vy + m[5]);
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) return null;
    let sr = 0, sg = 0, sb = 0, count = 0;
    for (let dy = -2; dy <= 2; dy++) {
      const y = py + dy;
      if (y < 0 || y >= img.height) continue;
      for (let dx = -2; dx <= 2; dx++) {
        const x = px + dx;
        if (x < 0 || x >= img.width) continue;
        const i = (y * img.width + x) * 4;
        const r = decodeF16(img.data[i]!), gr = decodeF16(img.data[i + 1]!), b = decodeF16(img.data[i + 2]!);
        if (Number.isFinite(r) && Number.isFinite(gr) && Number.isFinite(b) && r > 1e-4 && gr > 1e-4 && b > 1e-4) {
          sr += r; sg += gr; sb += b; count++;
        }
      }
    }
    if (!count) return null;
    return [sr / count, sg / count, sb / count];
  }

  private sampleWbAt(ev: PointerEvent): void {
    const rgb = this.sampleLinearRgbAt(ev);
    this.setWbPicking(false);
    if (!rgb) {
      this.cb.onStatus(t("ed.wbPickBad"), true);
      return;
    }
    const [mr, mg, mb] = rgb;
    // Exact inverse of whiteBalanceGains (TEMP_EV = 0.6, TINT_EV = 0.4).
    const tempEv = 0.5 * Math.log2(mb / mr);
    const tintEv = Math.log2(mg / Math.sqrt(mr * mb));
    const clamp100 = (n: number) => Math.max(-100, Math.min(100, Math.round(n)));
    this.hoverSettings = null;
    this.settings.temperature = clamp100((tempEv / 0.6) * 100);
    this.settings.tint = clamp100((tintEv / 0.4) * 100);
    this.commit(true);
    this.cb.onStatus(`Hvitbalanse satt: Temp ${this.settings.temperature}, Tint ${this.settings.tint}`);
  }

  private onPointerDown(ev: PointerEvent): void {
    if (ev.button !== 0 || !this.viewport.hasImage) return;
    if (this.spotHeal?.active) {
      ev.preventDefault();
      ev.stopPropagation();
      this.spotHeal.pointerDown(ev);
      return;
    }
    if (this.wbPicking) {
      ev.preventDefault();
      ev.stopPropagation();
      this.sampleWbAt(ev);
      return;
    }
    if (this.hslPicking) {
      ev.preventDefault();
      ev.stopPropagation();
      this.sampleHslAt(ev);
      return;
    }
    this.el.canvas.setPointerCapture(ev.pointerId);
    this.drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, moved: false };
  }

  private onPointerMove(ev: PointerEvent): void {
    if (this.spotHeal?.pointerMove(ev)) return;
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    const dx = ev.clientX - d.x;
    const dy = ev.clientY - d.y;
    if (!d.moved && Math.hypot(dx, dy) < 4) return;
    d.moved = true;
    d.x = ev.clientX;
    d.y = ev.clientY;
    if (!this.viewport.canPan) return;
    this.el.canvas.classList.add("panning");
    const dpr = this.dpr();
    this.viewport.panBy(dx * dpr, dy * dpr);
    this.afterViewChange();
  }

  private onPointerUp(ev: PointerEvent): void {
    if (this.spotHeal?.pointerUp(ev)) return;
    const d = this.drag;
    if (!d || d.id !== ev.pointerId) return;
    if (!d.moved) {
      const p = this.devicePoint(ev);
      this.viewport.toggleFit(p.x, p.y);
      this.afterViewChange();
    }
    this.endDrag();
  }

  private endDrag(): void {
    if (this.drag && this.el.canvas.hasPointerCapture(this.drag.id)) {
      this.el.canvas.releasePointerCapture(this.drag.id);
    }
    this.drag = null;
    this.el.canvas.classList.remove("panning");
  }

  private onWheel(ev: WheelEvent): void {
    if (!this.viewport.hasImage) return;
    ev.preventDefault();
    const perUnit = ev.deltaMode === 1 ? 0.05 : ev.deltaMode === 2 ? 0.5 : 0.0015;
    const delta = Math.max(-200, Math.min(200, ev.deltaY)); // temmer «turbo»-hjul
    const factor = Math.exp(-delta * perUnit);
    const p = this.devicePoint(ev);
    this.viewport.zoomTo(this.viewport.scale * factor, p.x, p.y);
    this.afterViewChange();
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

