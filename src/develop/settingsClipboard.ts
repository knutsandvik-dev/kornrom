// Kopier og lim inn innstillinger (trinn 14).
//
//   Ctrl+Shift+C = kopier: velg hvilke grupper som skal med (huskes til neste gang)
//   Ctrl+Shift+V = lim inn på alle valgte bilder (biblioteket) eller bildet som er åpent (redigering)
//
// Bare de valgte gruppene endres hos mottakeren – resten av redigeringene beholdes.
// Beskjæring er av som standard (den passer sjelden for andre bilder).
// Stjerner og flagg kopieres aldri (backend beholder dem i sidecar-filen).
import "./settingsClipboard.css";

import { ask } from "@tauri-apps/plugin-dialog";

import { api, bumpThumb, type FileEntry } from "../api";
import { editedThumbs } from "./editedThumbs";
import { cropRect, fitInside, frameSize, isInside, rectToCrop } from "./geometry";
import { HSL_KEYS } from "./hsl";
import { cloneDefaults, cloneSettings, fromSidecar, isDefault, toSidecar, type DevelopSettings, type SettingKey } from "./settings";

export interface CopyGroup {
  id: string;
  label: string;
  keys: readonly SettingKey[];
  /** Med som standard. */
  defaultOn: boolean;
}

export const COPY_GROUPS: readonly CopyGroup[] = [
  { id: "wb", label: "Hvitbalanse", keys: ["temperature", "tint"], defaultOn: true },
  { id: "exposure", label: "Eksponering", keys: ["exposure"], defaultOn: true },
  { id: "tone", label: "Kontrast, høylys og skygger", keys: ["contrast", "highlights", "shadows"], defaultOn: true },
  { id: "curve", label: "Kurve", keys: ["curve"], defaultOn: true },
  { id: "color", label: "Metning og vibrance", keys: ["saturation", "vibrance"], defaultOn: true },
  { id: "hsl", label: "HSL-farger", keys: HSL_KEYS, defaultOn: true },
  {
    id: "split",
    label: "Splitt-toning",
    keys: ["splitShadowHue", "splitShadowSat", "splitHighlightHue", "splitHighlightSat"],
    defaultOn: true,
  },
  { id: "lut", label: "Fargeprofil (LUT)", keys: ["lut", "lutStrength"], defaultOn: true },
  { id: "halation", label: "Halation", keys: ["halationAmount", "halationRadius", "halationThreshold"], defaultOn: true },
  { id: "vignette", label: "Vignett", keys: ["vignetteAmount", "vignetteMidpoint"], defaultOn: true },
  {
    id: "detail",
    label: "Skarphet og støyreduksjon",
    keys: ["sharpAmount", "sharpRadius", "sharpMasking", "noiseLuma", "noiseColor"],
    defaultOn: true,
  },
  { id: "lens", label: "Objektivkorrigering", keys: ["lensDistortion", "lensVignette", "lensCA"], defaultOn: true },
  { id: "grain", label: "Korn", keys: ["grainAmount", "grainSize", "grainRoughness", "grainColor"], defaultOn: true },
  { id: "local", label: "Lokale justeringer", keys: ["masks"], defaultOn: false },
  {
    id: "geometry",
    label: "Beskjæring og rotasjon",
    keys: ["cropLeft", "cropTop", "cropWidth", "cropHeight", "angle", "rotation", "flipH"],
    defaultOn: false,
  },
];

const STORAGE_KEY = "kornrom.copyGroups.v1";
/** Spør før innliming på så mange bilder. */
const CONFIRM_FROM = 10;
const PARALLEL = 4;
const MAX_ERRORS_SHOWN = 3;

export type SettingsPatch = Partial<DevelopSettings>;

export interface ClipboardHost {
  mode(): "library" | "develop";
  /** Bildet det kopieres fra (hovedbildet i biblioteket / bildet som er åpent). */
  source(): FileEntry | null;
  /** Bildene det limes inn på i biblioteket (valgte). */
  targets(): FileEntry[];
  /** Redigeringsvisningen: gjeldende innstillinger (også ulagrede), eller null. */
  editorSettings(): DevelopSettings | null;
  /** Redigeringsvisningen: størrelsen på forhåndsvisningen (for å tilpasse beskjæring). */
  editorSize(): { w: number; h: number } | null;
  /** Redigeringsvisningen: bruk innstillingene på bildet som er åpent. */
  applyToEditor(patch: SettingsPatch): boolean;
  instances(id: number): FileEntry[];
  /** Redigert-status er endret – tegn rutenettet på nytt. */
  changed(): void;
  status(text: string, isError?: boolean): void;
}

