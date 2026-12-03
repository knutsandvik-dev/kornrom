import { listCatalogBackups, getRestoreStatus, previewCatalogRestore, getRestoreWorkflow, getRestoreAudit, cancelPendingCatalogRestore } from "../api";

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

    const header = document.createElement("div");
    header.className = "backup-header";

    const title = document.createElement("h2");
    title.textContent = "Sikkerhetskopier";

    const refresh = document.createElement("button");
    refresh.type = "button";
    refresh.textContent = "Oppdater";
    refresh.addEventListener("click", () => void this.refresh());

    const close = document.createElement("button");
    close.type = "button";
    close.textContent = "Lukk";
    close.addEventListener("click", () => this.close());

    header.append(title, refresh, close);

    this.content = document.createElement("div");
    this.content.className = "backup-content";
    this.content.setAttribute("aria-live", "polite");

    panel.append(header, this.content);
    this.overlay.append(panel);
    document.body.append(this.overlay);

    this.overlay.addEventListener("click", (event) => {
      if (event.target === this.overlay) this.close();
    });

    this.overlay.addEventListener("keydown", (event) => {
      if (event.key === "Escape") this.close();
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
    this.content.textContent = "Henter sikkerhetskopier...";

    try {
      const [backups, restore, workflow, audit] = await Promise.all([listCatalogBackups(), getRestoreStatus(), getRestoreWorkflow(), getRestoreAudit()]);
      const status = document.createElement("div");
      status.className = "backup-item";
      const heading = document.createElement("strong");
      heading.textContent = "Gjenopprettingsstatus";
      const detail = document.createElement("p");
      detail.textContent = restore.message;
      const journals = document.createElement("p");
      journals.textContent = `SQLite-journalfiler: WAL ${restore.hasWal ? "ja" : "nei"}, SHM ${restore.hasShm ? "ja" : "nei"}, journal ${restore.hasJournal ? "ja" : "nei"}.`;
      status.append(heading, detail, journals);
      const recoveryDetail = document.createElement("p");
      recoveryDetail.textContent = `Gjenopprettingskontroll: ${restore.recoveryAction}`;
      status.append(recoveryDetail);
      const workflowInfo = document.createElement("p");
      workflowInfo.textContent = `Arbeidsflyt: ${workflow.phase}. ${workflow.nextStep}. Katalogutskifting: ${workflow.canReplace ? "aktiv" : "deaktivert"}.`;
      status.append(workflowInfo);
      const auditInfo = document.createElement("p");
      auditInfo.textContent = `Sikkerhetskontroll: ${audit.recoveryAction}. Utskifting: ${audit.replacementEnabled ? "aktiv" : "deaktivert"}.`;
      status.append(auditInfo);
      if (audit.requestExists && !audit.stateExists) {
        const cancelButton = document.createElement("button");
        cancelButton.type = "button";
        cancelButton.textContent = "Avbryt ventende gjenoppretting";
        cancelButton.addEventListener("click", async () => {
          if (!window.confirm("Vil du fjerne foresporselen om gjenoppretting? Ingen databasefiler blir endret.")) return;
          cancelButton.disabled = true;
          try {
            await cancelPendingCatalogRestore();
            await this.refresh();
          } catch (error) {
            window.alert(`Kunne ikke avbryte: ${String(error)}`);
            cancelButton.disabled = false;
          }
        });
        status.append(cancelButton);
      }
      if (audit.blockingReasons.length) {
        const reasons = document.createElement("ul");
        for (const reason of audit.blockingReasons) {
          const line = document.createElement("li");
          line.textContent = reason;
          reasons.append(line);
        }
        status.append(reasons);
      }

      this.content.replaceChildren();

      this.content.append(status);
      if (backups.length === 0) {
        this.content.textContent = "Ingen sikkerhetskopier funnet.";
        return;
      }

      for (const backup of backups) {
        const item = document.createElement("div");
        item.className = "backup-item";

        const name = document.createElement("strong");
        name.textContent = backup.name;

        const details = document.createElement("p");
        details.textContent =
          `${(backup.size / 1024).toFixed(1)} KB | ` +
          `${backup.valid ? "Gyldig" : "Feil"} | ` +
          `${backup.tables} tabeller`;

        item.append(name, details);
        const previewButton = document.createElement("button");
        previewButton.type = "button";
        previewButton.textContent = "Kontroller gjenoppretting";
        previewButton.disabled = !backup.valid;
        previewButton.addEventListener("click", async () => {
          previewButton.disabled = true;
          try {
            const result = await previewCatalogRestore(backup.name);
            const message = [result.warning,
              result.eligible ? "Forhandskontroll: ingen sperrer funnet." : "Forhandskontroll: ikke klar.",
              ...result.reasons].join("\n");
            // e7-confirmation-panel: accessible, read-only confirmation of preview.
            const dialog = document.createElement("dialog");
            dialog.setAttribute("aria-label", "Gjenopprettingskontroll");
            const heading = document.createElement("h3");
            heading.textContent = `Kontroll av ${backup.name}`;
            const description = document.createElement("p");
            description.textContent = message;
            description.style.whiteSpace = "pre-line";
            const warning = document.createElement("p");
            warning.textContent = "Dette er kun en kontroll. Gjenoppretting og omstart er deaktivert.";
            const dismiss = document.createElement("button");
            dismiss.type = "button";
            dismiss.textContent = "Lukk";
            dismiss.addEventListener("click", () => dialog.close());
            dialog.addEventListener("close", () => dialog.remove(), { once: true });
            dialog.append(heading, description, warning, dismiss);
            document.body.append(dialog);
            dialog.showModal();
          } catch (error) {
            window.alert(`Kunne ikke kontrollere: ${String(error)}`);
          } finally { previewButton.disabled = !backup.valid; }
        });
        item.append(previewButton);

        if (backup.error) {
          const error = document.createElement("p");
          error.textContent = backup.error;
          item.append(error);
        }

        this.content.append(item);
      }
    } catch (error) {
      this.content.textContent =
        `Kunne ikke hente sikkerhetskopier: ${String(error)}`;
    }
  }
}
