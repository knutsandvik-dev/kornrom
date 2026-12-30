//! Redigerte miniatyrer (trinn 13).
//!
//! Frontend rendrer bildet med redigeringene (samme shadere som visning og eksport) og sender
//! pikslene hit. Vi skalerer ned, koder JPEG og lagrer i `<cache>/thumbs-edited/`.
//!
//! Filnavnet inneholder en hash av *redigeringene* (sidecar-feltet «settings»), ikke av hele
//! sidecar-filen – så stjerner/flagg endrer ikke miniatyren. Endres redigeringene, passer ikke
//! hashen lenger, og originalminiatyren vises til en ny er laget.
//!
//! Forespørsel (binær, samme oppbygning som eksport):
//!   `[u32 LE: JSON-lengde][JSON: {fileId, edit, width, height, bits: 8}][RGB8-piksler]`
//! der `edit` er sidecar-dokumentet (JSON-tekst) som ble rendret.

use std::fs;
use std::path::{Path, PathBuf};

use image::codecs::jpeg::JpegEncoder;
use image::{DynamicImage, RgbImage};
use serde::Deserialize;
use serde_json::Value;
use tauri::ipc::{InvokeBody, Request};
use tauri::State;

use crate::develop::sidecar::MAX_SIDECAR_BYTES;
use crate::formats;
use crate::library::{db, LibraryState};

const DIR: &str = "thumbs-edited";
/// Samme størrelse som vanlige miniatyrer.
const SIZE: u32 = 512;
const QUALITY: u8 = 82;
const MAX_HEADER_BYTES: usize = 4 * 1024 * 1024; // trinn 23: redigeringer med penselstrøk
const MAX_IDS: usize = 20_000;
const MAX_SIDE: u32 = 4096;

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

fn file_key(abs: &Path, size: i64, mtime: i64) -> String {
    format!("{:016x}", fnv1a64(format!("{}|{size}|{mtime}|e1", abs.to_string_lossy()).as_bytes()))
}

/// Hash av redigeringene i et sidecar-dokument. `None` = ingen redigeringer.
/// serde_json sorterer nøklene, så samme innhold gir alltid samme hash.
pub fn settings_hash(doc: &Value) -> Option<String> {
    let settings = doc.get("settings")?;
    if !settings.is_object() {
        return None;
    }
    Some(format!("{:016x}", fnv1a64(settings.to_string().as_bytes())))
}

fn sidecar_settings_hash(image: &Path) -> Option<String> {
    let text = fs::read_to_string(formats::sidecar_path(image)).ok()?;
    if text.len() > MAX_SIDECAR_BYTES {
        return None;
    }
    settings_hash(&serde_json::from_str::<Value>(&text).ok()?)
}

fn path_for(cache_dir: &Path, fkey: &str, shash: &str) -> PathBuf {
    cache_dir.join(DIR).join(&fkey[..2]).join(format!("{fkey}-{shash}.jpg"))
}

pub enum Lookup {
    /// Bildet har ingen redigeringer – bruk vanlig miniatyr.
    NotEdited,
    /// Redigert, men redigert miniatyr mangler eller er utdatert.
    Stale,
    Found(Vec<u8>),
}

pub fn lookup(cache_dir: &Path, loc: &db::FileLocation) -> Lookup {
    let Some(shash) = sidecar_settings_hash(&loc.abs_path) else { return Lookup::NotEdited };
    let path = path_for(cache_dir, &file_key(&loc.abs_path, loc.size, loc.mtime), &shash);
    match fs::read(&path) {
        Ok(bytes) if !bytes.is_empty() => Lookup::Found(bytes),
        _ => Lookup::Stale,
    }
}

fn is_stale(cache_dir: &Path, loc: &db::FileLocation) -> bool {
    match sidecar_settings_hash(&loc.abs_path) {
        Some(shash) => !path_for(cache_dir, &file_key(&loc.abs_path, loc.size, loc.mtime), &shash).is_file(),
        None => false,
    }
}

