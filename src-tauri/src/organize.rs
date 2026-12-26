//! Nøkkelord og samlinger (trinn 24). Lagres i katalogen (SQLite).
//!
//! - Nøkkelord: fritekst per bilde, uten skille mellom store og små bokstaver («Lofoten» = «lofoten»).
//! - Samlinger: navngitte utvalg på tvers av mapper og rotmapper. Et bilde kan ligge i flere.
//!
//! Slettes et bilde fra katalogen (fil slettet, mappe fjernet), forsvinner også nøkkelord og
//! samlingsmedlemskap (ON DELETE CASCADE). Filene på disk røres aldri.

use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::library::{db, LibraryState};

/// Kjøres av db::migrate når user_version < 3.
pub const SCHEMA_V3: &str = r#"
BEGIN;
CREATE TABLE IF NOT EXISTS file_keywords (
    file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    keyword TEXT    NOT NULL COLLATE NOCASE,
    PRIMARY KEY (file_id, keyword)
);
CREATE INDEX IF NOT EXISTS idx_file_keywords_kw ON file_keywords(keyword);
CREATE TABLE IF NOT EXISTS collections (
    id         INTEGER PRIMARY KEY,
    name       TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS collection_files (
    collection_id INTEGER NOT NULL REFERENCES collections(id) ON DELETE CASCADE,
    file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    added_at      INTEGER NOT NULL,
    PRIMARY KEY (collection_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_collection_files_file ON collection_files(file_id);
PRAGMA user_version = 3;
COMMIT;
"#;

const MAX_KEYWORD: usize = 60;
const MAX_NAME: usize = 80;
const MAX_IDS: usize = 20_000;
const MAX_WORDS: usize = 50;
const SEP: char = '\u{1f}';

fn now_unix() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

fn clean(raw: &str, max: usize) -> Option<String> {
    let s: String = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect();
    let s = s.trim().to_string();
    (!s.is_empty()).then_some(s)
}

pub fn normalize_keyword(raw: &str) -> Option<String> {
    clean(raw, MAX_KEYWORD)
}

pub fn normalize_name(raw: &str) -> Option<String> {
    clean(raw, MAX_NAME)
}

/// Resultatet av group_concat(keyword, char(31)) → sortert liste.
pub fn split_keywords(s: Option<String>) -> Vec<String> {
    let mut v: Vec<String> = s
        .map(|s| s.split(SEP).filter(|k| !k.is_empty()).map(str::to_string).collect())
        .unwrap_or_default();
    v.sort_by_key(|k| k.to_lowercase());
    v
}

fn db_err(e: rusqlite::Error) -> String {
    format!("Databasefeil: {e}")
}

fn is_unique_violation(e: &rusqlite::Error) -> bool {
    matches!(e, rusqlite::Error::SqliteFailure(f, _) if f.code == rusqlite::ErrorCode::ConstraintViolation)
}

// ---------- Typer ----------

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FileKeywords {
    pub id: i64,
    pub keywords: Vec<String>,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KeywordCount {
    pub keyword: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CollectionInfo {
    pub id: i64,
    pub name: String,
    pub count: i64,
}

// ---------- Nøkkelord ----------

pub fn keywords_for(conn: &Connection, id: i64) -> rusqlite::Result<Vec<String>> {
    let mut st = conn.prepare("SELECT keyword FROM file_keywords WHERE file_id = ?1 ORDER BY keyword COLLATE NOCASE")?;
    let rows = st.query_map([id], |r| r.get(0))?;
    rows.collect()
}

pub fn change_keywords(
    conn: &mut Connection,
    ids: &[i64],
    add: &[String],
    remove: &[String],
) -> rusqlite::Result<Vec<FileKeywords>> {
    let tx = conn.transaction()?;
    {
        let mut del = tx.prepare_cached("DELETE FROM file_keywords WHERE file_id = ?1 AND keyword = ?2")?;
        let mut ins = tx.prepare_cached("INSERT OR IGNORE INTO file_keywords (file_id, keyword) SELECT id, ?2 FROM files WHERE id = ?1")?;
        for id in ids {
            for k in remove {
                del.execute(params![id, k])?;
            }
            for k in add {
                ins.execute(params![id, k])?;
            }
        }
    }
    tx.commit()?;
    let conn: &Connection = conn;
    ids.iter().map(|&id| Ok(FileKeywords { id, keywords: keywords_for(conn, id)? })).collect()
}

pub fn all_keywords(conn: &Connection) -> rusqlite::Result<Vec<KeywordCount>> {
    let mut st = conn.prepare(
        "SELECT MIN(keyword), COUNT(*) FROM file_keywords GROUP BY keyword COLLATE NOCASE ORDER BY MIN(keyword) COLLATE NOCASE",
    )?;
    let rows = st.query_map([], |r| Ok(KeywordCount { keyword: r.get(0)?, count: r.get(1)? }))?;
    rows.collect()
}

// ---------- Samlinger ----------

pub fn list_collections(conn: &Connection) -> rusqlite::Result<Vec<CollectionInfo>> {
    let mut st = conn.prepare(
        "SELECT c.id, c.name, (SELECT COUNT(*) FROM collection_files f WHERE f.collection_id = c.id)
         FROM collections c ORDER BY c.name COLLATE NOCASE",
    )?;
    let rows = st.query_map([], |r| Ok(CollectionInfo { id: r.get(0)?, name: r.get(1)?, count: r.get(2)? }))?;
    rows.collect()
}

pub fn create_collection_db(conn: &Connection, name: &str) -> rusqlite::Result<i64> {
    conn.execute("INSERT INTO collections (name, created_at) VALUES (?1, ?2)", params![name, now_unix()])?;
    Ok(conn.last_insert_rowid())
}

pub fn add_to_collection(conn: &mut Connection, id: i64, ids: &[i64]) -> rusqlite::Result<usize> {
    let tx = conn.transaction()?;
    let mut n = 0;
    {
        let now = now_unix();
        let mut st = tx.prepare_cached(
            "INSERT OR IGNORE INTO collection_files (collection_id, file_id, added_at)
             SELECT ?1, id, ?3 FROM files WHERE id = ?2 AND EXISTS (SELECT 1 FROM collections WHERE id = ?1)",
        )?;
        for f in ids {
            n += st.execute(params![id, f, now])?;
        }
    }
    tx.commit()?;
    Ok(n)
}

pub fn remove_from_collection(conn: &mut Connection, id: i64, ids: &[i64]) -> rusqlite::Result<usize> {
    let tx = conn.transaction()?;
    let mut n = 0;
    {
        let mut st = tx.prepare_cached("DELETE FROM collection_files WHERE collection_id = ?1 AND file_id = ?2")?;
        for f in ids {
            n += st.execute(params![id, f])?;
        }
    }
    tx.commit()?;
    Ok(n)
}

pub fn collection_files(conn: &Connection, id: i64, sort: db::SortMode) -> rusqlite::Result<Vec<db::FileEntry>> {
    let order = match sort {
        db::SortMode::Date => "COALESCE(f.captured_at, f.mtime) DESC, f.file_name COLLATE NOCASE",
        db::SortMode::Name => "f.file_name COLLATE NOCASE, f.folder COLLATE NOCASE",
    };
    let sql = format!(
        "SELECT f.id, f.file_name, f.folder, f.mtime, f.captured_at, f.width, f.height, f.camera, f.has_edit,
                f.rating, f.flag, f.label,
                (SELECT group_concat(keyword, char(31)) FROM file_keywords k WHERE k.file_id = f.id)
         FROM collection_files cf JOIN files f ON f.id = cf.file_id
         WHERE cf.collection_id = ?1 ORDER BY {order}"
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

fn clean_list(words: &[String]) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for w in words.iter().take(MAX_WORDS) {
        if let Some(k) = normalize_keyword(w) {
            if !out.iter().any(|x| x.to_lowercase() == k.to_lowercase()) {
                out.push(k);
            }
        }
    }
    out
}

#[tauri::command]
pub async fn get_all_keywords(library: State<'_, LibraryState>) -> Result<Vec<KeywordCount>, String> {
    let conn = library.lock_db();
    all_keywords(&conn).map_err(db_err)
}

/// Legger til og/eller fjerner nøkkelord på ett eller flere bilder.
#[tauri::command]
pub async fn set_file_keywords(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
    add: Vec<String>,
    remove: Vec<String>,
) -> Result<Vec<FileKeywords>, String> {
    if file_ids.len() > MAX_IDS {
        return Err("For mange bilder på én gang".into());
    }
    let add = clean_list(&add);
    let remove = clean_list(&remove);
    let mut conn = library.lock_db();
    change_keywords(&mut conn, &file_ids, &add, &remove).map_err(db_err)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileFilmMeta {
    pub keywords: Vec<String>,
    pub roll_name: Option<String>,
    pub roll_stock: Option<String>,
    pub roll_dev_method: Option<String>,
}

/// Henter nøkkelord og eventuell tilknyttet filmrull for ett bilde (brukes av Negativmodulen).
#[tauri::command]
pub async fn get_file_film_meta(
    library: State<'_, LibraryState>,
    file_id: i64,
) -> Result<FileFilmMeta, String> {
    let conn = library.lock_db();
    let keywords = keywords_for(&conn, file_id).map_err(db_err)?;
    let roll: Option<(String, String, String)> = conn
        .query_row(
            "SELECT r.name, r.film_stock, r.dev_method
             FROM film_roll_files fr
             JOIN film_rolls r ON r.id = fr.roll_id
             WHERE fr.file_id = ?1
             ORDER BY fr.added_at DESC
             LIMIT 1",
            [file_id],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )
        .ok();
    let (roll_name, roll_stock, roll_dev_method) = match roll {
        Some((n, s, d)) => (
            if n.trim().is_empty() { None } else { Some(n) },
            if s.trim().is_empty() { None } else { Some(s) },
            if d.trim().is_empty() { None } else { Some(d) },
        ),
        None => (None, None, None),
    };
    Ok(FileFilmMeta { keywords, roll_name, roll_stock, roll_dev_method })
}

/// Legger til nøkkelord (f.eks. produsent + filmtype) på nyimporterte filer ut fra rotmappe og relative stier.
#[tauri::command]
pub async fn add_keywords_by_paths(
    library: State<'_, LibraryState>,
    destination: String,
    relative_paths: Vec<String>,
    add: Vec<String>,
) -> Result<usize, String> {
    if relative_paths.len() > MAX_IDS {
        return Err("For mange bilder på én gang".into());
    }
    let add = clean_list(&add);
    if add.is_empty() || relative_paths.is_empty() {
        return Ok(0);
    }
    let dest = std::fs::canonicalize(&destination)
        .map(|p| p.to_string_lossy().into_owned())
        .unwrap_or(destination);
    let mut conn = library.lock_db();
    let root_id: Option<i64> = conn
        .query_row("SELECT id FROM library_roots WHERE path = ?1", [&dest], |r| r.get(0))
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
            if let Ok(id) = st.query_row(params![root_id, norm], |r| r.get::<_, i64>(0)) {
                file_ids.push(id);
            }
        }
    }
    if file_ids.is_empty() {
        return Ok(0);
    }
    change_keywords(&mut conn, &file_ids, &add, &[]).map_err(db_err)?;
    Ok(file_ids.len())
}

#[tauri::command]
pub async fn list_collections_cmd(library: State<'_, LibraryState>) -> Result<Vec<CollectionInfo>, String> {
    let conn = library.lock_db();
    list_collections(&conn).map_err(db_err)
}

#[tauri::command]
pub async fn create_collection(library: State<'_, LibraryState>, name: String) -> Result<CollectionInfo, String> {
    let name = normalize_name(&name).ok_or("Samlingen må ha et navn")?;
    let conn = library.lock_db();
    let id = create_collection_db(&conn, &name).map_err(|e| {
        if is_unique_violation(&e) {
            format!("Det finnes allerede en samling som heter «{name}»")
        } else {
            db_err(e)
        }
    })?;
    Ok(CollectionInfo { id, name, count: 0 })
}

#[tauri::command]
pub async fn rename_collection(library: State<'_, LibraryState>, id: i64, name: String) -> Result<(), String> {
    let name = normalize_name(&name).ok_or("Samlingen må ha et navn")?;
    let conn = library.lock_db();
    conn.execute("UPDATE collections SET name = ?2 WHERE id = ?1", params![id, name]).map_err(|e| {
        if is_unique_violation(&e) {
            format!("Det finnes allerede en samling som heter «{name}»")
        } else {
            db_err(e)
        }
    })?;
    Ok(())
}

/// Sletter bare samlingen – bildene blir liggende i biblioteket.
#[tauri::command]
pub async fn delete_collection(library: State<'_, LibraryState>, id: i64) -> Result<(), String> {
    let conn = library.lock_db();
    conn.execute("DELETE FROM collections WHERE id = ?1", [id]).map_err(db_err)?;
    Ok(())
}

#[tauri::command]
pub async fn collection_add(library: State<'_, LibraryState>, id: i64, file_ids: Vec<i64>) -> Result<usize, String> {
    if file_ids.len() > MAX_IDS {
        return Err("For mange bilder på én gang".into());
    }
    let mut conn = library.lock_db();
    add_to_collection(&mut conn, id, &file_ids).map_err(db_err)
}

#[tauri::command]
pub async fn collection_remove(library: State<'_, LibraryState>, id: i64, file_ids: Vec<i64>) -> Result<usize, String> {
    if file_ids.len() > MAX_IDS {
        return Err("For mange bilder på én gang".into());
    }
    let mut conn = library.lock_db();
    remove_from_collection(&mut conn, id, &file_ids).map_err(db_err)
}

pub const SCHEMA_V10_SMART: &str = r#"
CREATE TABLE IF NOT EXISTS smart_collections (
    id         INTEGER PRIMARY KEY,
    name       TEXT    NOT NULL UNIQUE COLLATE NOCASE,
    query      TEXT    NOT NULL DEFAULT '',
    sort_key   TEXT    NOT NULL DEFAULT 'date-desc',
    created_at INTEGER NOT NULL
);
"#;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct SmartCollectionInfo {
    pub id: i64,
    pub name: String,
    pub query: String,
    pub sort_key: String,
}

#[tauri::command]
pub async fn list_smart_collections(library: State<'_, LibraryState>) -> Result<Vec<SmartCollectionInfo>, String> {
    let conn = library.lock_db();
    let mut stmt = conn
        .prepare("SELECT id, name, query, sort_key FROM smart_collections ORDER BY name COLLATE NOCASE")
        .map_err(db_err)?;
    let rows = stmt
        .query_map([], |r| {
            Ok(SmartCollectionInfo {
                id: r.get(0)?,
                name: r.get(1)?,
                query: r.get(2)?,
                sort_key: r.get(3)?,
            })
        })
        .map_err(db_err)?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(db_err)
}

#[tauri::command]
pub async fn create_smart_collection(
    library: State<'_, LibraryState>,
    name: String,
    query: String,
    sort_key: Option<String>,
) -> Result<SmartCollectionInfo, String> {
    let name = normalize_name(&name).ok_or_else(|| "Navn kan ikke være tomt.".to_string())?;
    let q: String = query.chars().filter(|c| !c.is_control()).take(300).collect();
    let sort = sort_key
        .unwrap_or_else(|| "date-desc".into())
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '-')
        .take(32)
        .collect::<String>();
    let sort = if sort.is_empty() { "date-desc".into() } else { sort };
    let conn = library.lock_db();
    conn.execute(
        "INSERT INTO smart_collections (name, query, sort_key, created_at) VALUES (?1, ?2, ?3, ?4)",
        params![name, q.trim(), sort, now_unix()],
    )
    .map_err(|e| {
        if is_unique_violation(&e) {
            "Det finnes allerede en smart samling med det navnet.".into()
        } else {
            db_err(e)
        }
    })?;
    Ok(SmartCollectionInfo {
        id: conn.last_insert_rowid(),
        name,
        query: q.trim().to_string(),
        sort_key: sort,
    })
}

#[tauri::command]
pub async fn delete_smart_collection(library: State<'_, LibraryState>, id: i64) -> Result<(), String> {
    let conn = library.lock_db();
    conn.execute("DELETE FROM smart_collections WHERE id = ?1", [id])
        .map_err(db_err)?;
    Ok(())
}

#[tauri::command]
pub async fn list_collection_files(
    library: State<'_, LibraryState>,
    id: i64,
    sort: String,
) -> Result<Vec<db::FileEntry>, String> {
    let sort = db::SortMode::parse(&sort).ok_or_else(|| format!("Ukjent sortering: {sort}"))?;
    let conn = library.lock_db();
    collection_files(&conn, id, sort).map_err(db_err)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    fn setup() -> (Connection, i64, Vec<i64>) {
        let mut conn = db::open(Path::new(":memory:")).expect("db");
        let root = db::insert_root(&conn, "/bilder").expect("rot");
        let mk = |n: &str| db::ScannedFile {
            rel_path: n.into(),
            file_name: n.into(),
            folder: String::new(),
            ext: "jpg".into(),
            size: 1,
            mtime: 1,
            has_edit: false,
            marks: None,
        };
        db::upsert_files(&mut conn, root, &[mk("a.jpg"), mk("b.jpg"), mk("c.jpg")]).expect("filer");
        let ids = db::list_files(&conn, root, "", true, db::SortMode::Name).expect("liste").iter().map(|f| f.id).collect();
        (conn, root, ids)
    }

    #[test]
    fn normalizes() {
        assert_eq!(normalize_keyword("  Lofoten \t 2024 "), Some("Lofoten 2024".into()));
        assert_eq!(normalize_keyword("   "), None);
        assert_eq!(normalize_keyword("a\u{1f}b").as_deref(), Some("ab"));
        assert_eq!(normalize_keyword(&"x".repeat(200)).map(|s| s.len()), Some(MAX_KEYWORD));
        assert_eq!(split_keywords(Some("b\u{1f}A".into())), vec!["A".to_string(), "b".to_string()]);
        assert!(split_keywords(None).is_empty());
        assert_eq!(clean_list(&["Fjell".into(), "fjell".into(), " ".into()]), vec!["Fjell".to_string()]);
    }

    #[test]
    fn keywords_roundtrip_and_listing() {
        let (mut conn, root, ids) = setup();
        let a = ids[0];
        let b = ids[1];
        let r = change_keywords(&mut conn, &[a, b], &["Lofoten".into(), "Familie".into()], &[]).expect("legg til");
        assert_eq!(r[0].keywords, vec!["Familie".to_string(), "Lofoten".to_string()]);
        change_keywords(&mut conn, &[a], &["lofoten".into()], &["familie".into()]).expect("endre");
        assert_eq!(keywords_for(&conn, a).expect("les"), vec!["Lofoten".to_string()], "samme ord i annen kasus legges ikke til på nytt");

        let all = all_keywords(&conn).expect("alle");
        assert_eq!(all, vec![
            KeywordCount { keyword: "Familie".into(), count: 1 },
            KeywordCount { keyword: "Lofoten".into(), count: 2 },
        ]);

        let files = db::list_files(&conn, root, "", true, db::SortMode::Name).expect("liste");
        assert_eq!(files[0].keywords, vec!["Lofoten".to_string()]);
        assert_eq!(files[1].keywords, vec!["Familie".to_string(), "Lofoten".to_string()]);
        assert!(files[2].keywords.is_empty());
    }

    #[test]
    fn collections_work_and_cascade() {
        let (mut conn, root, ids) = setup();
        let c = create_collection_db(&conn, "Beste 2024").expect("ny");
        assert!(create_collection_db(&conn, "beste 2024").is_err_and(|e| is_unique_violation(&e)));
        assert_eq!(add_to_collection(&mut conn, c, &ids).expect("legg til"), 3);
        assert_eq!(add_to_collection(&mut conn, c, &ids[..1]).expect("igjen"), 0, "ingen duplikater");
        assert_eq!(add_to_collection(&mut conn, 999, &ids).expect("ukjent"), 0);
        assert_eq!(list_collections(&conn).expect("liste")[0].count, 3);

        assert_eq!(remove_from_collection(&mut conn, c, &ids[1..2]).expect("fjern"), 1);
        let files = collection_files(&conn, c, db::SortMode::Name).expect("filer");
        assert_eq!(files.iter().map(|f| f.file_name.as_str()).collect::<Vec<_>>(), vec!["a.jpg", "c.jpg"]);

        // Fjernes rotmappen, forsvinner også medlemskapet – samlingen blir tom, men består.
        db::delete_root(&conn, root).expect("fjern rot");
        assert_eq!(list_collections(&conn).expect("liste")[0].count, 0);
        conn.execute("DELETE FROM collections WHERE id = ?1", [c]).expect("slett");
        assert!(list_collections(&conn).expect("liste").is_empty());
    }
}
