#!/usr/bin/env python3
"""Trinn 25: forbedret søk (søkespråk, hele biblioteket) og sortering.

Kjøres fra prosjektroten (etter at trinn 25-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn25.py

Forutsetter trinn 24. Zip-filen ERSTATTER src/library/filterBar.ts og filterBar.css.
Trygt å kjøre flere ganger. Sikkerhetskopi: *.for-trinn25.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn25")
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


# ---------- Rust ----------
patch("src-tauri/src/lib.rs", [
    ("pub mod search;", "pub mod organize;\n", "pub mod organize;\npub mod search;\n"),
    (
        "search::list_all_files",
        "            organize::list_collection_files,\n",
        "            organize::list_collection_files,\n            search::list_all_files,\n",
    ),
])

# ---------- api.ts ----------
patch("src/api.ts", [(
    'invoke<FileEntry[]>("list_all_files")',
    '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n',
    '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n'
    "  /** Trinn 25: alle bildene i biblioteket (søk på tvers av mapper). */\n"
    '  listAllFiles: () => invoke<FileEntry[]>("list_all_files"),\n',
)])

# ---------- main.ts ----------
M = "src/main.ts"
patch(M, [
    (
        "  () => applyFilter(true),\n  () => {",
        "  () => applyFilter(true),\n);",
        "  () => applyFilter(true),\n"
        "  () => {\n"
        "    // Trinn 25: «Hele biblioteket» slått av/på – hent listen på nytt.\n"
        "    if (editor.active) editor.close();\n"
        "    void refreshFiles(true);\n"
        "  },\n);",
    ),
    (
        "? await api.listAllFiles()",
        "    const files =\n      collections.activeId !== null\n",
        "    const files = filterBar.scopeAll\n"
        "      ? await api.listAllFiles()\n"
        "      : collections.activeId !== null\n",
    ),
    (
        'if (filterBar.scopeAll) el("view-title").textContent',
        '    if (collections.activeId !== null) el("view-title").textContent = `Samling: ${collections.activeName}`;\n',
        '    if (collections.activeId !== null) el("view-title").textContent = `Samling: ${collections.activeName}`;\n'
        '    if (filterBar.scopeAll) el("view-title").textContent = "Hele biblioteket";\n',
    ),
    (
        "    collections.deactivate();\n    filterBar.setScopeAll(false);",
        "    state.selection = selection;\n    collections.deactivate();\n",
        "    state.selection = selection;\n    collections.deactivate();\n    filterBar.setScopeAll(false);\n",
    ),
    (
        "  onActivate: () => {\n    filterBar.setScopeAll(false);",
        "  onActivate: () => {\n",
        "  onActivate: () => {\n    filterBar.setScopeAll(false);\n",
    ),
    (
        "filterBar.focusSearch();",
        '  document.addEventListener("keydown", (ev) => settingsClipboard.handleKey(ev));\n',
        '  document.addEventListener("keydown", (ev) => settingsClipboard.handleKey(ev));\n'
        '  document.addEventListener("keydown", (ev) => {\n'
        '    if (state.mode === "library" && (ev.ctrlKey || ev.metaKey) && !ev.shiftKey && ev.key.toLowerCase() === "f") {\n'
        "      ev.preventDefault();\n"
        "      filterBar.focusSearch();\n"
        "    }\n"
        "  });\n",
    ),
])

for rel, needle in (
    ("src/library/query.ts", "compileQuery"),
    ("src/library/sorting.ts", "sortFiles"),
    ("src/library/filterBar.ts", "setScopeAll"),
    ("src-tauri/src/search.rs", "list_all_files"),
):
    p = ROOT / rel
    if not p.exists() or needle not in p.read_text(encoding="utf-8"):
        errors.append(f"{rel}: mangler eller gammel versjon – pakk ut trinn 25-zip-filen over prosjektet først")
if not (ROOT / "src-tauri/src/organize.rs").exists():
    errors.append("src-tauri/src/organize.rs: mangler – trinn 24 må være på plass først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 25 er koblet inn. Sikkerhetskopier ligger som *.for-trinn25.")
