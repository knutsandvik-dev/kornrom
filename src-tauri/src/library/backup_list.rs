use std::path::Path;
use rusqlite::{Connection, OpenFlags};
use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct BackupInfo {
    pub name: String,
    pub kind: String,
    pub size: u64,
    pub valid: bool,
    pub tables: usize,
    pub error: Option<String>,
}

pub fn list_backups(dir: &Path) -> Result<Vec<BackupInfo>, String> {
    if !dir.exists() {
        return Ok(Vec::new());
    }

    let mut files: Vec<(std::time::SystemTime, BackupInfo)> = Vec::new();

    for entry in std::fs::read_dir(dir).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let path = entry.path();

        if !path.is_file() {
            continue;
        }

        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };

        if !super::backup_restore::is_allowed_backup_name(name) {
            continue;
        }

        let meta = entry.metadata().map_err(|e| e.to_string())?;
        let mtime = meta.modified().unwrap_or(std::time::UNIX_EPOCH);
        let mut info = BackupInfo {
            kind: super::backup_restore::backup_kind(name).into(),
            name: name.to_string(),
            size: meta.len(),
            valid: false,
            tables: 0,
            error: None,
        };

        let result = (|| -> Result<(bool, usize, Option<String>), String> {
            let db = Connection::open_with_flags(
                &path,
                OpenFlags::SQLITE_OPEN_READ_ONLY,
            ).map_err(|e| e.to_string())?;
            db.busy_timeout(std::time::Duration::from_secs(2))
                .map_err(|e| e.to_string())?;

            let integrity_err = super::backup_restore::check_sqlite_integrity(&db).err();

            let tables: usize = db.query_row(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table'",
                [],
                |row| row.get(0),
            ).map_err(|e| e.to_string())?;

            Ok((integrity_err.is_none(), tables, integrity_err))
        })();

        match result {
            Ok((valid, tables, err)) => {
                info.valid = valid;
                info.tables = tables;
                info.error = err;
            }
            Err(error) => info.error = Some(error),
        }

        files.push((mtime, info));
    }

    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.name.cmp(&a.1.name)));

    Ok(files.into_iter().map(|(_, info)| info).collect())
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
pub async fn list_catalog_backups(
    app: tauri::AppHandle,
) -> Result<Vec<BackupInfo>, String> {
    use tauri::Manager;

    let dir = app
        .path()
        .document_dir()
        .map_err(|e| e.to_string())?
        .join("Kornrom-backup")
        .join("automatisk");

    tauri::async_runtime::spawn_blocking(move || list_backups(&dir))
        .await
        .map_err(|e| e.to_string())?
}
