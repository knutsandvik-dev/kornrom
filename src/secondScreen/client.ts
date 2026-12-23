import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { FileEntry } from "../api";
import type { DevelopSettings } from "../develop/settings";
import { getLocale, t } from "../i18n";
import {
  EVENT_SS_NAV,
  EVENT_SS_STATE,
  type SecondScreenFile,
  type SecondScreenSnapshot,
  type SecondScreenStatus,
} from "./types";

function toPayloadFile(file: FileEntry | null): SecondScreenFile | null {
  if (!file) return null;
  return {
    id: file.id,
    fileName: file.fileName,
    folder: file.folder,
    mtime: file.mtime,
    width: file.width,
    height: file.height,
    camera: file.camera,
    rating: file.rating,
    flag: file.flag,
    label: file.label,
    hasEdit: file.hasEdit,
    virtualCopyId: file.virtualCopyId,
    virtualCopyName: file.virtualCopyName,
  };
}

export interface SecondScreenClient {
  toggle(): Promise<void>;
  sendLibrary(file: FileEntry | null): void;
  sendDevelop(file: FileEntry, settings: DevelopSettings, grainSeed: number, bypass: boolean): void;
}

export interface SecondScreenClientOpts {
  onStatus(text: string, isError?: boolean): void;
  onNavigate(direction: 1 | -1): void;
  getCurrentSnapshot(): SecondScreenSnapshot;
}

export function initSecondScreenClient(opts: SecondScreenClientOpts): SecondScreenClient {
  let isOpen = false;
  let lastSnapshot: SecondScreenSnapshot = opts.getCurrentSnapshot();
  let throttleTimer = 0;
  let pending: SecondScreenSnapshot | null = null;

  const btn = document.createElement("button");
  btn.id = "kr-second-screen-btn";
  btn.type = "button";
  btn.dataset.i18n = "ss.btn";
  btn.dataset.i18nTitle = "ss.btnTip";
  btn.textContent = t("ss.btn");
  btn.title = t("ss.btnTip");
  btn.setAttribute("aria-pressed", "false");

  const mountButton = (): void => {
    if (btn.isConnected) return;
    const panelButtons = document.getElementById("kr13-panel-buttons");
    if (panelButtons) {
      panelButtons.prepend(btn);
      return;
    }
    const topbar = document.querySelector(".topbar");
    if (topbar) topbar.append(btn);
  };
  mountButton();
  // In case compactWorkspace initializes right after this module.
  queueMicrotask(mountButton);

  const syncBtn = (open: boolean): void => {
    isOpen = open;
    btn.setAttribute("aria-pressed", String(open));
  };

  const pushNow = (snap: SecondScreenSnapshot): void => {
    lastSnapshot = snap;
    void invoke("update_second_screen", { payload: snap }).catch(() => { /* ignore */ });
  };

  const pushThrottled = (snap: SecondScreenSnapshot): void => {
    lastSnapshot = snap;
    if (!isOpen) return;
    pending = snap;
    if (throttleTimer) return;
    throttleTimer = window.setTimeout(() => {
      throttleTimer = 0;
      const next = pending;
      pending = null;
      if (next) pushNow(next);
    }, 55);
  };

  const toggle = async (): Promise<void> => {
    try {
      if (!isOpen) {
        // Seed snapshot right before opening so the window renders immediately.
        pushNow({ ...lastSnapshot, language: getLocale() });
      }
      const next = await invoke<SecondScreenStatus>("toggle_second_screen");
      syncBtn(next.open);
    } catch (err) {
      opts.onStatus(t("ss.err", { err: String(err) }), true);
    }
  };

  btn.addEventListener("click", () => { void toggle(); });

  window.addEventListener("keydown", (ev) => {
    if (ev.key === "F2" && !ev.ctrlKey && !ev.metaKey && !ev.altKey && !ev.shiftKey) {
      const target = ev.target as HTMLElement | null;
      if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.isContentEditable)) return;
      ev.preventDefault();
      void toggle();
    }
  });

  window.addEventListener("kornrom:app-config-changed", () => {
    if (isOpen) {
      pushNow({ ...lastSnapshot, language: getLocale() });
    }
  });

  void invoke<SecondScreenStatus>("get_second_screen_info")
    .then((s) => syncBtn(s.open))
    .catch(() => { /* ignore */ });

  void listen<SecondScreenStatus>(EVENT_SS_STATE, (ev) => {
    syncBtn(ev.payload.open);
    if (ev.payload.open) {
      pushNow({ ...lastSnapshot, language: getLocale() });
    }
  });

  void listen<{ direction: 1 | -1 }>(EVENT_SS_NAV, (ev) => {
    if (ev.payload.direction === 1 || ev.payload.direction === -1) {
      opts.onNavigate(ev.payload.direction);
    }
  });

  return {
    toggle,
    sendLibrary(file) {
      const snap: SecondScreenSnapshot = {
        mode: "library",
        file: toPayloadFile(file),
        settings: null,
        language: getLocale(),
      };
      if (isOpen) pushNow(snap);
      else lastSnapshot = snap;
    },
    sendDevelop(file, settings, grainSeed, bypass) {
      const snap: SecondScreenSnapshot = {
        mode: "develop",
        file: toPayloadFile(file),
        settings,
        grainSeed,
        bypass,
        language: getLocale(),
      };
      const fileChanged = lastSnapshot.mode !== "develop" || lastSnapshot.file?.id !== file.id || lastSnapshot.file?.virtualCopyId !== file.virtualCopyId;
      if (fileChanged && isOpen) pushNow(snap);
      else pushThrottled(snap);
    },
  };
}
