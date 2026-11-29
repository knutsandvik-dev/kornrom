//! Søk i hele biblioteket (trinn 25): alle bilder i alle rotmapper, med merking og nøkkelord.
//! Selve søket og sorteringen skjer i frontend (query.ts / sorting.ts).

use rusqlite::Connection;
use tauri::State;

use crate::library::{db, LibraryState};

/// Øvre grense – beskytter mot enorme kataloger.
const MAX_FILES: i64 = 250_000;

pub fn all_files(conn: &Connection) -> rusqlite::Result<Vec<db::FileEntry>> {
    let mut st = conn.prepare(
        "SELECT f.id, f.file_name, f.folder, f.mtime, f.captured_at, f.width, f.height, f.camera, f.has_edit,
                f.rating, f.flag, f.label,
                (SELECT group_concat(keyword, char(31)) FROM file_keywords k WHERE k.file_id = f.id)
         FROM files f
         ORDER BY COALESCE(f.captured_at, f.mtime) DESC, f.file_name COLLATE NOCASE
         LIMIT ?1",
    )?;
    let rows = st.query_map([MAX_FILES], |row| -> rusqlite::Result<db::FileEntry> {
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
    })?;
    rows.collect()
}

#[tauri::command]
pub async fn list_all_files(library: State<'_, LibraryState>) -> Result<Vec<db::FileEntry>, String> {
    let conn = library.lock_db();
    all_files(&conn).map_err(|e| format!("Databasefeil: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;

    #[test]
    fn lists_files_from_all_roots_with_keywords() {
        let mut conn = db::open(Path::new(":memory:")).expect("db");
        let a = db::insert_root(&conn, "/bilder").expect("rot a");
        let b = db::insert_root(&conn, "/ekstern").expect("rot b");
        let mk = |n: &str, mtime: i64| db::ScannedFile {
            rel_path: n.into(),
            file_name: n.into(),
            folder: String::new(),
            ext: "jpg".into(),
            size: 1,
            mtime,
            has_edit: false,
            marks: None,
        };
        db::upsert_files(&mut conn, a, &[mk("a.jpg", 10), mk("b.jpg", 30)]).expect("a");
        db::upsert_files(&mut conn, b, &[mk("c.jpg", 20)]).expect("b");
        let id_c = db::list_files(&conn, b, "", true, db::SortMode::Name).expect("liste")[0].id;
        crate::organize::change_keywords(&mut conn, &[id_c], &["Lofoten".into()], &[]).expect("ord");

        let all = all_files(&conn).expect("alle");
        let names: Vec<&str> = all.iter().map(|f| f.file_name.as_str()).collect();
        assert_eq!(names, vec!["b.jpg", "c.jpg", "a.jpg"], "nyeste først på tvers av rotmapper");
        assert_eq!(all[1].keywords, vec!["Lofoten".to_string()]);
    }
}
