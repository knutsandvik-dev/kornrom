//! CLI-test for LibRaw-wrapperen: dekoder én RAW-fil og skriver 16-bit TIFF.
//!
//!   cargo run --example raw2tiff -- <inn.raw> <ut.tiff> [--half] [--dcb] [--srgb]
//!
//! Standard er LINEÆR TIFF (ser mørk ut i bildevisere – det er riktig).
//! --srgb legger på sRGB-gammakurve kun for visuell kontroll.

use std::fs::File;
use std::io::BufWriter;
use std::path::PathBuf;
use std::time::Instant;

use anyhow::{bail, Context, Result};
use kornrom_lib::raw::{self, DecodeOptions, Demosaic};
use tiff::encoder::{colortype, TiffEncoder};

fn main() -> Result<()> {
    let mut paths = Vec::new();
    let mut options = DecodeOptions::default();
    let mut srgb = false;
    for arg in std::env::args().skip(1) {
        match arg.as_str() {
            "--half" => options.half_size = true,
            "--dcb" => options.demosaic = Demosaic::Dcb,
            "--srgb" => srgb = true,
            a if a.starts_with("--") => bail!("Ukjent valg: {a}"),
            _ => paths.push(PathBuf::from(arg)),
        }
    }
    let [input, output] = paths.as_slice() else {
        bail!("Bruk: raw2tiff <inn.raw> <ut.tiff> [--half] [--dcb] [--srgb]");
    };

    println!("LibRaw {}", raw::libraw_version());
    let t0 = Instant::now();
    let mut image = raw::decode_file(input, &options)
        .with_context(|| format!("Dekoding av {} feilet", input.display()))?;
    let decode_ms = t0.elapsed().as_millis();

    let m = &image.metadata;
    println!("Kamera:     {} {}", m.make, m.model);
    if let Some(lens) = &m.lens {
        println!("Objektiv:   {lens}");
    }
    println!(
        "Eksponering: ISO {} · {} · f/{} · {} mm",
        fmt_opt(m.iso, 0),
        m.shutter_s.map(fmt_shutter).unwrap_or_else(|| "–".into()),
        fmt_opt(m.aperture, 1),
        fmt_opt(m.focal_mm, 0)
    );
    println!("Sensor:     {}×{} (raw {}×{}), flip {}", m.width, m.height, m.raw_width, m.raw_height, m.flip);
    println!("Kamera-WB:  {:?}", m.camera_wb);
    println!("Utdata:     {}×{} RGB16 lineær, dekodet på {decode_ms} ms", image.width, image.height);

    let max = image.data.iter().copied().max().unwrap_or(0);
    let mean = image.data.iter().map(|&v| f64::from(v)).sum::<f64>() / image.data.len().max(1) as f64;
    println!("Pikselverdier: snitt {mean:.0}, maks {max}");

    if srgb {
        let lut = srgb_lut();
        for v in &mut image.data {
            *v = lut[usize::from(*v)];
        }
    }

    let file = File::create(output).with_context(|| format!("Kan ikke opprette {}", output.display()))?;
    let mut encoder = TiffEncoder::new(BufWriter::new(file))?;
    encoder.write_image::<colortype::RGB16>(image.width, image.height, &image.data)?;
    println!("Skrev {} ({})", output.display(), if srgb { "sRGB-gamma" } else { "lineær" });
    Ok(())
}

fn fmt_opt(v: Option<f32>, decimals: usize) -> String {
    v.map(|x| format!("{x:.decimals$}")).unwrap_or_else(|| "–".into())
}

fn fmt_shutter(s: f32) -> String {
    if s >= 1.0 { format!("{s:.1} s") } else { format!("1/{:.0} s", 1.0 / s) }
}

fn srgb_lut() -> Vec<u16> {
    (0..=u16::MAX)
        .map(|i| {
            let x = f64::from(i) / 65535.0;
            let y = if x <= 0.003_130_8 { 12.92 * x } else { 1.055 * x.powf(1.0 / 2.4) - 0.055 };
            (y * 65535.0).round().clamp(0.0, 65535.0) as u16
        })
        .collect()
}
