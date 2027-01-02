// DAM-verktøy i biblioteket: XMP, metadata, masse-omdøping, duplikater, katalogeksport,
// flere kataloger, hot folder, frakoblede disker, video og statisk nettgalleri.
import "./damTools.css";

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { open as openDialog } from "@tauri-apps/plugin-dialog";

import { api, thumbUrlById, type FileEntry, type RootInfo } from "../api";
import { exportFiles } from "../develop/batchExport";
import { getLocale } from "../i18n";
import { darkConfirm, darkPrompt } from "../ui/darkDialogs";
import { showContextMenu, type MenuEntry } from "./contextMenu";

export interface DamHost {
  selectedFiles(): FileEntry[];
  roots(): RootInfo[];
  status(text: string, isError?: boolean): void;
  refresh(): Promise<void>;
}

const en = (): boolean => getLocale() === "en";
const tr = (nb: string, enTxt: string): string => (en() ? enTxt : nb);

interface Dlg {
  dialog: HTMLDialogElement;
  body: HTMLDivElement;
  foot: HTMLDivElement;
  status: HTMLDivElement;
  close(): void;
}

function makeDialog(title: string, intro: string): Dlg {
  const dialog = document.createElement("dialog");
  dialog.className = "kr-dam-dialog";
  const wrap = document.createElement("div");
  wrap.className = "kr-dam-wrap";
  const head = document.createElement("div");
  head.className = "kr-dam-head";
  const h = document.createElement("h2");
  h.textContent = title;
  const p = document.createElement("p");
  p.textContent = intro;
  head.append(h, p);
  const body = document.createElement("div");
  body.className = "kr-dam-body";
  const status = document.createElement("div");
  status.className = "kr-dam-status";
  const foot = document.createElement("div");
  foot.className = "kr-dam-foot";
  wrap.append(head, body, foot);
  body.append(status);
  dialog.append(wrap);
  document.body.append(dialog);
  dialog.addEventListener("close", () => dialog.remove());
  dialog.showModal();
  return { dialog, body, foot, status, close: () => dialog.close() };
}

function button(label: string, onClick: () => void, primary = false): HTMLButtonElement {
  const b = document.createElement("button");
  b.type = "button";
  b.className = primary ? "primary" : "small";
  b.textContent = label;
  b.addEventListener("click", onClick);
  return b;
}

function field(label: string, control: HTMLElement): HTMLDivElement {
  const f = document.createElement("div");
  f.className = "kr-dam-field";
  const l = document.createElement("label");
  l.textContent = label;
  f.append(l, control);
  return f;
}

function textInput(value = "", placeholder = "", type = "text"): HTMLInputElement {
  const i = document.createElement("input");
  i.type = type;
  i.value = value;
  i.placeholder = placeholder;
  return i;
}

function checkbox(label: string, checked = false): { row: HTMLLabelElement; input: HTMLInputElement } {
  const row = document.createElement("label");
  row.className = "kr-dam-check";
  const input = document.createElement("input");
  input.type = "checkbox";
  input.checked = checked;
  row.append(input, document.createTextNode(label));
  return { row, input };
}

function errText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function pickFolder(title: string): Promise<string | null> {
  const picked = await openDialog({ directory: true, multiple: false, title });
  return typeof picked === "string" ? picked : null;
}

function requireSelection(host: DamHost): FileEntry[] | null {
  const files = host.selectedFiles().filter((f) => f.virtualCopyId === undefined);
  if (files.length === 0) {
    host.status(tr("Velg ett eller flere bilder først.", "Select one or more photos first."), true);
    return null;
  }
  return files;
}

// ---------------------------------------------------------------------------
// 1) Metadata (IPTC/XMP)
// ---------------------------------------------------------------------------

