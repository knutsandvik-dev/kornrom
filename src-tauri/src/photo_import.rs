//! UI-22 stage 1. Source read-only; destination write-only, never overwrites.
use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use tauri::ipc::Response;
use walkdir::WalkDir;

use crate::formats::FileKind;
use crate::raw::{self, EmbeddedPreview};

const MAX_FILES: usize = 100_000;
const THUMB_MAX_SIDE: u32 = 240;
const RAW_FAST_JPEG_MAX_BYTES: usize = 450 * 1024;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub relative_path: String,
    pub size: u64,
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
pub struct ImportDuplicate {
    pub relative_path: String,
    pub same_size: bool,
    pub existing_size: u64,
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
        if count == 0 { break; }
        hasher.update(&buffer[..count]);
    }
    Ok(hasher.finalize().into())
}

#[tauri::command]
pub async fn scan_import_source(source: String) -> Result<Vec<ImportCandidate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = fs::canonicalize(&source).map_err(|e| e.to_string())?;
        if !root.is_dir() { return Err("Kilden er ikke en mappe".into()); }
        let mut files = Vec::new();
        for entry in WalkDir::new(&root).follow_links(false).into_iter() {
            let entry = entry.map_err(|e| e.to_string())?;
            if !entry.file_type().is_file() { continue; }
            let path = entry.path();
            if crate::formats::kind_for_path(path).is_none() { continue; }
            let relative = path.strip_prefix(&root).map_err(|e| e.to_string())?;
            files.push(ImportCandidate {
                relative_path: relative.to_string_lossy().replace('\\', "/"),
                size: entry.metadata().map_err(|e| e.to_string())?.len(),
            });
            if files.len() > MAX_FILES { return Err("For mange filer i én import".into()); }
        }
        files.sort_by(|a,b| a.relative_path.cmp(&b.relative_path));
        Ok(files)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn copy_import_files(
    source: String,
    destination: String,
    files: Vec<CopyRequest>,
    subfolder_mode: Option<String>,
    subfolder_template: Option<String>,
) -> Result<Vec<CopyOutcome>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let mode = subfolder_mode.unwrap_or_else(|| "none".into());
        let template = subfolder_template.unwrap_or_else(|| "{YYYY}/{YY}{MM}{DD}".into());
        if files.len() > MAX_FILES { return Err("For mange filer".into()); }
        let source_root = fs::canonicalize(&source).map_err(|e| e.to_string())?;
        if !source_root.is_dir() { return Err("Ugyldig kilde".into()); }
        fs::create_dir_all(&destination).map_err(|e| e.to_string())?;
        let dest_root = fs::canonicalize(&destination).map_err(|e| e.to_string())?;
        if dest_root.starts_with(&source_root) || source_root.starts_with(&dest_root) {
            return Err("Kilde og mål kan ikke være samme eller overlappende mappe".into());
        }
        let mut outcomes = Vec::new();
        for item in files {
            let rel = safe_relative(&item.relative_path)?;
            let from = source_root.join(&rel);
            let canonical = fs::canonicalize(&from).map_err(|e| e.to_string())?;
            if !canonical.starts_with(&source_root) || !canonical.is_file()
                || crate::formats::kind_for_path(&canonical).is_none() {
                return Err(format!("Ugyldig bildefil: {}", item.relative_path));
            }
            let dest_rel = dest_relative_path(&canonical, &rel, &mode, &template);
            let dest_rel_str = dest_rel.to_string_lossy().replace('\\', "/");
            let to = dest_root.join(&dest_rel);
            let parent = to.parent().ok_or("Mangler målmappe")?;
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            let parent_real = fs::canonicalize(parent).map_err(|e| e.to_string())?;
            if !parent_real.starts_with(&dest_root) { return Err("Utrygg målmappe".into()); }
            let mut output = match OpenOptions::new().write(true).create_new(true).open(&to) {
                Ok(f) => f,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    outcomes.push(CopyOutcome {relative_path:item.relative_path, dest_relative_path: dest_rel_str, copied:false, message:"Finnes allerede, ikke overskrevet".into()});
                    continue;
                }
                Err(e) => return Err(e.to_string()),
            };
            let result = (|| -> Result<(), String> {
                let mut input = File::open(&canonical).map_err(|e| e.to_string())?;
                std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
                output.flush().map_err(|e| e.to_string())?;
                output.sync_all().map_err(|e| e.to_string())?;
                drop(output);
                if sha256(&canonical)? != sha256(&to)? { return Err("SHA-256 avvik".into()); }
                Ok(())
            })();
            if let Err(error) = result {
                let _ = fs::remove_file(&to);
                return Err(format!("Importfeil for {}: {error}", item.relative_path));
            }
            outcomes.push(CopyOutcome {relative_path:item.relative_path, dest_relative_path: dest_rel_str, copied:true, message:"Kopiert og SHA-256-verifisert".into()});
        }
        Ok(outcomes)
    }).await.map_err(|e| e.to_string())?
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

