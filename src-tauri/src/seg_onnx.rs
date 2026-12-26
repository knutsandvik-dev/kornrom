//! Lokal AI motiv-/bakgrunnssegmentering med Open Source U2-Netp (`u2netp.onnx`, ~4,4 MB, Apache 2.0).
//! Ren Rust `tract-onnx`-inferens, ingen C++/DLL-avhengighet og ingen skyopplasting.
//! Nedlasting skjer kun når brukeren eksplisitt bekrefter det.

use std::borrow::Cow;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::SystemTime;

use image::{imageops::FilterType, DynamicImage, RgbImage};
use rusqlite::OptionalExtension;
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Manager, State};
use tract_onnx::prelude::*;

use crate::library::{db, LibraryState};

pub const U2NETP_MODEL_FILE: &str = "u2netp.onnx";
pub const U2NETP_MODEL_URL: &str =
    "https://github.com/danielgatis/rembg/releases/download/v0.0.0/u2netp.onnx";
pub const U2NETP_SHA256: &str =
    "309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8";
pub const SILUETA_MODEL_FILE: &str = "silueta.onnx";
pub const SILUETA_MODEL_URL: &str =
    "https://github.com/danielgatis/rembg/releases/download/v0.0.0/silueta.onnx";
pub const SILUETA_SHA256: &str =
    "75da6c8d2f8096ec743d071951be73b4a8bc7b3e51d9a6625d63644f90ffeedb";
const MAX_U2NETP_BYTES: u64 = 12 * 1024 * 1024;
const MAX_SILUETA_BYTES: u64 = 55 * 1024 * 1024;
const MAX_MASK_CACHE_BYTES: u64 = 200 * 1024 * 1024;
const U2NETP_INPUT_SIZE: usize = 320;
const MAX_OUT_MASK_DIM: u32 = 512;

fn verify_file_sha256(path: &Path, expected: &str) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|e| format!("Kunne ikke lese modell for sjekksum: {e}"))?;
    let digest = Sha256::digest(&bytes);
    let mut actual = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut actual, "{b:02x}");
    }
    if actual != expected {
        return Err("SHA-256-sjekksum for U2-Netp samsvarer ikke — nedlastingen ble avvist.".into());
    }
    Ok(())
}

type OnnxPlan = Arc<TypedRunnableModel>;

pub struct U2NetpSegmenter {
    plan: OnnxPlan,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SegStatus {
    pub available: bool,
    pub has_hd: bool,
    pub models_dir: String,
    pub model_file: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SubjectMaskResult {
    pub file_id: i64,
    pub width: u32,
    pub height: u32,
    pub data_b64: String,
    pub cached: bool,
}

#[cfg(test)]
fn validate_u2netp_url(url: &str) -> Result<(), String> {
    if url != U2NETP_MODEL_URL {
        return Err("Ukjent segmenteringsmodell-URL avvist.".into());
    }
    Ok(())
}

pub fn u2netp_model_path(models_dir: &Path) -> PathBuf {
    models_dir.join(U2NETP_MODEL_FILE)
}

pub fn silueta_model_path(models_dir: &Path) -> PathBuf {
    models_dir.join(SILUETA_MODEL_FILE)
}

pub fn find_silueta_model(models_dir: &Path) -> Option<PathBuf> {
    let p = silueta_model_path(models_dir);
    if p.is_file() { Some(p) } else { None }
}

pub fn find_u2netp_model(models_dir: &Path) -> Option<PathBuf> {
    let p = u2netp_model_path(models_dir);
    if p.is_file() {
        Some(p)
    } else {
        None
    }
}

pub fn find_best_seg_model(models_dir: &Path) -> Option<(&'static str, PathBuf)> {
    if let Some(p) = find_silueta_model(models_dir) {
        return Some(("sil", p));
    }
    find_u2netp_model(models_dir).map(|p| ("u2p", p))
}

fn download_verified_model(
    models_dir: &Path,
    file_name: &str,
    url: &str,
    expected_sha256: &str,
    max_bytes: u64,
    label: &str,
) -> Result<PathBuf, String> {
    if url != U2NETP_MODEL_URL && url != SILUETA_MODEL_URL {
        return Err("Ukjent segmenteringsmodell-URL avvist.".into());
    }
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
        "180",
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
        return Err(format!("Nedlasting av {label}-modell feilet."));
    }
    let meta = fs::metadata(&tmp).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Kunne ikke lese nedlastet modell: {e}")
    })?;
    if meta.len() < 1024 || meta.len() > max_bytes {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Ugyldig størrelse på nedlastet {label}-modell."));
    }
    if let Err(e) = verify_file_sha256(&tmp, expected_sha256) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = U2NetpSegmenter::load_from_path(&tmp) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("{label}-modell kunne ikke valideres: {e}"));
    }
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Kunne ikke flytte {label}-modell på plass: {e}")
    })?;
    Ok(target)
}