async function openMetadataDialog(host: DamHost): Promise<void> {
  const files = requireSelection(host);
  if (!files) return;
  const d = makeDialog(
    tr(`Metadata for ${files.length} bilde(r)`, `Metadata for ${files.length} photo(s)`),
    tr(
      "Fyll ut feltene du vil endre – tomme felt beholdes uendret. Lagres i katalogen og kan skrives som standard XMP-sidecar (Lightroom, darktable, digiKam).",
      "Fill in the fields you want to change – empty fields are left unchanged. Saved to the catalog and optionally as standard XMP sidecars (Lightroom, darktable, digiKam).",
    ),
  );
  const title = textInput("", tr("Tittel", "Title"));
  const desc = document.createElement("textarea");
  desc.rows = 3;
  const photographer = textInput("", tr("Fotograf / skaper", "Photographer / creator"));
  const copyright = textInput("", "© 2027 …");
  const writeXmp = checkbox(tr("Skriv også XMP-sidecar ved siden av originalen", "Also write XMP sidecar next to the original"), true);
  d.body.prepend(
    field(tr("Tittel", "Title"), title),
    field(tr("Bildetekst / beskrivelse", "Caption / description"), desc),
    field(tr("Fotograf", "Photographer"), photographer),
    field(tr("Opphavsrett (copyright)", "Copyright"), copyright),
    writeXmp.row,
  );
  const opt = (s: string): string | null => (s.trim() ? s.trim() : null);
  d.foot.append(
    button(tr("Les inn fra XMP", "Import from XMP"), () => {
      void (async () => {
        try {
          const n = await invoke<number>("import_xmp_sidecars", { fileIds: files.map((f) => f.id) });
          host.status(tr(`Leste XMP for ${n} bilde(r).`, `Imported XMP for ${n} photo(s).`));
          await host.refresh();
          d.close();
        } catch (err) {
          d.status.textContent = errText(err);
        }
      })();
    }),
    button(tr("Avbryt", "Cancel"), () => d.close()),
    button(tr("Lagre", "Save"), () => {
      void (async () => {
        try {
          const n = await invoke<number>("batch_save_metadata", {
            fileIds: files.map((f) => f.id),
            title: opt(title.value),
            description: opt(desc.value),
            photographer: opt(photographer.value),
            copyright: opt(copyright.value),
            writeXmp: writeXmp.input.checked,
          });
          host.status(tr(`Metadata lagret for ${n} bilde(r).`, `Metadata saved for ${n} photo(s).`));
          d.close();
        } catch (err) {
          d.status.textContent = errText(err);
        }
      })();
    }, true),
  );
}

async function writeXmpForSelection(host: DamHost): Promise<void> {
  const files = requireSelection(host);
  if (!files) return;
  try {
    const n = await invoke<number>("export_xmp_sidecars", { fileIds: files.map((f) => f.id) });
    host.status(tr(`Skrev ${n} XMP-sidecar(s).`, `Wrote ${n} XMP sidecar(s).`));
  } catch (err) {
    host.status(errText(err), true);
  }
}

// ---------------------------------------------------------------------------
// 2) Masse-omdøping
// ---------------------------------------------------------------------------

interface RenamePlanItem { id: number; oldName: string; newName: string; conflict: boolean }
interface RenameResult { plan: RenamePlanItem[]; renamed: number; errors: string[] }

