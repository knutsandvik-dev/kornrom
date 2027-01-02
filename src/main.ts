import { applyHtmlTranslations, getLocale, intlLocale, setLocale, t } from "./i18n";
import { getAppConfig } from "./api";
import { invoke } from "@tauri-apps/api/core";
import { syncCatalogSettings } from "./util/catalogSettings";
import { NEGATIVE_ROLL_EXTENSIONS, RAW_EXTENSIONS } from "./library/query";
import { isPositiveFilename } from "./negative/negativeSafety";
const RAW_NAME_RE = new RegExp(`\\.(${RAW_EXTENSIONS.join("|")})$`, "i");
const ROLL_SCAN_RE = new RegExp(`\\.(${NEGATIVE_ROLL_EXTENSIONS.join("|")})$`, "i");
const isScanOrRaw = (fileName: string): boolean => ROLL_SCAN_RE.test(fileName) && !isPositiveFilename(fileName);
import "./ui/toolbarGroups";
import "./ui/tokens.css";
import "./ui/helpDialog.css";
import { getMissingSummary, moveFolder, relinkRootFolder, relinkSubfolder, thumbUrl } from './api';
import { isNegativeOrScanCandidate, negativeStatus } from "./ui/negativeStatus";
import { registerHelpDialog, registerOnboardingTour } from "./ui/tourBus";
import { registerComparePeer, registerCullOpener, registerPairPeer, registerReviewPeer, type CullHostShape } from "./library/reviewCullHub";
import type { BackupPanel } from "./ui/backupPanel";
import type { ExportDialog } from "./develop/exportDialog";
import type { PrintDialog } from "./develop/printDialog";
import type { LayoutModule } from "./layout/layoutModule";
import type { CompareView } from "./library/compareView";
import type { ReviewMode } from "./library/reviewMode";
import type { SeriesPicker } from "./library/seriesPicker";
import type { Slideshow } from "./library/slideshow";
import { installUiZoomGuard, toggleFullscreen } from "./ui/fullscreen";
import { Filmstrip } from "./ui/filmstrip";
import { initCompactWorkspace } from "./ui/compactWorkspace";
import { initSecondScreenClient, type SecondScreenClient } from "./secondScreen/client";
import { initBuildAndUpdateBar } from "./ui/updateNotifier";
import { darkConfirm } from "./ui/darkDialogs";
import { maybeSendDailyPing } from "./api";
import { initCommandPalette } from "./ui/commandPalette";

import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

import { open } from "@tauri-apps/plugin-dialog";

import {

  api,

  type FileEntry,
  type PhotoInfo,

  type FolderInfo,

  type RootInfo,

  type ScanProgress,

  type SortMode,

  listCatalogBackups,
  getRestoreAudit,
  type UiState,
} from "./api";

import { Editor } from "./develop/editor";

import { SettingsClipboard, mergePatch } from "./develop/settingsClipboard";

import { editedThumbs } from "./develop/editedThumbs";

import { showContextMenu } from "./library/contextMenu";

import { FilterBar } from "./library/filterBar";

import { CollectionsPanel, KeywordEditor } from "./library/organize";
import { FilmRollsPanel, listFilmRollFiles } from "./library/filmRolls";

import { Marking } from "./library/marks";

import { VirtualGrid } from "./library/grid";
import {
  classifyExternalDropPaths,
  dndStatusExternalReadErr,
  dndStatusNegativeRequiresSingleScan,
  dndStatusSelectedFile,
  dndStatusUnsupportedDrop,
  findCatalogFileByPath,
  getDropOverlayText,
  getParentDir,
  normalizePathForCompare,
} from "./library/dndHelpers";
import type { VirtualCopy } from "./develop/virtualCopiesBar";

import { ScanStatus } from "./library/scanStatus";

import { LibraryTree, type Selection } from "./library/tree";

type Mode = "library" | "develop";

const state = {

  roots: [] as RootInfo[],

  selection: null as Selection | null,

  recursive: true,

  sort: "date" as SortMode,

  mode: "library" as Mode,

  /** Bildene i rutenettet nå (samme rekkefølge) – brukes til piltast-navigasjon i redigering. */

  files: [] as FileEntry[],

  /** Alle bildene i valgt mappe (før filter). */

  allFiles: [] as FileEntry[],

  /** Sist valgte bilde i rutenettet. */

  selectedFile: null as FileEntry | null,

  /** Bilde som skal velges når fillisten er lastet (gjenoppretting ved oppstart). */

  pendingFileId: null as number | null,

  restored: false,

};

/** Skanning pågår – da kan valgt undermappe midlertidig mangle i treet. */

let isScanning = false;

function el<T extends HTMLElement>(id: string): T {

  const node = document.getElementById(id);

  if (!node) throw new Error(`Mangler element #${id}`);

  return node as T;

}

let toastTimer = 0;

function showToast(text: string, isError: boolean): void {
  let toast = document.getElementById("kr19-toast") as HTMLButtonElement | null;

  if (!toast) {
    toast = document.createElement("button");
    toast.id = "kr19-toast";
    toast.type = "button";
    toast.setAttribute("aria-live", isError ? "assertive" : "polite");
    toast.setAttribute("aria-atomic", "true");
    toast.title = t("main.toastClose");

    toast.addEventListener("click", () => {
      toast?.classList.remove("visible");
      window.clearTimeout(toastTimer);
    });

    document.body.append(toast);
  }

  toast.setAttribute("aria-live", isError ? "assertive" : "polite");
  toast.textContent = `${isError ? "⚠" : "✓"} ${text}`;
  toast.classList.toggle("error", isError);
  toast.classList.add("visible");

  window.clearTimeout(toastTimer);

  if (!isError) {
    toastTimer = window.setTimeout(() => {
      toast?.classList.remove("visible");
    }, 3500);
  }
}

function setStatus(text: string, isError = false): void {
  const status = el<HTMLSpanElement>("status");
  status.textContent = text;
  status.title = text;
  status.classList.toggle("error", isError);

  const important =
    isError ||
    /lagret|importert|eksportert|slettet|kopiert|limt inn|oppdatert|angret|gjort om|saved|imported|exported|deleted|copied|pasted|updated|undone|redone|moved|relinked|created/i.test(text);

  if (important) showToast(text, isError);
}

function errorText(err: unknown): string {

  return err instanceof Error ? err.message : String(err);

}

/** Kjører fn høyst én gang per `ms`, men alltid til slutt (etterslep). */

function throttle(fn: () => void, ms: number): () => void {

  let timer = 0;

  let last = 0;

  return () => {

    const wait = last + ms - Date.now();

    if (wait <= 0) {

      last = Date.now();

      fn();

    } else if (!timer) {

      timer = window.setTimeout(() => {

        timer = 0;

        last = Date.now();

        fn();

      }, wait);

    }

  };

}

function debounce(fn: () => void, ms: number): () => void {

  let timer = 0;

  return () => {

    window.clearTimeout(timer);

    timer = window.setTimeout(fn, ms);

  };

}

const selectedRoot = (): RootInfo | undefined =>

  state.roots.find((r) => r.id === state.selection?.rootId);

// ---------- Lagring av visningsvalg ----------

const saveUiState = debounce(() => {

  if (!state.restored) return; // ikke overskriv lagret valg før det er lest inn

  const ui: UiState = {

    rootId: state.selection?.rootId ?? null,

    folder: state.selection?.folder ?? "",

    recursive: state.recursive,

    sort: state.sort,

    fileId: grid.selectedFileId,

  };

  api.setUiState(JSON.stringify(ui)).catch((err) => console.warn("Kunne ikke lagre visningsvalg", err));

}, 500);

async function restoreUiState(): Promise<void> {

  try {

    const json = await api.getUiState();

    if (!json) return;

    const ui = JSON.parse(json) as Partial<UiState>;

    if (typeof ui.recursive === "boolean") state.recursive = ui.recursive;

    if (ui.sort === "date" || ui.sort === "name") state.sort = ui.sort;

    if (typeof ui.rootId === "number") {

      state.selection = { rootId: ui.rootId, folder: typeof ui.folder === "string" ? ui.folder : "" };

    }

    if (typeof ui.fileId === "number") state.pendingFileId = ui.fileId;

  } catch (err) {

    console.warn("Kunne ikke lese visningsvalg", err);

  } finally {

    el<HTMLInputElement>("opt-recursive").checked = state.recursive;

    el<HTMLSelectElement>("opt-sort").value = state.sort;

    state.restored = true;

  }

}

// ---------- Visningskomponenter ----------

const tree = new LibraryTree(

  el("tree"),

  (selection) => {

    state.selection = selection;

    collections.deactivate();
    filmRolls.deactivate();

    filterBar.setScopeAll(false);

    saveUiState();

    if (editor.active) editor.close();

    void refreshFiles(true);

  },

  (root, x, y) => openRootMenu(root, x, y),
  (root, folder, x, y) => openFolderMenu(root, folder, x, y),

);

const grid = new VirtualGrid(el("grid"), {

  onSelect: (file) => {

    state.selectedFile = file;

    el<HTMLButtonElement>("mode-develop").disabled = file === null;

    showInfo(file);

    saveUiState();

  },

  onOpen: (file) => void openSmartFromLibrary(file),

  onSelectionChange: (count) => updateSelectionInfo(count),

});

let secondScreen: SecondScreenClient | null = null;
let syncFilmstrip = (): void => {};

const editor = new Editor(

  {

    view: el("editor-view"),

    stage: el("editor-stage"),

    canvas: el<HTMLCanvasElement>("editor-canvas"),

    loading: el("editor-loading"),

    error: el("editor-error"),

    title: el("editor-title"),

    size: el("editor-size"),

    zoom: el("editor-zoom"),

    back: el<HTMLButtonElement>("editor-back"),

    fit: el<HTMLButtonElement>("editor-fit"),

    zoom100: el<HTMLButtonElement>("editor-100"),

    before: el<HTMLButtonElement>("editor-before"),

    grainTest: el<HTMLButtonElement>("editor-grain-test"),

    panel: el("develop-panel"),

  },

  {

    onClose: () => { setMode("library"); syncFilmstrip(); },

    onStatus: (text, isError) => setStatus(text, isError),

    onNavigate: (direction) => navigate(direction),

    onEditsChanged: (fileId, hasEdit) => {

      const file = state.files.find((f) => f.id === fileId);

      if (file && file.hasEdit !== hasEdit) {

        file.hasEdit = hasEdit;

        syncFilmstrip();

        refreshFilesSoon();

      }

    },

    onPreviewChanged: (file, settings, grainSeed, bypass) => {
      secondScreen?.sendDevelop(file, settings, grainSeed, bypass);
    },

  },

);

editor.setNeighborProvider((file) => {

  const i = state.files.findIndex((f) => f.id === file.id);

  if (i < 0) return [];

  return [state.files[i + 1], state.files[i - 1]].filter((f): f is FileEntry => f !== undefined);

});

const scanStatus = new ScanStatus(

  el("scan-status"),

  el("scan-text"),

  el("scan-bar"),

  el<HTMLButtonElement>("scan-cancel"),

);

const offlineBanner = document.createElement("div");

offlineBanner.className = "offline-banner";

offlineBanner.hidden = true;

offlineBanner.setAttribute("role", "status");

el("grid").before(offlineBanner);

function updateOfflineBanner(): void {

  const root = selectedRoot();

  const offline = root !== undefined && !root.online;

  offlineBanner.hidden = !offline;

  if (offline) {

    offlineBanner.textContent = t("main.offline", { name: root.name });

  }

}

