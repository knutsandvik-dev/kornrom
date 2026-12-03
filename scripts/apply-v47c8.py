#!/usr/bin/env python3
"""Gate TIFF diagnostic logging behind opt-in environment variable."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/develop/negative_batch_tiff.rs'
try:s=p.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
if 'KORNROM_PROFILE_TIFF' in s:
 print('v4.7C-8 allerede installert');sys.exit(0)
lines=s.splitlines(keepends=True)
indices=[i for i,line in enumerate(lines) if 'eprintln!' in line and 'KR_PROFILE_V47C4' in line]
if len(indices)!=2:sys.exit(f'AVBRUTT: forventet 2 TIFF-profileringslinjer, fant {len(indices)}. Ingen endringer.')
for i in reversed(indices):
 original=lines[i]
 indent=original[:len(original)-len(original.lstrip())]
 lines[i]=indent+'if std::env::var_os("KORNROM_PROFILE_TIFF").is_some() {\n'+original+indent+'}\n'
backup=p.with_name(p.name+'.for-v47c8')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(''.join(lines),encoding='utf-8')
print('Oppdatert: TIFF-profileringslogger vises bare ved KORNROM_PROFILE_TIFF')
