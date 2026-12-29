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

fn is_forbidden_ipv4(ip: std::net::Ipv4Addr) -> bool {
    let o = ip.octets();
    // 0.0.0.0/8 ("this network" / unspecified 0.0.0.0)
    o[0] == 0
        // 127.0.0.0/8 loopback
        || o[0] == 127
        // 10.0.0.0/8 RFC1918 private
        || o[0] == 10
        // 172.16.0.0/12 RFC1918 private
        || (o[0] == 172 && (16..=31).contains(&o[1]))
        // 192.168.0.0/16 RFC1918 private
        || (o[0] == 192 && o[1] == 168)
        // 169.254.0.0/16 link-local / cloud metadata
        || (o[0] == 169 && o[1] == 254)
        // 100.64.0.0/10 CGNAT (RFC 6598)
        || (o[0] == 100 && (o[1] & 0b1100_0000) == 64)
        // 224.0.0.0/4 multicast, 240.0.0.0/4 reserved, 255.255.255.255 broadcast
        || o[0] >= 224
}

fn is_forbidden_ipv6(ip: std::net::Ipv6Addr) -> bool {
    let seg = ip.segments();
    let oct = ip.octets();
    // ::1 loopback or :: unspecified
    if ip.is_loopback() || ip.is_unspecified() || ip.is_multicast() {
        return true;
    }
    // fe80::/10 link-local
    if (seg[0] & 0xffc0) == 0xfe80 {
        return true;
    }
    // fc00::/7 unique-local (fc00::..fdff::)
    if (oct[0] & 0xfe) == 0xfc {
        return true;
    }
    // ::ffff:0:0/96 IPv4-mapped IPv6 (reject entire ::ffff:... prefix)
    if seg[0..5] == [0, 0, 0, 0, 0] && seg[5] == 0xffff {
        return true;
    }
    // ::/96 deprecated IPv4-compatible IPv6 (e.g. [::127.0.0.1])
    if seg[0..6] == [0, 0, 0, 0, 0, 0] {
        return true;
    }
    // ::ffff:0:0:0/96 SIIT IPv4-translated IPv6
    if seg[0..6] == [0, 0, 0, 0, 0xffff, 0] {
        return true;
    }
    // 64:ff9b::/96 NAT64 well-known prefix embedding forbidden IPv4
    if seg[0] == 0x0064 && seg[1] == 0xff9b && seg[2..6] == [0, 0, 0, 0] {
        let embedded = std::net::Ipv4Addr::from((u32::from(seg[6]) << 16) | u32::from(seg[7]));
        if is_forbidden_ipv4(embedded) {
            return true;
        }
    }
    // 2002::/16 6to4 prefix embedding forbidden IPv4
    if seg[0] == 0x2002 {
        let embedded = std::net::Ipv4Addr::from((u32::from(seg[1]) << 16) | u32::from(seg[2]));
        if is_forbidden_ipv4(embedded) {
            return true;
        }
    }
    false
}

fn validate_port(port_str: &str) -> Result<u16, String> {
    if port_str.is_empty() || !port_str.bytes().all(|b| b.is_ascii_digit()) {
        return Err("Ugyldig port i statistikk-URL.".into());
    }
    let port: u16 = port_str
        .parse()
        .map_err(|_| "Ugyldig port i statistikk-URL.".to_string())?;
    if port == 0 {
        return Err("Ugyldig port i statistikk-URL.".into());
    }
    Ok(port)
}