async function openRenameDialog(host: DamHost): Promise<void> {
  const files = requireSelection(host);
  if (!files) return;
  const d = makeDialog(
    tr(`Gi nytt navn til ${files.length} fil(er)`, `Rename ${files.length} file(s)`),
    tr(
      "Tokens: {name} {YYYY} {YY} {MM} {DD} {hh} {mm} {ss} {camera} {folder} {seq} {seq:4}. Endelsen beholdes. Redigeringer, stjerner, nøkkelord og XMP følger med.",
      "Tokens: {name} {YYYY} {YY} {MM} {DD} {hh} {mm} {ss} {camera} {folder} {seq} {seq:4}. The extension is kept. Edits, ratings, keywords and XMP follow the file.",
    ),
  );
  const tpl = textInput("{YYYY}-{MM}-{DD}_{seq:4}");
  const start = textInput("1", "", "number");
  start.min = "0";
  const table = document.createElement("table");
  table.className = "kr-dam-table";
  d.body.prepend(field(tr("Navnemal", "Name template"), tpl), field(tr("Startnummer", "Start number"), start), table);
  let lastPlan: RenamePlanItem[] = [];
  const preview = async (): Promise<void> => {
    try {
      const res = await invoke<RenameResult>("batch_rename_files", {
        fileIds: files.map((f) => f.id), template: tpl.value, start: Math.max(0, Number(start.value) || 0), apply: false,
      });
      lastPlan = res.plan;
      table.replaceChildren();
      const head = table.insertRow();
      head.innerHTML = `<th>${tr("Nå", "Current")}</th><th>${tr("Nytt navn", "New name")}</th>`;
      for (const it of res.plan.slice(0, 200)) {
        const r = table.insertRow();
        if (it.conflict) r.className = "is-conflict";
        r.insertCell().textContent = it.oldName;
        r.insertCell().textContent = it.newName + (it.conflict ? tr(" (finnes allerede)", " (already exists)") : "");
      }
      const conflicts = res.plan.filter((p) => p.conflict).length;
      d.status.textContent = conflicts ? tr(`${conflicts} konflikt(er) hoppes over.`, `${conflicts} conflict(s) will be skipped.`) : "";
    } catch (err) {
      d.status.textContent = errText(err);
    }
  };
  let timer = 0;
  const schedule = () => { window.clearTimeout(timer); timer = window.setTimeout(() => void preview(), 250); };
  tpl.addEventListener("input", schedule);
  start.addEventListener("input", schedule);
  void preview();
  d.foot.append(
    button(tr("Avbryt", "Cancel"), () => d.close()),
    button(tr("Gi nytt navn", "Rename"), () => {
      void (async () => {
        const changes = lastPlan.filter((p) => !p.conflict && p.oldName !== p.newName).length;
        const ok = await darkConfirm(
          tr("Gi nytt navn til filer", "Rename files"),
          tr(`${changes} fil(er) får nytt navn på disken. Fortsette?`, `${changes} file(s) will be renamed on disk. Continue?`),
          { confirmLabel: tr("Gi nytt navn", "Rename"), cancelLabel: tr("Avbryt", "Cancel") },
        );
        if (!ok) return;
        try {
          const res = await invoke<RenameResult>("batch_rename_files", {
            fileIds: files.map((f) => f.id), template: tpl.value, start: Math.max(0, Number(start.value) || 0), apply: true,
          });
          host.status(tr(`Ga nytt navn til ${res.renamed} fil(er).`, `Renamed ${res.renamed} file(s).`), res.errors.length > 0);
          await host.refresh();
          if (res.errors.length) d.status.textContent = res.errors.slice(0, 8).join("\n");
          else d.close();
        } catch (err) {
          d.status.textContent = errText(err);
        }
      })();
    }, true),
  );
}

// ---------------------------------------------------------------------------
// 3) Duplikater
// ---------------------------------------------------------------------------

interface DuplicateGroup { kind: "exact" | "similar"; fileIds: number[]; distance: number }

