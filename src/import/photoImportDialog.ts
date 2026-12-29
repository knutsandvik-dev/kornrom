// UI-22 + UX-2.4: trygg og rask import med strømmende SHA-256, fremdrift, filter/sortering,
// Shift+klikk områdevalg, detekterte minnekort og lightbox-forhåndsvisning.
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";
import { getAppConfig } from "../api";
import { t } from "../i18n";
import { FILM_STOCK_CATALOG, filmStockTags } from "../negative/filmStocks";
import "./photoImportDialog.css";

type Candidate = { relativePath: string; size: number; kind?: string; ext?: string };
type Outcome = { relativePath: string; destRelativePath?: string; copied: boolean; message: string };
type CopyBatchResult = { outcomes: Outcome[]; cancelled: boolean; error?: string | null; failedFile?: string | null };
type ImportProgress = { done: number; total: number; bytesDone: number; bytesTotal: number; currentFile: string; cancelled: boolean };
type DuplicateInfo = { relativePath: string; sameSize: boolean; existingSize: number };
type RollOption = { id: number; name: string; filmStock: string };
type DetectedSource = { label: string; path: string };
type KeywordCount = { keyword: string; count: number };
type FilterMode = "all" | "new" | "raw" | "raster";
type SortMode = "name" | "size_desc" | "size_asc";

const THUMB_CONCURRENCY = 2;
const LARGE_PREVIEW_SIDE = 1400;

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / 1073741824).toFixed(2)} GiB`;
  if (bytes >= 1024 * 1024) return `${(bytes / 1048576).toFixed(1)} MiB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
}

function fileNameOnly(rel: string): string {
  const idx = rel.lastIndexOf("/");
  return idx >= 0 ? rel.slice(idx + 1) : rel;
}

function parseKeywords(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,;]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function extOf(f: Candidate): string {
  if (f.ext) return f.ext;
  const dot = f.relativePath.lastIndexOf(".");
  return dot >= 0 ? f.relativePath.slice(dot + 1).toUpperCase() : "";
}

function isRawCandidate(f: Candidate): boolean {
  if (f.kind) return f.kind === "raw";
  const ext = extOf(f);
  return ["CR2", "CR3", "NEF", "NRW", "ARW", "SRF", "SR2", "RAF", "RW2", "ORF", "PEF", "DNG", "IIQ", "3FR", "RWZ", "ERF"].includes(ext);
}

function subfolderLabel(mode: string, template: string): string {
  switch (mode) {
    case "year_yymmdd": return "YYYY/YYMMDD";
    case "year_date": return "YYYY/YYYY-MM-DD";
    case "year_yyyymmdd": return "YYYY/YYYYMMDD";
    case "year_month": return "YYYY/MM";
    case "year_month_day": return "YYYY/MM/DD";
    case "date_flat": return "YYYY-MM-DD";
    case "custom": return template;
    default: return "";
  }
}

