// UX-3.1: Samlet Film Looks-panel med ærlig skille mellom spektral filmsimulering
// (M-Film .tab, krever RAW) og stilistiske looks (presets/LUT), live miniatyrkort
// fra gjeldende bilde via én delt offscreen WebGL2-kontekst, og én styrkeglider.
import "./filmLooksPanel.css";
import { t } from "../i18n";
import { loadFilmTable } from "../filmsim/filmTable";
import { Pipeline } from "../gl/pipeline";
import { BUILTIN_LUTS, generateBuiltin, type LutData } from "./lut";
import type { PassStages } from "../gl/pass";
import type { PreviewImage } from "./previewData";
import { geometryFor } from "./geometry";
import { applyLook, cloneDefaults, type DevelopSettings, type NumericKey } from "./settings";
import type { Preset } from "../presets/store";

export interface FilmStockDef {
  id: string;
  label: string;
  short: string;
}

export const FILM_STOCKS: readonly FilmStockDef[] = [
  { id: "portra160", label: "Kodak Portra 160", short: "Portra 160" },
  { id: "portra400", label: "Kodak Portra 400", short: "Portra 400" },
  { id: "portra800", label: "Kodak Portra 800", short: "Portra 800" },
  { id: "gold200", label: "Kodak Gold 200", short: "Gold 200" },
  { id: "ektar100", label: "Kodak Ektar 100", short: "Ektar 100" },
  { id: "kodachrome64", label: "Kodak Kodachrome 64", short: "Kodachrome 64" },
  { id: "pro400h", label: "Fujifilm Pro 400H", short: "Pro 400H" },
  { id: "velvia100", label: "Fujifilm Velvia 100", short: "Velvia 100" },
  { id: "provia100f", label: "Fujifilm Provia 100F", short: "Provia 100F" },
] as const;

export interface FilmLooksHandlers {
  onFilmSelect(id: string): void;
  onFilmHover(id: string | null): void;
  onPresetApply(preset: Preset): void;
  onPresetHover(preset: Preset | null): void;
  onLutClear(): void;
  onStrengthChange(key: "filmStrength" | "lutStrength", value: number): void;
  onChange?(key: NumericKey, value: number): void;
}

const THUMB_LONG = 148;
const builtinLutCache = new Map<string, LutData>();

function getBuiltinLut(id: string): LutData | null {
  if (!id.startsWith("builtin:")) return null;
  const cached = builtinLutCache.get(id);
  if (cached) return cached;
  try {
    const data = generateBuiltin(id, 17);
    builtinLutCache.set(id, data);
    return data;
  } catch {
    return null;
  }
}

/** Rask nedskalering av RGBA16F til liten forhåndsvisning (~148 px lengste side). */
function downscalePreview(src: PreviewImage): PreviewImage {
  const long = Math.max(src.width, src.height);
  if (long <= THUMB_LONG) return src;
  const scale = THUMB_LONG / long;
  const ow = Math.max(1, Math.round(src.width * scale));
  const oh = Math.max(1, Math.round(src.height * scale));
  const out = new Uint16Array(ow * oh * 4);
  for (let y = 0; y < oh; y++) {
    const sy = Math.min(src.height - 1, Math.floor((y + 0.5) * (src.height / oh)));
    const sRow = sy * src.width;
    const dRow = y * ow;
    for (let x = 0; x < ow; x++) {
      const sx = Math.min(src.width - 1, Math.floor((x + 0.5) * (src.width / ow)));
      const si = (sRow + sx) * 4;
      const di = (dRow + x) * 4;
      out[di] = src.data[si]!;
      out[di + 1] = src.data[si + 1]!;
      out[di + 2] = src.data[si + 2]!;
      out[di + 3] = src.data[si + 3]!;
    }
  }
  return { width: ow, height: oh, data: out, sourceIsRaw: src.sourceIsRaw };
}