async function openDuplicatesDialog(host: DamHost): Promise<void> {
  const d = makeDialog(
    tr("Finn duplikater", "Find duplicates"),
    tr(
      "Søker i hele katalogen etter identiske filer (SHA-256) og visuelt nesten like bilder. Ingenting slettes: du kan merke kopiene som forkastet og rydde selv.",
      "Searches the whole catalog for identical files (SHA-256) and visually near-identical photos. Nothing is deleted: you can flag copies as rejected and clean up yourself.",
    ),
  );
  const similar = checkbox(tr("Ta med visuelt like bilder (tregere første gang)", "Include visually similar photos (slower the first time)"), true);
  const strict = document.createElement("select");
  strict.append(new Option(tr("Streng", "Strict"), "4"), new Option(tr("Normal", "Normal"), "8"), new Option(tr("Løs", "Loose"), "12"));
  strict.value = "8";
  const list = document.createElement("div");
  list.className = "kr-dam-body";
  list.style.padding = "0";
  d.body.prepend(similar.row, field(tr("Likhet", "Similarity"), strict), list);
  const run = async (): Promise<void> => {
    d.status.textContent = tr("Søker …", "Searching …");
    list.replaceChildren();
    try {
      const [groups, all] = await Promise.all([
        invoke<DuplicateGroup[]>("find_duplicates", { includeSimilar: similar.input.checked, maxDistance: Number(strict.value) }),
        api.listAllFiles(),
      ]);
      const byId = new Map(all.map((f) => [f.id, f]));
      d.status.textContent = groups.length
        ? tr(`Fant ${groups.length} gruppe(r).`, `Found ${groups.length} group(s).`)
        : tr("Ingen duplikater funnet.", "No duplicates found.");
      for (const g of groups.slice(0, 300)) {
        const box = document.createElement("div");
        box.className = "kr-dam-group";
        const label = document.createElement("div");
        label.textContent = g.kind === "exact" ? tr("Identiske filer", "Identical files") : tr(`Visuelt like (avstand ${g.distance})`, `Visually similar (distance ${g.distance})`);
        const thumbs = document.createElement("div");
        thumbs.className = "kr-dam-thumbs";
        // Behold den med høyest stjerne / redigering, ellers første.
        const entries = g.fileIds.map((id) => byId.get(id)).filter((f): f is FileEntry => Boolean(f));
        entries.sort((a, b) => (b.rating - a.rating) || (Number(b.hasEdit) - Number(a.hasEdit)));
        entries.forEach((f, i) => {
          const t = document.createElement("div");
          t.className = `kr-dam-thumb${i === 0 ? " is-keep" : ""}`;
          const img = document.createElement("img");
          img.src = thumbUrlById(f.id);
          img.loading = "lazy";
          const cap = document.createElement("span");
          cap.textContent = `${f.folder ? `${f.folder}/` : ""}${f.fileName}${f.flag < 0 ? tr(" · forkastet", " · rejected") : ""}`;
          t.append(img, cap);
          thumbs.append(t);
        });
        const act = button(tr("Merk kopiene som forkastet", "Flag copies as rejected"), () => {
          void api.setFileMarks(entries.slice(1).map((f) => f.id), { flag: -1 }).then(() => {
            act.disabled = true;
            act.textContent = tr("Merket ✓", "Flagged ✓");
            void host.refresh();
          }).catch((err) => { d.status.textContent = errText(err); });
        });
        box.append(label, thumbs, act);
        list.append(box);
      }
    } catch (err) {
      d.status.textContent = errText(err);
    }
  };
  d.foot.append(button(tr("Lukk", "Close"), () => d.close()), button(tr("Søk", "Search"), () => void run(), true));
}

// ---------------------------------------------------------------------------
// 4) Eksporter som katalog + 5) Flere kataloger
// ---------------------------------------------------------------------------

async function exportAsCatalog(host: DamHost): Promise<void> {
  const files = requireSelection(host);
  if (!files) return;
  const dir = await pickFolder(tr("Velg tom mappe for katalogeksport", "Choose an empty folder for the catalog export"));
  if (!dir) return;
  host.status(tr("Kopierer originaler, sidecars og XMP …", "Copying originals, sidecars and XMP …"));
  try {
    const res = await invoke<{ copied: number; errors: string[]; manifest: string }>("export_as_catalog", {
      fileIds: files.map((f) => f.id), destDir: dir,
    });
    host.status(
      tr(`Eksporterte ${res.copied} bilde(r) med metadata til ${dir}`, `Exported ${res.copied} photo(s) with metadata to ${dir}`),
      res.errors.length > 0,
    );
  } catch (err) {
    host.status(errText(err), true);
  }
}

interface CatalogInfo { file: string; name: string; active: boolean; bytes: number }

