#!/usr/bin/env python3
"""Trinn 11: stjerner, flagg, fargeetiketter og filter i biblioteket.

Kjøres fra prosjektroten (etter at trinn 11-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn11.py

Trygt å kjøre flere ganger. Lager sikkerhetskopi (*.for-trinn11) av hver fil som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn11")
    if not b.exists():
        shutil.copy2(path, b)


def patch(rel, edits):
    """edits: (markør som viser at endringen er gjort, gammel tekst, ny tekst)"""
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


# =====================================================================
# Rust
# =====================================================================

patch("src-tauri/src/lib.rs", [
    ("pub mod marks;", "pub mod library;\n", "pub mod library;\npub mod marks;\n"),
    (
        "marks::set_file_marks",
        "            library::commands::set_ui_state,\n",
        "            library::commands::set_ui_state,\n            marks::set_file_marks,\n",
    ),
])

D = "src-tauri/src/library/db.rs"
patch(D, [
    (
        "SCHEMA_V2)?;",
        "        conn.execute_batch(SCHEMA_V1)?;\n    }\n",
        "        conn.execute_batch(SCHEMA_V1)?;\n    }\n"
        "    if version < 2 {\n        conn.execute_batch(SCHEMA_V2)?;\n    }\n",
    ),
    (
        "    pub rating: i64,",
        "    pub camera: Option<String>,\n    pub has_edit: bool,\n}",
        "    pub camera: Option<String>,\n    pub has_edit: bool,\n"
        "    /// Trinn 11: 0–5 stjerner, flagg (1 valgt, −1 forkastet), fargeetikett.\n"
        "    pub rating: i64,\n    pub flag: i64,\n    pub label: String,\n}",
    ),
    (
        "    pub marks: Option<crate::marks::Marks>,",
        "    pub mtime: i64,\n    pub has_edit: bool,\n}",
        "    pub mtime: i64,\n    pub has_edit: bool,\n"
        "    /// Merking fra sidecar-filen. `None` = ingen i sidecar → katalogens verdi beholdes.\n"
        "    pub marks: Option<crate::marks::Marks>,\n}",
    ),
    (
        "camera, has_edit, rating, flag, label\n",
        "camera, has_edit\n         FROM files WHERE root_id = ?1 {filter}",
        "camera, has_edit, rating, flag, label\n         FROM files WHERE root_id = ?1 {filter}",
    ),
    (
        "rating: row.get(9)?,",
        "            has_edit: row.get::<_, i64>(8)? != 0,\n        })",
        "            has_edit: row.get::<_, i64>(8)? != 0,\n"
        "            rating: row.get(9)?,\n            flag: row.get(10)?,\n            label: row.get(11)?,\n        })",
    ),
    (
        "thumb_state, rating, flag, label)",
        "mtime, has_edit, thumb_state)\n             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0)",
        "mtime, has_edit, thumb_state, rating, flag, label)\n"
        "             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?10, ?11, ?12)",
    ),
    (
        "CASE WHEN ?9 THEN excluded.rating",
        "                 has_edit    = excluded.has_edit,\n",
        "                 has_edit    = excluded.has_edit,\n"
        "                 rating      = CASE WHEN ?9 THEN excluded.rating ELSE files.rating END,\n"
        "                 flag        = CASE WHEN ?9 THEN excluded.flag ELSE files.flag END,\n"
        "                 label       = CASE WHEN ?9 THEN excluded.label ELSE files.label END,\n",
    ),
    (
        "f.marks.is_some(), m.rating",
        "            stmt.execute(params![root_id, f.rel_path, f.file_name, f.folder, f.ext, f.size, f.mtime, f.has_edit])?;",
        "            let m = f.marks.clone().unwrap_or_default();\n"
        "            stmt.execute(params![\n"
        "                root_id, f.rel_path, f.file_name, f.folder, f.ext, f.size, f.mtime, f.has_edit,\n"
        "                f.marks.is_some(), m.rating, m.flag, m.label\n"
        "            ])?;",
    ),
    (
        "            has_edit: false,\n            marks: None,",
        "            mtime,\n            has_edit: false,\n        }",
        "            mtime,\n            has_edit: false,\n            marks: None,\n        }",
    ),
])
append(D, "const SCHEMA_V2", '''
/// Trinn 11: stjerner, flagg og fargeetikett.
const SCHEMA_V2: &str = r#"
BEGIN;
ALTER TABLE files ADD COLUMN rating INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN flag   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN label  TEXT    NOT NULL DEFAULT '';
PRAGMA user_version = 2;
COMMIT;
"#;
''')

patch("src-tauri/src/library/scan.rs", [
    (
        "let sidecar_info = crate::marks::read_sidecar",
        "    Some(db::ScannedFile {",
        "    let sidecar_info = crate::marks::read_sidecar(&formats::sidecar_path(path));\n    Some(db::ScannedFile {",
    ),
    (
        "has_edit: sidecar_info.has_settings,",
        "        has_edit: formats::sidecar_path(path).is_file(),",
        "        has_edit: sidecar_info.has_settings,\n        marks: sidecar_info.marks,",
    ),
    (
        "crate::marks::set_marks_by_rel",
        "                changed |= db::set_has_edit(&conn, root.id, image_rel, path.is_file())?;",
        "                let info = crate::marks::read_sidecar(path);\n"
        "                changed |= db::set_has_edit(&conn, root.id, image_rel, info.has_settings)?;\n"
        "                if let Some(m) = info.marks {\n"
        "                    changed |= crate::marks::set_marks_by_rel(&conn, root.id, image_rel, &m)?;\n"
        "                }",
    ),
])

SC = "src-tauri/src/develop/sidecar.rs"
patch(SC, [
    (
        "pub fn save_raw(",
        "pub fn save(image: &Path, json: &str) -> Result<PathBuf, SidecarError> {",
        "pub fn save_raw(image: &Path, json: &str) -> Result<PathBuf, SidecarError> {",
    ),
    (
        "pub fn delete_raw(",
        "pub fn delete(image: &Path) -> Result<(), SidecarError> {",
        "pub fn delete_raw(image: &Path) -> Result<(), SidecarError> {",
    ),
])
append(SC, "merge_marks_into", '''
/// Lagrer redigeringer (trinn 11): eksisterende merking (stjerner/flagg/farge) beholdes.
pub fn save(image: &Path, json: &str) -> Result<PathBuf, SidecarError> {
    let _guard = crate::marks::sidecar_lock();
    validate(json)?;
    let merged = crate::marks::merge_marks_into(image, json);
    save_raw(image, merged.as_deref().unwrap_or(json))
}

/// Sletter redigeringer (trinn 11): finnes det merking, blir en fil med bare den igjen.
pub fn delete(image: &Path) -> Result<(), SidecarError> {
    let _guard = crate::marks::sidecar_lock();
    match crate::marks::marks_only_document(image) {
        Some(doc) => save_raw(image, &doc).map(|_| ()),
        None => delete_raw(image),
    }
}
''')

# =====================================================================
# Frontend
# =====================================================================

A = "src/api.ts"
patch(A, [
    (
        "  rating: number;",
        "  camera: string | null;\n  hasEdit: boolean;\n}",
        "  camera: string | null;\n  hasEdit: boolean;\n"
        "  /** Stjerner 0–5. */\n  rating: number;\n"
        "  /** 1 = valgt, −1 = forkastet, 0 = ingen. */\n  flag: number;\n"
        "  /** Fargeetikett: \"\", red, yellow, green, blue, purple. */\n  label: string;\n}",
    ),
    (
        'invoke<SetMarksResult>("set_file_marks"',
        '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n',
        '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n'
        "  /** Stjerner/flagg/etikett for ett eller flere bilder. Felt som mangler, endres ikke. */\n"
        "  setFileMarks: (fileIds: number[], patch: { rating?: number; flag?: number; label?: string }) =>\n"
        '    invoke<SetMarksResult>("set_file_marks", {\n'
        "      fileIds,\n"
        "      rating: patch.rating ?? null,\n"
        "      flag: patch.flag ?? null,\n"
        "      label: patch.label ?? null,\n"
        "    }),\n",
    ),
])
append(A, "export interface SetMarksResult", '''
export interface SetMarksResult {
  files: { id: number; rating: number; flag: number; label: string }[];
  /** F.eks. frakoblet disk eller ulesbar sidecar – merkingen er da bare i katalogen. */
  warnings: string[];
}
''')

patch("src/library/grid.ts", [
    (
        'from "./marks";',
        'import { thumbUrl, type FileEntry } from "../api";',
        'import { thumbUrl, type FileEntry } from "../api";\nimport { renderCellMarks } from "./marks";',
    ),
    (
        "renderCellMarks(cell, file);",
        "    parts.badge.hidden = !file.hasEdit;\n",
        "    parts.badge.hidden = !file.hasEdit;\n    renderCellMarks(cell, file);\n",
    ),
])

M = "src/main.ts"
patch(M, [
    (
        'from "./library/filterBar";',
        'import { showContextMenu } from "./library/contextMenu";\n',
        'import { showContextMenu } from "./library/contextMenu";\n'
        'import { FilterBar } from "./library/filterBar";\n'
        'import { Marking } from "./library/marks";\n',
    ),
    (
        "  allFiles: [] as FileEntry[],",
        "  files: [] as FileEntry[],\n",
        "  files: [] as FileEntry[],\n  /** Alle bildene i valgt mappe (før filter). */\n  allFiles: [] as FileEntry[],\n",
    ),
    (
        "    state.allFiles = files;",
        "    state.files = files;\n    grid.setFiles(files, resetScroll);",
        "    state.allFiles = files;\n    filterBar.setSource(files);\n"
        "    state.files = filterBar.apply(files);\n    grid.setFiles(state.files, resetScroll);",
    ),
    (
        "    updateCount();\n\n    if (state.pendingFileId",
        '    el("view-count").textContent = `${files.length.toLocaleString("nb-NO")} bilder`;\n',
        "    updateCount();\n",
    ),
    (
        "    state.allFiles = [];",
        "    state.files = [];\n    grid.setFiles([], true);",
        "    state.files = [];\n    state.allFiles = [];\n    grid.setFiles([], true);",
    ),
    (
        "  marking.show(file);",
        'function showInfo(file: FileEntry | null): void {\n  const info = el("info");\n',
        'function showInfo(file: FileEntry | null): void {\n  marking.show(file);\n  const info = el("info");\n',
    ),
    (
        "    if (filterDirty) applyFilter(false);",
        "  if (!develop) {\n    showInfo(state.selectedFile);",
        "  if (!develop) {\n    if (filterDirty) applyFilter(false);\n    showInfo(state.selectedFile);",
    ),
    (
        "const filterBar = new FilterBar(",
        "const refreshFilesSoon = throttle(() => void refreshFiles(false), 800);\n",
        """const refreshFilesSoon = throttle(() => void refreshFiles(false), 800);

