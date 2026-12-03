//! E7 recovery lab: isolated crash-recovery on disposable SQLite catalogs.
//! Compiled ONLY in tests. Not callable from app startup or Tauri.
use super::backup_restore::{
    check_restore_sidecars, prepare_catalog_swap, read_restore_phase,
    update_restore_phase, validate_backup, write_restore_phase, RestorePhase,
};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

struct Fixture { root: PathBuf }
impl Fixture {
    fn new() -> Self {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("kornrom-recovery-lab-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap(); Self { root }
    }
    fn path(&self, name: &str) -> PathBuf { self.root.join(name) }
    fn db(&self, name: &str, value: i64) -> PathBuf {
        let path = self.path(name);
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE photos(id INTEGER)").unwrap();
        db.execute("INSERT INTO photos VALUES (?1)", [value]).unwrap();
        path
    }
    fn prepare(&self) -> (PathBuf, PathBuf, PathBuf, PathBuf, PathBuf) {
        let active = self.db("active.sqlite", 99);
        let backup = self.db("backup.sqlite", 42);
        let safety = self.path("safety.sqlite");
        let prepared = self.path("prepared.sqlite");
        prepare_catalog_swap(&active, &backup, &safety, &prepared).unwrap();
        let state = self.path("state.txt");
        write_restore_phase(&state, RestorePhase::Prepared).unwrap();
        (state, active, prepared, safety, self.path("moved.sqlite"))
    }
}
impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); } }
fn value(path: &Path) -> i64 {
    let db = Connection::open(path).unwrap();
    db.query_row("SELECT id FROM photos", [], |r| r.get(0)).unwrap()
}

/// Recovery is deliberately test-only. It refuses to overwrite an active database.
fn recover_missing_active(state: &Path, active: &Path, moved: &Path, safety: &Path) -> Result<(), String> {
    if state == active || state == moved || state == safety || active == moved || active == safety || moved == safety {
        return Err("duplicate paths".into());
    }
    if read_restore_phase(state)? != RestorePhase::Replacing { return Err("not interrupted".into()); }
    if active.exists() { return Err("active catalog already exists".into()); }
    for path in [active, moved, safety] { check_restore_sidecars(path)?; }
    validate_backup(moved)?;
    validate_backup(safety)?;
    // Copy from moved original rather than rename it, preserving forensic evidence.
    let source = Connection::open_with_flags(moved, rusqlite::OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| e.to_string())?;
    let mut destination = Connection::open(active).map_err(|e| e.to_string())?;
    let copy = (|| -> Result<(), String> {
        let backup = rusqlite::backup::Backup::new(&source, &mut destination).map_err(|e| e.to_string())?;
        backup.run_to_completion(100, std::time::Duration::from_millis(10), None)
            .map_err(|e| e.to_string())?;
        Ok(())
    })();
    drop(destination);
    drop(source);
    copy?;
    validate_backup(active)?;
    update_restore_phase(state, RestorePhase::Failed)?;
    Ok(())
}

#[test]
fn e7_recovery_lab_interrupted_copy_preserves_evidence() {
    let f = Fixture::new(); let (s,a,p,safety,m) = f.prepare();
    update_restore_phase(&s, RestorePhase::Replacing).unwrap();
    std::fs::rename(&a,&m).unwrap();
    recover_missing_active(&s,&a,&m,&safety).unwrap();
    assert_eq!(value(&a),99); assert_eq!(value(&m),99);
    assert_eq!(value(&p),42); assert_eq!(value(&safety),99);
    assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Failed);
}
#[test]
fn e7_recovery_lab_refuses_to_overwrite_active() {
    let f = Fixture::new(); let (s,a,_,safety,m) = f.prepare();
    update_restore_phase(&s, RestorePhase::Replacing).unwrap();
    assert!(recover_missing_active(&s,&a,&m,&safety).is_err());
    assert_eq!(value(&a),99);
}
#[test]
fn e7_recovery_lab_rejects_wrong_phase() {
    let f = Fixture::new(); let (s,a,_,safety,m) = f.prepare();
    std::fs::rename(&a,&m).unwrap();
    assert!(recover_missing_active(&s,&a,&m,&safety).is_err());
    assert!(!a.exists());
}
#[test]
fn e7_recovery_lab_rejects_sidecars() {
    let f = Fixture::new(); let (s,a,_,safety,m) = f.prepare();
    update_restore_phase(&s, RestorePhase::Replacing).unwrap();
    std::fs::rename(&a,&m).unwrap();
    std::fs::write(f.path("moved.sqlite-wal"),b"marker").unwrap();
    assert!(recover_missing_active(&s,&a,&m,&safety).is_err());
    assert!(!a.exists());
}
#[test]
fn e7_recovery_lab_rejects_corrupt_original() {
    let f = Fixture::new(); let (s,a,_,safety,m) = f.prepare();
    update_restore_phase(&s, RestorePhase::Replacing).unwrap();
    std::fs::rename(&a,&m).unwrap();
    std::fs::write(&m,b"corrupt").unwrap();
    assert!(recover_missing_active(&s,&a,&m,&safety).is_err());
    assert!(!a.exists());
}