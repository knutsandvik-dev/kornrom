//! Safe catalog restore preparation.
//! No active database is modified by this module yet.

use std::path::Path;
use rusqlite::{Connection, OpenFlags, OptionalExtension};

/// Flush parent directory metadata so renames/creations are crash-durable on POSIX.
pub(crate) fn sync_parent_dir(path: &Path) -> Result<(), String> {
    #[cfg(unix)]
    {
        if let Some(parent) = path.parent().filter(|p| !p.as_os_str().is_empty()) {
            let dir = std::fs::File::open(parent).map_err(|e| e.to_string())?;
            dir.sync_all().map_err(|e| e.to_string())?;
        }
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

/// Collect all rows returned by `PRAGMA integrity_check` and return `Err` if anything differs from `"ok"`.
pub(crate) fn check_sqlite_integrity(db: &Connection) -> Result<(), String> {
    let mut stmt = db.prepare("PRAGMA integrity_check").map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |row| row.get::<_, String>(0))
        .map_err(|e| e.to_string())?;
    let mut issues = Vec::new();
    for row in rows {
        let msg = row.map_err(|e| e.to_string())?;
        if msg != "ok" {
            issues.push(msg);
        }
    }
    if !issues.is_empty() {
        return Err(format!("SQLite-integritet: {}", issues.join("; ")));
    }
    Ok(())
}

/// Validate a backup before allowing a restore request.
pub fn validate_backup(path: &Path) -> Result<(), String> {
    if !path.is_file() {
        return Err("Sikkerhetskopien finnes ikke".into());
    }

    let db = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY,
    ).map_err(|e| e.to_string())?;
    db.busy_timeout(std::time::Duration::from_secs(2))
        .map_err(|e| e.to_string())?;

    check_sqlite_integrity(&db)?;

    let fk_err: Option<String> = db
        .query_row("PRAGMA foreign_key_check", [], |row| row.get::<_, String>(0))
        .optional()
        .map_err(|e| format!("SQLite foreign_key_check feilet: {e}"))?;
    if let Some(table) = fk_err {
        return Err(format!("SQLite foreign_key_check feilet i tabell: {table}"));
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

    #[test]
    fn rejects_foreign_key_violations_and_propagates_fk_sql_errors() {
        // 1. Orphan foreign key row -> returns table violation error.
        let orphan_path = test_path();
        let db = Connection::open(&orphan_path).unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys = OFF;
             CREATE TABLE roots(id INTEGER PRIMARY KEY);
             CREATE TABLE files(id INTEGER PRIMARY KEY, root_id INTEGER NOT NULL REFERENCES roots(id));
             INSERT INTO files VALUES (1, 999);",
        )
        .unwrap();
        drop(db);
        let err = validate_backup(&orphan_path).unwrap_err();
        assert!(err.contains("files"), "expected FK table name in error, got: {err}");
        std::fs::remove_file(&orphan_path).unwrap();

        // 2. Dangling parent table in FK schema -> PRAGMA integrity_check returns 'ok',
        //    but PRAGMA foreign_key_check raises an SQL error ('no such table') which must propagate!
        let broken_fk_path = test_path();
        let db = Connection::open(&broken_fk_path).unwrap();
        db.execute_batch(
            "PRAGMA foreign_keys = OFF;
             CREATE TABLE child(id INTEGER PRIMARY KEY, parent_id INTEGER REFERENCES nonexistent_parent(id));
             INSERT INTO child VALUES (1, 42);",
        )
        .unwrap();
        drop(db);
        let err = validate_backup(&broken_fk_path).unwrap_err();
        assert!(
            err.contains("foreign_key_check"),
            "expected foreign_key_check SQL error propagation, got: {err}"
        );
        std::fs::remove_file(&broken_fk_path).unwrap();
    }
}


/// Returns whether a backup filename uses an approved prefix and has no path components.
pub(crate) fn is_allowed_backup_name(name: &str) -> bool {
    if !name.ends_with(".sqlite") || name.contains('/') || name.contains('\\') {
        return false;
    }
    for prefix in ["katalog-auto-", "katalog-manuell-", "katalog-foer-gjenoppretting-"] {
        if let Some(rest) = name.strip_prefix(prefix) {
            return rest.len() > ".sqlite".len();
        }
    }
    false
}

/// Categorize an approved backup filename for UI display.
pub(crate) fn backup_kind(name: &str) -> &'static str {
    if name.starts_with("katalog-manuell-") {
        "manual"
    } else if name.starts_with("katalog-foer-gjenoppretting-") {
        "safety"
    } else {
        "auto"
    }
}

