//! Standard XMP/IPTC sidecar-synkronisering (<fil>.xmp) og masse-redigering av metadata.
//! Kompatibel med Adobe Lightroom, darktable, digiKam og Photo Mechanic.

use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::fs_atomic::write_atomic;
use crate::library::{db, LibraryState};

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct XmpMetadata {
    pub title: String,
    pub description: String,
    pub photographer: String,
    pub copyright: String,
    pub rating: i32,
    pub label: String,
    pub keywords: Vec<String>,
}

/// RAW: `IMG_1234.xmp` (Lightroom-konvensjon). Andre formater: `IMG_1234.JPG.xmp`
/// slik at RAW+JPEG-par aldri deler (og overskriver) samme sidecar.
pub fn xmp_path_for(image: &Path, kind: crate::formats::FileKind) -> PathBuf {
    if kind == crate::formats::FileKind::Raw {
        image.with_extension("xmp")
    } else {
        let mut s = image.as_os_str().to_owned();
        s.push(".xmp");
        PathBuf::from(s)
    }
}

fn xml_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            _ => out.push(ch),
        }
    }
    out
}

fn xml_unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&apos;", "'")
        .replace("&amp;", "&")
}

pub fn build_xmp_packet(meta: &XmpMetadata) -> String {
    let mut xmp = String::with_capacity(1024);
    xmp.push_str("<?xpacket begin=\"\u{FEFF}\" id=\"W5M0MpCehiHzreSzNTczkc9d\"?>\n");
    xmp.push_str("<x:xmpmeta xmlns:x=\"adobe:ns:meta/\">\n");
    xmp.push_str(" <rdf:RDF xmlns:rdf=\"http://www.w3.org/1999/02/22-rdf-syntax-ns#\">\n");
    xmp.push_str("  <rdf:Description rdf:about=\"\"\n");
    xmp.push_str("    xmlns:xmp=\"http://ns.adobe.com/xap/1.0/\"\n");
    xmp.push_str("    xmlns:dc=\"http://purl.org/dc/elements/1.1/\"\n");
    xmp.push_str("    xmlns:photoshop=\"http://ns.adobe.com/photoshop/1.0/\"\n");
    xmp.push_str(&format!("    xmp:Rating=\"{}\"", meta.rating.clamp(0, 5)));
    if !meta.label.trim().is_empty() {
        xmp.push_str(&format!("\n    xmp:Label=\"{}\"", xml_escape(meta.label.trim())));
    }
    xmp.push_str(">\n");

    if !meta.title.trim().is_empty() {
        xmp.push_str("   <dc:title><rdf:Alt><rdf:li xml:lang=\"x-default\">");
        xmp.push_str(&xml_escape(meta.title.trim()));
        xmp.push_str("</rdf:li></rdf:Alt></dc:title>\n");
    }
    if !meta.description.trim().is_empty() {
        xmp.push_str("   <dc:description><rdf:Alt><rdf:li xml:lang=\"x-default\">");
        xmp.push_str(&xml_escape(meta.description.trim()));
        xmp.push_str("</rdf:li></rdf:Alt></dc:description>\n");
    }
    if !meta.photographer.trim().is_empty() {
        xmp.push_str("   <dc:creator><rdf:Seq><rdf:li>");
        xmp.push_str(&xml_escape(meta.photographer.trim()));
        xmp.push_str("</rdf:li></rdf:Seq></dc:creator>\n");
    }
    if !meta.copyright.trim().is_empty() {
        xmp.push_str("   <dc:rights><rdf:Alt><rdf:li xml:lang=\"x-default\">");
        xmp.push_str(&xml_escape(meta.copyright.trim()));
        xmp.push_str("</rdf:li></rdf:Alt></dc:rights>\n");
    }
    if !meta.keywords.is_empty() {
        xmp.push_str("   <dc:subject><rdf:Bag>\n");
        for kw in &meta.keywords {
            let trimmed = kw.trim();
            if !trimmed.is_empty() {
                xmp.push_str(&format!("    <rdf:li>{}</rdf:li>\n", xml_escape(trimmed)));
            }
        }
        xmp.push_str("   </rdf:Bag></dc:subject>\n");
    }
    xmp.push_str("  </rdf:Description>\n");
    xmp.push_str(" </rdf:RDF>\n");
    xmp.push_str("</x:xmpmeta>\n");
    xmp.push_str("<?xpacket end=\"w\"?>\n");
    xmp
}

