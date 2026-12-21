import { ask, save } from "@tauri-apps/plugin-dialog";
import {
  listCatalogBackups,
  createManualCatalogBackup,
  exportCatalogBackup,
  openBackupFolder,
  deleteManualCatalogBackup,
  queueCatalogRestore,
  getRestoreStatus,
  previewCatalogRestore,
  getRestoreWorkflow,
  getRestoreAudit,
  cancelPendingCatalogRestore,
  type CatalogBackup,
} from "../api";

// UI1-POLISH: rolig oppsummering øverst, lesbare datoer, tekniske detaljer skjult.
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

/** Støtter både Rust (`katalog-auto|manuell|foer-gjenoppretting-<unix_micros|ms>.sqlite`) og Python (`YYYYMMDD-HHMMSS-ffffff`). */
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

function kindMeta(backup: CatalogBackup): { label: string; cls: string } {
  const kind = backup.kind ?? (backup.name.startsWith("katalog-manuell-")
    ? "manual"
    : backup.name.startsWith("katalog-foer-gjenoppretting-")
      ? "safety"
      : "auto");
  if (kind === "manual") return { label: "Manuell", cls: "is-manual" };
  if (kind === "safety") return { label: "Før gjenoppretting", cls: "is-safety" };
  return { label: "Automatisk", cls: "is-auto" };
}

