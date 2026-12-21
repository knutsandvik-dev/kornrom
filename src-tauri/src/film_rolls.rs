//! UX-3.3: Filmruller som førsteklasses organiseringsenhet i katalogen (SQLite).
//! Alle metadatafelt unntatt navn er frivillige. Sletting av en filmrull fjerner aldri
//! bilder eller filer fra disk.

use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::library::{db, LibraryState};
use crate::organize::split_keywords;

/// Kjøres av db::migrate når user_version < 5.
pub const SCHEMA_V5: &str = r#"
BEGIN;
CREATE TABLE IF NOT EXISTS film_rolls (
    id          INTEGER PRIMARY KEY,
    name        TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    film_stock  TEXT    NOT NULL DEFAULT '',
    iso         INTEGER,
    camera      TEXT    NOT NULL DEFAULT '',
    lens        TEXT    NOT NULL DEFAULT '',
    shot_date   TEXT    NOT NULL DEFAULT '',
    dev_date    TEXT    NOT NULL DEFAULT '',
    dev_method  TEXT    NOT NULL DEFAULT '',
    scan_method TEXT    NOT NULL DEFAULT '',
    notes       TEXT    NOT NULL DEFAULT '',
    created_at  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS film_roll_files (
    roll_id  INTEGER NOT NULL REFERENCES film_rolls(id) ON DELETE CASCADE,
    file_id  INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    added_at INTEGER NOT NULL,
    PRIMARY KEY (roll_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_film_roll_files_file ON film_roll_files(file_id);
PRAGMA user_version = 5;
COMMIT;
"#;

const MAX_NAME: usize = 80;
const MAX_FIELD: usize = 120;
const MAX_NOTES: usize = 2000;
const MAX_IDS: usize = 20_000;

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn clean_opt(raw: &str, max: usize, keep_newlines: bool) -> String {
    let filtered: String = raw
        .chars()
        .filter(|c| !c.is_control() || (keep_newlines && *c == '\n'))
        .take(max)
        .collect();
    if keep_newlines {
        filtered.trim().to_string()
    } else {
        filtered.split_whitespace().collect::<Vec<_>>().join(" ")
    }
}

fn db_err(e: rusqlite::Error) -> String {
    format!("Databasefeil: {e}")
}

fn is_unique_violation(e: &rusqlite::Error) -> bool {
    matches!(e, rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation)
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct FilmRollInput {
    pub name: String,
    #[serde(default)]
    pub film_stock: String,
    #[serde(default)]
    pub iso: Option<i64>,
    #[serde(default)]
    pub camera: String,
    #[serde(default)]
    pub lens: String,
    #[serde(default)]
    pub shot_date: String,
    #[serde(default)]
    pub dev_date: String,
    #[serde(default)]
    pub dev_method: String,
    #[serde(default)]
    pub scan_method: String,
    #[serde(default)]
    pub notes: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FilmRollInfo {
    pub id: i64,
    pub name: String,
    pub film_stock: String,
    pub iso: Option<i64>,
    pub camera: String,
    pub lens: String,
    pub shot_date: String,
    pub dev_date: String,
    pub dev_method: String,
    pub scan_method: String,
    pub notes: String,
    pub count: i64,
}

fn sanitize_iso(iso: Option<i64>) -> Option<i64> {
    iso.filter(|&v| (1..=102_400).contains(&v))
}

pub fn list_rolls(conn: &Connection) -> rusqlite::Result<Vec<FilmRollInfo>> {
    let mut st = conn.prepare(
        "SELECT r.id, r.name, r.film_stock, r.iso, r.camera, r.lens,
                r.shot_date, r.dev_date, r.dev_method, r.scan_method, r.notes,
                (SELECT COUNT(*) FROM film_roll_files f WHERE f.roll_id = r.id)
         FROM film_rolls r
         ORDER BY CASE WHEN r.shot_date <> '' THEN r.shot_date ELSE '0000' END DESC,
                  r.created_at DESC,
                  r.name COLLATE NOCASE",
    )?;
    let rows = st.query_map([], |row| {
        Ok(FilmRollInfo {
            id: row.get(0)?,
            name: row.get(1)?,
            film_stock: row.get(2)?,
            iso: row.get(3)?,
            camera: row.get(4)?,
            lens: row.get(5)?,
            shot_date: row.get(6)?,
            dev_date: row.get(7)?,
            dev_method: row.get(8)?,
            scan_method: row.get(9)?,
            notes: row.get(10)?,
            count: row.get(11)?,
        })
    })?;
    rows.collect()
}

fn get_roll(conn: &Connection, id: i64) -> rusqlite::Result<FilmRollInfo> {
    conn.query_row(
        "SELECT r.id, r.name, r.film_stock, r.iso, r.camera, r.lens,
                r.shot_date, r.dev_date, r.dev_method, r.scan_method, r.notes,
                (SELECT COUNT(*) FROM film_roll_files f WHERE f.roll_id = r.id)
         FROM film_rolls r WHERE r.id = ?1",
        [id],
        |row| {
            Ok(FilmRollInfo {
                id: row.get(0)?,
                name: row.get(1)?,
                film_stock: row.get(2)?,
                iso: row.get(3)?,
                camera: row.get(4)?,
                lens: row.get(5)?,
                shot_date: row.get(6)?,
                dev_date: row.get(7)?,
                dev_method: row.get(8)?,
                scan_method: row.get(9)?,
                notes: row.get(10)?,
                count: row.get(11)?,
            })
        },
    )
}

pub fn create_roll_db(conn: &Connection, input: &FilmRollInput) -> Result<FilmRollInfo, String> {
    let name = clean_opt(&input.name, MAX_NAME, false);
    if name.is_empty() {
        return Err("Filmrullen må ha et navn".into());
    }
    let iso = sanitize_iso(input.iso);
    conn.execute(
        "INSERT INTO film_rolls
            (name, film_stock, iso, camera, lens, shot_date, dev_date, dev_method, scan_method, notes, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)",
        params![
            name,
            clean_opt(&input.film_stock, MAX_FIELD, false),
            iso,
            clean_opt(&input.camera, MAX_FIELD, false),
            clean_opt(&input.lens, MAX_FIELD, false),
            clean_opt(&input.shot_date, 32, false),
            clean_opt(&input.dev_date, 32, false),
            clean_opt(&input.dev_method, MAX_FIELD, false),
            clean_opt(&input.scan_method, MAX_FIELD, false),
            clean_opt(&input.notes, MAX_NOTES, true),
            now_unix(),
        ],
    )
    .map_err(|e| {
        if is_unique_violation(&e) {
            format!("Det finnes allerede en filmrull som heter «{name}»")
        } else {
            db_err(e)
        }
    })?;
    let id = conn.last_insert_rowid();
    get_roll(conn, id).map_err(db_err)
}

pub fn update_roll_db(conn: &Connection, id: i64, input: &FilmRollInput) -> Result<FilmRollInfo, String> {
    let name = clean_opt(&input.name, MAX_NAME, false);
    if name.is_empty() {
        return Err("Filmrullen må ha et navn".into());
    }
    let iso = sanitize_iso(input.iso);
    conn.execute(
        "UPDATE film_rolls
         SET name = ?2, film_stock = ?3, iso = ?4, camera = ?5, lens = ?6,
             shot_date = ?7, dev_date = ?8, dev_method = ?9, scan_method = ?10, notes = ?11
         WHERE id = ?1",
        params![
            id,
            name,
            clean_opt(&input.film_stock, MAX_FIELD, false),
            iso,
            clean_opt(&input.camera, MAX_FIELD, false),
            clean_opt(&input.lens, MAX_FIELD, false),
            clean_opt(&input.shot_date, 32, false),
            clean_opt(&input.dev_date, 32, false),
            clean_opt(&input.dev_method, MAX_FIELD, false),
            clean_opt(&input.scan_method, MAX_FIELD, false),
            clean_opt(&input.notes, MAX_NOTES, true),
        ],
    )
    .map_err(|e| {
        if is_unique_violation(&e) {
            format!("Det finnes allerede en filmrull som heter «{name}»")
        } else {
            db_err(e)
        }
    })?;
    get_roll(conn, id).map_err(db_err)
}

pub fn add_to_roll(conn: &mut Connection, id: i64, file_ids: &[i64]) -> rusqlite::Result<usize> {
    let tx = conn.transaction()?;
    let now = now_unix();
    let mut n = 0;
    {
        let mut st = tx.prepare_cached(
            "INSERT OR IGNORE INTO film_roll_files (roll_id, file_id, added_at)
             SELECT ?1, f.id, ?3 FROM files f WHERE f.id = ?2",
        )?;
        for &fid in file_ids {
            n += st.execute(params![id, fid, now])?;
        }
    }
    tx.commit()?;
    Ok(n)
}

pub fn remove_from_roll(conn: &mut Connection, id: i64, file_ids: &[i64]) -> rusqlite::Result<usize> {
    let tx = conn.transaction()?;
    let mut n = 0;
    {
        let mut st = tx.prepare_cached(
            "DELETE FROM film_roll_files WHERE roll_id = ?1 AND file_id = ?2",
        )?;
        for &fid in file_ids {
            n += st.execute(params![id, fid])?;
        }
    }
    tx.commit()?;
    Ok(n)
}

pub fn roll_files(conn: &Connection, id: i64, sort: db::SortMode) -> rusqlite::Result<Vec<db::FileEntry>> {
    let order = match sort {
        db::SortMode::Date => "COALESCE(f.captured_at, f.mtime) DESC, f.file_name COLLATE NOCASE",
        db::SortMode::Name => "f.file_name COLLATE NOCASE, f.folder COLLATE NOCASE",
    };
    let sql = format!(
        "SELECT f.id, f.file_name, f.folder, f.mtime, f.captured_at, f.width, f.height, f.camera, f.has_edit,
                f.rating, f.flag, f.label,
                (SELECT group_concat(keyword, char(31)) FROM file_keywords k WHERE k.file_id = f.id)
         FROM film_roll_files rf JOIN files f ON f.id = rf.file_id
         WHERE rf.roll_id = ?1 ORDER BY {order}"
    );
    let mut st = conn.prepare(&sql)?;
    let rows = st.query_map([id], |row| -> rusqlite::Result<db::FileEntry> {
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
            keywords: split_keywords(row.get(12)?),
        })
    })?;
    rows.collect()
}

// ---------- Kommandoer ----------

#[tauri::command]
pub async fn list_film_rolls(library: State<'_, LibraryState>) -> Result<Vec<FilmRollInfo>, String> {
    let conn = library.lock_db();
    list_rolls(&conn).map_err(db_err)
}

#[tauri::command]
pub async fn create_film_roll(library: State<'_, LibraryState>, input: FilmRollInput) -> Result<FilmRollInfo, String> {
    let conn = library.lock_db();
    create_roll_db(&conn, &input)
}

#[tauri::command]
pub async fn update_film_roll(
    library: State<'_, LibraryState>,
    id: i64,
    input: FilmRollInput,
) -> Result<FilmRollInfo, String> {
    let conn = library.lock_db();
    update_roll_db(&conn, id, &input)
}

#[tauri::command]
pub async fn delete_film_roll(library: State<'_, LibraryState>, id: i64) -> Result<(), String> {
    let conn = library.lock_db();
    conn.execute("DELETE FROM film_rolls WHERE id = ?1", [id]).map_err(db_err)?;
    Ok(())
}

#[tauri::command]
pub async fn film_roll_add(library: State<'_, LibraryState>, id: i64, file_ids: Vec<i64>) -> Result<usize, String> {
    if file_ids.len() > MAX_IDS {
        return Err("For mange bilder på én gang".into());
    }
    let mut conn = library.lock_db();
    add_to_roll(&mut conn, id, &file_ids).map_err(db_err)
}

#[tauri::command]
pub async fn film_roll_add_by_paths(
    library: State<'_, LibraryState>,
    roll_id: i64,
    destination: String,
    relative_paths: Vec<String>,
) -> Result<usize, String> {
    if relative_paths.len() > MAX_IDS {
        return Err("For mange bilder på én gang".into());
    }
    let dest = std::fs::canonicalize(&destination)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or(destination);
    let mut conn = library.lock_db();
    let root_id: Option<i64> = conn
        .query_row(
            "SELECT id FROM library_roots WHERE path = ?1",
            [&dest],
            |r| r.get(0),
        )
        .ok();
    let Some(root_id) = root_id else {
        return Ok(0);
    };
    let mut file_ids = Vec::with_capacity(relative_paths.len());
    {
        let mut st = conn
            .prepare_cached("SELECT id FROM files WHERE root_id = ?1 AND rel_path = ?2")
            .map_err(db_err)?;
        for rel in &relative_paths {
            let norm = rel.replace('\\', "/");
            if let Ok(fid) = st.query_row(params![root_id, norm], |r| r.get::<_, i64>(0)) {
                file_ids.push(fid);
            }
        }
    }
    if file_ids.is_empty() {
        return Ok(0);
    }
    add_to_roll(&mut conn, roll_id, &file_ids).map_err(db_err)
}

#[tauri::command]
pub async fn film_roll_remove(library: State<'_, LibraryState>, id: i64, file_ids: Vec<i64>) -> Result<usize, String> {
    if file_ids.len() > MAX_IDS {
        return Err("For mange bilder på én gang".into());
    }
    let mut conn = library.lock_db();
    remove_from_roll(&mut conn, id, &file_ids).map_err(db_err)
}

#[tauri::command]
pub async fn list_film_roll_files(
    library: State<'_, LibraryState>,
    id: i64,
    sort: String,
) -> Result<Vec<db::FileEntry>, String> {
    let sort = db::SortMode::parse(&sort).ok_or_else(|| format!("Ukjent sortering: {sort}"))?;
    let conn = library.lock_db();
    roll_files(&conn, id, sort).map_err(db_err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn setup() -> (Connection, Vec<i64>) {
        let mut conn = db::open(Path::new(":memory:")).expect("db");
        let root = db::insert_root(&conn, "/film").expect("rot");
        let mk = |n: &str| db::ScannedFile {
            rel_path: n.into(),
            file_name: n.into(),
            folder: String::new(),
            ext: "raf".into(),
            size: 100,
            mtime: 1,
            has_edit: false,
            marks: None,
        };
        db::upsert_files(&mut conn, root, &[mk("r01.raf"), mk("r02.raf")]).expect("filer");
        let ids = db::list_files(&conn, root, "", true, db::SortMode::Name)
            .expect("liste")
            .iter()
            .map(|f| f.id)
            .collect();
        (conn, ids)
    }

    #[test]
    fn crud_and_membership() {
        let (mut conn, ids) = setup();
        let roll = create_roll_db(
            &conn,
            &FilmRollInput {
                name: "Rull 01 · Lofoten".into(),
                film_stock: "Kodak Portra 400".into(),
                iso: Some(400),
                camera: "Nikon FM2".into(),
                lens: "35mm f/2".into(),
                shot_date: "2026-08".into(),
                notes: "Skutt overeksponert +1".into(),
                ..Default::default()
            },
        )
        .expect("create");
        assert_eq!(roll.count, 0);
        assert_eq!(roll.iso, Some(400));

        // Duplicate name rejected case-insensitively
        assert!(create_roll_db(
            &conn,
            &FilmRollInput { name: "rull 01 · lofoten".into(), ..Default::default() }
        )
        .is_err());

        let added = add_to_roll(&mut conn, roll.id, &ids).expect("add");
        assert_eq!(added, 2);
        let list = list_rolls(&conn).expect("list");
        assert_eq!(list[0].count, 2);

        let files = roll_files(&conn, roll.id, db::SortMode::Name).expect("files");
        assert_eq!(files.len(), 2);

        let updated = update_roll_db(
            &conn,
            roll.id,
            &FilmRollInput {
                name: "Rull 01 · Lofoten".into(),
                film_stock: "Kodak Portra 400".into(),
                iso: Some(800),
                dev_method: "C-41 (push +1)".into(),
                ..Default::default()
            },
        )
        .expect("update");
        assert_eq!(updated.iso, Some(800));
        assert_eq!(updated.dev_method, "C-41 (push +1)");

        let removed = remove_from_roll(&mut conn, roll.id, &[ids[0]]).expect("remove");
        assert_eq!(removed, 1);
        assert_eq!(list_rolls(&conn).unwrap()[0].count, 1);

        // Deleting roll preserves catalog files
        conn.execute("DELETE FROM film_rolls WHERE id = ?1", [roll.id]).unwrap();
        assert!(list_rolls(&conn).unwrap().is_empty());
        assert_eq!(roll_files(&conn, roll.id, db::SortMode::Name).unwrap().len(), 0);
        let remaining: i64 = conn.query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0)).unwrap();
        assert_eq!(remaining, 2);
    }

    #[test]
    fn sanitizes_empty_name_and_iso() {
        let (conn, _) = setup();
        assert!(create_roll_db(&conn, &FilmRollInput { name: "   ".into(), ..Default::default() }).is_err());
        let roll = create_roll_db(
            &conn,
            &FilmRollInput { name: "HP5".into(), iso: Some(-5), ..Default::default() },
        )
        .unwrap();
        assert_eq!(roll.iso, None);
    }
}
