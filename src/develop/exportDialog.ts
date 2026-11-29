// Eksportdialog: format, kvalitet, størrelse og mappe. Valgene huskes til neste gang.
import "./exportDialog.css";

import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { api } from "../api";
import type { Editor } from "./editor";
import { ExportCancelled, type ExportFormat, type ExportOptions } from "./exporter";

const DEFAULTS: ExportOptions = { dir: "", format: "jpeg", quality: 92, maxSize: 0 };

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Mangler element #${id}`);
  return node as T;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function sanitize(raw: unknown): ExportOptions {
  const o = { ...DEFAULTS };
  if (typeof raw !== "object" || raw === null) return o;
  const r = raw as Record<string, unknown>;
  if (typeof r.dir === "string") o.dir = r.dir;
  if (r.format === "jpeg" || r.format === "tiff") o.format = r.format;
  if (typeof r.quality === "number" && Number.isFinite(r.quality)) o.quality = Math.round(Math.min(100, Math.max(50, r.quality)));
  if (typeof r.maxSize === "number" && Number.isFinite(r.maxSize)) o.maxSize = Math.max(0, Math.round(r.maxSize));
  return o;
}

export class ExportDialog {
  private readonly dialog = el<HTMLDialogElement>("export-dialog");
  private readonly form = el<HTMLFormElement>("export-form");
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
  private readonly error = el("export-error");
  private readonly cancel = el<HTMLButtonElement>("export-cancel");
  private readonly go = el<HTMLButtonElement>("export-go");
  private readonly fieldset = el<HTMLFieldSetElement>("export-fields");

  private options: ExportOptions = { ...DEFAULTS };
  private loaded = false;
  private busy = false;
  private cancelled = false;

  constructor(
    private readonly editor: Editor,
    private readonly setStatus: (text: string, isError?: boolean) => void,
  ) {
    this.quality.addEventListener("input", () => this.syncQuality());
    this.format.addEventListener("change", () => this.syncFormat());
    this.pick.addEventListener("click", () => void this.pickFolder());
    this.cancel.addEventListener("click", () => {
      if (this.busy) {
        this.cancelled = true;
        this.progressText.textContent = "Avbryter …";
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

  async open(): Promise<void> {
    if (this.dialog.open) return;
    if (!this.editor.canExport) {
      this.setStatus("Åpne et bilde (og vent til det er lastet) for å eksportere. Korntesten kan ikke eksporteres.", true);
      return;
    }
    if (!this.loaded) {
      try {
        const json = await api.getExportOptions();
        if (json) this.options = sanitize(JSON.parse(json));
      } catch (err) {
        console.warn("Kunne ikke lese eksportvalg", err);
      }
      this.loaded = true;
    }
    const file = this.editor.currentFile;
    this.fileLabel.textContent = file ? (file.folder ? `${file.folder}/${file.fileName}` : file.fileName) : "";
    this.format.value = this.options.format;
    this.quality.value = String(this.options.quality);
    this.size.value = String(this.options.maxSize);
    if (this.size.value === "") this.size.value = "0";
    this.showDir();
    this.syncQuality();
    this.syncFormat();
    this.setBusy(false);
    this.progress.hidden = true;
    this.showError(null);
    this.dialog.showModal();
    this.go.focus();
  }

  private syncQuality(): void {
    this.qualityOut.textContent = this.quality.value;
  }

  private syncFormat(): void {
    this.qualityRow.hidden = this.format.value !== "jpeg";
  }

  private showDir(): void {
    const empty = this.options.dir === "";
    this.dirLabel.textContent = empty ? "Ingen mappe valgt" : this.options.dir;
    this.dirLabel.title = this.options.dir;
    this.dirLabel.classList.toggle("empty", empty);
    this.go.disabled = empty || this.busy;
  }

  private async pickFolder(): Promise<void> {
    try {
      const picked = await openDialog({ directory: true, multiple: false, title: "Velg eksportmappe" });
      if (typeof picked === "string") {
        this.options.dir = picked;
        this.showDir();
        this.showError(null);
      }
    } catch (err) {
      this.showError(`Mappevelgeren feilet: ${errorText(err)}`);
    }
  }

  private setBusy(busy: boolean): void {
    this.busy = busy;
    this.fieldset.disabled = busy;
    this.cancel.textContent = busy ? "Avbryt eksport" : "Lukk";
    this.go.disabled = busy || this.options.dir === "";
  }

  private showError(message: string | null): void {
    this.error.hidden = message === null;
    this.error.textContent = message ?? "";
  }

  private showProgress(text: string, fraction: number): void {
    this.progress.hidden = false;
    this.progressText.textContent = text;
    this.bar.style.width = `${Math.round(Math.min(1, Math.max(0, fraction)) * 100)}%`;
  }

  private async run(): Promise<void> {
    if (this.busy || !this.options.dir) return;
    const format: ExportFormat = this.format.value === "tiff" ? "tiff" : "jpeg";
    this.options = {
      dir: this.options.dir,
      format,
      quality: Math.round(Number(this.quality.value) || DEFAULTS.quality),
      maxSize: Math.max(0, Number(this.size.value) || 0),
    };
    api.setExportOptions(JSON.stringify(this.options)).catch((err) => console.warn("Kunne ikke lagre eksportvalg", err));

    this.cancelled = false;
    this.setBusy(true);
    this.showError(null);
    this.showProgress("Starter …", 0);
    const t0 = performance.now();
    try {
      const r = await this.editor.exportCurrent(
        this.options,
        (text, fraction) => this.showProgress(text, fraction),
        () => this.cancelled,
      );
      const seconds = ((performance.now() - t0) / 1000).toFixed(1).replace(".", ",");
      const mb = (r.bytes / 1_048_576).toFixed(1).replace(".", ",");
      const notes = [
        `${r.width}×${r.height}`,
        r.bits === 16 ? "16 bit" : "8 bit",
        `${mb} MB`,
        `${seconds} s`,
        ...(r.exif ? [] : ["uten EXIF"]),
        ...(format === "tiff" && r.bits === 8 ? ["GPU-en støtter ikke 16 bit – lagret som 8 bit"] : []),
      ];
      this.setStatus(`Eksportert: ${r.path} (${notes.join(" · ")})`);
      this.setBusy(false);
      this.dialog.close();
    } catch (err) {
      this.setBusy(false);
      if (err instanceof ExportCancelled) {
        this.progress.hidden = true;
        this.setStatus("Eksporten ble avbrutt");
        return;
      }
      this.progress.hidden = true;
      this.showError(`Eksporten feilet:\n${errorText(err)}`);
    }
  }
}
