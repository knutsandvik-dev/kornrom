//! RAW → lineært RGB via LibRaw (se `crate::raw`).

use std::path::Path;

use rayon::prelude::*;

use super::{DecodeError, DecodeHints, Decoder, LinearImage};
use crate::raw::{self, DecodeOptions};

pub struct RawDecoder;

impl Decoder for RawDecoder {
    fn decode(&self, path: &Path, hints: &DecodeHints) -> Result<LinearImage, DecodeError> {
        // Halv oppløsning er ~4× raskere og hopper over demosaicing. Brukes når den fortsatt
        // gir minst ønsket størrelse (f.eks. 6000 px sensor → 3000 px ≥ 2560 px forhåndsvisning).
        let half_size = match hints.target_long_side {
            Some(target) => {
                let meta = raw::read_metadata(path)?;
                let long = meta.width.max(meta.height);
                long > 0 && long / 2 >= target
            }
            None => false,
        };
        let img = raw::decode_file(path, &DecodeOptions { half_size, ..Default::default() })?;
        const SCALE: f32 = 1.0 / 65_535.0;
        let data: Vec<f32> = img.data.par_iter().map(|&v| f32::from(v) * SCALE).collect();
        Ok(LinearImage { width: img.width, height: img.height, data })
    }
}
