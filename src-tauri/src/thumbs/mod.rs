//! Miniatyrbilder: generering (RAW via innebygd forhåndsvisning, ellers `image`) og diskcache.
//!
//! Cache-nøkkel = hash av (absolutt sti, størrelse, mtime). Endres filen, får den ny nøkkel.

pub mod protocol;

use std::fs;
use std::io::{BufRead, BufReader, Cursor, Seek};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;

use image::codecs::jpeg::JpegEncoder;
use image::metadata::Orientation;
use image::{DynamicImage, ImageDecoder, ImageFormat, ImageReader, RgbImage};

use crate::formats::FileKind;
use crate::raw::{self, DecodeOptions, EmbeddedPreview, RawError};
use crate::timeutil;

/// Lengste side på miniatyrer.
pub const THUMB_SIZE: u32 = 512;
/// Mindre innebygde forhåndsvisninger enn dette er for små – da dekoder vi RAW i stedet.
const MIN_EMBEDDED: u32 = 320;
const JPEG_QUALITY: u8 = 82;
/// Økes hvis miniatyrformatet endres, slik at gammel cache ignoreres.
const CACHE_VERSION: u32 = 1;

#[derive(Debug, thiserror::Error)]
pub enum ThumbError {
    #[error(transparent)]
    Raw(#[from] RawError),
    #[error("Bildefeil: {0}")]
    Image(#[from] image::ImageError),
    #[error("I/O-feil: {0}")]
    Io(#[from] std::io::Error),
    #[error("Filen finnes ikke lenger: {0}")]
    Missing(PathBuf),
}

impl ThumbError {
    /// Filen (eller disken) er borte – skal ikke markeres som «feilet» i katalogen.
    pub fn is_missing(&self) -> bool {
        matches!(self, ThumbError::Missing(_))
    }
}

/// Metadata som samles inn mens miniatyren lages.
#[derive(Debug, Clone, Default)]
pub struct ImageMeta {
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// «Veggklokke»-tid kodet som UTC-sekunder (se `RawMetadata::timestamp`).
    pub captured_at: Option<i64>,
    pub camera: Option<String>,
    pub lens: Option<String>,
    pub gps_lat: Option<f64>,
    pub gps_lon: Option<f64>,
}

pub struct Ensured {
    pub jpeg: Vec<u8>,
    /// `Some` bare når miniatyren ble generert nå (ikke ved cache-treff).
    pub meta: Option<ImageMeta>,
}

pub fn cache_path(cache_dir: &Path, abs: &Path, size: i64, mtime: i64) -> PathBuf {
    let key = format!("{}|{size}|{mtime}|v{CACHE_VERSION}", abs.to_string_lossy());
    let hex = format!("{:016x}", fnv1a64(key.as_bytes()));
    cache_dir.join("thumbs").join(&hex[..2]).join(format!("{hex}.jpg"))
}

/// Sletter bufrede miniatyrer for filer som er fjernet fra katalogen. Feil ignoreres.
pub fn remove_cached(cache_dir: &Path, files: &[crate::library::db::FileLocation]) {
    for f in files {
        let _ = fs::remove_file(cache_path(cache_dir, &f.abs_path, f.size, f.mtime));
    }
}

/// Returnerer miniatyr fra cache, eller lager den og lagrer i cache.
pub fn ensure(cache_dir: &Path, abs: &Path, size: i64, mtime: i64, kind: FileKind) -> Result<Ensured, ThumbError> {
    let path = cache_path(cache_dir, abs, size, mtime);
    if let Ok(jpeg) = fs::read(&path) {
        if !jpeg.is_empty() {
            return Ok(Ensured { jpeg, meta: None });
        }
    }
    if !abs.is_file() {
        return Err(ThumbError::Missing(abs.to_path_buf()));
    }
    let (img, meta) = match kind {
        FileKind::Raw => load_raw(abs)?,
        FileKind::Raster => load_raster(abs)?,
    };
    let jpeg = encode_thumbnail(&img)?;
    if let Err(e) = write_atomic(&path, &jpeg) {
        eprintln!("Kunne ikke lagre miniatyr i cache ({}): {e}", path.display());
    }
    Ok(Ensured { jpeg, meta: Some(meta) })
}

fn load_raw(path: &Path) -> Result<(DynamicImage, ImageMeta), ThumbError> {
    let preview = raw::extract_preview_fast(path, THUMB_SIZE)?;
    let m = &preview.metadata;
    let quarter_turn = matches!(m.flip, 5 | 6);
    let (w, h) = if quarter_turn { (m.height, m.width) } else { (m.width, m.height) };
    let gps = match &preview.preview {
        Some(EmbeddedPreview::Jpeg(bytes)) => read_gps_from_bytes(bytes)
            .or_else(|| crate::map_geo::read_gps_from_path(path)),
        _ => crate::map_geo::read_gps_from_path(path),
    };
    let meta = ImageMeta {
        width: (w > 0).then_some(w),
        height: (h > 0).then_some(h),
        captured_at: m.timestamp,
        camera: camera_name(&m.make, &m.model),
        lens: m.lens.clone(),
        gps_lat: gps.map(|g| g.0),
        gps_lon: gps.map(|g| g.1),
    };

    let embedded = match preview.preview {
        Some(EmbeddedPreview::Jpeg(bytes)) => image::load_from_memory_with_format(&bytes, ImageFormat::Jpeg).ok(),
        Some(EmbeddedPreview::Rgb8 { width, height, data }) => {
            RgbImage::from_raw(width, height, data).map(DynamicImage::ImageRgb8)
        }
        None => None,
    }
    .filter(|img| img.width().max(img.height()) >= MIN_EMBEDDED);

    let img = match embedded {
        Some(img) => apply_flip(img, m.flip),
        // LibRaw roterer selv ved full dekoding.
        None => decode_raw_small(path)?,
    };
    Ok((img, meta))
}

struct ThreadLimitGuard(i32);

impl Drop for ThreadLimitGuard {
    fn drop(&mut self) {
        raw::limit_threads_for_current_thread(self.0);
    }
}

/// Reserve når RAW-filen mangler brukbar forhåndsvisning: dekod i halv oppløsning.
fn decode_raw_small(path: &Path) -> Result<DynamicImage, ThumbError> {
    // Miniatyrer lages allerede parallelt – ikke la hver av dem starte en full OpenMP-gruppe,
    // men gjenopprett trådtallet etterpå slik at tråder i poolen ikke blir låst til 1.
    let prev_threads = raw::libraw_threads();
    let _thread_guard = ThreadLimitGuard(prev_threads);
    raw::limit_threads_for_current_thread(1);
    let img = raw::decode_file(path, &DecodeOptions { half_size: true, ..Default::default() })?;
    let lut = srgb_lut();
    let data: Vec<u8> = img.data.iter().map(|&v| lut[usize::from(v)]).collect();
    RgbImage::from_raw(img.width, img.height, data)
        .map(DynamicImage::ImageRgb8)
        .ok_or(ThumbError::Raw(RawError::InvalidSize))
}

fn load_raster(path: &Path) -> Result<(DynamicImage, ImageMeta), ThumbError> {
    if crate::heif::is_heif(path) {
        let img = crate::heif::decode(path).map_err(|e| ThumbError::Io(std::io::Error::other(e)))?;
        let exif = read_exif(path);
        let meta = ImageMeta {
            width: Some(img.width()),
            height: Some(img.height()),
            captured_at: exif.captured_at,
            camera: exif.camera,
            lens: exif.lens,
            gps_lat: exif.gps.map(|g| g.0),
            gps_lon: exif.gps.map(|g| g.1),
        };
        return Ok((img, meta));
    }
    let bytes = fs::read(path)?;
    let exif = read_exif_from_reader(&mut Cursor::new(&bytes));
    let mut reader = ImageReader::new(Cursor::new(&bytes));
    if let Ok(fmt) = ImageFormat::from_path(path) {
        reader.set_format(fmt);
    }
    let mut decoder = reader.with_guessed_format()?.into_decoder()?;
    let orientation = decoder.orientation().unwrap_or(Orientation::NoTransforms);
    let mut img = DynamicImage::from_decoder(decoder)?;
    img.apply_orientation(orientation);

    let meta = ImageMeta {
        width: Some(img.width()),
        height: Some(img.height()),
        captured_at: exif.captured_at,
        camera: exif.camera,
        lens: exif.lens,
        gps_lat: exif.gps.map(|g| g.0),
        gps_lon: exif.gps.map(|g| g.1),
    };
    Ok((img, meta))
}

#[derive(Default)]
struct ExifInfo {
    captured_at: Option<i64>,
    camera: Option<String>,
    lens: Option<String>,
    gps: Option<(f64, f64)>,
}

fn read_gps_from_bytes(bytes: &[u8]) -> Option<(f64, f64)> {
    let mut cursor = Cursor::new(bytes);
    let data = exif::Reader::new().read_from_container(&mut cursor).ok()?;
    crate::map_geo::parse_exif_gps(&data)
}

fn read_exif(path: &Path) -> ExifInfo {
    let Ok(file) = fs::File::open(path) else {
        return ExifInfo::default();
    };
    read_exif_from_reader(&mut BufReader::new(file))
}

fn read_exif_from_reader<R: BufRead + Seek>(reader: &mut R) -> ExifInfo {
    let Ok(data) = exif::Reader::new().read_from_container(reader) else {
        return ExifInfo::default();
    };
    let ascii = |tag: exif::Tag| -> Option<String> {
        let field = data.get_field(tag, exif::In::PRIMARY)?;
        match &field.value {
            exif::Value::Ascii(values) => {
                let s = String::from_utf8_lossy(values.first()?).trim_matches('\0').trim().to_string();
                (!s.is_empty()).then_some(s)
            }
            _ => None,
        }
    };
    let captured_at = ascii(exif::Tag::DateTimeOriginal)
        .or_else(|| ascii(exif::Tag::DateTime))
        .and_then(|s| timeutil::parse_exif_datetime(&s));
    let camera = camera_name(&ascii(exif::Tag::Make).unwrap_or_default(), &ascii(exif::Tag::Model).unwrap_or_default());
    ExifInfo {
        captured_at,
        camera,
        lens: ascii(exif::Tag::LensModel),
        gps: crate::map_geo::parse_exif_gps(&data),
    }
}

/// «Canon» + «Canon EOS R6» → «Canon EOS R6»; «FUJIFILM» + «X-T4» → «FUJIFILM X-T4».
fn camera_name(make: &str, model: &str) -> Option<String> {
    let make = make.trim();
    let model = model.trim();
    let first_word = make.split_whitespace().next().unwrap_or("").to_lowercase();
    let name = if model.is_empty() {
        make.to_string()
    } else if make.is_empty() || model.to_lowercase().starts_with(&first_word) {
        model.to_string()
    } else {
        format!("{make} {model}")
    };
    (!name.is_empty()).then_some(name)
}

fn apply_flip(img: DynamicImage, flip: i32) -> DynamicImage {
    match flip {
        3 => img.rotate180(),
        5 => img.rotate270(),
        6 => img.rotate90(),
        _ => img,
    }
}

fn encode_thumbnail(img: &DynamicImage) -> Result<Vec<u8>, ThumbError> {
    let mut out = Vec::new();
    if img.width() > THUMB_SIZE || img.height() > THUMB_SIZE {
        let small = img.thumbnail(THUMB_SIZE, THUMB_SIZE);
        let rgb = small.into_rgb8();
        rgb.write_with_encoder(JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY))?;
    } else {
        let rgb = img.to_rgb8();
        rgb.write_with_encoder(JpegEncoder::new_with_quality(&mut out, JPEG_QUALITY))?;
    }
    Ok(out)
}

fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = path.with_extension(format!("tmp-{}-{n}", std::process::id()));
    fs::write(&tmp, bytes)?;
    match fs::rename(&tmp, path) {
        Ok(()) => Ok(()),
        Err(e) => {
            let _ = fs::remove_file(&tmp);
            // En annen tråd kan ha skrevet samme miniatyr (Windows tillater ikke overskriving).
            if path.exists() {
                Ok(())
            } else {
                Err(e)
            }
        }
    }
}

/// Lineær 16-bit → 8-bit sRGB.
fn srgb_lut() -> &'static [u8] {
    static LUT: OnceLock<Vec<u8>> = OnceLock::new();
    LUT.get_or_init(|| {
        (0..=u16::MAX)
            .map(|i| {
                let x = f64::from(i) / 65_535.0;
                let y = if x <= 0.003_130_8 { 12.92 * x } else { 1.055 * x.powf(1.0 / 2.4) - 0.055 };
                (y * 255.0).round().clamp(0.0, 255.0) as u8
            })
            .collect()
    })
}

