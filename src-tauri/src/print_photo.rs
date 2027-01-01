//! Direkte fotoutskrift og kantløs utskrift (inkludert Canon SELPHY CP1500).
//!
//! Tar imot rendrede RGB8-piksler fra frontend (`[u32 LE: JSON-lengde][JSON][RGB8]`),
//! komponerer et utskriftsark i eksakt mål-DPI (standard 300 DPI) med valgfri
//! kantløs beskjæring/utfall eller hvit marg, lager en utskriftsklar PDF og
//! sender til systemets skriver (CUPS `lp` på Linux/macOS, `Start-Process` på Windows)
//! eller åpner/lagrer PDF-en direkte.

use std::fs::{self, File};
use std::io::{BufWriter, Cursor, Write};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::time::{SystemTime, UNIX_EPOCH};

use image::codecs::jpeg::JpegEncoder;
use image::imageops::FilterType;
use image::{ExtendedColorType, ImageEncoder, Rgb, RgbImage};
use serde::{Deserialize, Serialize};
use tauri::ipc::{InvokeBody, Request};

const MAX_HEADER_BYTES: usize = 16 * 1024;
const MM_TO_PT: f32 = 72.0 / 25.4;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterInfo {
    pub name: String,
    pub is_default: bool,
    pub is_selphy: bool,
    pub status: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrinterListInfo {
    pub printers: Vec<PrinterInfo>,
    pub default_printer: Option<String>,
    pub scheduler_running: bool,
    pub platform: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintPhotoMeta {
    pub width: u32,
    pub height: u32,
    #[serde(default = "default_bits")]
    pub bits: u8,
    #[serde(default)]
    pub printer: Option<String>,
    #[serde(default = "default_mode")]
    pub mode: String, // "print" | "open_pdf" | "save_pdf"
    #[serde(default = "default_paper_w")]
    pub paper_w_mm: f32,
    #[serde(default = "default_paper_h")]
    pub paper_h_mm: f32,
    #[serde(default = "default_orientation")]
    pub orientation: String, // "auto" | "portrait" | "landscape"
    #[serde(default = "default_true")]
    pub borderless: bool,
    #[serde(default = "default_fit")]
    pub fit_mode: String, // "cover" | "contain"
    #[serde(default = "default_margin")]
    pub margin_mm: f32,
    #[serde(default = "default_bleed")]
    pub bleed_pct: f32,
    #[serde(default = "default_dpi")]
    pub dpi: u32,
    #[serde(default = "default_copies")]
    pub copies: u32,
    #[serde(default)]
    pub output_path: Option<String>,
    #[serde(default)]
    pub job_title: Option<String>,
    #[serde(default)]
    pub qr_enabled: bool,
    #[serde(default)]
    pub qr_url: String,
    #[serde(default = "default_qr_pos")]
    pub qr_position: String, // "br" | "bl" | "tr" | "tl"
    #[serde(default = "default_qr_size")]
    pub qr_size_pct: f32,
    #[serde(default = "default_true")]
    pub qr_white_bg: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PrintPhotoResult {
    pub mode: String,
    pub printer: Option<String>,
    pub pdf_path: String,
    pub sheet_width_px: u32,
    pub sheet_height_px: u32,
    pub sheet_w_mm: f32,
    pub sheet_h_mm: f32,
    pub message: String,
}

fn default_bits() -> u8 { 8 }
fn default_mode() -> String { "print".into() }
fn default_paper_w() -> f32 { 100.0 }
fn default_paper_h() -> f32 { 148.0 }
fn default_orientation() -> String { "auto".into() }
fn default_true() -> bool { true }
fn default_fit() -> String { "cover".into() }
fn default_margin() -> f32 { 5.0 }
fn default_bleed() -> f32 { 1.5 }
fn default_dpi() -> u32 { 300 }
fn default_copies() -> u32 { 1 }
fn default_qr_pos() -> String { "br".into() }
fn default_qr_size() -> f32 { 14.0 }

fn is_selphy_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    lower.contains("selphy") || lower.contains("cp1500") || lower.contains("cp1300") || lower.contains("cp1200")
}

#[tauri::command]
pub async fn list_printers() -> Result<PrinterListInfo, String> {
    tauri::async_runtime::spawn_blocking(list_printers_sync)
        .await
        .map_err(|e| format!("Skriveroppslag feilet: {e}"))
}

fn list_printers_sync() -> PrinterListInfo {
    #[cfg(target_os = "windows")]
    {
        return list_printers_windows();
    }
    #[cfg(not(target_os = "windows"))]
    {
        list_printers_cups()
    }
}

#[cfg(not(target_os = "windows"))]
fn list_printers_cups() -> PrinterListInfo {
    let mut default_printer: Option<String> = None;
    let mut scheduler_running = true;

    if let Ok(out) = Command::new("lpstat").arg("-d").output() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr.to_ascii_lowercase().contains("not running") {
            scheduler_running = false;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        for line in stdout.lines() {
            if let Some(idx) = line.rfind(':') {
                let candidate = line[idx + 1..].trim();
                if !candidate.is_empty() && !candidate.to_ascii_lowercase().contains("no system default") {
                    default_printer = Some(candidate.to_string());
                }
            }
        }
    } else {
        scheduler_running = false;
    }

    let mut printers = Vec::new();
    if let Ok(out) = Command::new("lpstat").arg("-p").output() {
        let stderr = String::from_utf8_lossy(&out.stderr);
        if stderr.to_ascii_lowercase().contains("not running") {
            scheduler_running = false;
        }
        let stdout = String::from_utf8_lossy(&out.stdout);
        for line in stdout.lines() {
            let trimmed = line.trim();
            if let Some(rest) = trimmed.strip_prefix("printer ") {
                if let Some(name) = rest.split_whitespace().next() {
                    let is_def = default_printer.as_deref() == Some(name);
                    printers.push(PrinterInfo {
                        name: name.to_string(),
                        is_default: is_def,
                        is_selphy: is_selphy_name(name),
                        status: rest.to_string(),
                    });
                }
            }
        }
    }

    // Prioritize SELPHY printers, then default printer, then alphabetical.
    printers.sort_by(|a, b| {
        b.is_selphy
            .cmp(&a.is_selphy)
            .then_with(|| b.is_default.cmp(&a.is_default))
            .then_with(|| a.name.cmp(&b.name))
    });

    PrinterListInfo {
        printers,
        default_printer,
        scheduler_running,
        platform: std::env::consts::OS.to_string(),
    }
}

#[cfg(target_os = "windows")]
fn list_printers_windows() -> PrinterListInfo {
    let mut printers = Vec::new();
    let mut default_printer = None;
    if let Ok(out) = Command::new("powershell")
        .args([
            "-NoProfile",
            "-Command",
            "Get-Printer | Select-Object Name,Default,PrinterStatus | ConvertTo-Json -Compress",
        ])
        .output()
    {
        if out.status.success() {
            let txt = String::from_utf8_lossy(&out.stdout);
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(txt.trim()) {
                let items = match val {
                    serde_json::Value::Array(arr) => arr,
                    obj @ serde_json::Value::Object(_) => vec![obj],
                    _ => vec![],
                };
                for item in items {
                    if let Some(name) = item.get("Name").and_then(|v| v.as_str()) {
                        let is_def = item.get("Default").and_then(|v| v.as_bool()).unwrap_or(false);
                        if is_def {
                            default_printer = Some(name.to_string());
                        }
                        printers.push(PrinterInfo {
                            name: name.to_string(),
                            is_default: is_def,
                            is_selphy: is_selphy_name(name),
                            status: item
                                .get("PrinterStatus")
                                .and_then(|v| v.as_u64())
                                .map(|s| format!("Status {s}"))
                                .unwrap_or_default(),
                        });
                    }
                }
            }
        }
    }
    printers.sort_by(|a, b| {
        b.is_selphy
            .cmp(&a.is_selphy)
            .then_with(|| b.is_default.cmp(&a.is_default))
            .then_with(|| a.name.cmp(&b.name))
    });
    PrinterListInfo {
        printers,
        default_printer,
        scheduler_running: true,
        platform: "windows".into(),
    }
}

pub fn parse_print_body(raw: &[u8]) -> Result<(PrintPhotoMeta, &[u8]), String> {
    if raw.len() < 4 {
        return Err("Ugyldig utskriftsdata (for kort).".into());
    }
    let header_len = u32::from_le_bytes([raw[0], raw[1], raw[2], raw[3]]) as usize;
    if header_len == 0 || header_len > MAX_HEADER_BYTES || 4 + header_len > raw.len() {
        return Err("Ugyldig utskriftshode.".into());
    }
    let meta: PrintPhotoMeta = serde_json::from_slice(&raw[4..4 + header_len])
        .map_err(|e| format!("Kunne ikke lese utskriftsvalg: {e}"))?;
    if meta.bits != 8 {
        return Err("Direkte utskrift krever 8-bit sRGB-piksler.".into());
    }
    let expected = (meta.width as usize)
        .checked_mul(meta.height as usize)
        .and_then(|px| px.checked_mul(3))
        .ok_or_else(|| "Bildeoppløsningen er for stor.".to_string())?;
    let pixels = &raw[4 + header_len..];
    if pixels.len() != expected {
        return Err(format!(
            "Pikseldata matcher ikke dimensjonene (forventet {expected}, fikk {}).",
            pixels.len()
        ));
    }
    Ok((meta, pixels))
}

pub fn resolve_sheet_mm(meta: &PrintPhotoMeta) -> (f32, f32) {
    let w = meta.paper_w_mm.clamp(20.0, 600.0);
    let h = meta.paper_h_mm.clamp(20.0, 600.0);
    let (short_mm, long_mm) = if w <= h { (w, h) } else { (h, w) };
    match meta.orientation.as_str() {
        "portrait" => (short_mm, long_mm),
        "landscape" => (long_mm, short_mm),
        _ => {
            if meta.width > meta.height {
                (long_mm, short_mm)
            } else {
                (short_mm, long_mm)
            }
        }
    }
}

pub fn compose_print_sheet(meta: &PrintPhotoMeta, pixels: &[u8]) -> Result<(RgbImage, f32, f32), String> {
    let src = RgbImage::from_raw(meta.width, meta.height, pixels.to_vec())
        .ok_or_else(|| "Kunne ikke opprette RGB-bilde.".to_string())?;
    let (sheet_w_mm, sheet_h_mm) = resolve_sheet_mm(meta);
    let dpi = meta.dpi.clamp(150, 600) as f32;
    let sheet_px_w = ((sheet_w_mm / 25.4) * dpi).round().clamp(100.0, 12000.0) as u32;
    let sheet_px_h = ((sheet_h_mm / 25.4) * dpi).round().clamp(100.0, 12000.0) as u32;

    let mut canvas = RgbImage::from_pixel(sheet_px_w, sheet_px_h, Rgb([255, 255, 255]));

    let margin_px = if meta.borderless {
        0
    } else {
        ((meta.margin_mm.clamp(0.0, 40.0) / 25.4) * dpi).round() as u32
    };
    let box_w = sheet_px_w.saturating_sub(margin_px.saturating_mul(2)).max(16);
    let box_h = sheet_px_h.saturating_sub(margin_px.saturating_mul(2)).max(16);

    let src_w = src.width().max(1) as f32;
    let src_h = src.height().max(1) as f32;
    let dst_w = box_w as f32;
    let dst_h = box_h as f32;

    if meta.fit_mode == "contain" {
        let scale = (dst_w / src_w).min(dst_h / src_h);
        let draw_w = (src_w * scale).round().max(1.0) as u32;
        let draw_h = (src_h * scale).round().max(1.0) as u32;
        let resized = image::imageops::resize(&src, draw_w, draw_h, FilterType::Lanczos3);
        let off_x = margin_px + (box_w.saturating_sub(draw_w)) / 2;
        let off_y = margin_px + (box_h.saturating_sub(draw_h)) / 2;
        image::imageops::overlay(&mut canvas, &resized, off_x as i64, off_y as i64);
    } else {
        // Cover mode: fyll hele arket/området, med valgfri kantløs overbleed (for å unngå hvit kant ved papirtoleranse).
        let bleed_factor = if meta.borderless {
            1.0 + (meta.bleed_pct.clamp(0.0, 4.0) / 100.0)
        } else {
            1.0
        };
        let scale = (dst_w / src_w).max(dst_h / src_h) * bleed_factor;
        let scaled_w = (src_w * scale).round().max(dst_w) as u32;
        let scaled_h = (src_h * scale).round().max(dst_h) as u32;
        let resized = image::imageops::resize(&src, scaled_w, scaled_h, FilterType::Lanczos3);
        let crop_x = (scaled_w.saturating_sub(box_w)) / 2;
        let crop_y = (scaled_h.saturating_sub(box_h)) / 2;
        let cropped = image::imageops::crop_imm(&resized, crop_x, crop_y, box_w, box_h).to_image();
        image::imageops::overlay(&mut canvas, &cropped, margin_px as i64, margin_px as i64);
    }

    if meta.qr_enabled && !meta.qr_url.trim().is_empty() {
        draw_qr_overlay_rgb(
            &mut canvas,
            meta.qr_url.trim(),
            &meta.qr_position,
            meta.qr_size_pct,
            meta.qr_white_bg,
            margin_px,
        )?;
    }

    Ok((canvas, sheet_w_mm, sheet_h_mm))
}

pub fn draw_qr_overlay_rgb(
    canvas: &mut RgbImage,
    url: &str,
    position: &str,
    size_pct: f32,
    white_bg: bool,
    margin_px: u32,
) -> Result<(), String> {
    let qr = crate::qr_code::encode_qr_matrix(url)?;
    let short_side = canvas.width().min(canvas.height()) as f32;
    let total_px = ((short_side * (size_pct.clamp(6.0, 35.0) / 100.0)).round() as u32).max(qr.size as u32 + 4);
    let quiet_modules = if white_bg { 2u32 } else { 0u32 };
    let grid_modules = qr.size as u32 + quiet_modules * 2;
    let mod_px = (total_px / grid_modules).max(1);
    let box_px = mod_px * grid_modules;
    let edge_pad = margin_px + ((short_side * 0.03).round() as u32).max(12);

    let (x0, y0) = match position {
        "bl" => (edge_pad, canvas.height().saturating_sub(edge_pad + box_px)),
        "tr" => (canvas.width().saturating_sub(edge_pad + box_px), edge_pad),
        "tl" => (edge_pad, edge_pad),
        _ => (
            canvas.width().saturating_sub(edge_pad + box_px),
            canvas.height().saturating_sub(edge_pad + box_px),
        ),
    };

    for py in 0..box_px {
        let dy = y0 + py;
        if dy >= canvas.height() {
            continue;
        }
        let my = py / mod_px;
        for px in 0..box_px {
            let dx = x0 + px;
            if dx >= canvas.width() {
                continue;
            }
            let mx = px / mod_px;
            let in_qr = mx >= quiet_modules
                && my >= quiet_modules
                && (mx - quiet_modules) < qr.size as u32
                && (my - quiet_modules) < qr.size as u32;
            let dark = if in_qr {
                let r = (my - quiet_modules) as usize;
                let c = (mx - quiet_modules) as usize;
                qr.modules[r * qr.size + c]
            } else {
                false
            };
            if dark {
                canvas.put_pixel(dx, dy, Rgb([14, 14, 16]));
            } else if white_bg {
                canvas.put_pixel(dx, dy, Rgb([255, 255, 255]));
            }
        }
    }
    Ok(())
}

pub fn build_single_page_pdf(sheet: &RgbImage, page_w_mm: f32, page_h_mm: f32, quality: u8) -> Result<Vec<u8>, String> {
    let mut jpg = Vec::with_capacity((sheet.width() * sheet.height() / 3) as usize);
    {
        let mut cursor = Cursor::new(&mut jpg);
        let enc = JpegEncoder::new_with_quality(&mut cursor, quality.clamp(80, 100));
        enc.write_image(sheet.as_raw(), sheet.width(), sheet.height(), ExtendedColorType::Rgb8)
            .map_err(|e| format!("JPEG-koding for utskrift feilet: {e}"))?;
    }

    let w_pt = page_w_mm * MM_TO_PT;
    let h_pt = page_h_mm * MM_TO_PT;

    let mut img_obj = Vec::with_capacity(jpg.len() + 200);
    let _ = writeln!(
        img_obj,
        "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream",
        sheet.width(),
        sheet.height(),
        jpg.len()
    );
    img_obj.extend_from_slice(&jpg);
    img_obj.extend_from_slice(b"\nendstream");

    let ops = format!("q\n{w_pt:.3} 0 0 {h_pt:.3} 0 0 cm\n/Im0 Do\nQ\n");
    let content_obj = format!("<< /Length {} >>\nstream\n{}endstream", ops.len(), ops).into_bytes();

    let page_obj = format!(
        "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {w_pt:.3} {h_pt:.3}] /TrimBox [0 0 {w_pt:.3} {h_pt:.3}] /Resources << /XObject << /Im0 3 0 R >> >> /Contents 4 0 R >>"
    )
    .into_bytes();

    let objects: Vec<Vec<u8>> = vec![
        b"<< /Type /Catalog /Pages 2 0 R >>".to_vec(),
        b"<< /Type /Pages /Kids [5 0 R] /Count 1 >>".to_vec(),
        img_obj,
        content_obj,
        page_obj,
    ];

    let mut pdf = Vec::with_capacity(jpg.len() + 1024);
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    let mut offsets = Vec::with_capacity(objects.len());
    for (i, obj) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        let _ = writeln!(pdf, "{} 0 obj", i + 1);
        pdf.extend_from_slice(obj);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref_pos = pdf.len();
    let _ = writeln!(pdf, "xref\n0 {}", objects.len() + 1);
    let _ = writeln!(pdf, "0000000000 65535 f ");
    for off in offsets {
        let _ = writeln!(pdf, "{off:010} 00000 n ");
    }
    let _ = writeln!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_pos}\n%%EOF",
        objects.len() + 1
    );
    Ok(pdf)
}

