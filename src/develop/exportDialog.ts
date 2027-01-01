// Eksportdialog: format, kvalitet, størrelse og mappe. Valgene huskes til neste gang.
// Trinn 12: også eksport av mange bilder (valgte i biblioteket), med «hopp over forkastede».
import "./exportDialog.css";

import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { darkPrompt } from "../ui/darkDialogs";
import { persistCatalogSetting } from "../util/catalogSettings";

import { api, getAppConfig, type FileEntry } from "../api";
import { getLocale, intlLocale, t } from "../i18n";
import { exportFiles } from "./batchExport";
import type { Editor } from "./editor";
import { ExportCancelled, type ExportFormat, type ExportOptions } from "./exporter";

const DEFAULTS: ExportOptions = { dir: "", format: "jpeg", quality: 92, maxSize: 0 };
const MAX_ERROR_LINES = 8;

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Mangler element #${id}`);
  return node as T;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const fmt = (n: number): string => n.toLocaleString(intlLocale());
const fmtDec = (s: string): string => (getLocale() === "en" ? s : s.replace(".", ","));
const mb = (bytes: number): string => fmtDec((bytes / 1_048_576).toFixed(1));

function sanitize(raw: unknown): ExportOptions {
  const o = { ...DEFAULTS };
  if (typeof raw !== "object" || raw === null) return o;
  const r = raw as Record<string, unknown>;
  if (typeof r.dir === "string") o.dir = r.dir;
  if (r.format === "jpeg" || r.format === "tiff" || r.format === "png" || r.format === "webp" || r.format === "avif") o.format = r.format;
  if (typeof r.quality === "number" && Number.isFinite(r.quality)) o.quality = Math.round(Math.min(100, Math.max(50, r.quality)));
  if (typeof r.maxSize === "number" && Number.isFinite(r.maxSize)) o.maxSize = Math.max(0, Math.round(r.maxSize));
  if (typeof r.stripMetadata === "boolean") o.stripMetadata = r.stripMetadata;
  return o;
}

export class ExportDialog {
  private readonly dialog = el<HTMLDialogElement>("export-dialog");
  private readonly form = el<HTMLFormElement>("export-form");
  private readonly title = el("export-title");
  private readonly fileLabel = el("export-file");
  private readonly format = el<HTMLSelectElement>("export-format");
  private readonly qualityRow = el("export-quality-row");
  private readonly quality = el<HTMLInputElement>("export-quality");
  private readonly qualityOut = el<HTMLOutputElement>("export-quality-out");
  private readonly size = el<HTMLSelectElement>("export-size");
  private readonly dirLabel = el("export-dir");
  private readonly pick = el<HTMLButtonElement>("export-pick");
  private readonly progress = el("export-progress");
  private readonly bar = el("export-bar");
  private readonly progressText = el("export-progress-text");
  // UI7B-EXPORT-REPORT: summary is kept in the dialog until the next export.
  private readonly resultReport = document.createElement("div");
  private readonly error = el("export-error");
  private readonly cancel = el<HTMLButtonElement>("export-cancel");
  private readonly go = el<HTMLButtonElement>("export-go");
  private readonly fieldset = el<HTMLFieldSetElement>("export-fields");
  private readonly skipRow: HTMLDivElement;
  private readonly skipRejected: HTMLInputElement;
  private readonly stripMetaCheck = document.createElement("input");

  private options: ExportOptions = { ...DEFAULTS };
  private readonly profileSelect = document.createElement("select");
  private readonly profileSave = document.createElement("button");
  private readonly profileDelete = document.createElement("button");
  private readonly profileKey = "kornrom.exportProfiles.v1";
  private loaded = false;
  private busy = false;
  private cancelled = false;
  /** `null` = ett bilde fra redigeringsvisningen, ellers bildene som skal eksporteres. */
  private batch: FileEntry[] | null = null;

