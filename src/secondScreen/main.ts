import "./window.css";
import { invoke } from "@tauri-apps/api/core";
import { emitTo, listen } from "@tauri-apps/api/event";
import { api, getAppConfig, thumbUrl, type FileEntry } from "../api";
import { STAGES } from "../develop/editor";
import { geometryFor } from "../develop/geometry";
import { LutStore } from "../develop/lut";
import { parsePreview, type PreviewImage } from "../develop/previewData";
import { cloneDefaults, cloneSettings, fromSidecar, type DevelopSettings } from "../develop/settings";
import { Viewport } from "../develop/viewport";
import { loadFilmTable } from "../filmsim/filmTable";
import { grainSeedFor } from "../gl/passes/grain";
import { Pipeline } from "../gl/pipeline";
import { setLocale, t } from "../i18n";
import {
  EVENT_SS_NAV,
  EVENT_SS_STATE,
  EVENT_SS_UPDATE,
  SS_BG_KEY,
  SS_HUD_KEY,
  type SecondScreenBg,
  type SecondScreenFile,
  type SecondScreenSnapshot,
  type SecondScreenStatus,
} from "./types";

const PREVIEW_SIZE = 2048;

const BG_RGB: Record<SecondScreenBg, [number, number, number]> = {
  dark: [0x10 / 255, 0x10 / 255, 0x10 / 255],
  gray: [0x7a / 255, 0x7a / 255, 0x7a / 255],
  light: [0xe6 / 255, 0xe6 / 255, 0xe6 / 255],
};

function el<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const root = el("ss-root");
const thumbImg = el<HTMLImageElement>("ss-thumb");
const canvas = el<HTMLCanvasElement>("ss-canvas");
const emptyBox = el("ss-empty");
const emptyText = el("ss-empty-text");
const loadingBadge = el("ss-loading");
const hud = el("ss-hud");
const hudTitle = el("ss-hud-title");
const hudMeta = el("ss-hud-meta");
const bar = el("ss-bar");
const barName = el("ss-bar-name");
const fitBtn = el<HTMLButtonElement>("ss-fit");
const zoom100Btn = el<HTMLButtonElement>("ss-100");
const beforeBtn = el<HTMLButtonElement>("ss-before");
const bgDarkBtn = el<HTMLButtonElement>("ss-bg-dark");
const bgGrayBtn = el<HTMLButtonElement>("ss-bg-gray");
const bgLightBtn = el<HTMLButtonElement>("ss-bg-light");
const infoBtn = el<HTMLButtonElement>("ss-info");
const monitorBtn = el<HTMLButtonElement>("ss-monitor");
const fullscreenBtn = el<HTMLButtonElement>("ss-fullscreen");
const closeBtn = el<HTMLButtonElement>("ss-close");

const viewport = new Viewport();
const luts = new LutStore(api);
let pipeline: Pipeline | null = null;
let status: SecondScreenStatus = { open: true, monitorIndex: null, fullscreen: false, monitors: [] };

let currentFile: SecondScreenFile | null = null;
let currentMode: "library" | "develop" = "library";
let currentSettings: DevelopSettings = cloneDefaults();
let currentPreview: PreviewImage | null = null;
let currentPreviewKey = "";
let currentGrainSeed = 0;
let bypass = false;
let localBypassOverride: boolean | null = null;
let loadSeq = 0;
let renderFrame = 0;

let bg: SecondScreenBg = (() => {
  try {
    const v = localStorage.getItem(SS_BG_KEY);
    if (v === "gray" || v === "light" || v === "dark") return v;
  } catch { /* ignore */ }
  return "dark";
})();

let showHud = (() => {
  try {
    return localStorage.getItem(SS_HUD_KEY) !== "0";
  } catch { /* ignore */ }
  return true;
})();

function dpr(): number {
  return Math.min(2, Math.max(1, window.devicePixelRatio || 1));
}

function applyLabels(): void {
  document.title = `SKIMRE — ${t("ss.title")}`;
  emptyText.textContent = t("ss.empty");
  loadingBadge.textContent = t("ss.loading");
  fitBtn.textContent = t("editor.fit");
  zoom100Btn.textContent = t("editor.zoom100");
  beforeBtn.textContent = t("ss.before");
  bgDarkBtn.textContent = t("ss.bgDark");
  bgGrayBtn.textContent = t("ss.bgGray");
  bgLightBtn.textContent = t("ss.bgLight");
  infoBtn.textContent = t("panel.info");
  monitorBtn.textContent = t("ss.nextMonitor");
  monitorBtn.title = t("ss.nextMonitorTip");
  fullscreenBtn.textContent = status.fullscreen ? t("ss.exitFullscreen") : t("ss.fullscreen");
  fullscreenBtn.setAttribute("aria-pressed", String(status.fullscreen));
  closeBtn.textContent = t("ss.close");
  infoBtn.setAttribute("aria-pressed", String(showHud));
  monitorBtn.hidden = status.monitors.length < 2;
  applyBg(bg);
}

