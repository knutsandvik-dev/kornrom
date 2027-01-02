//! Print-ready multi-page PDF 1.4 engine for Skimre's Blog, Print Layout & Zine module.
//! Zero external dependencies (MPL-2.0 clean). Supports:
//!   - Multi-page documents (cover, inner pages, back cover)
//!   - Imposition / folding schemes:
//!       * single      — 1 logical page per PDF page
//!       * half_fold   — 2-up landscape sheets (paired covers/spreads) with fold line
//!       * booklet     — Saddle-stitch 2-up printer's imposition (padded to multiple of 4)
//!       * trifold     — 3-panel brochure / letterfold (outer [4,5,0], inner [1,2,3])
//!       * mini_zine_8 — Classic 1-sheet 8-page folded mini-zine (4x2, top row rotated 180° + cut slit)
//!   - Exact millimeter geometry with MediaBox, BleedBox, and TrimBox
//!   - DeviceRGB (sRGB) and DeviceCMYK (UCR/GCR RGB->CMYK conversion)
//!   - Vector crop marks, registration targets, fold/cut guides, and CMYK color control bar
//!   - Image slots (cover/contain) loaded safely via catalog file_id (deduplicated XObjects)
//!   - Wrapped title, subtitle, and body text (WinAnsi encoding for æøåÆØÅ)

use std::collections::HashMap;
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::PathBuf;

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ColorType, DynamicImage};
use serde::Deserialize;
use tauri::State;

use crate::decode::{self, DecodeHints};
use crate::library::{db, LibraryState};

