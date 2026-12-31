// UI5-SHORTCUTS: felles oversikt over tastatursnarveier (F1).
import "./shortcutHelp.css";
import { t, type I18nKey } from "../i18n";

type Section = { title: I18nKey; rows: Array<[I18nKey, I18nKey]> };

const SECTIONS: Section[] = [
  {
    title: "sc.sec.lib",
    rows: [
      ["sc.lib.arrows", "sc.lib.arrowsD"],
      ["sc.lib.shiftArrows", "sc.lib.shiftArrowsD"],
      ["sc.lib.homeEnd", "sc.lib.homeEndD"],
      ["sc.lib.page", "sc.lib.pageD"],
      ["sc.lib.all", "sc.lib.allD"],
      ["sc.lib.esc", "sc.lib.escD"],
      ["sc.lib.enter", "sc.lib.enterD"],
      ["sc.lib.click", "sc.lib.clickD"],
      ["sc.lib.cp", "sc.lib.cpD"],
      ["sc.lib.undo", "sc.lib.undoD"],
      ["sc.global.second", "sc.global.secondD"],
    ],
  },
  {
    title: "sc.sec.mark",
    rows: [
      ["sc.mark.stars", "sc.mark.starsD"],
      ["sc.mark.zero", "sc.mark.zeroD"],
      ["sc.mark.flag", "sc.mark.flagD"],
      ["sc.mark.color", "sc.mark.colorD"],
    ],
  },
  {
    title: "sc.sec.dev",
    rows: [
      ["sc.dev.nav", "sc.dev.navD"],
      ["sc.dev.rot", "sc.dev.rotD"],
      ["sc.dev.flip", "sc.dev.flipD"],
      ["sc.dev.crop", "sc.dev.cropD"],
      ["sc.dev.before", "sc.dev.beforeD"],
      ["sc.dev.split", "sc.dev.splitD"],
      ["sc.dev.clip", "sc.dev.clipD"],
      ["sc.dev.brush", "sc.dev.brushD"],
      ["sc.dev.mask", "sc.dev.maskD"],
      ["sc.dev.grain", "sc.dev.grainD"],
      ["sc.dev.zoom", "sc.dev.zoomD"],
      ["sc.dev.undo", "sc.dev.undoD"],
      ["sc.dev.export", "sc.dev.exportD"],
      ["sc.dev.esc", "sc.dev.escD"],
    ],
  },
  {
    title: "sc.sec.neg",
    rows: [
      ["sc.neg.view", "sc.neg.viewD"],
      ["sc.neg.undo", "sc.neg.undoD"],
      ["sc.neg.heal", "sc.neg.healD"],
      ["sc.neg.rot", "sc.neg.rotD"],
      ["sc.neg.flip", "sc.neg.flipD"],
      ["sc.neg.crop", "sc.neg.cropD"],
    ],
  },
];

let dialog: HTMLDialogElement | null = null;

function build(): HTMLDialogElement {
  const d = document.createElement("dialog");
  d.className = "kr-shortcut-help";
  d.setAttribute("aria-labelledby", "kr-shortcut-help-title");
  const head = document.createElement("div");
  head.className = "kr-shortcut-head";
  const h = document.createElement("h2");
  h.id = "kr-shortcut-help-title";
  h.textContent = t("sc.title");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = t("sc.close");
  close.addEventListener("click", () => d.close());
  head.append(h, close);
  const body = document.createElement("div");
  body.className = "kr-shortcut-body";
  for (const s of SECTIONS) {
    const sec = document.createElement("section");
    const h3 = document.createElement("h3");
    h3.textContent = t(s.title);
    const dl = document.createElement("dl");
    for (const [k, v] of s.rows) {
      const dt = document.createElement("dt");
      const kbd = document.createElement("kbd");
      kbd.textContent = t(k);
      dt.append(kbd);
      const dd = document.createElement("dd");
      dd.textContent = t(v);
      dl.append(dt, dd);
    }
    sec.append(h3, dl);
    body.append(sec);
  }
  const foot = document.createElement("p");
  foot.className = "kr-shortcut-foot";
  foot.textContent = t("sc.foot");
  d.append(head, body, foot);
  d.addEventListener("click", (e) => { if (e.target === d) d.close(); });
  document.body.append(d);
  return d;
}

export function openShortcutHelp(): void {
  dialog ??= build();
  if (!dialog.open) dialog.showModal();
}

if (typeof document !== "undefined") {
  document.addEventListener("keydown", (ev) => {
    if (ev.key !== "F1" || ev.repeat || ev.ctrlKey || ev.metaKey || ev.altKey) return;
    const other = document.querySelector("dialog[open]");
    if (other && other !== dialog) return;
    ev.preventDefault();
    if (dialog?.open) dialog.close();
    else openShortcutHelp();
  });
}