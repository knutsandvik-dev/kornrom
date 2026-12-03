#!/usr/bin/env python3
"""Append ignored RAW comparison test without changing production decode defaults."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/raw/mod.rs'
try:s=p.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
if 'mod v47c7_raw_comparison' in s:
 print('v4.7C-7 allerede installert');sys.exit(0)
for marker in ('pub enum Demosaic', 'pub enum HighlightMode', 'pub enum WhiteBalanceMode', 'pub fn decode_file('):
 if marker not in s:sys.exit(f'AVBRUTT: Forventet RAW-API mangler: {marker}')
addition='''
// v4.7C-7: manual opt-in benchmark. Production defaults are untouched.
#[cfg(test)]
mod v47c7_raw_comparison {
    use super::*;
    use std::time::Instant;

    #[test]
    #[ignore = "Requires KORNROM_TEST_RAW pointing to a disposable RAW test image"]
    fn compare_demosaic_highlights_whitebalance() {
        let path = std::env::var_os("KORNROM_TEST_RAW")
            .map(PathBuf::from).expect("Set KORNROM_TEST_RAW to a RAW test file");
        assert!(path.is_file(), "Test RAW file not found: {}", path.display());
        let configs = [
            ("AHD camera off", Demosaic::Ahd, HighlightMode::Off, WhiteBalanceMode::Camera),
            ("DCB camera off", Demosaic::Dcb, HighlightMode::Off, WhiteBalanceMode::Camera),
            ("AHD camera blend", Demosaic::Ahd, HighlightMode::Blend, WhiteBalanceMode::Camera),
            ("AHD auto off", Demosaic::Ahd, HighlightMode::Off, WhiteBalanceMode::Auto),
        ];
        let mut baseline: Option<Vec<u16>> = None;
        for (label, demosaic, highlight, white_balance) in configs {
            let options = DecodeOptions { half_size: false, demosaic, highlight, white_balance };
            let start = Instant::now();
            let image = decode_file(&path, &options).expect("RAW decode failed");
            let elapsed = start.elapsed().as_millis();
            let diff = if let Some(reference) = &baseline {
                assert_eq!(reference.len(), image.data.len(), "Different output dimensions");
                let changed = reference.iter().zip(&image.data).filter(|(a,b)| a != b).count();
                let max_diff = reference.iter().zip(&image.data)
                    .map(|(a,b)| a.abs_diff(*b)).max().unwrap_or(0);
                format!("changed_channels={changed} max_channel_delta={max_diff}")
            } else { baseline = Some(image.data.clone()); "baseline".to_string() };
            println!("KR_RAW_COMPARE_V47C7 config={label:?} ms={elapsed} dims={}x{} {diff}", image.width, image.height);
        }
    }
}
'''
backup=p.with_name(p.name+'.for-v47c7')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(s+'\n'+addition,encoding='utf-8')
print('Lagt til ignorert RAW-sammenligningstest i src-tauri/src/raw/mod.rs')