// UI-23.1: presentation-only polish; never modifies image originals.
function ui231Flash(value: string | null): string | null {
  if (!value) return null;
  const v = value.toLowerCase();
  if (v.includes("not fired")) return v.includes("suppressed") ? t("main.flash.suppressed") : t("main.flash.notFired");
  if (v.includes("fired")) return t("main.flash.fired");
  return value;
}
// UI-23.2: Visningsformatering. Originale EXIF-verdier beholdes i backend.
function ui232CompactPath(path: string | null): string | null {
  if (!path) return null;
  const parts = path.replaceAll("/", String.fromCharCode(92)).split(String.fromCharCode(92)).filter(Boolean);
  return parts.slice(-3).join("\\");
}
function ui232WhiteBalance(value: string | null): string | null {
  if (!value) return null;
  const normalized = value.trim().toLowerCase();
  if (normalized === "auto white balance") return t("main.wb.auto");
  if (normalized === "manual white balance") return t("main.wb.manual");
  return value;
}
function ui232Bits(value: string | null): string | null {
  if (!value) return null;
  const bits = value.split(",").map(v => v.trim());
  if (bits.length > 1 && bits.every(v => v !== "" && Number.isInteger(Number(v))) && bits.every(v => v === bits[0])) {
    return t("main.bits", { n: bits[0] });
  }
  return value;
}
let ui23Sequence = 0;
function ui23Group(name: string, pairs: [string, string | null | undefined][], open = false): HTMLDetailsElement {
  const box = document.createElement("details"); box.className = "ui23-group"; box.open = open;
  const heading = document.createElement("summary"); heading.textContent = name; box.append(heading);
  const dl = document.createElement("dl");
  for (const [key, value] of pairs) {
    const dt = document.createElement("dt"); dt.textContent = key;
    const dd = document.createElement("dd"); dd.textContent = value || t("main.na");
    dl.append(dt, dd);
  }
  box.append(dl); return box;
}
function showInfo(file: FileEntry | null): void {
  marking.show(file); keywordEditor.show();
  if (state.mode === "library") {
    secondScreen?.sendLibrary(file);
  }
  const info = el("info"); const seq = ++ui23Sequence;
  if (!file) { info.textContent = t("main.selectPhoto"); return; }
  const loc = intlLocale();
  const date = (ts: number, camera = false) => new Date(ts * 1000).toLocaleString(loc, {
    ...(camera ? { timeZone: "UTC" } : {}), dateStyle: "medium", timeStyle: "short"
  });
  info.replaceChildren(ui23Group(t("main.info.file"), [[t("main.info.fileName"), file.fileName], [t("main.info.folder"), file.folder],
    [t("main.info.res"), file.width && file.height ? `${file.width} × ${file.height}` : null]], true));
  const wait = document.createElement("p"); wait.className = "muted"; wait.textContent = t("main.loadingMeta"); info.append(wait);
  void api.getPhotoInfo(file.id).then((m: PhotoInfo) => {
    if (seq !== ui23Sequence || !info.isConnected) return;
    const sections = [
      ui23Group(t("main.info.file"), [[t("main.info.fileName"), file.fileName], [t("main.info.format"), m.format],
        [t("main.info.size"), m.bytes === null ? null : `${(m.bytes / 1048576).toLocaleString(loc, { maximumFractionDigits: 2 })} MB`],
        [t("main.info.res"), file.width && file.height ? `${file.width} × ${file.height}` : null],
        [t("main.info.folder"), file.folder], [t("main.info.path"), ui232CompactPath(m.path)],
        [t("main.info.taken"), file.capturedAt === null ? null : date(file.capturedAt, true)],
        [t("main.info.modified"), date(file.mtime)]], true),
      ui23Group(t("main.info.cameraGroup"), [[t("main.info.camera"), file.camera], [t("main.info.lens"), m.lens],
        ["ISO", m.iso], [t("main.info.aperture"), m.aperture], [t("main.info.shutter"), m.shutter],
        [t("main.info.focal"), m.focalLength], [t("main.info.ev"), m.exposureBias], [t("main.info.flash"), ui231Flash(m.flash)]], true),
      ui23Group(t("main.info.rawGroup"), [[t("main.info.bitDepth"), ui232Bits(m.bitDepth)], [t("main.info.wb"), ui232WhiteBalance(m.whiteBalance)],
        [t("main.info.colorSpace"), m.colorSpace], [t("main.info.profile"), m.filmSimulation ?? null], [t("main.info.orientation"), m.orientation]]),
      ui23Group(t("main.info.orgGroup"), [[t("main.info.stars"), String(file.rating)],
        [t("main.info.flag"), file.flag === 1 ? t("main.info.flagPick") : file.flag === -1 ? t("main.info.flagReject") : t("main.info.none")],
        [t("main.info.color"), file.label || t("main.info.none")], [t("main.info.keywords"), file.keywords.join(", ")],
        [t("main.info.collections"), m.collections.join(", ")],
        [t("main.info.rolls"), (m.filmRolls ?? []).join(", ")]]),
      ui23Group(t("main.info.editGroup"), [[t("main.info.status"), file.hasEdit ? t("main.info.hasEdit") : t("main.info.noEdit")],
        [t("main.info.sidecar"), file.hasEdit ? t("main.info.sidecarSaved") : null]])
    ];
    const edit = document.createElement("details"); edit.className = "ui23-group";
    const title = document.createElement("summary"); title.textContent = t("main.meta.group"); edit.append(title);
    const form = document.createElement("form"); form.className = "ui23-form";
    const inputs: HTMLInputElement[] = [];
    for (const [label, value, limit] of [[t("main.meta.title"), m.title, 300], [t("main.meta.desc"), m.description, 2000],
      [t("main.meta.photographer"), m.photographer, 300], [t("main.meta.copyright"), m.copyright, 300]] as const) {
      const wrap = document.createElement("label"); wrap.textContent = label;
      const input = document.createElement("input"); input.type = "text"; input.maxLength = limit; input.value = value;
      wrap.append(input); form.append(wrap); inputs.push(input);
    }
    const save = document.createElement("button"); save.type = "submit"; save.textContent = t("main.meta.save");
    const metaActions = document.createElement("div"); metaActions.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin-top:4px";
    const copyMetaBtn = document.createElement("button"); copyMetaBtn.type = "button"; copyMetaBtn.className = "small"; copyMetaBtn.textContent = t("main.meta.copy");
    const pasteMetaBtn = document.createElement("button"); pasteMetaBtn.type = "button"; pasteMetaBtn.className = "small"; pasteMetaBtn.textContent = t("main.meta.paste");
    pasteMetaBtn.disabled = !copiedMetadata;
    const applyAllMetaBtn = document.createElement("button"); applyAllMetaBtn.type = "button"; applyAllMetaBtn.className = "small";
    const selMetaIds = grid.selectedIds();
    applyAllMetaBtn.textContent = t("main.meta.applySel", { n: selMetaIds.length });
    applyAllMetaBtn.hidden = selMetaIds.length <= 1;
    copyMetaBtn.addEventListener("click", () => {
      copiedMetadata = {
        from: file.fileName,
        title: inputs[0].value,
        description: inputs[1].value,
        photographer: inputs[2].value,
        copyright: inputs[3].value,
      };
      pasteMetaBtn.disabled = false;
      setStatus(t("main.meta.copied", { name: file.fileName }));
    });
    pasteMetaBtn.addEventListener("click", () => {
      if (!copiedMetadata) return;
      inputs[0].value = copiedMetadata.title;
      inputs[1].value = copiedMetadata.description;
      inputs[2].value = copiedMetadata.photographer;
      inputs[3].value = copiedMetadata.copyright;
      setStatus(t("main.meta.pasted", { name: copiedMetadata.from }));
    });
    applyAllMetaBtn.addEventListener("click", async () => {
      const ids = grid.selectedIds();
      if (!ids.length) return;
      applyAllMetaBtn.disabled = true;
      try {
        await applyMetadataToFiles(ids, {
          title: inputs[0].value,
          description: inputs[1].value,
          photographer: inputs[2].value,
          copyright: inputs[3].value,
        });
      } finally {
        applyAllMetaBtn.disabled = false;
      }
    });
    metaActions.append(save, copyMetaBtn, pasteMetaBtn, applyAllMetaBtn);
    form.append(metaActions);
    form.addEventListener("submit", async event => {
      event.preventDefault(); save.disabled = true;
      try { await api.savePhotoMetadata(file.id, inputs[0].value, inputs[1].value, inputs[2].value, inputs[3].value);
        setStatus(t("main.meta.saved")); }
      catch (err) { setStatus(t("main.meta.saveErr", { err: errorText(err) }), true); }
      finally { save.disabled = false; }
    });
    edit.append(form); sections.splice(3, 0, edit); info.replaceChildren(...sections);
    if (m.path) {
      const fileDetails = sections[0];
      const button = document.createElement("button");
      button.type = "button";
      button.className = "ui231-copy-path";
      button.textContent = t("main.meta.copyPath");
      button.title = m.path;
      button.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(m.path!);
          setStatus(t("main.meta.pathCopied"));
        } catch (err) {
          setStatus(t("main.meta.pathErr", { err: errorText(err) }), true);
        }
      });
      fileDetails.append(button);
    }
  }).catch(err => { if (seq === ui23Sequence) wait.textContent = t("main.metaErr", { err: errorText(err) }); });
}
// ---------- Modus: bibliotek ↔ redigering ----------

let forceWelcome = false;

function setMode(mode: Mode): void {

  state.mode = mode;

  const develop = mode === "develop";

  const empty = forceWelcome || state.roots.length === 0;

  el("library-view").hidden = develop || empty;

  el("welcome").hidden = develop || !empty;

  el("develop-panel").hidden = !develop;

  el("develop-hint").hidden = develop;

  const lib = el<HTMLButtonElement>("mode-library");
  const dev = el<HTMLButtonElement>("mode-develop");
  const neg = document.getElementById("mode-negative") as HTMLButtonElement | null;
  const lay = document.getElementById("mode-layout") as HTMLButtonElement | null;
  const negOpen = document.body.classList.contains("kr-negative-mode");
  const layOpen = document.body.classList.contains("kr-layout-mode");
  lib.classList.toggle("active", !develop && !negOpen && !layOpen);
  dev.classList.toggle("active", develop && !negOpen && !layOpen);
  neg?.classList.toggle("active", negOpen && !layOpen);
  lay?.classList.toggle("active", layOpen);
  lib.setAttribute("aria-pressed", String(!develop && !negOpen && !layOpen));
  dev.setAttribute("aria-pressed", String(develop && !negOpen && !layOpen));
  neg?.setAttribute("aria-pressed", String(negOpen && !layOpen));
  lay?.setAttribute("aria-pressed", String(layOpen));

  if (!develop) {

    if (filterDirty) applyFilter(false);

    showInfo(state.selectedFile);

    syncFilmstrip();

    el("grid").focus({ preventScroll: true });

  }

}

function createLazy<T>(loader: () => Promise<T>): () => Promise<T> {
  let promise: Promise<T> | null = null;
  return () => {
    if (!promise) {
      promise = loader().catch((err) => {
        promise = null;
        throw err;
      });
    }
    return promise;
  };
}

let negativeLoaded = false;
let negativeConverterMod: typeof import("./negative/negativeConverter") | null = null;

const loadNegativeConverter = createLazy(async () => {
  const mod = await import("./negative/negativeConverter");
  negativeLoaded = true;
  negativeConverterMod = mod;
  return mod;
});

function openNegativeConverterLazy(...args: Parameters<typeof import("./negative/negativeConverter").openNegativeConverter>): void {
  void loadNegativeConverter().then((mod) => mod.openNegativeConverter(...args));
}

function closeNegativeConverterLazy(): void {
  if (!negativeLoaded || !negativeConverterMod) return;
  negativeConverterMod.closeNegativeConverter();
}

function flushOpenNegativeSidecarLazy(): Promise<void> {
  if (!negativeLoaded || !negativeConverterMod) return Promise.resolve();
  return negativeConverterMod.flushOpenNegativeSidecar();
}

async function syncNegativeRollAndOpen(
  ...args: Parameters<typeof import("./negative/negativeConverter").openNegativeConverter>
): Promise<void> {
  const entries = (state.files.length ? state.files : state.allFiles)
    .slice(0, 500)
    .map((f) => ({ id: f.id, fileName: f.fileName, thumb: thumbUrl(f) }));
  const [{ setNegativeRoll }, { openNegativeConverter }] = await Promise.all([
    import("./negative/negativeRoll"),
    loadNegativeConverter(),
  ]);
  setNegativeRoll(entries);
  openNegativeConverter(...args);
}

const openHelpDialogLazy = (initialSection?: string): void => {
  void import("./ui/helpDialog").then(({ openHelpDialog }) => openHelpDialog(initialSection));
};

const openShortcutHelpLazy = (): void => {
  void import("./ui/shortcutHelp").then(({ openShortcutHelp }) => openShortcutHelp());
};

const openOnboardingTourLazy = (
  onOpenHelp: () => void = () => openHelpDialogLazy(),
  onOpenFeedback: () => void = () => openHelpDialogLazy("feedback"),
): void => {
  void import("./ui/onboardingTour").then(({ openOnboardingTour }) => openOnboardingTour(onOpenHelp, onOpenFeedback));
};

const openSetupWizardLazy = (): void => {
  void import("./ui/setupWizard").then(({ openSetupWizard }) => openSetupWizard(() => void refreshAll(true)));
};

registerHelpDialog(openHelpDialogLazy);
registerOnboardingTour(openOnboardingTourLazy);

function isOnboardingDismissedLocal(): boolean {
  try {
    return localStorage.getItem("kornrom.onboarding.dismissed.v1") === "1";
  } catch {
    return false;
  }
}

function isSetupWizardDoneLocal(): boolean {
  try {
    return localStorage.getItem("kornrom.setupDone.v1") === "1";
  } catch {
    return true;
  }
}

function initLazyHelpButton(): void {
  if (document.getElementById("kr-help-btn")) return;
  const btn = document.createElement("button");
  btn.id = "kr-help-btn";
  btn.type = "button";
  btn.dataset.i18n = "help.btn";
  btn.dataset.i18nTitle = "help.btnTip";
  btn.textContent = t("help.btn");
  btn.title = t("help.btnTip");
  btn.addEventListener("click", () => openHelpDialogLazy());

  const fbBtn = document.createElement("button");
  fbBtn.id = "kr-feedback-btn";
  fbBtn.type = "button";
  fbBtn.dataset.i18n = "feedback.shortBtn";
  fbBtn.textContent = t("feedback.shortBtn");
  fbBtn.title = t("welcome.feedbackBtn");
  fbBtn.addEventListener("click", () => openHelpDialogLazy("feedback"));

  const mount = (): void => {
    if (btn.isConnected) return;
    const panelButtons = document.getElementById("kr13-panel-buttons");
    if (panelButtons) {
      panelButtons.prepend(fbBtn);
      panelButtons.prepend(btn);
      return;
    }
    document.querySelector(".topbar")?.append(btn, fbBtn);
  };
  mount();
  queueMicrotask(mount);
}

function createLazyHelpBadge(section: string | (() => string), titleText?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "kr-help-ctx-btn";
  b.dataset.krTb = "1";
  b.textContent = "?";
  const tip = titleText ?? t("help.ctxTip");
  b.title = tip;
  b.setAttribute("aria-label", tip);
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    openHelpDialogLazy(typeof section === "function" ? section() : section);
  });
  return b;
}

const openMapDialogLazy = (): void => {
  void import("./library/mapView").then(({ openMapDialog }) => openMapDialog({
    selectedIds: () => grid.selectedIds(),
    onOpenPhoto: openPhotoById,
  }));
};

const openFacesDialogLazy = (): void => {
  void import("./library/facesView").then(({ openFacesDialog }) => openFacesDialog({
    selectedIds: () => grid.selectedIds(),
    folderIds: () => state.files.map((f) => f.id),
    onOpenPhoto: openPhotoById,
  }));
};

let photoImportInitPromise: Promise<void> | null = null;
let photoImportStub: HTMLButtonElement | null = null;

function initLazyPhotoImportDialog(): void {
  if (document.getElementById("kr22-import-open") || photoImportStub) return;
  const add = document.getElementById("add-root");
  if (!add?.parentElement) return;
  const stub = document.createElement("button");
  stub.type = "button";
  stub.className = "small";
  stub.textContent = t("import.open");
  stub.addEventListener("click", () => { void openPhotoImportLazy(); });
  add.insertAdjacentElement("afterend", stub);
  photoImportStub = stub;
}

async function openPhotoImportLazy(): Promise<void> {
  if (!photoImportInitPromise) {
    photoImportStub?.remove();
    photoImportStub = null;
    photoImportInitPromise = import("./import/photoImportDialog")
      .then(({ initPhotoImportDialog }) => {
        initPhotoImportDialog(async (path) => { await api.addLibraryRoots([path]); });
      })
      .catch((err) => {
        photoImportInitPromise = null;
        initLazyPhotoImportDialog();
        throw err;
      });
  }
  await photoImportInitPromise;
  document.getElementById("kr22-import-open")?.click();
}

