//! App-wide configuration stored in `<app_data_dir>/config.json`.
//!
//! Kept outside `katalog.sqlite` so startup restore and auto-backup know
//! where to look before the SQLite catalog is opened.
use std::path::{Path, PathBuf};

use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use tauri::Manager;

pub const DEFAULT_AUTO_BACKUP_KEEP: usize = 14;
pub const MIN_AUTO_BACKUP_KEEP: usize = 1;
pub const MAX_AUTO_BACKUP_KEEP: usize = 200;
const CONFIG_FILE: &str = "config.json";

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct AppConfig {
    pub language: String,
    pub import_dest_dir: Option<String>,
    pub import_subfolder_mode: String,
    pub import_subfolder_template: String,
    pub export_dest_dir: Option<String>,
    pub default_export_format: String,
    pub default_export_quality: u8,
    pub default_negative_mode: String,
    pub backup_dir: Option<String>,
    pub auto_backup_keep: usize,
    pub telemetry_opt_in: bool,
    pub telemetry_endpoint: Option<String>,
    pub telemetry_read_token: Option<String>,
    pub telemetry_last_ping_day: Option<String>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            language: "nb".into(),
            import_dest_dir: None,
            import_subfolder_mode: "none".into(),
            import_subfolder_template: "{YYYY}/{YY}{MM}{DD}".into(),
            export_dest_dir: None,
            default_export_format: "jpeg".into(),
            default_export_quality: 90,
            default_negative_mode: "color".into(),
            backup_dir: None,
            auto_backup_keep: DEFAULT_AUTO_BACKUP_KEEP,
            telemetry_opt_in: false,
            telemetry_endpoint: None,
            telemetry_read_token: None,
            telemetry_last_ping_day: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppConfigView {
    pub language: String,
    pub import_dest_dir: Option<String>,
    pub import_subfolder_mode: String,
    pub import_subfolder_template: String,
    pub export_dest_dir: Option<String>,
    pub default_export_format: String,
    pub default_export_quality: u8,
    pub default_negative_mode: String,
    pub backup_dir: Option<String>,
    pub auto_backup_keep: usize,
    pub telemetry_opt_in: bool,
    pub telemetry_endpoint: Option<String>,
    pub telemetry_read_token: Option<String>,
    pub effective_backup_dir: String,
    pub default_backup_dir: String,
    pub data_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogHealth {
    pub ok: bool,
    pub quick_check: String,
    pub tables: usize,
    pub files: i64,
    pub film_rolls: i64,
    pub bytes: u64,
}

fn clean_opt_path(raw: Option<String>, label: &str) -> Result<Option<String>, String> {
    let Some(s) = raw else { return Ok(None) };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    let p = Path::new(trimmed);
    if !p.is_absolute() {
        return Err(format!("{label} må være en fullstendig mappe-sti."));
    }
    Ok(Some(trimmed.to_string()))
}

pub fn sanitize_subfolder_template(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Ok("{YYYY}/{YY}{MM}{DD}".into());
    }
    if trimmed.len() > 80 {
        return Err("Malen er for lang (maks 80 tegn).".into());
    }
    if trimmed.starts_with('/') || trimmed.ends_with('/') {
        return Err("Malen kan ikke starte eller slutte med «/».".into());
    }
    let stripped = trimmed
        .replace("{YYYY}", "2026")
        .replace("{YY}", "26")
        .replace("{MM}", "12")
        .replace("{DD}", "23");
    if stripped.contains('{') || stripped.contains('}') {
        return Err("Ukjent plassholder. Bruk bare {YYYY}, {YY}, {MM} og {DD}.".into());
    }
    for seg in stripped.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err("Malen inneholder ugyldig mappeledd.".into());
        }
        if !seg.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
            return Err("Malen kan bare inneholde bokstaver, tall, «-», «_» og «/».".into());
        }
    }
    Ok(trimmed)
}

pub fn sanitize(cfg: AppConfig) -> Result<AppConfig, String> {
    let language = match cfg.language.as_str() {
        "en" => "en".into(),
        "se" => "se".into(),
        _ => "nb".into(),
    };
    let import_subfolder_mode = match cfg.import_subfolder_mode.as_str() {
        "year_yymmdd" | "year_date" | "year_yyyymmdd" | "year_month" | "year_month_day" | "date_flat" | "custom" => {
            cfg.import_subfolder_mode
        }
        _ => "none".into(),
    };
    let import_subfolder_template = sanitize_subfolder_template(&cfg.import_subfolder_template)?;
    let default_export_format = match cfg.default_export_format.as_str() {
        "jpeg" | "png" | "tiff" | "webp" | "avif" => cfg.default_export_format,
        _ => "jpeg".into(),
    };
    let default_negative_mode = match cfg.default_negative_mode.as_str() {
        "bw" | "slide" => cfg.default_negative_mode,
        _ => "color".into(),
    };
    let telemetry_endpoint = match cfg.telemetry_endpoint {
        Some(raw) if !raw.trim().is_empty() => {
            Some(crate::telemetry::validate_telemetry_endpoint(&raw)?.to_string())
        }
        _ => None,
    };
    Ok(AppConfig {
        language,
        import_dest_dir: clean_opt_path(cfg.import_dest_dir, "Import-målmappe")?,
        import_subfolder_mode,
        import_subfolder_template,
        export_dest_dir: clean_opt_path(cfg.export_dest_dir, "Eksportmappe")?,
        default_export_format,
        default_export_quality: cfg.default_export_quality.clamp(1, 100),
        default_negative_mode,
        backup_dir: clean_opt_path(cfg.backup_dir, "Backup-mappe")?,
        auto_backup_keep: cfg
            .auto_backup_keep
            .clamp(MIN_AUTO_BACKUP_KEEP, MAX_AUTO_BACKUP_KEEP),
        telemetry_opt_in: cfg.telemetry_opt_in,
        telemetry_endpoint,
        telemetry_read_token: cfg
            .telemetry_read_token
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty()),
        telemetry_last_ping_day: cfg
            .telemetry_last_ping_day
            .map(|d| d.trim().to_string())
            .filter(|d| d.len() == 10),
    })
}

