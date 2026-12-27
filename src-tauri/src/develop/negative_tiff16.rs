//! Kornrom negative v4.2, phase 1: reusable full-depth RGB16 negative processing.
//! This module does NOT connect to the UI yet. Keep the fast 8-bit preview unchanged.
use std::path::Path;
use tiff::encoder::{colortype, TiffEncoder};
use tiff::tags::Tag as TiffTag;

#[derive(Clone, Copy, Debug)]
pub struct NegativeParams {
    /// RGB film-base measured in 16-bit linear values, all > 0.
    pub film_base: [u16; 3],
    /// Per-channel black and white endpoints after inversion.
    pub black: [u16; 3],
    pub white: [u16; 3],
    /// Per-channel midtone adjustment, -1 to 1.
    pub midtones: [f32; 3],
}

impl Default for NegativeParams {
    fn default() -> Self {
        Self { film_base: [65535; 3], black: [0; 3], white: [65535; 3], midtones: [0.0; 3] }
    }
}

/// Converts linear 16-bit RGB negative data into linear 16-bit positive data.
/// This is an initial approximation; calibrated film-base/density processing follows.
pub fn convert_rgb16(input: &[u16], params: NegativeParams) -> Result<Vec<u16>, String> {
    if input.len() % 3 != 0 { return Err("RGB16 buffer length is not divisible by three".into()); }
    if params.film_base.contains(&0) { return Err("Film-base RGB values must be nonzero".into()); }
    if (0..3).any(|c| params.white[c] <= params.black[c]) {
        return Err("White endpoint must exceed black endpoint".into());
    }
    let mut output = Vec::with_capacity(input.len());
    for px in input.chunks_exact(3) {
        for c in 0..3 {
            let base = params.film_base[c] as f32;
            let negative = (px[c] as f32 / base).clamp(0.0, 1.0);
            let positive = 1.0 - negative;
            let black = params.black[c] as f32 / 65535.0;
            let white = params.white[c] as f32 / 65535.0;
            let normalized = ((positive - black) / (white - black)).clamp(0.0, 1.0);
            let mid = params.midtones[c].clamp(-1.0, 1.0);
            let corrected = normalized.powf(2.0_f32.powf(-mid));
            output.push((corrected * 65535.0).round() as u16);
        }
    }
    Ok(output)
}

/// Writes a new RGB16 TIFF; refuses to overwrite an existing file.
pub fn write_tiff16_new(path: &Path, width: u32, height: u32, rgb: &[u16]) -> Result<(), String> {
    let count = (width as usize).checked_mul(height as usize).and_then(|v| v.checked_mul(3))
        .ok_or("Image dimensions overflow")?;
    if width == 0 || height == 0 || rgb.len() != count { return Err("Invalid RGB16 image dimensions".into()); }
    if path.exists() { return Err("Output file already exists".into()); }
    let file = std::fs::OpenOptions::new().write(true).create_new(true).open(path)
        .map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                "Output file already exists".to_string()
            } else {
                format!("Cannot create TIFF: {e}")
            }
        })?;
    // Explicit writer + embedded sRGB ICC v2.1 profile (tag 34675), never overwrites existing file.
    let mut writer = std::io::BufWriter::new(file);
    let encode_res: Result<(), String> = (|| {
        let mut enc = TiffEncoder::new(&mut writer).map_err(|e| format!("TIFF encoding failed: {e}"))?;
        let mut img = enc.new_image::<colortype::RGB16>(width, height)
            .map_err(|e| format!("TIFF encoding failed: {e}"))?;
        let icc = crate::export::srgb_icc_profile();
        img.encoder()
            .write_tag(TiffTag::Unknown(34675), icc.as_slice())
            .map_err(|e| format!("TIFF ICC tag failed: {e}"))?;
        img.write_data(rgb).map_err(|e| format!("TIFF encoding failed: {e}"))
    })();
    if let Err(err) = encode_res {
        drop(writer);
        let _ = std::fs::remove_file(path);
        return Err(err);
    }
    let file = match writer.into_inner() {
        Ok(f) => f,
        Err(err) => {
            let _ = std::fs::remove_file(path);
            return Err(format!("TIFF flush failed: {}", err.error()));
        }
    };
    if let Err(err) = file.sync_all() {
        drop(file);
        let _ = std::fs::remove_file(path);
        return Err(format!("TIFF sync failed: {err}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn inversion_is_16bit() {
        let out = convert_rgb16(&[0, 32768, 65535], NegativeParams::default()).unwrap();
        assert_eq!(out[0], 65535);
        assert!((out[1] as i32 - 32767).abs() <= 1);
        assert_eq!(out[2], 0);
    }
    #[test]
    fn rejects_bad_input() {
        assert!(convert_rgb16(&[1, 2], NegativeParams::default()).is_err());
    }
}