/// Skalerer ned, koder JPEG og lagrer. Eldre versjoner for samme bilde slettes.
pub fn store(cache_dir: &Path, loc: &db::FileLocation, shash: &str, width: u32, height: u32, pixels: &[u8]) -> Result<(), String> {
    store_vec(cache_dir, loc, shash, width, height, pixels.to_vec())
}

fn store_vec(cache_dir: &Path, loc: &db::FileLocation, shash: &str, width: u32, height: u32, pixels: Vec<u8>) -> Result<(), String> {
    let img = RgbImage::from_raw(width, height, pixels).ok_or("Feil bildestørrelse")?;
    let mut img = DynamicImage::ImageRgb8(img);
    if width > SIZE || height > SIZE {
        img = img.thumbnail(SIZE, SIZE);
    }
    let mut jpeg = Vec::new();
    img.into_rgb8()
        .write_with_encoder(JpegEncoder::new_with_quality(&mut jpeg, QUALITY))
        .map_err(|e| format!("Kunne ikke kode miniatyr: {e}"))?;

    let fkey = file_key(&loc.abs_path, loc.size, loc.mtime);
    let target = path_for(cache_dir, &fkey, shash);
    let dir = target.parent().ok_or("Ugyldig cache-sti")?;
    fs::create_dir_all(dir).map_err(|e| format!("Kunne ikke opprette {}: {e}", dir.display()))?;
    if let Err(e) = crate::fs_atomic::write_atomic(&target, &jpeg, None) {
        if !target.exists() {
            return Err(format!("Kunne ikke lagre miniatyr: {e}"));
        }
    }
    let prefix = format!("{fkey}-");
    if let Ok(entries) = fs::read_dir(dir) {
        for e in entries.flatten() {
            if e.file_name().to_string_lossy().starts_with(&prefix) && e.path() != target {
                let _ = fs::remove_file(e.path());
            }
        }
    }
    Ok(())
}

// ---------- Forespørsel ----------

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Meta {
    file_id: i64,
    edit: String,
    width: u32,
    height: u32,
    bits: u8,
}

fn parse_with_offset(body: &[u8]) -> Result<(Meta, usize), String> {
    let len_bytes: [u8; 4] = body
        .get(0..4)
        .and_then(|b| b.try_into().ok())
        .ok_or("Tom forespørsel")?;
    let len = u32::from_le_bytes(len_bytes) as usize;
    if len == 0 || len > MAX_HEADER_BYTES {
        return Err("Ugyldig hode".into());
    }
    let end = 4usize.checked_add(len).ok_or("Ugyldig hode")?;
    let json = body.get(4..end).ok_or("Avkortet forespørsel")?;
    let meta: Meta = serde_json::from_slice(json).map_err(|e| format!("Ugyldig hode: {e}"))?;
    if meta.bits != 8 || meta.width == 0 || meta.height == 0 || meta.width > MAX_SIDE || meta.height > MAX_SIDE {
        return Err("Ugyldig bildestørrelse".into());
    }
    let expected = (meta.width as usize)
        .checked_mul(meta.height as usize)
        .and_then(|n| n.checked_mul(3))
        .ok_or("Bildet er for stort")?;
    if body.len().saturating_sub(end) != expected {
        return Err("Feil datamengde".into());
    }
    Ok((meta, end))
}

#[cfg(test)]
fn parse(body: &[u8]) -> Result<(Meta, &[u8]), String> {
    let (meta, offset) = parse_with_offset(body)?;
    Ok((meta, &body[offset..]))
}

// ---------- Kommandoer ----------

