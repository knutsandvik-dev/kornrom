//! E7 restore engine stage 1. NOT connected to startup or Tauri.
//! The caller must ensure an isolated, closed, disposable catalog directory.
//! This implementation retains both the pre-swap safety copy and moved original.
use std::path::Path;
use super::backup_restore::{
    check_restore_sidecars, read_restore_phase, sync_parent_dir, update_restore_phase,
    validate_backup, RestorePhase,
};

#[derive(Debug, PartialEq, Eq)]
pub enum SwapOutcome { Completed, RolledBack }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fault { None, AfterMove }

/// Perform a staged swap only on a prepared, closed catalog.
/// This is not wired to any production entry point.
/// Never delete or overwrite existing destination files.
fn staged_swap(state: &Path, active: &Path, prepared: &Path, moved: &Path, safety: &Path,
               fault: Fault) -> Result<SwapOutcome, String> {
    let paths = [state, active, prepared, moved, safety];
    for i in 0..paths.len() {
        for j in (i + 1)..paths.len() {
            if paths[i] == paths[j] { return Err("duplicate restore paths".into()); }
        }
    }
    if read_restore_phase(state)? != RestorePhase::Prepared {
        return Err("restore phase is not Prepared".into());
    }
    if moved.exists() { return Err("moved original already exists".into()); }
    for path in [active, prepared, moved, safety] { check_restore_sidecars(path)?; }
    validate_backup(active)?;
    validate_backup(prepared)?;
    validate_backup(safety)?;
    // Safety must already be a valid, independent copy.
    // Do not remove it even when rollback succeeds.
    update_restore_phase(state, RestorePhase::Replacing)?;
    sync_parent_dir(state)?;
    if let Err(e) = std::fs::rename(active, moved) {
        // The active database was not moved; retain Replacing for manual review.
        return Err(format!("moving original failed: {e}"));
    }
    sync_parent_dir(moved)?;
    if fault == Fault::AfterMove {
        // Simulated interruption: preserve moved original and prepared copy.
        return Err("injected interruption after original moved".into());
    }
    if let Err(e) = std::fs::rename(prepared, active) {
        let rollback = std::fs::rename(moved, active);
        if rollback.is_ok() {
            let _ = sync_parent_dir(active);
            let _ = update_restore_phase(state, RestorePhase::Failed);
            let _ = sync_parent_dir(state);
        }
        return Err(format!("replacement failed: {e}; rollback result: {rollback:?}"));
    }
    sync_parent_dir(active)?;
    if let Err(e) = validate_backup(active) {
        // Do not attempt to delete a potentially important database; mark Failed for review.
        let _ = update_restore_phase(state, RestorePhase::Failed);
        let _ = sync_parent_dir(state);
        return Err(format!("new active catalog failed validation: {e}; manual review required"));
    }
    update_restore_phase(state, RestorePhase::Completed)?;
    sync_parent_dir(state)?;
    Ok(SwapOutcome::Completed)
}