/// Resolve a backup name only within the approved backup directory.
pub fn resolve_backup(
    backup_dir: &Path,
    name: &str,
) -> Result<std::path::PathBuf, String> {
    if !is_allowed_backup_name(name) {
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
    preserve_catalog_with_fault(source, destination, false)
}

fn preserve_catalog_with_fault(
 source: &Path,
 destination: &Path,
 fail_after_reservation: bool,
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
    src.busy_timeout(Duration::from_secs(2)).map_err(|e| e.to_string())?;

    // Reserve the destination atomically. Never overwrite an existing file.
    let reserved = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(destination)
        .map_err(|e| format!("Kunne ikke reservere sikkerhetskopi: {e}"))?;

    drop(reserved);

 // Test-only injection: simulate failure after an output file has been created.
 // Never enabled by the public preserve_catalog entry point.
 if fail_after_reservation {
     return Err(format!("Simulert kopieringsfeil; beholdt {} for manuell kontroll", destination.display()));
 }

    let mut dst = match Connection::open_with_flags(
        destination,
        OpenFlags::SQLITE_OPEN_READ_WRITE,
    ) {
        Ok(conn) => conn,
        Err(error) => {
            // Retain failed output for manual review; never delete a possible catalog copy.
            return Err(format!("Kunne ikke apne destinasjonen {}; beholdt for manuell kontroll: {error}", destination.display()));
        }
    };
    dst.busy_timeout(Duration::from_secs(2)).map_err(|e| e.to_string())?;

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
        // Standalone backups/prepared copies must not carry a WAL journal header.
        let _: String = dst.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        check_sqlite_integrity(&dst)?;

        Ok(())
    })();

    drop(dst);
    drop(src);
    if result.is_ok() {
        sync_parent_dir(destination)?;
    }

    result.map_err(|e| format!("Kopiering feilet; beholdt {} for manuell kontroll: {e}", destination.display()))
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
        return Err("Kilde og mål kan ikke være samme fil".into());
    }

    validate_backup(backup_path)?;

    preserve_catalog(backup_path, destination)?;

    if let Err(error) = validate_backup(destination) {
        // Retain invalid prepared output for manual review; do not delete.
        return Err(format!("Klargjort kopi {} feilet validering; beholdt for manuell kontroll: {error}", destination.display()));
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


/// Prepare a catalog replacement without modifying the active catalog.
/// Caller must ensure that the catalog is not in use.
pub fn prepare_catalog_swap(
    active: &Path,
    backup: &Path,
    safety: &Path,
    prepared: &Path,
) -> Result<(), String> {
    if active == backup
        || active == safety
        || active == prepared
        || backup == safety
        || backup == prepared
        || safety == prepared
    {
        return Err("Kilde- og målfilene må være forskjellige".into());
    }

    check_restore_sidecars(active)?;
    validate_backup(backup)?;

    preserve_catalog(active, safety)?;

    if let Err(error) = prepare_restored_catalog(backup, prepared) {
        return Err(format!(
            "Kunne ikke forberede gjenoppretting: {error}"
        ));
    }

    validate_backup(safety)?;
    validate_backup(prepared)?;

    Ok(())
}


#[cfg(test)]
mod swap_prepare_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn prepares_catalog_swap_safely() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-swap-prepare-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let active = root.join("katalog.sqlite");
        let backup = root.join("backup.sqlite");
        let safety = root.join("safety.sqlite");
        let prepared = root.join("prepared.sqlite");

        for (path, value) in [(&active, 99), (&backup, 42)] {
            let db = Connection::open(path).unwrap();
            db.execute_batch(&format!(
                "CREATE TABLE photos(id INTEGER);
                 INSERT INTO photos VALUES({value});"
            )).unwrap();
        }

        prepare_catalog_swap(
            &active, &backup, &safety, &prepared
        ).unwrap();

        for (path, expected) in [
            (&active, 99),
            (&backup, 42),
            (&safety, 99),
            (&prepared, 42),
        ] {
            let db = Connection::open(path).unwrap();
            let value: i64 = db.query_row(
                "SELECT id FROM photos",
                [],
                |row| row.get(0),
            ).unwrap();

            assert_eq!(value, expected);
        }

        // Existing safety backup must not be overwritten.
        assert!(
            prepare_catalog_swap(
                &active, &backup, &safety, &prepared
            ).is_err()
        );

        std::fs::remove_dir_all(root).unwrap();
    }
}


