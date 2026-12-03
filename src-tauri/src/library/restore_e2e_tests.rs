//! E7 phase 4: full isolated preparation, swap, interruption and rollback exercises.
//! Compiled only for tests; never exposed to app startup or Tauri.
use super::backup_restore::{
    prepare_catalog_swap, read_restore_phase, update_restore_phase,
    validate_backup, write_restore_phase, RestorePhase,
};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

struct Fixture { root: PathBuf }
impl Fixture {
    fn new() -> Self {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("kornrom-e7-e2e-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap(); Self { root }
    }
    fn path(&self, n: &str) -> PathBuf { self.root.join(n) }
    fn db(&self, n: &str, v: i64) -> PathBuf {
        let p = self.path(n); let c = Connection::open(&p).unwrap();
        c.execute_batch("CREATE TABLE photos(id INTEGER)").unwrap();
        c.execute("INSERT INTO photos VALUES (?1)", [v]).unwrap(); p
    }
    fn setup(&self) -> (PathBuf,PathBuf,PathBuf,PathBuf,PathBuf) {
        let active = self.db("active.sqlite",99);
        let backup = self.db("backup.sqlite",42);
        let safety = self.path("safety.sqlite");
        let prepared = self.path("prepared.sqlite");
        prepare_catalog_swap(&active,&backup,&safety,&prepared).unwrap();
        let state = self.path("state.txt");
        write_restore_phase(&state,RestorePhase::Prepared).unwrap();
        (state,active,prepared,safety,self.path("moved.sqlite"))
    }
}
impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); } }
fn value(path: &Path) -> i64 {
    let c = Connection::open(path).unwrap();
    c.query_row("SELECT id FROM photos",[],|r|r.get(0)).unwrap()
}

// Disposable-catalog-only swap, deliberately not used by production code.
fn swap(state: &Path, active: &Path, prepared: &Path, safety: &Path, moved: &Path,
        inject_interrupt: bool) -> Result<(),String> {
    if [state,active,prepared,safety,moved].iter().enumerate().any(|(i,a)|
        [state,active,prepared,safety,moved].iter().skip(i+1).any(|b|a==b)) {
        return Err("duplicate paths".into());
    }
    if moved.exists() { return Err("moved file already exists".into()); }
    if read_restore_phase(state)? != RestorePhase::Prepared { return Err("wrong phase".into()); }
    for p in [active,prepared,safety,moved] {
        super::backup_restore::check_restore_sidecars(p)?;
    }
    for p in [active,prepared,safety] { validate_backup(p)?; }
    update_restore_phase(state,RestorePhase::Replacing)?;
    std::fs::rename(active,moved).map_err(|e|e.to_string())?;
    if inject_interrupt { return Err("simulated interruption".into()); }
    if let Err(e) = std::fs::rename(prepared,active) {
        let rollback = std::fs::rename(moved,active);
        return Err(format!("replace failed: {e}; rollback: {rollback:?}"));
    }
    validate_backup(active)?;
    update_restore_phase(state,RestorePhase::Completed)?;
    Ok(())
}

#[test]
fn e7_e2e_prepared_to_completed_keeps_both_original_copies() {
    let f=Fixture::new(); let (s,a,p,safety,m)=f.setup();
    swap(&s,&a,&p,&safety,&m,false).unwrap();
    assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Completed);
    assert_eq!(value(&a),42); assert_eq!(value(&m),99); assert_eq!(value(&safety),99);
}
#[test]
fn e7_e2e_interruption_keeps_prepared_and_original() {
    let f=Fixture::new(); let (s,a,p,safety,m)=f.setup();
    assert!(swap(&s,&a,&p,&safety,&m,true).is_err());
    assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Replacing);
    assert!(!a.exists()); assert_eq!(value(&m),99); assert_eq!(value(&p),42);
    assert_eq!(value(&safety),99);
}
#[test]
fn e7_e2e_rejects_duplicate_paths_before_change() {
    let f=Fixture::new(); let (s,a,p,safety,_)=f.setup();
    assert!(swap(&s,&a,&p,&safety,&a,false).is_err());
    assert_eq!(value(&a),99);
    assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Prepared);
}
#[test]
fn e7_e2e_rejects_sidecars_before_change() {
    let f=Fixture::new(); let (s,a,p,safety,m)=f.setup();
    std::fs::write(f.path("active.sqlite-wal"),b"marker").unwrap();
    assert!(swap(&s,&a,&p,&safety,&m,false).is_err());
    assert_eq!(value(&a),99); assert!(!m.exists());
    assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Prepared);
}
#[test]
fn e7_e2e_rejects_corrupt_prepared_before_change() {
    let f=Fixture::new(); let (s,a,p,safety,m)=f.setup();
    std::fs::write(&p,b"corrupt").unwrap();
    assert!(swap(&s,&a,&p,&safety,&m,false).is_err());
    assert_eq!(value(&a),99); assert!(!m.exists());
    assert_eq!(read_restore_phase(&s).unwrap(),RestorePhase::Prepared);
}