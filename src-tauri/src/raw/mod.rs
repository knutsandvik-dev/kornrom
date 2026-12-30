//! Trygg RAW-dekoding med LibRaw.
//!
//! Utdata fra `decode_*` er **lineær** 16-bit RGB med sRGB/Rec.709-primærer, kamera-hvitbalanse,
//! ingen auto-lysstyrke og riktig orientering. `extract_preview` henter innebygd forhåndsvisning
//! og metadata uten å dekode RAW-dataene (rask – brukes til miniatyrer).

mod ffi;

use std::path::{Path, PathBuf};

use crate::timeutil;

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
    #[error("Stien inneholder tegn som ikke støttes: {0}")]
    InvalidPath(PathBuf),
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

/// LibRaw highlight modes; old images retain Off by default.
/// Note: LibRaw uses 0=clip, 1=unclip, 2=blend_highlights(), 3+=recover_highlights().
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum HighlightMode { #[default] Off, Blend, Reconstruct }
impl HighlightMode {
    pub fn as_libraw(self) -> i32 { match self { Self::Off => 0, Self::Blend => 2, Self::Reconstruct => 3 } }
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum WhiteBalanceMode { #[default] Camera, Auto, Neutral }
impl WhiteBalanceMode {
    pub fn as_libraw(self) -> i32 {
        match self { Self::Camera => 0, Self::Auto => 1, Self::Neutral => 2 }
    }
}

/// LibRaw output color space. `Srgb` preserves existing Develop behavior; `Rec2020`/`ProPhoto`/`Raw`
/// prevent clipping wide-gamut orange-mask film negative spectra before density conversion.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub enum OutputColor { #[default] Srgb, Rec2020, ProPhoto, Raw }
impl OutputColor {
    pub fn as_libraw(self) -> i32 {
        match self { Self::Raw => 0, Self::Srgb => 1, Self::ProPhoto => 4, Self::Rec2020 => 8 }
    }

    pub fn from_hint(v: i32) -> Self {
        match v {
            1 => Self::Rec2020,
            2 => Self::ProPhoto,
            3 => Self::Raw,
            _ => Self::Srgb,
        }
    }
}

/// Exact ITU-R BT.2020 (D65) linear RGB to linear sRGB / BT.709 (D65) 3x3 conversion matrix.
/// Computed from standard CIE 1931 primaries:
///   BT.2020: R(0.708, 0.292), G(0.170, 0.797), B(0.131, 0.046), W(0.3127, 0.3290)
///   BT.709:  R(0.640, 0.330), G(0.300, 0.600), B(0.150, 0.060), W(0.3127, 0.3290)
#[inline]
pub fn linear_rec2020_to_srgb_matrix(rgb: [f32; 3]) -> [f32; 3] {
    let [r, g, b] = rgb;
    [
        1.660491002 * r - 0.587641139 * g - 0.072849863 * b,
        -0.124550475 * r + 1.132899897 * g - 0.008349423 * b,
        -0.018150763 * r - 0.100578898 * g + 1.118729661 * b,
    ]
}

#[derive(Debug, Clone, Copy, Default)]
pub struct DecodeOptions {
    /// Halv oppløsning (rask, uten demosaicing) – nyttig for forhåndsvisning.
    pub half_size: bool,
    pub demosaic: Demosaic,
    pub highlight: HighlightMode,
    pub white_balance: WhiteBalanceMode,
    pub output_color: OutputColor,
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
    /// Opptakstid som «veggklokke» (kameraets lokale tid) kodet som Unix-sekunder i UTC.
    /// Vises med tidssone UTC for å få riktig klokkeslett.
    pub timestamp: Option<i64>,
    /// Sensorstørrelse etter beskjæring, før rotasjon.
    pub width: u32,
    pub height: u32,
    pub raw_width: u32,
    pub raw_height: u32,
    /// LibRaw-flip: 0 = ingen, 3 = 180°, 5 = 90° mot klokka, 6 = 90° med klokka.
    pub flip: i32,
    pub camera_wb: [f32; 4],
    /// Fujifilm MakerNote FilmMode (f.eks. «Provia / Standard», «Classic Chrome»), hvis tilgjengelig.
    pub fuji_film_mode: Option<String>,
    /// LibRaw black level, per-channel offsets, saturation & detected maximum.
    pub black: u32,
    pub cblack: [u32; 4],
    pub maximum: u32,
    pub data_maximum: u32,
    /// Number of color planes reported by LibRaw (e.g. 1 monochrome, 3 RGB, 4 CYGM/RGBG).
    pub colors: i32,
    /// Row-major 3x4 camera-to-sRGB matrix from LibRaw (`d.color.rgb_cam`).
    pub rgb_cam: [f32; 12],
}

#[derive(Debug, Clone)]
pub struct RawImage {
    pub width: u32,
    pub height: u32,
    /// RGB interleaved, lineær, 0–65535.
    pub data: Vec<u16>,
    pub metadata: RawMetadata,
}

/// Innebygd forhåndsvisning fra RAW-filen. NB: ikke rotert – bruk `RawMetadata::flip`.
#[derive(Debug, Clone)]
pub enum EmbeddedPreview {
    Jpeg(Vec<u8>),
    Rgb8 { width: u32, height: u32, data: Vec<u8> },
}

#[derive(Debug, Clone)]
pub struct RawPreview {
    pub preview: Option<EmbeddedPreview>,
    pub metadata: RawMetadata,
}

pub fn libraw_version() -> String {
    ffi::version()
}

pub fn read_metadata(path: &Path) -> Result<RawMetadata, RawError> {
    let processor = ffi::Processor::open_file(path)?;
    Ok(convert_meta(&processor.metadata()?))
}

/// Metadata + innebygd forhåndsvisning. Mangler forhåndsvisning, blir `preview` `None`.
pub fn extract_preview(path: &Path) -> Result<RawPreview, RawError> {
    let mut processor = ffi::Processor::open_file(path)?;
    let metadata = convert_meta(&processor.metadata()?);
    let preview = match processor.thumbnail() {
        Ok(ffi::ThumbData::Jpeg(data)) => Some(EmbeddedPreview::Jpeg(data)),
        Ok(ffi::ThumbData::Bitmap { width, height, colors, bits, data }) => {
            bitmap_to_rgb8(width, height, colors, bits, data)
        }
        Err(_) => None,
    };
    Ok(RawPreview { preview, metadata })
}

/// Metadata + minste innebygde JPEG >= `min_side` piksler (rask for miniatyrer fra minnekort).
pub fn extract_preview_fast(path: &Path, min_side: u32) -> Result<RawPreview, RawError> {
    let mut processor = ffi::Processor::open_file(path)?;
    let metadata = convert_meta(&processor.metadata()?);
    let preview = match processor.thumbnail_fast(min_side) {
        Ok(ffi::ThumbData::Jpeg(data)) => Some(EmbeddedPreview::Jpeg(data)),
        Ok(ffi::ThumbData::Bitmap { width, height, colors, bits, data }) => {
            bitmap_to_rgb8(width, height, colors, bits, data)
        }
        Err(_) => None,
    };
    Ok(RawPreview { preview, metadata })
}

pub fn decode_file(path: &Path, options: &DecodeOptions) -> Result<RawImage, RawError> {
    let open_start = std::time::Instant::now();
    // Open directly from disk via LibRaw to avoid duplicating the full 60-120 MB RAW file in RAM.
    // Fall back to open_buffer only for paths LibRaw cannot open by UTF-8 CString.
    let processor = match ffi::Processor::open_file(path) {
        Ok(p) => p,
        Err(RawError::InvalidPath(_)) => {
            let buf = read_file(path)?;
            return decode_buffer(buf, options);
        }
        Err(e) => return Err(e),
    };
    let open_ms = open_start.elapsed().as_millis();
    let result = decode_with_processor(processor, options);
    if std::env::var_os("KORNROM_PROFILE_RAW").is_some() {
        eprintln!("KR_RAW_PROFILE_V47C6 open_file_ms={open_ms} file={}", path.display());
    }
    result
}

pub fn decode_buffer(buf: Vec<u8>, options: &DecodeOptions) -> Result<RawImage, RawError> {
    let start = std::time::Instant::now();
    let processor = ffi::Processor::open(buf)?;
    let open_ms = start.elapsed().as_millis();
    let result = decode_with_processor(processor, options);
    if std::env::var_os("KORNROM_PROFILE_RAW").is_some() {
        eprintln!("KR_RAW_PROFILE_V47C6 open_buffer_ms={open_ms}");
    }
    result
}

fn decode_with_processor(mut processor: ffi::Processor, options: &DecodeOptions) -> Result<RawImage, RawError> {
    let meta_start = std::time::Instant::now();
    let metadata = convert_meta(&processor.metadata()?);
    let metadata_ms = meta_start.elapsed().as_millis();
    let process_start = std::time::Instant::now();
    let info = processor.process_with_raw_options(
        options.half_size, options.demosaic.libraw_quality(),
        options.highlight.as_libraw(), options.white_balance.as_libraw(),
        options.output_color.as_libraw(),
    )?;
    let process_ms = process_start.elapsed().as_millis();
    let copy_start = std::time::Instant::now();
    let data = processor.copy_rgb16(&info)?;
    let copy_ms = copy_start.elapsed().as_millis();
    if std::env::var_os("KORNROM_PROFILE_RAW").is_some() {
        eprintln!("KR_RAW_PROFILE_V47C6 metadata_ms={metadata_ms} process_ms={process_ms} copy_ms={copy_ms} rgb_mib={:.1} dims={}x{} half_size={}",
            data.len() as f64 * 2.0 / 1_048_576.0, info.width, info.height, options.half_size);
    }
    Ok(RawImage { width: info.width, height: info.height, data, metadata })
}

fn bitmap_to_rgb8(width: u32, height: u32, colors: i32, bits: i32, data: Vec<u8>) -> Option<EmbeddedPreview> {
    if bits != 8 {
        return None;
    }
    let pixels = (width as usize).checked_mul(height as usize)?;
    match colors {
        3 if data.len() >= pixels * 3 => {
            let mut data = data;
            data.truncate(pixels * 3);
            Some(EmbeddedPreview::Rgb8 { width, height, data })
        }
        1 if data.len() >= pixels => {
            let rgb = data[..pixels].iter().flat_map(|&v| [v, v, v]).collect();
            Some(EmbeddedPreview::Rgb8 { width, height, data: rgb })
        }
        _ => None,
    }
}

fn read_file(path: &Path) -> Result<Vec<u8>, RawError> {
    std::fs::read(path).map_err(|source| RawError::Io { path: path.to_path_buf(), source })
}

fn positive(v: f32) -> Option<f32> {
    (v.is_finite() && v > 0.0).then_some(v)
}

pub fn decode_fuji_film_mode(code: i32) -> Option<String> {
    let label = match code {
        0x000 => "Provia / Standard",
        0x100 => "Studio Portrait",
        0x110 => "Studio Portrait Enhanced Skin Tone",
        0x120 => "Astia / Soft",
        0x130 => "Studio Portrait Increased Sharpness",
        0x200 => "Fujichrome / Velvia",
        0x300 => "Studio Portrait Ex",
        0x400 => "Velvia / Vivid",
        0x500 => "Pro Neg. Std",
        0x501 => "Pro Neg. Hi",
        0x600 => "Classic Chrome",
        0x700 => "Eterna / Cinema",
        0x800 => "Classic Negative",
        0x900 => "Eterna Bleach Bypass",
        0xA00 => "Nostalgic Neg.",
        0xB00 => "Reala Ace",
        _ => return None,
    };
    Some(label.to_string())
}

fn convert_meta(m: &ffi::KrMeta) -> RawMetadata {
    let make = ffi::array_to_string(&m.make);
    let is_fuji = make.to_ascii_uppercase().contains("FUJI");
    let fuji_film_mode = if is_fuji && m.fuji_film_mode != 0xFFFF {
        decode_fuji_film_mode(m.fuji_film_mode)
    } else {
        None
    };
    let lens = ffi::array_to_string(&m.lens);
    let [y, mo, d, h, mi, s] = m.local_time;
    let timestamp = if y > 1900 {
        timeutil::civil_to_unix(
            i64::from(y),
            i64::from(mo),
            i64::from(d),
            i64::from(h),
            i64::from(mi),
            i64::from(s),
        )
    } else {
        None
    };
    RawMetadata {
        make,
        model: ffi::array_to_string(&m.model),
        lens: (!lens.is_empty()).then_some(lens),
        iso: positive(m.iso),
        shutter_s: positive(m.shutter),
        aperture: positive(m.aperture),
        focal_mm: positive(m.focal_len),
        timestamp,
        width: u32::try_from(m.width).unwrap_or(0),
        height: u32::try_from(m.height).unwrap_or(0),
        raw_width: u32::try_from(m.raw_width).unwrap_or(0),
        raw_height: u32::try_from(m.raw_height).unwrap_or(0),
        flip: m.flip,
        camera_wb: m.cam_mul,
        fuji_film_mode,
        black: m.black,
        cblack: m.cblack,
        maximum: m.maximum,
        data_maximum: m.data_maximum,
        colors: m.colors,
        rgb_cam: m.rgb_cam,
    }
}

/// Dekoder fra én buffer (filen leses bare én gang). Halv oppløsning velges automatisk når
/// den fortsatt gir minst `target_long_side` piksler på lengste side.
/// Decode for preview/export using explicit RAW choices.
/// The legacy function below keeps the old defaults for existing callers.
/// Open directly from disk and decode with automatic half-size selection when
/// half resolution still meets `target_long_side` (avoids duplicating 60–120 MB RAWs in RAM).
pub fn decode_file_for_target_with_options(
    path: &Path, target_long_side: Option<u32>, options: DecodeOptions,
) -> Result<RawImage, RawError> {
    let mut processor = match ffi::Processor::open_file(path) {
        Ok(p) => p,
        Err(RawError::InvalidPath(_)) => {
            let buf = read_file(path)?;
            return decode_buffer_for_target_with_options(buf, target_long_side, options);
        }
        Err(e) => return Err(e),
    };
    let metadata = convert_meta(&processor.metadata()?);
    let half_size = target_long_side.is_some_and(|target| {
        let long = metadata.width.max(metadata.height);
        long > 0 && long / 2 >= target
    });
    let info = processor.process_with_raw_options(
        half_size, options.demosaic.libraw_quality(),
        options.highlight.as_libraw(), options.white_balance.as_libraw(),
        options.output_color.as_libraw(),
    )?;
    let data = processor.copy_rgb16(&info)?;
    Ok(RawImage { width: info.width, height: info.height, data, metadata })
}

pub fn decode_buffer_for_target_with_options(
    buf: Vec<u8>, target_long_side: Option<u32>, options: DecodeOptions,
) -> Result<RawImage, RawError> {
    let mut processor = ffi::Processor::open(buf)?;
    let metadata = convert_meta(&processor.metadata()?);
    let half_size = target_long_side.is_some_and(|target| {
        let long = metadata.width.max(metadata.height);
        long > 0 && long / 2 >= target
    });
    let info = processor.process_with_raw_options(
        half_size, options.demosaic.libraw_quality(),
        options.highlight.as_libraw(), options.white_balance.as_libraw(),
        options.output_color.as_libraw(),
    )?;
    let data = processor.copy_rgb16(&info)?;
    Ok(RawImage { width: info.width, height: info.height, data, metadata })
}

pub fn decode_buffer_for_target(
    buf: Vec<u8>,
    target_long_side: Option<u32>,
    demosaic: Demosaic,
) -> Result<RawImage, RawError> {
    let mut processor = ffi::Processor::open(buf)?;
    let metadata = convert_meta(&processor.metadata()?);
    let half_size = target_long_side.is_some_and(|target| {
        let long = metadata.width.max(metadata.height);
        long > 0 && long / 2 >= target
    });
    let info = processor.process(half_size, demosaic.libraw_quality())?;
    let data = processor.copy_rgb16(&info)?;
    Ok(RawImage { width: info.width, height: info.height, data, metadata })
}

/// Antall tråder LibRaw kan bruke (1 = bygget uten OpenMP).
pub fn libraw_threads() -> i32 {
    ffi::max_threads().max(1)
}

/// Begrenser LibRaws OpenMP-tråder for tråden som kaller. Brukes i miniatyr-poolene,
/// som allerede kjører mange bilder parallelt.
pub fn limit_threads_for_current_thread(n: i32) {
    ffi::set_threads(n);
}


// v4.7C-7: manual opt-in benchmark. Production defaults are untouched.
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn libraw_enum_mappings_match_libraw_contract() {
        assert_eq!(HighlightMode::Off.as_libraw(), 0);
        // LibRaw 0.21.4: 2 = blend_highlights(), NOT 1 (unclip).
        assert_eq!(HighlightMode::Blend.as_libraw(), 2);
        assert_eq!(HighlightMode::Reconstruct.as_libraw(), 3);
        assert_eq!(WhiteBalanceMode::Camera.as_libraw(), 0);
        assert_eq!(WhiteBalanceMode::Auto.as_libraw(), 1);
        assert_eq!(WhiteBalanceMode::Neutral.as_libraw(), 2);
        assert_eq!(OutputColor::Raw.as_libraw(), 0);
        assert_eq!(OutputColor::Srgb.as_libraw(), 1);
        assert_eq!(OutputColor::ProPhoto.as_libraw(), 4);
        assert_eq!(OutputColor::Rec2020.as_libraw(), 8);
        assert_eq!(OutputColor::from_hint(0), OutputColor::Srgb);
        assert_eq!(OutputColor::from_hint(1), OutputColor::Rec2020);
        assert_eq!(OutputColor::from_hint(2), OutputColor::ProPhoto);
        assert_eq!(OutputColor::from_hint(3), OutputColor::Raw);
        assert_eq!(OutputColor::from_hint(99), OutputColor::Srgb);
    }

    #[test]
    fn rec2020_to_srgb_matrix_preserves_d65_neutrals_and_recovers_srgb_primaries() {
        for v in [0.0f32, 0.18, 0.5, 1.0] {
            let out = linear_rec2020_to_srgb_matrix([v, v, v]);
            assert!((out[0] - v).abs() < 1e-6 && (out[1] - v).abs() < 1e-6 && (out[2] - v).abs() < 1e-6);
        }
        // Standard sRGB primaries expressed in linear Rec.2020 (inverse of M_2020->709).
        let srgb_r_in_2020 = [0.62740390, 0.06909729, 0.01639144];
        let srgb_g_in_2020 = [0.32928304, 0.91954040, 0.08801331];
        let srgb_b_in_2020 = [0.04331307, 0.01136232, 0.89559525];
        let r = linear_rec2020_to_srgb_matrix(srgb_r_in_2020);
        let g = linear_rec2020_to_srgb_matrix(srgb_g_in_2020);
        let b = linear_rec2020_to_srgb_matrix(srgb_b_in_2020);
        assert!((r[0] - 1.0).abs() < 1e-5 && r[1].abs() < 1e-5 && r[2].abs() < 1e-5, "r={r:?}");
        assert!(g[0].abs() < 1e-5 && (g[1] - 1.0).abs() < 1e-5 && g[2].abs() < 1e-5, "g={g:?}");
        assert!(b[0].abs() < 1e-5 && b[1].abs() < 1e-5 && (b[2] - 1.0).abs() < 1e-5, "b={b:?}");
    }

    #[test]
    fn convert_meta_preserves_black_white_colors_and_rgb_cam() {
        let mut raw: ffi::KrMeta = unsafe { std::mem::zeroed() };
        raw.black = 512;
        raw.cblack = [1, 2, 3, 4];
        raw.maximum = 16383;
        raw.data_maximum = 15200;
        raw.colors = 3;
        raw.rgb_cam = [1.8, -0.7, -0.1, 0.0, -0.2, 1.4, -0.2, 0.0, 0.0, -0.5, 1.5, 0.0];
        let meta = convert_meta(&raw);
        assert_eq!(meta.black, 512);
        assert_eq!(meta.cblack, [1, 2, 3, 4]);
        assert_eq!(meta.maximum, 16383);
        assert_eq!(meta.data_maximum, 15200);
        assert_eq!(meta.colors, 3);
        assert_eq!(meta.rgb_cam, raw.rgb_cam);
    }
}

#[cfg(test)]
mod v47c7_raw_comparison {
    use super::*;
    use std::time::Instant;

    #[test]
    #[ignore = "Requires KORNROM_TEST_RAW pointing to a disposable RAW test image"]
    fn compare_demosaic_highlights_whitebalance() {
        let path = std::env::var_os("KORNROM_TEST_RAW")
            .map(PathBuf::from).expect("Set KORNROM_TEST_RAW to a RAW test file");
        assert!(path.is_file(), "Test RAW file not found: {}", path.display());
        let configs = [
            ("AHD camera off", Demosaic::Ahd, HighlightMode::Off, WhiteBalanceMode::Camera),
            ("DCB camera off", Demosaic::Dcb, HighlightMode::Off, WhiteBalanceMode::Camera),
            ("AHD camera blend", Demosaic::Ahd, HighlightMode::Blend, WhiteBalanceMode::Camera),
            ("AHD auto off", Demosaic::Ahd, HighlightMode::Off, WhiteBalanceMode::Auto),
        ];
        let mut baseline: Option<Vec<u16>> = None;
        for (label, demosaic, highlight, white_balance) in configs {
            let options = DecodeOptions {
                half_size: false, demosaic, highlight, white_balance,
                output_color: OutputColor::Srgb,
            };
            let start = Instant::now();
            let image = decode_file(&path, &options).expect("RAW decode failed");
            let elapsed = start.elapsed().as_millis();
            let diff = if let Some(reference) = &baseline {
                assert_eq!(reference.len(), image.data.len(), "Different output dimensions");
                let changed = reference.iter().zip(&image.data).filter(|(a,b)| a != b).count();
                let max_diff = reference.iter().zip(&image.data)
                    .map(|(a,b)| a.abs_diff(*b)).max().unwrap_or(0);
                format!("changed_channels={changed} max_channel_delta={max_diff}")
            } else { baseline = Some(image.data.clone()); "baseline".to_string() };
            println!("KR_RAW_COMPARE_V47C7 config={label:?} ms={elapsed} dims={}x{} {diff}", image.width, image.height);
        }
    }
}
