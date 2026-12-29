// UI-22 + UX-2.4: trygg kopiering med miniatyrbilder og duplikatindikator.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { getAppConfig } from "../api";
import { t } from "../i18n";
import { FILM_STOCK_CATALOG, filmStockTags } from "../negative/filmStocks";
import "./photoImportDialog.css";

type Candidate = { relativePath: string; size: number };
type Outcome = { relativePath: string; destRelativePath?: string; copied: boolean; message: string };
type DuplicateInfo = { relativePath: string; sameSize: boolean; existingSize: number };
type RollOption = { id: number; name: string; filmStock: string };

const THUMB_CONCURRENCY = 2;

function formatMiB(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KiB`;
  return `${(bytes / 1048576).toFixed(1)} MiB`;
}

function fileNameOnly(rel: string): string {
  const idx = rel.lastIndexOf("/");
  return idx >= 0 ? rel.slice(idx + 1) : rel;
}

export function initPhotoImportDialog(register: (path: string) => Promise<void>): void {
  if (document.getElementById("kr22-import-open")) return;
  const add = document.getElementById("add-root");
  if (!add?.parentElement) return;
  const trigger = document.createElement("button");
  trigger.id = "kr22-import-open";
  trigger.type = "button";
  trigger.className = "small";
  trigger.textContent = t("import.open");
  add.insertAdjacentElement("afterend", trigger);

  const dialog = document.createElement("dialog");
  dialog.className = "kr22-dialog";
  dialog.setAttribute("aria-label", t("import.dialogAria"));

  const title = document.createElement("h2");
  title.textContent = t("import.title");
  const sourceBtn = document.createElement("button");
  sourceBtn.type = "button";
  sourceBtn.textContent = t("import.pickSource");
  const sourceText = document.createElement("p");
  sourceText.className = "kr22-path";
  const destBtn = document.createElement("button");
  destBtn.type = "button";
  destBtn.textContent = t("import.pickDest");
  const destText = document.createElement("p");
  destText.className = "kr22-path";

  const rollRow = document.createElement("div");
  rollRow.className = "kr22-roll-row";
  const rollLabel = document.createElement("label");
  rollLabel.htmlFor = "kr22-roll-select";
  rollLabel.textContent = t("import.rollOptional");
  const rollSelect = document.createElement("select");
  rollSelect.id = "kr22-roll-select";
  const newRollWrap = document.createElement("div");
  newRollWrap.className = "kr22-new-roll";
  newRollWrap.hidden = true;
  const newRollName = document.createElement("input");
  newRollName.type = "text";
  newRollName.maxLength = 80;
  newRollName.placeholder = t("import.newRollName");
  const newRollStock = document.createElement("input");
  newRollStock.type = "text";
  newRollStock.maxLength = 120;
  newRollStock.placeholder = t("import.newRollStock");
  newRollWrap.append(newRollName, newRollStock);
  const filmTagRow = document.createElement("div");
  filmTagRow.className = "kr22-roll-row";
  const filmTagLabel = document.createElement("label");
  filmTagLabel.htmlFor = "kr22-film-tag-input";
  filmTagLabel.textContent = t("import.filmTagLabel");
  const filmTagList = document.createElement("datalist");
  filmTagList.id = "kr22-film-tag-list";
  filmTagList.replaceChildren(
    ...FILM_STOCK_CATALOG.map((s) => {
      const o = document.createElement("option");
      o.value = s.label;
      return o;
    }),
  );
  const filmTagInput = document.createElement("input");
  filmTagInput.id = "kr22-film-tag-input";
  filmTagInput.type = "text";
  filmTagInput.maxLength = 80;
  filmTagInput.setAttribute("list", filmTagList.id);
  filmTagInput.placeholder = t("import.filmTagPh");
  filmTagInput.title = t("import.filmTagTip");
  newRollStock.setAttribute("list", filmTagList.id);
  filmTagInput.addEventListener("change", () => {
    if (!newRollStock.value.trim() && filmTagInput.value.trim()) {
      newRollStock.value = filmTagInput.value.trim();
    }
  });
  filmTagRow.append(filmTagLabel, filmTagInput, filmTagList);
  rollSelect.addEventListener("change", () => {
    newRollWrap.hidden = rollSelect.value !== "__new__";
    if (!newRollWrap.hidden) {
      if (!newRollStock.value.trim() && filmTagInput.value.trim()) {
        newRollStock.value = filmTagInput.value.trim();
      }
      newRollName.focus();
    }
  });
  rollRow.append(rollLabel, rollSelect, newRollWrap);

  const loadRolls = async (): Promise<void> => {
    const prev = rollSelect.value;
    try {
      const rolls = await invoke<RollOption[]>("list_film_rolls");
      const opts = [
        new Option(t("import.noRoll"), ""),
        ...rolls.map((r) => new Option(r.filmStock ? `${r.name} · ${r.filmStock}` : r.name, String(r.id))),
        new Option(t("import.newRollOpt"), "__new__"),
      ];
      rollSelect.replaceChildren(...opts);
      rollSelect.value = opts.some((o) => o.value === prev) ? prev : "";
      newRollWrap.hidden = rollSelect.value !== "__new__";
    } catch {
      rollSelect.replaceChildren(new Option(t("import.noRoll"), ""), new Option(t("import.newRollOpt"), "__new__"));
    }
  };

  const choose = document.createElement("div");
  choose.className = "kr22-choose";
  const all = document.createElement("button");
  all.type = "button";
  all.textContent = t("import.selectAll");
  const onlyNew = document.createElement("button");
  onlyNew.type = "button";
  onlyNew.textContent = t("import.selectOnlyNew");
  const none = document.createElement("button");
  none.type = "button";
  none.textContent = t("import.selectNone");
  const previewToggle = document.createElement("label");
  previewToggle.className = "kr22-preview-toggle";
  const previewCheck = document.createElement("input");
  previewCheck.type = "checkbox";
  previewCheck.checked = true;
  const previewText = document.createElement("span");
  previewText.textContent = t("import.showPreviews");
  previewToggle.append(previewCheck, previewText);
  const shiftHint = document.createElement("span");
  shiftHint.className = "kr22-shift-hint";
  shiftHint.textContent = t("import.shiftHint");
  choose.append(all, onlyNew, none, shiftHint, previewToggle);

  const list = document.createElement("div");
  list.className = "kr22-list kr22-grid";
  list.setAttribute("aria-label", t("import.gridAria"));

  const summary = document.createElement("p");
  summary.className = "kr22-summary";
  summary.setAttribute("aria-live", "polite");
  const busyBar = document.createElement("progress");
  busyBar.hidden = true;
  busyBar.style.width = "100%";

  const copy = document.createElement("button");
  copy.type = "button";
  copy.className = "is-primary";
  copy.textContent = t("import.copyBtn");
  const close = document.createElement("button");
  close.type = "button";
  close.textContent = t("import.closeBtn");
  const foot = document.createElement("div");
  foot.className = "kr22-actions";
  foot.append(close, copy);

  dialog.append(title, sourceBtn, sourceText, destBtn, destText, rollRow, filmTagRow, list, choose, summary, busyBar, foot);
  document.body.append(dialog);

  let source = "";
  let destination = "";
  let subfolderMode: string = "none";
  let subfolderTemplate = "{YYYY}/{YY}{MM}{DD}";
  let files: Candidate[] = [];
  let duplicates = new Map<string, DuplicateInfo>();
  const selected = new Set<string>();
  let lastAnchorIndex: number | null = null;
  const thumbUrls = new Map<string, string>();
  const thumbRequested = new Set<string>();
  const thumbDone = new Set<string>();
  const visibleRels = new Set<string>();
  const cardRefs = new Map<string, { card: HTMLLabelElement; media: HTMLDivElement; check: HTMLInputElement; file: Candidate; img: HTMLImageElement; placeholder: HTMLSpanElement }>();
  let thumbQueue: Array<{ rel: string; img: HTMLImageElement; placeholder: HTMLSpanElement }> = [];
  let activeThumbs = 0;
  let thumbEpoch = 0;
  let dupEpoch = 0;
  let checkingDuplicates = false;
  let previewsEnabled = true;
  let observer: IntersectionObserver | null = null;
  let busy = false;

  const clearThumbs = (): void => {
    thumbEpoch++;
    observer?.disconnect();
    observer = null;
    thumbQueue = [];
    thumbRequested.clear();
    thumbDone.clear();
    visibleRels.clear();
    for (const url of thumbUrls.values()) URL.revokeObjectURL(url);
    thumbUrls.clear();
  };

  const pauseAndDropQueuedThumbs = (): void => {
    for (const job of thumbQueue) {
      thumbRequested.delete(job.rel);
    }
    thumbQueue = [];
  };

  const pumpThumbs = (epoch: number): void => {
    if (busy || !previewsEnabled) return;
    while (activeThumbs < THUMB_CONCURRENCY && thumbQueue.length > 0 && epoch === thumbEpoch && !busy && previewsEnabled) {
      // LIFO: hent bildene brukeren nettopp scrollet til først, og hopp over kort som har rullet ut av syne.
      const job = thumbQueue.pop()!;
      if (!visibleRels.has(job.rel) || thumbUrls.has(job.rel) || thumbDone.has(job.rel)) {
        thumbRequested.delete(job.rel);
        continue;
      }
      activeThumbs++;
      const currentSource = source;
      invoke<ArrayBuffer>("import_preview_thumb", { source: currentSource, relativePath: job.rel })
        .then((buf) => {
          if (epoch !== thumbEpoch || source !== currentSource) return;
          thumbDone.add(job.rel);
          if (!buf || buf.byteLength === 0) {
            job.placeholder.textContent = t("import.noPreview");
            return;
          }
          const url = URL.createObjectURL(new Blob([buf], { type: "image/jpeg" }));
          thumbUrls.set(job.rel, url);
          job.img.src = url;
          job.img.hidden = false;
          job.placeholder.hidden = true;
        })
        .catch(() => {
          if (epoch === thumbEpoch) {
            thumbDone.add(job.rel);
            job.placeholder.textContent = "—";
          }
        })
        .finally(() => {
          activeThumbs--;
          if (epoch === thumbEpoch) {
            update();
            pumpThumbs(epoch);
          }
        });
    }
  };

  const enqueueVisibleThumbs = (epoch: number): void => {
    if (!previewsEnabled || busy) return;
    for (const rel of visibleRels) {
      if (thumbUrls.has(rel) || thumbDone.has(rel) || thumbRequested.has(rel)) continue;
      const ref = cardRefs.get(rel);
      if (!ref) continue;
      thumbRequested.add(rel);
      thumbQueue.push({ rel, img: ref.img, placeholder: ref.placeholder });
    }
    pumpThumbs(epoch);
  };

  const update = (): void => {
    const size = files.filter((f) => selected.has(f.relativePath)).reduce((sum, f) => sum + f.size, 0);
    const dupCount = duplicates.size;
    const dupPart = checkingDuplicates
      ? t("import.checkingDup")
      : dupCount > 0
        ? t("import.dupCount", { n: dupCount })
        : "";
    const thumbPart = previewsEnabled && files.length > 0 && (activeThumbs > 0 || thumbQueue.length > 0)
      ? t("import.loadingThumbs", { done: thumbDone.size, total: files.length })
      : "";
    summary.textContent = `${t("import.summary", { sel: selected.size, total: files.length, size: formatMiB(size), dup: dupPart })}${thumbPart}`;
    copy.disabled = busy || !source || !destination || selected.size === 0;
    onlyNew.disabled = busy || checkingDuplicates || files.length === 0 || dupCount === 0;
    all.disabled = busy || files.length === 0;
    none.disabled = busy || files.length === 0;
    sourceBtn.disabled = destBtn.disabled = busy;
    close.disabled = busy;
    busyBar.hidden = !busy;
    dialog.setAttribute("aria-busy", String(busy));
  };

  const patchDuplicatesInPlace = (): void => {
    for (const [rel, ref] of cardRefs) {
      const dup = duplicates.get(rel);
      ref.card.classList.toggle("is-duplicate", Boolean(dup?.sameSize));
      ref.card.classList.toggle("is-duplicate-diff", Boolean(dup && !dup.sameSize));
      ref.card.title = dup
        ? `${rel}\n${dup.sameSize ? t("import.dupSameTip") : t("import.dupDiffTip", { existing: formatMiB(dup.existingSize), incoming: formatMiB(ref.file.size) })}`
        : rel;
      const isSelected = selected.has(rel);
      ref.check.checked = isSelected;
      ref.card.classList.toggle("is-selected", isSelected);
      const existingBadge = ref.media.querySelector(".kr22-dup-badge");
      if (dup) {
        const badge = (existingBadge as HTMLSpanElement | null) ?? document.createElement("span");
        badge.className = dup.sameSize ? "kr22-dup-badge" : "kr22-dup-badge diff";
        badge.textContent = dup.sameSize ? t("import.dupBadgeSame") : t("import.dupBadgeDiff");
        if (!existingBadge) ref.media.append(badge);
      } else if (existingBadge) {
        existingBadge.remove();
      }
    }
    update();
  };

  const render = (resetThumbs = false): void => {
    if (resetThumbs) clearThumbs();
    else {
      observer?.disconnect();
      observer = null;
      visibleRels.clear();
    }
    cardRefs.clear();
    const epoch = thumbEpoch;
    list.replaceChildren();
    if (files.length === 0) {
      const empty = document.createElement("p");
      empty.className = "kr22-empty";
      empty.textContent = source ? t("import.emptySource") : t("import.emptyNoSource");
      list.append(empty);
      update();
      return;
    }
    const pendingJobs = new Map<Element, { rel: string; img: HTMLImageElement; placeholder: HTMLSpanElement }>();
    observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const job = pendingJobs.get(entry.target);
          if (!job) continue;
          if (!entry.isIntersecting) {
            visibleRels.delete(job.rel);
            continue;
          }
          visibleRels.add(job.rel);
          if (!previewsEnabled || thumbUrls.has(job.rel) || thumbDone.has(job.rel) || thumbRequested.has(job.rel)) continue;
          thumbRequested.add(job.rel);
          thumbQueue.push(job);
        }
        pumpThumbs(epoch);
      },
      { root: list, rootMargin: "120px" },
    );

    const frag = document.createDocumentFragment();
    for (let idx = 0; idx < files.length; idx++) {
      const f = files[idx];
      const dup = duplicates.get(f.relativePath);
      const card = document.createElement("label");
      card.className = "kr22-card";
      if (dup) card.classList.add(dup.sameSize ? "is-duplicate" : "is-duplicate-diff");
      card.title = dup
        ? `${f.relativePath}\n${dup.sameSize ? t("import.dupSameTip") : t("import.dupDiffTip", { existing: formatMiB(dup.existingSize), incoming: formatMiB(f.size) })}`
        : f.relativePath;

      const media = document.createElement("div");
      media.className = "kr22-thumb";
      const placeholder = document.createElement("span");
      placeholder.className = "kr22-thumb-ph";
      placeholder.textContent = previewsEnabled ? "…" : "—";
      const img = document.createElement("img");
      img.alt = "";
      img.loading = "lazy";
      img.decoding = "async";
      const cached = thumbUrls.get(f.relativePath);
      if (cached) {
        img.src = cached;
        img.hidden = false;
        placeholder.hidden = true;
      } else {
        img.hidden = true;
        pendingJobs.set(card, { rel: f.relativePath, img, placeholder });
        observer.observe(card);
      }
      media.append(placeholder, img);

      const check = document.createElement("input");
      check.type = "checkbox";
      check.className = "kr22-check";
      check.checked = selected.has(f.relativePath);
      let shiftPending = false;
      card.addEventListener("pointerdown", (ev) => {
        shiftPending = ev.shiftKey;
      });
      check.addEventListener("click", (ev) => {
        if (ev.shiftKey) shiftPending = true;
      });
      check.addEventListener("change", () => {
        const targetChecked = check.checked;
        if (shiftPending && lastAnchorIndex !== null && lastAnchorIndex < files.length) {
          const from = Math.min(lastAnchorIndex, idx);
          const to = Math.max(lastAnchorIndex, idx);
          for (let i = from; i <= to; i++) {
            const rel = files[i].relativePath;
            if (targetChecked) selected.add(rel);
            else selected.delete(rel);
            const ref = cardRefs.get(rel);
            if (ref) {
              ref.check.checked = targetChecked;
              ref.card.classList.toggle("is-selected", targetChecked);
            }
          }
        } else {
          if (targetChecked) selected.add(f.relativePath);
          else selected.delete(f.relativePath);
          card.classList.toggle("is-selected", targetChecked);
        }
        shiftPending = false;
        lastAnchorIndex = idx;
        update();
      });
      card.classList.toggle("is-selected", check.checked);
      media.append(check);

      if (dup) {
        const badge = document.createElement("span");
        badge.className = dup.sameSize ? "kr22-dup-badge" : "kr22-dup-badge diff";
        badge.textContent = dup.sameSize ? t("import.dupBadgeSame") : t("import.dupBadgeDiff");
        media.append(badge);
      }

      const meta = document.createElement("div");
      meta.className = "kr22-meta";
      const name = document.createElement("span");
      name.className = "kr22-name";
      name.textContent = fileNameOnly(f.relativePath);
      const sizeEl = document.createElement("span");
      sizeEl.className = "kr22-size";
      sizeEl.textContent = formatMiB(f.size);
      meta.append(name, sizeEl);

      card.append(media, meta);
      cardRefs.set(f.relativePath, { card, media, check, file: f, img, placeholder });
      frag.append(card);
    }
    list.append(frag);
    update();
  };

  const refreshDuplicates = async (autoUncheckExact: boolean, patchInPlace = false): Promise<void> => {
    const epoch = ++dupEpoch;
    if (!source || !destination || files.length === 0) {
      duplicates = new Map();
      checkingDuplicates = false;
      if (patchInPlace) patchDuplicatesInPlace();
      return;
    }
    const reqSource = source;
    const reqDest = destination;
    checkingDuplicates = true;
    if (patchInPlace) update();
    try {
      const found = await invoke<DuplicateInfo[]>("check_import_duplicates", {
        source: reqSource,
        destination: reqDest,
        files: files.map((f) => ({ relativePath: f.relativePath })),
        subfolderMode,
        subfolderTemplate,
      });
      if (epoch !== dupEpoch || source !== reqSource || destination !== reqDest) return;
      duplicates = new Map(found.map((d) => [d.relativePath, d]));
      if (autoUncheckExact) {
        for (const d of found) {
          if (d.sameSize) selected.delete(d.relativePath);
        }
      }
    } catch (err) {
      if (epoch !== dupEpoch) return;
      duplicates = new Map();
      summary.textContent = `Kunne ikke kontrollere duplikater: ${String(err)}`;
    } finally {
      if (epoch === dupEpoch) {
        checkingDuplicates = false;
        if (patchInPlace) patchDuplicatesInPlace();
        else update();
      }
    }
  };

  const pick = async (): Promise<string | null> => {
    const result = await open({ directory: true, multiple: false, title: t("import.pickFolderTitle") });
    return typeof result === "string" ? result : null;
  };

  sourceBtn.addEventListener("click", async () => {
    const path = await pick();
    if (!path) return;
    busy = true;
    pauseAndDropQueuedThumbs();
    update();
    try {
      const found = await invoke<Candidate[]>("scan_import_source", { source: path });
      source = path;
      files = found;
      duplicates = new Map();
      selected.clear();
      lastAnchorIndex = null;
      found.forEach((f) => selected.add(f.relativePath));
      sourceText.textContent = path;
      busy = false;
      render(true);
      void refreshDuplicates(true, true);
    } catch (e) {
      busy = false;
      summary.textContent = t("import.scanErr", { err: String(e) });
      update();
    }
  });

  destBtn.addEventListener("click", async () => {
    const path = await pick();
    if (!path) return;
    destination = path;
    destText.textContent = path;
    duplicates = new Map();
    patchDuplicatesInPlace();
    void refreshDuplicates(true, true);
  });

  previewCheck.addEventListener("change", () => {
    previewsEnabled = previewCheck.checked;
    if (!previewsEnabled) {
      pauseAndDropQueuedThumbs();
      for (const ref of cardRefs.values()) {
        if (!thumbUrls.has(ref.file.relativePath)) ref.placeholder.textContent = "—";
      }
    } else {
      for (const ref of cardRefs.values()) {
        if (!thumbUrls.has(ref.file.relativePath) && !thumbDone.has(ref.file.relativePath)) {
          ref.placeholder.textContent = "…";
        }
      }
      enqueueVisibleThumbs(thumbEpoch);
    }
    update();
  });

  all.addEventListener("click", () => {
    files.forEach((f) => selected.add(f.relativePath));
    patchDuplicatesInPlace();
  });
  onlyNew.addEventListener("click", () => {
    selected.clear();
    files.forEach((f) => {
      if (!duplicates.has(f.relativePath)) selected.add(f.relativePath);
    });
    patchDuplicatesInPlace();
  });
  none.addEventListener("click", () => {
    selected.clear();
    patchDuplicatesInPlace();
  });

  copy.addEventListener("click", async () => {
    if (busy || !source || !destination || !selected.size) return;
    busy = true;
    pauseAndDropQueuedThumbs();
    update();
    summary.textContent = t("import.copying");
    try {
      const results = await invoke<Outcome[]>("copy_import_files", {
        source,
        destination,
        files: files.filter((f) => selected.has(f.relativePath)).map((f) => ({ relativePath: f.relativePath })),
        subfolderMode,
        subfolderTemplate,
      });
      const copiedItems = results.filter((r) => r.copied);
      const copied = copiedItems.length;
      if (copied) await register(destination);
      let rollNote = "";
      const rels = copiedItems.map((r) => r.destRelativePath || r.relativePath);
      const tagSource = filmTagInput.value.trim() || (rollSelect.value === "__new__" ? newRollStock.value.trim() : "");
      if (copied && tagSource) {
        try {
          const tags = filmStockTags(tagSource);
          if (tags.length > 0) {
            let tagged = await invoke<number>("add_keywords_by_paths", { destination, relativePaths: rels, add: tags });
            if (tagged === 0) {
              await new Promise((r) => window.setTimeout(r, 900));
              tagged = await invoke<number>("add_keywords_by_paths", { destination, relativePaths: rels, add: tags });
            }
          }
        } catch { /* best-effort tagging */ }
      }
      if (copied && rollSelect.value) {
        try {
          let rollId: number | null = null;
          if (rollSelect.value === "__new__") {
            const name = newRollName.value.trim();
            if (name) {
              const created = await invoke<RollOption>("create_film_roll", {
                input: { name, filmStock: newRollStock.value.trim() || filmTagInput.value.trim() },
              });
              rollId = created.id;
              newRollName.value = "";
              newRollStock.value = "";
              rollNote = t("import.rollCreated", { name: created.name });
            }
          } else {
            const parsed = Number(rollSelect.value);
            if (Number.isInteger(parsed) && parsed > 0) rollId = parsed;
          }
          if (rollId !== null) {
            // Gi skanneren et kort øyeblikk hvis mappen er helt ny.
            let linked = await invoke<number>("film_roll_add_by_paths", { rollId, destination, relativePaths: rels });
            if (linked === 0) {
              await new Promise((r) => window.setTimeout(r, 900));
              linked = await invoke<number>("film_roll_add_by_paths", { rollId, destination, relativePaths: rels });
            }
            window.dispatchEvent(new CustomEvent("kornrom:film-rolls-changed"));
            if (linked > 0) rollNote += t("import.rollLinked", { n: linked });
            else rollNote += t("import.rollLinkLater");
          }
        } catch (err) {
          rollNote = t("import.rollUpdateErr", { err: String(err) });
        }
      }
      await refreshDuplicates(false);
      await loadRolls();
      patchDuplicatesInPlace();
      summary.textContent = t("import.doneSummary", { copied, skipped: results.length - copied, scan: copied ? t("import.doneScanSent") : "", roll: rollNote });
    } catch (e) {
      summary.textContent = t("import.error", { err: String(e) });
    } finally {
      busy = false;
      update();
      enqueueVisibleThumbs(thumbEpoch);
    }
  });

  close.addEventListener("click", () => dialog.close());
  dialog.addEventListener("close", () => clearThumbs());
  trigger.addEventListener("click", async () => {
    try {
      const cfg = await getAppConfig();
      subfolderMode = cfg.importSubfolderMode;
      subfolderTemplate = cfg.importSubfolderTemplate;
      if (!destination && cfg.importDestDir) {
        destination = cfg.importDestDir;
        destText.textContent = cfg.importDestDir;
      }
    } catch { /* optional default */ }
    void loadRolls();
    if (files.length > 0 && thumbUrls.size === 0) render(false);
    else update();
    dialog.showModal();
  });
  render(false);
}
