//! Frivillig, anonym GDPR-vennlig bruksstatistikk (opt-in, AV som standard).
//! Sender ALDRI bilder, filnavn, stier, bruker-ID eller cookies. Kun { app, version, os, arch }.

use std::process::Command;

use serde::Serialize;
use tauri::Manager;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct AnonymousPingPayload {
    pub app: &'static str,
    pub version: &'static str,
    pub os: &'static str,
    pub arch: &'static str,
}

pub fn build_minimal_payload() -> AnonymousPingPayload {
    AnonymousPingPayload {
        app: "skimre",
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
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

#[tauri::command]
pub async fn send_anonymous_ping(app: tauri::AppHandle) -> Result<AnonymousPingPayload, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let cfg = crate::app_config::load_from_dir(&data_dir);
    if !cfg.telemetry_opt_in {
        return Err("Anonym bruksstatistikk er slått av.".into());
    }
    let raw_url = cfg.telemetry_endpoint.unwrap_or_default();
    let url = validate_telemetry_endpoint(&raw_url)?.to_string();
    let payload = build_minimal_payload();
    let body = serde_json::to_string(&payload).map_err(|e| e.to_string())?;

    tauri::async_runtime::spawn_blocking(move || -> Result<(), String> {
        #[cfg(target_os = "windows")]
        let mut cmd = {
            use std::os::windows::process::CommandExt;
            let mut c = Command::new("curl.exe");
            c.creation_flags(0x0800_0000);
            c
        };
        #[cfg(not(target_os = "windows"))]
        let mut cmd = Command::new("curl");
        cmd.args([
            "--silent",
            "--show-error",
            "--fail",
            "--proto",
            "=https",
            "--max-time",
            "8",
            "-X",
            "POST",
            "-H",
            "Content-Type: application/json",
            "-d",
            &body,
            &url,
        ]);
        let out = cmd.output().map_err(|e| format!("Kunne ikke sende statistikk (curl): {e}"))?;
        if !out.status.success() {
            return Err("Serveren tok ikke imot statistikk-ping.".into());
        }
        Ok(())
    })
    .await
    .map_err(|e| format!("Statistikk-ping avbrutt: {e}"))??;

    Ok(payload)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_https_telemetry_endpoint_strictly() {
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
}