function initLazySettingsDialog(): { open: (tab?: "paths" | "backup" | "editor" | "lightroom") => void } {
  const existing = document.getElementById("kr-settings-open");
  if (existing) return { open: () => existing.click() };

  const trigger = document.createElement("button");
  trigger.id = "kr-settings-open";
  trigger.type = "button";
  trigger.className = "kr-settings-btn";
  trigger.title = `${t("settings.title")} (Ctrl+,)`;
  trigger.setAttribute("aria-label", t("settings.title"));
  trigger.textContent = t("settings.button");
  document.querySelector(".topbar")?.append(trigger);

  let realCtrl: { open: (tab?: "paths" | "backup" | "editor" | "lightroom") => void } | null = null;
  let pendingPromise: Promise<{ open: (tab?: "paths" | "backup" | "editor" | "lightroom") => void }> | null = null;

  const ensureLoaded = (): Promise<{ open: (tab?: "paths" | "backup" | "editor" | "lightroom") => void }> => {
    if (realCtrl) return Promise.resolve(realCtrl);
    if (!pendingPromise) {
      const parent = trigger.parentElement;
      const next = trigger.nextSibling;
      trigger.remove();
      pendingPromise = import("./ui/settingsDialog")
        .then(({ initSettingsDialog }) => {
          realCtrl = initSettingsDialog(setStatus);
          const realTrigger = document.getElementById("kr-settings-open");
          if (parent && realTrigger) parent.insertBefore(realTrigger, next);
          return realCtrl;
        })
        .catch((err) => {
          if (parent && !document.getElementById("kr-settings-open")) parent.insertBefore(trigger, next);
          pendingPromise = null;
          throw err;
        });
    }
    return pendingPromise;
  };

  const openSettings = (tab?: "paths" | "backup" | "editor" | "lightroom"): void => {
    if (realCtrl) {
      realCtrl.open(tab);
      return;
    }
    void ensureLoaded().then((ctrl) => ctrl.open(tab));
  };

  trigger.addEventListener("click", () => openSettings());
  document.addEventListener("keydown", (ev) => {
    if (realCtrl) return;
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key === ",") {
      if (document.querySelector("dialog[open]")) return;
      ev.preventDefault();
      openSettings();
    }
  });

  return { open: openSettings };
}

async function openSmartFromLibrary(file: FileEntry): Promise<void> {
  if (!file.virtualCopyId && isNegativeOrScanCandidate(file.fileName)) {
    const negState = await negativeStatus(file, state.files.map((f) => f.fileName));
    if (negState === "ready" || negState === "exported") {
      void syncNegativeRollAndOpen({ fileId: file.id, fileName: file.fileName });
      setStatus(t("main.openedNeg", { name: file.fileName }));
      return;
    }
  }
  openEditor(file);
}

function openEditor(file: FileEntry): void {

  if (!selectedRoot()?.online) {

    setStatus(t("main.folderOffline"), true);

    return;

  }

  document.body.classList.remove("kr-negative-mode", "kr-layout-mode");

  setMode("develop");

  showInfo(file);

  editor.open(file);

  syncFilmstrip();

}

function openPhotoById(id: number): void {
  const f = state.files.find((x) => x.id === id) ?? state.allFiles.find((x) => x.id === id);
  if (f) openEditor(f);
}

function navigate(direction: 1 | -1): void {

  const current = editor.currentFile;

  if (!current) return;

  const index = state.files.findIndex((f) => f.id === current.id && f.virtualCopyId === current.virtualCopyId);

  const next = index < 0 ? undefined : state.files[index + direction];

  if (!next) {

    setStatus(direction > 0 ? t("main.lastPhoto") : t("main.firstPhoto"));

    return;

  }

  grid.selectById(next.id); // holder rutenett, infopanel og lagret valg i synk

  showInfo(next);

  editor.open(next);

  syncFilmstrip();

}

const refreshFilesSoon = throttle(() => void refreshFiles(false), 800);

// Trinn 13: redigerte miniatyrer – tegn rutenettet på nytt når nye er klare.

const redrawGridSoon = throttle(() => grid.setFiles(state.files, false), 300);

editedThumbs.configure({

  paused: () => state.mode === "develop",

  onUpdated: () => redrawGridSoon(),

});

// ---------- Trinn 12: flervalg og eksport av mange bilder ----------

/** Valgte bilder i rutenettet (i visningsrekkefølge). */

function selectedFiles(): FileEntry[] {

  const ids = new Set(grid.selectedIds());

  return state.files.filter((f) => ids.has(f.id));

}

const batchExportButton = document.createElement("button");

batchExportButton.type = "button";

batchExportButton.className = "small";

batchExportButton.dataset.tbGroup = "primary";

batchExportButton.textContent = t("main.export");

batchExportButton.title = t("main.exportTip");

batchExportButton.disabled = true;

el("library-view").querySelector(".toolbar")?.append(batchExportButton);

const batchPrintButton = document.createElement("button");
batchPrintButton.type = "button";
batchPrintButton.className = "small";
batchPrintButton.dataset.tbGroup = "primary";
batchPrintButton.textContent = t("editor.print");
batchPrintButton.title = t("editor.printTip");
batchPrintButton.disabled = true;
el("library-view").querySelector(".toolbar")?.append(batchPrintButton);

function updateSelectionInfo(count: number): void {

  keywordEditor.show();

  batchExportButton.disabled = count === 0;
  batchPrintButton.disabled = count === 0;

  batchExportButton.textContent = count > 1 ? t("main.exportMany", { n: count.toLocaleString(intlLocale()) }) : t("main.export");

  if (count > 1) {

    setStatus(t("main.selHint", { n: count.toLocaleString(intlLocale()) }));

  }

}

// ---------- Trinn 15: angre / gjør om ----------

const undoButton = document.createElement("button");

undoButton.type = "button";

undoButton.className = "small";

undoButton.textContent = t("main.undo");

undoButton.title = t("main.undoTip");

const redoButton = document.createElement("button");

redoButton.type = "button";

redoButton.className = "small";

redoButton.textContent = t("main.redo");

redoButton.title = t("main.redoTip");

undoButton.addEventListener("click", () => editor.undo());

redoButton.addEventListener("click", () => editor.redo());

el("editor-back").after(undoButton, redoButton);

editor.setHistoryListener((canUndo, canRedo) => {

  undoButton.disabled = !canUndo;

  redoButton.disabled = !canRedo;

});

function handleUndoKey(ev: KeyboardEvent): void {

  if (state.mode !== "develop" || !(ev.ctrlKey || ev.metaKey) || ev.altKey) return;

  if (document.querySelector("dialog[open]")) return;

  const t = ev.target;

  if (t instanceof HTMLTextAreaElement) return;

  if (t instanceof HTMLInputElement && !["range", "checkbox", "radio", "button"].includes(t.type)) return;

  const key = ev.key.toLowerCase();

  if (key === "z" && !ev.shiftKey) {

    ev.preventDefault();

    editor.undo();

  } else if ((key === "z" && ev.shiftKey) || (key === "y" && !ev.shiftKey)) {

    ev.preventDefault();

    editor.redo();

  }

}

// ---------- Trinn 14: kopier og lim inn innstillinger ----------

function fileInstances(id: number): FileEntry[] {
  const out: FileEntry[] = [];
  for (let i = 0; i < state.allFiles.length; i++) {
    const f = state.allFiles[i]!;
    if (f.id === id) out.push(f);
  }
  if (state.files !== state.allFiles) {
    for (let i = 0; i < state.files.length; i++) {
      const f = state.files[i]!;
      if (f.id === id) out.push(f);
    }
  }
  return out;
}

function syncFileMarks(file: { id: number; rating: number; flag: number; label: string }): void {
  for (let i = 0; i < state.allFiles.length; i++) {
    const f = state.allFiles[i]!;
    if (f.id === file.id) { f.rating = file.rating; f.flag = file.flag; f.label = file.label; }
  }
  if (state.files !== state.allFiles) {
    for (let i = 0; i < state.files.length; i++) {
      const f = state.files[i]!;
      if (f.id === file.id) { f.rating = file.rating; f.flag = file.flag; f.label = file.label; }
    }
  }
}

const settingsClipboard = new SettingsClipboard({

  mode: () => state.mode,

  source: () => (state.mode === "develop" ? editor.currentFile : state.selectedFile),

  targets: () => selectedFiles(),

  editorSettings: () => editor.editableSettings,

  editorSize: () => editor.previewSize,

  applyToEditor: (patch) => {

    const current = editor.editableSettings;

    if (!current) return false;

    return editor.applyPastedSettings(mergePatch(current, patch, editor.previewSize));

  },

  instances: (id) => fileInstances(id),

  changed: () => { grid.setFiles(state.files, false); syncFilmstrip(); },

  status: (text, isError) => setStatus(text, isError),

});

const copyButton = document.createElement("button");

copyButton.type = "button";

copyButton.className = "small";

copyButton.dataset.tbGroup = "batch";

copyButton.textContent = t("main.copyBtn");

copyButton.title = t("main.copyTip");

const pasteButton = document.createElement("button");

pasteButton.type = "button";

pasteButton.className = "small";

pasteButton.dataset.tbGroup = "batch";

pasteButton.textContent = t("main.pasteBtn");

pasteButton.title = t("main.pasteTip");

copyButton.addEventListener("click", () => void settingsClipboard.copy());

pasteButton.addEventListener("click", () => void settingsClipboard.paste());

el("library-view").querySelector(".toolbar")?.append(copyButton, pasteButton);

// ---------- Trinn 24: nøkkelord og samlinger ----------

const keywordEditor = new KeywordEditor(el("info"), {

  targets: () => {

    if (state.mode === "develop") return editor.currentFile ? [editor.currentFile] : [];

    const sel = selectedFiles();

    return sel.length > 0 ? sel : state.selectedFile ? [state.selectedFile] : [];

  },

  instances: (id) => fileInstances(id),

  changed: () => {

    if (filterBar.isActive()) applyFilter(false);

    else grid.setFiles(state.files, false);

  },

  status: (text, isError) => setStatus(text, isError),

});

const collections = new CollectionsPanel(el("tree"), {

  selected: () => selectedFiles(),

  onActivate: () => {

    filmRolls.deactivate();

    filterBar.setScopeAll(false);

    if (editor.active) editor.close();

    void refreshFiles(true);

  },

  onContentChanged: () => void refreshFiles(false),

  status: (text, isError) => setStatus(text, isError),

});

const filmRolls = new FilmRollsPanel(el("tree"), {
  selected: () => selectedFiles(),
  onActivate: () => {
    collections.deactivate();
    filterBar.setScopeAll(false);
    if (editor.active) editor.close();
    void refreshFiles(true);
  },
  onContentChanged: () => void refreshFiles(false),
  status: (text, isError) => setStatus(text, isError),
});
filmRolls.mountBanner(el("grid"));

// ---------- Trinn 11: filter og merking ----------

/** Merking endret i redigering mens et filter er aktivt – filtrer på nytt ved retur til biblioteket. */

let filterDirty = false;

const filterBar = new FilterBar(

  el("library-view").querySelector<HTMLElement>(".toolbar") ?? el("grid"),

  () => applyFilter(true),

  () => {

    // Trinn 25: «Hele biblioteket» slått av/på – hent listen på nytt.

    if (editor.active) editor.close();

    void refreshFiles(true);

  },

);

function updateCount(): void {

  const fmt = (n: number): string => n.toLocaleString(intlLocale());

  const total = state.allFiles.length;

  const shown = state.files.length;

  el("view-count").textContent = shown === total ? t("main.countAll", { n: fmt(total) }) : t("main.countFiltered", { shown: fmt(shown), total: fmt(total) });

}

// UI6B-GRID-PAIRING: UI toggle affects only the grid; state.files remains untouched.
let groupRawJpeg = false;
function canGroupRawJpeg(): boolean {
  return groupRawJpeg && !filterBar.scopeAll && collections.activeId === null && filmRolls.activeId === null &&
    state.selection !== null && !filterBar.isActive();
}
const pairToggle = document.createElement("button");
pairToggle.type = "button";
pairToggle.className = "small kr-pair-toggle";
pairToggle.dataset.tbGroup = "org";
pairToggle.textContent = t("main.pairOff");
pairToggle.title = t("main.pairTip");
pairToggle.setAttribute("aria-pressed", "false");
const virtualCopiesByFile = new Map<number, VirtualCopy[]>();

function expandWithVirtualCopies(list: FileEntry[]): FileEntry[] {
  if (virtualCopiesByFile.size === 0) return list;
  const out: FileEntry[] = [];
  for (const f of list) {
    out.push(f);
    const copies = virtualCopiesByFile.get(f.id);
    if (copies) {
      for (const c of copies) {
        out.push({ ...f, virtualCopyId: c.id, virtualCopyName: c.name, hasEdit: true });
      }
    }
  }
  return out;
}

async function refreshVirtualCopiesMap(): Promise<void> {
  try {
    const all = await invoke<VirtualCopy[]>("list_all_virtual_copies");
    virtualCopiesByFile.clear();
    for (const c of all) {
      const arr = virtualCopiesByFile.get(c.fileId);
      if (arr) arr.push(c);
      else virtualCopiesByFile.set(c.fileId, [c]);
    }
  } catch {
    /* stille */
  }
}

async function createVirtualCopiesForSelected(): Promise<void> {
  const ids = grid.selectedIds();
  if (ids.length === 0) {
    setStatus(t("main.vcSelectFirst"));
    return;
  }
  try {
    const created = await invoke<VirtualCopy[]>("create_virtual_copies_bulk", {
      fileIds: ids,
      namePrefix: t("vc.defaultPrefix"),
    });
    await refreshVirtualCopiesMap();
    state.files = expandWithVirtualCopies(filterBar.apply(state.allFiles));
    grid.setFiles(state.files, false);
    syncFilmstrip();
    setStatus(
      created.length === 1
        ? t("main.vcCreatedOne")
        : t("main.vcCreatedMany", { n: created.length }),
    );
  } catch (err) {
    setStatus(t("main.vcCreateErr", { err: errorText(err) }), true);
  }
}

const vcButton = document.createElement("button");
vcButton.type = "button";
vcButton.className = "small";
vcButton.dataset.tbGroup = "org";
vcButton.textContent = t("main.vcBtn");
vcButton.title = t("main.vcTip");
vcButton.addEventListener("click", () => void createVirtualCopiesForSelected());
el("library-view").querySelector(".toolbar")?.append(vcButton);

window.addEventListener("kornrom:virtual-copies-changed", () => {
  void refreshVirtualCopiesMap().then(() => {
    state.files = expandWithVirtualCopies(filterBar.apply(state.allFiles));
    grid.setFiles(state.files, false);
    syncFilmstrip();
  });
});

