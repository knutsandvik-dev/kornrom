//! NEGATIVLAB7A-RAW16-TEST: isolated KRP1 RGBA16F to RGB16 negative processing.
//! This does not read or write files and is not exposed to the application UI.
use half::f16;
use super::negative_tiff16::{convert_rgb16, NegativeParams};

#[derive(Debug, Default, PartialEq, Eq)]
pub struct DecodeStats {
    pub clipped_above_one: usize,
    pub invalid_components: usize,
}

/// Parse KRP1 preview bytes and convert f16 RGB to normalized u16.
/// Policy: negative/NaN/Inf -> 0; >1 -> 65535 with clipping counted.
/// This is a *test bridge*, not a final HDR-preserving RAW pipeline.
pub fn decode_krp1_rgb16(bytes: &[u8]) -> Result<(u32, u32, Vec<u16>, DecodeStats), String> {
    if bytes.len() < 16 || &bytes[0..4] != b"KRP1" { return Err("Invalid KRP1 header".into()); }
    let width = u32::from_le_bytes(bytes[4..8].try_into().unwrap());
    let height = u32::from_le_bytes(bytes[8..12].try_into().unwrap());
    let flags = u32::from_le_bytes(bytes[12..16].try_into().unwrap());
    if flags & 1 == 0 { return Err("KRP1 source is not RAW".into()); }
    let count = (width as usize).checked_mul(height as usize).ok_or("Dimensions overflow")?;
    let expected = count.checked_mul(8).and_then(|n| n.checked_add(16)).ok_or("Buffer size overflow")?;
    if count == 0 || expected != bytes.len() { return Err("Invalid KRP1 dimensions or length".into()); }
    let mut rgb = Vec::with_capacity(count * 3);
    let mut stats = DecodeStats::default();
    for pixel in bytes[16..].chunks_exact(8) {
        for c in 0..3 {
            let offset = c * 2;
            let bits = u16::from_le_bytes([pixel[offset], pixel[offset + 1]]);
            let value = f16::from_bits(bits).to_f32();
            if !value.is_finite() || value < 0.0 {
                stats.invalid_components += 1;
                rgb.push(0);
            } else {
                if value > 1.0 { stats.clipped_above_one += 1; }
                rgb.push((value.clamp(0.0, 1.0) * 65535.0).round() as u16);
            }
        }
    }
    Ok((width, height, rgb, stats))
}

/// Apply the existing 16-bit engine after KRP1 decoding.
pub fn convert_krp1_negative(bytes: &[u8], params: NegativeParams) -> Result<(u32, u32, Vec<u16>, DecodeStats), String> {
    let (w, h, rgb, stats) = decode_krp1_rgb16(bytes)?;
    let converted = convert_rgb16(&rgb, params)?;
    Ok((w, h, converted, stats))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn krp1(pixels: &[[f32; 4]], width: u32, height: u32, raw: bool) -> Vec<u8> {
        let mut bytes = b"KRP1".to_vec();
        bytes.extend_from_slice(&width.to_le_bytes());
        bytes.extend_from_slice(&height.to_le_bytes());
        bytes.extend_from_slice(&(if raw { 1u32 } else { 0u32 }).to_le_bytes());
        for px in pixels { for &v in px { bytes.extend_from_slice(&f16::from_f32(v).to_bits().to_le_bytes()); } }
        bytes
    }
    #[test]
    fn negative_raw16_channels_and_alpha() {
        let buf = krp1(&[[0.0, 0.5, 1.0, 0.25]], 1, 1, true);
        let (_, _, rgb, stats) = decode_krp1_rgb16(&buf).unwrap();
        assert_eq!(rgb[0], 0);
        assert!((rgb[1] as i32 - 32768).abs() <= 1);
        assert_eq!(rgb[2], 65535);
        assert_eq!(stats, DecodeStats::default());
    }
    #[test]
    fn negative_raw16_extremes_are_reported() {
        let buf = krp1(&[[1.5, -0.5, f32::NAN, 1.0]], 1, 1, true);
        let (_, _, rgb, stats) = decode_krp1_rgb16(&buf).unwrap();
        assert_eq!(rgb, [65535, 0, 0]);
        assert_eq!(stats.clipped_above_one, 1);
        assert_eq!(stats.invalid_components, 2);
    }
    #[test]
    fn negative_raw16_rejects_invalid_buffers() {
        assert!(decode_krp1_rgb16(b"invalid").is_err());
        assert!(decode_krp1_rgb16(&krp1(&[[0.5; 4]], 1, 1, false)).is_err());
        assert!(decode_krp1_rgb16(&krp1(&[[0.5; 4]], 2, 1, true)).is_err());
    }
    #[test]
    fn negative_raw16_uses_existing_engine() {
        let buf = krp1(&[[0.0, 0.5, 1.0, 1.0]], 1, 1, true);
        let (_, _, positive, _) = convert_krp1_negative(&buf, NegativeParams::default()).unwrap();
        assert_eq!(positive[0], 65535);
        assert!((positive[1] as i32 - 32767).abs() <= 1);
        assert_eq!(positive[2], 0);
    }
}