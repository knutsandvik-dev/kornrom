//! E7 Complete: conservative recovery planning and diagnostics.
//! No production entry point. Never changes catalog files.
use std::path::{Path, PathBuf};
use super::backup_restore::{check_restore_sidecars, read_restore_phase, validate_backup, RestorePhase};

#[derive(Debug, PartialEq, Eq)]
pub enum RecoveryAction {
    NoAction,
    PreparedForReview,
    InterruptedNeedsReview,
    CompletedNeedsVerification,
    ManualReview(String),
}

#[derive(Debug)]
pub struct RecoverySnapshot {
    pub phase: Option<RestorePhase>,
    pub active_valid: bool,
    pub prepared_valid: bool,
    pub original_valid: bool,
    pub safety_valid: bool,
    pub sidecars_present: bool,
    pub request_present: bool,
}

pub struct RecoveryPaths {
    pub state: PathBuf,
    pub request: PathBuf,
    pub active: PathBuf,
    pub prepared: PathBuf,
    pub original: PathBuf,
    pub safety: PathBuf,
}
impl RecoveryPaths {
    pub fn in_dir(root: &Path) -> Self {
        Self {
            state: root.join("catalog-restore-state.txt"),
            request: root.join("pending-catalog-restore.txt"),
            active: root.join("katalog.sqlite"),
            prepared: root.join("katalog-restore-prepared.sqlite"),
            original: root.join("katalog-restore-original.sqlite"),
            safety: root.join("katalog-restore-safety.sqlite"),
        }
    }
}

pub fn inspect(paths: &RecoveryPaths) -> Result<RecoverySnapshot, String> {
    let phase = if paths.state.exists() { Some(read_restore_phase(&paths.state)?) } else { None };
    let sidecars_present = [&paths.active, &paths.prepared, &paths.original, &paths.safety]
        .iter().any(|p| check_restore_sidecars(p).is_err());
    Ok(RecoverySnapshot {
        phase,
        active_valid: validate_backup(&paths.active).is_ok(),
        prepared_valid: validate_backup(&paths.prepared).is_ok(),
        original_valid: validate_backup(&paths.original).is_ok(),
        safety_valid: validate_backup(&paths.safety).is_ok(),
        sidecars_present,
        request_present: paths.request.exists(),
    })
}

pub fn recommend(snapshot: &RecoverySnapshot) -> RecoveryAction {
    if snapshot.sidecars_present {
        return RecoveryAction::ManualReview("SQLite sidecar present; do not replace files".into());
    }
    match snapshot.phase {
        None if !snapshot.request_present => RecoveryAction::NoAction,
        None => RecoveryAction::ManualReview("Pending request requires normal preparation".into()),
        Some(RestorePhase::Prepared) if snapshot.active_valid && snapshot.prepared_valid
            && snapshot.original_valid => RecoveryAction::PreparedForReview,
        Some(RestorePhase::Replacing) => RecoveryAction::InterruptedNeedsReview,
        Some(RestorePhase::Completed) if snapshot.active_valid => RecoveryAction::CompletedNeedsVerification,
        _ => RecoveryAction::ManualReview("Inconsistent state or invalid catalog".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use super::super::backup_restore::write_restore_phase;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};
    struct Fixture { root: PathBuf }
    impl Fixture {
        fn new() -> Self {
            let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let root = std::env::temp_dir().join(format!("kornrom-e7-recovery-{}-{n}", std::process::id()));
            std::fs::create_dir_all(&root).unwrap(); Self { root }
        }
        fn paths(&self) -> RecoveryPaths { RecoveryPaths::in_dir(&self.root) }
        fn db(&self, path: &Path) {
            let c = Connection::open(path).unwrap();
            c.execute_batch("CREATE TABLE photos(id INTEGER); INSERT INTO photos VALUES (1);").unwrap();
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); } }
    #[test]
    fn e7_recovery_empty_directory_is_no_action() {
        let f = Fixture::new();
        let s = inspect(&f.paths()).unwrap();
        assert_eq!(recommend(&s), RecoveryAction::NoAction);
    }
    #[test]
    fn e7_recovery_pending_request_requires_review() {
        let f = Fixture::new(); let p = f.paths();
        std::fs::write(&p.request, b"backup.sqlite").unwrap();
        assert!(matches!(recommend(&inspect(&p).unwrap()), RecoveryAction::ManualReview(_)));
        assert!(p.request.exists());
    }
    #[test]
    fn e7_recovery_prepared_requires_three_valid_databases() {
        let f = Fixture::new(); let p = f.paths();
        for path in [&p.active, &p.prepared, &p.original] { f.db(path); }
        write_restore_phase(&p.state, RestorePhase::Prepared).unwrap();
        assert_eq!(recommend(&inspect(&p).unwrap()), RecoveryAction::PreparedForReview);
        std::fs::write(&p.prepared, b"corrupt").unwrap();
        assert!(matches!(recommend(&inspect(&p).unwrap()), RecoveryAction::ManualReview(_)));
    }
    #[test]
    fn e7_recovery_interrupted_never_auto_recovers() {
        let f = Fixture::new(); let p = f.paths();
        f.db(&p.original);
        write_restore_phase(&p.state, RestorePhase::Replacing).unwrap();
        assert_eq!(recommend(&inspect(&p).unwrap()), RecoveryAction::InterruptedNeedsReview);
        assert!(!p.active.exists()); assert!(p.original.exists());
    }
    #[test]
    fn e7_recovery_completed_requires_valid_active() {
        let f = Fixture::new(); let p = f.paths();
        f.db(&p.active);
        write_restore_phase(&p.state, RestorePhase::Completed).unwrap();
        assert_eq!(recommend(&inspect(&p).unwrap()), RecoveryAction::CompletedNeedsVerification);
    }
    #[test]
    fn e7_recovery_sidecar_blocks_even_completed() {
        let f = Fixture::new(); let p = f.paths();
        f.db(&p.active);
        write_restore_phase(&p.state, RestorePhase::Completed).unwrap();
        std::fs::write(f.root.join("katalog.sqlite-wal"), b"marker").unwrap();
        assert!(matches!(recommend(&inspect(&p).unwrap()), RecoveryAction::ManualReview(_)));
    }
    #[test]
    fn e7_recovery_corrupt_state_reports_error() {
        let f = Fixture::new(); let p = f.paths();
        std::fs::write(&p.state, b"invalid").unwrap();
        assert!(inspect(&p).is_err());
    }
}