type CopiedMetadata = { from: string; title: string; description: string; photographer: string; copyright: string };
let copiedMetadata: CopiedMetadata | null = null;

async function copyMetadataFromFile(file: FileEntry): Promise<void> {
  try {
    const m = await api.getPhotoInfo(file.id);
    copiedMetadata = {
      from: file.fileName,
      title: m.title,
      description: m.description,
      photographer: m.photographer,
      copyright: m.copyright,
    };
    setStatus(t("main.meta.copied", { name: file.fileName }));
  } catch (err) {
    setStatus(t("main.meta.readErr", { name: file.fileName, err: errorText(err) }), true);
  }
}

async function applyMetadataToFiles(
  ids: number[],
  meta: { title: string; description: string; photographer: string; copyright: string },
): Promise<void> {
  const uniqueIds = [...new Set(ids)];
  if (!uniqueIds.length) {
    setStatus(t("main.meta.selectOne"), true);
    return;
  }
  let ok = 0;
  let failed = 0;
  for (const id of uniqueIds) {
    try {
      await api.savePhotoMetadata(id, meta.title, meta.description, meta.photographer, meta.copyright);
      ok++;
    } catch {
      failed++;
    }
  }
  if (failed > 0) setStatus(t("main.meta.bulkFail", { ok, failed }), true);
  else setStatus(ok === 1 ? t("main.meta.bulkOkOne") : t("main.meta.bulkOkMany", { ok }));
}

let openPrintForFile: (file: FileEntry) => Promise<void> = async () => {};

el("grid").addEventListener("contextmenu", (ev) => {
  const cell = (ev.target as HTMLElement).closest<HTMLElement>(".cell");
  if (!cell?.dataset.index) return;
  const idx = Number(cell.dataset.index);
  const target = grid.ensureSelectedForContextMenu(idx);
  if (!target) return;
  ev.preventDefault();
  const selEntries = grid.selectedEntries();
  const selIds = grid.selectedIds();
  const selCount = selIds.length;
  const items: Array<{ label: string; disabled?: boolean; action: () => void }> = [];
  items.push({
    label: t("main.ctx.copySettings"),
    action: () => void settingsClipboard.copyFrom(target),
  });
  if (settingsClipboard.hasClip) {
    items.push({
      label: selCount <= 1
        ? t("main.ctx.pasteFrom", { name: settingsClipboard.clipFrom })
        : t("main.ctx.pasteMany", { n: selCount }),
      action: () => void settingsClipboard.pasteTo(selEntries),
    });
  }
  items.push({
    label: t("main.ctx.copyMeta"),
    action: () => void copyMetadataFromFile(target),
  });
  if (copiedMetadata) {
    items.push({
      label: selCount <= 1
        ? t("main.ctx.pasteMetaFrom", { name: copiedMetadata.from })
        : t("main.ctx.pasteMetaMany", { n: selCount }),
      action: () => void applyMetadataToFiles(selIds, copiedMetadata!),
    });
  }
  if (selCount > 0) {
    items.push({
      label: selCount === 1 ? t("main.ctx.vcOne") : t("main.ctx.vcMany", { n: selCount }),
      action: () => void createVirtualCopiesForSelected(),
    });
  }
  if (target.virtualCopyId !== undefined) {
    const vcId = target.virtualCopyId;
    const vcName = target.virtualCopyName ?? t("vc.defaultPrefix");
    items.push({
      label: t("main.ctx.vcDelete", { name: vcName }),
      action: () => {
        void darkConfirm(
          t("vc.deleteTitle"),
          t("vc.deleteMsg", { name: vcName }),
          { danger: true, confirmLabel: t("vc.deleteOk"), cancelLabel: t("action.cancel") },
        ).then(async (ok) => {
          if (!ok) return;
          try {
            await invoke("delete_virtual_copy", { id: vcId });
            await refreshVirtualCopiesMap();
            state.files = expandWithVirtualCopies(filterBar.apply(state.allFiles));
            grid.setFiles(state.files, false);
            setStatus(t("vc.deleted", { name: vcName }));
          } catch (err) {
            setStatus(t("vc.deleteErr", { err: errorText(err) }), true);
          }
        });
      },
    });
  } else if (selEntries.length <= 1) {
    items.push({ label: t("main.ctx.openEdit"), action: () => openEditor(target) });
    items.push({ label: t("editor.print"), action: () => { void openPrintForFile(target); } });
    items.push({
      label: t("main.ctx.openNeg"),
      action: () => {
        void syncNegativeRollAndOpen({ fileId: target.id, fileName: target.fileName });
      },
    });
    items.push({
      label: t("main.root.reveal"),
      action: () => {
        api.revealFile(target.id).catch((err) => setStatus(errorText(err), true));
      },
    });
  }
  if (items.length > 0) showContextMenu(ev.clientX, ev.clientY, items);
});

pairToggle.addEventListener("click", () => {
  groupRawJpeg = !groupRawJpeg;
  pairToggle.textContent = groupRawJpeg ? t("main.pairOn") : t("main.pairOff");
  pairToggle.setAttribute("aria-pressed", String(groupRawJpeg));
  grid.setPairingAllowed(canGroupRawJpeg());
  grid.setFiles(state.files, false);
});
el("library-view").querySelector(".toolbar")?.append(pairToggle);

function applyFilter(resetScroll: boolean): void {

  filterDirty = false;

  const selectedId = grid.selectedFileId;

  state.files = expandWithVirtualCopies(filterBar.apply(state.allFiles));
  grid.setPairingAllowed(canGroupRawJpeg()); // UI6B-GRID-PAIRING

  grid.setFiles(state.files, resetScroll);

  if (selectedId !== null && grid.selectionCount <= 1) grid.selectById(selectedId);

  updateCount();

  syncFilmstrip();

}

// Trinn 27: sammenlign valgte bilder side ved side.

let compareViewInstance: CompareView | null = null;
const getCompareView = createLazy(async () => {
  const { CompareView } = await import("./library/compareView");
  compareViewInstance = new CompareView({
    updated: (file) => {
      syncFileMarks(file);
      grid.setFiles(state.files, false);
      showInfo(state.selectedFile);
      syncFilmstrip();
    },
    status: (text, isError) => setStatus(text, isError),
  });
  return compareViewInstance;
});
const openCompareView = (files: readonly FileEntry[]): void => {
  void getCompareView().then((cv) => cv.open(files));
};
const isCompareViewOpen = (): boolean => Boolean(compareViewInstance?.isOpen);

registerComparePeer({
  open: openCompareView,
  updated: (file) => {
    syncFileMarks(file);
    grid.setFiles(state.files, false);
    showInfo(state.selectedFile);
    syncFilmstrip();
  },
  status: (text, isError) => setStatus(text, isError),
});

const compareButton = document.createElement("button");

compareButton.type = "button";

compareButton.className = "small";

compareButton.dataset.tbGroup = "visible";

compareButton.textContent = t("main.compare");

compareButton.title = t("main.compareTip");

compareButton.addEventListener("click", () => openCompareView(selectedFiles()));

el("library-view").querySelector(".toolbar")?.append(compareButton);

let onBackupClosed: (() => void) | null = null;
const getBackupPanel = createLazy<BackupPanel>(async () => {
  const [, { BackupPanel }] = await Promise.all([
    import("./ui/backupPanel.css"),
    import("./ui/backupPanel"),
  ]);
  const panel = new BackupPanel();
  const origClose = panel.close.bind(panel);
  panel.close = () => {
    origClose();
    onBackupClosed?.();
  };
  return panel;
});

// UX-1: Diskret backup-statusprikk i bunnlinjen (klikkbar snarvei til Sikkerhetskopier).
const statusBar = document.querySelector<HTMLElement>(".statusbar");
if (statusBar && !statusBar.querySelector(".kr-backup-pill")) {
  const pill = document.createElement("button");
  pill.type = "button";
  pill.className = "kr-backup-pill";
  pill.textContent = "Backup";
  pill.title = t("main.pill.openTip");
  pill.addEventListener("click", () => { void getBackupPanel().then((p) => p.open()); });
  statusBar.append(pill);
  const refreshBackupPill = async (): Promise<void> => {
    try {
      const [backups, audit] = await Promise.all([listCatalogBackups(), getRestoreAudit()]);
      const hasValid = backups.some((b) => b.valid);
      const ok = hasValid && !audit.requestExists && !audit.stateExists && audit.blockingReasons.length === 0;
      pill.classList.toggle("is-ok", ok);
      pill.classList.toggle("is-warn", !ok);
      pill.textContent = ok
        ? t("main.pill.ok")
        : audit.requestExists
          ? t("main.pill.pending")
          : hasValid
            ? t("main.pill.check")
            : t("main.pill.none");
      pill.title = ok
        ? t("main.pill.okTip", { n: backups.filter((b) => b.valid).length })
        : t("main.pill.checkTip");
    } catch {
      pill.textContent = "Backup";
    }
  };
  void refreshBackupPill();
  // Oppdater statusprikken når backup-panelet lukkes.
  onBackupClosed = () => {
    void refreshBackupPill();
  };
}

// UX-1: Registrer/oppdater lagret PNG-kopi fra Negativlab uten å tvinge full rescan av hele biblioteket.
window.addEventListener("kornrom:negative-copy-saved", (ev: Event) => {
  const registered = Boolean((ev as CustomEvent<{ registered?: boolean }>).detail?.registered);
  if (registered) {
    void refreshFiles(false).then(() => setStatus(t("main.negCopyOk")));
    return;
  }
  const online = state.roots.filter((root) => root.online);
  if (!online.length) return;
  void Promise.allSettled(online.map((root) => api.rescanRoot(root.id))).then((results) => {
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed) setStatus(t("main.negCopyFail", { n: failed }), true);
    else setStatus(t("main.negCopyOk"));
  });
});

// UX-4.4: Direkte bro Negativlab → Rediger.
window.addEventListener("kornrom:open-in-editor", (ev: Event) => {
  const file = (ev as CustomEvent<{ file?: FileEntry }>).detail?.file;
  if (!file) return;
  void refreshFiles(false).finally(() => {
    state.selectedFile = file;
    el<HTMLButtonElement>("mode-develop").disabled = false;
    openEditor(file);
    setStatus(t("main.negOpenedEdit", { name: file.fileName }));
  });
});

const isModalOpen = (): boolean =>
  Boolean(document.querySelector("dialog[open]"));

document.addEventListener("keydown", (ev) => {

  if (state.mode !== "library" || isCompareViewOpen() || isModalOpen() || ev.ctrlKey || ev.metaKey || ev.altKey) return;

  const target = ev.target;

  if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return;

  if (target instanceof HTMLElement && target.isContentEditable) return;

  if (ev.key.toLowerCase() === "c") { ev.preventDefault(); openCompareView(selectedFiles()); }

});

const marking = new Marking(el("info"), {

  target: () => (state.mode === "develop" ? editor.currentFile : state.selectedFile),

  targets: () => (state.mode === "develop" ? (editor.currentFile ? [editor.currentFile] : []) : selectedFiles()),

  mode: () => state.mode,

  instances: (id) => fileInstances(id),

  changed: (file) => onMarked(file),

  status: (text, isError) => setStatus(text, isError),

});

function onMarked(file: FileEntry): void {

  if (state.mode === "develop" || !filterBar.isActive()) {

    if (filterBar.isActive()) filterDirty = true;

    grid.setFiles(state.files, false);

    syncFilmstrip();

    return;

  }

  // Biblioteket med filter: bildet kan falle ut av utvalget – velg da det neste.

  const index = state.files.findIndex((f) => f.id === file.id);

  state.files = expandWithVirtualCopies(filterBar.apply(state.allFiles));
  grid.setPairingAllowed(canGroupRawJpeg()); // UI6B-GRID-PAIRING

  grid.setFiles(state.files, false);

  if (!state.files.some((f) => f.id === file.id)) {

    const next = state.files[Math.min(Math.max(index, 0), state.files.length - 1)];

    if (next) grid.selectById(next.id);

  }

  updateCount();

  syncFilmstrip();

}

// ---------- Hurtigmeny for rotmapper ----------

function openRootMenu(root: RootInfo, x: number, y: number): void {

  showContextMenu(x, y, [

    {

      label: t("main.root.rescan"),

      disabled: !root.online,

      action: () => {

        api

          .rescanRoot(root.id)

          .then(() => setStatus(t("main.root.rescanning", { name: root.name })))

          .catch((err) => setStatus(errorText(err), true));

      },

    },

    {

      label: t("main.root.includeSub"),

      checked: root.includeSubfolders,

      action: () => void toggleSubfolders(root),

    },

    {

      label: t("main.root.reveal"),

      disabled: !root.online,

      action: () => {

        api.revealRoot(root.id).catch((err) => setStatus(errorText(err), true));

      },

    },

    {

      label: t("main.root.relink"),

      action: () => {
        void (async () => {
          const picked = await open({ directory: true, multiple: false, title: t("main.root.relinkPick", { name: root.name }) });
          if (typeof picked !== "string") return;
          try {
            const count = await relinkRootFolder(root.id, picked);
            setStatus(t("main.root.relinkOk", { name: root.name, n: count }));
            await refreshAll(false);
          } catch (err) {
            setStatus(t("main.root.relinkErr", { err: errorText(err) }), true);
          }
        })();
      },

    },

    "separator",

    { label: t("main.root.remove"), danger: true, action: () => void removeRoot(root) },

  ]);

}

