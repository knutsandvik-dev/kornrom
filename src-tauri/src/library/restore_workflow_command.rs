//! E7 Complete candidate: read-only workflow and explicit production gate.
//! No file mutation, no queueing and no catalog replacement.
use serde::Serialize;
use tauri::Manager;
use super::startup_restore::{startup_decision, RestorePaths, StartupDecision};

pub const PRODUCTION_RESTORE_ENABLED: bool = false;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreWorkflow {
    pub phase: String,
    pub can_queue: bool,
    pub can_replace: bool,
    pub next_step: String,
    pub safeguards: Vec<String>,
}

fn describe_with_gate(paths: &RestorePaths, enabled: bool) -> RestoreWorkflow {
    let decision = startup_decision(paths);
    let (phase, next_step) = match &decision {
        StartupDecision::NoPending => ("idle", "Velg en backup for å kontrollere eller gjenopprette"),
        StartupDecision::Queued(_) => ("queued", "Start LUMORA på nytt for å fullføre gjenopprettingen"),
        StartupDecision::InspectPrepared => ("prepared", "Klargjort – byttes ut ved neste rene oppstart"),
        StartupDecision::ManualReview(_) => ("review", "Undersøk gjenopprettingsfilene manuelt"),
    };
    RestoreWorkflow {
        phase: phase.into(),
        can_queue: enabled && matches!(decision, StartupDecision::NoPending),
        can_replace: enabled,
        next_step: next_step.into(),
        safeguards: vec![
            "Tar alltid en verifisert sikkerhetskopi av nåværende katalog før bytte".into(),
            "Bytter kun ved neste oppstart når ingen SQLite WAL/SHM-filer finnes".into(),
            "Ruller automatisk tilbake ved feil og sletter aldri originale kopier".into(),
        ],
    }
}

fn describe(paths: &RestorePaths) -> RestoreWorkflow {
    describe_with_gate(paths, PRODUCTION_RESTORE_ENABLED)
}

#[tauri::command]
pub async fn get_restore_workflow(app: tauri::AppHandle) -> Result<RestoreWorkflow, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || describe(&RestorePaths::in_dir(&data_dir)))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn production_restore_release_gate_is_disabled() {
        assert!(!PRODUCTION_RESTORE_ENABLED);
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-release-gate-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let workflow = describe(&RestorePaths::in_dir(&base));
        assert!(!workflow.can_queue);
        assert!(!workflow.can_replace);
        let _ = std::fs::remove_dir_all(base);
    }
    #[test]
    fn workflow_blocks_queueing_when_pending_request_exists() {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-phase7-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("pending-catalog-restore.txt"), b"missing.sqlite").unwrap();
        let workflow = describe_with_gate(&RestorePaths::in_dir(&base), true);
        assert!(!workflow.can_queue);
        assert!(workflow.can_replace);
        let prod_workflow = describe(&RestorePaths::in_dir(&base));
        assert!(!prod_workflow.can_queue);
        assert_eq!(prod_workflow.can_replace, PRODUCTION_RESTORE_ENABLED);
        let _ = std::fs::remove_dir_all(base);
    }
    #[test]
    fn workflow_enables_queueing_when_idle() {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-workflow-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let workflow = describe_with_gate(&RestorePaths::in_dir(&base), true);
        assert!(workflow.can_queue);
        assert!(workflow.can_replace);
        let _ = std::fs::remove_dir_all(base);
    }
}