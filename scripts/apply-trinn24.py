#!/usr/bin/env python3
"""Trinn 24: nøkkelord og samlinger.

Kjøres fra prosjektroten (etter at trinn 24-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn24.py

Forutsetter trinn 11 og 12. Trygt å kjøre flere ganger. Sikkerhetskopi: *.for-trinn24.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn24")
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


# =====================================================================
# Rust
# =====================================================================

patch("src-tauri/src/lib.rs", [
    ("pub mod organize;", "pub mod library;\n", "pub mod library;\npub mod organize;\n"),
    (
        "organize::set_file_keywords",
        "            marks::set_file_marks,\n",
        "            marks::set_file_marks,\n"
        "            organize::get_all_keywords,\n"
        "            organize::set_file_keywords,\n"
        "            organize::list_collections_cmd,\n"
        "            organize::create_collection,\n"
        "            organize::rename_collection,\n"
        "            organize::delete_collection,\n"
        "            organize::collection_add,\n"
        "            organize::collection_remove,\n"
        "            organize::list_collection_files,\n",
    ),
])

patch("src-tauri/src/library/db.rs", [
    (
        "crate::organize::SCHEMA_V3",
        "    if version < 2 {\n        conn.execute_batch(SCHEMA_V2)?;\n    }\n",
        "    if version < 2 {\n        conn.execute_batch(SCHEMA_V2)?;\n    }\n"
        "    if version < 3 {\n        conn.execute_batch(crate::organize::SCHEMA_V3)?;\n    }\n",
    ),
    (
        "    pub keywords: Vec<String>,",
        "    pub rating: i64,\n    pub flag: i64,\n    pub label: String,\n}",
        "    pub rating: i64,\n    pub flag: i64,\n    pub label: String,\n"
        "    /// Trinn 24: nøkkelord (sortert).\n    pub keywords: Vec<String>,\n}",
    ),
    (
        "group_concat(keyword, char(31)) FROM file_keywords k WHERE k.file_id = files.id",
        "camera, has_edit, rating, flag, label\n         FROM files WHERE root_id = ?1 {filter}",
        "camera, has_edit, rating, flag, label,\n"
        "                (SELECT group_concat(keyword, char(31)) FROM file_keywords k WHERE k.file_id = files.id)\n"
        "         FROM files WHERE root_id = ?1 {filter}",
    ),
    (
        "keywords: crate::organize::split_keywords(row.get(12)?),",
        "            label: row.get(11)?,\n        })",
        "            label: row.get(11)?,\n            keywords: crate::organize::split_keywords(row.get(12)?),\n        })",
    ),
])

# =====================================================================
# Frontend
# =====================================================================

A = "src/api.ts"
patch(A, [
    (
        "  keywords: string[];",
        '  /** Fargeetikett: "", red, yellow, green, blue, purple. */\n  label: string;\n}',
        '  /** Fargeetikett: "", red, yellow, green, blue, purple. */\n  label: string;\n'
        "  /** Trinn 24: nøkkelord. */\n  keywords: string[];\n}",
    ),
    (
        'invoke<CollectionInfo[]>("list_collections_cmd")',
        '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n',
        '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n'
        "  // Trinn 24: nøkkelord og samlinger\n"
        '  getAllKeywords: () => invoke<{ keyword: string; count: number }[]>("get_all_keywords"),\n'
        "  setFileKeywords: (fileIds: number[], add: string[], remove: string[]) =>\n"
        '    invoke<{ id: number; keywords: string[] }[]>("set_file_keywords", { fileIds, add, remove }),\n'
        '  listCollections: () => invoke<CollectionInfo[]>("list_collections_cmd"),\n'
        '  createCollection: (name: string) => invoke<CollectionInfo>("create_collection", { name }),\n'
        '  renameCollection: (id: number, name: string) => invoke<void>("rename_collection", { id, name }),\n'
        '  deleteCollection: (id: number) => invoke<void>("delete_collection", { id }),\n'
        '  collectionAdd: (id: number, fileIds: number[]) => invoke<number>("collection_add", { id, fileIds }),\n'
        '  collectionRemove: (id: number, fileIds: number[]) => invoke<number>("collection_remove", { id, fileIds }),\n'
        "  listCollectionFiles: (id: number, sort: SortMode) =>\n"
        '    invoke<FileEntry[]>("list_collection_files", { id, sort }),\n',
    ),
])
p = ROOT / A
if p.exists() and "export interface CollectionInfo" not in p.read_text(encoding="utf-8"):
    backup(p)
    p.write_text(
        p.read_text(encoding="utf-8").rstrip("\n")
        + "\n\n/** Trinn 24 */\nexport interface CollectionInfo {\n  id: number;\n  name: string;\n  count: number;\n}\n",
        encoding="utf-8",
    )
    if A not in changed:
        changed.append(A)

patch("src/library/filterBar.ts", [
    (
        "(f.keywords ?? []).some(",
        "  if (text && !f.fileName.toLowerCase().includes(text) && !f.folder.toLowerCase().includes(text)) return false;",
        "  if (\n    text &&\n    !f.fileName.toLowerCase().includes(text) &&\n    !f.folder.toLowerCase().includes(text) &&\n"
        "    !(f.keywords ?? []).some((k) => k.toLowerCase().includes(text))\n  ) {\n    return false;\n  }",
    ),
    ('"Søk i navn og nøkkelord"', '"Søk i filnavn"', '"Søk i navn og nøkkelord"'),
])

M = "src/main.ts"
patch(M, [
    (
        'from "./library/organize";',
        'import { FilterBar } from "./library/filterBar";\n',
        'import { FilterBar } from "./library/filterBar";\nimport { CollectionsPanel, KeywordEditor } from "./library/organize";\n',
    ),
    (
        "// ---------- Trinn 24: nøkkelord og samlinger ----------",
        "// ---------- Trinn 11: filter og merking ----------",
        """// ---------- Trinn 24: nøkkelord og samlinger ----------

