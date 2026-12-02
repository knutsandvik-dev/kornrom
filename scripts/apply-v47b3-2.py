#!/usr/bin/env python3
"""Add regression tests for export history + source identity to existing Rust module."""
from pathlib import Path
import shutil, sys
root=Path(__file__).resolve().parent.parent
p=root/'src-tauri/src/develop/negative_export_history.rs'
try: s=p.read_text(encoding='utf-8')
except Exception as e: sys.exit(f'AVBRUTT: {e}')
if 'v47b3_history_identity_roundtrip' in s:
 print('Testene er allerede installert');sys.exit(0)
anchor=' #[test]\n fn rejects_invalid() {'
if s.count(anchor)!=1:sys.exit('AVBRUTT: Forventet testanker finnes ikke entydig. Ingen filer endret.')
addition=''' #[test]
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

'''
s=s.replace(anchor,addition+anchor,1)
backup=p.with_name(p.name+'.for-v47b3-2')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(s,encoding='utf-8')
print('Lagt til 3 Rust-tester i negative_export_history.rs')
