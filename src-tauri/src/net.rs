//! Ren Rust HTTPS-klient (`ureq` + `rustls` + `webpki-roots`) uten avhengighet
//! til ekstern `curl` / `curl.exe`. Virker likt på Linux, Windows, macOS og iOS/iPadOS.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::Path;
use std::time::Duration;

fn build_agent(timeout: Duration, max_redirects: u32) -> ureq::Agent {
    let connect_timeout = timeout.min(Duration::from_secs(15));
    ureq::AgentBuilder::new()
        .timeout_connect(connect_timeout)
        .timeout_read(timeout)
        .timeout_write(connect_timeout)
        .redirects(max_redirects)
        .build()
}

fn ensure_https(url: &str) -> Result<(), String> {
    if !url.starts_with("https://") {
        return Err("Bare HTTPS-URL-er er tillatt.".into());
    }
    Ok(())
}

/// Utfører en HTTPS GET med streng tidsgrense, omdirigeringsgrense og maks størrelse i minne.
pub fn https_get_bytes(
    url: &str,
    headers: &[(&str, &str)],
    timeout: Duration,
    max_redirects: u32,
    max_bytes: u64,
) -> Result<Vec<u8>, String> {
    ensure_https(url)?;
    let agent = build_agent(timeout, max_redirects);
    let mut req = agent.get(url);
    for (k, v) in headers {
        req = req.set(k, v);
    }
    let resp = req.call().map_err(|e| match e {
        ureq::Error::Status(code, _) => format!("HTTP {code}"),
        ureq::Error::Transport(t) => format!("Nettverksfeil: {t}"),
    })?;
    ensure_https(resp.get_url())?;

    let mut reader = resp.into_reader().take(max_bytes.saturating_add(1));
    let mut buf = Vec::new();
    reader
        .read_to_end(&mut buf)
        .map_err(|e| format!("Kunne ikke lese svar: {e}"))?;
    if buf.len() as u64 > max_bytes {
        return Err(format!("Svaret oversteg tillatt grense ({max_bytes} byte)."));
    }
    Ok(buf)
}

/// Utfører en HTTPS GET og returnerer gyldig UTF-8 tekst.
pub fn https_get_text(
    url: &str,
    headers: &[(&str, &str)],
    timeout: Duration,
    max_redirects: u32,
    max_bytes: u64,
) -> Result<String, String> {
    let bytes = https_get_bytes(url, headers, timeout, max_redirects, max_bytes)?;
    String::from_utf8(bytes).map_err(|e| format!("Ugyldig UTF-8: {e}"))
}

/// Strømmer en HTTPS GET direkte til `tmp_path` med maks størrelsesgrense og `sync_all`.
/// Ved feil slettes `tmp_path` automatisk.
pub fn https_download_to_file(
    url: &str,
    tmp_path: &Path,
    headers: &[(&str, &str)],
    timeout: Duration,
    max_redirects: u32,
    max_bytes: u64,
) -> Result<u64, String> {
    ensure_https(url)?;
    let _ = fs::remove_file(tmp_path);
    let agent = build_agent(timeout, max_redirects);
    let mut req = agent.get(url);
    for (k, v) in headers {
        req = req.set(k, v);
    }
    let resp = req.call().map_err(|e| match e {
        ureq::Error::Status(code, _) => format!("HTTP {code}"),
        ureq::Error::Transport(t) => format!("Nettverksfeil: {t}"),
    })?;
    if let Err(e) = ensure_https(resp.get_url()) {
        return Err(e);
    }

    let result = (|| -> Result<u64, String> {
        let mut reader = resp.into_reader();
        let mut file =
            File::create(tmp_path).map_err(|e| format!("Kunne ikke opprette tempfil: {e}"))?;
        let mut buf = [0_u8; 64 * 1024];
        let mut total = 0_u64;
        loop {
            let n = reader
                .read(&mut buf)
                .map_err(|e| format!("Kunne ikke lese nedlasting: {e}"))?;
            if n == 0 {
                break;
            }
            total = total.saturating_add(n as u64);
            if total > max_bytes {
                return Err(format!(
                    "Nedlastingen oversteg tillatt grense ({max_bytes} byte)."
                ));
            }
            file.write_all(&buf[..n])
                .map_err(|e| format!("Kunne ikke skrive tempfil: {e}"))?;
        }
        file.sync_all()
            .map_err(|e| format!("Kunne ikke synkronisere tempfil: {e}"))?;
        Ok(total)
    })();

    if result.is_err() {
        let _ = fs::remove_file(tmp_path);
    }
    result
}

/// Utfører en HTTPS POST med JSON-kropp uten omdirigeringer.
pub fn https_post_json(url: &str, body: &str, timeout: Duration) -> Result<(), String> {
    ensure_https(url)?;
    let agent = build_agent(timeout, 0);
    let _resp = agent
        .post(url)
        .set("Content-Type", "application/json")
        .set("User-Agent", "Skimre")
        .send_string(body)
        .map_err(|e| match e {
            ureq::Error::Status(code, _) => format!("HTTP {code}"),
            ureq::Error::Transport(t) => format!("Nettverksfeil: {t}"),
        })?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_non_https_urls() {
        assert!(ensure_https("http://example.com/file").is_err());
        assert!(ensure_https("file:///etc/passwd").is_err());
        assert!(ensure_https("ftp://example.com/file").is_err());
        assert!(ensure_https("https://example.com/file").is_ok());
    }
}
