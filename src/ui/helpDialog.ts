// Rich, searchable Help, About & Sortable Feedback module for Skimre.
import "./helpDialog.css";
import { api, getReleaseDownloads, getUsageStats, openBackupFolder, openDataFolder, openDocsUrl, openFeedbackGithubIssue, openFeedbackMailto, openReleaseUrl, type ReleaseDownloadSummary, type StatEntry, type UsageStats } from "../api";
import { t, getLocale, type I18nKey } from "../i18n";
import { registerHelpDialog, requestOpenOnboardingTour } from "./tourBus";
import { openShortcutHelp } from "./shortcutHelp";
import { dismissUpdateTag, getCachedUpdate, getUpdateError, isCheckingUpdates, onUpdateStateChange, runUpdateCheck } from "./updateNotifier";
import { BUNDLED_TEST_SAMPLES, TEST_SAMPLE_CATEGORIES, type TestSampleCategory } from "../negative/testSamplesCatalog";

interface HelpSection {
  id: string;
  labelKey: I18nKey;
  bodyKey: I18nKey;
  tipKey?: I18nKey;
  docSlug?: string;
  kind?: "normal" | "about" | "stats" | "feedback";
  sepBefore?: boolean;
}

const SECTIONS: HelpSection[] = [
  { id: "start", labelKey: "help.tab.start", bodyKey: "help.start.body", tipKey: "help.start.tip", docSlug: "getting-started/" },
  { id: "library", labelKey: "help.tab.library", bodyKey: "help.library.body", docSlug: "photo-library/" },
  { id: "lightroom", labelKey: "help.tab.lightroom", bodyKey: "help.lightroom.body", tipKey: "help.lightroom.tip", docSlug: "photo-library/" },
  { id: "develop", labelKey: "help.tab.develop", bodyKey: "help.develop.body", docSlug: "raw-editing/" },
  { id: "negative", labelKey: "help.tab.negative", bodyKey: "help.negative.body", docSlug: "negative-conversion/" },
  { id: "layout", labelKey: "help.tab.layout", bodyKey: "help.layout.body", docSlug: "" },
  { id: "export", labelKey: "help.tab.export", bodyKey: "help.export.body", docSlug: "export/" },
  { id: "safety", labelKey: "help.tab.safety", bodyKey: "help.safety.body", docSlug: "troubleshooting/" },
  { id: "about", labelKey: "help.tab.about", bodyKey: "help.about.moreBody", kind: "about", sepBefore: true },
  { id: "stats", labelKey: "help.tab.stats", bodyKey: "help.stats.intro", kind: "stats" },
  { id: "feedback", labelKey: "help.fb.btn", bodyKey: "help.fb.intro", kind: "feedback" },
];

function buildDocsUrl(slug: string): string {
  const loc = getLocale();
  const prefix = loc === "nb" ? "/no/docs/" : loc === "se" ? "/se/docs/" : "/docs/";
  return `https://skimre.photo${prefix}${slug}`;
}

const FEEDBACK_EMAIL = "knut@sandvik.bz";
const GITHUB_ISSUES_URL = "https://github.com/knutsandvik-dev/kornrom/issues/new";
const FEEDBACK_LABELS: Record<string, string> = {
  Bug: "bug",
  Feature: "enhancement",
  Layout: "layout",
  Negative: "negative",
  Translation: "translation",
  Other: "feedback",
};
const FEEDBACK_CATS: Array<{ code: string; labelKey: I18nKey }> = [
  { code: "Bug", labelKey: "help.fb.catBug" },
  { code: "Feature", labelKey: "help.fb.catFeature" },
  { code: "Layout", labelKey: "help.fb.catLayout" },
  { code: "Negative", labelKey: "help.fb.catNegative" },
  { code: "Translation", labelKey: "help.fb.catI18n" },
  { code: "Other", labelKey: "help.fb.catOther" },
];

let activeDialog: HTMLDialogElement | null = null;