#[cfg(test)]
mod e7_p2_recovery_controller_tests {
    use super::*;
    use super::super::backup_restore::write_restore_phase;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Lab { dir: PathBuf }
    impl Lab {
        fn new() -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!("kornrom-p2-recovery-controller-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }
        fn paths(&self) -> RecoveryPaths { RecoveryPaths::in_dir(&self.dir) }
        fn db(&self, path: &Path) {
            let conn = Connection::open(path).unwrap();
            conn.execute_batch("CREATE TABLE evidence (id INTEGER); INSERT INTO evidence VALUES (7);").unwrap();
        }
    }
    impl Drop for Lab { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); } }

    #[test]
    fn e7_p2_recovery_controller_interrupted_requires_review() {
        let lab = Lab::new(); let p = lab.paths();
        lab.db(&p.original); lab.db(&p.safety); lab.db(&p.prepared);
        write_restore_phase(&p.state, RestorePhase::Replacing).unwrap();
        let before = std::fs::read(&p.original).unwrap();
        let snapshot = inspect(&p).unwrap();
        assert!(!snapshot.active_valid);
        assert_eq!(recommend(&snapshot), RecoveryAction::InterruptedNeedsReview);
        assert!(!p.active.exists());
        assert_eq!(std::fs::read(&p.original).unwrap(), before);
    }

    #[test]
    fn e7_p2_recovery_controller_sidecar_blocks_interrupted() {
        let lab = Lab::new(); let p = lab.paths();
        lab.db(&p.original); lab.db(&p.safety);
        write_restore_phase(&p.state, RestorePhase::Replacing).unwrap();
        std::fs::write(lab.dir.join("katalog-restore-original.sqlite-wal"), b"evidence").unwrap();
        let snapshot = inspect(&p).unwrap();
        assert!(snapshot.sidecars_present);
        assert!(matches!(recommend(&snapshot), RecoveryAction::ManualReview(_)));
        assert!(!p.active.exists());
    }

    #[test]
    fn e7_p2_recovery_controller_completed_requires_verification() {
        let lab = Lab::new(); let p = lab.paths();
        lab.db(&p.active);
        write_restore_phase(&p.state, RestorePhase::Completed).unwrap();
        let snapshot = inspect(&p).unwrap();
        assert_eq!(recommend(&snapshot), RecoveryAction::CompletedNeedsVerification);
        assert!(p.active.exists());
    }
}