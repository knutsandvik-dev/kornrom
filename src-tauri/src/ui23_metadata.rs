use std::fs::File;
use std::io::BufReader;
use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use tauri::State;
use crate::library::{db, LibraryState};

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhotoInfo {
    path: Option<String>, bytes: Option<u64>, format: Option<String>, lens: Option<String>,
    iso: Option<String>, aperture: Option<String>, shutter: Option<String>, focal_length: Option<String>,
    exposure_bias: Option<String>, flash: Option<String>, white_balance: Option<String>,
    color_space: Option<String>, orientation: Option<String>, bit_depth: Option<String>,
    title: String, description: String, photographer: String, copyright: String,
    collections: Vec<String>,
    film_rolls: Vec<String>,
    film_simulation: Option<String>,
}
fn tag(exif: &exif::Exif, t: exif::Tag) -> Option<String> {
    let field = exif.get_field(t, exif::In::PRIMARY)?;
    let s = field.display_value().with_unit(exif).to_string();
    (!s.trim().is_empty()).then_some(s)
}
#[tauri::command]
pub async fn get_photo_info(library: State<'_, LibraryState>, file_id: i64) -> Result<PhotoInfo, String> {
    let (location, lens, fields, collections, film_rolls) = {
        let conn = library.lock_db();
        let location = db::file_location(&conn, file_id).map_err(|e| e.to_string())?.ok_or("Ukjent bilde-ID")?;
        let lens: Option<String> = conn.query_row("SELECT lens FROM files WHERE id = ?1", [file_id], |r| r.get(0)).map_err(|e| e.to_string())?;
        let fields = conn.query_row("SELECT title, description, photographer, copyright FROM ui23_metadata WHERE file_id = ?1", [file_id], |r| Ok((r.get::<_, String>(0)?,r.get::<_, String>(1)?,r.get::<_, String>(2)?,r.get::<_, String>(3)?)))
            .optional().map_err(|e| e.to_string())?.unwrap_or_default();
        let mut stmt = conn.prepare("SELECT c.name FROM collections c JOIN collection_files cf ON cf.collection_id = c.id WHERE cf.file_id = ?1 ORDER BY c.name COLLATE NOCASE").map_err(|e| e.to_string())?;
        let collections = stmt.query_map([file_id], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?;
        let mut roll_stmt = conn.prepare("SELECT r.name FROM film_rolls r JOIN film_roll_files rf ON rf.roll_id = r.id WHERE rf.file_id = ?1 ORDER BY r.name COLLATE NOCASE").map_err(|e| e.to_string())?;
        let film_rolls = roll_stmt.query_map([file_id], |r| r.get::<_, String>(0)).map_err(|e| e.to_string())?.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())?;
        (location, lens, fields, collections, film_rolls)
    };
    let path = location.abs_path;
    let bytes = std::fs::metadata(&path).ok().map(|m| m.len());
    let format = path.extension().map(|x| x.to_string_lossy().to_uppercase());
    let exif = File::open(&path).ok().and_then(|f| exif::Reader::new().read_from_container(&mut BufReader::new(f)).ok());
    let film_simulation = if location.kind == crate::formats::FileKind::Raw {
        crate::raw::read_metadata(&path).ok().and_then(|m| m.fuji_film_mode)
    } else {
        None
    };
    let get = |t| exif.as_ref().and_then(|e| tag(e, t));
    Ok(PhotoInfo {
        path: Some(path.to_string_lossy().into_owned()), bytes, format,
        lens: lens.or_else(|| get(exif::Tag::LensModel)),
        iso: get(exif::Tag::PhotographicSensitivity),
        aperture: get(exif::Tag::FNumber), shutter: get(exif::Tag::ExposureTime),
        focal_length: get(exif::Tag::FocalLength), exposure_bias: get(exif::Tag::ExposureBiasValue),
        flash: get(exif::Tag::Flash), white_balance: get(exif::Tag::WhiteBalance),
        color_space: get(exif::Tag::ColorSpace), orientation: get(exif::Tag::Orientation),
        bit_depth: get(exif::Tag::BitsPerSample),
        title: fields.0, description: fields.1, photographer: fields.2, copyright: fields.3, collections, film_rolls,
        film_simulation,
    })
}
#[tauri::command]
pub async fn save_photo_metadata(library: State<'_, LibraryState>, file_id: i64, title: String, description: String, photographer: String, copyright: String) -> Result<(), String> {
    for (s, max) in [(&title,300),(&description,2000),(&photographer,300),(&copyright,300)] {
        if s.chars().count() > max || s.chars().any(|c| c.is_control() && c != '\n') { return Err("Ugyldig metadatatekst".into()); }
    }
    let conn = library.lock_db();
    let n = conn.execute("INSERT INTO ui23_metadata (file_id,title,description,photographer,copyright) SELECT id,?2,?3,?4,?5 FROM files WHERE id=?1 ON CONFLICT(file_id) DO UPDATE SET title=excluded.title,description=excluded.description,photographer=excluded.photographer,copyright=excluded.copyright",
        params![file_id,title,description,photographer,copyright]).map_err(|e| e.to_string())?;
    if n == 0 { return Err("Ukjent bilde-ID".into()); }
    Ok(())
}
