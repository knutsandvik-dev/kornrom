//! v4.6E-1: persistent export history. No changes to the RAW/negative processing pipeline.
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

const SCHEMA: &str = r#"
CREATE TABLE IF NOT EXISTS negative_export_runs (
 id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL,
 completed_at INTEGER, format TEXT NOT NULL CHECK(format IN ('tiff16','png8')),
 status TEXT NOT NULL CHECK(status IN ('running','completed','cancelled','failed')),
 options_json TEXT NOT NULL DEFAULT '{}'
);
CREATE TABLE IF NOT EXISTS negative_export_items (
 id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES negative_export_runs(id) ON DELETE CASCADE,
 source_path TEXT NOT NULL, output_path TEXT,
 status TEXT NOT NULL CHECK(status IN ('saved','skipped','failed')),
 error TEXT, width INTEGER, height INTEGER, bit_depth INTEGER,
 source_file_id INTEGER, source_full_path TEXT, source_root_id INTEGER,
 source_rel_path TEXT, source_size INTEGER, source_mtime INTEGER,
 settings_sha256 TEXT
);
CREATE INDEX IF NOT EXISTS idx_negative_export_items_run ON negative_export_items(run_id);
"#;

const IDENTITY_COLUMNS: &[(&str, &str)] = &[
 ("source_file_id", "INTEGER"),
 ("source_full_path", "TEXT"),
 ("source_root_id", "INTEGER"),
 ("source_rel_path", "TEXT"),
 ("source_size", "INTEGER"),
 ("source_mtime", "INTEGER"),
 ("settings_sha256", "TEXT"),
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExportItem {
 pub source_path: String,
 pub output_path: Option<String>,
 pub status: String,
 pub error: Option<String>,
 pub width: Option<u32>,
 pub height: Option<u32>,
 pub bit_depth: Option<u8>,
}
#[derive(Debug, Clone, Serialize)]
pub struct ExportItemWithIdentity {
 #[serde(flatten)]
 pub item: ExportItem,
 pub source_file_id: Option<i64>,
 pub source_full_path: Option<String>,
 pub source_root_id: Option<i64>,
 pub source_rel_path: Option<String>,
 pub source_size: Option<i64>,
 pub source_mtime: Option<i64>,
 pub settings_sha256: Option<String>,
}

fn canonicalize_json(v: &serde_json::Value) -> serde_json::Value {
 match v {
  serde_json::Value::Object(map) => {
   let mut keys: Vec<&String> = map.keys().collect();
   keys.sort_unstable();
   let mut sorted = serde_json::Map::with_capacity(map.len());
   for k in keys {
    sorted.insert(k.clone(), canonicalize_json(&map[k]));
   }
   serde_json::Value::Object(sorted)
  }
  serde_json::Value::Array(arr) => {
   serde_json::Value::Array(arr.iter().map(canonicalize_json).collect())
  }
  other => other.clone(),
 }
}

/// Computes a deterministic SHA-256 hex digest of a settings JSON payload
/// (object keys sorted recursively so property order does not affect identity).
pub fn compute_settings_sha256(json_str: &str) -> String {
 let canonical = match serde_json::from_str::<serde_json::Value>(json_str) {
  Ok(val) => serde_json::to_string(&canonicalize_json(&val)).unwrap_or_else(|_| json_str.to_owned()),
  Err(_) => json_str.to_owned(),
 };
 let mut hasher = Sha256::new();
 hasher.update(canonical.as_bytes());
 let digest = hasher.finalize();
 let mut hex = String::with_capacity(64);
 for b in digest {
  use std::fmt::Write;
  let _ = write!(&mut hex, "{b:02x}");
 }
 hex
}

pub fn is_valid_sha256_hex(s: &str) -> bool {
 s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}
#[derive(Debug, Clone, Serialize)]
pub struct ExportRun {
 pub id: i64, pub started_at: i64, pub completed_at: Option<i64>,
 pub format: String, pub status: String, pub saved: i64, pub skipped: i64, pub failed: i64,
}
fn valid_status(s: &str) -> bool { matches!(s, "saved" | "skipped" | "failed") }

/// Idempotent schema helper. Production catalogs run this inside `library::db`'s v10 -> v11
/// migration transaction; it remains callable standalone (e.g. on in-memory test connections) and
/// is a no-op when the tables and identity columns already exist.
pub fn migrate(conn: &Connection) -> rusqlite::Result<()> {
 conn.execute_batch(SCHEMA)?;
 let mut existing = std::collections::HashSet::new();
 {
  let mut st = conn.prepare("PRAGMA table_info(negative_export_items)")?;
  let rows = st.query_map([], |r| r.get::<_, String>(1))?;
  for name in rows {
   existing.insert(name?);
  }
 }
 for &(col, ty) in IDENTITY_COLUMNS {
  if !existing.contains(col) {
   conn.execute(&format!("ALTER TABLE negative_export_items ADD COLUMN {col} {ty}"), [])?;
  }
 }
 Ok(())
}
pub fn begin(conn: &Connection, started_at: i64, format: &str, options_json: &str) -> rusqlite::Result<i64> {
 if !matches!(format, "tiff16" | "png8") || serde_json::from_str::<serde_json::Value>(options_json).is_err() {
  return Err(rusqlite::Error::InvalidQuery);
 }
 conn.execute("INSERT INTO negative_export_runs(started_at,format,status,options_json) VALUES(?1,?2,'running',?3)",params![started_at,format,options_json])?;
 Ok(conn.last_insert_rowid())
}
pub fn record(conn: &Connection, run_id: i64, item: &ExportItem) -> rusqlite::Result<()> {
 if !valid_status(&item.status) { return Err(rusqlite::Error::InvalidQuery); }
 let active: Option<i64> = conn.query_row("SELECT id FROM negative_export_runs WHERE id=?1 AND status='running'",[run_id],|r|r.get(0)).optional()?;
 if active.is_none() { return Err(rusqlite::Error::InvalidQuery); }
 conn.execute("INSERT INTO negative_export_items(run_id,source_path,output_path,status,error,width,height,bit_depth) VALUES(?1,?2,?3,?4,?5,?6,?7,?8)",
 params![run_id,item.source_path,item.output_path,item.status,item.error,item.width,item.height,item.bit_depth])?;
 Ok(())
}
/// Record export result and source identity atomically in one INSERT.
/// Old records remain untouched. Caller must supply an unambiguous file ID.
pub fn record_with_identity(conn: &Connection, run_id: i64, item: &ExportItem,
    source: &super::negative_export_identity::SourceIdentity, full_path: &std::path::Path,
) -> rusqlite::Result<()> {
 record_with_identity_and_hash(conn, run_id, item, source, full_path, None)
}

/// Record export result, source identity, and optional deterministic `settings_sha256`.
pub fn record_with_identity_and_hash(conn: &Connection, run_id: i64, item: &ExportItem,
    source: &super::negative_export_identity::SourceIdentity, full_path: &std::path::Path,
    settings_sha256: Option<&str>,
) -> rusqlite::Result<()> {
 if !valid_status(&item.status) { return Err(rusqlite::Error::InvalidQuery); }
 if let Some(hash) = settings_sha256 {
  if !is_valid_sha256_hex(hash) { return Err(rusqlite::Error::InvalidQuery); }
 }
 let active: Option<i64> = conn.query_row("SELECT id FROM negative_export_runs WHERE id=?1 AND status='running'",[run_id],|r|r.get(0)).optional()?;
 if active.is_none() { return Err(rusqlite::Error::InvalidQuery); }
 let path = full_path.to_str().ok_or(rusqlite::Error::InvalidQuery)?;
 conn.execute("INSERT INTO negative_export_items(run_id,source_path,output_path,status,error,width,height,bit_depth,source_file_id,source_full_path,source_root_id,source_rel_path,source_size,source_mtime,settings_sha256) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15)",
 params![run_id,item.source_path,item.output_path,item.status,item.error,item.width,item.height,item.bit_depth,source.file_id,path,source.root_id,source.rel_path,source.size,source.mtime,settings_sha256])?;
 Ok(())
}

pub fn finish(conn: &Connection, run_id: i64, ended_at: i64, status: &str) -> rusqlite::Result<()> {
 if !matches!(status,"completed"|"cancelled"|"failed") { return Err(rusqlite::Error::InvalidQuery); }
 let n=conn.execute("UPDATE negative_export_runs SET completed_at=?2,status=?3 WHERE id=?1 AND status='running'",params![run_id,ended_at,status])?;
 if n!=1 {return Err(rusqlite::Error::InvalidQuery)}
 Ok(())
}
pub fn list(conn: &Connection, limit: u32) -> rusqlite::Result<Vec<ExportRun>> {
 let mut st=conn.prepare("SELECT r.id,r.started_at,r.completed_at,r.format,r.status,
 SUM(CASE WHEN i.status='saved' THEN 1 ELSE 0 END),
 SUM(CASE WHEN i.status='skipped' THEN 1 ELSE 0 END),
 SUM(CASE WHEN i.status='failed' THEN 1 ELSE 0 END)
 FROM negative_export_runs r LEFT JOIN negative_export_items i ON i.run_id=r.id
 GROUP BY r.id ORDER BY r.id DESC LIMIT ?1")?;
 let rows = st.query_map([limit.min(500)],|r|Ok(ExportRun{id:r.get(0)?,started_at:r.get(1)?,completed_at:r.get(2)?,format:r.get(3)?,status:r.get(4)?,saved:r.get(5)?,skipped:r.get(6)?,failed:r.get(7)?}))?;
 rows.collect()
}

#[cfg(test)]
mod tests {
 use super::*;
 #[test]
 fn history_roundtrip() {
  let conn=Connection::open_in_memory().unwrap();
  migrate(&conn).unwrap(); migrate(&conn).unwrap();
  let id=begin(&conn,123,"tiff16","{}").unwrap();
  record(&conn,id,&ExportItem{source_path:"a.ARW".into(),output_path:Some("a-positiv.tiff".into()),status:"saved".into(),error:None,width:Some(6024),height:Some(4024),bit_depth:Some(16)}).unwrap();
  record(&conn,id,&ExportItem{source_path:"b.ARW".into(),output_path:None,status:"failed".into(),error:Some("Disk full".into()),width:None,height:None,bit_depth:None}).unwrap();
  finish(&conn,id,124,"completed").unwrap();
  let rows=list(&conn,10).unwrap();
  assert_eq!((rows[0].saved,rows[0].skipped,rows[0].failed),(1,0,1));
  assert!(record(&conn,id,&ExportItem{source_path:"c".into(),output_path:None,status:"saved".into(),error:None,width:None,height:None,bit_depth:None}).is_err());
 }
 #[test]
 fn v47b3_history_identity_roundtrip() {
  // Exercise actual history functions against an isolated in-memory SQLite catalog.
  let conn = Connection::open_in_memory().unwrap();
  migrate(&conn).unwrap();
  let run = begin(&conn, 1000, "tiff16", "{}").unwrap();
  let item = ExportItem { source_path: "IMG_0001.CR2".into(),
   output_path: Some("IMG_0001-positiv.tiff".into()), status: "saved".into(),
   error: None, width: Some(5616), height: Some(3744), bit_depth: Some(16) };
  record(&conn, run, &item).unwrap();
  finish(&conn, run, 1001, "completed").unwrap();
  let entries = items(&conn, run).unwrap();
  assert_eq!(entries.len(), 1);
  assert_eq!(entries[0].source_path, "IMG_0001.CR2");
  assert_eq!(entries[0].bit_depth, Some(16));
  assert_eq!(list(&conn, 10).unwrap()[0].saved, 1);
 }

 #[test]
 fn v47b3_sidecar_payload_validation() {
  // Synthetic sidecar data, no real images or user settings touched.
  let valid = r#"{"version":1,"settings":{"exposure":0.5,"gamma":1.0}}"#;
  let parsed: serde_json::Value = serde_json::from_str(valid).unwrap();
  assert_eq!(parsed["version"], 1);
  assert!(parsed["settings"].is_object());
  assert!(serde_json::from_str::<serde_json::Value>("{bad json").is_err());
 }

 #[test]
 fn v47b3_history_duplicate_names_preserved() {
  let conn = Connection::open_in_memory().unwrap();
  migrate(&conn).unwrap();
  let run = begin(&conn, 100, "tiff16", "{}").unwrap();
  for path in ["roll-a/IMG_1.ARW", "roll-b/IMG_1.ARW"] {
   record(&conn, run, &ExportItem { source_path: path.into(), output_path: None,
    status: "skipped".into(), error: None, width: None, height: None, bit_depth: None }).unwrap();
  }
  finish(&conn, run, 101, "completed").unwrap();
  let entries = items(&conn, run).unwrap();
  assert_eq!(entries.len(), 2);
  assert_ne!(entries[0].source_path, entries[1].source_path);
 }

 #[test]
 fn v47b3_cancelled_run_keeps_items() {
  let conn = Connection::open_in_memory().unwrap();
  migrate(&conn).unwrap();
  let run = begin(&conn, 100, "tiff16", "{}").unwrap();
  let item = ExportItem { source_path: "test.ARW".into(),
   output_path: Some("test-positiv.tiff".into()), status: "saved".into(),
   error: None, width: Some(2), height: Some(2), bit_depth: Some(16) };
  record(&conn, run, &item).unwrap();
  finish(&conn, run, 101, "cancelled").unwrap();
  assert_eq!(items(&conn, run).unwrap().len(), 1);
  assert_eq!(list(&conn, 10).unwrap()[0].status, "cancelled");
  assert!(record(&conn, run, &item).is_err());
 }

 #[test]
 fn v47b3_invalid_run_does_not_write() {
  let conn = Connection::open_in_memory().unwrap();
  migrate(&conn).unwrap();
  let item = ExportItem { source_path: "test.RAF".into(),
   output_path: None, status: "failed".into(), error: Some("missing RAW".into()),
   width: None, height: None, bit_depth: None };
  assert!(record(&conn, 999, &item).is_err());
  let run = begin(&conn, 100, "tiff16", "{}").unwrap();
  assert!(finish(&conn, run, 101, "not-a-status").is_err());
  assert!(items(&conn, run).unwrap().is_empty());
 }

 #[test]
 fn v47b3_exclusive_file_creation_preserves_existing() {
  use std::io::Write;
  let stamp = std::time::SystemTime::now()
   .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
  let path = std::env::temp_dir().join(format!("kornrom-v47b3-{}-{stamp}.tmp", std::process::id()));
  let result = (|| -> std::io::Result<()> {
   let mut first = std::fs::OpenOptions::new().write(true).create_new(true).open(&path)?;
   first.write_all(b"existing output")?;
   drop(first);
   assert!(std::fs::OpenOptions::new().write(true).create_new(true).open(&path).is_err());
   assert_eq!(std::fs::read(&path)?, b"existing output");
   Ok(())
  })();
  let _ = std::fs::remove_file(&path);
  result.unwrap();
 }

 #[test]
 fn rejects_invalid() {
  let conn=Connection::open_in_memory().unwrap();migrate(&conn).unwrap();
  assert!(begin(&conn,0,"invalid","{}").is_err());
  assert!(begin(&conn,0,"tiff16","bad json").is_err());
 }

 #[test]
 fn migrates_legacy_table_and_records_identity() {
  let conn = Connection::open_in_memory().unwrap();
  conn.execute_batch(
   "CREATE TABLE negative_export_runs (
     id INTEGER PRIMARY KEY, started_at INTEGER NOT NULL,
     completed_at INTEGER, format TEXT NOT NULL, status TEXT NOT NULL,
     options_json TEXT NOT NULL DEFAULT '{}'
    );
    CREATE TABLE negative_export_items (
     id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES negative_export_runs(id) ON DELETE CASCADE,
     source_path TEXT NOT NULL, output_path TEXT,
     status TEXT NOT NULL CHECK(status IN ('saved','skipped','failed')),
     error TEXT, width INTEGER, height INTEGER, bit_depth INTEGER
    );
    INSERT INTO negative_export_runs(id,started_at,completed_at,format,status) VALUES(1,10,11,'tiff16','completed');
    INSERT INTO negative_export_items(run_id,source_path,status) VALUES(1,'old.CR2','saved');"
  ).unwrap();
  migrate(&conn).unwrap();
  migrate(&conn).unwrap();
  let run = begin(&conn, 20, "tiff16", "{}").unwrap();
  let item = ExportItem {
   source_path: "new.ARW".into(),
   output_path: Some("new-positiv.tiff".into()),
   status: "saved".into(),
   error: None,
   width: Some(6000),
   height: Some(4000),
   bit_depth: Some(16),
  };
  let src = super::super::negative_export_identity::SourceIdentity {
   file_id: 42,
   root_id: 1,
   rel_path: "roll/new.ARW".into(),
   file_name: "new.ARW".into(),
   size: 12345,
   mtime: 1700000000,
  };
  record_with_identity(&conn, run, &item, &src, std::path::Path::new("/photos/roll/new.ARW")).unwrap();
  let old_id: Option<i64> = conn.query_row(
   "SELECT source_file_id FROM negative_export_items WHERE source_path='old.CR2'",
   [],
   |r| r.get(0),
  ).unwrap();
  assert_eq!(old_id, None);
  let new_id: Option<i64> = conn.query_row(
   "SELECT source_file_id FROM negative_export_items WHERE source_path='new.ARW'",
   [],
   |r| r.get(0),
  ).unwrap();
  assert_eq!(new_id, Some(42));
 }

 #[test]
 fn settings_sha256_is_deterministic_and_persisted() {
  let a = compute_settings_sha256(r#"{"version":2,"settings":{"gamma":1.0,"exposure":0.5}}"#);
  let b = compute_settings_sha256(r#"{"settings":{"exposure":0.5,"gamma":1.0},"version":2}"#);
  assert_eq!(a, b);
  assert!(is_valid_sha256_hex(&a));
  let c = compute_settings_sha256(r#"{"version":2,"settings":{"gamma":1.1,"exposure":0.5}}"#);
  assert_ne!(a, c);

  let conn = Connection::open_in_memory().unwrap();
  migrate(&conn).unwrap();
  let run = begin(&conn, 50, "tiff16", "{}").unwrap();
  let item = ExportItem {
   source_path: "roll/frame.ARW".into(),
   output_path: Some("roll/frame-positiv.tiff".into()),
   status: "saved".into(),
   error: None,
   width: Some(6000),
   height: Some(4000),
   bit_depth: Some(16),
  };
  let src = super::super::negative_export_identity::SourceIdentity {
   file_id: 7,
   root_id: 1,
   rel_path: "roll/frame.ARW".into(),
   file_name: "frame.ARW".into(),
   size: 999,
   mtime: 1700000100,
  };
  assert!(record_with_identity_and_hash(&conn, run, &item, &src, std::path::Path::new("/photos/roll/frame.ARW"), Some("bad-hash")).is_err());
  record_with_identity_and_hash(&conn, run, &item, &src, std::path::Path::new("/photos/roll/frame.ARW"), Some(&a)).unwrap();
  finish(&conn, run, 51, "completed").unwrap();
  let rows = items_with_identity(&conn, run).unwrap();
  assert_eq!(rows.len(), 1);
  assert_eq!(rows[0].settings_sha256.as_deref(), Some(a.as_str()));
  assert_eq!(rows[0].source_file_id, Some(7));
  assert_eq!(rows[0].item.width, Some(6000));
  assert_eq!(rows[0].item.height, Some(4000));
 }
}

/// Results for one run, oldest first.
pub fn items(conn: &Connection, run_id: i64) -> rusqlite::Result<Vec<ExportItem>> {
 let mut st=conn.prepare("SELECT source_path,output_path,status,error,width,height,bit_depth FROM negative_export_items WHERE run_id=?1 ORDER BY id")?;
 let rows=st.query_map([run_id],|r|Ok(ExportItem{source_path:r.get(0)?,output_path:r.get(1)?,status:r.get(2)?,error:r.get(3)?,width:r.get(4)?,height:r.get(5)?,bit_depth:r.get(6)?}))?;
 rows.collect()
}

/// Results for one run including source identity and `settings_sha256`, oldest first.
pub fn items_with_identity(conn: &Connection, run_id: i64) -> rusqlite::Result<Vec<ExportItemWithIdentity>> {
 let mut st=conn.prepare(
  "SELECT source_path,output_path,status,error,width,height,bit_depth,
          source_file_id,source_full_path,source_root_id,source_rel_path,
          source_size,source_mtime,settings_sha256
   FROM negative_export_items WHERE run_id=?1 ORDER BY id"
 )?;
 let rows=st.query_map([run_id],|r|Ok(ExportItemWithIdentity{
  item: ExportItem{source_path:r.get(0)?,output_path:r.get(1)?,status:r.get(2)?,error:r.get(3)?,width:r.get(4)?,height:r.get(5)?,bit_depth:r.get(6)?},
  source_file_id:r.get(7)?,
  source_full_path:r.get(8)?,
  source_root_id:r.get(9)?,
  source_rel_path:r.get(10)?,
  source_size:r.get(11)?,
  source_mtime:r.get(12)?,
  settings_sha256:r.get(13)?,
 }))?;
 rows.collect()
}
