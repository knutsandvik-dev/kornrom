//! v4.7E-7: Startup handling of pending catalog restores.
//! E7-1: read-only decision. E7-4: a queued restore is PREPARED at startup.
//! The active catalog is never modified in this module. Replacement comes later.

use std::path::{Path, PathBuf};

use super::backup_restore::{
    check_restore_sidecars, prepare_catalog_swap, read_restore_phase, resolve_backup,
    validate_backup, write_restore_phase, RestorePhase,
};

pub const REQUEST_FILE: &str = "pending-catalog-restore.txt";
pub const FAILED_REQUEST_FILE: &str = "pending-catalog-restore.failed.txt";
pub const STATE_FILE: &str = "catalog-restore-state.txt";
pub const ACTIVE_FILE: &str = "katalog.sqlite";
/// Safety copy of the active catalog, made during preparation.
pub const ORIGINAL_FILE: &str = "katalog-restore-original.sqlite";
pub const PREPARED_FILE: &str = "katalog-restore-prepared.sqlite";
pub const MOVED_FILE: &str = "katalog-restore-moved.sqlite";

#[derive(Debug, PartialEq, Eq)]
pub enum StartupDecision {
    /// No request and no state file. Normal startup.
    NoPending,
    /// A valid restore request is queued. Contains the selected backup path.
    Queued(PathBuf),
    /// A prepared restore exists and all databases validate.
    InspectPrepared,
    /// Something is inconsistent. A human must inspect the files.
    ManualReview(String),
}

pub struct RestorePaths {
    pub request: PathBuf,
    pub failed_request: PathBuf,
    pub state: PathBuf,
    pub active: PathBuf,
    pub original: PathBuf,
    pub prepared: PathBuf,
}

impl RestorePaths {
    pub fn in_dir(data_dir: &Path) -> Self {
        Self {
            request: data_dir.join(REQUEST_FILE),
            failed_request: data_dir.join(FAILED_REQUEST_FILE),
            state: data_dir.join(STATE_FILE),
            active: data_dir.join(ACTIVE_FILE),
            original: data_dir.join(ORIGINAL_FILE),
            prepared: data_dir.join(PREPARED_FILE),
        }
    }
}

pub fn startup_decision(paths: &RestorePaths) -> StartupDecision {
    let has_request = paths.request.exists();
    let has_state = paths.state.exists();

    if !has_request && !has_state {
        return StartupDecision::NoPending;
    }

    if has_state {
        let phase = match read_restore_phase(&paths.state) {
            Ok(phase) => phase,
            Err(e) => return StartupDecision::ManualReview(format!("unreadable restore state: {e}")),
        };
        for path in [&paths.active, &paths.original, &paths.prepared] {
            if let Err(e) = check_restore_sidecars(path) {
                return StartupDecision::ManualReview(format!("sidecar files present: {e}"));
            }
        }
        return match phase {
            RestorePhase::Prepared
                if validate_backup(&paths.active).is_ok()
                    && validate_backup(&paths.original).is_ok()
                    && validate_backup(&paths.prepared).is_ok() =>
            {
                StartupDecision::InspectPrepared
            }
            other => StartupDecision::ManualReview(format!(
                "restore state is {} or databases failed validation",
                other.as_str()
            )),
        };
    }

    // Request only: validate what was queued. Reject symlinks, traversal, and unexpected names.
    let content = match std::fs::read_to_string(&paths.request) {
        Ok(c) => c,
        Err(e) => return StartupDecision::ManualReview(format!("unreadable restore request: {e}")),
    };
    let backup = PathBuf::from(content.trim());
    if backup.as_os_str().is_empty() {
        return StartupDecision::ManualReview("empty restore request".into());
    }
    if backup.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return StartupDecision::ManualReview("queued backup path contains parent traversal".into());
    }
    let meta = match std::fs::symlink_metadata(&backup) {
        Ok(m) => m,
        Err(e) => return StartupDecision::ManualReview(format!("queued backup is invalid: {e}")),
    };
    if meta.file_type().is_symlink() || !meta.is_file() {
        return StartupDecision::ManualReview("queued backup must be a regular file".into());
    }
    let (Some(parent), Some(name)) = (backup.parent(), backup.file_name().and_then(|n| n.to_str())) else {
        return StartupDecision::ManualReview("queued backup has invalid filename".into());
    };
    let resolved = match resolve_backup(parent, name) {
        Ok(p) => p,
        Err(e) => return StartupDecision::ManualReview(format!("queued backup is invalid: {e}")),
    };
    StartupDecision::Queued(resolved)
}

