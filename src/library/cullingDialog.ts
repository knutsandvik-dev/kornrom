// Culling-dialog: burst-serier, perceptual dHash-duplikater og Laplacian skarphetsscore.
import { api, cullingAnalyzeFiles, thumbUrl, type CullingAnalysisResult, type FileEntry } from "../api";
import { t } from "../i18n";
import {
  HighResPreviewCache,
  applyStatusPill,
  createStatusPill,
} from "./highResPreview";
import {
  canOpenHubPair,
  canOpenHubReview,
  createReviewCullBar,
  openHubPair,
  openHubReview,
  registerCullOpener,
  type ReviewCullSwitchers,
} from "./reviewCullHub";
import "./cullingDialog.css";

export interface CullingDialogHost {
  files(): FileEntry[];
  updated(file: FileEntry): void;
  compare(first: FileEntry, second: FileEntry): void;
  status(msg: string, isError?: boolean): void;
  onReviewFile?: (file: FileEntry) => void;
  switchers?: ReviewCullSwitchers;
}

registerCullOpener((host) => {
  void openCullingDialog(host);
});

export async function openCullingDialog(host: CullingDialogHost): Promise<void> {
  const files = host.files();
  if (!files.length) {
    host.status(t("cull.empty"), true);
    return;
  }
  const byId = new Map<number, FileEntry>(files.map((f) => [f.id, f]));

  const dlg = document.createElement("dialog");
  dlg.className = "kr-cull-dlg";
  dlg.setAttribute("aria-label", t("cull.title"));

  const highRes = new HighResPreviewCache();
  let loupeAbort: AbortController | null = null;
  let loupeOverlay: HTMLElement | null = null;

  const closeLoupe = (): void => {
    loupeAbort?.abort();
    loupeAbort = null;
    if (loupeOverlay) {
      const cvs = loupeOverlay.querySelector<HTMLCanvasElement>("canvas");
      if (cvs) {
        cvs.width = 0;
        cvs.height = 0;
      }
      loupeOverlay.remove();
      loupeOverlay = null;
    }
  };

  const reviewFile = (f: FileEntry): void => {
    if (host.onReviewFile) {
      dlg.close();
      host.onReviewFile(f);
      return;
    }
    if (canOpenHubReview()) {
      dlg.close();
      openHubReview(f);
    }
  };

  const hasReviewAction = Boolean(host.onReviewFile) || canOpenHubReview();

  const head = document.createElement("div");
  head.className = "kr-cull-head";
  const h2 = document.createElement("h3");
  h2.textContent = t("cull.title");
  const summary = document.createElement("span");
  summary.className = "kr-cull-summary";
  summary.textContent = t("cull.analyzing", { n: files.length });

  const resolvedSwitchers: ReviewCullSwitchers = host.switchers ?? {
    cull: () => {},
    ...(hasReviewAction
      ? {
          review: () => {
            const first = files[0];
            if (first) reviewFile(first);
          },
        }
      : {}),
    ...(files.length >= 2
      ? {
          compare: () => {
            const a = files[0];
            const b = files[1];
            if (a && b) {
              dlg.close();
              host.compare(a, b);
            }
          },
        }
      : {}),
    ...(canOpenHubPair()
      ? {
          pair: () => {
            dlg.close();
            openHubPair(files[0]);
          },
        }
      : {}),
  };
  const hubBar = createReviewCullBar("cull", resolvedSwitchers);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "small";
  closeBtn.textContent = t("lay.close");
  closeBtn.addEventListener("click", () => dlg.close());
  head.append(h2, hubBar, summary, closeBtn);

  const tabs = document.createElement("div");
  tabs.className = "kr-cull-tabs";
  type CullTab = "bursts" | "dups" | "sharp";
  let activeTab: CullTab = "bursts";
  const tabBtns = new Map<CullTab, HTMLButtonElement>();
  const body = document.createElement("div");
  body.className = "kr-cull-body";

  let result: CullingAnalysisResult | null = null;
  let scoreMap = new Map<number, number>();

  const openLoupe = (f: FileEntry, peerFile?: FileEntry): void => {
    closeLoupe();
    const overlay = document.createElement("div");
    overlay.className = "kr-cull-loupe";
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-label", f.fileName);

    const panel = document.createElement("div");
    panel.className = "kr-cull-loupe-panel";

    const bar = document.createElement("div");
    bar.className = "kr-cull-loupe-bar";
    const title = document.createElement("strong");
    title.textContent = f.fileName;
    const sc = scoreMap.get(f.id);
    if (sc !== undefined) {
      const scBadge = document.createElement("span");
      scBadge.className = "kr-cull-badge";
      scBadge.textContent = t("rev.sharpness", { s: Math.round(sc) });
      bar.append(title, scBadge);
    } else {
      bar.append(title);
    }

    if (hasReviewAction) {
      const revBtn = document.createElement("button");
      revBtn.type = "button";
      revBtn.className = "small";
      revBtn.textContent = t("cull.reviewOne");
      revBtn.addEventListener("click", () => {
        closeLoupe();
        reviewFile(f);
      });
      bar.append(revBtn);
    }

    if (peerFile && peerFile.id !== f.id) {
      const cmpBtn = document.createElement("button");
      cmpBtn.type = "button";
      cmpBtn.className = "small";
      cmpBtn.textContent = t("cull.compare");
      cmpBtn.addEventListener("click", () => {
        closeLoupe();
        dlg.close();
        host.compare(f, peerFile);
      });
      bar.append(cmpBtn);
    }

    const closeLoupeBtn = document.createElement("button");
    closeLoupeBtn.type = "button";
    closeLoupeBtn.className = "small";
    closeLoupeBtn.textContent = t("cull.loupeClose");
    closeLoupeBtn.addEventListener("click", closeLoupe);
    bar.append(closeLoupeBtn);

    const stage = document.createElement("div");
    stage.className = "kr-cull-loupe-stage";
    const img = document.createElement("img");
    img.src = thumbUrl(f);
    img.alt = f.fileName;
    const canvas = document.createElement("canvas");
    canvas.hidden = true;
    canvas.setAttribute("aria-label", f.fileName);
    const pill = createStatusPill();
    stage.append(img, canvas, pill);

    panel.append(bar, stage);
    overlay.append(panel);
    overlay.addEventListener("click", (ev) => {
      if (ev.target === overlay) closeLoupe();
    });
    dlg.append(overlay);
    loupeOverlay = overlay;

    const cached = highRes.getCached(f.id);
    if (cached) {
      const ctx = canvas.getContext("2d");
      if (ctx) {
        canvas.width = cached.width;
        canvas.height = cached.height;
        ctx.drawImage(cached.bitmap, 0, 0);
        canvas.hidden = false;
        img.hidden = true;
      }
      applyStatusPill(pill, "hd", Math.max(cached.width, cached.height));
      return;
    }

    loupeAbort = new AbortController();
    const signal = loupeAbort.signal;
    applyStatusPill(pill, "loading");
    void highRes.load(f, signal).then((entry) => {
      if (signal.aborted || !dlg.open || loupeOverlay !== overlay) return;
      if (!entry) {
        applyStatusPill(pill, "thumb");
        return;
      }
      const ctx = canvas.getContext("2d");
      if (ctx) {
        canvas.width = entry.width;
        canvas.height = entry.height;
        ctx.drawImage(entry.bitmap, 0, 0);
        canvas.hidden = false;
        img.hidden = true;
      }
      applyStatusPill(pill, "hd", Math.max(entry.width, entry.height));
    });
  };

  const makeThumb = (
    f: FileEntry,
    badgeText?: string,
    isBest = false,
    peerFile?: FileEntry,
  ): HTMLElement => {
    const card = document.createElement("div");
    card.className = `kr-cull-card${isBest ? " is-best" : ""}`;
    const img = document.createElement("img");
    img.src = thumbUrl(f);
    img.alt = f.fileName;
    img.loading = "lazy";
    img.title = t("cull.inspectTip");
    img.addEventListener("click", () => openLoupe(f, peerFile));

    const meta = document.createElement("div");
    meta.className = "kr-cull-meta";
    const nm = document.createElement("span");
    nm.textContent = f.fileName;
    nm.title = f.fileName;
    meta.append(nm);
    if (badgeText) {
      const b = document.createElement("span");
      b.className = `kr-cull-badge${isBest ? " is-best" : ""}`;
      b.textContent = badgeText;
      meta.append(b);
    }

    const actions = document.createElement("div");
    actions.className = "kr-cull-card-actions";
    const loupeBtn = document.createElement("button");
    loupeBtn.type = "button";
    loupeBtn.className = "small kr-cull-loupe-btn";
    loupeBtn.textContent = t("cull.inspect2048");
    loupeBtn.title = t("cull.inspectTip");
    loupeBtn.addEventListener("click", () => openLoupe(f, peerFile));
    actions.append(loupeBtn);

    if (hasReviewAction) {
      const revBtn = document.createElement("button");
      revBtn.type = "button";
      revBtn.className = "small kr-cull-review-btn";
      revBtn.textContent = t("cull.reviewOne");
      revBtn.title = t("cull.reviewOneTip");
      revBtn.addEventListener("click", () => reviewFile(f));
      actions.append(revBtn);
    }

    if (peerFile && peerFile.id !== f.id) {
      const cmpCardBtn = document.createElement("button");
      cmpCardBtn.type = "button";
      cmpCardBtn.className = "small kr-cull-compare-btn";
      cmpCardBtn.textContent = t("cull.compare");
      cmpCardBtn.title = t("cull.compareOneTip");
      cmpCardBtn.addEventListener("click", () => {
        dlg.close();
        host.compare(f, peerFile);
      });
      actions.append(cmpCardBtn);
    }

    card.append(img, meta, actions);
    return card;
  };

  const render = (): void => {
    for (const [k, btn] of tabBtns) {
      btn.setAttribute("aria-pressed", String(k === activeTab));
      btn.classList.toggle("is-active", k === activeTab);
    }
    if (!result) return;
    if (activeTab === "bursts") {
      if (!result.bursts.length) {
        const p = document.createElement("p");
        p.className = "kr-cull-note";
        p.textContent = t("cull.noBursts");
        body.replaceChildren(p);
        return;
      }
      body.replaceChildren(
        ...result.bursts.map((g) => {
          const sec = document.createElement("div");
          sec.className = "kr-cull-group";
          const gh = document.createElement("div");
          gh.className = "kr-cull-group-head";
          const gt = document.createElement("strong");
          gt.textContent = t("cull.burstLabel", { n: g.fileIds.length, s: g.spanSeconds });
          const pickBest = document.createElement("button");
          pickBest.type = "button";
          pickBest.className = "small";
          pickBest.textContent = t("cull.pickSharpest");
          pickBest.addEventListener("click", async () => {
            const best = byId.get(g.sharpestId);
            if (!best) return;
            try {
              const res = await api.setFileMarks([best.id], { flag: 1 });
              const saved = res.files.find((x) => x.id === best.id);
              if (saved) {
                best.flag = saved.flag;
                host.updated(best);
              }
              host.status(t("cull.pickedOk", { name: best.fileName }));
            } catch (err) {
              host.status(String(err), true);
            }
          });
          gh.append(gt, pickBest);
          if (g.fileIds.length >= 2) {
            const cmpBtn = document.createElement("button");
            cmpBtn.type = "button";
            cmpBtn.className = "small";
            cmpBtn.textContent = t("cull.compare");
            cmpBtn.addEventListener("click", () => {
              const a = byId.get(g.fileIds[0]!);
              const b = byId.get(g.fileIds[1]!);
              if (a && b) {
                dlg.close();
                host.compare(a, b);
              }
            });
            gh.append(cmpBtn);
          }
          const strip = document.createElement("div");
          strip.className = "kr-cull-strip";
          const sharpestFile = byId.get(g.sharpestId);
          for (let idx = 0; idx < g.fileIds.length; idx++) {
            const id = g.fileIds[idx]!;
            const f = byId.get(id);
            if (!f) continue;
            const sc = scoreMap.get(id);
            const isBest = id === g.sharpestId;
            const fallbackPeer = g.fileIds.length >= 2 ? byId.get(g.fileIds[idx === 0 ? 1 : 0]!) : undefined;
            const peer = sharpestFile && sharpestFile.id !== f.id ? sharpestFile : fallbackPeer;
            const badge = sc !== undefined ? `${isBest ? "★ " : ""}${Math.round(sc)}` : isBest ? "★" : undefined;
            strip.append(makeThumb(f, badge, isBest, peer));
          }
          sec.append(gh, strip);
          return sec;
        }),
      );
    } else if (activeTab === "dups") {
      if (!result.duplicates.length) {
        const p = document.createElement("p");
        p.className = "kr-cull-note";
        p.textContent = t("cull.noDups");
        body.replaceChildren(p);
        return;
      }
      body.replaceChildren(
        ...result.duplicates.map((g) => {
          const sec = document.createElement("div");
          sec.className = "kr-cull-group";
          const gh = document.createElement("div");
          gh.className = "kr-cull-group-head";
          const gt = document.createElement("strong");
          gt.textContent = t("cull.dupLabel", { n: g.fileIds.length, d: g.maxDistance });
          gh.append(gt);
          if (g.fileIds.length >= 2) {
            const cmpBtn = document.createElement("button");
            cmpBtn.type = "button";
            cmpBtn.className = "small";
            cmpBtn.textContent = t("cull.compare");
            cmpBtn.addEventListener("click", () => {
              const a = byId.get(g.fileIds[0]!);
              const b = byId.get(g.fileIds[1]!);
              if (a && b) {
                dlg.close();
                host.compare(a, b);
              }
            });
            gh.append(cmpBtn);
          }
          const strip = document.createElement("div");
          strip.className = "kr-cull-strip";
          for (let idx = 0; idx < g.fileIds.length; idx++) {
            const id = g.fileIds[idx]!;
            const f = byId.get(id);
            if (!f) continue;
            const sc = scoreMap.get(id);
            const peer = g.fileIds.length >= 2 ? byId.get(g.fileIds[idx === 0 ? 1 : 0]!) : undefined;
            strip.append(makeThumb(f, sc !== undefined ? `${Math.round(sc)}` : undefined, false, peer));
          }
          sec.append(gh, strip);
          return sec;
        }),
      );
    } else {
      const ranked = [...result.scores].sort((a, b) => b.sharpness - a.sharpness);
      const grid = document.createElement("div");
      grid.className = "kr-cull-strip";
      const topFile = ranked[0] ? byId.get(ranked[0].fileId) : undefined;
      for (let idx = 0; idx < Math.min(120, ranked.length); idx++) {
        const s = ranked[idx]!;
        const f = byId.get(s.fileId);
        if (!f) continue;
        const nextFile = ranked[idx + 1] ? byId.get(ranked[idx + 1]!.fileId) : undefined;
        const peer = topFile && topFile.id !== f.id ? topFile : nextFile;
        grid.append(makeThumb(f, `${Math.round(s.sharpness)}/100`, s.sharpness >= 70, peer));
      }
      body.replaceChildren(grid);
    }
  };

  for (const [id, key] of [
    ["bursts", "cull.tab.bursts"],
    ["dups", "cull.tab.dups"],
    ["sharp", "cull.tab.sharp"],
  ] as const) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "small";
    b.textContent = t(key);
    b.addEventListener("click", () => {
      activeTab = id;
      render();
    });
    tabBtns.set(id, b);
    tabs.append(b);
  }

  dlg.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape" && loupeOverlay) {
      ev.preventDefault();
      ev.stopPropagation();
      closeLoupe();
    }
  });
  dlg.addEventListener(
    "close",
    () => {
      closeLoupe();
      highRes.dispose();
      dlg.remove();
    },
    { once: true },
  );

  const prog = document.createElement("progress");
  prog.style.width = "100%";
  prog.style.margin = "4px 0 8px";
  dlg.append(head, tabs, prog, body);
  dlg.setAttribute("aria-busy", "true");
  document.body.append(dlg);
  dlg.showModal();

  try {
    result = await cullingAnalyzeFiles(files.map((f) => f.id), 2, 6);
    if (!dlg.open) return;
    scoreMap = new Map(result.scores.map((s) => [s.fileId, s.sharpness]));
    summary.textContent = t("cull.summary", {
      b: result.bursts.length,
      d: result.duplicates.length,
      n: result.scores.length,
    });
    render();
  } catch (err) {
    if (!dlg.open) return;
    summary.textContent = String(err);
    summary.classList.add("is-error");
  } finally {
    prog.remove();
    dlg.removeAttribute("aria-busy");
  }
}
