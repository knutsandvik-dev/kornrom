import { installLutAdmin, readHiddenLuts } from "./lutAdmin";
import { getLocale, t, type Locale } from "../i18n";
import { lensfunSearchLenses, type LensfunListItem } from "../api";
import { FilmLooksPanel } from "./filmLooksPanel";
import type { PassStages } from "../gl/pass";
import type { PreviewImage } from "./previewData";
// Høyre panel i redigeringsvisningen: presets, glidere, kurvevisning og LUT-velger.
import type { Preset } from "../presets/store";
import { applyWorkflowLayout, devGroupIdFor, DEV_GROUP_TO_WORKFLOW, type DevGroupId, type WorkflowGroupId, type WorkflowLayoutHandle } from "./workflowLayout";
import { openShortcutHelp } from "../ui/shortcutHelp";
import { LeftLibrary } from "./leftLibrary";
import { isIdentityCurve, sampleCurve, type CurvePoint } from "./curve";
import type { LutInfo } from "./lut";
import {
  DEFAULT_SETTINGS,
  SLIDER_GROUPS,
  clampSetting,
  lookMatches,
  type DevelopSettings,
  type NumericKey,
  type SliderDef,
} from "./settings";

export interface PanelHandlers {
  onChange(key: NumericKey, value: number): void;
  onReset(): void;
  onCurveReset(): void;
  onCurvePreset?(curve: CurvePoint[]): void;
  onSplitPreset?(shadowHue: number, shadowSat: number, highlightHue: number, highlightSat: number): void;
  onLutSelect(id: string): void;
  onLutImport(): void;
  /** UI-12: midlertidig LUT-forhåndsvisning (`null` = avslutt). */
  onLutHover?(id: string | null): void;
  onFilmSelect(id: string): void;
  onFilmHover?(id: string | null): void;
  onPresetApply(preset: Preset): void;
  /** Midlertidig forhåndsvisning ved hover (`null` = avslutt). */
  onPresetHover(preset: Preset | null): void;
  onPresetSave(name: string): Promise<void>;
  onPresetDelete(preset: Preset): void;
  onWbPickToggle?(): void;
  onAutoTone?(): void;
  onAutoLens?(): void;
  onLensProfileSelect?(lensId: string): void;
  onLensProfileClear?(): void;
  onLensPreset?(distortion: number, vignette: number, vignetteMid: number, ca: number, defringe: number): void;
  onAutoNoise?(): void;
  onNoisePreset?(luma: number, color: number, detail: number): void;
}

interface SliderParts {
 def: SliderDef;
 row: HTMLDivElement;
 input: HTMLInputElement;
 output: HTMLOutputElement;
 valueInput: HTMLInputElement;
 resetButton: HTMLButtonElement;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/** UX-06: Tiny locale picker for UI strings that have no i18n key yet (nb / en / se). */
function loc(nb: string, en: string, se: string): string {
  const l = getLocale();
  return l === "en" ? en : l === "se" ? se : nb;
}

/** UX-06: Decimal separator for the active UI locale (`en` → ".", `nb`/`se` → ","). */
export function decimalSeparator(locale: Locale = getLocale()): "." | "," {
  return locale === "en" ? "." : ",";
}

/** UX-06: Formats a slider value for the typed numeric field (`1.25` in en, `1,25` in nb/se). */
export function formatDecimalForLocale(value: number, locale: Locale = getLocale()): string {
  const s = String(value);
  return decimalSeparator(locale) === "." ? s : s.replace(".", ",");
}

/**
 * UX-06: Parses typed numeric input in any locale. Accepts both "." and "," as decimal separator,
 * Unicode minus (−) and surrounding / thin / no-break spaces. Returns `NaN` for empty or invalid input.
 */
export function parseLocaleDecimal(text: string): number {
  const cleaned = text
    .trim()
    .replace(/[\s\u00a0\u202f]/g, "")
    .replace(/\u2212/g, "-")
    .replace(",", ".");
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(cleaned)) return Number.NaN;
  return Number(cleaned);
}