function openFolderMenu(root: RootInfo, folder: string, x: number, y: number): void {
  const folderName = folder.split("/").pop() || folder;
  showContextMenu(x, y, [
    {
      label: t("main.root.reveal"),
      disabled: !root.online,
      action: () => {
        api.revealFolder(root.id, folder).catch((err) => setStatus(errorText(err), true));
      },
    },
    {
      label: t("main.folder.move", { name: folderName }),
      disabled: !root.online,
      action: () => {
        void (async () => {
          const parent = await open({ directory: true, multiple: false, title: t("main.folder.movePick", { name: folderName }) });
          if (typeof parent !== "string") return;
          try {
            const res = await moveFolder(root.id, folder, parent);
            const skipNote = res.skipped.length ? t("main.folder.moveSkipped", { n: res.skipped.length }) : "";
            setStatus(t("main.folder.moveOk", { files: res.updatedFiles, sidecars: res.movedSidecars, dest: res.newFolder || parent, skip: skipNote }));
            state.selection = { rootId: res.newRootId, folder: res.newFolder };
            saveUiState();
            await refreshAll(true);
          } catch (err) {
            setStatus(t("main.folder.moveErr", { err: errorText(err) }), true);
          }
        })();
      },
    },
    {
      label: t("main.folder.relink"),
      action: () => {
        void (async () => {
          const target = await open({ directory: true, multiple: false, title: t("main.folder.relinkPick", { folder }) });
          if (typeof target !== "string") return;
          try {
            const res = await relinkSubfolder(root.id, folder, target);
            const skipNote = res.skipped.length ? t("main.folder.relinkConflicts", { n: res.skipped.length }) : "";
            setStatus(t("main.folder.relinkOk", { files: res.updatedFiles, dest: res.newFolder || target, skip: skipNote }));
            state.selection = { rootId: res.newRootId, folder: res.newFolder };
            saveUiState();
            await refreshAll(true);
          } catch (err) {
            setStatus(t("main.folder.relinkErr", { err: errorText(err) }), true);
          }
        })();
      },
    },
  ]);
}

async function toggleSubfolders(root: RootInfo): Promise<void> {

  const include = !root.includeSubfolders;

  if (!include) {

    const ok = await darkConfirm(
      t("main.sub.removeTitle"),
      t("main.sub.removeMsg", { name: root.name }),
      { danger: true, confirmLabel: t("main.sub.continue"), cancelLabel: t("action.cancel") },
    );

    if (!ok) return;

  }

  try {

    await api.setRootSubfolders(root.id, include);

    if (!include && state.selection?.rootId === root.id) state.selection = { rootId: root.id, folder: "" };

    setStatus(include ? t("main.sub.on", { name: root.name }) : t("main.sub.off", { name: root.name }));

    await refreshAll(true);

  } catch (err) {

    setStatus(errorText(err), true);

  }

}

async function removeRoot(root: RootInfo): Promise<void> {

  const ok = await darkConfirm(
    t("main.root.removeTitle"),
    t("main.root.removeMsg", { name: root.name, path: root.path }),
    { danger: true, confirmLabel: t("main.root.removeOk"), cancelLabel: t("action.cancel") },
  );

  if (!ok) return;

  try {

    await api.removeLibraryRoot(root.id);

    if (state.selection?.rootId === root.id) {

      state.selection = null;

      if (editor.active) editor.close();

    }

    setStatus(t("main.root.removed", { name: root.name }));

    await refreshAll(true);

    saveUiState();

  } catch (err) {

    setStatus(t("main.root.removeErr", { err: errorText(err) }), true);

  }

}

// ---------- Data ----------

let refreshLibrarySeq = 0;
async function refreshLibrary(): Promise<void> {
  const seq = ++refreshLibrarySeq;

  const roots = await api.libraryOverview();
  if (seq !== refreshLibrarySeq) return;

  state.roots = roots;

  const develop = state.mode === "develop";

  const showEmpty = forceWelcome || roots.length === 0;
  el("welcome").hidden = develop || !showEmpty;

  el("library-view").hidden = develop || showEmpty;

  const entries = await Promise.all(

    roots.map(async (r): Promise<[number, FolderInfo[]]> => [r.id, await api.listFolders(r.id)]),

  );
  if (seq !== refreshLibrarySeq) return;

  tree.setData(roots, new Map(entries));

  // Valgt mappe kan være fjernet (eller ikke skannet ennå) – fall tilbake til rotmappen/første rot.

  const sel = state.selection;

  if (sel && !roots.some((r) => r.id === sel.rootId)) state.selection = null;

  else if (sel && sel.folder && !tree.hasFolder(sel.rootId, sel.folder) && !isScanning) {

    state.selection = { rootId: sel.rootId, folder: "" };

  }

  const first = roots[0];

  if (!state.selection && first) state.selection = { rootId: first.id, folder: "" };

  tree.setSelected(state.selection);

  updateOfflineBanner();

}

let refreshFilesSeq = 0;
async function refreshFiles(resetScroll: boolean): Promise<void> {
  const seq = ++refreshFilesSeq;

  const sel = state.selection;

  updateOfflineBanner();

  if (!sel) {

    state.files = [];

    state.allFiles = [];

    grid.setFiles([], true);

    return;

  }

  try {

    const files = filterBar.scopeAll

      ? await api.listAllFiles()

      : collections.activeId !== null

        ? await api.listCollectionFiles(collections.activeId, state.sort)

        : filmRolls.activeId !== null
          ? await listFilmRollFiles(filmRolls.activeId, state.sort)
          : await api.listFiles(sel.rootId, sel.folder, state.recursive, state.sort);
    if (seq !== refreshFilesSeq) return;

    state.allFiles = files;

    void editedThumbs.ensure(files);

    await refreshVirtualCopiesMap();
    filterBar.setSource(files);

    state.files = expandWithVirtualCopies(filterBar.apply(files));
    grid.setPairingAllowed(canGroupRawJpeg()); // UI6B-GRID-PAIRING

    grid.setFiles(state.files, resetScroll);

    const root = selectedRoot();

    el("view-title").textContent = root ? (sel.folder ? `${root.name} / ${sel.folder}` : root.name) : "";

    if (collections.activeId !== null) el("view-title").textContent = t("main.view.collection", { name: collections.activeName });
    if (filmRolls.activeId !== null) el("view-title").textContent = t("main.view.roll", { name: filmRolls.activeName });

    if (filterBar.scopeAll) el("view-title").textContent = t("main.view.all");

    updateCount();

    if (state.pendingFileId !== null && grid.selectById(state.pendingFileId)) {

      state.pendingFileId = null;

    }

    syncFilmstrip();

  } catch (err) {

    setStatus(t("main.loadFilesErr", { err: errorText(err) }), true);

  }

}

async function refreshAll(resetScroll: boolean): Promise<void> {

  try {

    await refreshLibrary();

    await refreshFiles(resetScroll);

    void getMissingSummary()
      .then((summary) => {
        const map = new Map<string, number>();
        for (const f of summary.folders) map.set(`${f.rootId}:${f.folder}`, f.missingCount);
        tree.setMissingFolders(map);
      })
      .catch(() => { /* valgfritt varsel */ });

  } catch (err) {

    setStatus(t("main.loadLibErr", { err: errorText(err) }), true);

  }

}

async function addRoots(paths: string[]): Promise<void> {

  if (paths.length === 0) return;

  try {

    const res = await api.addLibraryRoots(paths);

    if (res.skipped.length > 0) {

      setStatus(res.skipped.map((s) => `${s.path}: ${s.reason}`).join(" · "), true);

    } else {

      setStatus(t("main.addDone", { n: res.added.length }));

    }

    const firstAdded = res.added[0];

    if (firstAdded) {
      forceWelcome = false;
      state.selection = { rootId: firstAdded.id, folder: "" };
    }

    if (editor.active) editor.close();

    saveUiState();

    await refreshAll(true);

  } catch (err) {

    setStatus(t("main.addErr", { err: errorText(err) }), true);

  }

}

async function addFolders(): Promise<void> {

  try {

    const result = await open({ directory: true, multiple: true, title: t("main.addPickTitle") });

    if (result === null) return;

    const paths = Array.isArray(result) ? result : [result];

    await addRoots(paths);

  } catch (err) {

    setStatus(t("main.addErr", { err: errorText(err) }), true);

  }

}

function initExternalDragDrop(): void {
  if (typeof window === "undefined" || !("__TAURI_INTERNALS__" in window)) return;

  let overlay: HTMLDivElement | null = null;
  let overlayTitle: HTMLDivElement | null = null;
  let overlaySub: HTMLDivElement | null = null;
  let externalDragActive = false;

  const ensureOverlay = (): HTMLDivElement => {
    if (overlay) return overlay;
    overlay = document.createElement("div");
    overlay.id = "kr-os-drop-overlay";
    overlay.hidden = true;
    const card = document.createElement("div");
    card.className = "kr-os-drop-card";
    overlayTitle = document.createElement("div");
    overlayTitle.className = "kr-os-drop-title";
    overlaySub = document.createElement("div");
    overlaySub.className = "kr-os-drop-sub";
    card.append(overlayTitle, overlaySub);
    overlay.append(card);
    document.body.append(overlay);
    return overlay;
  };

  const canAcceptExternalDrop = (): { allowed: boolean; negLabDialog: HTMLDialogElement | null } => {
    const negLabDialog = document.querySelector<HTMLDialogElement>("dialog.kr-negative-lab[open]");
    if (document.body.classList.contains("kr-layout-mode") || document.querySelector("dialog.kr-layout-dlg[open]")) {
      return { allowed: false, negLabDialog };
    }
    if (state.mode === "develop" && Boolean(document.querySelector(".crop-overlay:not([hidden])"))) {
      return { allowed: false, negLabDialog };
    }
    if (!negLabDialog && isModalOpen()) {
      return { allowed: false, negLabDialog };
    }
    return { allowed: true, negLabDialog };
  };

  const showOverlay = (): void => {
    const { allowed, negLabDialog } = canAcceptExternalDrop();
    if (!allowed) {
      hideOverlay();
      return;
    }
    const elOverlay = ensureOverlay();
    const host = negLabDialog ?? document.body;
    if (elOverlay.parentElement !== host) host.append(elOverlay);
    const copy = getDropOverlayText(Boolean(negLabDialog), getLocale());
    if (overlayTitle) overlayTitle.textContent = copy.title;
    if (overlaySub) overlaySub.textContent = copy.subtitle;
    elOverlay.hidden = false;
  };

  const hideOverlay = (): void => {
    if (overlay) overlay.hidden = true;
  };

  const handleDrop = async (paths: string[]): Promise<void> => {
    const { allowed, negLabDialog } = canAcceptExternalDrop();
    if (!allowed || paths.length === 0) return;

    const classified = classifyExternalDropPaths(paths);

    if (negLabDialog) {
      if (classified.rasterScans.length === 1 && classified.folders.length === 0 && classified.images.length === 1) {
        const scanPath = classified.rasterScans[0]!;
        const lower = scanPath.toLowerCase();
        const fileName = scanPath.split(/[/\\]/).pop() || "negative.jpg";
        try {
          const buf = await invoke<ArrayBuffer>("read_external_negative_file", { path: scanPath });
          const mime = lower.endsWith(".png") ? "image/png" : lower.endsWith(".webp") ? "image/webp" : "image/jpeg";
          openNegativeConverterLazy(undefined, { initialBlob: { blob: new Blob([buf], { type: mime }), fileName } });
          return;
        } catch (err) {
          const match = findCatalogFileByPath(scanPath, state.allFiles, selectedRoot()?.path);
          if (match) {
            openNegativeConverterLazy({ fileId: match.id, fileName: match.fileName });
            return;
          }
          setStatus(dndStatusExternalReadErr(errorText(err)), true);
          return;
        }
      }
      setStatus(dndStatusNegativeRequiresSingleScan(), true);
      return;
    }

    const rootsToAdd = [...classified.folders];
    const seenRoots = new Set(rootsToAdd.map((p) => normalizePathForCompare(p)));
    const matchedIds: number[] = [];

    if (classified.images.length > 0) {
      const rootPath = selectedRoot()?.path;
      const canMatchCurrentView =
        !filterBar.scopeAll && collections.activeId === null && filmRolls.activeId === null;
      for (const imgPath of classified.images) {
        const match = canMatchCurrentView ? findCatalogFileByPath(imgPath, state.allFiles, rootPath) : undefined;
        if (match) {
          matchedIds.push(match.id);
        } else {
          const parent = getParentDir(imgPath);
          if (parent) {
            const key = normalizePathForCompare(parent);
            if (!seenRoots.has(key)) {
              seenRoots.add(key);
              rootsToAdd.push(parent);
            }
          }
        }
      }
    }

    if (rootsToAdd.length > 0) {
      forceWelcome = false;
      await addRoots(rootsToAdd);
      return;
    }

    if (matchedIds.length > 0) {
      if (state.mode === "develop") setMode("library");
      if (matchedIds.length === 1) grid.selectById(matchedIds[0]!);
      else grid.setSelectionIds(matchedIds);
      const first = state.files.find((f) => matchedIds.includes(f.id));
      if (first) {
        showInfo(first);
        setStatus(dndStatusSelectedFile(first.fileName));
      }
      return;
    }

    setStatus(dndStatusUnsupportedDrop(), true);
  };

  try {
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type === "enter") {
          externalDragActive = payload.paths.length > 0;
          if (externalDragActive) showOverlay();
          else hideOverlay();
        } else if (payload.type === "over") {
          if (externalDragActive) showOverlay();
        } else if (payload.type === "leave") {
          externalDragActive = false;
          hideOverlay();
        } else if (payload.type === "drop") {
          externalDragActive = false;
          hideOverlay();
          void handleDrop(payload.paths);
        }
      })
      .catch(() => {
        /* ignore outside Tauri webview */
      });
  } catch {
    /* ignore outside Tauri webview */
  }
}

// ---------- Oppstart ----------