/// Lagrer en redigert miniatyr. `false` = redigeringene er endret i mellomtiden (ikke lagret).
#[tauri::command]
pub async fn save_edited_thumb(library: State<'_, LibraryState>, request: Request<'_>) -> Result<bool, String> {
    let bytes = match request.body() {
        InvokeBody::Raw(bytes) => bytes.as_slice(),
        _ => return Err("Forventet binære bildedata".into()),
    };
    let (meta, pixel_offset) = parse_with_offset(bytes)?;
    let doc: Value = serde_json::from_str(&meta.edit).map_err(|e| format!("Ugyldige redigeringer: {e}"))?;
    let Some(shash) = settings_hash(&doc) else { return Ok(false) };
    let loc = {
        let conn = library.lock_db();
        db::file_location(&conn, meta.file_id)
            .map_err(|e| format!("Databasefeil: {e}"))?
            .ok_or("Bildet finnes ikke lenger i biblioteket")?
    };
    let pixels = bytes[pixel_offset..].to_vec();
    let cache_dir = library.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Ikke lagre en miniatyr for redigeringer som allerede er erstattet.
        if sidecar_settings_hash(&loc.abs_path).as_deref() != Some(shash.as_str()) {
            return Ok(false);
        }
        store_vec(&cache_dir, &loc, &shash, meta.width, meta.height, pixels)?;
        Ok(true)
    })
    .await
    .map_err(|e| format!("Avbrutt: {e}"))?
}

fn stale_edited_thumb_ids(cache_dir: &Path, locations: Vec<db::FileLocation>) -> Vec<i64> {
    locations
        .into_iter()
        .filter(|l| l.abs_path.is_file() && is_stale(cache_dir, l))
        .map(|l| l.id)
        .collect()
}