  constructor(
    private readonly editor: Editor,
    private readonly setStatus: (text: string, isError?: boolean) => void,
  ) {
    // «Hopp over forkastede» – bare ved eksport av flere bilder.
    this.resultReport.className = "kr-export-result";
    this.resultReport.setAttribute("role", "status");
    this.resultReport.setAttribute("aria-live", "polite");
    this.resultReport.hidden = true;
    this.progress.insertAdjacentElement("afterend", this.resultReport);
    this.skipRow = document.createElement("div");
    this.skipRow.className = "export-field";
    const skipLabel = document.createElement("label");
    skipLabel.className = "export-check";
    this.skipRejected = document.createElement("input");
    this.skipRejected.type = "checkbox";
    this.skipRejected.checked = true;
    skipLabel.append(this.skipRejected, document.createTextNode(t("export.skipRejected")));
    this.skipRow.append(skipLabel);
      this.fieldset.append(this.skipRow);
    const stripRow = document.createElement("div");
    stripRow.className = "export-field";
    const stripLbl = document.createElement("label");
    stripLbl.className = "export-check";
    this.stripMetaCheck.type = "checkbox";
    stripLbl.append(
      this.stripMetaCheck,
      document.createTextNode(getLocale() === "en" ? "Strip EXIF/GPS metadata (privacy)" : "Fjern EXIF/GPS-metadata (personvern)"),
    );
    stripRow.append(stripLbl);
    this.fieldset.append(stripRow);
      const profileRow = document.createElement("div");
      profileRow.className = "export-field kr-export-profile";
      const label = document.createElement("label"); label.textContent = t("export.profile");
      this.profileSelect.setAttribute("aria-label", t("export.profile"));
      this.profileSave.type = this.profileDelete.type = "button";
      this.profileSave.textContent = t("export.saveProfile");
      this.profileDelete.textContent = t("export.deleteProfile");
      const actions = document.createElement("div");
      actions.className = "kr-export-profile-actions";
      actions.append(this.profileSave, this.profileDelete);
      profileRow.append(label, this.profileSelect, actions);
      this.fieldset.prepend(profileRow);
      this.profileSelect.addEventListener("change", () => this.applyProfile());
      this.profileSave.addEventListener("click", () => { void this.saveProfile(); });
      this.profileDelete.addEventListener("click", () => this.deleteProfile());
      this.refreshProfiles();
    this.skipRejected.addEventListener("change", () => this.describe());

    this.quality.addEventListener("input", () => this.syncQuality());
    this.format.addEventListener("change", () => this.syncFormat());
    this.pick.addEventListener("click", () => void this.pickFolder());
    this.cancel.addEventListener("click", () => {
      if (this.busy) {
        this.cancelled = true;
          this.progressText.textContent = t("export.cancelling");
      } else {
        this.dialog.close();
      }
    });
    // Esc: lukk, men ikke midt i en eksport.
    this.dialog.addEventListener("cancel", (ev) => {
      if (this.busy) ev.preventDefault();
    });
    this.form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      void this.run();
    });
  }

  get isOpen(): boolean {
    return this.dialog.open;
  }

  /** Eksporter bildet som er åpent i redigeringsvisningen. */
  async open(): Promise<void> {
    if (this.dialog.open) return;
    if (!this.editor.canExport) {
      this.setStatus(t("export.openFirst"), true);
      return;
    }
    this.batch = null;
    await this.show();
  }

  /** Eksporter flere bilder fra biblioteket. */
  async openBatch(files: FileEntry[]): Promise<void> {
    if (this.dialog.open) return;
    if (files.length === 0) {
      this.setStatus(t("export.selectFirst"), true);
      return;
    }
    this.batch = [...files];
    await this.show();
  }

  private async show(): Promise<void> {
    if (!this.loaded) {
      let hasSaved = false;
      try {
        const json = await api.getExportOptions();
        if (json) {
          this.options = sanitize(JSON.parse(json));
          this.stripMetaCheck.checked = Boolean(this.options.stripMetadata);
          hasSaved = true;
        }
      } catch (err) {
        console.warn("Kunne ikke lese eksportvalg", err);
      }
      if (!hasSaved) {
        try {
          const cfg = await getAppConfig();
          this.options.format = cfg.defaultExportFormat;
          this.options.quality = cfg.defaultExportQuality;
          if (cfg.exportDestDir) this.options.dir = cfg.exportDestDir;
        } catch { /* optional default */ }
      }
      this.loaded = true;
    }
    if (!this.options.dir) {
      try {
        const cfg = await getAppConfig();
        if (cfg.exportDestDir) this.options.dir = cfg.exportDestDir;
      } catch { /* optional default */ }
    }
    this.describe();
    this.resultReport.hidden = true;
    this.format.value = this.options.format;
    this.quality.value = String(this.options.quality);
    this.size.value = String(this.options.maxSize);
    if (this.size.value === "") this.size.value = "0";
    this.showDir();
    this.syncQuality();
      this.syncFormat();
      this.refreshProfiles();
      this.setBusy(false);
    this.progress.hidden = true;
    this.showError(null);
    this.dialog.showModal();
    this.go.focus();
  }

  /** Overskrift, filtekst og «hopp over»-valget for gjeldende modus. */
  private describe(): void {
    const batch = this.batch;
    if (!batch) {
      this.title.textContent = t("export.titleSingle");
      const file = this.editor.currentFile;
      this.fileLabel.textContent = file ? (file.folder ? `${file.folder}/${file.fileName}` : file.fileName) : "";
      this.skipRow.hidden = true;
      this.go.textContent = t("export.go");
      return;
    }
    const rejected = batch.filter((f) => f.flag < 0).length;
    const count = this.toExport().length;
    this.title.textContent = count === 1 ? t("export.titleOne") : t("export.titleMany", { n: fmt(count) });
    this.skipRow.hidden = rejected === 0;
    const parts = [t("export.selectedCount", { n: fmt(batch.length) })];
    if (rejected > 0) parts.push(t("export.rejectedCount", { n: fmt(rejected), skip: this.skipRejected.checked ? t("export.skippedSuffix") : "" }));
    parts.push(t("export.eachOwnEdits"));
    this.fileLabel.textContent = parts.join(" · ");
    this.go.textContent = count === 1 ? t("export.go") : t("export.goMany", { n: fmt(count) });
    if (!this.busy) this.go.disabled = count === 0 || this.options.dir === "";
  }

  private toExport(): FileEntry[] {
    const batch = this.batch ?? [];
    return this.skipRejected.checked ? batch.filter((f) => f.flag >= 0) : batch;
  }

  private syncQuality(): void {
    this.qualityOut.textContent = this.quality.value;
  }

  private syncFormat(): void {
    const val = this.format.value;
    // WebP uses lossless 8-bit encoding in the backend, so JPEG/AVIF quality slider does not apply.
    this.qualityRow.hidden = val !== "jpeg" && val !== "avif";
    const webpOpt = this.format.querySelector<HTMLOptionElement>('option[value="webp"]');
    if (webpOpt) {
      webpOpt.textContent = getLocale() === "en" ? "WebP (Lossless 8-bit)" : t("export.fmtWebp");
    }
  }

  private showDir(): void {
    const empty = this.options.dir === "";
    this.dirLabel.textContent = empty ? t("export.noDir") : this.options.dir;
    this.dirLabel.title = this.options.dir;
    this.dirLabel.classList.toggle("empty", empty);
    this.go.disabled = empty || this.busy || (this.batch !== null && this.toExport().length === 0);
  }

  private async pickFolder(): Promise<void> {
    try {
      const picked = await openDialog({ directory: true, multiple: false, title: t("export.pickDirTitle") });
      if (typeof picked === "string") {
        this.options.dir = picked;
        this.showDir();
        this.showError(null);
      }
    } catch (err) {
      this.showError(t("export.pickDirErr", { err: errorText(err) }));
    }
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
      this.fieldset.disabled = busy;
      this.profileSave.disabled = busy; this.profileDelete.disabled = busy || !this.profileSelect.value.startsWith("user:");
    this.cancel.textContent = busy ? t("export.cancelBtn") : t("export.closeBtn");
    this.showDir();
  }

  private showError(message: string | null): void {
    this.error.hidden = message === null;
    this.error.textContent = message ?? "";
  }

  private showProgress(text: string, fraction: number): void {
    this.progress.hidden = false;
    // UI7A-EXPORT-STATUS: percentage is visible even without interpreting bar length.
    const pct = Math.round(Math.min(1, Math.max(0, fraction)) * 100);
    this.progressText.textContent = `${text} (${pct} %)`;
    this.bar.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  }

    private profiles(): Record<string, ExportOptions> {
      try {
        const raw: unknown = JSON.parse(localStorage.getItem(this.profileKey) ?? "{}");
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
        const result: Record<string, ExportOptions> = {};
        for (const [name, value] of Object.entries(raw)) {
          if (name.length <= 60 && name.length > 0) result[name] = sanitize(value);
        }
        return result;
      } catch { return {}; }
    }
    private refreshProfiles(): void {
      const old = this.profileSelect.value;
      const choices: [string, string][] = [["", t("export.profileCustom")], ["web", t("export.profileWeb")], ["archive", t("export.profileArchive")]];
      for (const name of Object.keys(this.profiles()).sort((a,b) => a.localeCompare(b, getLocale()))) choices.push([`user:${name}`, name]);
      this.profileSelect.replaceChildren(...choices.map(([value, label]) => {
        const opt = document.createElement("option"); opt.value = value; opt.textContent = label; return opt;
      }));
      this.profileSelect.value = choices.some(([v]) => v === old) ? old : "";
      this.profileDelete.disabled = !this.profileSelect.value.startsWith("user:");
    }
    private applyProfile(): void {
      const id = this.profileSelect.value;
      const profile = id === "web" ? {format: "jpeg" as const, quality: 90, maxSize: 2048}
        : id === "archive" ? {format: "tiff" as const, quality: 92, maxSize: 0}
        : id.startsWith("user:") ? this.profiles()[id.slice(5)] : null;
      if (profile) {
        this.format.value = profile.format;
        this.quality.value = String(profile.quality);
        this.size.value = String(profile.maxSize);
        this.syncQuality(); this.syncFormat();
      }
      this.profileDelete.disabled = !id.startsWith("user:");
    }
    private async saveProfile(): Promise<void> {
      const raw = await darkPrompt(t("export.profileSaveTitle"), t("export.profileSavePrompt"), "", { maxLength: 60 });
      const name = raw?.trim();
      if (!name || name.length > 60) return;
      const all = this.profiles();
      all[name] = sanitize({dir: "", format: this.format.value, quality: Number(this.quality.value), maxSize: Number(this.size.value)});
      const json = JSON.stringify(all);
      try { localStorage.setItem(this.profileKey, json); }
      catch { this.showError(t("export.profileSaveErr")); return; }
      persistCatalogSetting("export_profiles", json);
      this.refreshProfiles(); this.profileSelect.value = `user:${name}`;
      this.profileDelete.disabled = false;
    }
    private deleteProfile(): void {
      const id = this.profileSelect.value;
      if (!id.startsWith("user:")) return;
      const all = this.profiles(); delete all[id.slice(5)];
      const json = JSON.stringify(all);
      try { localStorage.setItem(this.profileKey, json); }
      catch { this.showError(t("export.profileDeleteErr")); return; }
      persistCatalogSetting("export_profiles", json);
      this.refreshProfiles(); this.profileSelect.value = "";
    }
      private readOptions(): ExportFormat {
    const format: ExportFormat = this.format.value === "tiff" ? "tiff" : this.format.value === "png" ? "png" : this.format.value === "webp" ? "webp" : this.format.value === "avif" ? "avif" : "jpeg";
    this.options = {
      dir: this.options.dir,
      format,
      quality: Math.round(Number(this.quality.value) || DEFAULTS.quality),
      maxSize: Math.max(0, Number(this.size.value) || 0),
      stripMetadata: this.stripMetaCheck.checked,
    };
    api.setExportOptions(JSON.stringify(this.options)).catch((err) => console.warn("Kunne ikke lagre eksportvalg", err));
    return format;
  }

  private async run(): Promise<void> {
    if (this.busy || !this.options.dir) return;
    if (this.batch) {
      await this.runBatch();
      return;
    }
    const format = this.readOptions();
    this.cancelled = false;
    this.setBusy(true);
    this.showError(null);
    this.showProgress(t("export.starting"), 0);
    const t0 = performance.now();
    try {
      const r = await this.editor.exportCurrent(
        this.options,
        (text, fraction) => this.showProgress(text, fraction),
        () => this.cancelled,
      );
      const seconds = fmtDec(((performance.now() - t0) / 1000).toFixed(1));
      const notes = [
        `${r.width}×${r.height}`,
        r.bits === 16 ? "16 bit" : "8 bit",
        `${mb(r.bytes)} MB`,
        `${seconds} s`,
        ...(r.exif ? [] : [t("export.noExif")]),
        ...((format === "tiff" || format === "png") && r.bits === 8 ? [t("export.downgraded8")] : []),
      ];
      this.setStatus(t("export.doneSingle", { path: r.path, notes: notes.join(" · ") }));
      this.setBusy(false);
      this.dialog.close();
    } catch (err) {
      this.setBusy(false);
      this.progress.hidden = true;
      if (err instanceof ExportCancelled) {
        this.setStatus(t("export.cancelled"));
        return;
      }
      this.showError(t("export.failed", { err: errorText(err) }));
    }
  }

  private async runBatch(): Promise<void> {
    const files = this.toExport();
    if (files.length === 0) return;
    this.readOptions();
    this.cancelled = false;
    this.setBusy(true);
    this.showError(null);
    this.showProgress(t("export.starting"), 0);
    const t0 = performance.now();
    const n = files.length;

    // UI7A-EXPORT-STATUS: catch unexpected failures so controls never remain locked.
    let r: Awaited<ReturnType<typeof exportFiles>>;
    try {
      r = await exportFiles(
      files,
      this.options,
      (i, text, fraction) => {
        const name = files[i]?.fileName ?? "";
        this.showProgress(t("export.progressItem", { i: fmt(i + 1), n: fmt(n), name, text }), (i + fraction) / n);
      },
      () => this.cancelled,
    );
    } catch (err) {
      this.setBusy(false);
      this.progress.hidden = true;
      this.showError(t("export.unexpectedErr", { err: errorText(err) }));
      this.setStatus(t("export.unexpectedStatus", { err: errorText(err) }), true);
      return;
    }

    this.setBusy(false);
    const seconds = Math.round((performance.now() - t0) / 1000);
    const summary = [t("export.batchSummary", { ok: fmt(r.exported), n: fmt(n), dir: this.options.dir }), `${mb(r.bytes)} MB`, `${seconds} s`];
    const remaining = Math.max(0, n - r.exported - r.failed.length);
    this.resultReport.hidden = false;
    this.resultReport.textContent = t("export.batchReport", { ok: fmt(r.exported), fail: fmt(r.failed.length), rem: fmt(remaining), sec: seconds, mb: mb(r.bytes), dir: this.options.dir });
    if (r.downgraded > 0) summary.push(t("export.batchDowngraded", { n: fmt(r.downgraded) }));
    if (r.cancelled) summary.push(t("export.batchCancelledWord"));

    if (r.failed.length === 0) {
      this.setStatus(summary.join(" · "), r.cancelled);
      // UI7B-EXPORT-REPORT: keep successful result visible until user closes dialog.
      if (!r.cancelled) this.progress.hidden = true;
      else this.progress.hidden = true;
      return;
    }
    // Noen feilet: la dialogen stå åpen med listen.
    this.progress.hidden = true;
    const lines = r.failed.slice(0, MAX_ERROR_LINES).map((f) => `• ${f.file.fileName}: ${f.error}`);
    if (r.failed.length > MAX_ERROR_LINES) lines.push(t("export.andMore", { n: fmt(r.failed.length - MAX_ERROR_LINES) }));
    this.showError(t("export.batchFailedTitle", { n: fmt(r.failed.length), lines: lines.join("\n") }));
    this.setStatus(t("export.batchFailedStatus", { summary: summary.join(" · "), n: fmt(r.failed.length) }), true);
    // Neste forsøk eksporterer bare de som feilet.
    this.batch = r.failed.map((f) => f.file);
    this.describe();
  }
}
