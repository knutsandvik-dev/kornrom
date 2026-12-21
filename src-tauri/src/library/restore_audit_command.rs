//! E7 consolidated, read-only recovery audit. No file changes or restart.
use serde::Serialize;
use tauri::Manager;
use super::restore_recovery_plan::{inspect, recommend, RecoveryAction, RecoveryPaths};
use super::startup_restore::{startup_decision, RestorePaths, StartupDecision};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreAudit {
    pub startup_state: String,
    pub recovery_action: String,
    pub blocking_reasons: Vec<String>,
    pub replacement_enabled: bool,
    pub request_exists: bool,
    pub state_exists: bool,
}

fn audit(data_dir: &std::path::Path) -> RestoreAudit {
    let paths = RestorePaths::in_dir(data_dir);
    let recovery = RecoveryPaths::in_dir(data_dir);
    let mut blocking_reasons = Vec::new();
    let startup_state = match startup_decision(&paths) {
        StartupDecision::NoPending => "idle".to_string(),
        StartupDecision::Queued(_) => "queued".to_string(),
        StartupDecision::InspectPrepared => "prepared".to_string(),
        StartupDecision::ManualReview(reason) => {
            blocking_reasons.push(reason);
            "manual_review".to_string()
        }
    };
    let recovery_action = match inspect(&recovery) {
        Ok(snapshot) => match recommend(&snapshot) {
            RecoveryAction::NoAction => "none".to_string(),
            RecoveryAction::PreparedForReview => "prepared_review".to_string(),
            RecoveryAction::InterruptedNeedsReview => {
                blocking_reasons.push("Interrupted replacement: manual inspection required".into());
                "interrupted".to_string()
            }
            RecoveryAction::CompletedNeedsVerification => "verify_completed".to_string(),
            RecoveryAction::ManualReview(reason) => {
                blocking_reasons.push(reason);
                "manual_review".to_string()
            }
        },
        Err(error) => {
            blocking_reasons.push(format!("Unreadable restore state: {error}"));
            "error".to_string()
        }
    };
    if !paths.active.is_file() {
        blocking_reasons.push("Active catalog file is missing".into());
    }
    if paths.original.exists() || paths.prepared.exists() {
        blocking_reasons.push("Existing restore artifacts require inspection".into());
    }
    RestoreAudit {
        startup_state, recovery_action, blocking_reasons,
        replacement_enabled: super::restore_workflow_command::PRODUCTION_RESTORE_ENABLED,
        request_exists: paths.request.exists(),
        state_exists: paths.state.exists(),
    }
}

#[tauri::command]
pub async fn get_restore_audit(app: tauri::AppHandle) -> Result<RestoreAudit, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || audit(&data_dir))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};
    struct Fixture { path: std::path::PathBuf }
    impl Fixture {
        fn new() -> Self {
            let n = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
            let path = std::env::temp_dir().join(format!("kornrom-e7-audit-{}-{n}", std::process::id()));
            std::fs::create_dir_all(&path).unwrap(); Self { path }
        }
    }
    impl Drop for Fixture { fn drop(&mut self) { let _ = std::fs::remove_dir_all(&self.path); } }
    #[test]
    fn e7_audit_empty_is_safe_and_read_only() {
        let f = Fixture::new();
        let result = audit(&f.path);
        assert_eq!(result.startup_state, "idle");
        assert_eq!(result.replacement_enabled, super::super::restore_workflow_command::PRODUCTION_RESTORE_ENABLED);
        assert!(!result.request_exists);
        assert!(!result.state_exists);
        assert!(!f.path.join("pending-catalog-restore.txt").exists());
    }
    #[test]
    fn e7_audit_corrupt_state_requires_review() {
        let f = Fixture::new();
        std::fs::write(f.path.join("catalog-restore-state.txt"), b"invalid").unwrap();
        let result = audit(&f.path);
        assert!(!result.blocking_reasons.is_empty());
        assert!(result.state_exists);
    }
    #[test]
    fn e7_audit_pending_request_is_not_executed() {
        let f = Fixture::new();
        let req = f.path.join("pending-catalog-restore.txt");
        std::fs::write(&req, b"missing.sqlite").unwrap();
        let result = audit(&f.path);
        assert!(!result.blocking_reasons.is_empty());
        assert_eq!(std::fs::read(&req).unwrap(), b"missing.sqlite");
    }
    #[test]
    fn e7_audit_leftover_prepared_file_is_reported() {
        let f = Fixture::new();
        std::fs::write(f.path.join("katalog-restore-prepared.sqlite"), b"test").unwrap();
        let result = audit(&f.path);
        assert!(result.blocking_reasons.iter().any(|r| r.contains("artifacts")));
    }
}