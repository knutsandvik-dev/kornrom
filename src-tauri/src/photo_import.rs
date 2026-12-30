//! UI-22 + UX-2.4: trygg kopiering med strømmende SHA-256, fremdrift, avbryt,
//! raske forhåndsvisninger (inkl. HEIC og EXIF-orientering) og duplikatdeteksjon.
use image::codecs::jpeg::JpegEncoder;
use image::metadata::Orientation;
use image::{DynamicImage, ExtendedColorType, ImageDecoder, ImageReader};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::ipc::Response;
use tauri::{AppHandle, Emitter};
use walkdir::WalkDir;

use crate::formats::FileKind;
use crate::raw::{self, EmbeddedPreview};

const MAX_FILES: usize = 100_000;
const THUMB_MAX_SIDE: u32 = 240;
const LARGE_PREVIEW_MAX_SIDE: u32 = 1400;
const RAW_FAST_JPEG_MAX_BYTES: usize = 450 * 1024;
const RAW_LARGE_JPEG_MAX_BYTES: usize = 4 * 1024 * 1024;
const PROGRESS_BYTE_STEP: u64 = 2 * 1024 * 1024;
const EVENT_IMPORT_PROGRESS: &str = "import-progress";
const MAX_TS_CACHE: usize = 20_000;

static IMPORT_CANCEL: AtomicBool = AtomicBool::new(false);

fn ts_cache() -> &'static Mutex<HashMap<PathBuf, (u64, Option<i64>)>> {
    static CACHE: OnceLock<Mutex<HashMap<PathBuf, (u64, Option<i64>)>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub relative_path: String,
    pub size: u64,
    pub kind: String,
    pub ext: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyRequest {
    pub relative_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyOutcome {
    pub relative_path: String,
    pub dest_relative_path: String,
    pub copied: bool,
    pub message: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyBatchResult {
    pub outcomes: Vec<CopyOutcome>,
    pub cancelled: bool,
    pub error: Option<String>,
    pub failed_file: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportProgress {
    pub done: usize,
    pub total: usize,
    pub bytes_done: u64,
    pub bytes_total: u64,
    pub current_file: String,
    pub cancelled: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportDuplicate {
    pub relative_path: String,
    pub same_size: bool,
    pub existing_size: u64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetectedSource {
    pub label: String,
    pub path: String,
}

fn safe_relative(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if path.as_os_str().is_empty() || !path.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err("Ugyldig relativ filsti".into());
    }
    Ok(path.to_path_buf())
}

/// Converts Unix days since 1970-01-01 to (year, month, day) (Howard Hinnant's algorithm).
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = (if mp < 10 { mp + 3 } else { mp - 9 }) as u32;
    let year = if m <= 2 { y + 1 } else { y };
    (year, m, d)
}

fn capture_timestamp(source_file: &Path) -> Option<i64> {
    let file_size = fs::metadata(source_file).ok().map(|m| m.len()).unwrap_or(0);
    if let Ok(cache) = ts_cache().lock() {
        if let Some((cached_size, cached_ts)) = cache.get(source_file) {
            if *cached_size == file_size {
                return *cached_ts;
            }
        }
    }
    let ts = read_capture_timestamp_uncached(source_file);
    if let Ok(mut cache) = ts_cache().lock() {
        if cache.len() >= MAX_TS_CACHE {
            cache.clear();
        }
        cache.insert(source_file.to_path_buf(), (file_size, ts));
    }
    ts
}

fn read_capture_timestamp_uncached(source_file: &Path) -> Option<i64> {
    if crate::formats::kind_for_path(source_file) == Some(FileKind::Raw) {
        if let Ok(meta) = raw::read_metadata(source_file) {
            if let Some(ts) = meta.timestamp {
                return Some(ts);
            }
        }
    } else if let Ok(file) = File::open(source_file) {
        let mut reader = std::io::BufReader::new(file);
        if let Ok(exif) = exif::Reader::new().read_from_container(&mut reader) {
            let ascii = |t: exif::Tag| {
                exif.get_field(t, exif::In::PRIMARY).and_then(|f| match &f.value {
                    exif::Value::Ascii(v) => v.first().and_then(|b| std::str::from_utf8(b).ok()).map(str::to_string),
                    _ => None,
                })
            };
            let ts = ascii(exif::Tag::DateTimeOriginal)
                .or_else(|| ascii(exif::Tag::DateTime))
                .and_then(|s| crate::timeutil::parse_exif_datetime(&s));
            if ts.is_some() {
                return ts;
            }
        }
    }
    fs::metadata(source_file)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
}

fn format_date_subfolder(y: i64, m: u32, d: u32, mode: &str, template: &str) -> Option<PathBuf> {
    let yy = y.rem_euclid(100);
    let rendered = match mode {
        "none" => return None,
        "year_yymmdd" => format!("{y:04}/{yy:02}{m:02}{d:02}"),
        "year_date" => format!("{y:04}/{y:04}-{m:02}-{d:02}"),
        "year_yyyymmdd" => format!("{y:04}/{y:04}{m:02}{d:02}"),
        "year_month" => format!("{y:04}/{m:02}"),
        "year_month_day" => format!("{y:04}/{m:02}/{d:02}"),
        "date_flat" => format!("{y:04}-{m:02}-{d:02}"),
        "custom" => {
            let clean = crate::app_config::sanitize_subfolder_template(template).ok()?;
            clean
                .replace("{YYYY}", &format!("{y:04}"))
                .replace("{YY}", &format!("{yy:02}"))
                .replace("{MM}", &format!("{m:02}"))
                .replace("{DD}", &format!("{d:02}"))
        }
        _ => return None,
    };
    let mut pb = PathBuf::new();
    for seg in rendered.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return None;
        }
        pb.push(seg);
    }
    Some(pb)
}

fn dest_relative_path(source_file: &Path, rel: &Path, subfolder_mode: &str, subfolder_template: &str) -> PathBuf {
    if subfolder_mode == "none" {
        return rel.to_path_buf();
    }
    let Some(secs) = capture_timestamp(source_file) else {
        return rel.to_path_buf();
    };
    let Some(file_name) = rel.file_name() else {
        return rel.to_path_buf();
    };
    let (y, m, d) = civil_from_days(secs.div_euclid(86_400));
    let Some(folder) = format_date_subfolder(y, m, d, subfolder_mode, subfolder_template) else {
        return rel.to_path_buf();
    };
    folder.join(file_name)
}

fn sha256(path: &Path) -> Result<[u8; 32], String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
    }
    Ok(hasher.finalize().into())
}

