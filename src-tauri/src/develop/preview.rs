//! Forhåndsvisning for redigering: dekod → lineært RGB → nedskalering (i lineært lys) →
//! RGBA half-float. Sendes binært til frontend og lastes som `RGBA16F`-tekstur.
//!
//! Binærformat (little-endian):
//!   0..4   «KRP1»
//!   4..8   bredde (u32)
//!   8..12  høyde (u32)
//!   12..16 flagg (u32): bit 0 = kilden er RAW (scene-lineær – får filmisk grunnkurve)
//!   16..   bredde × høyde × RGBA f16 (8 byte per piksel), rad for rad ovenfra

use std::collections::VecDeque;
use std::path::Path;
use std::sync::{Arc, Mutex};

use half::f16;
use rayon::prelude::*;

use crate::decode::{self, DecodeError, DecodeHints, LinearImage};
use crate::formats::FileKind;

pub const DEFAULT_PREVIEW_SIZE: u32 = 2560;
pub const MIN_PREVIEW_SIZE: u32 = 256;
pub const MAX_PREVIEW_SIZE: u32 = 4096;
pub const HEADER_LEN: usize = 16;
pub const MAGIC: &[u8; 4] = b"KRP1";
/// Flagg: kilden er en RAW-fil.
pub const FLAG_RAW: u32 = 1;
/// Antall ferdige forhåndsvisninger som holdes i minnet (rask veksling mellom bilder).
const CACHE_ENTRIES: usize = 8;

pub fn clamp_size(requested: Option<u32>) -> u32 {
    requested.unwrap_or(DEFAULT_PREVIEW_SIZE).clamp(MIN_PREVIEW_SIZE, MAX_PREVIEW_SIZE)
}

/// Dekoder et bilde og lager ferdig binær forhåndsvisning (lengste side ≤ `max`).
pub fn build_preview(path: &Path, kind: FileKind, max: u32) -> Result<Vec<u8>, DecodeError> {
    build_preview_with_raw(path, kind, max, 0, 0, 0)
}
pub fn build_preview_with_raw(
    path: &Path,
    kind: FileKind,
    max: u32,
    raw_highlight: i32,
    raw_white_balance: i32,
    raw_output_color: i32,
) -> Result<Vec<u8>, DecodeError> {
    let img = decode::decode(
        path,
        kind,
        &DecodeHints {
            target_long_side: Some(max),
            raw_highlight,
            raw_white_balance,
            raw_output_color,
        },
    )?;
    let small = downscale(img, max)?;
    let flags = if kind == FileKind::Raw { FLAG_RAW } else { 0 };
    Ok(encode_rgba16f(&small, flags))
}

/// Arealmiddel-nedskalering i lineært lys (riktig fargeblanding, ingen aliasing).
/// Returnerer bildet uendret hvis det allerede er lite nok.
pub fn downscale(src: LinearImage, max: u32) -> Result<LinearImage, DecodeError> {
    if !src.is_valid() || max == 0 {
        return Err(DecodeError::InvalidSize);
    }
    let (w, h) = (src.width as usize, src.height as usize);
    let long = w.max(h);
    if long <= max as usize {
        return Ok(src);
    }
    let scale = f64::from(max) / long as f64;
    let ow = ((w as f64 * scale).round() as usize).clamp(1, max as usize);
    let oh = ((h as f64 * scale).round() as usize).clamp(1, max as usize);
    let sx = w as f64 / ow as f64;
    let sy = h as f64 / oh as f64;
    let data = &src.data;

    let mut out = vec![0f32; ow * oh * 3];
    out.par_chunks_mut(ow * 3).enumerate().for_each(|(oy, row)| {
        let (y0, y1) = span(oy, sy, h);
        for ox in 0..ow {
            let (x0, x1) = span(ox, sx, w);
            let mut acc = [0f32; 3];
            for y in y0..y1 {
                let line = &data[(y * w + x0) * 3..(y * w + x1) * 3];
                for px in line.chunks_exact(3) {
                    acc[0] += px[0];
                    acc[1] += px[1];
                    acc[2] += px[2];
                }
            }
            let n = ((y1 - y0) * (x1 - x0)) as f32;
            let dst = &mut row[ox * 3..ox * 3 + 3];
            dst[0] = acc[0] / n;
            dst[1] = acc[1] / n;
            dst[2] = acc[2] / n;
        }
    });
    Ok(LinearImage { width: ow as u32, height: oh as u32, data: out })
}

/// Kildeintervall [a, b) for utpiksel `i` ved skalering `step` (≥ 1).
fn span(i: usize, step: f64, limit: usize) -> (usize, usize) {
    let a = ((i as f64 * step).floor() as usize).min(limit - 1);
    let b = (((i + 1) as f64 * step).floor() as usize).clamp(a + 1, limit);
    (a, b)
}

pub fn encode_rgba16f(img: &LinearImage, flags: u32) -> Vec<u8> {
    let pixels = img.width as usize * img.height as usize;
    let mut out = vec![0u8; HEADER_LEN + pixels * 8];
    out[0..4].copy_from_slice(MAGIC);
    out[4..8].copy_from_slice(&img.width.to_le_bytes());
    out[8..12].copy_from_slice(&img.height.to_le_bytes());
    out[12..16].copy_from_slice(&flags.to_le_bytes());

    let alpha = f16::ONE.to_le_bytes();
    out[HEADER_LEN..]
        .par_chunks_mut(8)
        .zip(img.data.par_chunks(3))
        .for_each(|(dst, px)| {
            for c in 0..3 {
                dst[c * 2..c * 2 + 2].copy_from_slice(&f16::from_f32(sanitize(px[c])).to_le_bytes());
            }
            dst[6..8].copy_from_slice(&alpha);
        });
    out
}

