//! Tauri-kommandoer for biblioteket. Frontend sender kun ID-er – unntatt mappestiene
//! brukeren selv har valgt i den native mappevelgeren.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use serde::Serialize;
use tauri::State;

use super::{db, LibraryState};

type CmdResult<T> = Result<T, String>;

fn db_err(e: rusqlite::Error) -> String {
    format!("Databasefeil: {e}")
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedRoot {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddRootsResult {
    pub added: Vec<db::RootInfo>,
    pub skipped: Vec<SkippedRoot>,
}

#[tauri::command]
pub async fn library_overview(state: State<'_, LibraryState>) -> CmdResult<Vec<db::RootInfo>> {
    let conn = state.lock_db();
    db::list_roots(&conn).map_err(db_err)
}

#[tauri::command]
pub async fn list_folders(state: State<'_, LibraryState>, root_id: i64) -> CmdResult<Vec<db::FolderInfo>> {
    let conn = state.lock_db();
    db::list_folders(&conn, root_id).map_err(db_err)
}

#[tauri::command]
pub async fn list_files(
    state: State<'_, LibraryState>,
    root_id: i64,
    folder: String,
    recursive: bool,
    sort: String,
) -> CmdResult<Vec<db::FileEntry>> {
    let sort = db::SortMode::parse(&sort).ok_or_else(|| format!("Ukjent sortering: {sort}"))?;
    let conn = state.lock_db();
    db::list_files(&conn, root_id, &folder, recursive, sort).map_err(db_err)
}

#[tauri::command]
pub async fn add_library_roots(state: State<'_, LibraryState>, paths: Vec<String>) -> CmdResult<AddRootsResult> {
    let mut skipped = Vec::new();
    let mut new_ids = Vec::new();
    let added = {
        let conn = state.lock_db();
        let mut existing: Vec<PathBuf> = db::list_roots(&conn)
            .map_err(db_err)?
            .into_iter()
            .map(|r| PathBuf::from(r.path))
            .collect();

        for raw in paths {
            match validate_root(&raw, &existing) {
                Ok((canonical, as_str)) => {
                    let id = db::insert_root(&conn, &as_str).map_err(db_err)?;
                    existing.push(canonical);
                    new_ids.push(id);
                }
                Err(reason) => skipped.push(SkippedRoot { path: raw, reason }),
            }
        }
        db::list_roots(&conn)
            .map_err(db_err)?
            .into_iter()
            .filter(|r| new_ids.contains(&r.id))
            .collect::<Vec<_>>()
    };

    for id in &new_ids {
        if !state.queue_scan(*id) {
            return Err("Skannetråden kjører ikke – start appen på nytt".into());
        }
    }
    Ok(AddRootsResult { added, skipped })
}

#[tauri::command]
pub async fn cancel_scan(state: State<'_, LibraryState>) -> CmdResult<bool> {
    let control = &state.scan_control;
    if control.running.load(Ordering::SeqCst) {
        control.cancel.store(true, Ordering::SeqCst);
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Sjekker at stien er en mappe og ikke overlapper med eksisterende rotmapper.
fn validate_root(raw: &str, existing: &[PathBuf]) -> Result<(PathBuf, String), String> {
    let canonical = std::fs::canonicalize(raw).map_err(|e| format!("Finner ikke mappen ({e})"))?;
    let canonical = simplify(canonical);
    if !canonical.is_dir() {
        return Err("Er ikke en mappe".into());
    }
    let as_str = canonical
        .to_str()
        .ok_or_else(|| "Stien inneholder tegn som ikke støttes".to_string())?
        .to_string();
    for ex in existing {
        if &canonical == ex {
            return Err("Mappen er allerede i biblioteket".into());
        }
        if canonical.starts_with(ex) {
            return Err(format!("Ligger allerede inne i «{}»", db::root_name(ex)));
        }
        if ex.starts_with(&canonical) {
            return Err(format!(
                "Inneholder «{}», som allerede er i biblioteket",
                db::root_name(ex)
            ));
        }
    }
    Ok((canonical, as_str))
}

/// Windows: `\\?\C:\Bilder` → `C:\Bilder` (canonicalize gir «verbatim»-stier).
fn simplify(path: PathBuf) -> PathBuf {
    if cfg!(windows) {
        if let Some(rest) = path.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
            if rest.as_bytes().get(1) == Some(&b':') {
                return Path::new(rest).to_path_buf();
            }
        }
    }
    path
}

#[cfg(test)]
mod tests {
    use super::validate_root;

    #[test]
    fn rejects_overlap_and_duplicates() {
        let base = std::env::temp_dir().join(format!("kornrom-roots-{}", std::process::id()));
        let child = base.join("barn");
        std::fs::create_dir_all(&child).expect("mapper");
        let base_canon = std::fs::canonicalize(&base).expect("canon");

        let existing = vec![base_canon.clone()];
        assert!(validate_root(base.to_str().expect("utf8"), &existing).is_err());
        assert!(validate_root(child.to_str().expect("utf8"), &existing).is_err());
        assert!(validate_root(base.to_str().expect("utf8"), &[]).is_ok());
        assert!(validate_root("/finnes/ikke/kornrom", &[]).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }
}