async function openCatalogsDialog(host: DamHost): Promise<void> {
  const d = makeDialog(
    tr("Kataloger", "Catalogs"),
    tr(
      "Hold f.eks. privat, kunde og analogt arkiv adskilt. Bytte av katalog starter Skimre på nytt.",
      "Keep e.g. personal, client and analog archives separate. Switching catalog restarts Skimre.",
    ),
  );
  const list = document.createElement("div");
  list.className = "kr-dam-list";
  d.body.prepend(list);
  const load = async (): Promise<void> => {
    list.replaceChildren();
    const cats = await invoke<CatalogInfo[]>("list_catalogs");
    for (const c of cats) {
      const row = document.createElement("div");
      row.className = "kr-dam-row";
      const name = document.createElement("span");
      name.style.flex = "1";
      name.textContent = `${c.name}${c.active ? tr(" (aktiv)", " (active)") : ""} · ${(c.bytes / 1_048_576).toFixed(1)} MB`;
      row.append(name);
      if (!c.active) {
        row.append(button(tr("Bytt til", "Switch"), () => {
          void (async () => {
            const ok = await darkConfirm(
              tr("Bytt katalog", "Switch catalog"),
              tr(`Skimre starter på nytt med katalogen «${c.name}».`, `Skimre will restart with catalog “${c.name}”.`),
              { confirmLabel: tr("Bytt og start på nytt", "Switch and restart"), cancelLabel: tr("Avbryt", "Cancel") },
            );
            if (ok) await invoke("switch_catalog", { file: c.file }).catch((err) => { d.status.textContent = errText(err); });
          })();
        }));
      }
      list.append(row);
    }
  };
  void load().catch((err) => { d.status.textContent = errText(err); });
  d.foot.append(
    button(tr("Ny katalog …", "New catalog …"), () => {
      void (async () => {
        const name = await darkPrompt(tr("Ny katalog", "New catalog"), tr("Navn på katalogen:", "Catalog name:"), "", { maxLength: 50 });
        if (!name) return;
        try {
          await invoke("create_catalog", { name });
          await load();
        } catch (err) {
          d.status.textContent = errText(err);
        }
      })();
    }),
    button(tr("Lukk", "Close"), () => d.close(), true),
  );
  void host;
}

// ---------------------------------------------------------------------------
// 6) Hot folder
// ---------------------------------------------------------------------------

interface HotFolderConfig { source: string; dest: string; dateSubfolder: boolean; moveFiles: boolean }
interface HotFolderStatus { running: boolean; config: HotFolderConfig | null }

async function openHotFolderDialog(host: DamHost): Promise<void> {
  const d = makeDialog(
    tr("Overvåket mappe (hot folder)", "Watched folder (hot folder)"),
    tr(
      "Nye filer som kamera (tethering) eller skanner legger i kildemappen kopieres automatisk inn i målmappen. Velg en målmappe som ligger i biblioteket, så dukker bildene opp fortløpende.",
      "New files that a tethered camera or scanner writes to the source folder are copied into the destination automatically. Pick a destination inside your library so photos appear live.",
    ),
  );
  const status = await invoke<HotFolderStatus>("hot_folder_status", { resume: false }).catch(() => ({ running: false, config: null }));
  const src = textInput(status.config?.source ?? "", tr("Kildemappe", "Source folder"));
  const dst = textInput(status.config?.dest ?? "", tr("Målmappe i biblioteket", "Destination inside library"));
  const dated = checkbox(tr("Legg i undermappe per dato (ÅÅÅÅ-MM-DD)", "Put in dated subfolder (YYYY-MM-DD)"), status.config?.dateSubfolder ?? true);
  const move = checkbox(tr("Flytt i stedet for å kopiere", "Move instead of copy"), status.config?.moveFiles ?? false);
  const pickRow = (input: HTMLInputElement, title: string): HTMLDivElement => {
    const r = document.createElement("div");
    r.className = "kr-dam-row";
    input.style.flex = "1";
    r.append(input, button("…", () => { void pickFolder(title).then((p) => { if (p) input.value = p; }); }));
    return r;
  };
  d.body.prepend(
    field(tr("Kilde (overvåkes)", "Source (watched)"), pickRow(src, tr("Velg kildemappe", "Choose source folder"))),
    field(tr("Mål", "Destination"), pickRow(dst, tr("Velg målmappe", "Choose destination folder"))),
    dated.row,
    move.row,
  );
  d.status.textContent = status.running ? tr("Kjører nå.", "Running now.") : tr("Stoppet.", "Stopped.");
  d.foot.append(
    button(tr("Stopp", "Stop"), () => {
      void invoke<HotFolderStatus>("stop_hot_folder").then(() => {
        d.status.textContent = tr("Stoppet.", "Stopped.");
        host.status(tr("Hot folder stoppet.", "Hot folder stopped."));
      });
    }),
    button(tr("Lukk", "Close"), () => d.close()),
    button(tr("Start", "Start"), () => {
      void invoke<HotFolderStatus>("start_hot_folder", {
        config: { source: src.value.trim(), dest: dst.value.trim(), dateSubfolder: dated.input.checked, moveFiles: move.input.checked },
      }).then(() => {
        host.status(tr("Hot folder kjører – nye bilder importeres automatisk.", "Hot folder running – new photos import automatically."));
        d.close();
      }).catch((err) => { d.status.textContent = errText(err); });
    }, true),
  );
}

