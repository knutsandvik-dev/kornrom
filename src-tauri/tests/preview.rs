//! Forhåndsvisning av ekte RAW-fil fra `../testbilder/` (hoppes over hvis ingen finnes).

use std::path::{Path, PathBuf};
use std::time::Instant;

use kornrom_lib::develop::preview::{build_preview, HEADER_LEN};
use kornrom_lib::formats::{kind_for_path, FileKind};

fn find_test_raw() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("KORNROM_TEST_RAW") {
        return Some(PathBuf::from(p));
    }
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("testbilder");
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| kind_for_path(p) == Some(FileKind::Raw))
        .collect();
    files.sort();
    files.into_iter().next()
}

#[test]
fn raw_preview_has_expected_format() {
    let Some(path) = find_test_raw() else {
        eprintln!("HOPPET OVER: ingen RAW-fil i testbilder/");
        return;
    };
    let t0 = Instant::now();
    let bytes = build_preview(&path, FileKind::Raw, 2560).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    let w = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    let h = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]);
    eprintln!("{} → {w}×{h} på {} ms", path.display(), t0.elapsed().as_millis());
    assert_eq!(&bytes[0..4], b"KRP1");
    assert!(w.max(h) <= 2560 && w.min(h) > 100);
    assert_eq!(bytes.len(), HEADER_LEN + w as usize * h as usize * 8);
}