async function init(): Promise<void> {

  let exportDialogInstance: ExportDialog | null = null;
  const getExportDialog = createLazy(async () => {
    const { ExportDialog } = await import("./develop/exportDialog");
    exportDialogInstance = new ExportDialog(editor, setStatus);
    return exportDialogInstance;
  });
  const isExportDialogOpen = (): boolean => Boolean(exportDialogInstance?.isOpen);

  let printDialogInstance: PrintDialog | null = null;
  const getPrintDialog = createLazy(async () => {
    const { PrintDialog } = await import("./develop/printDialog");
    printDialogInstance = new PrintDialog(editor, setStatus);
    return printDialogInstance;
  });
  const isPrintDialogOpen = (): boolean => Boolean(printDialogInstance?.isOpen);
  openPrintForFile = async (file: FileEntry): Promise<void> => {
    const d = await getPrintDialog();
    await d.openForFile(file);
  };

  el("editor-export").addEventListener("click", () => { void getExportDialog().then((d) => d.open()); });
  el("editor-print").addEventListener("click", () => { void getPrintDialog().then((d) => d.openFromEditor()); });

  const openBatchExport = (): void => { void getExportDialog().then((d) => d.openBatch(selectedFiles())); };

  batchExportButton.addEventListener("click", openBatchExport);
  batchPrintButton.addEventListener("click", () => {
    const first = selectedFiles()[0];
    if (first) void openPrintForFile(first);
  });

  void import("./library/damTools").then(({ installDamTools }) => {
    installDamTools(el("library-view").querySelector(".toolbar"), {
      selectedFiles: () => selectedFiles(),
      roots: () => state.roots,
      status: (text, isError) => setStatus(text, isError),
      refresh: () => refreshAll(false),
    });
  });

  el("add-root").addEventListener("click", () => void addFolders());

initLazyPhotoImportDialog();
const settingsCtrl = initLazySettingsDialog();
// Contextual `?` help buttons in Bibliotek, Rediger, and Eksport dialog
el("library-view").querySelector(".toolbar")?.append(createLazyHelpBadge("library"));
// Subtle workflow bridge buttons in Rediger toolbar (→ Negativ / → Layout)
const edToolbar = el("editor-view").querySelector(".editor-toolbar");
const edNegBtn = document.createElement("button");
edNegBtn.type = "button";
edNegBtn.className = "kr-editor-flow-btn";
edNegBtn.textContent = `→ ${t("mode.negative")}`;
edNegBtn.addEventListener("click", () => { document.getElementById("mode-negative")?.click(); });
const edLayBtn = document.createElement("button");
edLayBtn.type = "button";
edLayBtn.className = "kr-editor-flow-btn";
edLayBtn.textContent = `→ ${t("mode.layout")}`;
edLayBtn.addEventListener("click", () => { document.getElementById("mode-layout")?.click(); });
edToolbar?.append(edNegBtn, edLayBtn, createLazyHelpBadge("develop"));

const openDemoNegative = (): void => {
  void invoke<ArrayBuffer>("load_demo_negative").then((buf) => {
    const blob = new Blob([buf], { type: "image/jpeg" });
    openNegativeConverterLazy(undefined, { initialBlob: { blob, fileName: "akerselva-35mm-demo.jpg" } });
  }).catch((err) => setStatus(t("welcome.demoErr", { err: errorText(err) }), true));
};
const showWelcomeScreen = (): void => {
  forceWelcome = true;
  closeNegativeConverterLazy();
  editor.close();
  setMode("library");
  const welcomeEl = el("welcome");
  let backBtn = document.getElementById("welcome-back-lib") as HTMLButtonElement | null;
  if (!backBtn) {
    backBtn = document.createElement("button");
    backBtn.id = "welcome-back-lib";
    backBtn.type = "button";
    backBtn.className = "welcome-ghost";
    backBtn.addEventListener("click", () => {
      forceWelcome = false;
      setMode("library");
    });
    welcomeEl.querySelector(".welcome-actions")?.append(backBtn);
  }
  backBtn.textContent = t("cmd.backToLibrary");
  backBtn.hidden = state.roots.length === 0;
};

// Global Ctrl+K Command Palette
initCommandPalette(() => [
  { id: "lib", label: t("cmd.goLibrary"), category: t("cmd.cat.mode"), run: () => document.getElementById("mode-library")?.click() },
  { id: "dev", label: t("cmd.goDevelop"), category: t("cmd.cat.mode"), run: () => document.getElementById("mode-develop")?.click() },
  { id: "neg", label: t("cmd.goNegative"), category: t("cmd.cat.mode"), run: () => document.getElementById("mode-negative")?.click() },
  { id: "lay", label: t("cmd.goLayout"), category: t("cmd.cat.mode"), run: () => document.getElementById("mode-layout")?.click() },
  {
    id: "exp",
    label: t("cmd.goExport"),
    category: t("cmd.cat.action"),
    run: () => {
      if (state.mode === "develop") document.getElementById("editor-export")?.click();
      else openBatchExport();
    },
  },
  { id: "batch-exp", label: t("main.export"), category: t("cmd.cat.action"), run: openBatchExport },
  { id: "import", label: t("import.open"), category: t("cmd.cat.action"), run: () => { void openPhotoImportLazy(); } },
  { id: "add-folder", label: t("action.addFolderPrimary"), category: t("cmd.cat.action"), run: () => { void addFolders(); } },
  { id: "compare", label: t("main.compare"), category: t("cmd.cat.action"), run: () => openCompareView(selectedFiles()) },
  { id: "review", label: t("main.review"), category: t("cmd.cat.action"), run: () => openReviewModeLazy() },
  { id: "cull", label: t("cull.title"), category: t("cmd.cat.action"), run: () => cullBtn.click() },
  { id: "series", label: t("main.series"), category: t("cmd.cat.action"), run: () => openSeriesPickerLazy() },
  { id: "smart-collections", label: t("smart.title"), category: t("cmd.cat.action"), run: () => smartBtn.click() },
  { id: "filmroll-wizard", label: t("main.wizardBtn"), category: t("cmd.cat.action"), run: () => filmrollButton.click() },
  { id: "batch-neg-tiff", label: t("main.batchNegBtn"), category: t("cmd.cat.action"), run: () => batchNegativeButton.click() },
  { id: "inspect-neg", label: t("main.inspectBtn"), category: t("cmd.cat.action"), run: () => inspectBatchButton.click() },
  { id: "copy-settings", label: t("main.copyTip"), category: t("cmd.cat.action"), run: () => { void settingsClipboard.copy(); } },
  { id: "paste-settings", label: t("main.pasteTip"), category: t("cmd.cat.action"), run: () => { void settingsClipboard.paste(); } },
  { id: "virtual-copy", label: t("main.vcBtn"), category: t("cmd.cat.action"), run: () => { void createVirtualCopiesForSelected(); } },
  { id: "raw-jpg-pair", label: t("main.pairTip"), category: t("cmd.cat.action"), run: () => pairToggle.click() },
  {
    id: "focus-search",
    label: `${t("filter.searchAria")} (Ctrl+F)`,
    category: t("cmd.cat.action"),
    run: () => {
      if (state.mode !== "library") setMode("library");
      filterBar.focusSearch();
    },
  },
  { id: "undo", label: t("main.undoTip"), category: t("cmd.cat.action"), run: () => editor.undo() },
  { id: "redo", label: t("main.redoTip"), category: t("cmd.cat.action"), run: () => editor.redo() },
  { id: "before-after", label: t("editor.beforeAfter"), category: t("cmd.cat.action"), run: () => document.getElementById("editor-before")?.click() },
  { id: "grain-test", label: t("editor.grainTestTip"), category: t("cmd.cat.action"), run: () => document.getElementById("editor-grain-test")?.click() },
  { id: "ss", label: t("cmd.goSlideshow"), category: t("cmd.cat.action"), run: () => slideshowButton.click() },
  { id: "second-screen", label: `${t("ss.btn")} (F2)`, category: t("cmd.cat.action"), run: () => document.getElementById("kr-second-screen-btn")?.click() },
  { id: "fs", label: t("cmd.goFullscreen"), category: t("cmd.cat.action"), run: () => { void toggleFullscreen(); } },
  {
    id: "map",
    label: t("map.title"),
    category: t("cmd.cat.action"),
    run: openMapDialogLazy,
  },
  {
    id: "faces",
    label: t("faces.title"),
    category: t("cmd.cat.action"),
    run: openFacesDialogLazy,
  },
  { id: "backup", label: t("backup.title"), category: t("cmd.cat.action"), run: () => { void getBackupPanel().then((p) => p.open()); } },
  { id: "relocate", label: t("settings.reloc.label"), category: t("cmd.cat.action"), run: () => settingsCtrl.open("paths") },
  { id: "shortcuts", label: `${t("sc.title")} (F1)`, category: t("cmd.cat.action"), run: openShortcutHelpLazy },
  { id: "set", label: t("cmd.goSettings"), category: t("cmd.cat.action"), run: () => settingsCtrl.open() },
  { id: "hlp", label: t("cmd.goHelp"), category: t("cmd.cat.action"), run: () => openHelpDialogLazy() },
  { id: "welcome", label: t("cmd.goWelcome"), category: t("cmd.cat.action"), run: showWelcomeScreen },
  { id: "demo-neg", label: t("welcome.demoBtn"), category: t("cmd.cat.action"), run: openDemoNegative },
  { id: "tour", label: t("cmd.goTour"), category: t("cmd.cat.action"), run: () => openOnboardingTourLazy() },
  { id: "setup-wizard", label: t("settings.roots.openWizard"), category: t("cmd.cat.action"), run: openSetupWizardLazy },
]);
const expTitleEl = document.getElementById("export-title");
if (expTitleEl) {
  expTitleEl.style.display = "flex";
  expTitleEl.style.alignItems = "center";
  expTitleEl.style.justifyContent = "space-between";
  expTitleEl.append(createLazyHelpBadge("export"));
}
applyHtmlTranslations();
void getAppConfig().then((cfg) => { setLocale(cfg.language); applyHtmlTranslations(); }).catch(() => {});
window.addEventListener("kornrom:lightroom-imported", () => { void refreshAll(false); });
window.addEventListener("kornrom:lightroom-presets-imported", () => { void editor.reloadPresets(); });
void syncCatalogSettings();

  el("welcome-add").addEventListener("click", () => void addFolders());
  document.getElementById("welcome-demo")?.addEventListener("click", openDemoNegative);
  document.getElementById("welcome-tour")?.addEventListener("click", () => openOnboardingTourLazy());
  document.getElementById("welcome-settings")?.addEventListener("click", () => settingsCtrl.open());
  document.getElementById("welcome-feedback")?.addEventListener("click", () => openHelpDialogLazy("feedback"));

  el("scan-cancel").addEventListener("click", () => {

    api.cancelScan().catch((err) => setStatus(t("main.cancelScanErr", { err: errorText(err) }), true));

  });

  el<HTMLInputElement>("opt-recursive").addEventListener("change", (ev) => {

    state.recursive = (ev.target as HTMLInputElement).checked;

    saveUiState();

    void refreshFiles(true);

  });

  el<HTMLSelectElement>("opt-sort").addEventListener("change", (ev) => {

    state.sort = (ev.target as HTMLSelectElement).value === "name" ? "name" : "date";

    saveUiState();

    void refreshFiles(true);

  });

  const syncModeTabs = (): void => {
    const negOpen = document.body.classList.contains("kr-negative-mode");
    const layOpen = document.body.classList.contains("kr-layout-mode");
    const develop = state.mode === "develop";
    const lib = el<HTMLButtonElement>("mode-library");
    const dev = el<HTMLButtonElement>("mode-develop");
    const neg = document.getElementById("mode-negative") as HTMLButtonElement | null;
    const lay = document.getElementById("mode-layout") as HTMLButtonElement | null;
    lib.classList.toggle("active", !develop && !negOpen && !layOpen);
    dev.classList.toggle("active", develop && !negOpen && !layOpen);
    neg?.classList.toggle("active", negOpen && !layOpen);
    lay?.classList.toggle("active", layOpen);
    lib.setAttribute("aria-pressed", String(!develop && !negOpen && !layOpen));
    dev.setAttribute("aria-pressed", String(develop && !negOpen && !layOpen));
    neg?.setAttribute("aria-pressed", String(negOpen && !layOpen));
    lay?.setAttribute("aria-pressed", String(layOpen));
  };

  window.addEventListener("kornrom:negative-opened", syncModeTabs);
  window.addEventListener("kornrom:negative-closed", syncModeTabs);
  window.addEventListener("kornrom:layout-opened", syncModeTabs);
  window.addEventListener("kornrom:layout-closed", syncModeTabs);

  el("mode-library").addEventListener("click", () => {
    forceWelcome = false;
    closeNegativeConverterLazy();
    editor.close();
    setMode("library");
    syncModeTabs();
  });

  el("mode-develop").addEventListener("click", () => {
    closeNegativeConverterLazy();
    if (state.mode === "develop") { syncModeTabs(); return; }
    if (state.selectedFile) openEditor(state.selectedFile);
    else setStatus(t("main.selectFirst"));
    syncModeTabs();
  });

  document.getElementById("mode-negative")?.addEventListener("click", () => {
    if (document.body.classList.contains("kr-negative-mode")) return;
    const file = selectedFiles()[0] ?? state.selectedFile;
    if (file) void syncNegativeRollAndOpen({ fileId: file.id, fileName: file.fileName });
    else void syncNegativeRollAndOpen();
  });

  document.addEventListener("keydown", (ev) => {

    if (isExportDialogOpen() || isPrintDialogOpen() || isModalOpen()) return;

    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key.toLowerCase() === "p") {
      if (state.mode === "develop") {
        ev.preventDefault();
        void getPrintDialog().then((d) => d.openFromEditor());
        return;
      }
      if (state.mode === "library") {
        const first = selectedFiles()[0];
        if (first) {
          ev.preventDefault();
          void openPrintForFile(first);
          return;
        }
      }
    }

    if (state.mode === "library" && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "e") {

      ev.preventDefault();

      openBatchExport();

      return;

    }

    if (state.mode === "develop" && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "e") {

      ev.preventDefault();

      void getExportDialog().then((d) => d.open());

      return;

    }

    if (ev.defaultPrevented) return;
    if (document.body.classList.contains("kr-negative-mode") || document.body.classList.contains("kr-layout-mode")) return;
    if (state.mode === "develop") editor.handleKey(ev);
    else if (state.mode === "library" && !isCompareViewOpen() && !isReviewModeActive() && !isSlideshowActive()) {
      const target = ev.target instanceof HTMLElement ? ev.target : null;
      const inGrid = Boolean(target?.closest("#grid"));
      if (!inGrid) {
        if (target?.closest('input, textarea, select, [contenteditable="true"], [role="slider"], [role="separator"], [role="tablist"], [role="tree"], [role="listbox"]')) return;
        if (ev.key === "Enter" && target?.closest("button, a, summary")) return;
        if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "a") return;
        if (ev.key === "Escape") return;
        if (
          ev.key !== "ArrowLeft" &&
          ev.key !== "ArrowRight" &&
          ev.key !== "ArrowUp" &&
          ev.key !== "ArrowDown" &&
          ev.key !== "Home" &&
          ev.key !== "End" &&
          ev.key !== "PageUp" &&
          ev.key !== "PageDown" &&
          ev.key !== "Enter"
        ) return;
      }
      grid.handleKey(ev);
    }

  });

  // Lagre ventende redigeringer hvis vinduet skjules/lukkes.
  const flushPendingSaves = (): void => {
    void editor.flushSave();
    void flushOpenNegativeSidecarLazy();
  };

  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") flushPendingSaves();
  });

  window.addEventListener("blur", flushPendingSaves);
  window.addEventListener("pagehide", flushPendingSaves);
  window.addEventListener("beforeunload", flushPendingSaves);

  document.addEventListener("keydown", (ev) => marking.handleKey(ev));

  document.addEventListener("keydown", (ev) => settingsClipboard.handleKey(ev));

  document.addEventListener("keydown", (ev) => {

    if (state.mode === "library" && !isModalOpen() && (ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === "f") {

      ev.preventDefault();

      filterBar.focusSearch();

    }

  });

  document.addEventListener("keydown", (ev) => handleUndoKey(ev));

  await listen<ScanProgress>("scan-progress", (ev) => {

    isScanning = ev.payload.phase === "scanning" || ev.payload.phase === "queued";

    scanStatus.update(ev.payload);

  });

  const refreshLater = throttle(() => void refreshAll(false), 1000);

  await listen("library-changed", () => refreshLater());

  initExternalDragDrop();

  let appVersion = "current";

  try {

    const info = await api.appInfo();

    appVersion = info.version;

    setStatus(t("main.ready", { version: info.version }));
    initBuildAndUpdateBar(info, () => openHelpDialogLazy("about"));
      // UI1B: teknisk info vises som verktøytips i stedet for i statuslinjen.
      const statusBarEl = document.querySelector<HTMLElement>('.statusbar');
      if (statusBarEl) statusBarEl.title = `SKIMRE ${info.version}${info.buildSha ? ` (${info.buildSha})` : ""} · ${info.os}/${info.arch} · LibRaw ${info.libraw} · IPC OK`;

  } catch (err) {

    setStatus(t("main.backendErr", { err: errorText(err) }), true);

  }

  await restoreUiState();

  await refreshAll(true);
  // UI-24: show the library only after the initial refresh succeeds.
  document.getElementById("lumora-splash")?.remove();
  // Show compact dismissible feedback bar in the startup Library screen once per version,
  // avoiding duplicate feedback prompts while welcome/setup/tour is active.
  {
    const fbBar = document.getElementById("kr-startup-feedback-bar");
    const fbSend = document.getElementById("kr-startup-fb-send");
    const fbClose = document.getElementById("kr-startup-fb-close");
    const key = `kornrom.fbBanner.dismissed.v${appVersion}`;
    let dismissed = false;
    try { dismissed = localStorage.getItem(key) === "1"; } catch { dismissed = false; }
    if (fbBar && !dismissed && state.roots.length > 0 && isOnboardingDismissedLocal()) {
      fbBar.hidden = false;
      fbSend?.addEventListener("click", () => openHelpDialogLazy("feedback"));
      fbClose?.addEventListener("click", () => {
        fbBar.hidden = true;
        try { localStorage.setItem(key, "1"); } catch { /* ignore */ }
      });
    }
  }
  const startTourIfNeeded = (): void => {
    if (!isOnboardingDismissedLocal()) {
      void import("./ui/onboardingTour").then(({ maybeOpenOnboardingTour }) => {
        maybeOpenOnboardingTour(() => openHelpDialogLazy(), () => openHelpDialogLazy("feedback"));
      });
    }
  };
  if (state.roots.length === 0 && !isSetupWizardDoneLocal()) {
    void import("./ui/setupWizard").then(({ maybeOpenSetupWizard }) => {
      if (!maybeOpenSetupWizard(state.roots.length, () => { void refreshAll(true); startTourIfNeeded(); })) {
        startTourIfNeeded();
      }
    });
  } else {
    startTourIfNeeded();
  }
  void invoke<string | null>("take_pending_open_negative").then(async (extPath) => {
    if (!extPath) return;
    const buf = await invoke<ArrayBuffer>("read_external_negative_file", { path: extPath });
    const lower = extPath.toLowerCase();
    const mime = lower.endsWith(".png") ? "image/png" : lower.endsWith(".webp") ? "image/webp" : "image/jpeg";
    const fileName = extPath.split(/[/\\]/).pop() || "negative.jpg";
    openNegativeConverterLazy(undefined, { initialBlob: { blob: new Blob([buf], { type: mime }), fileName } });
  }).catch(() => {});
  void maybeSendDailyPing().catch(() => {});

}

