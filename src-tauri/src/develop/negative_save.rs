//! Save a converted negative as a NEW copy beside the original image
//! (PNG with sRGB+EXIF, JPEG 95% with sRGB ICC+EXIF, or 16-bit TIFF with sRGB ICC+tags).
//! The original is never overwritten.
use std::fs::OpenOptions;
use std::io::{BufWriter, Write};
use std::path::{Path, PathBuf};

use image::codecs::jpeg::JpegEncoder;
use image::{ExtendedColorType};
use tauri::ipc::{InvokeBody, Request};
use tauri::State;
use tiff::encoder::{colortype, TiffEncoder};
use tiff::tags::Tag as TiffTag;

use crate::export::PhotoMeta;
use crate::library::{db, LibraryState};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CopyFormat {
    Png,
    Jpeg,
    Tiff16,
}

impl CopyFormat {
    fn from_header(raw: Option<&str>) -> Result<Self, String> {
        match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
            None | Some("") | Some("png") => Ok(Self::Png),
            Some("jpeg") | Some("jpg") => Ok(Self::Jpeg),
            Some("tiff16") | Some("tiff") | Some("tif") => Ok(Self::Tiff16),
            Some(other) => Err(format!("Ukjent kopi-format: {other}")),
        }
    }

    fn ext(self) -> &'static str {
        match self {
            Self::Png => "png",
            Self::Jpeg => "jpg",
            Self::Tiff16 => "tif",
        }
    }
}

fn next_unique_copy_target(dir: &Path, stem: &str, ext: &str) -> Result<(PathBuf, std::fs::File), String> {
    for n in 0..1000 {
        let suffix = if n == 0 { String::new() } else { format!("-{n}") };
        let name = format!("{stem}-positiv{suffix}.{ext}");
        let path = dir.join(&name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(file) => return Ok((path, file)),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Kunne ikke opprette kopi: {e}")),
        }
    }
    Err("For mange kopier med samme navn".into())
}