pub fn download_u2netp_model(models_dir: &Path) -> Result<PathBuf, String> {
    download_verified_model(
        models_dir,
        U2NETP_MODEL_FILE,
        U2NETP_MODEL_URL,
        U2NETP_SHA256,
        MAX_U2NETP_BYTES,
        "U2-Netp",
    )
}

pub fn download_silueta_model(models_dir: &Path) -> Result<PathBuf, String> {
    download_verified_model(
        models_dir,
        SILUETA_MODEL_FILE,
        SILUETA_MODEL_URL,
        SILUETA_SHA256,
        MAX_SILUETA_BYTES,
        "Silueta",
    )
}

impl U2NetpSegmenter {
    pub fn load_from_path(path: &Path) -> Result<Self, String> {
        let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese segmenteringsfil: {e}"))?;
        if meta.len() > MAX_SILUETA_BYTES {
            return Err("Modellfilen er større enn maksgrensen (55 MB).".into());
        }
        let mut model = tract_onnx::onnx()
            .model_for_path(path)
            .map_err(|e| format!("U2-Netp ONNX-parse feilet: {e}"))?;
        model
            .set_input_fact(
                0,
                InferenceFact::dt_shape(
                    f32::datum_type(),
                    tvec!(1, 3, U2NETP_INPUT_SIZE, U2NETP_INPUT_SIZE),
                ),
            )
            .map_err(|e| format!("Kunne ikke sette U2-Netp input-shape: {e}"))?;
        let plan = model
            .into_optimized()
            .map_err(|e| format!("U2-Netp ONNX-optimering feilet: {e}"))?
            .into_runnable()
            .map_err(|e| format!("U2-Netp ONNX-plan feilet: {e}"))?;
        Ok(Self { plan })
    }

    pub fn predict_subject_mask(&self, img: &DynamicImage) -> Option<(u32, u32, Vec<u8>)> {
        let rgb: Cow<'_, RgbImage> = match img.as_rgb8() {
            Some(r) => Cow::Borrowed(r),
            None => Cow::Owned(img.to_rgb8()),
        };
        let orig_w = rgb.width();
        let orig_h = rgb.height();
        if orig_w < 16 || orig_h < 16 {
            return None;
        }

        let resized = image::imageops::resize(
            &*rgb,
            U2NETP_INPUT_SIZE as u32,
            U2NETP_INPUT_SIZE as u32,
            FilterType::Triangle,
        );

        // NCHW RGB med ImageNet-normalisering iht. rembg/U2-Netp.
        let plane = U2NETP_INPUT_SIZE * U2NETP_INPUT_SIZE;
        let mut data = vec![0.0_f32; 3 * plane];
        let (r_plane, rest) = data.split_at_mut(plane);
        let (g_plane, b_plane) = rest.split_at_mut(plane);
        for (i, px) in resized.as_raw().chunks_exact(3).enumerate() {
            r_plane[i] = (px[0] as f32 / 255.0 - 0.485) / 0.229;
            g_plane[i] = (px[1] as f32 / 255.0 - 0.456) / 0.224;
            b_plane[i] = (px[2] as f32 / 255.0 - 0.406) / 0.225;
        }

        let input: Tensor =
            tract_ndarray::Array4::from_shape_vec((1, 3, U2NETP_INPUT_SIZE, U2NETP_INPUT_SIZE), data)
                .ok()?
                .into();
        let outputs = self.plan.run(tvec!(input.into())).ok()?;
        let out_t = outputs.first()?;
        let view = out_t.to_plain_array_view::<f32>().ok()?;
        let slice = view.as_slice()?;
        if slice.len() < plane {
            return None;
        }