fn match_cups_media(w_mm: f32, h_mm: f32, lpoptions_out: Option<&str>) -> String {
    let (short_mm, long_mm) = if w_mm <= h_mm { (w_mm, h_mm) } else { (h_mm, w_mm) };
    let is_postcard = (short_mm - 100.0).abs() <= 2.5 && (long_mm - 148.0).abs() <= 2.5;
    let is_4x6 = (short_mm - 101.6).abs() <= 3.0 && (long_mm - 152.4).abs() <= 3.5;
    let is_l = (short_mm - 89.0).abs() <= 2.5 && (long_mm - 119.0).abs() <= 2.5;
    let is_card = (short_mm - 54.0).abs() <= 2.5 && (long_mm - 86.0).abs() <= 2.5;
    let is_a4 = (short_mm - 210.0).abs() <= 2.5 && (long_mm - 297.0).abs() <= 2.5;
    let is_a3 = (short_mm - 297.0).abs() <= 2.5 && (long_mm - 420.0).abs() <= 2.5;
    let is_letter = (short_mm - 215.9).abs() <= 2.5 && (long_mm - 279.4).abs() <= 2.5;

    if let Some(opts) = lpoptions_out {
        for line in opts.lines() {
            if !(line.starts_with("PageSize/") || line.starts_with("media/")) {
                continue;
            }
            if let Some((_, rhs)) = line.split_once(':') {
                let choices: Vec<&str> = rhs.split_whitespace().map(|s| s.trim_start_matches('*')).collect();
                let find_any = |needles: &[&str]| -> Option<String> {
                    for n in needles {
                        if let Some(found) = choices.iter().find(|c| c.eq_ignore_ascii_case(n)) {
                            return Some((*found).to_string());
                        }
                    }
                    None
                };
                if is_postcard {
                    if let Some(m) = find_any(&[
                        "Postcard.Fullbleed",
                        "jpn_hagaki_100x148mm",
                        "Postcard",
                        "Hagaki",
                        "P",
                        "w288h420",
                        "4x6",
                        "na_index-4x6_4x6in",
                    ]) {
                        return m;
                    }
                } else if is_4x6 {
                    if let Some(m) = find_any(&["na_index-4x6_4x6in", "4x6.Fullbleed", "4x6", "w288h432", "Postcard"]) {
                        return m;
                    }
                } else if is_l {
                    if let Some(m) = find_any(&["oe_photo-l_3.5x5in", "L", "3.5x5", "w252h360"]) {
                        return m;
                    }
                } else if is_card {
                    if let Some(m) = find_any(&["om_card_54x86mm", "Card", "C"]) {
                        return m;
                    }
                } else if is_a4 {
                    if let Some(m) = find_any(&["iso_a4_210x297mm", "A4"]) {
                        return m;
                    }
                } else if is_a3 {
                    if let Some(m) = find_any(&["iso_a3_297x420mm", "A3"]) {
                        return m;
                    }
                } else if is_letter {
                    if let Some(m) = find_any(&["na_letter_8.5x11in", "Letter"]) {
                        return m;
                    }
                }
            }
        }
    }

    if is_a4 {
        "A4".into()
    } else if is_a3 {
        "A3".into()
    } else if is_letter {
        "Letter".into()
    } else {
        format!("Custom.{short_mm:.1}x{long_mm:.1}mm")
    }
}

