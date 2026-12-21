//! Read-only diagnostics for catalog restore. No catalog mutation.
use serde::Serialize;
use tauri::Manager;
use super::startup_restore::{startup_decision, RestorePaths, StartupDecision};
use super::restore_recovery_plan::{inspect, recommend, RecoveryAction, RecoveryPaths};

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
    pub recovery_action: String,
}

#[tauri::command]
pub async fn get_restore_status(app: tauri::AppHandle) -> Result<RestoreStatus, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || {
        let paths = RestorePaths::in_dir(&data_dir);
        let (status, message) = match startup_decision(&paths) {
            StartupDecision::NoPending => ("none", "Ingen gjenoppretting i kø".to_string()),
            StartupDecision::Queued(_) => ("queued", "Gjenoppretting venter på neste oppstart".to_string()),
            StartupDecision::InspectPrepared => ("prepared", "Klargjort – fullføres automatisk ved neste rene oppstart".to_string()),
            StartupDecision::ManualReview(reason) => ("review", format!("Manuell kontroll kreves: {reason}")),
        };
        // Independent read-only assessment of interrupted or completed swaps.
        // An inspection error must be visible to the user, never silently ignored.
        let recovery_paths = RecoveryPaths::in_dir(&data_dir);
        let recovery_action = match inspect(&recovery_paths) {
            Ok(snapshot) => match recommend(&snapshot) {
                RecoveryAction::NoAction => "Ingen tiltak".to_string(),
                RecoveryAction::PreparedForReview => "Klargjort: manuell kontroll kreves".to_string(),
                RecoveryAction::InterruptedNeedsReview => "Avbrutt: manuell kontroll kreves".to_string(),
                RecoveryAction::CompletedNeedsVerification => "Fullført: kontroller katalogen".to_string(),
                RecoveryAction::ManualReview(reason) => format!("Manuell kontroll: {reason}"),
            },
            Err(error) => format!("Kan ikke lese gjenopprettingstilstand: {error}"),
        };
        let sidecar = |suffix: &str| std::path::PathBuf::from(format!("{}{}", paths.active.display(), suffix)).exists();
        Ok(RestoreStatus {
            status: status.into(), message,
            recovery_action,
            has_request: paths.request.exists(), has_state: paths.state.exists(),
            has_wal: sidecar("-wal"), has_shm: sidecar("-shm"), has_journal: sidecar("-journal"),
        })
    })
    .await
    .map_err(|e| e.to_string())?
}