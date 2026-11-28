//! Trygg RAW-dekoding med LibRaw.
//!
//! Utdata er **lineær** 16-bit RGB med sRGB/Rec.709-primærer, kamera-hvitbalanse,
//! ingen auto-lysstyrke og riktig orientering. Dette er råmaterialet for fargepipelinen.

mod ffi;

use std::path::{Path, PathBuf};

#[derive(Debug, thiserror::Error)]
pub enum RawError {
    #[error("Kunne ikke lese filen {path}: {source}")]
    Io {
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
    #[error("Filen er tom")]
    EmptyFile,
    #[error("Ikke nok minne til å starte LibRaw")]
    OutOfMemory,
    #[error("LibRaw-feil ({code}): {message}")]
    LibRaw { code: i32, message: String },
    #[error("Uventet bildeformat fra LibRaw: {colors} kanaler, {bits} bit")]
    UnexpectedFormat { colors: i32, bits: i32 },
    #[error("Ugyldig bildestørrelse")]
    InvalidSize,
}

/// Demosaicing-algoritme. X-Trans (Fujifilm) bruker alltid LibRaws egen X-Trans-algoritme.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Demosaic {
    #[default]
    Ahd,
    Dcb,
}

impl Demosaic {
    fn libraw_quality(self) -> i32 {
        match self {
            Demosaic::Ahd => 3,
            Demosaic::Dcb => 4,
        }
    }
}

#[derive(Debug, Clone, Copy, Default)]
pub struct DecodeOptions {
    /// Halv oppløsning (rask, uten demosaicing) – nyttig for forhåndsvisning.
    pub half_size: bool,
    pub demosaic: Demosaic,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct RawMetadata {
    pub make: String,
    pub model: String,
    pub lens: Option<String>,
    pub iso: Option<f32>,
    /// Lukkertid i sekunder.
    pub shutter_s: Option<f32>,
    pub aperture: Option<f32>,
    pub focal_mm: Option<f32>,
    /// Unix-tid (sekunder) for opptak.
    pub timestamp: Option<i64>,
    /// Sensorstørrelse etter beskjæring, før rotasjon.
    pub width: u32,
    pub height: u32,
    pub raw_width: u32,
    pub raw_height: u32,
    /// LibRaw-flip: 0 = ingen, 3 = 180°, 5 = 90° mot klokka, 6 = 90° med klokka.
    pub flip: i32,
    pub camera_wb: [f32; 4],
}

#[derive(Debug, Clone)]
pub struct RawImage {
    pub width: u32,
    pub height: u32,
    /// RGB interleaved, lineær, 0–65535.
    pub data: Vec<u16>,
    pub metadata: RawMetadata,
}

pub fn libraw_version() -> String {
    ffi::version()
}

pub fn read_metadata(path: &Path) -> Result<RawMetadata, RawError> {
    let processor = ffi::Processor::open(read_file(path)?)?;
    Ok(convert_meta(&processor.metadata()?))
}

pub fn decode_file(path: &Path, options: &DecodeOptions) -> Result<RawImage, RawError> {
    decode_buffer(read_file(path)?, options)
}

pub fn decode_buffer(buf: Vec<u8>, options: &DecodeOptions) -> Result<RawImage, RawError> {
    let mut processor = ffi::Processor::open(buf)?;
    let metadata = convert_meta(&processor.metadata()?);
    let info = processor.process(options.half_size, options.demosaic.libraw_quality())?;
    let data = processor.copy_rgb16(&info)?;
    Ok(RawImage { width: info.width, height: info.height, data, metadata })
}

fn read_file(path: &Path) -> Result<Vec<u8>, RawError> {
    std::fs::read(path).map_err(|source| RawError::Io { path: path.to_path_buf(), source })
}

fn positive(v: f32) -> Option<f32> {
    (v.is_finite() && v > 0.0).then_some(v)
}

fn convert_meta(m: &ffi::KrMeta) -> RawMetadata {
    let lens = ffi::array_to_string(&m.lens);
    RawMetadata {
        make: ffi::array_to_string(&m.make),
        model: ffi::array_to_string(&m.model),
        lens: (!lens.is_empty()).then_some(lens),
        iso: positive(m.iso),
        shutter_s: positive(m.shutter),
        aperture: positive(m.aperture),
        focal_mm: positive(m.focal_len),
        timestamp: (m.timestamp > 0).then_some(m.timestamp),
        width: u32::try_from(m.width).unwrap_or(0),
        height: u32::try_from(m.height).unwrap_or(0),
        raw_width: u32::try_from(m.raw_width).unwrap_or(0),
        raw_height: u32::try_from(m.raw_height).unwrap_or(0),
        flip: m.flip,
        camera_wb: m.cam_mul,
    }
}