void init().catch((error: unknown) => {
  const splash = document.getElementById("lumora-splash");
  const message = splash?.querySelector<HTMLElement>("[data-lumora-status]");
  if (message) message.textContent = t("main.splashErr");
  console.error("SKIMRE initialization failed", error);
});

  // UI-20: present existing right-panel controls as tabs, without replacing listeners.
  function initVisualTabs(): void {
    const aside = document.querySelector<HTMLElement>(".panel.right");
    const adjust = document.getElementById("kr20-adjust");
    const infoPane = document.getElementById("kr20-info");
    const adjustTab = document.getElementById("kr20-tab-adjust") as HTMLButtonElement | null;
    const infoTab = document.getElementById("kr20-tab-info") as HTMLButtonElement | null;
    const info = document.getElementById("info");
    const panel = document.getElementById("develop-panel");
    const hint = document.getElementById("develop-hint");
    if (!aside || !adjust || !infoPane || !adjustTab || !infoTab || !info || !panel || !hint) return;
    if (aside.dataset.kr20Ready === "1") return;
    aside.dataset.kr20Ready = "1";
    const headings = Array.from(aside.children).filter((node) => node.tagName === "H2");
    for (const heading of headings) {
      const h = heading.textContent?.trim().toLowerCase() ?? "";
      if (h === "info") infoPane.append(heading);
      else if (h === "juster" || h === "adjust" || (heading as HTMLElement).dataset.i18n === "panel.adjust") adjust.append(heading);
    }
    infoPane.append(info);
    adjust.append(hint, panel);
    const select = (which: "adjust" | "info"): void => {
      const isAdjust = which === "adjust";
      adjust.hidden = !isAdjust;
      infoPane.hidden = isAdjust;
      adjustTab.setAttribute("aria-selected", String(isAdjust));
      infoTab.setAttribute("aria-selected", String(!isAdjust));
      adjustTab.tabIndex = isAdjust ? 0 : -1;
      infoTab.tabIndex = isAdjust ? -1 : 0;
      try { localStorage.setItem("kornrom.ui20.rightTab.v1", which); } catch { /* optional */ }
    };
    adjustTab.addEventListener("click", () => select("adjust"));
    infoTab.addEventListener("click", () => select("info"));
    for (const [tab, target] of [[adjustTab, "adjust"], [infoTab, "info"]] as const) {
      tab.addEventListener("keydown", (event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const next = target === "adjust" ? "info" : "adjust";
        select(next);
        (next === "adjust" ? adjustTab : infoTab).focus();
      });
    }
    // UX-10: restore persisted right panel tab before falling back to mode default.
    let savedTab: "adjust" | "info" | null = null;
    try {
      const raw = localStorage.getItem("kornrom.ui20.rightTab.v1");
      if (raw === "adjust" || raw === "info") savedTab = raw;
    } catch { /* optional */ }
    const preferred = savedTab ?? (state.mode === "develop" ? "adjust" : "info");
    select(preferred);

    document.getElementById("mode-library")?.addEventListener("click", () => {
      select("info");
    });

    document.getElementById("mode-develop")?.addEventListener("click", () => {
      select("adjust");
    });
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initVisualTabs, { once: true });
  } else {
    initVisualTabs();
  }

// Trinn 31B-1: enhance the existing UI after application initialization.

if (document.readyState === "loading") {

  document.addEventListener("DOMContentLoaded", initCompactWorkspace, { once: true });

} else {

  initCompactWorkspace();

}

secondScreen = initSecondScreenClient({
  onStatus: setStatus,
  onNavigate: (direction) => {
    if (state.mode === "develop") {
      navigate(direction);
      return;
    }
    const list = state.files;
    if (!list.length) return;
    const cur = state.selectedFile ? list.findIndex((f) => f.id === state.selectedFile!.id && f.virtualCopyId === state.selectedFile!.virtualCopyId) : -1;
    const nextIdx = cur < 0 ? 0 : Math.min(list.length - 1, Math.max(0, cur + direction));
    const next = list[nextIdx];
    if (!next) return;
    grid.selectById(next.id);
    showInfo(next);
  },
  getCurrentSnapshot: () => ({
    mode: state.mode,
    file: state.selectedFile
      ? {
          id: state.selectedFile.id,
          fileName: state.selectedFile.fileName,
          folder: state.selectedFile.folder,
          mtime: state.selectedFile.mtime,
          width: state.selectedFile.width,
          height: state.selectedFile.height,
          camera: state.selectedFile.camera,
          rating: state.selectedFile.rating,
          flag: state.selectedFile.flag,
          label: state.selectedFile.label,
          hasEdit: state.selectedFile.hasEdit,
          virtualCopyId: state.selectedFile.virtualCopyId,
          virtualCopyName: state.selectedFile.virtualCopyName,
        }
      : null,
    settings: null,
  }),
});
initLazyHelpButton();
{
  const modesNav = document.querySelector(".topbar .modes");
  if (modesNav) {
    const dialogGroup = document.createElement("div");
    dialogGroup.className = "kr-topbar-dialogs";
    dialogGroup.setAttribute("role", "group");
    dialogGroup.style.cssText =
      "display:inline-flex;align-items:center;gap:6px;margin-left:4px;padding-left:10px;border-left:1px solid var(--border-subtle, rgba(255,255,255,0.12));";

    const mapBtn = document.createElement("button");
    mapBtn.id = "kr-map-btn";
    mapBtn.type = "button";
    mapBtn.className = "kr-settings-btn";
    mapBtn.setAttribute("aria-haspopup", "dialog");
    mapBtn.textContent = t("map.btn");
    mapBtn.title = t("map.title");
    mapBtn.addEventListener("click", openMapDialogLazy);

    const facesBtn = document.createElement("button");
    facesBtn.id = "kr-faces-btn";
    facesBtn.type = "button";
    facesBtn.className = "kr-settings-btn";
    facesBtn.setAttribute("aria-haspopup", "dialog");
    facesBtn.textContent = t("faces.btn");
    facesBtn.title = t("faces.title");
    facesBtn.addEventListener("click", openFacesDialogLazy);

    dialogGroup.append(mapBtn, facesBtn);
    modesNav.after(dialogGroup);
  }
}

// Trinn 31B-2: filmstripe, kun i redigeringsvisningen.
const krFilmstripContainer = document.getElementById("develop-view") ?? document.getElementById("editor-view");
if (krFilmstripContainer) {
  const filmstrip = new Filmstrip(krFilmstripContainer, {
    files: () => state.files,
    current: () => editor.active ? editor.currentFile : null,
    open: (file) => { editor.open(file); filmstrip.sync(); },
    changed: (file) => {
      syncFileMarks(file);
      grid.setFiles(state.files, false);
      filmstrip.sync();
    },
    status: (text, error) => setStatus(text, error),
    onSelectionChanged: (ids) => {
      grid.setSelectionIds(ids);
    },
    onContextMenu: (ev, file, selected) => {
      const selIds = [...new Set(selected.map((f) => f.id))];
      const selCount = selIds.length;
      const items: Array<{ label: string; action: () => void }> = [
        { label: t("main.ctx.copySettings"), action: () => void settingsClipboard.copyFrom(file) },
      ];
      if (settingsClipboard.hasClip) {
        items.push({
          label: selCount <= 1
            ? t("main.ctx.pasteFrom", { name: settingsClipboard.clipFrom })
            : t("main.ctx.pasteMany", { n: selCount }),
          action: () => void settingsClipboard.pasteTo(selected),
        });
      }
      items.push({ label: t("main.ctx.copyMeta"), action: () => void copyMetadataFromFile(file) });
      if (copiedMetadata) {
        items.push({
          label: selCount <= 1
            ? t("main.ctx.pasteMetaFrom", { name: copiedMetadata.from })
            : t("main.ctx.pasteMetaMany", { n: selCount }),
          action: () => void applyMetadataToFiles(selIds, copiedMetadata!),
        });
      }
      items.push({ label: t("main.ctx.openEdit"), action: () => { editor.open(file); filmstrip.sync(); } });
      showContextMenu(ev.clientX, ev.clientY, items);
    },
  });
  syncFilmstrip = () => filmstrip.sync();
  syncFilmstrip();
}

// Trinn 32: gjennomgangsmodus, uforstyrret vurdering av bilder.
let reviewModeInstance: ReviewMode | null = null;
const getReviewMode = createLazy(async () => {
  const { ReviewMode } = await import("./library/reviewMode");
  reviewModeInstance = new ReviewMode({
    files: () => state.files,
    selected: () => selectedFiles()[0] ?? state.selectedFile,
    updated: (file) => {
      syncFileMarks(file);
      grid.setFiles(state.files, false);
      syncFilmstrip();
    },
    status: (text, error) => setStatus(text, error),
    compare: (first, second) => openCompareView([first, second]),
  });
  return reviewModeInstance;
});
const openReviewModeLazy = (focusFile?: FileEntry): void => {
  void getReviewMode().then((rm) => rm.open(focusFile));
};
const isReviewModeActive = (): boolean => Boolean(reviewModeInstance?.active);

registerReviewPeer({
  open: openReviewModeLazy,
  files: () => state.files,
  selected: () => selectedFiles()[0] ?? state.selectedFile,
  updated: (file) => {
    syncFileMarks(file);
    grid.setFiles(state.files, false);
    syncFilmstrip();
  },
  status: (text, error) => setStatus(text, error),
  compare: (first, second) => openCompareView([first, second]),
});

const reviewButton = document.createElement('button');
reviewButton.type = 'button';
reviewButton.className = 'small';
reviewButton.dataset.tbGroup = 'visible';
reviewButton.textContent = t('main.review');
reviewButton.title = t('main.reviewTip');
reviewButton.addEventListener('click', () => openReviewModeLazy());
el('library-view').querySelector('.toolbar')?.append(reviewButton);

let slideshowInstance: Slideshow | null = null;
const getSlideshow = createLazy(async () => {
  const { Slideshow } = await import("./library/slideshow");
  slideshowInstance = new Slideshow({
    files: () => state.files,
    selected: () => selectedFiles(),
    status: (text, error) => setStatus(text, error),
  });
  return slideshowInstance;
});
const openSlideshowLazy = (): void => {
  void getSlideshow().then((ss) => ss.open());
};
const isSlideshowActive = (): boolean => Boolean(slideshowInstance?.active);

const slideshowButton = document.createElement('button');
slideshowButton.type = 'button';
slideshowButton.className = 'small';
slideshowButton.dataset.tbGroup = 'visible';
slideshowButton.textContent = t('slide.btn');
slideshowButton.title = t('slide.btnTip');
slideshowButton.addEventListener('click', openSlideshowLazy);
el('library-view').querySelector('.toolbar')?.append(slideshowButton);

