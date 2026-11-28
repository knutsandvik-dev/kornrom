//! Tauri-kommandoer for redigering. Frontend sender kun fil-ID – stien slås opp i katalogen.

use std::sync::Arc;

use tauri::ipc::Response;
use tauri::State;

use super::preview::{self, PreviewCache, PreviewKey};
use super::sidecar;
use crate::library::{db, LibraryState};

fn locate(library: &LibraryState, file_id: i64) -> Result<db::FileLocation, String> {
    let conn = library.lock_db();
    db::file_location(&conn, file_id)
        .map_err(|e| format!("Databasefeil: {e}"))?
        .ok_or_else(|| "Bildet finnes ikke lenger i biblioteket".to_string())
}

/// Oppdaterer «har redigering» med en gang (filovervåkingen bekrefter senere).
fn set_has_edit(library: &LibraryState, file_id: i64, has_edit: bool) {
    let conn = library.lock_db();
    if let Err(e) = conn.execute("UPDATE files SET has_edit = ?2 WHERE id = ?1", rusqlite::params![file_id, has_edit]) {
        eprintln!("Kunne ikke oppdatere has_edit for fil {file_id}: {e}");
    }
}

/// Returnerer binær RGBA16F-forhåndsvisning (se `preview`-modulen for formatet).
#[tauri::command]
pub async fn load_preview(
    library: State<'_, LibraryState>,
    cache: State<'_, PreviewCache>,
    file_id: i64,
    max_size: Option<u32>,
) -> Result<Response, String> {
    let max = preview::clamp_size(max_size);
    let location = locate(&library, file_id)?;

    let key = PreviewKey { file_id, size: location.size, mtime: location.mtime, max };
    if let Some(bytes) = cache.get(&key) {
        return Ok(Response::new(bytes.as_ref().clone()));
    }
    if !location.abs_path.is_file() {
        return Err("Filen er ikke tilgjengelig – er disken frakoblet?".into());
    }

    let path = location.abs_path.clone();
    let kind = location.kind;
    let bytes = tauri::async_runtime::spawn_blocking(move || preview::build_preview(&path, kind, max))
        .await
        .map_err(|e| format!("Dekodingen ble avbrutt: {e}"))?
        .map_err(|e| format!("Kunne ikke åpne {}: {e}", location.abs_path.display()))?;

    let bytes = Arc::new(bytes);
    cache.put(key, Arc::clone(&bytes));
    Ok(Response::new(bytes.as_ref().clone()))
}

/// Leser redigeringer (JSON) for et bilde. `None` = ingen redigeringer.
#[tauri::command]
pub async fn load_edits(library: State<'_, LibraryState>, file_id: i64) -> Result<Option<String>, String> {
    let location = locate(&library, file_id)?;
    sidecar::load(&location.abs_path).map_err(|e| e.to_string())
}

/// Lagrer redigeringer. Originalfilen røres aldri.
#[tauri::command]
pub async fn save_edits(library: State<'_, LibraryState>, file_id: i64, json: String) -> Result<(), String> {
    let location = locate(&library, file_id)?;
    if !location.abs_path.is_file() {
        return Err("Bildet er ikke tilgjengelig – er disken frakoblet?".into());
    }
    let path = location.abs_path.clone();
    tauri::async_runtime::spawn_blocking(move || sidecar::save(&path, &json))
        .await
        .map_err(|e| format!("Lagring ble avbrutt: {e}"))?
        .map_err(|e| e.to_string())?;
    set_has_edit(&library, file_id, true);
    Ok(())
}

/// Sletter redigeringene (alt tilbakestilt).
#[tauri::command]
pub async fn delete_edits(library: State<'_, LibraryState>, file_id: i64) -> Result<(), String> {
    let location = locate(&library, file_id)?;
    sidecar::delete(&location.abs_path).map_err(|e| e.to_string())?;
    set_has_edit(&library, file_id, false);
    Ok(())
}
