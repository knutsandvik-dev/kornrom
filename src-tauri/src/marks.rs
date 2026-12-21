//! Stjerner, flagg og fargeetiketter (trinn 11).
//!
//! Lagres i katalogen (kolonnene rating/flag/label) OG i sidecar-filen under «marks», slik at
//! merkingen overlever en ny katalog: skanningen leser den tilbake fra sidecar-filene.
//! Resten av sidecar-formatet eies av frontend – her røres bare «marks»-feltet.

use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use tauri::State;

use crate::develop::sidecar;
use crate::formats;
use crate::library::{db, LibraryState};

pub const LABELS: &[&str] = &["red", "yellow", "green", "blue", "purple"];
const MAX_FILES_PER_CALL: usize = 20_000;
const MAX_WARNINGS: usize = 5;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
pub struct Marks {
    /// 0–5 stjerner.
    pub rating: i64,
    /// 1 = valgt, −1 = forkastet, 0 = ingen.
    pub flag: i64,
    /// "" eller en av `LABELS`.
    pub label: String,
}

impl Marks {
    pub fn is_empty(&self) -> bool {
        self.rating == 0 && self.flag == 0 && self.label.is_empty()
    }

    pub fn sanitized(self) -> Self {
        Marks {
            rating: self.rating.clamp(0, 5),
            flag: self.flag.clamp(-1, 1),
            label: if LABELS.contains(&self.label.as_str()) { self.label } else { String::new() },
        }
    }
}

// ---------- Sidecar ----------

static SIDECAR_LOCK: Mutex<()> = Mutex::new(());

/// Lesing-endring-skriving av sidecar-filer skjer under denne låsen (redigering og merking).
pub fn sidecar_lock() -> MutexGuard<'static, ()> {
    SIDECAR_LOCK.lock().unwrap_or_else(|p| p.into_inner())
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SidecarInfo {
    /// Filen inneholder redigeringer (ikke bare merking).
    pub has_settings: bool,
    pub marks: Option<Marks>,
}

enum Doc {
    Missing,
    Invalid,
    Object(Map<String, Value>),
}

fn read_doc(sidecar_path: &Path) -> Doc {
    let text = match fs::read_to_string(sidecar_path) {
        Ok(t) => t,
        Err(e) if e.kind() == ErrorKind::NotFound => return Doc::Missing,
        Err(_) => return Doc::Invalid,
    };
    if text.len() > sidecar::MAX_SIDECAR_BYTES {
        return Doc::Invalid;
    }
    match serde_json::from_str::<Value>(&text) {
        Ok(Value::Object(m)) => Doc::Object(m),
        _ => Doc::Invalid,
    }
}

fn marks_in(doc: &Map<String, Value>) -> Option<Marks> {
    let v = doc.get("marks")?;
    serde_json::from_value::<Marks>(v.clone()).ok().map(Marks::sanitized)
}

fn pretty(doc: Map<String, Value>) -> String {
    serde_json::to_string_pretty(&Value::Object(doc)).unwrap_or_else(|_| "{}".to_string())
}

fn base_doc() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("format".into(), Value::from("kornrom-edit"));
    m.insert("version".into(), Value::from(1));
    m
}

/// Leser en sidecar-fil (stien til selve `.kornrom.json`-filen).
pub fn read_sidecar(sidecar_path: &Path) -> SidecarInfo {
    match read_doc(sidecar_path) {
        Doc::Missing => SidecarInfo::default(),
        // Kan ikke leses: behandles som redigert (som før trinn 11), uten merking.
        Doc::Invalid => SidecarInfo { has_settings: true, marks: None },
        Doc::Object(doc) => SidecarInfo {
            has_settings: doc.contains_key("settings") || !doc.contains_key("marks"),
            marks: marks_in(&doc),
        },
    }
}

pub fn sidecar_has_settings(sidecar_path: &Path) -> bool {
    read_sidecar(sidecar_path).has_settings
}

/// Når editoren lagrer redigeringer: ta med eksisterende «marks» så de ikke forsvinner.
/// `None` = ingenting å flette inn (bruk JSON-en uendret).
pub fn merge_marks_into(image: &Path, json: &str) -> Option<String> {
    let Ok(Value::Object(mut new_doc)) = serde_json::from_str::<Value>(json) else {
        return None;
    };
    if new_doc.contains_key("marks") {
        return None;
    }
    let Doc::Object(old) = read_doc(&formats::sidecar_path(image)) else {
        return None;
    };
    let marks = old.get("marks")?.clone();
    new_doc.insert("marks".into(), marks);
    Some(pretty(new_doc))
}

