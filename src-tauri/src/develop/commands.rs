//! Tauri-kommandoer for redigering. Frontend sender kun fil-ID – stien slås opp i katalogen.

use std::sync::Arc;

use tauri::ipc::Response;
use tauri::State;

use super::preview::{self, PreviewCache, PreviewKey};
use crate::library::{db, LibraryState};

/// Returnerer binær RGBA16F-forhåndsvisning (se `preview`-modulen for formatet).
#[tauri::command]
pub async fn load_preview(
    library: State<'_, LibraryState>,
    cache: State<'_, PreviewCache>,
    file_id: i64,
    max_size: Option<u32>,
) -> Result<Response, String> {
    let max = preview::clamp_size(max_size);
    let location = {
        let conn = library.lock_db();
        let found = db::file_location(&conn, file_id).map_err(|e| format!("Databasefeil: {e}"))?;
        found
    };
    let location = location.ok_or_else(|| "Bildet finnes ikke lenger i biblioteket".to_string())?;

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
