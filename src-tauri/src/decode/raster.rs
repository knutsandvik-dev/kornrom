//! JPEG/PNG/TIFF/WebP → lineært RGB. Antar sRGB (innebygde ICC-profiler ignoreres i MVP).

use std::path::Path;
use std::sync::OnceLock;

use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageReader};
use rayon::prelude::*;

use super::{DecodeError, DecodeHints, Decoder, LinearImage};

pub struct RasterDecoder;

impl Decoder for RasterDecoder {
    fn decode(&self, path: &Path, _hints: &DecodeHints) -> Result<LinearImage, DecodeError> {
        if crate::heif::is_heif(path) {
            let img = crate::heif::decode(path).map_err(|e| DecodeError::Io(std::io::Error::other(e)))?;
            return Ok(to_linear(&img));
        }
        let mut decoder = ImageReader::open(path)?.with_guessed_format()?.into_decoder()?;
        let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
        let mut img = DynamicImage::from_decoder(decoder)?;
        img.apply_orientation(orientation);
        Ok(to_linear(&img))
    }
}

/// sRGB-kodet bilde → lineært lys. 8-bit og 16-bit bruker oppslagstabeller (raskt).
pub fn to_linear(img: &DynamicImage) -> LinearImage {
    let (width, height) = (img.width(), img.height());
    let color = img.color();
    let high_bit_depth = color.bytes_per_pixel() / color.channel_count().max(1) > 1;
    let data: Vec<f32> = if high_bit_depth {
        let lut = lut16();
        img.to_rgb16().into_raw().par_iter().map(|&v| lut[usize::from(v)]).collect()
    } else {
        let lut = lut8();
        img.to_rgb8().into_raw().par_iter().map(|&v| lut[usize::from(v)]).collect()
    };
    LinearImage { width, height, data }
}

pub fn srgb_to_linear(x: f32) -> f32 {
    if x <= 0.040_45 {
        x / 12.92
    } else {
        ((x + 0.055) / 1.055).powf(2.4)
    }
}

fn lut8() -> &'static [f32] {
    static LUT: OnceLock<Vec<f32>> = OnceLock::new();
    LUT.get_or_init(|| (0..=255u16).map(|i| srgb_to_linear(f32::from(i) / 255.0)).collect())
}

fn lut16() -> &'static [f32] {
    static LUT: OnceLock<Vec<f32>> = OnceLock::new();
    LUT.get_or_init(|| (0..=u16::MAX).map(|i| srgb_to_linear(f32::from(i) / 65_535.0)).collect())
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Rgb, RgbImage};

    #[test]
    fn linearizes_srgb_png() {
        let dir = std::env::temp_dir().join(format!("kornrom-raster-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("tmp");
        let path = dir.join("graa.png");
        RgbImage::from_pixel(4, 2, Rgb([188, 188, 188])).save(&path).expect("lagre");

        let img = RasterDecoder.decode(&path, &DecodeHints::default()).expect("dekode");
        assert_eq!((img.width, img.height), (4, 2));
        assert_eq!(img.data.len(), 4 * 2 * 3);
        // sRGB 188/255 ≈ 0,503 lineært
        assert!((img.data[0] - 0.503).abs() < 0.002, "fikk {}", img.data[0]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn transfer_function_endpoints() {
        assert_eq!(srgb_to_linear(0.0), 0.0);
        assert!((srgb_to_linear(1.0) - 1.0).abs() < 1e-6);
    }
}