const smartBtn = document.createElement('button');
smartBtn.type = 'button';
smartBtn.className = 'small';
smartBtn.dataset.tbGroup = 'org';
smartBtn.textContent = t('smart.btn');
smartBtn.title = t('smart.btnTip');
smartBtn.addEventListener('click', () => {
  void import("./library/smartCollectionsDialog").then(({ openSmartCollectionsDialog }) => openSmartCollectionsDialog({
    currentQuery: () => filterBar.queryText,
    applyQuery: (q) => {
      filterBar.setScopeAll(true, true);
      filterBar.setQuery(q);
    },
    status: (text, error) => setStatus(text, error),
  }));
});
el('library-view').querySelector('.toolbar')?.append(smartBtn);

const openCullingDialogLazy = (host: CullHostShape): void => {
  void import("./library/cullingDialog").then(({ openCullingDialog }) => openCullingDialog(host));
};
registerCullOpener(openCullingDialogLazy);

const cullBtn = document.createElement('button');
cullBtn.type = 'button';
cullBtn.className = 'small';
cullBtn.dataset.tbGroup = 'cull';
cullBtn.textContent = t('cull.btn');
cullBtn.title = t('cull.btnTip');
cullBtn.addEventListener('click', () => {
  openCullingDialogLazy({
    files: () => state.files,
    updated: (file) => {
      syncFileMarks(file);
      grid.setFiles(state.files, false);
      syncFilmstrip();
    },
    compare: (a, b) => openCompareView([a, b]),
    status: (text, error) => setStatus(text, error),
  });
});
el('library-view').querySelector('.toolbar')?.append(cullBtn);

const getLayoutModule = createLazy<LayoutModule>(async () => {
  const { LayoutModule } = await import("./layout/layoutModule");
  return new LayoutModule({
    files: () => state.files.length ? state.files : state.allFiles,
    selected: () => selectedFiles(),
    status: (text, error) => setStatus(text, error),
  });
});
document.getElementById('mode-layout')?.addEventListener('click', () => {
  closeNegativeConverterLazy();
  void getLayoutModule().then((m) => m.open());
});

// Global UI-zoom guard & F11 fullscreen mode
installUiZoomGuard();
const secondBtnForFs = document.getElementById('kr-second-screen-btn');
if (secondBtnForFs) {
  const fsBtn = document.createElement('button');
  fsBtn.type = 'button';
  fsBtn.id = 'kr-fullscreen-btn';
  fsBtn.className = 'small';
  fsBtn.textContent = '⛶';
  fsBtn.title = t('fs.toggleTip');
  fsBtn.setAttribute('aria-label', t('fs.toggleTip'));
  fsBtn.addEventListener('click', () => { void toggleFullscreen(); });
  secondBtnForFs.after(fsBtn);
}

document.addEventListener('keydown', ev => {
  if (state.mode !== 'library' || isReviewModeActive() || isSlideshowActive() || isModalOpen()) return;
  if (!ev.ctrlKey && !ev.metaKey && !ev.altKey && ev.shiftKey && ev.key.toLowerCase() === 'f') {
    const target = ev.target;
    if (target instanceof HTMLElement && target.closest('input, textarea, select, [contenteditable="true"]')) return;
    ev.preventDefault();
    openSlideshowLazy();
    return;
  }
  if (!(ev.ctrlKey || ev.metaKey) || !ev.shiftKey || ev.key.toLowerCase() !== 'r') return;
  ev.preventDefault(); openReviewModeLazy();
});

// Trinn 34: vurder bildepar og velg vinner.
const getSeriesPicker = createLazy<SeriesPicker>(async () => {
  const { SeriesPicker } = await import("./library/seriesPicker");
  return new SeriesPicker({
    files: () => state.files,
    selected: () => selectedFiles()[0] ?? state.selectedFile,
    updated: (file) => {
      syncFileMarks(file);
      grid.setFiles(state.files, false);
      syncFilmstrip();
    },
    status: (text, error) => setStatus(text, error),
  });
});
const openSeriesPickerLazy = (focusFile?: FileEntry): void => {
  void getSeriesPicker().then((sp) => sp.open(focusFile));
};

registerPairPeer({
  open: openSeriesPickerLazy,
  files: () => state.files,
  selected: () => selectedFiles()[0] ?? state.selectedFile,
  updated: (file) => {
    syncFileMarks(file);
    grid.setFiles(state.files, false);
    syncFilmstrip();
  },
  status: (text, error) => setStatus(text, error),
});

const seriesButton = document.createElement('button');
seriesButton.type = 'button';
seriesButton.className = 'small';
seriesButton.dataset.tbGroup = 'cull';
seriesButton.textContent = t('main.series');
seriesButton.title = t('main.seriesTip');
seriesButton.addEventListener('click', () => openSeriesPickerLazy());
el('library-view').querySelector('.toolbar')?.append(seriesButton);

// Negativkonvertering v1: separat arbeidsflate for skannede negativfiler (#mode-negative i topplinjen).
window.addEventListener('kornrom:negative-roll-open', (event: Event) => {
  const id = (event as CustomEvent<{ id: number }>).detail?.id;
  const file = state.allFiles.find(f => f.id === id);
  if (file) openNegativeConverterLazy({ fileId: file.id, fileName: file.fileName });
});

const negRawScopeShort = (): string => {
  const loc = getLocale();
  return loc === 'en'
    ? 'RAW Color: Fysikk/Klassisk only'
    : loc === 'se'
      ? 'Dušše RAW ivdni: Fysikk/Klassisk'
      : 'Kun RAW farge: Fysikk/Klassisk';
};

// Paste negative settings to selected photos, or all visible photos after confirmation.
const pasteNegativeButton = document.createElement('button');
pasteNegativeButton.type = 'button'; pasteNegativeButton.className = 'small';
pasteNegativeButton.dataset.tbGroup = 'negative';
pasteNegativeButton.textContent = `${t('main.pasteNeg')} (${negRawScopeShort()})`;
pasteNegativeButton.title = negRawScopeShort();
pasteNegativeButton.addEventListener('click', async () => {
  const selected = selectedFiles();
  const targets = selected.length ? selected : (state.selectedFile ? [state.selectedFile] : []);
  if (!targets.length) { setStatus(t('main.pasteNegSelect'), true); return; }
  const arw = targets.filter(f => isScanOrRaw(f.fileName));
  if (!arw.length) { setStatus(t('main.pasteNegNoRaw'), true); return; }
  if (!(await darkConfirm(t('main.pasteNeg'), t('main.pasteNegAsk', { n: arw.length })))) return;
  try {
    const { saveCopiedNegativeSidecars } = await import('./negative/negativeSidecarBatch');
    const result = await saveCopiedNegativeSidecars(arw.map(f => f.id), (done,total) => setStatus(t('main.savingSidecar', { done, total })));
    setStatus(t('main.sidecarResult', { saved: result.saved, failed: result.failed, extra: result.errors.length ? ' ' + result.errors.slice(0,2).join(' | ') : '' }), result.failed > 0);
  } catch (err) { setStatus(t('main.pasteErr', { err: errorText(err) }), true); }
});
const pasteAllNegativeButton = document.createElement('button');
pasteAllNegativeButton.type = 'button'; pasteAllNegativeButton.className = 'small';
pasteAllNegativeButton.dataset.tbGroup = 'negative';
pasteAllNegativeButton.textContent = `${t('main.pasteNegAll')} (${negRawScopeShort()})`;
pasteAllNegativeButton.title = `${t('main.pasteNegAllTip')} — ${negRawScopeShort()}`;
pasteAllNegativeButton.addEventListener('click', async () => {
  const files = state.allFiles.filter(f => isScanOrRaw(f.fileName));
  if (!files.length) { setStatus(t('main.pasteNegAllNoRaw'), true); return; }
  if (!(await darkConfirm(t('main.pasteNegAll'), t('main.pasteNegAllAsk', { n: files.length })))) return;
  try {
    const { saveCopiedNegativeSidecars } = await import('./negative/negativeSidecarBatch');
    const result = await saveCopiedNegativeSidecars(files.map(f => f.id), (done,total) => setStatus(t('main.savingSidecar', { done, total })));
    setStatus(t('main.sidecarResult', { saved: result.saved, failed: result.failed, extra: result.errors.length ? ' ' + result.errors.slice(0,2).join(' | ') : '' }), result.failed > 0);
  } catch (err) { setStatus(t('main.pasteErr', { err: errorText(err) }), true); }
});
el('library-view').querySelector('.toolbar')?.append(pasteNegativeButton, pasteAllNegativeButton);
// KR-ROLL-BASE-V1: Paste ONLY film base, preserving per-image geometry and tone settings.
const pasteBaseButton = document.createElement('button');
pasteBaseButton.type = 'button'; pasteBaseButton.className = 'small';
pasteBaseButton.dataset.tbGroup = 'negative';
pasteBaseButton.textContent = `${t('main.pasteBase')} (${negRawScopeShort()})`;
pasteBaseButton.title = negRawScopeShort();
pasteBaseButton.addEventListener('click', async () => {
  const selected = selectedFiles().filter(f => isScanOrRaw(f.fileName));
  const { getRollFilmBase, pasteRollFilmBase } = await import('./negative/negativeRollFilmBase');
  const base = getRollFilmBase();
  if (!base) { setStatus(t('main.pasteBaseNeed'), true); return; }
  if (!selected.length) { setStatus(t('main.pasteBaseNeedRaw'), true); return; }
  if (!(await darkConfirm(t('main.pasteBase'), t('main.pasteBaseAsk', { base: base.join(' / '), n: selected.length })))) return;
  try {
    const result = await pasteRollFilmBase(selected.map(f => f.id), (done,total) => setStatus(t('main.baseProgress', { done, total })));
    setStatus(t('main.baseResult', { saved: result.saved, failed: result.failed, extra: result.errors.slice(0,2).join(' | ') }), result.failed > 0);
  } catch (err) {
    setStatus(t('main.baseErr', { err: errorText(err) }), true);
  }
});
el('library-view').querySelector('.toolbar')?.append(pasteBaseButton);

// KR-BATCH-ANALYSE-V1: Preview only, never writes sidecars.
const inspectBatchButton = document.createElement('button');
inspectBatchButton.type = 'button'; inspectBatchButton.className = 'small';
inspectBatchButton.dataset.tbGroup = 'negative';
inspectBatchButton.textContent = `${t('main.inspectBtn')} (${negRawScopeShort()})`;
inspectBatchButton.title = negRawScopeShort();
inspectBatchButton.addEventListener('click', async () => {
  const files = selectedFiles().filter(f => isScanOrRaw(f.fileName));
  if (!files.length) { setStatus(t('main.inspectNeedRaw'), true); return; }
  if (files.length > 10) { setStatus(t('main.inspectMax'), true); return; }
  inspectBatchButton.disabled = true;
  try {
    const { inspectNegativeFrames } = await import('./negative/negativeBatchAnalyse');
    const lines = await inspectNegativeFrames(files.map(f=>f.id), (n,total)=>setStatus(t('main.inspectProgress', { n, total })));
    const reportDlg = document.createElement('dialog');
    reportDlg.setAttribute('aria-label', t('main.inspectAria'));
    reportDlg.style.cssText = 'max-width:min(640px,92vw);padding:20px';
    const heading = document.createElement('h2'); heading.textContent = t('main.inspectTitle');
    const body = document.createElement('div'); body.className = 'kr-dark-dialog-body'; body.textContent = lines.join('\n');
    const closeBtn = document.createElement('button'); closeBtn.type = 'button'; closeBtn.textContent = t('sc.close');
    closeBtn.addEventListener('click', () => reportDlg.close());
    reportDlg.addEventListener('close', () => reportDlg.remove(), { once: true });
    reportDlg.append(heading, body, closeBtn);
    document.body.append(reportDlg); reportDlg.showModal();
    setStatus(t('main.inspectDone'));
  } catch(e) { setStatus(t('main.inspectErr', { err: errorText(e) }), true); }
  finally { inspectBatchButton.disabled = false; }
});
el('library-view').querySelector('.toolbar')?.append(inspectBatchButton);
const batchNegativeButton = document.createElement('button');
batchNegativeButton.type = 'button'; batchNegativeButton.className = 'small';
batchNegativeButton.dataset.tbGroup = 'negative';
batchNegativeButton.textContent = `${t('main.batchNegBtn')} (${negRawScopeShort()})`;
batchNegativeButton.title = `${t('main.batchNegTip')} — ${negRawScopeShort()}`;
batchNegativeButton.addEventListener('click', () => {
  void import('./negative/negativeBatchExport').then(({ openNegativeBatchExport }) =>
    openNegativeBatchExport(selectedFiles(), state.files, async (savedCount) => {
      // kr45cAfterExport: queue one rescan per online library root, not per TIFF.
      if (savedCount < 1) return;
      const online = state.roots.filter(root => root.online);
      if (!online.length) { setStatus(t('main.batchNegOffline'), true); return; }
      const results = await Promise.allSettled(online.map(root => api.rescanRoot(root.id)));
      const failed = results.filter(result => result.status === 'rejected').length;
      if (failed) setStatus(t('main.batchNegScanFail', { failed }), true);
      else setStatus(t('main.batchNegScanOk', { n: savedCount }));
      // The existing library-changed event refreshes grid and thumbnails after scanning.
    }));
});
el('library-view').querySelector('.toolbar')?.append(batchNegativeButton);

// KR_FILMROLL_WIZARD_V1: guided, read-only preview before existing actions.
const filmrollButton = document.createElement('button');
filmrollButton.type = 'button';
filmrollButton.className = 'small';
filmrollButton.dataset.tbGroup = 'negative';
filmrollButton.textContent = t('main.wizardBtn');
filmrollButton.title = `${t('main.wizardTip')} (${negRawScopeShort()})`;
filmrollButton.addEventListener('click', () => {
  void import('./negative/filmrollWizard').then(({ openFilmrollWizard }) =>
    openFilmrollWizard({
      selected: selectedFiles(),
      rawRe: RAW_NAME_RE,
      onStatus: setStatus,
      onPasteBase: () => pasteBaseButton.click(),
      onBatchExport: () => batchNegativeButton.click(),
    }));
});
el('library-view').querySelector('.toolbar')?.append(filmrollButton);
