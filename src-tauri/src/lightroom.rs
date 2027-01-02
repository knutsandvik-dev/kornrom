//! Read-only importer for Adobe Lightroom `.xmp` sidecars and `.xmp` / `.lrtemplate` presets.
//!
//! Pure Rust implementation with zero external XML/Lua dependencies.
//! Supports 1:1 metadata (keywords, ratings, labels, title, description, photographer, copyright),
//! crop geometry, and approximate develop/preset settings (tone, curve, 8-color HSL, split toning,
//! grain, vignette, sharpening, noise reduction).
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::Serialize;
use serde_json::{json, Map, Value};
use tauri::State;

use crate::develop::sidecar;
use crate::library::{db, LibraryState};
use crate::marks::{self, Marks};
use crate::organize::normalize_keyword;
use crate::presets::USER_PRESETS_KEY;

const MAX_FILE_BYTES: u64 = 4 * 1024 * 1024;
const MAX_PRESETS_BYTES: usize = 256 * 1024;
const MAX_USER_PRESETS: usize = 200;
const MAX_NAME_CHARS: usize = 60;
const MAX_ERRORS: usize = 10;

#[derive(Debug, Default, Clone)]
pub struct ParsedXmp {
    pub name: Option<String>,
    pub rating: Option<i64>,
    pub label: Option<String>,
    pub keywords: Vec<String>,
    pub title: Option<String>,
    pub description: Option<String>,
    pub photographer: Option<String>,
    pub copyright: Option<String>,
    pub look: Map<String, Value>,
    pub crop: Map<String, Value>,
    pub unsupported: BTreeSet<String>,
}

impl ParsedXmp {
    pub fn has_metadata(&self) -> bool {
        self.rating.is_some()
            || self.label.is_some()
            || !self.keywords.is_empty()
            || self.title.is_some()
            || self.description.is_some()
            || self.photographer.is_some()
            || self.copyright.is_some()
    }

    pub fn has_edits(&self) -> bool {
        !self.look.is_empty() || !self.crop.is_empty()
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresetImportReport {
    pub imported: usize,
    pub updated: usize,
    pub skipped_files: Vec<String>,
    pub unsupported_notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XmpScanSummary {
    pub total_files: usize,
    pub xmp_found: usize,
    pub with_keywords: usize,
    pub with_marks: usize,
    pub with_text_meta: usize,
    pub with_edits: usize,
    pub existing_lumora_edits: usize,
    pub unsupported_notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct XmpImportResult {
    pub processed: usize,
    pub metadata_updated: usize,
    pub keywords_added: usize,
    pub edits_written: usize,
    pub edits_skipped_existing: usize,
    pub errors: Vec<String>,
}

// ---------- XML & Lua-lite helpers ----------

fn decode_xml_entities(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(amp) = rest.find('&') {
        out.push_str(&rest[..amp]);
        let after = &rest[amp + 1..];
        if let Some(semi) = after.find(';') {
            let entity = &after[..semi];
            let replaced = match entity {
                "amp" => Some('&'),
                "lt" => Some('<'),
                "gt" => Some('>'),
                "quot" => Some('"'),
                "apos" => Some('\''),
                _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                    u32::from_str_radix(&entity[2..], 16).ok().and_then(char::from_u32)
                }
                _ if entity.starts_with('#') => entity[1..].parse::<u32>().ok().and_then(char::from_u32),
                _ => None,
            };
            if let Some(ch) = replaced {
                out.push(ch);
                rest = &after[semi + 1..];
                continue;
            }
        }
        out.push('&');
        rest = after;
    }
    out.push_str(rest);
    out
}

fn extract_attr(text: &str, attr_name: &str) -> Option<String> {
    let needle = format!("{attr_name}=");
    let mut pos = 0;
    while let Some(idx) = text[pos..].find(&needle) {
        let abs = pos + idx;
        let prev_ok = abs == 0
            || text[..abs]
                .chars()
                .next_back()
                .is_some_and(|c| c.is_whitespace() || c == '<');
        pos = abs + needle.len();
        if !prev_ok {
            continue;
        }
        let after = &text[pos..];
        let quote = after.chars().next()?;
        if quote != '"' && quote != '\'' {
            continue;
        }
        let body = &after[quote.len_utf8()..];
        let end = body.find(quote)?;
        return Some(decode_xml_entities(&body[..end]));
    }
    None
}

fn extract_element_body<'a>(text: &'a str, tag_name: &str) -> Option<&'a str> {
    let open = format!("<{tag_name}");
    let close = format!("</{tag_name}>");
    let mut pos = 0;
    while let Some(idx) = text[pos..].find(&open) {
        let start = pos + idx;
        let after_name = &text[start + open.len()..];
        let next_ch = after_name.chars().next()?;
        if !next_ch.is_whitespace() && next_ch != '>' && next_ch != '/' {
            pos = start + open.len();
            continue;
        }
        let gt = after_name.find('>')?;
        if after_name[..gt].trim_end().ends_with('/') {
            return Some("");
        }
        let body_start = start + open.len() + gt + 1;
        let end = text[body_start..].find(&close)?;
        return Some(&text[body_start..body_start + end]);
    }
    None
}

fn extract_value(text: &str, name: &str) -> Option<String> {
    if let Some(v) = extract_attr(text, name) {
        return Some(v);
    }
    let body = extract_element_body(text, name)?;
    if body.contains('<') {
        None
    } else {
        Some(decode_xml_entities(body.trim()))
    }
}

fn extract_li_items(block: &str) -> Vec<String> {
    let mut items = Vec::new();
    let mut rest = block;
    while let Some(idx) = rest.find("<rdf:li") {
        let after = &rest[idx + "<rdf:li".len()..];
        let Some(gt) = after.find('>') else { break };
        if after[..gt].trim_end().ends_with('/') {
            rest = &after[gt + 1..];
            continue;
        }
        let body = &after[gt + 1..];
        let Some(end) = body.find("</rdf:li>") else { break };
        let val = decode_xml_entities(body[..end].trim());
        if !val.is_empty() {
            items.push(val);
        }
        rest = &body[end + "</rdf:li>".len()..];
    }
    items
}

fn extract_list(text: &str, name: &str) -> Vec<String> {
    extract_element_body(text, name)
        .map(extract_li_items)
        .unwrap_or_default()
}

fn extract_first_text(text: &str, name: &str) -> Option<String> {
    let items = extract_list(text, name);
    if let Some(first) = items.into_iter().find(|s| !s.trim().is_empty()) {
        return Some(first.trim().to_string());
    }
    extract_value(text, name).filter(|s| !s.trim().is_empty()).map(|s| s.trim().to_string())
}

fn map_label(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "red" | "rød" | "rod" => Some("red".into()),
        "yellow" | "gul" => Some("yellow".into()),
        "green" | "grønn" | "gronn" => Some("green".into()),
        "blue" | "blå" | "bla" => Some("blue".into()),
        "purple" | "magenta" | "lilla" => Some("purple".into()),
        _ => None,
    }
}

