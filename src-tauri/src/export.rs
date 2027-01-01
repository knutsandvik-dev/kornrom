//! Eksport (trinn 7): tar imot ferdig rendrede piksler fra frontend (samme shadere som visningen),
//! koder JPEG eller TIFF og skriver til mappen brukeren har valgt – med EXIF fra originalen.
//!
//! Forespørselen er binær: `[u32 LE: JSON-lengde][JSON-hode][RGB-piksler]`.
//! Originalfiler skrives ALDRI til: målfilen får alltid et nytt, ledig navn
//! (`IMG_1234.jpg`, `IMG_1234-2.jpg` …) og skrives atomisk (midlertidig fil + rename).

use std::fs::{self, File};
use std::io::{BufReader, BufWriter, Cursor, Write};
use std::path::{Path, PathBuf};

use exif::{Field, In, Rational, Tag, Value};
use image::codecs::jpeg::JpegEncoder;
use image::codecs::png::PngEncoder;
use image::codecs::webp::WebPEncoder;
use image::ImageEncoder;
use image::ExtendedColorType;
use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request};
use tauri::State;
use tiff::encoder::{colortype, TiffEncoder};
use tiff::tags::Tag as TiffTag;

use crate::formats::FileKind;
use crate::library::{db, LibraryState};
use crate::raw;