/// Read-only. Logs the decision and returns it.
pub fn inspect_on_startup(data_dir: &Path) -> StartupDecision {
    let decision = startup_decision(&RestorePaths::in_dir(data_dir));
    eprintln!("[kornrom] startup restore check: {decision:?}");
    decision
}

/// E7-4: Prepare a queued restore. Writes only new files; never touches the active catalog.
/// - Leftovers or sidecars: nothing is written, the request is kept (manual review).
/// - Preparation fails: partial outputs and the request are kept for manual review.
/// - Success: state = Prepared, request removed.
pub fn prepare_queued(paths: &RestorePaths, backup: &Path) -> Result<(), String> {
    if paths.state.exists() {
        return Err("restore state already exists".into());
    }
    for leftover in [&paths.original, &paths.prepared] {
        if leftover.exists() {
            return Err(format!("leftover file from earlier attempt: {}", leftover.display()));
        }
    }
    check_restore_sidecars(&paths.active)?;

    if let Err(e) = prepare_catalog_swap(&paths.active, backup, &paths.original, &paths.prepared) {
        // Preserve partial outputs for manual review. An interruption or
        // concurrent process may have left useful evidence in these files.
        // Never delete or overwrite a possible only-good catalog copy.
        // Keep the request unchanged so diagnostics can inspect the attempt.
        return Err(format!("preparation failed; manual review required: {e}"));
    }
    write_restore_phase(&paths.state, RestorePhase::Prepared)?;
    std::fs::remove_file(&paths.request).map_err(|e| e.to_string())?;
    Ok(())
}

/// Execute a verified Prepared restore before SQLite opens the active catalog.
/// Always writes an independent safety copy into `backup_dir` first, validates
/// the swapped catalog, and rolls back automatically on rename failure.
pub(crate) fn execute_prepared_on_startup_with_gate(
    data_dir: &Path,
    backup_dir: &Path,
    enabled: bool,
) -> Result<bool, String> {
    if !enabled {
        return Ok(false);
    }
    let paths = RestorePaths::in_dir(data_dir);
    if startup_decision(&paths) != StartupDecision::InspectPrepared {
        return Ok(false);
    }
    use super::restore_execution_gate::{assess_prepared, ExecutionAssessment};
    match assess_prepared(&paths) {
        ExecutionAssessment::ReadyForIsolatedReview => {}
        ExecutionAssessment::ManualReview(reason) => {
            return Err(format!("Klargjort gjenoppretting ikke klar for utskifting: {reason}"));
        }
    }
    std::fs::create_dir_all(backup_dir).map_err(|e| e.to_string())?;
    let micros = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| e.to_string())?
        .as_micros();
    let safety = backup_dir.join(format!("katalog-foer-gjenoppretting-{micros}.sqlite"));
    super::manual_backup::create_snapshot(&paths.active, &safety)?;
    let moved = paths.active.with_file_name(MOVED_FILE);
    super::restore_engine::staged_swap(
        &paths.state,
        &paths.active,
        &paths.prepared,
        &moved,
        &safety,
        super::restore_engine::Fault::None,
    )?;
    // Verify both the new active catalog and the permanent safety backup before cleanup.
    validate_backup(&paths.active)?;
    validate_backup(&safety)?;
    for temp in [&paths.state, &paths.original, &paths.prepared, &moved] {
        if temp.exists() {
            let _ = std::fs::remove_file(temp);
        }
    }
    super::backup_restore::sync_parent_dir(&paths.active)?;
    Ok(true)
}

