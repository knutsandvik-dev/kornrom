//! Lokal, eksperimentell lesing av filmkant-/emulsjonstekst via systemets `tesseract`.
//! Ingen nettverkskall, eksklusive tempfiler (`create_new`), `spawn_blocking`,
//! tidsavbrudd per stripe og automatisk opprydding.

use serde::Serialize;
use std::fs::OpenOptions;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use std::sync::OnceLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const MAX_STRIPS: usize = 8;
const MAX_STRIP_BYTES: usize = 4 * 1024 * 1024;
const MAX_OCR_OUTPUT_BYTES: u64 = 64 * 1024;
const OCR_TIMEOUT: Duration = Duration::from_secs(15);
const PNG_MAGIC: [u8; 8] = [137, 80, 78, 71, 13, 10, 26, 10];

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FilmEdgeOcrResult {
    pub ocr_available: bool,
    pub text: String,
    pub message: String,
}

struct TempFileGuard(PathBuf);
impl Drop for TempFileGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_file(&self.0);
    }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn has_tesseract() -> bool {
    static CACHED: OnceLock<bool> = OnceLock::new();
    *CACHED.get_or_init(|| {
        Command::new("tesseract")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    })
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn has_tesseract() -> bool {
    false
}

fn write_exclusive_temp_png(idx: usize, bytes: &[u8]) -> Result<PathBuf, String> {
    let pid = std::process::id();
    for attempt in 0..8_u32 {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let path = std::env::temp_dir().join(format!("skimre_edge_{pid}_{ts}_{idx}_{attempt}.png"));
        let mut opts = OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(bytes) {
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("Kunne ikke skrive tempfil: {e}"));
                }
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Kunne ikke opprette tempfil: {e}")),
        }
    }
    Err("Kunne ikke opprette unik tempfil for OCR.".into())
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
fn run_tesseract_with_timeout(path: &PathBuf, timeout: Duration) -> Option<String> {
    let mut child = Command::new("tesseract")
        .arg(path)
        .arg("stdout")
        .args(["--psm", "11", "-l", "eng"])
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    // Les stdout i egen tråd med øvre grense for å hindre pipe-deadlock.
    let stdout = child.stdout.take()?;
    let reader = std::thread::spawn(move || {
        let mut buf = Vec::new();
        let _ = stdout.take(MAX_OCR_OUTPUT_BYTES).read_to_end(&mut buf);
        buf
    });

    let start = Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                let buf = reader.join().ok()?;
                if !status.success() {
                    return None;
                }
                let s = String::from_utf8_lossy(&buf).trim().to_string();
                return (!s.is_empty()).then_some(s);
            }
            Ok(None) => {
                if start.elapsed() >= timeout {
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = reader.join();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(50));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                let _ = reader.join();
                return None;
            }
        }
    }
}

#[cfg(any(target_os = "ios", target_os = "android"))]
fn run_tesseract_with_timeout(_path: &PathBuf, _timeout: Duration) -> Option<String> {
    None
}

#[tauri::command]
pub async fn read_film_edge_text(strips: Vec<Vec<u8>>) -> Result<FilmEdgeOcrResult, String> {
    if strips.len() > MAX_STRIPS {
        return Err("For mange filmkantstriper".into());
    }

    tauri::async_runtime::spawn_blocking(move || {
        if strips.is_empty() {
            return Ok(FilmEdgeOcrResult {
                ocr_available: has_tesseract(),
                text: String::new(),
                message: String::new(),
            });
        }
        if !has_tesseract() {
            return Ok(FilmEdgeOcrResult {
                ocr_available: false,
                text: String::new(),
                message: "Lokal OCR (tesseract) er ikke installert på maskinen. Installer f.eks. «tesseract-ocr» for å lese filmkanttekst automatisk.".into(),
            });
        }

        let mut parts = Vec::new();
        for (idx, bytes) in strips.iter().enumerate() {
            if bytes.len() > MAX_STRIP_BYTES || bytes.len() < 8 || bytes[..8] != PNG_MAGIC {
                continue;
            }
            let path = write_exclusive_temp_png(idx, bytes)?;
            let _guard = TempFileGuard(path.clone());
            if let Some(text) = run_tesseract_with_timeout(&path, OCR_TIMEOUT) {
                parts.push(text);
            }
        }

        Ok(FilmEdgeOcrResult {
            ocr_available: true,
            text: parts.join(" | "),
            message: String::new(),
        })
    })
    .await
    .map_err(|e| format!("OCR-oppgave avbrutt: {e}"))?
}