// ---------- Trinn 11: filter og merking ----------

/** Merking endret i redigering mens et filter er aktivt – filtrer på nytt ved retur til biblioteket. */
let filterDirty = false;

const filterBar = new FilterBar(
  el("library-view").querySelector<HTMLElement>(".toolbar") ?? el("grid"),
  () => applyFilter(true),
);

function updateCount(): void {
  const fmt = (n: number): string => n.toLocaleString("nb-NO");
  const total = state.allFiles.length;
  const shown = state.files.length;
  el("view-count").textContent = shown === total ? `${fmt(total)} bilder` : `${fmt(shown)} av ${fmt(total)} bilder`;
}

function applyFilter(resetScroll: boolean): void {
  filterDirty = false;
  const selectedId = grid.selectedFileId;
  state.files = filterBar.apply(state.allFiles);
  grid.setFiles(state.files, resetScroll);
  if (selectedId !== null) grid.selectById(selectedId);
  updateCount();
}

const marking = new Marking(el("info"), {
  target: () => (state.mode === "develop" ? editor.currentFile : state.selectedFile),
  mode: () => state.mode,
  instances: (id) => [...state.allFiles, ...state.files].filter((f) => f.id === id),
  changed: (file) => onMarked(file),
  status: (text, isError) => setStatus(text, isError),
});

