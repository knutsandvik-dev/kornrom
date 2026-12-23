// Lightroom-style welcome tour shown on startup until the user checks "Don't show at startup".
import "./onboardingTour.css";
import { t, type I18nKey } from "../i18n";

export const ONBOARDING_DISMISSED_KEY = "kornrom.onboarding.dismissed.v1";

interface SlideDef {
  title: I18nKey;
  sub: I18nKey;
  bullets: [I18nKey, I18nKey, I18nKey];
  showLogo?: boolean;
}

const SLIDES: SlideDef[] = [
  { title: "tour.s1.title", sub: "tour.s1.sub", bullets: ["tour.s1.b1", "tour.s1.b2", "tour.s1.b3"], showLogo: true },
  { title: "tour.s2.title", sub: "tour.s2.sub", bullets: ["tour.s2.b1", "tour.s2.b2", "tour.s2.b3"] },
  { title: "tour.s3.title", sub: "tour.s3.sub", bullets: ["tour.s3.b1", "tour.s3.b2", "tour.s3.b3"] },
  { title: "tour.s4.title", sub: "tour.s4.sub", bullets: ["tour.s4.b1", "tour.s4.b2", "tour.s4.b3"] },
  { title: "tour.s5.title", sub: "tour.s5.sub", bullets: ["tour.s5.b1", "tour.s5.b2", "tour.s5.b3"] },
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

let activeDialog: HTMLDialogElement | null = null;

export function openOnboardingTour(onOpenHelp?: () => void): void {
  if (activeDialog?.open) return;

  let index = 0;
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
  top.append(badge, stepLbl);

  const logo = document.createElement("img");
  logo.className = "kr-tour-logo";
  logo.src = "/skimre-logo.jpg";
  logo.alt = "SKIMRE";

  const heading = document.createElement("h2");
  const sub = document.createElement("p");
  hero.append(top, logo, heading, sub);

  const body = document.createElement("div");
  body.className = "kr-tour-body";
  const list = document.createElement("ul");
  list.className = "kr-tour-list";
  const dots = document.createElement("div");
  dots.className = "kr-tour-dots";
  const dotBtns = SLIDES.map((_, i) => {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "kr-tour-dot";
    b.setAttribute("aria-label", t("tour.stepOf", { i: i + 1, n: SLIDES.length }));
    b.addEventListener("click", () => { index = i; render(); });
    dots.append(b);
    return b;
  });
  body.append(list, dots);

  const foot = document.createElement("div");
  foot.className = "kr-tour-foot";
  const checkLbl = document.createElement("label");
  checkLbl.className = "kr-tour-check";
  const check = document.createElement("input");
  check.type = "checkbox";
  check.checked = isOnboardingDismissed();
  check.addEventListener("change", () => setOnboardingDismissed(check.checked));
  checkLbl.append(check, document.createTextNode(t("tour.dontShow")));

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
    if (index > 0) { index--; render(); }
  });

  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "kr-tour-btn primary";
  nextBtn.addEventListener("click", () => {
    if (index < SLIDES.length - 1) { index++; render(); }
    else dlg.close();
  });

  actions.append(helpBtn, prevBtn, nextBtn);
  foot.append(checkLbl, actions);
  dlg.append(hero, body, foot);

  const render = (): void => {
    const s = SLIDES[index]!;
    stepLbl.textContent = t("tour.stepOf", { i: index + 1, n: SLIDES.length });
    logo.hidden = !s.showLogo;
    heading.textContent = t(s.title);
    sub.textContent = t(s.sub);
    list.replaceChildren(
      ...s.bullets.map((k) => {
        const li = document.createElement("li");
        li.textContent = t(k);
        return li;
      }),
    );
    dotBtns.forEach((b, i) => {
      if (i === index) b.setAttribute("aria-current", "step");
      else b.removeAttribute("aria-current");
    });
    prevBtn.disabled = index === 0;
    nextBtn.textContent = index === SLIDES.length - 1 ? t("tour.start") : t("tour.next");
  };

  dlg.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowRight" && index < SLIDES.length - 1) { ev.preventDefault(); index++; render(); }
    else if (ev.key === "ArrowLeft" && index > 0) { ev.preventDefault(); index--; render(); }
  });
  dlg.addEventListener("close", () => {
    dlg.remove();
    if (activeDialog === dlg) activeDialog = null;
  }, { once: true });

  render();
  document.body.append(dlg);
  activeDialog = dlg;
  dlg.showModal();
}

export function maybeOpenOnboardingTour(onOpenHelp?: () => void): void {
  if (!isOnboardingDismissed()) {
    openOnboardingTour(onOpenHelp);
  }
}