export class FilmLooksPanel {
  readonly root: HTMLDivElement;
  private readonly strengthWrap: HTMLDivElement;
  private readonly strengthLabel: HTMLLabelElement;
  private readonly strengthOut: HTMLOutputElement;
  private readonly strengthInput: HTMLInputElement;
  private readonly rawNote: HTMLParagraphElement;
  private readonly filmGrid: HTMLDivElement;
  private readonly presetGrid: HTMLDivElement;
  private readonly filterButtons: Array<{ id: string; btn: HTMLButtonElement }> = [];
  private activeCategory = "all";

  private readonly filmCards = new Map<string, { btn: HTMLButtonElement; canvas: HTMLCanvasElement }>();
  private readonly presetCards = new Map<string, { btn: HTMLButtonElement; canvas: HTMLCanvasElement }>();

  private settings: DevelopSettings = cloneDefaults();
  private presets: Preset[] = [];
  private sourceIsRaw = false;
  private enabled = true;
  private preview: PreviewImage | null = null;
  private stages: PassStages | null = null;
  private strengthKey: "filmStrength" | "lutStrength" | null = null;

  private offCanvas: HTMLCanvasElement | null = null;
  private offPipeline: Pipeline | null = null;
  private renderToken = 0;
  private lastKey = "";
  private observer: IntersectionObserver | null = null;
  private dirtyThumbs = false;

  constructor(private readonly h: FilmLooksHandlers) {
    this.root = document.createElement("div");
    this.root.className = "kr-looks";

    // Én samlet styrkeglider for aktiv look
    this.strengthWrap = document.createElement("div");
    this.strengthWrap.className = "kr-looks-strength";
    const head = document.createElement("div");
    head.className = "kr-looks-strength-head";
    this.strengthLabel = document.createElement("label");
    this.strengthLabel.htmlFor = "kr-looks-strength-input";
    this.strengthLabel.textContent = t("looks.strength");
    this.strengthOut = document.createElement("output");
    this.strengthOut.htmlFor.add("kr-looks-strength-input");
    head.append(this.strengthLabel, this.strengthOut);
    this.strengthInput = document.createElement("input");
    this.strengthInput.id = "kr-looks-strength-input";
    this.strengthInput.type = "range";
    this.strengthInput.min = "0";
    this.strengthInput.max = "100";
    this.strengthInput.step = "1";
    this.strengthInput.addEventListener("input", () => {
      if (!this.strengthKey) return;
      const v = Number(this.strengthInput.value);
      this.strengthOut.textContent = `${Math.round(v)} %`;
      this.h.onStrengthChange(this.strengthKey, v);
    });
    this.strengthWrap.append(head, this.strengthInput);

    // Seksjon 1: Spektral filmsimulering (M-Film .tab)
    const filmHead = document.createElement("div");
    filmHead.className = "kr-looks-section-head";
    const filmTitle = document.createElement("span");
    filmTitle.textContent = t("looks.filmSim");
    const filmBadge = document.createElement("span");
    filmBadge.className = "kr-looks-badge";
    filmBadge.textContent = "M-Film .tab";
    filmHead.append(filmTitle, filmBadge);

    this.rawNote = document.createElement("p");
    this.rawNote.className = "kr-looks-note";
    this.rawNote.textContent = t("looks.rawNote");
    this.rawNote.hidden = true;

    this.filmGrid = document.createElement("div");
    this.filmGrid.className = "kr-looks-grid is-strip";
    this.filmGrid.setAttribute("role", "list");
    this.filmGrid.addEventListener("mouseleave", () => this.h.onFilmHover(null));
    // La vertikalt musehjul rulle filmen horisontalt når man peker over stripen.
    this.filmGrid.addEventListener("wheel", (ev) => {
      if (Math.abs(ev.deltaY) > Math.abs(ev.deltaX) && this.filmGrid.scrollWidth > this.filmGrid.clientWidth) {
        ev.preventDefault();
        this.filmGrid.scrollLeft += ev.deltaY;
      }
    }, { passive: false });
    this.buildFilmCards();

    // Seksjon 2: Stilistiske looks (Presets) med kompakte filter-chips og maks høyde
    const presetHead = document.createElement("div");
    presetHead.className = "kr-looks-section-head";
    const presetTitle = document.createElement("span");
    presetTitle.textContent = t("looks.stylistic");
    const presetBadge = document.createElement("span");
    presetBadge.className = "kr-looks-badge subtle";
    presetBadge.textContent = t("looks.presets");
    presetHead.append(presetTitle, presetBadge);

    const filterRow = document.createElement("div");
    filterRow.className = "kr-looks-filters";
    filterRow.setAttribute("role", "group");
    filterRow.setAttribute("aria-label", t("looks.filterAria"));
    for (const [id, label] of [
      ["all", t("looks.filter.all")],
      ["color", t("looks.filter.color")],
      ["cine", t("looks.filter.cine")],
      ["bw", t("looks.filter.bw")],
      ["user", t("looks.filter.user")],
    ] as const) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kr-looks-chip";
      btn.textContent = label;
      btn.setAttribute("aria-pressed", String(id === "all"));
      btn.addEventListener("click", () => {
        this.activeCategory = id;
        for (const f of this.filterButtons) f.btn.setAttribute("aria-pressed", String(f.id === id));
        this.applyPresetFilter();
      });
      this.filterButtons.push({ id, btn });
      filterRow.append(btn);
    }