const MM_TO_PT: f32 = 72.0 / 25.4;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintSlotInput {
    pub file_id: i64,
    pub x_mm: f32,
    pub y_mm: f32,
    pub w_mm: f32,
    pub h_mm: f32,
    pub fit: String, // "cover" | "contain"
    #[serde(default = "default_one")]
    pub zoom: f32,
    #[serde(default = "default_half")]
    pub focal_x: f32,
    #[serde(default = "default_half")]
    pub focal_y: f32,
    #[serde(default)]
    pub rotate_deg: u16,
    #[serde(default)]
    pub caption: String,
    #[serde(default)]
    pub border_mm: f32,
    #[serde(default)]
    pub border_hex: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintTextBlockInput {
    pub x_mm: f32,
    pub y_mm: f32,
    pub w_mm: f32,
    #[serde(default)]
    pub text: String,
    #[serde(default = "default_text_size")]
    pub font_size_pt: f32,
    #[serde(default)]
    pub bold: bool,
    #[serde(default = "default_align")]
    pub align: String, // "left" | "center" | "right"
    #[serde(default)]
    pub color_hex: String,
}

fn default_text_size() -> f32 {
    12.0
}

fn default_align() -> String {
    "left".to_string()
}

fn default_one() -> f32 {
    1.0
}

fn default_half() -> f32 {
    0.5
}

fn default_dpi() -> u32 {
    200
}

fn default_jpeg_quality() -> u8 {
    90
}

fn default_page_num_pos() -> String {
    "outer_bottom".to_string()
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintPageInput {
    #[serde(default)]
    pub label: String,
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub text_x_mm: f32,
    #[serde(default)]
    pub text_y_mm: f32,
    #[serde(default)]
    pub text_w_mm: f32,
    #[serde(default)]
    pub paper_hex: String,
    #[serde(default = "default_align")]
    pub text_align: String,
    #[serde(default = "default_one")]
    pub text_font_scale: f32,
    #[serde(default)]
    pub extra_texts: Vec<PrintTextBlockInput>,
    #[serde(default)]
    pub slots: Vec<PrintSlotInput>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintLayoutRequest {
    pub output_path: String,
    pub page_w_mm: f32,
    pub page_h_mm: f32,
    pub bleed_mm: f32,
    pub crop_marks: bool,
    pub color_bar: bool,
    #[serde(default = "default_true")]
    pub fold_guides: bool,
    pub color_mode: String, // "rgb" | "cmyk"
    #[serde(default = "default_imposition")]
    pub imposition: String, // "single" | "half_fold" | "booklet" | "trifold" | "mini_zine_8"
    pub paper_hex: String,  // e.g. "#FFFFFF" or "#F7F4EE"
    #[serde(default = "default_font_family")]
    pub font_family: String, // "sans" | "serif" | "mono"
    #[serde(default)]
    pub grayscale: bool,
    #[serde(default = "default_text_hex")]
    pub text_color_hex: String,
    #[serde(default)]
    pub accent_hex: String,
    #[serde(default)]
    pub style_kind: String, // "punk" | "bw" | "elegant" | "landscape" | "diary" | "coffee" | "noir" | "book" | "exhibition" | "magazine"
    #[serde(default = "default_dpi")]
    pub target_dpi: u32,
    #[serde(default = "default_jpeg_quality")]
    pub jpeg_quality: u8,
    #[serde(default)]
    pub margin_mm: f32,
    #[serde(default)]
    pub gutter_mm: f32,
    #[serde(default)]
    pub page_numbers: bool,
    #[serde(default = "default_page_num_pos")]
    pub page_number_pos: String, // "outer_bottom" | "center_bottom" | "outer_top"
    #[serde(default = "default_true")]
    pub skip_cover_numbers: bool,
    #[serde(default)]
    pub running_header: String,
    #[serde(default)]
    pub running_footer: String,
    #[serde(default)]
    pub qr_enabled: bool,
    #[serde(default)]
    pub qr_url: String,
    #[serde(default = "default_qr_pos")]
    pub qr_position: String, // "br" | "bl" | "tr" | "tl"
    #[serde(default = "default_qr_size_mm")]
    pub qr_size_mm: f32,
    #[serde(default = "default_true")]
    pub qr_white_bg: bool,
    #[serde(default = "default_true")]
    pub qr_on_top: bool,
    /// Utskriftsskarphet: "off" | "low" | "standard" | "high".
    #[serde(default)]
    pub output_sharpening: String,
    #[serde(default)]
    pub pages: Vec<PrintPageInput>,
    // Legacy single-page fallback fields (used only if `pages` is empty)
    #[serde(default)]
    pub title: String,
    #[serde(default)]
    pub subtitle: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub text_x_mm: f32,
    #[serde(default)]
    pub text_y_mm: f32,
    #[serde(default)]
    pub text_w_mm: f32,
    #[serde(default)]
    pub slots: Vec<PrintSlotInput>,
}

fn default_true() -> bool {
    true
}

fn default_imposition() -> String {
    "single".to_string()
}

fn default_font_family() -> String {
    "sans".to_string()
}

fn default_text_hex() -> String {
    "#18181C".to_string()
}

fn default_qr_pos() -> String {
    "br".to_string()
}

fn default_qr_size_mm() -> f32 {
    16.0
}

fn effective_pages(req: &PrintLayoutRequest) -> Vec<PrintPageInput> {
    if !req.pages.is_empty() {
        return req.pages.clone();
    }
    vec![PrintPageInput {
        label: "Side 1".into(),
        title: req.title.clone(),
        subtitle: req.subtitle.clone(),
        body: req.body.clone(),
        text_x_mm: req.text_x_mm,
        text_y_mm: req.text_y_mm,
        text_w_mm: req.text_w_mm,
        paper_hex: String::new(),
        text_align: "left".into(),
        text_font_scale: 1.0,
        extra_texts: Vec::new(),
        slots: req.slots.clone(),
    }]
}

fn mm(v: f32) -> f32 {
    v * MM_TO_PT
}

fn parse_hex(hex: &str) -> (f32, f32, f32) {
    let h = hex.trim().trim_start_matches('#');
    if h.len() != 6 {
        return (1.0, 1.0, 1.0);
    }
    let r = u8::from_str_radix(&h[0..2], 16).unwrap_or(255) as f32 / 255.0;
    let g = u8::from_str_radix(&h[2..4], 16).unwrap_or(255) as f32 / 255.0;
    let b = u8::from_str_radix(&h[4..6], 16).unwrap_or(255) as f32 / 255.0;
    (r, g, b)
}

/// UCR/GCR RGB (0..1) -> CMYK (0..1) conversion suitable for offset print proofs.
pub fn rgb_to_cmyk(r: f32, g: f32, b: f32) -> (f32, f32, f32, f32) {
    let k = 1.0 - r.max(g).max(b);
    if k >= 0.999 {
        return (0.0, 0.0, 0.0, 1.0);
    }
    let inv = 1.0 / (1.0 - k);
    let c = ((1.0 - r - k) * inv).clamp(0.0, 1.0);
    let m = ((1.0 - g - k) * inv).clamp(0.0, 1.0);
    let y = ((1.0 - b - k) * inv).clamp(0.0, 1.0);
    (c, m, y, k.clamp(0.0, 1.0))
}

fn pdf_escape(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    for ch in text.chars() {
        let b = match ch {
            '(' => { out.extend_from_slice(b"\\("); continue; }
            ')' => { out.extend_from_slice(b"\\)"); continue; }
            '\\' => { out.extend_from_slice(b"\\\\"); continue; }
            '\n' | '\r' => b' ',
            c if (c as u32) < 256 => c as u8,
            '–' | '—' => 0x96,
            '•' | '·' => 0xB7,
            '«' => 0xAB,
            '»' => 0xBB,
            '…' => 0x85,
            'č' | 'ć' => b'c',
            'Č' | 'Ć' => b'C',
            'š' => b's',
            'Š' => b'S',
            'ž' => b'z',
            'Ž' => b'Z',
            'đ' => b'd',
            'Đ' => b'D',
            'á' => 0xE1,
            'Á' => 0xC1,
            'ŋ' => b'n',
            'Ŋ' => b'N',
            'ŧ' => b't',
            'Ŧ' => b'T',
            _ => b'?',
        };
        out.push(b);
    }
    out
}

fn wrap_text(text: &str, max_chars: usize) -> Vec<String> {
    let mut lines = Vec::new();
    for para in text.split('\n') {
        let trimmed = para.trim();
        if trimmed.is_empty() {
            lines.push(String::new());
            continue;
        }
        let mut cur = String::new();
        for word in trimmed.split_whitespace() {
            if cur.is_empty() {
                cur.push_str(word);
            } else if cur.chars().count() + 1 + word.chars().count() <= max_chars {
                cur.push(' ');
                cur.push_str(word);
            } else {
                lines.push(cur);
                cur = word.to_string();
            }
        }
        if !cur.is_empty() {
            lines.push(cur);
        }
    }
    lines
}

fn push_color(ops: &mut Vec<u8>, hex: &str, cmyk: bool, stroke: bool) {
    let (r, g, b) = parse_hex(hex);
    if cmyk {
        let (c, m, y, k) = rgb_to_cmyk(r, g, b);
        let op = if stroke { "K" } else { "k" };
        let _ = write!(ops, "{c:.3} {m:.3} {y:.3} {k:.3} {op} ");
    } else {
        let op = if stroke { "RG" } else { "rg" };
        let _ = write!(ops, "{r:.3} {g:.3} {b:.3} {op} ");
    }
}

fn push_text(ops: &mut Vec<u8>, font: &str, size_pt: f32, x_pt: f32, y_pt: f32, text: &str, color_hex: &str, cmyk: bool) {
    if text.trim().is_empty() {
        return;
    }
    push_color(ops, color_hex, cmyk, false);
    let _ = write!(ops, "BT /{font} {size_pt:.1} Tf 1 0 0 1 {x_pt:.2} {y_pt:.2} Tm (");
    ops.extend_from_slice(&pdf_escape(text));
    let _ = writeln!(ops, ") Tj ET");
}

struct EncodedImage {
    w: u32,
    h: u32,
    data: Vec<u8>,
    cmyk: bool,
    flate: bool,
}

fn crop_for_cover_zoom(
    img: &DynamicImage,
    tw: u32,
    th: u32,
    zoom: f32,
    focal_x: f32,
    focal_y: f32,
) -> DynamicImage {
    let iw = img.width().max(1) as f32;
    let ih = img.height().max(1) as f32;
    let target_r = tw.max(1) as f32 / th.max(1) as f32;
    let src_r = iw / ih;
    let (base_w, base_h) = if src_r > target_r {
        (ih * target_r, ih)
    } else {
        (iw, iw / target_r)
    };
    let z = if zoom.is_finite() { zoom.clamp(1.0, 3.0) } else { 1.0 };
    let cw = (base_w / z).max(1.0).min(iw);
    let ch = (base_h / z).max(1.0).min(ih);
    let fx = if focal_x.is_finite() { focal_x.clamp(0.0, 1.0) } else { 0.5 };
    let fy = if focal_y.is_finite() { focal_y.clamp(0.0, 1.0) } else { 0.5 };
    let x0 = ((iw - cw) * fx).round().max(0.0).min((iw - cw).max(0.0)) as u32;
    let y0 = ((ih - ch) * fy).round().max(0.0).min((ih - ch).max(0.0)) as u32;
    let cw_u = (cw.round() as u32).max(1).min(img.width().saturating_sub(x0).max(1));
    let ch_u = (ch.round() as u32).max(1).min(img.height().saturating_sub(y0).max(1));
    img.crop_imm(x0, y0, cw_u, ch_u).resize_exact(tw.max(1), th.max(1), FilterType::Lanczos3)
}

fn srgb_lut() -> &'static [u8; 4096] {
    static LUT: std::sync::OnceLock<[u8; 4096]> = std::sync::OnceLock::new();
    LUT.get_or_init(|| {
        let mut table = [0u8; 4096];
        for (i, slot) in table.iter_mut().enumerate() {
            let x = i as f32 / 4095.0;
            let s = if x <= 0.0031308 { 12.92 * x } else { 1.055 * x.powf(1.0 / 2.4) - 0.055 };
            *slot = (s * 255.0 + 0.5).clamp(0.0, 255.0) as u8;
        }
        table
    })
}

#[inline]
fn linear_to_srgb_u8(v: f32, lut: &[u8; 4096]) -> u8 {
    let idx = (v.clamp(0.0, 1.0) * 4095.0 + 0.5) as usize;
    lut[idx.min(4095)]
}

#[allow(clippy::too_many_arguments)]
fn encode_slot_image(
    img: &decode::LinearImage,
    target_w_px: u32,
    target_h_px: u32,
    fit: &str,
    zoom: f32,
    focal_x: f32,
    focal_y: f32,
    rotate_deg: u16,
    cmyk: bool,
    grayscale: bool,
    jpeg_quality: u8,
    max_dim_override: u32,
    sharpen: &str,
) -> Result<EncodedImage, String> {
    use rayon::prelude::*;
    let lut = srgb_lut();
    let rgb8: Vec<u8> = img
        .data
        .par_chunks_exact(3)
        .flat_map_iter(|chunk| {
            let r = linear_to_srgb_u8(chunk[0], lut);
            let g = linear_to_srgb_u8(chunk[1], lut);
            let b = linear_to_srgb_u8(chunk[2], lut);
            if grayscale {
                let l = (0.299 * r as f32 + 0.587 * g as f32 + 0.114 * b as f32) / 255.0;
                // Gentle analog punch for B&W zine contrast
                let p = (((l - 0.5) * 1.08 + 0.5).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
                [p, p, p]
            } else {
                [r, g, b]
            }
        })
        .collect();
    let buf = image::RgbImage::from_raw(img.width, img.height, rgb8)
        .ok_or_else(|| "Ugyldig bildedimensjon".to_string())?;
    encode_rgb_image_buf(
        buf,
        target_w_px,
        target_h_px,
        fit,
        zoom,
        focal_x,
        focal_y,
        rotate_deg,
        cmyk,
        grayscale,
        jpeg_quality,
        max_dim_override,
        sharpen,
    )
}

/// Utskriftsskarphet (uskarp maske) tilpasset papir: (sigma, terskel).
fn sharpen_params(level: &str) -> Option<(f32, i32)> {
    match level {
        "low" => Some((0.6, 3)),
        "standard" => Some((0.9, 2)),
        "high" => Some((1.3, 1)),
        _ => None,
    }
}

#[allow(clippy::too_many_arguments)]
fn encode_rgb_image_buf(
    mut buf: image::RgbImage,
    target_w_px: u32,
    target_h_px: u32,
    fit: &str,
    zoom: f32,
    focal_x: f32,
    focal_y: f32,
    rotate_deg: u16,
    cmyk: bool,
    grayscale: bool,
    jpeg_quality: u8,
    max_dim_override: u32,
    sharpen: &str,
) -> Result<EncodedImage, String> {
    if grayscale {
        for px in buf.pixels_mut() {
            let l = (0.299 * px[0] as f32 + 0.587 * px[1] as f32 + 0.114 * px[2] as f32) / 255.0;
            let p = (((l - 0.5) * 1.08 + 0.5).clamp(0.0, 1.0) * 255.0 + 0.5) as u8;
            *px = image::Rgb([p, p, p]);
        }
    }
    let dyn_img = match rotate_deg % 360 {
        90 => DynamicImage::ImageRgb8(buf).rotate90(),
        180 => DynamicImage::ImageRgb8(buf).rotate180(),
        270 => DynamicImage::ImageRgb8(buf).rotate270(),
        _ => DynamicImage::ImageRgb8(buf),
    };

    // With FlateDecode compression, CMYK can safely render at much higher DPI without bloated files.
    let max_dim = if cmyk { max_dim_override.min(1800) } else { max_dim_override.min(2800) };
    let scale_down = (max_dim as f32 / target_w_px.max(target_h_px).max(1) as f32).min(1.0);
    let tw = ((target_w_px as f32 * scale_down).round() as u32).max(1);
    let th = ((target_h_px as f32 * scale_down).round() as u32).max(1);

    let prepared = if fit == "cover" {
        crop_for_cover_zoom(&dyn_img, tw, th, zoom, focal_x, focal_y)
    } else {
        dyn_img.resize(tw, th, FilterType::Lanczos3)
    };
    // Skarphet legges på etter skalering til endelig utskriftsoppløsning.
    let prepared = match sharpen_params(sharpen) {
        Some((sigma, threshold)) => prepared.unsharpen(sigma, threshold),
        None => prepared,
    };
    let final_rgb = prepared.to_rgb8();
    let (w, h) = (final_rgb.width(), final_rgb.height());

    if cmyk {
        let mut cmyk_bytes = Vec::with_capacity((w * h * 4) as usize);
        for px in final_rgb.pixels() {
            let (c, m, y, k) = rgb_to_cmyk(
                px[0] as f32 / 255.0,
                px[1] as f32 / 255.0,
                px[2] as f32 / 255.0,
            );
            cmyk_bytes.push((c * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
            cmyk_bytes.push((m * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
            cmyk_bytes.push((y * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
            cmyk_bytes.push((k * 255.0 + 0.5).clamp(0.0, 255.0) as u8);
        }
        let mut enc = flate2::write::ZlibEncoder::new(Vec::new(), flate2::Compression::fast());
        enc.write_all(&cmyk_bytes)
            .map_err(|e| format!("CMYK-komprimering feilet: {e}"))?;
        let compressed = enc
            .finish()
            .map_err(|e| format!("CMYK-komprimering feilet: {e}"))?;
        Ok(EncodedImage { w, h, data: compressed, cmyk: true, flate: true })
    } else {
        let mut jpeg = Vec::new();
        let q = jpeg_quality.clamp(70, 98);
        let mut enc = JpegEncoder::new_with_quality(&mut jpeg, q);
        enc.encode(&final_rgb, w, h, ColorType::Rgb8.into())
            .map_err(|e| format!("JPEG-koding feilet: {e}"))?;
        Ok(EncodedImage { w, h, data: jpeg, cmyk: false, flate: false })
    }
}

fn draw_style_background(ops: &mut Vec<u8>, style: &str, w: f32, h: f32, cmyk: bool) {
    match style {
        "punk" => {
            // Xerox halftone dot grid + diagonal corner hazard stripes
            push_color(ops, "#181818", cmyk, false);
            let step = mm(10.0);
            let mut y = step * 0.5;
            while y < h {
                let mut x = step * 0.5;
                while x < w {
                    let _ = writeln!(ops, "{x:.1} {y:.1} 0.9 0.9 re f");
                    x += step;
                }
                y += step;
            }
            push_color(ops, "#F2D600", cmyk, false);
            let _ = writeln!(ops, "0 {:.1} {w:.1} {:.1} re f", h - mm(7.0), mm(7.0));
            push_color(ops, "#D92B2B", cmyk, false);
            let _ = writeln!(ops, "0 0 {w:.1} {:.1} re f", mm(4.5));
        }
        "bw" => {
            // Subtle 35mm film sprocket holes along left and right edges
            push_color(ops, "#141416", cmyk, false);
            let _ = writeln!(ops, "0 0 {:.1} {h:.1} re f {:.1} 0 {:.1} {h:.1} re f", mm(6.5), w - mm(6.5), mm(6.5));
            push_color(ops, "#FFFFFF", cmyk, false);
            let mut y = mm(5.0);
            while y + mm(4.0) < h {
                let _ = writeln!(ops, "{:.1} {y:.1} {:.1} {:.1} re f", mm(1.8), mm(2.8), mm(3.6));
                let _ = writeln!(ops, "{:.1} {y:.1} {:.1} {:.1} re f", w - mm(4.6), mm(2.8), mm(3.6));
                y += mm(9.5);
            }
        }
        "diary" => {
            // Ruled notebook lines + subtle pink margin line
            push_color(ops, "#D5C8B2", cmyk, true);
            let _ = writeln!(ops, "0.35 w");
            let mut y = mm(12.0);
            while y < h - mm(8.0) {
                let _ = writeln!(ops, "0 {y:.1} m {w:.1} {y:.1} l S");
                y += mm(7.5);
            }
            push_color(ops, "#C98574", cmyk, true);
            let _ = writeln!(ops, "0.5 w {:.1} 0 m {:.1} {h:.1} l S", mm(14.0), mm(14.0));
        }
        "exhibition" => {
            // Architectural drafting grid
            push_color(ops, "#E5E5E8", cmyk, true);
            let _ = writeln!(ops, "0.25 w");
            let step = mm(12.0);
            let mut x = step;
            while x < w {
                let _ = writeln!(ops, "{x:.1} 0 m {x:.1} {h:.1} l S");
                x += step;
            }
            let mut y = step;
            while y < h {
                let _ = writeln!(ops, "0 {y:.1} m {w:.1} {y:.1} l S");
                y += step;
            }
        }
        "landscape" => {
            // Subtle topographic horizon lines
            push_color(ops, "#C9D3D8", cmyk, true);
            let _ = writeln!(ops, "0.35 w");
            for i in 0..5 {
                let by = mm(8.0) + i as f32 * mm(3.8);
                let _ = writeln!(ops, "0 {by:.1} m {:.1} {:.1} {:.1} {:.1} {w:.1} {by:.1} c S", w * 0.3, by + mm(2.5), w * 0.7, by - mm(2.0));
            }
        }
        "elegant" => {
            // Outer double hairline bronze page border
            push_color(ops, "#B89A6C", cmyk, true);
            let m1 = mm(5.5);
            let m2 = mm(7.0);
            let _ = writeln!(ops, "0.6 w {m1:.1} {m1:.1} {:.1} {:.1} re S 0.25 w {m2:.1} {m2:.1} {:.1} {:.1} re S", w - 2.0 * m1, h - 2.0 * m1, w - 2.0 * m2, h - 2.0 * m2);
        }
        "noir" => {
            // Subtle darkroom gold perimeter rule
            push_color(ops, "#C9A26B", cmyk, true);
            let m = mm(6.0);
            let _ = writeln!(ops, "0.4 w {m:.1} {m:.1} {:.1} {:.1} re S", w - 2.0 * m, h - 2.0 * m);
        }
        "magazine" => {
            // Bold editorial top stripe
            push_color(ops, "#C85A3A", cmyk, false);
            let _ = writeln!(ops, "0 {:.1} {w:.1} {:.1} re f", h - mm(5.5), mm(5.5));
        }
        _ => {}
    }
}

fn draw_style_frame(ops: &mut Vec<u8>, style: &str, dx: f32, dy: f32, dw: f32, dh: f32, idx: usize, cmyk: bool) {
    match style {
        "punk" => {
            // Bold jagged/offset photocopy shadow + ragged border + masking tape corners
            push_color(ops, "#111113", cmyk, false);
            let _ = writeln!(ops, "{:.1} {:.1} {dw:.1} {dh:.1} re f", dx + mm(1.6), dy - mm(1.6));
            push_color(ops, "#111113", cmyk, true);
            let _ = writeln!(ops, "1.8 w");
            // Hand-torn jagged border approximation
            let j = mm(1.4);
            let _ = writeln!(ops, "{:.1} {:.1} m {:.1} {:.1} l {:.1} {:.1} l {:.1} {:.1} l {:.1} {:.1} l {:.1} {:.1} l {:.1} {:.1} l {:.1} {:.1} l h S",
                dx - j * 0.5, dy,
                dx + dw * 0.35, dy - j,
                dx + dw * 0.72, dy + j * 0.4,
                dx + dw + j * 0.4, dy - j * 0.3,
                dx + dw, dy + dh * 0.55,
                dx + dw + j * 0.6, dy + dh + j * 0.3,
                dx + dw * 0.48, dy + dh - j * 0.6,
                dx - j * 0.4, dy + dh + j * 0.4,
            );
            // Masking tape strips at top-left & bottom-right
            push_color(ops, "#F2D600", cmyk, false);
            let tw = mm(12.0);
            let th = mm(4.2);
            let _ = writeln!(ops, "q 0.96 -0.26 0.26 0.96 {:.1} {:.1} cm 0 0 {tw:.1} {th:.1} re f Q", dx - mm(2.5), dy + dh - mm(1.5));
            let _ = writeln!(ops, "q 0.96 0.26 -0.26 0.96 {:.1} {:.1} cm 0 0 {tw:.1} {th:.1} re f Q", dx + dw - mm(9.5), dy - mm(2.0));
        }
        "diary" => {
            // Polaroid thick white bottom mat + washi tape
            push_color(ops, "#FFFFFF", cmyk, false);
            let p = mm(2.5);
            let bot = mm(8.0);
            let _ = writeln!(ops, "{:.1} {:.1} {:.1} {:.1} re f", dx - p, dy - bot, dw + 2.0 * p, dh + p + bot);
            push_color(ops, "#CBB99B", cmyk, true);
            let _ = writeln!(ops, "0.4 w {:.1} {:.1} {:.1} {:.1} re S", dx - p, dy - bot, dw + 2.0 * p, dh + p + bot);
            push_color(ops, "#D8BFA3", cmyk, false);
            let _ = writeln!(ops, "q 0.98 0.17 -0.17 0.98 {:.1} {:.1} cm 0 0 {:.1} {:.1} re f Q", dx + dw * 0.5 - mm(7.0), dy + dh + mm(0.8), mm(14.0), mm(3.8));
        }
        "bw" => {
            push_color(ops, "#111113", cmyk, true);
            let _ = writeln!(ops, "1.1 w {dx:.1} {dy:.1} {dw:.1} {dh:.1} re S");
        }
        "elegant" => {
            push_color(ops, "#9C7A4C", cmyk, true);
            let g = mm(1.2);
            let _ = writeln!(ops, "0.5 w {:.1} {:.1} {:.1} {:.1} re S", dx - g, dy - g, dw + 2.0 * g, dh + 2.0 * g);
        }
        "noir" => {
            // Champagne gold L-brackets around floating plate
            push_color(ops, "#C9A26B", cmyk, true);
            let b = mm(4.5);
            let o = mm(1.5);
            let _ = writeln!(ops, "0.9 w");
            let _ = writeln!(ops, "{:.1} {:.1} m {:.1} {:.1} l {:.1} {:.1} l S", dx - o, dy - o + b, dx - o, dy - o, dx - o + b, dy - o);
            let _ = writeln!(ops, "{:.1} {:.1} m {:.1} {:.1} l {:.1} {:.1} l S", dx + dw + o - b, dy - o, dx + dw + o, dy - o, dx + dw + o, dy - o + b);
            let _ = writeln!(ops, "{:.1} {:.1} m {:.1} {:.1} l {:.1} {:.1} l S", dx - o, dy + dh + o - b, dx - o, dy + dh + o, dx - o + b, dy + dh + o);
            let _ = writeln!(ops, "{:.1} {:.1} m {:.1} {:.1} l {:.1} {:.1} l S", dx + dw + o - b, dy + dh + o, dx + dw + o, dy + dh + o, dx + dw + o, dy + dh + o - b);
        }
        "exhibition" => {
            push_color(ops, "#202026", cmyk, true);
            let _ = writeln!(ops, "0.8 w {dx:.1} {dy:.1} {dw:.1} {dh:.1} re S");
            if idx == 0 {
                // Signature red gallery dot
                push_color(ops, "#D92B2B", cmyk, false);
                let _ = writeln!(ops, "{:.1} {:.1} {:.1} {:.1} re f", dx + dw - mm(3.6), dy - mm(4.6), mm(2.8), mm(2.8));
            }
        }
        "coffee" | "book" => {
            push_color(ops, "#D8D4CC", cmyk, true);
            let _ = writeln!(ops, "0.4 w {:.1} {:.1} {:.1} {:.1} re S", dx - mm(0.8), dy - mm(0.8), dw + mm(1.6), dh + mm(1.6));
        }
        _ => {}
    }
}

/// Renders one logical page in local coordinates [0..page_w_pt, 0..page_h_pt].
#[allow(clippy::too_many_arguments)]
fn draw_logical_page(
    ops: &mut Vec<u8>,
    page: &PrintPageInput,
    page_w_pt: f32,
    page_h_pt: f32,
    cmyk: bool,
    text_hex: &str,
    accent_hex: &str,
    style_kind: &str,
    req: &PrintLayoutRequest,
    total_pages: usize,
    img_map: &HashMap<(usize, usize), (usize, u32, u32)>,
    page_idx: usize,
    used_xobjs: &mut Vec<usize>,
) {
    // Clip to logical page rect so full-bleed photos stay tidy inside panel borders
    let _ = writeln!(ops, "q 0 0 {page_w_pt:.2} {page_h_pt:.2} re W n");
    if !page.paper_hex.trim().is_empty() {
        push_color(ops, page.paper_hex.trim(), cmyk, false);
        let _ = writeln!(ops, "0 0 {page_w_pt:.2} {page_h_pt:.2} re f");
    }
    draw_style_background(ops, style_kind, page_w_pt, page_h_pt, cmyk);

    if !req.qr_on_top && req.qr_enabled && !req.qr_url.trim().is_empty() {
        draw_qr_overlay_pdf(ops, req, page_w_pt, page_h_pt, cmyk);
    }

    for (slot_idx, slot) in page.slots.iter().enumerate() {
        let Some(&(im_id, iw, ih)) = img_map.get(&(page_idx, slot_idx)) else { continue };
        let sx = mm(slot.x_mm);
        let sw = mm(slot.w_mm.max(1.0));
        let sh = mm(slot.h_mm.max(1.0));
        let sy = page_h_pt - mm(slot.y_mm) - sh;

        let (dw, dh, dx, dy) = if slot.fit == "contain" {
            let ratio = iw as f32 / ih.max(1) as f32;
            let box_r = sw / sh;
            if ratio > box_r {
                let h = sw / ratio;
                (sw, h, sx, sy + (sh - h) * 0.5)
            } else {
                let w = sh * ratio;
                (w, sh, sx + (sw - w) * 0.5, sy)
            }
        } else {
            (sw, sh, sx, sy)
        };
        if style_kind == "diary" {
            draw_style_frame(ops, style_kind, dx, dy, dw, dh, slot_idx, cmyk);
            let _ = writeln!(ops, "q {dw:.2} 0 0 {dh:.2} {dx:.2} {dy:.2} cm /Im{im_id} Do Q");
        } else {
            let _ = writeln!(ops, "q {dw:.2} 0 0 {dh:.2} {dx:.2} {dy:.2} cm /Im{im_id} Do Q");
            draw_style_frame(ops, style_kind, dx, dy, dw, dh, slot_idx, cmyk);
        }
        if slot.border_mm > 0.05 {
            let b_hex = if slot.border_hex.trim().is_empty() { text_hex } else { slot.border_hex.trim() };
            push_color(ops, b_hex, cmyk, true);
            let bw = mm(slot.border_mm.clamp(0.1, 8.0));
            let _ = writeln!(ops, "{bw:.2} w {dx:.2} {dy:.2} {dw:.2} {dh:.2} re S");
        }
        if !slot.caption.trim().is_empty() && dy > mm(5.0) {
            let max_chars = ((slot.w_mm / 1.4).round() as usize).clamp(16, 90);
            let cap_line = wrap_text(slot.caption.trim(), max_chars)
                .into_iter()
                .next()
                .unwrap_or_default();
            if !cap_line.is_empty() {
                push_text(ops, "F1", 7.0, dx, dy - 9.5, &cap_line, text_hex, cmyk);
            }
        }
        if !used_xobjs.contains(&im_id) {
            used_xobjs.push(im_id);
        }
    }

    // Typography (title, subtitle, body) + style-specific label/accent treatment
    let tx = mm(page.text_x_mm);
    let tw_pt = mm(page.text_w_mm.max(20.0));
    let fscale = if page.text_font_scale.is_finite() {
        page.text_font_scale.clamp(0.5, 2.5)
    } else {
        1.0
    };
    let align_x = |line: &str, size: f32, base_x: f32, box_w: f32, align: &str| -> f32 {
        let est_w = (line.chars().count() as f32 * size * 0.52).min(box_w);
        match align {
            "center" => base_x + (box_w - est_w) * 0.5,
            "right" => base_x + (box_w - est_w).max(0.0),
            _ => base_x,
        }
    };
    let main_align = page.text_align.as_str();
    let mut cursor_y = page_h_pt - mm(page.text_y_mm) - 18.0 * fscale;
    if style_kind == "punk" && !page.title.trim().is_empty() {
        // Real black Dymo embossed tape label behind title!
        let sz = 18.0 * fscale;
        let est_w = (page.title.chars().count() as f32 * sz * 0.65 + 16.0).min(tw_pt);
        let lx = align_x(&page.title, sz, tx, tw_pt, main_align);
        push_color(ops, "#111113", cmyk, false);
        let _ = writeln!(ops, "{:.2} {:.2} {est_w:.2} {:.2} re f", lx - 5.0, cursor_y - 6.0, sz + 8.0);
        push_text(ops, "F2", sz, lx + 2.0, cursor_y + 1.0, &page.title.to_uppercase(), "#F5F5F0", cmyk);
        cursor_y -= 24.0 * fscale;
    } else if style_kind == "magazine" && !page.title.trim().is_empty() {
        let sz = 18.5 * fscale;
        let est_w = (page.title.chars().count() as f32 * sz * 0.62 + 16.0).min(tw_pt);
        let lx = align_x(&page.title, sz, tx, tw_pt, main_align);
        push_color(ops, if accent_hex.is_empty() { "#C85A3A" } else { accent_hex }, cmyk, false);
        let _ = writeln!(ops, "{:.2} {:.2} {est_w:.2} {:.2} re f", lx - 5.0, cursor_y - 6.0, sz + 8.0);
        push_text(ops, "F2", sz, lx + 2.0, cursor_y + 1.0, &page.title, "#FFFFFF", cmyk);
        cursor_y -= 22.0 * fscale;
    } else {
        if !accent_hex.trim().is_empty() && (!page.title.trim().is_empty() || !page.subtitle.trim().is_empty()) {
            push_color(ops, accent_hex, cmyk, false);
            let bar_w = mm(18.0).min(tw_pt);
            let bx = match main_align {
                "center" => tx + (tw_pt - bar_w) * 0.5,
                "right" => tx + (tw_pt - bar_w),
                _ => tx,
            };
            let _ = writeln!(ops, "{bx:.2} {:.2} {bar_w:.2} 2.2 re f", cursor_y + 18.0 * fscale);
        }
        if !page.title.trim().is_empty() {
            let sz = 20.0 * fscale;
            let ttxt = if style_kind == "bw" { page.title.to_uppercase() } else { page.title.clone() };
            let lx = align_x(&ttxt, sz, tx, tw_pt, main_align);
            push_text(ops, "F2", sz, lx, cursor_y, &ttxt, text_hex, cmyk);
            cursor_y -= 18.0 * fscale;
        }
    }
    if !page.subtitle.trim().is_empty() {
        if style_kind == "punk" {
            let sz = 10.0 * fscale;
            let est_w = (page.subtitle.chars().count() as f32 * sz * 0.72 + 12.0).min(tw_pt);
            let lx = align_x(&page.subtitle, sz, tx, tw_pt, main_align);
            push_color(ops, "#D92B2B", cmyk, false);
            let _ = writeln!(ops, "{:.2} {:.2} {est_w:.2} {:.2} re f", lx - 3.0, cursor_y - 4.0, sz + 6.0);
            push_text(ops, "F2", sz, lx + 2.0, cursor_y + 0.5, &page.subtitle.to_uppercase(), "#FFFFFF", cmyk);
            cursor_y -= 18.0 * fscale;
        } else {
            let sz = 11.5 * fscale;
            let lx = align_x(&page.subtitle, sz, tx, tw_pt, main_align);
            push_text(ops, "F1", sz, lx, cursor_y, &page.subtitle, text_hex, cmyk);
            cursor_y -= 16.0 * fscale;
        }
    }
    if !page.body.trim().is_empty() {
        let sz = 9.5 * fscale;
        let chars_per_line = ((page.text_w_mm.max(30.0) / (1.9 * fscale)).round() as usize).clamp(14, 120);
        for line in wrap_text(&page.body, chars_per_line) {
            if cursor_y < mm(6.0) { break; }
            if !line.is_empty() {
                let lx = align_x(&line, sz, tx, tw_pt, main_align);
                push_text(ops, "F1", sz, lx, cursor_y, &line, text_hex, cmyk);
            }
            cursor_y -= 13.0 * fscale;
        }
    }

    // Freeform extra text blocks placed directly on the sheet
    for tb in &page.extra_texts {
        if tb.text.trim().is_empty() {
            continue;
        }
        let fx = mm(tb.x_mm);
        let fw = mm(tb.w_mm.max(12.0));
        let fsz = if tb.font_size_pt.is_finite() { tb.font_size_pt.clamp(6.0, 96.0) } else { 12.0 };
        let fcol = if tb.color_hex.trim().is_empty() { text_hex } else { tb.color_hex.trim() };
        let font_key = if tb.bold { "F2" } else { "F1" };
        let chars_per_line = ((tb.w_mm.max(15.0) / (fsz * 0.2)).round() as usize).clamp(8, 120);
        let mut fy = page_h_pt - mm(tb.y_mm) - fsz;
        for line in wrap_text(&tb.text, chars_per_line) {
            if fy < mm(2.0) { break; }
            if !line.is_empty() {
                let lx = align_x(&line, fsz, fx, fw, &tb.align);
                push_text(ops, font_key, fsz, lx, fy, &line, fcol, cmyk);
            }
            fy -= fsz * 1.28;
        }
    }

    // Running header / footer & automatic page numbers (skip covers when requested)
    let is_cover_or_back = total_pages >= 2 && (page_idx == 0 || page_idx + 1 == total_pages);
    let show_meta = !(req.skip_cover_numbers && is_cover_or_back);
    let margin_edge = mm(req.margin_mm.clamp(6.0, 22.0));
    if show_meta {
        let is_left_page = page_idx % 2 == 1;
        if !req.running_header.trim().is_empty() {
            let hx = if is_left_page { margin_edge } else { (page_w_pt - margin_edge - (req.running_header.chars().count() as f32 * 3.8)).max(margin_edge) };
            push_text(ops, "F1", 7.0, hx, page_h_pt - mm(7.5), req.running_header.trim(), text_hex, cmyk);
        }
        if !req.running_footer.trim().is_empty() {
            let fx = if is_left_page { (page_w_pt - margin_edge - (req.running_footer.chars().count() as f32 * 3.8)).max(margin_edge) } else { margin_edge };
            push_text(ops, "F1", 7.0, fx, mm(6.0), req.running_footer.trim(), text_hex, cmyk);
        }
        if req.page_numbers {
            let num_s = format!("{}", page_idx + 1);
            let nw = num_s.len() as f32 * 4.2;
            let (nx, ny) = match req.page_number_pos.as_str() {
                "center_bottom" => ((page_w_pt - nw) * 0.5, mm(6.0)),
                "outer_top" => {
                    let x = if is_left_page { margin_edge } else { page_w_pt - margin_edge - nw };
                    (x, page_h_pt - mm(7.5))
                }
                _ => {
                    // outer_bottom: mirrored so numbers always sit on the outside edge of a spread
                    let x = if is_left_page { margin_edge } else { page_w_pt - margin_edge - nw };
                    (x, mm(6.0))
                }
            };
            push_text(ops, "F1", 8.0, nx, ny, &num_s, text_hex, cmyk);
        }
    }

    if req.qr_on_top && req.qr_enabled && !req.qr_url.trim().is_empty() {
        draw_qr_overlay_pdf(ops, req, page_w_pt, page_h_pt, cmyk);
    }

    let _ = writeln!(ops, "Q");
}

fn draw_qr_overlay_pdf(ops: &mut Vec<u8>, req: &PrintLayoutRequest, w_pt: f32, h_pt: f32, cmyk: bool) {
    let Ok(qr) = crate::qr_code::encode_qr_matrix(req.qr_url.trim()) else {
        return;
    };
    let size_pt = mm(req.qr_size_mm.clamp(6.0, 60.0)).min(w_pt.min(h_pt) * 0.45);
    let quiet = if req.qr_white_bg { 2usize } else { 0usize };
    let total_mods = (qr.size + quiet * 2) as f32;
    let mod_pt = size_pt / total_mods;
    let pad_pt = mm(4.0);
    let (x0, y0) = match req.qr_position.as_str() {
        "bl" => (pad_pt, pad_pt),
        "tr" => (w_pt - pad_pt - size_pt, h_pt - pad_pt - size_pt),
        "tl" => (pad_pt, h_pt - pad_pt - size_pt),
        _ => (w_pt - pad_pt - size_pt, pad_pt),
    };
    if req.qr_white_bg {
        push_color(ops, "#FFFFFF", cmyk, false);
        let _ = writeln!(ops, "{x0:.2} {y0:.2} {size_pt:.2} {size_pt:.2} re f");
    }
    push_color(ops, "#111113", cmyk, false);
    for r in 0..qr.size {
        for c in 0..qr.size {
            if qr.modules[r * qr.size + c] {
                let mx = x0 + (c + quiet) as f32 * mod_pt;
                let my = y0 + (qr.size - 1 - r + quiet) as f32 * mod_pt;
                let _ = writeln!(ops, "{mx:.2} {my:.2} {mod_pt:.2} {mod_pt:.2} re f");
            }
        }
    }
}

struct SheetPlacement {
    page_idx: Option<usize>, // None = blank padding panel
    col: usize,
    row: usize, // 0 = bottom row, higher = upper row (PDF coordinates)
    rot180: bool,
}

struct ImposedSheet {
    cols: usize,
    rows: usize,
    tag: String,
    cut_slit_middle: bool,
    placements: Vec<SheetPlacement>,
}

/// Computes physical print sheets for all imposition / folding modes.
fn impose_sheets(page_count: usize, mode: &str) -> Vec<ImposedSheet> {
    let n = page_count.max(1);
    match mode {
        "mini_zine_8" => {
            // Classic 1-sheet 8-page folded mini-zine:
            // Top row (upside-down, left→right): p5, p4, p3, p2
            // Bottom row (upright, left→right):  p6, p7, p8 (back), p1 (front)
            let p = |idx: usize| if idx < n { Some(idx) } else { None };
            vec![ImposedSheet {
                cols: 4,
                rows: 2,
                tag: "8-page mini-zine (cut red center slit, fold)".into(),
                cut_slit_middle: true,
                placements: vec![
                    // Top row (PDF row=1, rotated 180°)
                    SheetPlacement { page_idx: p(4), col: 0, row: 1, rot180: true },
                    SheetPlacement { page_idx: p(3), col: 1, row: 1, rot180: true },
                    SheetPlacement { page_idx: p(2), col: 2, row: 1, rot180: true },
                    SheetPlacement { page_idx: p(1), col: 3, row: 1, rot180: true },
                    // Bottom row (PDF row=0, upright)
                    SheetPlacement { page_idx: p(5), col: 0, row: 0, rot180: false },
                    SheetPlacement { page_idx: p(6), col: 1, row: 0, rot180: false },
                    SheetPlacement { page_idx: p(7), col: 2, row: 0, rot180: false },
                    SheetPlacement { page_idx: p(0), col: 3, row: 0, rot180: false },
                ],
            }]
        }
        "booklet" => {
            // Saddle-stitch printer's imposition (padded up to multiple of 4)
            let total = ((n + 3) / 4) * 4;
            let p = |idx: usize| if idx < n { Some(idx) } else { None };
            let mut sheets = Vec::new();
            for s in 0..(total / 2) {
                let (left, right) = if s % 2 == 0 {
                    (total - 1 - s, s)
                } else {
                    (s, total - 1 - s)
                };
                let sheet_no = (s / 2) + 1;
                let side = if s % 2 == 0 { "Front" } else { "Back" };
                sheets.push(ImposedSheet {
                    cols: 2,
                    rows: 1,
                    tag: format!("Booklet sheet {sheet_no} - {side}"),
                    cut_slit_middle: false,
                    placements: vec![
                        SheetPlacement { page_idx: p(left), col: 0, row: 0, rot180: false },
                        SheetPlacement { page_idx: p(right), col: 1, row: 0, rot180: false },
                    ],
                });
            }
            sheets
        }
        "half_fold" => {
            let total = ((n + 1) / 2) * 2;
            let p = |idx: usize| if idx < n { Some(idx) } else { None };
            let mut sheets = Vec::new();
            for s in 0..(total / 2) {
                let left = s * 2;
                let right = s * 2 + 1;
                sheets.push(ImposedSheet {
                    cols: 2,
                    rows: 1,
                    tag: format!("Half-fold spread {}", s + 1),
                    cut_slit_middle: false,
                    placements: vec![
                        SheetPlacement { page_idx: p(left), col: 0, row: 0, rot180: false },
                        SheetPlacement { page_idx: p(right), col: 1, row: 0, rot180: false },
                    ],
                });
            }
            sheets
        }
        "trifold" => {
            let p = |idx: usize| if idx < n { Some(idx) } else { None };
            let mut sheets = Vec::new();
            if n <= 6 {
                // Classic letterfold outer [4, 5/Back, 0/Front] and inner [1, 2, 3]
                sheets.push(ImposedSheet {
                    cols: 3,
                    rows: 1,
                    tag: "Trifold - Outer side (flap / back / front)".into(),
                    cut_slit_middle: false,
                    placements: vec![
                        SheetPlacement { page_idx: p(4), col: 0, row: 0, rot180: false },
                        SheetPlacement { page_idx: p(5), col: 1, row: 0, rot180: false },
                        SheetPlacement { page_idx: p(0), col: 2, row: 0, rot180: false },
                    ],
                });
                sheets.push(ImposedSheet {
                    cols: 3,
                    rows: 1,
                    tag: "Trifold - Inner side".into(),
                    cut_slit_middle: false,
                    placements: vec![
                        SheetPlacement { page_idx: p(1), col: 0, row: 0, rot180: false },
                        SheetPlacement { page_idx: p(2), col: 1, row: 0, rot180: false },
                        SheetPlacement { page_idx: p(3), col: 2, row: 0, rot180: false },
                    ],
                });
            } else {
                let groups = (n + 2) / 3;
                for g in 0..groups {
                    sheets.push(ImposedSheet {
                        cols: 3,
                        rows: 1,
                        tag: format!("Trifold sheet {}", g + 1),
                        cut_slit_middle: false,
                        placements: vec![
                            SheetPlacement { page_idx: p(g * 3), col: 0, row: 0, rot180: false },
                            SheetPlacement { page_idx: p(g * 3 + 1), col: 1, row: 0, rot180: false },
                            SheetPlacement { page_idx: p(g * 3 + 2), col: 2, row: 0, rot180: false },
                        ],
                    });
                }
            }
            sheets
        }
        _ => (0..n)
            .map(|i| ImposedSheet {
                cols: 1,
                rows: 1,
                tag: format!("Page {} of {n}", i + 1),
                cut_slit_middle: false,
                placements: vec![SheetPlacement { page_idx: Some(i), col: 0, row: 0, rot180: false }],
            })
            .collect(),
    }
}

fn sheet_dimensions_mm(req: &PrintLayoutRequest) -> (f32, f32) {
    let pw = req.page_w_mm.clamp(50.0, 600.0);
    let ph = req.page_h_mm.clamp(50.0, 600.0);
    // For single mode use logical page size; for folded sheets ensure landscape orientation
    match req.imposition.as_str() {
        "mini_zine_8" | "booklet" | "half_fold" | "trifold" => (pw.max(ph), pw.min(ph)),
        _ => (pw, ph),
    }
}

fn draw_marks_and_slug(
    ops: &mut Vec<u8>,
    trim_x: f32,
    trim_y: f32,
    trim_w: f32,
    trim_h: f32,
    bleed_pt: f32,
    bleed_mm: f32,
    sheet_w_mm: f32,
    sheet_h_mm: f32,
    sheet: &ImposedSheet,
    crop_marks: bool,
    color_bar: bool,
    fold_guides: bool,
    cmyk: bool,
) {
    // Fold guides and cut slit inside the sheet
    if fold_guides && (sheet.cols > 1 || sheet.rows > 1) {
        let _ = writeln!(ops, "q [3 3] 0 d");
        if cmyk {
            let _ = writeln!(ops, "0.45 0.15 0 0 K 0.4 w");
        } else {
            let _ = writeln!(ops, "0.35 0.55 0.78 RG 0.4 w");
        }
        for c in 1..sheet.cols {
            let fx = trim_x + (trim_w / sheet.cols as f32) * c as f32;
            let _ = writeln!(ops, "{fx:.2} {trim_y:.2} m {fx:.2} {:.2} l S", trim_y + trim_h);
        }
        for r in 1..sheet.rows {
            let fy = trim_y + (trim_h / sheet.rows as f32) * r as f32;
            let _ = writeln!(ops, "{trim_x:.2} {fy:.2} m {:.2} {fy:.2} l S", trim_x + trim_w);
        }
        let _ = writeln!(ops, "Q");

        if sheet.cut_slit_middle && sheet.cols == 4 && sheet.rows == 2 {
            let cw = trim_w / 4.0;
            let mid_y = trim_y + trim_h * 0.5;
            let _ = writeln!(ops, "q [4 2] 0 d");
            if cmyk {
                let _ = writeln!(ops, "0 0.9 0.9 0 K 1.2 w");
            } else {
                let _ = writeln!(ops, "0.9 0.15 0.15 RG 1.2 w");
            }
            let _ = writeln!(ops, "{:.2} {mid_y:.2} m {:.2} {mid_y:.2} l S", trim_x + cw, trim_x + cw * 3.0);
            let _ = writeln!(ops, "Q");
            push_text(ops, "F2", 6.0, trim_x + trim_w * 0.5 - 16.0, mid_y + 3.0, "KLIPP / CUT", "#D92B2B", cmyk);
        }
    }

    // Crop marks + registration targets
    if crop_marks {
        let off = bleed_pt + mm(1.5);
        let len = mm(6.0);
        if cmyk {
            let _ = writeln!(ops, "1 1 1 1 K 0.35 w");
        } else {
            let _ = writeln!(ops, "0 0 0 RG 0.35 w");
        }
        let corners = [
            (trim_x, trim_y, -1.0_f32, -1.0_f32),
            (trim_x + trim_w, trim_y, 1.0, -1.0),
            (trim_x, trim_y + trim_h, -1.0, 1.0),
            (trim_x + trim_w, trim_y + trim_h, 1.0, 1.0),
        ];
        for (cx, cy, sx, sy) in corners {
            let _ = writeln!(
                ops,
                "{:.2} {:.2} m {:.2} {:.2} l S {:.2} {:.2} m {:.2} {:.2} l S",
                cx + sx * off, cy, cx + sx * (off + len), cy,
                cx, cy + sy * off, cx, cy + sy * (off + len)
            );
        }
        let mids = [
            (trim_x + trim_w * 0.5, trim_y - bleed_pt - mm(4.5)),
            (trim_x + trim_w * 0.5, trim_y + trim_h + bleed_pt + mm(4.5)),
            (trim_x - bleed_pt - mm(4.5), trim_y + trim_h * 0.5),
            (trim_x + trim_w + bleed_pt + mm(4.5), trim_y + trim_h * 0.5),
        ];
        let rr = mm(1.8);
        for (mx, my) in mids {
            let _ = writeln!(
                ops,
                "{:.2} {:.2} m {:.2} {:.2} l S {:.2} {:.2} m {:.2} {:.2} l S",
                mx - rr * 1.6, my, mx + rr * 1.6, my,
                mx, my - rr * 1.6, mx, my + rr * 1.6
            );
            let k = rr * 0.5523;
            let _ = writeln!(
                ops,
                "{:.2} {:.2} m {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c {:.2} {:.2} {:.2} {:.2} {:.2} {:.2} c S",
                mx + rr, my,
                mx + rr, my + k, mx + k, my + rr, mx, my + rr,
                mx - k, my + rr, mx - rr, my + k, mx - rr, my,
                mx - rr, my - k, mx - k, my - rr, mx, my - rr,
                mx + k, my - rr, mx + rr, my - k, mx + rr, my
            );
        }
    }

    // CMYK print color control bar + slug line
    if color_bar {
        let patches: &[(f32, f32, f32, f32)] = &[
            (1.0, 0.0, 0.0, 0.0),
            (0.0, 1.0, 0.0, 0.0),
            (0.0, 0.0, 1.0, 0.0),
            (0.0, 0.0, 0.0, 1.0),
            (0.0, 0.0, 0.0, 0.5),
            (0.0, 0.0, 0.0, 0.2),
            (1.0, 1.0, 0.0, 0.0),
            (1.0, 0.0, 1.0, 0.0),
            (0.0, 1.0, 1.0, 0.0),
        ];
        let pw = mm(5.0);
        let ph = mm(3.2);
        let by = mm(2.2);
        let mut bx = trim_x;
        for &(c, m, y, k) in patches {
            if cmyk {
                let _ = writeln!(ops, "{c:.2} {m:.2} {y:.2} {k:.2} k {bx:.2} {by:.2} {pw:.2} {ph:.2} re f");
            } else {
                let r = (1.0 - c) * (1.0 - k);
                let g = (1.0 - m) * (1.0 - k);
                let b = (1.0 - y) * (1.0 - k);
                let _ = writeln!(ops, "{r:.2} {g:.2} {b:.2} rg {bx:.2} {by:.2} {pw:.2} {ph:.2} re f");
            }
            bx += pw + mm(0.8);
        }
        let slug_txt = format!(
            "Skimre Print  |  {}  |  {:.0}x{:.0} mm  |  Bleed {:.0} mm  |  {}",
            sheet.tag,
            sheet_w_mm,
            sheet_h_mm,
            bleed_mm,
            if cmyk { "DeviceCMYK" } else { "DeviceRGB" }
        );
        push_text(ops, "F1", 6.2, bx + mm(4.0), by + mm(0.9), &slug_txt, "#18181C", cmyk);
    }
}

fn build_print_pdf(
    req: &PrintLayoutRequest,
    pages: &[PrintPageInput],
    images: Vec<EncodedImage>,
    slot_to_img: HashMap<(usize, usize), usize>,
) -> Vec<u8> {
    let cmyk = req.color_mode == "cmyk";
    let bleed = req.bleed_mm.clamp(0.0, 12.0);
    let slug = if req.crop_marks || req.color_bar { 10.0_f32 } else { 0.0 };

    let (sheet_w_mm, sheet_h_mm) = sheet_dimensions_mm(req);
    let trim_x = mm(slug + bleed);
    let trim_y = mm(slug + bleed);
    let trim_w = mm(sheet_w_mm);
    let trim_h = mm(sheet_h_mm);
    let bleed_pt = mm(bleed);
    let media_w = trim_w + 2.0 * mm(slug + bleed);
    let media_h = trim_h + 2.0 * mm(slug + bleed);

    let log_w_pt = mm(req.page_w_mm.clamp(50.0, 600.0));
    let log_h_pt = mm(req.page_h_mm.clamp(50.0, 600.0));
    let (pr, pg, pb) = parse_hex(&req.paper_hex);

    let img_meta: HashMap<(usize, usize), (usize, u32, u32)> = slot_to_img
        .into_iter()
        .filter_map(|(k, id)| images.get(id).map(|im| (k, (id, im.w, im.h))))
        .collect();

    let sheets = impose_sheets(pages.len(), &req.imposition);

    // Reserve fixed PDF object numbers:
    // 1: Catalog
    // 2: Pages
    // 3: Helvetica
    // 4: Helvetica-Bold
    let (font_reg, font_bold) = match req.font_family.as_str() {
        "serif" => ("Times-Roman", "Times-Bold"),
        "mono" => ("Courier", "Courier-Bold"),
        _ => ("Helvetica", "Helvetica-Bold"),
    };
    let mut objects: Vec<Vec<u8>> = Vec::new();
    objects.push(b"<< /Type /Catalog /Pages 2 0 R >>".to_vec());
    objects.push(Vec::new()); // Pages placeholder
    objects.push(format!("<< /Type /Font /Subtype /Type1 /BaseFont /{font_reg} /Encoding /WinAnsiEncoding >>").into_bytes()); // obj 3
    objects.push(format!("<< /Type /Font /Subtype /Type1 /BaseFont /{font_bold} /Encoding /WinAnsiEncoding >>").into_bytes()); // obj 4

    // Emit image XObjects once (shared across sheets/pages)
    let mut img_obj_nums = Vec::with_capacity(images.len());
    for img in &images {
        let obj_num = objects.len() + 1;
        img_obj_nums.push(obj_num);
        let mut body = Vec::with_capacity(img.data.len() + 256);
        let cs = if img.cmyk { "/DeviceCMYK" } else { "/DeviceRGB" };
        let filter = if img.flate {
            " /Filter /FlateDecode"
        } else if !img.cmyk {
            " /Filter /DCTDecode"
        } else {
            ""
        };
        let _ = writeln!(
            body,
            "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace {cs} /BitsPerComponent 8{filter} /Length {} >>\nstream",
            img.w, img.h, img.data.len()
        );
        body.extend_from_slice(&img.data);
        body.extend_from_slice(b"\nendstream");
        objects.push(body);
    }

    // Emit each imposed sheet as a PDF /Page
    let mut kid_refs = Vec::with_capacity(sheets.len());
    for sheet in &sheets {
        let mut ops = Vec::with_capacity(16 * 1024);

        // Paper background covering full BleedBox
        if cmyk {
            let (pc, pm, py, pk) = rgb_to_cmyk(pr, pg, pb);
            let _ = writeln!(ops, "{pc:.3} {pm:.3} {py:.3} {pk:.3} k");
        } else {
            let _ = writeln!(ops, "{pr:.3} {pg:.3} {pb:.3} rg");
        }
        let _ = writeln!(
            ops,
            "{:.2} {:.2} {:.2} {:.2} re f",
            trim_x - bleed_pt,
            trim_y - bleed_pt,
            trim_w + 2.0 * bleed_pt,
            trim_h + 2.0 * bleed_pt
        );

        let cw = trim_w / sheet.cols as f32;
        let ch = trim_h / sheet.rows as f32;
        let mut used_xobjs = Vec::new();

        for pl in &sheet.placements {
            let Some(pidx) = pl.page_idx else { continue };
            let Some(page) = pages.get(pidx) else { continue };
            let cx = trim_x + cw * pl.col as f32;
            let cy = trim_y + ch * pl.row as f32;

            let sc = (cw / log_w_pt).min(ch / log_h_pt);
            let ox = (cw - log_w_pt * sc) * 0.5;
            let oy = (ch - log_h_pt * sc) * 0.5;

            if pl.rot180 {
                let _ = writeln!(ops, "q -{sc:.5} 0 0 -{sc:.5} {:.2} {:.2} cm", cx + cw - ox, cy + ch - oy);
            } else {
                let _ = writeln!(ops, "q {sc:.5} 0 0 {sc:.5} {:.2} {:.2} cm", cx + ox, cy + oy);
            }
            draw_logical_page(&mut ops, page, log_w_pt, log_h_pt, cmyk, &req.text_color_hex, &req.accent_hex, &req.style_kind, req, pages.len(), &img_meta, pidx, &mut used_xobjs);
            let _ = writeln!(ops, "Q");
        }

        draw_marks_and_slug(
            &mut ops,
            trim_x,
            trim_y,
            trim_w,
            trim_h,
            bleed_pt,
            bleed,
            sheet_w_mm,
            sheet_h_mm,
            sheet,
            req.crop_marks,
            req.color_bar,
            req.fold_guides,
            cmyk,
        );

        let content_obj_num = objects.len() + 1;
        let mut content_body = Vec::with_capacity(ops.len() + 64);
        let _ = writeln!(content_body, "<< /Length {} >>\nstream", ops.len());
        content_body.extend_from_slice(&ops);
        content_body.extend_from_slice(b"\nendstream");
        objects.push(content_body);

        let mut xobj_dict = String::new();
        for im_id in used_xobjs {
            if let Some(&obj_num) = img_obj_nums.get(im_id) {
                let _ = write!(xobj_dict, " /Im{im_id} {obj_num} 0 R");
            }
        }
        let page_obj_num = objects.len() + 1;
        kid_refs.push(format!("{page_obj_num} 0 R"));
        let page_dict = format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {media_w:.2} {media_h:.2}] /BleedBox [{:.2} {:.2} {:.2} {:.2}] /TrimBox [{trim_x:.2} {trim_y:.2} {:.2} {:.2}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject <<{xobj_dict} >> >> /Contents {content_obj_num} 0 R >>",
            trim_x - bleed_pt, trim_y - bleed_pt, trim_x + trim_w + bleed_pt, trim_y + trim_h + bleed_pt,
            trim_x + trim_w, trim_y + trim_h
        );
        objects.push(page_dict.into_bytes());
    }

    objects[1] = format!("<< /Type /Pages /Kids [{}] /Count {} >>", kid_refs.join(" "), kid_refs.len()).into_bytes();

    // Serialize PDF with exact xref offsets
    let mut pdf = Vec::with_capacity(128 * 1024);
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    let mut offsets = Vec::with_capacity(objects.len());
    for (idx, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        let _ = writeln!(pdf, "{} 0 obj", idx + 1);
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref_offset = pdf.len();
    let _ = write!(pdf, "xref\n0 {}\n", objects.len() + 1);
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for off in &offsets {
        let _ = writeln!(pdf, "{off:010} 00000 n ");
    }
    let _ = write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
        objects.len() + 1
    );
    pdf
}

async fn render_layout_pdf_bytes(
    state: &State<'_, LibraryState>,
    req: PrintLayoutRequest,
    pre_rendered: HashMap<i64, image::RgbImage>,
) -> Result<(Vec<u8>, f32, f32), String> {
    let pages = effective_pages(&req);
    if pages.len() > 64 {
        return Err("Maks 64 sider per PDF.".into());
    }
    let total_slots: usize = pages.iter().map(|p| p.slots.len()).sum();
    if total_slots > 128 {
        return Err("Maks 128 bilderammer per PDF.".into());
    }
    let cmyk = req.color_mode == "cmyk";
    let grayscale = req.grayscale;
    let target_dpi = (req.target_dpi.clamp(120, 300)) as f32;
    let jpeg_quality = req.jpeg_quality.clamp(70, 98);
    let multi_sheet_cap = if req.imposition == "single" {
        if target_dpi >= 280.0 {
            if pages.len() > 8 { 2200 } else { 2800 }
        } else if pages.len() > 6 {
            1600
        } else {
            2200
        }
    } else if req.imposition == "mini_zine_8" {
        1100
    } else if target_dpi >= 280.0 {
        1800
    } else {
        1400
    };

    let mut unique_ids = Vec::new();
    for p in &pages {
        for s in &p.slots {
            if !unique_ids.contains(&s.file_id) {
                unique_ids.push(s.file_id);
            }
        }
    }
    let locations: HashMap<i64, _> = {
        let conn = state.lock_db();
        unique_ids
            .into_iter()
            .filter_map(|id| db::file_location(&conn, id).ok().flatten().map(|loc| (id, loc)))
            .collect()
    };

    let (sheet_w_mm, sheet_h_mm) = sheet_dimensions_mm(&req);
    let sharpen_level = req.output_sharpening.clone();
    let pdf = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, String> {
        let mut images = Vec::new();
        let mut slot_to_img = HashMap::new();
        let mut cache: HashMap<(i64, String, u32, u32, u16, u16, u16, u16), usize> = HashMap::new();
        let mut decoded_cache: HashMap<i64, decode::LinearImage> = HashMap::new();

        for (pidx, page) in pages.iter().enumerate() {
            for (sidx, slot) in page.slots.iter().enumerate() {
                let Some(loc) = locations.get(&slot.file_id) else { continue };
                let dpi_px = |mm_val: f32| -> u32 {
                    ((mm_val / 25.4) * target_dpi).round().max(120.0).min(multi_sheet_cap as f32) as u32
                };
                let tw = dpi_px(slot.w_mm);
                let th = dpi_px(slot.h_mm);
                let zk = (slot.zoom.clamp(1.0, 3.0) * 100.0).round() as u16;
                let fxk = (slot.focal_x.clamp(0.0, 1.0) * 100.0).round() as u16;
                let fyk = (slot.focal_y.clamp(0.0, 1.0) * 100.0).round() as u16;
                let key = (slot.file_id, slot.fit.clone(), tw / 16, th / 16, zk, fxk, fyk, slot.rotate_deg % 360);
                let im_id = if let Some(&existing) = cache.get(&key) {
                    existing
                } else if let Some(rgb_buf) = pre_rendered.get(&slot.file_id) {
                    let encoded = encode_rgb_image_buf(
                        rgb_buf.clone(),
                        tw,
                        th,
                        &slot.fit,
                        slot.zoom,
                        slot.focal_x,
                        slot.focal_y,
                        slot.rotate_deg,
                        cmyk,
                        grayscale,
                        jpeg_quality,
                        multi_sheet_cap,
                        &sharpen_level,
                    )?;
                    let id = images.len();
                    images.push(encoded);
                    cache.insert(key, id);
                    id
                } else {
                    if !decoded_cache.contains_key(&slot.file_id) {
                        let dec = decode::decode(
                            &loc.abs_path,
                            loc.kind,
                            &DecodeHints {
                                target_long_side: Some(multi_sheet_cap),
                                raw_highlight: 0,
                                raw_white_balance: 0,
                                raw_output_color: 0,
                            },
                        )
                        .map_err(|e| format!("Kunne ikke dekode {}: {e}", loc.abs_path.display()))?;
                        decoded_cache.insert(slot.file_id, dec);
                    }
                    let dec = decoded_cache.get(&slot.file_id).unwrap();
                    let encoded = encode_slot_image(
                        dec,
                        tw,
                        th,
                        &slot.fit,
                        slot.zoom,
                        slot.focal_x,
                        slot.focal_y,
                        slot.rotate_deg,
                        cmyk,
                        grayscale,
                        jpeg_quality,
                        multi_sheet_cap,
                        &sharpen_level,
                    )?;
                    let id = images.len();
                    images.push(encoded);
                    cache.insert(key, id);
                    id
                };
                slot_to_img.insert((pidx, sidx), im_id);
            }
        }

        Ok(build_print_pdf(&req, &pages, images, slot_to_img))
    })
    .await
    .map_err(|e| format!("PDF-generering avbrutt: {e}"))??;

    Ok((pdf, sheet_w_mm, sheet_h_mm))
}

#[tauri::command]
pub async fn export_print_layout_pdf(
    state: State<'_, LibraryState>,
    req: PrintLayoutRequest,
) -> Result<String, String> {
    let target = PathBuf::from(&req.output_path);
    if target.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) != Some("pdf".into()) {
        return Err("Filnavnet må slutte på .pdf".into());
    }
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    if !parent.is_dir() {
        return Err("Lagringsmappen finnes ikke.".into());
    }
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err("Kan ikke overskrive en symbolsk lenke.".into());
        }
        if meta.is_dir() {
            return Err("Målbanen er en mappe.".into());
        }
    }
    let (pdf, _, _) = render_layout_pdf_bytes(&state, req, HashMap::new()).await?;
    crate::fs_atomic::write_atomic(&target, &pdf, None)
        .map_err(|e| format!("Kunne ikke lagre PDF: {e}"))?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn print_layout_direct(
    state: State<'_, LibraryState>,
    req: PrintLayoutRequest,
    printer: Option<String>,
    borderless: bool,
    copies: u32,
) -> Result<String, String> {
    let (pdf, sheet_w_mm, sheet_h_mm) = render_layout_pdf_bytes(&state, req, HashMap::new()).await?;
    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let tmp_pdf = std::env::temp_dir().join(format!("skimre-layout-print-{ts}.pdf"));
        crate::fs_atomic::write_atomic(&tmp_pdf, &pdf, None)
            .map_err(|e| format!("Kunne ikke klargjøre utskrifts-PDF: {e}"))?;

        let chosen = printer.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if let Some(p) = chosen {
            if p.chars().any(|c| c.is_control()) {
                return Err("Ugyldig skrivernavn.".into());
            }
        }

        #[cfg(not(target_os = "windows"))]
        {
            let lpoptions_out = chosen.and_then(|p| {
                std::process::Command::new("lpoptions")
                    .args(["-p", p, "-l"])
                    .output()
                    .ok()
                    .filter(|o| o.status.success())
                    .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            });
            let args = crate::print_photo::build_cups_args(
                chosen,
                copies,
                sheet_w_mm,
                sheet_h_mm,
                borderless,
                "Skimre Layout Print",
                lpoptions_out.as_deref(),
                &tmp_pdf,
            );
            let out = std::process::Command::new("lp")
                .args(&args)
                .output()
                .map_err(|e| format!("Kunne ikke starte utskrift (lp): {e}"))?;
            if !out.status.success() {
                let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if err_txt.is_empty() {
                    "Skriveren tok ikke imot utskriftsjobben.".into()
                } else {
                    format!("Utskrift feilet: {err_txt}")
                });
            }
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Ok(if stdout.is_empty() { "Sendt til skriver.".into() } else { stdout })
        }

        #[cfg(target_os = "windows")]
        {
            let pdf_str = tmp_pdf.to_string_lossy().to_string();
            let ps_cmd = if let Some(p) = chosen {
                format!(
                    "Start-Process -FilePath '{}' -Verb PrintTo -ArgumentList '\"{}\"'",
                    pdf_str.replace('\'', "''"),
                    p.replace('\'', "''")
                )
            } else {
                format!("Start-Process -FilePath '{}' -Verb Print", pdf_str.replace('\'', "''"))
            };
            let out = std::process::Command::new("powershell")
                .args(["-NoProfile", "-Command", &ps_cmd])
                .output()
                .map_err(|e| format!("Kunne ikke starte utskrift: {e}"))?;
            if !out.status.success() {
                return Err(format!("Utskrift feilet: {}", String::from_utf8_lossy(&out.stderr).trim()));
            }
            Ok("Sendt til skriver.".into())
        }
    })
    .await
    .map_err(|e| format!("Utskriftstråd feilet: {e}"))?
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PreRenderedMeta {
    file_id: i64,
    width: u32,
    height: u32,
    byte_len: usize,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LayoutPixelsRequest {
    req: PrintLayoutRequest,
    #[serde(default = "default_export_mode")]
    mode: String, // "export_pdf" | "open_pdf" | "print"
    #[serde(default)]
    printer: Option<String>,
    #[serde(default)]
    borderless: bool,
    #[serde(default = "default_copies_one")]
    copies: u32,
    #[serde(default)]
    images_meta: Vec<PreRenderedMeta>,
}

fn default_export_mode() -> String { "export_pdf".into() }
fn default_copies_one() -> u32 { 1 }

#[tauri::command]
pub async fn layout_pdf_with_pixels(
    state: State<'_, LibraryState>,
    request: tauri::ipc::Request<'_>,
) -> Result<String, String> {
    let raw = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.to_vec(),
        tauri::ipc::InvokeBody::Json(_) => return Err("Ugyldig binærformat for layout-utskrift.".into()),
    };
    if raw.len() < 4 {
        return Err("Ugyldig layout-utskriftsdata.".into());
    }
    let header_len = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
    if header_len == 0 || header_len > 512 * 1024 || 4 + header_len > raw.len() {
        return Err("Ugyldig layout-hode.".into());
    }
    let parsed: LayoutPixelsRequest = serde_json::from_slice(&raw[4..4 + header_len])
        .map_err(|e| format!("Kunne ikke lese layout-forespørsel: {e}"))?;

    let mut offset = 4 + header_len;
    let mut pre_rendered = HashMap::new();
    for m in parsed.images_meta {
        let expected = (m.width as usize)
            .checked_mul(m.height as usize)
            .and_then(|px| px.checked_mul(3))
            .ok_or_else(|| "Bildestørrelse for stor.".to_string())?;
        if m.byte_len != expected || offset + m.byte_len > raw.len() {
            return Err("Ugyldig pikselblokk i layout-utskrift.".into());
        }
        let slice = raw[offset..offset + m.byte_len].to_vec();
        offset += m.byte_len;
        if let Some(rgb) = image::RgbImage::from_raw(m.width, m.height, slice) {
            pre_rendered.insert(m.file_id, rgb);
        }
    }

    let mode = parsed.mode;
    let req = parsed.req;

    if mode == "export_pdf" {
        let target = PathBuf::from(&req.output_path);
        if target.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) != Some("pdf".into()) {
            return Err("Filnavnet må slutte på .pdf".into());
        }
        let parent = target
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or_else(|| std::path::Path::new("."));
        if !parent.is_dir() {
            return Err("Lagringsmappen finnes ikke.".into());
        }
        let (pdf, _, _) = render_layout_pdf_bytes(&state, req, pre_rendered).await?;
        crate::fs_atomic::write_atomic(&target, &pdf, None)
            .map_err(|e| format!("Kunne ikke lagre PDF: {e}"))?;
        return Ok(target.to_string_lossy().into_owned());
    }

    let (pdf, sheet_w_mm, sheet_h_mm) = render_layout_pdf_bytes(&state, req, pre_rendered).await?;
    let printer = parsed.printer;
    let borderless = parsed.borderless;
    let copies = parsed.copies;

    tauri::async_runtime::spawn_blocking(move || -> Result<String, String> {
        let ts = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let tmp_pdf = std::env::temp_dir().join(format!("skimre-layout-print-{ts}.pdf"));
        crate::fs_atomic::write_atomic(&tmp_pdf, &pdf, None)
            .map_err(|e| format!("Kunne ikke klargjøre utskrifts-PDF: {e}"))?;

        if mode == "open_pdf" {
            #[cfg(target_os = "linux")]
            let res = std::process::Command::new("xdg-open").arg(&tmp_pdf).spawn();
            #[cfg(target_os = "macos")]
            let res = std::process::Command::new("open").arg(&tmp_pdf).spawn();
            #[cfg(target_os = "windows")]
            let res = std::process::Command::new("cmd")
                .args(["/C", "start", "", &tmp_pdf.to_string_lossy()])
                .spawn();
            res.map_err(|e| format!("Kunne ikke åpne utskrifts-PDF: {e}"))?;
            return Ok(tmp_pdf.to_string_lossy().into_owned());
        }

        let chosen = printer.as_deref().map(str::trim).filter(|s| !s.is_empty());
        if let Some(p) = chosen {
            if p.chars().any(|c| c.is_control()) {
                return Err("Ugyldig skrivernavn.".into());
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            let lpoptions_out = chosen.and_then(|p| {
                std::process::Command::new("lpoptions")
                    .args(["-p", p, "-l"])
                    .output()
                    .ok()
                    .filter(|o| o.status.success())
                    .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            });
            let args = crate::print_photo::build_cups_args(
                chosen,
                copies,
                sheet_w_mm,
                sheet_h_mm,
                borderless,
                "Skimre Layout Print",
                lpoptions_out.as_deref(),
                &tmp_pdf,
            );
            let out = std::process::Command::new("lp")
                .args(&args)
                .output()
                .map_err(|e| format!("Kunne ikke starte utskrift (lp): {e}"))?;
            if !out.status.success() {
                let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(if err_txt.is_empty() {
                    "Skriveren tok ikke imot utskriftsjobben.".into()
                } else {
                    format!("Utskrift feilet: {err_txt}")
                });
            }
            let stdout = String::from_utf8_lossy(&out.stdout).trim().to_string();
            Ok(if stdout.is_empty() { "Sendt til skriver.".into() } else { stdout })
        }
        #[cfg(target_os = "windows")]
        {
            let pdf_str = tmp_pdf.to_string_lossy().to_string();
            let ps_cmd = if let Some(p) = chosen {
                format!(
                    "Start-Process -FilePath '{}' -Verb PrintTo -ArgumentList '\"{}\"'",
                    pdf_str.replace('\'', "''"),
                    p.replace('\'', "''")
                )
            } else {
                format!("Start-Process -FilePath '{}' -Verb Print", pdf_str.replace('\'', "''"))
            };
            let out = std::process::Command::new("powershell")
                .args(["-NoProfile", "-Command", &ps_cmd])
                .output()
                .map_err(|e| format!("Kunne ikke starte utskrift: {e}"))?;
            if !out.status.success() {
                return Err(format!("Utskrift feilet: {}", String::from_utf8_lossy(&out.stderr).trim()));
            }
            Ok("Sendt til skriver.".into())
        }
    })
    .await
    .map_err(|e| format!("Utskriftstråd feilet: {e}"))?
}

const MAX_LAYOUT_PROJECT_BYTES: usize = 8 * 1024 * 1024;

fn validate_project_json_path(raw: &str) -> Result<PathBuf, String> {
    let target = PathBuf::from(raw);
    if target
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        != Some("json".into())
    {
        return Err("Prosjektfilen må slutte på .json".into());
    }
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err("Kan ikke bruke en symbolsk lenke som prosjektfil.".into());
        }
        if meta.is_dir() {
            return Err("Målbanen er en mappe.".into());
        }
    }
    Ok(target)
}

#[tauri::command]
pub async fn save_layout_project(path: String, json: String) -> Result<String, String> {
    if json.len() > MAX_LAYOUT_PROJECT_BYTES {
        return Err("Prosjektfilen er for stor (maks 8 MB).".into());
    }
    let target = validate_project_json_path(&path)?;
    let parent = target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| std::path::Path::new("."));
    if !parent.is_dir() {
        return Err("Lagringsmappen finnes ikke.".into());
    }
    crate::fs_atomic::write_atomic(&target, json.as_bytes(), None)
        .map_err(|e| format!("Kunne ikke lagre prosjekt: {e}"))?;
    Ok(target.to_string_lossy().into_owned())
}