#[allow(dead_code)]
pub(crate) fn execute_prepared_on_startup(data_dir: &Path, backup_dir: &Path) -> Result<bool, String> {
    execute_prepared_on_startup_with_gate(
        data_dir,
        backup_dir,
        super::restore_workflow_command::PRODUCTION_RESTORE_ENABLED,
    )
}

/// Recover a missing active `katalog.sqlite` when startup detects `ManualReview` after an
/// interrupted swap moved the active catalog to `katalog-restore-moved.sqlite`.
/// Restores `active` as an independent verified SQLite snapshot while retaining `moved`
/// untouched on disk as forensic evidence. Never overwrites an existing `active` file.
pub fn recover_missing_active_on_manual_review(data_dir: &Path) -> Result<bool, String> {
    let paths = RestorePaths::in_dir(data_dir);
    let moved = paths.active.with_file_name(MOVED_FILE);
    if paths.active.exists() || !moved.exists() {
        return Ok(false);
    }
    check_restore_sidecars(&paths.active)?;
    check_restore_sidecars(&moved)?;
    validate_backup(&moved)?;
    super::manual_backup::create_snapshot(&moved, &paths.active)?;
    validate_backup(&paths.active)?;
    if paths.state.exists() && read_restore_phase(&paths.state) == Ok(RestorePhase::Replacing) {
        let _ = super::backup_restore::update_restore_phase(&paths.state, RestorePhase::Failed);
        let _ = super::backup_restore::sync_parent_dir(&paths.state);
    }
    super::backup_restore::sync_parent_dir(&paths.active)?;
    Ok(true)
}

pub(crate) fn run_on_startup_in_with_gate(
    data_dir: &Path,
    backup_dir: &Path,
    enabled: bool,
) -> StartupDecision {
    let decision = inspect_on_startup(data_dir);
    if let StartupDecision::Queued(backup) = &decision {
        let allowed_dir = match backup_dir.canonicalize() {
            Ok(d) => d,
            Err(e) => {
                let msg = format!("backup directory unavailable: {e}");
                eprintln!("[kornrom] restore not prepared: {msg}");
                return StartupDecision::ManualReview(msg);
            }
        };
        let Some(name) = backup.file_name().and_then(|n| n.to_str()) else {
            let msg = "queued backup has invalid filename".to_string();
            eprintln!("[kornrom] restore not prepared: {msg}");
            return StartupDecision::ManualReview(msg);
        };
        let verified = match resolve_backup(&allowed_dir, name) {
            Ok(p) if p == *backup => p,
            Ok(_) => {
                let msg = "queued backup is outside the approved backup directory".to_string();
                eprintln!("[kornrom] restore not prepared: {msg}");
                return StartupDecision::ManualReview(msg);
            }
            Err(e) => {
                let msg = format!("queued backup rejected: {e}");
                eprintln!("[kornrom] restore not prepared: {msg}");
                return StartupDecision::ManualReview(msg);
            }
        };
        if !enabled {
            eprintln!(
                "[kornrom] production restore disabled; leaving queued restore unstaged: {}",
                verified.display()
            );
            return StartupDecision::Queued(verified);
        }
        match prepare_queued(&RestorePaths::in_dir(data_dir), &verified) {
            Ok(()) => {
                eprintln!("[kornrom] restore prepared from {}", verified.display());
                match execute_prepared_on_startup_with_gate(data_dir, &allowed_dir, enabled) {
                    Ok(true) => {
                        eprintln!("[kornrom] restore completed from {}", verified.display());
                        return StartupDecision::NoPending;
                    }
                    Ok(false) => {}
                    Err(e) => {
                        eprintln!("[kornrom] restore swap failed: {e}");
                        return StartupDecision::ManualReview(e);
                    }
                }
            }
            Err(e) => eprintln!("[kornrom] restore not prepared: {e}"),
        }
        return StartupDecision::Queued(verified);
    }
    if decision == StartupDecision::InspectPrepared {
        if !enabled {
            eprintln!("[kornrom] production restore disabled; prepared restore left untouched");
            return decision;
        }
        if let Err(e) = std::fs::create_dir_all(backup_dir) {
            let msg = format!("backup directory unavailable: {e}");
            eprintln!("[kornrom] prepared restore swap failed: {msg}");
            return StartupDecision::ManualReview(msg);
        }
        let allowed_dir = match backup_dir.canonicalize() {
            Ok(d) => d,
            Err(e) => {
                let msg = format!("backup directory unavailable: {e}");
                eprintln!("[kornrom] prepared restore swap failed: {msg}");
                return StartupDecision::ManualReview(msg);
            }
        };
        match execute_prepared_on_startup_with_gate(data_dir, &allowed_dir, enabled) {
            Ok(true) => {
                eprintln!("[kornrom] prepared restore completed on startup");
                return StartupDecision::NoPending;
            }
            Ok(false) => {}
            Err(e) => {
                eprintln!("[kornrom] prepared restore swap failed: {e}");
                return StartupDecision::ManualReview(e);
            }
        }
    }
    decision
}

