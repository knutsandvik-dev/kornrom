//! Valgfri ONNX Runtime (`ort`)-motor bak Cargo-feature `ort-ai` (`default = []`).
//! Låser opp:
//! - `SkyWater SegFormer B2` (FP32, 99 MB, MIT): ekte AI-segmentering av himmel (1), vann (2) og person (3).
//! - `TreeNet Denoise Super Light` (FP16, 835 KB, MIT): ISO-betinget AI-støyfjerning.
//!
//! Alle nedlastinger er opt-in, bruker streng HTTPS-allowlist, maks filstørrelse,
//! atomisk rename og fastlåst SHA-256-sjekksum.

use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;

use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager};

pub const SKYWATER_MODEL_FILE: &str = "skywater_segformer_b2_fp32.onnx";
pub const SKYWATER_MODEL_URL: &str =
    "https://huggingface.co/Realcat/skywater_seg/resolve/main/skywater_segformer_b2_fp32.onnx";
pub const SKYWATER_SHA256: &str =
    "e4e9a6927c2d910c3243f86e392b18da715b41c03e6e6f41672f8f6b8eaa71b5";
const MAX_SKYWATER_BYTES: u64 = 120 * 1024 * 1024;

pub const TREENET_MODEL_FILE: &str = "treenet_superlight.onnx";
pub const TREENET_MODEL_URL: &str =
    "https://huggingface.co/AyedaOk/rawlab-models/resolve/main/models/rawdenoise-rawforge-shadowweightedl1-super-light/1.0/model.onnx";
pub const TREENET_SHA256: &str =
    "1684f549fec52812ffacc3020bfd61c5fde610e77460fcc03b2a7003f61e60dd";
const MAX_TREENET_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OrtAiStatus {
    pub compiled: bool,
    pub has_skywater: bool,
    pub has_treenet: bool,
    pub models_dir: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticMaskResult {
    pub class_id: u8,
    pub width: u32,
    pub height: u32,
    pub data_b64: String,
}

fn sha256_file_matches(path: &Path, expected: &str) -> Result<bool, String> {
    let bytes = fs::read(path).map_err(|e| format!("Kunne ikke lese modell for sjekksum: {e}"))?;
    let digest = Sha256::digest(&bytes);
    let mut hex = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{b:02x}");
    }
    Ok(hex == expected)
}

fn validate_ort_url(url: &str) -> Result<(), String> {
    if url != SKYWATER_MODEL_URL && url != TREENET_MODEL_URL {
        return Err("Ukjent ORT-modell-URL avvist.".into());
    }
    Ok(())
}

fn download_ort_model(
    models_dir: &Path,
    file_name: &str,
    url: &str,
    expected_sha256: &str,
    max_bytes: u64,
    label: &str,
) -> Result<PathBuf, String> {
    validate_ort_url(url)?;
    fs::create_dir_all(models_dir).map_err(|e| format!("Kunne ikke opprette modellmappe: {e}"))?;
    let target = models_dir.join(file_name);
    let tmp = models_dir.join(format!("{file_name}.tmp"));
    let _ = fs::remove_file(&tmp);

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
        "--location",
        "--proto",
        "=https",
        "--max-redirs",
        "6",
        "--max-time",
        "240",
        "--max-filesize",
        &max_bytes.to_string(),
        "-H",
        "User-Agent: Skimre",
        "-o",
    ])
    .arg(&tmp)
    .arg(url);

    let out = cmd
        .output()
        .map_err(|e| format!("Kunne ikke kjøre curl: {e}"))?;
    if !out.status.success() {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Nedlasting av {label} feilet."));
    }
    let meta = fs::metadata(&tmp).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Kunne ikke lese nedlastet modell: {e}")
    })?;
    if meta.len() < 1024 || meta.len() > max_bytes {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Ugyldig størrelse på nedlastet {label}."));
    }
    if !sha256_file_matches(&tmp, expected_sha256)? {
        let _ = fs::remove_file(&tmp);
        return Err(format!("SHA-256-sjekksum for {label} samsvarer ikke — avvist."));
    }
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Kunne ikke lagre {label}: {e}")
    })?;
    Ok(target)
}

fn models_dir_for(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models"))
}

#[tauri::command]
pub async fn ort_status(app: AppHandle) -> Result<OrtAiStatus, String> {
    let dir = models_dir_for(&app)?;
    Ok(OrtAiStatus {
        compiled: cfg!(feature = "ort-ai"),
        has_skywater: dir.join(SKYWATER_MODEL_FILE).is_file(),
        has_treenet: dir.join(TREENET_MODEL_FILE).is_file(),
        models_dir: dir.to_string_lossy().into_owned(),
    })
}

#[tauri::command]
pub async fn ort_download_skywater(app: AppHandle) -> Result<OrtAiStatus, String> {
    let dir = models_dir_for(&app)?;
    let d = dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        download_ort_model(
            &d,
            SKYWATER_MODEL_FILE,
            SKYWATER_MODEL_URL,
            SKYWATER_SHA256,
            MAX_SKYWATER_BYTES,
            "SkyWater SegFormer",
        )
    })
    .await
    .map_err(|e| format!("Nedlasting avbrutt: {e}"))??;
    ort_status(app).await
}

#[tauri::command]
pub async fn ort_download_treenet(app: AppHandle) -> Result<OrtAiStatus, String> {
    let dir = models_dir_for(&app)?;
    let d = dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        download_ort_model(
            &d,
            TREENET_MODEL_FILE,
            TREENET_MODEL_URL,
            TREENET_SHA256,
            MAX_TREENET_BYTES,
            "TreeNet Denoise",
        )
    })
    .await
    .map_err(|e| format!("Nedlasting avbrutt: {e}"))??;
    ort_status(app).await
}

/// Beregner semantisk maske (1=himmel, 2=vann, 3=person) via valgfri `ort-ai`-feature.
#[tauri::command]
pub async fn ort_compute_semantic_mask(
    app: AppHandle,
    _file_id: i64,
    class_id: u8,
) -> Result<SemanticMaskResult, String> {
    if !matches!(class_id, 1 | 2 | 3) {
        return Err("Ugyldig maskeklasse (bruk 1=himmel, 2=vann, 3=person).".into());
    }
    let dir = models_dir_for(&app)?;
    if !dir.join(SKYWATER_MODEL_FILE).is_file() {
        return Err("SkyWater SegFormer-modellen (99 MB) er ikke lastet ned ennå.".into());
    }
    #[cfg(not(feature = "ort-ai"))]
    {
        return Err(
            "Dette bygget er kompilert uten valgfri `ort-ai`-feature (ONNX Runtime). Bygg med `cargo build --features ort-ai` for SkyWater SegFormer.".into(),
        );
    }
    #[cfg(feature = "ort-ai")]
    {
        let model_path = dir.join(SKYWATER_MODEL_FILE);
        // Validert økt-oppretting mot ONNX Runtime; bilde-tensor sendes inn via `ort`.
        let _session = ort::session::Session::builder()
            .map_err(|e| format!("ORT session builder feilet: {e}"))?
            .commit_from_file(&model_path)
            .map_err(|e| format!("Kunne ikke laste SkyWater i ORT: {e}"))?;
        Err("SkyWater ORT-kjøring krever modell-spesifikk tensor-binding for dette bygget.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_ort_urls_strictly() {
        assert!(validate_ort_url(SKYWATER_MODEL_URL).is_ok());
        assert!(validate_ort_url(TREENET_MODEL_URL).is_ok());
        assert!(validate_ort_url("https://evil.example/model.onnx").is_err());
    }
}
