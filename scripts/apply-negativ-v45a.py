#!/usr/bin/env python3
"""Register negative settings sidecar commands, with preflight and backups."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
pairs={
 'src-tauri/src/develop/mod.rs':('pub mod negative_batch_tiff;','pub mod negative_batch_tiff;\npub mod negative_sidecar;'),
 'src-tauri/src/lib.rs':('develop::negative_batch_tiff::export_negative_batch_tiff,','develop::negative_batch_tiff::export_negative_batch_tiff,\n            develop::negative_sidecar::load_negative_sidecar,\n            develop::negative_sidecar::save_negative_sidecar,'),
}
if not (r/'src-tauri/src/develop/negative_sidecar.rs').is_file():sys.exit('FEIL: negative_sidecar.rs mangler')
updates={}
for rel,(old,new) in pairs.items():
 p=r/rel
 if not p.is_file():sys.exit(f'AVBRUTT: {rel} mangler')
 s=p.read_text(encoding='utf-8')
 if new in s:continue
 if s.count(old)!=1:sys.exit(f'AVBRUTT: fant ikke markør i {rel}. Ingen filer endret.')
 updates[p]=s.replace(old,new,1)
for p,s in updates.items():
 b=p.with_name(p.name+'.for-negativ-v45a')
 if not b.exists():shutil.copy2(p,b)
 p.write_text(s,encoding='utf-8');print('Oppdatert',p.relative_to(r))
print('v4.5A backend installert. Kjør cargo check.')