// ---------------------------------------------------------------------------
// 7) Frakoblede disker
// ---------------------------------------------------------------------------

async function syncOfflineRoots(host: DamHost): Promise<void> {
  const online = host.roots().filter((r) => r.online);
  if (online.length === 0) {
    host.status(tr("Ingen tilkoblede rotmapper å synkronisere.", "No connected root folders to sync."), true);
    return;
  }
  let total = 0;
  for (const r of online) {
    total += await invoke<number>("sync_offline_sidecars", { rootId: r.id, writeXmp: true }).catch(() => 0);
  }
  host.status(tr(`Skrev merking/XMP for ${total} bilde(r) til disk.`, `Wrote marks/XMP for ${total} photo(s) to disk.`));
}

// ---------------------------------------------------------------------------
// 8) Video
// ---------------------------------------------------------------------------

interface VideoEntry {
  id: number; fileName: string; folder: string; rootName: string; size: number; mtime: number;
  rating: number; flag: number; keywords: string; online: boolean;
}

async function openVideoDialog(host: DamHost): Promise<void> {
  const d = makeDialog(
    tr("Videoer i biblioteket", "Videos in library"),
    tr(
      "Videoklipp (MP4, MOV, MTS m.fl.) fra rotmappene. Gi stjerner, flagg og nøkkelord – og spill av direkte.",
      "Video clips (MP4, MOV, MTS etc.) from your root folders. Rate, flag and tag them – and play them directly.",
    ),
  );
  const list = document.createElement("div");
  list.className = "kr-dam-list";
  const player = document.createElement("video");
  player.className = "kr-dam-video";
  player.controls = true;
  player.hidden = true;
  const rating = document.createElement("select");
  for (let i = 0; i <= 5; i++) rating.append(new Option(i === 0 ? "–" : "★".repeat(i), String(i)));
  const flag = document.createElement("select");
  flag.append(new Option(tr("Ingen", "None"), "0"), new Option(tr("Valgt", "Pick"), "1"), new Option(tr("Forkastet", "Rejected"), "-1"));
  const keywords = textInput("", tr("nøkkelord, kommaseparert", "keywords, comma separated"));
  const meta = document.createElement("div");
  meta.className = "kr-dam-row";
  meta.append(field(tr("Stjerner", "Rating"), rating), field(tr("Flagg", "Flag"), flag), field(tr("Nøkkelord", "Keywords"), keywords));
  meta.hidden = true;
  d.body.prepend(list, player, meta);
  let current: VideoEntry | null = null;
  let blobUrl = "";
  const saveMeta = (): void => {
    if (!current) return;
    const v = current;
    v.rating = Number(rating.value); v.flag = Number(flag.value); v.keywords = keywords.value;
    void invoke("set_video_meta", { id: v.id, rating: v.rating, flag: v.flag, keywords: v.keywords }).catch((err) => { d.status.textContent = errText(err); });
  };
  rating.addEventListener("change", saveMeta);
  flag.addEventListener("change", saveMeta);
  keywords.addEventListener("change", saveMeta);
  const select = async (v: VideoEntry, btn: HTMLButtonElement): Promise<void> => {
    list.querySelectorAll("button").forEach((b) => b.classList.remove("is-active"));
    btn.classList.add("is-active");
    current = v;
    rating.value = String(v.rating); flag.value = String(v.flag); keywords.value = v.keywords;
    meta.hidden = false;
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    player.hidden = true;
    if (!v.online) { d.status.textContent = tr("Disken er frakoblet – metadata kan fortsatt endres.", "Drive is offline – metadata can still be edited."); return; }
    d.status.textContent = tr("Laster video …", "Loading video …");
    try {
      const bytes = await invoke<ArrayBuffer>("read_video_bytes", { id: v.id });
      const ext = v.fileName.split(".").pop()?.toLowerCase() ?? "mp4";
      const type = ext === "webm" ? "video/webm" : ext === "mov" ? "video/quicktime" : "video/mp4";
      blobUrl = URL.createObjectURL(new Blob([bytes], { type }));
      player.src = blobUrl;
      player.hidden = false;
      d.status.textContent = "";
    } catch (err) {
      d.status.textContent = errText(err);
    }
  };
  const load = async (rescan: boolean): Promise<void> => {
    d.status.textContent = rescan ? tr("Søker etter videoer …", "Scanning for videos …") : "";
    if (rescan) await invoke<number>("scan_videos");
    const vids = await invoke<VideoEntry[]>("list_videos");
    list.replaceChildren();
    for (const v of vids) {
      const b = document.createElement("button");
      b.type = "button";
      b.className = "small";
      const stars = v.rating ? ` ${"★".repeat(v.rating)}` : "";
      b.textContent = `${v.online ? "▶" : "⏏"} ${v.rootName}/${v.folder ? `${v.folder}/` : ""}${v.fileName} · ${(v.size / 1_048_576).toFixed(0)} MB${stars}`;
      b.addEventListener("click", () => void select(v, b));
      list.append(b);
    }
    d.status.textContent = vids.length ? tr(`${vids.length} video(er).`, `${vids.length} video(s).`) : tr("Ingen videoer funnet ennå.", "No videos found yet.");
  };
  void load(true).catch((err) => { d.status.textContent = errText(err); });
  d.dialog.addEventListener("close", () => { if (blobUrl) URL.revokeObjectURL(blobUrl); });
  d.foot.append(
    button(tr("Åpne i spiller", "Open in player"), () => { if (current) void invoke("open_video_external", { id: current.id }).catch((err) => { d.status.textContent = errText(err); }); }),
    button(tr("Søk på nytt", "Rescan"), () => void load(true)),
    button(tr("Lukk", "Close"), () => d.close(), true),
  );
  void host;
}

