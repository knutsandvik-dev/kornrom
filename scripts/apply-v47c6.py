#!/usr/bin/env python3
"""Instrument full-resolution RAW decode phases without changing pixel processing."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/raw/mod.rs'
try: s=p.read_text(encoding='utf-8')
except Exception as e: sys.exit(f'AVBRUTT: {e}')
if 'KR_RAW_PROFILE_V47C6' in s:
 print('v4.7C-6 er allerede installert');sys.exit(0)
old='''pub fn decode_file(path: &Path, options: &DecodeOptions) -> Result<RawImage, RawError> {
    decode_buffer(read_file(path)?, options)
}'''
new='''pub fn decode_file(path: &Path, options: &DecodeOptions) -> Result<RawImage, RawError> {
    let start = std::time::Instant::now();
    let buf = read_file(path)?;
    let read_ms = start.elapsed().as_millis();
    let total_start = std::time::Instant::now();
    let result = decode_buffer(buf, options);
    if std::env::var_os("KORNROM_PROFILE_RAW").is_some() {
        eprintln!("KR_RAW_PROFILE_V47C6 read_ms={read_ms} decode_buffer_ms={} file={}",
            total_start.elapsed().as_millis(), path.display());
    }
    result
}'''
old2='''    let mut processor = ffi::Processor::open(buf)?;
    let metadata = convert_meta(&processor.metadata()?);
    let info = processor.process_with_raw_options(
        options.half_size, options.demosaic.libraw_quality(),
        options.highlight.as_libraw(), options.white_balance.as_libraw(),
    )?;
    let data = processor.copy_rgb16(&info)?;
    Ok(RawImage { width: info.width, height: info.height, data, metadata })'''
new2='''    let start = std::time::Instant::now();
    let mut processor = ffi::Processor::open(buf)?;
    let open_ms = start.elapsed().as_millis();
    let meta_start = std::time::Instant::now();
    let metadata = convert_meta(&processor.metadata()?);
    let metadata_ms = meta_start.elapsed().as_millis();
    let process_start = std::time::Instant::now();
    let info = processor.process_with_raw_options(
        options.half_size, options.demosaic.libraw_quality(),
        options.highlight.as_libraw(), options.white_balance.as_libraw(),
    )?;
    let process_ms = process_start.elapsed().as_millis();
    let copy_start = std::time::Instant::now();
    let data = processor.copy_rgb16(&info)?;
    let copy_ms = copy_start.elapsed().as_millis();
    if std::env::var_os("KORNROM_PROFILE_RAW").is_some() {
        eprintln!("KR_RAW_PROFILE_V47C6 open_ms={open_ms} metadata_ms={metadata_ms} process_ms={process_ms} copy_ms={copy_ms} rgb_mib={:.1} dims={}x{} half_size={}",
            data.len() as f64 * 2.0 / 1_048_576.0, info.width, info.height, options.half_size);
    }
    Ok(RawImage { width: info.width, height: info.height, data, metadata })'''
for text in [old,old2]:
 if s.count(text)!=1:sys.exit('AVBRUTT: RAW-koden avviker fra forventet versjon. Ingen filer endret.')
s=s.replace(old,new,1).replace(old2,new2,1)
b=p.with_name(p.name+'.for-v47c6')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src-tauri/src/raw/mod.rs med valgfrie RAW-profileringspunkter')