/// Recover a missing active catalog after an interrupted swap.
/// Isolated closed test directories only. NOT called by application startup.
/// Preserve the moved original and independent safety copy for investigation.
fn recover_interrupted(state: &Path, active: &Path, moved: &Path, safety: &Path) -> Result<(), String> {
    let paths = [state, active, moved, safety];
    for i in 0..paths.len() {
        for j in (i + 1)..paths.len() {
            if paths[i] == paths[j] { return Err("duplicate restore paths".into()); }
        }
    }
    if read_restore_phase(state)? != RestorePhase::Replacing {
        return Err("restore phase is not Replacing".into());
    }
    if active.exists() { return Err("active catalog already exists".into()); }
    for path in [active, moved, safety] { check_restore_sidecars(path)?; }
    validate_backup(moved)?;
    validate_backup(safety)?;
    // Write into a unique temporary file, verify, then publish atomically without overwriting.
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let file_name = active.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "katalog".into());
    let tmp = active.with_file_name(format!(".{file_name}.recover-{}-{seq}.tmp", std::process::id()));
    let result = (|| -> Result<(), String> {
        let source = rusqlite::Connection::open_with_flags(
            moved, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY,
        ).map_err(|e| e.to_string())?;
        source.busy_timeout(std::time::Duration::from_secs(2)).map_err(|e| e.to_string())?;
        let mut destination = rusqlite::Connection::open(&tmp).map_err(|e| e.to_string())?;
        destination.busy_timeout(std::time::Duration::from_secs(2)).map_err(|e| e.to_string())?;
        {
            let backup = rusqlite::backup::Backup::new(&source, &mut destination)
                .map_err(|e| e.to_string())?;
            backup.run_to_completion(100, std::time::Duration::from_millis(10), None)
                .map_err(|e| e.to_string())?;
        }
        let _: String = destination.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        super::backup_restore::check_sqlite_integrity(&destination)?;
        drop(destination);
        drop(source);
        std::fs::File::open(&tmp).and_then(|f| f.sync_all()).map_err(|e| e.to_string())?;
        validate_backup(&tmp)?;
        match std::fs::hard_link(&tmp, active) {
            Ok(()) => { let _ = std::fs::remove_file(&tmp); }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                return Err("active catalog appeared during recovery".into());
            }
            Err(_) => {
                if active.exists() { return Err("active catalog appeared during recovery".into()); }
                std::fs::rename(&tmp, active).map_err(|e| e.to_string())?;
            }
        }
        sync_parent_dir(active)?;
        Ok(())
    })();
    if result.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    result?;
    validate_backup(active)?;
    update_restore_phase(state, RestorePhase::Failed)?;
    sync_parent_dir(state)?;
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    use super::super::backup_restore::{prepare_catalog_swap, write_restore_phase};
    use rusqlite::Connection;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};
    struct Fixture { root: PathBuf }
    impl Fixture {
        fn new() -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let root = std::env::temp_dir().join(format!("kornrom-stage1-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&root).unwrap(); Self { root }
        }
        fn path(&self, n: &str) -> PathBuf { self.root.join(n) }
        fn db(&self, n: &str, v: i64) -> PathBuf {
            let path = self.path(n); let db = Connection::open(&path).unwrap();
            db.execute_batch("CREATE TABLE photos(id INTEGER)").unwrap();
            db.execute("INSERT INTO photos VALUES (?1)", [v]).unwrap(); path
        }
        fn setup(&self) -> (PathBuf, PathBuf, PathBuf, PathBuf, PathBuf) {
            let active = self.db("active.sqlite", 99);
            let backup = self.db("backup.sqlite", 42);
            let safety = self.path("safety.sqlite");
            let prepared = self.path("prepared.sqlite");
            prepare_catalog_swap(&active, &backup, &safety, &prepared).unwrap();
            let state = self.path("state.txt");
            write_restore_phase(&state, RestorePhase::Prepared).unwrap();
            (state, active, prepared, self.path("moved.sqlite"), safety)
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); } }
    fn value(p: &Path) -> i64 {
        let db = Connection::open(p).unwrap();
        db.query_row("SELECT id FROM photos", [], |r| r.get(0)).unwrap()
    }
    #[test]
    fn e7_phase6_recovers_missing_active_and_preserves_evidence() {
        let f = Fixture::new(); let (s,a,p,m,safety) = f.setup();
        assert!(staged_swap(&s,&a,&p,&m,&safety,Fault::AfterMove).is_err());
        recover_interrupted(&s,&a,&m,&safety).unwrap();
        assert_eq!(value(&a),99); assert_eq!(value(&m),99);
        assert_eq!(value(&safety),99); assert_eq!(value(&p),42);
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Failed);
    }
    #[test]
    fn e7_phase6_refuses_to_overwrite_active() {
        let f = Fixture::new(); let (s,a,_p,m,safety) = f.setup();
        update_restore_phase(&s,RestorePhase::Replacing).unwrap();
        assert!(recover_interrupted(&s,&a,&m,&safety).is_err());
        assert_eq!(value(&a),99);
    }
    #[test]
    fn e7_phase6_rejects_wrong_phase() {
        let f = Fixture::new(); let (s,a,_p,m,safety) = f.setup();
        assert!(recover_interrupted(&s,&a,&m,&safety).is_err());
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Prepared);
    }
    #[test]
    fn e7_phase6_rejects_sidecar_before_recovery() {
        let f = Fixture::new(); let (s,a,p,m,safety) = f.setup();
        assert!(staged_swap(&s,&a,&p,&m,&safety,Fault::AfterMove).is_err());
        std::fs::write(f.path("moved.sqlite-wal"),b"marker").unwrap();
        assert!(recover_interrupted(&s,&a,&m,&safety).is_err());
        assert!(!a.exists());
    }
    #[test]
    fn e7_phase6_rejects_corrupt_moved_original() {
        let f = Fixture::new(); let (s,a,p,m,safety) = f.setup();
        assert!(staged_swap(&s,&a,&p,&m,&safety,Fault::AfterMove).is_err());
        std::fs::write(&m,b"corrupt").unwrap();
        assert!(recover_interrupted(&s,&a,&m,&safety).is_err());
        assert!(!a.exists());
    }    #[test]
    fn e7_stage1_success_keeps_original_and_safety() {
        let f = Fixture::new(); let (s,a,p,m,safety) = f.setup();
        assert_eq!(staged_swap(&s,&a,&p,&m,&safety,Fault::None).unwrap(), SwapOutcome::Completed);
        assert_eq!(value(&a),42); assert_eq!(value(&m),99); assert_eq!(value(&safety),99);
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Completed);
    }
    #[test]
    fn e7_stage1_interruption_keeps_both_copies() {
        let f = Fixture::new(); let (s,a,p,m,safety) = f.setup();
        assert!(staged_swap(&s,&a,&p,&m,&safety,Fault::AfterMove).is_err());
        assert!(!a.exists()); assert_eq!(value(&m),99);
        assert_eq!(value(&p),42); assert_eq!(value(&safety),99);
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Replacing);
    }
    #[test]
    fn e7_stage1_existing_destination_is_never_overwritten() {
        let f = Fixture::new(); let (s,a,p,m,safety) = f.setup();
        std::fs::write(&m,b"existing").unwrap();
        assert!(staged_swap(&s,&a,&p,&m,&safety,Fault::None).is_err());
        assert_eq!(std::fs::read(&m).unwrap(),b"existing");
        assert_eq!(value(&a),99);
    }
    #[test]
    fn e7_stage1_sidecar_blocks_before_move() {
        let f = Fixture::new(); let (s,a,p,m,safety) = f.setup();
        std::fs::write(f.path("active.sqlite-wal"),b"marker").unwrap();
        assert!(staged_swap(&s,&a,&p,&m,&safety,Fault::None).is_err());
        assert_eq!(value(&a),99);
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Prepared);
    }
}
#[cfg(test)]
mod e7_p2_isolated_controller_tests {
    use super::*;
    use super::super::restore_execution_gate::{assess_prepared, ExecutionAssessment};
    use super::super::startup_restore::RestorePaths;
    use super::super::backup_restore::{prepare_catalog_swap, write_restore_phase};
    use rusqlite::Connection;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Lab { dir: PathBuf }
    impl Lab {
        fn new() -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!("kornrom-e7-p2-controller-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }
        fn db(&self, name: &str, value: i64) -> PathBuf {
            let path = self.dir.join(name);
            let conn = Connection::open(&path).unwrap();
            conn.execute_batch("CREATE TABLE entries(value INTEGER)").unwrap();
            conn.execute("INSERT INTO entries VALUES (?1)", [value]).unwrap();
            path
        }
        fn prepared(&self) -> RestorePaths {
            let p = RestorePaths::in_dir(&self.dir);
            let backup = self.db("backup.sqlite", 22);
            self.db("katalog.sqlite", 11);
            prepare_catalog_swap(&p.active, &backup, &p.original, &p.prepared).unwrap();
            write_restore_phase(&p.state, RestorePhase::Prepared).unwrap();
            p
        }
        fn read(path: &Path) -> i64 {
            let conn = Connection::open_with_flags(path, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
            conn.query_row("SELECT value FROM entries", [], |r| r.get(0)).unwrap()
        }
    }
    impl Drop for Lab { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); } }

