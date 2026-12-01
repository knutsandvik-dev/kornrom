#!/usr/bin/env python3
"""Register experimental full-res batch TIFF command. Preflight and backups."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
files={
 'src-tauri/src/develop/mod.rs':('pub mod negative_tiff16;', 'pub mod negative_tiff16;\npub mod negative_batch_tiff;'),
 'src-tauri/src/lib.rs':('develop::negative_save::save_negative_copy,', 'develop::negative_save::save_negative_copy,\n            develop::negative_batch_tiff::export_negative_batch_tiff,'),
}
if not (r/'src-tauri/src/develop/negative_batch_tiff.rs').exists():sys.exit('FEIL: batch-modul mangler')
updates={}
for rel,(old,new) in files.items():
 p=r/rel
 if not p.exists():sys.exit(f'AVBRUTT: {rel} mangler')
 s=p.read_text(encoding='utf-8')
 if new in s:continue
 if s.count(old)!=1:sys.exit(f'AVBRUTT: {rel}: forventet markør mangler. Ingen filer endret.')
 updates[p]=s.replace(old,new,1)
for p,s in updates.items():
 b=p.with_name(p.name+'.for-negativ-multicam')
 if not b.exists():shutil.copy2(p,b)
 p.write_text(s,encoding='utf-8')
 print('Oppdatert',p.relative_to(r))
print('Kjør cargo check og cargo test før bruk.')
