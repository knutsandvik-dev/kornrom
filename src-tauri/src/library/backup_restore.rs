//! Safe catalog restore preparation.
//! No active database is modified by this module yet.

use std::path::Path;
use rusqlite::{Connection, OpenFlags};

/// Validate a backup before allowing a restore request.
pub fn validate_backup(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Err("Sikkerhetskopien finnes ikke".into());
    }

    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    ).map_err(|e| e.to_string())?;

    let result: String = db.query_row(
        "PRAGMA integrity_check",
        [],
        |row| row.get(0),
    ).map_err(|e| e.to_string())?;

    if result != "ok" {
        return Err(format!("SQLite-integritet: {result}"));
    }

    Ok(())
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_path() -> std::path::PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        std::env::temp_dir().join(format!(
            "kornrom-restore-{}-{stamp}.sqlite",
            std::process::id()
        ))
    }

    #[test]
    fn validates_good_backup() {
        let path = test_path();

        let db = Connection::open(&path).unwrap();
        db.execute_batch(
            "CREATE TABLE photos(id INTEGER); INSERT INTO photos VALUES(42);"
        ).unwrap();
        drop(db);

        assert!(validate_backup(&path).is_ok());

        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn rejects_corrupt_backup() {
        let path = test_path();

        std::fs::write(&path, b"not a sqlite database").unwrap();

        assert!(validate_backup(&path).is_err());

        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn rejects_missing_backup() {
        let path = test_path();

        assert!(validate_backup(&path).is_err());
    }
}


/// Resolve a backup name only within the approved backup directory.
pub fn resolve_backup(
    backup_dir: &Path,
    name: &str,
) -> Result<std::path::PathBuf, String> {
    if !name.starts_with("katalog-auto-")
        || !name.ends_with(".sqlite")
        || name.contains('/')
        || name.contains('\\')
        || name == "katalog-auto-.sqlite"
    {
        return Err("Ugyldig sikkerhetskopinavn".into());
    }

    let directory = backup_dir.canonicalize()
        .map_err(|e| e.to_string())?;

    let selected = directory.join(name).canonicalize()
        .map_err(|e| e.to_string())?;

    if selected.parent() != Some(directory.as_path()) {
        return Err("Sikkerhetskopien ligger utenfor backup-mappen".into());
    }

    validate_backup(&selected)?;

    Ok(selected)
}


#[cfg(test)]
mod path_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn resolves_only_approved_backups() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let dir = std::env::temp_dir().join(format!(
            "kornrom-restore-path-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&dir).unwrap();

        let name = "katalog-auto-test.sqlite";
        let file = dir.join(name);

        let db = Connection::open(&file).unwrap();
        db.execute_batch("CREATE TABLE test(id INTEGER);").unwrap();
        drop(db);

        assert!(resolve_backup(&dir, name).is_ok());

        for invalid in [
            "../katalog-auto-test.sqlite",
            "katalog-auto-../test.sqlite",
            "katalog-auto-test.sqlite/../other",
            "katalog-auto-test.sqlite\\other",
            "other.sqlite",
            "katalog-auto-.sqlite",
        ] {
            assert!(
                resolve_backup(&dir, invalid).is_err(),
                "Accepted invalid name: {invalid}"
            );
        }

        std::fs::remove_dir_all(dir).unwrap();
    }
}


/// Register a restore request without modifying the catalog database.
/// The request is not executed until a separate startup handler is implemented.
pub fn queue_restore(
    backup_dir: &Path,
    data_dir: &Path,
    name: &str,
) -> Result<(), String> {
    let selected = resolve_backup(backup_dir, name)?;

    std::fs::create_dir_all(data_dir)
        .map_err(|e| e.to_string())?;

    let request = data_dir.join("pending-catalog-restore.txt");

    // create_new prevents overwriting an existing request.
    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&request)
        .map_err(|e| e.to_string())?;

    use std::io::Write;

    if let Err(error) = file.write_all(selected.to_string_lossy().as_bytes()) {
        drop(file);
        let _ = std::fs::remove_file(&request);
        return Err(error.to_string());
    }

    file.sync_all().map_err(|e| e.to_string())?;

    Ok(())
}


