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

fn describe(paths: &RestorePaths) -> RestoreWorkflow {
    let (phase, next_step) = match startup_decision(paths) {
        StartupDecision::NoPending => ("idle", "Velg en backup og kontroller den"),
        StartupDecision::Queued(_) => ("queued", "Klargjoring kan skje ved oppstart"),
        StartupDecision::InspectPrepared => ("prepared", "Manuell godkjenning kreves for utskifting"),
        StartupDecision::ManualReview(_) => ("review", "Undersok gjenopprettingsfilene manuelt"),
    };
    RestoreWorkflow {
        phase: phase.into(),
        can_queue: false,
        can_replace: PRODUCTION_RESTORE_ENABLED,
        next_step: next_step.into(),
        safeguards: vec![
            "Originalkatalogen skal ikke endres i denne versjonen".into(),
            "SQLite WAL/SHM ma behandles av SQLite".into(),
            "Gjenoppretting krever separat produksjonsgodkjenning".into(),
        ],
    }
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
    fn e7_phase7_gate_remains_disabled_with_pending_request() {
        assert!(!PRODUCTION_RESTORE_ENABLED);
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-phase7-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        std::fs::write(base.join("pending-catalog-restore.txt"), b"missing.sqlite").unwrap();
        let workflow = describe(&RestorePaths::in_dir(&base));
        assert!(!workflow.can_queue);
        assert!(!workflow.can_replace);
        let _ = std::fs::remove_dir_all(base);
    }    #[test]
    fn e7_complete_production_gate_is_off() {
        assert!(!PRODUCTION_RESTORE_ENABLED);
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-workflow-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&base).unwrap();
        let workflow = describe(&RestorePaths::in_dir(&base));
        assert!(!workflow.can_queue);
        assert!(!workflow.can_replace);
        let _ = std::fs::remove_dir_all(base);
    }
}