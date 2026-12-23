// Searchable, bilingual (nb/en) in-app user guide for Skimre.
import "./helpDialog.css";
import { api, openBackupFolder, openDataFolder } from "../api";
import { t, type I18nKey } from "../i18n";
import { openOnboardingTour } from "./onboardingTour";
import { openShortcutHelp } from "./shortcutHelp";

interface HelpSection {
  id: string;
  labelKey: I18nKey;
  bodyKey: I18nKey;
  tipKey?: I18nKey;
  isAbout?: boolean;
}

const SECTIONS: HelpSection[] = [
  { id: "start", labelKey: "help.tab.start", bodyKey: "help.start.body", tipKey: "help.start.tip" },
  { id: "library", labelKey: "help.tab.library", bodyKey: "help.library.body" },
  { id: "develop", labelKey: "help.tab.develop", bodyKey: "help.develop.body" },
  { id: "negative", labelKey: "help.tab.negative", bodyKey: "help.negative.body" },
  { id: "export", labelKey: "help.tab.export", bodyKey: "help.export.body" },
  { id: "safety", labelKey: "help.tab.safety", bodyKey: "help.safety.body" },
  { id: "about", labelKey: "help.tab.about", bodyKey: "help.about.moreBody", isAbout: true },
];

let activeDialog: HTMLDialogElement | null = null;

export function openHelpDialog(initialSection = "start"): void {
  if (activeDialog?.open) return;

  let currentId = initialSection;
  let query = "";

  const dlg = document.createElement("dialog");
  dlg.className = "kr-help-dlg";
  dlg.setAttribute("aria-label", t("help.title"));

  const head = document.createElement("div");
  head.className = "kr-help-head";
  const title = document.createElement("h2");
  title.textContent = t("help.title");
  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "kr-help-btn";
  closeBtn.textContent = t("help.close");
  closeBtn.addEventListener("click", () => dlg.close());
  head.append(title, closeBtn);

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
    openOnboardingTour(() => openHelpDialog());
  });
  const shortcutBtn = document.createElement("button");
  shortcutBtn.type = "button";
  shortcutBtn.className = "kr-help-btn";
  shortcutBtn.textContent = t("help.openShortcuts");
  shortcutBtn.addEventListener("click", () => openShortcutHelp());
  searchRow.append(search, tourBtn, shortcutBtn);

  const layout = document.createElement("div");
  layout.className = "kr-help-layout";
  const nav = document.createElement("nav");
  nav.className = "kr-help-nav";
  nav.setAttribute("role", "tablist");
  const content = document.createElement("div");
  content.className = "kr-help-content";

  const tabButtons = SECTIONS.map((sec) => {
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
    ver.textContent = "Skimre";
    void api.appInfo().then((info) => {
      ver.textContent = `Skimre v${info.version} · ${info.os}/${info.arch} · LibRaw ${info.libraw}`;
    }).catch(() => { /* ignore */ });
    hero.append(logo, tag, ver);

    const addBlock = (titleKey: I18nKey, bodyKey: I18nKey, extra?: HTMLElement): void => {
      const sec = document.createElement("section");
      sec.className = "kr-help-section";
      const h = document.createElement("h3");
      h.textContent = t(titleKey);
      const p = document.createElement("p");
      p.textContent = t(bodyKey);
      sec.append(h, p);
      if (extra) sec.append(extra);
      wrap.append(sec);
    };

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

    wrap.append(hero);
    addBlock("help.about.whereTitle", "help.about.whereBody", btnRow);
    addBlock("help.about.moreTitle", "help.about.moreBody");
    addBlock("help.about.licenseTitle", "help.about.licenseBody");
    return wrap;
  };

  const renderSection = (sec: HelpSection): HTMLElement => {
    if (sec.isAbout) return renderAbout();
    const box = document.createElement("section");
    box.className = "kr-help-section";
    const h = document.createElement("h3");
    h.textContent = t(sec.labelKey);
    const p = document.createElement("p");
    p.textContent = t(sec.bodyKey);
    box.append(h, p);
    if (sec.tipKey) {
      const tip = document.createElement("p");
      tip.className = "kr-help-tip";
      tip.textContent = t(sec.tipKey);
      box.append(tip);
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
      return;
    }
    const matches = SECTIONS.filter((s) => {
      const extra = s.isAbout
        ? `${t("help.about.whereTitle")} ${t("help.about.whereBody")} ${t("help.about.moreTitle")} ${t("help.about.licenseTitle")} ${t("help.about.licenseBody")}`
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

  search.addEventListener("input", () => {
    query = search.value;
    render();
  });
  dlg.addEventListener("click", (ev) => {
    if (ev.target === dlg) dlg.close();
  });
  dlg.addEventListener("close", () => {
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

  const mount = (): void => {
    if (btn.isConnected) return;
    const panelButtons = document.getElementById("kr13-panel-buttons");
    if (panelButtons) {
      panelButtons.prepend(btn);
      return;
    }
    document.querySelector(".topbar")?.append(btn);
  };
  mount();
  queueMicrotask(mount);
}
