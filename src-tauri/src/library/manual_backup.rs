//! Manual catalog backup, export to user-chosen file, and safe restore queueing.
//! Works safely while LUMORA is running using SQLite's online Backup API.
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use rusqlite::{backup::Backup, Connection, OpenFlags};
use tauri::Manager;
use super::backup_list::BackupInfo;
use super::backup_restore::{
    backup_kind, check_sqlite_integrity, queue_restore, resolve_backup, sync_parent_dir,
    validate_backup,
};
use super::restore_workflow_command::PRODUCTION_RESTORE_ENABLED;
use super::startup_restore::RestorePaths;

static MANUAL_TMP_SEQ: AtomicU64 = AtomicU64::new(0);

/// Create a standalone, verified SQLite snapshot using the online Backup API.
/// Never overwrites an existing destination file.
pub fn create_snapshot(source: &Path, target: &Path) -> Result<(), String> {
    if !source.is_file() {
        return Err("Katalogdatabasen mangler".into());
    }
    if target.exists() {
        return Err("Målfilen finnes allerede – velg et annet filnavn".into());
    }
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| "Ugyldig målmappe".to_string())?;
    std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;

    let micros = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_micros();
    let seq = MANUAL_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp = parent.join(format!(
        ".kornrom-manual-{}-{micros}-{seq}.tmp",
        std::process::id()
    ));

    let result = (|| -> Result<(), String> {
        let src = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| e.to_string())?;
        src.busy_timeout(Duration::from_secs(3))
            .map_err(|e| e.to_string())?;
        let mut dst = Connection::open(&tmp).map_err(|e| e.to_string())?;
        dst.busy_timeout(Duration::from_secs(3))
            .map_err(|e| e.to_string())?;
        {
            let backup = Backup::new(&src, &mut dst).map_err(|e| e.to_string())?;
            backup
                .run_to_completion(100, Duration::from_millis(10), None)
                .map_err(|e| e.to_string())?;
        }
        // Standalone backups must use DELETE journal mode so they are self-contained.
        let _: String = dst
            .query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        check_sqlite_integrity(&dst)?;
        drop(dst);
        drop(src);
        std::fs::File::open(&tmp)
            .and_then(|f| f.sync_all())
            .map_err(|e| e.to_string())?;
        validate_backup(&tmp)?;
        // Non-replacing publish so an existing file is never overwritten.
        match std::fs::hard_link(&tmp, target) {
            Ok(()) => {
                let _ = std::fs::remove_file(&tmp);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err("Målfilen finnes allerede – velg et annet filnavn".into());
            }
            Err(_) => {
                if target.exists() {
                    return Err("Målfilen finnes allerede – velg et annet filnavn".into());
                }
                std::fs::rename(&tmp, target).map_err(|e| e.to_string())?;
            }
        }
        sync_parent_dir(target)?;
        Ok(())
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result
}

fn describe_backup(path: &Path) -> Result<BackupInfo, String> {
    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .ok_or_else(|| "Ugyldig filnavn".to_string())?
        .to_string();
    let meta = std::fs::metadata(path).map_err(|e| e.to_string())?;
    let db = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    db.busy_timeout(Duration::from_secs(2))
        .map_err(|e| e.to_string())?;
    let integrity_err = check_sqlite_integrity(&db).err();
    let tables: usize = db
        .query_row(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table'",
            [],
            |row| row.get::<_, i64>(0).map(|n| n.max(0) as usize),
        )
        .map_err(|e| e.to_string())?;
    Ok(BackupInfo {
        kind: backup_kind(&name).into(),
        name,
        size: meta.len(),
        valid: integrity_err.is_none(),
        tables,
        error: integrity_err,
    })
}

fn create_manual_in_dir(source: &Path, backup_dir: &Path) -> Result<BackupInfo, String> {
    std::fs::create_dir_all(backup_dir).map_err(|e| e.to_string())?;
    let micros = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_micros();
    let seq = MANUAL_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let candidate = backup_dir.join(format!("katalog-manuell-{micros}.sqlite"));
    let target = if candidate.exists() {
        backup_dir.join(format!("katalog-manuell-{micros}-{seq}.sqlite"))
    } else {
        candidate
    };
    create_snapshot(source, &target)?;
    describe_backup(&target)
}