pub const EXPORT_OPTIONS_KEY: &str = "export_options";
const MAX_HEADER_BYTES: usize = 16 * 1024;
const MAX_OPTIONS_BYTES: usize = 4 * 1024;
const MAX_JPEG_SIDE: u32 = 65_535;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ExportFormat {
    Jpeg,
    Tiff,
 Png,
 Webp,
 Avif,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportMeta {
    pub file_id: i64,
    pub dir: String,
    pub format: ExportFormat,
    #[serde(default = "default_quality")]
    pub quality: u8,
    pub width: u32,
    pub height: u32,
    pub bits: u8,
    #[serde(default)]
    pub strip_metadata: bool,
}

fn default_quality() -> u8 {
    92
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    pub path: String,
    pub file_name: String,
    pub bytes: u64,
    /// EXIF/metadata ble skrevet.
    pub exif: bool,
}

// ---------- Forespørsel ----------

pub fn parse_body(body: &[u8]) -> Result<(ExportMeta, &[u8]), String> {
    let (meta, offset) = parse_header(body)?;
    Ok((meta, &body[offset..]))
}

fn parse_header(body: &[u8]) -> Result<(ExportMeta, usize), String> {
    let len_bytes: [u8; 4] = body
        .get(0..4)
        .and_then(|b| b.try_into().ok())
        .ok_or("Tom eksportforespørsel")?;
    let len = u32::from_le_bytes(len_bytes) as usize;
    if len == 0 || len > MAX_HEADER_BYTES {
        return Err("Ugyldig eksporthode".into());
    }
    let end = 4usize.checked_add(len).ok_or("Ugyldig eksporthode")?;
    let json = body.get(4..end).ok_or("Avkortet eksportforespørsel")?;
    let meta: ExportMeta = serde_json::from_slice(json).map_err(|e| format!("Ugyldig eksporthode: {e}"))?;
    validate(&meta, body.len().saturating_sub(end))?;
    Ok((meta, end))
}

fn validate(meta: &ExportMeta, len: usize) -> Result<(), String> {
    if meta.width == 0 || meta.height == 0 {
        return Err("Bildet har ingen piksler".into());
    }
    let bytes_per_channel = match meta.bits {
        8 => 1usize,
        16 => 2,
        b => return Err(format!("{b} bit støttes ikke")),
    };
    if meta.format == ExportFormat::Avif && meta.bits != 8 {
  return Err("AVIF krever 8-bit RGB-kilde".into());
 }
 if meta.format == ExportFormat::Webp && meta.bits != 8 {
  return Err("WebP krever 8-bit RGB".into());
 }
 if meta.format == ExportFormat::Jpeg {
        if meta.bits != 8 {
            return Err("JPEG må være 8 bit".into());
        }
        if meta.width > MAX_JPEG_SIDE || meta.height > MAX_JPEG_SIDE {
            return Err("Bildet er for stort for JPEG (maks 65 535 px) – bruk TIFF".into());
        }
    }
    if !(1..=100).contains(&meta.quality) {
        return Err("Kvalitet må være 1–100".into());
    }
    let expected = (meta.width as usize)
        .checked_mul(meta.height as usize)
        .and_then(|n| n.checked_mul(3 * bytes_per_channel))
        .ok_or("Bildet er for stort")?;
    if len != expected {
        return Err(format!("Feil datamengde: {len} byte, forventet {expected}"));
    }
    Ok(())
}

// ---------- Metadata fra originalen ----------

/// Det vi tar med fra originalen. Orientering skrives alltid som 1 (pikslene er allerede rotert).
#[derive(Debug, Clone, Default, PartialEq)]
pub struct PhotoMeta {
    pub make: Option<String>,
    pub model: Option<String>,
    pub lens: Option<String>,
    pub iso: Option<u32>,
    pub exposure: Option<(u32, u32)>,
    pub f_number: Option<(u32, u32)>,
    pub focal: Option<(u32, u32)>,
    /// «ÅÅÅÅ:MM:DD TT:MM:SS» (kameraets lokale tid).
    pub datetime: Option<String>,
}

pub fn source_meta(path: &Path, kind: FileKind) -> PhotoMeta {
    match kind {
        FileKind::Raw => raw::read_metadata(path).map(|m| from_raw(&m)).unwrap_or_default(),
        FileKind::Raster => from_exif_file(path),
    }
}

/// Bare ASCII uten NUL (EXIF/TIFF-krav; tiff-craten godtar ikke annet).
fn ascii_only(s: &str) -> Option<String> {
    let t: String = s
        .trim()
        .chars()
        .filter(|c| *c != '\0')
        .map(|c| if c.is_ascii() && !c.is_ascii_control() { c } else { '?' })
        .collect();
    let t = t.trim().to_string();
    (!t.is_empty()).then_some(t)
}

fn tenths(v: f32) -> Option<(u32, u32)> {
    (v.is_finite() && v > 0.0).then(|| (((v * 10.0).round() as u32).max(1), 10))
}

pub fn exposure_rational(s: f32) -> Option<(u32, u32)> {
    if !(s.is_finite() && s > 0.0) {
        return None;
    }
    if s < 1.0 {
        Some((1, ((1.0 / s).round() as u32).max(1)))
    } else {
        Some(((s * 10.0).round() as u32, 10))
    }
}

fn from_raw(m: &raw::RawMetadata) -> PhotoMeta {
    PhotoMeta {
        make: ascii_only(&m.make),
        model: ascii_only(&m.model),
        lens: m.lens.as_deref().and_then(ascii_only),
        iso: m.iso.map(|v| v.round() as u32).filter(|v| *v > 0),
        exposure: m.shutter_s.and_then(exposure_rational),
        f_number: m.aperture.and_then(tenths),
        focal: m.focal_mm.and_then(tenths),
        datetime: m.timestamp.map(exif_datetime),
    }
}

fn from_exif_file(path: &Path) -> PhotoMeta {
    let Ok(file) = File::open(path) else { return PhotoMeta::default() };
    let mut reader = BufReader::new(file);
    let Ok(data) = exif::Reader::new().read_from_container(&mut reader) else {
        return PhotoMeta::default();
    };
    let ascii = |tag: Tag| -> Option<String> {
        match &data.get_field(tag, In::PRIMARY)?.value {
            Value::Ascii(v) => ascii_only(&String::from_utf8_lossy(v.first()?)),
            _ => None,
        }
    };
    let rational = |tag: Tag| -> Option<(u32, u32)> {
        match &data.get_field(tag, In::PRIMARY)?.value {
            Value::Rational(v) => v.first().map(|r| (r.num, r.denom)).filter(|(_, d)| *d != 0),
            _ => None,
        }
    };
    let iso = data
        .get_field(Tag::PhotographicSensitivity, In::PRIMARY)
        .and_then(|f| f.value.get_uint(0))
        .filter(|v| *v > 0);
    PhotoMeta {
        make: ascii(Tag::Make),
        model: ascii(Tag::Model),
        lens: ascii(Tag::LensModel),
        iso,
        exposure: rational(Tag::ExposureTime),
        f_number: rational(Tag::FNumber),
        focal: rational(Tag::FocalLength),
        datetime: ascii(Tag::DateTimeOriginal).or_else(|| ascii(Tag::DateTime)).filter(|s| s.len() >= 19),
    }
}

/// Dager siden 1970 → (år, måned, dag). Howard Hinnants `civil_from_days`.
pub fn unix_to_civil(secs: i64) -> (i64, i64, i64, i64, i64, i64) {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = (if z >= 0 { z } else { z - 146_096 }) / 146_097;
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    (y, m, d, rem / 3_600, rem % 3_600 / 60, rem % 60)
}

/// «Veggklokke»-sekunder (se `RawMetadata::timestamp`) → EXIF-dato.
pub fn exif_datetime(secs: i64) -> String {
    let (y, mo, d, h, mi, s) = unix_to_civil(secs);
    format!("{y:04}:{mo:02}:{d:02} {h:02}:{mi:02}:{s:02}")
}

/// Bygger en EXIF-blokk (TIFF-struktur) med kamera, eksponering og dato.
pub fn build_exif(m: &PhotoMeta) -> Result<Vec<u8>, exif::Error> {
    let ascii = |tag: Tag, s: &str| Field { tag, ifd_num: In::PRIMARY, value: Value::Ascii(vec![s.as_bytes().to_vec()]) };
    let rational = |tag: Tag, (num, denom): (u32, u32)| Field {
        tag,
        ifd_num: In::PRIMARY,
        value: Value::Rational(vec![Rational { num, denom }]),
    };
    let mut fields = vec![
        ascii(Tag::Software, "LUMORA"),
        Field { tag: Tag::Orientation, ifd_num: In::PRIMARY, value: Value::Short(vec![1]) },
    ];
    if let Some(v) = &m.make {
        fields.push(ascii(Tag::Make, v));
    }
    if let Some(v) = &m.model {
        fields.push(ascii(Tag::Model, v));
    }
    if let Some(v) = &m.datetime {
        fields.push(ascii(Tag::DateTime, v));
        fields.push(ascii(Tag::DateTimeOriginal, v));
    }
    if let Some(v) = m.exposure {
        fields.push(rational(Tag::ExposureTime, v));
    }
    if let Some(v) = m.f_number {
        fields.push(rational(Tag::FNumber, v));
    }
    if let Some(v) = m.focal {
        fields.push(rational(Tag::FocalLength, v));
    }
    if let Some(v) = m.iso {
        fields.push(Field {
            tag: Tag::PhotographicSensitivity,
            ifd_num: In::PRIMARY,
            value: Value::Short(vec![u16::try_from(v).unwrap_or(u16::MAX)]),
        });
    }
    if let Some(v) = &m.lens {
        fields.push(ascii(Tag::LensModel, v));
    }
    let mut writer = exif::experimental::Writer::new();
    for f in &fields {
        writer.push_field(f);
    }
    let mut buf = Cursor::new(Vec::new());
    writer.write(&mut buf, true)?;
    Ok(buf.into_inner())
}

/// Setter inn EXIF (APP1) etter SOI og eventuell JFIF (APP0). `None` hvis det ikke går.
pub fn insert_exif(jpeg: &[u8], tiff: &[u8]) -> Option<Vec<u8>> {
    if jpeg.len() < 4 || jpeg[0..2] != [0xFF, 0xD8] {
        return None;
    }
    let seg_len = 2 + 6 + tiff.len();
    if seg_len > 0xFFFF {
        return None;
    }
    let mut pos = 2;
    if jpeg.len() >= 6 && jpeg[2..4] == [0xFF, 0xE0] {
        pos = 4 + u16::from_be_bytes([jpeg[4], jpeg[5]]) as usize;
        if pos > jpeg.len() {
            return None;
        }
    }
    let mut out = Vec::with_capacity(jpeg.len() + seg_len + 2);
    out.extend_from_slice(&jpeg[..pos]);
    out.extend_from_slice(&[0xFF, 0xE1]);
    out.extend_from_slice(&(seg_len as u16).to_be_bytes());
    out.extend_from_slice(b"Exif\0\0");
    out.extend_from_slice(tiff);
    out.extend_from_slice(&jpeg[pos..]);
    Some(out)
}

const CRC32_TABLE: [u32; 256] = {
    let mut table = [0u32; 256];
    let mut i = 0usize;
    while i < 256 {
        let mut c = i as u32;
        let mut k = 0;
        while k < 8 {
            c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
            k += 1;
        }
        table[i] = c;
        i += 1;
    }
    table
};

/// Standard CRC-32 (IEEE 802.3) for PNG-chunks via 256-entry lookup table.
fn crc32(bytes: &[u8]) -> u32 {
    let mut crc = 0xFFFF_FFFFu32;
    for &b in bytes {
        let idx = ((crc ^ u32::from(b)) & 0xFF) as usize;
        crc = (crc >> 8) ^ CRC32_TABLE[idx];
    }
    !crc
}

/// Setter inn en standard PNG `eXIf`-chunk (rå TIFF-struktur) rett før `IEND`.
pub fn insert_exif_png(png: &[u8], tiff: &[u8]) -> Option<Vec<u8>> {
    const SIG: &[u8] = b"\x89PNG\r\n\x1a\n";
    if png.len() < SIG.len() + 12 || !png.starts_with(SIG) {
        return None;
    }
    // Finn IEND-chunkens startposisjon.
    let mut pos = SIG.len();
    let mut iend_pos = None;
    while pos + 12 <= png.len() {
        let len = u32::from_be_bytes([png[pos], png[pos + 1], png[pos + 2], png[pos + 3]]) as usize;
        let kind = &png[pos + 4..pos + 8];
        if kind == b"IEND" {
            iend_pos = Some(pos);
            break;
        }
        pos = pos.checked_add(12)?.checked_add(len)?;
    }
    let insert_at = iend_pos?;
    let exif_len = u32::try_from(tiff.len()).ok()?;
    let mut chunk = Vec::with_capacity(12 + tiff.len());
    chunk.extend_from_slice(&exif_len.to_be_bytes());
    chunk.extend_from_slice(b"eXIf");
    chunk.extend_from_slice(tiff);
    let crc = crc32(&chunk[4..]);
    chunk.extend_from_slice(&crc.to_be_bytes());

    let mut out = Vec::with_capacity(png.len() + chunk.len());
    out.extend_from_slice(&png[..insert_at]);
    out.extend_from_slice(&chunk);
    out.extend_from_slice(&png[insert_at..]);
    Some(out)
}

pub fn insert_icc_webp(webp: &[u8], icc: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    if webp.len() < 20 || &webp[0..4] != b"RIFF" || &webp[8..12] != b"WEBP" || icc.is_empty() {
        return None;
    }
    if width == 0 || height == 0 || width > (1 << 24) || height > (1 << 24) {
        return None;
    }
    let icc_len = u32::try_from(icc.len()).ok()?;
    let chunks = &webp[12..];
    let has_vp8x = chunks.len() >= 18
        && &chunks[0..4] == b"VP8X"
        && u32::from_le_bytes([chunks[4], chunks[5], chunks[6], chunks[7]]) == 10;

    if has_vp8x && (chunks[8] & 0x20) != 0 {
        return None;
    }

    let pad = icc.len() % 2;
    let mut out = Vec::with_capacity(12 + chunks.len() + 18 + 8 + icc.len() + pad);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&0u32.to_le_bytes()); // fylles inn nedenfor
    out.extend_from_slice(b"WEBP");

    let rest = if has_vp8x {
        let mut vp8x = chunks[..18].to_vec();
        vp8x[8] |= 0x20; // ICCP-flagg (bit 5: R|R|I|L|E|X|A|R)
        out.extend_from_slice(&vp8x);
        &chunks[18..]
    } else {
        out.extend_from_slice(b"VP8X");
        out.extend_from_slice(&10u32.to_le_bytes());
        out.extend_from_slice(&[0x20, 0, 0, 0]);
        let wm1 = (width - 1).to_le_bytes();
        let hm1 = (height - 1).to_le_bytes();
        out.extend_from_slice(&wm1[0..3]);
        out.extend_from_slice(&hm1[0..3]);
        chunks
    };

    // Per WebP RIFF-spesifikasjon må ICCP komme rett etter VP8X (før bildedata).
    out.extend_from_slice(b"ICCP");
    out.extend_from_slice(&icc_len.to_le_bytes());
    out.extend_from_slice(icc);
    if pad == 1 {
        out.push(0);
    }
    out.extend_from_slice(rest);

    let riff_size = u32::try_from(out.len() - 8).ok()?;
    out[4..8].copy_from_slice(&riff_size.to_le_bytes());
    Some(out)
}

