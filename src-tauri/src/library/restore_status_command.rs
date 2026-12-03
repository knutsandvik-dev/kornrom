//! Read-only diagnostics for catalog restore. No catalog mutation.
use serde::Serialize;
use tauri::Manager;
use super::startup_restore::{startup_decision, RestorePaths, StartupDecision};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreStatus {
    pub status: String,
    pub message: String,
    pub has_request: bool,
    pub has_state: bool,
    pub has_wal: bool,
    pub has_shm: bool,
    pub has_journal: bool,
}

#[tauri::command]
pub fn get_restore_status(app: tauri::AppHandle) -> Result<RestoreStatus, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let paths = RestorePaths::in_dir(&data_dir);
    let (status, message) = match startup_decision(&paths) {
        StartupDecision::NoPending => ("none", "Ingen gjenoppretting i ko".to_string()),
        StartupDecision::Queued(_) => ("queued", "Gjenoppretting venter pa neste oppstart".to_string()),
        StartupDecision::InspectPrepared => ("prepared", "Klargjort. Automatisk utskifting er deaktivert".to_string()),
        StartupDecision::ManualReview(reason) => ("review", format!("Manuell kontroll kreves: {reason}")),
    };
    let sidecar = |suffix: &str| std::path::PathBuf::from(format!("{}{}", paths.active.display(), suffix)).exists();
    Ok(RestoreStatus {
        status: status.into(), message,
        has_request: paths.request.exists(), has_state: paths.state.exists(),
        has_wal: sidecar("-wal"), has_shm: sidecar("-shm"), has_journal: sidecar("-journal"),
    })
}