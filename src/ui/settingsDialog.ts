// Sentral Innstillinger-dialog (Ctrl+,): mapper for import/eksport, sikkerhetskopi og redigeringsvalg.
import { open as openDirDialog } from "@tauri-apps/plugin-dialog";
import {
  applyRelocatedFiles,
  getAppConfig,
  importLightroomLrcat,
  importLightroomPresets,
  importLightroomXmp,
  openBackupFolder,
  openDataFolder,
  runCatalogQuickCheck,
  saveAppConfig,
  scanLightroomLrcat,
  scanLightroomXmp,
  scanRelocatedFiles,
  type AppConfigView,
  type DefaultExportFormat,
  type DefaultNegativeMode,
  type ImportSubfolderMode,
} from "../api";
import { persistCatalogSetting } from "../util/catalogSettings";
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
  let importSubfolderTemplate = "{YYYY}/{YY}{MM}{DD}";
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
  subfolderSelect.style.width = "260px";
  subfolderSelect.append(
    new Option("Ingen (behold kildestruktur)", "none"),
    new Option("ÅÅÅÅ / ÅÅMMDD (2026/261223)", "year_yymmdd"),
    new Option("ÅÅÅÅ / ÅÅÅÅ-MM-DD (2026/2026-12-23)", "year_date"),
    new Option("ÅÅÅÅ / ÅÅÅÅMMDD (2026/20261223)", "year_yyyymmdd"),
    new Option("ÅÅÅÅ / MM (2026/12)", "year_month"),
    new Option("ÅÅÅÅ / MM / DD (2026/12/23)", "year_month_day"),
    new Option("ÅÅÅÅ-MM-DD (2026-12-23)", "date_flat"),
    new Option("Egendefinert mal…", "custom"),
  );
  const templateInput = document.createElement("input");
  templateInput.type = "text";
  templateInput.maxLength = 80;
  templateInput.className = "kr-settings-number";
  templateInput.style.width = "260px";
  templateInput.placeholder = "{YYYY}/{YY}{MM}{DD}";
  templateInput.setAttribute("aria-label", "Egendefinert undermappemal");
  const subfolderPreview = document.createElement("p");
  subfolderPreview.className = "kr-settings-hint";
  const renderSubfolderPreview = () => {
    templateInput.hidden = importSubfolderMode !== "custom";
    const exampleMap: Record<ImportSubfolderMode, string> = {
      none: "DCIM/IMG_0001.RAF (uendret)",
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
    subfolderPreview.textContent = `Eksempel: ${exampleMap[importSubfolderMode]} · Bruker EXIF-opptaksdato (fallback til fildato).`;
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
  subfolderHint.textContent = "Plassholdere for egendefinert mal: {YYYY}, {YY}, {MM}, {DD}.";
  subfolderField.append(subfolderLabel, subfolderSelect, templateInput, subfolderPreview, subfolderHint);

  const relocField = document.createElement("div");
  relocField.className = "kr-settings-field";
  const relocLabel = document.createElement("div");
  relocLabel.className = "kr-settings-label";
  relocLabel.textContent = "Finn flyttede bilder (oppdater katalogen)";
  const relocHint = document.createElement("p");
  relocHint.className = "kr-settings-hint";
  relocHint.textContent = "Skanner en valgt mappe etter savnede bilder fra katalogen (matcher på filnavn + eksakt filstørrelse) og oppdaterer stiene uten å miste tagger, samlinger, filmruller eller redigeringer.";
  const relocRow = document.createElement("div");
  relocRow.className = "kr-settings-inline";
  const relocPickBtn = btn("Velg mappe å søke i…");
  const relocApplyBtn = btn("Oppdater katalog", "primary");
  relocApplyBtn.disabled = true;
  const relocReport = document.createElement("p");
  relocReport.className = "kr-settings-health";
  relocReport.hidden = true;
  let relocDir = "";

  relocPickBtn.addEventListener("click", async () => {
    try {
      const picked = await openDirDialog({ directory: true, multiple: false, title: "Velg mappe å søke etter flyttede bilder i" });
      if (typeof picked !== "string") return;
      relocDir = picked;
      relocPickBtn.disabled = true;
      relocApplyBtn.disabled = true;
      relocReport.hidden = false;
      relocReport.className = "kr-settings-health";
      relocReport.textContent = "Søker etter flyttede bilder…";
      const prev = await scanRelocatedFiles(relocDir);
      if (prev.missingCount === 0) {
        relocReport.className = "kr-settings-health is-ok";
        relocReport.textContent = "Ingen savnede bilder i katalogen — alle filer finnes på disk.";
        return;
      }
      if (prev.matchedCount === 0) {
        relocReport.textContent = `Fant ingen entydige treff for ${prev.missingCount} savnede bilder i valgt mappe.`;
        return;
      }
      const amb = prev.ambiguousCount > 0 ? ` (${prev.ambiguousCount} flertydige hoppes over)` : "";
      relocReport.className = "kr-settings-health is-ok";
      relocReport.textContent = `Fant ${prev.matchedCount} av ${prev.missingCount} savnede bilder${amb}. Klar til å oppdatere katalogen.`;
      relocApplyBtn.disabled = false;
    } catch (err) {
      relocReport.hidden = false;
      relocReport.className = "kr-settings-health is-err";
      relocReport.textContent = `Søk feilet: ${String(err)}`;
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
    relocReport.textContent = "Oppdaterer stier i katalogen…";
    try {
      const r = await applyRelocatedFiles(relocDir);
      const conf = r.skippedConflicts > 0 ? ` (${r.skippedConflicts} konflikter hoppet over)` : "";
      relocReport.className = "kr-settings-health is-ok";
      relocReport.textContent = `Oppdatert ${r.updatedFiles} bilder${conf}. Tagger, samlinger, filmruller og metadata er beholdt.`;
      window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
    } catch (err) {
      relocReport.className = "kr-settings-health is-err";
      relocReport.textContent = `Oppdatering feilet: ${String(err)}`;
    } finally {
      relocPickBtn.disabled = false;
    }
  });

  relocRow.append(relocPickBtn, relocApplyBtn);
  relocField.append(relocLabel, relocHint, relocRow, relocReport);

  pathsPane.append(importPicker.wrap, subfolderField, exportPicker.wrap, relocField);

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

  // --- Pane 4: Lightroom ---
  const lrPane = document.createElement("div");
  lrPane.className = "kr-settings-pane";
  lrPane.setAttribute("role", "tabpanel");

  const lrPresetField = document.createElement("div");
  lrPresetField.className = "kr-settings-field";
  const lrPresetLabel = document.createElement("div");
  lrPresetLabel.className = "kr-settings-label";
  lrPresetLabel.textContent = "Lightroom-presets (.xmp / .lrtemplate)";
  const lrPresetHint = document.createElement("p");
  lrPresetHint.className = "kr-settings-hint";
  lrPresetHint.textContent = "Importerer tone, kurve, 8-fargers HSL, splitt-toning, vignett, korn, skarphet og støyreduksjon som egne LUMORA-presets.";
  const lrPresetRow = document.createElement("div");
  lrPresetRow.className = "kr-settings-inline";
  const lrPresetBtn = btn("Importer LR-presets…");
  const lrPresetReport = document.createElement("p");
  lrPresetReport.className = "kr-settings-health";
  lrPresetReport.hidden = true;
  lrPresetBtn.addEventListener("click", async () => {
    try {
      const picked = await openDirDialog({
        multiple: true,
        directory: false,
        title: "Velg Lightroom-presets (.xmp / .lrtemplate)",
        filters: [{ name: "Lightroom-presets", extensions: ["xmp", "lrtemplate"] }],
      });
      const paths = Array.isArray(picked) ? picked : typeof picked === "string" ? [picked] : [];
      if (!paths.length) return;
      lrPresetBtn.disabled = true;
      lrPresetReport.hidden = false;
      lrPresetReport.className = "kr-settings-health";
      lrPresetReport.textContent = `Importerer ${paths.length} presetfil${paths.length === 1 ? "" : "er"}…`;
      const rep = await importLightroomPresets(paths);
      const parts = [`${rep.imported} importert`, `${rep.updated} oppdatert`];
      if (rep.skippedFiles.length) parts.push(`${rep.skippedFiles.length} hoppet over`);
      const note = rep.unsupportedNotes.length ? ` · Ikke overført 1:1: ${rep.unsupportedNotes.join(", ")}` : "";
      lrPresetReport.className = `kr-settings-health ${rep.imported + rep.updated > 0 ? "is-ok" : "is-err"}`;
      lrPresetReport.textContent = `${parts.join(" · ")}${note}`;
      if (rep.imported + rep.updated > 0) {
        window.dispatchEvent(new CustomEvent("kornrom:lightroom-presets-imported"));
      }
    } catch (err) {
      lrPresetReport.hidden = false;
      lrPresetReport.className = "kr-settings-health is-err";
      lrPresetReport.textContent = `Preset-import feilet: ${String(err)}`;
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
  lrXmpLabel.textContent = "Lightroom XMP-sidecars (.xmp ved siden av bildene)";
  const lrXmpHint = document.createElement("p");
  lrXmpHint.className = "kr-settings-hint";
  lrXmpHint.textContent = "I Lightroom: merk bildene og trykk Ctrl+S (Lagre metadata til fil). LUMORA leser .xmp skrivebeskyttet og rører aldri originalfilene.";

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
  const cbMeta = mkCheck("Tagger, stjerner, fargeetiketter, tittel, beskrivelse, fotograf og copyright", true);
  const cbEdits = mkCheck("Redigeringer (tone, kurve, HSL, splitt-toning, vignett, korn, beskjæring)", true);
  const cbSkipExisting = mkCheck("Ikke overskriv bilder som allerede har redigeringer i LUMORA", true);

  const lrXmpRow = document.createElement("div");
  lrXmpRow.className = "kr-settings-inline";
  const lrScanBtn = btn("Skann biblioteket for .xmp");
  const lrImportBtn = btn("Importer fra .xmp", "primary");
  lrImportBtn.disabled = true;
  const lrXmpReport = document.createElement("p");
  lrXmpReport.className = "kr-settings-health";
  lrXmpReport.hidden = true;

  lrScanBtn.addEventListener("click", async () => {
    lrScanBtn.disabled = true;
    lrImportBtn.disabled = true;
    lrXmpReport.hidden = false;
    lrXmpReport.className = "kr-settings-health";
    lrXmpReport.textContent = "Skanner biblioteket for .xmp-filer…";
    try {
      const s = await scanLightroomXmp();
      if (s.xmpFound === 0) {
        lrXmpReport.textContent = `Fant ingen .xmp-filer blant ${s.totalFiles} bilder i biblioteket.`;
        return;
      }
      const skipNote = s.existingLumoraEdits > 0 ? ` (${s.existingLumoraEdits} har allerede LUMORA-redigeringer)` : "";
      const unsup = s.unsupportedNotes.length ? ` · Hoppes over: ${s.unsupportedNotes.join(", ")}` : "";
      lrXmpReport.className = "kr-settings-health is-ok";
      lrXmpReport.textContent = `Fant ${s.xmpFound} .xmp-filer: ${s.withKeywords} med tagger · ${s.withMarks} med stjerner/etikett · ${s.withTextMeta} med tekst · ${s.withEdits} med redigeringer${skipNote}${unsup}`;
      lrImportBtn.disabled = false;
    } catch (err) {
      lrXmpReport.className = "kr-settings-health is-err";
      lrXmpReport.textContent = `Skanning feilet: ${String(err)}`;
    } finally {
      lrScanBtn.disabled = false;
    }
  });

  lrImportBtn.addEventListener("click", async () => {
    if (!cbMeta.cb.checked && !cbEdits.cb.checked) {
      lrXmpReport.hidden = false;
      lrXmpReport.className = "kr-settings-health is-err";
      lrXmpReport.textContent = "Velg minst metadata eller redigeringer.";
      return;
    }
    lrScanBtn.disabled = true;
    lrImportBtn.disabled = true;
    lrXmpReport.hidden = false;
    lrXmpReport.className = "kr-settings-health";
    lrXmpReport.textContent = "Importerer fra .xmp-filer…";
    try {
      const r = await importLightroomXmp({
        importMetadata: cbMeta.cb.checked,
        importEdits: cbEdits.cb.checked,
        skipExistingEdits: cbSkipExisting.cb.checked,
      });
      const errNote = r.errors.length ? ` · ${r.errors.length} feil` : "";
      lrXmpReport.className = `kr-settings-health ${r.errors.length === 0 ? "is-ok" : "is-err"}`;
      lrXmpReport.textContent = `Ferdig (${r.processed} .xmp): ${r.metadataUpdated} bilder oppdatert (${r.keywordsAdded} nye tagger) · ${r.editsWritten} redigeringer lagret · ${r.editsSkippedExisting} eksisterende beholdt${errNote}`;
      window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
    } catch (err) {
      lrXmpReport.className = "kr-settings-health is-err";
      lrXmpReport.textContent = `Import feilet: ${String(err)}`;
    } finally {
      lrScanBtn.disabled = false;
      lrImportBtn.disabled = false;
    }
  });

  lrXmpRow.append(lrScanBtn, lrImportBtn);
  lrXmpField.append(lrXmpLabel, lrXmpHint, cbMeta.lbl, cbEdits.lbl, cbSkipExisting.lbl, lrXmpRow, lrXmpReport);

  const lrcatField = document.createElement("div");
  lrcatField.className = "kr-settings-field";
  const lrcatLabel = document.createElement("div");
  lrcatLabel.className = "kr-settings-label";
  lrcatLabel.textContent = "Lightroom-katalog (.lrcat) — flagg og samlinger";
  const lrcatHint = document.createElement("p");
  lrcatHint.className = "kr-settings-hint";
  lrcatHint.textContent = "Lager alltid en midlertidig kopi og åpner den skrivebeskyttet — originalkatalogen din låses eller endres aldri.";
  const cbCatFlags = mkCheck("Flagg (Valgt/Forkastet), stjerner og fargeetiketter (beholder eksisterende merker)", true);
  const cbCatCols = mkCheck("Samlinger (Collections)", true);
  const cbCatKw = mkCheck("Nøkkelord/tagger fra katalogen", true);
  const lrcatRow = document.createElement("div");
  lrcatRow.className = "kr-settings-inline";
  const lrcatPickBtn = btn("Velg .lrcat…");
  const lrcatImportBtn = btn("Importer fra .lrcat", "primary");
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
        title: "Velg Lightroom Classic-katalog (.lrcat)",
        filters: [{ name: "Lightroom-katalog", extensions: ["lrcat"] }],
      });
      if (typeof picked !== "string") return;
      lrcatPath = picked;
      lrcatPickBtn.disabled = true;
      lrcatImportBtn.disabled = true;
      lrcatReport.hidden = false;
      lrcatReport.className = "kr-settings-health";
      lrcatReport.textContent = "Leser kopi av Lightroom-katalogen…";
      const s = await scanLightroomLrcat(lrcatPath);
      if (s.matchedImages === 0) {
        lrcatReport.textContent = `Ingen treff blant ${s.catalogImages} bilder i .lrcat (legg til bildemappene i LUMORA først).`;
        return;
      }
      lrcatReport.className = "kr-settings-health is-ok";
      lrcatReport.textContent = `Fant ${s.matchedImages} av ${s.catalogImages} bilder: ${s.withFlags} med flagg · ${s.withRatings} med stjerner · ${s.withLabels} med etikett · ${s.withKeywords} med tagger · ${s.collectionsCount} samlinger`;
      lrcatImportBtn.disabled = false;
    } catch (err) {
      lrcatReport.hidden = false;
      lrcatReport.className = "kr-settings-health is-err";
      lrcatReport.textContent = `Kunne ikke lese .lrcat: ${String(err)}`;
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
    lrcatReport.textContent = "Importerer fra .lrcat…";
    try {
      const r = await importLightroomLrcat({
        path: lrcatPath,
        importFlags: cbCatFlags.cb.checked,
        importCollections: cbCatCols.cb.checked,
        importKeywords: cbCatKw.cb.checked,
      });
      lrcatReport.className = "kr-settings-health is-ok";
      lrcatReport.textContent = `Ferdig (${r.matchedImages} bilder): ${r.flagsUpdated} flagg · ${r.marksUpdated} merker oppdatert · ${r.keywordsAdded} nye tagger · ${r.collectionsCreated} samlinger opprettet (${r.collectionLinksAdded} koblinger)`;
      window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
    } catch (err) {
      lrcatReport.className = "kr-settings-health is-err";
      lrcatReport.textContent = `Import feilet: ${String(err)}`;
    } finally {
      lrcatPickBtn.disabled = false;
      lrcatImportBtn.disabled = false;
    }
  });

  lrcatRow.append(lrcatPickBtn, lrcatImportBtn);
  lrcatField.append(lrcatLabel, lrcatHint, cbCatFlags.lbl, cbCatCols.lbl, cbCatKw.lbl, lrcatRow, lrcatReport);
  lrPane.append(lrPresetField, lrXmpField, lrcatField);

  const tabs: Array<{ id: TabId; label: string; pane: HTMLElement; btnEl: HTMLButtonElement }> = [
    { id: "paths", label: "Mapper og import", pane: pathsPane, btnEl: document.createElement("button") },
    { id: "backup", label: "Sikkerhetskopi og data", pane: backupPane, btnEl: document.createElement("button") },
    { id: "editor", label: "Redigering", pane: editorPane, btnEl: document.createElement("button") },
    { id: "lightroom", label: "Lightroom", pane: lrPane, btnEl: document.createElement("button") },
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
    templateInput.value = importSubfolderTemplate;
    renderSubfolderPreview();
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
      importSubfolderTemplate = loaded.importSubfolderTemplate;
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
        importSubfolderTemplate,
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
