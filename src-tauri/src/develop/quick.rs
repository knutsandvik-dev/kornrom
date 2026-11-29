//! Rask plassholder for RAW-filer: kameraets innebygde JPEG, uten å dekode RAW-dataene.
//! Vises mens den ekte, lineære forhåndsvisningen lages. Brukes ALDRI til redigering.
//!
//! Binærformat (little-endian):
//!   0..4   «KRQ1»
//!   4..8   LibRaw-flip (u32): 0 = ingen, 3 = 180°, 5 = 90° mot klokka, 6 = 90° med klokka
//!   8..16  reservert (0)
//!   16..   JPEG-data (ikke rotert – frontend roterer etter flip)

use std::path::Path;

use image::codecs::jpeg::JpegEncoder;
use image::ExtendedColorType;

use crate::raw::{self, EmbeddedPreview};

pub const QUICK_MAGIC: &[u8; 4] = b"KRQ1";
pub const QUICK_HEADER_LEN: usize = 16;

pub fn pack(flip: u32, jpeg: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(QUICK_HEADER_LEN + jpeg.len());
    out.extend_from_slice(QUICK_MAGIC);
    out.extend_from_slice(&flip.to_le_bytes());
    out.extend_from_slice(&[0u8; 8]);
    out.extend_from_slice(jpeg);
    out
}

/// Innebygd forhåndsvisning pakket for frontend. `None` hvis filen ikke har en brukbar.
pub fn build(path: &Path) -> Result<Option<Vec<u8>>, String> {
    let preview = raw::extract_preview(path).map_err(|e| e.to_string())?;
    let jpeg = match preview.preview {
        Some(EmbeddedPreview::Jpeg(bytes)) => bytes,
        Some(EmbeddedPreview::Rgb8 { width, height, data }) => {
            let mut out = Vec::new();
            JpegEncoder::new_with_quality(&mut out, 85)
                .encode(&data, width, height, ExtendedColorType::Rgb8)
                .map_err(|e| format!("Kunne ikke kode forhåndsvisning: {e}"))?;
            out
        }
        None => return Ok(None),
    };
    if !jpeg.starts_with(&[0xFF, 0xD8]) {
        return Ok(None);
    }
    let flip = match preview.metadata.flip {
        f @ (3 | 5 | 6) => f as u32,
        _ => 0,
    };
    Ok(Some(pack(flip, &jpeg)))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn header_layout() {
        let out = pack(6, &[0xFF, 0xD8, 0xFF, 0xD9]);
        assert_eq!(&out[0..4], b"KRQ1");
        assert_eq!(u32::from_le_bytes([out[4], out[5], out[6], out[7]]), 6);
        assert_eq!(&out[8..16], &[0u8; 8]);
        assert_eq!(&out[16..], &[0xFF, 0xD8, 0xFF, 0xD9]);
    }

    #[test]
    fn missing_file_is_error() {
        assert!(build(Path::new("finnes/ikke.cr3")).is_err());
    }
}