fn parse_f64(raw: &str) -> Option<f64> {
    raw.trim().parse::<f64>().ok().filter(|v| v.is_finite())
}

fn set_clamped(map: &mut Map<String, Value>, key: &str, val: f64, lo: f64, hi: f64) {
    let clamped = (val.clamp(lo, hi) * 1000.0).round() / 1000.0;
    map.insert(key.to_string(), json!(clamped));
}

fn map_curve_points(nums: &[f64]) -> Option<Value> {
    if nums.len() < 4 || nums.len() % 2 != 0 {
        return None;
    }
    let mut pts: Vec<(f64, f64)> = nums
        .chunks_exact(2)
        .map(|pair| ((pair[0] / 255.0).clamp(0.0, 1.0), (pair[1] / 255.0).clamp(0.0, 1.0)))
        .collect();
    pts.sort_by(|a, b| a.0.total_cmp(&b.0));
    pts.truncate(12);
    // Ignore straight identity curve (0,0 -> 1,1).
    let is_identity = pts.len() == 2
        && (pts[0].0).abs() < 0.005
        && (pts[0].1).abs() < 0.005
        && (pts[1].0 - 1.0).abs() < 0.005
        && (pts[1].1 - 1.0).abs() < 0.005;
    if is_identity {
        return None;
    }
    // Tuple format `[x, y]` matches `CurvePoint` in `src/develop/curve.ts`.
    let arr: Vec<Value> = pts
        .into_iter()
        .map(|(x, y)| json!([(x * 1000.0).round() / 1000.0, (y * 1000.0).round() / 1000.0]))
        .collect();
    Some(Value::Array(arr))
}

fn strip_xml_block(text: &str, tag_name: &str) -> String {
    let open_pat = format!("<{tag_name}");
    let close_pat = format!("</{tag_name}>");
    let mut out = String::with_capacity(text.len());
    let mut pos = 0usize;
    while let Some(rel) = text[pos..].find(&open_pat) {
        let start = pos + rel;
        let after_open = start + open_pat.len();
        let next_ch = text[after_open..].chars().next();
        if !next_ch.is_some_and(|c| c.is_whitespace() || c == '>' || c == '/') {
            out.push_str(&text[pos..after_open]);
            pos = after_open;
            continue;
        }
        out.push_str(&text[pos..start]);
        // Find end of opening tag respecting quotes.
        let mut quote: Option<char> = None;
        let mut self_closing = false;
        let mut tag_end = None;
        for (off, ch) in text[after_open..].char_indices() {
            if let Some(q) = quote {
                if ch == q {
                    quote = None;
                }
            } else if ch == '"' || ch == '\'' {
                quote = Some(ch);
            } else if ch == '>' {
                let prev = text[after_open..after_open + off].trim_end();
                self_closing = prev.ends_with('/');
                tag_end = Some(after_open + off + 1);
                break;
            }
        }
        let Some(end_open) = tag_end else {
            pos = after_open;
            break;
        };
        if self_closing {
            pos = end_open;
            continue;
        }
        // Scan until matching closing tag (supports nesting of identical tag names).
        let mut depth = 1usize;
        let mut cur = end_open;
        while depth > 0 && cur < text.len() {
            let next_o = text[cur..].find(&open_pat).map(|o| cur + o);
            let next_c = text[cur..].find(&close_pat).map(|c| cur + c);
            match (next_o, next_c) {
                (Some(no), Some(nc)) if no < nc => {
                    let after_sub = no + open_pat.len();
                    if text[after_sub..]
                        .chars()
                        .next()
                        .is_some_and(|c| c.is_whitespace() || c == '>' || c == '/')
                    {
                        depth += 1;
                    }
                    cur = after_sub;
                }
                (_, Some(nc)) => {
                    depth -= 1;
                    cur = nc + close_pat.len();
                }
                (_, None) => {
                    cur = text.len();
                    break;
                }
            }
        }
        pos = cur;
    }
    out.push_str(&text[pos..]);
    out
}

fn strip_xmp_nested_blocks(text: &str) -> String {
    let mut cleaned = text.to_string();
    for tag in [
        "crs:MaskGroupBasedCorrections",
        "crs:GradientBasedCorrections",
        "crs:CircularGradientBasedCorrections",
        "crs:RetouchAreas",
        "crs:Look",
        "xmpMM:History",
    ] {
        cleaned = strip_xml_block(&cleaned, tag);
    }
    cleaned
}