function applyBg(next: SecondScreenBg): void {
  bg = next;
  root.dataset.bg = next;
  try { localStorage.setItem(SS_BG_KEY, next); } catch { /* ignore */ }
  bgDarkBtn.setAttribute("aria-pressed", String(next === "dark"));
  bgGrayBtn.setAttribute("aria-pressed", String(next === "gray"));
  bgLightBtn.setAttribute("aria-pressed", String(next === "light"));
  const [r, g, b] = BG_RGB[next];
  pipeline?.setBackground(r, g, b);
  scheduleRender();
}

function ensurePipeline(): Pipeline | null {
  if (pipeline) return pipeline;
  try {
    pipeline = new Pipeline(canvas, STAGES);
    const [r, g, b] = BG_RGB[bg];
    pipeline.setBackground(r, g, b);
  } catch {
    pipeline = null;
  }
  return pipeline;
}

function syncCanvasSize(): void {
  const rect = canvas.getBoundingClientRect();
  const scale = dpr();
  const w = Math.max(1, Math.round(rect.width * scale));
  const h = Math.max(1, Math.round(rect.height * scale));
  if (canvas.width !== w || canvas.height !== h) {
    canvas.width = w;
    canvas.height = h;
  }
  const g = currentPreview ? geometryFor(currentSettings, currentPreview.width, currentPreview.height) : null;
  if (g) {
    viewport.resize(w, h, Math.round(12 * scale));
  }
}

function updateHud(): void {
  const f = currentFile;
  if (!f) {
    emptyBox.hidden = false;
    hud.hidden = true;
    barName.textContent = t("ss.title");
    beforeBtn.hidden = true;
    return;
  }
  emptyBox.hidden = true;
  const displayName = f.virtualCopyName ? `${f.fileName} (${f.virtualCopyName})` : f.fileName;
  barName.textContent = displayName;
  beforeBtn.hidden = currentMode !== "develop";
  const effectiveBypass = localBypassOverride ?? bypass;
  beforeBtn.setAttribute("aria-pressed", String(effectiveBypass));

  if (!showHud) {
    hud.hidden = true;
    return;
  }
  hud.hidden = false;
  hudTitle.textContent = displayName;
  const parts: string[] = [];
  if (f.width && f.height) parts.push(`${f.width} × ${f.height}`);
  if (f.camera) parts.push(f.camera);
  if (f.rating > 0) parts.push("★".repeat(f.rating));
  if (f.flag === 1) parts.push(t("filter.flag.pick"));
  else if (f.flag === -1) parts.push(t("filter.flag.reject"));
  if (currentMode === "develop") parts.push(t("mode.develop"));
  hudMeta.textContent = parts.join(" · ");
}

function renderNow(): void {
  renderFrame = 0;
  if (!currentFile || !currentPreview || !pipeline) return;
  syncCanvasSize();
  const g = geometryFor(currentSettings, currentPreview.width, currentPreview.height);
  const w = canvas.width;
  const h = canvas.height;
  viewport.resize(w, h, Math.round(12 * dpr()));
  const activeBypass = localBypassOverride ?? bypass;
  pipeline.render(
    viewport,
    {
      settings: currentSettings,
      sourceIsRaw: currentPreview.sourceIsRaw,
      grainSeed: currentGrainSeed,
      grainCoordScale: 1,
      pixelScale: 1,
      geometry: g,
    },
    activeBypass,
  );
  canvas.classList.toggle("can-pan", viewport.canPan);
}

function scheduleRender(): void {
  if (renderFrame || !currentPreview || !pipeline) return;
  renderFrame = requestAnimationFrame(renderNow);
}

async function ensureLutLoaded(id: string | null): Promise<void> {
  if (!id || !pipeline || pipeline.hasLut(id)) return;
  try {
    const data = await luts.get(id);
    if (pipeline && !pipeline.hasLut(id)) {
      pipeline.setLut(id, data);
      scheduleRender();
    }
  } catch { /* ignore missing LUT */ }
}

async function ensureFilmLoaded(id: string | null): Promise<void> {
  if (!id || !pipeline || pipeline.hasFilmTable(id)) return;
  try {
    const table = await loadFilmTable(id);
    if (pipeline && !pipeline.hasFilmTable(id)) {
      pipeline.setFilmTable(id, table);
      scheduleRender();
    }
  } catch { /* ignore missing film table */ }
}