fn write_negative_copy_impl(
    dir: &Path,
    stem: &str,
    png_bytes: &[u8],
    format: CopyFormat,
    photo: &PhotoMeta,
) -> Result<PathBuf, String> {
    let exif = crate::export::build_exif(photo).ok();
    match format {
        CopyFormat::Png => {
            let with_srgb = crate::export::insert_srgb_chunk_png(png_bytes);
            let srgb_slice: &[u8] = with_srgb.as_deref().unwrap_or(png_bytes);
            let with_exif = exif.as_deref().and_then(|t| crate::export::insert_exif_png(srgb_slice, t));
            let payload: &[u8] = with_exif.as_deref().unwrap_or(srgb_slice);
            let (path, mut file) = next_unique_copy_target(dir, stem, CopyFormat::Png.ext())?;
            if let Err(e) = file.write_all(payload).and_then(|_| file.sync_all()) {
                drop(file);
                let _ = std::fs::remove_file(&path);
                return Err(format!("Kunne ikke skrive PNG: {e}"));
            }
            drop(file);
            let _ = crate::fs_atomic::sync_parent_dir(&path);
            Ok(path)
        }
        CopyFormat::Jpeg => {
            let img = image::load_from_memory(png_bytes)
                .map_err(|e| format!("Kunne ikke lese rendret bilde: {e}"))?
                .to_rgb8();
            let (w, h) = img.dimensions();
            let mut jpg = Vec::new();
            JpegEncoder::new_with_quality(&mut jpg, 95)
                .encode(img.as_raw(), w, h, ExtendedColorType::Rgb8)
                .map_err(|e| format!("JPEG-koding feilet: {e}"))?;
            let with_exif = exif.as_deref().and_then(|t| crate::export::insert_exif(&jpg, t)).unwrap_or(jpg);
            let icc = crate::export::srgb_icc_profile();
            let payload = crate::export::insert_icc_jpeg(&with_exif, icc).unwrap_or(with_exif);
            let (path, mut file) = next_unique_copy_target(dir, stem, CopyFormat::Jpeg.ext())?;
            if let Err(e) = file.write_all(&payload).and_then(|_| file.sync_all()) {
                drop(file);
                let _ = std::fs::remove_file(&path);
                return Err(format!("Kunne ikke skrive JPEG: {e}"));
            }
            drop(file);
            let _ = crate::fs_atomic::sync_parent_dir(&path);
            Ok(path)
        }
        CopyFormat::Tiff16 => {
            let img = image::load_from_memory(png_bytes)
                .map_err(|e| format!("Kunne ikke lese rendret bilde: {e}"))?
                .to_rgb8();
            let (w, h) = img.dimensions();
            let rgb16: Vec<u16> = img.as_raw().iter().map(|&v| (v as u16) * 257).collect();
            let (path, file) = next_unique_copy_target(dir, stem, CopyFormat::Tiff16.ext())?;
            let mut writer = BufWriter::new(file);
            let encode_res: Result<(), String> = (|| {
                let mut enc = TiffEncoder::new(&mut writer).map_err(|e| format!("TIFF-koding feilet: {e}"))?;
                let mut timg = enc
                    .new_image::<colortype::RGB16>(w, h)
                    .map_err(|e| format!("TIFF-koding feilet: {e}"))?;
                {
                    let dir_enc = timg.encoder();
                    dir_enc.write_tag(TiffTag::Software, "SKIMRE").map_err(|e| format!("TIFF-tag feilet: {e}"))?;
                    if let Some(v) = &photo.make {
                        dir_enc.write_tag(TiffTag::Unknown(271), v.as_str()).map_err(|e| format!("TIFF-tag feilet: {e}"))?;
                    }
                    if let Some(v) = &photo.model {
                        dir_enc.write_tag(TiffTag::Unknown(272), v.as_str()).map_err(|e| format!("TIFF-tag feilet: {e}"))?;
                    }
                    if let Some(v) = &photo.datetime {
                        dir_enc.write_tag(TiffTag::Unknown(306), v.as_str()).map_err(|e| format!("TIFF-tag feilet: {e}"))?;
                    }
                    let icc = crate::export::srgb_icc_profile();
                    dir_enc.write_tag(TiffTag::Unknown(34675), icc.as_slice()).map_err(|e| format!("TIFF ICC feilet: {e}"))?;
                }
                timg.write_data(&rgb16).map_err(|e| format!("TIFF-koding feilet: {e}"))
            })();
            if let Err(err) = encode_res {
                drop(writer);
                let _ = std::fs::remove_file(&path);
                return Err(err);
            }
            let file = match writer.into_inner() {
                Ok(f) => f,
                Err(err) => {
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("TIFF-lagring feilet: {}", err.error()));
                }
            };
            if let Err(err) = file.sync_all() {
                drop(file);
                let _ = std::fs::remove_file(&path);
                return Err(format!("TIFF-sync feilet: {err}"));
            }
            drop(file);
            let _ = crate::fs_atomic::sync_parent_dir(&path);
            Ok(path)
        }
    }
}

