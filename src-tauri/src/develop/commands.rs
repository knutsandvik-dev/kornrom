//! Tauri-kommandoer for redigering. Frontend sender kun fil-ID – stien slås opp i katalogen.

use tauri::ipc::Response;
use tauri::State;

use super::loader::PreviewLoader;
use super::preview::{self, PreviewKey};
use super::{quick, sidecar};
use crate::formats::FileKind;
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

async fn preview_bytes(
    library: &LibraryState,
    loader: &PreviewLoader,
    file_id: i64,
    max_size: Option<u32>,
    raw_highlight: Option<i32>,
    raw_white_balance: Option<i32>,
    raw_output_color: Option<i32>,
) -> Result<std::sync::Arc<Vec<u8>>, String> {
    let max = preview::clamp_size(max_size);
    let location = locate(library, file_id)?;
    // Map legacy Develop UI value 1 ("Bland") to LibRaw's actual blend mode (2).
    let raw_highlight = if location.kind == FileKind::Raw { match raw_highlight.unwrap_or(0) { 1 | 2 => 2, 3 => 3, _ => 0 } } else { 0 };
    let raw_white_balance = if location.kind == FileKind::Raw { match raw_white_balance.unwrap_or(0) { 1 => 1, 2 => 2, _ => 0 } } else { 0 };
    let raw_output_color = if location.kind == FileKind::Raw { match raw_output_color.unwrap_or(0) { 1 => 1, _ => 0 } } else { 0 };
    let key = PreviewKey { file_id, size: location.size, mtime: location.mtime, max, raw_highlight, raw_white_balance, raw_output_color };
    if let Some(bytes) = loader.cached(&key) {
        return Ok(bytes);
    }
    if !location.abs_path.is_file() {
        return Err("Filen er ikke tilgjengelig – er disken frakoblet?".into());
    }
    let loader = loader.clone();
    let path = location.abs_path;
    let kind = location.kind;
    tauri::async_runtime::spawn_blocking(move || loader.get_or_build(key, &path, kind))
        .await
        .map_err(|e| format!("Dekodingen ble avbrutt: {e}"))?
}

/// Binær RGBA16F-forhåndsvisning (se `preview`-modulen for formatet).
#[tauri::command]
pub async fn load_preview(
    library: State<'_, LibraryState>,
    loader: State<'_, PreviewLoader>,
    file_id: i64,
    max_size: Option<u32>,
    raw_highlight: Option<i32>,
    raw_white_balance: Option<i32>,
    raw_output_color: Option<i32>,
) -> Result<Response, String> {
    let bytes = preview_bytes(&library, &loader, file_id, max_size, raw_highlight, raw_white_balance, raw_output_color).await?;
    Ok(Response::new(bytes.as_ref().clone()))
}

/// Lager forhåndsvisningen i bakgrunnen og legger den i minnet (neste/forrige bilde).
/// Ingen data sendes tilbake; feil ignoreres stille.
#[tauri::command]
pub async fn prefetch_preview(
    library: State<'_, LibraryState>,
    loader: State<'_, PreviewLoader>,
    file_id: i64,
    max_size: Option<u32>,
    raw_highlight: Option<i32>,
    raw_white_balance: Option<i32>,
    raw_output_color: Option<i32>,
) -> Result<(), String> {
    let _ = preview_bytes(&library, &loader, file_id, max_size, raw_highlight, raw_white_balance, raw_output_color).await;
    Ok(())
}

/// Kameraets innebygde JPEG for RAW-filer («KRQ1»-format, se `quick`). Tomt svar = ingen.
#[tauri::command]
pub async fn load_quick_preview(library: State<'_, LibraryState>, file_id: i64) -> Result<Response, String> {
    let location = locate(&library, file_id)?;
    if location.kind != FileKind::Raw || !location.abs_path.is_file() {
        return Ok(Response::new(Vec::new()));
    }
    let path = location.abs_path;
    let bytes = tauri::async_runtime::spawn_blocking(move || quick::build(&path))
        .await
        .map_err(|e| format!("Avbrutt: {e}"))??;
    Ok(Response::new(bytes.unwrap_or_default()))
}

/// Bildet i (nesten) full oppløsning for eksport – lengste side ≤ `max_size`. Ikke bufret.
#[tauri::command]
pub async fn load_export_source(
    library: State<'_, LibraryState>,
    file_id: i64,
    max_size: Option<u32>,
    raw_highlight: Option<i32>,
    raw_white_balance: Option<i32>,
    raw_output_color: Option<i32>,
) -> Result<Response, String> {
    let max = preview::clamp_export_size(max_size);
    let location = locate(&library, file_id)?;
    if !location.abs_path.is_file() {
        return Err("Filen er ikke tilgjengelig – er disken frakoblet?".into());
    }
    let path = location.abs_path.clone();
    let kind = location.kind;
    // Map legacy Develop UI value 1 ("Bland") to LibRaw's actual blend mode (2).
    let h = if kind == FileKind::Raw { match raw_highlight.unwrap_or(0) { 1 | 2 => 2, 3 => 3, _ => 0 } } else { 0 };
    let wb = if kind == FileKind::Raw { match raw_white_balance.unwrap_or(0) { 1 => 1, 2 => 2, _ => 0 } } else { 0 };
    let oc = if kind == FileKind::Raw { match raw_output_color.unwrap_or(0) { 1 => 1, _ => 0 } } else { 0 };
    let bytes = tauri::async_runtime::spawn_blocking(move || preview::build_preview_with_raw(&path, kind, max, h, wb, oc))
        .await
        .map_err(|e| format!("Dekodingen ble avbrutt: {e}"))?
        .map_err(|e| format!("Kunne ikke dekode {}: {e}", location.abs_path.display()))?;
    Ok(Response::new(bytes))
}

/// Leser redigeringer (JSON) for et bilde. `None` = ingen redigeringer.
#[tauri::command]
pub async fn load_edits(library: State<'_, LibraryState>, file_id: i64) -> Result<Option<String>, String> {
    let location = locate(&library, file_id)?;
    tauri::async_runtime::spawn_blocking(move || sidecar::load(&location.abs_path))
        .await
        .map_err(|e| format!("Lesing ble avbrutt: {e}"))?
        .map_err(|e| e.to_string())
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
    tauri::async_runtime::spawn_blocking(move || sidecar::delete(&location.abs_path))
        .await
        .map_err(|e| format!("Sletting ble avbrutt: {e}"))?
        .map_err(|e| e.to_string())?;
    set_has_edit(&library, file_id, false);
    Ok(())
}