#[cfg(test)]
mod queue_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn queues_restore_without_modifying_catalog() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-restore-queue-{}-{stamp}",
            std::process::id()
        ));

        let backup_dir = root.join("backups");
        let data_dir = root.join("data");

        std::fs::create_dir_all(&backup_dir).unwrap();
        std::fs::create_dir_all(&data_dir).unwrap();

        let backup_name = "katalog-auto-test.sqlite";
        let backup_path = backup_dir.join(backup_name);

        let backup = Connection::open(&backup_path).unwrap();
        backup.execute_batch(
            "CREATE TABLE photos(id INTEGER); INSERT INTO photos VALUES(42);"
        ).unwrap();
        drop(backup);

        let catalog_path = data_dir.join("katalog.sqlite");
        let catalog = Connection::open(&catalog_path).unwrap();
        catalog.execute_batch(
            "CREATE TABLE photos(id INTEGER); INSERT INTO photos VALUES(99);"
        ).unwrap();
        drop(catalog);

        assert!(queue_restore(&backup_dir, &data_dir, backup_name).is_ok());

        let request = data_dir.join("pending-catalog-restore.txt");
        assert!(request.is_file());

        // Existing requests must not be overwritten.
        assert!(queue_restore(&backup_dir, &data_dir, backup_name).is_err());

        // Invalid backup names must be rejected.
        assert!(queue_restore(&backup_dir, &data_dir, "../invalid.sqlite").is_err());

        // The active catalog must remain unchanged.
        let catalog = Connection::open(&catalog_path).unwrap();
        let value: i64 = catalog.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(value, 99);
        drop(catalog);

        std::fs::remove_dir_all(root).unwrap();
    }
}


/// Preserve the current catalog before a restore.
/// Uses SQLite Backup API to include committed WAL transactions.
pub fn preserve_catalog(
    source: &Path,
    destination: &Path,
) -> Result<(), String> {
    use rusqlite::backup::Backup;
    use std::time::Duration;

    if !source.is_file() {
        return Err("Katalogdatabasen finnes ikke".into());
    }

    if destination.exists() {
        return Err("Sikkerhetskopien finnes allerede".into());
    }

    let src = Connection::open_with_flags(
        source,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    ).map_err(|e| e.to_string())?;

    // Reserve the destination atomically. Never overwrite an existing file.
    let reserved = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|e| format!("Kunne ikke reservere sikkerhetskopi: {e}"))?;

    drop(reserved);

    let mut dst = match Connection::open_with_flags(
        destination,
        OpenFlags::SQLITE_OPEN_READ_WRITE,
    ) {
        Ok(conn) => conn,
        Err(error) => {
            let _ = std::fs::remove_file(destination);
            return Err(error.to_string());
        }
    };

    let result = (|| -> Result<(), String> {
        {
            let backup = Backup::new(&src, &mut dst)
                .map_err(|e| e.to_string())?;

            backup.run_to_completion(
                100,
                Duration::from_millis(50),
                None,
            ).map_err(|e| e.to_string())?;
        }

        let integrity: String = dst.query_row(
            "PRAGMA integrity_check",
            [],
            |row| row.get(0),
        ).map_err(|e| e.to_string())?;

        if integrity != "ok" {
            return Err(format!("SQLite-integritet: {integrity}"));
        }

        Ok(())
    })();

    drop(dst);
    drop(src);

    if result.is_err() {
        let _ = std::fs::remove_file(destination);
    }

    result
}


#[cfg(test)]
mod preserve_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn preserves_wal_catalog_without_overwriting() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-preserve-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let source = root.join("katalog.sqlite");
        let destination = root.join("safety.sqlite");

        let db = Connection::open(&source).unwrap();

        db.execute_batch(
            "PRAGMA journal_mode=WAL;
             CREATE TABLE photos(id INTEGER);
             INSERT INTO photos VALUES(99);"
        ).unwrap();

        // Keep the source connection open to retain WAL data.
        assert!(preserve_catalog(&source, &destination).is_ok());

        let saved = Connection::open(&destination).unwrap();
        let value: i64 = saved.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(value, 99);

        let integrity: String = saved.query_row(
            "PRAGMA integrity_check",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(integrity, "ok");

        // Existing safety backup must never be overwritten.
        assert!(preserve_catalog(&source, &destination).is_err());

        let original: i64 = db.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(original, 99);

        drop(saved);
        drop(db);

        std::fs::remove_dir_all(root).unwrap();
    }
}