function defaultExportFilename(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `lumora-katalog-${y}-${m}-${d}.sqlite`;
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
  private notice: HTMLParagraphElement;
  private backupNowBtn: HTMLButtonElement;
  private exportBtn: HTMLButtonElement;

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

    const actionsBar = el("div", "backup-actions-bar");
    this.backupNowBtn = el("button", "backup-action is-primary", "Ta sikkerhetskopi nå");
    this.backupNowBtn.type = "button";
    this.backupNowBtn.addEventListener("click", () => void this.handleCreateBackup());

    this.exportBtn = el("button", "backup-action", "Lagre kopi til …");
    this.exportBtn.type = "button";
    this.exportBtn.addEventListener("click", () => void this.handleExportBackup());

    const openFolderBtn = el("button", "backup-action", "Åpne mappe");
    openFolderBtn.type = "button";
    openFolderBtn.addEventListener("click", async () => {
      try {
        await openBackupFolder();
      } catch (error) {
        this.setNotice(`Kunne ikke åpne mappe: ${String(error)}`, "error");
      }
    });

    actionsBar.append(this.backupNowBtn, this.exportBtn, openFolderBtn);

    this.notice = el("p", "backup-notice");
    this.notice.setAttribute("aria-live", "polite");
    this.notice.hidden = true;

    this.content = el("div", "backup-content");
    this.content.setAttribute("aria-live", "polite");

    panel.append(header, actionsBar, this.notice, this.content);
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

  private setNotice(message: string, kind: "ok" | "error"): void {
    this.notice.textContent = message;
    this.notice.className = `backup-notice is-${kind}`;
    this.notice.hidden = false;
  }

  private clearNotice(): void {
    this.notice.textContent = "";
    this.notice.hidden = true;
  }

  private async handleCreateBackup(): Promise<void> {
    this.backupNowBtn.disabled = true;
    this.exportBtn.disabled = true;
    const prev = this.backupNowBtn.textContent;
    this.backupNowBtn.textContent = "Tar sikkerhetskopi …";
    try {
      const created = await createManualCatalogBackup();
      this.setNotice(`Manuell sikkerhetskopi lagret (${formatSize(created.size)}, ${created.tables} tabeller).`, "ok");
      await this.refresh(false);
    } catch (error) {
      this.setNotice(`Kunne ikke ta sikkerhetskopi: ${String(error)}`, "error");
    } finally {
      this.backupNowBtn.textContent = prev ?? "Ta sikkerhetskopi nå";
      this.backupNowBtn.disabled = false;
      this.exportBtn.disabled = false;
    }
  }

  private async handleExportBackup(): Promise<void> {
    try {
      const destination = await save({
        title: "Lagre sikkerhetskopi av katalogen",
        defaultPath: defaultExportFilename(),
        filters: [{ name: "SQLite-katalog", extensions: ["sqlite"] }],
      });
      if (!destination) return;
      this.backupNowBtn.disabled = true;
      this.exportBtn.disabled = true;
      const prev = this.exportBtn.textContent;
      this.exportBtn.textContent = "Lagrer kopi …";
      try {
        const savedPath = await exportCatalogBackup(destination);
        this.setNotice(`Sikkerhetskopi lagret til: ${savedPath}`, "ok");
      } finally {
        this.exportBtn.textContent = prev ?? "Lagre kopi til …";
        this.backupNowBtn.disabled = false;
        this.exportBtn.disabled = false;
      }
    } catch (error) {
      this.setNotice(`Kunne ikke lagre kopi: ${String(error)}`, "error");
    }
  }

  open(): void {
    this.clearNotice();
    this.overlay.hidden = false;
    void this.refresh();
  }

  close(): void {
    this.overlay.hidden = true;
  }

  async refresh(clearBanner = true): Promise<void> {
    if (clearBanner) this.clearNotice();
    this.content.replaceChildren();
    this.content.textContent = "Henter sikkerhetskopier …";
    try {
      const [backups, restore, workflow, audit] = await Promise.all([
        listCatalogBackups(),
        getRestoreStatus(),
        getRestoreWorkflow(),
        getRestoreAudit(),
      ]);

      const sorted = [...backups].sort((a, b) => (backupDate(b.name)?.getTime() ?? 0) - (backupDate(a.name)?.getTime() ?? 0));
      const latestValid = sorted.find((b) => b.valid);
      const latestDate = latestValid ? backupDate(latestValid.name) : null;
      const pending = audit.requestExists;
      const hasBlocking = audit.blockingReasons.length > 0;
      const hasArtifacts = audit.blockingReasons.some((r) => r.includes("artifacts"));
      const canRestore = workflow.canReplace && !pending && !audit.stateExists && !hasArtifacts;
      const healthy = !pending && !audit.stateExists && !hasBlocking && !!latestValid;

      // ---- Oppsummering ----
      const summary = el("div", `backup-summary ${healthy ? "is-ok" : "is-warn"}`);
      summary.setAttribute("role", "status");
      const dot = el("span", "backup-dot");
      dot.setAttribute("aria-hidden", "true");
      const summaryText = el("div");
      const leadText = pending
        ? "Gjenoppretting er klar for neste oppstart"
        : audit.stateExists || hasArtifacts
          ? "Gjenopprettingstilstand krever kontroll"
          : latestValid
            ? "Katalogen er sikret"
            : "Ingen gyldig sikkerhetskopi";
      const lead = el("strong", undefined, leadText);
      const subText = pending
        ? "Lukk og start LUMORA på nytt for å fullføre gjenopprettingen. En ny sikkerhetskopi tas automatisk først."
        : latestValid
          ? `Siste gyldige kopi: ${latestDate ? dateFormat.format(latestDate) : latestValid.name}`
          : "Ta en sikkerhetskopi før du gjør større endringer.";
      const sub = el("span", "backup-sub", subText);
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
            this.setNotice("Ventende gjenoppretting er avbrutt.", "ok");
            await this.refresh(false);
          } catch (error) {
            this.setNotice(`Kunne ikke avbryte: ${String(error)}`, "error");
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
        ["Katalogutskifting", workflow.canReplace || audit.replacementEnabled ? "aktiv (ved neste rene oppstart)" : "deaktivert"],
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
        const head = el("div", "backup-item-head");
        const name = el("strong", undefined, date ? dateFormat.format(date) : backup.name);
        if (date) name.title = backup.name;
        const badgeInfo = kindMeta(backup);
        const badge = el("span", `backup-badge ${badgeInfo.cls}`, badgeInfo.label);
        head.append(name, badge);
        const meta = el("span", `backup-sub${backup.valid ? "" : " is-error"}`,
          `${formatSize(backup.size)} · ${backup.valid ? "Gyldig" : "Feil"} · ${backup.tables} tabeller`);
        text.append(head, meta);
        if (backup.error) text.append(el("span", "backup-sub is-error", norsk(backup.error)));

        const btnGroup = el("div", "backup-item-actions");
        const previewButton = el("button", "backup-action", "Kontroller …");
        previewButton.type = "button";
        previewButton.title = "Kontrollerer om kopien kan brukes. Endrer ingenting.";
        previewButton.disabled = !backup.valid;
        previewButton.addEventListener("click", async () => {
          previewButton.disabled = true;
          try {
            const result = await previewCatalogRestore(backup.name);
            const message = [
              norsk(result.warning),
              result.eligible ? "Forhåndskontroll: ingen sperrer funnet." : "Merknad:",
              ...result.reasons.map(norsk),
            ].filter(Boolean).join("\n");
            const dialog = el("dialog", "backup-dialog");
            dialog.setAttribute("aria-label", "Gjenopprettingskontroll");
            const heading = el("h3", undefined, `Kontroll av kopi fra ${date ? dateFormat.format(date) : backup.name}`);
            const description = el("p", undefined, message);
            description.style.whiteSpace = "pre-line";
            const dismiss = el("button", "backup-action", "Lukk");
            dismiss.type = "button";
            dismiss.addEventListener("click", () => dialog.close());
            dialog.addEventListener("close", () => dialog.remove(), { once: true });
            dialog.append(heading, description, dismiss);
            document.body.append(dialog);
            dialog.showModal();
          } catch (error) {
            this.setNotice(`Kunne ikke kontrollere: ${String(error)}`, "error");
          } finally {
            previewButton.disabled = !backup.valid;
          }
        });

        const restoreButton = el("button", "backup-action is-restore", "Gjenopprett …");
        restoreButton.type = "button";
        restoreButton.disabled = !backup.valid || !canRestore;
        restoreButton.title = !canRestore
          ? "Kan ikke legge til ny gjenoppretting mens en annen venter eller krever kontroll."
          : "Planlegger trygg gjenoppretting ved neste oppstart (tar sikkerhetskopi av nåværende katalog først).";
        restoreButton.addEventListener("click", async () => {
          const label = date ? dateFormat.format(date) : backup.name;
          const ok = await ask(
            `Vil du gjenopprette katalogen til kopien fra ${label}?\n\n` +
            "• En ny, verifisert sikkerhetskopi av nåværende katalog tas alltid først.\n" +
            "• Byttet skjer automatisk ved neste oppstart av LUMORA.\n" +
            "• Du kan avbryte når som helst før du starter på nytt.",
            { title: "Gjenopprett katalog", kind: "warning" },
          );
          if (!ok) return;
          restoreButton.disabled = true;
          try {
            await queueCatalogRestore(backup.name);
            this.setNotice(
              `Gjenoppretting fra ${label} er lagt i kø. Lukk og start LUMORA på nytt for å fullføre.`,
              "ok",
            );
            await this.refresh(false);
          } catch (error) {
            this.setNotice(`Kunne ikke legge gjenoppretting i kø: ${String(error)}`, "error");
            restoreButton.disabled = !backup.valid || !canRestore;
          }
        });

        btnGroup.append(previewButton, restoreButton);
        if (badgeInfo.cls === "is-manual") {
          const deleteButton = el("button", "backup-action is-danger", "Slett");
          deleteButton.type = "button";
          deleteButton.title = "Sletter denne manuelle sikkerhetskopien permanent.";
          deleteButton.addEventListener("click", async () => {
            const label = date ? dateFormat.format(date) : backup.name;
            const ok = await ask(`Vil du slette den manuelle sikkerhetskopien fra ${label} permanent?`, {
              title: "Slett manuell kopi",
              kind: "warning",
            });
            if (!ok) return;
            deleteButton.disabled = true;
            try {
              await deleteManualCatalogBackup(backup.name);
              this.setNotice(`Manuell sikkerhetskopi fra ${label} er slettet.`, "ok");
              await this.refresh(false);
            } catch (error) {
              this.setNotice(`Kunne ikke slette kopi: ${String(error)}`, "error");
              deleteButton.disabled = false;
            }
          });
          btnGroup.append(deleteButton);
        }
        item.append(text, btnGroup);
        this.content.append(item);
      }

      this.content.append(details);
    } catch (error) {
      this.content.textContent = `Kunne ikke hente sikkerhetskopier: ${String(error)}`;
    }
  }
}
