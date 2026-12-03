//! Cancel only a queued restore request. Never change database files.
use std::path::Path;
use tauri::Manager;

fn cancel_pending(data_dir: &Path) -> Result<(), String> {
    let state = data_dir.join("catalog-restore-state.txt");
    if state.exists() { return Err("Restore state exists; manual review required".into()); }
    for name in ["katalog-restore-original.sqlite", "katalog-restore-prepared.sqlite"] {
        if data_dir.join(name).exists() { return Err("Restore artifacts exist; manual review required".into()); }
    }
    let request = data_dir.join("pending-catalog-restore.txt");
    let meta = std::fs::symlink_metadata(&request).map_err(|e| e.to_string())?;
    if !meta.file_type().is_file() || meta.file_type().is_symlink() {
        return Err("Request is not a regular file".into());
    }
    // The request is the only file this function removes.
    std::fs::remove_file(&request).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn cancel_pending_catalog_restore(app: tauri::AppHandle) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    cancel_pending(&data_dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    struct Fixture { path: std::path::PathBuf }
    impl Fixture {
        fn new() -> Self {
            let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("kornrom-cancel-{}-{n}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap(); Self { path }
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.path); } }
    #[test]
    fn e7_cancel_removes_only_pending_request() {
        let f = Fixture::new();
        let req = f.path.join("pending-catalog-restore.txt");
        let catalog = f.path.join("katalog.sqlite");
        std::fs::write(&req,b"backup.sqlite").unwrap();
        std::fs::write(&catalog,b"catalog-marker").unwrap();
        cancel_pending(&f.path).unwrap();
        assert!(!req.exists());
        assert_eq!(std::fs::read(&catalog).unwrap(),b"catalog-marker");
    }
    #[test]
    fn e7_cancel_refuses_when_state_exists() {
        let f = Fixture::new();
        let req = f.path.join("pending-catalog-restore.txt");
        std::fs::write(&req,b"backup.sqlite").unwrap();
        std::fs::write(f.path.join("catalog-restore-state.txt"),b"Prepared").unwrap();
        assert!(cancel_pending(&f.path).is_err());
        assert!(req.exists());
    }
    #[test]
    fn e7_cancel_refuses_when_prepared_exists() {
        let f = Fixture::new();
        let req = f.path.join("pending-catalog-restore.txt");
        std::fs::write(&req,b"backup.sqlite").unwrap();
        std::fs::write(f.path.join("katalog-restore-prepared.sqlite"),b"marker").unwrap();
        assert!(cancel_pending(&f.path).is_err());
        assert!(req.exists());
    }
    #[test]
    fn e7_cancel_missing_request_does_not_create_files() {
        let f = Fixture::new();
        assert!(cancel_pending(&f.path).is_err());
        assert!(!f.path.join("pending-catalog-restore.txt").exists());
    }
}