/// Når redigeringene slettes: behold en fil med bare merkingen, hvis det finnes noen.
pub fn marks_only_document(image: &Path) -> Option<String> {
    let Doc::Object(old) = read_doc(&formats::sidecar_path(image)) else {
        return None;
    };
    let marks = marks_in(&old).filter(|m| !m.is_empty())?;
    let mut doc = base_doc();
    doc.insert("marks".into(), serde_json::to_value(marks).ok()?);
    Some(pretty(doc))
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

/// Skriver merkingen til sidecar-filen. Redigeringer i filen beholdes.
/// En ulesbar sidecar overskrives ALDRI.
pub fn write_marks(image: &Path, marks: &Marks) -> Result<(), String> {
    let _guard = sidecar_lock();
    let path = formats::sidecar_path(image);
    let mut doc = match read_doc(&path) {
        Doc::Missing => {
            if marks.is_empty() {
                return Ok(());
            }
            base_doc()
        }
        Doc::Invalid => {
            return Err(format!("{} kan ikke leses – merkingen er lagret bare i katalogen", file_name(&path)));
        }
        Doc::Object(d) => d,
    };
    if marks.is_empty() {
        doc.remove("marks");
    } else {
        doc.insert("marks".into(), serde_json::to_value(marks).map_err(|e| e.to_string())?);
    }
    if doc.keys().all(|k| k == "format" || k == "version") {
        return sidecar::delete_raw(image).map_err(|e| e.to_string());
    }
    sidecar::save_raw(image, &pretty(doc)).map(|_| ()).map_err(|e| e.to_string())
}

// ---------- Katalog ----------

pub fn get_marks(conn: &Connection, id: i64) -> rusqlite::Result<Option<Marks>> {
    conn.query_row("SELECT rating, flag, label FROM files WHERE id = ?1", [id], |r| {
        Ok(Marks { rating: r.get(0)?, flag: r.get(1)?, label: r.get(2)? })
    })
    .optional()
}

pub fn set_marks(conn: &Connection, id: i64, m: &Marks) -> rusqlite::Result<()> {
    conn.execute(
        "UPDATE files SET rating = ?2, flag = ?3, label = ?4 WHERE id = ?1",
        params![id, m.rating, m.flag, m.label],
    )?;
    Ok(())
}

/// Brukes av filovervåkingen når en sidecar endres utenfra. Returnerer om noe endret seg.
pub fn set_marks_by_rel(conn: &Connection, root_id: i64, rel: &str, m: &Marks) -> rusqlite::Result<bool> {
    let n = conn.execute(
        "UPDATE files SET rating = ?3, flag = ?4, label = ?5
         WHERE root_id = ?1 AND rel_path = ?2 AND (rating != ?3 OR flag != ?4 OR label != ?5)",
        params![root_id, rel, m.rating, m.flag, m.label],
    )?;
    Ok(n > 0)
}

// ---------- Kommando ----------

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MarkResult {
    pub id: i64,
    pub rating: i64,
    pub flag: i64,
    pub label: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SetMarksResult {
    pub files: Vec<MarkResult>,
    pub warnings: Vec<String>,
}

/// Setter stjerner/flagg/etikett på ett eller flere bilder. `None` = uendret.
#[tauri::command]
pub async fn set_file_marks(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
    rating: Option<i64>,
    flag: Option<i64>,
    label: Option<String>,
) -> Result<SetMarksResult, String> {
    if file_ids.len() > MAX_FILES_PER_CALL {
        return Err("For mange bilder på én gang".into());
    }
    if rating.is_some_and(|r| !(0..=5).contains(&r)) {
        return Err("Stjerner må være 0–5".into());
    }
    if flag.is_some_and(|f| !(-1..=1).contains(&f)) {
        return Err("Ugyldig flagg".into());
    }
    if label.as_deref().is_some_and(|l| !l.is_empty() && !LABELS.contains(&l)) {
        return Err("Ukjent fargeetikett".into());
    }

    let db_err = |e: rusqlite::Error| format!("Databasefeil: {e}");
    let mut files = Vec::new();
    let mut todo: Vec<(PathBuf, Marks)> = Vec::new();
    {
        let conn = library.lock_db();
        let tx = conn.unchecked_transaction().map_err(db_err)?;
        for id in file_ids {
            let Some(current) = get_marks(&tx, id).map_err(db_err)? else { continue };
            let next = Marks {
                rating: rating.unwrap_or(current.rating),
                flag: flag.unwrap_or(current.flag),
                label: label.clone().unwrap_or(current.label),
            }
            .sanitized();
            set_marks(&tx, id, &next).map_err(db_err)?;
            if let Some(loc) = db::file_location(&tx, id).map_err(db_err)? {
                todo.push((loc.abs_path, next.clone()));
            }
            files.push(MarkResult { id, rating: next.rating, flag: next.flag, label: next.label });
        }
        tx.commit().map_err(db_err)?;
    }

    let warnings = tauri::async_runtime::spawn_blocking(move || {
        let mut warnings = Vec::new();
        let mut offline = 0usize;
        for (path, marks) in todo {
            if !path.is_file() {
                offline += 1;
                continue;
            }
            if let Err(e) = write_marks(&path, &marks) {
                if warnings.len() < MAX_WARNINGS {
                    warnings.push(e);
                }
            }
        }
        if offline > 0 {
            warnings.insert(0, format!("{offline} bilde(r) er frakoblet – merkingen er lagret bare i katalogen"));
        }
        warnings
    })
    .await
    .map_err(|e| format!("Avbrutt: {e}"))?;

    Ok(SetMarksResult { files, warnings })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_image(name: &str) -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("kornrom-marks-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("tmp");
        let img = dir.join("IMG_0001.CR3");
        fs::write(&img, b"originalen").expect("bilde");
        (dir, img)
    }

    #[test]
    fn sanitizes() {
        let m = Marks { rating: 9, flag: -4, label: "oransje".into() }.sanitized();
        assert_eq!(m, Marks { rating: 5, flag: -1, label: String::new() });
        assert!(Marks::default().is_empty());
    }

    #[test]
    fn marks_and_settings_live_together() {
        let (dir, img) = tmp_image("together");
        let side = formats::sidecar_path(&img);

        // Bare merking → egen fil, regnes ikke som redigert
        write_marks(&img, &Marks { rating: 3, flag: 1, label: "red".into() }).expect("skriv");
        let info = read_sidecar(&side);
        assert!(!info.has_settings);
        assert_eq!(info.marks.as_ref().map(|m| m.rating), Some(3));

        // Editoren lagrer redigeringer → merkingen beholdes
        let edit = r#"{"format":"kornrom-edit","version":1,"settings":{"exposure":0.5}}"#;
        sidecar::save(&img, edit).expect("lagre redigering");
        let info = read_sidecar(&side);
        assert!(info.has_settings);
        assert_eq!(info.marks.as_ref().map(|m| m.label.as_str()), Some("red"));

        // Merking endres → redigeringene beholdes
        write_marks(&img, &Marks { rating: 5, flag: 0, label: String::new() }).expect("skriv");
        let text = fs::read_to_string(&side).expect("les");
        assert!(text.contains("exposure") && text.contains("\"rating\": 5"), "{text}");

        // Redigeringene slettes → fil med bare merking blir igjen
        sidecar::delete(&img).expect("slett");
        let info = read_sidecar(&side);
        assert!(!info.has_settings);
        assert_eq!(info.marks.map(|m| m.rating), Some(5));

        // Merking fjernes → filen forsvinner
        write_marks(&img, &Marks::default()).expect("fjern");
        assert!(!side.exists());
        assert_eq!(fs::read(&img).expect("bilde"), b"originalen", "originalen skal aldri endres");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn never_overwrites_unreadable_sidecar() {
        let (dir, img) = tmp_image("invalid");
        let side = formats::sidecar_path(&img);
        fs::write(&side, "ikke json").expect("skriv");
        assert!(write_marks(&img, &Marks { rating: 2, ..Default::default() }).is_err());
        assert_eq!(fs::read_to_string(&side).expect("les"), "ikke json");
        assert!(read_sidecar(&side).has_settings);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn catalog_keeps_or_restores_marks() {
        let mut conn = db::open(Path::new(":memory:")).expect("db");
        let root = db::insert_root(&conn, "/bilder").expect("rot");
        let file = |marks: Option<Marks>| db::ScannedFile {
            rel_path: "a.jpg".into(),
            file_name: "a.jpg".into(),
            folder: String::new(),
            ext: "jpg".into(),
            size: 10,
            mtime: 1,
            has_edit: false,
            marks,
        };
        db::upsert_files(&mut conn, root, &[file(Some(Marks { rating: 4, flag: 1, label: "blue".into() }))]).expect("ny");
        let id = db::list_files(&conn, root, "", true, db::SortMode::Name).expect("liste")[0].id;
        assert_eq!(get_marks(&conn, id).expect("les").map(|m| m.rating), Some(4));

        set_marks(&conn, id, &Marks { rating: 2, ..Default::default() }).expect("sett");
        db::upsert_files(&mut conn, root, &[file(None)]).expect("uten sidecar");
        assert_eq!(get_marks(&conn, id).expect("les").map(|m| m.rating), Some(2), "uten sidecar beholdes katalogen");

        db::upsert_files(&mut conn, root, &[file(Some(Marks { rating: 5, ..Default::default() }))]).expect("sidecar");
        assert_eq!(get_marks(&conn, id).expect("les").map(|m| m.rating), Some(5), "sidecar gjenoppretter");
        assert!(set_marks_by_rel(&conn, root, "a.jpg", &Marks { rating: 1, ..Default::default() }).expect("rel"));
        assert!(!set_marks_by_rel(&conn, root, "a.jpg", &Marks { rating: 1, ..Default::default() }).expect("rel"));
    }
}