export class DevelopPanel {
  private readonly sliders = new Map<NumericKey, SliderParts>();
  private readonly saveState: HTMLSpanElement;
  private readonly presetList: HTMLDivElement;
  private readonly presetForm: HTMLFormElement;
  private readonly presetName: HTMLInputElement;
  private readonly presetSaveButton: HTMLButtonElement;
  private readonly wbPickButton: HTMLButtonElement;
  private readonly autoToneButton: HTMLButtonElement;
  private readonly lensProfileEl: HTMLSpanElement = document.createElement("span");
  private readonly lensProfileClearBtn: HTMLButtonElement = button("×", "kr17-reset");
  private readonly lutSelect: HTMLSelectElement;
  private readonly filmSelect: HTMLSelectElement;
  private readonly filmLooks: FilmLooksPanel;
  private readonly lutImport: HTMLButtonElement;
  private readonly curvePath: SVGPolylineElement;
  private readonly curveInfo: HTMLSpanElement;
  private readonly curveReset: HTMLButtonElement;
  private readonly controls: (HTMLButtonElement | HTMLSelectElement | HTMLInputElement)[] = [];
  private presets: Preset[] = [];
  private luts: LutInfo[] = [];
  /** UI-12: søk, favoritter og LUT-liste i venstre panel. */
  private readonly lib = new LeftLibrary({
    onLutSelect: (id) => this.h.onLutSelect(id),
    onLutHover: (id) => this.h.onLutHover?.(id),
  });
  private current: DevelopSettings = { ...DEFAULT_SETTINGS };
  /** Trinn 17: her monteres den redigerbare kurven. */
  readonly curveHost: HTMLDivElement = document.createElement("div");
  curveSync: ((curve: CurvePoint[]) => void) | null = null;
  curveEnable: ((on: boolean) => void) | null = null;
  /** Plass for beskjæringskontrollene (fylles av CropTool). */
  readonly cropSlot: HTMLDivElement = document.createElement("div");
  /** Trinn 18: faneknapper for HSL-gliderne. */
  readonly hslSlot: HTMLDivElement = document.createElement("div");
  /** Trinn 19: lokale justeringer. */
  readonly localSlot: HTMLDivElement = document.createElement("div");
  /** UX-12: Enkel/Avansert-bryteren med «Avansert · N»-merke for skjulte redigeringer. */
  private workflow: WorkflowLayoutHandle | null = null;

