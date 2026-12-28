//! Sikker oppdateringssjekk mot GitHub Releases (ingen tokens, ingen CSP-utvidelse).

use std::cmp::Ordering;
use std::time::Duration;

use serde::{Deserialize, Serialize};

const RELEASES_API_BASE_URL: &str =
    "https://api.github.com/repos/knutsandvik-dev/kornrom/releases?per_page=100";
const RELEASES_STATS_API_URL: &str =
    "https://api.github.com/repos/knutsandvik-dev/kornrom/releases?per_page=100";
const MAX_RELEASE_PAGES: u32 = 3;
const RELEASES_MAX_BYTES: u64 = 4 * 1024 * 1024;
const RELEASES_URL_PREFIX: &str = "https://github.com/knutsandvik-dev/kornrom/releases/";
const DOCS_URL_PREFIX: &str = "https://skimre.photo/";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub current_build: String,
    pub latest_version: String,
    pub latest_tag: String,
    pub release_url: String,
    pub download_url: String,
    pub asset_name: Option<String>,
    pub notes_snippet: String,
    pub update_available: bool,
    pub prerelease: bool,
}

#[derive(Debug, Deserialize)]
struct GhAsset {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    download_count: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseDownloadRow {
    pub tag: String,
    pub total: u64,
    pub linux: u64,
    pub windows: u64,
    pub macos: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReleaseDownloadSummary {
    pub release_count: usize,
    pub total_downloads: u64,
    pub linux_downloads: u64,
    pub windows_downloads: u64,
    pub macos_downloads: u64,
    pub recent: Vec<ReleaseDownloadRow>,
}

#[derive(Debug, Deserialize)]
struct GhRelease {
    tag_name: String,
    html_url: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    body: String,
    #[serde(default)]
    assets: Vec<GhAsset>,
}

pub fn validate_release_url(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.len() > 1024 {
        return Err("Nedlastingslenken er for lang.".into());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '|' | '<' | '>' | '^'))
    {
        return Err("Ugyldige tegn i nedlastingslenken.".into());
    }
    if !trimmed.starts_with(RELEASES_URL_PREFIX) {
        return Err("Ugyldig nedlastingslenke.".into());
    }
    Ok(trimmed)
}

#[derive(Debug, PartialEq, Eq)]
struct ParsedVersion {
    core: (u64, u64, u64),
    pre: Option<Vec<PrePart>>,
}

#[derive(Debug, PartialEq, Eq)]
enum PrePart {
    Num(u64),
    Str(String),
}

fn parse_version(raw: &str) -> Option<ParsedVersion> {
    let s = raw.trim().trim_start_matches(['v', 'V']);
    let (core_s, pre_s) = match s.split_once('-') {
        Some((c, p)) => (c, Some(p)),
        None => (s, None),
    };
    let mut nums = core_s.split('.');
    let major = nums.next()?.parse::<u64>().ok()?;
    let minor = nums.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = nums.next().unwrap_or("0").parse::<u64>().ok()?;
    let pre = pre_s.map(|p| {
        p.split('.')
            .filter(|part| !part.is_empty())
            .map(|part| match part.parse::<u64>() {
                Ok(n) => PrePart::Num(n),
                Err(_) => PrePart::Str(part.to_ascii_lowercase()),
            })
            .collect()
    });
    Some(ParsedVersion {
        core: (major, minor, patch),
        pre,
    })
}

fn compare_versions(a: &str, b: &str) -> Ordering {
    match (parse_version(a), parse_version(b)) {
        (Some(va), Some(vb)) => match va.core.cmp(&vb.core) {
            Ordering::Equal => match (&va.pre, &vb.pre) {
                (None, None) => Ordering::Equal,
                (Some(_), None) => Ordering::Less,
                (None, Some(_)) => Ordering::Greater,
                (Some(pa), Some(pb)) => {
                    for (xa, xb) in pa.iter().zip(pb.iter()) {
                        let ord = match (xa, xb) {
                            (PrePart::Num(na), PrePart::Num(nb)) => na.cmp(nb),
                            (PrePart::Num(_), PrePart::Str(_)) => Ordering::Less,
                            (PrePart::Str(_), PrePart::Num(_)) => Ordering::Greater,
                            (PrePart::Str(sa), PrePart::Str(sb)) => sa.cmp(sb),
                        };
                        if ord != Ordering::Equal {
                            return ord;
                        }
                    }
                    pa.len().cmp(&pb.len())
                }
            },
            other => other,
        },
        _ => Ordering::Equal,
    }
}

fn pick_asset_for_os<'a>(assets: &'a [GhAsset], target_os: &str) -> Option<&'a GhAsset> {
    let preferred: &[&str] = match target_os {
        "linux" => &[".deb", ".appimage"],
        "windows" => &[".exe", ".msi"],
        "macos" => &[".dmg"],
        _ => &[],
    };
    for ext in preferred {
        if let Some(asset) = assets
            .iter()
            .find(|a| a.name.to_ascii_lowercase().ends_with(ext))
        {
            if validate_release_url(&asset.browser_download_url).is_ok() {
                return Some(asset);
            }
        }
    }
    None
}