enum StreamCopyStatus {
    Completed([u8; 32]),
    Cancelled,
}

/// Leser kildefilen KUN én gang (fra minnekortet) og beregner SHA-256 strømmende under kopiering.
fn copy_and_hash_stream(
    src_path: &Path,
    output: &mut File,
    cancel: &AtomicBool,
    on_chunk: &mut dyn FnMut(u64),
) -> Result<StreamCopyStatus, String> {
    let mut input = File::open(src_path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    let mut since_emit = 0u64;
    loop {
        if cancel.load(Ordering::Relaxed) {
            return Ok(StreamCopyStatus::Cancelled);
        }
        let count = input.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 {
            break;
        }
        hasher.update(&buffer[..count]);
        output.write_all(&buffer[..count]).map_err(|e| e.to_string())?;
        since_emit += count as u64;
        if since_emit >= PROGRESS_BYTE_STEP {
            on_chunk(since_emit);
            since_emit = 0;
        }
    }
    if since_emit > 0 {
        on_chunk(since_emit);
    }
    Ok(StreamCopyStatus::Completed(hasher.finalize().into()))
}

#[tauri::command]
pub fn cancel_import() {
    IMPORT_CANCEL.store(true, Ordering::Relaxed);
}

fn detect_import_sources_in(bases: &[PathBuf]) -> Vec<DetectedSource> {
    let mut found = Vec::new();
    let mut seen = HashSet::new();
    for base in bases {
        let Ok(entries) = fs::read_dir(base) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if !path.is_dir() {
                continue;
            }
            let has_dcim = path.join("DCIM").is_dir() || path.join("dcim").is_dir();
            if !has_dcim {
                continue;
            }
            let path_str = path.to_string_lossy().into_owned();
            if !seen.insert(path_str.clone()) {
                continue;
            }
            let label = entry.file_name().to_string_lossy().into_owned();
            found.push(DetectedSource { label, path: path_str });
        }
    }
    found.sort_by(|a, b| a.label.cmp(&b.label));
    found
}

#[tauri::command]
pub async fn detect_import_sources() -> Vec<DetectedSource> {
    tauri::async_runtime::spawn_blocking(|| {
        #[allow(unused_mut)]
        let mut bases: Vec<PathBuf> = Vec::new();
        #[cfg(target_os = "macos")]
        {
            bases.push(PathBuf::from("/Volumes"));
        }
        #[cfg(target_os = "linux")]
        {
            if let Ok(user) = std::env::var("USER") {
                if !user.is_empty() && !user.contains('/') && !user.contains("..") {
                    bases.push(PathBuf::from(format!("/run/media/{user}")));
                    bases.push(PathBuf::from(format!("/media/{user}")));
                }
            }
            bases.push(PathBuf::from("/media"));
        }
        detect_import_sources_in(&bases)
    })
    .await
    .unwrap_or_default()
}