  constructor(
    container: HTMLElement,
    private readonly h: PanelHandlers,
  ) {
    const frag = document.createDocumentFragment();

    // ---------- Presets ----------
    const presetSection = section(t("dev.group.presets"), "presets");
    this.presetList = document.createElement("div");
    this.presetList.className = "preset-list";
    this.presetList.setAttribute("role", "list");
    this.presetList.addEventListener("mouseleave", () => this.h.onPresetHover(null));

    this.presetSaveButton = button(loc("Lagre som preset…", "Save as preset…", "Vurke ovdaheivehussan…"), "small");
    this.presetName = document.createElement("input");
    this.presetName.type = "text";
    this.presetName.maxLength = 60;
    this.presetName.placeholder = t("panel.presetPlaceholder");
    this.presetName.setAttribute("aria-label", t("panel.presetPlaceholder"));
    const ok = button(t("action.save"), "small");
    ok.type = "submit";
    const cancel = button(t("action.cancel"), "small");
    this.presetForm = document.createElement("form");
    this.presetForm.className = "preset-form";
    this.presetForm.hidden = true;
    this.presetForm.append(this.presetName, ok, cancel);

    this.presetSaveButton.addEventListener("click", () => {
      this.presetForm.hidden = false;
      this.presetSaveButton.hidden = true;
      this.presetName.value = "";
      this.presetName.focus();
    });
    const closeForm = (): void => {
      this.presetForm.hidden = true;
      this.presetSaveButton.hidden = false;
    };
    cancel.addEventListener("click", closeForm);
    this.presetName.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape") {
        ev.stopPropagation(); // ikke lukk redigeringsvisningen
        closeForm();
      }
    });
    this.presetForm.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const name = this.presetName.value.trim();
      if (!name) return;
      ok.disabled = true;
      this.h
        .onPresetSave(name)
        .then(closeForm)
        .catch(() => this.presetName.focus())
        .finally(() => (ok.disabled = false));
    });
    presetSection.append(this.presetList, this.presetSaveButton, this.presetForm);
    frag.append(presetSection);

    // ---------- Kurve og LUT (spesialkontroller) ----------
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 100 100");
    svg.setAttribute("class", "curve-view");
    svg.setAttribute("aria-hidden", "true");
    const diag = document.createElementNS(SVG_NS, "line");
    diag.setAttribute("x1", "0");
    diag.setAttribute("y1", "100");
    diag.setAttribute("x2", "100");
    diag.setAttribute("y2", "0");
    diag.setAttribute("class", "curve-diag");
    this.curvePath = document.createElementNS(SVG_NS, "polyline");
    this.curvePath.setAttribute("class", "curve-line");
    svg.append(diag, this.curvePath);
    this.curveInfo = document.createElement("span");
    this.curveInfo.className = "muted small-text";
    this.curveReset = button(loc("Nullstill kurve", "Reset curve", "Máhcat gárrá"), "small");
    this.curveReset.addEventListener("click", () => this.h.onCurveReset());

    this.filmSelect = document.createElement("select");
    this.filmSelect.setAttribute("aria-label", t("dev.group.film"));
    for (const [id, label] of [["", t("leftLib.none")], ["portra160", "Kodak Portra 160"], ["portra400", "Kodak Portra 400"], ["portra800", "Kodak Portra 800"], ["gold200", "Kodak Gold 200"], ["ektar100", "Kodak Ektar 100"], ["kodachrome64", "Kodak Kodachrome 64"], ["pro400h", "Fujifilm Pro 400H"], ["velvia100", "Fujifilm Velvia 100"], ["provia100f", "Fujifilm Provia 100F"]]) this.filmSelect.append(option(id, label));
    this.filmSelect.addEventListener("change", () => this.h.onFilmSelect(this.filmSelect.value));
    this.filmLooks = new FilmLooksPanel({
      onFilmSelect: (id) => this.h.onFilmSelect(id),
      onFilmHover: (id) => this.h.onFilmHover?.(id),
      onPresetApply: (p) => this.h.onPresetApply(p),
      onPresetHover: (p) => this.h.onPresetHover(p),
      onLutClear: () => this.h.onLutSelect(""),
      onStrengthChange: (key, value) => {
        const parts = this.sliders.get(key);
        if (parts) this.show(parts, value);
        this.h.onChange(key, value);
      },
    });
    this.lutSelect = document.createElement("select");
    this.lutSelect.id = "lut-select";
    this.lutSelect.setAttribute("aria-label", t("dev.group.lut"));
    this.lutSelect.addEventListener("change", () => this.h.onLutSelect(this.lutSelect.value));
    this.lutImport = button(t("panel.lutImport"), "small");
    this.lutImport.addEventListener("click", () => this.h.onLutImport());


    this.wbPickButton = button(t("panel.wbPick"), "small kr-wb-pick-btn");
    this.wbPickButton.setAttribute("aria-pressed", "false");
    this.wbPickButton.title = t("panel.wbPickTip");
    this.wbPickButton.addEventListener("click", () => this.h.onWbPickToggle?.());

    this.autoToneButton = button(t("panel.autoTone"), "small kr-wb-pick-btn");
    this.autoToneButton.title = t("panel.autoToneTip");
    this.autoToneButton.addEventListener("click", () => this.h.onAutoTone?.());

    for (const group of SLIDER_GROUPS) {
      const devId = devGroupIdFor(group);
      const s = section(group.title, devId);
      if (devId === "wb") {
        const wbChips = document.createElement("div");
        wbChips.className = "kr-quick-chips";
        const presets: Array<[string, number, number]> = [
          [t("panel.wb.asShot"), 0, 0],
          [t("panel.wb.daylight"), 6, 0],
          [t("panel.wb.cloudy"), 18, 2],
          [t("panel.wb.shade"), 32, 4],
          [t("panel.wb.tungsten"), -38, 2],
          [t("panel.wb.fluorescent"), -12, 22],
        ];
        for (const [label, temp, tint] of presets) {
          const b = button(label, "kr-quick-chip");
          b.addEventListener("click", () => {
            this.h.onChange("temperature", temp);
            this.h.onChange("tint", tint);
            const tParts = this.sliders.get("temperature");
            if (tParts) this.show(tParts, temp);
            const tiParts = this.sliders.get("tint");
            if (tiParts) this.show(tiParts, tint);
          });
          wbChips.append(b);
          this.controls.push(b);
        }
        s.append(this.wbPickButton, wbChips);
      } else if (devId === "tone") {
        s.append(this.autoToneButton);
      } else if (devId === "lens") {
        const lfRow = document.createElement("div");
        lfRow.className = "kr-quick-chips";
        const autoLensBtn = button(t("panel.lens.auto"), "small kr-wb-pick-btn");
        autoLensBtn.title = t("panel.lens.autoTip");
        autoLensBtn.addEventListener("click", () => this.h.onAutoLens?.());
        const pickLensBtn = button(t("panel.lens.pick"), "small");
        pickLensBtn.addEventListener("click", () => this.openLensPicker());
        this.controls.push(autoLensBtn, pickLensBtn);
        lfRow.append(autoLensBtn, pickLensBtn);

        const activeRow = document.createElement("div");
        activeRow.style.cssText = "display:flex;align-items:center;gap:6px;font-size:11px;color:var(--muted);";
        this.lensProfileEl.style.cssText = "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;";
        this.lensProfileEl.textContent = t("panel.lens.none");
        this.lensProfileClearBtn.title = t("panel.lens.clear");
        this.lensProfileClearBtn.hidden = true;
        this.lensProfileClearBtn.addEventListener("click", () => this.h.onLensProfileClear?.());
        activeRow.append(this.lensProfileEl, this.lensProfileClearBtn);

        const lensChips = document.createElement("div");
        lensChips.className = "kr-quick-chips";
        const presets: Array<[string, number, number, number, number, number]> = [
          ["24mm", 16, 32, 48, 14, 12],
          ["35mm", 8, 22, 50, 10, 8],
          ["50mm", 2, 16, 52, 6, 5],
          ["85mm", -4, 14, 55, 8, 10],
          [t("panel.lens.reset"), 0, 0, 50, 0, 0],
        ];
        for (const [label, d, v, mid, ca, df] of presets) {
          const b = button(label, "kr-quick-chip");
          b.addEventListener("click", () => this.h.onLensPreset?.(d, v, mid, ca, df));
          lensChips.append(b);
          this.controls.push(b);
        }
        s.append(lfRow, activeRow, lensChips);
      } else if (devId === "detail") {
        const autoNoiseBtn = button(t("panel.noise.auto"), "small kr-wb-pick-btn");
        autoNoiseBtn.title = t("panel.noise.autoTip");
        autoNoiseBtn.addEventListener("click", () => this.h.onAutoNoise?.());
        this.controls.push(autoNoiseBtn);
        const noiseChips = document.createElement("div");
        noiseChips.className = "kr-quick-chips";
        const presets: Array<[string, number, number, number]> = [
          [t("panel.noise.low"), 12, 22, 60],
          [t("panel.noise.mid"), 28, 42, 54],
          [t("panel.noise.high"), 52, 66, 46],
          [t("panel.noise.reset"), 0, 0, 50],
        ];
        for (const [label, l, c, det] of presets) {
          const b = button(label, "kr-quick-chip");
          b.addEventListener("click", () => this.h.onNoisePreset?.(l, c, det));
          noiseChips.append(b);
          this.controls.push(b);
        }
        s.append(autoNoiseBtn, noiseChips);
      }
      if (group.extra === "curve") {
        const row = document.createElement("div");
        row.className = "curve-row";
        const side = document.createElement("div");
        side.className = "curve-side";
        side.append(this.curveInfo, this.curveReset);
        this.curveHost.append(svg);
        row.append(this.curveHost, side);
        const chips = document.createElement("div");
        chips.className = "kr-quick-chips";
        const presets: Array<[string, CurvePoint[]]> = [
          [t("panel.curve.linear"), [[0, 0], [1, 1]]],
          [t("panel.curve.softS"), [[0, 0], [0.25, 0.22], [0.5, 0.5], [0.75, 0.78], [1, 1]]],
          [t("panel.curve.contrastS"), [[0, 0], [0.22, 0.16], [0.5, 0.5], [0.78, 0.84], [1, 1]]],
          [t("panel.curve.matte"), [[0, 0.06], [0.25, 0.24], [0.75, 0.76], [1, 0.95]]],
        ];
        for (const [label, pts] of presets) {
          const b = button(label, "kr-quick-chip");
          b.addEventListener("click", () => this.h.onCurvePreset?.(pts.map((p) => [p[0], p[1]])));
          chips.append(b);
          this.controls.push(b);
        }
        s.append(row, chips);
      } else if (devId === "split") {
        const chips = document.createElement("div");
        chips.className = "kr-quick-chips";
        const presets: Array<[string, string, number, number, number, number]> = [
          [t("panel.split.off"), t("panel.split.offTip"), 220, 0, 45, 0],
          [t("panel.split.cine"), t("panel.split.cineTip"), 205, 28, 38, 26],
          [t("panel.split.warm"), t("panel.split.warmTip"), 30, 14, 48, 22],
          [t("panel.split.cool"), t("panel.split.coolTip"), 222, 26, 200, 14],
          [t("panel.split.sepia"), t("panel.split.sepiaTip"), 36, 30, 42, 16],
        ];
        for (const [label, tip, sh, ss, hh, hs] of presets) {
          const b = button(label, "kr-quick-chip");
          b.title = tip;
          b.addEventListener("click", () => this.h.onSplitPreset?.(sh, ss, hh, hs));
          chips.append(b);
          this.controls.push(b);
        }
        s.append(chips);
      } else if (group.extra === "film") {
        this.filmSelect.hidden = true;
        s.append(this.filmLooks.root, this.filmSelect);
      } else if (group.extra === "lut") {
        const row = document.createElement("div");
        row.className = "lut-row";
        row.append(this.lutSelect, this.lutImport);
      installLutAdmin(this.lutSelect, this.lutImport, () => this.renderLuts());
        s.append(row);
      } else if (group.extra === "crop") {
        s.append(this.cropSlot);
      } else if (group.extra === "hsl") {
        s.append(this.hslSlot);
      } else if (group.extra === "local") {
        s.append(this.localSlot);
      }
      for (const def of group.sliders) {
        if (def.key === "rawHighlight" || def.key === "rawWhiteBalance") {
          s.append(this.createRawSelect(def));
        } else {
          const row = this.createSlider(def);
          if (def.key === "filmStrength") row.hidden = true;
          s.append(row);
        }
      }
      frag.append(s);
    }

    // ---------- Handlinger ----------
    const actions = document.createElement("div");
    actions.className = "develop-actions";
    const reset = button(t("panel.resetAll"), "small");
    reset.addEventListener("click", () => this.h.onReset());
    this.saveState = document.createElement("span");
    this.saveState.className = "save-state";
    this.saveState.setAttribute("aria-live", "polite");
    actions.append(reset, this.saveState);

    const helpBtn = button(t("panel.shortcuts"), "small kr-shortcut-btn");
    helpBtn.title = t("panel.shortcutsTip");
    helpBtn.addEventListener("click", () => openShortcutHelp());

    frag.append(actions, helpBtn);
    container.replaceChildren(frag);
    this.workflow = applyWorkflowLayout(container);
    this.controls.push(this.presetSaveButton, this.wbPickButton, this.autoToneButton, this.filmSelect, this.lutSelect, this.lutImport, this.curveReset, reset);
    this.renderLuts();
  }

  private readonly rawSelects = new Map<NumericKey, HTMLSelectElement>();

  private createRawSelect(def: SliderDef): HTMLElement {
    const row = document.createElement("div");
    row.className = "kr-raw-select-row";
    const id = `dev-${def.key}`;
    const label = document.createElement("label");
    label.htmlFor = id;
    const select = document.createElement("select");
    select.id = id;
    if (def.key === "rawHighlight") {
      label.textContent = t("panel.rawHighlight");
      for (const [val, text] of [
        ["0", t("common.off")],
        ["1", loc("Bland", "Blend", "Seaguhit")],
        ["3", loc("Rekonstruer", "Reconstruct", "Ráhkat ođđasit")],
      ]) {
        select.append(option(val, text));
      }
    } else {
      label.textContent = t("panel.rawWb");
      for (const [val, text] of [
        ["0", loc("Som kamera", "As shot", "Kámera mielde")],
        ["1", t("main.wb.auto")],
      ]) {
        select.append(option(val, text));
      }
    }
    select.addEventListener("change", () => {
      this.h.onChange(def.key, clampSetting(def.key, Number(select.value)));
    });
    this.rawSelects.set(def.key, select);
    this.controls.push(select);
    row.append(label, select);
    return row;
  }

  // ---------- Offentlig API ----------

  setValues(settings: DevelopSettings): void {
    this.current = settings;
    this.syncHiddenEdits(settings);
    this.filmSelect.value = settings.filmStock;
    this.filmLooks.sync(settings, this.sourceIsRaw);
    for (const [key, parts] of this.sliders) this.show(parts, settings[key]);
    for (const [key, sel] of this.rawSelects) {
      const val = key === "rawHighlight" && settings[key] === 2 ? 1 : settings[key];
      sel.value = String(val);
    }
    this.renderCurve(settings);
    this.curveSync?.(settings.curve);
    this.renderLuts();
    this.markActivePreset();
    if (settings.lensProfile) {
      this.lensProfileEl.textContent = `${settings.lensProfile.id} · ${Math.round(settings.lensProfile.focalMm)}mm`;
      this.lensProfileEl.title = settings.lensProfile.id;
      this.lensProfileEl.style.color = "var(--accent-text, #f0d7ae)";
      this.lensProfileClearBtn.hidden = false;
    } else {
      this.lensProfileEl.textContent = t("panel.lens.none");
      this.lensProfileEl.title = "";
      this.lensProfileEl.style.color = "var(--muted)";
      this.lensProfileClearBtn.hidden = true;
    }
  }

  private openLensPicker(): void {
    const dlg = document.createElement("dialog");
    dlg.className = "kr-setup-dlg";
    dlg.setAttribute("aria-label", t("panel.lens.pick"));
    const head = document.createElement("div");
    head.className = "kr-setup-head";
    const h2 = document.createElement("h2");
    h2.textContent = t("settings.lensfun.label");
    const closeB = button(t("help.close"), "small");
    closeB.addEventListener("click", () => dlg.close());
    head.append(h2, closeB);
    const body = document.createElement("div");
    body.className = "kr-setup-body";
    const search = document.createElement("input");
    search.type = "search";
    search.placeholder = t("panel.lens.searchPh");
    search.style.cssText = "width:100%;box-sizing:border-box;padding:7px 10px;";
    const list = document.createElement("div");
    list.className = "kr-setup-roots";
    list.style.cssText = "max-height:320px;overflow-y:auto;";
    const renderItems = (items: LensfunListItem[]): void => {
      list.replaceChildren(
        ...items.map((item) => {
          const row = document.createElement("button");
          row.type = "button";
          row.className = "small";
          row.style.cssText = "justify-content:space-between;text-align:left;width:100%;";
          const tags = [
            item.hasDistortion ? "D" : "",
            item.hasTca ? "CA" : "",
            item.hasVignetting ? "V" : "",
          ].filter(Boolean).join("·");
          row.textContent = tags ? `${item.id}  [${tags}]` : item.id;
          row.addEventListener("click", () => {
            this.h.onLensProfileSelect?.(item.id);
            dlg.close();
          });
          return row;
        }),
      );
    };
    const load = (q: string): void => {
      void lensfunSearchLenses(q).then(renderItems).catch(() => {});
    };
    search.addEventListener("input", () => load(search.value));
    dlg.addEventListener("click", (ev) => { if (ev.target === dlg) dlg.close(); });
    dlg.addEventListener("close", () => dlg.remove(), { once: true });
    body.append(search, list);
    dlg.append(head, body);
    document.body.append(dlg);
    dlg.showModal();
    load("");
    search.focus();
  }

  private sourceIsRaw = false;

  /**
   * UX-12: Oppdaterer «Avansert · N» på Enkel/Avansert-bryteren når skjulte grupper (Detalj/støy,
   * Objektiv, RAW, lokale masker/flekkfjerning) har redigeringer. Returnerer antallet som vises.
   */
  syncHiddenEdits(settings: DevelopSettings): number {
    return this.workflow?.syncHiddenEdits(settings) ?? 0;
  }

  /** Switches active category tab inside the right Develop inspector. */
  selectTab(tab: WorkflowGroupId): void {
    this.workflow?.selectTab?.(tab);
  }

  setPreview(preview: PreviewImage | null, stages: PassStages): void {
    this.sourceIsRaw = Boolean(preview?.sourceIsRaw);
    this.filmLooks.setPreview(preview, stages);
    this.filmLooks.sync(this.current, this.sourceIsRaw);
  }

  setPresets(presets: Preset[]): void {
    this.presets = presets;
    this.filmLooks.setPresets(presets);
    const frag = document.createDocumentFragment();
    for (const p of presets) {
      const item = document.createElement("div");
      item.className = "preset-item";
      item.setAttribute("role", "listitem");
      item.dataset.id = p.id;

      const apply = button(p.name, "preset-apply");
      apply.title = p.description || p.name;
      apply.addEventListener("click", () => this.h.onPresetApply(p));
      apply.addEventListener("mouseenter", () => this.h.onPresetHover(p));
      apply.addEventListener("focus", () => this.h.onPresetHover(p));
      apply.addEventListener("blur", () => this.h.onPresetHover(null));
      item.append(apply);

      if (!p.builtin) {
        const del = button("×", "preset-delete");
        del.title = t("panel.deletePreset", { name: p.name });
        del.setAttribute("aria-label", t("panel.deletePreset", { name: p.name }));
        del.addEventListener("click", () => this.h.onPresetDelete(p));
        item.append(del);
      }
      frag.append(item);
    }
    this.presetList.replaceChildren(frag);
    this.lib.decoratePresets(this.presetList);
    this.markActivePreset();
  }

  /** UI-11/12: flytter presets og LUT-er til venstre panel (søk, favoritter, sammenleggbart). */
  mountLibraryParts(host: HTMLElement): void {
    this.lib.mount(host, this.presetList.parentElement, this.lutSelect.parentElement);
    this.renderLuts();
  }

  setLuts(luts: LutInfo[]): void {
    this.luts = luts;
    this.renderLuts();
  }

  /** Viser lagringsstatus ved siden av «Tilbakestill alt». */
  setSaveState(text: string, isError = false): void {
    this.saveState.textContent = text;
    this.saveState.classList.toggle("error", isError);
  }

  setWbPickActive(active: boolean): void {
    this.wbPickButton.setAttribute("aria-pressed", String(active));
    this.wbPickButton.textContent = active ? t("panel.wbPickActive") : t("panel.wbPick");
  }

  /** Slår av kontrollene (f.eks. mens bildet lastes eller hvis redigeringene ikke kunne leses). */
  setEnabled(enabled: boolean): void {
    for (const parts of this.sliders.values()) parts.input.disabled = !enabled;
    this.curveEnable?.(enabled);
    for (const c of this.controls) c.disabled = !enabled;
    this.presetList.classList.toggle("disabled", !enabled);
    for (const b of this.presetList.querySelectorAll("button")) b.disabled = !enabled;
    this.filmLooks.setEnabled(enabled);
    this.lib.setEnabled(enabled);
    if (!enabled) {
      this.presetForm.hidden = true;
      this.presetSaveButton.hidden = false;
    }
  }

  // ---------- Intern visning ----------

  private markActivePreset(): void {
    for (const item of this.presetList.querySelectorAll<HTMLElement>(".preset-item")) {
      const preset = this.presets.find((p) => p.id === item.dataset.id);
      const active = preset !== undefined && lookMatches(this.current, preset.look);
      item.classList.toggle("active", active);
      item.querySelector(".preset-apply")?.setAttribute("aria-current", active ? "true" : "false");
    }
  }

  private renderCurve(settings: DevelopSettings): void {
    const samples = sampleCurve(settings.curve, 65);
    const points = Array.from(samples, (y, i) => `${((i / 64) * 100).toFixed(1)},${(100 - y * 100).toFixed(1)}`);
    this.curvePath.setAttribute("points", points.join(" "));
    const identity = isIdentityCurve(settings.curve);
    this.curveInfo.textContent = identity ? t("panel.curve.infoLinear") : t("panel.curve.infoPreset");
    this.curveReset.hidden = identity;
  }

  private renderLuts(): void {
    const selected = this.current.lut;
    const hidden = readHiddenLuts();
    const visibleLuts = this.luts.filter((l) => l.builtin || l.id === selected || !hidden.has(l.id));
    const opts: HTMLOptionElement[] = [option("", t("leftLib.none"))];
    const builtin = visibleLuts.filter((l) => l.builtin);
    const imported = visibleLuts.filter((l) => !l.builtin);
    const group = (label: string, list: LutInfo[]): HTMLOptGroupElement | null => {
      if (list.length === 0) return null;
      const g = document.createElement("optgroup");
      g.label = label;
      for (const l of list) g.append(option(l.id, l.name));
      return g;
    };
    this.lutSelect.replaceChildren(...opts);
    const b = group(loc("Innebygde", "Built-in", "Sisabidjon"), builtin);
    const i = group(loc("Importerte", "Imported", "Buktojuvvon"), imported);
    if (b) this.lutSelect.append(b);
    if (i) this.lutSelect.append(i);
    if (selected && !visibleLuts.some((l) => l.id === selected)) {
      this.lutSelect.append(option(selected, `${selected} (${t("lut.err.missing")})`));
    }
    this.lutSelect.value = selected;
    const strength = this.sliders.get("lutStrength");
    if (strength) {
      strength.row.classList.toggle("inactive", selected === "");
      const lutGroup = strength.row.closest<HTMLElement>(".develop-group");
      // Når LUT-velgeren er flyttet til venstre panel, skjules styrke-seksjonen helt når ingen LUT er valgt.
      if (lutGroup && !lutGroup.contains(this.lutSelect)) {
        lutGroup.hidden = selected === "";
      }
    }
    this.lib.renderLuts(visibleLuts, selected);
  }

  private createSlider(def: SliderDef): HTMLDivElement {
    const id = `slider-${def.key}`;
    const row = document.createElement("div");
    row.className = "slider-row";

    const label = document.createElement("label");
    label.htmlFor = id;
    label.textContent = def.label;

    const output = document.createElement("output");
    output.htmlFor.add(id);

 const valueInput = document.createElement("input");
 valueInput.type = "text";
 valueInput.className = "kr17-value";
 valueInput.inputMode = "decimal";
 valueInput.autocomplete = "off";
 valueInput.setAttribute("aria-label", t("panel.valueFor", { label: def.label }));
 valueInput.title = t("panel.typeValue", { label: def.label });

 const resetButton = document.createElement("button");
 resetButton.type = "button";
 resetButton.className = "kr17-reset";
 resetButton.textContent = "↺";
 resetButton.title = t("panel.resetSlider", { label: def.label });
 resetButton.setAttribute("aria-label", t("panel.resetSlider", { label: def.label }));

 const input = document.createElement("input");
 input.type = "range";
    input.id = id;
    input.min = String(def.min);
    input.max = String(def.max);
    input.step = String(def.step);
    input.title = t("panel.dblReset");
    if (def.track) {
      input.classList.add("tinted");
      input.style.setProperty("--track", def.track);
    }

 const parts: SliderParts = { def, row, input, output, valueInput, resetButton };
    input.addEventListener("input", () => {
      const value = clampSetting(def.key, Number(input.value));
      this.show(parts, value);
      this.h.onChange(def.key, value);
    });
    const reset = (): void => {
      if (input.disabled) return;
      const value = DEFAULT_SETTINGS[def.key];
      this.show(parts, value);
      this.h.onChange(def.key, value);
    };
 const commitTypedValue = (): void => {
   if (input.disabled) return;
   const parsed = parseLocaleDecimal(valueInput.value);
   if (!Number.isFinite(parsed)) {
     valueInput.value = formatDecimalForLocale(Number(input.value));
     return;
   }
   const value = clampSetting(def.key, parsed);
   this.show(parts, value);
   this.h.onChange(def.key, value);
 };
 valueInput.addEventListener("pointerdown", (ev) => ev.stopPropagation());
 valueInput.addEventListener("focus", () => valueInput.select());
 valueInput.addEventListener("dblclick", (ev) => { ev.stopPropagation(); valueInput.select(); });
 valueInput.addEventListener("change", commitTypedValue);
 valueInput.addEventListener("keydown", (ev) => {
   ev.stopPropagation();
   if (ev.key === "Enter") {
     ev.preventDefault();
     commitTypedValue();
     valueInput.select();
   } else if (ev.key === "Escape") {
     ev.preventDefault();
     valueInput.value = formatDecimalForLocale(Number(input.value));
     valueInput.blur();
   }
 });
 resetButton.addEventListener("click", reset);
 input.addEventListener("dblclick", reset);
 label.addEventListener("dblclick", reset);

 row.append(label, valueInput, resetButton, output, input);
 this.sliders.set(def.key, parts);
 this.controls.push(valueInput, resetButton);
 this.show(parts, DEFAULT_SETTINGS[def.key]);
    return row;
  }

  private show(parts: SliderParts, value: number): void {
 parts.input.value = String(value);
 parts.output.textContent = parts.def.format(value);
 if (document.activeElement !== parts.valueInput) {
   parts.valueInput.value = formatDecimalForLocale(value);
 }
 const changed = value !== DEFAULT_SETTINGS[parts.def.key];
 parts.row.classList.toggle("changed", changed);
 parts.resetButton.hidden = !changed;
 const group = parts.row.closest<HTMLElement>(".develop-group");
 if (group) {
   const groupChanged = Array.from(group.querySelectorAll<HTMLElement>(".slider-row"))
     .some((row) => row.classList.contains("changed"));
   group.classList.toggle("kr17-group-changed", groupChanged);
 }
    // UI2B: fyll sporet fra standardverdien (midten for toveis glidere) til gjeldende verdi.
    {
      const d = parts.def;
      const span = d.max - d.min || 1;
      const pct = (n: number): number => Math.min(100, Math.max(0, ((n - d.min) / span) * 100));
      const a = pct(DEFAULT_SETTINGS[d.key]);
      const b = pct(value);
      parts.input.style.setProperty("--kr-lo", `${Math.min(a, b)}%`);
      parts.input.style.setProperty("--kr-hi", `${Math.max(a, b)}%`);
    }
  }
}

function section(title: string, devId?: DevGroupId): HTMLElement {
  const s = document.createElement("section");
  s.className = "develop-group";
  if (devId && devId !== "other") {
    // UX-03: eksplisitt, språkuavhengig ruting i workflowLayout (ingen oversatt-tittel-regex).
    s.dataset.devGroup = devId;
    s.dataset.wfGroup = DEV_GROUP_TO_WORKFLOW[devId];
  }
  const h3 = document.createElement("h3");
  h3.textContent = title;
  s.append(h3);
  return s;
}

function button(text: string, className: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = className;
  b.textContent = text;
  return b;
}

function option(value: string, text: string): HTMLOptionElement {
  const o = document.createElement("option");
  o.value = value;
  o.textContent = text;
  return o;
}
