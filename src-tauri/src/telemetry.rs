//! Frivillig, anonym GDPR-vennlig bruksstatistikk (opt-in, AV som standard).
//! Sender ALDRI bilder, filnavn, stier, bruker-ID eller cookies. Kun { app, version, os, arch }.

use std::collections::HashMap;
use std::time::Duration;
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use tauri::Manager;

pub const DEFAULT_TELEMETRY_ENDPOINT: &str = "https://skimre-stats.knut-sandvik.workers.dev";

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AnonymousPingPayload {
    pub app: &'static str,
    pub version: &'static str,
    pub os: &'static str,
    pub arch: &'static str,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StatEntry {
    pub key: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageStats {
    pub endpoint: String,
    pub total_pings: i64,
    pub by_day: Vec<StatEntry>,
    pub by_os: Vec<StatEntry>,
    pub by_version: Vec<StatEntry>,
    pub by_country: Vec<StatEntry>,
}

pub fn build_minimal_payload() -> AnonymousPingPayload {
    AnonymousPingPayload {
        app: "skimre",
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

pub fn effective_endpoint(cfg: &crate::app_config::AppConfig) -> String {
    cfg.telemetry_endpoint
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_TELEMETRY_ENDPOINT)
        .to_string()
}

/// Howard Hinnant civil-from-days returning UTC `YYYY-MM-DD`. Zero extra dependencies.
pub fn today_utc_ymd() -> String {
    let secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;
    let z = secs.div_euclid(86_400) + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = if m <= 2 { y + 1 } else { y };
    format!("{year:04}-{m:02}-{d:02}")
}

pub fn validate_telemetry_endpoint(raw: &str) -> Result<&str, String> {
    let s = raw.trim();
    if s.is_empty() {
        return Err("Ingen statistikk-URL er satt.".into());
    }
    if s.len() > 256 {
        return Err("Statistikk-URL er for lang.".into());
    }
    if !s.starts_with("https://") {
        return Err("Statistikk-URL må bruke https://.".into());
    }
    if s.chars()
        .any(|c| c.is_control() || c.is_whitespace() || matches!(c, '?' | '#' | '@' | '"' | '\'' | '|'))
    {
        return Err("Ugyldige tegn i statistikk-URL.".into());
    }
    let host = s["https://".len()..].split('/').next().unwrap_or("");
    let lower = host.to_ascii_lowercase();
    if lower.is_empty()
        || lower == "localhost"
        || lower.starts_with("localhost:")
        || lower.starts_with("127.")
        || lower.starts_with("[::1]")
    {
        return Err("Statistikk-URL kan ikke peke til localhost.".into());
    }
    Ok(s)
}

fn post_ping_blocking(url: &str, body: &str) -> Result<(), String> {
    crate::net::https_post_json(url, body, Duration::from_secs(8))
        .map_err(|e| format!("Serveren tok ikke imot statistikk-ping: {e}"))
}

pub fn parse_usage_stats(endpoint: String, raw_json: &str) -> Result<UsageStats, String> {
    let map: HashMap<String, i64> =
        serde_json::from_str(raw_json).map_err(|e| format!("Ugyldig statistikk-JSON: {e}"))?;
    let mut total_pings = 0_i64;
    let mut by_day = Vec::new();
    let mut by_os = Vec::new();
    let mut by_version = Vec::new();
    let mut by_country = Vec::new();

    for (k, v) in map {
        if let Some(day) = k.strip_prefix("total:") {
            total_pings += v.max(0);
            by_day.push(StatEntry {
                key: day.to_string(),
                count: v.max(0),
            });
        } else if let Some(os) = k.strip_prefix("os:") {
            by_os.push(StatEntry {
                key: os.to_string(),
                count: v.max(0),
            });
        } else if let Some(ver) = k.strip_prefix("ver:") {
            by_version.push(StatEntry {
                key: ver.to_string(),
                count: v.max(0),
            });
        } else if let Some(country) = k.strip_prefix("country:") {
            by_country.push(StatEntry {
                key: country.to_string(),
                count: v.max(0),
            });
        }
    }

    by_day.sort_by(|a, b| b.key.cmp(&a.key));
    by_day.truncate(14);
    by_os.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.key.cmp(&b.key)));
    by_version.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| b.key.cmp(&a.key)));
    by_country.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.key.cmp(&b.key)));

    Ok(UsageStats {
        endpoint,
        total_pings,
        by_day,
        by_os,
        by_version,
        by_country,
    })
}

#[tauri::command]
pub async fn send_anonymous_ping(app: tauri::AppHandle) -> Result<AnonymousPingPayload, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let cfg = crate::app_config::load_from_dir(&data_dir);
    if !cfg.telemetry_opt_in {
        return Err("Anonym bruksstatistikk er slått av.".into());
    }
    let raw_url = effective_endpoint(&cfg);
    let url = validate_telemetry_endpoint(&raw_url)?.to_string();
    let payload = build_minimal_payload();
    let body = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || post_ping_blocking(&url, &body))
        .await
        .map_err(|e| format!("Statistikk-ping avbrutt: {e}"))??;

    Ok(payload)
}

