//! Read-only diagnostics for catalog restore operations.

use std::path::Path;
use super::backup_restore::{read_restore_phase, validate_backup, RestorePhase};

#[derive(Debug)]
pub struct RestoreDiagnostics {
    pub phase: Option<RestorePhase>,
    pub active_valid: bool,
    pub backup_valid: bool,
    pub prepared_valid: bool,
    pub sidecars_present: bool,
}

pub fn inspect_restore(
    state_file: &Path,
    active: &Path,
    backup: &Path,
    prepared: &Path,
) -> RestoreDiagnostics {
    let phase = read_restore_phase(state_file).ok();

    let sidecars_present = ["-wal", "-shm", "-journal"]
        .iter()
        .any(|suffix| {
            std::path::PathBuf::from(
                format!("{}{}", active.display(), suffix)
            ).exists()
        });

    RestoreDiagnostics {
        phase,
        active_valid: validate_backup(active).is_ok(),
        backup_valid: validate_backup(backup).is_ok(),
        prepared_valid: validate_backup(prepared).is_ok(),
        sidecars_present,
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn diagnoses_restore_files() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-diagnostics-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let state = root.join("restore-state.txt");
        let active = root.join("katalog.sqlite");
        let backup = root.join("backup.sqlite");
        let prepared = root.join("prepared.sqlite");

        std::fs::write(&state, b"prepared").unwrap();

        for path in [&active, &backup, &prepared] {
            let db = Connection::open(path).unwrap();
            db.execute_batch("CREATE TABLE photos(id INTEGER);").unwrap();
        }

        let result = inspect_restore(
            &state, &active, &backup, &prepared
        );

        assert_eq!(result.phase, Some(RestorePhase::Prepared));
        assert!(result.active_valid);
        assert!(result.backup_valid);
        assert!(result.prepared_valid);
        assert!(!result.sidecars_present);

        // Simulate a corrupt prepared database.
        std::fs::write(&prepared, b"invalid sqlite").unwrap();

        let result = inspect_restore(
            &state, &active, &backup, &prepared
        );

        assert!(!result.prepared_valid);
        assert!(result.active_valid);

        // Simulate an existing WAL sidecar.
        let wal = root.join("katalog.sqlite-wal");
        std::fs::write(&wal, b"test").unwrap();

        let result = inspect_restore(
            &state, &active, &backup, &prepared
        );

        assert!(result.sidecars_present);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn missing_restore_files_are_reported() {
        let root = std::env::temp_dir().join(format!(
            "kornrom-diagnostics-missing-{}",
            std::process::id()
        ));

        let result = inspect_restore(
            &root.join("state.txt"),
            &root.join("active.sqlite"),
            &root.join("backup.sqlite"),
            &root.join("prepared.sqlite"),
        );

        assert!(result.phase.is_none());
        assert!(!result.active_valid);
        assert!(!result.backup_valid);
        assert!(!result.prepared_valid);
    }
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DatabaseStatus {
    Valid,
    Missing,
    Corrupt,
    Error(String),
}

pub fn inspect_database(path: &Path) -> DatabaseStatus {
    if !path.exists() {
        return DatabaseStatus::Missing;
    }

    if !path.is_file() {
        return DatabaseStatus::Error(
            "Stien peker ikke til en databasefil".into()
        );
    }

    match validate_backup(path) {
        Ok(()) => DatabaseStatus::Valid,
        Err(error) => {
            if error.contains("not a database")
                || error.contains("malformed")
                || error.contains("SQLite-integritet")
            {
                DatabaseStatus::Corrupt
            } else {
                DatabaseStatus::Error(error)
            }
        }
    }
}


#[cfg(test)]
mod status_tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn classifies_database_status() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-status-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let valid = root.join("valid.sqlite");
        let corrupt = root.join("corrupt.sqlite");
        let missing = root.join("missing.sqlite");

        let db = Connection::open(&valid).unwrap();
        db.execute_batch("CREATE TABLE photos(id INTEGER);").unwrap();
        drop(db);

        std::fs::write(&corrupt, b"not a sqlite database").unwrap();

        assert_eq!(inspect_database(&valid), DatabaseStatus::Valid);
        assert_eq!(inspect_database(&missing), DatabaseStatus::Missing);
        assert_eq!(inspect_database(&corrupt), DatabaseStatus::Corrupt);

        std::fs::remove_dir_all(root).unwrap();
    }
}


#[cfg(test)]
mod directory_status_tests {
    use super::*;

    #[test]
    fn handles_directory_instead_of_database() {
        let root = std::env::temp_dir();

        assert!(matches!(
            inspect_database(&root),
            DatabaseStatus::Error(_)
        ));
    }
}
