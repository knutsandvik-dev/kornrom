//! Ansiktsgjenkjenning, persongalleri, SQLite-migrering V8 og Lightroom/XMP `mwg-rs`-støtte.
//! Alt kjøres lokalt (personvern først) – ingen nettverkskall og ingen opplasting av bilder.

use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use rayon::prelude::*;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::library::{db, LibraryState};

const MAX_XMP_BYTES: u64 = 2 * 1024 * 1024;
const MAX_EMBEDDED_SCAN_BYTES: usize = 256 * 1024;
const MAX_REGIONS_PER_FILE: usize = 200;
const MAX_PERSON_NAME_CHARS: usize = 120;

pub fn ensure_descriptor_column(conn: &Connection) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(face_regions)")?;
    let cols: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    drop(stmt);
    if !cols.iter().any(|c| c == "descriptor") {
        conn.execute_batch("ALTER TABLE face_regions ADD COLUMN descriptor TEXT;")?;
    }
    conn.execute_batch("PRAGMA user_version = 9;")?;
    Ok(())
}

pub fn migrate_v8(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "BEGIN;
         CREATE TABLE IF NOT EXISTS people (
             id            INTEGER PRIMARY KEY,
             name          TEXT    NOT NULL UNIQUE COLLATE NOCASE,
             cover_file_id INTEGER REFERENCES files(id) ON DELETE SET NULL,
             created_at    INTEGER NOT NULL
         );
         CREATE TABLE IF NOT EXISTS face_regions (
             id          INTEGER PRIMARY KEY,
             file_id     INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
             person_id   INTEGER REFERENCES people(id) ON DELETE SET NULL,
             label       TEXT    NOT NULL DEFAULT '',
             x           REAL    NOT NULL,
             y           REAL    NOT NULL,
             w           REAL    NOT NULL,
             h           REAL    NOT NULL,
             rotation    REAL    NOT NULL DEFAULT 0,
             region_type TEXT    NOT NULL DEFAULT 'Face',
             source      TEXT    NOT NULL DEFAULT 'manual',
             confidence  REAL,
             descriptor  TEXT
         );
         CREATE INDEX IF NOT EXISTS idx_face_regions_file   ON face_regions(file_id);
         CREATE INDEX IF NOT EXISTS idx_face_regions_person ON face_regions(person_id);
         PRAGMA user_version = 8;
         COMMIT;",
    )?;
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceStats {
    pub total_files: i64,
    pub people_count: i64,
    pub region_count: i64,
    pub named_region_count: i64,
    pub unnamed_region_count: i64,
    pub tagged_files: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PersonSummary {
    pub id: i64,
    pub name: String,
    pub face_count: i64,
    pub file_count: i64,
    pub cover_file_id: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceRegionDto {
    pub id: i64,
    pub file_id: i64,
    pub file_name: String,
    pub person_id: Option<i64>,
    pub person_name: Option<String>,
    pub label: String,
    /// Normalisert sentrum (0..1) iht. MWG-RS.
    pub x: f64,
    pub y: f64,
    /// Normalisert bredde/høyde (0..1) iht. MWG-RS.
    pub w: f64,
    pub h: f64,
    pub rotation: f64,
    pub region_type: String,
    pub source: String,
    pub confidence: Option<f64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceFileItem {
    pub id: i64,
    pub file_name: String,
    pub face_count: i64,
    pub captured_at: Option<i64>,
    pub rating: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceScanResult {
    pub scanned: usize,
    pub files_with_regions: usize,
    pub regions_imported: usize,
    pub next_offset: usize,
    pub total_candidates: usize,
    pub done: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceExportResult {
    pub files_written: usize,
    pub regions_written: usize,
    pub skipped: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceAiStatus {
    pub available: bool,
    pub models_dir: String,
    pub detected_models: Vec<String>,
    pub backend: String,
    pub has_onnx: bool,
    pub has_sface: bool,
    pub has_haar: bool,
}

#[derive(Debug, Clone, PartialEq)]
pub struct ParsedFaceRegion {
    pub name: String,
    pub region_type: String,
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub rotation: f64,
}

fn now_unix() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_secs()).unwrap_or(0))
        .unwrap_or(0)
}

fn clean_name(raw: &str) -> String {
    raw.chars()
        .filter(|c| !c.is_control())
        .take(MAX_PERSON_NAME_CHARS)
        .collect::<String>()
        .trim()
        .to_string()
}

fn validate_region(x: f64, y: f64, w: f64, h: f64) -> Result<(f64, f64, f64, f64), String> {
    if !x.is_finite() || !y.is_finite() || !w.is_finite() || !h.is_finite() {
        return Err("Ugyldige ansiktskoordinater.".into());
    }
    if !(0.0..=1.0).contains(&x) || !(0.0..=1.0).contains(&y) {
        return Err("Midtpunkt må være mellom 0 og 1.".into());
    }
    if w <= 0.0 || h <= 0.0 || w > 1.0 || h > 1.0 {
        return Err("Bredde og høyde må være større enn 0 og maks 1.".into());
    }
    Ok((x, y, w, h))
}

fn unescape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(pos) = rest.find('&') {
        out.push_str(&rest[..pos]);
        let after = &rest[pos..];
        if let Some(end) = after.find(';') {
            let ent = &after[1..end];
            let decoded = match ent {
                "amp" => Some("&".to_string()),
                "lt" => Some("<".to_string()),
                "gt" => Some(">".to_string()),
                "quot" => Some("\"".to_string()),
                "apos" => Some("'".to_string()),
                s if s.starts_with("#x") || s.starts_with("#X") => u32::from_str_radix(&s[2..], 16)
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                s if s.starts_with('#') => s[1..]
                    .parse::<u32>()
                    .ok()
                    .and_then(char::from_u32)
                    .map(|c| c.to_string()),
                _ => None,
            };
            if let Some(d) = decoded {
                out.push_str(&d);
                rest = &after[end + 1..];
                continue;
            }
        }
        out.push('&');
        rest = &rest[pos + 1..];
    }
    out.push_str(rest);
    out
}

fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for ch in input.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if c.is_control() && c != '\n' && c != '\r' && c != '\t' => {}
            c => out.push(c),
        }
    }
    out
}

/// Leser XML-attributt (`attr="..."` / `attr='...'`) eller barneelement (`<attr>...</attr>`).
fn extract_xml_field(fragment: &str, name: &str) -> Option<String> {
    // 1. Attributtform
    for quote in ['"', '\''] {
        let needle = format!("{name}={quote}");
        if let Some(idx) = fragment.find(&needle) {
            let start = idx + needle.len();
            // Sjekk at det ikke bare er suffikset til et annet attributt.
            if idx > 0 {
                let prev = fragment.as_bytes()[idx - 1];
                if prev.is_ascii_alphanumeric() || prev == b'_' || prev == b'-' || prev == b':' {
                    continue;
                }
            }
            if let Some(rel_end) = fragment[start..].find(quote) {
                return Some(unescape_xml(&fragment[start..start + rel_end]));
            }
        }
    }
    // 2. Barneelementform
    let open = format!("<{name}");
    let close = format!("</{name}>");
    let mut search = 0;
    while let Some(rel) = fragment[search..].find(&open) {
        let pos = search + rel;
        let after_name = pos + open.len();
        let next_ch = fragment.as_bytes().get(after_name).copied();
        if matches!(next_ch, Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r')) {
            if let Some(gt) = fragment[after_name..].find('>') {
                let content_start = after_name + gt + 1;
                if let Some(end_rel) = fragment[content_start..].find(&close) {
                    return Some(unescape_xml(fragment[content_start..content_start + end_rel].trim()));
                }
            }
        }
        search = after_name;
    }
    None
}

