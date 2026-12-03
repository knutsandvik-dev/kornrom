//! E7-13..20: isolated restore engine integration tests.
//! This module is compiled only for tests; no production entry point.
use super::backup_restore::{
    prepare_catalog_swap, read_restore_phase, write_restore_phase,
    update_restore_phase, validate_backup, RestorePhase,
};
use super::startup_restore::{startup_decision, RestorePaths, StartupDecision};
use rusqlite::Connection;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

struct Fixture { root: PathBuf }
impl Fixture {
    fn new() -> Self {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("kornrom-e7-engine-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        Self { root }
    }
    fn path(&self, name: &str) -> PathBuf { self.root.join(name) }
    fn db(&self, name: &str, value: i64) -> PathBuf {
        let path = self.path(name);
        let db = Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE photos(id INTEGER)").unwrap();
        db.execute("INSERT INTO photos VALUES (?1)", [value]).unwrap();
        path
    }
}
impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); } }
fn value(path: &Path) -> i64 {
    let db = Connection::open(path).unwrap();
    db.query_row("SELECT id FROM photos", [], |r| r.get(0)).unwrap()
}

#[test]
fn e7_engine_preparation_preserves_active_and_backup() {
    let f = Fixture::new();
    let active = f.db("katalog.sqlite", 99);
    let backup = f.db("backup.sqlite", 42);
    let safety = f.path("safety.sqlite");
    let prepared = f.path("prepared.sqlite");
    prepare_catalog_swap(&active, &backup, &safety, &prepared).unwrap();
    assert_eq!(value(&active), 99);
    assert_eq!(value(&backup), 42);
    assert_eq!(value(&safety), 99);
    assert_eq!(value(&prepared), 42);
}

#[test]
fn e7_engine_existing_safety_copy_blocks_overwrite() {
    let f = Fixture::new();
    let active = f.db("katalog.sqlite", 99);
    let backup = f.db("backup.sqlite", 42);
    let safety = f.db("safety.sqlite", 77);
    let prepared = f.path("prepared.sqlite");
    assert!(prepare_catalog_swap(&active, &backup, &safety, &prepared).is_err());
    assert_eq!(value(&safety), 77);
    assert_eq!(value(&active), 99);
}

#[test]
fn e7_engine_sidecar_blocks_preparation() {
    let f = Fixture::new();
    let active = f.db("katalog.sqlite", 99);
    let backup = f.db("backup.sqlite", 42);
    std::fs::write(f.path("katalog.sqlite-wal"), b"marker").unwrap();
    assert!(prepare_catalog_swap(&active, &backup, &f.path("safety.sqlite"), &f.path("prepared.sqlite")).is_err());
    assert_eq!(value(&active), 99);
    assert!(!f.path("prepared.sqlite").exists());
}

#[test]
fn e7_engine_phase_transitions_are_explicit() {
    let f = Fixture::new();
    let state = f.path("phase.txt");
    write_restore_phase(&state, RestorePhase::Prepared).unwrap();
    update_restore_phase(&state, RestorePhase::Replacing).unwrap();
    assert_eq!(read_restore_phase(&state).unwrap(), RestorePhase::Replacing);
    update_restore_phase(&state, RestorePhase::Failed).unwrap();
    assert_eq!(read_restore_phase(&state).unwrap(), RestorePhase::Failed);
}

#[test]
fn e7_engine_prepared_state_needs_all_three_valid_databases() {
    let f = Fixture::new();
    let paths = RestorePaths::in_dir(&f.root);
    let active = f.db("katalog.sqlite", 99);
    let backup = f.db("backup.sqlite", 42);
    prepare_catalog_swap(&active, &backup, &paths.original, &paths.prepared).unwrap();
    write_restore_phase(&paths.state, RestorePhase::Prepared).unwrap();
    assert_eq!(startup_decision(&paths), StartupDecision::InspectPrepared);
    std::fs::write(&paths.prepared, b"invalid").unwrap();
    assert!(matches!(startup_decision(&paths), StartupDecision::ManualReview(_)));
    assert!(validate_backup(&paths.active).is_ok());
}