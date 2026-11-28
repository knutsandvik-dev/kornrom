import { listen } from "@tauri-apps/api/event";
import { open } from "@tauri-apps/plugin-dialog";

import { api, type FileEntry, type FolderInfo, type RootInfo, type ScanProgress, type SortMode } from "./api";
import { VirtualGrid } from "./library/grid";
import { ScanStatus } from "./library/scanStatus";
import { LibraryTree, type Selection } from "./library/tree";

const state = {
  roots: [] as RootInfo[],
  selection: null as Selection | null,
  recursive: true,
  sort: "date" as SortMode,
};

function el<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Mangler element #${id}`);
  return node as T;
}

function setStatus(text: string, isError = false): void {
  const status = el<HTMLSpanElement>("status");
  status.textContent = text;
  status.title = text;
  status.classList.toggle("error", isError);
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Kjører fn høyst én gang per `ms`, men alltid til slutt (etterslep). */
function throttle(fn: () => void, ms: number): () => void {
  let timer = 0;
  let last = 0;
  return () => {
    const wait = last + ms - Date.now();
    if (wait <= 0) {
      last = Date.now();
      fn();
    } else if (!timer) {
      timer = window.setTimeout(() => {
        timer = 0;
        last = Date.now();
        fn();
      }, wait);
    }
  };
}

// ---------- Visningskomponenter ----------

const tree = new LibraryTree(el("tree"), (selection) => {
  state.selection = selection;
  void refreshFiles(true);
});

const grid = new VirtualGrid(el("grid"), {
  onSelect: (file) => showInfo(file),
  onOpen: (file) => setStatus(`Redigering kommer i trinn 4 (${file.fileName})`),
});

const scanStatus = new ScanStatus(
  el("scan-status"),
  el("scan-text"),
  el("scan-bar"),
  el<HTMLButtonElement>("scan-cancel"),
);

function showInfo(file: FileEntry | null): void {
  const info = el("info");
  if (!file) {
    info.innerHTML = '<p class="muted">Velg et bilde.</p>';
    return;
  }
  const rows: [string, string][] = [["Fil", file.fileName]];
  if (file.folder) rows.push(["Mappe", file.folder]);
  if (file.width && file.height) rows.push(["Størrelse", `${file.width} × ${file.height}`]);
  if (file.capturedAt !== null) {
    const date = new Date(file.capturedAt * 1000).toLocaleString("nb-NO", {
      timeZone: "UTC", // capturedAt er kameraets veggklokke
      dateStyle: "medium",
      timeStyle: "short",
    });
    rows.push(["Tatt", date]);
  } else {
    rows.push(["Endret", new Date(file.mtime * 1000).toLocaleString("nb-NO", { dateStyle: "medium", timeStyle: "short" })]);
  }
  if (file.camera) rows.push(["Kamera", file.camera]);
  if (file.hasEdit) rows.push(["Status", "Har redigeringer"]);

  const dl = document.createElement("dl");
  for (const [label, value] of rows) {
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    dl.append(dt, dd);
  }
  info.replaceChildren(dl);
}

// ---------- Data ----------

async function refreshLibrary(): Promise<void> {
  const roots = await api.libraryOverview();
  state.roots = roots;
  el("welcome").hidden = roots.length > 0;
  el("library-view").hidden = roots.length === 0;

  const entries = await Promise.all(
    roots.map(async (r): Promise<[number, FolderInfo[]]> => [r.id, await api.listFolders(r.id)]),
  );
  tree.setData(roots, new Map(entries));

  const sel = state.selection;
  if (sel && !roots.some((r) => r.id === sel.rootId)) state.selection = null;
  const first = roots[0];
  if (!state.selection && first) state.selection = { rootId: first.id, folder: "" };
  tree.setSelected(state.selection);
}

async function refreshFiles(resetScroll: boolean): Promise<void> {
  const sel = state.selection;
  if (!sel) {
    grid.setFiles([], true);
    return;
  }
  try {
    const files = await api.listFiles(sel.rootId, sel.folder, state.recursive, state.sort);
    grid.setFiles(files, resetScroll);
    const root = state.roots.find((r) => r.id === sel.rootId);
    el("view-title").textContent = root ? (sel.folder ? `${root.name} / ${sel.folder}` : root.name) : "";
    el("view-count").textContent = `${files.length.toLocaleString("nb-NO")} bilder`;
  } catch (err) {
    setStatus(`Kunne ikke hente bilder: ${errorText(err)}`, true);
  }
}

async function refreshAll(resetScroll: boolean): Promise<void> {
  try {
    await refreshLibrary();
    await refreshFiles(resetScroll);
  } catch (err) {
    setStatus(`Kunne ikke laste biblioteket: ${errorText(err)}`, true);
  }
}

async function addFolders(): Promise<void> {
  try {
    const result = await open({ directory: true, multiple: true, title: "Legg til bildemappe(r)" });
    if (result === null) return;
    const paths = Array.isArray(result) ? result : [result];
    const res = await api.addLibraryRoots(paths);

    if (res.skipped.length > 0) {
      setStatus(res.skipped.map((s) => `${s.path}: ${s.reason}`).join(" · "), true);
    } else {
      setStatus(`${res.added.length} mappe(r) lagt til – skanner i bakgrunnen`);
    }
    const firstAdded = res.added[0];
    if (firstAdded) state.selection = { rootId: firstAdded.id, folder: "" };
    await refreshAll(true);
  } catch (err) {
    setStatus(`Kunne ikke legge til mappe: ${errorText(err)}`, true);
  }
}

// ---------- Oppstart ----------

async function init(): Promise<void> {
  el("add-root").addEventListener("click", () => void addFolders());
  el("welcome-add").addEventListener("click", () => void addFolders());
  el("scan-cancel").addEventListener("click", () => {
    api.cancelScan().catch((err) => setStatus(`Kunne ikke avbryte: ${errorText(err)}`, true));
  });
  el<HTMLInputElement>("opt-recursive").addEventListener("change", (ev) => {
    state.recursive = (ev.target as HTMLInputElement).checked;
    void refreshFiles(true);
  });
  el<HTMLSelectElement>("opt-sort").addEventListener("change", (ev) => {
    state.sort = (ev.target as HTMLSelectElement).value === "name" ? "name" : "date";
    void refreshFiles(true);
  });

  await listen<ScanProgress>("scan-progress", (ev) => scanStatus.update(ev.payload));
  const refreshLater = throttle(() => void refreshAll(false), 1000);
  await listen("library-changed", () => refreshLater());

  try {
    const info = await api.appInfo();
    setStatus(`${info.name} ${info.version} · ${info.os}/${info.arch} · LibRaw ${info.libraw} · IPC OK`);
  } catch (err) {
    setStatus(`Klarte ikke å kontakte backend: ${errorText(err)}`, true);
  }
  await refreshAll(true);
}

void init();