        let mut min_v = f32::INFINITY;
        let mut max_v = f32::NEG_INFINITY;
        for &v in &slice[..plane] {
            if v.is_finite() {
                if v < min_v {
                    min_v = v;
                }
                if v > max_v {
                    max_v = v;
                }
            }
        }
        let span = (max_v - min_v).max(1e-6);
        let mut mask320 = image::GrayImage::new(U2NETP_INPUT_SIZE as u32, U2NETP_INPUT_SIZE as u32);
        for (i, px) in mask320.as_mut().iter_mut().enumerate() {
            let n = ((slice[i] - min_v) / span).clamp(0.0, 1.0);
            // Myk kontrastkurve så bakgrunn blir ren 0 og motiv solid 1.
            let t = ((n - 0.14) / (0.86 - 0.14)).clamp(0.0, 1.0);
            let s = t * t * (3.0 - 2.0 * t);
            *px = (s * 255.0).round() as u8;
        }

        // Skaler tilbake til original proporsjon (maks 512 px lengste side) og kjør kantbevarende filter.
        let scale = (MAX_OUT_MASK_DIM as f32 / orig_w.max(orig_h) as f32).min(1.0);
        let out_w = ((orig_w as f32 * scale).round() as u32).max(16);
        let out_h = ((orig_h as f32 * scale).round() as u32).max(16);

        let up_mask = image::imageops::resize(&mask320, out_w, out_h, FilterType::Triangle);
        let guide_gray = DynamicImage::ImageRgb8(image::imageops::resize(
            &*rgb,
            out_w,
            out_h,
            FilterType::Triangle,
        ))
        .to_luma8();

        let refined = refine_mask_bilateral(&up_mask, &guide_gray);
        Some((out_w, out_h, refined))
    }
}

/// Rask kantbevarende 5×5 joint bilateral opprydning mot bildets lysstyrke så masken
/// følger skuldre, hår, horisont og kontraster uten uskarp halo.
fn refine_mask_bilateral(mask: &image::GrayImage, guide: &image::GrayImage) -> Vec<u8> {
    let w = mask.width() as i32;
    let h = mask.height() as i32;
    let mr = mask.as_raw();
    let gr = guide.as_raw();
    let mut out = vec![0u8; (w * h) as usize];

    const SIGMA_S2: f32 = 2.0 * 2.2 * 2.2;
    const SIGMA_R2: f32 = 2.0 * 22.0 * 22.0;

    for y in 0..h {
        for x in 0..w {
            let idx = (y * w + x) as usize;
            let center_m = mr[idx];
            // Hopp over helt solide indre/ytre områder for høy fart.
            if center_m <= 2 || center_m >= 253 {
                out[idx] = center_m;
                continue;
            }
            let center_g = gr[idx] as f32;
            let mut sum = 0.0_f32;
            let mut wsum = 0.0_f32;
            for dy in -2..=2 {
                let ny = (y + dy).clamp(0, h - 1);
                for dx in -2..=2 {
                    let nx = (x + dx).clamp(0, w - 1);
                    let nidx = (ny * w + nx) as usize;
                    let dist2 = (dx * dx + dy * dy) as f32;
                    let dg = gr[nidx] as f32 - center_g;
                    let weight = (-dist2 / SIGMA_S2 - (dg * dg) / SIGMA_R2).exp();
                    sum += mr[nidx] as f32 * weight;
                    wsum += weight;
                }
            }
            out[idx] = (sum / wsum.max(1e-6)).round().clamp(0.0, 255.0) as u8;
        }
    }
    out
}

type CachedSeg = (PathBuf, u64, Option<SystemTime>, Arc<U2NetpSegmenter>);

fn cached_segmenter(path: &Path) -> Result<Arc<U2NetpSegmenter>, String> {
    static CACHE: OnceLock<Mutex<Option<CachedSeg>>> = OnceLock::new();
    let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese U2-Netp-fil: {e}"))?;
    let len = meta.len();
    let mtime = meta.modified().ok();
    let slot = CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = slot.lock() {
        if let Some((ref cp, clen, cmtime, ref seg)) = *guard {
            if cp == path && clen == len && cmtime == mtime {
                return Ok(seg.clone());
            }
        }
    }
    let seg = Arc::new(U2NetpSegmenter::load_from_path(path)?);
    if let Ok(mut guard) = slot.lock() {
        *guard = Some((path.to_path_buf(), len, mtime, seg.clone()));
    }
    Ok(seg)
}

fn mask_cache_path(cache_dir: &Path, tag: &str, file_id: i64, size: i64, mtime: i64) -> PathBuf {
    cache_dir
        .join("ai_masks")
        .join(format!("subj_{tag}_{file_id}_{size}_{mtime}.r8"))
}

