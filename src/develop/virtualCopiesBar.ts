// Lettvinte virtuelle kopier i Rediger (lagret i katalog.sqlite — null diskduplisering).
import "./virtualCopiesBar.css";

import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { showContextMenu } from "../library/contextMenu";
import { darkPrompt } from "../ui/darkDialogs";

export interface VirtualCopy {
  id: number;
  fileId: number;
  name: string;
  settingsJson: string;
  createdAt: number;
  updatedAt: number;
}

export interface VirtualCopiesHandlers {
  currentJson(): string;
  onSelect(copy: VirtualCopy | null): void;
  onPromote(copy: VirtualCopy): void;
  onStatus(text: string, isError?: boolean): void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export class VirtualCopiesBar {
  readonly root: HTMLDivElement;
  private readonly pills: HTMLDivElement;
  private readonly addBtn: HTMLButtonElement;
  private fileId: number | null = null;
  private copies: VirtualCopy[] = [];
  private activeId: number | null = null;
  private loadSeq = 0;

  constructor(private readonly h: VirtualCopiesHandlers) {
    this.root = document.createElement("div");
    this.root.className = "kr-vc-bar";
    this.root.setAttribute("aria-label", "Virtuelle kopier");

    this.pills = document.createElement("div");
    this.pills.className = "kr-vc-pills";

    this.addBtn = document.createElement("button");
    this.addBtn.type = "button";
    this.addBtn.className = "kr-vc-add";
    this.addBtn.textContent = "+ Kopi";
    this.addBtn.title = "Lag en ny virtuell kopi av gjeldende redigering (tar ingen ekstra diskplass)";
    this.addBtn.addEventListener("click", () => void this.createCopy());

    this.root.append(this.pills, this.addBtn);
    this.render();
  }

  get activeCopyId(): number | null {
    return this.activeId;
  }

  async setFile(fileId: number | null, initialCopyId: number | null = null): Promise<void> {
    const seq = ++this.loadSeq;
    this.fileId = fileId;
    this.activeId = initialCopyId;
    this.copies = [];
    this.render();
    if (fileId === null) return;
    try {
      const list = await invoke<VirtualCopy[]>("list_virtual_copies", { fileId });
      if (seq !== this.loadSeq) return;
      this.copies = list;
      if (this.activeId !== null) {
        const match = list.find((c) => c.id === this.activeId) ?? null;
        if (!match) this.activeId = null;
        else this.h.onSelect(match);
      }
      this.render();
    } catch {
      /* stille — kopier er valgfri funksjon */
    }
  }

  async saveActive(settingsJson: string): Promise<void> {
    if (this.activeId === null) return;
    const id = this.activeId;
    const copy = this.copies.find((c) => c.id === id);
    if (copy) copy.settingsJson = settingsJson;
    await invoke("update_virtual_copy", { id, settingsJson });
  }

  setEnabled(on: boolean): void {
    this.addBtn.disabled = !on || this.fileId === null;
    for (const b of this.pills.querySelectorAll("button")) b.disabled = !on;
  }

  private async createCopy(): Promise<void> {
    if (this.fileId === null) return;
    const defaultName = `Kopi ${this.copies.length + 1}`;
    const raw = await darkPrompt("Ny virtuell kopi", "Navn på virtuell kopi:", defaultName, { maxLength: 60 });
    const name = raw?.trim();
    if (!name) return;
    try {
      const settingsJson = this.h.currentJson();
      const created = await invoke<VirtualCopy>("create_virtual_copy", {
        fileId: this.fileId,
        name,
        settingsJson,
      });
      this.copies.push(created);
      this.activeId = created.id;
      this.render();
      window.dispatchEvent(new CustomEvent("kornrom:virtual-copies-changed"));
      this.h.onSelect(created);
      this.h.onStatus(`Opprettet virtuell kopi «${created.name}»`);
    } catch (err) {
      this.h.onStatus(`Kunne ikke lage virtuell kopi: ${errorText(err)}`, true);
    }
  }

  private render(): void {
    const nodes: HTMLButtonElement[] = [];
    const orig = document.createElement("button");
    orig.type = "button";
    orig.className = "kr-vc-pill";
    orig.textContent = "Original";
    orig.setAttribute("aria-pressed", String(this.activeId === null));
    orig.addEventListener("click", () => {
      if (this.activeId === null) return;
      this.activeId = null;
      this.render();
      this.h.onSelect(null);
    });
    nodes.push(orig);

    for (const copy of this.copies) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "kr-vc-pill";
      btn.textContent = copy.name;
      btn.title = `${copy.name} (høyreklikk for flere valg)`;
      btn.setAttribute("aria-pressed", String(this.activeId === copy.id));
      btn.addEventListener("click", () => {
        if (this.activeId === copy.id) return;
        this.activeId = copy.id;
        this.render();
        this.h.onSelect(copy);
      });
      btn.addEventListener("contextmenu", (ev) => {
        ev.preventDefault();
        showContextMenu(ev.clientX, ev.clientY, [
          {
            label: "Gi nytt navn…",
            action: () => {
              void darkPrompt("Gi nytt navn", "Nytt navn på virtuell kopi:", copy.name, { maxLength: 60 }).then(
                async (next) => {
                  const clean = next?.trim();
                  if (!clean) return;
                  try {
                    await invoke("rename_virtual_copy", { id: copy.id, name: clean });
                    copy.name = clean;
                    window.dispatchEvent(new CustomEvent("kornrom:virtual-copies-changed"));
                    this.render();
                  } catch (err) {
                    this.h.onStatus(`Kunne ikke endre navn: ${errorText(err)}`, true);
                  }
                },
              );
            },
          },
          {
            label: "Bruk som hovedredigering",
            action: () => {
              this.activeId = null;
              this.render();
              this.h.onPromote(copy);
            },
          },
          {
            label: "Slett kopi…",
            action: () => {
              void ask(`Slette den virtuelle kopien «${copy.name}»?\n\nOriginalbildet påvirkes ikke.`, {
                title: "Slett virtuell kopi?",
                kind: "warning",
                okLabel: "Slett",
                cancelLabel: "Avbryt",
              }).then(async (ok) => {
                if (!ok) return;
                try {
                  await invoke("delete_virtual_copy", { id: copy.id });
                  const wasActive = this.activeId === copy.id;
                  this.copies = this.copies.filter((c) => c.id !== copy.id);
                  if (wasActive) {
                    this.activeId = null;
                    this.h.onSelect(null);
                  }
                  this.render();
                  window.dispatchEvent(new CustomEvent("kornrom:virtual-copies-changed"));
                  this.h.onStatus(`Slettet virtuell kopi «${copy.name}»`);
                } catch (err) {
                  this.h.onStatus(`Kunne ikke slette kopi: ${errorText(err)}`, true);
                }
              });
            },
          },
        ]);
      });
      nodes.push(btn);
    }

    this.pills.replaceChildren(...nodes);
  }
}