/// Setter inn en standard RIFF/VP8X `EXIF`-chunk i en WebP-fil (rå TIFF-struktur).
pub fn insert_exif_webp(webp: &[u8], tiff: &[u8], width: u32, height: u32) -> Option<Vec<u8>> {
    if webp.len() < 20 || &webp[0..4] != b"RIFF" || &webp[8..12] != b"WEBP" {
        return None;
    }
    if width == 0 || height == 0 || width > (1 << 24) || height > (1 << 24) {
        return None;
    }
    let mut chunks = webp[12..].to_vec();
    let has_vp8x = chunks.len() >= 18 && &chunks[0..4] == b"VP8X";
    if has_vp8x {
        chunks[8] |= 0x08; // EXIF-flagg (bit 3)
    } else {
        let mut vp8x = Vec::with_capacity(18 + chunks.len());
        vp8x.extend_from_slice(b"VP8X");
        vp8x.extend_from_slice(&10u32.to_le_bytes());
        vp8x.extend_from_slice(&[0x08, 0, 0, 0]);
        let wm1 = (width - 1).to_le_bytes();
        let hm1 = (height - 1).to_le_bytes();
        vp8x.extend_from_slice(&wm1[0..3]);
        vp8x.extend_from_slice(&hm1[0..3]);
        vp8x.extend_from_slice(&chunks);
        chunks = vp8x;
    }
    let exif_len = u32::try_from(tiff.len()).ok()?;
    let mut out = Vec::with_capacity(12 + chunks.len() + 8 + tiff.len() + 1);
    out.extend_from_slice(b"RIFF");
    out.extend_from_slice(&0u32.to_le_bytes()); // fylles inn nedenfor
    out.extend_from_slice(b"WEBP");
    out.extend_from_slice(&chunks);
    out.extend_from_slice(b"EXIF");
    out.extend_from_slice(&exif_len.to_le_bytes());
    out.extend_from_slice(tiff);
    if tiff.len() % 2 == 1 {
        out.push(0);
    }
    let riff_size = u32::try_from(out.len() - 8).ok()?;
    out[4..8].copy_from_slice(&riff_size.to_le_bytes());
    Some(out)
}

/// Setter inn et `Exif`-element i ISOBMFF/AVIF (ISO/IEC 23008-12).
/// Bruker `exif_tiff_header_offset = 0` + rå TIFF-bytes. Returnerer `None` hvis boksen
/// ikke har forventet `meta` (`iinf`/`iloc`/`iref`)-struktur, slik at filen aldri skades.
pub fn insert_exif_avif(avif: &[u8], tiff: &[u8]) -> Option<Vec<u8>> {
    // Parse toppnivåbokser: finn `meta` og `mdat`.
    let mut pos = 0usize;
    let mut meta_range: Option<(usize, usize)> = None;
    let mut mdat_range: Option<(usize, usize)> = None;
    while pos + 8 <= avif.len() {
        let size = u32::from_be_bytes([avif[pos], avif[pos + 1], avif[pos + 2], avif[pos + 3]]) as usize;
        let kind = &avif[pos + 4..pos + 8];
        let end = if size == 0 {
            avif.len()
        } else if size == 1 {
            if pos + 16 > avif.len() {
                return None;
            }
            let ext = u64::from_be_bytes(avif[pos + 8..pos + 16].try_into().ok()?) as usize;
            pos.checked_add(ext)?
        } else {
            pos.checked_add(size)?
        };
        if end > avif.len() || end <= pos {
            return None;
        }
        if kind == b"meta" {
            meta_range = Some((pos, end));
        } else if kind == b"mdat" {
            mdat_range = Some((pos, end));
        }
        pos = end;
    }
    let (meta_start, meta_end) = meta_range?;
    let (mdat_start, mdat_end) = mdat_range?;
    // Bare støtte standard 4-byte lengde på meta/mdat før patching.
    if mdat_start < meta_end || meta_start + 12 > meta_end {
        return None;
    }
    let mdat_hdr_size = u32::from_be_bytes(avif[mdat_start..mdat_start + 4].try_into().ok()?) as usize;
    if mdat_hdr_size == 0 || mdat_hdr_size == 1 {
        return None;
    }

    // Parse sub-bokser i `meta` (hopp over 4-byte FullBox version/flags etter 8-byte header).
    let mut sub_pos = meta_start + 12;
    let mut sub_boxes: Vec<(&[u8], Vec<u8>)> = Vec::new();
    let mut primary_item_id: u16 = 1;
    let mut has_iref = false;
    let mut exif_item_id: u16 = 0;

    while sub_pos + 8 <= meta_end {
        let bsize = u32::from_be_bytes(avif[sub_pos..sub_pos + 4].try_into().ok()?) as usize;
        let bkind = &avif[sub_pos + 4..sub_pos + 8];
        let bend = sub_pos.checked_add(bsize)?;
        if bsize < 8 || bend > meta_end {
            return None;
        }
        let body = &avif[sub_pos + 8..bend];
        if bkind == b"pitm" && body.len() >= 6 {
            let ver = body[0];
            primary_item_id = if ver == 0 {
                u16::from_be_bytes([body[4], body[5]])
            } else if body.len() >= 8 {
                u32::from_be_bytes([body[4], body[5], body[6], body[7]]) as u16
            } else {
                1
            };
        }
        sub_boxes.push((bkind, avif[sub_pos..bend].to_vec()));
        sub_pos = bend;
    }

    // Hent neste ledige item_id fra `iinf` (støtt version 0 med 16-bit entry_count).
    let mut iinf_idx = None;
    let mut iloc_idx = None;
    let mut iref_idx = None;
    for (i, (k, raw)) in sub_boxes.iter().enumerate() {
        if *k == b"iinf" {
            iinf_idx = Some(i);
            let ver = *raw.get(8)?;
            if ver != 0 || raw.len() < 14 {
                return None;
            }
            let count = u16::from_be_bytes([raw[12], raw[13]]) as usize;
            let mut ep = 14usize;
            for _ in 0..count {
                let es = u32::from_be_bytes(raw.get(ep..ep + 4)?.try_into().ok()?) as usize;
                let e_end = ep.checked_add(es)?;
                if es < 16 || e_end > raw.len() {
                    return None;
                }
                let ever = raw[ep + 8];
                if ever == 2 {
                    let id = u16::from_be_bytes([raw[ep + 12], raw[ep + 13]]);
                    exif_item_id = exif_item_id.max(id);
                } else {
                    return None;
                }
                ep = e_end;
            }
        } else if *k == b"iloc" {
            iloc_idx = Some(i);
        } else if *k == b"iref" {
            has_iref = true;
            iref_idx = Some(i);
        }
    }
    let iinf_i = iinf_idx?;
    let iloc_i = iloc_idx?;
    exif_item_id = exif_item_id.checked_add(1)?;

    // 1. Legg til `infe` (version 2, type `Exif`) i `iinf`.
    let mut infe = Vec::with_capacity(21);
    infe.extend_from_slice(&21u32.to_be_bytes());
    infe.extend_from_slice(b"infe");
    infe.extend_from_slice(&[2, 0, 0, 0]); // version 2, flags 0
    infe.extend_from_slice(&exif_item_id.to_be_bytes());
    infe.extend_from_slice(&0u16.to_be_bytes()); // protection_index
    infe.extend_from_slice(b"Exif");
    infe.push(0); // null-terminated empty item_name
    let iinf = &mut sub_boxes[iinf_i].1;
    let old_count = u16::from_be_bytes([iinf[12], iinf[13]]);
    iinf[12..14].copy_from_slice(&(old_count.checked_add(1)?).to_be_bytes());
    iinf.extend_from_slice(&infe);
    let new_iinf_len = u32::try_from(iinf.len()).ok()?;
    iinf[0..4].copy_from_slice(&new_iinf_len.to_be_bytes());

    // 2. Legg til `cdsc`-referanse (`exif_item_id` beskriver `primary_item_id`) i `iref`.
    let mut cdsc = Vec::with_capacity(16);
    cdsc.extend_from_slice(&16u32.to_be_bytes());
    cdsc.extend_from_slice(b"cdsc");
    cdsc.extend_from_slice(&exif_item_id.to_be_bytes());
    cdsc.extend_from_slice(&1u16.to_be_bytes()); // reference_count
    cdsc.extend_from_slice(&primary_item_id.to_be_bytes());
    if let Some(ii) = iref_idx {
        let iref = &mut sub_boxes[ii].1;
        if *iref.get(8)? != 0 {
            return None;
        }
        iref.extend_from_slice(&cdsc);
        let new_len = u32::try_from(iref.len()).ok()?;
        iref[0..4].copy_from_slice(&new_len.to_be_bytes());
    } else {
        let mut iref = Vec::with_capacity(12 + cdsc.len());
        iref.extend_from_slice(&((12 + cdsc.len()) as u32).to_be_bytes());
        iref.extend_from_slice(b"iref");
        iref.extend_from_slice(&[0, 0, 0, 0]); // version 0
        iref.extend_from_slice(&cdsc);
        sub_boxes.push((b"iref", iref));
    }

    // 3. Bygg EXIF payload (`exif_tiff_header_offset = 0` + rå TIFF bytes).
    let mut exif_payload = Vec::with_capacity(4 + tiff.len());
    exif_payload.extend_from_slice(&0u32.to_be_bytes());
    exif_payload.extend_from_slice(tiff);
    let exif_payload_len = u32::try_from(exif_payload.len()).ok()?;

    // 4. Utvid `iloc` (støtt version 0, offset_size=4, length_size=4, base_offset_size=0 eller 4).
    let iloc_orig = sub_boxes[iloc_i].1.clone();
    let iloc_ver = *iloc_orig.get(8)?;
    if iloc_ver != 0 || iloc_orig.len() < 16 {
        return None;
    }
    let off_size = (iloc_orig[12] >> 4) as usize;
    let len_size = (iloc_orig[12] & 0x0F) as usize;
    let base_size = (iloc_orig[13] >> 4) as usize;
    if off_size != 4 || len_size != 4 || (base_size != 0 && base_size != 4) {
        return None;
    }
    let iloc_count = u16::from_be_bytes([iloc_orig[14], iloc_orig[15]]) as usize;
    // Beregn hvor mye `meta` vokser for å oppdatere alle absolutte offsets som peker inn i `mdat`!
    let iref_growth = if has_iref { cdsc.len() } else { 12 + cdsc.len() };
    let new_iloc_entry_len = 2 + 2 + base_size + 2 + off_size + len_size;
    let meta_growth = infe.len() + iref_growth + new_iloc_entry_len;
    let delta = u32::try_from(meta_growth).ok()?;

    let mut new_iloc = Vec::with_capacity(iloc_orig.len() + new_iloc_entry_len);
    new_iloc.extend_from_slice(&iloc_orig[..14]);
    new_iloc.extend_from_slice(&((iloc_count as u16).checked_add(1)?).to_be_bytes());

    let mut ip = 16usize;
    let old_mdat_payload_start = mdat_start + 8;
    for _ in 0..iloc_count {
        let item_id = u16::from_be_bytes(iloc_orig.get(ip..ip + 2)?.try_into().ok()?);
        let dref = u16::from_be_bytes(iloc_orig.get(ip + 2..ip + 4)?.try_into().ok()?);
        new_iloc.extend_from_slice(&item_id.to_be_bytes());
        new_iloc.extend_from_slice(&dref.to_be_bytes());
        ip += 4;
        if base_size == 4 {
            let mut base_off = u32::from_be_bytes(iloc_orig.get(ip..ip + 4)?.try_into().ok()?);
            if base_off >= old_mdat_payload_start as u32 {
                base_off = base_off.checked_add(delta)?;
            }
            new_iloc.extend_from_slice(&base_off.to_be_bytes());
            ip += 4;
        }
        let ext_count = u16::from_be_bytes(iloc_orig.get(ip..ip + 2)?.try_into().ok()?) as usize;
        new_iloc.extend_from_slice(&(ext_count as u16).to_be_bytes());
        ip += 2;
        for _ in 0..ext_count {
            let mut off = u32::from_be_bytes(iloc_orig.get(ip..ip + 4)?.try_into().ok()?);
            let elen = u32::from_be_bytes(iloc_orig.get(ip + 4..ip + 8)?.try_into().ok()?);
            if base_size == 0 && off >= old_mdat_payload_start as u32 {
                off = off.checked_add(delta)?;
            }
            new_iloc.extend_from_slice(&off.to_be_bytes());
            new_iloc.extend_from_slice(&elen.to_be_bytes());
            ip += 8;
        }
    }
    if ip != iloc_orig.len() {
        return None;
    }
    // Ny `iloc`-oppføring for EXIF på slutten av nye `mdat`.
    let new_exif_offset = u32::try_from(mdat_end.checked_add(meta_growth)?).ok()?;
    new_iloc.extend_from_slice(&exif_item_id.to_be_bytes());
    new_iloc.extend_from_slice(&0u16.to_be_bytes()); // data_reference_index = 0 (samme fil)
    if base_size == 4 {
        new_iloc.extend_from_slice(&0u32.to_be_bytes());
    }
    new_iloc.extend_from_slice(&1u16.to_be_bytes()); // extent_count = 1
    new_iloc.extend_from_slice(&new_exif_offset.to_be_bytes());
    new_iloc.extend_from_slice(&exif_payload_len.to_be_bytes());
    let new_iloc_len = u32::try_from(new_iloc.len()).ok()?;
    new_iloc[0..4].copy_from_slice(&new_iloc_len.to_be_bytes());
    sub_boxes[iloc_i].1 = new_iloc;

    // 5. Sett sammen ny `meta` + resten av filen + utvidet `mdat`.
    let new_meta_len = 12 + sub_boxes.iter().map(|(_, b)| b.len()).sum::<usize>();
    if new_meta_len != (meta_end - meta_start) + meta_growth {
        return None;
    }
    let mut out = Vec::with_capacity(avif.len() + meta_growth + exif_payload.len());
    out.extend_from_slice(&avif[..meta_start]);
    out.extend_from_slice(&(new_meta_len as u32).to_be_bytes());
    out.extend_from_slice(&avif[meta_start + 4..meta_start + 12]);
    for (_, b) in &sub_boxes {
        out.extend_from_slice(b);
    }
    out.extend_from_slice(&avif[meta_end..mdat_start]);
    let new_mdat_len = u32::try_from(mdat_hdr_size.checked_add(exif_payload.len())?).ok()?;
    out.extend_from_slice(&new_mdat_len.to_be_bytes());
    out.extend_from_slice(&avif[mdat_start + 4..mdat_end]);
    out.extend_from_slice(&exif_payload);
    out.extend_from_slice(&avif[mdat_end..]);
    Some(out)
}

