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
pub const TELEMETRY_TOKEN_MASK: &str = "••••••••";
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
    let telemetry_read_token = match cfg.telemetry_read_token {
        Some(raw) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                None
            } else if trimmed.chars().any(char::is_control) {
                return Err("Lesetoken inneholder ugyldige kontrolltegn.".into());
            } else {
                Some(trimmed.to_string())
            }
        }
        None => None,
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
        telemetry_read_token,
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
    // Tolerate a stored telemetry endpoint/token that a stricter validator now rejects:
    // drop only the telemetry endpoint + token instead of resetting the whole config.
    let mut cfg = match sanitize(parsed.clone()) {
        Ok(clean) => clean,
        Err(_) => sanitize(AppConfig {
            telemetry_endpoint: None,
            telemetry_read_token: None,
            ..parsed
        })
        .unwrap_or_default(),
    };
    cfg.telemetry_read_token = cfg
        .telemetry_read_token
        .filter(|t| t != TELEMETRY_TOKEN_MASK);
    cfg
}

pub fn save_to_dir(data_dir: &Path, input: AppConfig) -> Result<AppConfig, String> {
    let raw_token_input = input
        .telemetry_read_token
        .as_deref()
        .map(str::trim)
        .map(str::to_owned);
    let mut clean = sanitize(input)?;
    let existing = load_from_dir(data_dir);
    let host_changed = crate::telemetry::telemetry_endpoint_authority(
        existing.telemetry_endpoint.as_deref(),
    ) != crate::telemetry::telemetry_endpoint_authority(
        clean.telemetry_endpoint.as_deref(),
    );

    clean.telemetry_read_token = match raw_token_input.as_deref() {
        None | Some("") => None,
        Some(tok) if tok == TELEMETRY_TOKEN_MASK => {
            if host_changed {
                None
            } else {
                existing.telemetry_read_token
            }
        }
        Some(provided) => {
            if host_changed && existing.telemetry_read_token.as_deref() == Some(provided) {
                None
            } else {
                Some(provided.to_string())
            }
        }
    };

    if clean.telemetry_last_ping_day.is_none() && !host_changed {
        clean.telemetry_last_ping_day = existing.telemetry_last_ping_day;
    }

    std::fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let json = serde_json::to_string_pretty(&clean).map_err(|e| e.to_string())?;
    let target = data_dir.join(CONFIG_FILE);
    crate::fs_atomic::write_atomic(&target, json.as_bytes(), Some(0o600))
        .map_err(|e| e.to_string())?;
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

impl AppConfig {
    pub fn to_view(&self, data_dir: &Path, doc_dir: &Path) -> AppConfigView {
        let default_dir = default_backup_dir_from(doc_dir);
        let effective = self
            .backup_dir
            .as_deref()
            .map(PathBuf::from)
            .filter(|p| p.is_absolute())
            .unwrap_or_else(|| default_dir.clone());
        let masked_token = self
            .telemetry_read_token
            .as_deref()
            .map(str::trim)
            .filter(|t| !t.is_empty())
            .map(|_| TELEMETRY_TOKEN_MASK.to_string());
        AppConfigView {
            language: self.language.clone(),
            import_dest_dir: self.import_dest_dir.clone(),
            import_subfolder_mode: self.import_subfolder_mode.clone(),
            import_subfolder_template: self.import_subfolder_template.clone(),
            export_dest_dir: self.export_dest_dir.clone(),
            default_export_format: self.default_export_format.clone(),
            default_export_quality: self.default_export_quality,
            default_negative_mode: self.default_negative_mode.clone(),
            backup_dir: self.backup_dir.clone(),
            auto_backup_keep: self.auto_backup_keep,
            telemetry_opt_in: self.telemetry_opt_in,
            telemetry_endpoint: self.telemetry_endpoint.clone(),
            telemetry_read_token: masked_token,
            effective_backup_dir: effective.display().to_string(),
            default_backup_dir: default_dir.display().to_string(),
            data_dir: data_dir.display().to_string(),
        }
    }
}

pub fn to_view(data_dir: &Path, doc_dir: &Path, cfg: AppConfig) -> AppConfigView {
    cfg.to_view(data_dir, doc_dir)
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

    #[test]
    fn masks_telemetry_token_in_view_preserves_on_sentinel_and_clears_on_host_change() {
        let data = temp_dir("sec04-data");
        let docs = temp_dir("sec04-docs");

        // 1. Initial save with secret bearer token for stats-a.example.eu
        let saved = save_to_dir(
            &data,
            AppConfig {
                telemetry_opt_in: true,
                telemetry_endpoint: Some("https://stats-a.example.eu/ping".into()),
                telemetry_read_token: Some("super-secret-bearer-1".into()),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(saved.telemetry_read_token.as_deref(), Some("super-secret-bearer-1"));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(data.join(CONFIG_FILE))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "config.json must be written with mode 0o600");
        }

        // 2. View masks the token so plaintext is never echoed over IPC.
        let view = saved.to_view(&data, &docs);
        assert_eq!(view.telemetry_read_token.as_deref(), Some(TELEMETRY_TOKEN_MASK));

        // 3. Sending the masked sentinel back with the same host (even a different path or :443) preserves the stored token.
        let preserved = save_to_dir(
            &data,
            AppConfig {
                language: "en".into(),
                telemetry_opt_in: true,
                telemetry_endpoint: Some("https://STATS-A.EXAMPLE.EU:443/v2".into()),
                telemetry_read_token: view.telemetry_read_token.clone(),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(preserved.telemetry_read_token.as_deref(), Some("super-secret-bearer-1"));
        assert_eq!(load_from_dir(&data).telemetry_read_token.as_deref(), Some("super-secret-bearer-1"));

        // 4. Providing a new non-sentinel token updates the stored token.
        let rotated = save_to_dir(
            &data,
            AppConfig {
                telemetry_opt_in: true,
                telemetry_endpoint: Some("https://stats-a.example.eu/v2".into()),
                telemetry_read_token: Some("rotated-secret-2".into()),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(rotated.telemetry_read_token.as_deref(), Some("rotated-secret-2"));

        // 5. Changing endpoint host while sending sentinel clears stored token (blocks exfiltration!).
        let host_changed = save_to_dir(
            &data,
            AppConfig {
                telemetry_opt_in: true,
                telemetry_endpoint: Some("https://stats-b.example.eu/v2".into()),
                telemetry_read_token: Some(TELEMETRY_TOKEN_MASK.into()),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(host_changed.telemetry_read_token, None);
        assert_eq!(host_changed.to_view(&data, &docs).telemetry_read_token, None);
        assert_eq!(load_from_dir(&data).telemetry_read_token, None);

        // 6. Direct struct mutation that changes host (e.g. port change or reverting to None default) also clears old stored token.
        let reseeded = save_to_dir(
            &data,
            AppConfig {
                telemetry_endpoint: Some("https://stats-b.example.eu/v2".into()),
                telemetry_read_token: Some("secret-for-b".into()),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(reseeded.telemetry_read_token.as_deref(), Some("secret-for-b"));

        let port_changed = save_to_dir(
            &data,
            AppConfig {
                telemetry_endpoint: Some("https://stats-b.example.eu:8443/v2".into()),
                ..reseeded
            },
        )
        .unwrap();
        assert_eq!(port_changed.telemetry_read_token, None);

        // 7. Explicit empty string "" clears an existing stored token on the same host.
        let with_tok = save_to_dir(
            &data,
            AppConfig {
                telemetry_read_token: Some("default-host-secret".into()),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(with_tok.telemetry_read_token.as_deref(), Some("default-host-secret"));

        let cleared_empty = save_to_dir(
            &data,
            AppConfig {
                telemetry_read_token: Some("".into()),
                ..AppConfig::default()
            },
        )
        .unwrap();
        assert_eq!(cleared_empty.telemetry_read_token, None);
        assert_eq!(cleared_empty.to_view(&data, &docs).telemetry_read_token, None);

        let _ = std::fs::remove_dir_all(&data);
        let _ = std::fs::remove_dir_all(&docs);
    }
}