pub fn build_cups_args(
    printer: Option<&str>,
    copies: u32,
    w_mm: f32,
    h_mm: f32,
    borderless: bool,
    job_title: &str,
    lpoptions_out: Option<&str>,
    pdf_path: &Path,
) -> Vec<String> {
    let mut args = Vec::new();
    if let Some(p) = printer {
        if !p.trim().is_empty() {
            args.push("-d".into());
            args.push(p.trim().to_string());
        }
    }
    args.push("-n".into());
    args.push(copies.clamp(1, 99).to_string());
    args.push("-t".into());
    args.push(job_title.to_string());

    let media = match_cups_media(w_mm, h_mm, lpoptions_out);
    args.push("-o".into());
    args.push(format!("media={media}"));

    if borderless {
        args.push("-o".into());
        args.push("print-scaling=fill".into());
        args.push("-o".into());
        args.push("page-left=0".into());
        args.push("-o".into());
        args.push("page-right=0".into());
        args.push("-o".into());
        args.push("page-top=0".into());
        args.push("-o".into());
        args.push("page-bottom=0".into());

        if let Some(opts) = lpoptions_out {
            for line in opts.lines() {
                if line.starts_with("StpFullBleed/") && line.contains("True") {
                    args.push("-o".into());
                    args.push("StpFullBleed=True".into());
                } else if line.starts_with("Borderless/") {
                    if line.contains("True") {
                        args.push("-o".into());
                        args.push("Borderless=True".into());
                    } else if line.contains("Yes") {
                        args.push("-o".into());
                        args.push("Borderless=Yes".into());
                    }
                }
            }
        }
    } else {
        args.push("-o".into());
        args.push("print-scaling=fit".into());
    }

    args.push(pdf_path.to_string_lossy().to_string());
    args
}

