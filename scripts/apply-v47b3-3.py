#!/usr/bin/env python3
"""Add non-destructive Rust regression tests to Kornrom history module."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/develop/negative_export_history.rs'
try: s=p.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
if 'v47b3_cancelled_run_keeps_items' in s:
 print('v4.7B-3 del 3 er allerede installert');sys.exit(0)
anchor=' #[test]\n fn rejects_invalid() {'
if s.count(anchor)!=1:sys.exit('AVBRUTT: testanker mangler eller er ikke entydig; ingen filer endret')
addition=''' #[test]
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

'''
s=s.replace(anchor,addition+anchor,1)
b=p.with_name(p.name+'.for-v47b3-3')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Lagt til 3 Rust-regresjonstester i negative_export_history.rs')
