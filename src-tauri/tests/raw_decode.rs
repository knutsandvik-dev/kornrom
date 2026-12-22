//! Tester for LibRaw-wrapperen.
//!
//! Testene med ekte fil bruker `KORNROM_TEST_RAW=<sti>` eller første RAW-fil i `../testbilder/`.
//! Finnes ingen, hoppes de over (med melding) slik at CI uten testbilder ikke feiler.

use std::path::{Path, PathBuf};

use lumora_lib::formats::{kind_for_path, FileKind};
use lumora_lib::raw::{self, DecodeOptions, EmbeddedPreview, RawError};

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
fn missing_file_gives_error() {
    let result = raw::decode_file(Path::new("finnes/ikke.cr3"), &DecodeOptions::default());
    // decode_file åpner direkte via LibRaw (unngår dobbel RAM-kopi), så både Io og LibRaw er gyldige feil.
    assert!(matches!(result, Err(RawError::Io { .. } | RawError::LibRaw { .. })), "fikk {result:?}");
}

#[test]
fn missing_file_preview_is_error() {
    assert!(raw::extract_preview(Path::new("finnes/ikke.cr3")).is_err());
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

    let mean = img.data.iter().map(|&v| f64::from(v)).sum::<f64>() / img.data.len() as f64;
    assert!(mean > 50.0 && mean < 60_000.0, "urimelig snittverdi {mean}");

    let meta = raw::read_metadata(&path).expect("metadata");
    assert_eq!(meta.model, img.metadata.model);
}

#[test]
fn extracts_embedded_preview() {
    let Some(path) = find_test_raw() else {
        eprintln!("HOPPET OVER: ingen RAW-fil i testbilder/");
        return;
    };
    let p = raw::extract_preview(&path).unwrap_or_else(|e| panic!("{}: {e}", path.display()));
    match &p.preview {
        Some(EmbeddedPreview::Jpeg(bytes)) => {
            eprintln!("Innebygd JPEG: {} kB, flip {}", bytes.len() / 1024, p.metadata.flip);
            assert!(bytes.starts_with(&[0xFF, 0xD8]), "ikke en JPEG");
        }
        Some(EmbeddedPreview::Rgb8 { width, height, .. }) => {
            eprintln!("Innebygd bitmap: {width}×{height}");
        }
        None => eprintln!("Ingen innebygd forhåndsvisning – miniatyrer lages ved dekoding"),
    }
    eprintln!("Opptakstid (veggklokke): {:?}", p.metadata.timestamp);
}
