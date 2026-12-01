#!/usr/bin/env python3
"""Safe v4.4 upgrade: replaces the known v4.3 batch backend and UI only."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
pairs=[
 ('src-tauri/src/develop/negative_batch_tiff.rs', ('struct NegativeBatchItem','export_negative_batch_tiff')),
 ('src/negative/negativeBatchExport.ts', ('openNegativeBatchExport','getNegativeSettings')),
]
updates=[]
for rel,markers in pairs:
 p=root/rel; new=(root/'scripts/v44-payload'/rel)
 if not p.is_file() or not new.is_file():sys.exit(f'AVBRUTT: mangler {rel} eller payload. Ingen filer endret.')
 try:old=p.read_text(encoding='utf-8');updated=new.read_text(encoding='utf-8')
 except UnicodeDecodeError:sys.exit(f'AVBRUTT: ugyldig UTF-8 i {rel}')
 if all(m in old for m in markers):
  if old != updated:updates.append((p,updated))
 else:sys.exit(f'AVBRUTT: ukjent versjon av {rel}. Ingen filer endret.')
for p,new in updates:
 b=p.with_name(p.name+'.for-negativ-v44')
 if not b.exists():shutil.copy2(p,b)
 p.write_text(new,encoding='utf-8')
 print('Oppdatert',p.relative_to(root))
print('v4.4-filer installert. Kjør npm.cmd run build, cargo check og cargo test.')