/// Sends at most one anonymous ping per UTC day when the user has explicitly opted in.
#[tauri::command]
pub async fn maybe_send_daily_ping(app: tauri::AppHandle) -> Result<bool, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let mut cfg = crate::app_config::load_from_dir(&data_dir);
    if !cfg.telemetry_opt_in {
        return Ok(false);
    }
    let today = today_utc_ymd();
    if cfg.telemetry_last_ping_day.as_deref() == Some(today.as_str()) {
        return Ok(false);
    }
    let raw_url = effective_endpoint(&cfg);
    let url = validate_telemetry_endpoint(&raw_url)?.to_string();
    let payload = build_minimal_payload();
    let body = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || post_ping_blocking(&url, &body))
        .await
        .map_err(|e| format!("Daglig ping avbrutt: {e}"))??;

    cfg.telemetry_last_ping_day = Some(today);
    let _ = crate::app_config::save_to_dir(&data_dir, cfg);
    Ok(true)
}

/// Fetches aggregated anonymous usage counts (called ONLY on explicit button click).
#[tauri::command]
pub async fn get_usage_stats(app: tauri::AppHandle) -> Result<UsageStats, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let cfg = crate::app_config::load_from_dir(&data_dir);
    let raw_url = effective_endpoint(&cfg);
    let url = validate_telemetry_endpoint(&raw_url)?.to_string();
    let token = cfg
        .telemetry_read_token
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty());

    let url_clone = url.clone();
    let raw = tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let auth_hdr = token.map(|tok| format!("Authorization: Bearer {tok}"));
        let mut headers: Vec<(&str, &str)> = vec![("User-Agent", "Skimre")];
        if let Some(ref val) = auth_hdr {
            if let Some(rest) = val.strip_prefix("Authorization: ") {
                headers.push(("Authorization", rest));
            }
        }
        crate::net::https_get_text(
            &url_clone,
            &headers,
            Duration::from_secs(10),
            0,
            1_048_576,
        )
        .map_err(|err_txt| {
            if err_txt.contains("401") || err_txt.contains("403") {
                "Tilgang nektet (sjekk valgfritt lesetoken i Innstillinger).".into()
            } else {
                format!("Kunne ikke hente bruksstatistikk fra telleren: {err_txt}")
            }
        })
    })
    .await
    .map_err(|e| format!("Statistikkhenting avbrutt: {e}"))??;

    parse_usage_stats(url, &raw)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_https_telemetry_endpoint_strictly() {
        assert!(validate_telemetry_endpoint(DEFAULT_TELEMETRY_ENDPOINT).is_ok());
        assert!(validate_telemetry_endpoint("https://stats.example.eu/ping").is_ok());
        assert!(validate_telemetry_endpoint("http://stats.example.eu/ping").is_err());
        assert!(validate_telemetry_endpoint("https://localhost/ping").is_err());
        assert!(validate_telemetry_endpoint("https://user:pass@stats.example.eu/ping").is_err());
        assert!(validate_telemetry_endpoint("https://stats.example.eu/ping?x=1").is_err());
    }

    #[test]
    fn payload_contains_zero_personal_data() {
        let p = build_minimal_payload();
        let json = serde_json::to_value(&p).expect("serialize");
        let obj = json.as_object().expect("object");
        assert_eq!(obj.len(), 4);
        assert!(obj.contains_key("app"));
        assert!(obj.contains_key("version"));
        assert!(obj.contains_key("os"));
        assert!(obj.contains_key("arch"));
    }

    #[test]
    fn parses_worker_usage_stats_json() {
        let raw = r#"{
            "total:2026-12-24": 3,
            "total:2026-12-25": 7,
            "os:linux": 6,
            "os:windows": 4,
            "ver:0.3.0-beta.61": 10,
            "country:NO": 8,
            "country:SE": 2
        }"#;
        let s = parse_usage_stats(DEFAULT_TELEMETRY_ENDPOINT.into(), raw).expect("parse");
        assert_eq!(s.total_pings, 10);
        assert_eq!(s.by_day[0].key, "2026-12-25");
        assert_eq!(s.by_os[0].key, "linux");
        assert_eq!(s.by_country[0].key, "NO");
        assert_eq!(today_utc_ymd().len(), 10);
    }

    #[test]
    fn falls_back_to_default_endpoint() {
        let cfg = crate::app_config::AppConfig::default();
        assert_eq!(effective_endpoint(&cfg), DEFAULT_TELEMETRY_ENDPOINT);
    }
}
