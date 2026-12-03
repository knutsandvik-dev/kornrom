use std::path::Path;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct BackupInfo {
    pub name: String,
    pub size: u64,
    pub valid: bool,
    pub tables: usize,
    pub error: Option<String>,
}

pub fn list_backups(dir: &Path) -> Result<Vec<BackupInfo>, String> {
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut files = Vec::new();

    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();

        if !path.is_file() {
            continue;
        }

        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };

        if !name.starts_with("katalog-auto-") || !name.ends_with(".sqlite") {
            continue;
        }

        let mut info = BackupInfo {
            name: name.to_string(),
            size: entry.metadata().map_err(|e| e.to_string())?.len(),
            valid: false,
            tables: 0,
            error: None,
        };

        let result = (|| -> Result<(bool, usize), String> {
            let db = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_ONLY,
            ).map_err(|e| e.to_string())?;

            let integrity: String = db.query_row(
                "PRAGMA integrity_check",
                [],
                |row| row.get(0),
            ).map_err(|e| e.to_string())?;

            let tables: usize = db.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table'",
                [],
                |row| row.get(0),
            ).map_err(|e| e.to_string())?;

            Ok((integrity == "ok", tables))
        })();

        match result {
            Ok((valid, tables)) => {
                info.valid = valid;
                info.tables = tables;
                if !valid {
                    info.error = Some("SQLite integrity_check feilet".into());
                }
            }
            Err(error) => info.error = Some(error),
        }

        files.push(info);
    }

    files.sort_by(|a, b| b.name.cmp(&a.name));

    Ok(files)
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_dir() -> std::path::PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        std::env::temp_dir().join(format!(
            "kornrom-backup-list-{}-{stamp}",
            std::process::id()
        ))
    }

    #[test]
    fn lists_valid_backup() {
        let dir = test_dir();
        std::fs::create_dir_all(&dir).unwrap();

        let file = dir.join("katalog-auto-test.sqlite");
        let db = Connection::open(&file).unwrap();

        db.execute_batch(
            "CREATE TABLE photos(id INTEGER);"
        ).unwrap();

        drop(db);

        let backups = list_backups(&dir).unwrap();

        assert_eq!(backups.len(), 1);
        assert!(backups[0].valid);
        assert_eq!(backups[0].tables, 1);

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn rejects_corrupt_backup() {
        let dir = test_dir();
        std::fs::create_dir_all(&dir).unwrap();

        let file = dir.join("katalog-auto-corrupt.sqlite");
        std::fs::write(&file, b"not a sqlite database").unwrap();

        let backups = list_backups(&dir).unwrap();

        assert_eq!(backups.len(), 1);
        assert!(!backups[0].valid);
        assert!(backups[0].error.is_some());

        std::fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn missing_directory_returns_empty_list() {
        let dir = test_dir();

        let backups = list_backups(&dir).unwrap();

        assert!(backups.is_empty());
    }
}


#[tauri::command]
pub fn list_catalog_backups(
    app: tauri::AppHandle,
) -> Result<Vec<BackupInfo>, String> {
    use tauri::Manager;

    let dir = app
        .path()
        .document_dir()
        .map_err(|e| e.to_string())?
        .join("Kornrom-backup")
        .join("automatisk");

    list_backups(&dir)
}