fn extract_tag_block<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}");
    let start = xml.find(&open)?;
    let after_open = xml[start..].find('>')? + start + 1;
    let close = format!("</{tag}>");
    let end = xml[after_open..].find(&close)? + after_open;
    Some(&xml[after_open..end])
}

fn extract_all_li(block: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut rest = block;
    while let Some(s) = rest.find("<rdf:li") {
        let after = &rest[s..];
        let Some(gt) = after.find('>') else { break };
        let body = &after[gt + 1..];
        let Some(end) = body.find("</rdf:li>") else { break };
        let val = xml_unescape(body[..end].trim());
        if !val.is_empty() {
            out.push(val);
        }
        rest = &body[end + "</rdf:li>".len()..];
    }
    out
}

fn extract_attr(xml: &str, name: &str) -> Option<String> {
    let needle = format!("{name}=\"");
    let start = xml.find(&needle)? + needle.len();
    let end = xml[start..].find('"')? + start;
    Some(xml_unescape(&xml[start..end]))
}

pub fn parse_xmp_packet(xml: &str) -> XmpMetadata {
    let mut meta = XmpMetadata::default();
    if let Some(r_str) = extract_attr(xml, "xmp:Rating") {
        if let Ok(r) = r_str.trim().parse::<i32>() {
            meta.rating = r.clamp(0, 5);
        }
    }
    if let Some(lbl) = extract_attr(xml, "xmp:Label") {
        meta.label = lbl;
    }
    if let Some(b) = extract_tag_block(xml, "dc:title") {
        if let Some(first) = extract_all_li(b).into_iter().next() {
            meta.title = first;
        }
    }
    if let Some(b) = extract_tag_block(xml, "dc:description") {
        if let Some(first) = extract_all_li(b).into_iter().next() {
            meta.description = first;
        }
    }
    if let Some(b) = extract_tag_block(xml, "dc:creator") {
        if let Some(first) = extract_all_li(b).into_iter().next() {
            meta.photographer = first;
        }
    }
    if let Some(b) = extract_tag_block(xml, "dc:rights") {
        if let Some(first) = extract_all_li(b).into_iter().next() {
            meta.copyright = first;
        }
    }
    if let Some(b) = extract_tag_block(xml, "dc:subject") {
        meta.keywords = extract_all_li(b);
    }
    meta
}

/// Skimre-etikett ("red") → XMP/Lightroom-etikett ("Red").
fn label_to_xmp(label: &str) -> String {
    match label {
        "red" => "Red",
        "yellow" => "Yellow",
        "green" => "Green",
        "blue" => "Blue",
        "purple" => "Purple",
        _ => "",
    }
    .to_string()
}

/// XMP-etikett → Skimre-etikett ("" hvis ukjent).
fn label_from_xmp(name: &str) -> String {
    match name.trim().to_lowercase().as_str() {
        "red" | "rød" => "red",
        "yellow" | "gul" => "yellow",
        "green" | "grønn" => "green",
        "blue" | "blå" => "blue",
        "purple" | "lilla" => "purple",
        _ => "",
    }
    .to_string()
}