#[cfg(test)]
mod swap_failure_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn preserves_catalog_when_preparation_fails() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-swap-failure-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let active = root.join("katalog.sqlite");
        let backup = root.join("backup.sqlite");
        let safety = root.join("safety.sqlite");
        let prepared = root.join("prepared.sqlite");

        for (path, value) in [(&active, 99), (&backup, 42)] {
            let db = Connection::open(path).unwrap();
            db.execute_batch(&format!(
                "CREATE TABLE photos(id INTEGER);
                 INSERT INTO photos VALUES({value});"
            )).unwrap();
        }

        // Simulate a destination that already exists.
        std::fs::write(&prepared, b"existing destination").unwrap();

        assert!(
            prepare_catalog_swap(
                &active, &backup, &safety, &prepared
            ).is_err()
        );

        // The existing destination must remain untouched.
        assert_eq!(
            std::fs::read(&prepared).unwrap(),
            b"existing destination"
        );

        // The original catalog must remain unchanged.
        let db = Connection::open(&active).unwrap();
        let value: i64 = db.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(value, 99);
        drop(db);

        // The safety backup should remain available.
        assert!(safety.is_file());
        validate_backup(&safety).unwrap();

        std::fs::remove_dir_all(root).unwrap();
    }
}


/// State of a catalog restore operation.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RestorePhase {
    Prepared,
    Replacing,
    Completed,
    Failed,
}

impl RestorePhase {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Prepared => "prepared",
            Self::Replacing => "replacing",
            Self::Completed => "completed",
            Self::Failed => "failed",
        }
    }

    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "prepared" => Ok(Self::Prepared),
            "replacing" => Ok(Self::Replacing),
            "completed" => Ok(Self::Completed),
            "failed" => Ok(Self::Failed),
            _ => Err("Ukjent gjenopprettingstilstand".into()),
        }
    }
}


#[cfg(test)]
mod phase_tests {
    use super::*;

    #[test]
    fn restore_phase_roundtrip() {
        for phase in [
            RestorePhase::Prepared,
            RestorePhase::Replacing,
            RestorePhase::Completed,
            RestorePhase::Failed,
        ] {
            let text = phase.as_str();
            let parsed = RestorePhase::parse(text).unwrap();
            assert_eq!(parsed, phase);
        }

        assert!(RestorePhase::parse("unknown").is_err());
        assert!(RestorePhase::parse("").is_err());
    }
}


/// Create a restore state file without overwriting an existing one.
pub fn write_restore_phase(
    path: &Path,
    phase: RestorePhase,
) -> Result<(), String> {
    use std::io::Write;

    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(path)
        .map_err(|e| e.to_string())?;

    file.write_all(phase.as_str().as_bytes())
        .map_err(|e| e.to_string())?;

    file.sync_all().map_err(|e| e.to_string())?;

    Ok(())
}

/// Read and validate a restore state file.
pub fn read_restore_phase(path: &Path) -> Result<RestorePhase, String> {
    let content = std::fs::read_to_string(path)
        .map_err(|e| e.to_string())?;

    RestorePhase::parse(content.trim())
}


#[cfg(test)]
mod phase_file_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn restore_phase_file_roundtrip() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-phase-file-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let path = root.join("restore-state.txt");

        write_restore_phase(&path, RestorePhase::Prepared).unwrap();

        assert_eq!(
            read_restore_phase(&path).unwrap(),
            RestorePhase::Prepared
        );

        // An existing state file must not be overwritten.
        assert!(
            write_restore_phase(&path, RestorePhase::Replacing).is_err()
        );

        assert_eq!(
            read_restore_phase(&path).unwrap(),
            RestorePhase::Prepared
        );

        // Invalid state must be rejected.
        std::fs::write(&path, b"invalid").unwrap();
        assert!(read_restore_phase(&path).is_err());

        std::fs::remove_dir_all(root).unwrap();
    }
}


/// Update an existing restore state using a temporary file.
/// This does not guarantee durability across sudden power loss.
pub fn update_restore_phase(
    path: &Path,
    phase: RestorePhase,
) -> Result<(), String> {
    use std::io::Write;

    // Require an existing, valid state.
    let current = read_restore_phase(path)?;

    if current == phase {
        return Ok(());
    }

    let temporary = path.with_extension("state-tmp");

    let mut file = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temporary)
        .map_err(|e| e.to_string())?;

    let result = (|| -> Result<(), String> {
        file.write_all(phase.as_str().as_bytes())
            .map_err(|e| e.to_string())?;

        file.sync_all().map_err(|e| e.to_string())?;
        drop(file);

        std::fs::rename(&temporary, path)
            .map_err(|e| e.to_string())?;

        Ok(())
    })();

    if result.is_err() {
        let _ = std::fs::remove_file(&temporary);
    }

    result
}