fn read_cached_mask(path: &Path) -> Option<(u32, u32, Vec<u8>)> {
    let bytes = fs::read(path).ok()?;
    if bytes.len() < 8 {
        return None;
    }
    let w = u32::from_le_bytes(bytes[0..4].try_into().ok()?);
    let h = u32::from_le_bytes(bytes[4..8].try_into().ok()?);
    let expected = (w as usize).checked_mul(h as usize)?;
    if bytes.len() != 8 + expected || w < 16 || h < 16 || w > 1024 || h > 1024 {
        return None;
    }
    Some((w, h, bytes[8..].to_vec()))
}

fn write_cached_mask(path: &Path, w: u32, h: u32, data: &[u8]) {
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let tmp = path.with_extension("r8.tmp");
    let mut buf = Vec::with_capacity(8 + data.len());
    buf.extend_from_slice(&w.to_le_bytes());
    buf.extend_from_slice(&h.to_le_bytes());
    buf.extend_from_slice(data);
    if let Ok(mut f) = File::create(&tmp) {
        if f.write_all(&buf).is_ok() {
            let _ = fs::rename(&tmp, path);
            if let Some(parent) = path.parent() {
                prune_mask_cache(parent, MAX_MASK_CACHE_BYTES);
            }
            return;
        }
    }
    let _ = fs::remove_file(&tmp);
}

fn prune_mask_cache(dir: &Path, max_bytes: u64) {
    let Ok(entries) = fs::read_dir(dir) else { return };
    let mut files: Vec<(SystemTime, u64, PathBuf)> = Vec::new();
    let mut total = 0u64;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension().and_then(|e| e.to_str()) != Some("r8") {
            continue;
        }
        if let Ok(meta) = entry.metadata() {
            let len = meta.len();
            let mtime = meta.modified().unwrap_or(SystemTime::UNIX_EPOCH);
            total += len;
            files.push((mtime, len, p));
        }
    }
    if total <= max_bytes {
        return;
    }
    files.sort_by_key(|(m, _, _)| *m);
    for (_, len, p) in files {
        if total <= max_bytes {
            break;
        }
        if fs::remove_file(&p).is_ok() {
            total = total.saturating_sub(len);
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MaskCacheClearResult {
    pub files_removed: usize,
    pub bytes_freed: u64,
}

#[tauri::command]
pub async fn seg_clear_mask_cache(library: State<'_, LibraryState>) -> Result<MaskCacheClearResult, String> {
    let dir = library.cache_dir.join("ai_masks");
    let mut files_removed = 0usize;
    let mut bytes_freed = 0u64;
    if let Ok(entries) = fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let p = entry.path();
            if p.is_file() {
                let len = entry.metadata().map(|m| m.len()).unwrap_or(0);
                if fs::remove_file(&p).is_ok() {
                    files_removed += 1;
                    bytes_freed += len;
                }
            }
        }
    }
    Ok(MaskCacheClearResult {
        files_removed,
        bytes_freed,
    })
}

fn base64_encode(input: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((n >> 18) & 63) as usize] as char);
        out.push(TABLE[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(n & 63) as usize] as char
        } else {
            '='
        });
    }
    out
}

#[tauri::command]
pub async fn seg_status(app: AppHandle) -> Result<SegStatus, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let has_hd = find_silueta_model(&models_dir).is_some();
    let best = find_best_seg_model(&models_dir);
    Ok(SegStatus {
        available: best.is_some(),
        has_hd,
        models_dir: models_dir.to_string_lossy().into_owned(),
        model_file: if has_hd {
            SILUETA_MODEL_FILE.to_string()
        } else {
            U2NETP_MODEL_FILE.to_string()
        },
    })
}

#[tauri::command]
pub async fn seg_download_model(app: AppHandle) -> Result<SegStatus, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let dir_clone = models_dir.clone();
    tauri::async_runtime::spawn_blocking(move || download_u2netp_model(&dir_clone))
        .await
        .map_err(|e| format!("Modellnedlasting avbrutt: {e}"))??;
    seg_status(app).await
}

#[tauri::command]
pub async fn seg_download_hd_model(app: AppHandle) -> Result<SegStatus, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let dir_clone = models_dir.clone();
    tauri::async_runtime::spawn_blocking(move || download_silueta_model(&dir_clone))
        .await
        .map_err(|e| format!("Modellnedlasting avbrutt: {e}"))??;
    seg_status(app).await
}