fn apply_kv_settings(kv: &BTreeMap<String, String>, curve_nums: Option<&[f64]>, out: &mut ParsedXmp) {
    let get = |k: &str| kv.get(k).and_then(|s| parse_f64(s));
    let look = &mut out.look;

    if let Some(v) = get("Exposure2012").or_else(|| get("Exposure")) {
        set_clamped(look, "exposure", v, -5.0, 5.0);
    }
    if let Some(v) = get("Contrast2012").or_else(|| get("Contrast")) {
        set_clamped(look, "contrast", v, -100.0, 100.0);
    }
    if let Some(v) = get("Highlights2012") {
        set_clamped(look, "highlights", v, -100.0, 100.0);
    }
    if let Some(v) = get("Shadows2012") {
        set_clamped(look, "shadows", v, -100.0, 100.0);
    }
    if let Some(v) = get("Whites2012") {
        set_clamped(look, "whites", v, -100.0, 100.0);
    }
    if let Some(v) = get("Blacks2012") {
        set_clamped(look, "blacks", v, -100.0, 100.0);
    }
    if let Some(v) = get("Vibrance") {
        set_clamped(look, "vibrance", v, -100.0, 100.0);
    }
    if let Some(v) = get("Saturation") {
        set_clamped(look, "saturation", v, -100.0, 100.0);
    }

    // 8-channel HSL mixer
    for color in ["Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta"] {
        if let Some(v) = get(&format!("HueAdjustment{color}")) {
            set_clamped(look, &format!("hsl{color}Hue"), v, -100.0, 100.0);
        }
        if let Some(v) = get(&format!("SaturationAdjustment{color}")) {
            set_clamped(look, &format!("hsl{color}Sat"), v, -100.0, 100.0);
        }
        if let Some(v) = get(&format!("LuminanceAdjustment{color}")) {
            set_clamped(look, &format!("hsl{color}Lum"), v, -100.0, 100.0);
        }
    }

    // Split toning (supports both classic SplitToning* and newer ColorGrade*)
    if let Some(v) = get("SplitToningShadowHue").or_else(|| get("ColorGradeShadowHue")) {
        set_clamped(look, "splitShadowHue", v, 0.0, 360.0);
    }
    if let Some(v) = get("SplitToningShadowSaturation").or_else(|| get("ColorGradeShadowSat")) {
        set_clamped(look, "splitShadowSat", v, 0.0, 100.0);
    }
    if let Some(v) = get("SplitToningHighlightHue").or_else(|| get("ColorGradeHighlightHue")) {
        set_clamped(look, "splitHighlightHue", v, 0.0, 360.0);
    }
    if let Some(v) = get("SplitToningHighlightSaturation").or_else(|| get("ColorGradeHighlightSat")) {
        set_clamped(look, "splitHighlightSat", v, 0.0, 100.0);
    }

    // Vignette & Grain
    if let Some(v) = get("PostCropVignetteAmount") {
        set_clamped(look, "vignetteAmount", v, -100.0, 100.0);
    }
    if let Some(v) = get("PostCropVignetteMidpoint") {
        set_clamped(look, "vignetteMidpoint", v, 0.0, 100.0);
    }
    if let Some(v) = get("GrainAmount") {
        set_clamped(look, "grainAmount", v, 0.0, 100.0);
    }
    if let Some(v) = get("GrainSize") {
        let px = 0.5 + (v.clamp(0.0, 100.0) / 100.0) * 3.5;
        set_clamped(look, "grainSize", px, 0.5, 4.0);
    }
    if let Some(v) = get("GrainRoughness") {
        set_clamped(look, "grainRoughness", v.clamp(0.0, 100.0) / 100.0, 0.0, 1.0);
    }

    // Sharpening & noise reduction
    if let Some(v) = get("Sharpness") {
        set_clamped(look, "sharpAmount", v, 0.0, 150.0);
    }
    if let Some(v) = get("SharpenRadius") {
        set_clamped(look, "sharpRadius", v, 0.5, 3.0);
    }
    if let Some(v) = get("SharpenEdgeMasking") {
        set_clamped(look, "sharpMasking", v, 0.0, 100.0);
    }
    if let Some(v) = get("LuminanceSmoothing") {
        set_clamped(look, "noiseLuma", v, 0.0, 100.0);
    }
    if let Some(v) = get("ColorNoiseReduction") {
        set_clamped(look, "noiseColor", v, 0.0, 100.0);
    }

    if let Some(nums) = curve_nums {
        if let Some(curve) = map_curve_points(nums) {
            look.insert("curve".into(), curve);
        }
    }

    // Crop geometry (only used for photo sidecar import)
    let has_crop = kv
        .get("HasCrop")
        .is_some_and(|v| v.eq_ignore_ascii_case("true") || v == "1");
    if has_crop {
        if let (Some(l), Some(t), Some(r), Some(b)) = (
            get("CropLeft"),
            get("CropTop"),
            get("CropRight"),
            get("CropBottom"),
        ) {
            let left = l.clamp(0.0, 0.98);
            let top = t.clamp(0.0, 0.98);
            let width = (r - left).clamp(0.02, 1.0 - left);
            let height = (b - top).clamp(0.02, 1.0 - top);
            set_clamped(&mut out.crop, "cropLeft", left, 0.0, 1.0);
            set_clamped(&mut out.crop, "cropTop", top, 0.0, 1.0);
            set_clamped(&mut out.crop, "cropWidth", width, 0.02, 1.0);
            set_clamped(&mut out.crop, "cropHeight", height, 0.02, 1.0);
        }
        if let Some(angle) = get("CropAngle") {
            set_clamped(&mut out.crop, "angle", angle.clamp(-45.0, 45.0), -45.0, 45.0);
        }
    }

    // White balance:
    // - Kelvin `Temperature` (> 1000 K on RAW) has no 1:1 relative mapping in Skimre; report honestly.
    // - Relative `IncrementalTemperature` / `IncrementalTint` (JPEG/TIFF `-100..100`) map directly.
    let has_abs_kelvin = get("Temperature").is_some_and(|t| t > 1000.0);
    if has_abs_kelvin {
        out.unsupported.insert("Hvitbalanse (Kelvin/absolutt WB)".into());
    } else {
        if let Some(v) = get("IncrementalTemperature") {
            if v.abs() > 0.001 {
                set_clamped(look, "temperature", v, -100.0, 100.0);
            }
        }
        if let Some(v) = get("IncrementalTint") {
            if v.abs() > 0.001 {
                set_clamped(look, "tint", v, -100.0, 100.0);
            }
        }
    }
    if kv.get("LensProfileEnable").is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true")) {
        out.unsupported.insert("Objektivprofiler (DCP/LCP)".into());
    }
    if let Some(look_name) = kv.get("CameraProfile").filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("Adobe Color")) {
        let _ = look_name;
        out.unsupported.insert("Kameraprofil (DCP)".into());
    }
}