fn fnv1a64(bytes: &[u8]) -> u64 {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        hash ^= u64::from(b);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn camera_names() {
        assert_eq!(camera_name("Canon", "Canon EOS R6").as_deref(), Some("Canon EOS R6"));
        assert_eq!(camera_name("FUJIFILM", "X-T4").as_deref(), Some("FUJIFILM X-T4"));
        assert_eq!(camera_name("NIKON CORPORATION", "NIKON D850").as_deref(), Some("NIKON D850"));
        assert_eq!(camera_name("", ""), None);
    }

    #[test]
    fn cache_key_changes_with_mtime() {
        let dir = Path::new("/cache");
        let a = cache_path(dir, Path::new("/bilder/a.jpg"), 100, 1);
        let b = cache_path(dir, Path::new("/bilder/a.jpg"), 100, 2);
        assert_ne!(a, b);
        assert!(a.starts_with("/cache/thumbs"));
    }

    #[test]
    fn raster_thumbnail_roundtrip() {
        let dir = std::env::temp_dir().join(format!("kornrom-test-{}", std::process::id()));
        fs::create_dir_all(&dir).expect("tmp-mappe");
        let src = dir.join("stor.png");
        RgbImage::from_pixel(1600, 900, image::Rgb([200, 120, 40])).save(&src).expect("lagre png");

        let first = ensure(&dir, &src, 1, 1, FileKind::Raster).expect("generere");
        let meta = first.meta.expect("metadata ved generering");
        assert_eq!((meta.width, meta.height), (Some(1600), Some(900)));
        let thumb = image::load_from_memory(&first.jpeg).expect("gyldig jpeg");
        assert_eq!(thumb.width(), THUMB_SIZE);

        let second = ensure(&dir, &src, 1, 1, FileKind::Raster).expect("cache");
        assert!(second.meta.is_none(), "andre kall skal komme fra cache");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn thread_limit_guard_restores_previous_count() {
        let initial = raw::libraw_threads();
        {
            let _guard = ThreadLimitGuard(initial);
            raw::limit_threads_for_current_thread(1);
            assert_eq!(raw::libraw_threads(), 1);
        }
        assert_eq!(raw::libraw_threads(), initial);
    }
}
