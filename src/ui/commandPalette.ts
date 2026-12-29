// Sleek Ctrl+K command palette for fast keyboard-first navigation across Skimre modules & actions.
import "./commandPalette.css";
import { t } from "../i18n";

export interface CommandItem {
  id: string;
  label: string;
  category: string;
  run: () => void;
}

let paletteInstanceSeq = 0;

export function initCommandPalette(getItems: () => CommandItem[]): { open: () => void } {
  const instanceId = ++paletteInstanceSeq;
  const listId = instanceId === 1 ? "kr-cmd-listbox" : `kr-cmd-listbox-${instanceId}`;

  const dialog = document.createElement("dialog");
  dialog.className = "kr-cmd-dlg";
  dialog.setAttribute("aria-label", t("cmd.open"));

  const shell = document.createElement("div");
  shell.className = "kr-cmd-shell";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "kr-cmd-input";
  input.placeholder = t("cmd.placeholder");
  input.setAttribute("aria-label", t("cmd.placeholder"));
  input.setAttribute("autocomplete", "off");
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-controls", listId);

  const list = document.createElement("div");
  list.id = listId;
  list.className = "kr-cmd-list";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", t("cmd.open"));

  const foot = document.createElement("div");
  foot.className = "kr-cmd-foot";
  const hint = document.createElement("span");
  hint.textContent = t("cmd.hint");
  foot.append(hint);

  shell.append(input, list, foot);
  dialog.append(shell);
  document.body.append(dialog);

  let filtered: CommandItem[] = [];
  let activeIdx = 0;

  const isDialogOpen = (): boolean => Boolean(dialog.open || dialog.hasAttribute("open"));

  const closePalette = () => {
    if (isDialogOpen()) {
      if (typeof dialog.close === "function") dialog.close();
      else dialog.removeAttribute("open");
    }
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  };

  dialog.addEventListener("close", () => {
    input.setAttribute("aria-expanded", "false");
    input.removeAttribute("aria-activedescendant");
  });

  const syncActiveOption = (optionNodes?: HTMLElement[]) => {
    const nodes = optionNodes ?? Array.from(list.querySelectorAll<HTMLElement>(".kr-cmd-item"));
    let activeId = "";
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i]!;
      const isActive = i === activeIdx;
      node.classList.toggle("is-active", isActive);
      node.setAttribute("aria-selected", String(isActive));
      if (isActive) activeId = node.id;
    }
    if (activeId) input.setAttribute("aria-activedescendant", activeId);
    else input.removeAttribute("aria-activedescendant");
  };

  const render = () => {
    const q = input.value.trim().toLowerCase();
    const all = getItems();
    filtered = q
      ? all.filter((it) => `${it.label} ${it.category}`.toLowerCase().includes(q))
      : all;
    activeIdx = Math.min(activeIdx, Math.max(0, filtered.length - 1));
    input.setAttribute("aria-expanded", String(isDialogOpen()));
    if (!filtered.length) {
      input.removeAttribute("aria-activedescendant");
      const empty = document.createElement("div");
      empty.className = "kr-cmd-empty";
      empty.textContent = t("cmd.empty");
      list.replaceChildren(empty);
      return;
    }
    const nodes = filtered.map((it, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      const safeKey = it.id.replace(/[^a-zA-Z0-9_-]/g, "-");
      btn.id = `${listId}-opt-${idx}-${safeKey}`;
      btn.setAttribute("role", "option");
      const isActive = idx === activeIdx;
      btn.setAttribute("aria-selected", String(isActive));
      btn.className = `kr-cmd-item${isActive ? " is-active" : ""}`;
      const lbl = document.createElement("span");
      lbl.textContent = it.label;
      const cat = document.createElement("span");
      cat.className = "kr-cmd-cat";
      cat.textContent = it.category;
      btn.append(lbl, cat);
      btn.addEventListener("mouseenter", () => {
        activeIdx = idx;
        syncActiveOption();
      });
      btn.addEventListener("click", () => {
        closePalette();
        it.run();
      });
      return btn;
    });
    list.replaceChildren(...nodes);
    syncActiveOption(nodes);
  };

  const open = () => {
    input.value = "";
    activeIdx = 0;
    if (!isDialogOpen()) {
      if (typeof dialog.showModal === "function") dialog.showModal();
      else dialog.setAttribute("open", "");
    }
    input.setAttribute("aria-expanded", "true");
    render();
    queueMicrotask(() => input.focus());
  };

  input.addEventListener("input", () => { activeIdx = 0; render(); });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" && filtered.length) {
      ev.preventDefault();
      activeIdx = (activeIdx + 1) % filtered.length;
      render();
      list.querySelector(".is-active")?.scrollIntoView?.({ block: "nearest" });
    } else if (ev.key === "ArrowUp" && filtered.length) {
      ev.preventDefault();
      activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
      render();
      list.querySelector(".is-active")?.scrollIntoView?.({ block: "nearest" });
    } else if (ev.key === "Enter" && filtered[activeIdx]) {
      ev.preventDefault();
      const chosen = filtered[activeIdx]!;
      closePalette();
      chosen.run();
    }
  });
  dialog.addEventListener("click", (ev) => {
    if (ev.target === dialog) closePalette();
  });

  // Subtle topbar pill trigger
  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "kr-cmd-trigger";
  trigger.textContent = "Ctrl+K";
  trigger.title = t("cmd.open");
  trigger.addEventListener("click", open);
  const settingsBtn = document.getElementById("kr-settings-open");
  if (settingsBtn?.parentElement) settingsBtn.parentElement.insertBefore(trigger, settingsBtn);
  else document.querySelector(".topbar")?.append(trigger);

  window.addEventListener("keydown", (ev) => {
    if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "k") {
      if (isDialogOpen()) {
        ev.preventDefault();
        closePalette();
        return;
      }
      if (document.querySelector("dialog[open]")) return;
      ev.preventDefault();
      open();
    }
  });

  return { open };
}
