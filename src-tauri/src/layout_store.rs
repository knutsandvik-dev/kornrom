//! Lagrede trykksaker/layoutprosjekter i Skimres SQLite-katalog.

use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::library::LibraryState;

const MAX_NAME_LEN: usize = 100;
const MAX_JSON_BYTES: usize = 20 * 1024 * 1024;

pub const SCHEMA_V10_LAYOUT: &str = r#"
CREATE TABLE IF NOT EXISTS layout_projects (
    id         INTEGER PRIMARY KEY,
    name       TEXT    NOT NULL COLLATE NOCASE,
    preset_id  TEXT    NOT NULL DEFAULT '',
    page_count INTEGER NOT NULL DEFAULT 0,
    json_data  TEXT    NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_layout_projects_updated ON layout_projects(updated_at DESC);
"#;

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

fn normalize_name(raw: &str) -> Result<String, String> {
    let cleaned: String = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME_LEN)
        .collect();
    let trimmed = cleaned.trim().to_string();
    if trimmed.is_empty() {
        return Err("Prosjektnavn kan ikke være tomt.".into());
    }
    Ok(trimmed)
}

fn validate_json(raw: &str) -> Result<i64, String> {
    if raw.is_empty() || raw.len() > MAX_JSON_BYTES {
        return Err("Layout-prosjektet er tomt eller for stort (maks 20 MB).".into());
    }
    let val: serde_json::Value =
        serde_json::from_str(raw).map_err(|e| format!("Ugyldig layout-JSON: {e}"))?;
    let pages = val
        .get("pages")
        .and_then(|v| v.as_array())
        .map(|a| a.len() as i64)
        .ok_or_else(|| "Layout-prosjektet mangler sider.".to_string())?;
    Ok(pages)
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LayoutProjectSummary {
    pub id: i64,
    pub name: String,
    pub preset_id: String,
    pub page_count: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LayoutProjectRecord {
    pub id: i64,
    pub name: String,
    pub preset_id: String,
    pub page_count: i64,
    pub json_data: String,
    pub updated_at: i64,
}

pub fn list_projects_db(conn: &Connection) -> rusqlite::Result<Vec<LayoutProjectSummary>> {
    let mut stmt = conn.prepare(
        "SELECT id, name, preset_id, page_count, updated_at
         FROM layout_projects
         ORDER BY updated_at DESC, id DESC",
    )?;
    let rows = stmt.query_map([], |r| {
        Ok(LayoutProjectSummary {
            id: r.get(0)?,
            name: r.get(1)?,
            preset_id: r.get(2)?,
            page_count: r.get(3)?,
            updated_at: r.get(4)?,
        })
    })?;
    rows.collect()
}

pub fn save_project_db(
    conn: &Connection,
    id: Option<i64>,
    name: &str,
    preset_id: &str,
    json_data: &str,
) -> Result<LayoutProjectSummary, String> {
    let clean_name = normalize_name(name)?;
    let page_count = validate_json(json_data)?;
    let preset: String = preset_id
        .chars()
        .filter(|c| !c.is_control())
        .take(64)
        .collect();
    let now = now_unix();

    let project_id = if let Some(existing_id) = id {
        let updated = conn
            .execute(
                "UPDATE layout_projects
                 SET name = ?1, preset_id = ?2, page_count = ?3, json_data = ?4, updated_at = ?5
                 WHERE id = ?6",
                params![clean_name, preset, page_count, json_data, now, existing_id],
            )
            .map_err(|e| format!("Databasefeil: {e}"))?;
        if updated == 0 {
            return Err("Fant ikke trykksaken som skulle oppdateres.".into());
        }
        existing_id
    } else {
        conn.execute(
            "INSERT INTO layout_projects (name, preset_id, page_count, json_data, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?5)",
            params![clean_name, preset, page_count, json_data, now],
        )
        .map_err(|e| format!("Databasefeil: {e}"))?;
        conn.last_insert_rowid()
    };

    Ok(LayoutProjectSummary {
        id: project_id,
        name: clean_name,
        preset_id: preset,
        page_count,
        updated_at: now,
    })
}

pub fn load_project_db(conn: &Connection, id: i64) -> Result<LayoutProjectRecord, String> {
    conn.query_row(
        "SELECT id, name, preset_id, page_count, json_data, updated_at
         FROM layout_projects
         WHERE id = ?1",
        [id],
        |r| {
            Ok(LayoutProjectRecord {
                id: r.get(0)?,
                name: r.get(1)?,
                preset_id: r.get(2)?,
                page_count: r.get(3)?,
                json_data: r.get(4)?,
                updated_at: r.get(5)?,
            })
        },
    )
    .optional()
    .map_err(|e| format!("Databasefeil: {e}"))?
    .ok_or_else(|| "Fant ikke trykksaken i katalogen.".into())
}

pub fn delete_project_db(conn: &Connection, id: i64) -> Result<(), String> {
    conn.execute("DELETE FROM layout_projects WHERE id = ?1", [id])
        .map_err(|e| format!("Databasefeil: {e}"))?;
    Ok(())
}

#[tauri::command]
pub fn list_layout_projects(library: State<'_, LibraryState>) -> Result<Vec<LayoutProjectSummary>, String> {
    let conn = library.lock_db();
    list_projects_db(&conn).map_err(|e| format!("Databasefeil: {e}"))
}

#[tauri::command]
pub fn save_layout_project_db(
    library: State<'_, LibraryState>,
    id: Option<i64>,
    name: String,
    preset_id: String,
    json_data: String,
) -> Result<LayoutProjectSummary, String> {
    let conn = library.lock_db();
    save_project_db(&conn, id, &name, &preset_id, &json_data)
}

#[tauri::command]
pub fn load_layout_project_db(
    library: State<'_, LibraryState>,
    id: i64,
) -> Result<LayoutProjectRecord, String> {
    let conn = library.lock_db();
    load_project_db(&conn, id)
}

#[tauri::command]
pub fn delete_layout_project_db(
    library: State<'_, LibraryState>,
    id: i64,
) -> Result<(), String> {
    let conn = library.lock_db();
    delete_project_db(&conn, id)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn mem_conn() -> Connection {
        let conn = Connection::open_in_memory().unwrap();
        conn.execute_batch(SCHEMA_V10_LAYOUT).unwrap();
        conn
    }

    #[test]
    fn crud_layout_projects_roundtrip() {
        let conn = mem_conn();
        let json = r#"{"version":1,"pages":[{"template":"cover","title":"Fotobok"}]}"#;
        let saved = save_project_db(&conn, None, "  Sommerbok 2026  ", "zine-a5", json).unwrap();
        assert_eq!(saved.name, "Sommerbok 2026");
        assert_eq!(saved.page_count, 1);

        let updated = save_project_db(
            &conn,
            Some(saved.id),
            "Sommerbok Rev 2",
            "zine-a5",
            r#"{"version":1,"pages":[{},{}]}"#,
        )
        .unwrap();
        assert_eq!(updated.id, saved.id);
        assert_eq!(updated.page_count, 2);

        let list = list_projects_db(&conn).unwrap();
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].name, "Sommerbok Rev 2");

        let loaded = load_project_db(&conn, saved.id).unwrap();
        assert_eq!(loaded.page_count, 2);

        delete_project_db(&conn, saved.id).unwrap();
        assert!(list_projects_db(&conn).unwrap().is_empty());
    }

    #[test]
    fn rejects_empty_name_or_invalid_json() {
        let conn = mem_conn();
        assert!(save_project_db(&conn, None, "   ", "p", r#"{"pages":[]}"#).is_err());
        assert!(save_project_db(&conn, None, "Bok", "p", "not json").is_err());
        assert!(save_project_db(&conn, None, "Bok", "p", r#"{"version":1}"#).is_err());
    }
}
