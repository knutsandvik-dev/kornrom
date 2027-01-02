import { listen } from "@tauri-apps/api/event";
// Sentral Innstillinger-dialog (Ctrl+,): mapper for import/eksport, sikkerhetskopi og redigeringsvalg.
import { open as openDirDialog } from "@tauri-apps/plugin-dialog";
import { isOnboardingDismissed, setOnboardingDismissed } from "./onboardingTour";
import {
  api,
  applyRelocatedFiles,
  getAppConfig,
  importLightroomLrcat,
  importLightroomPresets,
  importLightroomXmp,
  lensfunStatus,
  lensfunUpdateDb,
  openBackupFolder,
  openDataFolder,
  runCatalogQuickCheck,
  saveAppConfig,
  scanLightroomLrcat,
  scanLightroomXmp,
  scanRelocatedFiles,
  segClearMaskCache,
  segDownloadHdModel,
  segStatus,
  sendAnonymousPing,
  type AppConfigView,
  type DefaultExportFormat,
  type DefaultNegativeMode,
  type ImportSubfolderMode,
  type RootInfo,
} from "../api";
import { clearAiMaskMemoryCache } from "../develop/aiMaskCache";
import { persistCatalogSetting } from "../util/catalogSettings";
import { applyHtmlTranslations, getLocale, setLocale, t, type Locale } from "../i18n";
import { createHelpBadge } from "./helpDialog";
import { openSetupWizard } from "./setupWizard";
import "./settingsDialog.css";

const EDITOR_MODE_KEY = "kornrom.ui31.mode.v1";
const PROOF_BG_KEY = "kornrom.proofingBg.v1";

type TabId = "paths" | "backup" | "editor" | "lightroom";

function btn(text: string, cls = "small"): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = cls;
  b.textContent = text;
  return b;
}

