// Sentral Innstillinger-dialog (Ctrl+,): mapper for import/eksport, sikkerhetskopi og redigeringsvalg.
import { open as openDirDialog } from "@tauri-apps/plugin-dialog";
import {
  getAppConfig,
  openBackupFolder,
  openDataFolder,
  runCatalogQuickCheck,
  saveAppConfig,
  type AppConfigView,
  type DefaultExportFormat,
  type DefaultNegativeMode,
  type ImportSubfolderMode,
} from "../api";
import { persistCatalogSetting } from "../util/catalogSettings";
import "./settingsDialog.css";

const EDITOR_MODE_KEY = "kornrom.ui31.mode.v1";
const PROOF_BG_KEY = "kornrom.proofingBg.v1";

type TabId = "paths" | "backup" | "editor";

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

export function initSettingsDialog(setGlobalStatus: (msg: string, isError?: boolean) => void): { open: () => void } {
  const existing = document.getElementById("kr-settings-open");
  if (existing) return { open: () => existing.click() };

  const trigger = document.createElement("button");
  trigger.id = "kr-settings-open";
  trigger.type = "button";
  trigger.className = "kr-settings-btn";
  trigger.title = "Innstillinger (Ctrl+,)";
  trigger.setAttribute("aria-label", "Innstillinger");
  trigger.textContent = "⚙ Innstillinger";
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
  h2.textContent = "Innstillinger";
  const shortcut = document.createElement("span");
  shortcut.className = "kr-settings-shortcut";
  shortcut.textContent = "Ctrl+,";
  head.append(h2, shortcut);

  const tabBar = document.createElement("div");
  tabBar.className = "kr-settings-tabs";
  tabBar.setAttribute("role", "tablist");

  const body = document.createElement("div");
  body.className = "kr-settings-body";

  // Draft state
  let loaded: AppConfigView | null = null;
  let importDestDir: string | null = null;
  let importSubfolderMode: ImportSubfolderMode = "none";
  let exportDestDir: string | null = null;
  let defaultExportFormat: DefaultExportFormat = "jpeg";
  let defaultExportQuality = 90;
  let defaultNegativeMode: DefaultNegativeMode = "color";
  let backupDir: string | null = null;
  let autoBackupKeep = 14;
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
    const pickBtn = btn("Velg mappe…");
    const clearBtn = btn(clearLabel);
    pickBtn.addEventListener("click", async () => {
      try {
        const picked = await openDirDialog({ directory: true, multiple: false, title: labelText });
        if (typeof picked === "string") onPick(picked);
      } catch (err) {
        setStatus(`Kunne ikke åpne mappevelger: ${String(err)}`, true);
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
    "Standard import-målmappe",
    "Forhåndsutfylles når du åpner «Importer bilder…». Du kan fortsatt velge en annen mappe ved import.",
    "Ingen standardmappe valgt",
    (p) => { importDestDir = p; syncUi(); },
    () => { importDestDir = null; syncUi(); },
  );
  const exportPicker = makePathPicker(
    "Standard eksportmappe",
    "Brukes som forslag i «Eksporter…» når ingen eksportmappe er satt i denne økten.",
    "Ingen standardmappe valgt",
    (p) => { exportDestDir = p; syncUi(); },
    () => { exportDestDir = null; syncUi(); },
  );
  const subfolderField = document.createElement("div");
  subfolderField.className = "kr-settings-field";
  const subfolderLabel = document.createElement("label");
  subfolderLabel.htmlFor = "kr-settings-subfolder";
  subfolderLabel.textContent = "Undermappe ved import";
  const subfolderSelect = document.createElement("select");
  subfolderSelect.id = "kr-settings-subfolder";
  subfolderSelect.className = "kr-settings-number";
  subfolderSelect.style.width = "220px";
  subfolderSelect.append(
    new Option("Ingen (behold kildestruktur)", "none"),
    new Option("ÅÅÅÅ / ÅÅÅÅ-MM-DD", "year_date"),
    new Option("ÅÅÅÅ / MM", "year_month"),
  );
  subfolderSelect.addEventListener("change", () => {
    const v = subfolderSelect.value;
    importSubfolderMode = v === "year_date" || v === "year_month" ? v : "none";
  });
  const subfolderHint = document.createElement("p");
  subfolderHint.className = "kr-settings-hint";
  subfolderHint.textContent = "Sorterer importerte filer etter fildato i undermapper inne i målmappen.";
  subfolderField.append(subfolderLabel, subfolderSelect, subfolderHint);

  pathsPane.append(importPicker.wrap, subfolderField, exportPicker.wrap);

  // --- Pane 2: Sikkerhetskopi og data ---
  const backupPane = document.createElement("div");
  backupPane.className = "kr-settings-pane";
  backupPane.setAttribute("role", "tabpanel");

  const backupPicker = makePathPicker(
    "Mappe for sikkerhetskopier",
    "Lagres utenfor katalogen i config.json slik at oppstartsgjenoppretting finner den før databasen åpnes. Eksisterende kopier blir liggende trygt i den gamle mappen.",
    "Standardmappe (Dokumenter/Kornrom-backup/automatisk)",
    (p) => { backupDir = p; syncUi(); },
    () => { backupDir = null; syncUi(); },
    "Bruk standard",
  );

  const keepField = document.createElement("div");
  keepField.className = "kr-settings-field";
  const keepLabel = document.createElement("label");
  keepLabel.htmlFor = "kr-settings-keep";
  keepLabel.textContent = "Automatiske sikkerhetskopier å beholde";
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
  keepNote.textContent = "stykker (standard: 14, gjelder ved neste automatiske backup)";
  keepRow.append(keepInput, keepNote);
  keepField.append(keepLabel, keepRow);

  const toolsField = document.createElement("div");
  toolsField.className = "kr-settings-field";
  const toolsLabel = document.createElement("div");
  toolsLabel.className = "kr-settings-label";
  toolsLabel.textContent = "Mapper og katalogkontroll";
  const toolsRow = document.createElement("div");
  toolsRow.className = "kr-settings-inline";
  const openBackupBtn = btn("Åpne backup-mappe");
  const openDataBtn = btn("Åpne datamappe");
  const checkDbBtn = btn("Kjør katalogsjekk");
  const healthEl = document.createElement("p");
  healthEl.className = "kr-settings-health";
  healthEl.hidden = true;

  openBackupBtn.addEventListener("click", () => {
    void openBackupFolder().catch((err) => setStatus(`Kunne ikke åpne backup-mappe: ${String(err)}`, true));
  });
  openDataBtn.addEventListener("click", () => {
    void openDataFolder().catch((err) => setStatus(`Kunne ikke åpne datamappe: ${String(err)}`, true));
  });
  checkDbBtn.addEventListener("click", async () => {
    checkDbBtn.disabled = true;
    healthEl.hidden = false;
    healthEl.className = "kr-settings-health";
    healthEl.textContent = "Kontrollerer katalogen (skrivebeskyttet)…";
    try {
      const res = await runCatalogQuickCheck();
      healthEl.className = `kr-settings-health ${res.ok ? "is-ok" : "is-err"}`;
      healthEl.textContent = res.ok
        ? `OK · ${res.files} bilder · ${res.filmRolls} filmruller · ${res.tables} tabeller · ${formatMb(res.bytes)}`
        : `Avvik i quick_check: ${res.quickCheck}`;
    } catch (err) {
      healthEl.className = "kr-settings-health is-err";
      healthEl.textContent = `Kunne ikke kontrollere katalogen: ${String(err)}`;
    } finally {
      checkDbBtn.disabled = false;
    }
  });
  toolsRow.append(openBackupBtn, openDataBtn, checkDbBtn);
  toolsField.append(toolsLabel, toolsRow, healthEl);

  backupPane.append(backupPicker.wrap, keepField, toolsField);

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
    "Standard redigeringsmodus",
    "Enkel viser Lys og farge, Filmlook og Utsnitt. Avansert viser også Detaljer, Lokale justeringer og Objektiv/RAW. Gjelder neste gang Rediger åpnes.",
    [{ value: "simple", label: "Enkel" }, { value: "advanced", label: "Avansert" }],
    () => editorMode,
    (v) => { editorMode = v; },
  );
  const bgSeg = makeSegmented(
    "Standard bakgrunn i Rediger",
    "Bakgrunnsfarge rundt fotografiet (proofing-flate). Gjelder neste gang Rediger åpnes.",
    [
      { value: "dark", label: "Mørk" },
      { value: "gray", label: "Grå" },
      { value: "light", label: "Lys" },
    ],
    () => proofingBg,
    (v) => { proofingBg = v; },
  );
  const exportDefField = document.createElement("div");
  exportDefField.className = "kr-settings-field";
  const exportDefLabel = document.createElement("label");
  exportDefLabel.htmlFor = "kr-settings-exp-format";
  exportDefLabel.textContent = "Standard eksportformat og kvalitet";
  const exportDefRow = document.createElement("div");
  exportDefRow.className = "kr-settings-inline";
  const expFormatSelect = document.createElement("select");
  expFormatSelect.id = "kr-settings-exp-format";
  expFormatSelect.className = "kr-settings-number";
  expFormatSelect.style.width = "120px";
  expFormatSelect.append(
    new Option("JPEG", "jpeg"),
    new Option("PNG", "png"),
    new Option("TIFF", "tiff"),
    new Option("WebP", "webp"),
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
  expQualInput.setAttribute("aria-label", "Standard eksportkvalitet");
  expQualInput.addEventListener("input", () => {
    const n = Math.round(Number(expQualInput.value));
    if (Number.isFinite(n)) defaultExportQuality = Math.min(100, Math.max(1, n));
  });
  const expQualNote = document.createElement("span");
  expQualNote.className = "kr-settings-hint";
  expQualNote.textContent = "kvalitet (1–100, gjelder når ingen eksportvalg er lagret ennå)";
  exportDefRow.append(expFormatSelect, expQualInput, expQualNote);
  exportDefField.append(exportDefLabel, exportDefRow);

  const negSeg = makeSegmented<DefaultNegativeMode>(
    "Standard negativtype i Negativlab",
    "Brukes for nye filer uten sidecar og uten arvet prosess fra filmrull (B&W / E-6 fra rull prioriteres alltid).",
    [
      { value: "color", label: "Farge" },
      { value: "bw", label: "S/H" },
      { value: "slide", label: "Dias" },
    ],
    () => defaultNegativeMode,
    (v) => { defaultNegativeMode = v; },
  );

  editorPane.append(modeSeg.field, bgSeg.field, exportDefField, negSeg.field);

  const tabs: Array<{ id: TabId; label: string; pane: HTMLElement; btnEl: HTMLButtonElement }> = [
    { id: "paths", label: "Mapper og import", pane: pathsPane, btnEl: document.createElement("button") },
    { id: "backup", label: "Sikkerhetskopi og data", pane: backupPane, btnEl: document.createElement("button") },
    { id: "editor", label: "Redigering", pane: editorPane, btnEl: document.createElement("button") },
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
  body.append(pathsPane, backupPane, editorPane);

  // --- Footer ---
  const foot = document.createElement("div");
  foot.className = "kr-settings-foot";
  const statusEl = document.createElement("span");
  statusEl.className = "kr-settings-status";
  statusEl.setAttribute("aria-live", "polite");
  const actions = document.createElement("div");
  actions.className = "kr-settings-actions";
  const cancelBtn = btn("Avbryt");
  const saveBtn = btn("Lagre", "primary");
  actions.append(cancelBtn, saveBtn);
  foot.append(statusEl, actions);

  const setStatus = (msg: string, isErr = false) => {
    statusEl.textContent = msg;
    statusEl.classList.toggle("is-err", isErr);
  };

  const syncUi = () => {
    importPicker.setValue(importDestDir);
    subfolderSelect.value = importSubfolderMode;
    exportPicker.setValue(exportDestDir);
    expFormatSelect.value = defaultExportFormat;
    expQualInput.value = String(defaultExportQuality);
    negSeg.sync();
    backupPicker.setValue(backupDir, loaded ? `Standard: ${loaded.defaultBackupDir}` : undefined);
    keepInput.value = String(autoBackupKeep);
    modeSeg.sync();
    bgSeg.sync();
  };

  const openModal = async () => {
    if (dialog.open) return;
    healthEl.hidden = true;
    setStatus("Laster innstillinger…");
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
      importDestDir = loaded.importDestDir;
      importSubfolderMode = loaded.importSubfolderMode;
      exportDestDir = loaded.exportDestDir;
      defaultExportFormat = loaded.defaultExportFormat;
      defaultExportQuality = loaded.defaultExportQuality;
      defaultNegativeMode = loaded.defaultNegativeMode;
      backupDir = loaded.backupDir;
      autoBackupKeep = loaded.autoBackupKeep;
      syncUi();
      setStatus("");
      saveBtn.disabled = false;
    } catch (err) {
      setStatus(`Kunne ikke lese innstillinger: ${String(err)}`, true);
    }
  };

  saveBtn.addEventListener("click", async () => {
    saveBtn.disabled = true;
    setStatus("Lagrer…");
    try {
      const next = await saveAppConfig({
        importDestDir,
        importSubfolderMode,
        exportDestDir,
        defaultExportFormat,
        defaultExportQuality: Math.min(100, Math.max(1, Math.round(Number(expQualInput.value) || 90))),
        defaultNegativeMode,
        backupDir,
        autoBackupKeep: Math.min(200, Math.max(1, Math.round(Number(keepInput.value) || 14))),
      });
      loaded = next;
      try {
        localStorage.setItem(EDITOR_MODE_KEY, editorMode);
        localStorage.setItem(PROOF_BG_KEY, proofingBg);
      } catch { /* optional */ }
      persistCatalogSetting("editor_mode", editorMode);
      persistCatalogSetting("proofing_bg", proofingBg);
      window.dispatchEvent(new CustomEvent<AppConfigView>("kornrom:app-config-changed", { detail: next }));
      setGlobalStatus("Innstillinger lagret.");
      dialog.close();
    } catch (err) {
      setStatus(`Lagring feilet: ${String(err)}`, true);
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

  return { open: () => void openModal() };
}