/// Finner `<tag ...>...</tag>` eller `<tag .../>` og returnerer innholdet + attributter.
fn collect_blocks<'a>(xml: &'a str, tag: &str) -> Vec<&'a str> {
    let open = format!("<{tag}");
    let close = format!("</{tag}>");
    let mut out = Vec::new();
    let mut cursor = 0;
    while let Some(rel) = xml[cursor..].find(&open) {
        let start = cursor + rel;
        let after_name = start + open.len();
        let next_ch = xml.as_bytes().get(after_name).copied();
        if !matches!(next_ch, Some(b'>') | Some(b'/') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r')) {
            cursor = after_name;
            continue;
        }
        let Some(gt_rel) = xml[after_name..].find('>') else {
            break;
        };
        let gt_pos = after_name + gt_rel;
        if xml.as_bytes().get(gt_pos.saturating_sub(1)) == Some(&b'/') {
            out.push(&xml[start..=gt_pos]);
            cursor = gt_pos + 1;
            continue;
        }
        // Håndterer enkle nøstede `<rdf:li>`-elementer.
        let mut depth = 1usize;
        let mut scan = gt_pos + 1;
        let mut found_end = None;
        while scan < xml.len() && depth > 0 {
            let next_open = xml[scan..].find(&open).map(|i| scan + i);
            let next_close = xml[scan..].find(&close).map(|i| scan + i);
            match (next_open, next_close) {
                (Some(o), Some(c)) if o < c => {
                    let an = o + open.len();
                    let nc = xml.as_bytes().get(an).copied();
                    if matches!(nc, Some(b'>') | Some(b'/') | Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r')) {
                        if let Some(ngt) = xml[an..].find('>') {
                            if xml.as_bytes().get((an + ngt).saturating_sub(1)) != Some(&b'/') {
                                depth += 1;
                            }
                            scan = an + ngt + 1;
                            continue;
                        }
                    }
                    scan = an;
                }
                (_, Some(c)) => {
                    depth -= 1;
                    scan = c + close.len();
                    if depth == 0 {
                        found_end = Some(scan);
                    }
                }
                _ => break,
            }
        }
        if let Some(end) = found_end {
            out.push(&xml[start..end]);
            cursor = end;
        } else {
            break;
        }
    }
    out
}

/// Parser Lightroom / digiKam / MWG-RS `mwg-rs:Regions` fra XMP-XML.
pub fn parse_mwg_rs_regions(xml: &str) -> Vec<ParsedFaceRegion> {
    let Some(regions_block) = collect_blocks(xml, "mwg-rs:Regions").into_iter().next() else {
        return Vec::new();
    };

    let (dim_w, dim_h) = collect_blocks(regions_block, "mwg-rs:AppliedToDimensions")
        .into_iter()
        .next()
        .map(|dim| {
            let w = extract_xml_field(dim, "stDim:w").and_then(|s| s.parse::<f64>().ok());
            let h = extract_xml_field(dim, "stDim:h").and_then(|s| s.parse::<f64>().ok());
            (w, h)
        })
        .unwrap_or((None, None));

    let Some(list_block) = collect_blocks(regions_block, "mwg-rs:RegionList")
        .into_iter()
        .next()
    else {
        return Vec::new();
    };

    let mut out = Vec::new();
    for item in collect_blocks(list_block, "rdf:li") {
        if out.len() >= MAX_REGIONS_PER_FILE {
            break;
        }
        let region_type = extract_xml_field(item, "mwg-rs:Type")
            .unwrap_or_else(|| "Face".into())
            .trim()
            .to_string();
        // Hopp over rene fokus-/kjæledyrregioner kun hvis de ikke er ansikt eller mangler type.
        if !region_type.is_empty() && !region_type.eq_ignore_ascii_case("Face") {
            continue;
        }
        let Some(area) = collect_blocks(item, "mwg-rs:Area").into_iter().next() else {
            continue;
        };
        let (Some(mut x), Some(mut y), Some(mut w), Some(mut h)) = (
            extract_xml_field(area, "stArea:x").and_then(|s| s.parse::<f64>().ok()),
            extract_xml_field(area, "stArea:y").and_then(|s| s.parse::<f64>().ok()),
            extract_xml_field(area, "stArea:w").and_then(|s| s.parse::<f64>().ok()),
            extract_xml_field(area, "stArea:h").and_then(|s| s.parse::<f64>().ok()),
        ) else {
            continue;
        };
        let unit = extract_xml_field(area, "stArea:unit").unwrap_or_else(|| "normalized".into());
        if unit.eq_ignore_ascii_case("pixel") {
            let (Some(dw), Some(dh)) = (dim_w, dim_h) else {
                continue;
            };
            if dw <= 0.0 || dh <= 0.0 || !dw.is_finite() || !dh.is_finite() {
                continue;
            }
            x /= dw;
            y /= dh;
            w /= dw;
            h /= dh;
        }
        let Ok((x, y, w, h)) = validate_region(x, y, w, h) else {
            continue;
        };
        let name = extract_xml_field(item, "mwg-rs:Name")
            .map(|s| clean_name(&s))
            .unwrap_or_default();
        let rotation = extract_xml_field(item, "mwg-rs:Rotation")
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite())
            .unwrap_or(0.0);
        out.push(ParsedFaceRegion {
            name,
            region_type: if region_type.is_empty() {
                "Face".into()
            } else {
                region_type
            },
            x,
            y,
            w,
            h,
            rotation,
        });
    }
    out
}

pub fn extract_embedded_xmp_packet(bytes: &[u8]) -> Option<String> {
    const START: &[u8] = b"<x:xmpmeta";
    const END: &[u8] = b"</x:xmpmeta>";
    let s = bytes.windows(START.len()).position(|w| w == START)?;
    let e_rel = bytes[s..].windows(END.len()).position(|w| w == END)?;
    let packet = &bytes[s..s + e_rel + END.len()];
    String::from_utf8(packet.to_vec()).ok()
}

fn find_sibling_xmp(image: &Path) -> Option<PathBuf> {
    let with_stem = image.with_extension("xmp");
    if with_stem.is_file() {
        return Some(with_stem);
    }
    let with_upper = image.with_extension("XMP");
    if with_upper.is_file() {
        return Some(with_upper);
    }
    let mut appended = image.as_os_str().to_os_string();
    appended.push(".xmp");
    let appended_path = PathBuf::from(appended);
    if appended_path.is_file() {
        return Some(appended_path);
    }
    None
}

fn read_xmp_file_limited(path: &Path) -> Option<String> {
    let meta = fs::metadata(path).ok()?;
    if meta.len() > MAX_XMP_BYTES {
        return None;
    }
    let mut text = String::new();
    File::open(path).ok()?.read_to_string(&mut text).ok()?;
    Some(text)
}

pub fn read_xmp_regions_for_path(image: &Path) -> Vec<ParsedFaceRegion> {
    if let Some(xmp_path) = find_sibling_xmp(image) {
        if let Some(text) = read_xmp_file_limited(&xmp_path) {
            let parsed = parse_mwg_rs_regions(&text);
            if !parsed.is_empty() {
                return parsed;
            }
        }
    }
    // Fallback: innebygd XMP-pakke i de første 256 KiB av JPEG/TIFF/PNG.
    let Ok(mut f) = File::open(image) else {
        return Vec::new();
    };
    let mut buf = vec![0u8; MAX_EMBEDDED_SCAN_BYTES];
    let n = f.read(&mut buf).unwrap_or(0);
    buf.truncate(n);
    if let Some(packet) = extract_embedded_xmp_packet(&buf) {
        return parse_mwg_rs_regions(&packet);
    }
    Vec::new()
}

pub fn format_mwg_rs_block(regions: &[ParsedFaceRegion]) -> String {
    let mut items = String::new();
    for r in regions {
        let name_attr = if r.name.is_empty() {
            String::new()
        } else {
            format!(" mwg-rs:Name=\"{}\"", escape_xml(&r.name))
        };
        let rot_attr = if r.rotation.abs() > 1e-4 {
            format!(" mwg-rs:Rotation=\"{:.3}\"", r.rotation)
        } else {
            String::new()
        };
        items.push_str(&format!(
            "     <rdf:li>\n\
             \x20     <rdf:Description{name_attr} mwg-rs:Type=\"{}\"{rot_attr}>\n\
             \x20      <mwg-rs:Area stArea:x=\"{:.6}\" stArea:y=\"{:.6}\" stArea:w=\"{:.6}\" stArea:h=\"{:.6}\" stArea:unit=\"normalized\"/>\n\
             \x20     </rdf:Description>\n\
             \x20    </rdf:li>\n",
            escape_xml(&r.region_type),
            r.x,
            r.y,
            r.w,
            r.h,
        ));
    }
    format!(
        "   <mwg-rs:Regions rdf:parseType=\"Resource\">\n\
         \x20   <mwg-rs:RegionList>\n\
         \x20    <rdf:Bag>\n\
         {items}\
         \x20    </rdf:Bag>\n\
         \x20   </mwg-rs:RegionList>\n\
         \x20  </mwg-rs:Regions>\n"
    )
}

