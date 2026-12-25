// Lokal ansikts- og personvisning med SQLite-persongalleri, Lightroom/XMP (mwg-rs)
// import/eksport, manuell ansiktsmarkering og valgfri lokal AI-modellstatus.
import {
  facesAddRegion,
  facesAiStatus,
  facesAssignRegion,
  facesClearUnassignedAi,
  facesDeletePerson,
  facesDeleteRegion,
  facesDetectLocal,
  facesDownloadHaarModel,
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
  type FaceFileItem,
  type FaceMatchSuggestion,
  type FaceRegionDto,
  type FaceStats,
  type PersonSummary,
} from "../api";
import { t } from "../i18n";
import "./facesView.css";

export interface FacesViewOptions {
  selectedIds: () => number[];
  folderIds: () => number[];
  onOpenPhoto: (fileId: number) => void;
}

type ViewMode = "selected" | "person" | "unassigned" | "tagger";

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
  let selectedPersonId: number | null = null;
  let personFiles: FaceFileItem[] = [];
  let selectedRegionsMap = new Map<number, FaceRegionDto[]>();
  let unassignedRegions: FaceRegionDto[] = [];
  let taggerFileId: number | null = null;
  let taggerRegions: FaceRegionDto[] = [];
  let selectedRegionId: number | null = null;
  let scanning = false;
  let detecting = false;
  let cancelDetect = false;
  let scanOffset = 0;
  let suggestions = new Map<number, FaceMatchSuggestion>();

  const dlg = el("dialog", "kr-faces-dlg");
  dlg.setAttribute("aria-label", t("faces.title"));
  activeFacesDlg = dlg;

  // Datalist for rask autofullføring av eksisterende personnavn
  const peopleListId = `kr-faces-datalist-${Date.now()}`;
  const datalist = el("datalist");
  datalist.id = peopleListId;

  // Topplinje
  const header = el("div", "kr-faces-header");
  const titleEl = el("h2", "kr-faces-title", t("faces.title"));
  const statsEl = el("span", "kr-faces-stats");
  const actions = el("div", "kr-faces-actions");
  const scanBtn = el("button", "kr-faces-btn primary", t("faces.scanXmp"));
  scanBtn.type = "button";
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
  const detectBtn = el("button", "kr-faces-btn", t("faces.detectBtn"));
  detectBtn.type = "button";
  const tagSelectedBtn = el("button", "kr-faces-btn", t("faces.tagSelected"));
  tagSelectedBtn.type = "button";
  const exportBtn = el("button", "kr-faces-btn", t("faces.exportXmp"));
  exportBtn.type = "button";
  const closeBtn = el("button", "kr-faces-btn", t("faces.close"));
  closeBtn.type = "button";
  actions.append(scanBtn, scopeSel, detectBtn, tagSelectedBtn, exportBtn, closeBtn);
  header.append(titleEl, statsEl, actions);

  // Hovedinnhold
  const body = el("div", "kr-faces-body");

  // Venstre sidepanel
  const sidebar = el("div", "kr-faces-sidebar");
  const searchWrap = el("div", "kr-faces-search-wrap");
  const searchInput = el("input", "kr-faces-input");
  searchInput.type = "search";
  searchInput.placeholder = t("faces.searchPlaceholder");
  searchWrap.append(searchInput);

  const nav = el("div", "kr-faces-nav");
  const aiBox = el("div", "kr-faces-ai-box");
  sidebar.append(searchWrap, nav, aiBox);

  // Høyre område
  const main = el("div", "kr-faces-main");
  const toolbar = el("div", "kr-faces-toolbar");
  const content = el("div", "kr-faces-content");
  const statusEl = el("div", "kr-faces-status");
  main.append(toolbar, content, statusEl);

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
    const heading = el("strong", undefined, t("faces.aiTitle"));
    aiBox.append(heading);
    if (!aiStatus) {
      aiBox.append(document.createTextNode(t("faces.aiChecking")));
      return;
    }
    if (aiStatus.hasOnnx) {
      aiBox.append(document.createTextNode(t("faces.aiOnnxReady")));
      return;
    }
    if (aiStatus.hasHaar) {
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

    const onnxBtn = el(
      "button",
      "kr-faces-btn primary kr-faces-ai-dl",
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

    if (!aiStatus.hasHaar) {
      const dlBtn = el("button", "kr-faces-btn kr-faces-ai-dl", t("faces.aiDownload"));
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

  const renderSidebar = () => {
    nav.innerHTML = "";

    // Valgte bilder-rad (når bruker har merket bilder i biblioteket)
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
        void loadSelectedAndRender();
      });
      nav.append(selRow);
    }

    // Umerkede ansikter-rad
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
        selectedPersonId = p.id;
        void loadPersonAndRender();
      });
      nav.append(row);
    }
  };

  const openTagger = async (fileId: number) => {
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

  const renderPersonToolbar = (person: PersonSummary) => {
    toolbar.append(el("span", "kr-faces-toolbar-title", person.name));

    const renameBtn = el("button", "kr-faces-btn", t("faces.rename"));
    renameBtn.type = "button";
    renameBtn.addEventListener("click", async () => {
      const next = window.prompt(t("faces.renamePrompt"), person.name);
      if (!next || !next.trim() || next.trim() === person.name) return;
      try {
        await facesRenamePerson(person.id, next.trim());
        await refreshAll();
        setStatus(t("faces.renamed", { name: next.trim() }));
      } catch (err) {
        setStatus(String(err));
      }
    });
    toolbar.append(renameBtn);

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
        try {
          await facesMergePeople(person.id, targetId);
          selectedPersonId = targetId;
          await refreshAll();
          setStatus(t("faces.merged", { from: person.name, to: target.name }));
        } catch (err) {
          setStatus(String(err));
        }
      });
      toolbar.append(mergeSel);
    }

    const delBtn = el("button", "kr-faces-btn danger", t("faces.deletePerson"));
    delBtn.type = "button";
    delBtn.addEventListener("click", async () => {
      try {
        await facesDeletePerson(person.id);
        selectedPersonId = null;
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
      const empty = el("div", "kr-faces-empty", t("faces.emptyPeople"));
      content.append(empty);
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
      wrap.addEventListener("click", () => {
        void openTagger(file.id);
      });
      wrap.addEventListener("dblclick", () => {
        dlg.close();
        opts.onOpenPhoto(file.id);
      });

      const cap = el("div", "kr-faces-card-caption", file.fileName);
      const openBtn = el("button", "kr-faces-btn", t("faces.openInEditor"));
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

  const renderUnassignedView = () => {
    toolbar.append(
      el(
        "span",
        "kr-faces-toolbar-title",
        `${t("faces.unassigned")} (${unassignedRegions.length})`,
      ),
    );
    const suggestBtn = el("button", "kr-faces-btn", t("faces.suggestBtn"));
    suggestBtn.type = "button";
    suggestBtn.addEventListener("click", async () => {
      suggestBtn.disabled = true;
      try {
        const list = await facesSuggestMatches(0.68);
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
      const clearAiBtn = el("button", "kr-faces-btn danger", t("faces.clearUnassignedAi"));
      clearAiBtn.type = "button";
      clearAiBtn.addEventListener("click", async () => {
        clearAiBtn.disabled = true;
        try {
          const count = await facesClearUnassignedAi();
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
    if (unassignedRegions.length === 0) {
      content.append(el("div", "kr-faces-empty", t("faces.noUnassigned")));
      return;
    }
    const grid = el("div", "kr-faces-grid");
    for (const reg of unassignedRegions) {
      const card = el("div", "kr-faces-card");
      const wrap = el("div", "kr-faces-card-img-wrap");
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
      wrap.addEventListener("click", () => {
        void openTagger(reg.fileId);
      });

      const cap = el("div", "kr-faces-card-caption", reg.fileName);
      const assignRow = el("div", "kr-faces-card-assign");
      const nameInput = el("input", "kr-faces-input");
      nameInput.type = "text";
      nameInput.placeholder = t("faces.namePlaceholder");
      nameInput.setAttribute("list", peopleListId);
      const saveBtn = el("button", "kr-faces-btn primary", t("faces.save"));
      saveBtn.type = "button";
      const doAssign = async () => {
        const val = nameInput.value.trim();
        if (!val) return;
        try {
          await facesAssignRegion(reg.id, val);
          await refreshAll();
          setStatus(t("faces.assigned", { name: val }));
        } catch (err) {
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
      const sug = suggestions.get(reg.id);
      if (sug) {
        const sugBtn = el(
          "button",
          "kr-faces-btn kr-faces-sug-btn",
          t("faces.confirmMatch", {
            name: sug.personName,
            pct: Math.round(sug.similarity * 100),
          }),
        );
        sugBtn.type = "button";
        sugBtn.addEventListener("click", async () => {
          try {
            await facesAssignRegion(reg.id, sug.personName);
            suggestions.delete(reg.id);
            await refreshAll();
            setStatus(t("faces.assigned", { name: sug.personName }));
          } catch (err) {
            setStatus(String(err));
          }
        });
        card.append(wrap, cap, sugBtn, assignRow);
      } else {
        card.append(wrap, cap, assignRow);
      }
      grid.append(card);
    }
    content.append(grid);
  };

  const renderSelectedView = () => {
    const ids = opts.selectedIds();
    toolbar.append(
      el(
        "span",
        "kr-faces-toolbar-title",
        t("faces.selectedPhotoCount", { n: ids.length }),
      ),
      el("span", "kr-faces-stats", t("faces.selectedHint")),
    );
    if (ids.length === 0) {
      content.append(el("div", "kr-faces-empty", t("faces.noSelection")));
      return;
    }
    const grid = el("div", "kr-faces-grid");
    for (const fid of ids) {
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
      wrap.addEventListener("click", () => {
        void openTagger(fid);
      });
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

      const tagBtn = el("button", "kr-faces-btn", t("faces.tagBtn"));
      tagBtn.type = "button";
      tagBtn.addEventListener("click", () => {
        void openTagger(fid);
      });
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

    toolbar.append(
      el("span", "kr-faces-toolbar-title", t("faces.taggerTitle")),
      el("span", "kr-faces-stats", t("faces.drawHint")),
    );
    if (selIds.length > 1 && selIdx >= 0) {
      const prevBtn = el("button", "kr-faces-btn", t("faces.prevPhoto"));
      prevBtn.type = "button";
      prevBtn.disabled = selIdx <= 0;
      prevBtn.addEventListener("click", () => {
        if (selIdx > 0) void openTagger(selIds[selIdx - 1]);
      });
      const idxEl = el("span", "kr-faces-badge", `${selIdx + 1}/${selIds.length}`);
      const nextBtn = el("button", "kr-faces-btn", t("faces.nextPhoto"));
      nextBtn.type = "button";
      nextBtn.disabled = selIdx >= selIds.length - 1;
      nextBtn.addEventListener("click", () => {
        if (selIdx < selIds.length - 1) void openTagger(selIds[selIdx + 1]);
      });
      toolbar.append(prevBtn, idxEl, nextBtn);
    }
    const expOneBtn = el("button", "kr-faces-btn", t("faces.exportPhotoXmp"));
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
    const openBtn = el("button", "kr-faces-btn", t("faces.openInEditor"));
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

    for (const reg of taggerRegions) {
      const box = el(
        "div",
        `kr-faces-stage-box${selectedRegionId === reg.id ? " selected" : ""}`,
      );
      box.style.left = `${(reg.x - reg.w / 2) * 100}%`;
      box.style.top = `${(reg.y - reg.h / 2) * 100}%`;
      box.style.width = `${reg.w * 100}%`;
      box.style.height = `${reg.h * 100}%`;
      const lbl = el(
        "span",
        "kr-faces-stage-label",
        reg.personName ?? (reg.label || t("faces.unassignedShort")),
      );
      box.append(lbl);
      box.addEventListener("pointerdown", (e) => e.stopPropagation());
      box.addEventListener("click", (e) => {
        e.stopPropagation();
        selectedRegionId = reg.id;
        renderMain();
      });
      stage.append(box);
    }

    // Dra rektangel for å legge til ny ansiktsregion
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
      const left = Math.min(dragStart.x, cx);
      const top = Math.min(dragStart.y, cy);
      const w = Math.abs(cx - dragStart.x);
      const h = Math.abs(cy - dragStart.y);
      draftEl.style.left = `${left * 100}%`;
      draftEl.style.top = `${top * 100}%`;
      draftEl.style.width = `${w * 100}%`;
      draftEl.style.height = `${h * 100}%`;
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
      const centerX = left + w / 2;
      const centerY = top + h / 2;
      try {
        const added = await facesAddRegion({
          fileId,
          x: centerX,
          y: centerY,
          w,
          h,
        });
        selectedRegionId = added.id;
        await refreshAll();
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
        const item = el("div", "kr-faces-region-item");
        const input = el("input", "kr-faces-input");
        input.type = "text";
        input.value = reg.personName ?? reg.label;
        input.placeholder = t("faces.namePlaceholder");
        input.setAttribute("list", peopleListId);

        const btnRow = el("div", "kr-faces-card-assign");
        const saveBtn = el("button", "kr-faces-btn primary", t("faces.save"));
        saveBtn.type = "button";
        const delBtn = el("button", "kr-faces-btn danger", t("faces.removeRegion"));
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
    const ids = opts.selectedIds().slice(0, 80);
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
        limit: 300,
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
      if (scope === "selected") mode = "selected";
      else if (totalAdded > 0) mode = "unassigned";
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

  tagSelectedBtn.addEventListener("click", () => {
    const ids = opts.selectedIds();
    if (ids.length === 0) {
      setStatus(t("faces.noSelection"));
      return;
    }
    void openTagger(ids[0]);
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

  closeBtn.addEventListener("click", () => dlg.close());
  dlg.addEventListener("close", () => {
    cancelDetect = true;
    activeFacesDlg = null;
    dlg.remove();
  });

  dlg.showModal();
  void refreshAll();
}