// ---------------------------------------------------------------------------
// 9) Statisk nettgalleri
// ---------------------------------------------------------------------------

async function openGalleryDialog(host: DamHost): Promise<void> {
  const files = requireSelection(host);
  if (!files) return;
  const d = makeDialog(
    tr(`Nettgalleri av ${files.length} bilde(r)`, `Web gallery of ${files.length} photo(s)`),
    tr(
      "Lager et ferdig statisk nettgalleri (index.html + bilder med dine redigeringer) som kan lastes opp til hvilken som helst webserver, Nextcloud eller GitHub Pages.",
      "Creates a ready static web gallery (index.html + photos with your edits) that can be uploaded to any web host, Nextcloud or GitHub Pages.",
    ),
  );
  const title = textInput(tr("Mitt galleri", "My gallery"));
  const author = textInput("", tr("Fotograf", "Photographer"));
  const size = document.createElement("select");
  size.append(new Option("1600 px", "1600"), new Option("2048 px", "2048"), new Option("2560 px", "2560"));
  size.value = "2048";
  const strip = checkbox(tr("Fjern EXIF/GPS (anbefalt for web)", "Strip EXIF/GPS (recommended for web)"), true);
  d.body.prepend(field(tr("Tittel", "Title"), title), field(tr("Fotograf", "Photographer"), author), field(tr("Lengste side", "Long edge"), size), strip.row);
  let cancelled = false;
  d.dialog.addEventListener("close", () => { cancelled = true; });
  d.foot.append(
    button(tr("Avbryt", "Cancel"), () => d.close()),
    button(tr("Lag galleri …", "Create gallery …"), () => {
      void (async () => {
        const dir = await pickFolder(tr("Velg mappe for galleriet", "Choose gallery folder"));
        if (!dir) return;
        const imagesDir = `${dir}/images`;
        try {
          await invoke<string>("prepare_gallery_dir", { dir });
          const res = await exportFiles(
            files,
            { dir: imagesDir, format: "jpeg", quality: 88, maxSize: Number(size.value), stripMetadata: strip.input.checked },
            (i, text) => { d.status.textContent = `${i + 1}/${files.length} · ${text}`; },
            () => cancelled,
          );
          if (res.cancelled) return;
          // Filnavnene bestemmes av eksporten (ledige navn) – les dem tilbake fra mappen.
          const names = await invoke<string[]>("list_gallery_images", { dir: imagesDir });
          const index = await invoke<string>("write_web_gallery", {
            dir, title: title.value, author: author.value,
            items: names.map((n) => ({ file: n, title: n.replace(/\.[^.]+$/, ""), caption: "" })),
          });
          host.status(tr(`Nettgalleri laget: ${index}`, `Web gallery created: ${index}`), res.failed.length > 0);
          d.close();
        } catch (err) {
          d.status.textContent = errText(err);
        }
      })();
    }, true),
  );
}

