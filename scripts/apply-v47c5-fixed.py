#!/usr/bin/env python3
"""Make TIFF writer borrow RGB16 data so filename retries don't clone buffers."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
writer=root/'src-tauri/src/develop/negative_tiff16.rs'
caller=root/'src-tauri/src/develop/negative_batch_tiff.rs'
try: a=writer.read_text(encoding='utf-8'); b=caller.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
old_sig='pub fn write_tiff16_new(path: &Path, width: u32, height: u32, rgb: Vec<u16>)'
new_sig='pub fn write_tiff16_new(path: &Path, width: u32, height: u32, rgb: &[u16])'
old_buf='ImageBuffer::<Rgb<u16>, Vec<u16>>::from_raw(width, height, rgb)'
new_buf='ImageBuffer::<Rgb<u16>, &[u16]>::from_raw(width, height, rgb)'
old_call='negative_tiff16::write_tiff16_new(&out,w,h,rgb.clone())'
new_call='negative_tiff16::write_tiff16_new(&out,w,h,&rgb)'
if new_sig in a and new_call in b:
 print('v4.7C-5 korrigert er allerede installert');sys.exit(0)
checks=[(a,old_sig),(a,old_buf)]
for text,needle in checks:
 if text.count(needle)!=1:sys.exit(f'AVBRUTT: Forventet TIFF-kode mangler: {needle}. Ingen endringer.')
if b.count(old_call)+b.count('negative_tiff16::write_tiff16_new(&out,w,h,rgb)')!=1:
 sys.exit('AVBRUTT: Forventet eksportkall mangler. Ingen endringer.')
a=a.replace(old_sig,new_sig,1).replace(old_buf,new_buf,1)
b=b.replace(old_call,new_call,1).replace('negative_tiff16::write_tiff16_new(&out,w,h,rgb)',new_call,1)
b=b.replace('cloned_rgb_mib=', 'borrowed_rgb_mib=').replace('moved_rgb_mib=', 'borrowed_rgb_mib=')
for p,s in [(writer,a),(caller,b)]:
 backup=p.with_name(p.name+'.for-v47c5-fixed')
 if not backup.exists():shutil.copy2(p,backup)
 p.write_text(s,encoding='utf-8')
print('Oppdatert TIFF-skriver til &[u16] og eksportkall til &rgb')
