
use super::*;
use std::path::Path;

#[derive(Debug, Clone, Copy)]
enum FaultPoint {
    None,
    AfterOriginalMoved,
    RollbackBlocked,
}

/// Test-only simulation of failures during catalog replacement.
fn simulate_swap(
    active: &Path,
    prepared: &Path,
    original: &Path,
    fault: FaultPoint,
) -> Result<(), String> {
    if active == prepared || active == original || prepared == original {
        return Err("Filstiene m? v?re forskjellige".into());
    }

    check_restore_sidecars(active)?;
    check_restore_sidecars(prepared)?;

    validate_backup(active)?;
    validate_backup(prepared)?;

    if original.exists() {
        return Err("Originalkopien finnes allerede".into());
    }

    std::fs::rename(active, original)
        .map_err(|e| e.to_string())?;

    if matches!(fault, FaultPoint::AfterOriginalMoved | FaultPoint::RollbackBlocked) {
        if matches!(fault, FaultPoint::RollbackBlocked) {
            // Simulate rollback failure without deleting the original.
            return Err("Simulert feil: tilbakerulling blokkert".into());
        }

        std::fs::rename(original, active)
            .map_err(|e| format!("Tilbakerulling feilet: {e}"))?;

        return Err("Simulert feil etter flytting av original".into());
    }

    std::fs::rename(prepared, active)
        .map_err(|e| format!("Erstatning feilet: {e}"))?;

    validate_backup(active)?;

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn setup() -> (std::path::PathBuf, std::path::PathBuf,
                   std::path::PathBuf, std::path::PathBuf) {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-fault-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let active = root.join("katalog.sqlite");
        let prepared = root.join("prepared.sqlite");
        let original = root.join("original.sqlite");

        for (path, value) in [(&active, 99), (&prepared, 42)] {
            let db = Connection::open(path).unwrap();
            db.execute_batch(&format!(
                "CREATE TABLE photos(id INTEGER);
                 INSERT INTO photos VALUES({value});"
            )).unwrap();
        }

        (root, active, prepared, original)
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
    fn fault_normal_swap() {
        let (root, active, prepared, original) = setup();

        simulate_swap(&active, &prepared, &original, FaultPoint::None).unwrap();

        assert_eq!(value(&active), 42);
        assert_eq!(value(&original), 99);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn fault_after_original_moved_rolls_back() {
        let (root, active, prepared, original) = setup();

        assert!(simulate_swap(
            &active, &prepared, &original,
            FaultPoint::AfterOriginalMoved
        ).is_err());

        assert_eq!(value(&active), 99);
        assert_eq!(value(&prepared), 42);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn fault_rollback_blocked_preserves_original() {
        let (root, active, prepared, original) = setup();

        assert!(simulate_swap(
            &active, &prepared, &original,
            FaultPoint::RollbackBlocked
        ).is_err());

        assert!(!active.exists());
        assert_eq!(value(&original), 99);
        assert_eq!(value(&prepared), 42);

        std::fs::remove_dir_all(root).unwrap();
    }
}
