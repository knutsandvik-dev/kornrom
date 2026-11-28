//! Tester for LibRaw-wrapperen.
//!
//! Testen med ekte fil bruker `KORNROM_TEST_RAW=<sti>` eller første RAW-fil i `../testbilder/`.
//! Finnes ingen, hoppes den over (med melding) slik at CI uten testbilder ikke feiler.

use std::path::{Path, PathBuf};

use kornrom_lib::raw::{self, DecodeOptions, RawError};

const RAW_EXT: &[&str] = &["cr2", "cr3", "nef", "arw", "raf", "orf", "rw2", "dng", "pef", "srw", "nrw"];

fn find_test_raw() -> Option<PathBuf> {
    if let Ok(p) = std::env::var("KORNROM_TEST_RAW") {
        return Some(PathBuf::from(p));
    }
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("testbilder");
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir)
        .ok()?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| RAW_EXT.contains(&e.to_ascii_lowercase().as_str()))
        })
        .collect();
    files.sort();
    files.into_iter().next()
}

#[test]
fn libraw_version_is_available() {
    let v = raw::libraw_version();
    assert!(v.starts_with("0."), "uventet versjon: {v}");
}

#[test]
fn empty_buffer_is_rejected() {
    assert!(matches!(raw::decode_buffer(Vec::new(), &DecodeOptions::default()), Err(RawError::EmptyFile)));
}

#[test]
fn garbage_is_rejected_without_crash() {
    let garbage = vec![0x42u8; 4096];
    let result = raw::decode_buffer(garbage, &DecodeOptions::default());
    assert!(matches!(result, Err(RawError::LibRaw { .. })), "fikk {result:?}");
}

#[test]
fn missing_file_gives_io_error() {
    let result = raw::decode_file(Path::new("finnes/ikke.cr3"), &DecodeOptions::default());
    assert!(matches!(result, Err(RawError::Io { .. })));
}

#[test]
fn decodes_real_raw_file() {
    let Some(path) = find_test_raw() else {
        eprintln!("HOPPET OVER: legg en RAW-fil i testbilder/ eller sett KORNROM_TEST_RAW");
        return;
    };
    let options = DecodeOptions { half_size: true, ..Default::default() };
    let img = raw::decode_file(&path, &options).unwrap_or_else(|e| panic!("{}: {e}", path.display()));

    eprintln!("{} → {}×{} ({} {})", path.display(), img.width, img.height, img.metadata.make, img.metadata.model);
    assert!(img.width > 100 && img.height > 100);
    assert_eq!(img.data.len(), img.width as usize * img.height as usize * 3);
    assert!(!img.metadata.make.is_empty(), "kameramerke mangler");

    // Lineært bilde: ikke helt svart, og ikke helt utbrent.
    let mean = img.data.iter().map(|&v| f64::from(v)).sum::<f64>() / img.data.len() as f64;
    assert!(mean > 50.0 && mean < 60_000.0, "urimelig snittverdi {mean}");

    // Metadata alene skal gi samme kamera.
    let meta = raw::read_metadata(&path).expect("metadata");
    assert_eq!(meta.model, img.metadata.model);
}