// ---------- Koding og skriving ----------

fn build_srgb_icc_profile() -> Vec<u8> {
    // Minimal, spec-compliant sRGB IEC61966-2.1 ICC v2.1 profile (D50 PCS & wtpt, Bradford-adapted primaries, 1024-pt TRC).
    let s15f16 = |v: f64| -> [u8; 4] { ((v * 65536.0).round() as i32).to_be_bytes() };
    let xyz_tag = |x: f64, y: f64, z: f64| -> Vec<u8> {
        let mut b = Vec::with_capacity(20);
        b.extend_from_slice(b"XYZ ");
        b.extend_from_slice(&[0, 0, 0, 0]);
        b.extend_from_slice(&s15f16(x));
        b.extend_from_slice(&s15f16(y));
        b.extend_from_slice(&s15f16(z));
        b
    };
    let text_tag = |s: &str| -> Vec<u8> {
        let mut b = Vec::with_capacity(8 + s.len() + 1);
        b.extend_from_slice(b"text");
        b.extend_from_slice(&[0, 0, 0, 0]);
        b.extend_from_slice(s.as_bytes());
        b.push(0);
        b
    };
    let desc_tag = |s: &str| -> Vec<u8> {
        let ascii_len = (s.len() + 1) as u32;
        let mut b = Vec::with_capacity(90 + s.len());
        b.extend_from_slice(b"desc");
        b.extend_from_slice(&[0, 0, 0, 0]);
        b.extend_from_slice(&ascii_len.to_be_bytes());
        b.extend_from_slice(s.as_bytes());
        b.push(0);
        b.extend_from_slice(&0u32.to_be_bytes()); // unicode lang code
        b.extend_from_slice(&0u32.to_be_bytes()); // unicode count
        b.extend_from_slice(&0u16.to_be_bytes()); // script code
        b.push(0); // mac count
        b.extend_from_slice(&[0u8; 67]); // mac name
        b
    };
    let srgb_trc_tag = || -> Vec<u8> {
        let n = 1024u32;
        let mut b = Vec::with_capacity(12 + n as usize * 2);
        b.extend_from_slice(b"curv");
        b.extend_from_slice(&[0, 0, 0, 0]);
        b.extend_from_slice(&n.to_be_bytes());
        for i in 0..n {
            let x = i as f64 / (n - 1) as f64;
            let lin = if x <= 0.04045 { x / 12.92 } else { ((x + 0.055) / 1.055).powf(2.4) };
            let v = (lin * 65535.0).round().clamp(0.0, 65535.0) as u16;
            b.extend_from_slice(&v.to_be_bytes());
        }
        b
    };

    let trc = srgb_trc_tag();
    let tags: Vec<(&[u8; 4], Vec<u8>)> = vec![
        (b"desc", desc_tag("sRGB IEC61966-2.1")),
        (b"cprt", text_tag("Public Domain")),
        (b"wtpt", xyz_tag(0.9642, 1.0, 0.8249)),
        (b"rXYZ", xyz_tag(0.43607, 0.22250, 0.01393)),
        (b"gXYZ", xyz_tag(0.38506, 0.71688, 0.09710)),
        (b"bXYZ", xyz_tag(0.14308, 0.06062, 0.71417)),
        (b"rTRC", trc.clone()),
        (b"gTRC", trc.clone()),
        (b"bTRC", trc),
    ];

    let tag_table_size = 4 + tags.len() * 12;
    let mut data_offset = 128 + tag_table_size;
    let mut table = Vec::with_capacity(tag_table_size);
    table.extend_from_slice(&(tags.len() as u32).to_be_bytes());
    let mut body = Vec::new();
    for (sig, payload) in &tags {
        table.extend_from_slice(*sig);
        table.extend_from_slice(&(data_offset as u32).to_be_bytes());
        table.extend_from_slice(&(payload.len() as u32).to_be_bytes());
        body.extend_from_slice(payload);
        let pad = (4 - (payload.len() % 4)) % 4;
        body.extend(std::iter::repeat_n(0u8, pad));
        data_offset += payload.len() + pad;
    }

    let mut hdr = vec![0u8; 128];
    let total_size = (128 + table.len() + body.len()) as u32;
    hdr[0..4].copy_from_slice(&total_size.to_be_bytes());
    hdr[8..12].copy_from_slice(&[2, 0x10, 0, 0]); // ICC v2.1.0
    hdr[12..16].copy_from_slice(b"mntr");
    hdr[16..20].copy_from_slice(b"RGB ");
    hdr[20..24].copy_from_slice(b"XYZ ");
    hdr[36..40].copy_from_slice(b"acsp");
    hdr[68..72].copy_from_slice(&s15f16(0.9642));
    hdr[72..76].copy_from_slice(&s15f16(1.0));
    hdr[76..80].copy_from_slice(&s15f16(0.8249));
    hdr.extend_from_slice(&table);
    hdr.extend_from_slice(&body);
    hdr
}