function formatMb(bytes: number): string {
  return bytes >= 1024 * 1024
    ? `${(bytes / (1024 * 1024)).toFixed(1)} MB`
    : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function initSettingsDialog(setGlobalStatus: (msg: string, isError?: boolean) => void): { open: (tab?: TabId) => void } {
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

  const dialog = document.createElement("dialog");
  dialog.className = "kr-settings-dialog";
  dialog.setAttribute("aria-labelledby", "kr-settings-title");

  const shell = document.createElement("div");
  shell.className = "kr-settings-shell";

  const head = document.createElement("div");
  head.className = "kr-settings-head";
  const h2 = document.createElement("h2");
  h2.id = "kr-settings-title";
  h2.textContent = t("settings.title");
  const shortcut = document.createElement("span");
  shortcut.className = "kr-settings-shortcut";
  shortcut.textContent = "Ctrl+,";
  const helpBadge = createHelpBadge(() => (activeTab === "lightroom" ? "lightroom" : "safety"));
  const headRight = document.createElement("div");
  headRight.style.cssText = "display:flex;align-items:center;gap:8px;margin-left:auto;";
  headRight.append(shortcut, helpBadge);
  head.append(h2, headRight);

  const tabBar = document.createElement("div");
  tabBar.className = "kr-settings-tabs";
  tabBar.setAttribute("role", "tablist");

  const body = document.createElement("div");
  body.className = "kr-settings-body";

  // Draft state
  let loaded: AppConfigView | null = null;
  let language: Locale = getLocale();
  let importDestDir: string | null = null;
  let importSubfolderMode: ImportSubfolderMode = "none";
  let importSubfolderTemplate = "{YYYY}/{YY}{MM}{DD}";
  let exportDestDir: string | null = null;
  let defaultExportFormat: DefaultExportFormat = "jpeg";
  let defaultExportQuality = 90;
  let defaultNegativeMode: DefaultNegativeMode = "color";
  let backupDir: string | null = null;
  let autoBackupKeep = 14;
  let telemetryOptIn = false;
  let telemetryEndpoint: string | null = null;
  let telemetryReadToken: string | null = null;
  let editorMode: "simple" | "advanced" = "simple";
  let proofingBg: "dark" | "gray" | "light" = "dark";
  let activeTab: TabId = "paths";

  const makePathPicker = (
    labelText: string,
    hintText: string,
    emptyText: string,
    onPick: (path: string) => void,
    onClear: () => void,
    clearLabel = "Nullstill",
  ) => {
    const wrap = document.createElement("div");
    wrap.className = "kr-settings-field";
    const label = document.createElement("div");
    label.className = "kr-settings-label";
    label.textContent = labelText;
    const row = document.createElement("div");
    row.className = "kr-settings-path-row";
    const pathEl = document.createElement("div");
    pathEl.className = "kr-settings-path is-empty";
    pathEl.textContent = emptyText;
    const pickBtn = btn(t("action.chooseFolder"));
    const clearBtn = btn(clearLabel);
    pickBtn.addEventListener("click", async () => {
      try {
        const picked = await openDirDialog({ directory: true, multiple: false, title: labelText });
        if (typeof picked === "string") onPick(picked);
      } catch (err) {
        setStatus(t("settings.err.picker", { err: String(err) }), true);
      }
    });
    clearBtn.addEventListener("click", () => onClear());
    row.append(pathEl, pickBtn, clearBtn);
    const hint = document.createElement("p");
    hint.className = "kr-settings-hint";
    hint.textContent = hintText;
    wrap.append(label, row, hint);
    return {
      wrap,
      setValue(val: string | null, fallbackLabel?: string) {
        if (val) {
          pathEl.textContent = val;
          pathEl.title = val;
          pathEl.classList.remove("is-empty");
          clearBtn.disabled = false;
        } else {
          pathEl.textContent = fallbackLabel ?? emptyText;
          pathEl.title = fallbackLabel ?? "";
          pathEl.classList.add("is-empty");
          clearBtn.disabled = true;
        }
      },
    };
  };

  // --- Pane 1: Mapper og import ---
  const pathsPane = document.createElement("div");
  pathsPane.className = "kr-settings-pane";
  pathsPane.setAttribute("role", "tabpanel");

  const importPicker = makePathPicker(
    t("settings.importDest.label"),
    t("settings.importDest.hint"),
    t("settings.importDest.empty"),
    (p) => { importDestDir = p; syncUi(); },
    () => { importDestDir = null; syncUi(); },
    t("action.reset"),
  );
  const exportPicker = makePathPicker(
    t("settings.exportDest.label"),
    t("settings.exportDest.hint"),
    t("settings.exportDest.empty"),
    (p) => { exportDestDir = p; syncUi(); },
    () => { exportDestDir = null; syncUi(); },
    t("action.reset"),
  );
  const subfolderField = document.createElement("div");
  subfolderField.className = "kr-settings-field";
  const subfolderLabel = document.createElement("label");
  subfolderLabel.htmlFor = "kr-settings-subfolder";
  subfolderLabel.textContent = t("settings.subfolder.label");
  const subfolderSelect = document.createElement("select");
  subfolderSelect.id = "kr-settings-subfolder";
  subfolderSelect.className = "kr-settings-number";
  subfolderSelect.style.width = "260px";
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
  const templateInput = document.createElement("input");
  templateInput.type = "text";
  templateInput.maxLength = 80;
  templateInput.className = "kr-settings-number";
  templateInput.style.width = "260px";
  templateInput.placeholder = "{YYYY}/{YY}{MM}{DD}";
  templateInput.setAttribute("aria-label", t("settings.subfolder.customAria"));
  const subfolderPreview = document.createElement("p");
  subfolderPreview.className = "kr-settings-hint";
  const renderSubfolderPreview = () => {
    templateInput.hidden = importSubfolderMode !== "custom";
    const exampleMap: Record<ImportSubfolderMode, string> = {
      none: t("settings.subfolder.noneExample"),
      year_yymmdd: "2026/261223/IMG_0001.RAF",
      year_date: "2026/2026-12-23/IMG_0001.RAF",
      year_yyyymmdd: "2026/20261223/IMG_0001.RAF",
      year_month: "2026/12/IMG_0001.RAF",
      year_month_day: "2026/12/23/IMG_0001.RAF",
      date_flat: "2026-12-23/IMG_0001.RAF",
      custom: `${(importSubfolderTemplate.trim() || "{YYYY}/{YY}{MM}{DD}")
        .replace(/\{YYYY\}/g, "2026")
        .replace(/\{YY\}/g, "26")
        .replace(/\{MM\}/g, "12")
        .replace(/\{DD\}/g, "23")}/IMG_0001.RAF`,
    };
    subfolderPreview.textContent = t("settings.subfolder.example", { path: exampleMap[importSubfolderMode] });
  };
  const VALID_SUBFOLDER_MODES = new Set<ImportSubfolderMode>([
    "none", "year_yymmdd", "year_date", "year_yyyymmdd", "year_month", "year_month_day", "date_flat", "custom",
  ]);
  subfolderSelect.addEventListener("change", () => {
    const v = subfolderSelect.value as ImportSubfolderMode;
    importSubfolderMode = VALID_SUBFOLDER_MODES.has(v) ? v : "none";
    renderSubfolderPreview();
  });
  templateInput.addEventListener("input", () => {
    importSubfolderTemplate = templateInput.value;
    renderSubfolderPreview();
  });
  const subfolderHint = document.createElement("p");
  subfolderHint.className = "kr-settings-hint";
  subfolderHint.textContent = t("settings.subfolder.hint");
  subfolderField.append(subfolderLabel, subfolderSelect, templateInput, subfolderPreview, subfolderHint);

  const relocField = document.createElement("div");
  relocField.className = "kr-settings-field";
  const relocLabel = document.createElement("div");
  relocLabel.className = "kr-settings-label";
  relocLabel.textContent = t("settings.reloc.label");
  const relocHint = document.createElement("p");
  relocHint.className = "kr-settings-hint";
  relocHint.textContent = t("settings.reloc.hint");
  const relocRow = document.createElement("div");
  relocRow.className = "kr-settings-inline";
  const relocPickBtn = btn(t("settings.reloc.pick"));
  const relocApplyBtn = btn(t("settings.reloc.apply"), "primary");
  relocApplyBtn.disabled = true;
  const relocReport = document.createElement("p");
  relocReport.className = "kr-settings-health";
  relocReport.hidden = true;
  let relocDir = "";

  relocPickBtn.addEventListener("click", async () => {
    try {
      const picked = await openDirDialog({ directory: true, multiple: false, title: t("settings.reloc.pickTitle") });
      if (typeof picked !== "string") return;
      relocDir = picked;
      relocPickBtn.disabled = true;
      relocApplyBtn.disabled = true;
      relocReport.hidden = false;
      relocReport.className = "kr-settings-health";
      relocReport.textContent = t("settings.reloc.scanning");
      const prev = await scanRelocatedFiles(relocDir);
      if (prev.missingCount === 0) {
        relocReport.className = "kr-settings-health is-ok";
        relocReport.textContent = t("settings.reloc.noneMissing");
        return;
      }
      if (prev.matchedCount === 0) {
        relocReport.textContent = t("settings.reloc.noMatch", { n: prev.missingCount });
        return;
      }
      const amb = prev.ambiguousCount > 0 ? t("settings.reloc.ambSuffix", { n: prev.ambiguousCount }) : "";
      relocReport.className = "kr-settings-health is-ok";
      relocReport.textContent = t("settings.reloc.found", { matched: prev.matchedCount, missing: prev.missingCount, amb });
      relocApplyBtn.disabled = false;
    } catch (err) {
      relocReport.hidden = false;
      relocReport.className = "kr-settings-health is-err";
      relocReport.textContent = t("settings.reloc.scanErr", { err: String(err) });
    } finally {
      relocPickBtn.disabled = false;
    }
  });

  relocApplyBtn.addEventListener("click", async () => {
    if (!relocDir) return;
    relocPickBtn.disabled = true;
    relocApplyBtn.disabled = true;
    relocReport.hidden = false;
    relocReport.className = "kr-settings-health";
    relocReport.textContent = t("settings.reloc.applying");
    try {
      const r = await applyRelocatedFiles(relocDir);
      const conf = r.skippedConflicts > 0 ? t("settings.reloc.confSuffix", { n: r.skippedConflicts }) : "";
      relocReport.className = "kr-settings-health is-ok";
      relocReport.textContent = t("settings.reloc.applied", { n: r.updatedFiles, conf });
      window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
    } catch (err) {
      relocReport.className = "kr-settings-health is-err";
      relocReport.textContent = t("settings.reloc.applyErr", { err: String(err) });
    } finally {
      relocPickBtn.disabled = false;
    }
  });

  relocRow.append(relocPickBtn, relocApplyBtn);
  relocField.append(relocLabel, relocHint, relocRow, relocReport);

  // --- Bibliotekets rotmapper ---
  const rootsField = document.createElement("div");
  rootsField.className = "kr-settings-field";
  const rootsLabel = document.createElement("div");
  rootsLabel.className = "kr-settings-label";
  rootsLabel.textContent = t("settings.roots.label");
  const rootsHint = document.createElement("p");
  rootsHint.className = "kr-settings-hint";
  rootsHint.textContent = t("settings.roots.hint");
  const rootsBtns = document.createElement("div");
  rootsBtns.className = "kr-settings-path-row";
  const addRootBtn = btn(t("settings.roots.add"), "small is-primary");
  const wizardBtn = btn(t("settings.roots.openWizard"), "small");
  wizardBtn.addEventListener("click", () => {
    dialog.close();
    openSetupWizard(() => window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported")));
  });
  rootsBtns.append(addRootBtn, wizardBtn);
  const rootsSummaryEl = document.createElement("p");
  rootsSummaryEl.className = "kr-settings-hint";
  rootsSummaryEl.style.margin = "4px 0 0";
  rootsSummaryEl.hidden = true;
  const rootsListEl = document.createElement("div");
  rootsListEl.className = "kr-roots-list";

  let rootItems: RootInfo[] = [];
  const renderRootsList = (): void => {
    if (!rootItems.length) {
      rootsSummaryEl.hidden = true;
      const empty = document.createElement("p");
      empty.className = "kr-settings-hint";
      empty.textContent = t("settings.roots.empty");
      rootsListEl.replaceChildren(empty);
      return;
    }
    const totalFiles = rootItems.reduce((sum, r) => sum + r.fileCount, 0);
    rootsSummaryEl.hidden = false;
    rootsSummaryEl.textContent = t("settings.roots.summary", { roots: rootItems.length, files: totalFiles });
    rootsListEl.replaceChildren(
      ...rootItems.map((r) => {
        const row = document.createElement("div");
        row.className = "kr-setup-root-row";
        const meta = document.createElement("div");
        meta.className = "kr-setup-root-meta";
        const nm = document.createElement("span");
        nm.className = "kr-setup-root-name";
        const dot = document.createElement("span");
        dot.className = `kr-setup-root-dot${r.online ? "" : " is-off"}`;
        nm.append(dot, document.createTextNode(`${r.name} · ${t("settings.roots.files", { n: r.fileCount })}`));
        const pt = document.createElement("span");
        pt.className = "kr-setup-root-path";
        pt.textContent = r.path;
        pt.title = r.path;
        meta.append(nm, pt);

        const acts = document.createElement("div");
        acts.className = "kr-root-actions";
        const scanB = btn(t("settings.roots.rescan"));
        scanB.disabled = !r.online;
        scanB.addEventListener("click", async () => {
          scanB.disabled = true;
          try {
            await api.rescanRoot(r.id);
            setStatus(`${r.name}: skanner…`);
          } catch (err) {
            setStatus(String(err), true);
          } finally {
            scanB.disabled = !r.online;
          }
        });
        const rmB = btn(t("settings.roots.remove"));
        rmB.addEventListener("click", async () => {
          try {
            await api.removeLibraryRoot(r.id);
            await loadRootsList();
            window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
          } catch (err) {
            setStatus(String(err), true);
          }
        });
        acts.append(scanB, rmB);
        row.append(meta, acts);
        return row;
      }),
    );
  };

  const loadRootsList = async (): Promise<void> => {
    try {
      rootItems = await api.libraryOverview();
    } catch {
      rootItems = [];
    }
    renderRootsList();
  };

  addRootBtn.addEventListener("click", async () => {
    try {
      const picked = await openDirDialog({ directory: true, multiple: true, title: t("settings.roots.add") });
      const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
      if (!paths.length) return;
      const res = await api.addLibraryRoots(paths);
      if (res.skipped.length) {
        setStatus(res.skipped.map((s) => `${s.path}: ${s.reason}`).join(" · "), true);
      }
      await loadRootsList();
      window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
    } catch (err) {
      setStatus(String(err), true);
    }
  });
  rootsField.append(rootsLabel, rootsHint, rootsBtns, rootsSummaryEl, rootsListEl);

  // --- Lensfun objektivdatabase ---
  const lfField = document.createElement("div");
  lfField.className = "kr-settings-field";
  const lfLabel = document.createElement("div");
  lfLabel.className = "kr-settings-label";
  lfLabel.textContent = t("settings.lensfun.label");
  const lfHint = document.createElement("p");
  lfHint.className = "kr-settings-hint";
  lfHint.textContent = t("settings.lensfun.hint");
  const lfRow = document.createElement("div");
  lfRow.className = "kr-settings-path-row";
  const lfStatusEl = document.createElement("div");
  lfStatusEl.className = "kr-settings-path";
  lfStatusEl.textContent = "…";
  const lfUpdateBtn = btn(t("settings.lensfun.update"), "small");
  const loadLensfunStatus = async (): Promise<void> => {
    try {
      const st = await lensfunStatus();
      lfStatusEl.textContent = st.builtinOnly
        ? t("settings.lensfun.builtin", { n: st.lensCount })
        : t("settings.lensfun.full", { n: st.lensCount, files: st.downloadedFiles });
      lfStatusEl.title = st.dbDir;
    } catch (err) {
      lfStatusEl.textContent = String(err);
    }
  };
  lfUpdateBtn.addEventListener("click", async () => {
    lfUpdateBtn.disabled = true;
    lfUpdateBtn.textContent = t("settings.lensfun.updating");
    try {
      const st = await lensfunUpdateDb();
      lfStatusEl.textContent = t("settings.lensfun.updated", { n: st.lensCount, files: st.downloadedFiles });
      setStatus(lfStatusEl.textContent);
    } catch (err) {
      setStatus(String(err), true);
    } finally {
      lfUpdateBtn.disabled = false;
      lfUpdateBtn.textContent = t("settings.lensfun.update");
    }
  });
  lfRow.append(lfStatusEl, lfUpdateBtn);
  lfField.append(lfLabel, lfHint, lfRow);

  pathsPane.append(rootsField, lfField, importPicker.wrap, subfolderField, exportPicker.wrap, relocField);

  // --- Pane 2: Sikkerhetskopi og data ---
  const backupPane = document.createElement("div");
  backupPane.className = "kr-settings-pane";
  backupPane.setAttribute("role", "tabpanel");

  const backupPicker = makePathPicker(
    t("settings.backupDir.label"),
    t("settings.backupDir.hint"),
    t("settings.backupDir.empty"),
    (p) => { backupDir = p; syncUi(); },
    () => { backupDir = null; syncUi(); },
    t("action.useDefault"),
  );

  const keepField = document.createElement("div");
  keepField.className = "kr-settings-field";
  const keepLabel = document.createElement("label");
  keepLabel.htmlFor = "kr-settings-keep";
  keepLabel.textContent = t("settings.backupKeep.label");
  const keepRow = document.createElement("div");
  keepRow.className = "kr-settings-inline";
  const keepInput = document.createElement("input");
  keepInput.id = "kr-settings-keep";
  keepInput.type = "number";
  keepInput.min = "1";
  keepInput.max = "200";
  keepInput.step = "1";
  keepInput.className = "kr-settings-number";
  keepInput.addEventListener("input", () => {
    const n = Math.round(Number(keepInput.value));
    if (Number.isFinite(n)) autoBackupKeep = Math.min(200, Math.max(1, n));
  });
  const keepNote = document.createElement("span");
  keepNote.className = "kr-settings-hint";
  keepNote.textContent = t("settings.backupKeep.note");
  keepRow.append(keepInput, keepNote);
  keepField.append(keepLabel, keepRow);

  const toolsField = document.createElement("div");
  toolsField.className = "kr-settings-field";
  const toolsLabel = document.createElement("div");
  toolsLabel.className = "kr-settings-label";
  toolsLabel.textContent = t("settings.tools.label");
  const toolsRow = document.createElement("div");
  toolsRow.className = "kr-settings-inline";
  const openBackupBtn = btn(t("settings.tools.openBackup"));
  const openDataBtn = btn(t("settings.tools.openData"));
  const checkDbBtn = btn(t("settings.tools.checkDb"));
  const healthEl = document.createElement("p");
  healthEl.className = "kr-settings-health";
  healthEl.hidden = true;

  openBackupBtn.addEventListener("click", () => {
    void openBackupFolder().catch((err) => setStatus(t("settings.err.openBackup", { err: String(err) }), true));
  });
  openDataBtn.addEventListener("click", () => {
    void openDataFolder().catch((err) => setStatus(t("settings.err.openData", { err: String(err) }), true));
  });
  checkDbBtn.addEventListener("click", async () => {
    checkDbBtn.disabled = true;
    healthEl.hidden = false;
    healthEl.className = "kr-settings-health";
    healthEl.textContent = t("settings.health.checking");
    try {
      const res = await runCatalogQuickCheck();
      healthEl.className = `kr-settings-health ${res.ok ? "is-ok" : "is-err"}`;
      healthEl.textContent = res.ok
        ? t("settings.health.ok", { files: res.files, rolls: res.filmRolls, tables: res.tables, size: formatMb(res.bytes) })
        : t("settings.health.mismatch", { msg: res.quickCheck });
    } catch (err) {
      healthEl.className = "kr-settings-health is-err";
      healthEl.textContent = t("settings.health.err", { err: String(err) });
    } finally {
      checkDbBtn.disabled = false;
    }
  });
  const clearAiCacheBtn = btn(t("settings.tools.clearAiCache"));
  clearAiCacheBtn.addEventListener("click", async () => {
    clearAiCacheBtn.disabled = true;
    try {
      const res = await segClearMaskCache();
      clearAiMaskMemoryCache();
      healthEl.hidden = false;
      healthEl.className = "kr-settings-health is-ok";
      healthEl.textContent = t("settings.tools.aiCacheCleared", {
        files: res.filesRemoved,
        size: formatMb(res.bytesFreed),
      });
    } catch (err) {
      healthEl.hidden = false;
      healthEl.className = "kr-settings-health is-err";
      healthEl.textContent = String(err);
    } finally {
      clearAiCacheBtn.disabled = false;
    }
  });
  const hdAiBtn = btn(t("settings.tools.downloadHdSeg"));
  hdAiBtn.addEventListener("click", async () => {
    hdAiBtn.disabled = true;
    try {
      const st = await segStatus();
      if (st.hasHd) {
        healthEl.hidden = false;
        healthEl.className = "kr-settings-health is-ok";
        healthEl.textContent = t("settings.tools.hdSegReady");
        return;
      }
      healthEl.hidden = false;
      healthEl.className = "kr-settings-health is-ok";
      healthEl.textContent = t("settings.tools.hdSegDownloading");
      const updated = await segDownloadHdModel();
      clearAiMaskMemoryCache();
      healthEl.textContent = updated.hasHd ? t("settings.tools.hdSegReady") : t("settings.tools.hdSegDownloading");
    } catch (err) {
      healthEl.hidden = false;
      healthEl.className = "kr-settings-health is-err";
      healthEl.textContent = String(err);
    } finally {
      hdAiBtn.disabled = false;
    }
  });
  toolsRow.append(openBackupBtn, openDataBtn, checkDbBtn, hdAiBtn, clearAiCacheBtn);
  toolsField.append(toolsLabel, toolsRow, healthEl);

  // --- GDPR opt-in anonym bruksstatistikk (AV som standard) ---
  const telField = document.createElement("div");
  telField.className = "kr-settings-field";
  const telLabel = document.createElement("div");
  telLabel.className = "kr-settings-label";
  telLabel.textContent = t("settings.telemetry.label");
  const telLbl = document.createElement("label");
  telLbl.className = "kr-settings-hint";
  telLbl.style.display = "flex";
  telLbl.style.alignItems = "center";
  telLbl.style.gap = "6px";
  telLbl.style.color = "var(--text, #e6e6ea)";
  const telCb = document.createElement("input");
  telCb.type = "checkbox";
  telCb.checked = false;
  telCb.addEventListener("change", () => { telemetryOptIn = telCb.checked; });
  telLbl.append(telCb, document.createTextNode(t("settings.telemetry.optIn")));
  const telHint = document.createElement("p");
  telHint.className = "kr-settings-hint";
  telHint.textContent = t("settings.telemetry.hint");
  const telEndpointLbl = document.createElement("label");
  telEndpointLbl.className = "kr-settings-hint";
  telEndpointLbl.textContent = t("settings.telemetry.endpointLbl");
  const telEndpointInput = document.createElement("input");
  telEndpointInput.type = "url";
  telEndpointInput.className = "kr-settings-path";
  telEndpointInput.placeholder = "https://skimre-stats.knut-sandvik.workers.dev";
  telEndpointInput.addEventListener("input", () => {
    telemetryEndpoint = telEndpointInput.value.trim() || null;
  });
  const telTokenLbl = document.createElement("label");
  telTokenLbl.className = "kr-settings-hint";
  telTokenLbl.textContent = t("settings.telemetry.readTokenLbl");
  const telTokenInput = document.createElement("input");
  telTokenInput.type = "password";
  telTokenInput.className = "kr-settings-path";
  telTokenInput.placeholder = t("settings.telemetry.readTokenPh");
  telTokenInput.autocomplete = "off";
  telTokenInput.addEventListener("input", () => {
    telemetryReadToken = telTokenInput.value.trim() || null;
  });
  const telAdv = document.createElement("details");
  telAdv.className = "kr-settings-adv";
  const telAdvSum = document.createElement("summary");
  telAdvSum.textContent = t("settings.telemetry.advanced");
  const telAdvBody = document.createElement("div");
  telAdvBody.className = "kr-settings-adv-body";
  telAdvBody.append(telEndpointLbl, telEndpointInput, telTokenLbl, telTokenInput);
  telAdv.append(telAdvSum, telAdvBody);
  const telRow = document.createElement("div");
  telRow.className = "kr-settings-inline";
  const telPingBtn = btn(t("settings.telemetry.testBtn"));
  const telReport = document.createElement("p");
  telReport.className = "kr-settings-health";
  telReport.hidden = true;
  telPingBtn.addEventListener("click", async () => {
    telPingBtn.disabled = true;
    telReport.hidden = false;
    telReport.className = "kr-settings-health";
    try {
      const p = await sendAnonymousPing();
      telReport.className = "kr-settings-health is-ok";
      telReport.textContent = t("settings.telemetry.sent", { json: JSON.stringify(p) });
    } catch (err) {
      telReport.className = "kr-settings-health is-err";
      telReport.textContent = String(err);
    } finally {
      telPingBtn.disabled = false;
    }
  });
  telRow.append(telPingBtn);
  telField.append(telLabel, telLbl, telHint, telRow, telReport, telAdv);

  backupPane.append(backupPicker.wrap, keepField, toolsField, telField);

  // --- Pane 3: Redigering ---
  const editorPane = document.createElement("div");
  editorPane.className = "kr-settings-pane";
  editorPane.setAttribute("role", "tabpanel");

  const makeSegmented = <T extends string>(
    labelText: string,
    hintText: string,
    options: ReadonlyArray<{ value: T; label: string }>,
    getVal: () => T,
    onSet: (v: T) => void,
  ) => {
    const field = document.createElement("div");
    field.className = "kr-settings-field";
    const label = document.createElement("div");
    label.className = "kr-settings-label";
    label.textContent = labelText;
    const seg = document.createElement("div");
    seg.className = "kr-settings-seg";
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", labelText);
    const buttons = options.map((opt) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = opt.label;
      b.addEventListener("click", () => {
        onSet(opt.value);
        sync();
      });
      seg.append(b);
      return { b, value: opt.value };
    });
    const sync = () => {
      const cur = getVal();
      for (const { b, value } of buttons) b.setAttribute("aria-pressed", String(value === cur));
    };
    const hint = document.createElement("p");
    hint.className = "kr-settings-hint";
    hint.textContent = hintText;
    field.append(label, seg, hint);
    return { field, sync };
  };

  const modeSeg = makeSegmented(
    t("settings.editorMode.label"),
    t("settings.editorMode.hint"),
    [{ value: "simple", label: t("wf.simple") }, { value: "advanced", label: t("wf.advanced") }],
    () => editorMode,
    (v) => { editorMode = v; },
  );
  const bgSeg = makeSegmented(
    t("settings.bg.label"),
    t("settings.bg.hint"),
    [
      { value: "dark", label: t("settings.bg.dark") },
      { value: "gray", label: t("settings.bg.gray") },
      { value: "light", label: t("settings.bg.light") },
    ],
    () => proofingBg,
    (v) => { proofingBg = v; },
  );
  const exportDefField = document.createElement("div");
  exportDefField.className = "kr-settings-field";
  const exportDefLabel = document.createElement("label");
  exportDefLabel.htmlFor = "kr-settings-exp-format";
  exportDefLabel.textContent = t("settings.expDef.label");
  const exportDefRow = document.createElement("div");
  exportDefRow.className = "kr-settings-inline";
  const expFormatSelect = document.createElement("select");
  expFormatSelect.id = "kr-settings-exp-format";
  expFormatSelect.className = "kr-settings-number";
  expFormatSelect.style.width = "195px";
  expFormatSelect.append(
    new Option("JPEG", "jpeg"),
    new Option("PNG", "png"),
    new Option("TIFF", "tiff"),
    new Option(getLocale() === "en" ? "WebP (Lossless 8-bit)" : t("export.fmtWebp"), "webp"),
    new Option("AVIF", "avif"),
  );
  expFormatSelect.addEventListener("change", () => {
    const v = expFormatSelect.value;
    if (v === "jpeg" || v === "png" || v === "tiff" || v === "webp" || v === "avif") {
      defaultExportFormat = v;
    }
  });
  const expQualInput = document.createElement("input");
  expQualInput.type = "number";
  expQualInput.min = "1";
  expQualInput.max = "100";
  expQualInput.step = "1";
  expQualInput.className = "kr-settings-number";
  expQualInput.setAttribute("aria-label", t("settings.expDef.qualAria"));
  expQualInput.addEventListener("input", () => {
    const n = Math.round(Number(expQualInput.value));
    if (Number.isFinite(n)) defaultExportQuality = Math.min(100, Math.max(1, n));
  });
  const expQualNote = document.createElement("span");
  expQualNote.className = "kr-settings-hint";
  expQualNote.textContent = t("settings.expDef.note");
  exportDefRow.append(expFormatSelect, expQualInput, expQualNote);
  exportDefField.append(exportDefLabel, exportDefRow);

  const negSeg = makeSegmented<DefaultNegativeMode>(
    t("settings.negMode.label"),
    t("settings.negMode.hint"),
    [
      { value: "color", label: t("settings.negMode.color") },
      { value: "bw", label: t("settings.negMode.bw") },
      { value: "slide", label: t("settings.negMode.slide") },
    ],
    () => defaultNegativeMode,
    (v) => { defaultNegativeMode = v; },
  );

  const langSeg = makeSegmented<Locale>(
    t("settings.lang.label"),
    t("settings.lang.hint"),
    [
      { value: "nb", label: "Norsk" },
      { value: "en", label: "English" },
      { value: "se", label: "Davvisámegiella" },
    ],
    () => language,
    (v) => { language = v; },
  );

  const tourLbl = document.createElement("label");
  tourLbl.className = "kr-settings-hint";
  tourLbl.style.display = "flex";
  tourLbl.style.alignItems = "center";
  tourLbl.style.gap = "6px";
  tourLbl.style.color = "var(--text, #e6e6ea)";
  const tourCb = document.createElement("input");
  tourCb.type = "checkbox";
  tourCb.checked = !isOnboardingDismissed();
  tourCb.addEventListener("change", () => setOnboardingDismissed(!tourCb.checked));
  tourLbl.append(tourCb, document.createTextNode(t("settings.showTourOnStartup")));
  const tourField = document.createElement("div");
  tourField.className = "kr-settings-field";
  const tourHint = document.createElement("p");
  tourHint.className = "kr-settings-hint";
  tourHint.textContent = t("settings.showTourHint");
  tourField.append(tourLbl, tourHint);

  editorPane.append(langSeg.field, tourField, modeSeg.field, bgSeg.field, exportDefField, negSeg.field);

  // --- Pane 4: Lightroom ---
  const lrPane = document.createElement("div");
  lrPane.className = "kr-settings-pane";
  lrPane.setAttribute("role", "tabpanel");

  const lrPresetField = document.createElement("div");
  lrPresetField.className = "kr-settings-field";
  const lrPresetLabel = document.createElement("div");
  lrPresetLabel.className = "kr-settings-label";
  lrPresetLabel.textContent = t("settings.lrPreset.label");
  const lrPresetHint = document.createElement("p");
  lrPresetHint.className = "kr-settings-hint";
  lrPresetHint.textContent = t("settings.lrPreset.hint");
  const lrPresetRow = document.createElement("div");
  lrPresetRow.className = "kr-settings-inline";
  const lrPresetBtn = btn(t("settings.lrPreset.btn"));
  const lrPresetReport = document.createElement("p");
  lrPresetReport.className = "kr-settings-health";
  lrPresetReport.hidden = true;
  lrPresetBtn.addEventListener("click", async () => {
    try {
      const picked = await openDirDialog({
        multiple: true,
        directory: false,
        title: t("settings.lrPreset.pickTitle"),
        filters: [{ name: t("settings.lrPreset.filterName"), extensions: ["xmp", "lrtemplate"] }],
      });
      const paths = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
      if (!paths.length) return;
      lrPresetBtn.disabled = true;
      lrPresetReport.hidden = false;
      lrPresetReport.className = "kr-settings-health";
      lrPresetReport.textContent = paths.length === 1
        ? t("settings.lrPreset.importingOne")
        : t("settings.lrPreset.importingMany", { n: paths.length });
      const rep = await importLightroomPresets(paths);
      const parts = [
        t("settings.lrPreset.imported", { n: rep.imported }),
        t("settings.lrPreset.updated", { n: rep.updated }),
      ];
      if (rep.skippedFiles.length) parts.push(t("settings.lrPreset.skipped", { n: rep.skippedFiles.length }));
      const note = rep.unsupportedNotes.length ? t("settings.lrPreset.unsupported", { notes: rep.unsupportedNotes.join(", ") }) : "";
      lrPresetReport.className = `kr-settings-health ${rep.imported + rep.updated > 0 ? "is-ok" : "is-err"}`;
      lrPresetReport.textContent = `${parts.join(" · ")}${note}`;
      if (rep.imported + rep.updated > 0) {
        window.dispatchEvent(new CustomEvent("kornrom:lightroom-presets-imported"));
      }
    } catch (err) {
      lrPresetReport.hidden = false;
      lrPresetReport.className = "kr-settings-health is-err";
      lrPresetReport.textContent = t("settings.lrPreset.err", { err: String(err) });
    } finally {
      lrPresetBtn.disabled = false;
    }
  });
  lrPresetRow.append(lrPresetBtn);
  lrPresetField.append(lrPresetLabel, lrPresetHint, lrPresetRow, lrPresetReport);

  const lrXmpField = document.createElement("div");
  lrXmpField.className = "kr-settings-field";
  const lrXmpLabel = document.createElement("div");
  lrXmpLabel.className = "kr-settings-label";
  lrXmpLabel.textContent = t("settings.lrXmp.label");
  const lrXmpHint = document.createElement("p");
  lrXmpHint.className = "kr-settings-hint";
  lrXmpHint.textContent = t("settings.lrXmp.hint");

  const mkCheck = (labelText: string, checked: boolean) => {
    const lbl = document.createElement("label");
    lbl.className = "kr-settings-hint";
    lbl.style.display = "flex";
    lbl.style.alignItems = "center";
    lbl.style.gap = "6px";
    lbl.style.color = "var(--text, #e6e6ea)";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.checked = checked;
    lbl.append(cb, document.createTextNode(labelText));
    return { lbl, cb };
  };
  const cbMeta = mkCheck(t("settings.lrXmp.cbMeta"), true);
  const cbEdits = mkCheck(t("settings.lrXmp.cbEdits"), true);
  const cbSkipExisting = mkCheck(t("settings.lrXmp.cbSkip"), true);

  const lrXmpRow = document.createElement("div");
  lrXmpRow.className = "kr-settings-inline";
  const lrScanBtn = btn(t("settings.lrXmp.scan"));
  const lrImportBtn = btn(t("settings.lrXmp.import"), "primary");
  lrImportBtn.disabled = true;
  const lrXmpReport = document.createElement("p");
  lrXmpReport.className = "kr-settings-health";
  lrXmpReport.hidden = true;

  lrScanBtn.addEventListener("click", async () => {
    lrScanBtn.disabled = true;
    lrImportBtn.disabled = true;
    lrXmpReport.hidden = false;
    lrXmpReport.className = "kr-settings-health";
    lrXmpReport.textContent = t("settings.lrXmp.scanning");
    try {
      const s = await scanLightroomXmp();
      if (s.xmpFound === 0) {
        lrXmpReport.textContent = t("settings.lrXmp.none", { n: s.totalFiles });
        return;
      }
      const skipNote = s.existingLumoraEdits > 0 ? t("settings.lrXmp.skipNote", { n: s.existingLumoraEdits }) : "";
      const unsup = s.unsupportedNotes.length ? t("settings.lrXmp.unsupNote", { notes: s.unsupportedNotes.join(", ") }) : "";
      lrXmpReport.className = "kr-settings-health is-ok";
      lrXmpReport.textContent = t("settings.lrXmp.found", {
        xmp: s.xmpFound,
        kw: s.withKeywords,
        marks: s.withMarks,
        text: s.withTextMeta,
        edits: s.withEdits,
        skipNote,
        unsup,
      });
      lrImportBtn.disabled = false;
    } catch (err) {
      lrXmpReport.className = "kr-settings-health is-err";
      lrXmpReport.textContent = t("settings.lrXmp.scanErr", { err: String(err) });
    } finally {
      lrScanBtn.disabled = false;
    }
  });

  lrImportBtn.addEventListener("click", async () => {
    if (!cbMeta.cb.checked && !cbEdits.cb.checked) {
      lrXmpReport.hidden = false;
      lrXmpReport.className = "kr-settings-health is-err";
      lrXmpReport.textContent = t("settings.lrXmp.needOne");
      return;
    }
    lrScanBtn.disabled = true;
    lrImportBtn.disabled = true;
    lrXmpReport.hidden = false;
    lrXmpReport.className = "kr-settings-health";
    lrXmpReport.textContent = t("settings.lrXmp.importing");
    try {
      const r = await importLightroomXmp({
        importMetadata: cbMeta.cb.checked,
        importEdits: cbEdits.cb.checked,
        skipExistingEdits: cbSkipExisting.cb.checked,
      });
      const errNote = r.errors.length ? t("settings.lrXmp.errSuffix", { n: r.errors.length }) : "";
      lrXmpReport.className = `kr-settings-health ${r.errors.length === 0 ? "is-ok" : "is-err"}`;
      lrXmpReport.textContent = t("settings.lrXmp.done", {
        processed: r.processed,
        meta: r.metadataUpdated,
        kw: r.keywordsAdded,
        written: r.editsWritten,
        skipped: r.editsSkippedExisting,
        errNote,
      });
      window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
    } catch (err) {
      lrXmpReport.className = "kr-settings-health is-err";
      lrXmpReport.textContent = t("settings.lrXmp.importErr", { err: String(err) });
    } finally {
      lrScanBtn.disabled = false;
      lrImportBtn.disabled = false;
    }
  });

  lrXmpRow.append(lrScanBtn, lrImportBtn);
  lrXmpField.append(lrXmpLabel, lrXmpHint, cbMeta.lbl, cbEdits.lbl, cbSkipExisting.lbl, lrXmpRow, lrXmpReport);

  const lrcatScopeText = (): string => {
    const loc = getLocale();
    if (loc === "en") return "Flags, ratings, color labels, keywords, collections and Develop edits (tone, color, HSL, curve, crop, grain, vignette). Not imported: local masks, healing, camera/lens profiles. Unavailable files are skipped.";
    if (loc === "se") return "Leavggat, násttit, ivdnegilkorat, čoavddasánit, čoakkáldagat ja Develop-heivehusat. Eai importerejuvvo: lokala maskat, divodeapmi, kamera-/objektiivaprofiillat.";
    return "Flagg, stjerner, fargeetiketter, nøkkelord, samlinger og redigeringer (tone, farge, HSL, kurve, utsnitt, korn, vignett). Importeres ikke: lokale masker, retusjering, kamera-/objektivprofiler. Utilgjengelige filer hoppes over.";
  };
  const lrcatLabelText = (): string => {
    const loc = getLocale();
    if (loc === "en") return "Lightroom catalog (.lrcat) — metadata, collections and Develop edits";
    if (loc === "se") return "Lightroom-kataloga (.lrcat) — metadata, čoakkáldagat ja Develop-heivehusat";
    return "Lightroom-katalog (.lrcat) — metadata, samlinger og redigeringer";
  };
  const lrcatField = document.createElement("div");
  lrcatField.className = "kr-settings-field";
  const lrcatLabel = document.createElement("div");
  lrcatLabel.className = "kr-settings-label";
  lrcatLabel.textContent = lrcatLabelText();
  const lrcatHint = document.createElement("p");
  lrcatHint.className = "kr-settings-hint";
  const lrEn = getLocale() === "en";
  lrcatHint.textContent = `${lrEn
    ? "Reads flags, stars, labels, keywords, collections and Develop edits (tone, colour, HSL, curve, crop, grain, vignette) straight from the catalog – no XMP files needed. Photos on disconnected drives are skipped and the import never stops."
    : "Leser flagg, stjerner, etiketter, nøkkelord, samlinger og redigeringer (tone, farge, HSL, kurve, utsnitt, korn, vignett) direkte fra katalogen – ingen XMP-filer trengs. Bilder på frakoblede disker hoppes over, og importen stopper aldri."} ${t("settings.lrcat.hint")}`;
  const cbCatFlags = mkCheck(t("settings.lrcat.cbFlags"), true);
  const cbCatCols = mkCheck(t("settings.lrcat.cbCols"), true);
  const cbCatKw = mkCheck(t("settings.lrcat.cbKw"), true);
  const cbCatEdits = mkCheck(lrEn ? "Develop edits (adjustments and crop)" : "Redigeringer (justeringer og utsnitt)", true);
  const cbCatKeep = mkCheck(lrEn ? "Keep existing Skimre edits" : "Behold eksisterende Skimre-redigeringer", true);
  const lrcatRow = document.createElement("div");
  lrcatRow.className = "kr-settings-inline";
  const lrcatPickBtn = btn(t("settings.lrcat.pick"));
  const lrcatImportBtn = btn(t("settings.lrcat.import"), "primary");
  lrcatImportBtn.disabled = true;
  const lrcatReport = document.createElement("p");
  lrcatReport.className = "kr-settings-health";
  lrcatReport.hidden = true;
  let lrcatPath = "";

  lrcatPickBtn.addEventListener("click", async () => {
    try {
      const picked = await openDirDialog({
        multiple: false,
        directory: false,
        title: t("settings.lrcat.pickTitle"),
        filters: [{ name: t("settings.lrcat.filterName"), extensions: ["lrcat"] }],
      });
      if (typeof picked !== "string") return;
      lrcatPath = picked;
      lrcatPickBtn.disabled = true;
      lrcatImportBtn.disabled = true;
      lrcatReport.hidden = false;
      lrcatReport.className = "kr-settings-health";
      lrcatReport.textContent = t("settings.lrcat.reading");
      const s = await scanLightroomLrcat(lrcatPath);
      if (s.matchedImages === 0) {
        lrcatReport.textContent = t("settings.lrcat.noMatch", { total: s.catalogImages });
        return;
      }
      lrcatReport.className = "kr-settings-health is-ok";
      lrcatReport.textContent = t("settings.lrcat.found", {
        matched: s.matchedImages,
        total: s.catalogImages,
        flags: s.withFlags,
        ratings: s.withRatings,
        labels: s.withLabels,
        kw: s.withKeywords,
        cols: s.collectionsCount,
      });
      if (typeof s.withEdits === "number") {
        lrcatReport.textContent += lrEn ? ` · ${s.withEdits} with Develop edits` : ` · ${s.withEdits} med redigeringer`;
      }
      lrcatImportBtn.disabled = false;
    } catch (err) {
      lrcatReport.hidden = false;
      lrcatReport.className = "kr-settings-health is-err";
      lrcatReport.textContent = t("settings.lrcat.readErr", { err: String(err) });
    } finally {
      lrcatPickBtn.disabled = false;
    }
  });

  lrcatImportBtn.addEventListener("click", async () => {
    if (!lrcatPath) return;
    lrcatPickBtn.disabled = true;
    lrcatImportBtn.disabled = true;
    lrcatReport.hidden = false;
    lrcatReport.className = "kr-settings-health";
    lrcatReport.textContent = t("settings.lrcat.importing");
    const phaseText = (phase: string): string => {
      if (phase === "read") return lrEn ? "Reading catalog copy…" : "Leser kopi av katalogen…";
      if (phase === "catalog") return lrEn ? "Importing flags, keywords and collections" : "Importerer flagg, nøkkelord og samlinger";
      if (phase === "files") return lrEn ? "Writing edits next to the photos" : "Skriver redigeringer ved siden av bildene";
      return lrEn ? "Finishing…" : "Fullfører…";
    };
    const unlisten = await listen<{ phase: string; done: number; total: number }>("lightroom-import-progress", (ev) => {
      const { phase, done, total } = ev.payload;
      lrcatReport.textContent = total > 0 ? `${phaseText(phase)} · ${done.toLocaleString()} / ${total.toLocaleString()}` : phaseText(phase);
    }).catch(() => null);
    try {
      const r = await importLightroomLrcat({
        path: lrcatPath,
        importFlags: cbCatFlags.cb.checked,
        importCollections: cbCatCols.cb.checked,
        importKeywords: cbCatKw.cb.checked,
        importEdits: cbCatEdits.cb.checked,
        skipExistingEdits: cbCatKeep.cb.checked,
      });
      lrcatReport.className = "kr-settings-health is-ok";
      lrcatReport.textContent = t("settings.lrcat.done", {
        matched: r.matchedImages,
        flags: r.flagsUpdated,
        marks: r.marksUpdated,
        kw: r.keywordsAdded,
        cols: r.collectionsCreated,
        links: r.collectionLinksAdded,
      });
      const extra: string[] = [];
      if (r.editsWritten !== undefined) extra.push(lrEn ? `${r.editsWritten} edits imported` : `${r.editsWritten} redigeringer importert`);
      if (r.editsSkippedExisting) extra.push(lrEn ? `${r.editsSkippedExisting} kept existing Skimre edits` : `${r.editsSkippedExisting} beholdt eksisterende Skimre-redigering`);
      if (r.skippedUnavailable) extra.push(lrEn ? `${r.skippedUnavailable} skipped (file/drive unavailable – run again when connected)` : `${r.skippedUnavailable} hoppet over (fil/disk utilgjengelig – kjør igjen når den er tilkoblet)`);
      if (extra.length) lrcatReport.textContent += ` · ${extra.join(" · ")}`;
      if (r.errors && r.errors.length) {
        lrcatReport.textContent += `\n${lrEn ? "Warnings" : "Advarsler"}: ${r.errors.slice(0, 5).join(" | ")}`;
      }
      window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
    } catch (err) {
      lrcatReport.className = "kr-settings-health is-err";
      lrcatReport.textContent = t("settings.lrcat.importErr", { err: String(err) });
    } finally {
      unlisten?.();
      lrcatPickBtn.disabled = false;
      lrcatImportBtn.disabled = false;
    }
  });

  lrcatRow.append(lrcatPickBtn, lrcatImportBtn);
  lrcatField.append(lrcatLabel, lrcatHint, cbCatFlags.lbl, cbCatCols.lbl, cbCatKw.lbl, cbCatEdits.lbl, cbCatKeep.lbl, lrcatRow, lrcatReport);
  lrPane.append(lrPresetField, lrXmpField, lrcatField);

  const tabs: Array<{ id: TabId; label: string; pane: HTMLElement; btnEl: HTMLButtonElement }> = [
    { id: "paths", label: t("settings.tab.paths"), pane: pathsPane, btnEl: document.createElement("button") },
    { id: "backup", label: t("settings.tab.backup"), pane: backupPane, btnEl: document.createElement("button") },
    { id: "editor", label: t("settings.tab.editor"), pane: editorPane, btnEl: document.createElement("button") },
    { id: "lightroom", label: t("settings.tab.lightroom"), pane: lrPane, btnEl: document.createElement("button") },
  ];
  for (const t of tabs) {
    t.btnEl.type = "button";
    t.btnEl.className = "kr-settings-tab";
    t.btnEl.setAttribute("role", "tab");
    t.btnEl.textContent = t.label;
    t.btnEl.addEventListener("click", () => selectTab(t.id));
    tabBar.append(t.btnEl);
  }
  const selectTab = (id: TabId) => {
    activeTab = id;
    for (const t of tabs) {
      const on = t.id === activeTab;
      t.btnEl.setAttribute("aria-selected", String(on));
      t.pane.hidden = !on;
    }
  };
  body.append(pathsPane, backupPane, editorPane, lrPane);

  // --- Footer ---
  const foot = document.createElement("div");
  foot.className = "kr-settings-foot";
  const statusEl = document.createElement("span");
  statusEl.className = "kr-settings-status";
  statusEl.setAttribute("aria-live", "polite");
  const actions = document.createElement("div");
  actions.className = "kr-settings-actions";
  const cancelBtn = btn(t("action.cancel"));
  const saveBtn = btn(t("action.save"), "primary");
  actions.append(cancelBtn, saveBtn);
  foot.append(statusEl, actions);

  const setStatus = (msg: string, isErr = false) => {
    statusEl.textContent = msg;
    statusEl.classList.toggle("is-err", isErr);
  };

  const syncUi = () => {
    importPicker.setValue(importDestDir);
    subfolderSelect.value = importSubfolderMode;
    templateInput.value = importSubfolderTemplate;
    renderSubfolderPreview();
    exportPicker.setValue(exportDestDir);
    expFormatSelect.value = defaultExportFormat;
    expQualInput.value = String(defaultExportQuality);
    negSeg.sync();
    backupPicker.setValue(backupDir, loaded ? `Standard: ${loaded.defaultBackupDir}` : undefined);
    keepInput.value = String(autoBackupKeep);
    telCb.checked = telemetryOptIn;
    telEndpointInput.value = telemetryEndpoint ?? "";
    telTokenInput.value = telemetryReadToken ?? "";
    langSeg.sync();
    modeSeg.sync();
    bgSeg.sync();
  };

  const openModal = async (tab?: TabId) => {
    if (dialog.open) return;
    if (tab) activeTab = tab;
    lrcatLabel.textContent = lrcatLabelText();
    lrcatHint.textContent = `${lrcatScopeText()} ${t("settings.lrcat.hint")}`;
    const webpOpt = expFormatSelect.querySelector<HTMLOptionElement>('option[value="webp"]');
    if (webpOpt) webpOpt.textContent = getLocale() === "en" ? "WebP (Lossless 8-bit)" : t("export.fmtWebp");
    healthEl.hidden = true;
    setStatus(t("settings.loading"));
    saveBtn.disabled = true;
    selectTab(activeTab);
    try {
      const m = localStorage.getItem(EDITOR_MODE_KEY);
      editorMode = m === "advanced" ? "advanced" : "simple";
      const bg = localStorage.getItem(PROOF_BG_KEY);
      proofingBg = bg === "gray" || bg === "light" ? bg : "dark";
    } catch { /* defaults */ }
    dialog.showModal();
    try {
      loaded = await getAppConfig();
      language = loaded.language;
      importDestDir = loaded.importDestDir;
      importSubfolderMode = loaded.importSubfolderMode;
      importSubfolderTemplate = loaded.importSubfolderTemplate;
      exportDestDir = loaded.exportDestDir;
      defaultExportFormat = loaded.defaultExportFormat;
      defaultExportQuality = loaded.defaultExportQuality;
      defaultNegativeMode = loaded.defaultNegativeMode;
      backupDir = loaded.backupDir;
      autoBackupKeep = loaded.autoBackupKeep;
      telemetryOptIn = loaded.telemetryOptIn ?? false;
      telemetryEndpoint = loaded.telemetryEndpoint ?? null;
      telemetryReadToken = loaded.telemetryReadToken ?? null;
      await loadRootsList();
      void loadLensfunStatus();
      syncUi();
      setStatus("");
      saveBtn.disabled = false;
    } catch (err) {
      setStatus(`Kunne ikke lese innstillinger: ${String(err)}`, true);
    }
  };

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    setStatus(t("settings.saving"));
    try {
      const langChanged = loaded !== null && loaded.language !== language;
      const next = await saveAppConfig({
        language,
        importDestDir,
        importSubfolderMode,
        importSubfolderTemplate,
        exportDestDir,
        defaultExportFormat,
        defaultExportQuality: Math.min(100, Math.max(1, Math.round(Number(expQualInput.value) || 90))),
        defaultNegativeMode,
        backupDir,
        autoBackupKeep: Math.min(200, Math.max(1, Math.round(Number(keepInput.value) || 14))),
        telemetryOptIn,
        telemetryEndpoint,
        telemetryReadToken,
      });
      loaded = next;
      try {
        localStorage.setItem(EDITOR_MODE_KEY, editorMode);
        localStorage.setItem(PROOF_BG_KEY, proofingBg);
      } catch { /* optional */ }
      persistCatalogSetting("editor_mode", editorMode);
      persistCatalogSetting("proofing_bg", proofingBg);
      setLocale(next.language);
      applyHtmlTranslations();
      window.dispatchEvent(new CustomEvent<AppConfigView>("kornrom:app-config-changed", { detail: next }));
      setGlobalStatus(langChanged ? t("settings.savedRestart") : t("settings.saved"));
      dialog.close();
    } catch (err) {
      setStatus(t("settings.err.save", { err: String(err) }), true);
      saveBtn.disabled = false;
    }
  });

  cancelBtn.addEventListener("click", () => dialog.close());
  trigger.addEventListener("click", () => void openModal());

  document.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && !ev.shiftKey && !ev.altKey && ev.key === ",") {
      if (document.querySelector("dialog[open]")) return;
      ev.preventDefault();
      void openModal();
    }
  });

  shell.append(head, tabBar, body, foot);
  dialog.append(shell);
  document.body.append(dialog);

  return { open: (tab?: TabId) => void openModal(tab) };
}