/** Turns multi-line help text (with optional `• Title: body` bullets) into crisp darkroom cards. */
function renderFormattedBody(text: string): HTMLElement {
  const frag = document.createElement("div");
  const lines = text.split("\n");
  let cards: HTMLElement | null = null;

  for (const raw of lines) {
    const line = raw.trim();
    if (!line) {
      cards = null;
      continue;
    }
    if (line.startsWith("• ")) {
      if (!cards) {
        cards = document.createElement("div");
        cards.className = "kr-help-cards";
        frag.append(cards);
      }
      const card = document.createElement("div");
      card.className = "kr-help-card";
      const content = line.slice(2);
      const colonIdx = content.indexOf(":");
      if (colonIdx > 0 && colonIdx < 36) {
        const strong = document.createElement("strong");
        strong.textContent = content.slice(0, colonIdx + 1);
        card.append(strong, document.createTextNode(content.slice(colonIdx + 1)));
      } else {
        card.textContent = content;
      }
      cards.append(card);
    } else {
      cards = null;
      const p = document.createElement("p");
      p.textContent = line;
      frag.append(p);
    }
  }
  return frag;
}

export function openHelpDialog(initialSection = "start"): void {
  if (activeDialog?.open) {
    activeDialog.close();
  }

  let currentId = initialSection;
  let query = "";
  let appVer = "";
  let appBuildSha = "";
  let appBuildDate = "";
  let appOs = "linux";
  let appLibraw = "";

  const dlg = document.createElement("dialog");
  dlg.className = "kr-help-dlg";
  dlg.setAttribute("aria-label", t("help.title"));

  const head = document.createElement("div");
  head.className = "kr-help-head";
  const headLeft = document.createElement("div");
  headLeft.className = "kr-help-head-left";
  const title = document.createElement("h2");
  title.textContent = t("help.title");
  const verBadge = document.createElement("span");
  verBadge.className = "kr-help-ver-badge";
  const syncVerBadge = (): void => {
    verBadge.textContent = appBuildSha ? `v${appVer} · ${appBuildSha}` : `v${appVer}`;
    verBadge.title = appBuildDate ? `${t("help.buildLbl")} ${appBuildSha} · ${appBuildDate}` : verBadge.textContent;
  };
  syncVerBadge();
  headLeft.append(title, verBadge);
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "kr-help-btn";
  closeBtn.textContent = t("help.close");
  closeBtn.addEventListener("click", () => dlg.close());
  head.append(headLeft, closeBtn);

  const searchRow = document.createElement("div");
  searchRow.className = "kr-help-search-row";
  const search = document.createElement("input");
  search.type = "search";
  search.className = "kr-help-search";
  search.placeholder = t("help.searchPlaceholder");
  const tourBtn = document.createElement("button");
  tourBtn.type = "button";
  tourBtn.className = "kr-help-btn";
  tourBtn.textContent = t("help.openTour");
  tourBtn.addEventListener("click", () => {
    dlg.close();
    requestOpenOnboardingTour(() => openHelpDialog());
  });
  const shortcutBtn = document.createElement("button");
  shortcutBtn.type = "button";
  shortcutBtn.className = "kr-help-btn";
  shortcutBtn.textContent = t("help.openShortcuts");
  shortcutBtn.addEventListener("click", () => openShortcutHelp());
  const aboutJumpBtn = document.createElement("button");
  aboutJumpBtn.type = "button";
  aboutJumpBtn.className = "kr-help-btn";
  aboutJumpBtn.textContent = t("help.tab.about");
  aboutJumpBtn.addEventListener("click", () => {
    currentId = "about";
    query = "";
    search.value = "";
    render();
  });
  const fbJumpBtn = document.createElement("button");
  fbJumpBtn.type = "button";
  fbJumpBtn.className = "kr-help-btn primary";
  fbJumpBtn.textContent = t("help.fb.btn");
  fbJumpBtn.addEventListener("click", () => {
    currentId = "feedback";
    query = "";
    search.value = "";
    render();
  });
  searchRow.append(search, tourBtn, shortcutBtn, aboutJumpBtn, fbJumpBtn);

  const layout = document.createElement("div");
  layout.className = "kr-help-layout";
  const nav = document.createElement("nav");
  nav.className = "kr-help-nav";
  nav.setAttribute("role", "tablist");
  const content = document.createElement("div");
  content.className = "kr-help-content";

  const tabButtons = SECTIONS.map((sec) => {
    if (sec.sepBefore) {
      const sep = document.createElement("div");
      sep.className = "kr-help-tab-sep";
      nav.append(sep);
    }
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kr-help-tab";
    b.setAttribute("role", "tab");
    b.textContent = t(sec.labelKey);
    b.addEventListener("click", () => {
      currentId = sec.id;
      query = "";
      search.value = "";
      render();
    });
    nav.append(b);
    return { id: sec.id, el: b };
  });

  const openMail = (url: string, statusEl?: HTMLElement): void => {
    void openFeedbackMailto(url)
      .then(() => {
        if (statusEl) {
          statusEl.classList.remove("is-err");
          statusEl.textContent = `Åpner e-postklienten til ${FEEDBACK_EMAIL}…`;
        }
      })
      .catch((err) => {
        if (statusEl) {
          statusEl.classList.add("is-err");
          statusEl.textContent = `${String(err)} — bruk «${t("help.fb.copy")}».`;
        }
      });
  };

  const renderFeedback = (): HTMLElement => {
    const sec = document.createElement("section");
    sec.className = "kr-help-section";
    const h = document.createElement("h3");
    h.textContent = t("help.fb.title");
    const intro = document.createElement("p");
    intro.textContent = t("help.fb.intro");

    const fbBox = document.createElement("div");
    fbBox.className = "kr-help-feedback";

    const fbRow = document.createElement("div");
    fbRow.className = "kr-help-fb-row";
    const catSel = document.createElement("select");
    for (const c of FEEDBACK_CATS) catSel.append(new Option(t(c.labelKey), c.code));
    const subjIn = document.createElement("input");
    subjIn.type = "text";
    subjIn.placeholder = t("help.fb.subjectPh");
    fbRow.append(catSel, subjIn);

    const msgIn = document.createElement("textarea");
    msgIn.placeholder = t("help.fb.bodyPh");

    const subjPreview = document.createElement("div");
    subjPreview.className = "kr-help-fb-subj";

    const statusLine = document.createElement("p");
    statusLine.className = "kr-help-fb-status";

    const buildMailParts = (): { subject: string; body: string } => {
      const cat = catSel.value || "Other";
      const summary = subjIn.value.trim() || t("help.fb.defaultSummary");
      const subject = `[Skimre v${appVer}][${cat}][${appOs}] ${summary}`;
      const diag = [
        "---",
        `App: Skimre v${appVer}${appBuildSha ? ` (build ${appBuildSha})` : ""}`,
        `OS: ${appOs}`,
        appLibraw ? `LibRaw: ${appLibraw}` : "",
        `Language: ${getLocale()}`,
        `Category: ${cat}`,
      ].filter(Boolean).join("\n");
      const body = `${msgIn.value.trim()}\n\n${diag}`;
      return { subject, body };
    };

    const syncPreview = (): void => {
      const { subject } = buildMailParts();
      subjPreview.textContent = `${t("help.fb.subjectLbl")} ${subject}`;
    };
    catSel.addEventListener("change", syncPreview);
    subjIn.addEventListener("input", syncPreview);
    syncPreview();

    const fbBtns = document.createElement("div");
    fbBtns.className = "kr-help-about-btns";
    const sendBtn = document.createElement("button");
    sendBtn.type = "button";
    sendBtn.className = "kr-help-btn primary";
    sendBtn.textContent = t("help.fb.send");
    sendBtn.addEventListener("click", () => {
      const { subject, body } = buildMailParts();
      const url = `mailto:${FEEDBACK_EMAIL}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
      openMail(url, statusLine);
    });
    const ghBtn = document.createElement("button");
    ghBtn.type = "button";
    ghBtn.className = "kr-help-btn";
    ghBtn.textContent = t("help.fb.sendGithub");
    ghBtn.addEventListener("click", () => {
      const cat = catSel.value || "Other";
      const label = FEEDBACK_LABELS[cat] ?? "feedback";
      const { subject, body } = buildMailParts();
      const buildGhUrl = (b: string): string =>
        `${GITHUB_ISSUES_URL}?title=${encodeURIComponent(subject)}&labels=${encodeURIComponent(label)}&body=${encodeURIComponent(b)}`;
      let url = buildGhUrl(body);
      let truncated = false;
      if (url.length > 3950) {
        truncated = true;
        let lo = 0;
        let hi = body.length;
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2);
          if (buildGhUrl(`${body.slice(0, mid)}\n…`).length <= 3950) lo = mid;
          else hi = mid - 1;
        }
        url = buildGhUrl(`${body.slice(0, lo)}\n…`);
      }
      void openFeedbackGithubIssue(url)
        .then(() => {
          statusLine.classList.remove("is-err");
          statusLine.textContent = truncated
            ? `${t("help.fb.githubOpened")} ${t("help.fb.githubTruncated")}`
            : t("help.fb.githubOpened");
        })
        .catch((err) => {
          statusLine.classList.add("is-err");
          statusLine.textContent = `${String(err)} — bruk «${t("help.fb.copy")}».`;
        });
    });
    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "kr-help-btn";
    copyBtn.textContent = t("help.fb.copy");
    copyBtn.addEventListener("click", () => {
      const { subject, body } = buildMailParts();
      const txt = `To: ${FEEDBACK_EMAIL}\nSubject: ${subject}\n\n${body}`;
      void navigator.clipboard?.writeText(txt).then(() => {
        copyBtn.textContent = t("help.fb.copied");
        statusLine.classList.remove("is-err");
        statusLine.textContent = `${t("help.fb.copied")} (${FEEDBACK_EMAIL})`;
        window.setTimeout(() => { copyBtn.textContent = t("help.fb.copy"); }, 1800);
      }).catch(() => {});
    });
    fbBtns.append(sendBtn, ghBtn, copyBtn);

    const toLine = document.createElement("p");
    toLine.className = "kr-help-about-ver";
    toLine.append(document.createTextNode(`${t("help.about.authorLine")} `));
    const link = document.createElement("a");
    link.className = "kr-help-contact-link";
    link.href = `mailto:${FEEDBACK_EMAIL}`;
    link.textContent = FEEDBACK_EMAIL;
    link.addEventListener("click", (ev) => {
      ev.preventDefault();
      openMail(`mailto:${FEEDBACK_EMAIL}`, statusLine);
    });
    toLine.append(link);

    fbBox.append(fbRow, msgIn, subjPreview, fbBtns, statusLine);
    sec.append(h, intro, fbBox, toLine);
    return sec;
  };

  const renderAbout = (): HTMLElement => {
    const wrap = document.createElement("div");
    wrap.className = "kr-help-about";

    const hero = document.createElement("div");
    hero.className = "kr-help-about-hero";
    const logo = document.createElement("img");
    logo.src = "/skimre-logo.jpg";
    logo.alt = "SKIMRE";
    const tag = document.createElement("div");
    tag.className = "kr-help-about-tag";
    tag.textContent = t("help.about.tagline");
    const ver = document.createElement("div");
    ver.className = "kr-help-about-ver";
    const buildPart = appBuildSha
      ? ` · ${t("help.buildLbl")} ${appBuildSha}${appBuildDate ? ` (${appBuildDate})` : ""}`
      : "";
    ver.textContent = `Skimre v${appVer}${buildPart} · ${appOs}${appLibraw ? ` · LibRaw ${appLibraw}` : ""}`;
    hero.append(logo, tag, ver);

    const updCard = document.createElement("div");
    const updState = getCachedUpdate();
    const updErr = getUpdateError();
    const updChecking = isCheckingUpdates();
    const hasUpdate = Boolean(updState?.updateAvailable);
    updCard.className = `kr-update-card${hasUpdate ? " is-available" : ""}`;
    const updHead = document.createElement("div");
    updHead.className = "kr-update-card-head";
    const updTitle = document.createElement("div");
    updTitle.className = "kr-update-card-title";
    if (updChecking) {
      updTitle.textContent = t("update.checking");
    } else if (hasUpdate && updState) {
      updTitle.textContent = t("update.availableTitle", { version: updState.latestVersion });
    } else if (updState) {
      updTitle.textContent = t("update.upToDate", { version: appVer });
    } else {
      updTitle.textContent = `${t("help.buildLbl")}: v${appVer}${appBuildSha ? ` · ${appBuildSha}` : ""}`;
    }
    const updCheckBtn = document.createElement("button");
    updCheckBtn.type = "button";
    updCheckBtn.className = "kr-help-btn";
    updCheckBtn.textContent = updChecking ? t("update.checking") : t("update.check");
    updCheckBtn.disabled = updChecking;
    updCheckBtn.addEventListener("click", () => { void runUpdateCheck(true); });
    updHead.append(updTitle, updCheckBtn);
    updCard.append(updHead);

    if (hasUpdate && updState) {
      if (updState.notesSnippet) {
        const notes = document.createElement("p");
        notes.className = "kr-update-notes";
        notes.textContent = updState.notesSnippet;
        updCard.append(notes);
      }
      const updBtns = document.createElement("div");
      updBtns.className = "kr-help-about-btns";
      const dlBtn = document.createElement("button");
      dlBtn.type = "button";
      dlBtn.className = "kr-help-btn primary";
      dlBtn.textContent = updState.assetName
        ? `${t("update.download")} (${updState.assetName})`
        : t("update.download");
      dlBtn.addEventListener("click", () => { void openReleaseUrl(updState.downloadUrl).catch(() => {}); });
      const relBtn = document.createElement("button");
      relBtn.type = "button";
      relBtn.className = "kr-help-btn";
      relBtn.textContent = t("update.openRelease");
      relBtn.addEventListener("click", () => { void openReleaseUrl(updState.releaseUrl).catch(() => {}); });
      const disBtn = document.createElement("button");
      disBtn.type = "button";
      disBtn.className = "kr-help-btn";
      disBtn.textContent = t("update.dismiss");
      disBtn.addEventListener("click", () => dismissUpdateTag(updState.latestTag));
      updBtns.append(dlBtn, relBtn, disBtn);
      updCard.append(updBtns);
    } else if (updErr) {
      const errP = document.createElement("p");
      errP.className = "kr-update-err";
      errP.textContent = t("update.error", { err: updErr });
      updCard.append(errP);
    }



    const addBlock = (titleKey: I18nKey, bodyKey: I18nKey, extra?: HTMLElement): void => {
      const sec = document.createElement("section");
      sec.className = "kr-help-section";
      const h = document.createElement("h3");
      h.textContent = t(titleKey);
      sec.append(h, renderFormattedBody(t(bodyKey)));
      if (extra) sec.append(extra);
      wrap.append(sec);
    };

    const contactRow = document.createElement("div");
    contactRow.className = "kr-help-about-btns";
    const mailLink = document.createElement("button");
    mailLink.type = "button";
    mailLink.className = "kr-help-btn";
    mailLink.textContent = `✉ ${FEEDBACK_EMAIL}`;
    mailLink.addEventListener("click", () => openMail(`mailto:${FEEDBACK_EMAIL}`));
    const goFb = document.createElement("button");
    goFb.type = "button";
    goFb.className = "kr-help-btn primary";
    goFb.textContent = t("help.fb.title");
    goFb.addEventListener("click", () => {
      currentId = "feedback";
      render();
    });
    const goStats = document.createElement("button");
    goStats.type = "button";
    goStats.className = "kr-help-btn";
    goStats.textContent = t("help.stats.openBtn");
    goStats.addEventListener("click", () => {
      currentId = "stats";
      render();
    });
    contactRow.append(mailLink, goFb, goStats);

    const btnRow = document.createElement("div");
    btnRow.className = "kr-help-about-btns";
    const dataBtn = document.createElement("button");
    dataBtn.type = "button";
    dataBtn.className = "kr-help-btn";
    dataBtn.textContent = t("help.about.openData");
    dataBtn.addEventListener("click", () => { void openDataFolder().catch(() => {}); });
    const backupBtn = document.createElement("button");
    backupBtn.type = "button";
    backupBtn.className = "kr-help-btn";
    backupBtn.textContent = t("help.about.openBackup");
    backupBtn.addEventListener("click", () => { void openBackupFolder().catch(() => {}); });
    btnRow.append(dataBtn, backupBtn);

    const buildTestSamplesSection = (): HTMLElement => {
      const sec = document.createElement("section");
      sec.className = "kr-help-section";
      const h = document.createElement("h3");
      h.textContent = t("help.about.samplesTitle");
      const introP = document.createElement("p");
      introP.textContent = t("help.about.samplesIntro");
      sec.append(h, introP);
      const loc = getLocale();
      const catKey = (c: TestSampleCategory) => (
        c === "negatives"
          ? "neg.samplesCatNeg"
          : c === "positives"
            ? "neg.samplesCatPos"
            : c === "paper_negatives"
              ? "neg.samplesCatPaper"
              : "neg.samplesCatCollodion"
      );
      for (const cat of TEST_SAMPLE_CATEGORIES) {
        const sub = document.createElement("h4");
        sub.style.cssText = "margin:10px 0 4px;font-size:12.5px;color:#e4c694;";
        sub.textContent = t(catKey(cat));
        const ul = document.createElement("ul");
        ul.style.cssText = "margin:0 0 8px;padding-left:18px;font-size:12px;line-height:1.5;";
        for (const item of BUNDLED_TEST_SAMPLES.filter((x) => x.category === cat)) {
          const li = document.createElement("li");
          const titleStr = loc === "en" ? item.titleEn : item.titleNb;
          li.append(document.createTextNode(`${titleStr} · ${item.process} — ${item.author} (${item.license}) `));
          const a = document.createElement("a");
          a.href = item.sourceUrl;
          a.target = "_blank";
          a.rel = "noopener noreferrer";
          a.textContent = item.sourceUrl;
          li.append(a);
          ul.append(li);
        }
        sec.append(sub, ul);
      }
      return sec;
    };

    wrap.append(hero, updCard);
    addBlock("help.about.moreTitle", "help.about.moreBody", contactRow);
    addBlock("help.about.techTitle", "help.about.techBody");
    addBlock("help.about.licenseTitle", "help.about.licenseBody", buildTestSamplesSection());
    addBlock("help.about.whereTitle", "help.about.whereBody", btnRow);
    return wrap;
  };

  const renderDownloadsCard = (): HTMLElement => {
    const dlCard = document.createElement("div");
    dlCard.className = "kr-update-card";
    const dlHead = document.createElement("div");
    dlHead.className = "kr-update-card-head";
    const dlTitle = document.createElement("div");
    dlTitle.className = "kr-update-card-title";
    dlTitle.textContent = t("help.downloads.title");
    const dlBtn = document.createElement("button");
    dlBtn.type = "button";
    dlBtn.className = "kr-help-btn";
    dlBtn.textContent = t("help.downloads.fetch");
    const dlBody = document.createElement("div");
    dlBody.className = "kr-update-notes";
    dlBody.textContent = t("help.downloads.hint");
    dlBtn.addEventListener("click", async () => {
      dlBtn.disabled = true;
      dlBtn.textContent = t("help.downloads.loading");
      try {
        const s: ReleaseDownloadSummary = await getReleaseDownloads();
        dlBody.replaceChildren();
        const sumP = document.createElement("p");
        sumP.style.margin = "4px 0 8px";
        sumP.style.fontWeight = "600";
        sumP.textContent = t("help.downloads.summary", {
          total: s.totalDownloads,
          releases: s.releaseCount,
          linux: s.linuxDownloads,
          win: s.windowsDownloads,
          mac: s.macosDownloads,
        });
        dlBody.append(sumP);
        if (s.recent.length > 0) {
          const tbl = document.createElement("table");
          tbl.className = "kr-stats-table";
          const hdr = document.createElement("tr");
          for (const h of [t("help.downloads.colVer"), t("help.downloads.colTotal"), "Linux", "Win", "macOS"]) {
            const th = document.createElement("th");
            th.textContent = h;
            th.style.textAlign = h === t("help.downloads.colVer") ? "left" : "right";
            hdr.append(th);
          }
          tbl.append(hdr);
          for (const row of s.recent) {
            const tr = document.createElement("tr");
            for (const [idx, val] of [row.tag, String(row.total), String(row.linux), String(row.windows), String(row.macos)].entries()) {
              const td = document.createElement("td");
              td.textContent = val;
              td.style.textAlign = idx === 0 ? "left" : "right";
              tr.append(td);
            }
            tbl.append(tr);
          }
          dlBody.append(tbl);
        }
      } catch (err) {
        dlBody.textContent = String(err);
      } finally {
        dlBtn.disabled = false;
        dlBtn.textContent = t("help.downloads.fetch");
      }
    });
    dlHead.append(dlTitle, dlBtn);
    dlCard.append(dlHead, dlBody);
    return dlCard;
  };

  const renderBarBlock = (title: string, entries: StatEntry[]): HTMLElement => {
    const block = document.createElement("div");
    block.className = "kr-stats-block";
    const h = document.createElement("h4");
    h.textContent = title;
    block.append(h);
    if (entries.length === 0) {
      const p = document.createElement("p");
      p.className = "kr-stats-empty";
      p.textContent = t("help.stats.empty");
      block.append(p);
      return block;
    }
    const max = Math.max(1, ...entries.map((e) => e.count));
    for (const e of entries.slice(0, 14)) {
      const row = document.createElement("div");
      row.className = "kr-stats-bar-row";
      const lbl = document.createElement("span");
      lbl.className = "kr-stats-bar-key";
      lbl.textContent = e.key;
      const track = document.createElement("div");
      track.className = "kr-stats-bar-track";
      const fill = document.createElement("div");
      fill.className = "kr-stats-bar-fill";
      fill.style.width = `${Math.max(4, Math.round((e.count / max) * 100))}%`;
      track.append(fill);
      const val = document.createElement("span");
      val.className = "kr-stats-bar-val";
      val.textContent = String(e.count);
      row.append(lbl, track, val);
      block.append(row);
    }
    return block;
  };

  const renderStats = (): HTMLElement => {
    const wrap = document.createElement("div");
    wrap.className = "kr-help-section";
    const h = document.createElement("h3");
    h.textContent = t("help.stats.title");
    const intro = document.createElement("p");
    intro.textContent = t("help.stats.intro");

    const usageCard = document.createElement("div");
    usageCard.className = "kr-update-card";
    const uHead = document.createElement("div");
    uHead.className = "kr-update-card-head";
    const uTitle = document.createElement("div");
    uTitle.className = "kr-update-card-title";
    uTitle.textContent = t("help.stats.usageTitle");
    const uBtn = document.createElement("button");
    uBtn.type = "button";
    uBtn.className = "kr-help-btn primary";
    uBtn.textContent = t("help.stats.fetch");
    const uBody = document.createElement("div");
    uBody.className = "kr-update-notes";
    uBody.textContent = t("help.stats.hint");

    uBtn.addEventListener("click", async () => {
      uBtn.disabled = true;
      uBtn.textContent = t("help.stats.loading");
      try {
        const s: UsageStats = await getUsageStats();
        uBody.replaceChildren();
        const kpi = document.createElement("div");
        kpi.className = "kr-stats-kpi";
        const num = document.createElement("strong");
        num.textContent = String(s.totalPings);
        const cap = document.createElement("span");
        cap.textContent = `${t("help.stats.total")} · ${s.endpoint}`;
        kpi.append(num, cap);
        uBody.append(kpi);

        const grid = document.createElement("div");
        grid.className = "kr-stats-grid";
        grid.append(
          renderBarBlock(t("help.stats.byOs"), s.byOs),
          renderBarBlock(t("help.stats.byVer"), s.byVersion),
          renderBarBlock(t("help.stats.byCountry"), s.byCountry),
          renderBarBlock(t("help.stats.byDay"), s.byDay),
        );
        uBody.append(grid);
      } catch (err) {
        uBody.textContent = String(err);
      } finally {
        uBtn.disabled = false;
        uBtn.textContent = t("help.stats.fetch");
      }
    });
    uHead.append(uTitle, uBtn);
    usageCard.append(uHead, uBody);

    wrap.append(h, intro, usageCard, renderDownloadsCard());
    return wrap;
  };

  const renderSection = (sec: HelpSection): HTMLElement => {
    if (sec.kind === "about") return renderAbout();
    if (sec.kind === "stats") return renderStats();
    if (sec.kind === "feedback") return renderFeedback();
    const box = document.createElement("section");
    box.className = "kr-help-section";
    const h = document.createElement("h3");
    h.textContent = t(sec.labelKey);
    box.append(h, renderFormattedBody(t(sec.bodyKey)));
    if (sec.tipKey) {
      const tip = document.createElement("p");
      tip.className = "kr-help-tip";
      tip.textContent = t(sec.tipKey);
      box.append(tip);
    }
    if (sec.docSlug !== undefined) {
      const docsBtn = document.createElement("button");
      docsBtn.type = "button";
      docsBtn.className = "kr-help-btn";
      docsBtn.style.marginTop = "12px";
      docsBtn.textContent = t("help.openDocs");
      const targetUrl = buildDocsUrl(sec.docSlug);
      docsBtn.title = targetUrl;
      docsBtn.addEventListener("click", () => {
        void openDocsUrl(targetUrl).catch(() => {});
      });
      box.append(docsBtn);
    }
    return box;
  };

  const render = (): void => {
    const q = query.trim().toLowerCase();
    for (const tb of tabButtons) {
      tb.el.setAttribute("aria-selected", String(!q && tb.id === currentId));
    }
    if (!q) {
      const sec = SECTIONS.find((s) => s.id === currentId) ?? SECTIONS[0]!;
      content.replaceChildren(renderSection(sec));
      content.scrollTop = 0;
      return;
    }
    const matches = SECTIONS.filter((s) => {
      const extra = s.kind === "about"
        ? `${t("help.about.whereTitle")} ${t("help.about.whereBody")} ${t("help.about.moreTitle")} ${t("help.about.techTitle")} ${t("help.about.techBody")} ${t("help.about.licenseTitle")} ${t("help.about.licenseBody")} ${FEEDBACK_EMAIL} Knut Sandvik`
        : s.kind === "feedback"
          ? `${t("help.fb.title")} ${FEEDBACK_EMAIL} epost mail`
          : "";
      const text = `${t(s.labelKey)} ${t(s.bodyKey)} ${s.tipKey ? t(s.tipKey) : ""} ${extra}`.toLowerCase();
      return text.includes(q);
    });
    if (!matches.length) {
      const empty = document.createElement("p");
      empty.textContent = t("help.noResults", { q: query.trim() });
      content.replaceChildren(empty);
      return;
    }
    content.replaceChildren(...matches.map(renderSection));
  };

  const unsubUpdate = onUpdateStateChange(() => {
    if (activeDialog === dlg && currentId === "about") render();
  });

  void api.appInfo().then((info) => {
    appVer = info.version;
    appBuildSha = info.buildSha ?? "";
    appBuildDate = info.buildDate ?? "";
    appOs = `${info.os}-${info.arch}`;
    appLibraw = info.libraw;
    syncVerBadge();
    if (activeDialog === dlg && (currentId === "about" || currentId === "feedback")) render();
  }).catch(() => {});

  search.addEventListener("input", () => {
    query = search.value;
    render();
  });
  dlg.addEventListener("click", (ev) => {
    if (ev.target === dlg) dlg.close();
  });
  dlg.addEventListener("close", () => {
    unsubUpdate();
    dlg.remove();
    if (activeDialog === dlg) activeDialog = null;
  }, { once: true });

  layout.append(nav, content);
  dlg.append(head, searchRow, layout);
  document.body.append(dlg);
  activeDialog = dlg;
  render();
  dlg.showModal();
}

export function initHelpButton(): void {
  if (document.getElementById("kr-help-btn")) return;
  const btn = document.createElement("button");
  btn.id = "kr-help-btn";
  btn.type = "button";
  btn.dataset.i18n = "help.btn";
  btn.dataset.i18nTitle = "help.btnTip";
  btn.textContent = t("help.btn");
  btn.title = t("help.btnTip");
  btn.addEventListener("click", () => openHelpDialog());

  const fbBtn = document.createElement("button");
  fbBtn.id = "kr-feedback-btn";
  fbBtn.type = "button";
  fbBtn.dataset.i18n = "feedback.shortBtn";
  fbBtn.textContent = t("feedback.shortBtn");
  fbBtn.title = t("welcome.feedbackBtn");
  fbBtn.addEventListener("click", () => openHelpDialog("feedback"));

  const mount = (): void => {
    if (btn.isConnected) return;
    const panelButtons = document.getElementById("kr13-panel-buttons");
    if (panelButtons) {
      panelButtons.prepend(fbBtn);
      panelButtons.prepend(btn);
      return;
    }
    document.querySelector(".topbar")?.append(btn, fbBtn);
  };
  mount();
  queueMicrotask(mount);
}

/** Creates a sleek contextual `?` button that jumps straight to a specific Help section. */
export function createHelpBadge(section: string | (() => string), titleText?: string): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = "kr-help-ctx-btn";
  b.dataset.krTb = "1";
  b.textContent = "?";
  const tip = titleText ?? t("help.ctxTip");
  b.title = tip;
  b.setAttribute("aria-label", tip);
  b.addEventListener("click", (ev) => {
    ev.stopPropagation();
    const sec = typeof section === "function" ? section() : section;
    openHelpDialog(sec);
  });
  return b;
}

registerHelpDialog(openHelpDialog);
