//! Virtuelle kopier: lette, ikke-destruktive redigeringsvarianter lagret i katalog.sqlite.
//! Originalfilen og hoved-sidecar røres aldri.

use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::Serialize;
use tauri::State;

use crate::library::LibraryState;

/// Kjøres av db::migrate når user_version < 6.
pub const SCHEMA_V6: &str = r#"
BEGIN;
CREATE TABLE IF NOT EXISTS virtual_copies (
    id            INTEGER PRIMARY KEY,
    file_id       INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
    name          TEXT    NOT NULL,
    settings_json TEXT    NOT NULL,
    created_at    INTEGER NOT NULL,
    updated_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_virtual_copies_file ON virtual_copies(file_id);
PRAGMA user_version = 6;
COMMIT;
"#;

const MAX_NAME: usize = 60;
const MAX_JSON_BYTES: usize = 512 * 1024;
const MAX_COPIES_PER_FILE: i64 = 50;

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn clean_name(raw: &str) -> Result<String, String> {
    let s: String = raw
        .chars()
        .filter(|c| !c.is_control())
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .take(MAX_NAME)
        .collect();
    if s.is_empty() {
        return Err("Kopien må ha et navn".into());
    }
    Ok(s)
}

fn validate_settings_json(json: &str) -> Result<(), String> {
    if json.len() > MAX_JSON_BYTES {
        return Err("Redigeringsdataene er for store".into());
    }
    let val: serde_json::Value =
        serde_json::from_str(json).map_err(|e| format!("Ugyldig JSON: {e}"))?;
    if !val.is_object() {
        return Err("Forventet JSON-objekt".into());
    }
    Ok(())
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VirtualCopy {
    pub id: i64,
    pub file_id: i64,
    pub name: String,
    pub settings_json: String,
    pub created_at: i64,
    pub updated_at: i64,
}

pub fn list_for_file(conn: &Connection, file_id: i64) -> rusqlite::Result<Vec<VirtualCopy>> {
    let mut st = conn.prepare(
        "SELECT id, file_id, name, settings_json, created_at, updated_at
         FROM virtual_copies WHERE file_id = ?1 ORDER BY created_at ASC, id ASC",
    )?;
    let rows = st.query_map([file_id], |r| {
        Ok(VirtualCopy {
            id: r.get(0)?,
            file_id: r.get(1)?,
            name: r.get(2)?,
            settings_json: r.get(3)?,
            created_at: r.get(4)?,
            updated_at: r.get(5)?,
        })
    })?;
    rows.collect()
}

pub fn create_db(conn: &Connection, file_id: i64, name: &str, settings_json: &str) -> Result<VirtualCopy, String> {
    let name = clean_name(name)?;
    validate_settings_json(settings_json)?;
    let count: i64 = conn
        .query_row("SELECT COUNT(*) FROM virtual_copies WHERE file_id = ?1", [file_id], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if count >= MAX_COPIES_PER_FILE {
        return Err(format!("Maks {MAX_COPIES_PER_FILE} virtuelle kopier per bilde"));
    }
    let exists: i64 = conn
        .query_row("SELECT COUNT(*) FROM files WHERE id = ?1", [file_id], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    if exists == 0 {
        return Err("Bildet finnes ikke i katalogen".into());
    }
    let now = now_unix();
    conn.execute(
        "INSERT INTO virtual_copies (file_id, name, settings_json, created_at, updated_at)
         VALUES (?1, ?2, ?3, ?4, ?4)",
        params![file_id, name, settings_json, now],
    )
    .map_err(|e| e.to_string())?;
    let id = conn.last_insert_rowid();
    Ok(VirtualCopy {
        id,
        file_id,
        name,
        settings_json: settings_json.to_string(),
        created_at: now,
        updated_at: now,
    })
}

pub fn update_db(conn: &Connection, id: i64, settings_json: &str) -> Result<(), String> {
    validate_settings_json(settings_json)?;
    let now = now_unix();
    let n = conn
        .execute(
            "UPDATE virtual_copies SET settings_json = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, settings_json, now],
        )
        .map_err(|e| e.to_string())?;
    if n == 0 {
        return Err("Fant ikke den virtuelle kopien".into());
    }
    Ok(())
}

#[tauri::command]
pub async fn list_virtual_copies(library: State<'_, LibraryState>, file_id: i64) -> Result<Vec<VirtualCopy>, String> {
    let conn = library.lock_db();
    list_for_file(&conn, file_id).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_all_virtual_copies(library: State<'_, LibraryState>) -> Result<Vec<VirtualCopy>, String> {
    let conn = library.lock_db();
    let mut st = conn
        .prepare(
            "SELECT id, file_id, name, settings_json, created_at, updated_at
             FROM virtual_copies ORDER BY file_id ASC, created_at ASC, id ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = st
        .query_map([], |r| {
            Ok(VirtualCopy {
                id: r.get(0)?,
                file_id: r.get(1)?,
                name: r.get(2)?,
                settings_json: r.get(3)?,
                created_at: r.get(4)?,
                updated_at: r.get(5)?,
            })
        })
        .map_err(|e| e.to_string())?;
    rows.collect::<rusqlite::Result<Vec<_>>>().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn create_virtual_copies_bulk(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
    name_prefix: String,
) -> Result<Vec<VirtualCopy>, String> {
    if file_ids.len() > 2000 {
        return Err("Maks 2000 bilder per operasjon".into());
    }
    let prefix = clean_name(&name_prefix).unwrap_or_else(|_| "Kopi".into());
    let mut unique = Vec::new();
    for id in file_ids {
        if id > 0 && !unique.contains(&id) {
            unique.push(id);
        }
    }
    let conn = library.lock_db();
    let mut created = Vec::with_capacity(unique.len());
    for file_id in unique {
        let existing_count: i64 = conn
            .query_row("SELECT COUNT(*) FROM virtual_copies WHERE file_id = ?1", [file_id], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        let sidecar_json = crate::library::db::file_location(&conn, file_id)
            .ok()
            .flatten()
            .and_then(|loc| crate::develop::sidecar::load(&loc.abs_path).ok().flatten())
            .unwrap_or_else(|| r#"{"format":"kornrom-edit","version":1,"settings":{}}"#.to_string());
        let name = format!("{prefix} {}", existing_count + 1);
        if let Ok(vc) = create_db(&conn, file_id, &name, &sidecar_json) {
            created.push(vc);
        }
    }
    Ok(created)
}

#[tauri::command]
pub async fn create_virtual_copy(
    library: State<'_, LibraryState>,
    file_id: i64,
    name: String,
    settings_json: String,
) -> Result<VirtualCopy, String> {
    let conn = library.lock_db();
    create_db(&conn, file_id, &name, &settings_json)
}

#[tauri::command]
pub async fn update_virtual_copy(
    library: State<'_, LibraryState>,
    id: i64,
    settings_json: String,
) -> Result<(), String> {
    let conn = library.lock_db();
    update_db(&conn, id, &settings_json)
}

#[tauri::command]
pub async fn rename_virtual_copy(
    library: State<'_, LibraryState>,
    id: i64,
    name: String,
) -> Result<(), String> {
    let name = clean_name(&name)?;
    let conn = library.lock_db();
    conn.execute(
        "UPDATE virtual_copies SET name = ?2, updated_at = ?3 WHERE id = ?1",
        params![id, name, now_unix()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn delete_virtual_copy(library: State<'_, LibraryState>, id: i64) -> Result<(), String> {
    let conn = library.lock_db();
    conn.execute("DELETE FROM virtual_copies WHERE id = ?1", [id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::db;
    use std::path::Path;

    #[test]
    fn crud_and_cascade() {
        let mut conn = db::open(Path::new(":memory:")).expect("db");
        let root = db::insert_root(&conn, "/bilder").expect("rot");
        db::upsert_files(
            &mut conn,
            root,
            &[db::ScannedFile {
                rel_path: "test.raf".into(),
                file_name: "test.raf".into(),
                folder: String::new(),
                ext: "raf".into(),
                size: 100,
                mtime: 1,
                has_edit: false,
                marks: None,
            }],
        )
        .unwrap();
        let file_id = db::list_files(&conn, root, "", true, db::SortMode::Name).unwrap()[0].id;

        let c1 = create_db(&conn, file_id, "Film Noir", r#"{"format":"kornrom-edit","version":1,"settings":{}}"#).unwrap();
        assert_eq!(c1.name, "Film Noir");
        assert!(create_db(&conn, file_id, "   ", "{}").is_err());
        assert!(create_db(&conn, file_id, "Bad", "not json").is_err());

        update_db(&conn, c1.id, r#"{"format":"kornrom-edit","version":1,"settings":{"saturation":-100}}"#).unwrap();
        let list = list_for_file(&conn, file_id).unwrap();
        assert_eq!(list.len(), 1);
        assert!(list[0].settings_json.contains("-100"));

        conn.execute("DELETE FROM files WHERE id = ?1", [file_id]).unwrap();
        assert!(list_for_file(&conn, file_id).unwrap().is_empty());
    }
}
