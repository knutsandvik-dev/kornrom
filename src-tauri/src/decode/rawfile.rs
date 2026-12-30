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
        // Åpne direkte fra disk for å unngå å duplisere 60–120 MB RAW-fil i RAM.
        let img = raw::decode_file_for_target_with_options(path, hints.target_long_side, DecodeOptions {
            half_size: false,
            demosaic: Demosaic::default(),
            highlight: match hints.raw_highlight { 2 => HighlightMode::Blend, 3 => HighlightMode::Reconstruct, _ => HighlightMode::Off },
            white_balance: match hints.raw_white_balance { 1 => WhiteBalanceMode::Auto, 2 => WhiteBalanceMode::Neutral, _ => WhiteBalanceMode::Camera },
            output_color: crate::raw::OutputColor::from_hint(hints.raw_output_color),
        })?;
        const SCALE: f32 = 1.0 / 65_535.0;
        let data: Vec<f32> = img.data.par_iter().map(|&v| f32::from(v) * SCALE).collect();
        Ok(LinearImage { width: img.width, height: img.height, data })
    }
}
