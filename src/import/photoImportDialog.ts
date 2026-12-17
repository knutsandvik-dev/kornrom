// UI-22 stage 2: safe copy-only preview; metadata and sidecars arrive in stage 3.
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import "./photoImportDialog.css";

type Candidate = { relativePath: string; size: number };
type Outcome = { relativePath: string; copied: boolean; message: string };

export function initPhotoImportDialog(register: (path: string) => Promise<void>): void {
  if (document.getElementById("kr22-import-open")) return;
  const add = document.getElementById("add-root");
  if (!add?.parentElement) return;
  const trigger = document.createElement("button");
  trigger.id = "kr22-import-open";
  trigger.type = "button";
  trigger.className = "small";
  trigger.textContent = "Importer bilder…";
  add.insertAdjacentElement("afterend", trigger);
  const dialog = document.createElement("dialog");
  dialog.className = "kr22-dialog";
  dialog.setAttribute("aria-label", "Importer bilder");
  const title = document.createElement("h2"); title.textContent = "Importer bilder";
  const sourceBtn = document.createElement("button"); sourceBtn.type = "button"; sourceBtn.textContent = "Velg kilde (mappe eller minnekort)…";
  const sourceText = document.createElement("p"); sourceText.className = "kr22-path";
  const destBtn = document.createElement("button"); destBtn.type = "button"; destBtn.textContent = "Velg målmappe…";
  const destText = document.createElement("p"); destText.className = "kr22-path";
  const choose = document.createElement("div"); choose.className = "kr22-choose";
  const all = document.createElement("button"); all.type = "button"; all.textContent = "Velg alle";
  const none = document.createElement("button"); none.type = "button"; none.textContent = "Fjern alle";
  const list = document.createElement("div"); list.className = "kr22-list"; list.setAttribute("aria-label", "Bilder som kan importeres");
  const summary = document.createElement("p"); summary.setAttribute("aria-live", "polite");
  const copy = document.createElement("button"); copy.type = "button"; copy.textContent = "Kopier og registrer";
  const close = document.createElement("button"); close.type = "button"; close.textContent = "Lukk";
  const foot = document.createElement("div"); foot.className = "kr22-actions"; foot.append(copy, close);
  choose.append(all, none);
  dialog.append(title, sourceBtn, sourceText, destBtn, destText, choose, list, summary, foot);
  document.body.append(dialog);
  let source = "", destination = "";
  let files: Candidate[] = [];
  const selected = new Set<string>();
  let busy = false;
  const update = (): void => {
    const size = files.filter(f => selected.has(f.relativePath)).reduce((sum,f) => sum + f.size,0);
    summary.textContent = `${selected.size} av ${files.length} bilder valgt · ${(size/1048576).toFixed(1)} MiB`;
    copy.disabled = busy || !source || !destination || selected.size === 0;
    sourceBtn.disabled = destBtn.disabled = busy;
    close.disabled = busy;
  };
  const render = (): void => {
    list.replaceChildren();
    for (const f of files) {
      const label = document.createElement("label");
      const check = document.createElement("input"); check.type = "checkbox";
      check.checked = selected.has(f.relativePath);
      check.addEventListener("change", () => { if (check.checked) selected.add(f.relativePath); else selected.delete(f.relativePath); update(); });
      const name = document.createElement("span"); name.textContent = f.relativePath;
      label.append(check,name); list.append(label);
    }
    update();
  };
  const pick = async (): Promise<string | null> => {
    const result = await open({ directory:true, multiple:false, title:"Velg bildemappe" });
    return typeof result === "string" ? result : null;
  };
  sourceBtn.addEventListener("click", async () => {
    const path = await pick(); if (!path) return;
    busy = true; update();
    try {
      const found = await invoke<Candidate[]>("scan_import_source", {source:path});
      source = path; files = found; selected.clear(); found.forEach(f => selected.add(f.relativePath));
      sourceText.textContent = path; render();
    } catch (e) { summary.textContent = `Kunne ikke skanne: ${String(e)}`; }
    finally { busy = false; update(); }
  });
  destBtn.addEventListener("click", async () => {
    const path = await pick(); if (!path) return;
    destination = path; destText.textContent = path; update();
  });
  all.addEventListener("click", () => { files.forEach(f => selected.add(f.relativePath)); render(); });
  none.addEventListener("click", () => { selected.clear(); render(); });
  copy.addEventListener("click", async () => {
    if (busy || !source || !destination || !selected.size) return;
    busy = true; update(); summary.textContent = "Kopierer og verifiserer SHA-256…";
    try {
      const results = await invoke<Outcome[]>("copy_import_files", {
        source, destination, files:files.filter(f => selected.has(f.relativePath)).map(f => ({relativePath:f.relativePath})),
      });
      const copied = results.filter(r => r.copied).length;
      if (copied) await register(destination);
      summary.textContent = `${copied} bilder kopiert og verifisert. ${results.length-copied} hoppet over. ${copied ? "Målmappe sendt til bibliotekskanning." : ""}`;
    } catch (e) { summary.textContent = `Importfeil: ${String(e)}. Kontroller målmappe før nytt forsøk.`; }
    finally { busy = false; update(); }
  });
  close.addEventListener("click", () => dialog.close());
  trigger.addEventListener("click", () => { update(); dialog.showModal(); });
  update();
}
