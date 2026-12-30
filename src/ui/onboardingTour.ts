// Lightroom-style welcome tour with slimmer controls and interactive module spotlight.
import "./onboardingTour.css";
import { getAppConfig, saveAppConfig } from "../api";
import { registerOnboardingTour, requestOpenHelpDialog } from "./tourBus";
import { t, type I18nKey } from "../i18n";

export const ONBOARDING_DISMISSED_KEY = "kornrom.onboarding.dismissed.v1";

interface ModuleDef {
  id: "library" | "develop" | "negative" | "layout" | "second";
  btnKey: I18nKey;
  titleKey: I18nKey;
  subKey: I18nKey;
  bullets: [I18nKey, I18nKey, I18nKey];
  targetId: string;
}

const MODULES: ModuleDef[] = [
  {
    id: "library",
    btnKey: "mode.library",
    titleKey: "tour.s2.title",
    subKey: "tour.s2.sub",
    bullets: ["tour.s2.b1", "tour.s2.b2", "tour.s2.b3"],
    targetId: "mode-library",
  },
  {
    id: "develop",
    btnKey: "mode.develop",
    titleKey: "tour.s3.title",
    subKey: "tour.s3.sub",
    bullets: ["tour.s3.b1", "tour.s3.b2", "tour.s3.b3"],
    targetId: "mode-develop",
  },
  {
    id: "negative",
    btnKey: "mode.negative",
    titleKey: "tour.s4.title",
    subKey: "tour.s4.sub",
    bullets: ["tour.s4.b1", "tour.s4.b2", "tour.s4.b3"],
    targetId: "mode-negative",
  },
  {
    id: "layout",
    btnKey: "mode.layout",
    titleKey: "tour.lay.title",
    subKey: "tour.lay.sub",
    bullets: ["tour.lay.b1", "tour.lay.b2", "tour.lay.b3"],
    targetId: "mode-layout",
  },
  {
    id: "second",
    btnKey: "ss.btn",
    titleKey: "tour.s5.title",
    subKey: "tour.s5.sub",
    bullets: ["tour.s5.b1", "tour.s5.b2", "tour.s5.b3"],
    targetId: "kr-second-screen-btn",
  },
];

export function isOnboardingDismissed(): boolean {
  try {
    return localStorage.getItem(ONBOARDING_DISMISSED_KEY) === "1";
  } catch {
    return false;
  }
}

export function setOnboardingDismissed(dismissed: boolean): void {
  try {
    if (dismissed) localStorage.setItem(ONBOARDING_DISMISSED_KEY, "1");
    else localStorage.removeItem(ONBOARDING_DISMISSED_KEY);
  } catch { /* ignore */ }
}

function clearSpotlights(): void {
  document.querySelectorAll(".kr-tour-spot").forEach((el) => el.classList.remove("kr-tour-spot"));
}

function spotlightTarget(id: string | null): void {
  clearSpotlights();
  if (!id) return;
  const el = document.getElementById(id);
  if (el) el.classList.add("kr-tour-spot");
}

let activeDialog: HTMLDialogElement | null = null;

