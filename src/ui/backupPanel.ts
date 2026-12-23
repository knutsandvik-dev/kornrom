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
import { intlLocale, t } from "../i18n";

function mapStatusText(text: unknown): string {
  const rules: Array<[RegExp, string]> = [
    [/SQLite sidecar present;?\s*do not replace files/gi, t("backup.map.sidecar")],
    [/\bmanual_review\b/g, t("backup.map.manualReview")],
    [/\bidle\b/g, t("backup.map.idle")],
    [/gjenoppretting i ko\b/g, t("backup.map.queued")],
  ];
  let out = String(text ?? "");
  for (const [pattern, replacement] of rules) out = out.replace(pattern, replacement);
  return out;
}

const fmtDate = (d: Date): string =>
  new Intl.DateTimeFormat(intlLocale(), { dateStyle: "medium", timeStyle: "short" }).format(d);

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
  if (!Number.isFinite(bytes) || bytes < 0) return t("backup.unknownSize");
  return bytes >= 1024 * 1024 ? `${(bytes / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function kindMeta(backup: CatalogBackup): { label: string; cls: string } {
  const kind = backup.kind ?? (backup.name.startsWith("katalog-manuell-")
    ? "manual"
    : backup.name.startsWith("katalog-foer-gjenoppretting-")
      ? "safety"
      : "auto");
  if (kind === "manual") return { label: t("backup.kindManual"), cls: "is-manual" };
  if (kind === "safety") return { label: t("backup.kindSafety"), cls: "is-safety" };
  return { label: t("backup.kindAuto"), cls: "is-auto" };
}

function defaultExportFilename(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `skimre-katalog-${y}-${m}-${d}.sqlite`;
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
    panel.setAttribute("aria-label", t("backup.title"));

    const header = el("div", "backup-header");
    const title = el("h2", undefined, t("backup.title"));
    const refresh = el("button", undefined, t("backup.refresh"));
    refresh.type = "button";
    refresh.addEventListener("click", () => void this.refresh());
    const close = el("button", undefined, t("backup.close"));
    close.type = "button";
    close.addEventListener("click", () => this.close());
    header.append(title, refresh, close);

    const actionsBar = el("div", "backup-actions-bar");
    this.backupNowBtn = el("button", "backup-action is-primary", t("backup.nowBtn"));
    this.backupNowBtn.type = "button";
    this.backupNowBtn.addEventListener("click", () => void this.handleCreateBackup());

    this.exportBtn = el("button", "backup-action", t("backup.exportBtn"));
    this.exportBtn.type = "button";
    this.exportBtn.addEventListener("click", () => void this.handleExportBackup());

    const openFolderBtn = el("button", "backup-action", t("backup.openFolderBtn"));
    openFolderBtn.type = "button";
    openFolderBtn.addEventListener("click", async () => {
      try {
        await openBackupFolder();
      } catch (error) {
        this.setNotice(t("backup.openFolderErr", { err: String(error) }), "error");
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
    this.backupNowBtn.textContent = t("backup.creating");
    try {
      const created = await createManualCatalogBackup();
      this.setNotice(t("backup.created", { size: formatSize(created.size), tables: created.tables }), "ok");
      await this.refresh(false);
    } catch (error) {
      this.setNotice(t("backup.createErr", { err: String(error) }), "error");
    } finally {
      this.backupNowBtn.textContent = prev ?? t("backup.nowBtn");
      this.backupNowBtn.disabled = false;
      this.exportBtn.disabled = false;
    }
  }

  private async handleExportBackup(): Promise<void> {
    try {
      const destination = await save({
        title: t("backup.saveTitle"),
        defaultPath: defaultExportFilename(),
        filters: [{ name: t("backup.saveFilter"), extensions: ["sqlite"] }],
      });
      if (!destination) return;
      this.backupNowBtn.disabled = true;
      this.exportBtn.disabled = true;
      const prev = this.exportBtn.textContent;
      this.exportBtn.textContent = t("backup.exporting");
      try {
        const savedPath = await exportCatalogBackup(destination);
        this.setNotice(t("backup.exported", { path: savedPath }), "ok");
      } finally {
        this.exportBtn.textContent = prev ?? t("backup.exportBtn");
        this.backupNowBtn.disabled = false;
        this.exportBtn.disabled = false;
      }
    } catch (error) {
      this.setNotice(t("backup.exportErr", { err: String(error) }), "error");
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
    this.content.textContent = t("backup.loading");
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
        ? t("backup.leadPending")
        : audit.stateExists || hasArtifacts
          ? t("backup.leadCheck")
          : latestValid
            ? t("backup.leadOk")
            : t("backup.leadNone");
      const lead = el("strong", undefined, leadText);
      const subText = pending
        ? t("backup.subPending")
        : latestValid
          ? t("backup.subLatest", { date: latestDate ? fmtDate(latestDate) : latestValid.name })
          : t("backup.subNone");
      const sub = el("span", "backup-sub", subText);
      summaryText.append(lead, sub);
      summary.append(dot, summaryText);

      if (pending && !audit.stateExists && !hasArtifacts) {
        const cancelButton = el("button", "backup-action", t("backup.cancelPendingBtn"));
        cancelButton.type = "button";
        cancelButton.addEventListener("click", async () => {
          const ok = await ask(t("backup.cancelPendingMsg"), {
            title: t("backup.cancelPendingTitle"),
            kind: "warning",
          });
          if (!ok) return;
          cancelButton.disabled = true;
          try {
            await cancelPendingCatalogRestore();
            this.setNotice(t("backup.cancelPendingOk"), "ok");
            await this.refresh(false);
          } catch (error) {
            this.setNotice(t("backup.cancelPendingErr", { err: String(error) }), "error");
            cancelButton.disabled = false;
          }
        });
        summary.append(cancelButton);
      }

      // ---- Tekniske detaljer (lukket som standard) ----
      const details = el("details", "backup-details");
      details.append(el("summary", undefined, t("backup.techSummary")));
      const yes = t("backup.tech.yes");
      const no = t("backup.tech.no");
      const rows: Array<[string, string]> = [
        [t("backup.tech.status"), mapStatusText(restore.message)],
        [t("backup.tech.journals"), t("backup.tech.journalsVal", { wal: restore.hasWal ? yes : no, shm: restore.hasShm ? yes : no, journal: restore.hasJournal ? yes : no })],
        [t("backup.tech.check"), mapStatusText(restore.recoveryAction)],
        [t("backup.tech.workflow"), `${mapStatusText(workflow.phase)}. ${mapStatusText(workflow.nextStep)}.`],
        [t("backup.tech.audit"), mapStatusText(audit.recoveryAction)],
        [t("backup.tech.replace"), workflow.canReplace || audit.replacementEnabled ? t("backup.tech.replaceOn") : t("backup.tech.replaceOff")],
      ];
      const dl = el("dl");
      for (const [k, v] of rows) dl.append(el("dt", undefined, k), el("dd", undefined, v));
      details.append(dl);
      if (audit.blockingReasons.length) {
        details.append(el("p", "backup-sub", t("backup.tech.blockers")));
        const reasons = el("ul");
        for (const reason of audit.blockingReasons) reasons.append(el("li", undefined, mapStatusText(reason)));
        details.append(reasons);
      }

      this.content.replaceChildren(summary);

      // ---- Liste over kopier ----
      if (sorted.length === 0) {
        this.content.append(el("p", "backup-empty", t("backup.empty")));
      } else {
        this.content.append(el("h3", "backup-list-title", t("backup.listTitle", { n: sorted.length })));
      }
      for (const backup of sorted) {
        const item = el("div", "backup-item");
        const date = backupDate(backup.name);
        const text = el("div", "backup-item-text");
        const head = el("div", "backup-item-head");
        const name = el("strong", undefined, date ? fmtDate(date) : backup.name);
        if (date) name.title = backup.name;
        const badgeInfo = kindMeta(backup);
        const badge = el("span", `backup-badge ${badgeInfo.cls}`, badgeInfo.label);
        head.append(name, badge);
        const meta = el("span", `backup-sub${backup.valid ? "" : " is-error"}`,
          `${formatSize(backup.size)} · ${backup.valid ? t("backup.valid") : t("backup.error")} · ${t("backup.tables", { n: backup.tables })}`);
        text.append(head, meta);
        if (backup.error) text.append(el("span", "backup-sub is-error", mapStatusText(backup.error)));

        const btnGroup = el("div", "backup-item-actions");
        const previewButton = el("button", "backup-action", t("backup.previewBtn"));
        previewButton.type = "button";
        previewButton.title = t("backup.previewTip");
        previewButton.disabled = !backup.valid;
        previewButton.addEventListener("click", async () => {
          previewButton.disabled = true;
          try {
            const result = await previewCatalogRestore(backup.name);
            const message = [
              mapStatusText(result.warning),
              result.eligible ? t("backup.previewOk") : t("backup.previewNote"),
              ...result.reasons.map(mapStatusText),
            ].filter(Boolean).join("\n");
            const dialog = el("dialog", "backup-dialog");
            dialog.setAttribute("aria-label", t("backup.previewAria"));
            const heading = el("h3", undefined, t("backup.previewHeading", { date: date ? fmtDate(date) : backup.name }));
            const description = el("p", undefined, message);
            description.style.whiteSpace = "pre-line";
            const dismiss = el("button", "backup-action", t("backup.close"));
            dismiss.type = "button";
            dismiss.addEventListener("click", () => dialog.close());
            dialog.addEventListener("close", () => dialog.remove(), { once: true });
            dialog.append(heading, description, dismiss);
            document.body.append(dialog);
            dialog.showModal();
          } catch (error) {
            this.setNotice(t("backup.previewErr", { err: String(error) }), "error");
          } finally {
            previewButton.disabled = !backup.valid;
          }
        });

        const restoreButton = el("button", "backup-action is-restore", t("backup.restoreBtn"));
        restoreButton.type = "button";
        restoreButton.disabled = !backup.valid || !canRestore;
        restoreButton.title = !canRestore
          ? t("backup.restoreBlockedTip")
          : t("backup.restoreTip");
        restoreButton.addEventListener("click", async () => {
          const label = date ? fmtDate(date) : backup.name;
          const ok = await ask(
            t("backup.restoreAskMsg", { date: label }),
            { title: t("backup.restoreAskTitle"), kind: "warning" },
          );
          if (!ok) return;
          restoreButton.disabled = true;
          try {
            await queueCatalogRestore(backup.name);
            this.setNotice(t("backup.restoreQueued", { date: label }), "ok");
            await this.refresh(false);
          } catch (error) {
            this.setNotice(t("backup.restoreQueueErr", { err: String(error) }), "error");
            restoreButton.disabled = !backup.valid || !canRestore;
          }
        });

        btnGroup.append(previewButton, restoreButton);
        if (badgeInfo.cls === "is-manual") {
          const deleteButton = el("button", "backup-action is-danger", t("backup.deleteBtn"));
          deleteButton.type = "button";
          deleteButton.title = t("backup.deleteTip");
          deleteButton.addEventListener("click", async () => {
            const label = date ? fmtDate(date) : backup.name;
            const ok = await ask(t("backup.deleteAskMsg", { date: label }), {
              title: t("backup.deleteAskTitle"),
              kind: "warning",
            });
            if (!ok) return;
            deleteButton.disabled = true;
            try {
              await deleteManualCatalogBackup(backup.name);
              this.setNotice(t("backup.deleted", { date: label }), "ok");
              await this.refresh(false);
            } catch (error) {
              this.setNotice(t("backup.deleteErr", { err: String(error) }), "error");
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
      this.content.textContent = t("backup.loadErr", { err: String(error) });
    }
  }
}