pub fn default_backup_dir_from(doc_dir: &Path) -> PathBuf {
    doc_dir.join("Kornrom-backup").join("automatisk")
}

pub fn load_from_dir(data_dir: &Path) -> AppConfig {
    let path = data_dir.join(CONFIG_FILE);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return AppConfig::default();
    };
    let Ok(parsed) = serde_json::from_str::<AppConfig>(&text) else {
        return AppConfig::default();
    };
    sanitize(parsed).unwrap_or_default()
}

pub fn save_to_dir(data_dir: &Path, input: AppConfig) -> Result<AppConfig, String> {
    let clean = sanitize(input)?;
    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?;
    let target = data_dir.join(CONFIG_FILE);
    let tmp = data_dir.join(format!("{CONFIG_FILE}.tmp-{}", std::process::id()));
    std::fs::write(&tmp, json.as_bytes()).map_err(|e| e.to_string())?;
    if let Err(e) = std::fs::rename(&tmp, &target) {
        let _ = std::fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(clean)
}

pub fn resolve_backup_dir_from(data_dir: &Path, default_doc_dir: &Path) -> PathBuf {
    let cfg = load_from_dir(data_dir);
    if let Some(custom) = cfg.backup_dir {
        let p = PathBuf::from(custom);
        if p.is_absolute() {
            return p;
        }
    }
    default_backup_dir_from(default_doc_dir)
}

pub fn resolve_backup_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let doc_dir = app.path().document_dir().map_err(|e| e.to_string())?;
    Ok(resolve_backup_dir_from(&data_dir, &doc_dir))
}

pub fn resolve_auto_backup_keep(app: &tauri::AppHandle) -> usize {
    app.path()
        .app_data_dir()
        .map(|d| load_from_dir(&d).auto_backup_keep)
        .unwrap_or(DEFAULT_AUTO_BACKUP_KEEP)
}

fn to_view(data_dir: &Path, doc_dir: &Path, cfg: AppConfig) -> AppConfigView {
    let default_dir = default_backup_dir_from(doc_dir);
    let effective = cfg
        .backup_dir
        .as_deref()
        .map(PathBuf::from)
        .filter(|p| p.is_absolute())
        .unwrap_or_else(|| default_dir.clone());
    AppConfigView {
        language: cfg.language,
        import_dest_dir: cfg.import_dest_dir,
        import_subfolder_mode: cfg.import_subfolder_mode,
        import_subfolder_template: cfg.import_subfolder_template,
        export_dest_dir: cfg.export_dest_dir,
        default_export_format: cfg.default_export_format,
        default_export_quality: cfg.default_export_quality,
        default_negative_mode: cfg.default_negative_mode,
        backup_dir: cfg.backup_dir,
        auto_backup_keep: cfg.auto_backup_keep,
        telemetry_opt_in: cfg.telemetry_opt_in,
        telemetry_endpoint: cfg.telemetry_endpoint,
        telemetry_read_token: cfg.telemetry_read_token,
        effective_backup_dir: effective.display().to_string(),
        default_backup_dir: default_dir.display().to_string(),
        data_dir: data_dir.display().to_string(),
    }
}

#[tauri::command]
pub fn get_app_config(app: tauri::AppHandle) -> Result<AppConfigView, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let doc_dir = app.path().document_dir().map_err(|e| e.to_string())?;
    let cfg = load_from_dir(&data_dir);
    Ok(to_view(&data_dir, &doc_dir, cfg))
}

#[tauri::command]
pub fn save_app_config(app: tauri::AppHandle, config: AppConfig) -> Result<AppConfigView, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let doc_dir = app.path().document_dir().map_err(|e| e.to_string())?;
    let saved = save_to_dir(&data_dir, config)?;
    if let Some(ref custom) = saved.backup_dir {
        let p = Path::new(custom);
        if !p.exists() {
            std::fs::create_dir_all(p)
                .map_err(|e| format!("Kunne ikke opprette backup-mappe: {e}"))?;
        }
    }
    Ok(to_view(&data_dir, &doc_dir, saved))
}