pub(crate) fn srgb_icc_profile() -> &'static Vec<u8> {
    static SRGB_ICC: std::sync::OnceLock<Vec<u8>> = std::sync::OnceLock::new();
    SRGB_ICC.get_or_init(build_srgb_icc_profile)
}

pub(crate) fn insert_icc_jpeg(jpeg: &[u8], icc: &[u8]) -> Option<Vec<u8>> {
    if jpeg.len() < 4 || jpeg[0..2] != [0xFF, 0xD8] || icc.len() + 16 > 0xFFFF {
        return None;
    }
    let mut pos = 2;
    while pos + 4 <= jpeg.len() && jpeg[pos] == 0xFF && (jpeg[pos + 1] == 0xE0 || jpeg[pos + 1] == 0xE1) {
        pos += 2 + u16::from_be_bytes([jpeg[pos + 2], jpeg[pos + 3]]) as usize;
    }
    let seg_len = (2 + 14 + icc.len()) as u16;
    let mut out = Vec::with_capacity(jpeg.len() + seg_len as usize + 2);
    out.extend_from_slice(&jpeg[..pos]);
    out.extend_from_slice(&[0xFF, 0xE2]);
    out.extend_from_slice(&seg_len.to_be_bytes());
    out.extend_from_slice(b"ICC_PROFILE\0\x01\x01");
    out.extend_from_slice(icc);
    out.extend_from_slice(&jpeg[pos..]);
    Some(out)
}

pub fn insert_srgb_chunk_png(png: &[u8]) -> Option<Vec<u8>> {
    const SIG: &[u8] = b"\x89PNG\r\n\x1a\n";
    if png.len() < SIG.len() + 25 || !png.starts_with(SIG) || &png[12..16] != b"IHDR" {
        return None;
    }
    // Insert right after IHDR (must precede IDAT per PNG spec).
    let ihdr_len = u32::from_be_bytes([png[8], png[9], png[10], png[11]]) as usize;
    let insert_at = SIG.len() + 12 + ihdr_len;
    if insert_at > png.len() {
        return None;
    }
    // Unngå duplikat sRGB-chunk eller konflikt med eksisterende iCCP-profil.
    let mut pos = insert_at;
    while pos + 12 <= png.len() {
        let len = u32::from_be_bytes([png[pos], png[pos + 1], png[pos + 2], png[pos + 3]]) as usize;
        let kind = &png[pos + 4..pos + 8];
        if kind == b"sRGB" || kind == b"iCCP" {
            return None;
        }
        if kind == b"IDAT" || kind == b"IEND" {
            break;
        }
        pos = pos.checked_add(12)?.checked_add(len)?;
    }
    let mut chunk = Vec::with_capacity(13);
    chunk.extend_from_slice(&1u32.to_be_bytes());
    chunk.extend_from_slice(b"sRGB");
    chunk.push(0); // Perceptual rendering intent
    let crc = crc32(&chunk[4..]);
    chunk.extend_from_slice(&crc.to_be_bytes());

    let mut out = Vec::with_capacity(png.len() + chunk.len());
    out.extend_from_slice(&png[..insert_at]);
    out.extend_from_slice(&chunk);
    out.extend_from_slice(&png[insert_at..]);
    Some(out)
}

fn encode_jpeg(meta: &ExportMeta, pixels: &[u8], photo: &PhotoMeta) -> Result<(Vec<u8>, bool), String> {
    let mut out = Vec::new();
    JpegEncoder::new_with_quality(&mut out, meta.quality)
        .encode(pixels, meta.width, meta.height, ExtendedColorType::Rgb8)
        .map_err(|e| format!("JPEG-koding feilet: {e}"))?;
    let exif = match build_exif(photo) {
        Ok(t) => Some(t),
        Err(e) => {
            eprintln!("Kunne ikke lage EXIF: {e}");
            None
        }
    };
    let (mut bytes, has_exif) = match exif.as_deref().and_then(|t| insert_exif(&out, t)) {
        Some(with) => (with, true),
        None => (out, false),
    };
    let icc = srgb_icc_profile();
    if let Some(with_icc) = insert_icc_jpeg(&bytes, icc) {
        bytes = with_icc;
    }
    Ok((bytes, has_exif))
}

fn build_exif_opt(photo: &PhotoMeta) -> Option<Vec<u8>> {
    match build_exif(photo) {
        Ok(t) => Some(t),
        Err(e) => {
            eprintln!("Kunne ikke lage EXIF: {e}");
            None
        }
    }
}

fn write_atomic_bytes(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let mut file = File::create(path).map_err(|e| format!("Kunne ikke opprette {}: {e}", path.display()))?;
    file.write_all(bytes).map_err(|e| format!("Kunne ikke skrive {}: {e}", path.display()))?;
    file.sync_all().map_err(|e| format!("Kunne ikke skrive {}: {e}", path.display()))
}

fn write_png(path: &Path, meta: &ExportMeta, pixels: &[u8], photo: &PhotoMeta) -> Result<bool, String> {
    let mut out = Vec::new();
    PngEncoder::new(&mut out)
        .write_image(
            pixels,
            meta.width,
            meta.height,
            if meta.bits == 16 { ExtendedColorType::Rgb16 } else { ExtendedColorType::Rgb8 },
        )
        .map_err(|e| format!("PNG-koding feilet: {e}"))?;
    let with_srgb = insert_srgb_chunk_png(&out).unwrap_or(out);
    let exif = build_exif_opt(photo).and_then(|t| insert_exif_png(&with_srgb, &t));
    match exif {
        Some(with) => {
            write_atomic_bytes(path, &with)?;
            Ok(true)
        }
        None => {
            write_atomic_bytes(path, &with_srgb)?;
            Ok(false)
        }
    }
}

fn write_webp(path: &Path, meta: &ExportMeta, pixels: &[u8], photo: &PhotoMeta) -> Result<bool, String> {
    let mut out = Vec::new();
    WebPEncoder::new_lossless(&mut out)
        .write_image(pixels, meta.width, meta.height, ExtendedColorType::Rgb8)
        .map_err(|e| format!("WebP-koding feilet: {e}"))?;
    let with_icc = insert_icc_webp(&out, srgb_icc_profile(), meta.width, meta.height).unwrap_or(out);
    let exif = build_exif_opt(photo).and_then(|t| insert_exif_webp(&with_icc, &t, meta.width, meta.height));
    match exif {
        Some(with) => {
            write_atomic_bytes(path, &with)?;
            Ok(true)
        }
        None => {
            write_atomic_bytes(path, &with_icc)?;
            Ok(false)
        }
    }
}

