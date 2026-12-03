#!/usr/bin/env python3
"""Remove redundant RGB clone on TIFF output, keeping all pixels unchanged."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/develop/negative_batch_tiff.rs'
try: s=p.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
old='negative_tiff16::write_tiff16_new(&out,w,h,rgb.clone())'
new='negative_tiff16::write_tiff16_new(&out,w,h,rgb)'
if new in s and old not in s:
 print('v4.7C-5 allerede installert');sys.exit(0)
if s.count(old)!=1:sys.exit('AVBRUTT: Finner ikke entydig rgb.clone()-kall. Ingen filer endret.')
s=s.replace(old,new,1)
# Profiling line refers to previous clone; update only if present.
s=s.replace('cloned_rgb_mib={output_mib:.1}', 'moved_rgb_mib={output_mib:.1}')
s=s.replace('// Existing clone retained; profiling must not change pixel processing.', '// v47c5: transfer ownership; no full-size RGB clone.')
backup=p.with_name(p.name+'.for-v47c5')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(s,encoding='utf-8')
print('Oppdatert negative_batch_tiff.rs: RGB-buffer flyttes til TIFF-skriver uten kloning')