#[tauri::command]
pub async fn scan_import_source(source: String) -> Result<Vec<ImportCandidate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = fs::canonicalize(&source).map_err(|e| e.to_string())?;
        if !root.is_dir() {
            return Err("Kilden er ikke en mappe".into());
        }
        let mut files = Vec::new();
        for entry in WalkDir::new(&root).follow_links(false).into_iter() {
            let entry = entry.map_err(|e| e.to_string())?;
            if !entry.file_type().is_file() {
                continue;
            }
            let path = entry.path();
            let Some(kind) = crate::formats::kind_for_path(path) else {
                continue;
            };
            let relative = path.strip_prefix(&root).map_err(|e| e.to_string())?;
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|s| s.to_ascii_uppercase())
                .unwrap_or_default();
            files.push(ImportCandidate {
                relative_path: relative.to_string_lossy().replace('\\', "/"),
                size: entry.metadata().map_err(|e| e.to_string())?.len(),
                kind: match kind {
                    FileKind::Raw => "raw".into(),
                    FileKind::Raster => "raster".into(),
                },
                ext,
            });
            if files.len() > MAX_FILES {
                return Err("For mange filer i én import".into());
            }
        }
        files.sort_by(|a, b| a.relative_path.cmp(&b.relative_path));
        Ok(files)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn create_dir_all_and_sync(
    dest_root: &Path,
    target_dir: &Path,
    synced_dirs: &mut HashSet<PathBuf>,
) -> Result<(), String> {
    let mut to_create = Vec::new();
    let mut cur = target_dir.to_path_buf();
    while cur != dest_root && !cur.exists() {
        to_create.push(cur.clone());
        let Some(parent) = cur.parent() else {
            break;
        };
        cur = parent.to_path_buf();
    }
    fs::create_dir_all(target_dir).map_err(|e| e.to_string())?;
    for created in to_create.into_iter().rev() {
        if synced_dirs.insert(created.clone()) {
            let _ = crate::fs_atomic::sync_parent_dir(&created);
        }
    }
    Ok(())
}

