use super::*;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

struct Fixture { dir: PathBuf }
impl Fixture {
    fn new() -> Self {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("kornrom-e5-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        Self { dir }
    }
    fn path(&self, name: &str) -> PathBuf { self.dir.join(name) }
}
impl Drop for Fixture {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); }
}
fn make_db(path: &Path, id: i64) {
    let db = Connection::open(path).unwrap();
    db.execute_batch("CREATE TABLE photos(id INTEGER)").unwrap();
    db.execute("INSERT INTO photos VALUES (?1)", [id]).unwrap();
}
fn read_id(path: &Path) -> i64 {
    let db = Connection::open(path).unwrap();
    db.query_row("SELECT id FROM photos", [], |row| row.get(0)).unwrap()
}
// Test-only decision. No file mutation or automatic startup integration.
#[derive(Debug, PartialEq, Eq)]
enum StartupDecision { NoPending, ManualReview, InspectPrepared }
fn startup_decision(state: &Path, active: &Path, original: &Path, prepared: &Path) -> StartupDecision {
    if !state.exists() { return StartupDecision::NoPending; }
    let phase = match read_restore_phase(state) {
        Ok(phase) => phase,
        Err(_) => return StartupDecision::ManualReview,
    };
    if check_restore_sidecars(active).is_err()
        || check_restore_sidecars(original).is_err()
        || check_restore_sidecars(prepared).is_err() {
        return StartupDecision::ManualReview;
    }
    match phase {
        RestorePhase::Prepared if validate_backup(active).is_ok()
            && validate_backup(original).is_ok()
            && validate_backup(prepared).is_ok() => StartupDecision::InspectPrepared,
        _ => StartupDecision::ManualReview,
    }
}

#[test]
fn e5_no_pending_request_does_nothing() {
    let f = Fixture::new();
    assert_eq!(startup_decision(&f.path("state"), &f.path("active.sqlite"),
        &f.path("original.sqlite"), &f.path("prepared.sqlite")), StartupDecision::NoPending);
}
#[test]
fn e5_prepared_requires_three_valid_databases() {
    let f = Fixture::new();
    let (s,a,o,p) = (f.path("state"),f.path("active.sqlite"),f.path("original.sqlite"),f.path("prepared.sqlite"));
    std::fs::write(&s, b"prepared").unwrap();
    make_db(&a, 99); make_db(&o, 99); make_db(&p, 42);
    assert_eq!(startup_decision(&s,&a,&o,&p), StartupDecision::InspectPrepared);
    assert_eq!(read_id(&a), 99);
    assert_eq!(read_id(&p), 42);
}
#[test]
fn e5_replacing_never_auto_recovers() {
    let f = Fixture::new();
    let (s,a,o,p) = (f.path("state"),f.path("active.sqlite"),f.path("original.sqlite"),f.path("prepared.sqlite"));
    std::fs::write(&s, b"replacing").unwrap();
    make_db(&o, 99); make_db(&p, 42);
    assert_eq!(startup_decision(&s,&a,&o,&p), StartupDecision::ManualReview);
    assert!(!a.exists()); assert_eq!(read_id(&o), 99);
}
#[test]
fn e5_corrupt_state_requires_review() {
    let f = Fixture::new();
    let s = f.path("state"); std::fs::write(&s, b"not-a-phase").unwrap();
    assert_eq!(startup_decision(&s,&f.path("a"),&f.path("o"),&f.path("p")), StartupDecision::ManualReview);
}
#[test]
fn e5_sidecar_requires_review() {
    let f = Fixture::new();
    let (s,a,o,p) = (f.path("state"),f.path("active.sqlite"),f.path("original.sqlite"),f.path("prepared.sqlite"));
    std::fs::write(&s, b"prepared").unwrap();
    make_db(&a, 99); make_db(&o, 99); make_db(&p, 42);
    std::fs::write(f.path("active.sqlite-wal"), b"marker").unwrap();
    assert_eq!(startup_decision(&s,&a,&o,&p), StartupDecision::ManualReview);
    assert!(a.exists()); assert!(o.exists()); assert!(p.exists());
}
#[test]
fn e5_missing_or_corrupt_prepared_requires_review() {
    let f = Fixture::new();
    let (s,a,o,p) = (f.path("state"),f.path("active.sqlite"),f.path("original.sqlite"),f.path("prepared.sqlite"));
    std::fs::write(&s, b"prepared").unwrap(); make_db(&a, 99); make_db(&o, 99);
    assert_eq!(startup_decision(&s,&a,&o,&p), StartupDecision::ManualReview);
    std::fs::write(&p, b"invalid sqlite").unwrap();
    assert_eq!(startup_decision(&s,&a,&o,&p), StartupDecision::ManualReview);
    assert_eq!(read_id(&a), 99);
}