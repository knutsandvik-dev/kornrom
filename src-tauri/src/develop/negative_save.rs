//! Save a converted negative as a NEW PNG beside the original image.
//! The original is never overwritten. Re-scan the folder to add the copy to the catalog.
use std::fs::OpenOptions;
use std::io::Write;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;
use crate::library::{db, LibraryState};

fn write_negative_png_copy(dir: &std::path::Path, stem: &str, bytes: &[u8]) -> Result<std::path::PathBuf, String> {
    let tagged = crate::export::insert_srgb_chunk_png(bytes);
    let payload: &[u8] = tagged.as_deref().unwrap_or(bytes);
    for n in 0..1000 {
        let suffix = if n == 0 { String::new() } else { format!("-{n}") };
        let name = format!("{stem}-positiv{suffix}.png");
        let path = dir.join(&name);
        match OpenOptions::new().write(true).create_new(true).open(&path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(payload).and_then(|_| file.sync_all()) {
                    drop(file);
                    let _ = std::fs::remove_file(&path);
                    return Err(format!("Kunne ikke skrive PNG: {e}"));
                }
                drop(file);
                let _ = crate::fs_atomic::sync_parent_dir(&path);
                return Ok(path);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Kunne ikke opprette kopi: {e}")),
        }
    }
    Err("For mange kopier med samme navn".into())
}

#[tauri::command]
pub async fn save_negative_copy(library: State<'_, LibraryState>, request: Request<'_>) -> Result<String, String> {
    let file_id: i64 = request
        .headers()
        .get("x-file-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .ok_or("Mangler gyldig fil-ID")?;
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
    tauri::async_runtime::spawn_blocking(move || {
        let path = write_negative_png_copy(&dir, &stem, &bytes)?;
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
    if !canonical.is_file()
        || !canonical.extension().is_some_and(|e| e.eq_ignore_ascii_case("png"))
    {
        return Err("Ugyldig PNG-fil".into());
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
            ext: "png".into(),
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
    use image::{ExtendedColorType, GenericImageView, ImageEncoder};

    #[test]
    fn negative_png_copy_embeds_srgb_chunk_and_never_overwrites() {
        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("kr-neg-save-{}-{nonce}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let mut png_bytes = Vec::new();
        PngEncoder::new(&mut png_bytes)
            .write_image(&[120u8; 4 * 2 * 3], 4, 2, ExtendedColorType::Rgb8)
            .unwrap();
        assert!(!png_bytes.windows(4).any(|w| w == b"sRGB"));

        let first = write_negative_png_copy(&dir, "IMG_001", &png_bytes).expect("first write");
        assert_eq!(first.file_name().unwrap().to_str().unwrap(), "IMG_001-positiv.png");
        let saved = std::fs::read(&first).unwrap();
        let srgb_pos = saved.windows(4).position(|w| w == b"sRGB").expect("sRGB chunk must exist");
        let idat_pos = saved.windows(4).position(|w| w == b"IDAT").expect("IDAT chunk must exist");
        assert!(srgb_pos < idat_pos, "sRGB must precede IDAT");
        assert_eq!(image::load_from_memory(&saved).unwrap().dimensions(), (4, 2));

        // Second write with already-tagged PNG creates -1 copy without duplicating sRGB.
        let second = write_negative_png_copy(&dir, "IMG_001", &saved).expect("second write");
        assert_eq!(second.file_name().unwrap().to_str().unwrap(), "IMG_001-positiv-1.png");
        let saved2 = std::fs::read(&second).unwrap();
        assert_eq!(saved2.windows(4).filter(|w| *w == b"sRGB").count(), 1);
        assert_eq!(std::fs::read(&first).unwrap(), saved);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