fn queue_restore_checked_with_gate(
    backup_dir: &Path,
    data_dir: &Path,
    name: &str,
    enabled: bool,
) -> Result<(), String> {
    if !enabled {
        return Err("Gjenoppretting er deaktivert i denne bygningen".into());
    }
    let paths = RestorePaths::in_dir(data_dir);
    if !paths.active.is_file() {
        return Err("Aktiv katalogdatabase mangler".into());
    }
    if paths.request.exists() {
        return Err("En gjenoppretting ligger allerede i kø – avbryt den først".into());
    }
    if paths.state.exists() || paths.original.exists() || paths.prepared.exists() {
        return Err("Tidligere gjenopprettingsfiler finnes og må kontrolleres manuelt først".into());
    }
    queue_restore(backup_dir, data_dir, name)?;
    sync_parent_dir(&paths.request)?;
    Ok(())
}

fn queue_restore_checked(backup_dir: &Path, data_dir: &Path, name: &str) -> Result<(), String> {
    queue_restore_checked_with_gate(backup_dir, data_dir, name, PRODUCTION_RESTORE_ENABLED)
}

#[tauri::command]
pub async fn create_manual_catalog_backup(app: tauri::AppHandle) -> Result<BackupInfo, String> {
    let source = app.path().app_data_dir().map_err(|e| e.to_string())?.join("katalog.sqlite");
    let backup_dir = crate::app_config::resolve_backup_dir(&app)?;
    tauri::async_runtime::spawn_blocking(move || create_manual_in_dir(&source, &backup_dir))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn export_catalog_backup(
    app: tauri::AppHandle,
    destination: String,
) -> Result<String, String> {
    let source = app.path().app_data_dir().map_err(|e| e.to_string())?.join("katalog.sqlite");
    let raw = destination.trim().to_string();
    if raw.is_empty() {
        return Err("Ingen målfil valgt".into());
    }
    let mut target = PathBuf::from(&raw);
    if target.extension().and_then(|e| e.to_str()).map(|e| e.to_ascii_lowercase()).as_deref()
        != Some("sqlite")
    {
        target.set_extension("sqlite");
    }
    if target.as_path() == source.as_path() {
        return Err("Kan ikke overskrive den aktive katalogen".into());
    }
    let display = target.display().to_string();
    tauri::async_runtime::spawn_blocking(move || {
        create_snapshot(&source, &target)?;
        Ok(display)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn delete_manual_in_dir(backup_dir: &Path, data_dir: &Path, name: &str) -> Result<(), String> {
    if !name.starts_with("katalog-manuell-") {
        return Err("Bare manuelle sikkerhetskopier kan slettes herfra".into());
    }
    let resolved = resolve_backup(backup_dir, name)?;
    let paths = RestorePaths::in_dir(data_dir);
    if paths.request.is_file() {
        if let Ok(req) = std::fs::read_to_string(&paths.request) {
            let queued = PathBuf::from(req.trim());
            if queued == resolved || queued.file_name() == resolved.file_name() {
                return Err("Kan ikke slette en kopi som ligger i kø for gjenoppretting".into());
            }
        }
    }
    std::fs::remove_file(&resolved).map_err(|e| e.to_string())?;
    sync_parent_dir(&resolved)?;
    Ok(())
}

#[tauri::command]
pub fn open_backup_folder(app: tauri::AppHandle) -> Result<(), String> {
    let backup_dir = crate::app_config::resolve_backup_dir(&app)?;
    std::fs::create_dir_all(&backup_dir).map_err(|e| e.to_string())?;
    super::commands::open_in_file_manager(&backup_dir)
        .map_err(|e| format!("Kunne ikke åpne backup-mappe: {e}"))
}

#[tauri::command]
pub async fn delete_manual_catalog_backup(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let backup_dir = crate::app_config::resolve_backup_dir(&app)?;
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || delete_manual_in_dir(&backup_dir, &data_dir, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn queue_catalog_restore(app: tauri::AppHandle, name: String) -> Result<(), String> {
    let backup_dir = crate::app_config::resolve_backup_dir(&app)?;
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || queue_restore_checked(&backup_dir, &data_dir, &name))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_root(label: &str) -> PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "lumora-manual-backup-{label}-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn manual_snapshot_captures_live_wal_and_refuses_overwrite() {
        let root = temp_root("wal");
        let source = root.join("katalog.sqlite");
        let db = Connection::open(&source).unwrap();
        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE photos(id INTEGER);
             INSERT INTO photos VALUES(77);",
        )
        .unwrap();

        let backup_dir = root.join("backups");
        let info = create_manual_in_dir(&source, &backup_dir).unwrap();
        assert!(info.valid);
        assert_eq!(info.kind, "manual");
        assert_eq!(info.tables, 1);
        assert!(info.name.starts_with("katalog-manuell-"));

        let saved_path = backup_dir.join(&info.name);
        let check = Connection::open_with_flags(&saved_path, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let val: i64 = check.query_row("SELECT id FROM photos", [], |r| r.get(0)).unwrap();
        assert_eq!(val, 77);
        drop(check);

        // Export must refuse to overwrite an existing file.
        assert!(create_snapshot(&source, &saved_path).is_err());

        drop(db);
        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn queue_manual_backup_validates_and_preserves_active() {
        let root = temp_root("queue");
        let backup_dir = root.join("backups");
        let data_dir = root.join("data");
        std::fs::create_dir_all(&backup_dir).unwrap();
        std::fs::create_dir_all(&data_dir).unwrap();

        let active = data_dir.join("katalog.sqlite");
        let db = Connection::open(&active).unwrap();
        db.execute_batch("CREATE TABLE photos(id INTEGER); INSERT INTO photos VALUES(99);").unwrap();
        drop(db);

        let info = create_manual_in_dir(&active, &backup_dir).unwrap();
        // Production release gate blocks queueing when PRODUCTION_RESTORE_ENABLED is false.
        assert!(!PRODUCTION_RESTORE_ENABLED);
        assert!(queue_restore_checked(&backup_dir, &data_dir, &info.name).is_err());
        assert!(!data_dir.join("pending-catalog-restore.txt").exists());

        queue_restore_checked_with_gate(&backup_dir, &data_dir, &info.name, true).unwrap();
        assert!(data_dir.join("pending-catalog-restore.txt").is_file());
        // Cannot queue a second one while one is pending.
        assert!(queue_restore_checked_with_gate(&backup_dir, &data_dir, &info.name, true).is_err());

        // Active catalog untouched until clean startup.
        let check = Connection::open(&active).unwrap();
        let val: i64 = check.query_row("SELECT id FROM photos", [], |r| r.get(0)).unwrap();
        assert_eq!(val, 99);
        drop(check);

        let _ = std::fs::remove_dir_all(root);
    }

    #[test]
    fn delete_manual_only_and_protects_queued() {
        let root = temp_root("delete");
        let backup_dir = root.join("backups");
        let data_dir = root.join("data");
        std::fs::create_dir_all(&backup_dir).unwrap();
        std::fs::create_dir_all(&data_dir).unwrap();

        let active = data_dir.join("katalog.sqlite");
        let db = Connection::open(&active).unwrap();
        db.execute_batch("CREATE TABLE photos(id INTEGER); INSERT INTO photos VALUES(1);").unwrap();
        drop(db);

        let auto_path = backup_dir.join("katalog-auto-1.sqlite");
        create_snapshot(&active, &auto_path).unwrap();
        assert!(delete_manual_in_dir(&backup_dir, &data_dir, "katalog-auto-1.sqlite").is_err());
        assert!(auto_path.exists());

        let manual = create_manual_in_dir(&active, &backup_dir).unwrap();
        queue_restore_checked_with_gate(&backup_dir, &data_dir, &manual.name, true).unwrap();
        assert!(delete_manual_in_dir(&backup_dir, &data_dir, &manual.name).is_err());
        assert!(backup_dir.join(&manual.name).exists());

        std::fs::remove_file(data_dir.join("pending-catalog-restore.txt")).unwrap();
        delete_manual_in_dir(&backup_dir, &data_dir, &manual.name).unwrap();
        assert!(!backup_dir.join(&manual.name).exists());

        let _ = std::fs::remove_dir_all(root);
    }
}
