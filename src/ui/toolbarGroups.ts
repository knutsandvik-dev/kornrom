// UI2: grupperer bibliotekets verktøylinje i menyer.
// Knappene flyttes som de er, så klikk, snarveier, title og disabled-tilstand virker som før.
import "./toolbarGroups.css";

interface Rule { group: string; label: string; test: (text: string) => boolean }

const RULES: Rule[] = [
  { group: "neg", label: "Negativ", test: (t) => /negativ|konverter/i.test(t) },
  { group: "settings", label: "Innstillinger", test: (t) => t === "Kopier innst." || t === "Lim inn" },
  { group: "review", label: "Vurder", test: (t) => /^(Sammenlign|Gjennomgang|Velg beste)/.test(t) },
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

function processToolbar(toolbar: HTMLElement): void {
  for (const child of Array.from(toolbar.children)) {
    if (!(child instanceof HTMLButtonElement) || child.dataset.krTb) continue;
    const text = (child.textContent ?? "").trim();
    child.dataset.krTb = "1";

    if (text === "Sikkerhetskopier") {
      child.classList.add("kr-status-backup");
      // UI2-FIX: Sikkerhetskopier blir i verktøylinjen, ytterst til høyre
      toolbar.append(child);
      continue;
    }
    if (/eksport/i.test(text) && !/negativ|konverter/i.test(text)) {
      child.classList.add("kr-tb-primary");
      continue;
    }
    const rule = RULES.find((r) => r.test(text));
    if (!rule) continue;
    const menu = ensureGroup(toolbar, rule, child);
    child.setAttribute("role", "menuitem");
    menu.append(child);
  }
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

if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => init());
else init();