pub fn write_xmp_for_file(conn: &rusqlite::Connection, file_id: i64) -> Result<bool, String> {
    let Some(loc) = db::file_location(conn, file_id).map_err(|e| e.to_string())? else {
        return Ok(false);
    };
    let (rating, label): (i32, String) = conn
        .query_row("SELECT rating, label FROM files WHERE id = ?1", [file_id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or((0, String::new()));

    let (title, description, photographer, copyright): (String, String, String, String) = conn
        .query_row(
            "SELECT title, description, photographer, copyright FROM ui23_metadata WHERE file_id = ?1",
            [file_id],
            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
        )
        .optional()
        .map_err(|e| e.to_string())?
        .unwrap_or_default();

    let mut stmt = conn
        .prepare(
            "SELECT keyword FROM file_keywords WHERE file_id = ?1 ORDER BY keyword COLLATE NOCASE",
        )
        .map_err(|e| e.to_string())?;
    let keywords = stmt
        .query_map([file_id], |r| r.get::<_, String>(0))
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;

    let packet = build_xmp_packet(&XmpMetadata {
        title,
        description,
        photographer,
        copyright,
        rating,
        label: label_to_xmp(&label),
        keywords,
    });
    let xmp_path = xmp_path_for(&loc.abs_path, loc.kind);
    write_atomic(&xmp_path, packet.as_bytes(), None)
        .map_err(|e| format!("Kunne ikke skrive XMP {}: {e}", xmp_path.display()))?;
    Ok(true)
}

#[tauri::command]
pub async fn export_xmp_sidecars(library: State<'_, LibraryState>, file_ids: Vec<i64>) -> Result<usize, String> {
    let conn = library.lock_db();
    let mut written = 0usize;
    for fid in file_ids {
        if write_xmp_for_file(&conn, fid)? {
            written += 1;
        }
    }
    Ok(written)
}

#[tauri::command]
pub async fn import_xmp_sidecars(library: State<'_, LibraryState>, file_ids: Vec<i64>) -> Result<usize, String> {
    let conn = library.lock_db();
    let mut imported = 0usize;
    for fid in file_ids {
        let Some(loc) = db::file_location(&conn, fid).map_err(|e| e.to_string())? else {
            continue;
        };
        let xmp_path = xmp_path_for(&loc.abs_path, loc.kind);
        if !xmp_path.is_file() {
            continue;
        }
        let Ok(xml) = std::fs::read_to_string(&xmp_path) else {
            continue;
        };
        let meta = parse_xmp_packet(&xml);
        let label = label_from_xmp(&meta.label);
        conn.execute(
            "UPDATE files SET rating = ?2, label = ?3 WHERE id = ?1",
            params![fid, meta.rating.clamp(0, 5), label],
        )
        .map_err(|e| e.to_string())?;
        conn.execute(
            "INSERT INTO ui23_metadata (file_id, title, description, photographer, copyright) \
             VALUES (?1, ?2, ?3, ?4, ?5) \
             ON CONFLICT(file_id) DO UPDATE SET title = excluded.title, description = excluded.description, photographer = excluded.photographer, copyright = excluded.copyright",
            params![fid, meta.title, meta.description, meta.photographer, meta.copyright],
        )
        .map_err(|e| e.to_string())?;
        for kw in &meta.keywords {
            let trimmed = kw.trim();
            if trimmed.is_empty() {
                continue;
            }
            conn.execute(
                "INSERT OR IGNORE INTO file_keywords (file_id, keyword) VALUES (?1, ?2)",
                params![fid, trimmed],
            )
            .map_err(|e| e.to_string())?;
        }
        imported += 1;
    }
    Ok(imported)
}

#[tauri::command]
pub async fn batch_save_metadata(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
    title: Option<String>,
    description: Option<String>,
    photographer: Option<String>,
    copyright: Option<String>,
    write_xmp: bool,
) -> Result<usize, String> {
    let conn = library.lock_db();
    let mut updated = 0usize;
    for fid in file_ids {
        let existing: (String, String, String, String) = conn
            .query_row(
                "SELECT title, description, photographer, copyright FROM ui23_metadata WHERE file_id = ?1",
                [fid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?
            .unwrap_or_default();

        let next_title = title.as_deref().unwrap_or(&existing.0);
        let next_desc = description.as_deref().unwrap_or(&existing.1);
        let next_photo = photographer.as_deref().unwrap_or(&existing.2);
        let next_copy = copyright.as_deref().unwrap_or(&existing.3);

        let n = conn
            .execute(
                "INSERT INTO ui23_metadata (file_id, title, description, photographer, copyright) \
                 SELECT id, ?2, ?3, ?4, ?5 FROM files WHERE id = ?1 \
                 ON CONFLICT(file_id) DO UPDATE SET title = excluded.title, description = excluded.description, photographer = excluded.photographer, copyright = excluded.copyright",
                params![fid, next_title, next_desc, next_photo, next_copy],
            )
            .map_err(|e| e.to_string())?;
        if n > 0 {
            updated += 1;
            if write_xmp {
                let _ = write_xmp_for_file(&conn, fid);
            }
        }
    }
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn roundtrips_xmp_metadata_packet() {
        let original = XmpMetadata {
            title: "Solnedgang over fjorden & fjell".into(),
            description: "Skutt på Kodak Portra 400".into(),
            photographer: "Knut Sandvik".into(),
            copyright: "© 2026 Knut Sandvik".into(),
            rating: 4,
            label: "Green".into(),
            keywords: vec!["Analog".into(), "Portra 400".into(), "Oslo".into()],
        };
        let xml = build_xmp_packet(&original);
        let parsed = parse_xmp_packet(&xml);
        assert_eq!(parsed, original);
    }
}