fn copy_import_files_inner(
    source: &str,
    destination: &str,
    files: Vec<CopyRequest>,
    subfolder_mode: Option<String>,
    subfolder_template: Option<String>,
    cancel: &AtomicBool,
    mut on_progress: impl FnMut(&ImportProgress),
) -> Result<CopyBatchResult, String> {
    let mode = subfolder_mode.unwrap_or_else(|| "none".into());
    let template = subfolder_template.unwrap_or_else(|| "{YYYY}/{YY}{MM}{DD}".into());
    if files.len() > MAX_FILES {
        return Err("For mange filer".into());
    }
    let source_root = fs::canonicalize(source).map_err(|e| e.to_string())?;
    if !source_root.is_dir() {
        return Err("Ugyldig kilde".into());
    }
    let dest_existed = Path::new(destination).exists();
    fs::create_dir_all(destination).map_err(|e| e.to_string())?;
    let dest_root = fs::canonicalize(destination).map_err(|e| e.to_string())?;
    if !dest_existed {
        let _ = crate::fs_atomic::sync_parent_dir(&dest_root);
    }
    if dest_root.starts_with(&source_root) || source_root.starts_with(&dest_root) {
        return Err("Kilde og mål kan ikke være samme eller overlappende mappe".into());
    }

    let total = files.len();
    let mut synced_dirs: HashSet<PathBuf> = HashSet::new();
    let mut file_sizes = Vec::with_capacity(total);
    let mut bytes_total = 0u64;
    for item in &files {
        let size = safe_relative(&item.relative_path)
            .ok()
            .and_then(|rel| fs::metadata(source_root.join(rel)).ok())
            .map(|m| m.len())
            .unwrap_or(0);
        bytes_total += size;
        file_sizes.push(size);
    }

    let mut outcomes = Vec::with_capacity(total);
    let mut bytes_done = 0u64;
    let mut cancelled = false;
    let mut error_msg: Option<String> = None;
    let mut failed_file: Option<String> = None;

    for (idx, item) in files.into_iter().enumerate() {
        if cancel.load(Ordering::Relaxed) {
            cancelled = true;
            break;
        }
        let file_size = file_sizes[idx];
        let short_name = Path::new(&item.relative_path)
            .file_name()
            .map(|n| n.to_string_lossy().into_owned())
            .unwrap_or_else(|| item.relative_path.clone());
        on_progress(&ImportProgress {
            done: idx,
            total,
            bytes_done,
            bytes_total,
            current_file: short_name.clone(),
            cancelled: false,
        });

        let step = (|| -> Result<Option<CopyOutcome>, String> {
            let rel = safe_relative(&item.relative_path)?;
            let from = source_root.join(&rel);
            let canonical = fs::canonicalize(&from).map_err(|e| e.to_string())?;
            if !canonical.starts_with(&source_root)
                || !canonical.is_file()
                || crate::formats::kind_for_path(&canonical).is_none()
            {
                return Err(format!("Ugyldig bildefil: {}", item.relative_path));
            }
            let dest_rel = dest_relative_path(&canonical, &rel, &mode, &template);
            let dest_rel_str = dest_rel.to_string_lossy().replace('\\', "/");
            let to = dest_root.join(&dest_rel);
            let parent = to.parent().ok_or("Mangler målmappe")?;
            create_dir_all_and_sync(&dest_root, parent, &mut synced_dirs)?;
            let parent_real = fs::canonicalize(parent).map_err(|e| e.to_string())?;
            if !parent_real.starts_with(&dest_root) {
                return Err("Utrygg målmappe".into());
            }
            let mut output = match OpenOptions::new().write(true).create_new(true).open(&to) {
                Ok(f) => f,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    let same_content = match (fs::metadata(&canonical), fs::symlink_metadata(&to)) {
                        (Ok(src_m), Ok(dst_m)) if dst_m.is_file() && src_m.len() == dst_m.len() => {
                            match (sha256(&canonical), sha256(&to)) {
                                (Ok(sh), Ok(dh)) => sh == dh,
                                _ => false,
                            }
                        }
                        _ => false,
                    };
                    let message = if same_content {
                        "Finnes allerede, ikke overskrevet"
                    } else {
                        "Filnavn finnes allerede med annet innhold"
                    };
                    bytes_done += file_size;
                    return Ok(Some(CopyOutcome {
                        relative_path: item.relative_path,
                        dest_relative_path: dest_rel_str,
                        copied: false,
                        message: message.into(),
                    }));
                }
                Err(e) => return Err(e.to_string()),
            };
            let mut file_bytes_acc = 0u64;
            let copy_res = (|| -> Result<Option<[u8; 32]>, String> {
                let status = copy_and_hash_stream(&canonical, &mut output, cancel, &mut |chunk| {
                    file_bytes_acc += chunk;
                    on_chunk_emit(&mut on_progress, idx, total, bytes_done + file_bytes_acc, bytes_total, &short_name);
                })?;
                let src_hash = match status {
                    StreamCopyStatus::Completed(h) => h,
                    StreamCopyStatus::Cancelled => return Ok(None),
                };
                output.flush().map_err(|e| e.to_string())?;
                output.sync_all().map_err(|e| e.to_string())?;
                drop(output);
                if sha256(&to)? != src_hash {
                    return Err("SHA-256 avvik".into());
                }
                let _ = crate::fs_atomic::sync_parent_dir(&to);
                Ok(Some(src_hash))
            })();
            match copy_res {
                Ok(Some(_)) => {
                    bytes_done += file_size;
                    Ok(Some(CopyOutcome {
                        relative_path: item.relative_path,
                        dest_relative_path: dest_rel_str,
                        copied: true,
                        message: "Kopiert og SHA-256-verifisert".into(),
                    }))
                }
                Ok(None) => {
                    let _ = fs::remove_file(&to);
                    Ok(None)
                }
                Err(error) => {
                    let _ = fs::remove_file(&to);
                    Err(error)
                }
            }
        })();

        match step {
            Ok(Some(outcome)) => outcomes.push(outcome),
            Ok(None) => {
                cancelled = true;
                break;
            }
            Err(err) => {
                failed_file = Some(short_name);
                error_msg = Some(err);
                break;
            }
        }
    }

    on_progress(&ImportProgress {
        done: outcomes.len(),
        total,
        bytes_done,
        bytes_total,
        current_file: String::new(),
        cancelled,
    });

    Ok(CopyBatchResult {
        outcomes,
        cancelled,
        error: error_msg,
        failed_file,
    })
}

