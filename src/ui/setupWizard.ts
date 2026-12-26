// Guided first-run setup wizard: language, editor mode, library root folder(s), and default paths.
import { open as openDirDialog } from "@tauri-apps/plugin-dialog";
import { api, getAppConfig, saveAppConfig, type AppConfigView, type RootInfo } from "../api";
import { applyHtmlTranslations, getLocale, setLocale, t, type Locale } from "../i18n";
import { openHelpDialog } from "./helpDialog";
import "./setupWizard.css";

const SETUP_DONE_KEY = "kornrom.setupDone.v1";
const EDITOR_MODE_KEY = "kornrom.ui31.mode.v1";

export function isSetupWizardDone(): boolean {
  try {
    return localStorage.getItem(SETUP_DONE_KEY) === "1";
  } catch {
    return true;
  }
}

export function markSetupWizardDone(): void {
  try {
    localStorage.setItem(SETUP_DONE_KEY, "1");
  } catch {
    // Ignore storage quota / privacy mode errors
  }
}

let activeDlg: HTMLDialogElement | null = null;

export function maybeOpenSetupWizard(rootCount: number, onDone?: () => void): boolean {
  if (rootCount > 0 || isSetupWizardDone()) return false;
  openSetupWizard(onDone);
  return true;
}

export function openSetupWizard(onDone?: () => void): void {
  if (activeDlg?.open) {
    activeDlg.focus();
    return;
  }

  let step = 0; // 0: language/mode, 1: root folders, 2: default paths, 3: done
  let language: Locale = getLocale();
  let editorMode: "simple" | "advanced" = "simple";
  let loaded: AppConfigView | null = null;
  let importDestDir: string | null = null;
  let exportDestDir: string | null = null;
  let backupDir: string | null = null;
  let telemetryOptIn = false;
  let roots: RootInfo[] = [];
  let errText = "";

  try {
    editorMode = localStorage.getItem(EDITOR_MODE_KEY) === "advanced" ? "advanced" : "simple";
  } catch {
    // default simple
  }

  const dlg = document.createElement("dialog");
  dlg.className = "kr-setup-dlg";
  dlg.setAttribute("aria-label", t("setup.title"));

  const head = document.createElement("div");
  head.className = "kr-setup-head";
  const h2 = document.createElement("h2");
  head.append(h2);

  const stepsBar = document.createElement("div");
  stepsBar.className = "kr-setup-steps";
  const body = document.createElement("div");
  body.className = "kr-setup-body";

  const foot = document.createElement("div");
  foot.className = "kr-setup-foot";
  const skipBtn = document.createElement("button");
  skipBtn.type = "button";
  skipBtn.className = "small";
  const footRight = document.createElement("div");
  footRight.className = "kr-setup-foot-right";
  const backBtn = document.createElement("button");
  backBtn.type = "button";
  backBtn.className = "small";
  const nextBtn = document.createElement("button");
  nextBtn.type = "button";
  nextBtn.className = "small is-primary";
  footRight.append(backBtn, nextBtn);
  foot.append(skipBtn, footRight);

  dlg.append(head, stepsBar, body, foot);

  const refreshRoots = async (): Promise<void> => {
    try {
      roots = await api.libraryOverview();
    } catch {
      roots = [];
    }
    if (activeDlg === dlg && (step === 1 || step === 3)) render();
  };

  const makePathRow = (
    labelText: string,
    val: string | null,
    fallback: string,
    onPick: (p: string) => void,
    onClear: () => void,
  ): HTMLElement => {
    const field = document.createElement("div");
    field.className = "kr-setup-field";
    const lbl = document.createElement("div");
    lbl.className = "kr-setup-label";
    lbl.textContent = labelText;
    const row = document.createElement("div");
    row.className = "kr-setup-path-row";
    const pathEl = document.createElement("div");
    pathEl.className = `kr-setup-path${val ? "" : " is-empty"}`;
    pathEl.textContent = val ?? fallback;
    if (val) pathEl.title = val;
    const pick = document.createElement("button");
    pick.type = "button";
    pick.className = "small";
    pick.textContent = t("action.chooseFolder");
    pick.addEventListener("click", async () => {
      try {
        const picked = await openDirDialog({ directory: true, multiple: false, title: labelText });
        if (typeof picked === "string") {
          onPick(picked);
          render();
        }
      } catch (err) {
        errText = String(err);
        render();
      }
    });
    const clr = document.createElement("button");
    clr.type = "button";
    clr.className = "small";
    clr.textContent = t("action.useDefault");
    clr.disabled = !val;
    clr.addEventListener("click", () => {
      onClear();
      render();
    });
    row.append(pathEl, pick, clr);
    field.append(lbl, row);
    return field;
  };

  const render = (): void => {
    h2.textContent = t("setup.title");
    skipBtn.textContent = t("setup.skip");
    backBtn.textContent = t("setup.back");
    backBtn.hidden = step === 0;
    nextBtn.textContent = step === 3 ? t("setup.finish") : t("setup.next");

    const stepLabels = [t("setup.step1"), t("setup.step2"), t("setup.step3"), t("setup.step4")];
    stepsBar.replaceChildren(
      ...stepLabels.map((lbl, i) => {
        const span = document.createElement("span");
        span.className = `kr-setup-step-pill${i === step ? " is-active" : i < step ? " is-done" : ""}`;
        span.textContent = `${i + 1}. ${lbl}`;
        return span;
      }),
    );

    const nodes: HTMLElement[] = [];

    if (step === 0) {
      const intro = document.createElement("p");
      intro.className = "kr-setup-intro";
      intro.textContent = t("setup.intro1");
      nodes.push(intro);

      const langField = document.createElement("div");
      langField.className = "kr-setup-field";
      const langLbl = document.createElement("div");
      langLbl.className = "kr-setup-label";
      langLbl.textContent = t("setup.langLabel");
      const langSeg = document.createElement("div");
      langSeg.className = "kr-setup-seg";
      for (const [code, label] of [
        ["nb", "Norsk bokmål"],
        ["en", "English"],
        ["se", "Davvisámegiella"],
      ] as const) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.setAttribute("aria-pressed", String(language === code));
        b.addEventListener("click", () => {
          language = code;
          setLocale(code);
          applyHtmlTranslations();
          render();
        });
        langSeg.append(b);
      }
      langField.append(langLbl, langSeg);
      nodes.push(langField);

      const modeField = document.createElement("div");
      modeField.className = "kr-setup-field";
      const modeLbl = document.createElement("div");
      modeLbl.className = "kr-setup-label";
      modeLbl.textContent = t("setup.modeLabel");
      const modeSeg = document.createElement("div");
      modeSeg.className = "kr-setup-seg";
      for (const [code, label] of [
        ["simple", t("setup.modeSimple")],
        ["advanced", t("setup.modeAdvanced")],
      ] as const) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = label;
        b.setAttribute("aria-pressed", String(editorMode === code));
        b.addEventListener("click", () => {
          editorMode = code;
          render();
        });
        modeSeg.append(b);
      }
      modeField.append(modeLbl, modeSeg);
      nodes.push(modeField);
    } else if (step === 1) {
      const intro = document.createElement("p");
      intro.className = "kr-setup-intro";
      intro.textContent = t("setup.intro2");
      nodes.push(intro);

      const addRow = document.createElement("div");
      const addBtn = document.createElement("button");
      addBtn.type = "button";
      addBtn.className = "small is-primary";
      addBtn.textContent = t("settings.roots.add");
      addBtn.addEventListener("click", async () => {
        try {
          const picked = await openDirDialog({ directory: true, multiple: true, title: t("settings.roots.add") });
          const paths = Array.isArray(picked) ? picked : picked ? [picked] : [];
          if (!paths.length) return;
          const res = await api.addLibraryRoots(paths);
          errText = res.skipped.map((s) => `${s.path}: ${s.reason}`).join("\n");
          await refreshRoots();
          window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
        } catch (err) {
          errText = String(err);
          render();
        }
      });
      addRow.append(addBtn);
      nodes.push(addRow);

      const list = document.createElement("div");
      list.className = "kr-setup-roots";
      if (!roots.length) {
        const empty = document.createElement("p");
        empty.className = "kr-setup-intro";
        empty.textContent = t("settings.roots.empty");
        list.append(empty);
      } else {
        for (const r of roots) {
          const row = document.createElement("div");
          row.className = "kr-setup-root-row";
          const meta = document.createElement("div");
          meta.className = "kr-setup-root-meta";
          const nm = document.createElement("span");
          nm.className = "kr-setup-root-name";
          nm.textContent = r.name;
          const pt = document.createElement("span");
          pt.className = "kr-setup-root-path";
          pt.textContent = r.path;
          pt.title = r.path;
          meta.append(nm, pt);
          const rm = document.createElement("button");
          rm.type = "button";
          rm.className = "small";
          rm.textContent = t("settings.roots.remove");
          rm.addEventListener("click", async () => {
            try {
              await api.removeLibraryRoot(r.id);
              await refreshRoots();
              window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
            } catch (err) {
              errText = String(err);
              render();
            }
          });
          row.append(meta, rm);
          list.append(row);
        }
      }
      nodes.push(list);
    } else if (step === 2) {
      const intro = document.createElement("p");
      intro.className = "kr-setup-intro";
      intro.textContent = t("setup.intro3");
      nodes.push(
        intro,
        makePathRow(t("settings.importDest.label"), importDestDir, t("settings.importDest.empty"), (p) => { importDestDir = p; }, () => { importDestDir = null; }),
        makePathRow(t("settings.exportDest.label"), exportDestDir, t("settings.exportDest.empty"), (p) => { exportDestDir = p; }, () => { exportDestDir = null; }),
        makePathRow(
          t("settings.backupDir.label"),
          backupDir,
          loaded?.defaultBackupDir ?? t("settings.backupDir.empty"),
          (p) => { backupDir = p; },
          () => { backupDir = null; },
        ),
      );
    } else {
      const intro = document.createElement("p");
      intro.className = "kr-setup-intro";
      intro.textContent = t("setup.intro4");
      const summary = document.createElement("p");
      summary.className = "kr-setup-summary";
      summary.textContent = [
        `${t("setup.langLabel")}: ${language === "nb" ? "Norsk bokmål" : language === "se" ? "Davvisámegiella" : "English"}`,
        `${t("setup.modeLabel")}: ${editorMode === "advanced" ? t("setup.modeAdvanced") : t("setup.modeSimple")}`,
        `${t("settings.roots.label")}: ${roots.length}`,
        `${t("settings.backupDir.label")}: ${backupDir ?? loaded?.defaultBackupDir ?? "—"}`,
      ].join("\n");
      const fbNote = document.createElement("p");
      fbNote.className = "welcome-feedback";
      const fbSpan = document.createElement("span");
      fbSpan.textContent = t("welcome.feedbackNote");
      const fbBtn = document.createElement("button");
      fbBtn.type = "button";
      fbBtn.className = "link";
      fbBtn.textContent = t("welcome.feedbackBtn");
      fbBtn.addEventListener("click", () => {
        markSetupWizardDone();
        dlg.close();
        openHelpDialog("feedback");
      });
      fbNote.append(fbSpan, fbBtn);
      const telRow = document.createElement("label");
      telRow.className = "kr-setup-check";
      const telBox = document.createElement("input");
      telBox.type = "checkbox";
      telBox.checked = telemetryOptIn;
      telBox.addEventListener("change", () => {
        telemetryOptIn = telBox.checked;
      });
      const telCopy = document.createElement("span");
      telCopy.textContent = t("settings.telemetry.optIn");
      telRow.append(telBox, telCopy);
      const telHint = document.createElement("p");
      telHint.className = "kr-setup-intro";
      telHint.textContent = t("setup.telemetryHint");

      nodes.push(intro, summary, telRow, telHint, fbNote);
    }

    if (errText) {
      const errP = document.createElement("p");
      errP.className = "kr-setup-err";
      errP.textContent = errText;
      nodes.push(errP);
    }

    body.replaceChildren(...nodes);
  };

  const finish = async (): Promise<void> => {
    nextBtn.disabled = true;
    errText = "";
    try {
      await saveAppConfig({
        language,
        importDestDir,
        importSubfolderMode: loaded?.importSubfolderMode ?? "none",
        importSubfolderTemplate: loaded?.importSubfolderTemplate ?? "{YYYY}/{YY}{MM}{DD}",
        exportDestDir,
        defaultExportFormat: loaded?.defaultExportFormat ?? "jpeg",
        defaultExportQuality: loaded?.defaultExportQuality ?? 90,
        defaultNegativeMode: loaded?.defaultNegativeMode ?? "color",
        backupDir,
        autoBackupKeep: loaded?.autoBackupKeep ?? 14,
        telemetryOptIn,
        telemetryEndpoint: loaded?.telemetryEndpoint ?? null,
        telemetryReadToken: loaded?.telemetryReadToken ?? null,
      });
      try {
        localStorage.setItem(EDITOR_MODE_KEY, editorMode);
      } catch {
        // ignore
      }
      setLocale(language);
      applyHtmlTranslations();
      markSetupWizardDone();
      dlg.close();
      window.dispatchEvent(new CustomEvent("kornrom:lightroom-imported"));
      onDone?.();
    } catch (err) {
      errText = String(err);
      nextBtn.disabled = false;
      render();
    }
  };

  skipBtn.addEventListener("click", () => {
    markSetupWizardDone();
    dlg.close();
  });
  backBtn.addEventListener("click", () => {
    if (step > 0) {
      step -= 1;
      errText = "";
      render();
    }
  });
  nextBtn.addEventListener("click", () => {
    if (step < 3) {
      step += 1;
      errText = "";
      render();
    } else {
      void finish();
    }
  });
  dlg.addEventListener("close", () => {
    dlg.remove();
    if (activeDlg === dlg) activeDlg = null;
  }, { once: true });

  document.body.append(dlg);
  activeDlg = dlg;
  render();
  dlg.showModal();

  void Promise.all([
    getAppConfig().then((cfg) => {
      loaded = cfg;
      language = cfg.language;
      importDestDir = cfg.importDestDir;
      exportDestDir = cfg.exportDestDir;
      backupDir = cfg.backupDir;
      telemetryOptIn = Boolean(cfg.telemetryOptIn);
    }).catch(() => {}),
    api.libraryOverview().then((r) => { roots = r; }).catch(() => {}),
  ]).then(() => {
    if (activeDlg === dlg) render();
  });
}
