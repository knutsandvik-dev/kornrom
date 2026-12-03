#!/usr/bin/env python3
"""Remove one full-resolution float buffer from negative TIFF processing."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/develop/negative_batch_tiff.rs'
try:s=p.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
if 'v47c2: two-pass luminance' in s:
 print('v4.7C-2 er allerede installert');sys.exit(0)
start='      let mut inverted = Vec::with_capacity(input.len());'
end='      let total = (input.len() / 3) as u32;'
if s.count(start)!=1 or s.count(end)!=1:sys.exit('AVBRUTT: Uventet prosesskode; ingen endring')
a=s.index(start);b=s.index(end,a)
new='''      // v47c2: two-pass luminance. Avoid storing an entire f32 inverted buffer.
      let mut lum_hist = [0u32; 256];
      for rgb in input.chunks_exact(3) {
          let mut v = [0f32; 3];
          for c in 0..3 {
              v[c] = (1.0 - (rgb[c] as f32 / 65535.0) / base[c]).clamp(0.0, 1.0);
          }
          let luminance = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
          let bin = (luminance * 255.0).floor().clamp(0.0, 255.0) as usize;
          lum_hist[bin] += 1;
      }
'''
s=s[:a]+new+s[b:]
start2='      for &v in &inverted {'
if s.count(start2)!=1:sys.exit('AVBRUTT: Fant ikke forventet andre pass; ingen endring')
s=s.replace(start2,'''      for rgb in input.chunks_exact(3) {
          for c in 0..3 {
              let v = (1.0 - (rgb[c] as f32 / 65535.0) / base[c]).clamp(0.0, 1.0);''',1)
needle='          pixels.push(exposed.powf(1.0 / gamma));\n      }'
if s.count(needle)!=1:sys.exit('AVBRUTT: Fant ikke pixel-pass slutt; ingen endring')
s=s.replace(needle,'          pixels.push(exposed.powf(1.0 / gamma));\n          }\n      }',1)
backup=p.with_name(p.name+'.for-v47c2')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(s,encoding='utf-8')
print('Oppdatert negative_batch_tiff.rs: fjernet inverted f32-buffer')