pub fn upsert_mwg_rs_xmp(existing: Option<&str>, regions: &[ParsedFaceRegion]) -> String {
    let block = format_mwg_rs_block(regions);
    if let Some(xml) = existing {
        // Bytt ut eksisterende `<mwg-rs:Regions>...</mwg-rs:Regions>` hvis til stede.
        if let Some(old) = collect_blocks(xml, "mwg-rs:Regions").into_iter().next() {
            let mut updated = xml.replacen(old, block.trim(), 1);
            if !updated.contains("xmlns:mwg-rs=") {
                updated = updated.replacen(
                    "<rdf:Description",
                    "<rdf:Description xmlns:mwg-rs=\"http://www.metadataworkinggroup.com/schemas/regions/\" xmlns:stArea=\"http://ns.adobe.com/xmp/sType/Area#\"",
                    1,
                );
            }
            return updated;
        }
        if let Some(pos) = xml.rfind("</rdf:Description>") {
            let mut updated = String::with_capacity(xml.len() + block.len() + 256);
            updated.push_str(&xml[..pos]);
            updated.push_str(&block);
            updated.push_str(&xml[pos..]);
            if !updated.contains("xmlns:mwg-rs=") {
                updated = updated.replacen(
                    "<rdf:Description",
                    "<rdf:Description xmlns:mwg-rs=\"http://www.metadataworkinggroup.com/schemas/regions/\" xmlns:stArea=\"http://ns.adobe.com/xmp/sType/Area#\"",
                    1,
                );
            }
            return updated;
        }
    }
    format!(
        "<?xpacket begin=\"\u{feff}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n\
         <x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\n\
         \x20<rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n\
         \x20 <rdf:Description rdf:about=\"\"\n\
         \x20   xmlns:mwg-rs=\"http://www.metadataworkinggroup.com/schemas/regions/\"\n\
         \x20   xmlns:stArea=\"http://ns.adobe.com/xmp/sType/Area#\">\n\
         {block}\
         \x20 </rdf:Description>\n\
         \x20</rdf:RDF>\n\
         </x:xmpmeta>\n\
         <?xpacket end=\"w\"?>\n"
    )
}

fn ensure_person_id(conn: &Connection, name: &str, cover_file_id: Option<i64>) -> Result<i64, String> {
    let cleaned = clean_name(name);
    if cleaned.is_empty() {
        return Err("Personnavn kan ikke være tomt.".into());
    }
    if let Some(id) = conn
        .query_row(
            "SELECT id FROM people WHERE name = ?1 COLLATE NOCASE",
            [&cleaned],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        if let Some(fid) = cover_file_id {
            let _ = conn.execute(
                "UPDATE people SET cover_file_id = COALESCE(cover_file_id, ?2) WHERE id = ?1",
                params![id, fid],
            );
        }
        return Ok(id);
    }
    conn.execute(
        "INSERT INTO people (name, cover_file_id, created_at) VALUES (?1, ?2, ?3)",
        params![cleaned, cover_file_id, now_unix()],
    )
    .map_err(|e| e.to_string())?;
    Ok(conn.last_insert_rowid())
}