const CRS_NUMERIC_KEYS: &[&str] = &[
    "Exposure2012",
    "Exposure",
    "Contrast2012",
    "Contrast",
    "Highlights2012",
    "Shadows2012",
    "Whites2012",
    "Blacks2012",
    "Vibrance",
    "Saturation",
    "SplitToningShadowHue",
    "SplitToningShadowSaturation",
    "SplitToningHighlightHue",
    "SplitToningHighlightSaturation",
    "ColorGradeShadowHue",
    "ColorGradeShadowSat",
    "ColorGradeHighlightHue",
    "ColorGradeHighlightSat",
    "PostCropVignetteAmount",
    "PostCropVignetteMidpoint",
    "GrainAmount",
    "GrainSize",
    "GrainRoughness",
    "Sharpness",
    "SharpenRadius",
    "SharpenEdgeMasking",
    "LuminanceSmoothing",
    "ColorNoiseReduction",
    "HasCrop",
    "CropLeft",
    "CropTop",
    "CropRight",
    "CropBottom",
    "CropAngle",
    "Temperature",
    "IncrementalTemperature",
    "IncrementalTint",
    "LensProfileEnable",
    "CameraProfile",
];

pub fn parse_xmp(text: &str) -> ParsedXmp {
    let mut out = ParsedXmp {
        name: extract_first_text(text, "crs:Name"),
        ..Default::default()
    };

    if text.contains("crs:MaskGroupBasedCorrections")
        || text.contains("crs:GradientBasedCorrections")
        || text.contains("crs:CircularGradientBasedCorrections")
    {
        out.unsupported.insert("Lokale masker / AI-masker".into());
    }
    if text.contains("crs:RetouchAreas") {
        out.unsupported.insert("Heal/Clone-penselstrøk".into());
    }

    // Strip nested mask/look/history XML blocks before reading top-level photo attributes/elements.
    let top = strip_xmp_nested_blocks(text);

    // Metadata
    if let Some(r) = extract_value(&top, "xmp:Rating").and_then(|s| s.parse::<i64>().ok()) {
        if (1..=5).contains(&r) {
            out.rating = Some(r);
        }
    }
    if let Some(lbl) = extract_value(&top, "xmp:Label").and_then(|s| map_label(&s)) {
        out.label = Some(lbl);
    }
    let mut kw_set = BTreeSet::new();
    for raw in extract_list(&top, "dc:subject") {
        if let Some(norm) = normalize_keyword(&raw) {
            let key = norm.to_lowercase();
            if kw_set.insert(key) {
                out.keywords.push(norm);
            }
        }
    }
    out.title = extract_first_text(&top, "dc:title");
    out.description = extract_first_text(&top, "dc:description");
    out.photographer = extract_first_text(&top, "dc:creator");
    out.copyright = extract_first_text(&top, "dc:rights");

    // Collect crs:* settings from top-level document only
    let mut kv = BTreeMap::new();
    for key in CRS_NUMERIC_KEYS {
        if let Some(v) = extract_value(&top, &format!("crs:{key}")) {
            kv.insert((*key).to_string(), v);
        }
    }
    for color in ["Red", "Orange", "Yellow", "Green", "Aqua", "Blue", "Purple", "Magenta"] {
        for ch in ["HueAdjustment", "SaturationAdjustment", "LuminanceAdjustment"] {
            let key = format!("{ch}{color}");
            if let Some(v) = extract_value(&top, &format!("crs:{key}")) {
                kv.insert(key, v);
            }
        }
    }

    // Tone curve (PV2012)
    let curve_nums: Vec<f64> = extract_list(&top, "crs:ToneCurvePV2012")
        .into_iter()
        .flat_map(|item| {
            item.split(',')
                .filter_map(parse_f64)
                .collect::<Vec<_>>()
        })
        .collect();

    apply_kv_settings(&kv, (!curve_nums.is_empty()).then_some(curve_nums.as_slice()), &mut out);
    out
}

fn parse_lua_string(text: &str, key: &str) -> Option<String> {
    let needle = format!("{key} = \"");
    let idx = text.find(&needle)?;
    let rest = &text[idx + needle.len()..];
    let mut out = String::new();
    let mut chars = rest.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(esc) = chars.next() {
                out.push(esc);
            }
        } else if c == '"' {
            return (!out.trim().is_empty()).then_some(out.trim().to_string());
        } else {
            out.push(c);
        }
    }
    None
}

pub fn parse_lrtemplate(text: &str) -> ParsedXmp {
    let mut out = ParsedXmp {
        name: parse_lua_string(text, "title").or_else(|| parse_lua_string(text, "internalName")),
        ..Default::default()
    };

    let mut kv = BTreeMap::new();
    let mut table_stack: Vec<String> = Vec::new();
    let is_nested_unsupported = |stack: &[String]| -> bool {
        stack.iter().any(|name| {
            matches!(
                name.as_str(),
                "RetouchAreas"
                    | "GradientBasedCorrections"
                    | "CircularGradientBasedCorrections"
                    | "MaskGroupBasedCorrections"
                    | "Look"
            )
        })
    };
    for raw_line in text.lines() {
        let line = raw_line.trim().trim_end_matches(',');
        if let Some((lhs, rhs)) = line.split_once('=') {
            let key = lhs.trim();
            let val = rhs.trim().trim_matches('"');
            if val.starts_with('{') && !val.ends_with('}') {
                table_stack.push(key.to_string());
                continue;
            }
            if key.is_empty() || val.is_empty() || val.starts_with('{') || is_nested_unsupported(&table_stack) {
                continue;
            }
            kv.entry(key.to_string()).or_insert_with(|| val.to_string());
        } else if line.starts_with('}') && !table_stack.is_empty() {
            table_stack.pop();
        }
    }

    let mut curve_nums = Vec::new();
    if let Some(idx) = text.find("ToneCurvePV2012") {
        if let Some(open) = text[idx..].find('{') {
            let after = &text[idx + open + 1..];
            if let Some(close) = after.find('}') {
                for tok in after[..close].split(|c: char| c == ',' || c.is_whitespace()) {
                    if let Some(v) = parse_f64(tok) {
                        curve_nums.push(v);
                    }
                }
            }
        }
    }

    if text.contains("RetouchAreas") {
        out.unsupported.insert("Heal/Clone-penselstrøk".into());
    }
    if text.contains("GradientBasedCorrections") || text.contains("CircularGradientBasedCorrections") {
        out.unsupported.insert("Lokale masker".into());
    }

    apply_kv_settings(&kv, (!curve_nums.is_empty()).then_some(curve_nums.as_slice()), &mut out);
    out
}

