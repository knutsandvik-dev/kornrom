// Kopier og lim inn innstillinger (trinn 14).
//
//   Ctrl+Shift+C = kopier: velg hvilke grupper som skal med (huskes til neste gang)
//   Ctrl+Shift+V = lim inn på alle valgte bilder (biblioteket) eller bildet som er åpent (redigering)
//   Ctrl+Shift+Z = angre siste innliming i biblioteket (UI8)
//
// Bare de valgte gruppene endres hos mottakeren – resten av redigeringene beholdes.
// Beskjæring er av som standard (den passer sjelden for andre bilder).
// Stjerner og flagg kopieres aldri (backend beholder dem i sidecar-filen).
//
// UI8-BATCH-EDIT: forhåndsvisning før innliming på flere bilder, fremdrift med avbryting,
// resultatrapport og angring. Før et bilde endres, huskes redigeringene det hadde (i minnet,
// til Kornrom lukkes eller neste innliming). Angring rører bare bilder som ikke er redigert
// på nytt etter innlimingen.
import "./settingsClipboard.css";
import { api, bumpThumb, type FileEntry } from "../api";
import { intlLocale, t } from "../i18n";
import { editedThumbs } from "./editedThumbs";
import { cropRect, fitInside, frameSize, isInside, rectToCrop } from "./geometry";
import { HSL_KEYS } from "./hsl";
import { cloneDefaults, cloneSettings, fromSidecar, isDefault, toSidecar, type DevelopSettings, type SettingKey } from "./settings";

export interface CopyGroup {
  id: string;
  readonly label: string;
  keys: readonly SettingKey[];
  /** Med som standard. */
  defaultOn: boolean;
}

export const COPY_GROUPS: readonly CopyGroup[] = [
  { id: "wb", get label() { return t("clip.group.wb"); }, keys: ["temperature", "tint"], defaultOn: true },
  { id: "exposure", get label() { return t("clip.group.exposure"); }, keys: ["exposure"], defaultOn: true },
  { id: "tone", get label() { return t("clip.group.tone"); }, keys: ["contrast", "highlights", "shadows", "whites", "blacks"], defaultOn: true },
  { id: "curve", get label() { return t("clip.group.curve"); }, keys: ["curve"], defaultOn: true },
  { id: "color", get label() { return t("clip.group.color"); }, keys: ["saturation", "vibrance"], defaultOn: true },
  { id: "hsl", get label() { return t("clip.group.hsl"); }, keys: HSL_KEYS, defaultOn: true },
  {
    id: "split",
    get label() { return t("clip.group.split"); },
    keys: ["splitShadowHue", "splitShadowSat", "splitHighlightHue", "splitHighlightSat"],
    defaultOn: true,
  },
  { id: "film", get label() { return t("clip.group.film"); }, keys: ["filmStock", "filmStrength", "filmExposure"], defaultOn: true },
  { id: "lut", get label() { return t("clip.group.lut"); }, keys: ["lut", "lutStrength"], defaultOn: true },
  { id: "halation", get label() { return t("clip.group.halation"); }, keys: ["halationAmount", "halationRadius", "halationThreshold"], defaultOn: true },
  { id: "vignette", get label() { return t("clip.group.vignette"); }, keys: ["vignetteAmount", "vignetteMidpoint"], defaultOn: true },
  {
    id: "detail",
    get label() { return t("clip.group.detail"); },
    keys: ["sharpAmount", "sharpRadius", "sharpMasking", "noiseLuma", "noiseColor", "noiseDetail"],
    defaultOn: true,
  },
  { id: "lens", get label() { return t("clip.group.lens"); }, keys: ["lensDistortion", "lensVignette", "lensVignetteMid", "lensCA", "lensDefringe", "lensAutoCrop", "lensProfile"], defaultOn: true },
  { id: "grain", get label() { return t("clip.group.grain"); }, keys: ["grainAmount", "grainSize", "grainRoughness", "grainColor"], defaultOn: true },
  { id: "local", get label() { return t("clip.group.local"); }, keys: ["masks"], defaultOn: false },
  {
    id: "geometry",
    get label() { return t("clip.group.geometry"); },
    keys: ["cropLeft", "cropTop", "cropWidth", "cropHeight", "angle", "rotation", "flipH"],
    defaultOn: false,
  },
];

