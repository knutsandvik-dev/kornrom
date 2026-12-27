// Culling-dialog: burst-serier, perceptual dHash-duplikater og Laplacian skarphetsscore.
import { api, cullingAnalyzeFiles, thumbUrl, type CullingAnalysisResult, type FileEntry } from "../api";
import { t } from "../i18n";
import "./cullingDialog.css";

export interface CullingDialogHost {
  files(): FileEntry[];
  updated(file: FileEntry): void;
  compare(first: FileEntry, second: FileEntry): void;
  status(msg: string, isError?: boolean): void;
}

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

  const head = document.createElement("div");
  head.className = "kr-cull-head";
  const h2 = document.createElement("h3");
  h2.textContent = t("cull.title");
  const summary = document.createElement("span");
  summary.className = "kr-cull-summary";
  summary.textContent = t("cull.analyzing", { n: files.length });
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "small";
  closeBtn.textContent = t("lay.close");
  closeBtn.addEventListener("click", () => dlg.close());
  head.append(h2, summary, closeBtn);

  const tabs = document.createElement("div");
  tabs.className = "kr-cull-tabs";
  type CullTab = "bursts" | "dups" | "sharp";
  let activeTab: CullTab = "bursts";
  const tabBtns = new Map<CullTab, HTMLButtonElement>();
  const body = document.createElement("div");
  body.className = "kr-cull-body";

  let result: CullingAnalysisResult | null = null;
  let scoreMap = new Map<number, number>();

  const makeThumb = (f: FileEntry, badgeText?: string, isBest = false): HTMLElement => {
    const card = document.createElement("div");
    card.className = `kr-cull-card${isBest ? " is-best" : ""}`;
    const img = document.createElement("img");
    img.src = thumbUrl(f);
    img.alt = f.fileName;
    img.loading = "lazy";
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
    card.append(img, meta);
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
          for (const id of g.fileIds) {
            const f = byId.get(id);
            if (!f) continue;
            const sc = scoreMap.get(id);
            const isBest = id === g.sharpestId;
            const badge = sc !== undefined ? `${isBest ? "★ " : ""}${Math.round(sc)}` : isBest ? "★" : undefined;
            strip.append(makeThumb(f, badge, isBest));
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
          for (const id of g.fileIds) {
            const f = byId.get(id);
            if (!f) continue;
            const sc = scoreMap.get(id);
            strip.append(makeThumb(f, sc !== undefined ? `${Math.round(sc)}` : undefined));
          }
          sec.append(gh, strip);
          return sec;
        }),
      );
    } else {
      const ranked = [...result.scores].sort((a, b) => b.sharpness - a.sharpness);
      const grid = document.createElement("div");
      grid.className = "kr-cull-strip";
      for (const s of ranked.slice(0, 120)) {
        const f = byId.get(s.fileId);
        if (f) grid.append(makeThumb(f, `${Math.round(s.sharpness)}/100`, s.sharpness >= 70));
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

  dlg.addEventListener("close", () => dlg.remove(), { once: true });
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