/// Hvilke av bildene som er redigert, men mangler oppdatert redigert miniatyr.
#[tauri::command]
pub async fn missing_edited_thumbs(library: State<'_, LibraryState>, file_ids: Vec<i64>) -> Result<Vec<i64>, String> {
    if file_ids.len() > MAX_IDS {
        return Err("For mange bilder på én gang".into());
    }
    let locations: Vec<db::FileLocation> = {
        let conn = library.lock_db();
        db::file_locations(&conn, &file_ids).map_err(|e| format!("Databasefeil: {e}"))?
    };
    let cache_dir = library.cache_dir.clone();
    tauri::async_runtime::spawn_blocking(move || stale_edited_thumb_ids(&cache_dir, locations))
        .await
        .map_err(|e| format!("Avbrutt: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::formats::FileKind;

    fn setup(name: &str) -> (PathBuf, db::FileLocation) {
        let dir = std::env::temp_dir().join(format!("kornrom-ethumb-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("tmp");
        let img = dir.join("IMG_0001.jpg");
        fs::write(&img, b"bilde").expect("bilde");
        (dir, db::FileLocation { id: 1, abs_path: img, size: 5, mtime: 1, kind: FileKind::Raster })
    }

    #[test]
    fn hash_ignores_marks_and_key_order() {
        let a: Value = serde_json::from_str(r#"{"settings":{"exposure":0.5,"contrast":10},"marks":{"rating":3}}"#).expect("a");
        let b: Value = serde_json::from_str(r#"{"marks":{"rating":5},"settings":{"contrast":10,"exposure":0.5}}"#).expect("b");
        let c: Value = serde_json::from_str(r#"{"settings":{"exposure":0.6,"contrast":10}}"#).expect("c");
        assert_eq!(settings_hash(&a), settings_hash(&b));
        assert_ne!(settings_hash(&a), settings_hash(&c));
        assert_eq!(settings_hash(&serde_json::from_str(r#"{"marks":{}}"#).expect("d")), None);
    }

    #[test]
    fn store_lookup_and_invalidate() {
        let (dir, loc) = setup("roundtrip");
        let cache = dir.join("cache");
        assert!(matches!(lookup(&cache, &loc), Lookup::NotEdited));

        let side = formats::sidecar_path(&loc.abs_path);
        fs::write(&side, r#"{"settings":{"exposure":1}}"#).expect("sidecar");
        assert!(matches!(lookup(&cache, &loc), Lookup::Stale));
        assert!(is_stale(&cache, &loc));

        let shash = sidecar_settings_hash(&loc.abs_path).expect("hash");
        store(&cache, &loc, &shash, 1024, 512, &vec![120u8; 1024 * 512 * 3]).expect("lagre");
        let Lookup::Found(bytes) = lookup(&cache, &loc) else { panic!("skal finnes") };
        let thumb = image::load_from_memory(&bytes).expect("jpeg");
        assert_eq!((thumb.width(), thumb.height()), (512, 256));

        // Bare merking endret → fortsatt gyldig
        fs::write(&side, r#"{"marks":{"rating":4},"settings":{"exposure":1}}"#).expect("sidecar");
        assert!(matches!(lookup(&cache, &loc), Lookup::Found(_)));

        // Redigeringen endret → utdatert; ny lagring rydder bort den gamle
        fs::write(&side, r#"{"settings":{"exposure":2}}"#).expect("sidecar");
        assert!(matches!(lookup(&cache, &loc), Lookup::Stale));
        let shash2 = sidecar_settings_hash(&loc.abs_path).expect("hash");
        store(&cache, &loc, &shash2, 8, 8, &[0u8; 8 * 8 * 3]).expect("lagre");
        let shard = path_for(&cache, &file_key(&loc.abs_path, 5, 1), &shash2);
        let n = fs::read_dir(shard.parent().expect("mappe")).expect("dir").count();
        assert_eq!(n, 1, "gamle versjoner skal slettes");

        // Redigeringene fjernet → vanlig miniatyr
        fs::remove_file(&side).expect("slett");
        assert!(matches!(lookup(&cache, &loc), Lookup::NotEdited));
        assert_eq!(fs::read(&loc.abs_path).expect("bilde"), b"bilde", "originalen skal aldri endres");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_body() {
        let meta = r#"{"fileId":1,"edit":"{}","width":2,"height":1,"bits":8}"#;
        let mut body = (meta.len() as u32).to_le_bytes().to_vec();
        body.extend_from_slice(meta.as_bytes());
        body.extend_from_slice(&[0u8; 6]);
        assert!(parse(&body).is_ok());
        body.pop();
        assert!(parse(&body).is_err());
        assert!(parse(&[1, 0]).is_err());
    }

    #[test]
    fn batch_missing_edited_thumbs_filters_stale_only() {
        let dir = std::env::temp_dir().join(format!("kornrom-ethumb-batch-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let root_dir = dir.join("photos");
        let cache = dir.join("cache");
        fs::create_dir_all(&root_dir).expect("root");

        for name in ["unedited.jpg", "cached.jpg", "stale.jpg"] {
            fs::write(root_dir.join(name), b"img").expect("write img");
        }
        // Only cached.jpg and stale.jpg have edited sidecars; missing.jpg has no file on disk.
        fs::write(formats::sidecar_path(&root_dir.join("cached.jpg")), r#"{"settings":{"exposure":1}}"#).unwrap();
        fs::write(formats::sidecar_path(&root_dir.join("stale.jpg")), r#"{"settings":{"exposure":2}}"#).unwrap();

        let mut conn = db::open(Path::new(":memory:")).expect("db");
        let root_id = db::insert_root(&conn, &root_dir.to_string_lossy()).expect("root");
        let mk = |name: &str| db::ScannedFile {
            rel_path: name.into(),
            file_name: name.into(),
            folder: String::new(),
            ext: "jpg".into(),
            size: 3,
            mtime: 10,
            has_edit: name != "unedited.jpg",
            marks: None,
        };
        db::upsert_files(&mut conn, root_id, &[mk("unedited.jpg"), mk("cached.jpg"), mk("stale.jpg"), mk("missing.jpg")]).unwrap();
        let files = db::list_files(&conn, root_id, "", true, db::SortMode::Name).unwrap();
        let id_of = |name: &str| files.iter().find(|f| f.file_name == name).unwrap().id;
        let cached_id = id_of("cached.jpg");
        let stale_id = id_of("stale.jpg");
        let unedited_id = id_of("unedited.jpg");
        let missing_id = id_of("missing.jpg");

        let cached_loc = db::file_location(&conn, cached_id).unwrap().unwrap();
        let shash = sidecar_settings_hash(&cached_loc.abs_path).unwrap();
        store(&cache, &cached_loc, &shash, 4, 4, &[128u8; 4 * 4 * 3]).unwrap();

        let locs = db::file_locations(&conn, &[unedited_id, cached_id, stale_id, missing_id, 99999]).unwrap();
        let stale_ids = stale_edited_thumb_ids(&cache, locs);
        assert_eq!(stale_ids, vec![stale_id]);
        let _ = fs::remove_dir_all(&dir);
    }
}