fn validate_save_pdf_path(raw: &str) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err("Mangler filnavn for PDF.".into());
    }
    let path = PathBuf::from(trimmed);
    if path
        .extension()
        .and_then(|e| e.to_str())
        .map(|s| s.to_ascii_lowercase())
        != Some("pdf".into())
    {
        return Err("Filnavnet må slutte på .pdf".into());
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    if !parent.is_dir() {
        return Err("Lagringsmappen finnes ikke.".into());
    }
    if let Ok(meta) = fs::symlink_metadata(&path) {
        if meta.file_type().is_symlink() || meta.is_dir() {
            return Err("Kan ikke overskrive denne banen.".into());
        }
    }
    Ok(path)
}

fn write_atomic(target: &Path, bytes: &[u8]) -> Result<(), String> {
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let tmp = target.with_file_name(format!(".skimre-print-{ts}.tmp"));
    {
        let f = File::create(&tmp).map_err(|e| format!("Kunne ikke opprette PDF: {e}"))?;
        let mut w = BufWriter::new(f);
        w.write_all(bytes).map_err(|e| format!("Kunne ikke skrive PDF: {e}"))?;
        w.flush().map_err(|e| format!("Kunne ikke fullføre skriving: {e}"))?;
    }
    fs::rename(&tmp, target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Kunne ikke lagre PDF: {e}")
    })
}