fn encode_jpeg_thumb(img: image::DynamicImage) -> Result<Vec<u8>, String> {
    let thumb = if img.width().max(img.height()) > THUMB_MAX_SIDE {
        img.thumbnail(THUMB_MAX_SIDE, THUMB_MAX_SIDE)
    } else {
        img
    };
    let rgb = thumb.to_rgb8();
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, 74)
        .encode(rgb.as_raw(), rgb.width(), rgb.height(), ExtendedColorType::Rgb8)
        .map_err(|e| format!("Kunne ikke kode miniatyr: {e}"))?;
    Ok(out)
}

fn apply_raw_flip(img: image::DynamicImage, flip: i32) -> image::DynamicImage {
    match flip {
        3 => img.rotate180(),
        5 => img.rotate270(),
        6 => img.rotate90(),
        _ => img,
    }
}

fn build_import_thumb(path: &Path, kind: FileKind) -> Result<Vec<u8>, String> {
    match kind {
        FileKind::Raw => {
            let preview = raw::extract_preview_fast(path, THUMB_MAX_SIDE).map_err(|e| e.to_string())?;
            let flip = preview.metadata.flip;
            match preview.preview {
                Some(EmbeddedPreview::Jpeg(bytes)) => {
                    if flip == 0 && bytes.len() <= RAW_FAST_JPEG_MAX_BYTES {
                        return Ok(bytes);
                    }
                    let img = image::load_from_memory(&bytes).map_err(|e| e.to_string())?;
                    encode_jpeg_thumb(apply_raw_flip(img, flip))
                }
                Some(EmbeddedPreview::Rgb8 { width, height, data }) => {
                    let buf = image::RgbImage::from_raw(width, height, data)
                        .ok_or_else(|| "Ugyldig innebygd RGB-buffer".to_string())?;
                    encode_jpeg_thumb(apply_raw_flip(image::DynamicImage::ImageRgb8(buf), flip))
                }
                None => Ok(Vec::new()),
            }
        }
        FileKind::Raster => {
            let img = image::open(path).map_err(|e| e.to_string())?;
            encode_jpeg_thumb(img)
        }
    }
}

#[tauri::command]
pub async fn import_preview_thumb(source: String, relative_path: String) -> Result<Response, String> {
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
        build_import_thumb(&canonical, kind)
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
        let call = || tauri::async_runtime::block_on(copy_import_files(
            src.to_string_lossy().into_owned(),
            dst.to_string_lossy().into_owned(),
            request(),
            None,
            None,
        ));
        let first = call().expect("first import should succeed");
        assert_eq!(first.len(), 1);
        assert!(first[0].copied);
        let copy = dst.join("DCIM").join("TEST_0001.CR2");
        assert_eq!(fs::read(&copy).unwrap(), bytes);
        assert_eq!(sha256(&original).unwrap(), sha256(&copy).unwrap());
        let second = call().expect("duplicate import should succeed without writing");
        assert_eq!(second.len(), 1);
        assert!(!second[0].copied);
        assert_eq!(fs::read(&copy).unwrap(), bytes);
        assert_eq!(fs::read(&original).unwrap(), bytes);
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
        ));
        assert!(res.is_err());
    }
}
