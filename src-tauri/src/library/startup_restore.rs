//! v4.7E-7-1: Read-only startup inspection of pending catalog restores.
//! This module never modifies, moves or deletes files. It only reports
//! what startup should do. File replacement is implemented in a later step.

use std::path::{Path, PathBuf};

use super::backup_restore::{
    check_restore_sidecars, read_restore_phase, validate_backup, RestorePhase,
};

pub const REQUEST_FILE: &str = "pending-catalog-restore.txt";
pub const STATE_FILE: &str = "catalog-restore-state.txt";
pub const ACTIVE_FILE: &str = "katalog.sqlite";
pub const ORIGINAL_FILE: &str = "katalog-restore-original.sqlite";
pub const PREPARED_FILE: &str = "katalog-restore-prepared.sqlite";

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
    pub state: PathBuf,
    pub active: PathBuf,
    pub original: PathBuf,
    pub prepared: PathBuf,
}

impl RestorePaths {
    pub fn in_dir(data_dir: &Path) -> Self {
        Self {
            request: data_dir.join(REQUEST_FILE),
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

    // Request only: validate what was queued.
    let content = match std::fs::read_to_string(&paths.request) {
        Ok(c) => c,
        Err(e) => return StartupDecision::ManualReview(format!("unreadable restore request: {e}")),
    };
    let backup = PathBuf::from(content.trim());
    if backup.as_os_str().is_empty() {
        return StartupDecision::ManualReview("empty restore request".into());
    }
    if let Err(e) = validate_backup(&backup) {
        return StartupDecision::ManualReview(format!("queued backup is invalid: {e}"));
    }
    StartupDecision::Queued(backup)
}

/// Called first in setup. Logs the decision and returns it. Read-only.
pub fn inspect_on_startup(data_dir: &Path) -> StartupDecision {
    let decision = startup_decision(&RestorePaths::in_dir(data_dir));
    eprintln!("[kornrom] startup restore check: {decision:?}");
    decision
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
        // Read-only: request still exists with identical content.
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
}