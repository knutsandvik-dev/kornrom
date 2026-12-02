#!/usr/bin/env python3
"""Integrate export history into the existing catalog and TIFF batch UI.
Fail atomically on source drift; backups retained."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
paths=[r/'src-tauri/src/develop/mod.rs',r/'src-tauri/src/library/mod.rs',r/'src-tauri/src/lib.rs',r/'src/negative/negativeBatchExport.ts']
try: contents=[p.read_text(encoding='utf-8') for p in paths]
except (OSError,UnicodeDecodeError) as e:sys.exit(f'AVBRUTT: {e}')
a,b,c,d=contents
if 'negative_history_begin' in c:print('v4.6E-2 allerede installert');sys.exit(0)
if not (r/'src-tauri/src/develop/negative_export_history.rs').is_file():sys.exit('AVBRUTT: installer v4.6E-1 først')
checks=[(b,'let conn = db::open(&db_path)?;'),(c,'develop::negative_batch_tiff::export_negative_batch_tiff,'),(d,"  start.addEventListener('click',async () => {")]
for text,needle in checks:
 if text.count(needle)!=1:sys.exit(f'AVBRUTT: markør ikke entydig: {needle}. Ingen filer endret')
if 'pub mod negative_history_commands;' not in a:a=a.rstrip()+'\npub mod negative_history_commands;\n'
b=b.replace('let conn = db::open(&db_path)?;','let conn = db::open(&db_path)?;\n        crate::develop::negative_export_history::migrate(&conn)?;',1)
c=c.replace('develop::negative_batch_tiff::export_negative_batch_tiff,','develop::negative_batch_tiff::export_negative_batch_tiff,\n              develop::negative_history_commands::negative_history_begin,\n              develop::negative_history_commands::negative_history_record,\n              develop::negative_history_commands::negative_history_finish,\n              develop::negative_history_commands::negative_history_list,',1)
# Tracking errors must never be mistaken for a successful history write.
needle="    const lines: string[] = [];"
if d.count(needle)!=1:sys.exit('AVBRUTT: batchdialog er endret')
d=d.replace(needle,needle+'''
      let historyId: number | null = null;
      let historyWarning = '';
      try {
        historyId = await invoke<number>('negative_history_begin', {
          startedAt: Math.floor(Date.now()/1000), format: 'tiff16',
          optionsJson: JSON.stringify({ existing: existing.value, scope: scope.value }),
        });
      } catch (err) { historyWarning = `Historikk kunne ikke startes: ${String(err)}`; }
      async function historyRecord(f: BatchFile, status: 'saved'|'skipped'|'failed', path: string | null, error: string | null): Promise<void> {
        if (historyId === null) return;
        try {
          await invoke<void>('negative_history_record', { runId: historyId,
            item: { source_path: f.fileName, output_path: path, status, error,
              width: null, height: null, bit_depth: status === 'saved' ? 16 : null } });
        } catch (err) { historyWarning = `Historikkregistrering feilet: ${String(err)}`; }
      }
''',1)
d=d.replace('          failed++; lines.push(`${f.fileName}: sidecar kunne ikke leses (${String(err)})`);',"          failed++; lines.push(`${f.fileName}: sidecar kunne ikke leses (${String(err)})`);\n          await historyRecord(f,'failed',null,String(err));",1)
d=d.replace('          skipped++; lines.push(`${f.fileName}: mangler negativ-sidecar`);',"          skipped++; lines.push(`${f.fileName}: mangler negativ-sidecar`);\n          await historyRecord(f,'skipped',null,'Mangler sidecar');",1)
needle="        else saved++;"
if d.count(needle)!=1:sys.exit('AVBRUTT: resultatlogikk endret')
d=d.replace(needle,needle+"\n          await historyRecord(f, r?.error || !r?.path ? 'failed' : r.skipped ? 'skipped' : 'saved', r?.path ?? null, r?.error ?? null);",1)
needle="      } catch (err) { failed++; lines.push(`${f.fileName}: ${String(err)}`); }"
if d.count(needle)!=1:sys.exit('AVBRUTT: feilbehandling endret')
d=d.replace(needle,"      } catch (err) { failed++; lines.push(`${f.fileName}: ${String(err)}`); await historyRecord(f,'failed',null,String(err)); }",1)
needle='    output.replaceChildren();'
if d.count(needle)!=1:sys.exit('AVBRUTT: oppsummering endret')
d=d.replace(needle,'''      if (historyId !== null) {
        try { await invoke<void>('negative_history_finish', {
          runId: historyId, endedAt: Math.floor(Date.now()/1000), status: stop ? 'cancelled' : failed ? 'completed' : 'completed',
        }); } catch (err) { historyWarning = `Historikkavslutning feilet: ${String(err)}`; }
      }
'''+needle,1)
needle='    output.append(total);'
d=d.replace(needle,needle+'''\n      if (historyWarning) { const warning = document.createElement('p'); warning.textContent = historyWarning; output.append(warning); }''',1)
for p,s in zip(paths,[a,b,c,d]):
 backup=p.with_name(p.name+'.for-negativ-v46e2')
 if not backup.exists():shutil.copy2(p,backup)
 p.write_text(s,encoding='utf-8')
print('Oppdatert modulregistrering, SQLite-oppstart, Tauri-kommandoer og batchdialog')