    // Test-only execution controller: require gate before real staged_swap.
    fn execute_lab(p: &RestorePaths, fault: Fault) -> Result<SwapOutcome, String> {
        if assess_prepared(p) != ExecutionAssessment::ReadyForIsolatedReview {
            return Err("restore execution gate refused isolated swap".into());
        }
        let moved = p.active.with_file_name("katalog-restore-moved.sqlite");
        staged_swap(&p.state, &p.active, &p.prepared, &moved, &p.original, fault)
    }

    #[test]
    fn e7_p2_isolated_controller_success_preserves_original() {
        let lab = Lab::new(); let p = lab.prepared();
        assert_eq!(execute_lab(&p, Fault::None).unwrap(), SwapOutcome::Completed);
        assert_eq!(Lab::read(&p.active), 22);
        assert_eq!(Lab::read(&p.original), 11);
        assert_eq!(Lab::read(&p.active.with_file_name("katalog-restore-moved.sqlite")), 11);
    }

    #[test]
    fn e7_p2_isolated_controller_interruption_preserves_evidence() {
        let lab = Lab::new(); let p = lab.prepared();
        assert!(execute_lab(&p, Fault::AfterMove).is_err());
        assert!(!p.active.exists());
        assert_eq!(Lab::read(&p.original), 11);
        assert_eq!(Lab::read(&p.prepared), 22);
        assert_eq!(Lab::read(&p.active.with_file_name("katalog-restore-moved.sqlite")), 11);
    }