/// Called first in setup(), before the catalog is opened.
/// When `backup_dir` is provided, queued restore requests must resolve inside it.
pub fn run_on_startup_in(data_dir: &Path, backup_dir: &Path) -> StartupDecision {
    run_on_startup_in_with_gate(
        data_dir,
        backup_dir,
        super::restore_workflow_command::PRODUCTION_RESTORE_ENABLED,
    )
}

/// Called first in setup() / tests, before the catalog is opened.
pub fn run_on_startup(data_dir: &Path) -> StartupDecision {
    let decision = inspect_on_startup(data_dir);
    if let StartupDecision::Queued(backup) = &decision {
        match prepare_queued(&RestorePaths::in_dir(data_dir), backup) {
            Ok(()) => eprintln!("[kornrom] restore prepared from {}", backup.display()),
            Err(e) => eprintln!("[kornrom] restore not prepared: {e}"),
        }
    }
    decision
}

/// Read-only diagnostic after the existing startup preparation.
/// This never authorizes or performs catalog replacement.
pub fn diagnose_after_startup(data_dir: &Path) -> String {
    use super::restore_execution_gate::{assess_prepared, ExecutionAssessment};
    let paths = RestorePaths::in_dir(data_dir);
    match startup_decision(&paths) {
        StartupDecision::NoPending => "NoPending".to_string(),
        StartupDecision::Queued(_) => "Queued: preparation pending or not completed".to_string(),
        StartupDecision::ManualReview(reason) => format!("ManualReview: {reason}"),
        StartupDecision::InspectPrepared => match assess_prepared(&paths) {
            ExecutionAssessment::ReadyForIsolatedReview => {
                if super::restore_workflow_command::PRODUCTION_RESTORE_ENABLED {
                    "Prepared: ready for startup replacement".to_string()
                } else {
                    "Prepared: isolated review only; replacement disabled".to_string()
                }
            }
            ExecutionAssessment::ManualReview(reason) => format!("ManualReview: {reason}"),
        },
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Fixture { dir: PathBuf }
    impl Fixture {
        fn new() -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir()
                .join(format!("kornrom-e7-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }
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

    fn write_request(paths: &RestorePaths, backup: &Path) {
        std::fs::write(&paths.request, backup.to_string_lossy().as_bytes()).unwrap();
    }

    #[test]
    fn e7_no_pending_when_empty() {
        let f = Fixture::new();
        assert_eq!(startup_decision(&RestorePaths::in_dir(&f.dir)), StartupDecision::NoPending);
    }

    #[test]
    fn e7_valid_request_is_queued_and_untouched() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        let backup = f.dir.join("katalog-auto-test.sqlite");
        make_db(&backup, 1);
        let text = backup.to_string_lossy().to_string();
        std::fs::write(&paths.request, &text).unwrap();

        assert_eq!(startup_decision(&paths), StartupDecision::Queued(backup.clone()));
        assert_eq!(std::fs::read_to_string(&paths.request).unwrap(), text);
        assert!(backup.exists());
    }

    #[test]
    fn e7_invalid_or_empty_request_needs_review() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        std::fs::write(&paths.request, "").unwrap();
        assert!(matches!(startup_decision(&paths), StartupDecision::ManualReview(_)));
        std::fs::write(&paths.request, f.dir.join("missing.sqlite").to_string_lossy().as_bytes()).unwrap();
        assert!(matches!(startup_decision(&paths), StartupDecision::ManualReview(_)));
    }

    #[test]
    fn e7_garbage_state_needs_review() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        std::fs::write(&paths.state, "nonsense").unwrap();
        assert!(matches!(startup_decision(&paths), StartupDecision::ManualReview(_)));
    }

    #[test]
    fn e7_queued_restore_is_prepared_without_touching_active() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        let backup = f.dir.join("katalog-auto-test.sqlite");
        make_db(&paths.active, 99);
        make_db(&backup, 42);
        write_request(&paths, &backup);

        assert_eq!(run_on_startup(&f.dir), StartupDecision::Queued(backup.clone()));
        assert!(matches!(read_restore_phase(&paths.state), Ok(RestorePhase::Prepared)));
        assert!(!paths.request.exists());
        assert_eq!(read_id(&paths.active), 99);
        assert_eq!(read_id(&paths.original), 99);
        assert_eq!(read_id(&paths.prepared), 42);
        assert_eq!(read_id(&backup), 42);
        assert_eq!(startup_decision(&paths), StartupDecision::InspectPrepared);
    }

    #[test]
    fn e7_leftover_file_blocks_preparation() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        let backup = f.dir.join("katalog-auto-test.sqlite");
        make_db(&paths.active, 99);
        make_db(&backup, 42);
        make_db(&paths.original, 7);
        write_request(&paths, &backup);

        run_on_startup(&f.dir);
        assert!(paths.request.exists());
        assert!(!paths.state.exists());
        assert!(!paths.prepared.exists());
        assert_eq!(read_id(&paths.original), 7);
        assert_eq!(read_id(&paths.active), 99);
    }

    #[test]
    fn e7_active_sidecar_blocks_preparation() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        let backup = f.dir.join("katalog-auto-test.sqlite");
        make_db(&paths.active, 99);
        make_db(&backup, 42);
        std::fs::write(f.dir.join("katalog.sqlite-wal"), b"marker").unwrap();
        write_request(&paths, &backup);

        run_on_startup(&f.dir);
        assert!(paths.request.exists());
        assert!(!paths.state.exists());
        assert!(!paths.original.exists());
        assert!(!paths.prepared.exists());
    }

    #[test]
    fn e7_failed_preparation_cleans_up_and_marks_request() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        let backup = f.dir.join("katalog-auto-test.sqlite");
        make_db(&backup, 42);
        // No active catalog: preparation must fail.
        write_request(&paths, &backup);

        run_on_startup(&f.dir);
        assert!(paths.request.exists());
        assert!(!paths.failed_request.exists());
        assert!(!paths.state.exists());
        assert!(!paths.original.exists());
        assert!(!paths.prepared.exists());
        assert!(!paths.active.exists());
        assert_eq!(read_id(&backup), 42);
    }

    #[test]
    fn full_startup_swap_creates_safety_copy_and_cleans_transient_files() {
        let f = Fixture::new();
        let backup_dir = f.dir.join("backups");
        let data_dir = f.dir.join("data");
        std::fs::create_dir_all(&backup_dir).unwrap();
        std::fs::create_dir_all(&data_dir).unwrap();
        let paths = RestorePaths::in_dir(&data_dir);
        let backup = backup_dir.join("katalog-manuell-123456.sqlite");
        make_db(&paths.active, 99);
        make_db(&backup, 42);
        write_request(&paths, &backup);

        let decision = run_on_startup_in_with_gate(&data_dir, &backup_dir, true);
        assert_eq!(decision, StartupDecision::NoPending);
        assert_eq!(read_id(&paths.active), 42);
        assert!(!paths.request.exists());
        assert!(!paths.state.exists());
        assert!(!paths.original.exists());
        assert!(!paths.prepared.exists());
        assert!(!data_dir.join(MOVED_FILE).exists());

        // Permanent pre-restore safety backup must exist in backup_dir and contain 99.
        let safety_files: Vec<_> = std::fs::read_dir(&backup_dir)
            .unwrap()
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .and_then(|n| n.to_str())
                    .is_some_and(|n| n.starts_with("katalog-foer-gjenoppretting-"))
            })
            .collect();
        assert_eq!(safety_files.len(), 1);
        assert_eq!(read_id(&safety_files[0]), 99);
    }

    #[test]
    fn disabled_production_gate_blocks_queued_staging_and_prepared_swap() {
        assert!(!super::super::restore_workflow_command::PRODUCTION_RESTORE_ENABLED);
        let f = Fixture::new();
        let backup_dir = f.dir.join("backups");
        let data_dir = f.dir.join("data");
        std::fs::create_dir_all(&backup_dir).unwrap();
        std::fs::create_dir_all(&data_dir).unwrap();
        let paths = RestorePaths::in_dir(&data_dir);
        let backup = backup_dir.join("katalog-manuell-123456.sqlite");
        make_db(&paths.active, 99);
        make_db(&backup, 42);
        let canonical_backup = backup.canonicalize().unwrap();
        write_request(&paths, &canonical_backup);

        // Production entry point must NOT stage prepare_queued when disabled.
        let decision = run_on_startup_in(&data_dir, &backup_dir);
        assert_eq!(decision, StartupDecision::Queued(canonical_backup.clone()));
        assert!(paths.request.exists());
        assert!(!paths.state.exists());
        assert!(!paths.original.exists());
        assert!(!paths.prepared.exists());
        assert_eq!(read_id(&paths.active), 99);

        // Even if Prepared state already exists on disk, disabled gate must not swap.
        prepare_queued(&paths, &canonical_backup).unwrap();
        assert_eq!(run_on_startup_in(&data_dir, &backup_dir), StartupDecision::InspectPrepared);
        assert_eq!(read_id(&paths.active), 99);

        // Enabling gate on InspectPrepared canonicalizes relative/non-canonical backup_dir and completes swap.
        let non_canonical_backup_dir = data_dir.join("..").join("backups");
        assert_eq!(
            run_on_startup_in_with_gate(&data_dir, &non_canonical_backup_dir, true),
            StartupDecision::NoPending
        );
        assert_eq!(read_id(&paths.active), 42);
    }

    #[test]
    fn manual_review_recovers_missing_active_from_valid_moved_and_retains_forensic_copy() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        let moved = f.dir.join(MOVED_FILE);
        make_db(&moved, 99);
        make_db(&paths.original, 99);
        make_db(&paths.prepared, 42);
        write_restore_phase(&paths.state, RestorePhase::Replacing).unwrap();

        assert!(matches!(startup_decision(&paths), StartupDecision::ManualReview(_)));
        assert!(!paths.active.exists());

        let recovered = recover_missing_active_on_manual_review(&f.dir).unwrap();
        assert!(recovered);
        assert_eq!(read_id(&paths.active), 99);
        // Forensic moved copy is retained untouched.
        assert_eq!(read_id(&moved), 99);
        assert_eq!(read_restore_phase(&paths.state).unwrap(), RestorePhase::Failed);

        // Calling again when active already exists is a no-op and never overwrites active.
        Connection::open(&moved).unwrap().execute("UPDATE photos SET id = 77", []).unwrap();
        assert!(!recover_missing_active_on_manual_review(&f.dir).unwrap());
        assert_eq!(read_id(&paths.active), 99);
    }

    #[test]
    fn manual_review_refuses_corrupt_moved_when_active_is_missing() {
        let f = Fixture::new();
        let paths = RestorePaths::in_dir(&f.dir);
        let moved = f.dir.join(MOVED_FILE);
        std::fs::write(&moved, b"corrupt database bytes").unwrap();
        write_restore_phase(&paths.state, RestorePhase::Replacing).unwrap();

        assert!(recover_missing_active_on_manual_review(&f.dir).is_err());
        assert!(!paths.active.exists());
    }
}
#[cfg(test)]
mod e7_p2_startup_diagnostic_tests {
    use super::*;
    use super::super::backup_restore::{prepare_catalog_swap, write_restore_phase};
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    struct Lab { dir: PathBuf }
    impl Lab {
        fn new() -> Self {
            let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let dir = std::env::temp_dir().join(format!("kornrom-e7-p2-startup-diag-{}-{stamp}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            Self { dir }
        }
        fn db(&self, path: &Path) {
            let conn = Connection::open(path).unwrap();
            conn.execute_batch("CREATE TABLE test(id INTEGER); INSERT INTO test VALUES(1);").unwrap();
        }
    }
    impl Drop for Lab { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.dir); } }

