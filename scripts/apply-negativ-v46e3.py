#!/usr/bin/env python3
"""Add history item retrieval and history dialog to existing TIFF batch dialog."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
paths=[r/'src-tauri/src/develop/negative_export_history.rs',r/'src-tauri/src/develop/negative_history_commands.rs',r/'src-tauri/src/lib.rs',r/'src/negative/negativeBatchExport.ts']
try: a,b,c,d=[p.read_text(encoding='utf-8') for p in paths]
except (OSError,UnicodeDecodeError) as e:sys.exit(f'AVBRUTT: {e}')
if 'negative_history_items' in c:print('v4.6E-3 allerede installert');sys.exit(0)
if 'negative_history_list' not in c or 'negative_history_list' not in b:sys.exit('AVBRUTT: v4.6E-2 mangler')
if 'dialog.showModal();' not in d:sys.exit('AVBRUTT: finner ikke batchdialog')
# ExportItem is Deserialize + Serialize, and SQL maps all fields from previous schema.
a=a.replace('#[derive(Debug, Clone, Serialize, Deserialize)]','#[derive(Debug, Clone, Serialize, Deserialize)]',1)
a+='''
/// Results for one run, oldest first.
pub fn items(conn: &Connection, run_id: i64) -> rusqlite::Result<Vec<ExportItem>> {
 let mut st=conn.prepare("SELECT source_path,output_path,status,error,width,height,bit_depth FROM negative_export_items WHERE run_id=?1 ORDER BY id")?;
 let rows=st.query_map([run_id],|r|Ok(ExportItem{source_path:r.get(0)?,output_path:r.get(1)?,status:r.get(2)?,error:r.get(3)?,width:r.get(4)?,height:r.get(5)?,bit_depth:r.get(6)?}))?;
 rows.collect()
}
'''
b+='''
#[tauri::command]
pub async fn negative_history_items(library: State<'_, LibraryState>, run_id: i64) -> Result<Vec<ExportItem>, String> {
 let conn=library.lock_db();
 history::items(&conn,run_id).map_err(|e|e.to_string())
}
'''
c=c.replace('develop::negative_history_commands::negative_history_list,','develop::negative_history_commands::negative_history_list,\n              develop::negative_history_commands::negative_history_items,',1)
d="import { installNegativeHistoryButton } from './negativeHistoryPanel';\n"+d
# Inject after dialog is built, no interference with existing export handlers.
d=d.replace('dialog.showModal();','dialog.showModal(); installNegativeHistoryButton(dialog);',1)
for p,s in zip(paths,[a,b,c,d]):
 backup=p.with_name(p.name+'.for-negativ-v46e3')
 if not backup.exists():shutil.copy2(p,backup)
 p.write_text(s,encoding='utf-8')
print('Oppdatert historikk-API og batchdialog')