/// Lightroom-redigering som er verdt å importere (ikke bare standardverdier i katalogen).
pub fn has_meaningful_edits(p: &ParsedXmp) -> bool {
    if !p.crop.is_empty() {
        return true;
    }
    const PRIMARY: &[&str] = &[
        "exposure", "contrast", "highlights", "shadows", "whites", "blacks", "vibrance", "saturation",
        "splitShadowSat", "splitHighlightSat", "vignetteAmount", "grainAmount", "temperature", "tint",
    ];
    for (k, v) in &p.look {
        let num = v.as_f64().unwrap_or(0.0);
        if PRIMARY.contains(&k.as_str()) && num.abs() > 1e-6 {
            return true;
        }
        if k.starts_with("hsl") && num.abs() > 1e-6 {
            return true;
        }
        if k == "curve" && v.as_array().is_some_and(|a| a.len() > 2) {
            return true;
        }
    }
    false
}

/// Fletter develop-innstillinger inn i `.kornrom.json` (bevarer f.eks. `negative` og `marks`).
/// Returnerer `Ok(false)` når eksisterende Skimre-redigering skal beholdes.
pub fn merge_settings_into_sidecar(
    img_path: &Path,
    settings: Map<String, Value>,
    marks: Option<&Marks>,
    skip_existing: bool,
) -> Result<bool, String> {
    let sc_path = crate::formats::sidecar_path(img_path);
    let _guard = marks::sidecar_lock();
    if skip_existing && marks::sidecar_has_settings(&sc_path) {
        return Ok(false);
    }
    let mut obj = fs::read_to_string(&sc_path)
        .ok()
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| match v {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .unwrap_or_default();
    obj.entry("format".to_string()).or_insert_with(|| json!("kornrom-edit"));
    obj.entry("version".to_string()).or_insert_with(|| json!(1));
    obj.insert("settings".into(), Value::Object(settings));
    if !obj.contains_key("marks") {
        if let Some(m) = marks.filter(|m| !m.is_empty()) {
            obj.insert("marks".into(), json!(m));
        }
    }
    let serialized = serde_json::to_string_pretty(&Value::Object(obj)).map_err(|e| e.to_string())?;
    sidecar::save_raw(img_path, &serialized).map_err(|e| e.to_string())?;
    Ok(true)
}

fn read_text_limited(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Err("Ikke en vanlig fil".into());
    }
    if meta.len() > MAX_FILE_BYTES {
        return Err("Filen er for stor (maks 4 MB)".into());
    }
    fs::read_to_string(path).map_err(|e| e.to_string())
}

fn clean_preset_name(raw: Option<String>, path: &Path) -> String {
    let fallback = path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("Lightroom preset");
    let chosen = raw.as_deref().unwrap_or(fallback).trim();
    let clean: String = chosen
        .chars()
        .filter(|c| !c.is_control())
        .take(MAX_NAME_CHARS)
        .collect();
    if clean.trim().is_empty() {
        "Lightroom preset".into()
    } else {
        clean.trim().to_string()
    }
}

fn find_sibling_xmp(image: &Path) -> Option<PathBuf> {
    // Prefer standard `IMG_1234.xmp` / `.XMP`, then `IMG_1234.RAW.xmp` / `.XMP`.
    let with_stem = image.with_extension("xmp");
    if with_stem.is_file() {
        return Some(with_stem);
    }
    let with_upper = image.with_extension("XMP");
    if with_upper.is_file() {
        return Some(with_upper);
    }
    for suffix in [".xmp", ".XMP"] {
        let mut appended = image.as_os_str().to_os_string();
        appended.push(suffix);
        let appended_path = PathBuf::from(appended);
        if appended_path.is_file() {
            return Some(appended_path);
        }
    }
    None
}

// ---------- Tauri commands ----------

#[tauri::command]
pub async fn import_lightroom_presets(
    library: State<'_, LibraryState>,
    paths: Vec<String>,
) -> Result<PresetImportReport, String> {
    if paths.is_empty() {
        return Err("Ingen presetfiler valgt".into());
    }
    let mut parsed_list: Vec<(String, Value)> = Vec::new();
    let mut skipped_files = Vec::new();
    let mut unsupported_notes = BTreeSet::new();

    for raw_path in paths {
        let path = PathBuf::from(&raw_path);
        let ext = path
            .extension()
            .and_then(|e| e.to_str())
            .map(|e| e.to_ascii_lowercase())
            .unwrap_or_default();
        if ext != "xmp" && ext != "lrtemplate" {
            skipped_files.push(format!("{}: ustøttet format", path.display()));
            continue;
        }
        let text = match read_text_limited(&path) {
            Ok(t) => t,
            Err(e) => {
                skipped_files.push(format!("{}: {e}", path.file_name().and_then(|n| n.to_str()).unwrap_or("fil")));
                continue;
            }
        };
        let parsed = if ext == "lrtemplate" {
            parse_lrtemplate(&text)
        } else {
            parse_xmp(&text)
        };
        if parsed.look.is_empty() {
            skipped_files.push(format!(
                "{}: ingen støttede justeringer",
                path.file_name().and_then(|n| n.to_str()).unwrap_or("fil")
            ));
            continue;
        }
        for note in parsed.unsupported {
            unsupported_notes.insert(note);
        }
        let name = clean_preset_name(parsed.name, &path);
        parsed_list.push((name, Value::Object(parsed.look)));
    }

    if parsed_list.is_empty() {
        return Ok(PresetImportReport {
            imported: 0,
            updated: 0,
            skipped_files,
            unsupported_notes: unsupported_notes.into_iter().collect(),
        });
    }

    let conn = library.lock_db();
    let existing_json = db::get_setting(&conn, USER_PRESETS_KEY).map_err(|e| format!("Databasefeil: {e}"))?;
    let mut presets: Vec<Value> = existing_json
        .and_then(|j| serde_json::from_str::<Value>(&j).ok())
        .and_then(|v| v.get("presets").and_then(Value::as_array).cloned())
        .unwrap_or_default();

    let mut imported = 0usize;
    let mut updated = 0usize;
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);

    for (idx, (name, look)) in parsed_list.into_iter().enumerate() {
        let lower = name.to_lowercase();
        if let Some(pos) = presets.iter().position(|p| {
            p.get("name")
                .and_then(Value::as_str)
                .is_some_and(|n| n.to_lowercase() == lower)
        }) {
            let id = presets[pos]
                .get("id")
                .and_then(Value::as_str)
                .map(str::to_string)
                .unwrap_or_else(|| format!("lr-{stamp}-{idx}"));
            presets[pos] = json!({
                "id": id,
                "name": name,
                "description": "Importert fra Lightroom",
                "look": look,
            });
            updated += 1;
        } else {
            if presets.len() >= MAX_USER_PRESETS {
                skipped_files.push(format!("{name}: maks {MAX_USER_PRESETS} egne presets nådd"));
                continue;
            }
            presets.push(json!({
                "id": format!("lr-{stamp}-{idx}"),
                "name": name,
                "description": "Importert fra Lightroom",
                "look": look,
            }));
            imported += 1;
        }
    }

    let doc = json!({
        "format": "kornrom-presets",
        "version": 1,
        "presets": presets,
    });
    let serialized = serde_json::to_string(&doc).map_err(|e| e.to_string())?;
    if serialized.len() > MAX_PRESETS_BYTES {
        return Err("Preset-samlingen blir for stor (maks 256 KB). Importer færre om gangen.".into());
    }
    db::set_setting(&conn, USER_PRESETS_KEY, &serialized).map_err(|e| format!("Databasefeil: {e}"))?;

    Ok(PresetImportReport {
        imported,
        updated,
        skipped_files,
        unsupported_notes: unsupported_notes.into_iter().collect(),
    })
}

