// Sleek Ctrl+K command palette for fast keyboard-first navigation across Skimre modules & actions.
import "./commandPalette.css";
import { t } from "../i18n";

export interface CommandItem {
  id: string;
  label: string;
  category: string;
  run: () => void;
}

export function initCommandPalette(getItems: () => CommandItem[]): { open: () => void } {
  const dialog = document.createElement("dialog");
  dialog.className = "kr-cmd-dlg";
  dialog.setAttribute("aria-label", t("cmd.open"));

  const shell = document.createElement("div");
  shell.className = "kr-cmd-shell";

  const input = document.createElement("input");
  input.type = "text";
  input.className = "kr-cmd-input";
  input.placeholder = t("cmd.placeholder");
  input.setAttribute("autocomplete", "off");

  const list = document.createElement("div");
  list.className = "kr-cmd-list";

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

  const render = () => {
    const q = input.value.trim().toLowerCase();
    const all = getItems();
    filtered = q
      ? all.filter((it) => `${it.label} ${it.category}`.toLowerCase().includes(q))
      : all;
    activeIdx = Math.min(activeIdx, Math.max(0, filtered.length - 1));
    if (!filtered.length) {
      const empty = document.createElement("div");
      empty.className = "kr-cmd-empty";
      empty.textContent = t("cmd.empty");
      list.replaceChildren(empty);
      return;
    }
    const nodes = filtered.map((it, idx) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `kr-cmd-item${idx === activeIdx ? " is-active" : ""}`;
      const lbl = document.createElement("span");
      lbl.textContent = it.label;
      const cat = document.createElement("span");
      cat.className = "kr-cmd-cat";
      cat.textContent = it.category;
      btn.append(lbl, cat);
      btn.addEventListener("mouseenter", () => {
        activeIdx = idx;
        list.querySelectorAll(".kr-cmd-item").forEach((n, i) => n.classList.toggle("is-active", i === activeIdx));
      });
      btn.addEventListener("click", () => {
        dialog.close();
        it.run();
      });
      return btn;
    });
    list.replaceChildren(...nodes);
  };

  const open = () => {
    input.value = "";
    activeIdx = 0;
    render();
    if (!dialog.open) dialog.showModal();
    queueMicrotask(() => input.focus());
  };

  input.addEventListener("input", () => { activeIdx = 0; render(); });
  input.addEventListener("keydown", (ev) => {
    if (ev.key === "ArrowDown" && filtered.length) {
      ev.preventDefault();
      activeIdx = (activeIdx + 1) % filtered.length;
      render();
      list.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
    } else if (ev.key === "ArrowUp" && filtered.length) {
      ev.preventDefault();
      activeIdx = (activeIdx - 1 + filtered.length) % filtered.length;
      render();
      list.querySelector(".is-active")?.scrollIntoView({ block: "nearest" });
    } else if (ev.key === "Enter" && filtered[activeIdx]) {
      ev.preventDefault();
      const chosen = filtered[activeIdx]!;
      dialog.close();
      chosen.run();
    }
  });
  dialog.addEventListener("click", (ev) => {
    if (ev.target === dialog) dialog.close();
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
      if (dialog.open) {
        ev.preventDefault();
        dialog.close();
        return;
      }
      if (document.querySelector("dialog[open], .backup-overlay:not([hidden])")) return;
      ev.preventDefault();
      open();
    }
  });

  return { open };
}
