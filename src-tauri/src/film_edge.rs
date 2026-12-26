//! Lokal, eksperimentell lesing av filmkant-/emulsjonstekst via systemets `tesseract`.
//! Ingen nettverkskall, streng størrelsesgrense per stripe og automatisk opprydding av tempfiler.

use serde::Serialize;
use std::path::PathBuf;
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_STRIPS: usize = 8;
const MAX_STRIP_BYTES: usize = 4 * 1024 * 1024;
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

fn has_tesseract() -> bool {
    Command::new("tesseract")
        .arg("--version")
        .output()
        .map(|o| o.status.success())
        .unwrap_or(false)
}

#[tauri::command]
pub async fn read_film_edge_text(strips: Vec<Vec<u8>>) -> Result<FilmEdgeOcrResult, String> {
    if strips.is_empty() {
        return Ok(FilmEdgeOcrResult {
            ocr_available: has_tesseract(),
            text: String::new(),
            message: String::new(),
        });
    }
    if strips.len() > MAX_STRIPS {
        return Err("For mange filmkantstriper".into());
    }
    if !has_tesseract() {
        return Ok(FilmEdgeOcrResult {
            ocr_available: false,
            text: String::new(),
            message: "Lokal OCR (tesseract) er ikke installert på maskinen. Installer f.eks. «tesseract-ocr» for å lese filmkanttekst automatisk.".into(),
        });
    }

    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let pid = std::process::id();
    let mut parts = Vec::new();

    for (idx, bytes) in strips.iter().enumerate() {
        if bytes.len() > MAX_STRIP_BYTES || bytes.len() < 8 || bytes[..8] != PNG_MAGIC {
            continue;
        }
        let path = std::env::temp_dir().join(format!("skimre_edge_{pid}_{ts}_{idx}.png"));
        std::fs::write(&path, bytes).map_err(|e| format!("Kunne ikke skrive tempfil: {e}"))?;
        let _guard = TempFileGuard(path.clone());
        let out = Command::new("tesseract")
            .arg(&path)
            .arg("stdout")
            .args(["--psm", "11", "-l", "eng"])
            .output();
        if let Ok(output) = out {
            if output.status.success() {
                let s = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !s.is_empty() {
                    parts.push(s);
                }
            }
        }
    }

    Ok(FilmEdgeOcrResult {
        ocr_available: true,
        text: parts.join(" | "),
        message: String::new(),
    })
}
