//! Save a converted negative as a NEW PNG beside the original image.
//! The original is never overwritten. Re-scan the folder to add the copy to the catalog.
use std::fs::OpenOptions;
use std::io::Write;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;
use crate::library::{db, LibraryState};

#[tauri::command]
pub async fn save_negative_copy(library: State<'_, LibraryState>, request: Request<'_>) -> Result<String, String> {
    let file_id: i64 = request
        .headers()
        .get("x-file-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or("Mangler gyldig fil-ID")?;
    let bytes: Vec<u8> = match request.body() {
        InvokeBody::Raw(b) => b.clone(),
        _ => return Err("Forventet binære PNG-data".into()),
    };
    if bytes.len() < 32 || bytes.len() > 80_000_000 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Ugyldig PNG eller for stor fil (maks 80 MB)".into());
    }
    let location = {
        let conn = library.lock_db();
        db::file_location(&conn, file_id).map_err(|e| e.to_string())?
            .ok_or("Bildet finnes ikke i biblioteket")?
    };
    let source = location.abs_path;
    if !source.is_file() { return Err("Originalbildet er ikke tilgjengelig".into()); }
    let dir = source.parent().ok_or("Finner ikke bildemappen")?.to_path_buf();
    let stem = source.file_stem().and_then(|s| s.to_str()).ok_or("Ugyldig filnavn")?.to_string();
    tauri::async_runtime::spawn_blocking(move || {
        for n in 0..1000 {
            let suffix = if n == 0 { String::new() } else { format!("-{n}") };
            let name = format!("{stem}-positiv{suffix}.png");
            let path = dir.join(&name);
            match OpenOptions::new().write(true).create_new(true).open(&path) {
                Ok(mut file) => {
                    if let Err(e) = file.write_all(&bytes).and_then(|_| file.sync_all()) {
                        drop(file);
                        let _ = std::fs::remove_file(&path);
                        return Err(format!("Kunne ikke skrive PNG: {e}"));
                    }
                    return Ok(path.to_string_lossy().into_owned());
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(format!("Kunne ikke opprette kopi: {e}")),
            }
        }
        Err("For mange kopier med samme navn".into())
    }).await.map_err(|e| e.to_string())?
}
