//! PDF-kontaktark (A4) for filmruller — ren Rust PDF 1.4-skriver uten nye avhengigheter.
//! Bruker eksisterende miniatyr- og redigerte-miniatyr-cache (/DCTDecode JPEG) og
//! innebygde Helvetica-fonter med WinAnsiEncoding (støtter æ, ø, å, ·, —).

use std::fs::{self, File};
use std::io::Write;
use std::path::Path;

use serde::Serialize;
use tauri::State;

use crate::edited_thumbs;
use crate::film_rolls::{self, FilmRollInfo};
use crate::library::{db, LibraryState};
use crate::thumbs;

const PAGE_W: f64 = 595.28; // A4 portrait (pt)
const PAGE_H: f64 = 841.89;
const MARGIN_X: f64 = 28.0;
const HEADER_TOP: f64 = 26.0;
const HEADER_H: f64 = 58.0;
const FOOTER_H: f64 = 26.0;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SheetLayout {
    Grid6x6,
    Grid5x4,
}

impl SheetLayout {
    fn parse(s: &str) -> Self {
        if s == "5x4" {
            Self::Grid5x4
        } else {
            Self::Grid6x6
        }
    }

    fn cols_rows(self) -> (usize, usize) {
        match self {
            Self::Grid6x6 => (6, 6),
            Self::Grid5x4 => (4, 5),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SheetTheme {
    Paper,
    Darkroom,
}

impl SheetTheme {
    fn parse(s: &str) -> Self {
        if s == "darkroom" {
            Self::Darkroom
        } else {
            Self::Paper
        }
    }
}

#[derive(Debug, Clone)]
pub struct ContactFrame {
    pub index: usize,
    pub file_name: String,
    pub rating: i64,
    pub jpeg: Vec<u8>,
    pub width: u32,
    pub height: u32,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactSheetResult {
    pub path: String,
    pub pages: usize,
    pub frames: usize,
    pub skipped: usize,
}

/// Konverterer Unicode-tekst til PDF WinAnsiEncoding (ISO-8859-1 + vanlige tegn) og escaper.
fn pdf_escape(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len() + 4);
    for ch in text.chars() {
        let byte = match ch {
            '\\' => {
                out.extend_from_slice(b"\\\\");
                continue;
            }
            '(' => {
                out.extend_from_slice(b"\\(");
                continue;
            }
            ')' => {
                out.extend_from_slice(b"\\)");
                continue;
            }
            '\n' | '\r' | '\t' => b' ',
            ' '..='~' => ch as u8,
            '\u{00A0}'..='\u{00FF}' => ch as u8, // inkluderer æ ø å Æ Ø Å ·
            '\u{2013}' => 0x96,                  // –
            '\u{2014}' => 0x97,                  // —
            '\u{2022}' => 0x95,                  // •
            '\u{2026}' => 0x85,                  // …
            '\u{2605}' => b'*',                  // ★ (fallback i Helvetica WinAnsi)
            _ => b'?',
        };
        if byte >= 0x80 {
            out.extend_from_slice(format!("\\{:03o}", byte).as_bytes());
        } else {
            out.push(byte);
        }
    }
    out
}

fn truncate_chars(s: &str, max: usize) -> String {
    if s.chars().count() <= max {
        return s.to_string();
    }
    let mut out: String = s.chars().take(max.saturating_sub(1)).collect();
    out.push('…');
    out
}

/// Finner (width, height) i en JPEG-buffer (bruker `image` sin raske dimensjonsleser).
fn jpeg_dimensions(jpeg: &[u8]) -> Option<(u32, u32)> {
    let cursor = std::io::Cursor::new(jpeg);
    image::ImageReader::with_format(cursor, image::ImageFormat::Jpeg)
        .into_dimensions()
        .ok()
        .filter(|&(w, h)| w > 0 && h > 0)
}

fn push_text(buf: &mut Vec<u8>, font: &str, size: f64, x: f64, y: f64, rgb: (f64, f64, f64), text: &str) {
    let escaped = pdf_escape(text);
    let _ = write!(
        buf,
        "BT /{font} {size:.2} Tf {r:.3} {g:.3} {b:.3} rg 1 0 0 1 {x:.2} {y:.2} Tm (",
        r = rgb.0,
        g = rgb.1,
        b = rgb.2,
    );
    buf.extend_from_slice(&escaped);
    buf.extend_from_slice(b") Tj ET\n");
}

fn approximate_text_width(text: &str, size: f64) -> f64 {
    text.chars().count() as f64 * size * 0.50
}

/// Bygger komplett PDF 1.4-dokument som `Vec<u8>`.
pub fn build_contact_sheet_pdf(
    roll: &FilmRollInfo,
    frames: &[ContactFrame],
    layout: SheetLayout,
    theme: SheetTheme,
    include_ratings: bool,
) -> Vec<u8> {
    let (cols, rows) = layout.cols_rows();
    let per_page = cols * rows;
    let total_pages = (frames.len().max(1) + per_page - 1) / per_page;

    let (bg, fg, muted, border, accent) = match theme {
        SheetTheme::Paper => (
            (1.0, 1.0, 1.0),
            (0.09, 0.09, 0.10),
            (0.42, 0.42, 0.44),
            (0.82, 0.82, 0.84),
            (0.60, 0.44, 0.22),
        ),
        SheetTheme::Darkroom => (
            (0.075, 0.075, 0.082),
            (0.93, 0.92, 0.90),
            (0.60, 0.59, 0.57),
            (0.24, 0.24, 0.26),
            (0.82, 0.66, 0.42),
        ),
    };

    // PDF-objekter (1-indeksert)
    // 1: Catalog
    // 2: Pages
    // 3: Font Helvetica (F1)
    // 4: Font Helvetica-Bold (F2)
    let mut objects: Vec<Vec<u8>> = Vec::new();
    objects.push(Vec::new()); // placeholder 1: Catalog
    objects.push(Vec::new()); // placeholder 2: Pages
    objects.push(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>".to_vec(),
    );
    objects.push(
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>".to_vec(),
    );

    let meta_parts: Vec<String> = [
        roll.film_stock.clone(),
        roll.iso.map(|i| format!("ISO {i}")).unwrap_or_default(),
        roll.camera.clone(),
        roll.lens.clone(),
        roll.shot_date.clone(),
        if roll.dev_date.is_empty() {
            String::new()
        } else {
            format!("Fremkalt {}", roll.dev_date)
        },
        roll.dev_method.clone(),
        roll.scan_method.clone(),
    ]
    .into_iter()
    .filter(|s| !s.is_empty())
    .collect();
    let subtitle = meta_parts.join(" · ");
    let note_line = if roll.notes.is_empty() {
        String::new()
    } else {
        truncate_chars(&roll.notes.replace('\n', " "), 115)
    };

    let grid_top = PAGE_H - HEADER_TOP - HEADER_H;
    let grid_bottom = FOOTER_H + 12.0;
    let grid_w = PAGE_W - 2.0 * MARGIN_X;
    let grid_h = grid_top - grid_bottom;
    let gap_x = if cols == 6 { 8.0 } else { 12.0 };
    let gap_y = if rows == 6 { 10.0 } else { 14.0 };
    let label_h = if cols == 6 { 11.0 } else { 13.0 };
    let cell_w = (grid_w - gap_x * (cols as f64 - 1.0)) / cols as f64;
    let cell_h = (grid_h - gap_y * (rows as f64 - 1.0)) / rows as f64;
    let img_box_h = (cell_h - label_h).max(16.0);
    let max_name_chars = if cols == 6 { 13 } else { 20 };

    let mut page_ids = Vec::with_capacity(total_pages);

    for page_idx in 0..total_pages {
        let start = page_idx * per_page;
        let end = (start + per_page).min(frames.len());
        let slice = if frames.is_empty() { &[] } else { &frames[start..end] };

        let mut xobj_entries = Vec::new();
        let mut content = Vec::with_capacity(4096);

        // Bakgrunn
        let _ = write!(
            content,
            "{r:.3} {g:.3} {b:.3} rg 0 0 {PAGE_W:.2} {PAGE_H:.2} re f\n",
            r = bg.0,
            g = bg.1,
            b = bg.2,
        );

        // Header
        let title_y = PAGE_H - HEADER_TOP - 14.0;
        push_text(&mut content, "F2", 15.0, MARGIN_X, title_y, fg, &truncate_chars(&roll.name, 55));

        let right_label = format!("LUMORA · Kontaktark   Side {} / {}", page_idx + 1, total_pages);
        let right_x = PAGE_W - MARGIN_X - approximate_text_width(&right_label, 8.5);
        push_text(&mut content, "F1", 8.5, right_x.max(MARGIN_X + 180.0), title_y + 2.0, accent, &right_label);

        if !subtitle.is_empty() {
            push_text(
                &mut content,
                "F1",
                8.5,
                MARGIN_X,
                title_y - 16.0,
                muted,
                &truncate_chars(&subtitle, 108),
            );
        }
        if !note_line.is_empty() {
            push_text(&mut content, "F1", 7.5, MARGIN_X, title_y - 29.0, muted, &note_line);
        }
        let rule_y = grid_top + 10.0;
        let _ = write!(
            content,
            "{r:.3} {g:.3} {b:.3} RG 0.6 w {MARGIN_X:.2} {rule_y:.2} m {rx:.2} {rule_y:.2} l S\n",
            r = border.0,
            g = border.1,
            b = border.2,
            rx = PAGE_W - MARGIN_X,
        );

        // Filmruter
        for (local_i, frame) in slice.iter().enumerate() {
            let col = local_i % cols;
            let row = local_i / cols;
            let x0 = MARGIN_X + col as f64 * (cell_w + gap_x);
            let y_top = grid_top - row as f64 * (cell_h + gap_y);
            let box_y = y_top - img_box_h;

            // Ramme for ruten
            let _ = write!(
                content,
                "{r:.3} {g:.3} {b:.3} RG 0.45 w {x0:.2} {box_y:.2} {cell_w:.2} {img_box_h:.2} re S\n",
                r = border.0,
                g = border.1,
                b = border.2,
            );

            // Embedded JPEG XObject
            let obj_id = objects.len() + 1;
            let mut img_obj = Vec::with_capacity(frame.jpeg.len() + 192);
            let _ = write!(
                img_obj,
                "<< /Type /XObject /Subtype /Image /Width {} /Height {} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {} >>\nstream\n",
                frame.width,
                frame.height,
                frame.jpeg.len(),
            );
            img_obj.extend_from_slice(&frame.jpeg);
            img_obj.extend_from_slice(b"\nendstream");
            objects.push(img_obj);

            let res_name = format!("Im{local_i}");
            xobj_entries.push(format!("/{res_name} {obj_id} 0 R"));

            // Aspect-fit inni ruten med liten luftmargin
            let pad = 2.0;
            let avail_w = (cell_w - 2.0 * pad).max(4.0);
            let avail_h = (img_box_h - 2.0 * pad).max(4.0);
            let aspect = frame.width as f64 / frame.height.max(1) as f64;
            let (dw, dh) = if avail_w / avail_h > aspect {
                (avail_h * aspect, avail_h)
            } else {
                (avail_w, avail_w / aspect)
            };
            let dx = x0 + (cell_w - dw) * 0.5;
            let dy = box_y + (img_box_h - dh) * 0.5;
            let _ = write!(
                content,
                "q {dw:.2} 0 0 {dh:.2} {dx:.2} {dy:.2} cm /{res_name} Do Q\n"
            );

            // Bildenummer + filnavn (+ evt. stjerner)
            let label_y = box_y - (label_h - 2.5);
            let num_text = format!("{:02}", frame.index + 1);
            let fsize = if cols == 6 { 6.2 } else { 7.0 };
            push_text(&mut content, "F2", fsize, x0, label_y, accent, &num_text);

            let stars = if include_ratings && frame.rating > 0 {
                format!(" {}", "*".repeat(frame.rating.min(5) as usize))
            } else {
                String::new()
            };
            let name_text = format!("{}{}", truncate_chars(&frame.file_name, max_name_chars), stars);
            let name_x = x0 + 13.0;
            push_text(&mut content, "F1", fsize, name_x, label_y, muted, &name_text);
        }

        // Footer
        let footer_y = 14.0;
        let footer_text = format!("Antall bilder: {} · Opprettet i LUMORA", frames.len());
        push_text(&mut content, "F1", 7.5, MARGIN_X, footer_y, muted, &footer_text);

        // Content stream object
        let content_id = objects.len() + 1;
        let mut content_obj = Vec::with_capacity(content.len() + 64);
        let _ = write!(content_obj, "<< /Length {} >>\nstream\n", content.len());
        content_obj.extend_from_slice(&content);
        content_obj.extend_from_slice(b"\nendstream");
        objects.push(content_obj);

        // Page object
        let page_id = objects.len() + 1;
        let page_obj = format!(
            "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 {PAGE_W:.2} {PAGE_H:.2}] \
             /Resources << /Font << /F1 3 0 R /F2 4 0 R >> /XObject << {} >> >> \
             /Contents {content_id} 0 R >>",
            xobj_entries.join(" "),
        );
        objects.push(page_obj.into_bytes());
        page_ids.push(page_id);
    }

    // Fyll inn Catalog (1) og Pages (2)
    objects[0] = b"<< /Type /Catalog /Pages 2 0 R >>".to_vec();
    let kids = page_ids
        .iter()
        .map(|id| format!("{id} 0 R"))
        .collect::<Vec<_>>()
        .join(" ");
    objects[1] = format!("<< /Type /Pages /Kids [ {kids} ] /Count {} >>", page_ids.len()).into_bytes();

    // Skriv ut PDF + eksakt byte-offset xref-tabell
    let mut pdf = Vec::with_capacity(128 * 1024);
    pdf.extend_from_slice(b"%PDF-1.4\n%\xE2\xE3\xCF\xD3\n");
    let mut offsets = Vec::with_capacity(objects.len() + 1);
    offsets.push(0usize);
    for (idx, body) in objects.iter().enumerate() {
        offsets.push(pdf.len());
        let _ = write!(pdf, "{} 0 obj\n", idx + 1);
        pdf.extend_from_slice(body);
        pdf.extend_from_slice(b"\nendobj\n");
    }
    let xref_offset = pdf.len();
    let _ = write!(pdf, "xref\n0 {}\n", objects.len() + 1);
    pdf.extend_from_slice(b"0000000000 65535 f \n");
    for off in offsets.iter().skip(1) {
        let _ = write!(pdf, "{off:010} 00000 n \n");
    }
    let _ = write!(
        pdf,
        "trailer\n<< /Size {} /Root 1 0 R >>\nstartxref\n{xref_offset}\n%%EOF\n",
        objects.len() + 1,
    );
    pdf
}

#[tauri::command]
pub async fn export_film_roll_contact_sheet(
    library: State<'_, LibraryState>,
    roll_id: i64,
    output_path: String,
    layout: String,
    theme: String,
    include_ratings: bool,
) -> Result<ContactSheetResult, String> {
    let target = Path::new(&output_path).to_path_buf();
    if target.extension().and_then(|e| e.to_str()).map(|s| s.to_ascii_lowercase()) != Some("pdf".into()) {
        return Err("Filnavnet må slutte på .pdf".into());
    }
    let sheet_layout = SheetLayout::parse(&layout);
    let sheet_theme = SheetTheme::parse(&theme);
    let cache_dir = library.cache_dir.clone();

    let (roll, entries) = {
        let conn = library.lock_db();
        let rolls = film_rolls::list_rolls(&conn).map_err(|e| e.to_string())?;
        let roll = rolls
            .into_iter()
            .find(|r| r.id == roll_id)
            .ok_or_else(|| "Filmrullen finnes ikke".to_string())?;
        let files = film_rolls::roll_files(&conn, roll_id, db::SortMode::Name).map_err(|e| e.to_string())?;
        let mut entries = Vec::with_capacity(files.len());
        for f in files {
            if let Ok(Some(loc)) = db::file_location(&conn, f.id) {
                entries.push((f, loc));
            }
        }
        (roll, entries)
    };

    if entries.is_empty() {
        return Err("Filmrullen har ingen bilder ennå.".into());
    }

    let result = tauri::async_runtime::spawn_blocking(move || -> Result<ContactSheetResult, String> {
        let mut frames = Vec::with_capacity(entries.len());
        let mut skipped = 0usize;
        for (idx, (entry, loc)) in entries.into_iter().enumerate() {
            let kind = loc.kind;
            let jpeg_res = match edited_thumbs::lookup(&cache_dir, &loc) {
                edited_thumbs::Lookup::Found(bytes) => Ok(bytes),
                _ => thumbs::ensure(&cache_dir, &loc.abs_path, loc.size, loc.mtime, kind)
                    .map(|e| e.jpeg)
                    .map_err(|e| e.to_string()),
            };
            let Ok(jpeg) = jpeg_res else {
                skipped += 1;
                continue;
            };
            let Some((width, height)) = jpeg_dimensions(&jpeg) else {
                skipped += 1;
                continue;
            };
            frames.push(ContactFrame {
                index: idx,
                file_name: entry.file_name,
                rating: entry.rating,
                jpeg,
                width,
                height,
            });
        }
        if frames.is_empty() {
            return Err("Ingen lesbare miniatyrbilder i filmrullen.".into());
        }
        let pdf = build_contact_sheet_pdf(&roll, &frames, sheet_layout, sheet_theme, include_ratings);
        let (cols, rows) = sheet_layout.cols_rows();
        let pages = (frames.len() + cols * rows - 1) / (cols * rows);
        let tmp = target.with_extension(format!("pdf.tmp-{}", std::process::id()));
        {
            let mut f = File::create(&tmp).map_err(|e| format!("Kunne ikke opprette PDF: {e}"))?;
            f.write_all(&pdf).map_err(|e| format!("Kunne ikke skrive PDF: {e}"))?;
            f.sync_all().map_err(|e| format!("Kunne ikke lagre PDF: {e}"))?;
        }
        if let Err(e) = fs::rename(&tmp, &target) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Kunne ikke flytte ferdig PDF: {e}"));
        }
        Ok(ContactSheetResult {
            path: target.to_string_lossy().into_owned(),
            pages,
            frames: frames.len(),
            skipped,
        })
    })
    .await
    .map_err(|e| format!("Avbrutt: {e}"))??;

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tiny_jpeg() -> Vec<u8> {
        let img = image::RgbImage::from_pixel(16, 10, image::Rgb([180, 120, 80]));
        let mut out = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut out, 80)
            .encode(img.as_raw(), 16, 10, image::ExtendedColorType::Rgb8)
            .unwrap();
        out
    }

    #[test]
    fn builds_valid_multipage_pdf_with_norwegian_text() {
        let roll = FilmRollInfo {
            id: 1,
            name: "Rull 01 · Lofoten & Ålesund".into(),
            film_stock: "Kodak Portra 400".into(),
            iso: Some(400),
            camera: "Nikon FM2".into(),
            lens: "35mm f/2".into(),
            shot_date: "2026-08".into(),
            dev_date: "2026-09".into(),
            dev_method: "C-41".into(),
            scan_method: "Kameraskanning".into(),
            notes: "Nydelig kveldslys ved fjord og fjell.".into(),
            count: 25,
        };
        let jpeg = tiny_jpeg();
        let (w, h) = jpeg_dimensions(&jpeg).unwrap();
        assert_eq!((w, h), (16, 10));
        let frames: Vec<ContactFrame> = (0..25)
            .map(|i| ContactFrame {
                index: i,
                file_name: format!("DSCF{i:04}.RAF"),
                rating: if i % 5 == 0 { 4 } else { 0 },
                jpeg: jpeg.clone(),
                width: w,
                height: h,
            })
            .collect();

        let pdf = build_contact_sheet_pdf(&roll, &frames, SheetLayout::Grid5x4, SheetTheme::Darkroom, true);
        let text = String::from_utf8_lossy(&pdf);
        assert!(text.starts_with("%PDF-1.4\n"));
        assert!(text.contains("/Count 2")); // 25 bilder på 5×4 (20/side) = 2 sider
        assert!(text.contains("/DCTDecode"));
        assert!(text.contains("xref"));
        assert!(text.trim_end().ends_with("%%EOF"));
        // Å (U+00C5 = \305) skal være WinAnsi-escapet
        assert!(text.contains("\\305lesund"));
    }
}
