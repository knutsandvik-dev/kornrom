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
        ascii(Tag::Software, "Kornrom"),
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

// ---------- Koding og skriving ----------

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
    match exif.as_deref().and_then(|t| insert_exif(&out, t)) {
        Some(with) => Ok((with, true)),
        None => Ok((out, false)),
    }
}

fn write_png(path: &Path, meta: &ExportMeta, pixels: &[u8]) -> Result<(), String> {
 let file = File::create(path).map_err(|e| format!("Kunne ikke opprette PNG: {e}"))?;
 let mut writer = BufWriter::new(file);
 PngEncoder::new(&mut writer).write_image(pixels, meta.width, meta.height,
  if meta.bits == 16 { ExtendedColorType::Rgb16 } else { ExtendedColorType::Rgb8 })
  .map_err(|e| format!("PNG-koding feilet: {e}"))?;
 writer.flush().map_err(|e| format!("Kunne ikke skrive PNG: {e}"))?;
 let file = writer.into_inner().map_err(|e| format!("Kunne ikke skrive PNG: {e}"))?;
 file.sync_all().map_err(|e| format!("Kunne ikke skrive PNG: {e}"))
}
fn write_webp(path: &Path, meta: &ExportMeta, pixels: &[u8]) -> Result<(), String> {
 let file = File::create(path).map_err(|e| format!("Kunne ikke opprette WebP: {e}"))?;
 let mut writer = BufWriter::new(file);
 WebPEncoder::new_lossless(&mut writer)
  .write_image(pixels, meta.width, meta.height, ExtendedColorType::Rgb8)
  .map_err(|e| format!("WebP-koding feilet: {e}"))?;
 writer.flush().map_err(|e| format!("Kunne ikke skrive WebP: {e}"))?;
 let file = writer.into_inner().map_err(|e| format!("Kunne ikke skrive WebP: {e}"))?;
 file.sync_all().map_err(|e| format!("Kunne ikke skrive WebP: {e}"))
}
fn write_avif(path: &Path, meta: &ExportMeta, pixels: &[u8]) -> Result<(), String> {
 // Convert interleaved RGB8 bytes to ravif RGB8 pixels.
 let rgb: Vec<ravif::RGB8> = pixels.chunks_exact(3)
  .map(|p| ravif::RGB8::new(p[0], p[1], p[2])).collect();
 let encoded = ravif::Encoder::new()
  .with_quality(meta.quality as f32)
  .with_speed(6)
  .encode_rgb(ravif::Img::new(&rgb, meta.width as usize, meta.height as usize))
  .map_err(|e| format!("AVIF-koding feilet: {e}"))?;
 let mut file = File::create(path).map_err(|e| format!("Kunne ikke opprette AVIF: {e}"))?;
 file.write_all(&encoded.avif_file).map_err(|e| format!("Kunne ikke skrive AVIF: {e}"))?;
 file.sync_all().map_err(|e| format!("Kunne ikke skrive AVIF: {e}"))
}
fn tiff_err(e: tiff::TiffError) -> String {
    format!("TIFF-koding feilet: {e}")
}

macro_rules! write_tiff_tags {
    ($dir:expr, $m:expr) => {{
        let m: &PhotoMeta = $m;
        $dir.write_tag(TiffTag::Software, "Kornrom").map_err(tiff_err)?;
        if let Some(v) = &m.make {
            $dir.write_tag(TiffTag::Unknown(271), v.as_str()).map_err(tiff_err)?;
        }
        if let Some(v) = &m.model {
            $dir.write_tag(TiffTag::Unknown(272), v.as_str()).map_err(tiff_err)?;
        }
        if let Some(v) = &m.datetime {
            $dir.write_tag(TiffTag::Unknown(306), v.as_str()).map_err(tiff_err)?;
        }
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
    let photo = source_meta(source, kind);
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
 ExportFormat::Png => write_png(&tmp, meta, pixels).map(|()| false),
 ExportFormat::Webp => write_webp(&tmp, meta, pixels).map(|()| false),
 ExportFormat::Avif => write_avif(&tmp, meta, pixels).map(|()| false),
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
        let meta = ExportMeta { file_id: 1, dir: String::new(), format: ExportFormat::Jpeg, quality: 90, width: 4, height: 2, bits: 8 };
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
        let jpeg_meta = ExportMeta { file_id: 1, dir: String::new(), format: ExportFormat::Jpeg, quality: 85, width: 4, height: 2, bits: 8 };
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
}