// ---------------------------------------------------------------------------
// Meny + oppstart
// ---------------------------------------------------------------------------

export function installDamTools(toolbar: Element | null, host: DamHost): void {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "small";
  btn.dataset.tbGroup = "visible";
  btn.className = "small kr-dam-toolbar-btn";
  btn.textContent = tr("DAM ▾", "DAM ▾");
  btn.title = tr("Metadata, omdøping, duplikater, kataloger, hot folder, video og nettgalleri", "Metadata, rename, duplicates, catalogs, hot folder, video and web gallery");
  btn.addEventListener("click", () => {
    const r = btn.getBoundingClientRect();
    // Hvis knappen ligger i en skjult meny, åpne under verktøylinjen i stedet for øverst til venstre.
    const fallback = toolbar?.getBoundingClientRect();
    const x = r.width > 0 ? r.left : (fallback?.right ?? 320) - 280;
    const y = r.height > 0 ? r.bottom + 4 : (fallback?.bottom ?? 60) + 4;
    const entries: MenuEntry[] = [
      { label: tr("Metadata (tittel, fotograf, copyright) …", "Metadata (title, creator, copyright) …"), action: () => void openMetadataDialog(host) },
      { label: tr("Skriv XMP-sidecars for valgte", "Write XMP sidecars for selection"), action: () => void writeXmpForSelection(host) },
      { label: tr("Gi nytt navn til filer …", "Rename files …"), action: () => void openRenameDialog(host) },
      "separator",
      { label: tr("Finn duplikater …", "Find duplicates …"), action: () => void openDuplicatesDialog(host) },
      { label: tr("Videoer …", "Videos …"), action: () => void openVideoDialog(host) },
      "separator",
      { label: tr("Eksporter som katalog …", "Export as catalog …"), action: () => void exportAsCatalog(host) },
      { label: tr("Kataloger …", "Catalogs …"), action: () => void openCatalogsDialog(host) },
      { label: tr("Overvåket mappe (hot folder) …", "Watched folder (hot folder) …"), action: () => void openHotFolderDialog(host) },
      { label: tr("Synk merking til frakoblede disker", "Sync marks to reconnected drives"), action: () => void syncOfflineRoots(host) },
      "separator",
      { label: tr("Lag nettgalleri …", "Create web gallery …"), action: () => void openGalleryDialog(host) },
    ];
    showContextMenu(Math.max(8, x), y, entries);
  });
  toolbar?.append(btn);

  // Gjenoppta hot folder fra forrige økt, og oppdater biblioteket når nye filer kommer.
  void invoke<HotFolderStatus>("hot_folder_status", { resume: true }).catch(() => undefined);
  let refreshTimer = 0;
  void listen<string>("hot-folder-imported", () => {
    window.clearTimeout(refreshTimer);
    refreshTimer = window.setTimeout(() => void host.refresh(), 2500);
  });

  // Skriv ventende merking når en frakoblet disk kommer tilbake.
  const lastOnline = new Map<number, boolean>();
  window.setInterval(() => {
    for (const r of host.roots()) {
      const was = lastOnline.get(r.id);
      if (was === false && r.online) {
        void invoke<number>("sync_offline_sidecars", { rootId: r.id, writeXmp: false }).then((n) => {
          if (n > 0) host.status(tr(`«${r.name}» er tilkoblet igjen – skrev merking for ${n} bilde(r).`, `“${r.name}” reconnected – wrote marks for ${n} photo(s).`));
        }).catch(() => undefined);
      }
      lastOnline.set(r.id, r.online);
    }
  }, 6000);
}