interface Clip {
  from: string;
  groups: string[];
  patch: SettingsPatch;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const fmt = (n: number): string => n.toLocaleString("nb-NO");

function loadGroups(): Set<string> {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "null");
    if (Array.isArray(raw)) {
      const valid = new Set(COPY_GROUPS.map((g) => g.id));
      return new Set(raw.filter((x): x is string => typeof x === "string" && valid.has(x)));
    }
  } catch {
    /* standardvalg */
  }
  return new Set(COPY_GROUPS.filter((g) => g.defaultOn).map((g) => g.id));
}

/** Plukker ut feltene i de valgte gruppene (dyp kopi av kurven). */
export function extractGroups(s: DevelopSettings, groups: Iterable<string>): SettingsPatch {
  const chosen = new Set(groups);
  const copy = cloneSettings(s);
  const patch: Record<string, unknown> = {};
  for (const g of COPY_GROUPS) {
    if (!chosen.has(g.id)) continue;
    for (const k of g.keys) patch[k] = copy[k];
  }
  return patch as SettingsPatch;
}

/** Setter inn feltene. Beskjæring tilpasses mottakerens format så den ikke går utenfor bildet. */
export function mergePatch(base: DevelopSettings, patch: SettingsPatch, size: { w: number; h: number } | null): DevelopSettings {
  const next = cloneSettings({ ...base, ...cloneSettings({ ...base, ...patch }) });
  if ("cropLeft" in patch && size && size.w > 0 && size.h > 0) {
    const f = frameSize(next, size.w, size.h);
    const r = cropRect(next, f.w, f.h);
    if (!isInside(r, f.w, f.h, next.angle)) Object.assign(next, rectToCrop(fitInside(r, f.w, f.h, next.angle), f.w, f.h));
  }
  return next;
}

export class SettingsClipboard {
  private clip: Clip | null = null;
  private busy = false;
  private readonly dialog: HTMLDialogElement;
  private readonly sourceLabel: HTMLParagraphElement;
  private readonly boxes = new Map<string, HTMLInputElement>();
  private resolveDialog: ((groups: string[] | null) => void) | null = null;

  constructor(private readonly host: ClipboardHost) {
    this.dialog = document.createElement("dialog");
    this.dialog.className = "export-dialog copy-dialog";
    this.dialog.setAttribute("aria-labelledby", "copy-title");
    const form = document.createElement("form");
    form.noValidate = true;
    const h2 = document.createElement("h2");
    h2.id = "copy-title";
    h2.textContent = "Kopier innstillinger";
    this.sourceLabel = document.createElement("p");
    this.sourceLabel.className = "muted";

    const list = document.createElement("div");
    list.className = "copy-groups";
    const saved = loadGroups();
    for (const g of COPY_GROUPS) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = saved.has(g.id);
      label.append(box, document.createTextNode(` ${g.label}`));
      list.append(label);
      this.boxes.set(g.id, box);
    }

    const quick = document.createElement("div");
    quick.className = "copy-quick";
    const all = this.linkButton("Alle", () => this.setAll(true));
    const none = this.linkButton("Ingen", () => this.setAll(false));
    const look = this.linkButton("Bare looken", () => {
      for (const [id, box] of this.boxes) box.checked = !["wb", "exposure", "geometry"].includes(id);
    });
    quick.append(all, none, look);

    const actions = document.createElement("div");
    actions.className = "export-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "small";
    cancel.textContent = "Avbryt";
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.className = "go";
    ok.textContent = "Kopier";
    actions.append(cancel, ok);

    form.append(h2, this.sourceLabel, quick, list, actions);
    this.dialog.append(form);
    document.body.append(this.dialog);

