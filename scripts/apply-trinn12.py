#!/usr/bin/env python3
"""Trinn 12: flervalg, massemerking og eksport av mange bilder.

Kjøres fra prosjektroten (etter at trinn 12-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn12.py

Forutsetter trinn 7, 10 og 11. Trygt å kjøre flere ganger.
Lager sikkerhetskopi (*.for-trinn12) av hver fil som endres.
NB: zip-filen ERSTATTER grid.ts, marks.ts og exportDialog.ts (nye versjoner med flervalg).
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn12")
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


def append(rel, marker, block):
    path = ROOT / rel
    if not path.exists():
        errors.append(f"{rel}: finnes ikke")
        return
    text = path.read_text(encoding="utf-8")
    if marker in text:
        return
    backup(path)
    path.write_text(text.rstrip("\n") + "\n" + block, encoding="utf-8")
    if rel not in changed:
        changed.append(rel)


# Editoren: gjør fargepipelinen tilgjengelig for eksport av mange bilder.
patch("src/develop/editor.ts", [(
    "export const STAGES: PassStages",
    "const STAGES: PassStages = {",
    "export const STAGES: PassStages = {",
)])

append("src/develop/exportDialog.css", ".export-check", """
/* Trinn 12 */
.export-check { grid-column: 1 / -1; display: flex; align-items: center; gap: 6px; color: var(--text, #d8d8d8); }
.export-check input { accent-color: var(--accent, #c9a26b); }
""")

M = "src/main.ts"
patch(M, [
    (
        "onSelectionChange: (count) => updateSelectionInfo(count),",
        "  onOpen: (file) => openEditor(file),\n",
        "  onOpen: (file) => openEditor(file),\n  onSelectionChange: (count) => updateSelectionInfo(count),\n",
    ),
    (
        "  targets: () =>",
        '  target: () => (state.mode === "develop" ? editor.currentFile : state.selectedFile),\n',
        '  target: () => (state.mode === "develop" ? editor.currentFile : state.selectedFile),\n'
        '  targets: () => (state.mode === "develop" ? (editor.currentFile ? [editor.currentFile] : []) : selectedFiles()),\n',
    ),
    (
        "// ---------- Trinn 12: flervalg og eksport av mange bilder ----------",
        "// ---------- Trinn 11: filter og merking ----------",
        """// ---------- Trinn 12: flervalg og eksport av mange bilder ----------

/** Valgte bilder i rutenettet (i visningsrekkefølge). */
function selectedFiles(): FileEntry[] {
  const ids = new Set(grid.selectedIds());
  return state.files.filter((f) => ids.has(f.id));
}

const batchExportButton = document.createElement("button");
batchExportButton.type = "button";
batchExportButton.className = "small";
batchExportButton.textContent = "Eksporter…";
batchExportButton.title = "Eksporter valgte bilder (Ctrl+E). Velg flere med Ctrl/Shift+klikk eller Ctrl+A.";
batchExportButton.disabled = true;
el("library-view").querySelector(".toolbar")?.append(batchExportButton);

function updateSelectionInfo(count: number): void {
  batchExportButton.disabled = count === 0;
  batchExportButton.textContent = count > 1 ? `Eksporter ${count.toLocaleString("nb-NO")} bilder…` : "Eksporter…";
  if (count > 1) {
    setStatus(`${count.toLocaleString("nb-NO")} bilder valgt · 1–5, P/X/U og 6–9 merker alle · Ctrl+E eksporterer · Esc velger ett`);
  }
}

// ---------- Trinn 11: filter og merking ----------""",
    ),
    (
        "const openBatchExport = ",
        '  el("editor-export").addEventListener("click", () => void exportDialog.open());\n',
        '  el("editor-export").addEventListener("click", () => void exportDialog.open());\n'
        "  const openBatchExport = (): void => void exportDialog.openBatch(selectedFiles());\n"
        '  batchExportButton.addEventListener("click", openBatchExport);\n',
    ),
    (
        'state.mode === "library" && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "e"',
        '    if (state.mode === "develop" && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "e") {\n',
        '    if (state.mode === "library" && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "e") {\n'
        "      ev.preventDefault();\n"
        "      openBatchExport();\n"
        "      return;\n"
        "    }\n"
        '    if (state.mode === "develop" && (ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === "e") {\n',
    ),
])

# ---------- Resultat ----------
for rel, needle in (
    ("src/library/grid.ts", "selectedIds()"),
    ("src/library/grid.css", "primary"),
    ("src/library/marks.ts", "targets?()"),
    ("src/develop/exportDialog.ts", "openBatch("),
    ("src/develop/batchExport.ts", "exportFiles"),
):
    p = ROOT / rel
    if not p.exists() or needle not in p.read_text(encoding="utf-8"):
        errors.append(f"{rel}: mangler eller er gammel versjon – pakk ut trinn 12-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 12 er koblet inn. Sikkerhetskopier ligger som *.for-trinn12.")
