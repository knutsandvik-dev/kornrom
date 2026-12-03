#!/usr/bin/env python3
"""Release full RAW image before TIFF output allocations."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/develop/negative_batch_tiff.rs'
try:s=p.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
if '// v47c3: release decoded RAW buffer' in s:
 print('v4.7C-3 er allerede installert');sys.exit(0)
old='    let (w,h,rgb)=process_rgb(&img.data,img.width,img.height,item)?;'
if s.count(old)!=1:sys.exit('AVBRUTT: Finner ikke forventet kode. Ingen filer endret.')
new=old+'\n    // v47c3: release decoded RAW buffer before TIFF encoder duplicates/output allocations.\n    drop(img);'
s=s.replace(old,new,1)
backup=p.with_name(p.name+'.for-v47c3')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(s,encoding='utf-8')
print('Oppdatert negative_batch_tiff.rs: RAW-buffer frigjøres før TIFF-skriving')