function onMarked(file: FileEntry): void {
  if (state.mode === "develop" || !filterBar.isActive()) {
    if (filterBar.isActive()) filterDirty = true;
    grid.setFiles(state.files, false);
    return;
  }
  // Biblioteket med filter: bildet kan falle ut av utvalget – velg da det neste.
  const index = state.files.findIndex((f) => f.id === file.id);
  state.files = filterBar.apply(state.allFiles);
  grid.setFiles(state.files, false);
  if (!state.files.some((f) => f.id === file.id)) {
    const next = state.files[Math.min(Math.max(index, 0), state.files.length - 1)];
    if (next) grid.selectById(next.id);
  }
  updateCount();
}
""",
    ),
    (
        "marking.handleKey(ev)",
        '  window.addEventListener("blur", () => void editor.flushSave());\n',
        '  window.addEventListener("blur", () => void editor.flushSave());\n'
        '  document.addEventListener("keydown", (ev) => marking.handleKey(ev));\n',
    ),
])

# Hjelpetekst i redigeringspanelet
patch("src/develop/panel.ts", [(
    "1–5 – stjerner",
    '      "G – korntest på grå gradient<br>" +\n',
    '      "G – korntest på grå gradient<br>" +\n'
    '      "1–5 – stjerner, P/X/U – valgt/forkast/fjern, 6–9 – farge<br>" +\n',
)])

# ---------- Resultat ----------
for rel in (
    "src-tauri/src/marks.rs",
    "src/library/marks.ts",
    "src/library/marks.css",
    "src/library/filterBar.ts",
    "src/library/filterBar.css",
):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 11-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 11 er koblet inn. Sikkerhetskopier ligger som *.for-trinn11.")