fn collect_catalog_files(
    conn: &rusqlite::Connection,
    root_id: Option<i64>,
) -> Result<Vec<(i64, PathBuf)>, String> {
    let mut rows = Vec::new();
    let sql = if root_id.is_some() {
        "SELECT f.id, r.path, f.rel_path FROM files f JOIN library_roots r ON r.id = f.root_id WHERE f.root_id = ?1"
    } else {
        "SELECT f.id, r.path, f.rel_path FROM files f JOIN library_roots r ON r.id = f.root_id"
    };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut map_row = |r: &rusqlite::Row<'_>| -> rusqlite::Result<(i64, PathBuf)> {
        let id: i64 = r.get(0)?;
        let root: String = r.get(1)?;
        let rel: String = r.get(2)?;
        Ok((id, Path::new(&root).join(rel)))
    };
    let iter = if let Some(rid) = root_id {
        stmt.query_map([rid], &mut map_row)
    } else {
        stmt.query_map([], &mut map_row)
    }
    .map_err(|e| e.to_string())?;
    for item in iter {
        rows.push(item.map_err(|e| e.to_string())?);
    }
    Ok(rows)
}

#[tauri::command]
pub async fn scan_lightroom_xmp(
    library: State<'_, LibraryState>,
    root_id: Option<i64>,
) -> Result<XmpScanSummary, String> {
    let files = {
        let conn = library.lock_db();
        collect_catalog_files(&conn, root_id)?
    };
    tauri::async_runtime::spawn_blocking(move || {
        let mut summary = XmpScanSummary {
            total_files: files.len(),
            xmp_found: 0,
            with_keywords: 0,
            with_marks: 0,
            with_text_meta: 0,
            with_edits: 0,
            existing_lumora_edits: 0,
            unsupported_notes: Vec::new(),
        };
        let mut notes = BTreeSet::new();
        for (_id, img_path) in files {
            let Some(xmp_path) = find_sibling_xmp(&img_path) else {
                continue;
            };
            summary.xmp_found += 1;
            let Ok(text) = read_text_limited(&xmp_path) else {
                continue;
            };
            let parsed = parse_xmp(&text);
            if !parsed.keywords.is_empty() {
                summary.with_keywords += 1;
            }
            if parsed.rating.is_some() || parsed.label.is_some() {
                summary.with_marks += 1;
            }
            if parsed.title.is_some()
                || parsed.description.is_some()
                || parsed.photographer.is_some()
                || parsed.copyright.is_some()
            {
                summary.with_text_meta += 1;
            }
            if parsed.has_edits() {
                summary.with_edits += 1;
                if marks::sidecar_has_settings(&crate::formats::sidecar_path(&img_path)) {
                    summary.existing_lumora_edits += 1;
                }
            }
            for n in parsed.unsupported {
                notes.insert(n);
            }
        }
        summary.unsupported_notes = notes.into_iter().collect();
        Ok(summary)
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn import_lightroom_xmp(
    library: State<'_, LibraryState>,
    root_id: Option<i64>,
    import_metadata: bool,
    import_edits: bool,
    skip_existing_edits: bool,
) -> Result<XmpImportResult, String> {
    if !import_metadata && !import_edits {
        return Err("Velg minst metadata eller redigeringer å importere.".into());
    }
    let files = {
        let conn = library.lock_db();
        collect_catalog_files(&conn, root_id)?
    };
    let (parsed_items, errors) = tauri::async_runtime::spawn_blocking(move || {
        let mut parsed_items: Vec<(i64, PathBuf, ParsedXmp)> = Vec::new();
        let mut errors = Vec::new();
        for (id, img_path) in files {
            let Some(xmp_path) = find_sibling_xmp(&img_path) else {
                continue;
            };
            match read_text_limited(&xmp_path) {
                Ok(text) => parsed_items.push((id, img_path, parse_xmp(&text))),
                Err(e) => {
                    if errors.len() < MAX_ERRORS {
                        errors.push(format!("{}: {e}", xmp_path.display()));
                    }
                }
            }
        }
        (parsed_items, errors)
    })
    .await
    .map_err(|e| e.to_string())?;

    struct PendingSidecarWrite {
        file_id: i64,
        img_path: PathBuf,
        settings: Map<String, Value>,
        marks: Option<Marks>,
    }

    let mut result = XmpImportResult {
        processed: parsed_items.len(),
        metadata_updated: 0,
        keywords_added: 0,
        edits_written: 0,
        edits_skipped_existing: 0,
        errors,
    };
    let mut sidecar_writes: Vec<PendingSidecarWrite> = Vec::new();

    {
        let conn = library.lock_db();
        let tx = conn.unchecked_transaction().map_err(|e| format!("Kunne ikke starte transaksjon: {e}"))?;
        for (file_id, img_path, parsed) in parsed_items {
            if import_metadata && parsed.has_metadata() {
                let mut touched = false;
                for kw in &parsed.keywords {
                    if let Ok(n) = conn.execute(
                        "INSERT OR IGNORE INTO file_keywords (file_id, keyword) VALUES (?1, ?2)",
                        params![file_id, kw],
                    ) {
                        if n > 0 {
                            result.keywords_added += 1;
                            touched = true;
                        }
                    }
                }
                if parsed.rating.is_some() || parsed.label.is_some() {
                    if let Ok(cur) = marks::get_marks(&conn, file_id) {
                        let mut next = cur.unwrap_or_default();
                        if let Some(r) = parsed.rating {
                            next.rating = r;
                        }
                        if let Some(ref lbl) = parsed.label {
                            next.label = lbl.clone();
                        }
                        let next = next.sanitized();
                        if marks::set_marks(&conn, file_id, &next).is_ok() {
                            let _ = marks::write_marks(&img_path, &next);
                            touched = true;
                        }
                    }
                }
                if parsed.title.is_some()
                    || parsed.description.is_some()
                    || parsed.photographer.is_some()
                    || parsed.copyright.is_some()
                {
                    let cur: (String, String, String, String) = conn
                        .query_row(
                            "SELECT title, description, photographer, copyright FROM ui23_metadata WHERE file_id = ?1",
                            [file_id],
                            |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)),
                        )
                        .optional()
                        .ok()
                        .flatten()
                        .unwrap_or_default();
                    let title = if cur.0.is_empty() { parsed.title.as_deref().unwrap_or("") } else { &cur.0 };
                    let desc = if cur.1.is_empty() { parsed.description.as_deref().unwrap_or("") } else { &cur.1 };
                    let photo = if cur.2.is_empty() { parsed.photographer.as_deref().unwrap_or("") } else { &cur.2 };
                    let copy = if cur.3.is_empty() { parsed.copyright.as_deref().unwrap_or("") } else { &cur.3 };
                    if conn
                        .execute(
                            "INSERT INTO ui23_metadata (file_id,title,description,photographer,copyright) VALUES (?1,?2,?3,?4,?5) \
                             ON CONFLICT(file_id) DO UPDATE SET title=excluded.title,description=excluded.description,photographer=excluded.photographer,copyright=excluded.copyright",
                            params![file_id, title, desc, photo, copy],
                        )
                        .is_ok()
                    {
                        touched = true;
                    }
                }
                if touched {
                    result.metadata_updated += 1;
                }
            }

            if import_edits && parsed.has_edits() {
                let mut settings = parsed.look;
                for (k, v) in parsed.crop {
                    settings.insert(k, v);
                }
                let db_marks = marks::get_marks(&conn, file_id).ok().flatten().filter(|m| !m.is_empty());
                sidecar_writes.push(PendingSidecarWrite {
                    file_id,
                    img_path,
                    settings,
                    marks: db_marks,
                });
            }
        }
        tx.commit().map_err(|e| format!("Kunne ikke lagre XMP-import: {e}"))?;
    }

    let (written_ids, skipped_existing, write_errors) = tauri::async_runtime::spawn_blocking(move || {
        let mut written_ids = Vec::new();
        let mut skipped_existing = 0usize;
        let mut write_errors = Vec::new();
        for item in sidecar_writes {
            let sc_path = crate::formats::sidecar_path(&item.img_path);
            let _guard = marks::sidecar_lock();
            if skip_existing_edits && marks::sidecar_has_settings(&sc_path) {
                skipped_existing += 1;
                continue;
            }
            // Merge into existing valid `.kornrom.json` so non-develop sections like `"negative"` survive.
            let mut obj = fs::read_to_string(&sc_path)
                .ok()
                .and_then(|s| serde_json::from_str::<Value>(&s).ok())
                .and_then(|v| match v {
                    Value::Object(m) => Some(m),
                    _ => None,
                })
                .unwrap_or_else(|| {
                    let mut m = Map::new();
                    m.insert("format".into(), json!("kornrom-edit"));
                    m.insert("version".into(), json!(1));
                    m
                });
            obj.entry("format".to_string()).or_insert_with(|| json!("kornrom-edit"));
            obj.entry("version".to_string()).or_insert_with(|| json!(1));
            obj.insert("settings".into(), Value::Object(item.settings));
            if !obj.contains_key("marks") {
                if let Some(m) = item.marks {
                    obj.insert("marks".into(), json!(m));
                }
            }
            let serialized = match serde_json::to_string_pretty(&Value::Object(obj)) {
                Ok(s) => s,
                Err(e) => {
                    if write_errors.len() < MAX_ERRORS {
                        write_errors.push(format!("{}: {e}", item.img_path.display()));
                    }
                    continue;
                }
            };
            match sidecar::save_raw(&item.img_path, &serialized) {
                Ok(_) => written_ids.push(item.file_id),
                Err(e) => {
                    if write_errors.len() < MAX_ERRORS {
                        write_errors.push(format!("{}: {e}", item.img_path.display()));
                    }
                }
            }
        }
        (written_ids, skipped_existing, write_errors)
    })
    .await
    .map_err(|e| e.to_string())?;

    result.edits_skipped_existing = skipped_existing;
    result.edits_written = written_ids.len();
    for err in write_errors {
        if result.errors.len() < MAX_ERRORS {
            result.errors.push(err);
        }
    }
    if !written_ids.is_empty() {
        let conn = library.lock_db();
        if let Ok(tx) = conn.unchecked_transaction() {
            for id in written_ids {
                let _ = tx.execute("UPDATE files SET has_edit = 1 WHERE id = ?1", [id]);
            }
            let _ = tx.commit();
        };
    }

    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_xmp_metadata_hsl_curve_and_crop() {
        let sample = r#"
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description
    xmp:Rating="4"
    xmp:Label="Green"
    crs:Exposure2012="+0.75"
    crs:Contrast2012="18"
    crs:Highlights2012="-35"
    crs:Shadows2012="28"
    crs:Vibrance="15"
    crs:HueAdjustmentOrange="-10"
    crs:SaturationAdjustmentBlue="22"
    crs:GrainAmount="25"
    crs:HasCrop="True"
    crs:CropLeft="0.1"
    crs:CropTop="0.05"
    crs:CropRight="0.9"
    crs:CropBottom="0.95"
    crs:CropAngle="-1.25">
   <dc:subject><rdf:Bag><rdf:li>Lofoten</rdf:li><rdf:li>lofoten</rdf:li><rdf:li>Analog &amp; Film</rdf:li></rdf:Bag></dc:subject>
   <dc:title><rdf:Alt><rdf:li xml:lang="x-default">Solnedgang</rdf:li></rdf:Alt></dc:title>
   <dc:creator><rdf:Seq><rdf:li>Knut</rdf:li></rdf:Seq></dc:creator>
   <crs:ToneCurvePV2012>
    <rdf:Seq><rdf:li>0, 8</rdf:li><rdf:li>128, 134</rdf:li><rdf:li>255, 248</rdf:li></rdf:Seq>
   </crs:ToneCurvePV2012>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>"#;

        let p = parse_xmp(sample);
        assert_eq!(p.rating, Some(4));
        assert_eq!(p.label.as_deref(), Some("green"));
        assert_eq!(p.keywords, vec!["Lofoten", "Analog & Film"]);
        assert_eq!(p.title.as_deref(), Some("Solnedgang"));
        assert_eq!(p.photographer.as_deref(), Some("Knut"));
        assert_eq!(p.look.get("exposure").and_then(Value::as_f64), Some(0.75));
        assert_eq!(p.look.get("highlights").and_then(Value::as_f64), Some(-35.0));
        assert_eq!(p.look.get("hslOrangeHue").and_then(Value::as_f64), Some(-10.0));
        assert_eq!(p.look.get("hslBlueSat").and_then(Value::as_f64), Some(22.0));
        assert_eq!(p.look.get("grainAmount").and_then(Value::as_f64), Some(25.0));
        let curve = p.look.get("curve").and_then(Value::as_array).expect("curve array");
        assert!(curve[0].is_array(), "curve points must be [x, y] tuples");
        assert_eq!(p.crop.get("cropLeft").and_then(Value::as_f64), Some(0.1));
        assert_eq!(p.crop.get("cropWidth").and_then(Value::as_f64), Some(0.8));
        assert_eq!(p.crop.get("angle").and_then(Value::as_f64), Some(-1.25));
    }

    #[test]
    fn isolates_top_level_xmp_from_nested_mask_blocks_and_reads_incremental_wb() {
        let sample = r#"
<x:xmpmeta xmlns:x="adobe:ns:meta/">
 <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">
  <rdf:Description
    crs:Exposure2012="0.25"
    crs:IncrementalTemperature="-12"
    crs:IncrementalTint="+6">
   <crs:MaskGroupBasedCorrections>
    <rdf:Seq><rdf:li crs:Exposure2012="+3.50" crs:Contrast2012="90"/></rdf:Seq>
   </crs:MaskGroupBasedCorrections>
  </rdf:Description>
 </rdf:RDF>
</x:xmpmeta>"#;
        let p = parse_xmp(sample);
        assert_eq!(p.look.get("exposure").and_then(Value::as_f64), Some(0.25));
        assert!(!p.look.contains_key("contrast"));
        assert_eq!(p.look.get("temperature").and_then(Value::as_f64), Some(-12.0));
        assert_eq!(p.look.get("tint").and_then(Value::as_f64), Some(6.0));
        assert!(!p.unsupported.contains("Hvitbalanse (Kelvin/absolutt WB)"));
        assert!(p.unsupported.contains("Lokale masker / AI-masker"));
    }

    #[test]
    fn find_sibling_xmp_supports_appended_uppercase_xmp() {
        let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("kr-xmp-case-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let img = dir.join("IMG_0001.CR2");
        let side = dir.join("IMG_0001.CR2.XMP");
        fs::write(&img, b"raw").unwrap();
        fs::write(&side, b"<x:xmpmeta/>").unwrap();
        assert_eq!(find_sibling_xmp(&img).as_deref(), Some(side.as_path()));
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn parses_classic_lrtemplate_preset() {
        let sample = r#"
s = {
    title = "Portra Varm",
    value = {
        settings = {
            Exposure2012 = 0.35,
            Contrast2012 = 12,
            SaturationAdjustmentOrange = 8,
            SplitToningShadowHue = 210,
            SplitToningShadowSaturation = 15,
            ToneCurvePV2012 = {
                0, 12,
                128, 130,
                255, 245,
            },
        },
    },
}"#;
        let p = parse_lrtemplate(sample);
        assert_eq!(p.name.as_deref(), Some("Portra Varm"));
        assert_eq!(p.look.get("exposure").and_then(Value::as_f64), Some(0.35));
        assert_eq!(p.look.get("hslOrangeSat").and_then(Value::as_f64), Some(8.0));
        assert_eq!(p.look.get("splitShadowHue").and_then(Value::as_f64), Some(210.0));
        assert!(p.look.contains_key("curve"));
    }

    #[test]
    fn normalizes_norwegian_color_labels() {
        assert_eq!(map_label("Rød").as_deref(), Some("red"));
        assert_eq!(map_label("Blå").as_deref(), Some("blue"));
        assert_eq!(map_label("Purple").as_deref(), Some("purple"));
        assert_eq!(map_label("ukjent"), None);
    }

    #[test]
    fn lrcat_develop_text_detects_real_edits_only() {
        let defaults = "s = {\n\tBlacks2012 = 0,\n\tContrast2012 = 0,\n\tExposure2012 = 0,\n\tSharpness = 40,\n\tToneCurvePV2012 = { 0, 0, 255, 255 },\n\tProcessVersion = \"11.0\",\n}";
        assert!(!has_meaningful_edits(&parse_lrtemplate(defaults)));
        let edited = "s = {\n\tExposure2012 = 0.65,\n\tShadows2012 = 35,\n\tHasCrop = true,\n\tCropLeft = 0.1,\n\tCropTop = 0.05,\n\tCropRight = 0.9,\n\tCropBottom = 0.95,\n\tCropAngle = 1.5,\n\tLook = {\n\t\tName = \"Adobe Color\",\n\t\tParameters = {\n\t\t\tExposure2012 = 3,\n\t\t},\n\t},\n}";
        let p = parse_lrtemplate(edited);
        assert!(has_meaningful_edits(&p));
        assert_eq!(p.look.get("exposure").and_then(|v| v.as_f64()), Some(0.65));
        assert_eq!(p.crop.get("cropLeft").and_then(|v| v.as_f64()), Some(0.1));
    }

}