    #[test]
    fn e7_p2_startup_diagnostic_no_pending_is_read_only() {
        let lab = Lab::new();
        assert_eq!(diagnose_after_startup(&lab.dir), "NoPending");
        assert_eq!(std::fs::read_dir(&lab.dir).unwrap().count(), 0);
    }
    #[test]
    fn e7_p2_startup_diagnostic_prepared_is_not_execution_permission() {
        let lab = Lab::new(); let p = RestorePaths::in_dir(&lab.dir);
        let backup = lab.dir.join("backup.sqlite"); lab.db(&backup); lab.db(&p.active);
        prepare_catalog_swap(&p.active, &backup, &p.original, &p.prepared).unwrap();
        write_restore_phase(&p.state, RestorePhase::Prepared).unwrap();
        let before = std::fs::read(&p.active).unwrap();
        let diag = diagnose_after_startup(&lab.dir);
        assert!(diag.starts_with("Prepared:"), "unexpected diagnostic: {diag}");
        assert_eq!(std::fs::read(&p.active).unwrap(), before);
    }
    #[test]
    fn e7_p2_startup_diagnostic_corrupt_state_requires_review() {
        let lab = Lab::new(); let p = RestorePaths::in_dir(&lab.dir);
        std::fs::write(&p.state, b"invalid state").unwrap();
        assert!(diagnose_after_startup(&lab.dir).starts_with("ManualReview:"));
        assert_eq!(std::fs::read(&p.state).unwrap(), b"invalid state");
    }

