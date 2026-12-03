#!/usr/bin/env python3
"""Instrument TIFF pipeline phases; no processing logic changes."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/develop/negative_batch_tiff.rs'
try:s=p.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
if 'KR_PROFILE_V47C4' in s:
 print('Profilering er allerede installert');sys.exit(0)
replacements=[
('    let img=raw::decode_file(path,&DecodeOptions::default()).map_err(|e|e.to_string())?;',
 '''    // KR_PROFILE_V47C4: wall-clock timings and estimated live buffer sizes.
    let profile_start = std::time::Instant::now();
    let img=raw::decode_file(path,&DecodeOptions::default()).map_err(|e|e.to_string())?;
    let decode_ms = profile_start.elapsed().as_millis();
    let raw_mib = (img.data.len() * std::mem::size_of::<u16>()) as f64 / 1_048_576.0;
    let process_start = std::time::Instant::now();'''),
('    let (w,h,rgb)=process_rgb(&img.data,img.width,img.height,item)?;',
 '''    let (w,h,rgb)=process_rgb(&img.data,img.width,img.height,item)?;
    let process_ms = process_start.elapsed().as_millis();
    let output_mib = (rgb.len() * std::mem::size_of::<u16>()) as f64 / 1_048_576.0;
    eprintln!("KR_PROFILE_V47C4 decode_ms={decode_ms} process_ms={process_ms} raw_mib={raw_mib:.1} output_mib={output_mib:.1} dims={w}x{h}");'''),
('        match negative_tiff16::write_tiff16_new(&out,w,h,rgb.clone()) {',
 '''        let write_start = std::time::Instant::now();
        // Existing clone retained; profiling must not change pixel processing.
        let write_result = negative_tiff16::write_tiff16_new(&out,w,h,rgb.clone());
        eprintln!("KR_PROFILE_V47C4 write_ms={} cloned_rgb_mib={output_mib:.1}", write_start.elapsed().as_millis());
        match write_result {''')]
for a,b in replacements:
 if s.count(a)!=1:sys.exit(f'AVBRUTT: Uventet kildekode ved: {a[:70]}. Ingen filer endret.')
for a,b in replacements:s=s.replace(a,b,1)
b=p.with_name(p.name+'.for-v47c4')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Profilering lagt til i negative_batch_tiff.rs (3 fasepunkter)')
