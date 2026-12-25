// Lokal ansikts- og personvisning med SQLite-persongalleri, Lightroom/XMP (mwg-rs)
// import/eksport, ansiktscrop-kort, rask bulk-navngivning og lokal AI-deteksjon.
import {
  facesAddRegion,
  facesAiStatus,
  facesAssignRegion,
  facesCleanupLowQuality,
  facesClearUnassignedAi,
  facesClusterUnassigned,
  facesDeletePerson,
  facesDeleteRegion,
  facesDetectLocal,
  facesDownloadHaarModel,
  facesDownloadSfaceModel,
  facesDownloadYunetModel,
  facesExportXmp,
  facesListFilesForPerson,
  facesListPeople,
  facesListRegions,
  facesMergePeople,
  facesRenamePerson,
  facesScanXmp,
  facesStats,
  facesSuggestMatches,
  thumbUrlById,
  type FaceAiStatus,
  type FaceCluster,
  type FaceFileItem,
  type FaceMatchSuggestion,
  type FaceRegionDto,
  type FaceStats,
  type PersonSummary,
} from "../api";
import { t } from "../i18n";
import { darkConfirm } from "../ui/darkDialogs";
import { openHelpDialog } from "../ui/helpDialog";
import "./facesView.css";

export interface FacesViewOptions {
  selectedIds: () => number[];
  folderIds: () => number[];
  onOpenPhoto: (fileId: number) => void;
}

type ViewMode = "selected" | "person" | "unassigned" | "tagger";

const CROP_PREF_KEY = "kornrom.faces.crop.v1";
const HIDE_LOW_KEY = "kornrom.faces.hideLow.v1";
const MIN_QUALITY_CONF = 0.88;
const MIN_QUALITY_SIZE = 0.045;
const SELECTED_CAP = 80;
const UNASSIGNED_PAGE = 300;

function isLowQualityFace(reg: FaceRegionDto): boolean {
  if (reg.source !== "ai") return false;
  const lowConf = reg.confidence !== null && reg.confidence < MIN_QUALITY_CONF;
  const tiny = reg.w < MIN_QUALITY_SIZE && reg.h < MIN_QUALITY_SIZE;
  return lowConf || tiny;
}

let activeFacesDlg: HTMLDialogElement | null = null;

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

/**
 * Positions an <img> inside a square container so the padded face box fills the frame gently.
 * Caps zoom at 3x on 512px thumbnails so small/noisy boxes never blow up into blurry pixels.
 */
function applyFaceCrop(
  img: HTMLImageElement,
  reg: { x: number; y: number; w: number; h: number },
): void {
  const nw = img.naturalWidth;
  const nh = img.naturalHeight;
  if (!nw || !nh) return;
  const pad = 2.6;
  const faceWpx = Math.max(24, reg.w * nw * pad);
  const faceHpx = Math.max(24, reg.h * nh * pad);
  const minBoxPx = Math.max(nw, nh) / 3.0;
  const boxPx = Math.max(faceWpx, faceHpx, minBoxPx);
  const scaleW = (nw / boxPx) * 100;
  const scaleH = (nh / boxPx) * 100;
  const cxPx = reg.x * nw;
  const cyPx = reg.y * nh;
  let left = (0.5 - cxPx / boxPx) * 100;
  let top = (0.5 - cyPx / boxPx) * 100;
  if (scaleW >= 100) left = Math.min(0, Math.max(100 - scaleW, left));
  else left = (100 - scaleW) / 2;
  if (scaleH >= 100) top = Math.min(0, Math.max(100 - scaleH, top));
  else top = (100 - scaleH) / 2;

  img.style.width = `${scaleW.toFixed(2)}%`;
  img.style.height = `${scaleH.toFixed(2)}%`;
  img.style.left = `${left.toFixed(2)}%`;
  img.style.top = `${top.toFixed(2)}%`;
}

