
use super::*;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

struct TestCatalog {
    root: PathBuf,
}

impl TestCatalog {
    fn new() -> Self {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-safety-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();
        Self { root }
    }

    fn path(&self, name: &str) -> PathBuf {
        self.root.join(name)
    }
}

impl Drop for TestCatalog {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.root);
    }
}

fn create_database(path: &Path, value: i64) {
    let db = Connection::open(path).unwrap();
    db.execute_batch(
        "CREATE TABLE photos(id INTEGER);"
    ).unwrap();
    db.execute(
        "INSERT INTO photos(id) VALUES (?1)",
        [value],
    ).unwrap();
}

fn read_value(path: &Path) -> i64 {
    let db = Connection::open(path).unwrap();
    db.query_row(
        "SELECT id FROM photos",
        [],
        |row| row.get(0),
    ).unwrap()
}

#[test]
fn safety_rollback_preserves_original() {
    let t = TestCatalog::new();

    let active = t.path("katalog.sqlite");
    let backup = t.path("backup.sqlite");
    let safety = t.path("safety.sqlite");
    let prepared = t.path("prepared.sqlite");

    create_database(&active, 99);
    create_database(&backup, 42);

    prepare_catalog_swap(
        &active, &backup, &safety, &prepared
    ).unwrap();

    assert_eq!(read_value(&safety), 99);
    assert_eq!(read_value(&prepared), 42);

    let original = t.path("original.sqlite");
    std::fs::rename(&active, &original).unwrap();
    std::fs::rename(&prepared, &active).unwrap();

    assert_eq!(read_value(&active), 42);

    let rollback = t.path("rollback.sqlite");
    prepare_restored_catalog(&safety, &rollback).unwrap();

    std::fs::remove_file(&active).unwrap();
    std::fs::rename(&rollback, &active).unwrap();

    assert_eq!(read_value(&active), 99);
    assert_eq!(read_value(&backup), 42);
}

#[test]
fn safety_interrupted_swap_preserves_safety_copy() {
    let t = TestCatalog::new();

    let active = t.path("katalog.sqlite");
    let backup = t.path("backup.sqlite");
    let safety = t.path("safety.sqlite");
    let prepared = t.path("prepared.sqlite");

    create_database(&active, 99);
    create_database(&backup, 42);

    prepare_catalog_swap(
        &active, &backup, &safety, &prepared
    ).unwrap();

    // Simulate interruption between two rename operations.
    std::fs::rename(
        &active,
        t.path("original.sqlite"),
    ).unwrap();

    assert!(!active.exists());
    assert_eq!(read_value(&safety), 99);
    assert_eq!(read_value(&prepared), 42);

    // No automatic replacement or rollback is performed.
    assert!(!active.exists());
}

#[test]
fn safety_wal_sidecar_blocks_preparation() {
    let t = TestCatalog::new();

    let active = t.path("katalog.sqlite");
    let backup = t.path("backup.sqlite");
    let safety = t.path("safety.sqlite");
    let prepared = t.path("prepared.sqlite");

    create_database(&active, 99);
    create_database(&backup, 42);

    let wal = t.path("katalog.sqlite-wal");
    std::fs::write(&wal, b"test").unwrap();

    assert!(
        prepare_catalog_swap(
            &active, &backup, &safety, &prepared
        ).is_err()
    );

    assert_eq!(read_value(&active), 99);
    assert!(!safety.exists());
    assert!(!prepared.exists());
}

#[test]
fn safety_existing_backup_is_not_overwritten() {
    let t = TestCatalog::new();

    let active = t.path("katalog.sqlite");
    let backup = t.path("backup.sqlite");
    let safety = t.path("safety.sqlite");
    let prepared = t.path("prepared.sqlite");

    create_database(&active, 99);
    create_database(&backup, 42);
    create_database(&safety, 777);

    assert!(
        prepare_catalog_swap(
            &active, &backup, &safety, &prepared
        ).is_err()
    );

    assert_eq!(read_value(&active), 99);
    assert_eq!(read_value(&safety), 777);
    assert!(!prepared.exists());
}
