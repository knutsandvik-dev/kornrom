//! IPC adapter for v4.6E-1 SQLite history. Uses the existing locked catalog connection.
use tauri::State;
use crate::library::LibraryState;
use super::negative_export_history::{self as history, ExportItem, ExportRun};

#[tauri::command]
pub async fn negative_history_begin(library: State<'_, LibraryState>, started_at: i64, format: String, options_json: String) -> Result<i64, String> {
 let conn=library.lock_db();
 history::begin(&conn,started_at,&format,&options_json).map_err(|e|e.to_string())
}
#[tauri::command]
pub async fn negative_history_record(library: State<'_, LibraryState>, run_id: i64, item: ExportItem, file_id: i64) -> Result<(), String> {
 let conn=library.lock_db();
 let source=super::negative_export_identity::lookup(&conn,file_id)
  .map_err(|e|e.to_string())?.ok_or_else(||format!("Bilde-ID {file_id} finnes ikke i katalogen"))?;
 let location=crate::library::db::file_location(&conn,file_id)
  .map_err(|e|e.to_string())?.ok_or_else(||format!("Filplassering mangler for {file_id}"))?;
 history::record_with_identity(&conn,run_id,&item,&source,&location.abs_path).map_err(|e|e.to_string())
}
#[tauri::command]
pub async fn negative_history_finish(library: State<'_, LibraryState>, run_id: i64, ended_at: i64, status: String) -> Result<(), String> {
 let conn=library.lock_db();
 history::finish(&conn,run_id,ended_at,&status).map_err(|e|e.to_string())
}
#[tauri::command]
pub async fn negative_history_list(library: State<'_, LibraryState>, limit: u32) -> Result<Vec<ExportRun>, String> {
 let conn=library.lock_db();
 history::list(&conn,limit).map_err(|e|e.to_string())
}

#[tauri::command]
pub async fn negative_history_items(library: State<'_, LibraryState>, run_id: i64) -> Result<Vec<ExportItem>, String> {
 let conn=library.lock_db();
 history::items(&conn,run_id).map_err(|e|e.to_string())
}
