use super::*;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

// Test-only recovery. Never registered as a Tauri command or startup hook.
// Does not replace an existing active catalog and never consumes the original.
fn recover_missing_disposable_catalog(
    active: &Path,
    original: &Path,
    staging: &Path,
) -> Result<(), String> {
    if active == original || active == staging || original == staging {
        return Err("Stiene mÃ¥ vÃ¦re forskjellige".into());
    }
    if active.exists() || staging.exists() {
        return Err("Aktiv katalog eller mellomfil finnes allerede".into());
    }
    if !original.is_file() {
        return Err("Originalkopien mangler".into());
    }
    check_restore_sidecars(active)?;
    check_restore_sidecars(original)?;
    check_restore_sidecars(staging)?;
    validate_backup(original)?;
    prepare_restored_catalog(original, staging)?;
    // Recheck immediately before promotion. This is not a concurrency guarantee.
    if active.exists() {
        return Err("Aktiv katalog ble opprettet under forberedelsen".into());
    }
    std::fs::rename(staging, active).map_err(|e| e.to_string())?;
    validate_backup(active)?;
    Ok(())
}

struct Fixture { root: PathBuf }
impl Fixture {
    fn new() -> Self {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let root = std::env::temp_dir().join(format!("kornrom-recovery-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&root).unwrap();
        Self { root }
    }
    fn file(&self, name: &str) -> PathBuf { self.root.join(name) }
}
impl Drop for Fixture {
    fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.root); }
}
fn create_db(path: &Path, n: i64) {
    let db = Connection::open(path).unwrap();
    db.execute_batch("CREATE TABLE photos(id INTEGER)").unwrap();
    db.execute("INSERT INTO photos VALUES (?1)", [n]).unwrap();
}
fn value(path: &Path) -> i64 {
    let db = Connection::open(path).unwrap();
    db.query_row("SELECT id FROM photos", [], |r| r.get(0)).unwrap()
}

#[test]
fn recovery_restores_missing_catalog_and_keeps_original() {
    let t = Fixture::new();
    let (a, o, s) = (t.file("katalog.sqlite"), t.file("original.sqlite"), t.file("staging.sqlite"));
    create_db(&o, 99);
    recover_missing_disposable_catalog(&a, &o, &s).unwrap();
    assert_eq!(value(&a), 99);
    assert_eq!(value(&o), 99);
    assert!(!s.exists());
}
#[test]
fn recovery_refuses_to_overwrite_active() {
    let t = Fixture::new();
    let (a, o, s) = (t.file("katalog.sqlite"), t.file("original.sqlite"), t.file("staging.sqlite"));
    create_db(&a, 42); create_db(&o, 99);
    assert!(recover_missing_disposable_catalog(&a, &o, &s).is_err());
    assert_eq!(value(&a), 42); assert_eq!(value(&o), 99);
}
#[test]
fn recovery_rejects_corrupt_original() {
    let t = Fixture::new();
    let (a, o, s) = (t.file("katalog.sqlite"), t.file("original.sqlite"), t.file("staging.sqlite"));
    std::fs::write(&o, b"invalid sqlite").unwrap();
    assert!(recover_missing_disposable_catalog(&a, &o, &s).is_err());
    assert!(!a.exists()); assert!(!s.exists());
}
#[test]
fn recovery_rejects_existing_staging() {
    let t = Fixture::new();
    let (a, o, s) = (t.file("katalog.sqlite"), t.file("original.sqlite"), t.file("staging.sqlite"));
    create_db(&o, 99); std::fs::write(&s, b"do not overwrite").unwrap();
    assert!(recover_missing_disposable_catalog(&a, &o, &s).is_err());
    assert_eq!(std::fs::read(&s).unwrap(), b"do not overwrite");
    assert_eq!(value(&o), 99);
}
#[test]
fn recovery_rejects_wal_sidecar() {
    let t = Fixture::new();
    let (a, o, s) = (t.file("katalog.sqlite"), t.file("original.sqlite"), t.file("staging.sqlite"));
    create_db(&o, 99);
    std::fs::write(t.file("original.sqlite-wal"), b"marker").unwrap();
    assert!(recover_missing_disposable_catalog(&a, &o, &s).is_err());
    assert!(!a.exists()); assert!(o.is_file());
}
#[test]
fn recovery_rejects_duplicate_paths() {
    let t = Fixture::new();
    let (a, o) = (t.file("katalog.sqlite"), t.file("original.sqlite"));
    create_db(&o, 99);
    assert!(recover_missing_disposable_catalog(&a, &o, &o).is_err());
    assert_eq!(value(&o), 99);
}