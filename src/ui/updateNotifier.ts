// Subtle topbar build badge and quiet GitHub Releases update notifier.
import { checkForUpdates, type AppInfo, type UpdateCheckResult } from "../api";
import { t } from "../i18n";

const DISMISSED_KEY = "kornrom.update.dismissedTag";

let cachedUpdate: UpdateCheckResult | null = null;
let lastError = "";
let checking = false;
let pillEl: HTMLButtonElement | null = null;
const listeners = new Set<() => void>();

function notify(): void {
  syncPill();
  for (const fn of listeners) fn();
}

export function onUpdateStateChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function getCachedUpdate(): UpdateCheckResult | null {
  return cachedUpdate;
}

export function getUpdateError(): string {
  return lastError;
}

export function isCheckingUpdates(): boolean {
  return checking;
}

export function dismissUpdateTag(tag: string): void {
  try {
    localStorage.setItem(DISMISSED_KEY, tag);
  } catch {
    // Ignore storage quota / privacy mode errors
  }
  syncPill();
  for (const fn of listeners) fn();
}

function isDismissed(tag: string): boolean {
  try {
    return localStorage.getItem(DISMISSED_KEY) === tag;
  } catch {
    return false;
  }
}

function syncPill(): void {
  if (!pillEl) return;
  const u = cachedUpdate;
  if (u && u.updateAvailable && !isDismissed(u.latestTag)) {
    pillEl.textContent = `${t("update.available", { version: u.latestVersion })} ↓`;
    pillEl.title = t("update.availableTitle", { version: u.latestVersion });
    pillEl.hidden = false;
  } else {
    pillEl.hidden = true;
  }
}

export function runUpdateCheck(manual = false): Promise<UpdateCheckResult | null> {
  if (checking) return Promise.resolve(cachedUpdate);
  checking = true;
  if (manual) lastError = "";
  notify();
  return checkForUpdates()
    .then((res) => {
      cachedUpdate = res;
      lastError = "";
      return res;
    })
    .catch((err) => {
      if (manual) lastError = String(err);
      return null;
    })
    .finally(() => {
      checking = false;
      notify();
    });
}

export function initBuildAndUpdateBar(info: AppInfo, openAbout: () => void): void {
  const brand = document.querySelector(".topbar .lumora-brand");
  if (!brand) return;

  const shortSha = info.buildSha ? info.buildSha.trim() : "";
  const buildDate = info.buildDate ? info.buildDate.trim() : "";
  const badgeText = shortSha ? `v${info.version} · ${shortSha}` : `v${info.version}`;
  const tipParts = [`Skimre v${info.version}`];
  if (shortSha) tipParts.push(`${t("help.buildLbl")} ${shortSha}`);
  if (buildDate) tipParts.push(buildDate);

  let verBtn = document.getElementById("kr-topbar-version") as HTMLButtonElement | null;
  if (!verBtn) {
    verBtn = document.createElement("button");
    verBtn.id = "kr-topbar-version";
    verBtn.type = "button";
    verBtn.className = "kr-topbar-version";
    verBtn.addEventListener("click", openAbout);
    brand.after(verBtn);
  }
  verBtn.textContent = badgeText;
  verBtn.title = tipParts.join(" · ");

  if (!pillEl) {
    pillEl = document.createElement("button");
    pillEl.id = "kr-update-pill";
    pillEl.type = "button";
    pillEl.className = "kr-update-pill";
    pillEl.hidden = true;
    pillEl.addEventListener("click", openAbout);
    verBtn.after(pillEl);
  }
  syncPill();

  // Check quietly shortly after startup so launch stays instant.
  window.setTimeout(() => {
    void runUpdateCheck(false);
  }, 4000);
}