    #[test]
    fn e7_p2_startup_diagnostic_failed_requires_review() {
        let lab = Lab::new(); let p = RestorePaths::in_dir(&lab.dir);
        lab.db(&p.active);
        write_restore_phase(&p.state, RestorePhase::Failed).unwrap();
        let before = std::fs::read(&p.active).unwrap();
        assert!(diagnose_after_startup(&lab.dir).starts_with("ManualReview:"));
        assert_eq!(std::fs::read(&p.active).unwrap(), before);
        assert_eq!(read_restore_phase(&p.state).unwrap(), RestorePhase::Failed);
    }

    #[test]
    fn e7_p2_startup_diagnostic_prepared_sidecar_requires_review() {
        let lab = Lab::new(); let p = RestorePaths::in_dir(&lab.dir);
        let backup = lab.dir.join("backup.sqlite"); lab.db(&backup); lab.db(&p.active);
        prepare_catalog_swap(&p.active, &backup, &p.original, &p.prepared).unwrap();
        write_restore_phase(&p.state, RestorePhase::Prepared).unwrap();
        let original = std::fs::read(&p.active).unwrap();
        let sidecar = lab.dir.join("katalog.sqlite-wal");
        std::fs::write(&sidecar, b"test marker").unwrap();
        assert!(diagnose_after_startup(&lab.dir).starts_with("ManualReview:"));
        assert_eq!(std::fs::read(&p.active).unwrap(), original);
        assert_eq!(std::fs::read(&sidecar).unwrap(), b"test marker");
    }
}