fn write_avif(path: &Path, meta: &ExportMeta, pixels: &[u8], photo: &PhotoMeta) -> Result<bool, String> {
    // Convert interleaved RGB8 bytes to ravif RGB8 pixels.
    let rgb: Vec<ravif::RGB8> = pixels
        .chunks_exact(3)
        .map(|p| ravif::RGB8::new(p[0], p[1], p[2]))
        .collect();
    let encoded = ravif::Encoder::new()
        .with_quality(meta.quality as f32)
        .with_speed(6)
        .encode_rgb(ravif::Img::new(&rgb, meta.width as usize, meta.height as usize))
        .map_err(|e| format!("AVIF-koding feilet: {e}"))?;
    let exif = build_exif_opt(photo).and_then(|t| insert_exif_avif(&encoded.avif_file, &t));
    match exif {
        Some(with) => {
            write_atomic_bytes(path, &with)?;
            Ok(true)
        }
        None => {
            write_atomic_bytes(path, &encoded.avif_file)?;
            Ok(false)
        }
    }
}
fn tiff_err(e: tiff::TiffError) -> String {
    format!("TIFF-koding feilet: {e}")
}

macro_rules! write_tiff_tags {
    ($dir:expr, $m:expr) => {{
        let m: &PhotoMeta = $m;
        $dir.write_tag(TiffTag::Software, "LUMORA").map_err(tiff_err)?;
        if let Some(v) = &m.make {
            $dir.write_tag(TiffTag::Unknown(271), v.as_str()).map_err(tiff_err)?;
        }
        if let Some(v) = &m.model {
            $dir.write_tag(TiffTag::Unknown(272), v.as_str()).map_err(tiff_err)?;
        }
        if let Some(v) = &m.datetime {
            $dir.write_tag(TiffTag::Unknown(306), v.as_str()).map_err(tiff_err)?;
        }
        let icc = srgb_icc_profile();
        $dir.write_tag(TiffTag::Unknown(34675), icc.as_slice()).map_err(tiff_err)?;
    }};
}

fn write_tiff(path: &Path, meta: &ExportMeta, pixels: &[u8], photo: &PhotoMeta) -> Result<(), String> {
    let file = File::create(path).map_err(|e| format!("Kunne ikke opprette {}: {e}", path.display()))?;
    let mut writer = BufWriter::new(file);
    {
        let mut enc = TiffEncoder::new(&mut writer).map_err(tiff_err)?;
        if meta.bits == 16 {
            let data: Vec<u16> = pixels.chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
            let mut img = enc.new_image::<colortype::RGB16>(meta.width, meta.height).map_err(tiff_err)?;
            write_tiff_tags!(img.encoder(), photo);
            img.write_data(&data).map_err(tiff_err)?;
        } else {
            let mut img = enc.new_image::<colortype::RGB8>(meta.width, meta.height).map_err(tiff_err)?;
            write_tiff_tags!(img.encoder(), photo);
            img.write_data(pixels).map_err(tiff_err)?;
        }
    }
    writer.flush().map_err(|e| format!("Kunne ikke skrive TIFF: {e}"))?;
    let file = writer.into_inner().map_err(|e| format!("Kunne ikke skrive TIFF: {e}"))?;
    file.sync_all().map_err(|e| format!("Kunne ikke skrive TIFF: {e}"))
}

/// Første ledige filnavn: `stem.ext`, `stem-2.ext`, `stem-3.ext` …
pub fn unique_path(dir: &Path, stem: &str, ext: &str) -> Option<PathBuf> {
    (1..10_000).map(|n| {
        let name = if n == 1 { format!("{stem}.{ext}") } else { format!("{stem}-{n}.{ext}") };
        dir.join(name)
    })
    .find(|p| !p.exists())
}

/// Skriver eksporten. Ren funksjon (ingen Tauri) – testbar.
pub fn write_export(meta: &ExportMeta, pixels: &[u8], source: &Path, kind: FileKind, dir: &Path) -> Result<ExportResult, String> {
    if !dir.is_dir() {
        return Err(format!("Eksportmappen finnes ikke: {}", dir.display()));
    }
    let stem = source
        .file_stem()
        .map(|s| s.to_string_lossy().into_owned())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "bilde".to_string());
    let ext = match meta.format {
        ExportFormat::Jpeg => "jpg",
        ExportFormat::Tiff => "tif",
 ExportFormat::Png => "png",
 ExportFormat::Webp => "webp",
 ExportFormat::Avif => "avif",
    };
    let photo = if meta.strip_metadata { PhotoMeta::default() } else { source_meta(source, kind) };
    let target = unique_path(dir, &stem, ext).ok_or("Fant ikke ledig filnavn")?;
    let file_name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let tmp = dir.join(format!(".{file_name}.kornrom-tmp-{}-{seq}", std::process::id()));

    let written = match meta.format {
        ExportFormat::Jpeg => encode_jpeg(meta, pixels, &photo).and_then(|(bytes, exif)| {
            let mut f = File::create(&tmp).map_err(|e| format!("Kunne ikke opprette {}: {e}", tmp.display()))?;
            f.write_all(&bytes).map_err(|e| format!("Kunne ikke skrive: {e}"))?;
            f.sync_all().map_err(|e| format!("Kunne ikke skrive: {e}"))?;
            Ok(exif)
        }),
        ExportFormat::Tiff => write_tiff(&tmp, meta, pixels, &photo).map(|()| true),
        ExportFormat::Png => write_png(&tmp, meta, pixels, &photo),
        ExportFormat::Webp => write_webp(&tmp, meta, pixels, &photo),
        ExportFormat::Avif => write_avif(&tmp, meta, pixels, &photo),
    };
    let exif = match written {
        Ok(v) => v,
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            return Err(e);
        }
    };
    // Noen andre kan ha laget samme filnavn mens vi skrev – aldri overskriv.
    match fs::hard_link(&tmp, &target) {
        Ok(()) => {
            let _ = fs::remove_file(&tmp);
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(&tmp);
            return Err("Målfilen ble opprettet av noe annet underveis – prøv igjen".into());
        }
        Err(_) => {
            // Filsystemet støtter kanskje ikke hardlenker (f.eks. exFAT/FAT32): fall tilbake med sjekk.
            if target.exists() {
                let _ = fs::remove_file(&tmp);
                return Err("Målfilen ble opprettet av noe annet underveis – prøv igjen".into());
            }
            if let Err(e) = fs::rename(&tmp, &target) {
                let _ = fs::remove_file(&tmp);
                return Err(format!("Kunne ikke lagre {}: {e}", target.display()));
            }
        }
    }
    let bytes = fs::metadata(&target).map(|m| m.len()).unwrap_or(0);
    Ok(ExportResult { path: target.to_string_lossy().into_owned(), file_name, bytes, exif })
}

// ---------- Kommandoer ----------

#[tauri::command]
pub async fn export_write(library: State<'_, LibraryState>, request: Request<'_>) -> Result<ExportResult, String> {
    let body: Vec<u8> = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        _ => return Err("Forventet binære bildedata".into()),
    };
    let (meta, pixel_offset) = parse_header(&body)?;
    let location = {
        let conn = library.lock_db();
        db::file_location(&conn, meta.file_id)
            .map_err(|e| format!("Databasefeil: {e}"))?
            .ok_or("Bildet finnes ikke lenger i biblioteket")?
    };
    let dir = PathBuf::from(&meta.dir);
    tauri::async_runtime::spawn_blocking(move || {
        write_export(&meta, &body[pixel_offset..], &location.abs_path, location.kind, &dir)
    })
    .await
    .map_err(|e| format!("Eksporten ble avbrutt: {e}"))?
}

#[tauri::command]
pub async fn get_export_options(library: State<'_, LibraryState>) -> Result<Option<String>, String> {
    let conn = library.lock_db();
    db::get_setting(&conn, EXPORT_OPTIONS_KEY).map_err(|e| format!("Databasefeil: {e}"))
}

