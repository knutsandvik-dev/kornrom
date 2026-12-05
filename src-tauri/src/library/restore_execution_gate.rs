//! E7 P2: read-only restore execution gate.
//! No file replacement is performed or authorized by this module.

use super::backup_restore::{check_restore_sidecars, read_restore_phase, validate_backup, RestorePhase};
use super::startup_restore::RestorePaths;

#[derive(Debug, PartialEq, Eq)]
pub enum ExecutionAssessment {
    ReadyForIsolatedReview,
    ManualReview(String),
}

/// Inspect prepared state. Sidecar absence does NOT prove no open handles.
/// Callers must independently ensure a closed, disposable catalog.
pub fn assess_prepared(paths: &RestorePaths) -> ExecutionAssessment {
    let phase = match read_restore_phase(&paths.state) {
        Ok(value) => value,
        Err(error) => return ExecutionAssessment::ManualReview(format!("state: {error}")),
    };
    if phase != RestorePhase::Prepared {
        return ExecutionAssessment::ManualReview(format!("phase: {}", phase.as_str()));
    }
    if paths.request.exists() || paths.failed_request.exists() {
        return ExecutionAssessment::ManualReview("request or failed request still present".into());
    }
    for path in [&paths.active, &paths.original, &paths.prepared] {
        if let Err(error) = check_restore_sidecars(path) {
            return ExecutionAssessment::ManualReview(error);
        }
        if let Err(error) = validate_backup(path) {
            return ExecutionAssessment::ManualReview(format!("{}: {error}", path.display()));
        }
    }
    let moved = paths.active.with_file_name("katalog-restore-moved.sqlite");
    if moved.exists() || check_restore_sidecars(&moved).is_err() {
        return ExecutionAssessment::ManualReview("moved original or its sidecars already exist".into());
    }
    ExecutionAssessment::ReadyForIsolatedReview
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::backup_restore::{prepare_catalog_swap, write_restore_phase};
    use rusqlite::Connection;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Fixture { dir: PathBuf }
    impl Fixture {
        fn new() -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!("kornrom-p2-gate-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }
        fn paths(&self) -> RestorePaths { RestorePaths::in_dir(&self.dir) }
        fn database(&self, name: &str, value: i64) -> PathBuf {
            let path = self.dir.join(name);
            let db = Connection::open(&path).unwrap();
            db.execute_batch("CREATE TABLE photos(id INTEGER)").unwrap();
            db.execute("INSERT INTO photos VALUES (?1)", [value]).unwrap();
            path
        }
        fn prepared(&self) -> RestorePaths {
            let paths = self.paths();
            let backup = self.database("backup.sqlite", 42);
            self.database("katalog.sqlite", 99);
            prepare_catalog_swap(&paths.active, &backup, &paths.original, &paths.prepared).unwrap();
            write_restore_phase(&paths.state, RestorePhase::Prepared).unwrap();
            paths
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); } }

    #[test]
    fn e7_p2_prepared_gate_only_assesses_disposable_catalog() {
        let f = Fixture::new(); let p = f.prepared();
        assert_eq!(assess_prepared(&p), ExecutionAssessment::ReadyForIsolatedReview);
        let original: i64 = Connection::open(&p.active).unwrap().query_row("SELECT id FROM photos", [], |r| r.get(0)).unwrap();
        assert_eq!(original, 99);
    }
    #[test]
    fn e7_p2_gate_rejects_sidecar_without_replacement() {
        let f = Fixture::new(); let p = f.prepared();
        std::fs::write(f.dir.join("katalog.sqlite-wal"), b"marker").unwrap();
        assert!(matches!(assess_prepared(&p), ExecutionAssessment::ManualReview(_)));
        assert!(p.active.exists()); assert!(p.prepared.exists());
    }
    #[test]
    fn e7_p2_gate_rejects_existing_moved_original() {
        let f = Fixture::new(); let p = f.prepared();
        std::fs::write(f.dir.join("katalog-restore-moved.sqlite"), b"evidence").unwrap();
        assert!(matches!(assess_prepared(&p), ExecutionAssessment::ManualReview(_)));
        assert!(p.active.exists());
    }
    #[test]
    fn e7_p2_gate_rejects_invalid_prepared_database() {
        let f = Fixture::new(); let p = f.prepared();
        std::fs::write(&p.prepared, b"invalid").unwrap();
        assert!(matches!(assess_prepared(&p), ExecutionAssessment::ManualReview(_)));
        assert!(p.active.exists());
    }
}