export function initPhotoImportDialog(register: (path: string) => Promise<void>): void {
  if (document.getElementById("kr22-import-open")) return;
  const add = document.getElementById("add-root");
  if (!add?.parentElement) return;
  const trigger = document.createElement("button");
  trigger.id = "kr22-import-open";
  trigger.type = "button";
  trigger.className = "small";
  trigger.textContent = t("import.open");
  add.insertAdjacentElement("afterend", trigger);

  const dialog = document.createElement("dialog");
  dialog.className = "kr22-dialog";
  dialog.setAttribute("aria-label", t("import.dialogAria"));

  const header = document.createElement("div");
  header.className = "kr22-header";
  const title = document.createElement("h2");
  title.textContent = t("import.title");
  const subfolderHint = document.createElement("p");
  subfolderHint.className = "kr22-subfolder-hint";
  header.append(title, subfolderHint);

  const pathsBox = document.createElement("div");
  pathsBox.className = "kr22-paths";
  const sourceLabel = document.createElement("span");
  sourceLabel.className = "kr22-path-label";
  sourceLabel.textContent = t("import.sourceLabel");
  const sourceText = document.createElement("p");
  sourceText.className = "kr22-path is-empty";
  sourceText.textContent = t("import.noSource");
  const sourceBtn = document.createElement("button");
  sourceBtn.type = "button";
  sourceBtn.textContent = t("import.pickSource");

  const destLabel = document.createElement("span");
  destLabel.className = "kr22-path-label";
  destLabel.textContent = t("import.destLabel");
  const destText = document.createElement("p");
  destText.className = "kr22-path is-empty";
  destText.textContent = t("import.noDest");
  const destBtn = document.createElement("button");
  destBtn.type = "button";
  destBtn.textContent = t("import.pickDest");
  pathsBox.append(sourceLabel, sourceText, sourceBtn, destLabel, destText, destBtn);

  const cardsRow = document.createElement("div");
  cardsRow.className = "kr22-cards-row";
  cardsRow.hidden = true;

  const subfolderRow = document.createElement("div");
  subfolderRow.className = "kr22-subfolder-row";
  const subfolderLabelEl = document.createElement("label");
  subfolderLabelEl.htmlFor = "kr22-subfolder-select";
  subfolderLabelEl.textContent = t("settings.subfolder.label");
  const subfolderSelect = document.createElement("select");
  subfolderSelect.id = "kr22-subfolder-select";
  subfolderSelect.append(
    new Option(t("settings.subfolder.none"), "none"),
    new Option(t("settings.subfolder.opt.year_yymmdd"), "year_yymmdd"),
    new Option(t("settings.subfolder.opt.year_date"), "year_date"),
    new Option(t("settings.subfolder.opt.year_yyyymmdd"), "year_yyyymmdd"),
    new Option(t("settings.subfolder.opt.year_month"), "year_month"),
    new Option(t("settings.subfolder.opt.year_month_day"), "year_month_day"),
    new Option(t("settings.subfolder.opt.date_flat"), "date_flat"),
    new Option(t("settings.subfolder.custom"), "custom"),
  );
  const subfolderTemplateInput = document.createElement("input");
  subfolderTemplateInput.id = "kr22-subfolder-template";
  subfolderTemplateInput.type = "text";
  subfolderTemplateInput.maxLength = 80;
  subfolderTemplateInput.placeholder = "{YYYY}/{YY}{MM}{DD}";
  subfolderTemplateInput.title = t("settings.subfolder.hint");
  subfolderTemplateInput.setAttribute("aria-label", t("settings.subfolder.customAria"));
  subfolderTemplateInput.hidden = true;
  const subfolderExample = document.createElement("span");
  subfolderExample.className = "kr22-subfolder-example";
  subfolderRow.append(subfolderLabelEl, subfolderSelect, subfolderTemplateInput, subfolderExample);

  const keywordsRow = document.createElement("div");
  keywordsRow.className = "kr22-keywords-row";
  const keywordsLabel = document.createElement("label");
  keywordsLabel.htmlFor = "kr22-keywords-input";
  keywordsLabel.textContent = t("import.keywordsLabel");
  const keywordsList = document.createElement("datalist");
  keywordsList.id = "kr22-keywords-list";
  const keywordsInput = document.createElement("input");
  keywordsInput.id = "kr22-keywords-input";
  keywordsInput.type = "text";
  keywordsInput.maxLength = 400;
  keywordsInput.setAttribute("list", keywordsList.id);
  keywordsInput.placeholder = t("import.keywordsPh");
  keywordsInput.title = t("import.keywordsTip");
  keywordsRow.append(keywordsLabel, keywordsInput, keywordsList);

  const analogDetails = document.createElement("details");
  analogDetails.className = "kr22-analog";
  const analogSummary = document.createElement("summary");
  analogSummary.textContent = t("import.analogOptions");
  const analogBody = document.createElement("div");
  analogBody.className = "kr22-analog-body";

  const rollRow = document.createElement("div");
  rollRow.className = "kr22-roll-row";
  const rollLabel = document.createElement("label");
  rollLabel.htmlFor = "kr22-roll-select";
  rollLabel.textContent = t("import.rollOptional");
  const rollSelect = document.createElement("select");
  rollSelect.id = "kr22-roll-select";
  const newRollWrap = document.createElement("div");
  newRollWrap.className = "kr22-new-roll";
  newRollWrap.hidden = true;
  const newRollName = document.createElement("input");
  newRollName.type = "text";
  newRollName.maxLength = 80;
  newRollName.placeholder = t("import.newRollName");
  const newRollStock = document.createElement("input");
  newRollStock.type = "text";
  newRollStock.maxLength = 120;
  newRollStock.placeholder = t("import.newRollStock");
  newRollWrap.append(newRollName, newRollStock);
  const filmTagRow = document.createElement("div");
  filmTagRow.className = "kr22-roll-row";
  const filmTagLabel = document.createElement("label");
  filmTagLabel.htmlFor = "kr22-film-tag-input";
  filmTagLabel.textContent = t("import.filmTagLabel");
  const filmTagList = document.createElement("datalist");
  filmTagList.id = "kr22-film-tag-list";
  filmTagList.replaceChildren(
    ...FILM_STOCK_CATALOG.map((s) => {
      const o = document.createElement("option");
      o.value = s.label;
      return o;
    }),
  );
  const filmTagInput = document.createElement("input");
  filmTagInput.id = "kr22-film-tag-input";
  filmTagInput.type = "text";
  filmTagInput.maxLength = 80;
  filmTagInput.setAttribute("list", filmTagList.id);
  filmTagInput.placeholder = t("import.filmTagPh");
  filmTagInput.title = t("import.filmTagTip");
  newRollStock.setAttribute("list", filmTagList.id);
  filmTagInput.addEventListener("change", () => {
    if (!newRollStock.value.trim() && filmTagInput.value.trim()) {
      newRollStock.value = filmTagInput.value.trim();
    }
  });
  filmTagRow.append(filmTagLabel, filmTagInput, filmTagList);
  rollSelect.addEventListener("change", () => {
    newRollWrap.hidden = rollSelect.value !== "__new__";
    if (!newRollWrap.hidden) {
      if (!newRollStock.value.trim() && filmTagInput.value.trim()) {
        newRollStock.value = filmTagInput.value.trim();
      }
      newRollName.focus();
    }
  });
  rollRow.append(rollLabel, rollSelect, newRollWrap);
  analogBody.append(rollRow, filmTagRow);
  analogDetails.append(analogSummary, analogBody);

  // Filter- og sorteringslinje over rutenettet
  const toolbar = document.createElement("div");
  toolbar.className = "kr22-toolbar";
  const filterGroup = document.createElement("div");
  filterGroup.className = "kr22-filter-group";
  const filterDefs: Array<{ id: FilterMode; label: string }> = [
    { id: "all", label: t("import.filterAll") },
    { id: "new", label: t("import.filterNew") },
    { id: "raw", label: t("import.filterRaw") },
    { id: "raster", label: t("import.filterRaster") },
  ];
  const filterBtns = new Map<FilterMode, HTMLButtonElement>();
  for (const def of filterDefs) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = def.label;
    b.classList.toggle("is-active", def.id === "all");
    b.setAttribute("aria-pressed", String(def.id === "all"));
    b.addEventListener("click", () => {
      filterMode = def.id;
      for (const [k, btn] of filterBtns) {
        btn.classList.toggle("is-active", k === filterMode);
        btn.setAttribute("aria-pressed", String(k === filterMode));
      }
      lastAnchorIndex = null;
      statusNotice = null;
      render(false);
    });
    filterBtns.set(def.id, b);
    filterGroup.append(b);
  }
  const sortSelect = document.createElement("select");
  sortSelect.ariaLabel = "Sort";
  sortSelect.append(
    new Option(t("import.sortName"), "name"),
    new Option(t("import.sortSizeDesc"), "size_desc"),
    new Option(t("import.sortSizeAsc"), "size_asc"),
  );
  sortSelect.addEventListener("change", () => {
    sortMode = sortSelect.value as SortMode;
    lastAnchorIndex = null;
    render(false);
  });
  toolbar.append(filterGroup, sortSelect);

  const list = document.createElement("div");
  list.className = "kr22-list kr22-grid";
  list.setAttribute("aria-label", t("import.gridAria"));

  const choose = document.createElement("div");
  choose.className = "kr22-choose";
  const all = document.createElement("button");
  all.type = "button";
  all.textContent = t("import.selectAll");
  const onlyNew = document.createElement("button");
  onlyNew.type = "button";
  onlyNew.textContent = t("import.selectOnlyNew");
  const none = document.createElement("button");
  none.type = "button";
  none.textContent = t("import.selectNone");
  const shiftHint = document.createElement("span");
  shiftHint.className = "kr22-shift-hint";
  shiftHint.textContent = t("import.shiftHint");
  const previewToggle = document.createElement("label");
  previewToggle.className = "kr22-preview-toggle";
  const previewCheck = document.createElement("input");
  previewCheck.type = "checkbox";
  previewCheck.checked = true;
  const previewText = document.createElement("span");
  previewText.textContent = t("import.showPreviews");
  previewToggle.append(previewCheck, previewText);
  choose.append(all, onlyNew, none, shiftHint, previewToggle);

  const summary = document.createElement("p");
  summary.className = "kr22-summary";
  summary.setAttribute("aria-live", "polite");
  const busyBar = document.createElement("progress");
  busyBar.className = "kr22-progress";
  busyBar.hidden = true;

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "is-danger";
  cancelBtn.textContent = t("import.cancelBtn");
  cancelBtn.hidden = true;
  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "is-primary";
  copy.textContent = t("import.copyBtn");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = t("import.closeBtn");
  const foot = document.createElement("div");
  foot.className = "kr22-actions";
  foot.append(cancelBtn, close, copy);

  // Lightbox / hurtigforhåndsvisning
  const lightbox = document.createElement("div");
  lightbox.className = "kr22-lightbox";
  lightbox.hidden = true;
  const lbHead = document.createElement("div");
  lbHead.className = "kr22-lb-head";
  const lbTitle = document.createElement("span");
  lbTitle.className = "kr22-lb-title";
  const lbIncludeLabel = document.createElement("label");
  lbIncludeLabel.className = "kr22-lb-include";
  const lbIncludeCheck = document.createElement("input");
  lbIncludeCheck.type = "checkbox";
  const lbIncludeText = document.createElement("span");
  lbIncludeText.textContent = t("import.zoomInclude");
  lbIncludeLabel.append(lbIncludeCheck, lbIncludeText);
  const lbClose = document.createElement("button");
  lbClose.type = "button";
  lbClose.textContent = t("import.zoomClose");
  lbHead.append(lbTitle, lbIncludeLabel, lbClose);
  const lbStage = document.createElement("div");
  lbStage.className = "kr22-lb-stage";
  const lbPrev = document.createElement("button");
  lbPrev.type = "button";
  lbPrev.className = "kr22-lb-nav";
  lbPrev.textContent = "‹";
  const lbImg = document.createElement("img");
  lbImg.alt = "";
  const lbNext = document.createElement("button");
  lbNext.type = "button";
  lbNext.className = "kr22-lb-nav";
  lbNext.textContent = "›";
  const lbStatus = document.createElement("span");
  lbStatus.className = "kr22-lb-status";
  lbStatus.hidden = true;
  lbStage.append(lbPrev, lbImg, lbNext, lbStatus);
  lightbox.append(lbHead, lbStage);

  dialog.append(header, pathsBox, cardsRow, subfolderRow, keywordsRow, analogDetails, toolbar, list, choose, summary, busyBar, foot, lightbox);
  document.body.append(dialog);

  let source = "";
  let destination = "";
  let subfolderMode: string = "none";
  let subfolderTemplate = "{YYYY}/{YY}{MM}{DD}";
  let subfolderDirty = false;
  let subfolderDupTimer: number | null = null;
  let files: Candidate[] = [];
  let visibleFiles: Candidate[] = [];
  let fileSizeMap = new Map<string, number>();
  let duplicates = new Map<string, DuplicateInfo>();
  const selected = new Set<string>();
  let selectedBytes = 0;
  let lastAnchorIndex: number | null = null;
  let filterMode: FilterMode = "all";
  let sortMode: SortMode = "name";
  const thumbUrls = new Map<string, string>();
  const largeUrls = new Map<string, string>();
  const thumbRequested = new Set<string>();
  const thumbDone = new Set<string>();
  const visibleRels = new Set<string>();
  const cardRefs = new Map<string, { card: HTMLLabelElement; media: HTMLDivElement; check: HTMLInputElement; file: Candidate; img: HTMLImageElement; placeholder: HTMLSpanElement }>();
  let thumbQueue: Array<{ rel: string; img: HTMLImageElement; placeholder: HTMLSpanElement }> = [];
  let activeThumbs = 0;
  let thumbEpoch = 0;
  let dupEpoch = 0;
  let lbEpoch = 0;
  let lbIndex = -1;
  let focusedRel: string | null = null;
  let checkingDuplicates = false;
  let previewsEnabled = true;
  let observer: IntersectionObserver | null = null;
  let busy = false;
  let copying = false;
  let cancelling = false;
  let statusNotice: string | null = null;
  let statusTone: "normal" | "error" | "done" = "normal";
  let progressUnlisten: UnlistenFn | null = null;

  const updateSubfolderHint = (): void => {
    const label = subfolderLabel(subfolderMode, subfolderTemplate);
    subfolderHint.textContent = label
      ? t("import.subfolderActive", { rule: label })
      : t("import.subfolderNone");
    subfolderSelect.value = subfolderMode;
    if (document.activeElement !== subfolderTemplateInput) {
      subfolderTemplateInput.value = subfolderTemplate;
    }
    subfolderTemplateInput.hidden = subfolderMode !== "custom";
    const sampleRule = label
      ? (subfolderMode === "custom" ? (subfolderTemplate.trim() || "{YYYY}/{YY}{MM}{DD}") : label)
          .replace(/\{YYYY\}|YYYY/g, "2026")
          .replace(/\{YY\}|YY/g, "26")
          .replace(/\{MM\}|MM/g, "12")
          .replace(/\{DD\}|DD/g, "23")
      : "";
    subfolderExample.textContent = sampleRule
      ? `${sampleRule}/IMG_0001.RAF`
      : t("settings.subfolder.noneExample");
  };

  const scheduleSubfolderDupRefresh = (): void => {
    if (subfolderDupTimer !== null) window.clearTimeout(subfolderDupTimer);
    if (!source || !destination || files.length === 0) return;
    subfolderDupTimer = window.setTimeout(() => {
      subfolderDupTimer = null;
      statusNotice = null;
      duplicates = new Map();
      patchDuplicatesInPlace();
      void refreshDuplicates(true, true);
    }, 300);
  };

  subfolderSelect.addEventListener("change", () => {
    subfolderMode = subfolderSelect.value;
    subfolderDirty = true;
    updateSubfolderHint();
    scheduleSubfolderDupRefresh();
  });

  subfolderTemplateInput.addEventListener("input", () => {
    subfolderTemplate = subfolderTemplateInput.value;
    subfolderDirty = true;
    updateSubfolderHint();
    scheduleSubfolderDupRefresh();
  });

  const recomputeSelectedBytes = (): void => {
    let sum = 0;
    for (const rel of selected) sum += fileSizeMap.get(rel) ?? 0;
    selectedBytes = sum;
  };

  const getFilteredSorted = (): Candidate[] => {
    let out = files;
    if (filterMode === "new") out = out.filter((f) => !duplicates.has(f.relativePath));
    else if (filterMode === "raw") out = out.filter((f) => isRawCandidate(f));
    else if (filterMode === "raster") out = out.filter((f) => !isRawCandidate(f));
    if (sortMode === "size_desc") return [...out].sort((a, b) => b.size - a.size || a.relativePath.localeCompare(b.relativePath));
    if (sortMode === "size_asc") return [...out].sort((a, b) => a.size - b.size || a.relativePath.localeCompare(b.relativePath));
    return out;
  };

  const loadRolls = async (): Promise<void> => {
    const prev = rollSelect.value;
    try {
      const rolls = await invoke<RollOption[]>("list_film_rolls");
      const opts = [
        new Option(t("import.noRoll"), ""),
        ...rolls.map((r) => new Option(r.filmStock ? `${r.name} · ${r.filmStock}` : r.name, String(r.id))),
        new Option(t("import.newRollOpt"), "__new__"),
      ];
      rollSelect.replaceChildren(...opts);
      rollSelect.value = opts.some((o) => o.value === prev) ? prev : "";
      newRollWrap.hidden = rollSelect.value !== "__new__";
    } catch {
      rollSelect.replaceChildren(new Option(t("import.noRoll"), ""), new Option(t("import.newRollOpt"), "__new__"));
    }
  };

  const loadKeywordSuggestions = async (): Promise<void> => {
    try {
      const items = await invoke<KeywordCount[]>("get_all_keywords");
      keywordsList.replaceChildren(
        ...items.slice(0, 80).map((item) => {
          const o = document.createElement("option");
          o.value = item.keyword;
          return o;
        }),
      );
    } catch { /* optional autocomplete */ }
  };

  const clearThumbs = (): void => {
    thumbEpoch++;
    observer?.disconnect();
    observer = null;
    thumbQueue = [];
    thumbRequested.clear();
    thumbDone.clear();
    visibleRels.clear();
    for (const url of thumbUrls.values()) URL.revokeObjectURL(url);
    thumbUrls.clear();
    for (const url of largeUrls.values()) URL.revokeObjectURL(url);
    largeUrls.clear();
  };

  const pauseAndDropQueuedThumbs = (): void => {
    for (const job of thumbQueue) thumbRequested.delete(job.rel);
    thumbQueue = [];
  };

  const setNotice = (msg: string | null, tone: "normal" | "error" | "done" = "normal"): void => {
    statusNotice = msg;
    statusTone = tone;
    summary.classList.toggle("is-error", Boolean(msg && tone === "error"));
    summary.classList.toggle("is-done", Boolean(msg && tone === "done"));
    if (msg !== null) summary.textContent = msg;
  };

  const update = (): void => {
    const dupCount = duplicates.size;
    if (statusNotice === null) {
      const dupPart = checkingDuplicates
        ? t("import.checkingDup")
        : dupCount > 0
          ? t("import.dupCount", { n: dupCount })
          : "";
      const thumbPart = previewsEnabled && files.length > 0 && (activeThumbs > 0 || thumbQueue.length > 0)
        ? t("import.loadingThumbs", { done: thumbDone.size, total: files.length })
        : "";
      summary.classList.remove("is-error", "is-done");
      summary.textContent = `${t("import.summary", { sel: selected.size, total: files.length, size: formatBytes(selectedBytes), dup: dupPart })}${thumbPart}`;
    } else {
      summary.classList.toggle("is-error", statusTone === "error");
      summary.classList.toggle("is-done", statusTone === "done");
      summary.textContent = statusNotice;
    }
    copy.disabled = busy || !source || !destination || selected.size === 0;
    onlyNew.disabled = busy || checkingDuplicates || files.length === 0 || dupCount === 0;
    all.disabled = busy || visibleFiles.length === 0;
    none.disabled = busy || visibleFiles.length === 0;
    sourceBtn.disabled = destBtn.disabled = busy;
    close.disabled = busy;
    cancelBtn.hidden = !copying;
    cancelBtn.disabled = cancelling;
    cancelBtn.textContent = cancelling ? t("import.cancelling") : t("import.cancelBtn");
    busyBar.hidden = !busy;
    dialog.setAttribute("aria-busy", String(busy));
  };

  const pumpThumbs = (epoch: number): void => {
    if (busy || !previewsEnabled) return;
    while (activeThumbs < THUMB_CONCURRENCY && thumbQueue.length > 0 && epoch === thumbEpoch && !busy && previewsEnabled) {
      const job = thumbQueue.pop()!;
      if (!visibleRels.has(job.rel) || thumbUrls.has(job.rel) || thumbDone.has(job.rel)) {
        thumbRequested.delete(job.rel);
        continue;
      }
      activeThumbs++;
      const currentSource = source;
      invoke<ArrayBuffer>("import_preview_thumb", { source: currentSource, relativePath: job.rel })
        .then((buf) => {
          if (epoch !== thumbEpoch || source !== currentSource) return;
          thumbDone.add(job.rel);
          if (!buf || buf.byteLength === 0) {
            job.placeholder.textContent = t("import.noPreview");
            return;
          }
          const url = URL.createObjectURL(new Blob([buf], { type: "image/jpeg" }));
          thumbUrls.set(job.rel, url);
          job.img.src = url;
          job.img.hidden = false;
          job.placeholder.hidden = true;
        })
        .catch(() => {
          if (epoch === thumbEpoch) {
            thumbDone.add(job.rel);
            job.placeholder.textContent = "—";
          }
        })
        .finally(() => {
          activeThumbs--;
          if (epoch === thumbEpoch) {
            update();
            pumpThumbs(epoch);
          }
        });
    }
  };

  const enqueueVisibleThumbs = (epoch: number): void => {
    if (!previewsEnabled || busy) return;
    for (const rel of visibleRels) {
      if (thumbUrls.has(rel) || thumbDone.has(rel) || thumbRequested.has(rel)) continue;
      const ref = cardRefs.get(rel);
      if (!ref) continue;
      thumbRequested.add(rel);
      thumbQueue.push({ rel, img: ref.img, placeholder: ref.placeholder });
    }
    pumpThumbs(epoch);
  };

  const patchDuplicatesInPlace = (): void => {
    for (const [rel, ref] of cardRefs) {
      const dup = duplicates.get(rel);
      ref.card.classList.toggle("is-duplicate", Boolean(dup?.sameSize));
      ref.card.classList.toggle("is-duplicate-diff", Boolean(dup && !dup.sameSize));
      const tipBase = dup
        ? `${rel}\n${dup.sameSize ? t("import.dupSameTip") : t("import.dupDiffTip", { existing: formatBytes(dup.existingSize), incoming: formatBytes(ref.file.size) })}`
        : rel;
      ref.card.title = `${tipBase}\n${t("import.zoomOpenTip")}`;
      const isSelected = selected.has(rel);
      ref.check.checked = isSelected;
      ref.card.classList.toggle("is-selected", isSelected);
      const existingBadge = ref.media.querySelector(".kr22-dup-badge");
      if (dup) {
        const badge = (existingBadge as HTMLSpanElement | null) ?? document.createElement("span");
        badge.className = dup.sameSize ? "kr22-dup-badge" : "kr22-dup-badge diff";
        badge.textContent = dup.sameSize ? t("import.dupBadgeSame") : t("import.dupBadgeDiff");
        if (!existingBadge) ref.media.append(badge);
      } else if (existingBadge) {
        existingBadge.remove();
      }
    }
    recomputeSelectedBytes();
    update();
  };

  const setFocusedCard = (rel: string | null, scroll = false): void => {
    if (focusedRel) {
      cardRefs.get(focusedRel)?.card.classList.remove("is-focused");
    }
    focusedRel = rel;
    if (!rel) return;
    const ref = cardRefs.get(rel);
    if (!ref) return;
    ref.card.classList.add("is-focused");
    if (scroll) {
      ref.card.scrollIntoView({ block: "nearest", inline: "nearest" });
      ref.check.focus({ preventScroll: true });
    }
  };

  const openLightbox = (idx: number): void => {
    if (idx < 0 || idx >= visibleFiles.length) return;
    lbIndex = idx;
    const f = visibleFiles[idx];
    setFocusedCard(f.relativePath, false);
    lightbox.hidden = false;
    lbTitle.textContent = `${fileNameOnly(f.relativePath)} · ${formatBytes(f.size)} (${idx + 1}/${visibleFiles.length})`;
    lbIncludeCheck.checked = selected.has(f.relativePath);
    lbPrev.disabled = idx <= 0;
    lbNext.disabled = idx >= visibleFiles.length - 1;
    const epoch = ++lbEpoch;
    const cachedLarge = largeUrls.get(f.relativePath);
    if (cachedLarge) {
      lbImg.src = cachedLarge;
      lbStatus.hidden = true;
      return;
    }
    const cachedSmall = thumbUrls.get(f.relativePath);
    if (cachedSmall) lbImg.src = cachedSmall;
    else lbImg.removeAttribute("src");
    lbStatus.textContent = t("import.zoomLoading");
    lbStatus.hidden = false;
    const reqSource = source;
    invoke<ArrayBuffer>("import_preview_thumb", { source: reqSource, relativePath: f.relativePath, maxSide: LARGE_PREVIEW_SIDE })
      .then((buf) => {
        if (epoch !== lbEpoch || source !== reqSource || lightbox.hidden) return;
        if (!buf || buf.byteLength === 0) {
          lbStatus.textContent = t("import.noPreview");
          return;
        }
        const url = URL.createObjectURL(new Blob([buf], { type: "image/jpeg" }));
        largeUrls.set(f.relativePath, url);
        lbImg.src = url;
        lbStatus.hidden = true;
      })
      .catch(() => {
        if (epoch === lbEpoch) lbStatus.textContent = t("import.noPreview");
      });
  };

  const closeLightbox = (): void => {
    const lastRel = focusedRel;
    lbEpoch++;
    lightbox.hidden = true;
    lbIndex = -1;
    if (lastRel && dialog.open) setFocusedCard(lastRel, true);
  };

  lbClose.addEventListener("click", closeLightbox);
  lbPrev.addEventListener("click", () => { if (lbIndex > 0) openLightbox(lbIndex - 1); });
  lbNext.addEventListener("click", () => { if (lbIndex < visibleFiles.length - 1) openLightbox(lbIndex + 1); });
  lbIncludeCheck.addEventListener("change", () => {
    if (lbIndex < 0 || lbIndex >= visibleFiles.length) return;
    const rel = visibleFiles[lbIndex].relativePath;
    if (lbIncludeCheck.checked) selected.add(rel);
    else selected.delete(rel);
    const ref = cardRefs.get(rel);
    if (ref) {
      ref.check.checked = lbIncludeCheck.checked;
      ref.card.classList.toggle("is-selected", lbIncludeCheck.checked);
    }
    statusNotice = null;
    recomputeSelectedBytes();
    update();
  });

  const render = (resetThumbs = false): void => {
    if (resetThumbs) clearThumbs();
    else {
      observer?.disconnect();
      observer = null;
      visibleRels.clear();
    }
    cardRefs.clear();
    const epoch = thumbEpoch;
    visibleFiles = getFilteredSorted();
    list.replaceChildren();
    if (files.length === 0) {
      const empty = document.createElement("p");
      empty.className = "kr22-empty";
      empty.textContent = source ? t("import.emptySource") : t("import.emptyNoSource");
      list.append(empty);
      update();
      return;
    }
    if (visibleFiles.length === 0) {
      const empty = document.createElement("p");
      empty.className = "kr22-empty";
      empty.textContent = t("import.emptyFilter");
      list.append(empty);
      update();
      return;
    }

    const pendingJobs = new Map<Element, { rel: string; img: HTMLImageElement; placeholder: HTMLSpanElement }>();
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const job = pendingJobs.get(entry.target);
          if (!job) continue;
          if (!entry.isIntersecting) {
            visibleRels.delete(job.rel);
            continue;
          }
          visibleRels.add(job.rel);
          if (!previewsEnabled || thumbUrls.has(job.rel) || thumbDone.has(job.rel) || thumbRequested.has(job.rel)) continue;
          thumbRequested.add(job.rel);
          thumbQueue.push(job);
        }
        pumpThumbs(epoch);
      },
      { root: list, rootMargin: "120px" },
    );

    const frag = document.createDocumentFragment();
    for (let idx = 0; idx < visibleFiles.length; idx++) {
      const f = visibleFiles[idx];
      const dup = duplicates.get(f.relativePath);
      const card = document.createElement("label");
      card.className = "kr22-card";
      if (dup) card.classList.add(dup.sameSize ? "is-duplicate" : "is-duplicate-diff");
      const tipBase = dup
        ? `${f.relativePath}\n${dup.sameSize ? t("import.dupSameTip") : t("import.dupDiffTip", { existing: formatBytes(dup.existingSize), incoming: formatBytes(f.size) })}`
        : f.relativePath;
      card.title = `${tipBase}\n${t("import.zoomOpenTip")}`;

      const media = document.createElement("div");
      media.className = "kr22-thumb";
      const placeholder = document.createElement("span");
      placeholder.className = "kr22-thumb-ph";
      placeholder.textContent = previewsEnabled ? "…" : "—";
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      const cached = thumbUrls.get(f.relativePath);
      if (cached) {
        img.src = cached;
        img.hidden = false;
        placeholder.hidden = true;
      } else {
        img.hidden = true;
        pendingJobs.set(card, { rel: f.relativePath, img, placeholder });
        observer.observe(card);
      }
      media.append(placeholder, img);

      const check = document.createElement("input");
      check.type = "checkbox";
      check.className = "kr22-check";
      check.checked = selected.has(f.relativePath);
      let shiftPending = false;
      card.addEventListener("pointerdown", (ev) => {
        shiftPending = ev.shiftKey;
        setFocusedCard(f.relativePath, false);
      });
      card.addEventListener("dblclick", (ev) => {
        if (ev.target === check) return;
        ev.preventDefault();
        openLightbox(idx);
      });
      check.addEventListener("click", (ev) => {
        if (ev.shiftKey) shiftPending = true;
      });
      check.addEventListener("change", () => {
        const targetChecked = check.checked;
        if (shiftPending && lastAnchorIndex !== null && lastAnchorIndex < visibleFiles.length) {
          const from = Math.min(lastAnchorIndex, idx);
          const to = Math.max(lastAnchorIndex, idx);
          for (let i = from; i <= to; i++) {
            const rel = visibleFiles[i].relativePath;
            if (targetChecked) selected.add(rel);
            else selected.delete(rel);
            const ref = cardRefs.get(rel);
            if (ref) {
              ref.check.checked = targetChecked;
              ref.card.classList.toggle("is-selected", targetChecked);
            }
          }
        } else {
          if (targetChecked) selected.add(f.relativePath);
          else selected.delete(f.relativePath);
          card.classList.toggle("is-selected", targetChecked);
        }
        shiftPending = false;
        lastAnchorIndex = idx;
        setFocusedCard(f.relativePath, false);
        statusNotice = null;
        recomputeSelectedBytes();
        update();
      });
      card.classList.toggle("is-selected", check.checked);
      media.append(check);

      const ext = extOf(f);
      if (ext) {
        const extBadge = document.createElement("span");
        extBadge.className = isRawCandidate(f) ? "kr22-ext-badge is-raw" : "kr22-ext-badge";
        extBadge.textContent = ext;
        media.append(extBadge);
      }

      if (dup) {
        const badge = document.createElement("span");
        badge.className = dup.sameSize ? "kr22-dup-badge" : "kr22-dup-badge diff";
        badge.textContent = dup.sameSize ? t("import.dupBadgeSame") : t("import.dupBadgeDiff");
        media.append(badge);
      }

      const meta = document.createElement("div");
      meta.className = "kr22-meta";
      const name = document.createElement("span");
      name.className = "kr22-name";
      name.textContent = fileNameOnly(f.relativePath);
      const sizeEl = document.createElement("span");
      sizeEl.className = "kr22-size";
      sizeEl.textContent = formatBytes(f.size);
      meta.append(name, sizeEl);

      card.append(media, meta);
      if (f.relativePath === focusedRel) card.classList.add("is-focused");
      cardRefs.set(f.relativePath, { card, media, check, file: f, img, placeholder });
      frag.append(card);
    }
    list.append(frag);
    update();
  };

  const refreshDuplicates = async (autoUncheckExact: boolean, patchInPlace = false): Promise<void> => {
    const epoch = ++dupEpoch;
    if (!source || !destination || files.length === 0) {
      duplicates = new Map();
      checkingDuplicates = false;
      if (patchInPlace) patchDuplicatesInPlace();
      return;
    }
    const reqSource = source;
    const reqDest = destination;
    checkingDuplicates = true;
    if (patchInPlace) update();
    try {
      const found = await invoke<DuplicateInfo[]>("check_import_duplicates", {
        source: reqSource,
        destination: reqDest,
        files: files.map((f) => ({ relativePath: f.relativePath })),
        subfolderMode,
        subfolderTemplate,
      });
      if (epoch !== dupEpoch || source !== reqSource || destination !== reqDest) return;
      duplicates = new Map(found.map((d) => [d.relativePath, d]));
      if (autoUncheckExact) {
        for (const d of found) {
          if (d.sameSize) selected.delete(d.relativePath);
        }
      }
    } catch (err) {
      if (epoch !== dupEpoch) return;
      duplicates = new Map();
      setNotice(t("import.dupErr", { err: String(err) }), "error");
    } finally {
      if (epoch === dupEpoch) {
        checkingDuplicates = false;
        recomputeSelectedBytes();
        if (patchInPlace) {
          if (filterMode === "new") render(false);
          else patchDuplicatesInPlace();
        } else update();
      }
    }
  };

  const loadSource = async (path: string): Promise<void> => {
    const isSameSource = path === source;
    busy = true;
    statusNotice = null;
    pauseAndDropQueuedThumbs();
    update();
    try {
      const found = await invoke<Candidate[]>("scan_import_source", { source: path });
      source = path;
      files = found;
      fileSizeMap = new Map(found.map((f) => [f.relativePath, f.size]));
      duplicates = new Map();
      selected.clear();
      lastAnchorIndex = null;
      focusedRel = found[0]?.relativePath ?? null;
      found.forEach((f) => selected.add(f.relativePath));
      recomputeSelectedBytes();
      sourceText.textContent = path;
      sourceText.title = path;
      sourceText.classList.remove("is-empty");
      busy = false;
      render(!isSameSource);
      void refreshDuplicates(true, true);
    } catch (e) {
      busy = false;
      setNotice(t("import.scanErr", { err: String(e) }), "error");
      update();
    }
  };

  const loadDetectedCards = async (): Promise<void> => {
    try {
      const cards = await invoke<DetectedSource[]>("detect_import_sources");
      if (cards.length === 0) {
        cardsRow.hidden = true;
        return;
      }
      const label = document.createElement("span");
      label.textContent = t("import.detectedCard");
      cardsRow.replaceChildren(
        label,
        ...cards.map((c) => {
          const btn = document.createElement("button");
          btn.type = "button";
          btn.className = "kr22-card-chip";
          btn.textContent = c.label;
          btn.title = c.path;
          btn.addEventListener("click", () => void loadSource(c.path));
          return btn;
        }),
      );
      cardsRow.hidden = false;
    } catch {
      cardsRow.hidden = true;
    }
  };

  const pick = async (): Promise<string | null> => {
    const result = await open({ directory: true, multiple: false, title: t("import.pickFolderTitle") });
    return typeof result === "string" ? result : null;
  };

  sourceBtn.addEventListener("click", async () => {
    const path = await pick();
    if (!path) return;
    await loadSource(path);
  });

  destBtn.addEventListener("click", async () => {
    const path = await pick();
    if (!path) return;
    destination = path;
    destText.textContent = path;
    destText.title = path;
    destText.classList.remove("is-empty");
    statusNotice = null;
    duplicates = new Map();
    patchDuplicatesInPlace();
    void refreshDuplicates(true, true);
  });

  previewCheck.addEventListener("change", () => {
    previewsEnabled = previewCheck.checked;
    if (!previewsEnabled) {
      pauseAndDropQueuedThumbs();
      for (const ref of cardRefs.values()) {
        if (!thumbUrls.has(ref.file.relativePath)) ref.placeholder.textContent = "—";
      }
    } else {
      for (const ref of cardRefs.values()) {
        if (!thumbUrls.has(ref.file.relativePath) && !thumbDone.has(ref.file.relativePath)) {
          ref.placeholder.textContent = "…";
        }
      }
      enqueueVisibleThumbs(thumbEpoch);
    }
    update();
  });

  all.addEventListener("click", () => {
    visibleFiles.forEach((f) => selected.add(f.relativePath));
    statusNotice = null;
    patchDuplicatesInPlace();
  });
  onlyNew.addEventListener("click", () => {
    selected.clear();
    files.forEach((f) => {
      if (!duplicates.has(f.relativePath)) selected.add(f.relativePath);
    });
    statusNotice = null;
    patchDuplicatesInPlace();
  });
  none.addEventListener("click", () => {
    visibleFiles.forEach((f) => selected.delete(f.relativePath));
    statusNotice = null;
    patchDuplicatesInPlace();
  });

  cancelBtn.addEventListener("click", () => {
    if (!copying || cancelling) return;
    cancelling = true;
    update();
    void invoke("cancel_import");
  });

  copy.addEventListener("click", async () => {
    if (busy || !source || !destination || !selected.size) return;
    busy = true;
    copying = true;
    cancelling = false;
    pauseAndDropQueuedThumbs();
    busyBar.removeAttribute("value");
    setNotice(t("import.copying"), "normal");
    update();

    progressUnlisten = await listen<ImportProgress>("import-progress", (ev) => {
      const p = ev.payload;
      if (p.bytesTotal > 0) {
        busyBar.max = p.bytesTotal;
        busyBar.value = p.bytesDone;
      }
      const pct = p.bytesTotal > 0 ? Math.min(100, Math.round((p.bytesDone / p.bytesTotal) * 100)) : 0;
      if (p.currentFile && !cancelling) {
        setNotice(
          t("import.progress", {
            done: Math.min(p.done + 1, p.total),
            total: p.total,
            pct,
            bytes: formatBytes(p.bytesDone),
            bytesTotal: formatBytes(p.bytesTotal),
            file: p.currentFile,
          }),
          "normal",
        );
      }
    });

    try {
      const batch = await invoke<CopyBatchResult>("copy_import_files", {
        source,
        destination,
        files: files.filter((f) => selected.has(f.relativePath)).map((f) => ({ relativePath: f.relativePath })),
        subfolderMode,
        subfolderTemplate,
      });
      const results = batch.outcomes;
      const copiedItems = results.filter((r) => r.copied);
      const copied = copiedItems.length;
      if (copied) await register(destination);
      let rollNote = "";
      const rels = copiedItems.map((r) => r.destRelativePath || r.relativePath);
      const tagSource = filmTagInput.value.trim() || (rollSelect.value === "__new__" ? newRollStock.value.trim() : "");
      const userKeywords = parseKeywords(keywordsInput.value);
      const stockTags = tagSource ? filmStockTags(tagSource) : [];
      const seenTag = new Set<string>();
      const allTags: string[] = [];
      for (const kw of [...userKeywords, ...stockTags]) {
        const key = kw.toLowerCase();
        if (seenTag.has(key)) continue;
        seenTag.add(key);
        allTags.push(kw);
      }
      if (copied && allTags.length > 0) {
        try {
          let tagged = await invoke<number>("add_keywords_by_paths", { destination, relativePaths: rels, add: allTags });
          if (tagged === 0) {
            await new Promise((r) => window.setTimeout(r, 900));
            tagged = await invoke<number>("add_keywords_by_paths", { destination, relativePaths: rels, add: allTags });
          }
          if (userKeywords.length > 0) {
            rollNote += tagged > 0
              ? t("import.keywordsAdded", { n: userKeywords.length })
              : t("import.keywordsLater");
          }
        } catch { /* best-effort tagging */ }
      }
      if (copied && rollSelect.value) {
        try {
          let rollId: number | null = null;
          if (rollSelect.value === "__new__") {
            const name = newRollName.value.trim();
            if (name) {
              const created = await invoke<RollOption>("create_film_roll", {
                input: { name, filmStock: newRollStock.value.trim() || filmTagInput.value.trim() },
              });
              rollId = created.id;
              newRollName.value = "";
              newRollStock.value = "";
              rollNote = t("import.rollCreated", { name: created.name });
            }
          } else {
            const parsed = Number(rollSelect.value);
            if (Number.isInteger(parsed) && parsed > 0) rollId = parsed;
          }
          if (rollId !== null) {
            let linked = await invoke<number>("film_roll_add_by_paths", { rollId, destination, relativePaths: rels });
            if (linked === 0) {
              await new Promise((r) => window.setTimeout(r, 900));
              linked = await invoke<number>("film_roll_add_by_paths", { rollId, destination, relativePaths: rels });
            }
            window.dispatchEvent(new CustomEvent("kornrom:film-rolls-changed"));
            if (linked > 0) rollNote += t("import.rollLinked", { n: linked });
            else rollNote += t("import.rollLinkLater");
          }
        } catch (err) {
          rollNote = t("import.rollUpdateErr", { err: String(err) });
        }
      }
      await refreshDuplicates(false);
      await loadRolls();
      if (batch.error) {
        setNotice(
          t("import.partialErrSummary", {
            file: batch.failedFile ?? "?",
            err: batch.error,
            copied,
          }),
          "error",
        );
      } else if (batch.cancelled) {
        setNotice(
          t("import.cancelledSummary", {
            copied,
            skipped: results.length - copied,
            scan: copied ? ` ${t("import.doneScanSent")}` : "",
            roll: rollNote,
          }),
          "normal",
        );
      } else {
        setNotice(
          t("import.doneSummary", {
            copied,
            skipped: results.length - copied,
            scan: copied ? t("import.doneScanSent") : "",
            roll: rollNote,
          }),
          "done",
        );
      }
      patchDuplicatesInPlace();
    } catch (e) {
      setNotice(t("import.error", { err: String(e) }), "error");
    } finally {
      progressUnlisten?.();
      progressUnlisten = null;
      busy = false;
      copying = false;
      cancelling = false;
      busyBar.removeAttribute("value");
      update();
      enqueueVisibleThumbs(thumbEpoch);
    }
  });

  // Tastatursnarveier i dialogen: piltaster navigerer i både rutenett og lightbox,
  // Escape lukker lightbox først, Space åpner lightbox (fra kort), Enter åpner lightbox, Ctrl+A velger synlige.
  dialog.addEventListener("keydown", (ev) => {
    const targetEl = ev.target as HTMLElement | null;
    const tag = targetEl?.tagName;
    const isCheckbox = tag === "INPUT" && (targetEl as HTMLInputElement).type === "checkbox";
    const inTextOrSelect = tag === "TEXTAREA" || tag === "SELECT" || (tag === "INPUT" && !isCheckbox);
    if (!lightbox.hidden) {
      if (ev.key === "Escape" || ev.key === " ") {
        ev.preventDefault();
        ev.stopPropagation();
        closeLightbox();
      } else if (ev.key === "ArrowLeft" && lbIndex > 0) {
        ev.preventDefault();
        openLightbox(lbIndex - 1);
      } else if (ev.key === "ArrowRight" && lbIndex < visibleFiles.length - 1) {
        ev.preventDefault();
        openLightbox(lbIndex + 1);
      }
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "a" && !inTextOrSelect) {
      ev.preventDefault();
      ev.stopPropagation();
      visibleFiles.forEach((f) => selected.add(f.relativePath));
      statusNotice = null;
      patchDuplicatesInPlace();
      return;
    }
    if (!inTextOrSelect && visibleFiles.length > 0 && (ev.key === "ArrowLeft" || ev.key === "ArrowRight")) {
      ev.preventDefault();
      ev.stopPropagation();
      const cur = focusedRel ? visibleFiles.findIndex((f) => f.relativePath === focusedRel) : -1;
      const next = cur < 0
        ? (ev.key === "ArrowRight" ? 0 : visibleFiles.length - 1)
        : Math.max(0, Math.min(visibleFiles.length - 1, cur + (ev.key === "ArrowRight" ? 1 : -1)));
      setFocusedCard(visibleFiles[next].relativePath, true);
      return;
    }
    if (ev.key === "Enter" && !inTextOrSelect && tag !== "BUTTON" && visibleFiles.length > 0 && focusedRel) {
      const idx = visibleFiles.findIndex((f) => f.relativePath === focusedRel);
      if (idx >= 0) {
        ev.preventDefault();
        openLightbox(idx);
      }
      return;
    }
    if (ev.key === " " && !inTextOrSelect && !isCheckbox && tag !== "BUTTON" && visibleFiles.length > 0) {
      const idx = focusedRel ? visibleFiles.findIndex((f) => f.relativePath === focusedRel) : 0;
      if (idx >= 0) {
        ev.preventDefault();
        openLightbox(idx);
      }
    }
  });

  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("cancel", (ev) => {
    if (!lightbox.hidden) {
      ev.preventDefault();
      closeLightbox();
    } else if (busy) {
      ev.preventDefault();
    }
  });
  dialog.addEventListener("close", () => {
    closeLightbox();
    // Behold cachede miniatyr-blob-er så gjenåpning av samme kort går umiddelbart; bare paus køen.
    pauseAndDropQueuedThumbs();
    observer?.disconnect();
    observer = null;
    visibleRels.clear();
  });

  trigger.addEventListener("click", async () => {
    const hadDest = Boolean(destination);
    try {
      const cfg = await getAppConfig();
      if (!subfolderDirty) {
        subfolderMode = cfg.importSubfolderMode;
        subfolderTemplate = cfg.importSubfolderTemplate;
      }
      if (!destination && cfg.importDestDir) {
        destination = cfg.importDestDir;
        destText.textContent = cfg.importDestDir;
        destText.title = cfg.importDestDir;
        destText.classList.remove("is-empty");
      }
    } catch { /* optional default */ }
    updateSubfolderHint();
    void loadRolls();
    void loadKeywordSuggestions();
    void loadDetectedCards();
    if (files.length > 0) {
      render(false);
      if (!hadDest && destination) void refreshDuplicates(true, true);
    } else {
      update();
    }
    dialog.tabIndex = -1;
    dialog.showModal();
    dialog.focus({ preventScroll: true });
  });

  updateSubfolderHint();
  render(false);
}
