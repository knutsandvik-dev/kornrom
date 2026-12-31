//! JPEG/PNG/TIFF/WebP → lineært RGB. Bruker innebygd ICC TRC-gamma (f.eks. 16-bit gråtone/lineær skann) når tilgjengelig, ellers sRGB.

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
        let icc_gamma = decoder
            .icc_profile()
            .ok()
            .flatten()
            .and_then(|icc| parse_icc_trc_gamma(&icc));
        let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
        let mut img = DynamicImage::from_decoder(decoder)?;
        img.apply_orientation(orientation);
        Ok(to_linear_with_gamma(&img, icc_gamma))
    }
}

/// Leser ren potens-gamma (`kTRC` eller `gTRC`) fra innebygd ICC-profil (støtter linear `1.0` og gråtone `1.8`).
/// Returnerer `None` for standard sRGB/parametriske kurver så hurtig sRGB-LUT beholdes.
pub fn parse_icc_trc_gamma(icc: &[u8]) -> Option<f32> {
    if icc.len() < 132 {
        return None;
    }
    let tag_count = u32::from_be_bytes(icc[128..132].try_into().ok()?) as usize;
    if tag_count == 0 || tag_count > 128 {
        return None;
    }
    let mut trc_slice: Option<&[u8]> = None;
    for target in [b"kTRC", b"gTRC"] {
        for i in 0..tag_count {
            let off = 132 + i * 12;
            if off + 12 > icc.len() {
                break;
            }
            if &icc[off..off + 4] == target {
                let t_off = u32::from_be_bytes(icc[off + 4..off + 8].try_into().ok()?) as usize;
                let t_sz = u32::from_be_bytes(icc[off + 8..off + 12].try_into().ok()?) as usize;
                if t_off + t_sz <= icc.len() && t_sz >= 12 {
                    trc_slice = Some(&icc[t_off..t_off + t_sz]);
                }
                break;
            }
        }
        if trc_slice.is_some() {
            break;
        }
    }
    let tag = trc_slice?;
    match &tag[0..4] {
        b"curv" => {
            let n = u32::from_be_bytes(tag[8..12].try_into().ok()?) as usize;
            if n == 0 {
                return Some(1.0);
            }
            if n == 1 && tag.len() >= 14 {
                let fixed = u16::from_be_bytes(tag[12..14].try_into().ok()?);
                let g = f32::from(fixed) / 256.0;
                return (0.5..=4.0).contains(&g).then_some(g);
            }
            if n >= 16 && tag.len() >= 12 + n * 2 {
                // Estimer effektiv gamma ved midtpunktet for tabell-baserte gråtone-/skannerprofiler.
                let mid_idx = n / 2;
                let mid_u16 = u16::from_be_bytes(tag[12 + mid_idx * 2..14 + mid_idx * 2].try_into().ok()?);
                let x = (mid_idx as f32) / ((n - 1) as f32);
                let y = f32::from(mid_u16) / 65_535.0;
                if y > 0.01 && y < 0.99 && x > 0.1 && x < 0.9 {
                    let g = y.ln() / x.ln();
                    // Ikke overstyr hvis kurven i praksis er sRGB (~2.22).
                    if (g - 2.22).abs() > 0.08 && (0.5..=4.0).contains(&g) {
                        return Some(g);
                    }
                }
            }
            None
        }
        b"para" if tag.len() >= 16 => {
            let func_type = u16::from_be_bytes(tag[8..10].try_into().ok()?);
            if func_type == 0 {
                let fixed = i32::from_be_bytes(tag[12..16].try_into().ok()?);
                let g = (fixed as f32) / 65_536.0;
                return (0.5..=4.0).contains(&g).then_some(g);
            }
            None
        }
        _ => None,
    }
}

/// sRGB-kodet bilde → lineært lys. 8-bit og 16-bit bruker oppslagstabeller (raskt).
pub fn to_linear(img: &DynamicImage) -> LinearImage {
    to_linear_with_gamma(img, None)
}

/// Konverterer til lineært lys med eksplisitt ICC potens-gamma (eller standard sRGB ved `None`).
pub fn to_linear_with_gamma(img: &DynamicImage, icc_gamma: Option<f32>) -> LinearImage {
    let (width, height) = (img.width(), img.height());
    let color = img.color();
    let high_bit_depth = color.bytes_per_pixel() / color.channel_count().max(1) > 1;
    let custom_gamma = icc_gamma.filter(|&g| (g - 2.22).abs() > 0.08);
    let data: Vec<f32> = if let Some(g) = custom_gamma {
        let linear_pass = (g - 1.0).abs() < 0.02;
        if high_bit_depth {
            let lut: Vec<f32> = (0..=u16::MAX)
                .map(|i| {
                    let x = f32::from(i) / 65_535.0;
                    if linear_pass { x } else { x.powf(g) }
                })
                .collect();
            img.to_rgb16().into_raw().par_iter().map(|&v| lut[usize::from(v)]).collect()
        } else {
            let lut: Vec<f32> = (0..=255u16)
                .map(|i| {
                    let x = f32::from(i) / 255.0;
                    if linear_pass { x } else { x.powf(g) }
                })
                .collect();
            img.to_rgb8().into_raw().par_iter().map(|&v| lut[usize::from(v)]).collect()
        }
    } else if high_bit_depth {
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

    fn make_test_icc_trc(sig: &[u8; 4], curv_payload: &[u8]) -> Vec<u8> {
        let mut icc = vec![0u8; 132 + 12];
        icc[128..132].copy_from_slice(&1u32.to_be_bytes());
        let tag_off = icc.len() as u32;
        let mut tag = Vec::new();
        tag.extend_from_slice(b"curv");
        tag.extend_from_slice(&[0u8; 4]);
        tag.extend_from_slice(curv_payload);
        icc[132..136].copy_from_slice(sig);
        icc[136..140].copy_from_slice(&tag_off.to_be_bytes());
        icc[140..144].copy_from_slice(&(tag.len() as u32).to_be_bytes());
        icc.extend_from_slice(&tag);
        icc
    }

    #[test]
    fn parses_icc_ktrc_gamma_and_linear_profiles() {
        let mut g18 = Vec::new();
        g18.extend_from_slice(&1u32.to_be_bytes());
        g18.extend_from_slice(&0x01CDu16.to_be_bytes()); // ~1.80078
        let icc18 = make_test_icc_trc(b"kTRC", &g18);
        let parsed = parse_icc_trc_gamma(&icc18).expect("gamma 1.8");
        assert!((parsed - 1.8).abs() < 0.01);

        let icc_lin = make_test_icc_trc(b"kTRC", &0u32.to_be_bytes());
        assert_eq!(parse_icc_trc_gamma(&icc_lin), Some(1.0));
    }
}
