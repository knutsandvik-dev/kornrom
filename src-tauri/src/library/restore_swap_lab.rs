//! E7-5..9: isolated restore replacement laboratory.
//! Deliberately NOT called from application startup or exposed to Tauri.
//! Never invoke with a real Kornrom data directory.
use std::path::Path;
#[cfg(test)]
use std::path::PathBuf;
use super::backup_restore::{
    check_restore_sidecars, read_restore_phase,
    validate_backup, RestorePhase,
};
#[cfg(test)]
use super::backup_restore::update_restore_phase;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LabFault { None, AfterOriginalMoved, RollbackBlocked }

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LabAssessment { Ready, Interrupted, Completed, ManualReview }

pub fn lab_assess(state: &Path, active: &Path, prepared: &Path, moved: &Path) -> LabAssessment {
    let phase = match read_restore_phase(state) { Ok(p) => p, Err(_) => return LabAssessment::ManualReview };
    for path in [active, prepared, moved] {
        if check_restore_sidecars(path).is_err() { return LabAssessment::ManualReview; }
    }
    match phase {
        RestorePhase::Prepared if validate_backup(active).is_ok() && validate_backup(prepared).is_ok()
            && !moved.exists() => LabAssessment::Ready,
        RestorePhase::Replacing => LabAssessment::Interrupted,
        RestorePhase::Completed if validate_backup(active).is_ok() => LabAssessment::Completed,
        _ => LabAssessment::ManualReview,
    }
}

/// Only for disposable test files. The original safety copy is separate and untouched.
/// On failure, no files are automatically removed; all evidence is retained.
#[cfg(test)]
fn lab_swap(state: &Path, active: &Path, prepared: &Path, moved: &Path, fault: LabFault) -> Result<(), String> {
    if active == prepared || active == moved || prepared == moved { return Err("duplicate paths".into()); }
    if moved.exists() { return Err("moved destination exists".into()); }
    if read_restore_phase(state)? != RestorePhase::Prepared { return Err("not prepared".into()); }
    for path in [active, prepared, moved] { check_restore_sidecars(path)?; }
    validate_backup(active)?;
    validate_backup(prepared)?;
    update_restore_phase(state, RestorePhase::Replacing)?;
    std::fs::rename(active, moved).map_err(|e| e.to_string())?;
    if fault == LabFault::RollbackBlocked {
        return Err("injected rollback-blocked fault; original preserved at moved path".into());
    }
    if fault == LabFault::AfterOriginalMoved {
        std::fs::rename(moved, active).map_err(|e| format!("rollback failed: {e}"))?;
        update_restore_phase(state, RestorePhase::Failed)?;
        return Err("injected failure; rollback succeeded".into());
    }
    if let Err(e) = std::fs::rename(prepared, active) {
        let rollback = std::fs::rename(moved, active);
        return Err(format!("replacement failed: {e}; rollback: {rollback:?}"));
    }
    // Retain moved original and state for investigation if validation fails.
    validate_backup(active)?;
    update_restore_phase(state, RestorePhase::Completed)?;
    Ok(())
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
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let root = std::env::temp_dir().join(format!("kornrom-e7-lab-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&root).unwrap();
            Self { root }
        }
        fn path(&self, name: &str) -> PathBuf { self.root.join(name) }
        fn setup(&self) -> (PathBuf, PathBuf, PathBuf, PathBuf) {
            let state = self.path("state.txt");
            let active = self.path("active.sqlite");
            let prepared = self.path("prepared.sqlite");
            let moved = self.path("moved.sqlite");
            for (path, id) in [(&active, 99), (&prepared, 42)] {
                let db = Connection::open(path).unwrap();
                db.execute_batch("CREATE TABLE photos(id INTEGER)").unwrap();
                db.execute("INSERT INTO photos VALUES (?1)", [id]).unwrap();
            }
            write_restore_phase(&state, RestorePhase::Prepared).unwrap();
            (state, active, prepared, moved)
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); } }
    fn id(path: &Path) -> i64 {
        let db = Connection::open(path).unwrap();
        db.query_row("SELECT id FROM photos", [], |r| r.get(0)).unwrap()
    }
    #[test]
    fn e7_lab_normal_swap_and_phase() {
        let f = Fixture::new(); let (s,a,p,m) = f.setup();
        assert_eq!(lab_assess(&s,&a,&p,&m), LabAssessment::Ready);
        lab_swap(&s,&a,&p,&m,LabFault::None).unwrap();
        assert_eq!(id(&a),42); assert_eq!(id(&m),99);
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Completed);
        assert_eq!(lab_assess(&s,&a,&p,&m), LabAssessment::Completed);
    }
    #[test]
    fn e7_lab_rollback_after_injected_failure() {
        let f = Fixture::new(); let (s,a,p,m) = f.setup();
        assert!(lab_swap(&s,&a,&p,&m,LabFault::AfterOriginalMoved).is_err());
        assert_eq!(id(&a),99); assert_eq!(id(&p),42);
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Failed);
        assert_eq!(lab_assess(&s,&a,&p,&m),LabAssessment::ManualReview);
    }
    #[test]
    fn e7_lab_interrupted_preserves_original() {
        let f = Fixture::new(); let (s,a,p,m) = f.setup();
        assert!(lab_swap(&s,&a,&p,&m,LabFault::RollbackBlocked).is_err());
        assert!(!a.exists()); assert_eq!(id(&m),99); assert_eq!(id(&p),42);
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Replacing);
        assert_eq!(lab_assess(&s,&a,&p,&m),LabAssessment::Interrupted);
    }
    #[test]
    fn e7_lab_sidecar_blocks_swap() {
        let f = Fixture::new(); let (s,a,p,m) = f.setup();
        std::fs::write(f.path("active.sqlite-wal"),b"marker").unwrap();
        assert!(lab_swap(&s,&a,&p,&m,LabFault::None).is_err());
        assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Prepared);
        assert!(a.exists()); assert!(p.exists()); assert!(!m.exists());
    }
    #[test]
    fn e7_lab_existing_destination_blocks_swap() {
        let f = Fixture::new(); let (s,a,p,m) = f.setup();
        std::fs::write(&m,b"existing").unwrap();
        assert!(lab_swap(&s,&a,&p,&m,LabFault::None).is_err());
        assert_eq!(std::fs::read(&m).unwrap(),b"existing");
        assert_eq!(id(&a),99);
    }
    #[test]
    fn e7_lab_corrupt_state_requires_review() {
        let f = Fixture::new(); let (s,a,p,m) = f.setup();
        std::fs::write(&s,b"invalid").unwrap();
        assert_eq!(lab_assess(&s,&a,&p,&m),LabAssessment::ManualReview);
        assert!(lab_swap(&s,&a,&p,&m,LabFault::None).is_err());
        assert_eq!(id(&a),99);
    }
}