fn make_notes_snippet(body: &str) -> String {
    let mut lines = Vec::new();
    for line in body.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with("```") || trimmed.starts_with("sudo apt") {
            continue;
        }
        lines.push(trimmed);
        if lines.len() >= 4 {
            break;
        }
    }
    let joined = lines.join("\n");
    if joined.chars().count() > 360 {
        format!("{}…", joined.chars().take(360).collect::<String>())
    } else {
        joined
    }
}

pub fn parse_latest_release(
    json: &str,
    current_version: &str,
    current_build: &str,
    target_os: &str,
) -> Result<UpdateCheckResult, String> {
    let releases: Vec<GhRelease> =
        serde_json::from_str(json).map_err(|e| format!("Ugyldig svar fra GitHub: {e}"))?;
    select_latest_release(releases, current_version, current_build, target_os)
}

fn select_latest_release(
    releases: Vec<GhRelease>,
    current_version: &str,
    current_build: &str,
    target_os: &str,
) -> Result<UpdateCheckResult, String> {
    let best = releases
        .into_iter()
        .filter(|r| !r.draft && parse_version(&r.tag_name).is_some())
        .max_by(|a, b| compare_versions(&a.tag_name, &b.tag_name))
        .ok_or_else(|| "Fant ingen publiserte versjoner på GitHub.".to_string())?;

    let release_url = validate_release_url(&best.html_url)?.to_string();
    let asset = pick_asset_for_os(&best.assets, target_os);
    let download_url = asset
        .map(|a| a.browser_download_url.clone())
        .unwrap_or_else(|| release_url.clone());
    let asset_name = asset.map(|a| a.name.clone());
    let latest_version = best.tag_name.trim_start_matches(['v', 'V']).to_string();
    let update_available = compare_versions(&best.tag_name, current_version) == Ordering::Greater;

    Ok(UpdateCheckResult {
        current_version: current_version.to_string(),
        current_build: current_build.to_string(),
        latest_version,
        latest_tag: best.tag_name,
        release_url,
        download_url,
        asset_name,
        notes_snippet: make_notes_snippet(&best.body),
        update_available,
        prerelease: best.prerelease,
    })
}

fn fetch_url_json(url: &str, max_bytes: u64) -> Result<String, String> {
    crate::net::https_get_text(
        url,
        &[
            ("Accept", "application/vnd.github+json"),
            ("User-Agent", "Skimre"),
        ],
        Duration::from_secs(12),
        3,
        max_bytes,
    )
    .map_err(|e| format!("GitHub-forespørsel feilet: {e}"))
}

fn fetch_all_releases() -> Result<Vec<GhRelease>, String> {
    let mut all = Vec::new();
    for page in 1..=MAX_RELEASE_PAGES {
        let url = format!("{RELEASES_API_BASE_URL}&page={page}");
        let json = fetch_url_json(&url, RELEASES_MAX_BYTES)?;
        let batch: Vec<GhRelease> =
            serde_json::from_str(&json).map_err(|e| format!("Ugyldig svar fra GitHub: {e}"))?;
        let count = batch.len();
        all.extend(batch);
        if count < 100 {
            break;
        }
    }
    Ok(all)
}