async function loadImageForFile(file: SecondScreenFile, settings: DevelopSettings): Promise<void> {
  const key = `${file.id}:${file.virtualCopyId ?? 0}:${settings.rawHighlight}:${settings.rawWhiteBalance}`;
  const isNewFile = !currentPreview || currentPreviewKey !== key;
  const seq = ++loadSeq;

  if (isNewFile) {
    thumbImg.src = thumbUrl(file as FileEntry);
    thumbImg.hidden = false;
    loadingBadge.hidden = false;
  }

  try {
    const pipe = ensurePipeline();
    if (!pipe) return;
    if (isNewFile) {
      const buf = await api.loadPreview(
        file.id,
        Math.min(PREVIEW_SIZE, pipe.maxTextureSize),
        settings.rawHighlight,
        settings.rawWhiteBalance,
      );
      if (seq !== loadSeq) return;
      const preview = parsePreview(buf);
      currentPreview = preview;
      currentPreviewKey = key;
      pipe.setImage(preview.width, preview.height, preview.data);
      const g = geometryFor(currentSettings, preview.width, preview.height);
      syncCanvasSize();
      viewport.setImage(g.outW, g.outH);
      thumbImg.hidden = true;
      canvas.hidden = false;
    }
    loadingBadge.hidden = true;
    void ensureLutLoaded(currentSettings.lut);
    void ensureFilmLoaded(currentSettings.filmStock);
    scheduleRender();
  } catch {
    if (seq === loadSeq) {
      loadingBadge.hidden = true;
    }
  }
}

async function applySnapshot(snap: SecondScreenSnapshot | null): Promise<void> {
  if (!snap) return;
  if (snap.language) {
    setLocale(snap.language);
    applyLabels();
  }
  const prevId = currentFile?.id;
  const prevVc = currentFile?.virtualCopyId;
  currentMode = snap.mode;
  currentFile = snap.file;
  bypass = Boolean(snap.bypass);
  if (!currentFile) {
    loadSeq++;
    currentPreview = null;
    currentPreviewKey = "";
    thumbImg.hidden = true;
    canvas.hidden = true;
    loadingBadge.hidden = true;
    pipeline?.clearImage();
    updateHud();
    return;
  }

  if (currentFile.id !== prevId || currentFile.virtualCopyId !== prevVc) {
    localBypassOverride = null;
  }

  currentGrainSeed = snap.grainSeed ?? grainSeedFor(`${currentFile.folder}/${currentFile.fileName}`);

  if (snap.settings) {
    currentSettings = cloneSettings(snap.settings);
  } else if (currentFile.id !== prevId || currentFile.virtualCopyId !== prevVc) {
    try {
      const sidecar = await api.loadEdits(currentFile.id);
      currentSettings = sidecar ? fromSidecar(sidecar) : cloneDefaults();
    } catch {
      currentSettings = cloneDefaults();
    }
  }

  updateHud();
  void ensureLutLoaded(currentSettings.lut);
  void ensureFilmLoaded(currentSettings.filmStock);
  await loadImageForFile(currentFile, currentSettings);
}

// Auto-hiding toolbar
let idleTimer = 0;
function wakeToolbar(): void {
  bar.classList.remove("idle");
  window.clearTimeout(idleTimer);
  idleTimer = window.setTimeout(() => {
    bar.classList.add("idle");
  }, 2400);
}

window.addEventListener("pointermove", wakeToolbar);
window.addEventListener("pointerdown", wakeToolbar);

// Zoom & pan interactions
let drag: { id: number; x: number; y: number } | null = null;
canvas.addEventListener("pointerdown", (ev) => {
  if (ev.button !== 0 || !viewport.canPan) return;
  drag = { id: ev.pointerId, x: ev.clientX, y: ev.clientY };
  canvas.setPointerCapture(ev.pointerId);
  canvas.classList.add("panning");
});
canvas.addEventListener("pointermove", (ev) => {
  if (!drag || drag.id !== ev.pointerId) return;
  const s = dpr();
  viewport.panBy((ev.clientX - drag.x) * s, (ev.clientY - drag.y) * s);
  drag.x = ev.clientX;
  drag.y = ev.clientY;
  scheduleRender();
});
const endDrag = (): void => {
  drag = null;
  canvas.classList.remove("panning");
};
canvas.addEventListener("pointerup", endDrag);
canvas.addEventListener("pointercancel", endDrag);
canvas.addEventListener("dblclick", (ev) => {
  const rect = canvas.getBoundingClientRect();
  const s = dpr();
  viewport.toggleFit((ev.clientX - rect.left) * s, (ev.clientY - rect.top) * s);
  scheduleRender();
});
canvas.addEventListener(
  "wheel",
  (ev) => {
    if (!currentPreview) return;
    ev.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const s = dpr();
    const factor = ev.deltaY < 0 ? 1.15 : 1 / 1.15;
    viewport.zoomTo(viewport.scale * factor, (ev.clientX - rect.left) * s, (ev.clientY - rect.top) * s);
    scheduleRender();
  },
  { passive: false },
);

