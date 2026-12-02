//! v4.7A-2: stable source identity for new export records.
//! Resolve by catalog file ID, never by basename.
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
pub struct SourceIdentity {
    pub file_id: i64,
    pub root_id: i64,
    pub rel_path: String,
    pub file_name: String,
    pub size: i64,
    pub mtime: i64,
}

pub fn lookup(conn: &Connection, file_id: i64) -> rusqlite::Result<Option<SourceIdentity>> {
    conn.query_row(
        "SELECT id,root_id,rel_path,file_name,size,mtime FROM files WHERE id=?1",
        [file_id],
        |r| Ok(SourceIdentity {file_id:r.get(0)?,root_id:r.get(1)?,rel_path:r.get(2)?,file_name:r.get(3)?,size:r.get(4)?,mtime:r.get(5)?}),
    ).optional()
}

/// Updates only the exact history row and never guesses missing IDs for old records.
pub fn attach(conn: &Connection, item_id: i64, source: &SourceIdentity, full_path: &Path, settings_sha256: Option<&str>) -> rusqlite::Result<()> {
    if let Some(hash) = settings_sha256 {
        if hash.len()!=64 || !hash.bytes().all(|b|b.is_ascii_hexdigit()) { return Err(rusqlite::Error::InvalidQuery); }
    }
    let path = full_path.to_str().ok_or(rusqlite::Error::InvalidQuery)?;
    let updated=conn.execute("UPDATE negative_export_items SET source_file_id=?2,source_full_path=?3,source_root_id=?4,source_rel_path=?5,source_size=?6,source_mtime=?7,settings_sha256=?8 WHERE id=?1 AND source_file_id IS NULL",
        params![item_id,source.file_id,path,source.root_id,source.rel_path,source.size,source.mtime,settings_sha256])?;
    if updated!=1 { return Err(rusqlite::Error::InvalidQuery); }
    Ok(())
}

#[cfg(test)]
mod tests {
 use super::*;
 #[test]
 fn duplicate_names_are_distinguished_by_id() {
  let db=Connection::open_in_memory().unwrap();
  db.execute_batch("CREATE TABLE files(id INTEGER PRIMARY KEY,root_id INTEGER,rel_path TEXT,file_name TEXT,size INTEGER,mtime INTEGER);
  INSERT INTO files VALUES(10,1,'roll1/IMG.CR2','IMG.CR2',100,1);
  INSERT INTO files VALUES(11,2,'roll2/IMG.CR2','IMG.CR2',200,2);").unwrap();
  assert_eq!(lookup(&db,10).unwrap().unwrap().root_id,1);
  assert_eq!(lookup(&db,11).unwrap().unwrap().root_id,2);
  assert!(lookup(&db,12).unwrap().is_none());
 }
 #[test]
 fn attach_does_not_overwrite_existing_identity() {
  let db=Connection::open_in_memory().unwrap();
  db.execute_batch("CREATE TABLE negative_export_items(id INTEGER PRIMARY KEY,source_file_id INTEGER,source_full_path TEXT,source_root_id INTEGER,source_rel_path TEXT,source_size INTEGER,source_mtime INTEGER,settings_sha256 TEXT); INSERT INTO negative_export_items(id) VALUES(1);").unwrap();
  let s=SourceIdentity{file_id:10,root_id:1,rel_path:"r/a.ARW".into(),file_name:"a.ARW".into(),size:42,mtime:5};
  attach(&db,1,&s,Path::new("C:/photos/r/a.ARW"),None).unwrap();
  assert!(attach(&db,1,&s,Path::new("C:/photos/r/a.ARW"),None).is_err());
  assert_eq!(db.query_row("SELECT source_file_id FROM negative_export_items WHERE id=1",[],|r|r.get::<_,i64>(0)).unwrap(),10);
 }
}