fn on_chunk_emit(
    on_progress: &mut impl FnMut(&ImportProgress),
    done: usize,
    total: usize,
    bytes_done: u64,
    bytes_total: u64,
    current_file: &str,
) {
    on_progress(&ImportProgress {
        done,
        total,
        bytes_done: bytes_done.min(bytes_total),
        bytes_total,
        current_file: current_file.to_string(),
        cancelled: false,
    });
}

#[tauri::command]
pub async fn copy_import_files(
    app: AppHandle,
    source: String,
    destination: String,
    files: Vec<CopyRequest>,
    subfolder_mode: Option<String>,
    subfolder_template: Option<String>,
) -> Result<CopyBatchResult, String> {
    IMPORT_CANCEL.store(false, Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || {
        copy_import_files_inner(
            &source,
            &destination,
            files,
            subfolder_mode,
            subfolder_template,
            &IMPORT_CANCEL,
            |progress| {
                let _ = app.emit(EVENT_IMPORT_PROGRESS, progress);
            },
        )
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn check_import_duplicates(
    source: String,
    destination: String,
    files: Vec<CopyRequest>,
    subfolder_mode: Option<String>,
    subfolder_template: Option<String>,
) -> Result<Vec<ImportDuplicate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mode = subfolder_mode.unwrap_or_else(|| "none".into());
        let template = subfolder_template.unwrap_or_else(|| "{YYYY}/{YY}{MM}{DD}".into());
        if files.len() > MAX_FILES {
            return Err("For mange filer".into());
        }
        let source_root = fs::canonicalize(&source).map_err(|e| e.to_string())?;
        let dest_root = match fs::canonicalize(&destination) {
            Ok(p) if p.is_dir() => p,
            _ => return Ok(Vec::new()),
        };
        // Når undermapper er basert på opptaksdato må vi ellers lese EXIF/LibRaw fra minnekortet
        // for HVER fil. Bygg et raskt filnavn-sett fra målmappen først slik at nye filer hoppes over
        // uten disk-/RAW-lesing på minnekortet.
        let dest_names: Option<HashSet<OsString>> = if mode != "none" {
            let mut set = HashSet::new();
            let mut ok = true;
            for entry in WalkDir::new(&dest_root).follow_links(false).into_iter().flatten() {
                if !entry.file_type().is_file() {
                    continue;
                }
                set.insert(entry.file_name().to_os_string());
                if set.len() > 250_000 {
                    ok = false;
                    break;
                }
            }
            ok.then_some(set)
        } else {
            None
        };
        let mut duplicates = Vec::new();
        for item in files {
            let Ok(rel) = safe_relative(&item.relative_path) else {
                continue;
            };
            if let Some(names) = &dest_names {
                let Some(fname) = rel.file_name() else {
                    continue;
                };
                if !names.contains(fname) {
                    continue;
                }
            }
            let src_file = source_root.join(&rel);
            let dest_rel = dest_relative_path(&src_file, &rel, &mode, &template);
            let to = dest_root.join(&dest_rel);
            let Ok(dest_meta) = fs::symlink_metadata(&to) else {
                continue;
            };
            if !dest_meta.is_file() {
                continue;
            }
            let existing_size = dest_meta.len();
            let same_size = fs::metadata(&src_file)
                .map(|m| m.len() == existing_size)
                .unwrap_or(false);
            duplicates.push(ImportDuplicate {
                relative_path: item.relative_path,
                same_size,
                existing_size,
            });
        }
        Ok(duplicates)
    })
    .await
    .map_err(|e| e.to_string())?
}

fn encode_jpeg_thumb(img: DynamicImage, max_side: u32, quality: u8) -> Result<Vec<u8>, String> {
    let thumb = if img.width().max(img.height()) > max_side {
        img.thumbnail(max_side, max_side)
    } else {
        img
    };
    let rgb = thumb.to_rgb8();
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, quality)
        .encode(rgb.as_raw(), rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
        .map_err(|e| format!("Kunne ikke kode miniatyr: {e}"))?;
    Ok(out)
}

fn apply_raw_flip(img: DynamicImage, flip: i32) -> DynamicImage {
    match flip {
        3 => img.rotate180(),
        5 => img.rotate270(),
        6 => img.rotate90(),
        _ => img,
    }
}

fn load_raster_oriented(path: &Path) -> Result<DynamicImage, String> {
    if crate::heif::is_heif(path) {
        return crate::heif::decode(path);
    }
    let reader = ImageReader::open(path)
        .map_err(|e| e.to_string())?
        .with_guessed_format()
        .map_err(|e| e.to_string())?;
    let mut decoder = reader.into_decoder().map_err(|e| e.to_string())?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder).map_err(|e| e.to_string())?;
    img.apply_orientation(orientation);
    Ok(img)
}