const keywordEditor = new KeywordEditor(el("info"), {
  targets: () => {
    if (state.mode === "develop") return editor.currentFile ? [editor.currentFile] : [];
    const sel = selectedFiles();
    return sel.length > 0 ? sel : state.selectedFile ? [state.selectedFile] : [];
  },
  instances: (id) => [...state.allFiles, ...state.files].filter((f) => f.id === id),
  changed: () => {
    if (filterBar.isActive()) applyFilter(false);
    else grid.setFiles(state.files, false);
  },
  status: (text, isError) => setStatus(text, isError),
});

const collections = new CollectionsPanel(el("tree"), {
  selected: () => selectedFiles(),
  onActivate: () => {
    if (editor.active) editor.close();
    void refreshFiles(true);
  },
  onContentChanged: () => void refreshFiles(false),
  status: (text, isError) => setStatus(text, isError),
});

// ---------- Trinn 11: filter og merking ----------""",
    ),
    (
        "collections.deactivate();",
        "    state.selection = selection;\n    saveUiState();\n",
        "    state.selection = selection;\n    collections.deactivate();\n    saveUiState();\n",
    ),
    (
        "collections.activeId !== null\n      ? await api.listCollectionFiles",
        "    const files = await api.listFiles(sel.rootId, sel.folder, state.recursive, state.sort);",
        "    const files =\n      collections.activeId !== null\n"
        "        ? await api.listCollectionFiles(collections.activeId, state.sort)\n"
        "        : await api.listFiles(sel.rootId, sel.folder, state.recursive, state.sort);",
    ),
    (
        "Samling: ${collections.activeName}",
        '    el("view-title").textContent = root ? (sel.folder ? `${root.name} / ${sel.folder}` : root.name) : "";\n',
        '    el("view-title").textContent = root ? (sel.folder ? `${root.name} / ${sel.folder}` : root.name) : "";\n'
        '    if (collections.activeId !== null) el("view-title").textContent = `Samling: ${collections.activeName}`;\n',
    ),
    (
        "  keywordEditor.show();\n  const info",
        '  marking.show(file);\n  const info = el("info");\n',
        '  marking.show(file);\n  keywordEditor.show();\n  const info = el("info");\n',
    ),
    (
        "function updateSelectionInfo(count: number): void {\n  keywordEditor.show();",
        "function updateSelectionInfo(count: number): void {\n",
        "function updateSelectionInfo(count: number): void {\n  keywordEditor.show();\n",
    ),
])

# Samlingsvisningen trenger ikke at en mappe er valgt, men refreshFiles krever en rotmappe – det
# finnes alltid når biblioteket har bilder.

for rel in ("src-tauri/src/organize.rs", "src/library/organize.ts", "src/library/organize.css"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 24-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 24 er koblet inn. Sikkerhetskopier ligger som *.for-trinn24.")