export function openOnboardingTour(onOpenHelp?: () => void, onOpenFeedback?: () => void): void {
  if (activeDialog?.open) return;

  // Step 0 = welcome hero (user can click any module pill to spotlight it right here!)
  // Steps 1..4 = focused module slides.
  let step = 0;
  let activeModuleIdx = 0;

  const dlg = document.createElement("dialog");
  dlg.className = "kr-tour-dlg";
  dlg.setAttribute("aria-label", t("tour.title"));

  const hero = document.createElement("div");
  hero.className = "kr-tour-hero";

  const top = document.createElement("div");
  top.className = "kr-tour-top";
  const badge = document.createElement("span");
  badge.className = "kr-tour-badge";
  badge.textContent = "SKIMRE";
  const stepLbl = document.createElement("span");
  stepLbl.className = "kr-tour-step-lbl";
  const closeX = document.createElement("button");
  closeX.type = "button";
  closeX.className = "kr-tour-x";
  closeX.setAttribute("aria-label", t("tour.closeAria"));
  closeX.title = t("tour.closeAria");
  closeX.textContent = "×";
  closeX.addEventListener("click", () => dlg.close());
  const topRight = document.createElement("div");
  topRight.className = "kr-tour-top-right";
  topRight.append(stepLbl, closeX);
  top.append(badge, topRight);

  const logo = document.createElement("img");
  logo.className = "kr-tour-logo";
  logo.src = "/skimre-logo.jpg";
  logo.alt = "SKIMRE";

  const slogans = document.createElement("div");
  slogans.className = "kr-tour-slogans";
  const sMain = document.createElement("span");
  sMain.className = "kr-tour-slogan-main";
  sMain.textContent = t("tour.tagline");
  const s1 = document.createElement("span");
  s1.className = "kr-tour-slogan-sub";
  s1.textContent = t("tour.slogan1");
  const s2 = document.createElement("span");
  s2.className = "kr-tour-slogan-sub";
  s2.textContent = t("tour.slogan2");
  slogans.append(sMain, s1, s2);

  const heading = document.createElement("h2");
  const sub = document.createElement("p");

  const modBar = document.createElement("div");
  modBar.className = "kr-tour-modules";
  modBar.setAttribute("role", "group");
  const modBtns = MODULES.map((m, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kr-tour-mod";
    b.textContent = t(m.btnKey);
    b.addEventListener("click", () => {
      activeModuleIdx = i;
      if (step > 0) step = i + 1;
      render();
    });
    modBar.append(b);
    return b;
  });

  hero.append(top, logo, slogans, heading, sub, modBar);

  const body = document.createElement("div");
  body.className = "kr-tour-body";
  const modTitle = document.createElement("div");
  modTitle.className = "kr-tour-mod-title";
  const modDesc = document.createElement("p");
  modDesc.className = "kr-tour-mod-desc";
  const list = document.createElement("ul");
  list.className = "kr-tour-list";

  const totalSteps = 1 + MODULES.length;
  const dots = document.createElement("div");
  dots.className = "kr-tour-dots";
  const dotBtns = Array.from({ length: totalSteps }, (_, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kr-tour-dot";
    b.setAttribute("aria-label", t("tour.stepOf", { i: i + 1, n: totalSteps }));
    b.addEventListener("click", () => {
      step = i;
      if (i > 0) activeModuleIdx = i - 1;
      render();
    });
    dots.append(b);
    return b;
  });
  body.append(modTitle, modDesc, list, dots);

  const foot = document.createElement("div");
  foot.className = "kr-tour-foot";
  const checkLbl = document.createElement("label");
  checkLbl.className = "kr-tour-check";
  const check = document.createElement("input");
  check.type = "checkbox";
  check.checked = isOnboardingDismissed();
  check.addEventListener("change", () => setOnboardingDismissed(check.checked));
  checkLbl.append(check, document.createTextNode(t("tour.dontShow")));

  const statsLbl = document.createElement("label");
  statsLbl.className = "kr-tour-check kr-tour-stats-check";
  const statsCb = document.createElement("input");
  statsCb.type = "checkbox";
  statsCb.checked = false;
  statsLbl.title = t("setup.telemetryHint");
  statsLbl.append(statsCb, document.createTextNode(t("settings.telemetry.optIn")));
  void getAppConfig().then((cfg) => {
    statsCb.checked = Boolean(cfg.telemetryOptIn);
    statsCb.addEventListener("change", async () => {
      try {
        await saveAppConfig({ ...cfg, telemetryOptIn: statsCb.checked });
        cfg.telemetryOptIn = statsCb.checked;
      } catch {
        statsCb.checked = Boolean(cfg.telemetryOptIn);
      }
    });
  }).catch(() => { /* ignore */ });

  const checksWrap = document.createElement("div");
  checksWrap.style.cssText = "display:flex;flex-direction:column;gap:4px;";
  checksWrap.append(checkLbl, statsLbl);

  const actions = document.createElement("div");
  actions.className = "kr-tour-actions";
  const helpBtn = document.createElement("button");
  helpBtn.type = "button";
  helpBtn.className = "kr-tour-btn";
  helpBtn.textContent = t("tour.openHelp");
  helpBtn.hidden = !onOpenHelp;
  helpBtn.addEventListener("click", () => {
    dlg.close();
    onOpenHelp?.();
  });

  const prevBtn = document.createElement("button");
  prevBtn.type = "button";
  prevBtn.className = "kr-tour-btn";
  prevBtn.textContent = t("tour.prev");
  prevBtn.addEventListener("click", () => {
    if (step > 0) {
      step--;
      if (step > 0) activeModuleIdx = step - 1;
      render();
    }
  });

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "kr-tour-btn primary";
  nextBtn.addEventListener("click", () => {
    if (step < totalSteps - 1) {
      step++;
      activeModuleIdx = step - 1;
      render();
    } else {
      dlg.close();
    }
  });

  const fbBtn = document.createElement("button");
  fbBtn.type = "button";
  fbBtn.className = "kr-tour-btn";
  fbBtn.textContent = t("feedback.shortBtn");
  fbBtn.hidden = !onOpenFeedback;
  fbBtn.addEventListener("click", () => {
    dlg.close();
    onOpenFeedback?.();
  });

  const statsBtn = document.createElement("button");
  statsBtn.type = "button";
  statsBtn.className = "kr-tour-btn";
  statsBtn.textContent = t("help.tab.stats");
  statsBtn.addEventListener("click", () => {
    dlg.close();
    requestOpenHelpDialog("stats");
  });

  actions.append(statsBtn, fbBtn, helpBtn, prevBtn, nextBtn);
  foot.append(checksWrap, actions);
  dlg.append(hero, body, foot);

  const render = (): void => {
    const isWelcome = step === 0;
    const mod = MODULES[activeModuleIdx]!;
    stepLbl.textContent = t("tour.stepOf", { i: step + 1, n: totalSteps });
    logo.hidden = !isWelcome;
    slogans.hidden = !isWelcome;

    if (isWelcome) {
      heading.textContent = t("tour.s1.title");
      sub.textContent = t("tour.s1.sub");
      modTitle.hidden = false;
      modDesc.hidden = false;
      modTitle.textContent = t(mod.titleKey);
      modDesc.textContent = t(mod.subKey);
    } else {
      heading.textContent = t(mod.titleKey);
      sub.textContent = t(mod.subKey);
      modTitle.hidden = true;
      modDesc.hidden = true;
    }

    modBtns.forEach((b, i) => {
      b.setAttribute("aria-pressed", String(i === activeModuleIdx));
    });

    spotlightTarget(mod.targetId);

    list.replaceChildren(
      ...mod.bullets.map((k) => {
        const li = document.createElement("li");
        li.textContent = t(k);
        return li;
      }),
    );

    dotBtns.forEach((b, i) => {
      if (i === step) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
    });

    prevBtn.disabled = step === 0;
    nextBtn.textContent = isWelcome ? t("tour.tourBtn") : step === totalSteps - 1 ? t("tour.start") : t("tour.next");
  };

  dlg.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowRight") {
      ev.preventDefault();
      if (step < totalSteps - 1) { step++; activeModuleIdx = step - 1; render(); }
    } else if (ev.key === "ArrowLeft") {
      ev.preventDefault();
      if (step > 0) { step--; if (step > 0) activeModuleIdx = step - 1; render(); }
    }
  });
  dlg.addEventListener("close", () => {
    clearSpotlights();
    dlg.remove();
    if (activeDialog === dlg) activeDialog = null;
  }, { once: true });

  render();
  document.body.append(dlg);
  activeDialog = dlg;
  dlg.showModal();
}

export function maybeOpenOnboardingTour(onOpenHelp?: () => void, onOpenFeedback?: () => void): void {
  if (!isOnboardingDismissed()) {
    openOnboardingTour(onOpenHelp, onOpenFeedback);
  }
}

registerOnboardingTour(openOnboardingTour);