/// Prepare a restored database without modifying the active catalog.
pub fn prepare_restored_catalog(
    backup_path: &Path,
    destination: &Path,
) -> Result<(), String> {
    if backup_path == destination {
        return Err("Kilde og m?l kan ikke v?re samme fil".into());
    }

    validate_backup(backup_path)?;

    preserve_catalog(backup_path, destination)?;

    if let Err(error) = validate_backup(destination) {
        let _ = std::fs::remove_file(destination);
        return Err(error);
    }

    Ok(())
}


#[cfg(test)]
mod prepare_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn prepares_restored_catalog_safely() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-prepare-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let backup_path = root.join("backup.sqlite");
        let restored_path = root.join("restored.sqlite");
        let active_path = root.join("katalog.sqlite");

        let backup = Connection::open(&backup_path).unwrap();
        backup.execute_batch(
            "CREATE TABLE photos(id INTEGER);
             INSERT INTO photos VALUES(42);"
        ).unwrap();
        drop(backup);

        let active = Connection::open(&active_path).unwrap();
        active.execute_batch(
            "CREATE TABLE photos(id INTEGER);
             INSERT INTO photos VALUES(99);"
        ).unwrap();
        drop(active);

        assert!(
            prepare_restored_catalog(&backup_path, &restored_path).is_ok()
        );

        let restored = Connection::open(&restored_path).unwrap();
        let value: i64 = restored.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();
        assert_eq!(value, 42);
        drop(restored);

        // Existing destinations must not be overwritten.
        assert!(
            prepare_restored_catalog(&backup_path, &restored_path).is_err()
        );

        // The active catalog must remain unchanged.
        let active = Connection::open(&active_path).unwrap();
        let original: i64 = active.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();
        assert_eq!(original, 99);
        drop(active);

        // The source backup must remain unchanged.
        let backup = Connection::open(&backup_path).unwrap();
        let original_backup: i64 = backup.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();
        assert_eq!(original_backup, 42);
        drop(backup);

        std::fs::remove_dir_all(root).unwrap();
    }
}


/// Refuse file replacement when SQLite sidecar files exist.
/// This is a conservative precondition, not proof that the DB is unused.
pub fn check_restore_sidecars(
    catalog_path: &Path,
) -> Result<(), String> {
    for suffix in ["-wal", "-shm", "-journal"] {
        let sidecar = std::path::PathBuf::from(
            format!("{}{}", catalog_path.display(), suffix)
        );

        if sidecar.exists() {
            return Err(format!(
                "Gjenoppretting avbrutt: SQLite-sidefil finnes: {}",
                sidecar.display()
            ));
        }
    }

    Ok(())
}


#[cfg(test)]
mod sidecar_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn rejects_sqlite_sidecars() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-sidecar-test-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let catalog = root.join("katalog.sqlite");
        std::fs::write(&catalog, b"test").unwrap();

        assert!(check_restore_sidecars(&catalog).is_ok());

        for suffix in ["-wal", "-shm", "-journal"] {
            let sidecar = std::path::PathBuf::from(
                format!("{}{}", catalog.display(), suffix)
            );

            std::fs::write(&sidecar, b"test").unwrap();

            assert!(
                check_restore_sidecars(&catalog).is_err(),
                "Accepted sidecar: {suffix}"
            );

            std::fs::remove_file(sidecar).unwrap();
        }

        assert!(check_restore_sidecars(&catalog).is_ok());

        std::fs::remove_dir_all(root).unwrap();
    }
}


#[cfg(test)]
mod lock_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH, Duration};

    #[test]
    fn detects_sqlite_write_lock() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-lock-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let path = root.join("katalog.sqlite");

        let first = Connection::open(&path).unwrap();
        first.execute_batch(
            "CREATE TABLE photos(id INTEGER);"
        ).unwrap();

        let second = Connection::open(&path).unwrap();
        second.busy_timeout(Duration::ZERO).unwrap();

        first.execute_batch("BEGIN IMMEDIATE").unwrap();

        let result = second.execute_batch("BEGIN IMMEDIATE");

        assert!(result.is_err());

        first.execute_batch("ROLLBACK").unwrap();

        drop(second);
        drop(first);

        std::fs::remove_dir_all(root).unwrap();
    }
}
