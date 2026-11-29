#!/usr/bin/env python3
"""Trinn 15: angre og gjør om (Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y) i redigeringsvisningen.

Kjøres fra prosjektroten (etter at trinn 15-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn15.py

Forutsetter trinn 10–14. Trygt å kjøre flere ganger.
Lager sikkerhetskopi (*.for-trinn15) av hver fil som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn15")
    if not b.exists():
        shutil.copy2(path, b)


def patch(rel, edits):
    path = ROOT / rel
    if not path.exists():
        errors.append(f"{rel}: finnes ikke")
        return
    text = path.read_text(encoding="utf-8")
    original = text
    for marker, old, new in edits:
        if marker in text:
            continue
        if old not in text:
            errors.append(f"{rel}: fant ikke stedet for «{marker.strip()[:60]}»")
            continue
        text = text.replace(old, new, 1)
    if text != original:
        backup(path)
        path.write_text(text, encoding="utf-8")
        if rel not in changed:
            changed.append(rel)


# ---------- Editor ----------
patch("src/develop/editor.ts", [
    (
        'from "./history";',
        'import { Viewport } from "./viewport";\n',
        'import { Viewport } from "./viewport";\nimport { EditHistory } from "./history";\n',
    ),
    (
        "private readonly history = new EditHistory",
        "  private _active = false;\n",
        "  private _active = false;\n"
        "  /** Trinn 15: angre / gjør om. */\n"
        "  private readonly history = new EditHistory<DevelopSettings>(() => this.settings, cloneSettings);\n"
        "  /** Sant mens et angre-steg settes inn (skal ikke bli et nytt steg). */\n"
        "  private restoring = false;\n",
    ),
    (
        "if (!this.restoring) this.history.touched();",
        "  private commit(updatePanel = false): void {\n",
        "  private commit(updatePanel = false): void {\n    if (!this.restoring) this.history.touched();\n",
    ),
    (
        "this.editsLocked = true;\n    this.history.reset(this.settings);",
        "    this.hoverSettings = null;\n    this.editsLocked = true;\n",
        "    this.hoverSettings = null;\n    this.editsLocked = true;\n    this.history.reset(this.settings);\n",
    ),
    (
        "this.ensureLut(this.settings.lut);\n    this.history.reset(this.settings);",
        "    this.panel.setValues(this.settings);\n    this.ensureLut(this.settings.lut);\n",
        "    this.panel.setValues(this.settings);\n    this.ensureLut(this.settings.lut);\n"
        "    this.history.reset(this.settings);\n",
    ),
    (
        "private stepHistory(",
        "  // ---------- Lagring ----------",
        """  // ---------- Angre / gjør om (trinn 15) ----------

  undo(): void {
    this.stepHistory(-1);
  }

  redo(): void {
    this.stepHistory(1);
  }

  /** Kalles når «Angre» / «Gjør om» blir tilgjengelig eller ikke. */
  setHistoryListener(listener: (canUndo: boolean, canRedo: boolean) => void): void {
    this.history.onChange = () => listener(this.history.canUndo, this.history.canRedo);
    this.history.onChange();
  }

  private stepHistory(direction: 1 | -1): void {
    if (!this._active || this.editsLocked || !this.preview || this.grainTest) return;
    const snapshot = direction < 0 ? this.history.undo() : this.history.redo();
    if (!snapshot) {
      this.cb.onStatus(direction < 0 ? "Ingenting å angre" : "Ingenting å gjøre om");
      return;
    }
    this.hoverSettings = null;
    this.settings = snapshot;
    this.ensureLut(this.settings.lut);
    this.restoring = true;
    try {
      this.commit(true);
    } finally {
      this.restoring = false;
    }
    const left = this.history.undoCount;
    this.cb.onStatus(
      `${direction < 0 ? "Angret" : "Gjort om"} · ${left} steg kan angres · Ctrl+Shift+Z gjør om`,
    );
  }

  // ---------- Lagring ----------""",
    ),
])

# ---------- Hjelpetekst ----------
patch("src/develop/panel.ts", [(
    "Ctrl+Z / Ctrl+Shift+Z",
    '      "G – korntest på grå gradient<br>" +\n',
    '      "G – korntest på grå gradient<br>" +\n'
    '      "Ctrl+Z / Ctrl+Shift+Z – angre / gjør om<br>" +\n',
)])

# ---------- main.ts: knapper og taster ----------
M = "src/main.ts"
patch(M, [
    (
        "function handleUndoKey(",
        "// ---------- Trinn 14: kopier og lim inn innstillinger ----------",
        """// ---------- Trinn 15: angre / gjør om ----------

const undoButton = document.createElement("button");
undoButton.type = "button";
undoButton.className = "small";
undoButton.textContent = "↶ Angre";
undoButton.title = "Angre (Ctrl+Z)";
const redoButton = document.createElement("button");
redoButton.type = "button";
redoButton.className = "small";
redoButton.textContent = "↷ Gjør om";
redoButton.title = "Gjør om (Ctrl+Shift+Z eller Ctrl+Y)";
undoButton.addEventListener("click", () => editor.undo());
redoButton.addEventListener("click", () => editor.redo());
el("editor-back").after(undoButton, redoButton);
editor.setHistoryListener((canUndo, canRedo) => {
  undoButton.disabled = !canUndo;
  redoButton.disabled = !canRedo;
});

function handleUndoKey(ev: KeyboardEvent): void {
  if (state.mode !== "develop" || !(ev.ctrlKey || ev.metaKey) || ev.altKey) return;
  if (document.querySelector("dialog[open]")) return;
  const t = ev.target;
  if (t instanceof HTMLTextAreaElement) return;
  if (t instanceof HTMLInputElement && !["range", "checkbox", "radio", "button"].includes(t.type)) return;
  const key = ev.key.toLowerCase();
  if (key === "z" && !ev.shiftKey) {
    ev.preventDefault();
    editor.undo();
  } else if ((key === "z" && ev.shiftKey) || (key === "y" && !ev.shiftKey)) {
    ev.preventDefault();
    editor.redo();
  }
}

// ---------- Trinn 14: kopier og lim inn innstillinger ----------""",
    ),
    (
        "handleUndoKey(ev));",
        '  document.addEventListener("keydown", (ev) => settingsClipboard.handleKey(ev));\n',
        '  document.addEventListener("keydown", (ev) => settingsClipboard.handleKey(ev));\n'
        '  document.addEventListener("keydown", (ev) => handleUndoKey(ev));\n',
    ),
])

if not (ROOT / "src/develop/history.ts").exists():
    errors.append("src/develop/history.ts: mangler – pakk ut trinn 15-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 15 er koblet inn. Sikkerhetskopier ligger som *.for-trinn15.")
