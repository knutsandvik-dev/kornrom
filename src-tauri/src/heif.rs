//! HEIC/HEIF (trinn 16) – f.eks. bilder fra iPhone. Dekodes med libheif (systembibliotek).
//!
//! Foreløpig bare på Linux (Pop!_OS: `sudo apt install libheif-dev libheif-plugin-libde265`).
//! På andre plattformer regnes .heic ikke som et støttet format, så filene dukker ikke opp.
//! libheif bruker orienteringen i filen (irot/imir), så bildet kommer riktig vei.

use std::path::Path;

use image::DynamicImage;

pub const SUPPORTED: bool = cfg!(target_os = "linux");
pub const EXTENSIONS: &[&str] = &["heic", "heif", "hif"];
pub const MAX_HEIF_SIDE: u32 = 24_000;
pub const MAX_HEIF_PIXELS: u64 = 150_000_000;

pub fn validate_heif_dimensions(width: u32, height: u32) -> Result<(usize, usize), String> {
    if width == 0 || height == 0 {
        return Err("Ugyldig HEIC-størrelse".into());
    }
    if width > MAX_HEIF_SIDE || height > MAX_HEIF_SIDE {
        return Err(format!(
            "HEIC-bildet er for stort ({width}×{height}, maks {MAX_HEIF_SIDE} piksler per side)"
        ));
    }
    let total_pixels = u64::from(width)
        .checked_mul(u64::from(height))
        .ok_or_else(|| "HEIC-bildet er for stort".to_string())?;
    if total_pixels > MAX_HEIF_PIXELS {
        return Err(format!(
            "HEIC-bildet har for mange piksler ({total_pixels}, maks {MAX_HEIF_PIXELS})"
        ));
    }
    let w = usize::try_from(width).map_err(|_| "Ugyldig HEIC-størrelse".to_string())?;
    let h = usize::try_from(height).map_err(|_| "Ugyldig HEIC-størrelse".to_string())?;
    let row = w.checked_mul(3).ok_or_else(|| "HEIC-bildet er for stort".to_string())?;
    let capacity = row.checked_mul(h).ok_or_else(|| "HEIC-bildet er for stort".to_string())?;
    Ok((row, capacity))
}

fn copy_rgb_plane(width: u32, height: u32, stride: usize, plane_data: &[u8]) -> Result<Vec<u8>, String> {
    let (row, capacity) = validate_heif_dimensions(width, height)?;
    if stride < row {
        return Err("Avkortede HEIC-data".into());
    }
    let h = height as usize;
    let mut data = Vec::with_capacity(capacity);
    for y in 0..h {
        let start = y.checked_mul(stride).ok_or("Ugyldig HEIC-radavstand")?;
        let end = start.checked_add(row).ok_or("Ugyldig HEIC-radavstand")?;
        let line = plane_data.get(start..end).ok_or("Avkortede HEIC-data")?;
        data.extend_from_slice(line);
    }
    Ok(data)
}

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
    validate_heif_dimensions(handle.width(), handle.height())?;
    let img = lib
        .decode(&handle, ColorSpace::Rgb(RgbChroma::Rgb), None)
        .map_err(|e| format!("Kunne ikke dekode HEIC (mangler libheif-plugin-libde265?): {e}"))?;
    let planes = img.planes();
    let plane = planes.interleaved.ok_or("HEIC uten RGB-data")?;
    let (w, h) = (plane.width, plane.height);
    let data = copy_rgb_plane(w, h, plane.stride, plane.data)?;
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

    #[test]
    fn enforces_heif_dimension_pixel_and_overflow_bounds() {
        // Zero dimensions rejected
        assert!(validate_heif_dimensions(0, 100).is_err());
        assert!(validate_heif_dimensions(100, 0).is_err());

        // Exact max side & exact max total pixels (24_000 * 6_250 = 150_000_000) accepted
        let (row, cap) = validate_heif_dimensions(24_000, 6_250).expect("exact bounds valid");
        assert_eq!(row, 72_000);
        assert_eq!(cap, 150_000_000 * 3);

        // Per-side > 24_000 rejected even when total pixels <= 150M
        assert!(validate_heif_dimensions(24_001, 100).is_err());
        assert!(validate_heif_dimensions(100, 24_001).is_err());

        // Total pixels > 150_000_000 rejected even when both sides <= 24_000
        assert!(validate_heif_dimensions(15_000, 10_001).is_err());
        assert!(validate_heif_dimensions(24_000, 24_000).is_err());

        // Extreme u32::MAX dimensions rejected safely via checked_mul without panic
        assert!(validate_heif_dimensions(u32::MAX, u32::MAX).is_err());

        // Plane extraction checks stride padding, truncation, and overflow safely
        let padded = vec![
            1, 2, 3, 4, 5, 6, 99, 99, // row 0 with 2 padding bytes
            7, 8, 9, 10, 11, 12, 99, 99, // row 1 with 2 padding bytes
        ];
        assert_eq!(
            copy_rgb_plane(2, 2, 8, &padded).unwrap(),
            vec![1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]
        );
        assert!(copy_rgb_plane(2, 2, 4, &padded).is_err());
        assert!(copy_rgb_plane(2, 2, usize::MAX, &padded).is_err());
        assert!(copy_rgb_plane(2, 2, 8, &padded[..10]).is_err());
    }
}