const STORAGE_KEY = "kornrom.copyGroups.v1";
const PARALLEL = 4;
const MAX_ERRORS_SHOWN = 3;
/** Maks antall feil som listes i resultatdialogen. */
const MAX_ERRORS_LISTED = 20;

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
  from: string; sourceId: number;
  groups: string[];
  patch: SettingsPatch;
}

/** UI8: det ett bilde hadde før innliming, og det innlimingen skrev. */
interface BackupEntry {
  file: FileEntry;
  /** Normaliserte redigeringer før innliming, eller null = ingen redigeringer. */
  before: string | null;
  /** Normaliserte redigeringer etter innliming (for å oppdage senere endringer). */
  after: string;
}

interface PasteBatch {
  from: string;
  entries: BackupEntry[];
}

interface PasteResult {
  ok: number;
  failed: string[];
  /** Ikke påbegynt fordi innlimingen ble avbrutt. */
  skipped: number;
  cancelled: boolean;
  batch: PasteBatch;
}

type InfoLine = [text: string, className?: string];

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

const fmt = (n: number): string => n.toLocaleString(intlLocale());

/** Samme form som appen selv skriver – gjør sammenligning og gjenoppretting forutsigbar. */
function normalize(json: string | null): string {
  return json ? toSidecar(fromSidecar(json)) : toSidecar(cloneDefaults());
}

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

  // ---------- UI8-BATCH-EDIT ----------
  private cancelRequested = false;
  /** Siste innliming som kan angres (bare bilder som faktisk ble endret). */
  private lastBatch: PasteBatch | null = null;
  private resolveBatch: ((ok: boolean) => void) | null = null;
  private undoConfirmPending = false; // UI8E-BATCH-UX: block duplicate confirmation dialogs.
  private readonly batchDialog = document.createElement("dialog");
  private readonly batchTitle = document.createElement("h2");
  private readonly batchInfo = document.createElement("div");
  private readonly batchProgress = document.createElement("progress");
  private readonly batchText = document.createElement("p");
  private readonly batchErrors = document.createElement("ul");
  private readonly batchUndo = document.createElement("button");
  private readonly batchCancel = document.createElement("button");
  private readonly batchClose = document.createElement("button");
  private readonly batchGo = document.createElement("button");

  constructor(private readonly host: ClipboardHost) {
    this.dialog = document.createElement("dialog");
    this.dialog.className = "export-dialog copy-dialog";
    this.dialog.setAttribute("aria-labelledby", "copy-title");
    const form = document.createElement("form");
    form.noValidate = true;
    const h2 = document.createElement("h2");
    h2.id = "copy-title";
    h2.textContent = t("clip.title");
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
    const all = this.linkButton(t("clip.all"), () => this.setAll(true));
    const none = this.linkButton(t("clip.none"), () => this.setAll(false));
    const look = this.linkButton(t("clip.lookOnly"), () => {
      for (const [id, box] of this.boxes) box.checked = !["wb", "exposure", "geometry"].includes(id);
    });
    quick.append(all, none, look);
    const actions = document.createElement("div");
    actions.className = "export-actions";
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.className = "small";
    cancel.textContent = t("action.cancel");
    const ok = document.createElement("button");
    ok.type = "submit";
    ok.className = "go";
    ok.textContent = t("clip.copyBtn");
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

    this.setupBatchDialog();
    // UI8D-RESET-DIALOG: separate action in library toolbar, no context-menu interference.
    const resetSelected = document.createElement("button");
    resetSelected.type = "button";
    resetSelected.className = "small kr-reset-selected";
    resetSelected.textContent = t("clip.resetSelBtn");
    resetSelected.title = t("clip.resetSelTip");
    resetSelected.addEventListener("click", () => void this.resetSelectedEdits());
    (document.querySelector("#library-view .toolbar") ?? document.querySelector("#library-view"))?.append(resetSelected);
  }

  get hasClip(): boolean {
    return this.clip !== null;
  }

  /** UI8: finnes det en innliming som kan angres? */
  get canUndoPaste(): boolean {
    return (this.lastBatch?.entries.length ?? 0) > 0;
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
    } else if (key === "z" && this.host.mode() === "library" && this.canUndoPaste && !this.busy) {
      // UI8: bare i biblioteket og bare når det finnes noe å angre – ellers går tasten videre.
      ev.preventDefault();
      void this.confirmUndo();
    }
  }

  get clipFrom(): string {
    return this.clip?.from ?? "";
  }

  async copy(): Promise<void> {
    if (this.busy) return;
    const file = this.host.source();
    if (!file) {
      this.host.status(t("clip.selectCopy"), true);
      return;
    }
    await this.copyFrom(file);
  }

  async copyFrom(file: FileEntry): Promise<void> {
    if (this.busy) return;
    let settings: DevelopSettings;
    try {
      const editorNow = this.host.mode() === "develop" && this.host.source()?.id === file.id ? this.host.editorSettings() : null;
      settings = editorNow ?? (await this.read(file));
    } catch (err) {
      this.host.status(t("clip.readErr", { name: file.fileName, err: errorText(err) }), true);
      return;
    }
    const groups = await this.ask(file);
    if (!groups) return;
    this.clip = { from: file.fileName, sourceId: file.id, groups, patch: extractGroups(settings, groups) };
    const names = COPY_GROUPS.filter((g) => groups.includes(g.id)).map((g) => g.label.toLowerCase());
    this.host.status(t("clip.copied", { name: file.fileName, groups: names.join(", ") }));
  }

  async paste(): Promise<void> {
    if (this.busy) return;
    const clip = this.clip;
    if (!clip) {
      this.host.status(t("clip.nothing"), true);
      return;
    }
    if (this.host.mode() === "develop") {
      if (this.host.applyToEditor(clip.patch)) this.host.status(t("clip.pastedOne", { from: clip.from }));
      else this.host.status(t("clip.notReady"), true);
      return;
    }
    await this.pasteTo(this.host.targets());
  }

  async pasteTo(explicitTargets: FileEntry[]): Promise<void> {
    if (this.busy) return;
    const clip = this.clip;
    if (!clip) {
      this.host.status(t("clip.nothing"), true);
      return;
    }
    // UI8E-BATCH-UX: source image must never be counted as a paste target.
    const sourceId = clip.sourceId;
    const targets = [...new Map(explicitTargets
      .filter((file) => file.id !== sourceId)
      .map((file) => [file.id, file] as const)).values()];
    if (targets.length === 0) {
      this.host.status(t("clip.selectTargets"), true);
      return;
    }
    // UI8: forhåndsvisning og dialog for flere bilder; ett bilde limes inn direkte (kan angres med Ctrl+Shift+Z).
    const interactive = targets.length > 1;
    if (interactive && !(await this.openConfirm(t("clip.pasteTitle"), this.previewLines(clip, targets), t("clip.pasteBtn")))) {
      this.batchDialog.close();
      this.host.status(t("clip.pasteCancelled"));
      return;
    }
    this.busy = true;
    this.cancelRequested = false;
    if (interactive) {
      this.batchTitle.textContent = t("clip.pasting");
      this.setInfo([]);
      this.setPhase("running");
    }
    let result: PasteResult;
    try {
      result = await this.pasteMany(targets, clip, interactive);
    } catch (err) {
      // pasteMany fanger feil per bilde – dette er bare et sikkerhetsnett.
      result = { ok: 0, failed: [t("clip.unexpectedErr", { err: errorText(err) })], skipped: 0, cancelled: false, batch: { from: clip.from, entries: [] } };
    } finally {
      this.busy = false;
    }
    this.reportPaste(clip, targets.length, result, interactive);
  }

  // UI8D-RESET-DIALOG: explicit batch reset. Preserve each previous edit before deleting it.
  async resetSelectedEdits(): Promise<void> {
    if (this.busy || this.host.mode() !== "library") return;
    const targets = [...new Map(this.host.targets().map((f) => [f.id, f])).values()];
    if (!targets.length) { this.host.status(t("clip.resetSelectFirst"), true); return; }
    const ok = await this.openConfirm(t("clip.resetConfirmTitle"), [
      [t("clip.resetConfirmLine1", { n: fmt(targets.length) })],
      [t("clip.resetConfirmLine2"), "muted"],
      [t("clip.resetConfirmLine3"), "kr-batch-warn"],
    ], t("clip.resetBtn"));
    if (!ok) { this.batchDialog.close(); return; }
    this.busy = true;
    this.lastBatch = null; // A new reset replaces the previous undo history.
    this.cancelRequested = false;
    this.batchTitle.textContent = t("clip.resetting");
    this.setInfo([]);
    this.setErrors([]);
    this.setPhase("running");
    const batch: PasteBatch = { from: t("clip.resetFromWord"), entries: [] };
    const failed: string[] = [];
    let next = 0;
    let started = 0;
    let done = 0;
    let reset = 0;
    const total = targets.length;
    const progress = (): void => {
      this.batchProgress.value = total ? done / total : 1;
      this.batchText.textContent = this.cancelRequested
        ? t("clip.resetCancelling", { done: fmt(done), total: fmt(total) })
        : t("clip.resetProgress", { done: fmt(done), total: fmt(total), err: fmt(failed.length) });
      this.host.status(this.batchText.textContent);
    };
    progress();
    const worker = async (): Promise<void> => {
      for (;;) {
        if (this.cancelRequested) return;
        const file = targets[next++];
        if (!file) return;
        started++;
        try {
          const beforeJson = await api.loadEdits(file.id);
          const before = beforeJson ? normalize(beforeJson) : null;
          if (before !== null) {
            await api.deleteEdits(file.id);
            // Only successful deletions are eligible for undo.
            batch.entries.push({ file, before, after: normalize(null) });
            this.lastBatch = batch;
            this.setHasEdit(file, false);
            bumpThumb(file.id);
            reset++;
          }
        } catch (err) {
          failed.push(`${file.fileName}: ${errorText(err)}`);
        }
        done++;
        progress();
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(PARALLEL, total) }, worker));
    } finally {
      this.busy = false;
      this.host.changed();
    }
    const skipped = total - started;
    this.batchTitle.textContent = this.cancelRequested ? t("clip.resetDoneAborted") : t("clip.resetDone");
    this.setInfo([
      [t("clip.resetSummary", { ok: fmt(reset), err: fmt(failed.length), skip: fmt(skipped) })],
      [t("clip.resetUndoHint"), "muted"],
    ]);
    this.batchProgress.value = total ? done / total : 1;
    this.batchText.textContent = this.lastBatch === batch ? t("clip.resetCanUndo") : t("clip.resetNoneRemoved");
    this.setErrors(failed);
    this.setPhase("done", reset > 0);
    this.host.status(t("clip.resetStatus", { ok: fmt(reset), err: fmt(failed.length), skip: fmt(skipped) }), failed.length > 0);
    this.batchClose.focus();
  }
  /** UI8: setter bildene fra siste innliming tilbake til redigeringene de hadde før. */
  async undoLastPaste(): Promise<void> {
    if (this.busy) return;
    const batch = this.lastBatch;
    if (!batch || batch.entries.length === 0) {
      this.host.status(t("clip.noUndo"), true);
      return;
    }
    const interactive = this.batchDialog.open;
    this.busy = true;
    if (interactive) {
      this.batchTitle.textContent = t("clip.undoingTitle");
      this.setInfo([]);
      this.setErrors([]);
      this.setPhase("running");
      this.batchCancel.hidden = true; // angring fullføres alltid
    }
    const total = batch.entries.length;
    const failed: string[] = [];
    const retry: BackupEntry[] = [];
    const edited: FileEntry[] = [];
    let restored = 0;
    let changedLater = 0;
    let done = 0;
    let next = 0;
    const progress = (): void => {
      const text = t("clip.undoing", { done: fmt(done), total: fmt(total) });
      if (interactive) {
        this.batchProgress.value = total ? done / total : 1;
        this.batchText.textContent = text;
      }
      this.host.status(text);
    };
    progress();
    const worker = async (): Promise<void> => {
      for (;;) {
        const entry = batch.entries[next++];
        if (!entry) return;
        try {
          const now = normalize(await api.loadEdits(entry.file.id));
          if (now !== entry.after) {
            // Redigert etter innlimingen – ikke overskriv brukerens nyere arbeid.
            changedLater++;
          } else {
            if (entry.before) await api.saveEdits(entry.file.id, entry.before);
            else await api.deleteEdits(entry.file.id);
            restored++;
            const hasEdit = entry.before !== null;
            this.setHasEdit(entry.file, hasEdit);
            if (hasEdit) edited.push(entry.file);
            else bumpThumb(entry.file.id);
          }
        } catch (err) {
          failed.push(`${entry.file.fileName}: ${errorText(err)}`);
          retry.push(entry);
        }
        done++;
        progress();
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(PARALLEL, total) }, worker));
    } finally {
      // Bare bilder som feilet kan forsøkes igjen; resten er ferdig behandlet.
      this.lastBatch = retry.length > 0 ? { from: batch.from, entries: retry } : null;
      this.busy = false;
      this.host.changed();
      void editedThumbs.ensure(edited);
    }
    const parts = [t("clip.undoRestored", { ok: fmt(restored), total: fmt(total) })];
    if (changedLater) parts.push(t("clip.undoChangedLater", { n: fmt(changedLater) }));
    if (failed.length) parts.push(t("clip.undoFailed", { n: fmt(failed.length) }));
    const summary = t("clip.undoSummary", { from: batch.from, parts: parts.join(" · ") });
    this.host.status(summary, failed.length > 0);
    if (!interactive) return;
    this.batchTitle.textContent = failed.length ? t("clip.undoDoneErr") : t("clip.undoDone");
    this.setInfo([[summary]]);
    this.batchProgress.value = 1;
    this.batchText.textContent = failed.length ? t("clip.undoRetry") : "";
    this.setErrors(failed);
    this.setPhase("done", this.canUndoPaste);
    this.batchClose.focus();
  }

  // ---------- Intern ----------

  private async read(file: FileEntry): Promise<DevelopSettings> {
    const json = await api.loadEdits(file.id);
    return json ? fromSidecar(json) : cloneDefaults();
  }

  private setHasEdit(file: FileEntry, hasEdit: boolean): void {
    for (const f of new Set([file, ...this.host.instances(file.id)])) f.hasEdit = hasEdit;
  }

  private async pasteMany(targets: FileEntry[], clip: Clip, interactive: boolean): Promise<PasteResult> {
    const failed: string[] = [];
    const edited: FileEntry[] = [];
    const batch: PasteBatch = { from: clip.from, entries: [] };
    const total = targets.length;
    let done = 0;
    let next = 0;
    let started = 0;
    const progress = (): void => {
      const errors = failed.length ? t("clip.pasteErrSuffix", { n: fmt(failed.length) }) : "";
      const text = t("clip.pasteProgress", { done: fmt(done), total: fmt(total), err: errors });
      if (interactive) {
        this.batchProgress.value = total ? done / total : 1;
        this.batchText.textContent = this.cancelRequested
          ? t("clip.pasteCancelling", { done: fmt(done), total: fmt(total) })
          : text;
      }
      if (total > 1) this.host.status(text);
    };
    progress();
    const worker = async (): Promise<void> => {
      for (;;) {
        if (this.cancelRequested) return;
        const file = targets[next++];
        if (!file) return;
        started++;
        try {
          const json = await api.loadEdits(file.id);
          const current = json ? fromSidecar(json) : cloneDefaults();
          const before = isDefault(current) ? null : toSidecar(current);
          const size = file.width && file.height ? { w: file.width, h: file.height } : null;
          const merged = mergePatch(current, clip.patch, size);
          const hasEdit = !isDefault(merged);
          const written = hasEdit ? toSidecar(merged) : null;
          if (written) await api.saveEdits(file.id, written);
          else await api.deleteEdits(file.id);
          // Registreres rett etter lagring, så angring virker selv om noe senere feiler.
          batch.entries.push({ file, before, after: normalize(written) });
          if (batch.entries.length === 1) this.lastBatch = batch;
          this.setHasEdit(file, hasEdit);
          if (hasEdit) edited.push(file);
          else bumpThumb(file.id);
        } catch (err) {
          failed.push(`${file.fileName}: ${errorText(err)}`);
        }
        done++;
        progress();
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(PARALLEL, total) }, worker));
    } finally {
      this.host.changed();
      void editedThumbs.ensure(edited);
    }
    return {
      ok: done - failed.length,
      failed,
      skipped: total - started,
      cancelled: this.cancelRequested,
      batch,
    };
  }

  private previewLines(clip: Clip, targets: FileEntry[]): InfoLine[] {
    const names = COPY_GROUPS.filter((g) => clip.groups.includes(g.id)).map((g) => g.label);
    const alreadyEdited = targets.filter((f) => f.hasEdit).length;
    const lines: InfoLine[] = [
      [t("clip.previewFrom", { from: clip.from, n: fmt(targets.length) })],
      [t("clip.previewChanges", { names: names.join(", ") })],
      [t("clip.previewKeep"), "muted"],
    ];
    if (alreadyEdited > 0) {
      lines.push([t("clip.previewAlready", { n: fmt(alreadyEdited) }), "kr-batch-warn"]);
    }
    if (clip.groups.includes("geometry")) {
      lines.push([t("clip.previewGeo"), "kr-batch-warn"]);
    }
    if (clip.groups.includes("local")) {
      lines.push([t("clip.previewLocal"), "kr-batch-warn"]);
    }
    return lines;
  }

  private reportPaste(clip: Clip, total: number, r: PasteResult, interactive: boolean): void {
    const canUndo = this.lastBatch === r.batch && r.batch.entries.length > 0;
    const undoHint = canUndo ? t("clip.undoHint") : "";
    if (r.failed.length === 0 && !r.cancelled) {
      this.host.status(r.ok === 1
        ? t("clip.reportOne", { from: clip.from, undo: undoHint })
        : t("clip.reportMany", { from: clip.from, n: fmt(r.ok), undo: undoHint }));
    } else {
      const parts = [t("clip.reportSome", { ok: fmt(r.ok), total: fmt(total) })];
      if (r.skipped) parts.push(t("clip.reportSkipped", { n: fmt(r.skipped) }));
      if (r.failed.length) {
        const shown = r.failed.slice(0, MAX_ERRORS_SHOWN).join(" · ");
        const more = r.failed.length > MAX_ERRORS_SHOWN ? t("clip.reportMore", { n: fmt(r.failed.length - MAX_ERRORS_SHOWN) }) : "";
        parts.push(t("clip.reportFailed", { shown, more }));
      }
      this.host.status(parts.join(" – ") + undoHint, r.failed.length > 0);
    }
    if (!interactive) return;
    this.batchTitle.textContent = r.cancelled
      ? t("clip.doneCancelled")
      : r.failed.length
        ? t("clip.doneErr")
        : t("clip.doneOk");
    const lines: InfoLine[] = [[t("clip.doneSummary", { ok: fmt(r.ok), total: fmt(total), from: clip.from })]];
    if (r.failed.length) lines.push([t("clip.doneFailCount", { n: fmt(r.failed.length) }), "kr-batch-warn"]);
    if (r.skipped) lines.push([t("clip.doneSkipCount", { n: fmt(r.skipped) }), "muted"]);
    this.setInfo(lines);
    this.batchProgress.value = total ? (r.ok + r.failed.length) / total : 1;
    this.batchText.textContent = canUndo ? t("clip.doneUndoNote") : "";
    this.setErrors(r.failed);
    this.setPhase("done", canUndo);
    this.batchClose.focus();
  }

  private async confirmUndo(): Promise<void> {
    const batch = this.lastBatch;
    if (!batch || batch.entries.length === 0 || this.busy || this.undoConfirmPending) return;
    this.undoConfirmPending = true;
    try {
      const ok = await this.openConfirm(
      t("clip.undoConfirmTitle"),
      [
        [t("clip.undoConfirmLine1", { n: fmt(batch.entries.length), from: batch.from })],
        [t("clip.undoConfirmLine2"), "muted"],
      ],
      t("clip.undoBtn"),
    );
      if (!ok) {
      this.batchDialog.close();
      return;
    }
      await this.undoLastPaste();
    } finally {
      this.undoConfirmPending = false;
    }
  }

  private setupBatchDialog(): void {
    const d = this.batchDialog;
    d.className = "export-dialog copy-dialog kr-batch-dialog";
    d.setAttribute("aria-labelledby", "kr-batch-title");
    this.batchTitle.id = "kr-batch-title";
    this.batchInfo.className = "kr-batch-info";
    this.batchProgress.max = 1;
    this.batchProgress.value = 0;
    this.batchText.className = "muted";
    this.batchText.setAttribute("aria-live", "polite");
    this.batchErrors.className = "kr-batch-errors";
    const actions = document.createElement("div");
    actions.className = "export-actions";
    const buttons: Array<[HTMLButtonElement, string, string]> = [
      [this.batchUndo, t("clip.undoBatchBtn"), "small"],
      [this.batchCancel, t("action.cancel"), "small"],
      [this.batchClose, t("clip.closeBtn"), "small"],
      [this.batchGo, t("clip.pasteBtn"), "go"],
    ];
    for (const [b, text, cls] of buttons) {
      b.type = "button";
      b.textContent = text;
      b.className = cls;
      actions.append(b);
    }
    d.append(this.batchTitle, this.batchInfo, this.batchProgress, this.batchText, this.batchErrors, actions);
    document.body.append(d);

    this.batchGo.addEventListener("click", () => this.settleBatch(true));
    this.batchCancel.addEventListener("click", () => {
      if (this.busy) {
        // Bilder som er i gang fullføres; ingen nye startes.
        this.cancelRequested = true;
        this.batchCancel.disabled = true;
        this.batchText.textContent = t("clip.cancellingShort");
      } else {
        this.settleBatch(false);
      }
    });
    this.batchClose.addEventListener("click", () => d.close());
    // UI8E-BATCH-UX: one click performs one undo; disable until it completes.
    this.batchUndo.addEventListener("click", () => {
      if (this.busy || this.undoConfirmPending) return;
      void this.undoLastPaste();
    });
    d.addEventListener("cancel", (ev) => {
      ev.preventDefault();
      if (this.busy) return; // Esc stopper ikke midt i lagring – bruk Avbryt
      if (this.resolveBatch) this.settleBatch(false);
      else d.close();
    });
  }

  private openConfirm(title: string, lines: InfoLine[], goLabel: string): Promise<boolean> {
    this.batchTitle.textContent = title;
    this.setInfo(lines);
    this.batchText.textContent = "";
    this.setErrors([]);
    this.batchGo.textContent = goLabel;
    this.setPhase("preview");
    return new Promise((resolve) => {
      this.resolveBatch = resolve;
      if (!this.batchDialog.open) this.batchDialog.showModal();
      this.batchGo.focus();
    });
  }

  private settleBatch(ok: boolean): void {
    const resolve = this.resolveBatch;
    this.resolveBatch = null;
    resolve?.(ok);
  }

  private setPhase(phase: "preview" | "running" | "done", canUndo = false): void {
    this.batchGo.hidden = phase !== "preview";
    this.batchCancel.hidden = phase === "done";
    this.batchCancel.disabled = false;
    this.batchClose.hidden = phase !== "done";
    this.batchUndo.hidden = phase !== "done" || !canUndo;
    this.batchUndo.disabled = false;
    this.batchProgress.hidden = phase === "preview";
  }

  private setInfo(lines: InfoLine[]): void {
    this.batchInfo.replaceChildren(
      ...lines.map(([text, cls]) => {
        const p = document.createElement("p");
        p.textContent = text;
        if (cls) p.className = cls;
        return p;
      }),
    );
  }

  private setErrors(errors: string[]): void {
    const items = errors.slice(0, MAX_ERRORS_LISTED).map((text) => {
      const li = document.createElement("li");
      li.textContent = text;
      return li;
    });
    if (errors.length > MAX_ERRORS_LISTED) {
      const li = document.createElement("li");
      li.textContent = t("clip.andMore", { n: fmt(errors.length - MAX_ERRORS_LISTED) });
      items.push(li);
    }
    this.batchErrors.replaceChildren(...items);
    this.batchErrors.hidden = items.length === 0;
  }

  private ask(file: FileEntry): Promise<string[] | null> {
    this.sourceLabel.textContent = t("clip.askFrom", { path: `${file.folder ? `${file.folder}/` : ""}${file.fileName}` });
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