// Toolbar actions
fitBtn.addEventListener("click", () => { viewport.applyFit(); scheduleRender(); });
zoom100Btn.addEventListener("click", () => { viewport.zoom100(); scheduleRender(); });
beforeBtn.addEventListener("click", () => {
  localBypassOverride = !(localBypassOverride ?? bypass);
  updateHud();
  scheduleRender();
});
bgDarkBtn.addEventListener("click", () => applyBg("dark"));
bgGrayBtn.addEventListener("click", () => applyBg("gray"));
bgLightBtn.addEventListener("click", () => applyBg("light"));
infoBtn.addEventListener("click", () => {
  showHud = !showHud;
  try { localStorage.setItem(SS_HUD_KEY, showHud ? "1" : "0"); } catch { /* ignore */ }
  infoBtn.setAttribute("aria-pressed", String(showHud));
  updateHud();
});
monitorBtn.addEventListener("click", () => {
  if (status.monitors.length < 2) return;
  const cur = status.monitorIndex ?? 0;
  const next = (cur + 1) % status.monitors.length;
  void invoke<SecondScreenStatus>("move_second_screen", { monitorIndex: next }).then((s) => {
    status = s;
    applyLabels();
  });
});
fullscreenBtn.addEventListener("click", () => {
  void invoke<SecondScreenStatus>("set_second_screen_fullscreen", { fullscreen: !status.fullscreen }).then((s) => {
    status = s;
    applyLabels();
  });
});
closeBtn.addEventListener("click", () => {
  void invoke("close_second_screen");
});

window.addEventListener("resize", () => scheduleRender());
canvas.addEventListener("webglcontextlost", (ev) => {
  ev.preventDefault();
  pipeline = null;
});
window.addEventListener("keydown", (ev) => {
  wakeToolbar();
  if (ev.key === "ArrowRight") {
    ev.preventDefault();
    void emitTo("main", EVENT_SS_NAV, { direction: 1 });
  } else if (ev.key === "ArrowLeft") {
    ev.preventDefault();
    void emitTo("main", EVENT_SS_NAV, { direction: -1 });
  } else if (ev.key === "f" || ev.key === "F" || ev.key === "F11") {
    ev.preventDefault();
    void invoke<SecondScreenStatus>("set_second_screen_fullscreen", { fullscreen: !status.fullscreen }).then((s) => {
      status = s;
      applyLabels();
    });
  } else if (ev.key === "Escape" && status.fullscreen) {
    ev.preventDefault();
    void invoke<SecondScreenStatus>("set_second_screen_fullscreen", { fullscreen: false }).then((s) => {
      status = s;
      applyLabels();
    });
  } else if (ev.key === "z" || ev.key === "Z" || ev.key === "0") {
    ev.preventDefault();
    if (ev.key === "0") viewport.applyFit();
    else viewport.toggleFit(canvas.width / 2, canvas.height / 2);
    scheduleRender();
  } else if (ev.key === "i" || ev.key === "I") {
    ev.preventDefault();
    infoBtn.click();
  } else if (ev.key === "\\" && currentMode === "develop") {
    ev.preventDefault();
    beforeBtn.click();
  }
});

async function boot(): Promise<void> {
  try {
    const cfg = await getAppConfig();
    setLocale(cfg.language);
  } catch { /* ignore */ }
  try {
    status = await invoke<SecondScreenStatus>("get_second_screen_info");
  } catch { /* ignore */ }
  applyLabels();
  updateHud();
  wakeToolbar();

  await listen<SecondScreenStatus>(EVENT_SS_STATE, (ev) => {
    status = ev.payload;
    applyLabels();
  });
  await listen<SecondScreenSnapshot>(EVENT_SS_UPDATE, (ev) => {
    void applySnapshot(ev.payload);
  });

  try {
    const initial = await invoke<SecondScreenSnapshot | null>("get_second_screen_snapshot");
    await applySnapshot(initial);
  } catch { /* ignore */ }
}

void boot();
