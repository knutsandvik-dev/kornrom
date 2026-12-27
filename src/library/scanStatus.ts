// Fremdriftsvisning nederst i bibliotekspanelet.
import type { ScanProgress } from "../api";
import { intlLocale } from "../i18n";

const fmt = (n: number): string => n.toLocaleString(intlLocale());

export class ScanStatus {
  private hideTimer = 0;

  constructor(
    private readonly box: HTMLElement,
    private readonly text: HTMLElement,
    private readonly bar: HTMLElement,
    private readonly cancelButton: HTMLButtonElement,
  ) {}

  update(p: ScanProgress): void {
    window.clearTimeout(this.hideTimer);
    this.box.hidden = false;

    let message = "";
    let fraction: number | null = null;
    let busy = true;
    switch (p.phase) {
      case "queued":
        message = `Venter: ${p.rootName}`;
        break;
      case "scanning":
        message = `Skanner ${p.rootName} – ${fmt(p.found)} bilder${p.currentFolder ? ` · ${p.currentFolder}` : ""}`;
        break;
      case "thumbnails":
        message = `Miniatyrer ${fmt(p.thumbsDone)} av ${fmt(p.thumbsTotal)}`;
        fraction = p.thumbsTotal > 0 ? p.thumbsDone / p.thumbsTotal : 1;
        break;
      case "done":
        message = `Ferdig: ${p.rootName} – ${fmt(p.found)} bilder`;
        if (p.removed > 0) message += `, ${fmt(p.removed)} fjernet`;
        fraction = 1;
        busy = false;
        break;
      case "synced":
        message = `Oppdatert: ${p.rootName}`;
        fraction = 1;
        busy = false;
        break;
      case "cancelled":
        message = "Skanning avbrutt";
        busy = false;
        break;
      case "error":
        message = `Feil: ${p.message ?? "ukjent feil"}`;
        busy = false;
        break;
    }

    this.text.textContent = message;
    this.text.title = message;
    this.box.classList.toggle("error", p.phase === "error");
    this.bar.classList.toggle("indeterminate", busy && fraction === null);
    this.bar.style.width = fraction === null ? "" : `${Math.round(fraction * 100)}%`;
    this.cancelButton.hidden = !busy;

    if (!busy && p.phase !== "error") {
      this.hideTimer = window.setTimeout(() => {
        this.box.hidden = true;
      }, 4000);
    }
  }
}
