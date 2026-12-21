//! Restore preview only. No queue, no file changes, no catalog replacement.
use serde::Serialize;
use tauri::Manager;
use super::backup_restore::{resolve_backup, validate_backup};
use super::startup_restore::{startup_decision, RestorePaths, StartupDecision};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePreview {
    pub name: String,
    pub eligible: bool,
    pub reasons: Vec<String>,
    pub warning: String,
}

fn assess_preview(backup_dir: &std::path::Path, data_dir: &std::path::Path, name: &str) -> RestorePreview {
    let mut reasons = Vec::new();
    match resolve_backup(backup_dir, name) {
        Ok(backup) => if let Err(e) = validate_backup(&backup) { reasons.push(format!("Ugyldig backup: {e}")); },
        Err(e) => reasons.push(format!("Backup ikke godkjent: {e}")),
    }
    let paths = RestorePaths::in_dir(data_dir);
    if !matches!(startup_decision(&paths), StartupDecision::NoPending) {
        reasons.push("Gjenoppretting er allerede registrert eller krever kontroll".into());
    }
    for suffix in ["-wal", "-shm", "-journal"] {
        let sidecar = std::path::PathBuf::from(format!("{}{}", paths.active.display(), suffix));
        if sidecar.exists() { reasons.push(format!("SQLite-journalfil finnes: {suffix}")); }
    }
    if !paths.active.is_file() { reasons.push("Aktiv katalog mangler".into()); }
    if paths.original.exists() || paths.prepared.exists() {
        reasons.push("Filer fra tidligere klargjoring finnes".into());
    }
    RestorePreview {
        name: name.into(), eligible: reasons.is_empty(), reasons,
        warning: "Kontrollen endrer ingen filer. Hvis du velger «Gjenopprett …», kjøres gjenopprettingen ved neste oppstart med automatisk sikkerhetskopi først.".into(),
    }
}

#[tauri::command]
pub async fn preview_catalog_restore(app: tauri::AppHandle, name: String) -> Result<RestorePreview, String> {
    let backup_dir = app.path().document_dir().map_err(|e| e.to_string())?
        .join("Kornrom-backup").join("automatisk");
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    tauri::async_runtime::spawn_blocking(move || assess_preview(&backup_dir, &data_dir, &name))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn e7_preview_rejects_unknown_backup_without_writing() {
        let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-preview-{}-{stamp}", std::process::id()));
        let backup = base.join("backups");
        let data = base.join("data");
        std::fs::create_dir_all(&backup).unwrap();
        std::fs::create_dir_all(&data).unwrap();
        let result = assess_preview(&backup, &data, "../bad.sqlite");
        assert!(!result.eligible);
        assert!(!data.join("pending-catalog-restore.txt").exists());
        let _ = std::fs::remove_dir_all(base);
    }
}