    cancel.addEventListener("click", () => this.closeDialog(null));
    this.dialog.addEventListener("cancel", (ev) => {
      ev.preventDefault();
      this.closeDialog(null);
    });
    form.addEventListener("submit", (ev) => {
      ev.preventDefault();
      const groups = COPY_GROUPS.filter((g) => this.boxes.get(g.id)?.checked).map((g) => g.id);
      if (groups.length === 0) return;
      try {
        localStorage.setItem(STORAGE_KEY, JSON.stringify(groups));
      } catch {
        /* bare en bekvemmelighet */
      }
      this.closeDialog(groups);
    });
  }

  get hasClip(): boolean {
    return this.clip !== null;
  }

  handleKey(ev: KeyboardEvent): void {
    if (!(ev.ctrlKey || ev.metaKey) || !ev.shiftKey || ev.altKey || ev.repeat) return;
    if (document.querySelector("dialog[open]")) return;
    const key = ev.key.toLowerCase();
    if (key === "c") {
      ev.preventDefault();
      void this.copy();
    } else if (key === "v") {
      ev.preventDefault();
      void this.paste();
    }
  }

  async copy(): Promise<void> {
    if (this.busy) return;
    const file = this.host.source();
    if (!file) {
      this.host.status("Velg et bilde å kopiere fra", true);
      return;
    }
    let settings: DevelopSettings;
    try {
      settings = (this.host.mode() === "develop" ? this.host.editorSettings() : null) ?? (await this.read(file));
    } catch (err) {
      this.host.status(`Kunne ikke lese redigeringene til ${file.fileName}: ${errorText(err)}`, true);
      return;
    }
    const groups = await this.ask(file);
    if (!groups) return;
    this.clip = { from: file.fileName, groups, patch: extractGroups(settings, groups) };
    const names = COPY_GROUPS.filter((g) => groups.includes(g.id)).map((g) => g.label.toLowerCase());
    this.host.status(`Kopiert fra ${file.fileName}: ${names.join(", ")} · Ctrl+Shift+V limer inn`);
  }

  async paste(): Promise<void> {
    if (this.busy) return;
    const clip = this.clip;
    if (!clip) {
      this.host.status("Ingenting kopiert ennå – trykk Ctrl+Shift+C på et redigert bilde først", true);
      return;
    }
    if (this.host.mode() === "develop") {
      if (this.host.applyToEditor(clip.patch)) this.host.status(`Innstillinger fra ${clip.from} limt inn`);
      else this.host.status("Bildet er ikke klart for redigering ennå", true);
      return;
    }
    const targets = this.host.targets();
    if (targets.length === 0) {
      this.host.status("Velg bildene du vil lime inn på (Ctrl/Shift+klikk eller Ctrl+A)", true);
      return;
    }
    if (targets.length >= CONFIRM_FROM) {
      const ok = await ask(
        `Lime inn innstillinger fra ${clip.from} på ${fmt(targets.length)} bilder?\n\n` +
          "Bare de kopierte gruppene endres. Originalfilene røres ikke.",
        { title: "Lim inn innstillinger", kind: "info", okLabel: "Lim inn", cancelLabel: "Avbryt" },
      );
      if (!ok) return;
    }
    this.busy = true;
    try {
      await this.pasteMany(targets, clip);
    } finally {
      this.busy = false;
    }
  }

  // ---------- Intern ----------

  private async read(file: FileEntry): Promise<DevelopSettings> {
    const json = await api.loadEdits(file.id);
    return json ? fromSidecar(json) : cloneDefaults();
  }

  private async pasteMany(targets: FileEntry[], clip: Clip): Promise<void> {
    const failed: string[] = [];
    let done = 0;
    let next = 0;
    const edited: FileEntry[] = [];

    const worker = async (): Promise<void> => {
      for (;;) {
        const file = targets[next++];
        if (!file) return;
        try {
          const size = file.width && file.height ? { w: file.width, h: file.height } : null;
          const merged = mergePatch(await this.read(file), clip.patch, size);
          const hasEdit = !isDefault(merged);
          if (hasEdit) await api.saveEdits(file.id, toSidecar(merged));
          else await api.deleteEdits(file.id);
          for (const f of new Set([file, ...this.host.instances(file.id)])) f.hasEdit = hasEdit;
          if (hasEdit) edited.push(file);
          else bumpThumb(file.id);
        } catch (err) {
          failed.push(`${file.fileName}: ${errorText(err)}`);
        }
        done++;
        if (targets.length > 1) this.host.status(`Limer inn … ${fmt(done)} av ${fmt(targets.length)}`);
      }
    };
    await Promise.all(Array.from({ length: Math.min(PARALLEL, targets.length) }, worker));

    this.host.changed();
    void editedThumbs.ensure(edited);
    const ok = targets.length - failed.length;
    if (failed.length === 0) {
      this.host.status(`Innstillinger fra ${clip.from} limt inn på ${fmt(ok)} bilde${ok === 1 ? "" : "r"}`);
    } else {
      const shown = failed.slice(0, MAX_ERRORS_SHOWN).join(" · ");
      const more = failed.length > MAX_ERRORS_SHOWN ? ` · … og ${fmt(failed.length - MAX_ERRORS_SHOWN)} til` : "";
      this.host.status(`Limt inn på ${fmt(ok)} av ${fmt(targets.length)} – feilet: ${shown}${more}`, true);
    }
  }

  private ask(file: FileEntry): Promise<string[] | null> {
    this.sourceLabel.textContent = `Fra ${file.folder ? `${file.folder}/` : ""}${file.fileName} – velg hva som skal kopieres:`;
    return new Promise((resolve) => {
      this.resolveDialog = resolve;
      this.dialog.showModal();
      this.dialog.querySelector<HTMLButtonElement>("button[type=submit]")?.focus();
    });
  }

  private closeDialog(groups: string[] | null): void {
    if (this.dialog.open) this.dialog.close();
    const resolve = this.resolveDialog;
    this.resolveDialog = null;
    resolve?.(groups);
  }

  private setAll(on: boolean): void {
    for (const box of this.boxes.values()) box.checked = on;
  }

  private linkButton(text: string, onClick: () => void): HTMLButtonElement {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "link";
    b.textContent = text;
    b.addEventListener("click", onClick);
    return b;
  }
}