export function openFacesDialog(opts: FacesViewOptions): void {
  if (activeFacesDlg?.open) {
    activeFacesDlg.focus();
    return;
  }

  let stats: FaceStats = {
    totalFiles: 0,
    peopleCount: 0,
    regionCount: 0,
    namedRegionCount: 0,
    unnamedRegionCount: 0,
    taggedFiles: 0,
  };
  let people: PersonSummary[] = [];
  let aiStatus: FaceAiStatus | null = null;
  let filterText = "";
  const initialSelIds = opts.selectedIds();
  let mode: ViewMode = initialSelIds.length > 0 ? "selected" : "person";
  let returnMode: Exclude<ViewMode, "tagger"> = mode === "selected" ? "selected" : "person";
  let selectedPersonId: number | null = null;
  let renamingPerson = false;
  let personFiles: FaceFileItem[] = [];
  let selectedRegionsMap = new Map<number, FaceRegionDto[]>();
  let unassignedRegions: FaceRegionDto[] = [];
  let unassignedLimit = UNASSIGNED_PAGE;
  let taggerFileId: number | null = null;
  let taggerRegions: FaceRegionDto[] = [];
  let selectedRegionId: number | null = null;
  let scanning = false;
  let detecting = false;
  let cancelDetect = false;
  let scanOffset = 0;
  let suggestions = new Map<number, FaceMatchSuggestion>();
  let clusters: FaceCluster[] | null = null;
  let useFaceCrop = true;
  let hideLowQuality = true;
  try {
    useFaceCrop = localStorage.getItem(CROP_PREF_KEY) !== "0";
    hideLowQuality = localStorage.getItem(HIDE_LOW_KEY) !== "0";
  } catch {
    useFaceCrop = true;
    hideLowQuality = true;
  }

  const dlg = el("dialog", "kr-faces-dlg");
  dlg.setAttribute("aria-label", t("faces.title"));
  activeFacesDlg = dlg;

  const peopleListId = `kr-faces-datalist-${Date.now()}`;
  const datalist = el("datalist");
  datalist.id = peopleListId;

  // --- Clean Header ---
  const header = el("div", "kr-faces-header");
  const headLeft = el("div", "kr-faces-head-left");
  const titleEl = el("h2", "kr-faces-title", t("faces.title"));
  const statsEl = el("span", "kr-faces-stats");
  headLeft.append(titleEl, statsEl);

  const headRight = el("div", "kr-faces-head-right");
  const exportBtn = el("button", "small", t("faces.exportXmp"));
  exportBtn.type = "button";
  const helpBtn = el("button", "small kr-faces-help-btn", "?");
  helpBtn.type = "button";
  helpBtn.title = t("faces.helpTitle");
  helpBtn.setAttribute("aria-label", t("faces.helpTitle"));
  const closeBtn = el("button", "small", t("faces.close"));
  closeBtn.type = "button";
  headRight.append(exportBtn, helpBtn, closeBtn);
  header.append(headLeft, headRight);

  // --- Body ---
  const body = el("div", "kr-faces-body");

  // Sidebar
  const sidebar = el("div", "kr-faces-sidebar");
  const searchWrap = el("div", "kr-faces-search-wrap");
  const searchInput = el("input", "kr-faces-input");
  searchInput.type = "search";
  searchInput.placeholder = t("faces.searchPlaceholder");
  searchWrap.append(searchInput);
  const nav = el("div", "kr-faces-nav");
  const aiBox = el("div", "kr-faces-ai-box");
  sidebar.append(searchWrap, nav, aiBox);

  // Main column with dedicated workflow bar
  const main = el("div", "kr-faces-main");
  const workbar = el("div", "kr-faces-workbar");
  const scopeSel = el("select", "kr-faces-select");
  scopeSel.setAttribute("aria-label", t("faces.scopeLabel"));
  const selCount = opts.selectedIds().length;
  const folderCount = opts.folderIds().length;
  const optSel = el("option", undefined, t("faces.scopeSelected", { n: selCount }));
  optSel.value = "selected";
  const optFolder = el("option", undefined, t("faces.scopeFolder", { n: folderCount }));
  optFolder.value = "folder";
  const optAll = el("option", undefined, t("faces.scopeCatalog"));
  optAll.value = "catalog";
  scopeSel.append(optSel, optFolder, optAll);
  scopeSel.value = selCount > 0 ? "selected" : folderCount > 0 ? "folder" : "catalog";
  const detectBtn = el("button", "small is-primary", t("faces.detectBtn"));
  detectBtn.type = "button";
  const wbSpacer = el("span", "kr-faces-workbar-spacer");
  const scanBtn = el("button", "small", t("faces.scanXmp"));
  scanBtn.type = "button";
  workbar.append(scopeSel, detectBtn, wbSpacer, scanBtn);

  const toolbar = el("div", "kr-faces-toolbar");
  const content = el("div", "kr-faces-content");
  const statusEl = el("div", "kr-faces-status");
  main.append(workbar, toolbar, content, statusEl);

  body.append(sidebar, main);
  dlg.append(datalist, header, body);
  document.body.append(dlg);

  const setStatus = (msg: string) => {
    statusEl.textContent = msg;
  };

  const updateDatalist = () => {
    datalist.innerHTML = "";
    for (const p of people) {
      const opt = el("option");
      opt.value = p.name;
      datalist.append(opt);
    }
  };

  const renderAiBox = () => {
    aiBox.innerHTML = "";
    aiBox.append(el("strong", undefined, t("faces.aiTitle")));
    if (!aiStatus) {
      aiBox.append(document.createTextNode(t("faces.aiChecking")));
      return;
    }
    if (aiStatus.hasOnnx) {
      aiBox.append(document.createTextNode(t("faces.aiOnnxReady")));
    } else if (aiStatus.hasHaar) {
      aiBox.append(
        document.createTextNode(
          t("faces.aiReady", { models: aiStatus.detectedModels.join(", ") }),
        ),
      );
    } else {
      aiBox.append(
        document.createTextNode(
          t("faces.aiMissing", { dir: aiStatus.modelsDir }),
        ),
      );
    }

    if (!aiStatus.hasOnnx) {
      const onnxBtn = el(
        "button",
        "small is-primary kr-faces-ai-dl",
        aiStatus.hasHaar ? t("faces.upgradeOnnx") : t("faces.downloadOnnx"),
      );
      onnxBtn.type = "button";
      onnxBtn.addEventListener("click", async () => {
        onnxBtn.disabled = true;
        onnxBtn.textContent = t("faces.aiDownloading");
        try {
          aiStatus = await facesDownloadYunetModel();
          renderAiBox();
          setStatus(t("faces.onnxDownloadDone"));
        } catch (err) {
          setStatus(String(err));
          onnxBtn.disabled = false;
          onnxBtn.textContent = aiStatus?.hasHaar ? t("faces.upgradeOnnx") : t("faces.downloadOnnx");
        }
      });
      aiBox.append(onnxBtn);
    }

    if (aiStatus.hasSface) {
      const sfNote = el("div", "kr-faces-stats", t("faces.aiSfaceReady"));
      sfNote.style.marginTop = "6px";
      aiBox.append(sfNote);
    } else if (aiStatus.available) {
      const sfaceBtn = el("button", "small kr-faces-ai-dl", t("faces.downloadSface"));
      sfaceBtn.type = "button";
      sfaceBtn.addEventListener("click", async () => {
        sfaceBtn.disabled = true;
        sfaceBtn.textContent = t("faces.aiDownloading");
        try {
          aiStatus = await facesDownloadSfaceModel();
          renderAiBox();
          setStatus(t("faces.sfaceDownloadDone"));
        } catch (err) {
          setStatus(String(err));
          sfaceBtn.disabled = false;
          sfaceBtn.textContent = t("faces.downloadSface");
        }
      });
      aiBox.append(sfaceBtn);
    }

    if (!aiStatus.hasOnnx && !aiStatus.hasHaar) {
      const dlBtn = el("button", "small kr-faces-ai-dl", t("faces.aiDownload"));
      dlBtn.type = "button";
      dlBtn.addEventListener("click", async () => {
        dlBtn.disabled = true;
        dlBtn.textContent = t("faces.aiDownloading");
        try {
          aiStatus = await facesDownloadHaarModel();
          renderAiBox();
          setStatus(t("faces.aiDownloadDone"));
        } catch (err) {
          setStatus(String(err));
          dlBtn.disabled = false;
          dlBtn.textContent = t("faces.aiDownload");
        }
      });
      aiBox.append(dlBtn);
    }
  };

  const renderStats = () => {
    statsEl.textContent = t("faces.stats", {
      people: stats.peopleCount,
      named: stats.namedRegionCount,
      unnamed: stats.unnamedRegionCount,
    });
  };

  const refreshCountsOnly = async () => {
    try {
      const [st, ppl] = await Promise.all([facesStats(), facesListPeople()]);
      stats = st;
      people = ppl;
      updateDatalist();
      renderStats();
      renderSidebar();
    } catch { /* ignore transient count error */ }
  };

  const renderSidebar = () => {
    nav.innerHTML = "";

    const selIdsNow = opts.selectedIds();
    if (selIdsNow.length > 0) {
      const selRow = el(
        "button",
        `kr-faces-person-row${mode === "selected" ? " active" : ""}`,
      );
      selRow.type = "button";
      const sAv = el("span", "kr-faces-avatar", String(selIdsNow.length));
      const sMeta = el("span", "kr-faces-person-meta");
      sMeta.append(
        el("span", "kr-faces-person-name", t("faces.scopeSelected", { n: selIdsNow.length })),
        el("span", "kr-faces-person-count", t("faces.selectedHint")),
      );
      selRow.append(sAv, sMeta);
      selRow.addEventListener("click", () => {
        mode = "selected";
        returnMode = "selected";
        void loadSelectedAndRender();
      });
      nav.append(selRow);
    }

    const unassignedRow = el(
      "button",
      `kr-faces-person-row${mode === "unassigned" ? " active" : ""}`,
    );
    unassignedRow.type = "button";
    const uAv = el("span", "kr-faces-avatar", "?");
    const uMeta = el("span", "kr-faces-person-meta");
    uMeta.append(
      el("span", "kr-faces-person-name", t("faces.unassigned")),
      el(
        "span",
        "kr-faces-person-count",
        t("faces.faceCount", { n: stats.unnamedRegionCount }),
      ),
    );
    unassignedRow.append(uAv, uMeta);
    unassignedRow.addEventListener("click", () => {
      mode = "unassigned";
      returnMode = "unassigned";
      void loadUnassignedAndRender();
    });
    nav.append(unassignedRow);

    const q = filterText.trim().toLowerCase();
    const visible = q
      ? people.filter((p) => p.name.toLowerCase().includes(q))
      : people;

    for (const p of visible) {
      const row = el(
        "button",
        `kr-faces-person-row${mode === "person" && selectedPersonId === p.id ? " active" : ""}`,
      );
      row.type = "button";
      if (p.coverFileId !== null) {
        const img = el("img", "kr-faces-avatar");
        img.src = thumbUrlById(p.coverFileId);
        img.alt = p.name;
        img.loading = "lazy";
        row.append(img);
      } else {
        row.append(el("span", "kr-faces-avatar", p.name.slice(0, 1).toUpperCase()));
      }
      const meta = el("span", "kr-faces-person-meta");
      meta.append(
        el("span", "kr-faces-person-name", p.name),
        el(
          "span",
          "kr-faces-person-count",
          t("faces.personCounts", { files: p.fileCount, faces: p.faceCount }),
        ),
      );
      row.append(meta);
      row.addEventListener("click", () => {
        mode = "person";
        returnMode = "person";
        selectedPersonId = p.id;
        renamingPerson = false;
        void loadPersonAndRender();
      });
      nav.append(row);
    }
  };

  const openTagger = async (fileId: number) => {
    if (mode !== "tagger") returnMode = mode;
    mode = "tagger";
    taggerFileId = fileId;
    selectedRegionId = null;
    try {
      taggerRegions = await facesListRegions({ fileId, limit: 200 });
    } catch (err) {
      taggerRegions = [];
      setStatus(String(err));
    }
    renderSidebar();
    renderMain();
  };

  const leaveTagger = () => {
    mode = returnMode;
    if (mode === "selected") void loadSelectedAndRender();
    else if (mode === "unassigned") void loadUnassignedAndRender();
    else void loadPersonAndRender();
  };

  const renderPersonToolbar = (person: PersonSummary) => {
    if (renamingPerson) {
      const form = el("div", "kr-faces-inline-rename");
      const inp = el("input", "kr-faces-input");
      inp.type = "text";
      inp.value = person.name;
      const saveBtn = el("button", "small is-primary", t("faces.save"));
      saveBtn.type = "button";
      const cancelBtn = el("button", "small", t("faces.cancel"));
      cancelBtn.type = "button";

      const commit = async () => {
        const next = inp.value.trim();
        if (!next || next === person.name) {
          renamingPerson = false;
          renderMain();
          return;
        }
        try {
          await facesRenamePerson(person.id, next);
          renamingPerson = false;
          await refreshAll();
          setStatus(t("faces.renamed", { name: next }));
        } catch (err) {
          setStatus(String(err));
        }
      };
      saveBtn.addEventListener("click", () => void commit());
      cancelBtn.addEventListener("click", () => {
        renamingPerson = false;
        renderMain();
      });
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void commit();
        } else if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          renamingPerson = false;
          renderMain();
        }
      });
      form.append(inp, saveBtn, cancelBtn);
      toolbar.append(form);
      queueMicrotask(() => {
        inp.focus();
        inp.select();
      });
    } else {
      toolbar.append(el("span", "kr-faces-toolbar-title", person.name));
      const renameBtn = el("button", "small", t("faces.rename"));
      renameBtn.type = "button";
      renameBtn.addEventListener("click", () => {
        renamingPerson = true;
        renderMain();
      });
      toolbar.append(renameBtn);
    }

    const others = people.filter((p) => p.id !== person.id);
    if (others.length > 0) {
      const mergeSel = el("select", "kr-faces-select");
      mergeSel.setAttribute("aria-label", t("faces.mergeWith"));
      const ph = el("option", undefined, t("faces.mergeWith"));
      ph.value = "";
      mergeSel.append(ph);
      for (const o of others) {
        const opt = el("option", undefined, o.name);
        opt.value = String(o.id);
        mergeSel.append(opt);
      }
      mergeSel.addEventListener("change", async () => {
        const targetId = Number(mergeSel.value);
        if (!targetId) return;
        const target = others.find((o) => o.id === targetId);
        if (!target) return;
        const ok = await darkConfirm(
          t("faces.mergeConfirmTitle"),
          t("faces.mergeConfirmBody", { from: person.name, to: target.name }),
          { confirmLabel: t("faces.confirmMerge"), cancelLabel: t("faces.cancel") },
        );
        if (!ok) {
          mergeSel.value = "";
          return;
        }
        try {
          await facesMergePeople(person.id, targetId);
          selectedPersonId = targetId;
          renamingPerson = false;
          await refreshAll();
          setStatus(t("faces.merged", { from: person.name, to: target.name }));
        } catch (err) {
          setStatus(String(err));
        }
      });
      toolbar.append(mergeSel);
    }

    const delBtn = el("button", "small is-danger", t("faces.deletePerson"));
    delBtn.type = "button";
    delBtn.addEventListener("click", async () => {
      const ok = await darkConfirm(
        t("faces.deletePersonConfirmTitle"),
        t("faces.deletePersonConfirmBody", { name: person.name }),
        { confirmLabel: t("faces.confirmDelete"), cancelLabel: t("faces.cancel"), danger: true },
      );
      if (!ok) return;
      try {
        await facesDeletePerson(person.id);
        selectedPersonId = null;
        renamingPerson = false;
        await refreshAll();
        setStatus(t("faces.personDeleted", { name: person.name }));
      } catch (err) {
        setStatus(String(err));
      }
    });
    toolbar.append(delBtn);
  };

  const renderPersonView = () => {
    const person = people.find((p) => p.id === selectedPersonId) ?? null;
    if (!person) {
      toolbar.append(el("span", "kr-faces-toolbar-title", t("faces.title")));
      content.append(el("div", "kr-faces-empty", t("faces.emptyPeople")));
      return;
    }
    renderPersonToolbar(person);
    if (personFiles.length === 0) {
      content.append(el("div", "kr-faces-empty", t("faces.noFilesForPerson")));
      return;
    }
    const grid = el("div", "kr-faces-grid");
    for (const file of personFiles) {
      const card = el("div", "kr-faces-card");
      const wrap = el("div", "kr-faces-card-img-wrap");
      const img = el("img");
      img.src = thumbUrlById(file.id);
      img.alt = file.fileName;
      img.loading = "lazy";
      wrap.append(img);
      wrap.addEventListener("click", () => void openTagger(file.id));
      wrap.addEventListener("dblclick", () => {
        dlg.close();
        opts.onOpenPhoto(file.id);
      });

      const cap = el("div", "kr-faces-card-caption", file.fileName);
      const openBtn = el("button", "small", t("faces.openInEditor"));
      openBtn.type = "button";
      openBtn.addEventListener("click", () => {
        dlg.close();
        opts.onOpenPhoto(file.id);
      });
      card.append(wrap, cap, openBtn);
      grid.append(card);
    }
    content.append(grid);
  };

  const removeCardAndFocusNext = (card: HTMLElement, grid: HTMLElement, regId: number) => {
    const nextCard = card.nextElementSibling as HTMLElement | null;
    const prevCard = card.previousElementSibling as HTMLElement | null;
    card.remove();
    unassignedRegions = unassignedRegions.filter((r) => r.id !== regId);
    suggestions.delete(regId);
    const focusTarget = (nextCard ?? prevCard)?.querySelector<HTMLInputElement>("input.kr-faces-input");
    if (focusTarget) focusTarget.focus();
    const titleNode = toolbar.querySelector(".kr-faces-toolbar-title");
    if (titleNode) {
      titleNode.textContent = `${t("faces.unassigned")} (${unassignedRegions.length})`;
    }
    if (unassignedRegions.length === 0 && grid.isConnected) {
      renderMain();
    }
    void refreshCountsOnly();
  };

  const renderUnassignedView = () => {
    const lowCount = unassignedRegions.filter(isLowQualityFace).length;
    const visibleRegions = hideLowQuality
      ? unassignedRegions.filter((r) => !isLowQualityFace(r))
      : unassignedRegions;
    const hiddenCount = unassignedRegions.length - visibleRegions.length;

    const shownCount = visibleRegions.length;
    const totalCount = Math.max(unassignedRegions.length, stats.unnamedRegionCount);
    const titleText =
      hiddenCount > 0
        ? `${t("faces.unassigned")} · ${t("faces.visibleHidden", { shown: shownCount, hidden: hiddenCount })}`
        : totalCount > shownCount
          ? `${t("faces.unassigned")} · ${t("faces.showingOf", { shown: shownCount, total: totalCount })}`
          : `${t("faces.unassigned")} (${shownCount})`;
    toolbar.append(el("span", "kr-faces-toolbar-title", titleText));

    if (lowCount > 0) {
      const qualBtn = el(
        "button",
        `small${hideLowQuality ? " is-active" : ""}`,
        hideLowQuality
          ? t("faces.showLowQuality", { n: lowCount })
          : t("faces.hideLowQuality"),
      );
      qualBtn.type = "button";
      qualBtn.addEventListener("click", () => {
        hideLowQuality = !hideLowQuality;
        try { localStorage.setItem(HIDE_LOW_KEY, hideLowQuality ? "1" : "0"); } catch { /* ignore */ }
        renderMain();
      });
      toolbar.append(qualBtn);

      const cleanBtn = el("button", "small is-danger", t("faces.cleanupLowBtn", { n: lowCount }));
      cleanBtn.type = "button";
      cleanBtn.addEventListener("click", async () => {
        const ok = await darkConfirm(
          t("faces.cleanupConfirmTitle"),
          t("faces.cleanupConfirmBody", { pct: Math.round(MIN_QUALITY_CONF * 100) }),
          { confirmLabel: t("faces.confirmDelete"), cancelLabel: t("faces.cancel"), danger: true },
        );
        if (!ok) return;
        cleanBtn.disabled = true;
        try {
          const count = await facesCleanupLowQuality(MIN_QUALITY_CONF, MIN_QUALITY_SIZE);
          clusters = null;
          suggestions.clear();
          await refreshAll();
          setStatus(t("faces.cleanupDone", { count }));
        } catch (err) {
          setStatus(String(err));
          cleanBtn.disabled = false;
        }
      });
      toolbar.append(cleanBtn);
    }

    const cropToggleBtn = el(
      "button",
      "small",
      useFaceCrop ? t("faces.fullPhotoToggle") : t("faces.cropToggle"),
    );
    cropToggleBtn.type = "button";
    cropToggleBtn.addEventListener("click", () => {
      useFaceCrop = !useFaceCrop;
      try { localStorage.setItem(CROP_PREF_KEY, useFaceCrop ? "1" : "0"); } catch { /* ignore */ }
      renderMain();
    });
    toolbar.append(cropToggleBtn);

    const clusterBtn = el(
      "button",
      `small${clusters ? " is-active" : ""}`,
      clusters ? t("faces.unclusterBtn") : t("faces.clusterBtn"),
    );
    clusterBtn.type = "button";
    clusterBtn.addEventListener("click", async () => {
      if (clusters) {
        clusters = null;
        renderMain();
        return;
      }
      clusterBtn.disabled = true;
      try {
        const found = await facesClusterUnassigned();
        clusters = found;
        renderMain();
        setStatus(t("faces.clusterDone", { n: found.length }));
      } catch (err) {
        setStatus(String(err));
      } finally {
        clusterBtn.disabled = false;
      }
    });
    toolbar.append(clusterBtn);

    const suggestBtn = el("button", "small", t("faces.suggestBtn"));
    suggestBtn.type = "button";
    suggestBtn.addEventListener("click", async () => {
      suggestBtn.disabled = true;
      try {
        const list = await facesSuggestMatches();
        suggestions = new Map(list.map((s) => [s.regionId, s]));
        renderMain();
        setStatus(t("faces.suggestDone", { count: list.length }));
      } catch (err) {
        setStatus(String(err));
      } finally {
        suggestBtn.disabled = false;
      }
    });
    toolbar.append(suggestBtn);

    if (unassignedRegions.some((r) => r.source === "ai")) {
      const clearAiBtn = el("button", "small is-danger", t("faces.clearUnassignedAi"));
      clearAiBtn.type = "button";
      clearAiBtn.addEventListener("click", async () => {
        const ok = await darkConfirm(
          t("faces.clearAiConfirmTitle"),
          t("faces.clearAiConfirmBody"),
          { confirmLabel: t("faces.confirmDelete"), cancelLabel: t("faces.cancel"), danger: true },
        );
        if (!ok) return;
        clearAiBtn.disabled = true;
        try {
          const count = await facesClearUnassignedAi();
          clusters = null;
          suggestions.clear();
          await refreshAll();
          setStatus(t("faces.clearedUnassignedAi", { count }));
        } catch (err) {
          setStatus(String(err));
          clearAiBtn.disabled = false;
        }
      });
      toolbar.append(clearAiBtn);
    }

    if (visibleRegions.length === 0) {
      content.append(
        el(
          "div",
          "kr-faces-empty",
          hiddenCount > 0 ? t("faces.allHiddenByFilter", { n: hiddenCount }) : t("faces.noUnassigned"),
        ),
      );
      return;
    }

    const byId = new Map(visibleRegions.map((r) => [r.id, r]));

    const buildCard = (reg: FaceRegionDto, grid: HTMLElement): HTMLElement => {
      const card = el("div", "kr-faces-card");

      // 1-click quick dismiss button
      const dismissBtn = el("button", "kr-faces-dismiss-btn", "×");
      dismissBtn.type = "button";
      dismissBtn.title = t("faces.dismissFace");
      dismissBtn.setAttribute("aria-label", t("faces.dismissFace"));
      dismissBtn.addEventListener("click", async (e) => {
        e.stopPropagation();
        dismissBtn.disabled = true;
        try {
          await facesDeleteRegion(reg.id);
          removeCardAndFocusNext(card, grid, reg.id);
          setStatus(t("faces.dismissedFace"));
        } catch (err) {
          dismissBtn.disabled = false;
          setStatus(String(err));
        }
      });

      const cropThis = useFaceCrop && (reg.w >= 0.08 || reg.h >= 0.08);
      const wrap = el("div", `kr-faces-card-img-wrap${cropThis ? " is-crop" : ""}`);
      if (cropThis) {
        const img = el("img", "kr-faces-crop-img");
        img.src = thumbUrlById(reg.fileId);
        img.alt = reg.fileName;
        img.loading = "lazy";
        img.addEventListener("load", () => applyFaceCrop(img, reg));
        wrap.append(img);
        if (img.complete && img.naturalWidth > 0) applyFaceCrop(img, reg);
      } else {
        const stage = el("div", "kr-faces-card-img-stage");
        const img = el("img");
        img.src = thumbUrlById(reg.fileId);
        img.alt = reg.fileName;
        img.loading = "lazy";
        const box = el("div", "kr-faces-box-overlay");
        box.style.left = `${(reg.x - reg.w / 2) * 100}%`;
        box.style.top = `${(reg.y - reg.h / 2) * 100}%`;
        box.style.width = `${reg.w * 100}%`;
        box.style.height = `${reg.h * 100}%`;
        stage.append(img, box);
        wrap.append(stage);
      }
      wrap.addEventListener("click", () => void openTagger(reg.fileId));

      const meta = el("div", "kr-faces-card-meta");
      const cap = el("div", "kr-faces-card-caption", reg.fileName);
      meta.append(cap);
      if (reg.source === "ai" && reg.confidence !== null) {
        const confPct = Math.round(reg.confidence * 100);
        const cls = isLowQualityFace(reg) ? "kr-faces-badge is-low" : "kr-faces-badge has-faces";
        meta.append(el("span", cls, `${confPct}%`));
      }

      const assignRow = el("div", "kr-faces-card-assign");
      const nameInput = el("input", "kr-faces-input");
      nameInput.type = "text";
      nameInput.placeholder = t("faces.namePlaceholder");
      nameInput.setAttribute("list", peopleListId);
      const saveBtn = el("button", "small is-primary", t("faces.save"));
      saveBtn.type = "button";
      const doAssign = async () => {
        const val = nameInput.value.trim();
        if (!val) return;
        saveBtn.disabled = true;
        try {
          await facesAssignRegion(reg.id, val);
          removeCardAndFocusNext(card, grid, reg.id);
          setStatus(t("faces.assigned", { name: val }));
        } catch (err) {
          saveBtn.disabled = false;
          setStatus(String(err));
        }
      };
      saveBtn.addEventListener("click", () => void doAssign());
      nameInput.addEventListener("keydown", (e) => {
        if (e.key === "Enter") {
          e.preventDefault();
          void doAssign();
        }
      });
      assignRow.append(nameInput, saveBtn);

      card.append(dismissBtn, wrap, meta);
      const sug = suggestions.get(reg.id);
      if (sug) {
        const sugBtn = el(
          "button",
          "small kr-faces-sug-btn",
          t("faces.confirmMatch", {
            name: sug.personName,
            pct: Math.round(sug.similarity * 100),
          }),
        );
        sugBtn.type = "button";
        sugBtn.addEventListener("click", async () => {
          sugBtn.disabled = true;
          try {
            await facesAssignRegion(reg.id, sug.personName);
            removeCardAndFocusNext(card, grid, reg.id);
            setStatus(t("faces.assigned", { name: sug.personName }));
          } catch (err) {
            sugBtn.disabled = false;
            setStatus(String(err));
          }
        });
        card.append(sugBtn);
      }
      card.append(assignRow);
      return card;
    };

    if (clusters && clusters.length > 0) {
      const clusteredIds = new Set<number>();
      for (const cl of clusters) {
        const regs = cl.regionIds.map((id) => byId.get(id)).filter((r): r is FaceRegionDto => Boolean(r));
        if (regs.length < 2) continue;
        for (const r of regs) clusteredIds.add(r.id);

        const sec = el("div", "kr-faces-cluster");
        const cHead = el("div", "kr-faces-cluster-head");
        cHead.append(
          el(
            "span",
            "kr-faces-toolbar-title",
            t("faces.clusterTitle", { n: regs.length, pct: Math.round(cl.avgSimilarity * 100) }),
          ),
        );
        const bulkInp = el("input", "kr-faces-input");
        bulkInp.type = "text";
        bulkInp.placeholder = t("faces.namePlaceholder");
        bulkInp.setAttribute("list", peopleListId);
        bulkInp.style.maxWidth = "200px";
        const bulkBtn = el("button", "small is-primary", t("faces.clusterAssignAll", { n: regs.length }));
        bulkBtn.type = "button";
        const doBulk = async () => {
          const val = bulkInp.value.trim();
          if (!val) return;
          bulkBtn.disabled = true;
          try {
            for (const r of regs) {
              await facesAssignRegion(r.id, val);
            }
            clusters = null;
            await refreshAll();
            setStatus(t("faces.assigned", { name: `${val} (${regs.length})` }));
          } catch (err) {
            bulkBtn.disabled = false;
            setStatus(String(err));
          }
        };
        bulkBtn.addEventListener("click", () => void doBulk());
        bulkInp.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void doBulk();
          }
        });
        cHead.append(bulkInp, bulkBtn);
        const cGrid = el("div", "kr-faces-grid");
        for (const r of regs) cGrid.append(buildCard(r, cGrid));
        sec.append(cHead, cGrid);
        content.append(sec);
      }
      const rest = visibleRegions.filter((r) => !clusteredIds.has(r.id));
      if (rest.length > 0) {
        const restHead = el("div", "kr-faces-cluster-head");
        restHead.append(el("span", "kr-faces-stats", t("faces.clusterUngrouped", { n: rest.length })));
        const rGrid = el("div", "kr-faces-grid");
        for (const r of rest) rGrid.append(buildCard(r, rGrid));
        content.append(restHead, rGrid);
      }
    } else {
      const grid = el("div", "kr-faces-grid");
      for (const reg of visibleRegions) grid.append(buildCard(reg, grid));
      content.append(grid);
    }

    if (stats.unnamedRegionCount > unassignedRegions.length) {
      const moreWrap = el("div", "kr-faces-load-more");
      const moreBtn = el("button", "small", t("faces.loadMore"));
      moreBtn.type = "button";
      moreBtn.addEventListener("click", async () => {
        moreBtn.disabled = true;
        unassignedLimit += UNASSIGNED_PAGE;
        await loadUnassignedAndRender();
      });
      moreWrap.append(moreBtn);
      content.append(moreWrap);
    }
  };

  const renderSelectedView = () => {
    const ids = opts.selectedIds();
    const titleText =
      ids.length > SELECTED_CAP
        ? `${t("faces.selectedPhotoCount", { n: ids.length })} · ${t("faces.showingOf", { shown: SELECTED_CAP, total: ids.length })}`
        : t("faces.selectedPhotoCount", { n: ids.length });
    toolbar.append(
      el("span", "kr-faces-toolbar-title", titleText),
      el("span", "kr-faces-stats", t("faces.selectedHint")),
    );
    if (ids.length === 0) {
      content.append(el("div", "kr-faces-empty", t("faces.noSelection")));
      return;
    }
    const grid = el("div", "kr-faces-grid");
    for (const fid of ids.slice(0, SELECTED_CAP)) {
      const regs = selectedRegionsMap.get(fid) ?? [];
      const namedCount = regs.filter((r) => r.personId !== null).length;
      const card = el("div", "kr-faces-card");
      const wrap = el("div", "kr-faces-card-img-wrap");
      const stage = el("div", "kr-faces-card-img-stage");
      const img = el("img");
      img.src = thumbUrlById(fid);
      img.alt = regs[0]?.fileName ?? t("faces.photoNumber", { id: fid });
      img.loading = "lazy";
      stage.append(img);
      for (const reg of regs) {
        const box = el(
          "div",
          `kr-faces-box-overlay${reg.personId !== null ? " named" : ""}`,
        );
        box.style.left = `${(reg.x - reg.w / 2) * 100}%`;
        box.style.top = `${(reg.y - reg.h / 2) * 100}%`;
        box.style.width = `${reg.w * 100}%`;
        box.style.height = `${reg.h * 100}%`;
        stage.append(box);
      }
      wrap.append(stage);
      wrap.addEventListener("click", () => void openTagger(fid));
      wrap.addEventListener("dblclick", () => {
        dlg.close();
        opts.onOpenPhoto(fid);
      });

      const meta = el("div", "kr-faces-card-meta");
      const cap = el(
        "div",
        "kr-faces-card-caption",
        regs[0]?.fileName ?? t("faces.photoNumber", { id: fid }),
      );
      const badgeLabel =
        regs.length === 0
          ? t("faces.zeroFaces")
          : regs.length === 1
            ? t("faces.oneFace")
            : t("faces.faceCount", { n: regs.length });
      const badge = el(
        "span",
        `kr-faces-badge${regs.length > 0 ? (namedCount === regs.length ? " named" : " has-faces") : ""}`,
        badgeLabel,
      );
      meta.append(cap, badge);

      const tagBtn = el("button", "small", t("faces.tagBtn"));
      tagBtn.type = "button";
      tagBtn.addEventListener("click", () => void openTagger(fid));
      card.append(wrap, meta, tagBtn);
      grid.append(card);
    }
    content.append(grid);
  };

  const renderTaggerView = () => {
    if (taggerFileId === null) return;
    const fileId = taggerFileId;
    const selIds = opts.selectedIds();
    const selIdx = selIds.indexOf(fileId);

    const backBtn = el("button", "small", t("faces.back"));
    backBtn.type = "button";
    backBtn.addEventListener("click", leaveTagger);
    toolbar.append(
      backBtn,
      el("span", "kr-faces-toolbar-title", t("faces.taggerTitle")),
      el("span", "kr-faces-stats", t("faces.drawHint")),
    );
    if (selIds.length > 1 && selIdx >= 0) {
      const prevBtn = el("button", "small", t("faces.prevPhoto"));
      prevBtn.type = "button";
      prevBtn.disabled = selIdx <= 0;
      prevBtn.addEventListener("click", () => {
        if (selIdx > 0) void openTagger(selIds[selIdx - 1]);
      });
      const idxEl = el("span", "kr-faces-badge", `${selIdx + 1}/${selIds.length}`);
      const nextBtn = el("button", "small", t("faces.nextPhoto"));
      nextBtn.type = "button";
      nextBtn.disabled = selIdx >= selIds.length - 1;
      nextBtn.addEventListener("click", () => {
        if (selIdx < selIds.length - 1) void openTagger(selIds[selIdx + 1]);
      });
      toolbar.append(prevBtn, idxEl, nextBtn);
    }

    const expOneBtn = el("button", "small", t("faces.exportPhotoXmp"));
    expOneBtn.type = "button";
    expOneBtn.addEventListener("click", async () => {
      try {
        const res = await facesExportXmp([fileId]);
        setStatus(
          t("faces.exportDone", {
            files: res.filesWritten,
            regions: res.regionsWritten,
          }),
        );
      } catch (err) {
        setStatus(String(err));
      }
    });
    const openBtn = el("button", "small", t("faces.openInEditor"));
    openBtn.type = "button";
    openBtn.addEventListener("click", () => {
      dlg.close();
      opts.onOpenPhoto(fileId);
    });
    toolbar.append(expOneBtn, openBtn);

    const wrap = el("div", "kr-faces-tagger-wrap");
    const stage = el("div", "kr-faces-stage");
    const img = el("img");
    img.src = thumbUrlById(fileId);
    img.alt = "";
    stage.append(img);

    const boxEls = new Map<number, HTMLElement>();
    const itemEls = new Map<number, HTMLElement>();
    const inputEls = new Map<number, HTMLInputElement>();

    const highlightRegion = (rid: number | null, focusInput = false) => {
      selectedRegionId = rid;
      for (const [id, b] of boxEls) b.classList.toggle("selected", id === rid);
      for (const [id, item] of itemEls) item.classList.toggle("is-selected", id === rid);
      if (rid !== null && focusInput) {
        const item = itemEls.get(rid);
        item?.scrollIntoView({ block: "nearest", behavior: "smooth" });
        inputEls.get(rid)?.focus();
      }
    };

    for (const reg of taggerRegions) {
      const topFrac = reg.y - reg.h / 2;
      const box = el(
        "div",
        `kr-faces-stage-box${selectedRegionId === reg.id ? " selected" : ""}`,
      );
      box.style.left = `${(reg.x - reg.w / 2) * 100}%`;
      box.style.top = `${topFrac * 100}%`;
      box.style.width = `${reg.w * 100}%`;
      box.style.height = `${reg.h * 100}%`;
      // Flip label inside the box near the top edge so overflow:hidden never clips it
      const lbl = el(
        "span",
        `kr-faces-stage-label${topFrac < 0.08 ? " is-inside" : ""}`,
        reg.personName ?? (reg.label || t("faces.unassignedShort")),
      );
      box.append(lbl);
      box.addEventListener("pointerdown", (e) => e.stopPropagation());
      box.addEventListener("click", (e) => {
        e.stopPropagation();
        highlightRegion(reg.id, true);
      });
      boxEls.set(reg.id, box);
      stage.append(box);
    }

    // Draw rectangle to add a new face region
    let dragStart: { x: number; y: number } | null = null;
    let draftEl: HTMLDivElement | null = null;

    stage.addEventListener("pointerdown", (e) => {
      if (e.button !== 0) return;
      const rect = stage.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      dragStart = {
        x: Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width)),
        y: Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height)),
      };
      draftEl = el("div", "kr-faces-stage-draft");
      stage.append(draftEl);
      stage.setPointerCapture(e.pointerId);
    });

    stage.addEventListener("pointermove", (e) => {
      if (!dragStart || !draftEl) return;
      const rect = stage.getBoundingClientRect();
      const cx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const cy = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      draftEl.style.left = `${Math.min(dragStart.x, cx) * 100}%`;
      draftEl.style.top = `${Math.min(dragStart.y, cy) * 100}%`;
      draftEl.style.width = `${Math.abs(cx - dragStart.x) * 100}%`;
      draftEl.style.height = `${Math.abs(cy - dragStart.y) * 100}%`;
    });

    stage.addEventListener("pointerup", async (e) => {
      if (!dragStart) return;
      const rect = stage.getBoundingClientRect();
      const cx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
      const cy = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
      const left = Math.min(dragStart.x, cx);
      const top = Math.min(dragStart.y, cy);
      const w = Math.abs(cx - dragStart.x);
      const h = Math.abs(cy - dragStart.y);
      dragStart = null;
      draftEl?.remove();
      draftEl = null;
      if (w < 0.03 || h < 0.03) return;
      try {
        const added = await facesAddRegion({
          fileId,
          x: left + w / 2,
          y: top + h / 2,
          w,
          h,
        });
        selectedRegionId = added.id;
        await refreshAll();
        highlightRegion(added.id, true);
        setStatus(t("faces.regionAdded"));
      } catch (err) {
        setStatus(String(err));
      }
    });

    const rightList = el("div", "kr-faces-region-list");
    if (taggerRegions.length === 0) {
      rightList.append(el("div", "kr-faces-empty", t("faces.drawHint")));
    } else {
      for (const reg of taggerRegions) {
        const item = el(
          "div",
          `kr-faces-region-item${selectedRegionId === reg.id ? " is-selected" : ""}`,
        );
        const input = el("input", "kr-faces-input");
        input.type = "text";
        input.value = reg.personName ?? reg.label;
        input.placeholder = t("faces.namePlaceholder");
        input.setAttribute("list", peopleListId);
        input.addEventListener("focus", () => highlightRegion(reg.id, false));
        item.addEventListener("click", () => highlightRegion(reg.id, false));

        const btnRow = el("div", "kr-faces-card-assign");
        const saveBtn = el("button", "small is-primary", t("faces.save"));
        saveBtn.type = "button";
        const delBtn = el("button", "small is-danger", t("faces.removeRegion"));
        delBtn.type = "button";

        const doSave = async () => {
          try {
            await facesAssignRegion(reg.id, input.value.trim() || null);
            await refreshAll();
            setStatus(t("faces.saved"));
          } catch (err) {
            setStatus(String(err));
          }
        };
        saveBtn.addEventListener("click", () => void doSave());
        input.addEventListener("keydown", (e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            void doSave();
          }
        });
        delBtn.addEventListener("click", async () => {
          try {
            await facesDeleteRegion(reg.id);
            await refreshAll();
            setStatus(t("faces.regionRemoved"));
          } catch (err) {
            setStatus(String(err));
          }
        });
        btnRow.append(saveBtn, delBtn);
        item.append(input, btnRow);
        itemEls.set(reg.id, item);
        inputEls.set(reg.id, input);
        rightList.append(item);
      }
    }

    wrap.append(stage, rightList);
    content.append(wrap);
  };

  const renderMain = () => {
    toolbar.innerHTML = "";
    content.innerHTML = "";
    if (mode === "selected") renderSelectedView();
    else if (mode === "unassigned") renderUnassignedView();
    else if (mode === "tagger") renderTaggerView();
    else renderPersonView();
  };

  const loadSelectedAndRender = async () => {
    const ids = opts.selectedIds().slice(0, SELECTED_CAP);
    const next = new Map<number, FaceRegionDto[]>();
    try {
      const lists = await Promise.all(
        ids.map((fid) =>
          facesListRegions({ fileId: fid, limit: 100 }).catch(() => [] as FaceRegionDto[]),
        ),
      );
      ids.forEach((fid, i) => next.set(fid, lists[i]));
    } catch (err) {
      setStatus(String(err));
    }
    selectedRegionsMap = next;
    renderSidebar();
    renderMain();
  };

  const loadPersonAndRender = async () => {
    if (selectedPersonId === null) {
      personFiles = [];
    } else {
      try {
        personFiles = await facesListFilesForPerson(selectedPersonId);
      } catch (err) {
        personFiles = [];
        setStatus(String(err));
      }
    }
    renderSidebar();
    renderMain();
  };

  const loadUnassignedAndRender = async () => {
    try {
      unassignedRegions = await facesListRegions({
        unassignedOnly: true,
        limit: unassignedLimit,
      });
    } catch (err) {
      unassignedRegions = [];
      setStatus(String(err));
    }
    renderSidebar();
    renderMain();
  };

  const refreshAll = async () => {
    try {
      const [st, ppl, ai] = await Promise.all([
        facesStats(),
        facesListPeople(),
        facesAiStatus(),
      ]);
      stats = st;
      people = ppl;
      aiStatus = ai;
      updateDatalist();
      renderStats();
      renderAiBox();
      if (mode === "selected") {
        await loadSelectedAndRender();
      } else if (mode === "person") {
        if (selectedPersonId === null || !people.some((p) => p.id === selectedPersonId)) {
          selectedPersonId = people[0]?.id ?? null;
        }
        if (selectedPersonId === null && stats.unnamedRegionCount > 0) {
          mode = "unassigned";
          returnMode = "unassigned";
          await loadUnassignedAndRender();
          return;
        }
        await loadPersonAndRender();
      } else if (mode === "unassigned") {
        await loadUnassignedAndRender();
      } else if (mode === "tagger" && taggerFileId !== null) {
        taggerRegions = await facesListRegions({ fileId: taggerFileId, limit: 200 });
        renderSidebar();
        renderMain();
      }
    } catch (err) {
      setStatus(String(err));
    }
  };

  scopeSel.addEventListener("change", () => {
    if (scopeSel.value === "selected" && opts.selectedIds().length > 0) {
      mode = "selected";
      returnMode = "selected";
      void loadSelectedAndRender();
    }
  });

  searchInput.addEventListener("input", () => {
    filterText = searchInput.value;
    renderSidebar();
  });

  scanBtn.addEventListener("click", async () => {
    if (scanning) return;
    scanning = true;
    scanBtn.disabled = true;
    scanBtn.textContent = t("faces.scanning");
    try {
      const res = await facesScanXmp({ offset: scanOffset, limit: 600 });
      scanOffset = res.done ? 0 : res.nextOffset;
      setStatus(
        t("faces.scanResult", {
          found: res.regionsImported,
          files: res.filesWithRegions,
          scanned: res.scanned,
          progress: `${Math.min(res.nextOffset, res.totalCandidates)}/${res.totalCandidates}`,
        }),
      );
      await refreshAll();
    } catch (err) {
      setStatus(String(err));
    } finally {
      scanning = false;
      scanBtn.disabled = false;
      scanBtn.textContent =
        scanOffset > 0 ? t("faces.scanNextBatch") : t("faces.scanXmp");
    }
  });

  detectBtn.addEventListener("click", async () => {
    if (detecting) {
      cancelDetect = true;
      detectBtn.disabled = true;
      detectBtn.textContent = t("faces.stopping");
      return;
    }
    if (!aiStatus?.available) {
      setStatus(t("faces.aiNeedModel"));
      return;
    }
    const scope = scopeSel.value;
    let targetIds: number[] | undefined;
    if (scope === "selected") {
      targetIds = opts.selectedIds();
      if (targetIds.length === 0) {
        setStatus(t("faces.noSelection"));
        return;
      }
    } else if (scope === "folder") {
      targetIds = opts.folderIds();
      if (targetIds.length === 0) {
        setStatus(t("faces.emptyFolder"));
        return;
      }
    }

    detecting = true;
    cancelDetect = false;
    scopeSel.disabled = true;
    detectBtn.textContent = t("faces.stopBtn");

    let offset = 0;
    let totalScanned = 0;
    let totalFound = 0;
    let totalAdded = 0;
    let usedBackend = "";
    try {
      while (!cancelDetect) {
        const res = await facesDetectLocal({
          fileIds: targetIds,
          offset,
          limit: 24,
        });
        usedBackend = res.backend === "onnx" ? "ONNX (YuNet)" : "Haar";
        totalScanned += res.scanned;
        totalFound += res.facesFound;
        totalAdded += res.facesAdded;
        offset = res.nextOffset;
        const progress = `${Math.min(offset, res.totalCandidates)}/${res.totalCandidates}`;
        setStatus(
          `${usedBackend}: ${t("faces.detectProgress", {
            progress,
            added: totalAdded,
            found: totalFound,
          })}`,
        );
        if (res.done || cancelDetect) break;
      }
      if (cancelDetect) {
        setStatus(
          `${usedBackend ? `${usedBackend}: ` : ""}${t("faces.detectStopped", {
            scanned: totalScanned,
            added: totalAdded,
            found: totalFound,
          })}`,
        );
      } else {
        setStatus(
          `${usedBackend ? `${usedBackend}: ` : ""}${t("faces.detectDone", {
            added: totalAdded,
            found: totalFound,
            scanned: totalScanned,
          })}`,
        );
      }
      if (scope === "selected") {
        mode = "selected";
        returnMode = "selected";
      } else if (totalAdded > 0) {
        mode = "unassigned";
        returnMode = "unassigned";
      }
      await refreshAll();
    } catch (err) {
      setStatus(String(err));
    } finally {
      detecting = false;
      cancelDetect = false;
      scopeSel.disabled = false;
      detectBtn.disabled = false;
      detectBtn.textContent = t("faces.detectBtn");
    }
  });

  exportBtn.addEventListener("click", async () => {
    exportBtn.disabled = true;
    try {
      const ids = opts.selectedIds();
      const res = await facesExportXmp(ids.length > 0 ? ids : undefined);
      setStatus(
        t("faces.exportDone", {
          files: res.filesWritten,
          regions: res.regionsWritten,
        }),
      );
    } catch (err) {
      setStatus(String(err));
    } finally {
      exportBtn.disabled = false;
    }
  });

  helpBtn.addEventListener("click", () => openHelpDialog("library"));
  closeBtn.addEventListener("click", () => dlg.close());

  dlg.addEventListener("cancel", (ev) => {
    if (renamingPerson) {
      ev.preventDefault();
      renamingPerson = false;
      renderMain();
    } else if (mode === "tagger") {
      ev.preventDefault();
      leaveTagger();
    }
  });
  dlg.addEventListener("close", () => {
    cancelDetect = true;
    activeFacesDlg = null;
    dlg.remove();
  });

  dlg.showModal();
  void refreshAll();
}