/// Returns normalized lowercase HTTPS authority (`host` or `host:port`, with default `:443` omitted)
/// for comparing whether two telemetry endpoints point to the same origin host.
pub fn telemetry_endpoint_authority(endpoint: Option<&str>) -> String {
    let url = endpoint
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or(DEFAULT_TELEMETRY_ENDPOINT);
    let authority = url
        .strip_prefix("https://")
        .unwrap_or(url)
        .split('/')
        .next()
        .unwrap_or("");

    if let Some(rest) = authority.strip_prefix('[') {
        if let Some((ip_part, after)) = rest.split_once(']') {
            let ip_norm = ip_part
                .parse::<std::net::Ipv6Addr>()
                .map(|ip| ip.to_string())
                .unwrap_or_else(|_| ip_part.to_ascii_lowercase());
            let port = after.strip_prefix(':').and_then(|p| p.parse::<u16>().ok());
            return match port {
                Some(p) if p != 443 => format!("[{ip_norm}]:{p}"),
                _ => format!("[{ip_norm}]"),
            };
        }
    }

    let (host, port) = match authority.split_once(':') {
        Some((h, p)) => (h, p.parse::<u16>().ok()),
        None => (authority, None),
    };
    let host_norm = host.trim_end_matches('.').to_ascii_lowercase();
    match port {
        Some(p) if p != 443 => format!("{host_norm}:{p}"),
        _ => host_norm,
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
    if s.chars().any(|c| {
        c.is_control()
            || c.is_whitespace()
            || matches!(c, '?' | '#' | '@' | '"' | '\'' | '|' | '\\')
    }) {
        return Err("Ugyldige tegn i statistikk-URL.".into());
    }
    let authority = s["https://".len()..].split('/').next().unwrap_or("");
    if authority.is_empty() {
        return Err("Statistikk-URL mangler vertsnavn.".into());
    }

    if authority.starts_with('[') {
        let Some(end_bracket) = authority.find(']') else {
            return Err("Ugyldig IPv6-adresse i statistikk-URL.".into());
        };
        let ipv6_str = &authority[1..end_bracket];
        let after = &authority[end_bracket + 1..];
        if !after.is_empty() {
            let Some(port_str) = after.strip_prefix(':') else {
                return Err("Ugyldig port etter IPv6-adresse i statistikk-URL.".into());
            };
            validate_port(port_str)?;
        }
        if ipv6_str.contains('%') {
            return Err("IPv6-soneidentifikator tillates ikke i statistikk-URL.".into());
        }
        let ipv6: std::net::Ipv6Addr = ipv6_str
            .parse()
            .map_err(|_| "Ugyldig IPv6-adresse i statistikk-URL.".to_string())?;
        if is_forbidden_ipv6(ipv6) {
            return Err("Statistikk-URL kan ikke peke til lokale eller private nettverk.".into());
        }
        return Ok(s);
    }

    if authority.contains('[') || authority.contains(']') {
        return Err("Ugyldige klammer i statistikk-URL.".into());
    }

    let host_raw = if let Some((h, port_str)) = authority.split_once(':') {
        validate_port(port_str)?;
        h
    } else {
        authority
    };

    let host = host_raw.trim_end_matches('.');
    if host.is_empty() {
        return Err("Statistikk-URL mangler vertsnavn.".into());
    }

    let lower = host.to_ascii_lowercase();
    if lower == "localhost"
        || lower.ends_with(".localhost")
        || lower.ends_with(".local")
        || lower == "ip6-localhost"
        || lower == "ip6-loopback"
    {
        return Err("Statistikk-URL kan ikke peke til localhost eller lokale adresser.".into());
    }

    if let Ok(ipv4) = host.parse::<std::net::Ipv4Addr>() {
        if is_forbidden_ipv4(ipv4) {
            return Err("Statistikk-URL kan ikke peke til lokale eller private nettverk.".into());
        }
        return Ok(s);
    }

    // Non-IPv4 hostnames must be valid multi-label public DNS names whose TLD starts with an ASCII letter.
    // This rejects inet_aton SSRF bypasses (decimal integers like 2130706433, hex 0x7f000001, octal 0177.0.0.1,
    // shorthand 127.1 / 10.1) as well as single-label intranet hosts.
    let labels: Vec<&str> = lower.split('.').collect();
    if labels.len() < 2 {
        return Err("Statistikk-URL må bruke et gyldig offentlig domenenavn.".into());
    }
    for label in &labels {
        if label.is_empty()
            || label.len() > 63
            || label.starts_with('-')
            || label.ends_with('-')
            || !label.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
        {
            return Err("Ugyldig vertsnavn i statistikk-URL.".into());
        }
    }
    let tld = labels[labels.len() - 1];
    if !tld.as_bytes()[0].is_ascii_alphabetic() {
        return Err("Statistikk-URL kan ikke bruke numeriske eller ikke-standard IP-formater.".into());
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
        assert!(validate_telemetry_endpoint("https://stats.example.eu:8443/ping").is_ok());
        assert!(validate_telemetry_endpoint("https://1.1.1.1/ping").is_ok());
        assert!(validate_telemetry_endpoint("https://172.15.255.255/ping").is_ok());
        assert!(validate_telemetry_endpoint("https://172.32.0.1/ping").is_ok());
        assert!(validate_telemetry_endpoint("https://100.63.255.255/ping").is_ok());
        assert!(validate_telemetry_endpoint("https://100.128.0.1/ping").is_ok());
        assert!(validate_telemetry_endpoint("https://[2606:4700:4700::1111]/ping").is_ok());
        assert!(validate_telemetry_endpoint("https://[2606:4700:4700::1111]:8443/ping").is_ok());

        assert!(validate_telemetry_endpoint("http://stats.example.eu/ping").is_err());
        assert!(validate_telemetry_endpoint("https://localhost/ping").is_err());
        assert!(validate_telemetry_endpoint("https://user:pass@stats.example.eu/ping").is_err());
        assert!(validate_telemetry_endpoint("https://stats.example.eu/ping?x=1").is_err());
    }

    #[test]
    fn rejects_all_ipv4_and_ipv6_ssrf_bypass_vectors() {
        let blocked = [
            // Localhost & local hostnames
            "https://localhost:8443/ping",
            "https://localhost./ping",
            "https://sub.localhost/ping",
            "https://nas.local/ping",
            "https://ip6-localhost/ping",
            "https://intranet-single-label/ping",
            // IPv4 loopback (127.0.0.0/8) & unspecified (0.0.0.0/8)
            "https://127.0.0.1/ping",
            "https://127.0.0.1./ping",
            "https://127.255.255.254:8443/ping",
            "https://0.0.0.0/ping",
            "https://0.1.2.3/ping",
            // IPv4 link-local / cloud IMDS (169.254.0.0/16)
            "https://169.254.169.254/latest/meta-data",
            "https://169.254.0.1/ping",
            // IPv4 RFC1918 private (10/8, 172.16/12, 192.168/16)
            "https://10.0.0.1/ping",
            "https://10.255.255.254/ping",
            "https://172.16.0.1/ping",
            "https://172.31.255.254/ping",
            "https://192.168.0.1/ping",
            "https://192.168.255.254/ping",
            // IPv4 CGNAT (100.64.0.0/10)
            "https://100.64.0.1/ping",
            "https://100.100.100.100/ping",
            "https://100.127.255.254/ping",
            // IPv4 multicast & broadcast
            "https://224.0.0.1/ping",
            "https://255.255.255.255/ping",
            // Non-standard inet_aton IPv4 SSRF bypasses (octal, hex, dword, shorthand)
            "https://2130706433/ping",
            "https://0x7f000001/ping",
            "https://0x7f.0.0.1/ping",
            "https://0177.0.0.1/ping",
            "https://127.1/ping",
            "https://10.1/ping",
            "https://0/ping",
            // IPv6 loopback, unspecified, link-local (fe80::/10), unique-local (fc00::/7)
            "https://[::1]/ping",
            "https://[0:0:0:0:0:0:0:1]:8443/ping",
            "https://::1/ping",
            "https://[::]/ping",
            "https://[fe80::1]/ping",
            "https://[fe80::1%25eth0]/ping",
            "https://[febf:ffff::1]/ping",
            "https://[fc00::1]/ping",
            "https://[fd12:3456:789a::1]/ping",
            // IPv4-mapped IPv6 (::ffff:...) & embedded IPv4 translations
            "https://[::ffff:127.0.0.1]/ping",
            "https://[::ffff:7f00:1]/ping",
            "https://[0:0:0:0:0:ffff:169.254.169.254]/ping",
            "https://[::ffff:10.0.0.1]/ping",
            "https://[::ffff:192.168.1.1]/ping",
            "https://[::ffff:100.64.0.1]/ping",
            "https://[::ffff:8.8.8.8]/ping",
            "https://[::127.0.0.1]/ping",
            "https://[64:ff9b::127.0.0.1]/ping",
            "https://[2002:7f00:1::1]/ping",
            "https://[ff02::1]/ping",
        ];

        for url in blocked {
            assert!(
                validate_telemetry_endpoint(url).is_err(),
                "SSRF vector should have been rejected: {url}"
            );
        }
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