fn insert_region_if_new(
    conn: &Connection,
    file_id: i64,
    region: &ParsedFaceRegion,
    source: &str,
) -> Result<bool, String> {
    let (x, y, w, h) = validate_region(region.x, region.y, region.w, region.h)?;
    let exists: Option<i64> = conn
        .query_row(
            "SELECT id FROM face_regions
             WHERE file_id = ?1
               AND ABS(x - ?2) < 0.015 AND ABS(y - ?3) < 0.015
               AND ABS(w - ?4) < 0.015 AND ABS(h - ?5) < 0.015
             LIMIT 1",
            params![file_id, x, y, w, h],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?;
    if exists.is_some() {
        return Ok(false);
    }
    let person_id = if region.name.is_empty() {
        None
    } else {
        Some(ensure_person_id(conn, &region.name, Some(file_id))?)
    };
    conn.execute(
        "INSERT INTO face_regions (file_id, person_id, label, x, y, w, h, rotation, region_type, source, confidence)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, NULL)",
        params![
            file_id,
            person_id,
            region.name,
            x,
            y,
            w,
            h,
            region.rotation,
            region.region_type,
            source,
        ],
    )
    .map_err(|e| e.to_string())?;
    Ok(true)
}

fn query_stats(conn: &Connection) -> Result<FaceStats, String> {
    let total_files: i64 = conn
        .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let people_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM people", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let region_count: i64 = conn
        .query_row("SELECT COUNT(*) FROM face_regions", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let named_region_count: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM face_regions WHERE person_id IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    let tagged_files: i64 = conn
        .query_row("SELECT COUNT(DISTINCT file_id) FROM face_regions", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    Ok(FaceStats {
        total_files,
        people_count,
        region_count,
        named_region_count,
        unnamed_region_count: (region_count - named_region_count).max(0),
        tagged_files,
    })
}

fn list_region_dtos(
    conn: &Connection,
    file_id: Option<i64>,
    person_id: Option<i64>,
    unassigned_only: bool,
    limit: usize,
) -> Result<Vec<FaceRegionDto>, String> {
    let mut sql = String::from(
        "SELECT fr.id, fr.file_id, f.file_name, fr.person_id, p.name, fr.label,
                fr.x, fr.y, fr.w, fr.h, fr.rotation, fr.region_type, fr.source, fr.confidence
         FROM face_regions fr
         JOIN files f ON f.id = fr.file_id
         LEFT JOIN people p ON p.id = fr.person_id
         WHERE 1=1",
    );
    let mut binds: Vec<i64> = Vec::new();
    if let Some(fid) = file_id {
        binds.push(fid);
        sql.push_str(&format!(" AND fr.file_id = ?{}", binds.len()));
    }
    if let Some(pid) = person_id {
        binds.push(pid);
        sql.push_str(&format!(" AND fr.person_id = ?{}", binds.len()));
    } else if unassigned_only {
        sql.push_str(" AND fr.person_id IS NULL");
    }
    binds.push(limit.clamp(1, 5000) as i64);
    sql.push_str(&format!(
        " ORDER BY fr.file_id DESC, fr.id ASC LIMIT ?{}",
        binds.len()
    ));

    let mut stmt = conn.prepare(&sql).map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map(rusqlite::params_from_iter(binds.iter()), |r| {
            Ok(FaceRegionDto {
                id: r.get(0)?,
                file_id: r.get(1)?,
                file_name: r.get(2)?,
                person_id: r.get(3)?,
                person_name: r.get(4)?,
                label: r.get(5)?,
                x: r.get(6)?,
                y: r.get(7)?,
                w: r.get(8)?,
                h: r.get(9)?,
                rotation: r.get(10)?,
                region_type: r.get(11)?,
                source: r.get(12)?,
                confidence: r.get(13)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

fn merge_people_in_db(conn: &Connection, source_id: i64, target_id: i64) -> Result<(), String> {
    if source_id == target_id {
        return Err("Kan ikke slå sammen en person med seg selv.".into());
    }
    let target_name: String = conn
        .query_row("SELECT name FROM people WHERE id = ?1", [target_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Målperson finnes ikke.".to_string())?;
    let source_cover: Option<i64> = conn
        .query_row(
            "SELECT cover_file_id FROM people WHERE id = ?1",
            [source_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .flatten();

    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE face_regions SET person_id = ?2, label = ?3 WHERE person_id = ?1",
        params![source_id, target_id, target_name],
    )
    .map_err(|e| e.to_string())?;
    if let Some(cover) = source_cover {
        tx.execute(
            "UPDATE people SET cover_file_id = COALESCE(cover_file_id, ?2) WHERE id = ?1",
            params![target_id, cover],
        )
        .map_err(|e| e.to_string())?;
    }
    tx.execute("DELETE FROM people WHERE id = ?1", [source_id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

// ---------- Tauri-kommandoer ----------

#[tauri::command]
pub async fn faces_stats(library: State<'_, LibraryState>) -> Result<FaceStats, String> {
    let conn = library.lock_db();
    query_stats(&conn)
}

#[tauri::command]
pub async fn faces_list_people(
    library: State<'_, LibraryState>,
) -> Result<Vec<PersonSummary>, String> {
    let conn = library.lock_db();
    let mut stmt = conn
        .prepare(
            "SELECT p.id, p.name,
                    COUNT(fr.id) AS face_count,
                    COUNT(DISTINCT fr.file_id) AS file_count,
                    COALESCE(p.cover_file_id, MIN(fr.file_id)) AS cover_file_id
             FROM people p
             LEFT JOIN face_regions fr ON fr.person_id = p.id
             GROUP BY p.id
             ORDER BY face_count DESC, p.name COLLATE NOCASE ASC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(PersonSummary {
                id: r.get(0)?,
                name: r.get(1)?,
                face_count: r.get(2)?,
                file_count: r.get(3)?,
                cover_file_id: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn faces_list_regions(
    library: State<'_, LibraryState>,
    file_id: Option<i64>,
    person_id: Option<i64>,
    unassigned_only: Option<bool>,
    limit: Option<usize>,
) -> Result<Vec<FaceRegionDto>, String> {
    let conn = library.lock_db();
    list_region_dtos(
        &conn,
        file_id,
        person_id,
        unassigned_only.unwrap_or(false),
        limit.unwrap_or(500),
    )
}

#[tauri::command]
pub async fn faces_list_files_for_person(
    library: State<'_, LibraryState>,
    person_id: i64,
) -> Result<Vec<FaceFileItem>, String> {
    let conn = library.lock_db();
    let mut stmt = conn
        .prepare(
            "SELECT f.id, f.file_name, COUNT(fr.id) AS face_count, f.captured_at, f.rating
             FROM face_regions fr
             JOIN files f ON f.id = fr.file_id
             WHERE fr.person_id = ?1
             GROUP BY f.id
             ORDER BY COALESCE(f.captured_at, f.mtime) DESC
             LIMIT 2000",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([person_id], |r| {
            Ok(FaceFileItem {
                id: r.get(0)?,
                file_name: r.get(1)?,
                face_count: r.get(2)?,
                captured_at: r.get(3)?,
                rating: r.get(4)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn faces_scan_xmp(
    library: State<'_, LibraryState>,
    offset: Option<usize>,
    limit: Option<usize>,
    file_ids: Option<Vec<i64>>,
) -> Result<FaceScanResult, String> {
    let batch_offset = offset.unwrap_or(0);
    let batch_limit = limit.unwrap_or(600).clamp(1, 5000);
    let (total_candidates, targets): (usize, Vec<(i64, PathBuf)>) = {
        let conn = library.lock_db();
        if let Some(ids) = file_ids.filter(|v| !v.is_empty()) {
            let mut out = Vec::new();
            let mut stmt = conn
                .prepare(
                    "SELECT f.id, r.path, f.rel_path
                     FROM files f JOIN library_roots r ON r.id = f.root_id
                     WHERE f.id = ?1",
                )
                .map_err(|e| e.to_string())?;
            for id in ids {
                if let Some((fid, root, rel)) = stmt
                    .query_row([id], |r| {
                        Ok((
                            r.get::<_, i64>(0)?,
                            r.get::<_, String>(1)?,
                            r.get::<_, String>(2)?,
                        ))
                    })
                    .optional()
                    .map_err(|e| e.to_string())?
                {
                    out.push((fid, db::join_rel(Path::new(&root), &rel)));
                }
            }
            let total = out.len();
            (total, out)
        } else {
            let total: i64 = conn
                .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
                .map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT f.id, r.path, f.rel_path
                     FROM files f JOIN library_roots r ON r.id = f.root_id
                     ORDER BY f.id ASC
                     LIMIT ?1 OFFSET ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![batch_limit as i64, batch_offset as i64], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                let (fid, root, rel) = row.map_err(|e| e.to_string())?;
                out.push((fid, db::join_rel(Path::new(&root), &rel)));
            }
            (total.max(0) as usize, out)
        }
    };

    let scanned = targets.len();
    let hits: Vec<(i64, Vec<ParsedFaceRegion>)> = tauri::async_runtime::spawn_blocking(move || {
        targets
            .into_par_iter()
            .filter_map(|(id, path)| {
                let regs = read_xmp_regions_for_path(&path);
                if regs.is_empty() {
                    None
                } else {
                    Some((id, regs))
                }
            })
            .collect()
    })
    .await
    .map_err(|e| format!("XMP-ansiktsskanning avbrutt: {e}"))?;

    let files_with_regions = hits.len();
    let mut regions_imported = 0usize;
    if !hits.is_empty() {
        let conn = library.lock_db();
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        for (file_id, regs) in hits {
            for reg in regs {
                if insert_region_if_new(&tx, file_id, &reg, "xmp")? {
                    regions_imported += 1;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }

    let next_offset = batch_offset + scanned;
    let done = scanned == 0 || next_offset >= total_candidates;
    Ok(FaceScanResult {
        scanned,
        files_with_regions,
        regions_imported,
        next_offset,
        total_candidates,
        done,
    })
}

#[tauri::command]
pub async fn faces_add_region(
    library: State<'_, LibraryState>,
    file_id: i64,
    name: Option<String>,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
) -> Result<FaceRegionDto, String> {
    let (x, y, w, h) = validate_region(x, y, w, h)?;
    let cleaned = name.as_deref().map(clean_name).unwrap_or_default();
    let conn = library.lock_db();
    let file_name: String = conn
        .query_row("SELECT file_name FROM files WHERE id = ?1", [file_id], |r| r.get(0))
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Bildet finnes ikke i katalogen.".to_string())?;
    let person_id = if cleaned.is_empty() {
        None
    } else {
        Some(ensure_person_id(&conn, &cleaned, Some(file_id))?)
    };
    conn.execute(
        "INSERT INTO face_regions (file_id, person_id, label, x, y, w, h, rotation, region_type, source, confidence)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, 0, 'Face', 'manual', NULL)",
        params![file_id, person_id, cleaned, x, y, w, h],
    )
    .map_err(|e| e.to_string())?;
    let id = conn.last_insert_rowid();
    Ok(FaceRegionDto {
        id,
        file_id,
        file_name,
        person_id,
        person_name: if cleaned.is_empty() { None } else { Some(cleaned.clone()) },
        label: cleaned,
        x,
        y,
        w,
        h,
        rotation: 0.0,
        region_type: "Face".into(),
        source: "manual".into(),
        confidence: None,
    })
}

#[tauri::command]
pub async fn faces_assign_region(
    library: State<'_, LibraryState>,
    region_id: i64,
    name: Option<String>,
) -> Result<(), String> {
    let cleaned = name.as_deref().map(clean_name).unwrap_or_default();
    let conn = library.lock_db();
    let file_id: i64 = conn
        .query_row(
            "SELECT file_id FROM face_regions WHERE id = ?1",
            [region_id],
            |r| r.get(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Ansiktsregion finnes ikke.".to_string())?;
    if cleaned.is_empty() {
        conn.execute(
            "UPDATE face_regions SET person_id = NULL, label = '' WHERE id = ?1",
            [region_id],
        )
        .map_err(|e| e.to_string())?;
    } else {
        let person_id = ensure_person_id(&conn, &cleaned, Some(file_id))?;
        conn.execute(
            "UPDATE face_regions SET person_id = ?2, label = ?3 WHERE id = ?1",
            params![region_id, person_id, cleaned],
        )
        .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
pub async fn faces_delete_region(
    library: State<'_, LibraryState>,
    region_id: i64,
) -> Result<(), String> {
    let conn = library.lock_db();
    conn.execute("DELETE FROM face_regions WHERE id = ?1", [region_id])
        .map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn faces_clear_unassigned_ai(
    library: State<'_, LibraryState>,
) -> Result<usize, String> {
    let conn = library.lock_db();
    let deleted = conn
        .execute(
            "DELETE FROM face_regions WHERE person_id IS NULL AND source = 'ai'",
            [],
        )
        .map_err(|e| e.to_string())?;
    Ok(deleted)
}

#[tauri::command]
pub async fn faces_cleanup_low_quality(
    library: State<'_, LibraryState>,
    min_confidence: Option<f64>,
    min_size: Option<f64>,
) -> Result<usize, String> {
    let conf = min_confidence.unwrap_or(0.88).clamp(0.1, 0.99);
    let size = min_size.unwrap_or(0.045).clamp(0.01, 0.30);
    let conn = library.lock_db();
    let deleted = conn
        .execute(
            "DELETE FROM face_regions
             WHERE person_id IS NULL
               AND source = 'ai'
               AND ((confidence IS NOT NULL AND confidence < ?1)
                    OR (w < ?2 AND h < ?2))",
            params![conf, size],
        )
        .map_err(|e| e.to_string())?;
    Ok(deleted)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceCluster {
    pub id: usize,
    pub region_ids: Vec<i64>,
    pub size: usize,
    pub avg_similarity: f32,
}

fn cluster_descriptors(
    items: &[(i64, Vec<f32>)],
    min_sim_sface: f32,
    min_sim_legacy: f32,
) -> Vec<FaceCluster> {
    let mut used = vec![false; items.len()];
    let mut clusters: Vec<FaceCluster> = Vec::new();
    for i in 0..items.len() {
        if used[i] || items[i].1.is_empty() {
            continue;
        }
        let seed_len = items[i].1.len();
        let min_sim = if seed_len == 128 { min_sim_sface } else { min_sim_legacy };
        used[i] = true;
        let mut group = vec![items[i].0];
        let mut sim_sum = 0.0_f32;
        let mut sim_cnt = 0usize;
        for j in (i + 1)..items.len() {
            if used[j] || items[j].1.len() != seed_len {
                continue;
            }
            let sim = crate::faces_ai::cosine_similarity(&items[i].1, &items[j].1);
            if sim >= min_sim {
                used[j] = true;
                group.push(items[j].0);
                sim_sum += sim;
                sim_cnt += 1;
            }
        }
        if group.len() >= 2 {
            clusters.push(FaceCluster {
                id: clusters.len(),
                size: group.len(),
                region_ids: group,
                avg_similarity: if sim_cnt > 0 { sim_sum / sim_cnt as f32 } else { 0.0 },
            });
        }
    }
    clusters.sort_by(|a, b| b.size.cmp(&a.size));
    for (idx, c) in clusters.iter_mut().enumerate() {
        c.id = idx;
    }
    clusters
}

#[tauri::command]
pub async fn faces_cluster_unassigned(
    app: AppHandle,
    library: State<'_, LibraryState>,
    min_similarity: Option<f32>,
) -> Result<Vec<FaceCluster>, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let has_sface = crate::faces_onnx::find_sface_model(&models_dir).is_some();
    let min_sim_sface = min_similarity.unwrap_or(0.40).clamp(0.25, 0.99);
    let min_sim_legacy = min_similarity.unwrap_or(0.76).clamp(0.40, 0.99);

    let rows: Vec<(i64, Option<String>)> = {
        let conn = library.lock_db();
        let _ = ensure_descriptor_column(&conn);
        let mut stmt = conn
            .prepare(
                "SELECT id, descriptor
                 FROM face_regions
                 WHERE person_id IS NULL AND descriptor IS NOT NULL
                 ORDER BY COALESCE(confidence, 0) DESC, id ASC
                 LIMIT 600",
            )
            .map_err(|e| e.to_string())?;
        let out = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, Option<String>>(1)?)))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        out
    };

    let items: Vec<(i64, Vec<f32>)> = rows
        .into_iter()
        .filter_map(|(id, desc)| {
            let vec = serde_json::from_str::<Vec<f32>>(&desc?).ok()?;
            if vec.is_empty() {
                return None;
            }
            // Prioriter 128-dim SFace når SFace-modell er aktiv.
            if has_sface && vec.len() != 128 {
                return None;
            }
            Some((id, vec))
        })
        .collect();

    Ok(cluster_descriptors(&items, min_sim_sface, min_sim_legacy))
}

#[tauri::command]
pub async fn faces_rename_person(
    library: State<'_, LibraryState>,
    person_id: i64,
    new_name: String,
) -> Result<(), String> {
    let cleaned = clean_name(&new_name);
    if cleaned.is_empty() {
        return Err("Personnavn kan ikke være tomt.".into());
    }
    let conn = library.lock_db();
    // Hvis navnet allerede finnes på en annen person, slå dem sammen cleanly.
    if let Some(existing_id) = conn
        .query_row(
            "SELECT id FROM people WHERE name = ?1 COLLATE NOCASE AND id != ?2",
            params![cleaned, person_id],
            |r| r.get::<_, i64>(0),
        )
        .optional()
        .map_err(|e| e.to_string())?
    {
        return merge_people_in_db(&conn, person_id, existing_id);
    }
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE people SET name = ?2 WHERE id = ?1",
        params![person_id, cleaned],
    )
    .map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE face_regions SET label = ?2 WHERE person_id = ?1",
        params![person_id, cleaned],
    )
    .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn faces_merge_people(
    library: State<'_, LibraryState>,
    source_id: i64,
    target_id: i64,
) -> Result<(), String> {
    let conn = library.lock_db();
    merge_people_in_db(&conn, source_id, target_id)
}

#[tauri::command]
pub async fn faces_delete_person(
    library: State<'_, LibraryState>,
    person_id: i64,
) -> Result<(), String> {
    let conn = library.lock_db();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    tx.execute(
        "UPDATE face_regions SET person_id = NULL, label = '' WHERE person_id = ?1",
        [person_id],
    )
    .map_err(|e| e.to_string())?;
    tx.execute("DELETE FROM people WHERE id = ?1", [person_id])
        .map_err(|e| e.to_string())?;
    tx.commit().map_err(|e| e.to_string())?;
    Ok(())
}

#[tauri::command]
pub async fn faces_export_xmp(
    library: State<'_, LibraryState>,
    file_ids: Option<Vec<i64>>,
) -> Result<FaceExportResult, String> {
    let jobs: Vec<(PathBuf, Vec<ParsedFaceRegion>)> = {
        let conn = library.lock_db();
        let target_ids: Vec<i64> = if let Some(ids) = file_ids.filter(|v| !v.is_empty()) {
            ids
        } else {
            let mut stmt = conn
                .prepare("SELECT DISTINCT file_id FROM face_regions ORDER BY file_id ASC LIMIT 5000")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| r.get::<_, i64>(0))
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?;
            rows
        };
        let mut out = Vec::new();
        for fid in target_ids {
            let loc: Option<(String, String)> = conn
                .query_row(
                    "SELECT r.path, f.rel_path FROM files f JOIN library_roots r ON r.id = f.root_id WHERE f.id = ?1",
                    [fid],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            let Some((root, rel)) = loc else { continue };
            let img_path = db::join_rel(Path::new(&root), &rel);
            let dtos = list_region_dtos(&conn, Some(fid), None, false, MAX_REGIONS_PER_FILE)?;
            if dtos.is_empty() {
                continue;
            }
            let regs = dtos
                .into_iter()
                .map(|d| ParsedFaceRegion {
                    name: d.person_name.unwrap_or(d.label),
                    region_type: d.region_type,
                    x: d.x,
                    y: d.y,
                    w: d.w,
                    h: d.h,
                    rotation: d.rotation,
                })
                .collect();
            out.push((img_path, regs));
        }
        out
    };

    let mut files_written = 0usize;
    let mut regions_written = 0usize;
    let mut skipped = 0usize;
    for (img_path, regs) in jobs {
        let Some(parent) = img_path.parent() else {
            skipped += 1;
            continue;
        };
        if !parent.is_dir() {
            skipped += 1;
            continue;
        }
        let target_xmp = find_sibling_xmp(&img_path).unwrap_or_else(|| img_path.with_extension("xmp"));
        let existing = read_xmp_file_limited(&target_xmp);
        let content = upsert_mwg_rs_xmp(existing.as_deref(), &regs);
        // Atomisk skrivning via tempfil i samme mappe.
        let tmp = target_xmp.with_extension("xmp.tmp");
        let write_res = (|| -> std::io::Result<()> {
            let mut f = File::create(&tmp)?;
            f.write_all(content.as_bytes())?;
            f.sync_all()?;
            fs::rename(&tmp, &target_xmp)?;
            Ok(())
        })();
        if write_res.is_ok() {
            files_written += 1;
            regions_written += regs.len();
        } else {
            let _ = fs::remove_file(&tmp);
            skipped += 1;
        }
    }

    Ok(FaceExportResult {
        files_written,
        regions_written,
        skipped,
    })
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceDetectResult {
    pub scanned: usize,
    pub faces_found: usize,
    pub faces_added: usize,
    pub skipped: usize,
    pub total_candidates: usize,
    pub next_offset: usize,
    pub done: bool,
    pub backend: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FaceMatchSuggestion {
    pub region_id: i64,
    pub person_id: i64,
    pub person_name: String,
    pub similarity: f32,
}

fn load_image_for_detect(path: &Path) -> Option<image::DynamicImage> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(ext.as_str(), "jpg" | "jpeg" | "png" | "webp" | "tif" | "tiff") {
        if let Ok(img) = image::open(path) {
            return Some(img);
        }
    }
    None
}

fn load_gray_for_detect(path: &Path) -> Option<image::GrayImage> {
    load_image_for_detect(path).map(|img| img.to_luma8())
}

/// Prøv ferdiggenerert 512 px miniatyr fra diskcache først (typisk ~1 ms vs 200–500 ms for 60 MB TIFF).
/// Faller tilbake til originalfil hvis miniatyren mangler.
fn load_image_for_detect_fast(
    cache_dir: &Path,
    path: &Path,
    size: i64,
    mtime: i64,
) -> Option<image::DynamicImage> {
    let thumb = crate::thumbs::cache_path(cache_dir, path, size, mtime);
    if thumb.is_file() {
        if let Ok(img) = image::open(&thumb) {
            return Some(img);
        }
    }
    load_image_for_detect(path)
}

type CachedOnnx = (PathBuf, u64, Option<std::time::SystemTime>, std::sync::Arc<crate::faces_onnx::YuNetDetector>);
type CachedSface = (PathBuf, u64, Option<std::time::SystemTime>, std::sync::Arc<crate::faces_onnx::SFaceEmbedder>);
type CachedHaar = (PathBuf, u64, Option<std::time::SystemTime>, std::sync::Arc<crate::faces_ai::HaarCascade>);

fn cached_sface_embedder(path: &Path) -> Result<std::sync::Arc<crate::faces_onnx::SFaceEmbedder>, String> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<CachedSface>>> = std::sync::OnceLock::new();
    let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese SFace-fil: {e}"))?;
    let len = meta.len();
    let mtime = meta.modified().ok();
    let slot = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = slot.lock() {
        if let Some((ref cp, clen, cmtime, ref emb)) = *guard {
            if cp == path && clen == len && cmtime == mtime {
                return Ok(emb.clone());
            }
        }
    }
    let emb = std::sync::Arc::new(crate::faces_onnx::SFaceEmbedder::load_from_path(path)?);
    if let Ok(mut guard) = slot.lock() {
        *guard = Some((path.to_path_buf(), len, mtime, emb.clone()));
    }
    Ok(emb)
}

fn cached_onnx_detector(path: &Path) -> Result<std::sync::Arc<crate::faces_onnx::YuNetDetector>, String> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<CachedOnnx>>> = std::sync::OnceLock::new();
    let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese ONNX-fil: {e}"))?;
    let len = meta.len();
    let mtime = meta.modified().ok();
    let slot = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = slot.lock() {
        if let Some((ref cp, clen, cmtime, ref det)) = *guard {
            if cp == path && clen == len && cmtime == mtime {
                return Ok(det.clone());
            }
        }
    }
    let det = std::sync::Arc::new(crate::faces_onnx::YuNetDetector::load_from_path(path)?);
    if let Ok(mut guard) = slot.lock() {
        *guard = Some((path.to_path_buf(), len, mtime, det.clone()));
    }
    Ok(det)
}

fn cached_haar_detector(path: &Path) -> Result<std::sync::Arc<crate::faces_ai::HaarCascade>, String> {
    static CACHE: std::sync::OnceLock<std::sync::Mutex<Option<CachedHaar>>> = std::sync::OnceLock::new();
    let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese modellfil: {e}"))?;
    let len = meta.len();
    let mtime = meta.modified().ok();
    let slot = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = slot.lock() {
        if let Some((ref cp, clen, cmtime, ref det)) = *guard {
            if cp == path && clen == len && cmtime == mtime {
                return Ok(det.clone());
            }
        }
    }
    let det = std::sync::Arc::new(crate::faces_ai::HaarCascade::load_from_path(path)?);
    if let Ok(mut guard) = slot.lock() {
        *guard = Some((path.to_path_buf(), len, mtime, det.clone()));
    }
    Ok(det)
}

#[tauri::command]
pub async fn faces_download_yunet_model(app: AppHandle) -> Result<FaceAiStatus, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let dir_clone = models_dir.clone();
    tauri::async_runtime::spawn_blocking(move || crate::faces_onnx::download_yunet_model(&dir_clone))
        .await
        .map_err(|e| format!("ONNX-nedlasting avbrutt: {e}"))??;
    faces_ai_status(app).await
}

#[tauri::command]
pub async fn faces_download_sface_model(app: AppHandle) -> Result<FaceAiStatus, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let dir_clone = models_dir.clone();
    tauri::async_runtime::spawn_blocking(move || crate::faces_onnx::download_sface_model(&dir_clone))
        .await
        .map_err(|e| format!("SFace-nedlasting avbrutt: {e}"))??;
    faces_ai_status(app).await
}

#[tauri::command]
pub async fn faces_download_haar_model(app: AppHandle) -> Result<FaceAiStatus, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let dir_clone = models_dir.clone();
    tauri::async_runtime::spawn_blocking(move || crate::faces_ai::download_haar_model(&dir_clone))
        .await
        .map_err(|e| format!("Modellnedlasting avbrutt: {e}"))??;
    faces_ai_status(app).await
}

#[tauri::command]
pub async fn faces_detect_local(
    app: AppHandle,
    library: State<'_, LibraryState>,
    file_ids: Option<Vec<i64>>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<FaceDetectResult, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    enum ActiveDetector {
        Onnx(std::sync::Arc<crate::faces_onnx::YuNetDetector>),
        Haar(std::sync::Arc<crate::faces_ai::HaarCascade>),
    }

    let (backend_name, detector) = if let Some(onnx_path) = crate::faces_onnx::find_onnx_model(&models_dir) {
        let det = cached_onnx_detector(&onnx_path)?;
        ("onnx", ActiveDetector::Onnx(det))
    } else if let Some(model_path) = crate::faces_ai::find_haar_model(&models_dir) {
        let det = cached_haar_detector(&model_path)?;
        ("haar", ActiveDetector::Haar(det))
    } else {
        return Err("Ingen lokal AI-modell funnet i models-mappen. Last ned ONNX (YuNet) eller Haar først.".into());
    };
    let batch_offset = offset.unwrap_or(0);
    let batch_limit = limit.unwrap_or(24).clamp(1, 200);
    let cache_dir = library.cache_dir.clone();

    let (total_candidates, targets): (usize, Vec<(i64, PathBuf, i64, i64)>) = {
        let conn = library.lock_db();
        let _ = ensure_descriptor_column(&conn);
        if let Some(ids) = file_ids.filter(|v| !v.is_empty()) {
            let total = ids.len();
            let slice_end = (batch_offset + batch_limit).min(total);
            let mut out = Vec::new();
            if batch_offset < slice_end {
                let mut stmt = conn
                    .prepare(
                        "SELECT f.id, r.path, f.rel_path, f.size, f.mtime
                         FROM files f JOIN library_roots r ON r.id = f.root_id
                         WHERE f.id = ?1",
                    )
                    .map_err(|e| e.to_string())?;
                for &id in &ids[batch_offset..slice_end] {
                    if let Some((fid, root, rel, size, mtime)) = stmt
                        .query_row([id], |r| {
                            Ok((
                                r.get::<_, i64>(0)?,
                                r.get::<_, String>(1)?,
                                r.get::<_, String>(2)?,
                                r.get::<_, i64>(3)?,
                                r.get::<_, i64>(4)?,
                            ))
                        })
                        .optional()
                        .map_err(|e| e.to_string())?
                    {
                        out.push((fid, db::join_rel(Path::new(&root), &rel), size, mtime));
                    }
                }
            }
            (total, out)
        } else {
            let total: i64 = conn
                .query_row(
                    "SELECT COUNT(*) FROM files
                     WHERE LOWER(ext) IN ('jpg','jpeg','png','webp','tif','tiff')",
                    [],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            let mut stmt = conn
                .prepare(
                    "SELECT f.id, r.path, f.rel_path, f.size, f.mtime
                     FROM files f
                     JOIN library_roots r ON r.id = f.root_id
                     WHERE LOWER(f.ext) IN ('jpg','jpeg','png','webp','tif','tiff')
                     ORDER BY f.id ASC
                     LIMIT ?1 OFFSET ?2",
                )
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map(params![batch_limit as i64, batch_offset as i64], |r| {
                    Ok((
                        r.get::<_, i64>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, i64>(3)?,
                        r.get::<_, i64>(4)?,
                    ))
                })
                .map_err(|e| e.to_string())?;
            let mut out = Vec::new();
            for row in rows {
                let (fid, root, rel, size, mtime) = row.map_err(|e| e.to_string())?;
                out.push((fid, db::join_rel(Path::new(&root), &rel), size, mtime));
            }
            (total.max(0) as usize, out)
        }
    };

    let sface = crate::faces_onnx::find_sface_model(&models_dir)
        .and_then(|p| cached_sface_embedder(&p).ok());

    let scanned = targets.len();
    let results: Vec<(i64, Option<Vec<crate::faces_ai::DetectedFace>>)> =
        tauri::async_runtime::spawn_blocking(move || match detector {
            ActiveDetector::Onnx(yunet) => targets
                .into_par_iter()
                .map(|(fid, path, size, mtime)| {
                    let faces = load_image_for_detect_fast(&cache_dir, &path, size, mtime).map(|img| {
                        let mut list = yunet.detect(&img, 0.88, 0.30);
                        if let Some(ref emb) = sface {
                            for f in &mut list {
                                let v = f
                                    .landmarks
                                    .as_ref()
                                    .and_then(|kps| emb.embed_aligned(&img, kps))
                                    .or_else(|| emb.embed_crop(&img, f.x, f.y, f.w, f.h));
                                if let Some(vec) = v {
                                    f.descriptor = vec;
                                }
                            }
                        }
                        list
                    });
                    (fid, faces)
                })
                .collect(),
            ActiveDetector::Haar(cascade) => targets
                .into_par_iter()
                .map(|(fid, path, size, mtime)| {
                    let faces = load_image_for_detect_fast(&cache_dir, &path, size, mtime).map(|img| {
                        let gray = img.to_luma8();
                        let mut list = cascade.detect(&gray);
                        if let Some(ref emb) = sface {
                            for f in &mut list {
                                if let Some(v) = emb.embed_crop(&img, f.x, f.y, f.w, f.h) {
                                    f.descriptor = v;
                                }
                            }
                        }
                        list
                    });
                    (fid, faces)
                })
                .collect(),
        })
        .await
        .map_err(|e| format!("Lokal ansiktsdeteksjon avbrutt: {e}"))?;

    let mut faces_found = 0usize;
    let mut faces_added = 0usize;
    let mut skipped = 0usize;

    let conn = library.lock_db();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    for (fid, maybe_faces) in results {
        let Some(faces) = maybe_faces else {
            skipped += 1;
            continue;
        };
        faces_found += faces.len();
        for f in faces {
            let exists: Option<i64> = tx
                .query_row(
                    "SELECT id FROM face_regions
                     WHERE file_id = ?1
                       AND ABS(x - ?2) < 0.04 AND ABS(y - ?3) < 0.04
                       AND ABS(w - ?4) < 0.06 AND ABS(h - ?5) < 0.06
                     LIMIT 1",
                    params![fid, f.x, f.y, f.w, f.h],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if exists.is_some() {
                continue;
            }
            let desc_json = if f.descriptor.is_empty() {
                None
            } else {
                serde_json::to_string(&f.descriptor).ok()
            };
            tx.execute(
                "INSERT INTO face_regions (file_id, person_id, label, x, y, w, h, rotation, region_type, source, confidence, descriptor)
                 VALUES (?1, NULL, '', ?2, ?3, ?4, ?5, 0, 'Face', 'ai', ?6, ?7)",
                params![fid, f.x, f.y, f.w, f.h, f.confidence, desc_json],
            )
            .map_err(|e| e.to_string())?;
            faces_added += 1;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;

    let next_offset = batch_offset + scanned;
    let done = scanned == 0 || next_offset >= total_candidates;
    Ok(FaceDetectResult {
        scanned,
        faces_found,
        faces_added,
        skipped,
        total_candidates,
        next_offset,
        done,
        backend: backend_name.to_string(),
    })
}

#[tauri::command]
pub async fn faces_suggest_matches(
    app: AppHandle,
    library: State<'_, LibraryState>,
    min_similarity: Option<f32>,
) -> Result<Vec<FaceMatchSuggestion>, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let sface = crate::faces_onnx::find_sface_model(&models_dir)
        .and_then(|p| cached_sface_embedder(&p).ok());
    let has_sface = sface.is_some();
    let min_sim_sface = min_similarity.unwrap_or(0.38).clamp(0.25, 0.99);
    let min_sim_legacy = min_similarity.unwrap_or(0.68).clamp(0.3, 0.99);

    // Samle navngitte + unavngitte regioner og beregn manglende deskriptorer lokalt.
    let (named_raw, unnamed_raw): (
        Vec<(i64, String, Option<String>, f64, f64, f64, f64, PathBuf)>,
        Vec<(i64, Option<String>, f64, f64, f64, f64, PathBuf)>,
    ) = {
        let conn = library.lock_db();
        let _ = ensure_descriptor_column(&conn);
        let mut named = Vec::new();
        let mut nstmt = conn
            .prepare(
                "SELECT p.id, p.name, fr.descriptor, fr.x, fr.y, fr.w, fr.h, r.path, f.rel_path
                 FROM face_regions fr
                 JOIN people p ON p.id = fr.person_id
                 JOIN files f ON f.id = fr.file_id
                 JOIN library_roots r ON r.id = f.root_id
                 LIMIT 1000",
            )
            .map_err(|e| e.to_string())?;
        for row in nstmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, f64>(3)?,
                    r.get::<_, f64>(4)?,
                    r.get::<_, f64>(5)?,
                    r.get::<_, f64>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                ))
            })
            .map_err(|e| e.to_string())?
        {
            let (pid, pname, desc, x, y, w, h, root, rel) = row.map_err(|e| e.to_string())?;
            named.push((pid, pname, desc, x, y, w, h, db::join_rel(Path::new(&root), &rel)));
        }

        let mut unnamed = Vec::new();
        let mut ustmt = conn
            .prepare(
                "SELECT fr.id, fr.descriptor, fr.x, fr.y, fr.w, fr.h, r.path, f.rel_path
                 FROM face_regions fr
                 JOIN files f ON f.id = fr.file_id
                 JOIN library_roots r ON r.id = f.root_id
                 WHERE fr.person_id IS NULL
                 LIMIT 300",
            )
            .map_err(|e| e.to_string())?;
        for row in ustmt
            .query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, Option<String>>(1)?,
                    r.get::<_, f64>(2)?,
                    r.get::<_, f64>(3)?,
                    r.get::<_, f64>(4)?,
                    r.get::<_, f64>(5)?,
                    r.get::<_, String>(6)?,
                    r.get::<_, String>(7)?,
                ))
            })
            .map_err(|e| e.to_string())?
        {
            let (rid, desc, x, y, w, h, root, rel) = row.map_err(|e| e.to_string())?;
            unnamed.push((rid, desc, x, y, w, h, db::join_rel(Path::new(&root), &rel)));
        }
        (named, unnamed)
    };

    if named_raw.is_empty() || unnamed_raw.is_empty() {
        return Ok(Vec::new());
    }

    let computed: Vec<FaceMatchSuggestion> = tauri::async_runtime::spawn_blocking(move || {
        let resolve_vec = |desc_opt: Option<String>, x: f64, y: f64, w: f64, h: f64, path: &Path| -> Option<Vec<f32>> {
            let parsed = desc_opt
                .and_then(|s| serde_json::from_str::<Vec<f32>>(&s).ok())
                .filter(|v| !v.is_empty());
            if let Some(ref v) = parsed {
                // Gjenbruk lagret 128-dim SFace-embedding direkte; eller legacy hvis SFace ikke er aktiv.
                if v.len() == 128 || !has_sface {
                    return Some(v.clone());
                }
            }
            if let Some(ref emb) = sface {
                if let Some(img) = load_image_for_detect(path) {
                    if let Some(v) = emb.embed_crop(&img, x, y, w, h) {
                        return Some(v);
                    }
                }
            }
            parsed.or_else(|| {
                load_gray_for_detect(path)
                    .map(|g| crate::faces_ai::compute_face_descriptor(&g, x, y, w, h))
            })
        };
        let mut named_vecs: Vec<(i64, String, Vec<f32>)> = Vec::new();
        for (pid, pname, desc_opt, x, y, w, h, path) in named_raw {
            if let Some(v) = resolve_vec(desc_opt, x, y, w, h, &path).filter(|v| !v.is_empty()) {
                named_vecs.push((pid, pname, v));
            }
        }
        let mut out = Vec::new();
        for (rid, desc_opt, x, y, w, h, path) in unnamed_raw {
            let Some(uv) = resolve_vec(desc_opt, x, y, w, h, &path).filter(|v| !v.is_empty()) else {
                continue;
            };
            let min_sim = if uv.len() == 128 { min_sim_sface } else { min_sim_legacy };
            let mut best: Option<(i64, String, f32)> = None;
            for (pid, pname, nv) in &named_vecs {
                if uv.len() != nv.len() {
                    continue;
                }
                let sim = crate::faces_ai::cosine_similarity(&uv, nv);
                if sim >= min_sim && best.as_ref().is_none_or(|b| sim > b.2) {
                    best = Some((*pid, pname.clone(), sim));
                }
            }
            if let Some((person_id, person_name, similarity)) = best {
                out.push(FaceMatchSuggestion {
                    region_id: rid,
                    person_id,
                    person_name,
                    similarity,
                });
            }
        }
        out
    })
    .await
    .map_err(|e| format!("Ansiktsmatching avbrutt: {e}"))?;

    Ok(computed)
}

#[tauri::command]
pub async fn faces_ai_status(app: AppHandle) -> Result<FaceAiStatus, String> {
    let models_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("models");
    let mut detected_models = Vec::new();
    if let Ok(entries) = fs::read_dir(&models_dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            let ext = path
                .extension()
                .and_then(|e| e.to_str())
                .map(|e| e.to_ascii_lowercase())
                .unwrap_or_default();
            if matches!(ext.as_str(), "onnx" | "xml" | "caffemodel" | "bin") {
                if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                    detected_models.push(name.to_string());
                }
            }
        }
    }
    detected_models.sort();
    let has_onnx = crate::faces_onnx::find_onnx_model(&models_dir).is_some();
    let has_sface = crate::faces_onnx::find_sface_model(&models_dir).is_some();
    let has_haar = crate::faces_ai::find_haar_model(&models_dir).is_some();
    let backend = if has_onnx {
        "onnx"
    } else if has_haar {
        "haar"
    } else {
        "none"
    };
    Ok(FaceAiStatus {
        available: has_onnx || has_haar,
        models_dir: models_dir.to_string_lossy().into_owned(),
        detected_models,
        backend: backend.to_string(),
        has_onnx,
        has_sface,
        has_haar,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_lightroom_mwg_rs_attributes() {
        let xml = r#"
        <x:xmpmeta xmlns:x="adobe:ns:meta/">
         <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
          <rdf:Description xmlns:mwg-rs="http://www.metadataworkinggroup.com/schemas/regions/" xmlns:stArea="http://ns.adobe.com/xmp/sType/Area#">
           <mwg-rs:Regions rdf:parseType="Resource">
            <mwg-rs:RegionList>
             <rdf:Bag>
              <rdf:li>
               <rdf:Description mwg-rs:Name="Ola &amp; Kari" mwg-rs:Type="Face" mwg-rs:Rotation="2.5">
                <mwg-rs:Area stArea:x="0.42" stArea:y="0.31" stArea:w="0.18" stArea:h="0.24" stArea:unit="normalized"/>
               </rdf:Description>
              </rdf:li>
              <rdf:li>
               <rdf:Description mwg-rs:Name="Fido" mwg-rs:Type="Pet">
                <mwg-rs:Area stArea:x="0.8" stArea:y="0.8" stArea:w="0.1" stArea:h="0.1" stArea:unit="normalized"/>
               </rdf:Description>
              </rdf:li>
             </rdf:Bag>
            </mwg-rs:RegionList>
           </mwg-rs:Regions>
          </rdf:Description>
         </rdf:RDF>
        </x:xmpmeta>"#;

        let regs = parse_mwg_rs_regions(xml);
        assert_eq!(regs.len(), 1);
        assert_eq!(regs[0].name, "Ola & Kari");
        assert!((regs[0].x - 0.42).abs() < 1e-6);
        assert!((regs[0].w - 0.18).abs() < 1e-6);
        assert!((regs[0].rotation - 2.5).abs() < 1e-6);
    }

    #[test]
    fn parses_pixel_dimensions_and_child_tags() {
        let xml = r#"
        <x:xmpmeta xmlns:x="adobe:ns:meta/">
         <rdf:RDF>
          <rdf:Description>
           <mwg-rs:Regions>
            <mwg-rs:AppliedToDimensions stDim:w="4000" stDim:h="2000" stDim:unit="pixel"/>
            <mwg-rs:RegionList>
             <rdf:Bag>
              <rdf:li>
               <rdf:Description>
                <mwg-rs:Name>Astrid</mwg-rs:Name>
                <mwg-rs:Type>Face</mwg-rs:Type>
                <mwg-rs:Area>
                 <stArea:x>1000</stArea:x>
                 <stArea:y>500</stArea:y>
                 <stArea:w>400</stArea:w>
                 <stArea:h>400</stArea:h>
                 <stArea:unit>pixel</stArea:unit>
                </mwg-rs:Area>
               </rdf:Description>
              </rdf:li>
             </rdf:Bag>
            </mwg-rs:RegionList>
           </mwg-rs:Regions>
          </rdf:Description>
         </rdf:RDF>
        </x:xmpmeta>"#;

        let regs = parse_mwg_rs_regions(xml);
        assert_eq!(regs.len(), 1);
        assert_eq!(regs[0].name, "Astrid");
        assert!((regs[0].x - 0.25).abs() < 1e-6);
        assert!((regs[0].y - 0.25).abs() < 1e-6);
        assert!((regs[0].w - 0.10).abs() < 1e-6);
        assert!((regs[0].h - 0.20).abs() < 1e-6);
    }

    #[test]
    fn extracts_embedded_xmp_packet() {
        let mut raw = vec![0xFFu8; 64];
        raw.extend_from_slice(b"<x:xmpmeta xmlns:x=\"adobe:ns:meta/\"><rdf:RDF/></x:xmpmeta>");
        raw.extend_from_slice(&[0u8; 32]);
        let pkt = extract_embedded_xmp_packet(&raw).expect("packet");
        assert!(pkt.starts_with("<x:xmpmeta"));
        assert!(pkt.ends_with("</x:xmpmeta>"));
    }

    #[test]
    fn roundtrips_mwg_rs_xmp_export() {
        let regs = vec![ParsedFaceRegion {
            name: "Knut \"Foto\" <Test>".into(),
            region_type: "Face".into(),
            x: 0.5,
            y: 0.4,
            w: 0.2,
            h: 0.3,
            rotation: 0.0,
        }];
        let xml = upsert_mwg_rs_xmp(None, &regs);
        let parsed = parse_mwg_rs_regions(&xml);
        assert_eq!(parsed.len(), 1);
        assert_eq!(parsed[0].name, "Knut \"Foto\" <Test>");
        assert!((parsed[0].x - 0.5).abs() < 1e-5);
        assert!((parsed[0].h - 0.3).abs() < 1e-5);

        // Oppdater eksisterende XMP uten å miste annet innhold.
        let existing = "<x:xmpmeta><rdf:RDF><rdf:Description xmp:Rating=\"5\">\n</rdf:Description></rdf:RDF></x:xmpmeta>";
        let updated = upsert_mwg_rs_xmp(Some(existing), &regs);
        assert!(updated.contains("xmp:Rating=\"5\""));
        assert_eq!(parse_mwg_rs_regions(&updated).len(), 1);
    }

    #[test]
    fn clusters_matching_face_descriptors() {
        let items = vec![
            (1, vec![1.0, 0.0, 0.0, 0.0]),
            (2, vec![0.98, 0.1, 0.0, 0.0]),
            (3, vec![0.0, 1.0, 0.0, 0.0]),
            (4, vec![0.05, 0.99, 0.0, 0.0]),
            (5, vec![0.0, 0.0, 1.0, 0.0]),
        ];
        let clusters = cluster_descriptors(&items, 0.4, 0.76);
        assert_eq!(clusters.len(), 2);
        assert_eq!(clusters[0].size, 2);
        assert_eq!(clusters[1].size, 2);
    }

    #[test]
    fn validates_region_bounds() {
        assert!(validate_region(0.5, 0.5, 0.2, 0.2).is_ok());
        assert!(validate_region(1.2, 0.5, 0.2, 0.2).is_err());
        assert!(validate_region(0.5, 0.5, 0.0, 0.2).is_err());
        assert!(validate_region(f64::NAN, 0.5, 0.2, 0.2).is_err());
    }

    #[test]
    fn migrates_v8_idempotently_and_merges_people() {
        let path = std::env::temp_dir().join(format!(
            "kornrom-faces-test-{}-{}.sqlite",
            std::process::id(),
            now_unix()
        ));
        let _ = fs::remove_file(&path);
        let conn = db::open(&path).expect("open db");
        // Kjør migrate_v8 en gang til for å bekrefte idempotens.
        migrate_v8(&conn).expect("idempotent migrate_v8");
        let root = db::insert_root(&conn, "/faces-test").expect("root");
        let mut conn = conn;
        db::upsert_files(
            &mut conn,
            root,
            &[db::ScannedFile {
                rel_path: "a.jpg".into(),
                file_name: "a.jpg".into(),
                folder: "".into(),
                ext: "jpg".into(),
                size: 100,
                mtime: 1,
                has_edit: false,
                marks: None,
            }],
        )
        .expect("file");
        let fid = db::list_files(&conn, root, "", true, db::SortMode::Name).expect("list")[0].id;
        let r1 = ParsedFaceRegion {
            name: "Ola".into(),
            region_type: "Face".into(),
            x: 0.3,
            y: 0.3,
            w: 0.15,
            h: 0.2,
            rotation: 0.0,
        };
        let r2 = ParsedFaceRegion {
            name: "Ola N".into(),
            region_type: "Face".into(),
            x: 0.7,
            y: 0.3,
            w: 0.15,
            h: 0.2,
            rotation: 0.0,
        };
        assert!(insert_region_if_new(&conn, fid, &r1, "xmp").expect("ins1"));
        assert!(!insert_region_if_new(&conn, fid, &r1, "xmp").expect("dedupe"));
        assert!(insert_region_if_new(&conn, fid, &r2, "manual").expect("ins2"));
        let p1: i64 = conn.query_row("SELECT id FROM people WHERE name = 'Ola'", [], |r| r.get(0)).unwrap();
        let p2: i64 = conn.query_row("SELECT id FROM people WHERE name = 'Ola N'", [], |r| r.get(0)).unwrap();
        merge_people_in_db(&conn, p2, p1).expect("merge");
        let stats = query_stats(&conn).expect("stats");
        assert_eq!(stats.people_count, 1);
        assert_eq!(stats.named_region_count, 2);
        drop(conn);
        let _ = fs::remove_file(&path);
        let _ = fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = fs::remove_file(path.with_extension("sqlite-shm"));
    }
}