fn build_import_thumb(path: &Path, kind: FileKind, max_side: u32) -> Result<Vec<u8>, String> {
    let is_large = max_side > THUMB_MAX_SIDE;
    let fast_cap = if is_large { RAW_LARGE_JPEG_MAX_BYTES } else { RAW_FAST_JPEG_MAX_BYTES };
    let quality = if is_large { 82 } else { 74 };
    match kind {
        FileKind::Raw => {
            let preview = if is_large {
                raw::extract_preview(path)
            } else {
                raw::extract_preview_fast(path, max_side)
            }
            .map_err(|e| e.to_string())?;
            let flip = preview.metadata.flip;
            match preview.preview {
                Some(EmbeddedPreview::Jpeg(bytes)) => {
                    if flip == 0 && bytes.len() <= fast_cap {
                        return Ok(bytes);
                    }
                    let img = image::load_from_memory(&bytes).map_err(|e| e.to_string())?;
                    encode_jpeg_thumb(apply_raw_flip(img, flip), max_side, quality)
                }
                Some(EmbeddedPreview::Rgb8 { width, height, data }) => {
                    let buf = image::RgbImage::from_raw(width, height, data)
                        .ok_or_else(|| "Ugyldig innebygd RGB-buffer".to_string())?;
                    encode_jpeg_thumb(apply_raw_flip(DynamicImage::ImageRgb8(buf), flip), max_side, quality)
                }
                None => Ok(Vec::new()),
            }
        }
        FileKind::Raster => {
            let img = load_raster_oriented(path)?;
            encode_jpeg_thumb(img, max_side, quality)
        }
    }
}