#[tauri::command]
pub async fn set_export_options(library: State<'_, LibraryState>, json: String) -> Result<(), String> {
    if json.len() > MAX_OPTIONS_BYTES {
        return Err("Eksportvalgene er for store".into());
    }
    serde_json::from_str::<serde_json::Value>(&json).map_err(|e| format!("Ugyldig JSON: {e}"))?;
    let conn = library.lock_db();
    db::set_setting(&conn, EXPORT_OPTIONS_KEY, &json).map_err(|e| format!("Databasefeil: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(meta: &str, pixels: &[u8]) -> Vec<u8> {
        let mut out = (meta.len() as u32).to_le_bytes().to_vec();
        out.extend_from_slice(meta.as_bytes());
        out.extend_from_slice(pixels);
        out
    }

    fn tmpdir(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kornrom-export-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).expect("tmp");
        dir
    }

    #[test]
    fn parses_and_validates_body() {
        let meta = r#"{"fileId":1,"dir":"/x","format":"jpeg","quality":90,"width":2,"height":1,"bits":8}  "#;
        let b = body(meta, &[1, 2, 3, 4, 5, 6]);
        let (m, px) = parse_body(&b).expect("gyldig");
        assert_eq!((m.width, m.height, m.bits, m.format), (2, 1, 8, ExportFormat::Jpeg));
        assert_eq!(px.len(), 6);

        assert!(parse_body(&body(meta, &[1, 2, 3])).is_err(), "for få piksler");
        let jpeg16 = r#"{"fileId":1,"dir":"/x","format":"jpeg","width":1,"height":1,"bits":16}"#;
        assert!(parse_body(&body(jpeg16, &[0; 6])).is_err(), "JPEG kan ikke være 16 bit");
        assert!(parse_body(&[1, 0]).is_err());
        assert!(parse_body(&body("ikke json", &[])).is_err());
    }

    #[test]
    fn dates_and_rationals() {
        assert_eq!(unix_to_civil(0), (1970, 1, 1, 0, 0, 0));
        assert_eq!(exif_datetime(1_709_210_096), "2024:02:29 12:34:56");
        assert_eq!(exif_datetime(951_782_400), "2000:02:29 00:00:00");
        assert_eq!(exposure_rational(1.0 / 250.0), Some((1, 250)));
        assert_eq!(exposure_rational(2.5), Some((25, 10)));
        assert_eq!(exposure_rational(0.0), None);
        assert_eq!(ascii_only("  Nikon\0 "), Some("Nikon".into()));
        assert_eq!(ascii_only("µ-lens"), Some("?-lens".into()));
    }

    #[test]
    fn exif_is_inserted_and_readable() {
        let photo = PhotoMeta {
            make: Some("Canon".into()),
            model: Some("Canon EOS R6".into()),
            iso: Some(400),
            exposure: Some((1, 125)),
            datetime: Some("2024:02:29 12:34:56".into()),
            ..Default::default()
        };
        let meta = ExportMeta { file_id: 1, dir: String::new(), format: ExportFormat::Jpeg, quality: 90, width: 4, height: 2, bits: 8, strip_metadata: false };
        let (jpeg, has_exif) = encode_jpeg(&meta, &[128u8; 4 * 2 * 3], &photo).expect("jpeg");
        assert!(has_exif);
        let data = exif::Reader::new().read_from_container(&mut Cursor::new(&jpeg)).expect("exif");
        let model = data.get_field(Tag::Model, In::PRIMARY).expect("modell").display_value().to_string();
        assert!(model.contains("EOS R6"), "{model}");
        assert!(data.get_field(Tag::Software, In::PRIMARY).is_some());
        assert_eq!(data.get_field(Tag::Orientation, In::PRIMARY).and_then(|f| f.value.get_uint(0)), Some(1));
        image::load_from_memory(&jpeg).expect("gyldig JPEG");
    }

    #[test]
    fn writes_jpeg_and_tiff_without_overwriting() {
        let dir = tmpdir("write");
        let source = dir.join("IMG_0001.png");
        image::RgbImage::from_pixel(4, 2, image::Rgb([10, 20, 30])).save(&source).expect("kilde");
        let original = fs::read(&source).expect("les");

        // Eksporter til samme mappe som originalen – navnet må ikke kollidere.
        fs::write(dir.join("IMG_0001.jpg"), b"finnes fra for").expect("hindring");
        let jpeg_meta = ExportMeta { file_id: 1, dir: String::new(), format: ExportFormat::Jpeg, quality: 85, width: 4, height: 2, bits: 8, strip_metadata: false };
        let r1 = write_export(&jpeg_meta, &[200u8; 24], &source, FileKind::Raster, &dir).expect("jpeg");
        assert_eq!(r1.file_name, "IMG_0001-2.jpg");
        assert_eq!(fs::read(dir.join("IMG_0001.jpg")).expect("les"), b"finnes fra for");
        let img = image::open(&r1.path).expect("åpne jpeg");
        assert_eq!((img.width(), img.height()), (4, 2));

        let mut px16 = Vec::new();
        for i in 0..(4 * 2 * 3u16) {
            px16.extend_from_slice(&(i * 1000).to_le_bytes());
        }
        let tiff_meta = ExportMeta { format: ExportFormat::Tiff, bits: 16, ..jpeg_meta.clone() };
        let r2 = write_export(&tiff_meta, &px16, &source, FileKind::Raster, &dir).expect("tiff");
        assert_eq!(r2.file_name, "IMG_0001.tif");
        let t = image::open(&r2.path).expect("åpne tiff");
        assert_eq!(t.color(), image::ColorType::Rgb16);
        assert_eq!(t.to_rgb16().get_pixel(0, 0).0, [0, 1000, 2000]);

        assert_eq!(fs::read(&source).expect("les"), original, "originalen skal aldri endres");
        let leftovers = fs::read_dir(&dir).expect("dir").filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains("kornrom-tmp")).count();
        assert_eq!(leftovers, 0);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn exif_embedded_in_png_webp_and_avif() {
        let dir = tmpdir("exif-modern");
        let photo = PhotoMeta {
            make: Some("Fujifilm".into()),
            model: Some("X-Pro1".into()),
            iso: Some(800),
            exposure: Some((1, 250)),
            datetime: Some("2026:05:12 10:20:30".into()),
            ..Default::default()
        };
        let pixels = vec![120u8; 8 * 8 * 3];

        // PNG
        let png_path = dir.join("out.png");
        let png_meta = ExportMeta { file_id: 1, dir: String::new(), format: ExportFormat::Png, quality: 90, width: 8, height: 8, bits: 8, strip_metadata: false };
        let png_ok = write_png(&png_path, &png_meta, &pixels, &photo).expect("png");
        assert!(png_ok, "PNG skal få EXIF");
        let png_bytes = fs::read(&png_path).expect("les png");
        let png_exif = exif::Reader::new().read_from_container(&mut Cursor::new(&png_bytes)).expect("les png exif");
        assert!(png_exif.get_field(Tag::Model, In::PRIMARY).expect("model").display_value().to_string().contains("X-Pro1"));
        assert_eq!(image::load_from_memory(&png_bytes).expect("gyldig png").width(), 8);

        // WebP
        let webp_path = dir.join("out.webp");
        let webp_meta = ExportMeta { format: ExportFormat::Webp, ..png_meta.clone() };
        let webp_ok = write_webp(&webp_path, &webp_meta, &pixels, &photo).expect("webp");
        assert!(webp_ok, "WebP skal få EXIF");
        let webp_bytes = fs::read(&webp_path).expect("les webp");
        let webp_exif = exif::Reader::new().read_from_container(&mut Cursor::new(&webp_bytes)).expect("les webp exif");
        assert!(webp_exif.get_field(Tag::Model, In::PRIMARY).expect("model").display_value().to_string().contains("X-Pro1"));
        assert_eq!(image::load_from_memory(&webp_bytes).expect("gyldig webp").width(), 8);

        // AVIF
        let avif_path = dir.join("out.avif");
        let avif_meta = ExportMeta { format: ExportFormat::Avif, ..png_meta.clone() };
        let avif_ok = write_avif(&avif_path, &avif_meta, &pixels, &photo).expect("avif");
        assert!(avif_ok, "AVIF skal få EXIF");
        let avif_bytes = fs::read(&avif_path).expect("les avif");
        let avif_exif = exif::Reader::new().read_from_container(&mut Cursor::new(&avif_bytes)).expect("les avif exif");
        assert!(avif_exif.get_field(Tag::Model, In::PRIMARY).expect("model").display_value().to_string().contains("X-Pro1"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn embeds_srgb_icc_in_jpeg_png_and_tiff() {
        let dir = tmpdir("icc");
        let photo = PhotoMeta::default();
        let pixels = vec![128u8; 4 * 4 * 3];

        let jpeg_meta = ExportMeta { file_id: 1, dir: String::new(), format: ExportFormat::Jpeg, quality: 90, width: 4, height: 4, bits: 8, strip_metadata: false };
        let (jpeg, _) = encode_jpeg(&jpeg_meta, &pixels, &photo).expect("jpeg");
        assert!(jpeg.windows(12).any(|w| w == b"ICC_PROFILE\0"), "JPEG skal ha APP2 ICC_PROFILE");
        assert!(jpeg.windows(4).any(|w| w == b"acsp"), "ICC-profil skal inneholde acsp-signatur");
        assert_eq!(image::load_from_memory(&jpeg).expect("gyldig jpeg").width(), 4);

        let png_path = dir.join("out.png");
        let png_meta = ExportMeta { format: ExportFormat::Png, ..jpeg_meta.clone() };
        write_png(&png_path, &png_meta, &pixels, &photo).expect("png");
        let png = fs::read(&png_path).expect("les png");
        let srgb_pos = png.windows(4).position(|w| w == b"sRGB").expect("PNG skal ha sRGB-chunk");
        let idat_pos = png.windows(4).position(|w| w == b"IDAT").expect("PNG skal ha IDAT-chunk");
        assert!(srgb_pos < idat_pos, "sRGB-chunk må komme før IDAT");
        assert_eq!(image::load_from_memory(&png).expect("gyldig png").width(), 4);

        let tif_path = dir.join("out.tif");
        let tif_meta = ExportMeta { format: ExportFormat::Tiff, ..jpeg_meta.clone() };
        write_tiff(&tif_path, &tif_meta, &pixels, &photo).expect("tiff");
        let tif = fs::read(&tif_path).expect("les tiff");
        assert!(tif.windows(4).any(|w| w == b"acsp"), "TIFF skal ha InterColorProfile med acsp");
        assert_eq!(image::load_from_memory(&tif).expect("gyldig tiff").width(), 4);

        let webp_path = dir.join("out.webp");
        let webp_meta = ExportMeta { format: ExportFormat::Webp, ..jpeg_meta };
        write_webp(&webp_path, &webp_meta, &pixels, &photo).expect("webp");
        let webp = fs::read(&webp_path).expect("les webp");
        assert_eq!(&webp[12..16], b"VP8X");
        assert_ne!(webp[20] & 0x20, 0, "VP8X ICCP-flagg må være satt");
        let iccp_pos = webp.windows(4).position(|w| w == b"ICCP").expect("WebP skal ha ICCP-chunk");
        let vp8l_pos = webp.windows(4).position(|w| w == b"VP8L").expect("WebP skal ha VP8L-chunk");
        assert!(iccp_pos < vp8l_pos, "ICCP-chunk må komme før bildedata");
        assert!(webp.windows(4).any(|w| w == b"acsp"), "WebP ICCP skal inneholde acsp-signatur");
        assert_eq!(image::load_from_memory(&webp).expect("gyldig webp").width(), 4);

        // Sjekk RIFF chunk-kjede + rundtur via WebPDecoder::icc_profile() og oddelengde-padding.
        use image::ImageDecoder;
        let mut dec = image::codecs::webp::WebPDecoder::new(Cursor::new(&webp)).expect("WebPDecoder");
        let parsed_icc = dec.icc_profile().expect("icc_profile ok").expect("WebP skal returnere ICC-profil");
        assert_eq!(parsed_icc, *srgb_icc_profile());

        // Test odd-length ICC padding + EXIF kombinert i RIFF-beholder.
        let odd_icc = b"ODD_ICC_DATA_13"; // 15 bytes (odd)
        let webp_odd = insert_icc_webp(&fs::read(&webp_path).unwrap()[..12], odd_icc, 4, 4);
        assert!(webp_odd.is_none());
        let mut raw_webp = Vec::new();
        WebPEncoder::new_lossless(&mut raw_webp)
            .write_image(&pixels, 4, 4, ExtendedColorType::Rgb8)
            .unwrap();
        let with_odd = insert_icc_webp(&raw_webp, odd_icc, 4, 4).expect("odd icc");
        let tiff_exif = build_exif(&PhotoMeta { model: Some("TestCam".into()), ..Default::default() }).unwrap();
        let with_both = insert_exif_webp(&with_odd, &tiff_exif, 4, 4).expect("icc + exif");
        assert_eq!(with_both[20] & 0x28, 0x28, "både ICCP (0x20) og EXIF (0x08) må være satt");
        let riff_len = u32::from_le_bytes(with_both[4..8].try_into().unwrap()) as usize;
        assert_eq!(riff_len + 8, with_both.len());
        let mut pos = 12usize;
        let mut found_chunks = Vec::new();
        while pos + 8 <= with_both.len() {
            let tag = std::str::from_utf8(&with_both[pos..pos + 4]).unwrap().to_string();
            let clen = u32::from_le_bytes(with_both[pos + 4..pos + 8].try_into().unwrap()) as usize;
            let padded = clen + (clen % 2);
            found_chunks.push(tag);
            pos += 8 + padded;
        }
        assert_eq!(pos, with_both.len(), "RIFF-chunks må være justert til partalls-grenser");
        assert_eq!(found_chunks, vec!["VP8X", "ICCP", "VP8L", "EXIF"]);
        assert_eq!(image::load_from_memory(&with_both).expect("gyldig webp med odd icc + exif").width(), 4);
        let parsed_exif = exif::Reader::new().read_from_container(&mut Cursor::new(&with_both)).expect("exif etter icc");
        assert!(parsed_exif.get_field(Tag::Model, In::PRIMARY).unwrap().display_value().to_string().contains("TestCam"));

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn crc32_lookup_table_matches_ieee_802_3_vector() {
        assert_eq!(crc32(b""), 0x0000_0000);
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn srgb_icc_profile_uses_d50_wtpt_1024_monotonic_trc_and_oncelock_cache() {
        let icc_a = srgb_icc_profile();
        let icc_b = srgb_icc_profile();
        assert!(std::ptr::eq(icc_a.as_ptr(), icc_b.as_ptr()), "srgb_icc_profile must be cached in OnceLock");
        assert_eq!(u32::from_be_bytes(icc_a[0..4].try_into().unwrap()) as usize, icc_a.len());
        assert_eq!(&icc_a[36..40], b"acsp");

        // Header PCS illuminant (68..80) must be D50 (0.9642, 1.0, 0.8249) in s15Fixed16Number.
        let s15f16 = |v: f64| -> i32 { (v * 65536.0).round() as i32 };
        let pcs_x = i32::from_be_bytes(icc_a[68..72].try_into().unwrap());
        let pcs_y = i32::from_be_bytes(icc_a[72..76].try_into().unwrap());
        let pcs_z = i32::from_be_bytes(icc_a[76..80].try_into().unwrap());
        assert_eq!((pcs_x, pcs_y, pcs_z), (s15f16(0.9642), s15f16(1.0), s15f16(0.8249)));

        let tag_count = u32::from_be_bytes(icc_a[128..132].try_into().unwrap()) as usize;
        let find_tag = |sig: &[u8; 4]| -> &[u8] {
            for i in 0..tag_count {
                let base = 132 + i * 12;
                if &icc_a[base..base + 4] == sig {
                    let off = u32::from_be_bytes(icc_a[base + 4..base + 8].try_into().unwrap()) as usize;
                    let len = u32::from_be_bytes(icc_a[base + 8..base + 12].try_into().unwrap()) as usize;
                    return &icc_a[off..off + len];
                }
            }
            panic!("missing ICC tag {:?}", std::str::from_utf8(sig));
        };

        // wtpt must match PCS D50 (0.9642, 1.0, 0.8249), not D65.
        let wtpt = find_tag(b"wtpt");
        assert_eq!(&wtpt[0..4], b"XYZ ");
        let wx = i32::from_be_bytes(wtpt[8..12].try_into().unwrap());
        let wy = i32::from_be_bytes(wtpt[12..16].try_into().unwrap());
        let wz = i32::from_be_bytes(wtpt[16..20].try_into().unwrap());
        assert_eq!((wx, wy, wz), (pcs_x, pcs_y, pcs_z));

        // rTRC / gTRC / bTRC must have 1024 strictly monotonically increasing 16-bit entries [0..=65535].
        for sig in [b"rTRC", b"gTRC", b"bTRC"] {
            let trc = find_tag(sig);
            assert_eq!(&trc[0..4], b"curv");
            let count = u32::from_be_bytes(trc[8..12].try_into().unwrap()) as usize;
            assert_eq!(count, 1024);
            assert_eq!(trc.len(), 12 + 1024 * 2);
            let entries: Vec<u16> = trc[12..]
                .chunks_exact(2)
                .map(|c| u16::from_be_bytes([c[0], c[1]]))
                .collect();
            assert_eq!(entries[0], 0);
            assert_eq!(*entries.last().unwrap(), 65535);
            for pair in entries.windows(2) {
                assert!(pair[0] < pair[1], "TRC curve not strictly monotonic: {} >= {}", pair[0], pair[1]);
            }
        }
    }
}
