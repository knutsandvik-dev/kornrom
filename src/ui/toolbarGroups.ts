// UI2: grupperer bibliotekets verktøylinje i menyer.
// Knappene flyttes som de er, så klikk, snarveier, title og disabled-tilstand virker som før.
import "./toolbarGroups.css";
import { t } from "../i18n";

interface Rule { group: string; readonly label: string; test: (text: string) => boolean }

const RULES: Rule[] = [
  { group: "more", get label() { return t("tb.more"); }, test: () => true },
];

function menuItems(menu: HTMLElement): HTMLButtonElement[] {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>(":scope > button")).filter((b) => !b.disabled);
}

function setOpen(group: HTMLElement, open: boolean, focusFirst = false): void {
  const toggle = group.querySelector<HTMLButtonElement>(".kr-tb-toggle");
  const menu = group.querySelector<HTMLElement>(".kr-tb-menu");
  if (!toggle || !menu) return;
  menu.hidden = !open;
  toggle.setAttribute("aria-expanded", String(open));
  if (open && focusFirst) menuItems(menu)[0]?.focus();
}

function closeAll(except?: HTMLElement): void {
  document.querySelectorAll<HTMLElement>(".kr-tb-group").forEach((g) => { if (g !== except) setOpen(g, false); });
}

function ensureGroup(toolbar: HTMLElement, rule: Rule, before: Element): HTMLElement {
  const existing = toolbar.querySelector<HTMLElement>(`.kr-tb-group[data-group="${rule.group}"] .kr-tb-menu`);
  if (existing) return existing;

  const group = document.createElement("div");
  group.className = "kr-tb-group";
  group.dataset.group = rule.group;
  const toggle = document.createElement("button");
  toggle.type = "button";
  toggle.className = "kr-tb-toggle";
  toggle.textContent = rule.label;
  toggle.dataset.krTb = "1";
  toggle.setAttribute("aria-haspopup", "menu");
  toggle.setAttribute("aria-expanded", "false");
  const menu = document.createElement("div");
  menu.className = "kr-tb-menu";
  menu.setAttribute("role", "menu");
  menu.setAttribute("aria-label", rule.label);
  menu.hidden = true;

  toggle.addEventListener("click", (e) => {
    e.stopPropagation();
    const open = menu.hidden;
    closeAll(group);
    setOpen(group, open);
  });
  toggle.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); closeAll(group); setOpen(group, true, true); }
  });
  menu.addEventListener("click", (e) => {
    if ((e.target as HTMLElement).closest("button")) setOpen(group, false);
  });
  menu.addEventListener("keydown", (e) => {
    const items = menuItems(menu);
    const i = items.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === "Escape") { e.preventDefault(); setOpen(group, false); toggle.focus(); }
    else if (e.key === "ArrowDown" && items.length) { e.preventDefault(); items[(i + 1) % items.length].focus(); }
    else if (e.key === "ArrowUp" && items.length) { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  });

  group.append(toggle, menu);
  toolbar.insertBefore(group, before);
  return menu;
}

export type ToolbarMenuSection = "selection" | "negative" | "tools";
export type ToolbarPlacement = "primary" | "visible" | ToolbarMenuSection;

function sectionFor(text: string): ToolbarMenuSection {
  if (/sammenlign|gjennomsyn|gjennomgang|serie|beste|merk|plukk|flagg|lysbilde|slideshow|compare|review|pick best|buohtastahte|čađačájehus|buoremus|válljen|govvačájáhus/i.test(text)) return "selection";
  if (/negativ|filmbase|smart analyse|smart analyze|filmrull|film roll|negative|negatiiv|filbmabás|filbmarull|jierpmálaš/i.test(text)) return "negative";
  return "tools";
}

export function resolveMenuSection(tbGroup: string | undefined, text: string): ToolbarMenuSection {
  if (tbGroup === "cull" || tbGroup === "selection") return "selection";
  if (tbGroup === "negative") return "negative";
  if (tbGroup === "batch" || tbGroup === "org" || tbGroup === "tools") return "tools";
  return sectionFor(text);
}

export function resolveToolbarPlacement(tbGroup: string | undefined, text: string): ToolbarPlacement {
  if (tbGroup === "primary") return "primary";
  if (tbGroup === "visible") return "visible";
  if (tbGroup === "cull" || tbGroup === "selection") return "selection";
  if (tbGroup === "negative") return "negative";
  if (tbGroup === "batch" || tbGroup === "org" || tbGroup === "tools") return "tools";
  // Fallback for unannotated buttons only.
  if (/^(eksporter|export|sádde olggos)/i.test(text) && !/negativ|konverter|convert|negatiiv/i.test(text)) {
    return "primary";
  }
  if (/^(gjennomgang|sammenlign|lysbilde|slideshow|review|compare|čađačájehus|buohtastahte|govvačájáhus)/i.test(text)) {
    return "visible";
  }
  return sectionFor(text);
}

const SECTION_META: Array<{ id: ToolbarMenuSection; readonly label: string }> = [
  { id: "selection", get label() { return t("tb.sec.selection"); } },
  { id: "negative", get label() { return t("tb.sec.negative"); } },
  { id: "tools", get label() { return t("tb.sec.tools"); } },
];

export function rebuildMenuSections(menu: HTMLElement): void {
  const buttons = Array.from(menu.querySelectorAll<HTMLButtonElement>("button"));
  const buckets: Record<ToolbarMenuSection, HTMLButtonElement[]> = {
    selection: [],
    negative: [],
    tools: [],
  };
  for (const btn of buttons) {
    const label = (btn.textContent ?? "").trim();
    buckets[resolveMenuSection(btn.dataset.tbGroup, label)].push(btn);
  }
  const nodes: HTMLElement[] = [];
  for (const sec of SECTION_META) {
    if (buckets[sec.id].length === 0) continue;
    const head = document.createElement("div");
    head.className = "kr-tb-section";
    head.setAttribute("role", "presentation");
    head.textContent = sec.label;
    nodes.push(head, ...buckets[sec.id]);
  }
  menu.replaceChildren(...nodes);
}

export function processToolbar(toolbar: HTMLElement): void {
  let touchedMenu: HTMLElement | null = null;
  for (const child of Array.from(toolbar.children)) {
    if (child.tagName !== "BUTTON") continue;
    const btn = child as HTMLButtonElement;
    if (btn.dataset?.krTb) continue;
    const text = (btn.textContent ?? "").trim();
    btn.dataset.krTb = "1";

    const placement = resolveToolbarPlacement(btn.dataset.tbGroup, text);
    if (placement === "primary") {
      btn.classList.add("kr-tb-primary");
      continue;
    }
    if (placement === "visible") {
      continue;
    }

    const rule = RULES[0];
    const menu = ensureGroup(toolbar, rule, btn);
    btn.setAttribute("role", "menuitem");
    menu.append(btn);
    touchedMenu = menu;
  }
  if (touchedMenu) rebuildMenuSections(touchedMenu);
}

function init(attempt = 0): void {
  const toolbar = document.querySelector<HTMLElement>("#library-view .toolbar");
  if (!toolbar) {
    if (attempt < 50) window.setTimeout(() => init(attempt + 1), 200);
    return;
  }
  processToolbar(toolbar);
  new MutationObserver(() => processToolbar(toolbar)).observe(toolbar, { childList: true });
  document.addEventListener("click", (e) => {
    if (!(e.target as HTMLElement).closest(".kr-tb-group")) closeAll();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeAll(); });
}

if (typeof document !== "undefined") {
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => init());
  else init();
}