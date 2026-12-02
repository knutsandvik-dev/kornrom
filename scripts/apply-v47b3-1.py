#!/usr/bin/env python3
"""Add isolated Rust tests to actual negative TIFF pipeline, no production changes."""
from pathlib import Path
import shutil,sys
p=Path(__file__).resolve().parent.parent/'src-tauri/src/develop/negative_batch_tiff.rs'
try:s=p.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
if 'v47b3_rgb16_roundtrip' in s:
 print('Testene er allerede installert');sys.exit(0)
anchor='    #[test] fn converts_and_rotates() {'
if s.count(anchor)!=1:sys.exit('AVBRUTT: Fant ikke forventet testmodul. Ingen endring.')
addition='''    // v4.7B-3: test the real process_rgb and 16-bit TIFF writer with synthetic data.
    fn v47b3_item() -> NegativeBatchItem {
        NegativeBatchItem { file_id: 1, film_base: [255; 3], rgb_midtones: [0.0; 3],
            exposure: 0.0, gamma: 1.0, auto_balance: 0.0, quarter_turns: 0,
            mirror_x: false, mirror_y: false, straighten: 0.0, crop: None }
    }

    #[test]
    fn v47b3_rgb16_roundtrip() {
        // Test actual 16-bit TIFF encoding and decoding without any camera files.
        let item = v47b3_item();
        let pixels: Vec<u16> = vec![0, 32768, 65535, 65535, 32768, 0,
                                    10000, 20000, 30000, 40000, 50000, 60000];
        let (w, h, rgb) = process_rgb(&pixels, 2, 2, &item).unwrap();
        assert_eq!((w, h, rgb.len()), (2, 2, 12));
        let name = format!("kornrom-v47b3-{}-{}.tiff", std::process::id(),
                           std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
        let path = std::env::temp_dir().join(name);
        super::negative_tiff16::write_tiff16_new(&path, w, h, rgb.clone()).unwrap();
        let decoded = image::open(&path).unwrap().to_rgb16();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(decoded.dimensions(), (w, h));
        assert_eq!(decoded.into_raw(), rgb);
    }

    #[test]
    fn v47b3_invalid_buffer_rejected() {
        let item = v47b3_item();
        assert!(process_rgb(&[0, 1, 2], 2, 2, &item).is_err());
        assert!(process_rgb(&[], u32::MAX, u32::MAX, &item).is_err());
    }

    #[test]
    fn v47b3_geometry_preserves_16bit() {
        let mut item = v47b3_item();
        item.quarter_turns = 1;
        item.mirror_x = true;
        item.crop = Some(CropRect { x: 0.0, y: 0.0, w: 1.0, h: 0.5 });
        let (w, h, rgb) = process_rgb(&[0, 20000, 50000, 65535, 30000, 10000,
                                        5000, 10000, 20000, 40000, 50000, 60000], 2, 2, &item).unwrap();
        assert_eq!((w, h), (2, 1));
        assert_eq!(rgb.len(), 6);
    }

'''
s=s.replace(anchor,addition+anchor,1)
backup=p.with_name(p.name+'.for-v47b3-1')
if not backup.exists():shutil.copy2(p,backup)
p.write_text(s,encoding='utf-8')
print('Lagt til 3 Rust-integrasjonstester i negative_batch_tiff.rs')
