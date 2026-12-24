// Fullscreen & focused viewing mode (F11) + global browser UI-zoom guard.
import { getCurrentWindow } from "@tauri-apps/api/window";
import { t } from "../i18n";
import "./fullscreen.css";

let fsActive = false;
let idleTimer = 0;
let badge: HTMLButtonElement | null = null;

function ensureBadge(): HTMLButtonElement {
  if (badge) return badge;
  const b = document.createElement("button");
  b.type = "button";
  b.className = "kr-fs-badge";
  b.textContent = t("fs.exitHint");
  b.addEventListener("click", () => { void setFullscreen(false); });
  document.body.append(b);
  badge = b;
  return b;
}

function wakeBadge(): void {
  if (!fsActive || !badge) return;
  badge.classList.remove("is-idle");
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => badge?.classList.add("is-idle"), 2200);
}

export function isFullscreenActive(): boolean {
  return fsActive;
}

export async function setFullscreen(on: boolean): Promise<void> {
  fsActive = on;
  document.body.classList.toggle("kr-fullscreen", on);
  if (on) {
    const b = ensureBadge();
    b.hidden = false;
    b.textContent = t("fs.exitHint");
    wakeBadge();
  } else if (badge) {
    badge.hidden = true;
    window.clearTimeout(idleTimer);
  }
  try {
    await getCurrentWindow().setFullscreen(on);
  } catch {
    // Fallback for plain browser preview (non-Tauri)
    try {
      if (on && !document.fullscreenElement) await document.documentElement.requestFullscreen();
      else if (!on && document.fullscreenElement) await document.exitFullscreen();
    } catch { /* ignore */ }
  }
  window.dispatchEvent(new Event("resize"));
}

export async function toggleFullscreen(): Promise<void> {
  await setFullscreen(!fsActive);
}

/**
 * Prevents the WebView browser UI from zooming on Ctrl/Cmd+wheel, pinch, or Ctrl/Cmd +/-/0.
 * Capture-phase preventDefault() stops only the browser zoom — image canvas handlers still fire.
 */
export function installUiZoomGuard(): void {
  window.addEventListener("wheel", (ev) => {
    if (ev.ctrlKey || ev.metaKey) {
      ev.preventDefault();
    }
  }, { capture: true, passive: false });

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "F11") {
      ev.preventDefault();
      void toggleFullscreen();
      return;
    }
    if (ev.key === "Escape" && fsActive && !document.querySelector("dialog[open]")) {
      ev.preventDefault();
      void setFullscreen(false);
      return;
    }
    if ((ev.ctrlKey || ev.metaKey) && !ev.altKey) {
      const k = ev.key;
      if (k === "+" || k === "=" || k === "-" || k === "_" || k === "0") {
        const target = ev.target;
        if (target instanceof HTMLElement && target.closest("input, textarea, select, [contenteditable='true']")) return;
        ev.preventDefault();
      }
    }
  }, { capture: true });

  // Prevent WebKit pinch-to-zoom on entire UI
  window.addEventListener("gesturestart", (ev) => ev.preventDefault(), { passive: false } as AddEventListenerOptions);
  window.addEventListener("gesturechange", (ev) => ev.preventDefault(), { passive: false } as AddEventListenerOptions);
  window.addEventListener("mousemove", wakeBadge, { passive: true });
}