pub fn parse_download_stats(json: &str) -> Result<ReleaseDownloadSummary, String> {
    let mut releases: Vec<GhRelease> =
        serde_json::from_str(json).map_err(|e| format!("Ugyldig svar fra GitHub: {e}"))?;
    releases.sort_by(|a, b| compare_versions(&b.tag_name, &a.tag_name));
    let mut total_downloads = 0u64;
    let mut linux_downloads = 0u64;
    let mut windows_downloads = 0u64;
    let mut macos_downloads = 0u64;
    let mut recent = Vec::new();
    let mut release_count = 0usize;

    for rel in releases.into_iter().filter(|r| !r.draft) {
        release_count += 1;
        let mut row_total = 0u64;
        let mut row_lin = 0u64;
        let mut row_win = 0u64;
        let mut row_mac = 0u64;
        for a in rel.assets {
            let n = a.name.to_ascii_lowercase();
            row_total += a.download_count;
            if n.ends_with(".deb") || n.ends_with(".rpm") || n.ends_with(".appimage") {
                row_lin += a.download_count;
            } else if n.ends_with(".exe") || n.ends_with(".msi") {
                row_win += a.download_count;
            } else if n.ends_with(".dmg") || n.ends_with(".app.tar.gz") {
                row_mac += a.download_count;
            }
        }
        total_downloads += row_total;
        linux_downloads += row_lin;
        windows_downloads += row_win;
        macos_downloads += row_mac;
        if recent.len() < 10 {
            recent.push(ReleaseDownloadRow {
                tag: rel.tag_name,
                total: row_total,
                linux: row_lin,
                windows: row_win,
                macos: row_mac,
            });
        }
    }

    Ok(ReleaseDownloadSummary {
        release_count,
        total_downloads,
        linux_downloads,
        windows_downloads,
        macos_downloads,
        recent,
    })
}

#[tauri::command]
pub async fn get_release_downloads() -> Result<ReleaseDownloadSummary, String> {
    let json =
        tauri::async_runtime::spawn_blocking(|| fetch_url_json(RELEASES_STATS_API_URL, RELEASES_MAX_BYTES))
            .await
            .map_err(|e| format!("Nedlastingsstatistikk avbrutt: {e}"))??;
    parse_download_stats(&json)
}

#[tauri::command]
pub async fn check_for_updates() -> Result<UpdateCheckResult, String> {
    let releases = tauri::async_runtime::spawn_blocking(fetch_all_releases)
        .await
        .map_err(|e| format!("Oppdateringssjekk avbrutt: {e}"))??;
    select_latest_release(
        releases,
        env!("CARGO_PKG_VERSION"),
        env!("SKIMRE_BUILD_SHA"),
        std::env::consts::OS,
    )
}

#[tauri::command]
pub async fn open_release_url(url: String) -> Result<(), String> {
    let validated = validate_release_url(&url)?;
    crate::library::commands::open_external_url(validated, "nettleseren")
}

pub fn validate_docs_url(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.len() > 512 {
        return Err("Dokumentasjonslenken er for lang.".into());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '|' | '<' | '>' | '^'))
    {
        return Err("Ugyldige tegn i dokumentasjonslenken.".into());
    }
    if !trimmed.starts_with(DOCS_URL_PREFIX) {
        return Err("Ugyldig dokumentasjonslenke.".into());
    }
    Ok(trimmed)
}