    this.presetGrid = document.createElement("div");
    this.presetGrid.className = "kr-looks-grid is-capped";
    this.presetGrid.setAttribute("role", "list");
    this.presetGrid.addEventListener("mouseleave", () => this.h.onPresetHover(null));

    this.root.append(this.strengthWrap, filmHead, this.rawNote, this.filmGrid, presetHead, filterRow, this.presetGrid);

    // Rendre live miniatyrkort kun når panelet faktisk er synlig på skjermen.
    if (typeof IntersectionObserver !== "undefined") {
      this.observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting) && this.dirtyThumbs) {
            this.scheduleThumbs();
          }
        },
        { threshold: 0.01 },
      );
      this.observer.observe(this.root);
    }
  }

  private buildFilmCards(): void {
    const entries: Array<{ id: string; label: string; short: string }> = [
      { id: "", label: t("looks.noFilm"), short: t("looks.original") },
      ...FILM_STOCKS,
    ];
    for (const f of entries) {
      const card = this.makeCard(f.short, f.label);
      card.btn.addEventListener("click", () => this.h.onFilmSelect(f.id));
      card.btn.addEventListener("mouseenter", () => {
        if (this.enabled && (this.sourceIsRaw || f.id === "")) this.h.onFilmHover(f.id);
      });
      card.btn.addEventListener("focus", () => {
        if (this.enabled && (this.sourceIsRaw || f.id === "")) this.h.onFilmHover(f.id);
      });
      card.btn.addEventListener("blur", () => this.h.onFilmHover(null));
      this.filmCards.set(f.id, card);
      this.filmGrid.append(card.btn);
    }
  }

  private presetCategory(p: Preset): "color" | "cine" | "bw" | "user" {
    if (!p.builtin) return "user";
    const key = `${p.id} ${p.name}`.toLowerCase();
    if (key.includes("sh-") || key.includes("s/h") || key.includes("noir") || key.includes("tri-x") || key.includes("hp5") || key.includes("ny bølge")) {
      return "bw";
    }
    if (key.includes("cine") || key.includes("kino") || key.includes("70-talls")) {
      return "cine";
    }
    return "color";
  }

  private applyPresetFilter(): void {
    const cat = this.activeCategory;
    for (const p of this.presets) {
      const card = this.presetCards.get(p.id);
      if (!card) continue;
      card.btn.hidden = cat !== "all" && this.presetCategory(p) !== cat;
    }
  }

  private makeCard(title: string, tooltip: string): { btn: HTMLButtonElement; canvas: HTMLCanvasElement } {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "kr-look-card";
    btn.setAttribute("role", "listitem");
    btn.title = tooltip;
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 86;
    const span = document.createElement("span");
    span.className = "kr-look-name";
    span.textContent = title;
    btn.append(canvas, span);
    return { btn, canvas };
  }

  setPresets(presets: Preset[]): void {
    this.presets = presets;
    this.presetCards.clear();
    const frag = document.createDocumentFragment();
    for (const p of presets) {
      const card = this.makeCard(p.name, p.description || p.name);
      card.btn.addEventListener("click", () => this.h.onPresetApply(p));
      card.btn.addEventListener("mouseenter", () => {
        if (this.enabled) this.h.onPresetHover(p);
      });
      card.btn.addEventListener("focus", () => {
        if (this.enabled) this.h.onPresetHover(p);
      });
      card.btn.addEventListener("blur", () => this.h.onPresetHover(null));
      this.presetCards.set(p.id, card);
      frag.append(card.btn);
    }
    this.presetGrid.replaceChildren(frag);
    this.applyPresetFilter();
    this.updateState();
    this.dirtyThumbs = true;
    this.scheduleThumbsIfVisible();
  }

  setPreview(preview: PreviewImage | null, stages: PassStages): void {
    this.stages = stages;
    if (!preview) {
      this.preview = null;
      this.lastKey = "";
      this.renderToken++;
      return;
    }
    const key = `${preview.width}x${preview.height}:${preview.sourceIsRaw ? 1 : 0}:${preview.data[0] ?? 0}:${preview.data[Math.floor(preview.data.length / 2)] ?? 0}`;
    if (key === this.lastKey) return;
    this.lastKey = key;
    this.preview = downscalePreview(preview);
    this.sourceIsRaw = preview.sourceIsRaw;
    this.updateState();
    this.dirtyThumbs = true;
    this.scheduleThumbsIfVisible();
  }

  sync(settings: DevelopSettings, sourceIsRaw: boolean): void {
    this.settings = settings;
    this.sourceIsRaw = sourceIsRaw;
    this.updateState();
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    this.root.classList.toggle("is-disabled", !enabled);
    for (const { btn } of this.filmCards.values()) btn.disabled = !enabled;
    for (const { btn } of this.presetCards.values()) btn.disabled = !enabled;
    this.updateStrength();
  }

  private updateState(): void {
    this.rawNote.hidden = this.sourceIsRaw || !this.preview;
    this.filmGrid.classList.toggle("is-raw-inactive", !this.sourceIsRaw && Boolean(this.preview));
    for (const [id, { btn }] of this.filmCards) {
      const active = this.settings.filmStock === id;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    for (const [id, { btn }] of this.presetCards) {
      const p = this.presets.find((x) => x.id === id);
      const active = Boolean(p && p.look.lut !== undefined && p.look.lut !== "" && p.look.lut === this.settings.lut);
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    }
    this.updateStrength();
  }

  private updateStrength(): void {
    const filmActive = this.settings.filmStock !== "" && this.sourceIsRaw;
    const lutActive = this.settings.lut !== "";
    if (filmActive) {
      this.strengthKey = "filmStrength";
      const stock = FILM_STOCKS.find((f) => f.id === this.settings.filmStock);
      this.strengthLabel.textContent = t("looks.strengthFor", { name: stock?.short ?? t("looks.filmSim") });
      this.strengthInput.value = String(this.settings.filmStrength);
      this.strengthOut.textContent = `${Math.round(this.settings.filmStrength)} %`;
      this.strengthInput.disabled = !this.enabled;
      this.strengthWrap.classList.remove("is-empty");
    } else if (lutActive) {
      this.strengthKey = "lutStrength";
      const lutInfo = BUILTIN_LUTS.find((l) => l.id === this.settings.lut);
      this.strengthLabel.textContent = t("looks.strengthFor", { name: lutInfo?.name ?? "LUT / Look" });
      this.strengthInput.value = String(this.settings.lutStrength);
      this.strengthOut.textContent = `${Math.round(this.settings.lutStrength)} %`;
      this.strengthInput.disabled = !this.enabled;
      this.strengthWrap.classList.remove("is-empty");
    } else {
      this.strengthKey = null;
      this.strengthLabel.textContent = t("looks.strengthPick");
      this.strengthInput.value = "100";
      this.strengthOut.textContent = "—";
      this.strengthInput.disabled = true;
      this.strengthWrap.classList.add("is-empty");
    }
  }

  private scheduleThumbsIfVisible(): void {
    const rect = this.root.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) this.scheduleThumbs();
  }

  private ensurePipeline(): Pipeline | null {
    if (!this.stages) return null;
    if (this.offPipeline) return this.offPipeline;
    try {
      const c = document.createElement("canvas");
      c.width = THUMB_LONG;
      c.height = THUMB_LONG;
      this.offPipeline = new Pipeline(c, this.stages);
      this.offCanvas = c;
      return this.offPipeline;
    } catch {
      return null;
    }
  }

  private drawCard(
    pipe: Pipeline,
    src: PreviewImage,
    target: HTMLCanvasElement,
    settings: DevelopSettings,
  ): void {
    const outC = this.offCanvas;
    if (!outC) return;
    if (outC.width !== src.width || outC.height !== src.height) {
      outC.width = src.width;
      outC.height = src.height;
    }
    const geo = geometryFor(settings, src.width, src.height);
    pipe.render(
      { scale: 1, offsetX: 0, offsetY: 0 },
      {
        settings,
        sourceIsRaw: src.sourceIsRaw,
        grainSeed: 1,
        grainCoordScale: 1,
        pixelScale: 0.25,
        geometry: geo,
        clipWarn: false,
        maskView: -1,
      },
      false,
    );
    if (target.width !== src.width || target.height !== src.height) {
      target.width = src.width;
      target.height = src.height;
    }
    const ctx = target.getContext("2d");
    if (ctx) ctx.drawImage(outC, 0, 0, target.width, target.height);
  }

  private scheduleThumbs(): void {
    const src = this.preview;
    if (!src) return;
    const pipe = this.ensurePipeline();
    if (!pipe) return;
    this.dirtyThumbs = false;
    const token = ++this.renderToken;
    pipe.setImage(src.width, src.height, src.data);

    const neutral = cloneDefaults();
    const jobs: Array<() => Promise<void>> = [];

    // 1. Original (ingen film)
    const origCard = this.filmCards.get("");
    if (origCard) {
      jobs.push(async () => this.drawCard(pipe, src, origCard.canvas, neutral));
    }

    // 2. Presets (raske – innebygde LUT-er genereres lokalt)
    for (const p of this.presets) {
      const card = this.presetCards.get(p.id);
      if (!card) continue;
      jobs.push(async () => {
        const s = applyLook(neutral, p.look);
        s.grainAmount = 0; // hold miniatyrkort skarpe og rolige
        if (s.lut && !pipe.hasLut(s.lut)) {
          const lut = getBuiltinLut(s.lut);
          if (lut) pipe.setLut(s.lut, lut);
        }
        this.drawCard(pipe, src, card.canvas, s);
      });
    }

    // 3. Spektrale M-Film-simuleringer (.tab)
    for (const stock of FILM_STOCKS) {
      const card = this.filmCards.get(stock.id);
      if (!card) continue;
      jobs.push(async () => {
        if (!src.sourceIsRaw) {
          this.drawCard(pipe, src, card.canvas, neutral);
          return;
        }
        if (!pipe.hasFilmTable(stock.id)) {
          try {
            const table = await loadFilmTable(stock.id);
            if (token !== this.renderToken) return;
            pipe.setFilmTable(stock.id, table);
          } catch {
            return;
          }
        }
        if (token !== this.renderToken) return;
        const s = cloneDefaults();
        s.filmStock = stock.id;
        s.filmStrength = 100;
        this.drawCard(pipe, src, card.canvas, s);
      });
    }

    const runNext = async (): Promise<void> => {
      for (const job of jobs) {
        if (token !== this.renderToken) return;
        await job();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
    };
    void runNext();
  }

  dispose(): void {
    this.renderToken++;
    this.observer?.disconnect();
    this.offPipeline?.dispose();
    this.offPipeline = null;
    this.offCanvas = null;
  }
}
