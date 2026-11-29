//! HEIC/HEIF (trinn 16) – f.eks. bilder fra iPhone. Dekodes med libheif (systembibliotek).
//!
//! Foreløpig bare på Linux (Pop!_OS: `sudo apt install libheif-dev libheif-plugin-libde265`).
//! På andre plattformer regnes .heic ikke som et støttet format, så filene dukker ikke opp.
//! libheif bruker orienteringen i filen (irot/imir), så bildet kommer riktig vei.

use std::path::Path;

use image::DynamicImage;

pub const SUPPORTED: bool = cfg!(target_os = "linux");
pub const EXTENSIONS: &[&str] = &["heic", "heif", "hif"];

pub fn is_heif(path: &Path) -> bool {
    SUPPORTED
        && path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| EXTENSIONS.contains(&e.to_ascii_lowercase().as_str()))
}

#[cfg(target_os = "linux")]
pub fn decode(path: &Path) -> Result<DynamicImage, String> {
    use image::RgbImage;
    use libheif_rs::{ColorSpace, HeifContext, LibHeif, RgbChroma};

    let p = path.to_str().ok_or("Stien inneholder tegn som ikke støttes")?;
    let lib = LibHeif::new();
    let ctx = HeifContext::read_from_file(p).map_err(|e| format!("Kunne ikke lese HEIC: {e}"))?;
    let handle = ctx.primary_image_handle().map_err(|e| format!("HEIC uten bilde: {e}"))?;
    let img = lib
        .decode(&handle, ColorSpace::Rgb(RgbChroma::Rgb), None)
        .map_err(|e| format!("Kunne ikke dekode HEIC (mangler libheif-plugin-libde265?): {e}"))?;
    let planes = img.planes();
    let plane = planes.interleaved.ok_or("HEIC uten RGB-data")?;
    let (w, h) = (plane.width, plane.height);
    let row = w as usize * 3;
    let mut data = Vec::with_capacity(row * h as usize);
    for y in 0..h as usize {
        let start = y * plane.stride;
        let line = plane.data.get(start..start + row).ok_or("Avkortede HEIC-data")?;
        data.extend_from_slice(line);
    }
    RgbImage::from_raw(w, h, data)
        .map(DynamicImage::ImageRgb8)
        .ok_or_else(|| "Ugyldig HEIC-størrelse".to_string())
}

#[cfg(not(target_os = "linux"))]
pub fn decode(_path: &Path) -> Result<DynamicImage, String> {
    Err("HEIC støttes foreløpig bare på Linux".into())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognises_extensions() {
        assert_eq!(is_heif(Path::new("IMG_0001.HEIC")), SUPPORTED);
        assert_eq!(is_heif(Path::new("a.hif")), SUPPORTED);
        assert!(!is_heif(Path::new("a.jpg")));
        assert!(!is_heif(Path::new("heic")));
    }

    #[test]
    fn decodes_test_file_if_present() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("testbilder");
        let Some(file) = std::fs::read_dir(dir).ok().and_then(|d| {
            d.filter_map(Result::ok).map(|e| e.path()).find(|p| is_heif(p))
        }) else {
            eprintln!("HOPPET OVER: legg en .HEIC-fil i testbilder/");
            return;
        };
        let img = decode(&file).unwrap_or_else(|e| panic!("{}: {e}", file.display()));
        eprintln!("{} → {}×{}", file.display(), img.width(), img.height());
        assert!(img.width() > 100 && img.height() > 100);
    }
}
