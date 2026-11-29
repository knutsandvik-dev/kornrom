#!/usr/bin/env python3
"""Trinn 13: miniatyrer som viser redigeringene.

Kjøres fra prosjektroten (etter at trinn 13-zip-filen er pakket ut over prosjektet):

    python3 scripts/apply-trinn13.py

Forutsetter trinn 10–12. Trygt å kjøre flere ganger.
Lager sikkerhetskopi (*.for-trinn13) av hver fil som endres.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
errors, changed = [], []


def backup(path):
    b = path.with_name(path.name + ".for-trinn13")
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


# =====================================================================
# Rust
# =====================================================================

patch("src-tauri/src/lib.rs", [
    ("pub mod edited_thumbs;", "pub mod develop;\n", "pub mod develop;\npub mod edited_thumbs;\n"),
    (
        "edited_thumbs::save_edited_thumb",
        "            library::commands::set_ui_state,\n",
        "            library::commands::set_ui_state,\n"
        "            edited_thumbs::save_edited_thumb,\n"
        "            edited_thumbs::missing_edited_thumbs,\n",
    ),
])

P = "src-tauri/src/thumbs/protocol.rs"
patch(P, [
    (
        "crate::edited_thumbs::lookup",
        "    state.interactive_pool.spawn(move || {\n",
        "    state.interactive_pool.spawn(move || {\n"
        "        // Trinn 13: redigert miniatyr hvis den finnes og er oppdatert.\n"
        "        let edited_pending = match crate::edited_thumbs::lookup(&cache_dir, &location) {\n"
        "            crate::edited_thumbs::Lookup::Found(bytes) => {\n"
        "                responder.respond(no_store(bytes));\n"
        "                return;\n"
        "            }\n"
        "            crate::edited_thumbs::Lookup::Stale => true,\n"
        "            crate::edited_thumbs::Lookup::NotEdited => false,\n"
        "        };\n",
    ),
    (
        "if edited_pending { no_store(result.jpeg) }",
        "                jpeg(result.jpeg)\n",
        "                if edited_pending { no_store(result.jpeg) } else { jpeg(result.jpeg) }\n",
    ),
])
append(P, "fn no_store(", '''
/// Redigerte bilder: miniatyren kan endres uten at URL-en endres – ikke la WebView bufre den.
fn no_store(body: Vec<u8>) -> Response<Vec<u8>> {
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, "image/jpeg")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .body(body)
        .unwrap_or_else(|_| empty(StatusCode::INTERNAL_SERVER_ERROR))
}
''')

# =====================================================================
# Frontend
# =====================================================================

A = "src/api.ts"
patch(A, [
    (
        "&e=${thumbVersions.get(file.id) ?? 0}",
        '  return `${convertFileSrc(String(file.id), "thumb")}?v=${file.mtime}`;',
        '  return `${convertFileSrc(String(file.id), "thumb")}?v=${file.mtime}&e=${thumbVersions.get(file.id) ?? 0}`;',
    ),
    (
        "invoke<boolean>(\"save_edited_thumb\"",
        '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n',
        '  deleteEdits: (fileId: number) => invoke<void>("delete_edits", { fileId }),\n'
        "  /** Trinn 13: lagrer en redigert miniatyr (binært). `false` = redigeringene er endret i mellomtiden. */\n"
        '  saveEditedThumb: (body: Uint8Array) => invoke<boolean>("save_edited_thumb", body),\n'
        "  /** Redigerte bilder som mangler oppdatert redigert miniatyr. */\n"
        '  missingEditedThumbs: (fileIds: number[]) => invoke<number[]>("missing_edited_thumbs", { fileIds }),\n',
    ),
])
append(A, "export function bumpThumb", '''
/** Trinn 13: versjon per bilde, så rutenettet henter miniatyren på nytt når den er endret. */
const thumbVersions = new Map<number, number>();

export function bumpThumb(fileId: number): void {
  thumbVersions.set(fileId, (thumbVersions.get(fileId) ?? 0) + 1);
}
''')

E = "src/develop/editor.ts"
patch(E, [
    (
        'from "./editedThumbs";',
        'import { Viewport } from "./viewport";\n',
        'import { Viewport } from "./viewport";\nimport { editedThumbs } from "./editedThumbs";\n',
    ),
    (
        "const thumbPreview = this.preview;",
        "    const hasEdit = !isDefault(snapshot);\n",
        "    const hasEdit = !isDefault(snapshot);\n    const thumbPreview = this.preview;\n",
    ),
    (
        "editedThumbs.afterSave(",
        "        else await api.deleteEdits(file.id);\n",
        "        else await api.deleteEdits(file.id);\n"
        "        editedThumbs.afterSave(file, hasEdit ? snapshot : null, thumbPreview);\n",
    ),
])

M = "src/main.ts"
patch(M, [
    (
        'from "./develop/editedThumbs";',
        'import { Editor } from "./develop/editor";\n',
        'import { Editor } from "./develop/editor";\nimport { editedThumbs } from "./develop/editedThumbs";\n',
    ),
    (
        "editedThumbs.configure(",
        "const refreshFilesSoon = throttle(() => void refreshFiles(false), 800);\n",
        "const refreshFilesSoon = throttle(() => void refreshFiles(false), 800);\n\n"
        "// Trinn 13: redigerte miniatyrer – tegn rutenettet på nytt når nye er klare.\n"
        "const redrawGridSoon = throttle(() => grid.setFiles(state.files, false), 300);\n"
        "editedThumbs.configure({\n"
        '  paused: () => state.mode === "develop",\n'
        "  onUpdated: () => redrawGridSoon(),\n"
        "});\n",
    ),
    (
        "void editedThumbs.ensure(files);",
        "    state.allFiles = files;\n",
        "    state.allFiles = files;\n    void editedThumbs.ensure(files);\n",
    ),
])

# ---------- Resultat ----------
for rel in ("src-tauri/src/edited_thumbs.rs", "src/develop/editedThumbs.ts"):
    if not (ROOT / rel).exists():
        errors.append(f"{rel}: mangler – pakk ut trinn 13-zip-filen over prosjektet først")

print("Oppdatert:" if changed else "Ingen endringer (alt var allerede oppdatert).")
for c in changed:
    print("  ", c)
if errors:
    print("\nFEIL:")
    for e in errors:
        print("  ", e)
    print("\nLim inn denne meldingen i chatten, så retter jeg skriptet.")
    sys.exit(1)
print("\nTrinn 13 er koblet inn. Sikkerhetskopier ligger som *.for-trinn13.")