fn open_file_in_viewer(path: &Path) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    let status = Command::new("xdg-open").arg(path).spawn();
    #[cfg(target_os = "macos")]
    let status = Command::new("open").arg(path).spawn();
    #[cfg(target_os = "windows")]
    let status = Command::new("cmd")
        .args(["/C", "start", "", &path.to_string_lossy()])
        .spawn();
    status
        .map(|_| ())
        .map_err(|e| format!("Kunne ikke åpne utskrifts-PDF i systemvisning: {e}"))
}

#[tauri::command]
pub async fn print_photo_direct(request: Request<'_>) -> Result<PrintPhotoResult, String> {
    let body = match request.body() {
        InvokeBody::Raw(bytes) => bytes.to_vec(),
        InvokeBody::Json(_) => return Err("Ugyldig binærformat for utskrift.".into()),
    };

    tauri::async_runtime::spawn_blocking(move || -> Result<PrintPhotoResult, String> {
        let (meta, pixels) = parse_print_body(&body)?;
        let (sheet, sheet_w_mm, sheet_h_mm) = compose_print_sheet(&meta, pixels)?;
        let pdf_bytes = build_single_page_pdf(&sheet, sheet_w_mm, sheet_h_mm, 96)?;

        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);

        let pdf_path: PathBuf = if meta.mode == "save_pdf" {
            let p = validate_save_pdf_path(meta.output_path.as_deref().unwrap_or(""))?;
            write_atomic(&p, &pdf_bytes)?;
            p
        } else {
            let p = std::env::temp_dir().join(format!("skimre-print-{ts}.pdf"));
            write_atomic(&p, &pdf_bytes)?;
            p
        };

        let pdf_str = pdf_path.to_string_lossy().to_string();

        if meta.mode == "save_pdf" {
            return Ok(PrintPhotoResult {
                mode: meta.mode,
                printer: None,
                pdf_path: pdf_str.clone(),
                sheet_width_px: sheet.width(),
                sheet_height_px: sheet.height(),
                sheet_w_mm,
                sheet_h_mm,
                message: format!("Lagret utskriftsklar PDF: {pdf_str}"),
            });
        }

        if meta.mode == "open_pdf" {
            open_file_in_viewer(&pdf_path)?;
            return Ok(PrintPhotoResult {
                mode: meta.mode,
                printer: None,
                pdf_path: pdf_str,
                sheet_width_px: sheet.width(),
                sheet_height_px: sheet.height(),
                sheet_w_mm,
                sheet_h_mm,
                message: "Åpnet utskriftsklar PDF i systemets utskriftsvisning.".into(),
            });
        }

        // Direct print to selected or default printer
        let chosen_printer = meta
            .printer
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());
        if let Some(p) = chosen_printer {
            if p.chars().any(|c| c.is_control()) {
                return Err("Ugyldig skrivernavn.".into());
            }
        }
        let job_title = meta
            .job_title
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or("Skimre Photo Print");

        #[cfg(not(target_os = "windows"))]
        {
            let lpoptions_out = chosen_printer.and_then(|p| {
                Command::new("lpoptions")
                    .args(["-p", p, "-l"])
                    .output()
                    .ok()
                    .filter(|o| o.status.success())
                    .map(|o| String::from_utf8_lossy(&o.stdout).to_string())
            });
            let args = build_cups_args(
                chosen_printer,
                meta.copies,
                sheet_w_mm,
                sheet_h_mm,
                meta.borderless,
                job_title,
                lpoptions_out.as_deref(),
                &pdf_path,
            );
            let out = Command::new("lp")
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
            Ok(PrintPhotoResult {
                mode: meta.mode,
                printer: chosen_printer.map(|s| s.to_string()),
                pdf_path: pdf_str,
                sheet_width_px: sheet.width(),
                sheet_height_px: sheet.height(),
                sheet_w_mm,
                sheet_h_mm,
                message: if stdout.is_empty() {
                    "Sendt til skriver.".into()
                } else {
                    stdout
                },
            })
        }

        #[cfg(target_os = "windows")]
        {
            let ps_cmd = if let Some(p) = chosen_printer {
                let escaped_p = p.replace('\'', "''");
                let escaped_f = pdf_str.replace('\'', "''");
                format!("Start-Process -FilePath '{escaped_f}' -Verb PrintTo -ArgumentList '\"{escaped_p}\"'")
            } else {
                let escaped_f = pdf_str.replace('\'', "''");
                format!("Start-Process -FilePath '{escaped_f}' -Verb Print")
            };
            let out = Command::new("powershell")
                .args(["-NoProfile", "-Command", &ps_cmd])
                .output()
                .map_err(|e| format!("Kunne ikke starte utskrift: {e}"))?;
            if !out.status.success() {
                let err_txt = String::from_utf8_lossy(&out.stderr).trim().to_string();
                return Err(format!("Utskrift feilet: {err_txt}"));
            }
            Ok(PrintPhotoResult {
                mode: meta.mode,
                printer: chosen_printer.map(|s| s.to_string()),
                pdf_path: pdf_str,
                sheet_width_px: sheet.width(),
                sheet_height_px: sheet.height(),
                sheet_w_mm,
                sheet_h_mm,
                message: "Sendt til skriver.".into(),
            })
        }
    })
    .await
    .map_err(|e| format!("Utskriftstråd feilet: {e}"))?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid_rgb(w: u32, h: u32, rgb: [u8; 3]) -> Vec<u8> {
        let mut out = Vec::with_capacity((w * h * 3) as usize);
        for _ in 0..(w * h) {
            out.extend_from_slice(&rgb);
        }
        out
    }

    #[test]
    fn compose_borderless_selphy_postcard_has_no_white_edges() {
        let meta = PrintPhotoMeta {
            width: 300,
            height: 200,
            bits: 8,
            printer: None,
            mode: "open_pdf".into(),
            paper_w_mm: 100.0,
            paper_h_mm: 148.0,
            orientation: "auto".into(),
            borderless: true,
            fit_mode: "cover".into(),
            margin_mm: 5.0,
            bleed_pct: 1.5,
            dpi: 300,
            copies: 1,
            output_path: None,
            job_title: None,
            qr_enabled: false,
            qr_url: String::new(),
            qr_position: "br".into(),
            qr_size_pct: 14.0,
            qr_white_bg: true,
        };
        let px = solid_rgb(300, 200, [40, 120, 200]);
        let (sheet, w_mm, h_mm) = compose_print_sheet(&meta, &px).unwrap();
        // Auto-oriented landscape to match 300x200 source
        assert!((w_mm - 148.0).abs() < 0.01);
        assert!((h_mm - 100.0).abs() < 0.01);
        assert_eq!(sheet.width(), 1748);
        assert_eq!(sheet.height(), 1181);
        // Corners must be the photo color, zero white border
        assert_eq!(sheet.get_pixel(0, 0).0, [40, 120, 200]);
        assert_eq!(sheet.get_pixel(1747, 1180).0, [40, 120, 200]);
    }

    #[test]
    fn compose_margin_mode_adds_white_border() {
        let meta = PrintPhotoMeta {
            width: 200,
            height: 300,
            bits: 8,
            printer: None,
            mode: "open_pdf".into(),
            paper_w_mm: 100.0,
            paper_h_mm: 148.0,
            orientation: "auto".into(),
            borderless: false,
            fit_mode: "contain".into(),
            margin_mm: 5.0,
            bleed_pct: 0.0,
            dpi: 300,
            copies: 1,
            output_path: None,
            job_title: None,
            qr_enabled: false,
            qr_url: String::new(),
            qr_position: "br".into(),
            qr_size_pct: 14.0,
            qr_white_bg: true,
        };
        let px = solid_rgb(200, 300, [20, 30, 40]);
        let (sheet, w_mm, h_mm) = compose_print_sheet(&meta, &px).unwrap();
        assert!((w_mm - 100.0).abs() < 0.01);
        assert!((h_mm - 148.0).abs() < 0.01);
        assert_eq!(sheet.get_pixel(0, 0).0, [255, 255, 255]);
        assert_eq!(sheet.get_pixel(sheet.width() / 2, sheet.height() / 2).0, [20, 30, 40]);
    }

    #[test]
    fn single_page_pdf_is_valid_with_exact_mediabox() {
        let sheet = RgbImage::from_pixel(1181, 1748, Rgb([100, 150, 200]));
        let pdf = build_single_page_pdf(&sheet, 100.0, 148.0, 95).unwrap();
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.starts_with("%PDF-1.4"));
        assert!(text.contains("/MediaBox [0 0 283.465 419.528]"));
        assert!(text.contains("/DCTDecode"));
        assert!(text.trim_end().ends_with("%%EOF"));
    }

    #[test]
    fn cups_args_detects_selphy_borderless_and_postcard_media() {
        let lpopts = "\
PageSize/Media Size: *Postcard.Fullbleed Postcard L Card\n\
Borderless/Borderless Printing: *True False\n\
";
        let args = build_cups_args(
            Some("Canon_SELPHY_CP1500"),
            2,
            148.0,
            100.0,
            true,
            "Test",
            Some(lpopts),
            Path::new("/tmp/test.pdf"),
        );
        assert!(args.windows(2).any(|w| w == ["-d", "Canon_SELPHY_CP1500"]));
        assert!(args.windows(2).any(|w| w == ["-n", "2"]));
        assert!(args.windows(2).any(|w| w == ["-o", "media=Postcard.Fullbleed"]));
        assert!(args.windows(2).any(|w| w == ["-o", "print-scaling=fill"]));
        assert!(args.windows(2).any(|w| w == ["-o", "Borderless=True"]));
    }
}