    #[test]
    fn e7_p2_isolated_controller_refuses_sidecar_without_change() {
        let lab = Lab::new(); let p = lab.prepared();
        std::fs::write(lab.dir.join("katalog.sqlite-wal"), b"marker").unwrap();
        assert!(execute_lab(&p, Fault::None).is_err());
        assert_eq!(Lab::read(&p.active), 11);
        assert_eq!(Lab::read(&p.prepared), 22);
    }

    #[test]
    fn e7_p2_integrated_startup_prepare_to_swap() {
        let lab = Lab::new();
        let p = RestorePaths::in_dir(&lab.dir);
        let backup = lab.db("katalog-auto-test.sqlite", 22);
        lab.db("katalog.sqlite", 11);
        std::fs::write(&p.request, backup.to_string_lossy().as_bytes()).unwrap();
        assert!(matches!(super::super::startup_restore::startup_decision(&p),
            super::super::startup_restore::StartupDecision::Queued(_)));
        super::super::startup_restore::prepare_queued(&p, &backup).unwrap();
        assert_eq!(Lab::read(&p.active), 11);
        assert!(!p.request.exists());
        assert_eq!(assess_prepared(&p), ExecutionAssessment::ReadyForIsolatedReview);
        assert_eq!(execute_lab(&p, Fault::None).unwrap(), SwapOutcome::Completed);
        assert_eq!(Lab::read(&p.active), 22);
        assert_eq!(Lab::read(&p.original), 11);
        assert_eq!(Lab::read(&p.active.with_file_name("katalog-restore-moved.sqlite")), 11);
        assert_eq!(read_restore_phase(&p.state).unwrap(), RestorePhase::Completed);
    }

    #[test]
    fn e7_p2_integrated_startup_interruption_recovery_requires_review() {
        let lab = Lab::new();
        let p = RestorePaths::in_dir(&lab.dir);
        let backup = lab.db("katalog-auto-test.sqlite", 22);
        lab.db("katalog.sqlite", 11);
        std::fs::write(&p.request, backup.to_string_lossy().as_bytes()).unwrap();
        super::super::startup_restore::prepare_queued(&p, &backup).unwrap();
        assert!(execute_lab(&p, Fault::AfterMove).is_err());
        assert!(!p.active.exists());
        let moved = p.active.with_file_name("katalog-restore-moved.sqlite");
        recover_interrupted(&p.state, &p.active, &moved, &p.original).unwrap();
        assert_eq!(Lab::read(&p.active), 11);
        assert_eq!(Lab::read(&p.original), 11);
        assert_eq!(Lab::read(&moved), 11);
        assert_eq!(Lab::read(&p.prepared), 22);
        assert_eq!(read_restore_phase(&p.state).unwrap(), RestorePhase::Failed);
        assert!(matches!(super::super::startup_restore::startup_decision(&p),
            super::super::startup_restore::StartupDecision::ManualReview(_)));
    }
}