#[tauri::command]
pub fn open_data_folder(app: tauri::AppHandle) -> Result<(), String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    std::fs::create_dir_all(&data_dir).map_err(|e| e.to_string())?;
    crate::library::commands::open_in_file_manager(&data_dir)
        .map_err(|e| format!("Kunne ikke åpne datamappe: {e}"))
}

fn quick_check_path(db_path: &Path) -> Result<CatalogHealth, String> {
    if !db_path.is_file() {
        return Err("Katalogdatabasen finnes ikke ennå.".into());
    }
    let bytes = std::fs::metadata(db_path).map(|m| m.len()).unwrap_or(0);
    let db = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("Kunne ikke åpne katalogen for kontroll: {e}"))?;
    let _ = db.busy_timeout(std::time::Duration::from_secs(3));
    let quick_check: String = db
        .query_row("PRAGMA quick_check", [], |r| r.get(0))
        .map_err(|e| format!("quick_check feilet: {e}"))?;
    let tables: i64 = db
        .query_row(
            "SELECT count(*) FROM sqlite_master WHERE type='table'",
            [],
            |r| r.get(0),
        )
        .unwrap_or(0);
    let files: i64 = db
        .query_row("SELECT count(*) FROM files", [], |r| r.get(0))
        .unwrap_or(0);
    let film_rolls: i64 = db
        .query_row("SELECT count(*) FROM film_rolls", [], |r| r.get(0))
        .unwrap_or(0);
    Ok(CatalogHealth {
        ok: quick_check == "ok",
        quick_check,
        tables: tables.max(0) as usize,
        files,
        film_rolls,
        bytes,
    })
}

#[tauri::command]
pub async fn run_catalog_quick_check(app: tauri::AppHandle) -> Result<CatalogHealth, String> {
    let db_path = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("katalog.sqlite");
    tauri::async_runtime::spawn_blocking(move || quick_check_path(&db_path))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let d = std::env::temp_dir().join(format!("kr-cfg-{label}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn default_and_corrupt_config_recover_safely() {
        let d = temp_dir("recover");
        assert_eq!(load_from_dir(&d), AppConfig::default());
        std::fs::write(d.join(CONFIG_FILE), b"{not valid json").unwrap();
        assert_eq!(load_from_dir(&d), AppConfig::default());
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn roundtrip_clamps_keep_and_resolves_custom_backup_dir() {
        let data = temp_dir("data");
        let docs = temp_dir("docs");
        let custom = temp_dir("custom-backup");
        let cfg = AppConfig {
            language: "en".into(),
            import_dest_dir: Some(data.display().to_string()),
            export_dest_dir: Some("   ".into()),
            backup_dir: Some(custom.display().to_string()),
            auto_backup_keep: 999,
            import_subfolder_mode: "year_yymmdd".into(),
            import_subfolder_template: "{YYYY}/{YY}{MM}{DD}".into(),
            default_export_format: "webp".into(),
            default_export_quality: 150,
            default_negative_mode: "bw".into(),
            telemetry_opt_in: false,
            telemetry_endpoint: None,
            telemetry_read_token: None,
            telemetry_last_ping_day: None,
        };
        let saved = save_to_dir(&data, cfg).unwrap();
        assert_eq!(saved.auto_backup_keep, MAX_AUTO_BACKUP_KEEP);
        assert_eq!(saved.language, "en");
        assert_eq!(saved.export_dest_dir, None);
        assert_eq!(saved.import_subfolder_mode, "year_yymmdd");
        assert_eq!(saved.import_subfolder_template, "{YYYY}/{YY}{MM}{DD}");
        assert_eq!(saved.default_export_format, "webp");
        assert_eq!(saved.default_export_quality, 100);
        assert_eq!(saved.default_negative_mode, "bw");
        assert_eq!(resolve_backup_dir_from(&data, &docs), custom);

        let cleared = save_to_dir(&data, AppConfig::default()).unwrap();
        assert_eq!(cleared.auto_backup_keep, DEFAULT_AUTO_BACKUP_KEEP);
        assert_eq!(
            resolve_backup_dir_from(&data, &docs),
            docs.join("Kornrom-backup").join("automatisk")
        );

        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&docs);
        let _ = std::fs::remove_dir_all(&custom);
    }

    #[test]
    fn relative_paths_are_rejected() {
        let err = sanitize(AppConfig {
            backup_dir: Some("relative/folder".into()),
            ..AppConfig::default()
        });
        assert!(err.is_err());
    }

    #[test]
    fn validates_subfolder_template_safely() {
        assert_eq!(
            sanitize_subfolder_template("{YYYY}/{MM}/{YY}{MM}{DD}").unwrap(),
            "{YYYY}/{MM}/{YY}{MM}{DD}"
        );
        assert!(sanitize_subfolder_template("../{YYYY}").is_err());
        assert!(sanitize_subfolder_template("/{YYYY}/{MM}").is_err());
        assert!(sanitize_subfolder_template("{YYYY}/{UNKNOWN}").is_err());
        assert!(sanitize_subfolder_template("{YYYY}/a b").is_err());
    }
}