#[tauri::command]
pub async fn open_docs_url(url: String) -> Result<(), String> {
    let validated = validate_docs_url(&url)?;
    crate::library::commands::open_external_url(validated, "nettleseren")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn compares_semver_and_beta_versions() {
        assert_eq!(
            compare_versions("v0.3.0-beta.38", "0.3.0-beta.37"),
            Ordering::Greater
        );
        assert_eq!(
            compare_versions("v0.3.0-beta.10", "0.3.0-beta.9"),
            Ordering::Greater
        );
        assert_eq!(
            compare_versions("v0.3.0-beta.108", "0.3.0-beta.99"),
            Ordering::Greater
        );
        assert_eq!(
            compare_versions("v0.3.0", "0.3.0-beta.99"),
            Ordering::Greater
        );
        assert_eq!(
            compare_versions("0.3.0-beta.37", "v0.3.0-beta.37"),
            Ordering::Equal
        );
        assert_eq!(
            compare_versions("0.3.0-beta.36", "0.3.0-beta.37"),
            Ordering::Less
        );
    }

    #[test]
    fn picks_latest_non_draft_release_and_os_asset() {
        let json = r###"[
          {
            "tag_name": "v0.3.0-beta.99",
            "html_url": "https://github.com/knutsandvik-dev/kornrom/releases/tag/v0.3.0-beta.99",
            "draft": true,
            "prerelease": true,
            "body": "Draft",
            "assets": []
          },
          {
            "tag_name": "v0.3.0-beta.38",
            "html_url": "https://github.com/knutsandvik-dev/kornrom/releases/tag/v0.3.0-beta.38",
            "draft": false,
            "prerelease": true,
            "body": "## Skimre 0.3.0-beta.38\n\n- Ny funksjon\n- Bugfix",
            "assets": [
              {
                "name": "Skimre_0.3.0-beta.38_amd64.deb",
                "browser_download_url": "https://github.com/knutsandvik-dev/kornrom/releases/download/v0.3.0-beta.38/Skimre_0.3.0-beta.38_amd64.deb"
              },
              {
                "name": "Skimre_0.3.0-beta.38_x64-setup.exe",
                "browser_download_url": "https://github.com/knutsandvik-dev/kornrom/releases/download/v0.3.0-beta.38/Skimre_0.3.0-beta.38_x64-setup.exe"
              }
            ]
          },
          {
            "tag_name": "v0.3.0-beta.37",
            "html_url": "https://github.com/knutsandvik-dev/kornrom/releases/tag/v0.3.0-beta.37",
            "draft": false,
            "prerelease": true,
            "body": "Old",
            "assets": []
          }
        ]"###;
        let linux = parse_latest_release(json, "0.3.0-beta.37", "e2da1d7", "linux").unwrap();
        assert!(linux.update_available);
        assert_eq!(linux.latest_version, "0.3.0-beta.38");
        assert_eq!(
            linux.asset_name.as_deref(),
            Some("Skimre_0.3.0-beta.38_amd64.deb")
        );
        let win = parse_latest_release(json, "0.3.0-beta.37", "e2da1d7", "windows").unwrap();
        assert_eq!(
            win.asset_name.as_deref(),
            Some("Skimre_0.3.0-beta.38_x64-setup.exe")
        );
        let mac = parse_latest_release(json, "0.3.0-beta.37", "e2da1d7", "macos").unwrap();
        assert!(mac.asset_name.is_none());
        assert_eq!(mac.download_url, mac.release_url);

        let up_to_date = parse_latest_release(json, "0.3.0-beta.38", "abc1234", "linux").unwrap();
        assert!(!up_to_date.update_available);
    }

    #[test]
    fn picks_beta_108_over_beta_99_when_api_sorts_lexicographically() {
        let json = r###"[
          {
            "tag_name": "v0.3.0-beta.99",
            "html_url": "https://github.com/knutsandvik-dev/kornrom/releases/tag/v0.3.0-beta.99",
            "draft": false,
            "prerelease": true,
            "body": "Old",
            "assets": []
          },
          {
            "tag_name": "v0.3.0-beta.108",
            "html_url": "https://github.com/knutsandvik-dev/kornrom/releases/tag/v0.3.0-beta.108",
            "draft": false,
            "prerelease": true,
            "body": "New",
            "assets": []
          }
        ]"###;
        let res = parse_latest_release(json, "0.3.0-beta.46", "abc1234", "macos").unwrap();
        assert!(res.update_available);
        assert_eq!(res.latest_version, "0.3.0-beta.108");
        assert_eq!(res.latest_tag, "v0.3.0-beta.108");
    }

    #[test]
    fn validates_release_url_strictly() {
        assert!(validate_release_url(
            "https://github.com/knutsandvik-dev/kornrom/releases/tag/v0.3.0-beta.38"
        )
        .is_ok());
        assert!(validate_release_url(
            "https://github.com/knutsandvik-dev/kornrom/releases/download/v0.3.0-beta.38/Skimre.deb"
        )
        .is_ok());
        assert!(validate_release_url("https://github.com/other/repo/releases/tag/v1").is_err());
        assert!(validate_release_url("http://github.com/knutsandvik-dev/kornrom/releases/tag/v1").is_err());
        assert!(validate_release_url(
            "https://github.com/knutsandvik-dev/kornrom/releases/tag/v1\nfoo"
        )
        .is_err());
        assert!(validate_release_url(
            "https://github.com/knutsandvik-dev/kornrom/releases/tag/v1\"foo"
        )
        .is_err());
        assert!(validate_docs_url("https://skimre.photo/no/docs/negative-conversion/").is_ok());
        assert!(validate_docs_url("https://evil.example/docs/").is_err());
        assert!(validate_docs_url("http://skimre.photo/docs/").is_err());
    }
}