/// f16 tåler maks 65504; negative verdier og NaN gir bare problemer i shaderne.
fn sanitize(v: f32) -> f32 {
    if v.is_finite() {
        v.clamp(0.0, 65_504.0)
    } else {
        0.0
    }
}

// ---------- Minnecache ----------

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PreviewKey {
    pub file_id: i64,
    pub size: i64,
    pub mtime: i64,
    pub max: u32,
    pub raw_highlight: i32,
    pub raw_white_balance: i32,
    pub raw_output_color: i32,
}

#[derive(Default)]
pub struct PreviewCache {
    entries: Mutex<VecDeque<(PreviewKey, Arc<Vec<u8>>)>>,
}

impl PreviewCache {
    pub fn get(&self, key: &PreviewKey) -> Option<Arc<Vec<u8>>> {
        let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        let index = entries.iter().position(|(k, _)| k == key)?;
        let entry = entries.remove(index)?;
        let bytes = Arc::clone(&entry.1);
        entries.push_front(entry);
        Some(bytes)
    }

    pub fn put(&self, key: PreviewKey, bytes: Arc<Vec<u8>>) {
        let mut entries = self.entries.lock().unwrap_or_else(|p| p.into_inner());
        entries.retain(|(k, _)| k.file_id != key.file_id);
        entries.push_front((key, bytes));
        entries.truncate(CACHE_ENTRIES);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn downscale_averages_in_linear_light() {
        // 4×2: venstre halvdel svart, høyre halvdel hvit → 2×1: [0, 1]
        let mut data = Vec::new();
        for _ in 0..2 {
            data.extend_from_slice(&[0.0; 6]);
            data.extend_from_slice(&[1.0; 6]);
        }
        let img = LinearImage { width: 4, height: 2, data };
        let small = downscale(img, 2).expect("skaler");
        assert_eq!((small.width, small.height), (2, 1));
        assert_eq!(small.data, vec![0.0, 0.0, 0.0, 1.0, 1.0, 1.0]);
    }

    #[test]
    fn small_images_are_untouched() {
        let img = LinearImage { width: 3, height: 2, data: vec![0.5; 18] };
        let same = downscale(img, 100).expect("skaler");
        assert_eq!((same.width, same.height), (3, 2));
    }

    #[test]
    fn odd_sizes_keep_aspect() {
        let img = LinearImage { width: 6000, height: 4000, data: vec![0.25; 6000 * 4000 * 3] };
        let small = downscale(img, 2560).expect("skaler");
        assert_eq!((small.width, small.height), (2560, 1707));
        assert!(small.data.iter().all(|&v| (v - 0.25).abs() < 1e-6));
    }

    #[test]
    fn rgba16f_encoding() {
        let img = LinearImage { width: 1, height: 1, data: vec![0.5, 1.0, -3.0] };
        let bytes = encode_rgba16f(&img, FLAG_RAW);
        assert_eq!(&bytes[0..4], b"KRP1");
        assert_eq!(u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]), 1);
        assert_eq!(bytes.len(), HEADER_LEN + 8);
        assert_eq!(u32::from_le_bytes([bytes[12], bytes[13], bytes[14], bytes[15]]), FLAG_RAW);
        assert_eq!(&bytes[16..18], &[0x00, 0x38]); // 0,5
        assert_eq!(&bytes[18..20], &[0x00, 0x3C]); // 1,0
        assert_eq!(&bytes[20..22], &[0x00, 0x00]); // negativ → 0
        assert_eq!(&bytes[22..24], &[0x00, 0x3C]); // alfa 1,0
    }

    #[test]
    fn cache_keeps_latest() {
        let cache = PreviewCache::default();
        let key = |id| PreviewKey { file_id: id, size: 1, mtime: 1, max: 2560, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 };
        for id in 0..(CACHE_ENTRIES as i64 + 2) {
            cache.put(key(id), Arc::new(vec![id as u8]));
        }
        assert!(cache.get(&key(0)).is_none(), "eldste skal være kastet ut");
        assert_eq!(cache.get(&key(CACHE_ENTRIES as i64 + 1)).as_deref(), Some(&vec![(CACHE_ENTRIES + 1) as u8]));
        let changed = PreviewKey { mtime: 2, ..key(CACHE_ENTRIES as i64 + 1) };
        assert!(cache.get(&changed).is_none(), "endret fil skal ikke treffe cache");
    }

    #[test]
    fn preview_key_distinguishes_raw_output_color() {
        let srgb = PreviewKey { file_id: 42, size: 100, mtime: 200, max: 2560, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 };
        let rec2020 = PreviewKey { raw_output_color: 1, ..srgb };
        assert_eq!(srgb, PreviewKey { raw_output_color: 0, ..srgb });
        assert_ne!(srgb, rec2020);

        let cache = PreviewCache::default();
        cache.put(srgb, Arc::new(vec![1, 2, 3]));
        assert!(cache.get(&srgb).is_some());
        assert!(cache.get(&rec2020).is_none(), "Rec2020 key must not collide with Srgb entry");
    }
}

/// Største lengste side ved eksport (begrenses i tillegg av GPU-ens maks teksturstørrelse).
pub const MAX_EXPORT_SIZE: u32 = 16_384;

pub fn clamp_export_size(requested: Option<u32>) -> u32 {
    requested.unwrap_or(MAX_EXPORT_SIZE).clamp(MIN_PREVIEW_SIZE, MAX_EXPORT_SIZE)
}
