// Enkel, tilgjengelig hurtigmeny (høyreklikk). Én meny om gangen.
import "./contextMenu.css";

export type MenuEntry =
  | "separator"
  | {
      label: string;
      action: () => void;
      disabled?: boolean;
      /** Viser hake (avkrysningsvalg). */
      checked?: boolean;
      danger?: boolean;
    };

let current: { el: HTMLElement; cleanup: () => void; returnFocus: Element | null } | null = null;

export function closeContextMenu(): void {
  if (!current) return;
  const { el, cleanup, returnFocus } = current;
  current = null;
  cleanup();
  el.remove();
  if (returnFocus instanceof HTMLElement) returnFocus.focus();
}

export function showContextMenu(x: number, y: number, entries: MenuEntry[]): void {
  closeContextMenu();
  const returnFocus = document.activeElement;

  const menu = document.createElement("div");
  menu.className = "ctx-menu";
  menu.setAttribute("role", "menu");

  const buttons: HTMLButtonElement[] = [];
  for (const entry of entries) {
    if (entry === "separator") {
      const sep = document.createElement("div");
      sep.className = "ctx-sep";
      sep.setAttribute("role", "separator");
      menu.append(sep);
      continue;
    }
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "ctx-item";
    btn.disabled = entry.disabled ?? false;
    btn.classList.toggle("danger", entry.danger ?? false);
    if (entry.checked !== undefined) {
      btn.setAttribute("role", "menuitemcheckbox");
      btn.setAttribute("aria-checked", String(entry.checked));
    } else {
      btn.setAttribute("role", "menuitem");
    }
    const check = document.createElement("span");
    check.className = "ctx-check";
    check.textContent = entry.checked ? "✓" : "";
    const label = document.createElement("span");
    label.textContent = entry.label;
    btn.append(check, label);
    btn.addEventListener("click", () => {
      closeContextMenu();
      entry.action();
    });
    menu.append(btn);
    buttons.push(btn);
  }

  document.body.append(menu);

  // Hold menyen innenfor vinduet.
  const rect = menu.getBoundingClientRect();
  const left = Math.max(4, Math.min(x, window.innerWidth - rect.width - 4));
  const top = Math.max(4, Math.min(y, window.innerHeight - rect.height - 4));
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;

  const enabled = (): HTMLButtonElement[] => buttons.filter((b) => !b.disabled);
  const move = (delta: number): void => {
    const list = enabled();
    if (list.length === 0) return;
    const i = list.indexOf(document.activeElement as HTMLButtonElement);
    const next = list[(i + delta + list.length) % list.length];
    next?.focus();
  };

  const onKey = (ev: KeyboardEvent): void => {
    switch (ev.key) {
      case "Escape":
        ev.preventDefault();
        closeContextMenu();
        break;
      case "ArrowDown":
        ev.preventDefault();
        move(1);
        break;
      case "ArrowUp":
        ev.preventDefault();
        move(-1);
        break;
      case "Tab":
        closeContextMenu();
        break;
    }
  };
  const onPointer = (ev: PointerEvent): void => {
    if (!menu.contains(ev.target as Node)) closeContextMenu();
  };
  const onWindowChange = (): void => closeContextMenu();

  document.addEventListener("keydown", onKey, true);
  document.addEventListener("pointerdown", onPointer, true);
  window.addEventListener("blur", onWindowChange);
  window.addEventListener("resize", onWindowChange);
  document.addEventListener("scroll", onWindowChange, true);

  current = {
    el: menu,
    returnFocus,
    cleanup: () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("pointerdown", onPointer, true);
      window.removeEventListener("blur", onWindowChange);
      window.removeEventListener("resize", onWindowChange);
      document.removeEventListener("scroll", onWindowChange, true);
    },
  };
  enabled()[0]?.focus();
}
