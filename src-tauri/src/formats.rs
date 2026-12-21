//! Sentral liste over støttede filformater.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

/// RAW-formater (dekodes med LibRaw).
pub const RAW_EXTENSIONS: &[&str] = &[
    "cr2", "cr3", "crw", "nef", "nrw", "arw", "srf", "sr2", "raf", "orf", "rw2", "rwl", "dng",
    "pef", "srw", "3fr", "fff", "iiq", "erf", "mef", "mos", "kdc", "dcr", "x3f",
];

/// Vanlige rasterformater (dekodes med `image`-craten; HEIC/HEIF via `libheif` på Linux).
pub const RASTER_EXTENSIONS: &[&str] = &["jpg", "jpeg", "png", "tif", "tiff", "webp"];

/// Filendelse for redigerings-sidecar: `IMG_1234.CR3.kornrom.json`.
pub const SIDECAR_SUFFIX: &str = ".kornrom.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileKind {
    Raw,
    Raster,
}

pub fn ext_lower(path: &Path) -> Option<String> {
    path.extension()?.to_str().map(str::to_ascii_lowercase)
}

pub fn kind_for_ext(ext: &str) -> Option<FileKind> {
    // Trinn 16: HEIC behandles som rasterbilde (dekodes med libheif).
    if crate::heif::SUPPORTED && crate::heif::EXTENSIONS.contains(&ext) {
        return Some(FileKind::Raster);
    }
    if RAW_EXTENSIONS.contains(&ext) {
        Some(FileKind::Raw)
    } else if RASTER_EXTENSIONS.contains(&ext) {
        Some(FileKind::Raster)
    } else {
        None
    }
}

pub fn kind_for_path(path: &Path) -> Option<FileKind> {
    kind_for_ext(&ext_lower(path)?)
}

pub fn sidecar_path(image: &Path) -> PathBuf {
    let mut s: OsString = image.as_os_str().to_owned();
    s.push(SIDECAR_SUFFIX);
    PathBuf::from(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn kinds() {
        assert_eq!(kind_for_path(Path::new("a/IMG_1.CR3")), Some(FileKind::Raw));
        assert_eq!(kind_for_path(Path::new("b.JPG")), Some(FileKind::Raster));
        assert_eq!(kind_for_path(Path::new("c.cr3.kornrom.json")), None);
        assert_eq!(kind_for_path(Path::new("uten_endelse")), None);
    }

    #[test]
    fn sidecar() {
        assert_eq!(sidecar_path(Path::new("x/IMG.NEF")), PathBuf::from("x/IMG.NEF.kornrom.json"));
    }
}