#[tauri::command]
pub async fn seg_compute_subject_mask(
    app: AppHandle,
    library: State<'_, LibraryState>,
    file_id: i64,
) -> Result<SubjectMaskResult, String> {
    let (img_path, size, mtime) = {
        let conn = library.lock_db();
        let row: Option<(String, String, i64, i64)> = conn
            .query_row(
                "SELECT r.path, f.rel_path, f.size, f.mtime
                 FROM files f JOIN library_roots r ON r.id = f.root_id
                 WHERE f.id = ?1",
                [file_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((root, rel, size, mtime)) = row else {
            return Err("Bildet finnes ikke i katalogen.".into());
        };
        (db::join_rel(Path::new(&root), &rel), size, mtime)
    };

    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let Some((model_tag, model_path)) = find_best_seg_model(&models_dir) else {
        return Err("Lokal segmenteringsmodell (U2-Netp 4,4 MB eller Silueta 43 MB) er ikke lastet ned ennå.".into());
    };
    let cache_dir = library.cache_dir.clone();
    let cache_file = mask_cache_path(&cache_dir, model_tag, file_id, size, mtime);
    if let Some((w, h, data)) = read_cached_mask(&cache_file) {
        return Ok(SubjectMaskResult {
            file_id,
            width: w,
            height: h,
            data_b64: base64_encode(&data),
            cached: true,
        });
    }
    let seg = cached_segmenter(&model_path)?;

    let (w, h, data) = tauri::async_runtime::spawn_blocking(move || -> Result<(u32, u32, Vec<u8>), String> {
        let thumb = crate::thumbs::cache_path(&cache_dir, &img_path, size, mtime);
        let img = if thumb.is_file() {
            image::open(&thumb).map_err(|e| format!("Kunne ikke lese miniatyr: {e}"))?
        } else {
            image::open(&img_path).map_err(|e| format!("Kunne ikke åpne bilde: {e}"))?
        };
        let res = seg
            .predict_subject_mask(&img)
            .ok_or_else(|| "AI-segmentering feilet på dette bildet.".to_string())?;
        write_cached_mask(&cache_file, res.0, res.1, &res.2);
        Ok(res)
    })
    .await
    .map_err(|e| format!("AI-segmentering avbrutt: {e}"))??;

    Ok(SubjectMaskResult {
        file_id,
        width: w,
        height: h,
        data_b64: base64_encode(&data),
        cached: false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_u2netp_url_allowlist() {
        assert!(validate_u2netp_url(U2NETP_MODEL_URL).is_ok());
        assert!(validate_u2netp_url("https://evil.example/u2netp.onnx").is_err());
    }

    #[test]
    fn base64_encodes_rfc4648() {
        assert_eq!(base64_encode(b""), "");
        assert_eq!(base64_encode(b"f"), "Zg==");
        assert_eq!(base64_encode(b"fo"), "Zm8=");
        assert_eq!(base64_encode(b"foo"), "Zm9v");
        assert_eq!(base64_encode(b"Skimre"), "U2tpbXJl");
    }

    #[test]
    fn bilateral_refinement_preserves_bounds() {
        let mut mask = image::GrayImage::new(24, 24);
        let mut guide = image::GrayImage::new(24, 24);
        for y in 0..24 {
            for x in 0..24 {
                mask.put_pixel(x, y, image::Luma([if x < 12 { 40 } else { 210 }]));
                guide.put_pixel(x, y, image::Luma([if x < 12 { 20 } else { 230 }]));
            }
        }
        let out = refine_mask_bilateral(&mask, &guide);
        assert_eq!(out.len(), 24 * 24);
        assert!(out[0] < 60 && out[23] > 190);
    }

    #[test]
    fn loads_and_runs_real_u2netp_if_present() {
        let p = Path::new("/home/knutsandvik/.gemini/antigravity/brain/57220e2c-849f-45bb-8cb3-a3bdf1c15300/scratch/u2netp.onnx");
        if !p.is_file() {
            return;
        }
        let seg = U2NetpSegmenter::load_from_path(p).expect("load real u2netp");
        let img = DynamicImage::ImageRgb8(RgbImage::new(320, 240));
        let (w, h, data) = seg.predict_subject_mask(&img).expect("run u2netp");
        assert_eq!((w, h), (320, 240));
        assert_eq!(data.len(), (w * h) as usize);
    }
}