#[tauri::command]
pub async fn load_layout_project(path: String) -> Result<String, String> {
    let target = validate_project_json_path(&path)?;
    let meta = std::fs::symlink_metadata(&target)
        .map_err(|e| format!("Finner ikke prosjektfilen: {e}"))?;
    if meta.file_type().is_symlink() || meta.is_dir() {
        return Err("Ugyldig prosjektfil.".into());
    }
    if meta.len() as usize > MAX_LAYOUT_PROJECT_BYTES {
        return Err("Prosjektfilen er for stor (maks 8 MB).".into());
    }
    std::fs::read_to_string(&target).map_err(|e| format!("Kunne ikke lese prosjektfil: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_page(label: &str, title: &str) -> PrintPageInput {
        PrintPageInput {
            label: label.into(),
            title: title.into(),
            subtitle: "Trykkeklar".into(),
            body: "Brødtekst for test.".into(),
            text_x_mm: 15.0,
            text_y_mm: 180.0,
            text_w_mm: 170.0,
            paper_hex: String::new(),
            text_align: "left".into(),
            text_font_scale: 1.0,
            extra_texts: vec![],
            slots: vec![],
        }
    }

    #[test]
    fn rgb_to_cmyk_primaries() {
        assert_eq!(rgb_to_cmyk(0.0, 0.0, 0.0), (0.0, 0.0, 0.0, 1.0));
        assert_eq!(rgb_to_cmyk(1.0, 1.0, 1.0), (0.0, 0.0, 0.0, 0.0));
        let (c, m, y, k) = rgb_to_cmyk(0.0, 1.0, 1.0);
        assert!((c - 1.0).abs() < 1e-4 && m < 1e-4 && y < 1e-4 && k < 1e-4);
    }

    #[test]
    fn builds_valid_cmyk_print_pdf_with_boxes() {
        let req = PrintLayoutRequest {
            output_path: "test.pdf".into(),
            page_w_mm: 210.0,
            page_h_mm: 297.0,
            bleed_mm: 3.0,
            crop_marks: true,
            color_bar: true,
            fold_guides: true,
            color_mode: "cmyk".into(),
            imposition: "single".into(),
            paper_hex: "#FFFFFF".into(),
            font_family: "sans".into(),
            grayscale: false,
            text_color_hex: "#18181C".into(),
            accent_hex: String::new(),
            style_kind: "punk".into(),
            target_dpi: 200,
            jpeg_quality: 90,
            margin_mm: 10.0,
            gutter_mm: 6.0,
            page_numbers: true,
            page_number_pos: "outer_bottom".into(),
            skip_cover_numbers: true,
            running_header: String::new(),
            running_footer: String::new(),
            pages: vec![sample_page("Forside", "Testutstilling")],
            title: String::new(),
            subtitle: String::new(),
            body: String::new(),
            text_x_mm: 0.0,
            text_y_mm: 0.0,
            text_w_mm: 0.0,
            slots: vec![],
            ..Default::default()
        };
        let pages = effective_pages(&req);
        let pdf = build_print_pdf(&req, &pages, vec![], HashMap::new());
        let s = String::from_utf8_lossy(&pdf);
        assert!(s.starts_with("%PDF-1.4"));
        assert!(s.contains("/BleedBox"));
        assert!(s.contains("/TrimBox"));
        assert!(s.contains("DeviceCMYK"));
        assert!(s.ends_with("%%EOF\n"));
    }

    #[test]
    fn mini_zine_8_imposition_order_is_correct() {
        let sheets = impose_sheets(8, "mini_zine_8");
        assert_eq!(sheets.len(), 1);
        let sh = &sheets[0];
        assert!(sh.cut_slit_middle);
        // Top row rotated 180°: 5,4,3,2 (0-indexed: 4,3,2,1)
        assert_eq!(sh.placements[0].page_idx, Some(4));
        assert!(sh.placements[0].rot180);
        assert_eq!(sh.placements[3].page_idx, Some(1));
        assert!(sh.placements[3].rot180);
        // Bottom row upright: 6,7,8,1 (0-indexed: 5,6,7,0)
        assert_eq!(sh.placements[4].page_idx, Some(5));
        assert!(!sh.placements[4].rot180);
        assert_eq!(sh.placements[6].page_idx, Some(7)); // Back cover
        assert_eq!(sh.placements[7].page_idx, Some(0)); // Front cover
    }

    #[test]
    fn booklet_saddle_stitch_imposition_pairs_correctly() {
        let sheets = impose_sheets(8, "booklet");
        assert_eq!(sheets.len(), 4);
        assert_eq!(sheets[0].placements[0].page_idx, Some(7));
        assert_eq!(sheets[0].placements[1].page_idx, Some(0));
        assert_eq!(sheets[1].placements[0].page_idx, Some(1));
        assert_eq!(sheets[1].placements[1].page_idx, Some(6));
        assert_eq!(sheets[2].placements[0].page_idx, Some(5));
        assert_eq!(sheets[2].placements[1].page_idx, Some(2));
        assert_eq!(sheets[3].placements[0].page_idx, Some(3));
        assert_eq!(sheets[3].placements[1].page_idx, Some(4));

        // Build actual multi-sheet booklet PDF and verify page count = 4
        let req = PrintLayoutRequest {
            output_path: "zine.pdf".into(),
            page_w_mm: 210.0,
            page_h_mm: 297.0,
            bleed_mm: 3.0,
            crop_marks: true,
            color_bar: true,
            fold_guides: true,
            color_mode: "rgb".into(),
            imposition: "booklet".into(),
            paper_hex: "#F7F3EA".into(),
            font_family: "serif".into(),
            grayscale: false,
            text_color_hex: "#18181C".into(),
            accent_hex: "#9C7A4C".into(),
            style_kind: "elegant".into(),
            target_dpi: 300,
            jpeg_quality: 92,
            margin_mm: 12.0,
            gutter_mm: 8.0,
            page_numbers: true,
            page_number_pos: "outer_bottom".into(),
            skip_cover_numbers: true,
            running_header: "Skimre Test".into(),
            running_footer: "2026".into(),
            pages: (0..8).map(|i| sample_page(&format!("S{}", i + 1), &format!("Side {}", i + 1))).collect(),
            title: String::new(),
            subtitle: String::new(),
            body: String::new(),
            text_x_mm: 0.0,
            text_y_mm: 0.0,
            text_w_mm: 0.0,
            slots: vec![],
            ..Default::default()
        };
        let pages = effective_pages(&req);
        let pdf = build_print_pdf(&req, &pages, vec![], HashMap::new());
        let s = String::from_utf8_lossy(&pdf);
        assert!(s.contains("/Count 4"));
    }

    #[test]
    fn trifold_imposition_has_outer_and_inner_sheets() {
        let sheets = impose_sheets(6, "trifold");
        assert_eq!(sheets.len(), 2);
        assert_eq!(sheets[0].placements[0].page_idx, Some(4)); // Flap
        assert_eq!(sheets[0].placements[1].page_idx, Some(5)); // Back
        assert_eq!(sheets[0].placements[2].page_idx, Some(0)); // Front
        assert_eq!(sheets[1].placements[0].page_idx, Some(1));
        assert_eq!(sheets[1].placements[2].page_idx, Some(3));
    }

    #[test]
    fn encodes_flatedecode_cmyk_and_zoom_crop() {
        let img = decode::LinearImage {
            width: 80,
            height: 60,
            data: vec![0.4f32; 80 * 60 * 3],
        };
        let enc = encode_slot_image(&img, 40, 40, "cover", 1.8, 0.25, 0.75, 90, true, false, 90, 400, "standard").unwrap();
        assert!(enc.cmyk);
        assert!(enc.flate);
        assert_eq!((enc.w, enc.h), (40, 40));
        // Compressed uniform CMYK stream must be tiny compared to raw 40*40*4 = 6400 bytes
        assert!(enc.data.len() < 400);
    }

    #[test]
    fn validates_project_json_extension() {
        assert!(validate_project_json_path("/tmp/bok.skimre-layout.json").is_ok());
        assert!(validate_project_json_path("/tmp/bok.txt").is_err());
        assert!(validate_project_json_path("/tmp/bok").is_err());
    }

    #[test]
    fn emits_running_header_footer_and_page_numbers_skipping_covers() {
        let req = PrintLayoutRequest {
            output_path: "book.pdf".into(),
            page_w_mm: 210.0,
            page_h_mm: 297.0,
            bleed_mm: 3.0,
            crop_marks: true,
            color_bar: false,
            fold_guides: false,
            color_mode: "rgb".into(),
            imposition: "single".into(),
            paper_hex: "#FFFFFF".into(),
            font_family: "serif".into(),
            grayscale: false,
            text_color_hex: "#18181C".into(),
            accent_hex: String::new(),
            style_kind: "book".into(),
            target_dpi: 300,
            jpeg_quality: 92,
            margin_mm: 12.0,
            gutter_mm: 8.0,
            page_numbers: true,
            page_number_pos: "outer_bottom".into(),
            skip_cover_numbers: true,
            running_header: "Nordlys".into(),
            running_footer: "Knut Sandvik".into(),
            pages: vec![
                sample_page("Forside", "Cover"),
                sample_page("Side 2", "Inner A"),
                sample_page("Side 3", "Inner B"),
                sample_page("Bakside", "Back"),
            ],
            title: String::new(),
            subtitle: String::new(),
            body: String::new(),
            text_x_mm: 0.0,
            text_y_mm: 0.0,
            text_w_mm: 0.0,
            slots: vec![],
            ..Default::default()
        };
        let pages = effective_pages(&req);
        let pdf = build_print_pdf(&req, &pages, vec![], HashMap::new());
        let s = String::from_utf8_lossy(&pdf);
        assert!(s.contains("(Nordlys) Tj"));
        assert!(s.contains("(Knut Sandvik) Tj"));
        assert!(s.contains("(2) Tj"));
        assert!(s.contains("(3) Tj"));
    }

    #[test]
    fn emits_extra_freeform_text_and_page_paper_override() {
        let mut pg = sample_page("Forside", "Fri layout");
        pg.paper_hex = "#123456".into();
        pg.text_align = "center".into();
        pg.text_font_scale = 1.2;
        pg.extra_texts.push(PrintTextBlockInput {
            x_mm: 20.0,
            y_mm: 40.0,
            w_mm: 120.0,
            text: "Egen tekstboks".into(),
            font_size_pt: 16.0,
            bold: true,
            align: "center".into(),
            color_hex: "#F3CB78".into(),
        });
        let req = PrintLayoutRequest {
            output_path: "free.pdf".into(),
            page_w_mm: 210.0,
            page_h_mm: 297.0,
            bleed_mm: 3.0,
            crop_marks: true,
            color_bar: false,
            fold_guides: false,
            color_mode: "rgb".into(),
            imposition: "single".into(),
            paper_hex: "#FFFFFF".into(),
            font_family: "sans".into(),
            grayscale: false,
            text_color_hex: "#18181C".into(),
            accent_hex: String::new(),
            style_kind: "elegant".into(),
            target_dpi: 200,
            jpeg_quality: 90,
            margin_mm: 10.0,
            gutter_mm: 0.0,
            page_numbers: false,
            page_number_pos: "outer_bottom".into(),
            skip_cover_numbers: true,
            running_header: String::new(),
            running_footer: String::new(),
            pages: vec![pg],
            title: String::new(),
            subtitle: String::new(),
            body: String::new(),
            text_x_mm: 0.0,
            text_y_mm: 0.0,
            text_w_mm: 0.0,
            slots: vec![],
            ..Default::default()
        };
        let pages = effective_pages(&req);
        let pdf = build_print_pdf(&req, &pages, vec![], HashMap::new());
        let s = String::from_utf8_lossy(&pdf);
        assert!(s.contains("(Egen tekstboks) Tj"));
    }

    #[test]
    fn builds_pdf_with_vector_qr_overlay() {
        let req = PrintLayoutRequest {
            output_path: "out.pdf".into(),
            page_w_mm: 148.0,
            page_h_mm: 100.0,
            bleed_mm: 0.0,
            color_mode: "rgb".into(),
            imposition: "single".into(),
            paper_hex: "#FFFFFF".into(),
            font_family: "sans".into(),
            text_color_hex: "#111113".into(),
            qr_enabled: true,
            qr_url: "https://skimre.photo".into(),
            qr_position: "br".into(),
            qr_size_mm: 18.0,
            qr_white_bg: true,
            pages: vec![sample_page("SELPHY", "Test")],
            ..Default::default()
        };
        let pages = effective_pages(&req);
        let pdf = build_print_pdf(&req, &pages, vec![], HashMap::new());
        let s = String::from_utf8_lossy(&pdf);
        assert!(s.starts_with("%PDF-1.4"));
        assert!(s.contains(" re f\n"));
    }

    #[test]
    fn output_sharpening_changes_edges_only_when_enabled() {
        assert!(sharpen_params("off").is_none());
        assert!(sharpen_params("").is_none());
        let img = image::RgbImage::from_fn(64, 64, |x, _| if x < 32 { image::Rgb([90, 90, 90]) } else { image::Rgb([170, 170, 170]) });
        let off = encode_rgb_image_buf(img.clone(), 64, 64, "contain", 1.0, 0.5, 0.5, 0, true, false, 90, 400, "off").unwrap();
        let high = encode_rgb_image_buf(img, 64, 64, "contain", 1.0, 0.5, 0.5, 0, true, false, 90, 400, "high").unwrap();
        assert_ne!(off.data, high.data, "uskarp maske skal endre kantene");
    }

}
