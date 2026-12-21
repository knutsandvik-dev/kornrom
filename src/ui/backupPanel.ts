import { ask } from "@tauri-apps/plugin-dialog";
import { listCatalogBackups, getRestoreStatus, previewCatalogRestore, getRestoreWorkflow, getRestoreAudit, cancelPendingCatalogRestore } from "../api";

// UI1-POLISH: rolig oppsummering øverst, lesbare datoer, tekniske detaljer skjult.
// Backend-tekster endres ikke; de oversettes kun ved visning.
const TEXT_MAP: Array<[RegExp, string]> = [
  [/SQLite sidecar present;?\s*do not replace files/gi, "SQLite-journalfiler finnes (normalt mens appen kjører) – filer erstattes ikke"],
  [/\bmanual_review\b/g, "manuell gjennomgang"],
  [/\bidle\b/g, "ingen aktiv"],
  [/gjenoppretting i ko\b/g, "gjenoppretting i kø"],
];

function norsk(text: unknown): string {
  let out = String(text ?? "");
  for (const [pattern, replacement] of TEXT_MAP) out = out.replace(pattern, replacement);
  return out;
}

const dateFormat = new Intl.DateTimeFormat("nb-NO", { dateStyle: "medium", timeStyle: "short" });

/** Støtter både Rust (`katalog-auto-<unix_micros|ms>.sqlite`) og Python (`katalog-auto-YYYYMMDD-HHMMSS-ffffff.sqlite`). */
function backupDate(name: string): Date | null {
  const iso = /(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})-(\d{6})/.exec(name);
  if (iso) {
    const [, y, mo, d, h, mi, s, us] = iso;
    const date = new Date(Number(y), Number(mo) - 1, Number(d), Number(h), Number(mi), Number(s), Math.floor(Number(us) / 1000));
    const year = date.getFullYear();
    return year >= 2000 && year <= 2100 ? date : null;
  }
  const match = /(\d{13,16})/.exec(name);
  if (!match) return null;
  const digits = match[1];
  const ms = digits.length === 16 ? Number(digits) / 1000 : digits.length === 13 ? Number(digits) : NaN;
  if (!Number.isFinite(ms)) return null;
  const date = new Date(ms);
  const year = date.getFullYear();
  return year >= 2000 && year <= 2100 ? date : null;
}

function formatSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "ukjent størrelse";
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export class BackupPanel {
  private overlay: HTMLDivElement;
  private content: HTMLDivElement;

  constructor() {
    this.overlay = document.createElement("div");
    this.overlay.className = "backup-overlay";
    this.overlay.hidden = true;
    const panel = document.createElement("section");
    panel.className = "backup-panel";
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-modal", "true");
    panel.setAttribute("aria-label", "Sikkerhetskopier");
    const header = el("div", "backup-header");
    const title = el("h2", undefined, "Sikkerhetskopier");
    const refresh = el("button", undefined, "Oppdater");
    refresh.type = "button";
    refresh.addEventListener("click", () => void this.refresh());
    const close = el("button", undefined, "Lukk");
    close.type = "button";
    close.addEventListener("click", () => this.close());
    header.append(title, refresh, close);
    this.content = el("div", "backup-content");
    this.content.setAttribute("aria-live", "polite");
    panel.append(header, this.content);
    this.overlay.append(panel);
    document.body.append(this.overlay);
    this.overlay.addEventListener("click", (event) => {
      if (event.target === this.overlay) this.close();
    });
    document.addEventListener("keydown", (event) => {
      if (this.overlay.hidden || event.key !== "Escape") return;
      if (document.querySelector("dialog.backup-dialog[open]")) return;
      this.close();
    });
  }

  open(): void {
    this.overlay.hidden = false;
    void this.refresh();
  }

  close(): void {
    this.overlay.hidden = true;
  }

  async refresh(): Promise<void> {
    this.content.replaceChildren();
    this.content.textContent = "Henter sikkerhetskopier …";
    try {
      const [backups, restore, workflow, audit] = await Promise.all([listCatalogBackups(), getRestoreStatus(), getRestoreWorkflow(), getRestoreAudit()]);

      const sorted = [...backups].sort((a, b) => (backupDate(b.name)?.getTime() ?? 0) - (backupDate(a.name)?.getTime() ?? 0));
      const latestValid = sorted.find((b) => b.valid);
      const latestDate = latestValid ? backupDate(latestValid.name) : null;
      const pending = audit.requestExists;
      const hasBlocking = audit.blockingReasons.length > 0;
      const hasArtifacts = audit.blockingReasons.some((r) => r.includes("artifacts"));
      const healthy = !pending && !audit.stateExists && !hasBlocking && !!latestValid;

      // ---- Oppsummering ----
      const summary = el("div", `backup-summary ${healthy ? "is-ok" : "is-warn"}`);
      summary.setAttribute("role", "status");
      const dot = el("span", "backup-dot");
      dot.setAttribute("aria-hidden", "true");
      const summaryText = el("div");
      const leadText = pending
        ? "En gjenoppretting venter"
        : hasBlocking || audit.stateExists
          ? "Gjenopprettingstilstand krever kontroll"
          : latestValid
            ? "Katalogen er sikret"
            : "Ingen gyldig sikkerhetskopi";
      const lead = el("strong", undefined, leadText);
      const sub = el("span", "backup-sub",
        latestValid
          ? `Siste gyldige kopi: ${latestDate ? dateFormat.format(latestDate) : latestValid.name}`
          : "Ta en sikkerhetskopi før du gjør større endringer.");
      summaryText.append(lead, sub);
      summary.append(dot, summaryText);

      if (pending && !audit.stateExists && !hasArtifacts) {
        const cancelButton = el("button", "backup-action", "Avbryt ventende gjenoppretting");
        cancelButton.type = "button";
        cancelButton.addEventListener("click", async () => {
          const ok = await ask("Vil du fjerne forespørselen om gjenoppretting? Ingen databasefiler blir endret.", {
            title: "Avbryt gjenoppretting",
            kind: "warning",
          });
          if (!ok) return;
          cancelButton.disabled = true;
          try {
            await cancelPendingCatalogRestore();
            await this.refresh();
          } catch (error) {
            summaryText.append(el("span", "backup-sub is-error", `Kunne ikke avbryte: ${String(error)}`));
            cancelButton.disabled = false;
          }
        });
        summary.append(cancelButton);
      }

      // ---- Tekniske detaljer (lukket som standard) ----
      const details = el("details", "backup-details");
      details.append(el("summary", undefined, "Tekniske detaljer"));
      const rows: Array<[string, string]> = [
        ["Status", norsk(restore.message)],
        ["Journalfiler", `WAL ${restore.hasWal ? "ja" : "nei"} · SHM ${restore.hasShm ? "ja" : "nei"} · journal ${restore.hasJournal ? "ja" : "nei"} (WAL/SHM er normalt mens appen kjører)`],
        ["Kontroll", norsk(restore.recoveryAction)],
        ["Arbeidsflyt", `${norsk(workflow.phase)}. ${norsk(workflow.nextStep)}.`],
        ["Sikkerhetskontroll", norsk(audit.recoveryAction)],
        ["Katalogutskifting", workflow.canReplace || audit.replacementEnabled ? "aktiv" : "deaktivert"],
      ];
      const dl = el("dl");
      for (const [k, v] of rows) dl.append(el("dt", undefined, k), el("dd", undefined, v));
      details.append(dl);
      if (audit.blockingReasons.length) {
        details.append(el("p", "backup-sub", "Sperrer for gjenoppretting:"));
        const reasons = el("ul");
        for (const reason of audit.blockingReasons) reasons.append(el("li", undefined, norsk(reason)));
        details.append(reasons);
      }

      this.content.replaceChildren(summary);

      // ---- Liste over kopier ----
      if (sorted.length === 0) {
        this.content.append(el("p", "backup-empty", "Ingen sikkerhetskopier funnet."));
      } else {
        this.content.append(el("h3", "backup-list-title", `Sikkerhetskopier (${sorted.length})`));
      }
      for (const backup of sorted) {
        const item = el("div", "backup-item");
        const date = backupDate(backup.name);
        const text = el("div", "backup-item-text");
        const name = el("strong", undefined, date ? dateFormat.format(date) : backup.name);
        if (date) name.title = backup.name;
        const meta = el("span", `backup-sub${backup.valid ? "" : " is-error"}`,
          `${formatSize(backup.size)} · ${backup.valid ? "Gyldig" : "Feil"} · ${backup.tables} tabeller`);
        text.append(name, meta);
        if (backup.error) text.append(el("span", "backup-sub is-error", norsk(backup.error)));

        const previewButton = el("button", "backup-action", "Kontroller …");
        previewButton.type = "button";
        previewButton.title = "Kontrollerer om kopien kan brukes. Endrer ingenting.";
        previewButton.disabled = !backup.valid;
        previewButton.addEventListener("click", async () => {
          previewButton.disabled = true;
          try {
            const result = await previewCatalogRestore(backup.name);
            const message = [norsk(result.warning),
              result.eligible ? "Forhåndskontroll: ingen sperrer funnet." : "Forhåndskontroll: ikke klar.",
              ...result.reasons.map(norsk)].filter(Boolean).join("\n");
            // e7-confirmation-panel: accessible, read-only confirmation of preview.
            const dialog = el("dialog", "backup-dialog");
            dialog.setAttribute("aria-label", "Gjenopprettingskontroll");
            const heading = el("h3", undefined, `Kontroll av kopi fra ${date ? dateFormat.format(date) : backup.name}`);
            const description = el("p", undefined, message);
            description.style.whiteSpace = "pre-line";
            const warning = el("p", "backup-sub", "Dette er kun en kontroll. Gjenoppretting og omstart er deaktivert.");
            const dismiss = el("button", "backup-action", "Lukk");
            dismiss.type = "button";
            dismiss.addEventListener("click", () => dialog.close());
            dialog.addEventListener("close", () => dialog.remove(), { once: true });
            dialog.append(heading, description, warning, dismiss);
            document.body.append(dialog);
            dialog.showModal();
          } catch (error) {
            text.append(el("span", "backup-sub is-error", `Kunne ikke kontrollere: ${String(error)}`));
          } finally {
            previewButton.disabled = !backup.valid;
          }
        });
        item.append(text, previewButton);
        this.content.append(item);
      }

      this.content.append(details);
    } catch (error) {
      this.content.textContent = `Kunne ikke hente sikkerhetskopier: ${String(error)}`;
    }
  }
}