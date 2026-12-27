/** Reusable darkroom modal helpers replacing browser window.prompt / window.alert. */
import { t } from "../i18n";

const restoreFocus = (prev: Element | null) => {
  if (prev instanceof HTMLElement && prev.isConnected) prev.focus();
};

export function darkPrompt(
  title: string,
  message: string,
  defaultValue = "",
  options?: { placeholder?: string; maxLength?: number },
): Promise<string | null> {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    let settled = false;
    const finish = (value: string | null) => {
      if (settled) return;
      settled = true;
      restoreFocus(prevFocus);
      resolve(value);
    };

    const modal = document.createElement("dialog");
    modal.className = "kr-neg-preset-dialog";
    modal.setAttribute("aria-label", title);

    const heading = document.createElement("h3");
    heading.textContent = title;

    const desc = document.createElement("p");
    desc.className = "kr-dark-dialog-body";
    desc.style.margin = "0 0 10px";
    desc.textContent = message;

    const input = document.createElement("input");
    input.type = "text";
    input.value = defaultValue;
    if (options?.placeholder) input.placeholder = options.placeholder;
    if (options?.maxLength) input.maxLength = options.maxLength;

    const row = document.createElement("div");
    row.className = "kr-neg-preset-row";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = t("action.cancel");
    cancelBtn.addEventListener("click", () => {
      finish(null);
      modal.close();
    });

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = "is-primary";
    okBtn.textContent = "OK";
    const submit = () => {
      finish(input.value);
      modal.close();
    };
    okBtn.addEventListener("click", submit);
    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") {
        ev.preventDefault();
        submit();
      }
    });

    modal.addEventListener("cancel", () => finish(null));
    modal.addEventListener("close", () => {
      modal.remove();
      finish(null);
    }, { once: true });

    row.append(cancelBtn, okBtn);
    modal.append(heading, desc, input, row);
    document.body.append(modal);
    modal.showModal();
    input.focus();
    input.select();
  });
}

export function darkConfirm(
  title: string,
  message: string,
  options?: { confirmLabel?: string; cancelLabel?: string; danger?: boolean },
): Promise<boolean> {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    let settled = false;
    const finish = (value: boolean) => {
      if (settled) return;
      settled = true;
      restoreFocus(prevFocus);
      resolve(value);
    };

    const modal = document.createElement("dialog");
    modal.className = "kr-neg-preset-dialog";
    modal.setAttribute("aria-label", title);

    const heading = document.createElement("h3");
    heading.textContent = title;

    const desc = document.createElement("p");
    desc.className = "kr-dark-dialog-body";
    desc.style.margin = "0 0 14px";
    desc.textContent = message;

    const row = document.createElement("div");
    row.className = "kr-neg-preset-row";

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.textContent = options?.cancelLabel ?? t("action.cancel");
    cancelBtn.addEventListener("click", () => {
      finish(false);
      modal.close();
    });

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = options?.danger ? "is-danger" : "is-primary";
    okBtn.textContent = options?.confirmLabel ?? "OK";
    okBtn.addEventListener("click", () => {
      finish(true);
      modal.close();
    });

    modal.addEventListener("cancel", () => finish(false));
    modal.addEventListener("close", () => {
      modal.remove();
      finish(false);
    }, { once: true });

    row.append(cancelBtn, okBtn);
    modal.append(heading, desc, row);
    document.body.append(modal);
    modal.showModal();
    cancelBtn.focus();
  });
}

export function darkAlert(title: string, message: string): Promise<void> {
  return new Promise((resolve) => {
    const prevFocus = document.activeElement;
    const modal = document.createElement("dialog");
    modal.className = "kr-neg-preset-dialog";
    modal.setAttribute("aria-label", title);

    const heading = document.createElement("h3");
    heading.textContent = title;

    const desc = document.createElement("p");
    desc.className = "kr-dark-dialog-body";
    desc.style.margin = "0 0 14px";
    desc.textContent = message;

    const row = document.createElement("div");
    row.className = "kr-neg-preset-row";

    const okBtn = document.createElement("button");
    okBtn.type = "button";
    okBtn.className = "is-primary";
    okBtn.textContent = "OK";
    okBtn.addEventListener("click", () => modal.close());

    modal.addEventListener("close", () => {
      modal.remove();
      restoreFocus(prevFocus);
      resolve();
    }, { once: true });

    row.append(okBtn);
    modal.append(heading, desc, row);
    document.body.append(modal);
    modal.showModal();
    okBtn.focus();
  });
}