#[tauri::command]
pub async fn save_negative_copy(library: State<'_, LibraryState>, request: Request<'_>) -> Result<String, String> {
    let file_id: i64 = request
        .headers()
        .get("x-file-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or("Mangler gyldig fil-ID")?;
    let format = CopyFormat::from_header(request.headers().get("x-format").and_then(|v| v.to_str().ok()))?;
    let bytes: Vec<u8> = match request.body() {
        InvokeBody::Raw(b) => b.clone(),
        _ => return Err("Forventet binære PNG-data".into()),
    };
    if bytes.len() < 32 || bytes.len() > 80_000_000 || !bytes.starts_with(b"\x89PNG\r\n\x1a\n") {
        return Err("Ugyldig PNG eller for stor fil (maks 80 MB)".into());
    }
    let location = {
        let conn = library.lock_db();
        db::file_location(&conn, file_id).map_err(|e| e.to_string())?
            .ok_or("Bildet finnes ikke i biblioteket")?
    };
    let source = location.abs_path;
    if !source.is_file() { return Err("Originalbildet er ikke tilgjengelig".into()); }
    let dir = source.parent().ok_or("Finner ikke bildemappen")?.to_path_buf();
    let stem = source.file_stem().and_then(|s| s.to_str()).ok_or("Ugyldig filnavn")?.to_string();
    let kind = location.kind;
    tauri::async_runtime::spawn_blocking(move || {
        let photo = crate::export::source_meta(&source, kind);
        let path = write_negative_copy_impl(&dir, &stem, &bytes, format, &photo)?;
        Ok(path.to_string_lossy().into_owned())
    }).await.map_err(|e| e.to_string())?
}

/// UX-4.4: Registrerer en nylig lagret negativkopi umiddelbart i katalogen og returnerer FileEntry
/// slik at Negativlab kan åpne bildet direkte i Rediger uten å vente på full mappeskanning.
#[tauri::command]
pub async fn register_negative_copy(
    library: State<'_, LibraryState>,
    path: String,
) -> Result<db::FileEntry, String> {
    let canonical = std::fs::canonicalize(&path).map_err(|e| format!("Finner ikke lagret kopi: {e}"))?;
    let ext = canonical
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !canonical.is_file() || !matches!(ext.as_str(), "png" | "jpg" | "jpeg" | "tif" | "tiff") {
        return Err("Ugyldig bildekopi (forventet PNG, JPEG eller TIFF)".into());
    }
    let meta = std::fs::metadata(&canonical).map_err(|e| e.to_string())?;
    let size = meta.len() as i64;
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let mut conn = library.lock_db();
    let roots = db::list_roots_unlocked_info(&conn).map_err(|e| e.to_string())?;
    let mut matched: Option<(i64, usize, std::path::PathBuf)> = None;
    for r in roots {
        let Ok(root_canon) = std::fs::canonicalize(&r.path) else {
            continue;
        };
        if let Ok(rel) = canonical.strip_prefix(&root_canon) {
            let root_len = root_canon.as_os_str().len();
            let replace = matched.as_ref().is_none_or(|(_, prev_len, _)| root_len > *prev_len);
            if replace {
                matched = Some((r.id, root_len, rel.to_path_buf()));
            }
        }
    }
    let Some((root_id, _, rel)) = matched else {
        return Err("Lagret kopi ligger utenfor registrerte bibliotekmapper".into());
    };
    let rel_path = rel.to_string_lossy().replace('\\', "/");
    let file_name = rel
        .file_name()
        .map(|s| s.to_string_lossy().into_owned())
        .unwrap_or_else(|| rel_path.clone());
    let folder = rel
        .parent()
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .unwrap_or_default();
    db::upsert_files(
        &mut conn,
        root_id,
        &[db::ScannedFile {
            rel_path: rel_path.clone(),
            file_name,
            folder,
            ext,
            size,
            mtime,
            has_edit: false,
            marks: None,
        }],
    )
    .map_err(|e| e.to_string())?;
    conn.query_row(
        "SELECT f.id, f.file_name, f.folder, f.mtime, f.captured_at, f.width, f.height, f.camera, f.has_edit,
                f.rating, f.flag, f.label,
                (SELECT group_concat(keyword, char(31)) FROM file_keywords k WHERE k.file_id = f.id)
         FROM files f WHERE f.root_id = ?1 AND f.rel_path = ?2",
        rusqlite::params![root_id, rel_path],
        |row| {
            Ok(db::FileEntry {
                id: row.get(0)?,
                file_name: row.get(1)?,
                folder: row.get(2)?,
                mtime: row.get(3)?,
                captured_at: row.get(4)?,
                width: row.get(5)?,
                height: row.get(6)?,
                camera: row.get(7)?,
                has_edit: row.get::<_, i64>(8)? != 0,
                rating: row.get(9)?,
                flag: row.get(10)?,
                label: row.get(11)?,
                keywords: crate::organize::split_keywords(row.get(12)?),
            })
        },
    )
    .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::codecs::png::PngEncoder;
    use image::{GenericImageView, ImageEncoder};

    fn make_test_png() -> Vec<u8> {
        let mut png_bytes = Vec::new();
        PngEncoder::new(&mut png_bytes)
            .write_image(&[120u8; 4 * 2 * 3], 4, 2, ExtendedColorType::Rgb8)
            .unwrap();
        png_bytes
    }

    #[test]
    fn negative_png_copy_embeds_srgb_and_exif_and_never_overwrites() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kr-neg-save-{}-{nonce}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let png_bytes = make_test_png();
        let meta = PhotoMeta {
            make: Some("Canon".into()),
            model: Some("EOS 5D".into()),
            datetime: Some("2026:12:24 12:00:00".into()),
            ..Default::default()
        };

        let first = write_negative_copy_impl(&dir, "IMG_001", &png_bytes, CopyFormat::Png, &meta).expect("first png");
        assert_eq!(first.file_name().unwrap().to_str().unwrap(), "IMG_001-positiv.png");
        let saved = std::fs::read(&first).unwrap();
        let srgb_pos = saved.windows(4).position(|w| w == b"sRGB").expect("sRGB chunk must exist");
        let idat_pos = saved.windows(4).position(|w| w == b"IDAT").expect("IDAT chunk must exist");
        assert!(srgb_pos < idat_pos, "sRGB must precede IDAT");
        assert!(saved.windows(4).any(|w| w == b"eXIf"), "PNG should embed eXIf chunk when metadata exists");
        assert_eq!(image::load_from_memory(&saved).unwrap().dimensions(), (4, 2));

        let second = write_negative_copy_impl(&dir, "IMG_001", &saved, CopyFormat::Png, &meta).expect("second png");
        assert_eq!(second.file_name().unwrap().to_str().unwrap(), "IMG_001-positiv-1.png");
        assert_eq!(std::fs::read(&first).unwrap(), saved);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn negative_jpeg_and_tiff16_copies_encode_cleanly_with_metadata() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kr-neg-save-fmt-{}-{nonce}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let png_bytes = make_test_png();
        let meta = PhotoMeta {
            make: Some("Fujifilm".into()),
            model: Some("X-T5".into()),
            iso: Some(400),
            ..Default::default()
        };

        let jpg_path = write_negative_copy_impl(&dir, "ROLL_01", &png_bytes, CopyFormat::Jpeg, &meta).expect("jpeg write");
        assert_eq!(jpg_path.file_name().unwrap().to_str().unwrap(), "ROLL_01-positiv.jpg");
        let jpg_bytes = std::fs::read(&jpg_path).unwrap();
        assert!(jpg_bytes.starts_with(&[0xff, 0xd8]));
        assert!(jpg_bytes.windows(6).any(|w| w == b"Exif\0\0"));
        assert!(jpg_bytes.windows(11).any(|w| w == b"ICC_PROFILE"));
        assert_eq!(image::load_from_memory(&jpg_bytes).unwrap().dimensions(), (4, 2));

        let tif_path = write_negative_copy_impl(&dir, "ROLL_01", &png_bytes, CopyFormat::Tiff16, &meta).expect("tiff16 write");
        assert_eq!(tif_path.file_name().unwrap().to_str().unwrap(), "ROLL_01-positiv.tif");
        let tif_bytes = std::fs::read(&tif_path).unwrap();
        assert!(tif_bytes.starts_with(b"II*\0") || tif_bytes.starts_with(b"MM\0*"));
        assert_eq!(image::load_from_memory(&tif_bytes).unwrap().dimensions(), (4, 2));

        assert_eq!(CopyFormat::from_header(None).unwrap(), CopyFormat::Png);
        assert_eq!(CopyFormat::from_header(Some("jpeg")).unwrap(), CopyFormat::Jpeg);
        assert_eq!(CopyFormat::from_header(Some("tiff16")).unwrap(), CopyFormat::Tiff16);
        assert!(CopyFormat::from_header(Some("bogus")).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