#[cfg(test)]
mod phase_update_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn updates_restore_phase_safely() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-phase-update-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let path = root.join("restore-state.txt");

        write_restore_phase(&path, RestorePhase::Prepared).unwrap();

        update_restore_phase(&path, RestorePhase::Replacing).unwrap();

        assert_eq!(
            read_restore_phase(&path).unwrap(),
            RestorePhase::Replacing
        );

        assert!(!path.with_extension("state-tmp").exists());

        // A missing state file must not be created by an update.
        let missing = root.join("missing-state.txt");
        assert!(
            update_restore_phase(&missing, RestorePhase::Completed).is_err()
        );

        std::fs::remove_dir_all(root).unwrap();
    }
}


#[cfg(test)]
mod interrupted_phase_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn interrupted_phase_update_preserves_state() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-phase-interrupted-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let state = root.join("restore-state.txt");
        write_restore_phase(&state, RestorePhase::Prepared).unwrap();

        // Simulate a temporary file left by an interrupted update.
        let temporary = state.with_extension("state-tmp");
        std::fs::write(&temporary, b"replacing").unwrap();

        assert!(
            update_restore_phase(&state, RestorePhase::Replacing).is_err()
        );

        // Original state must remain intact.
        assert_eq!(
            read_restore_phase(&state).unwrap(),
            RestorePhase::Prepared
        );

        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod isolated_swap_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn swaps_and_rolls_back_disposable_catalog() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-isolated-swap-{}-{stamp}",
            std::process::id()
        ));
        std::fs::create_dir_all(&root).unwrap();

        let active = root.join("katalog.sqlite");
        let backup = root.join("backup.sqlite");
        let safety = root.join("safety.sqlite");
        let prepared = root.join("prepared.sqlite");

        // Create two disposable SQLite databases.
        for (path, value) in [(&active, 99), (&backup, 42)] {
            let db = Connection::open(path).unwrap();
            db.execute_batch(&format!(
                "CREATE TABLE photos(id INTEGER);
                 INSERT INTO photos VALUES({value});"
            )).unwrap();
            drop(db);
        }

        // Preserve the original and prepare the replacement.
        prepare_catalog_swap(
            &active, &backup, &safety, &prepared
        ).unwrap();

        assert!(validate_backup(&safety).is_ok());
        assert!(validate_backup(&prepared).is_ok());

        // Ensure no SQLite sidecars remain.
        check_restore_sidecars(&active).unwrap();
        check_restore_sidecars(&prepared).unwrap();

        // Replace only the disposable test catalog.
        std::fs::rename(&active, root.join("original.sqlite")).unwrap();
        std::fs::rename(&prepared, &active).unwrap();

        let restored = Connection::open(&active).unwrap();
        let value: i64 = restored.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(value, 42);
        drop(restored);

        // Roll back using the preserved safety database.
        std::fs::remove_file(&active).unwrap();

        let rollback = root.join("rollback.sqlite");
        prepare_restored_catalog(&safety, &rollback).unwrap();
        std::fs::rename(&rollback, &active).unwrap();

        let original = Connection::open(&active).unwrap();
        let value: i64 = original.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(value, 99);
        drop(original);

        // The original backup must remain untouched.
        assert!(validate_backup(&backup).is_ok());

        std::fs::remove_dir_all(root).unwrap();
    }
}


#[cfg(test)]
#[path = "backup_restore_safety_tests.rs"]
mod safety_tests;


#[cfg(test)]
#[path = "backup_restore_test_swap.rs"]
mod test_swap;


#[cfg(test)]
#[path = "backup_restore_fault_tests.rs"]
mod fault_tests;

#[cfg(test)]
#[path = "backup_restore_recovery_tests.rs"]
mod recovery_tests;

#[cfg(test)]
#[path = "backup_restore_e5_tests.rs"]
mod e5_tests;

#[cfg(test)]
mod e7_p3_failed_copy_retention_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn e7_p3_failed_copy_retains_reserved_file_and_source() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("kornrom-e7-p3-fault-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("source.sqlite");
        let destination = dir.join("failed-copy.sqlite");
        {
            let db = Connection::open(&source).unwrap();
            db.execute_batch("CREATE TABLE evidence(id INTEGER); INSERT INTO evidence VALUES(99);").unwrap();
        }
        let before = std::fs::read(&source).unwrap();
        let error = preserve_catalog_with_fault(&source, &destination, true).unwrap_err();
        assert!(error.contains("Simulert kopieringsfeil"));
        assert!(destination.exists(), "failed destination must be retained");
        assert_eq!(std::fs::read(&source).unwrap(), before);
        assert!(preserve_catalog(&source, &destination).is_err(), "retry must not overwrite existing destination");
        assert!(destination.exists());
        std::fs::remove_dir_all(dir).unwrap();
    }
}