#[tauri::command]
pub async fn import_preview_thumb(
    source: String,
    relative_path: String,
    max_side: Option<u32>,
) -> Result<Response, String> {
    let side = max_side
        .unwrap_or(THUMB_MAX_SIDE)
        .clamp(64, LARGE_PREVIEW_MAX_SIDE);
    let bytes = tauri::async_runtime::spawn_blocking(move || {
        let source_root = fs::canonicalize(&source).map_err(|e| e.to_string())?;
        let rel = safe_relative(&relative_path)?;
        let from = source_root.join(&rel);
        let canonical = fs::canonicalize(&from).map_err(|e| e.to_string())?;
        if !canonical.starts_with(&source_root) || !canonical.is_file() {
            return Err("Ugyldig bildefil".into());
        }
        let Some(kind) = crate::formats::kind_for_path(&canonical) else {
            return Ok(Vec::new());
        };
        build_import_thumb(&canonical, kind, side)
    })
    .await
    .map_err(|e| e.to_string())??;
    Ok(Response::new(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_unsafe_paths() {
        assert!(safe_relative("../photo.cr3").is_err());
        assert!(safe_relative("/photo.cr3").is_err());
        assert!(safe_relative("DCIM/IMG_001.CR3").is_ok());
    }

    #[test]
    fn copies_verifies_and_never_overwrites() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-ui22-copy-{}-{nonce}", std::process::id()));
        let src = base.join("source");
        let dst = base.join("destination");
        fs::create_dir_all(src.join("DCIM")).unwrap();
        fs::create_dir_all(&dst).unwrap();
        let original = src.join("DCIM").join("TEST_0001.CR2");
        let bytes = b"Kornrom UI22 synthetic test bytes";
        fs::write(&original, bytes).unwrap();
        let request = || vec![CopyRequest { relative_path: "DCIM/TEST_0001.CR2".into() }];
        let cancel = AtomicBool::new(false);
        let mut ticks = 0usize;
        let first = copy_import_files_inner(
            &src.to_string_lossy(),
            &dst.to_string_lossy(),
            request(),
            None,
            None,
            &cancel,
            |_| ticks += 1,
        )
        .expect("first import should succeed");
        assert!(!first.cancelled);
        assert!(first.error.is_none());
        assert_eq!(first.outcomes.len(), 1);
        assert!(first.outcomes[0].copied);
        assert!(ticks >= 2);
        let copy = dst.join("DCIM").join("TEST_0001.CR2");
        assert_eq!(fs::read(&copy).unwrap(), bytes);
        assert_eq!(sha256(&original).unwrap(), sha256(&copy).unwrap());
        let second = copy_import_files_inner(
            &src.to_string_lossy(),
            &dst.to_string_lossy(),
            request(),
            None,
            None,
            &cancel,
            |_| {},
        )
        .expect("duplicate import should succeed without writing");
        assert_eq!(second.outcomes.len(), 1);
        assert!(!second.outcomes[0].copied);
        assert_eq!(second.outcomes[0].message, "Finnes allerede, ikke overskrevet");
        assert_eq!(fs::read(&copy).unwrap(), bytes);
        assert_eq!(fs::read(&original).unwrap(), bytes);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn warns_when_existing_destination_has_different_content() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-rel10-diff-{}-{nonce}", std::process::id()));
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir_all(src.join("DCIM")).unwrap();
        fs::create_dir_all(dst.join("DCIM")).unwrap();

        // Same size (6 bytes) but different SHA-256, plus different size.
        fs::write(src.join("DCIM/SAME_LEN.JPG"), b"AAAAAA").unwrap();
        fs::write(dst.join("DCIM/SAME_LEN.JPG"), b"BBBBBB").unwrap();
        fs::write(src.join("DCIM/DIFF_LEN.JPG"), b"12345678").unwrap();
        fs::write(dst.join("DCIM/DIFF_LEN.JPG"), b"123").unwrap();

        let req = vec![
            CopyRequest { relative_path: "DCIM/SAME_LEN.JPG".into() },
            CopyRequest { relative_path: "DCIM/DIFF_LEN.JPG".into() },
        ];
        let cancel = AtomicBool::new(false);
        let res = copy_import_files_inner(
            &src.to_string_lossy(),
            &dst.to_string_lossy(),
            req,
            None,
            None,
            &cancel,
            |_| {},
        )
        .unwrap();

        assert_eq!(res.outcomes.len(), 2);
        for o in &res.outcomes {
            assert!(!o.copied);
            assert_eq!(o.message, "Filnavn finnes allerede med annet innhold");
        }
        assert_eq!(fs::read(dst.join("DCIM/SAME_LEN.JPG")).unwrap(), b"BBBBBB");
        assert_eq!(fs::read(dst.join("DCIM/DIFF_LEN.JPG")).unwrap(), b"123");

        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn cancels_cleanly_without_leaving_partial_file() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-ui22-cancel-{}-{nonce}", std::process::id()));
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("a.jpg"), b"hello").unwrap();
        fs::write(src.join("b.jpg"), b"world").unwrap();
        let cancel = AtomicBool::new(true);
        let res = copy_import_files_inner(
            &src.to_string_lossy(),
            &dst.to_string_lossy(),
            vec![
                CopyRequest { relative_path: "a.jpg".into() },
                CopyRequest { relative_path: "b.jpg".into() },
            ],
            None,
            None,
            &cancel,
            |_| {},
        )
        .unwrap();
        assert!(res.cancelled);
        assert!(res.outcomes.is_empty());
        assert!(!dst.join("a.jpg").exists());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn reports_partial_success_before_error() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-ui22-partial-{}-{nonce}", std::process::id()));
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("good.jpg"), b"valid bytes").unwrap();
        let cancel = AtomicBool::new(false);
        let res = copy_import_files_inner(
            &src.to_string_lossy(),
            &dst.to_string_lossy(),
            vec![
                CopyRequest { relative_path: "good.jpg".into() },
                CopyRequest { relative_path: "missing.jpg".into() },
            ],
            None,
            None,
            &cancel,
            |_| {},
        )
        .unwrap();
        assert!(!res.cancelled);
        assert_eq!(res.outcomes.len(), 1);
        assert!(res.outcomes[0].copied);
        assert_eq!(res.failed_file.as_deref(), Some("missing.jpg"));
        assert!(res.error.is_some());
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn civil_date_and_subfolder_modes_work() {
        assert_eq!(civil_from_days(0), (1970, 1, 1));
        assert_eq!(civil_from_days(19_782), (2024, 2, 29));
        let rel = Path::new("DCIM/IMG_0001.RAF");
        assert_eq!(dest_relative_path(Path::new("/nonexistent"), rel, "none", ""), rel);
        assert_eq!(format_date_subfolder(2026, 12, 23, "year_yymmdd", ""), Some(PathBuf::from("2026/261223")));
        assert_eq!(format_date_subfolder(2026, 12, 23, "year_date", ""), Some(PathBuf::from("2026/2026-12-23")));
        assert_eq!(format_date_subfolder(2026, 12, 23, "year_yyyymmdd", ""), Some(PathBuf::from("2026/20261223")));
        assert_eq!(format_date_subfolder(2026, 12, 23, "year_month", ""), Some(PathBuf::from("2026/12")));
        assert_eq!(format_date_subfolder(2026, 12, 23, "year_month_day", ""), Some(PathBuf::from("2026/12/23")));
        assert_eq!(format_date_subfolder(2026, 12, 23, "date_flat", ""), Some(PathBuf::from("2026-12-23")));
        assert_eq!(
            format_date_subfolder(2026, 12, 23, "custom", "{YYYY}/{MM}/{YY}{MM}{DD}"),
            Some(PathBuf::from("2026/12/261223"))
        );
        assert_eq!(format_date_subfolder(2026, 12, 23, "custom", "../evil"), None);
    }

    #[test]
    fn detects_duplicates_and_size_diff() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-ui24-dup-{}-{nonce}", std::process::id()));
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir_all(&src).unwrap();
        fs::create_dir_all(&dst).unwrap();
        fs::write(src.join("same.jpg"), b"123456").unwrap();
        fs::write(dst.join("same.jpg"), b"123456").unwrap();
        fs::write(src.join("diff.jpg"), b"123456").unwrap();
        fs::write(dst.join("diff.jpg"), b"1234").unwrap();
        fs::write(src.join("new.jpg"), b"999").unwrap();
        let req = vec![
            CopyRequest { relative_path: "same.jpg".into() },
            CopyRequest { relative_path: "diff.jpg".into() },
            CopyRequest { relative_path: "new.jpg".into() },
        ];
        let dups = tauri::async_runtime::block_on(check_import_duplicates(
            src.to_string_lossy().into_owned(),
            dst.to_string_lossy().into_owned(),
            req,
            None,
            None,
        ))
        .unwrap();
        assert_eq!(dups.len(), 2);
        assert_eq!(dups[0].relative_path, "same.jpg");
        assert!(dups[0].same_size);
        assert_eq!(dups[1].relative_path, "diff.jpg");
        assert!(!dups[1].same_size);
        assert_eq!(dups[1].existing_size, 4);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn detects_duplicates_with_date_subfolder_fast_index() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-ui24-dup-date-{}-{nonce}", std::process::id()));
        let src = base.join("src");
        let dst = base.join("dst");
        fs::create_dir_all(&src).unwrap();
        let src_file = src.join("shot.jpg");
        fs::write(&src_file, b"123456").unwrap();
        fs::write(src.join("brand_new.jpg"), b"789").unwrap();
        let dest_rel = dest_relative_path(&src_file, Path::new("shot.jpg"), "year_yymmdd", "");
        let target = dst.join(&dest_rel);
        fs::create_dir_all(target.parent().unwrap()).unwrap();
        fs::write(&target, b"123456").unwrap();
        let req = vec![
            CopyRequest { relative_path: "shot.jpg".into() },
            CopyRequest { relative_path: "brand_new.jpg".into() },
        ];
        let dups = tauri::async_runtime::block_on(check_import_duplicates(
            src.to_string_lossy().into_owned(),
            dst.to_string_lossy().into_owned(),
            req,
            Some("year_yymmdd".into()),
            None,
        ))
        .unwrap();
        assert_eq!(dups.len(), 1);
        assert_eq!(dups[0].relative_path, "shot.jpg");
        assert!(dups[0].same_size);
        fs::remove_dir_all(&base).unwrap();
    }

    #[test]
    fn rejects_traversal_for_preview_thumb() {
        let res = tauri::async_runtime::block_on(import_preview_thumb(
            std::env::temp_dir().to_string_lossy().into_owned(),
            "../secret.jpg".into(),
            None,
        ));
        assert!(res.is_err());
    }

    #[test]
    fn detect_import_sources_in_finds_dcim_volumes_and_dedups() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-detect-src-{}-{nonce}", std::process::id()));
        let card_a = base.join("CARD_B");
        let card_b = base.join("CARD_A");
        let non_dcim = base.join("OTHER");
        fs::create_dir_all(card_a.join("DCIM")).unwrap();
        fs::create_dir_all(card_b.join("dcim")).unwrap();
        fs::create_dir_all(&non_dcim).unwrap();

        let empty = detect_import_sources_in(&[]);
        assert!(empty.is_empty());

        let found = detect_import_sources_in(&[base.clone(), base.clone(), base.join("missing")]);
        let labels: Vec<&str> = found.iter().map(|s| s.label.as_str()).collect();
        assert_eq!(labels, ["CARD_A", "CARD_B"]);
        let _ = fs::remove_dir_all(&base);
    }
}
