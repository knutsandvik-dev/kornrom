//! RAW → lineært RGB via LibRaw (se `crate::raw`). Filen leses bare én gang.

use std::path::Path;

use rayon::prelude::*;

use super::{DecodeError, DecodeHints, Decoder, LinearImage};
use crate::raw::{self, DecodeOptions, Demosaic, HighlightMode, WhiteBalanceMode};

pub struct RawDecoder;

impl Decoder for RawDecoder {
    fn decode(&self, path: &Path, hints: &DecodeHints) -> Result<LinearImage, DecodeError> {
        // Halv oppløsning (≈4× raskere, uten demosaicing) velges når den fortsatt gir minst
        // ønsket størrelse – avgjøres fra metadata i samme buffer, uten ekstra fillesing.
        let buf = std::fs::read(path)?;
        let img = raw::decode_buffer_for_target_with_options(buf, hints.target_long_side, DecodeOptions {
            half_size: false,
            demosaic: Demosaic::default(),
            highlight: match hints.raw_highlight { 1 => HighlightMode::Blend, 3 => HighlightMode::Reconstruct, _ => HighlightMode::Off },
            white_balance: if hints.raw_white_balance == 1 { WhiteBalanceMode::Auto } else { WhiteBalanceMode::Camera },
            output_color: crate::raw::OutputColor::Srgb,
        })?;
        const SCALE: f32 = 1.0 / 65_535.0;
        let data: Vec<f32> = img.data.par_iter().map(|&v| f32::from(v) * SCALE).collect();
        Ok(LinearImage { width: img.width, height: img.height, data })
    }
}
