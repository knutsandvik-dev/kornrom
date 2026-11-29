//! RAW → lineært RGB via LibRaw (se `crate::raw`). Filen leses bare én gang.

use std::path::Path;

use rayon::prelude::*;

use super::{DecodeError, DecodeHints, Decoder, LinearImage};
use crate::raw::{self, Demosaic};

pub struct RawDecoder;

impl Decoder for RawDecoder {
    fn decode(&self, path: &Path, hints: &DecodeHints) -> Result<LinearImage, DecodeError> {
        // Halv oppløsning (≈4× raskere, uten demosaicing) velges når den fortsatt gir minst
        // ønsket størrelse – avgjøres fra metadata i samme buffer, uten ekstra fillesing.
        let buf = std::fs::read(path)?;
        let img = raw::decode_buffer_for_target(buf, hints.target_long_side, Demosaic::default())?;
        const SCALE: f32 = 1.0 / 65_535.0;
        let data: Vec<f32> = img.data.par_iter().map(|&v| f32::from(v) * SCALE).collect();
        Ok(LinearImage { width: img.width, height: img.height, data })
    }
}
