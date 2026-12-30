//! Felles dekoding til **lineært** RGB (f32), uavhengig av filformat.
//!
//! Utdata: lineært lys, sRGB/Rec.709-primærer, RGB interleaved, riktig orientert.
//! Nye formater (f.eks. HEIC) legges til ved å implementere `Decoder` og utvide `decoder_for`.

mod raster;
mod rawfile;

use std::path::Path;

use crate::formats::FileKind;
use crate::raw::RawError;

pub use raster::RasterDecoder;
pub use rawfile::RawDecoder;

#[derive(Debug, thiserror::Error)]
pub enum DecodeError {
    #[error(transparent)]
    Raw(#[from] RawError),
    #[error("Bildefeil: {0}")]
    Image(#[from] image::ImageError),
    #[error("I/O-feil: {0}")]
    Io(#[from] std::io::Error),
    #[error("Ugyldig bildestørrelse")]
    InvalidSize,
}

/// Hint til dekoderen. Dekoderen kan bruke dem for å spare tid (f.eks. halv RAW-oppløsning).
#[derive(Debug, Clone, Copy, Default)]
pub struct DecodeHints {
    /// Ønsket lengste side på sluttresultatet. Dekoderen leverer minst denne størrelsen når mulig.
    pub target_long_side: Option<u32>,
    pub raw_highlight: i32,
    pub raw_white_balance: i32,
    pub raw_output_color: i32,
}

/// Lineært RGB-bilde (f32, interleaved). Verdier er normalt 0–1, men kan være høyere.
#[derive(Debug, Clone)]
pub struct LinearImage {
    pub width: u32,
    pub height: u32,
    pub data: Vec<f32>,
}

impl LinearImage {
    pub fn is_valid(&self) -> bool {
        self.width > 0 && self.height > 0 && self.data.len() == self.width as usize * self.height as usize * 3
    }
}

pub trait Decoder: Send + Sync {
    fn decode(&self, path: &Path, hints: &DecodeHints) -> Result<LinearImage, DecodeError>;
}

pub fn decoder_for(kind: FileKind) -> &'static dyn Decoder {
    match kind {
        FileKind::Raw => &RawDecoder,
        FileKind::Raster => &RasterDecoder,
    }
}

pub fn decode(path: &Path, kind: FileKind, hints: &DecodeHints) -> Result<LinearImage, DecodeError> {
    let img = decoder_for(kind).decode(path, hints)?;
    if img.is_valid() {
        Ok(img)
    } else {
        Err(DecodeError::InvalidSize)
    }
}
