#!/usr/bin/env python3
"""Atomic source identity with each export history item; requires v4.7A-1/2."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
files=[r/'src-tauri/src/develop/negative_export_history.rs',r/'src-tauri/src/develop/negative_history_commands.rs',r/'src/negative/negativeBatchExport.ts']
try:a,b,c=[p.read_text(encoding='utf-8') for p in files]
except (OSError,UnicodeDecodeError) as e:sys.exit(f'AVBRUTT: {e}')
if 'record_with_identity' in a:print('v4.7A-2 del 2 allerede installert');sys.exit(0)
if not (r/'src-tauri/src/develop/negative_export_identity.rs').is_file():sys.exit('AVBRUTT: v4.7A-2 identitetsmodul mangler')
checks=[(a,'pub fn finish('),(b,'pub async fn negative_history_record('),(b,' history::record(&conn,run_id,&item).map_err(|e|e.to_string())'),(c,"await invoke<void>('negative_history_record', { runId: historyId,")]
for text,needle in checks:
 if text.count(needle)!=1:sys.exit(f'AVBRUTT: uventet kildekode: {needle}. Ingen filer endret')
# Transaction-free single INSERT is atomic in SQLite. Validate file ID against catalog before insert.
new_fn='''/// Record export result and source identity atomically in one INSERT.
/// Old records remain untouched. Caller must supply an unambiguous file ID.
pub fn record_with_identity(conn: &Connection, run_id: i64, item: &ExportItem,
    source: &super::negative_export_identity::SourceIdentity, full_path: &std::path::Path,
) -> rusqlite::Result<()> {
 if !valid_status(&item.status) { return Err(rusqlite::Error::InvalidQuery); }
 let active: Option<i64> = conn.query_row("SELECT id FROM negative_export_runs WHERE id=?1 AND status='running'",[run_id],|r|r.get(0)).optional()?;
 if active.is_none() { return Err(rusqlite::Error::InvalidQuery); }
 let path = full_path.to_str().ok_or(rusqlite::Error::InvalidQuery)?;
 conn.execute("INSERT INTO negative_export_items(run_id,source_path,output_path,status,error,width,height,bit_depth,source_file_id,source_full_path,source_root_id,source_rel_path,source_size,source_mtime) VALUES(?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14)",
 params![run_id,item.source_path,item.output_path,item.status,item.error,item.width,item.height,item.bit_depth,source.file_id,path,source.root_id,source.rel_path,source.size,source.mtime])?;
 Ok(())
}

'''
a=a.replace('pub fn finish(',new_fn+'pub fn finish(',1)
old='pub async fn negative_history_record(library: State<\'_, LibraryState>, run_id: i64, item: ExportItem) -> Result<(), String> {'
if b.count(old)!=1:sys.exit('AVBRUTT: kommandosignatur avviker')
b=b.replace(old,"pub async fn negative_history_record(library: State<'_, LibraryState>, run_id: i64, item: ExportItem, file_id: i64) -> Result<(), String> {",1)
b=b.replace(' history::record(&conn,run_id,&item).map_err(|e|e.to_string())',''' let source=super::negative_export_identity::lookup(&conn,file_id)
  .map_err(|e|e.to_string())?.ok_or_else(||format!("Bilde-ID {file_id} finnes ikke i katalogen"))?;
 let location=crate::library::db::file_location(&conn,file_id)
  .map_err(|e|e.to_string())?.ok_or_else(||format!("Filplassering mangler for {file_id}"))?;
 history::record_with_identity(&conn,run_id,&item,&source,&location.abs_path).map_err(|e|e.to_string())''',1)
c=c.replace("await invoke<void>('negative_history_record', { runId: historyId,","await invoke<void>('negative_history_record', { runId: historyId, fileId: f.id,",1)
for p,s in zip(files,[a,b,c]):
 backup=p.with_name(p.name+'.for-negativ-v47a2b')
 if not backup.exists():shutil.copy2(p,backup)
 p.write_text(s,encoding='utf-8')
print('Oppdatert historikk, Tauri-kommando og batchdialog')
