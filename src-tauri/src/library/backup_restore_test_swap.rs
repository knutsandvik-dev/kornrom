
use super::*;
use std::path::Path;

/// Replace a disposable, closed test catalog.
/// Never call this from application startup.
pub(super) fn swap_test_catalog(
    active: &Path,
    prepared: &Path,
    original: &Path,
) -> Result<(), String> {
    if active == prepared || active == original || prepared == original {
        return Err("Filstiene m? v?re forskjellige".into());
    }

    if !active.is_file() || !prepared.is_file() || original.exists() {
        return Err("Ugyldige filer for testutskifting".into());
    }

    check_restore_sidecars(active)?;
    check_restore_sidecars(prepared)?;
    validate_backup(active)?;
    validate_backup(prepared)?;

    std::fs::rename(active, original)
        .map_err(|e| e.to_string())?;

    if let Err(error) = std::fs::rename(prepared, active) {
        // Best-effort rollback if replacement fails.
        let rollback = std::fs::rename(original, active);
        return Err(format!(
            "Utskifting feilet: {error}; tilbakerulling: {rollback:?}"
        ));
    }

    if let Err(error) = validate_backup(active) {
        // Preserve the failed replacement for inspection.
        let failed = active.with_extension("failed-swap");
        let moved = std::fs::rename(active, &failed);

        if moved.is_ok() {
            let _ = std::fs::rename(original, active);
        }

        return Err(format!("Validering etter utskifting feilet: {error}"));
    }

    Ok(())
}


#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn test_dir() -> std::path::PathBuf {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-test-swap-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();
        root
    }

    fn create_db(path: &Path, value: i64) {
        let db = Connection::open(path).unwrap();
        db.execute_batch(
            "CREATE TABLE photos(id INTEGER);"
        ).unwrap();
        db.execute(
            "INSERT INTO photos VALUES (?1)",
            [value],
        ).unwrap();
    }

    fn value(path: &Path) -> i64 {
        let db = Connection::open(path).unwrap();
        db.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap()
    }

    #[test]
    fn test_swap_success() {
        let root = test_dir();

        let active = root.join("katalog.sqlite");
        let prepared = root.join("prepared.sqlite");
        let original = root.join("original.sqlite");

        create_db(&active, 99);
        create_db(&prepared, 42);

        swap_test_catalog(
            &active, &prepared, &original
        ).unwrap();

        assert_eq!(value(&active), 42);
        assert_eq!(value(&original), 99);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn test_swap_rejects_existing_original() {
        let root = test_dir();

        let active = root.join("katalog.sqlite");
        let prepared = root.join("prepared.sqlite");
        let original = root.join("original.sqlite");

        create_db(&active, 99);
        create_db(&prepared, 42);
        create_db(&original, 777);

        assert!(
            swap_test_catalog(
                &active, &prepared, &original
            ).is_err()
        );

        assert_eq!(value(&active), 99);
        assert_eq!(value(&prepared), 42);
        assert_eq!(value(&original), 777);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn test_swap_rejects_wal_sidecar() {
        let root = test_dir();

        let active = root.join("katalog.sqlite");
        let prepared = root.join("prepared.sqlite");
        let original = root.join("original.sqlite");

        create_db(&active, 99);
        create_db(&prepared, 42);

        std::fs::write(
            root.join("katalog.sqlite-wal"),
            b"test"
        ).unwrap();

        assert!(
            swap_test_catalog(
                &active, &prepared, &original
            ).is_err()
        );

        assert_eq!(value(&active), 99);
        assert!(!original.exists());

        std::fs::remove_dir_all(root).unwrap();
    }
}
