#!/usr/bin/env python3
"""Trinn 14: kopier og lim inn innstillinger (Ctrl+Shift+C / Ctrl+Shift+V).

Kjøres fra prosjektroten (etter at trinn 14-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn14.py

Forutsetter trinn 10–13. Trygt å kjøre flere ganger.
Lager sikkerhetskopi (*.for-trinn14) av hver fil som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn14")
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


# ---------- Editor: les og sett innstillinger utenfra ----------
patch("src/develop/editor.ts", [(
    "applyPastedSettings(",
    "  // ---------- Lagring ----------",
    """  // ---------- Kopier / lim inn (trinn 14) ----------

  /** Gjeldende innstillinger (også ulagrede), eller null hvis bildet ikke kan redigeres nå. */
  get editableSettings(): DevelopSettings | null {
    if (!this._active || this.editsLocked || !this.preview || this.grainTest) return null;
    return cloneSettings(this.settings);
  }

  get previewSize(): { w: number; h: number } | null {
    return this.preview ? { w: this.preview.width, h: this.preview.height } : null;
  }

  /** Setter inn innstillinger (ferdig flettet) og lagrer. */
  applyPastedSettings(next: DevelopSettings): boolean {
    if (!this._active || this.editsLocked || !this.preview || this.grainTest) return false;
    this.hoverSettings = null;
    this.settings = cloneSettings(next);
    this.ensureLut(this.settings.lut);
    this.commit(true);
    return true;
  }

  // ---------- Lagring ----------""",
)])

# ---------- Hjelpetekst ----------
patch("src/develop/panel.ts", [(
    "Ctrl+Shift+C",
    '      "G – korntest på grå gradient<br>" +\n',
    '      "G – korntest på grå gradient<br>" +\n'
    '      "Ctrl+Shift+C / V – kopier / lim inn innstillinger<br>" +\n',
)])

# ---------- main.ts ----------
M = "src/main.ts"
patch(M, [
    (
        'from "./develop/settingsClipboard";',
        'import { Editor } from "./develop/editor";\n',
        'import { Editor } from "./develop/editor";\n'
        'import { SettingsClipboard, mergePatch } from "./develop/settingsClipboard";\n',
    ),
    (
        "const settingsClipboard = new SettingsClipboard(",
        "// ---------- Trinn 11: filter og merking ----------",
        """// ---------- Trinn 14: kopier og lim inn innstillinger ----------

const settingsClipboard = new SettingsClipboard({
  mode: () => state.mode,
  source: () => (state.mode === "develop" ? editor.currentFile : state.selectedFile),
  targets: () => selectedFiles(),
  editorSettings: () => editor.editableSettings,
  editorSize: () => editor.previewSize,
  applyToEditor: (patch) => {
    const current = editor.editableSettings;
    if (!current) return false;
    return editor.applyPastedSettings(mergePatch(current, patch, editor.previewSize));
  },
  instances: (id) => [...state.allFiles, ...state.files].filter((f) => f.id === id),
  changed: () => grid.setFiles(state.files, false),
  status: (text, isError) => setStatus(text, isError),
});

const copyButton = document.createElement("button");
copyButton.type = "button";
copyButton.className = "small";
copyButton.textContent = "Kopier innst.";
copyButton.title = "Kopier innstillinger fra valgt bilde (Ctrl+Shift+C)";
const pasteButton = document.createElement("button");
pasteButton.type = "button";
pasteButton.className = "small";
pasteButton.textContent = "Lim inn";
pasteButton.title = "Lim inn innstillinger på valgte bilder (Ctrl+Shift+V)";
copyButton.addEventListener("click", () => void settingsClipboard.copy());
pasteButton.addEventListener("click", () => void settingsClipboard.paste());
el("library-view").querySelector(".toolbar")?.append(copyButton, pasteButton);

// ---------- Trinn 11: filter og merking ----------""",
    ),
    (
        "settingsClipboard.handleKey(ev)",
        '  document.addEventListener("keydown", (ev) => marking.handleKey(ev));\n',
        '  document.addEventListener("keydown", (ev) => marking.handleKey(ev));\n'
        '  document.addEventListener("keydown", (ev) => settingsClipboard.handleKey(ev));\n',
    ),
])

# Trinn 14 krever trinn 12-funksjonen selectedFiles() i main.ts
mp = ROOT / M
if mp.exists() and "function selectedFiles()" not in mp.read_text(encoding="utf-8"):
    errors.append("src/main.ts: mangler selectedFiles() – kjør scripts/apply-trinn12.py først")

for rel in ("src/develop/settingsClipboard.ts", "src/develop/settingsClipboard.css", "src/develop/editedThumbs.ts"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 14-zip-filen (og trinn 13) over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 14 er koblet inn. Sikkerhetskopier ligger som *.for-trinn14.")
