//! GPX-sporimport med tidskorrelasjon og opt-in stedsnavnsøk / revers geokoding (Nominatim + offline fallback).
//! Bruker ingen nye crates og holder CSP streng ved at eventuelle Nominatim-oppslag skjer i Rust via curl.

use std::fs;
use std::path::Path;
use std::process::Command;

use rusqlite::params;
use serde::{Deserialize, Serialize};
use tauri::State;

use crate::library::LibraryState;

const MAX_GPX_BYTES: u64 = 10 * 1024 * 1024;
const MAX_TRACK_POINTS_RETURNED: usize = 2000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpxPoint {
    pub lat: f64,
    pub lon: f64,
    pub timestamp: Option<i64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GpxImportResult {
    pub track_points: usize,
    pub matched_photos: usize,
    pub skipped_no_time: usize,
    pub track: Vec<[f64; 2]>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GeocodeHit {
    pub display_name: String,
    pub lat: f64,
    pub lon: f64,
    pub offline: bool,
}

#[derive(Debug, Deserialize)]
struct NominatimSearchItem {
    display_name: String,
    lat: String,
    lon: String,
}

#[derive(Debug, Deserialize)]
struct NominatimReverseResp {
    display_name: Option<String>,
}

const OFFLINE_PLACES: &[(&str, f64, f64)] = &[
    ("Oslo, Norge", 59.9139, 10.7522),
    ("Bergen, Norge", 60.3913, 5.3221),
    ("Trondheim, Norge", 63.4305, 10.3951),
    ("Stavanger, Norge", 58.9700, 5.7331),
    ("Tromsø, Norge", 69.6492, 18.9553),
    ("Lofoten (Svolvær), Norge", 68.2342, 14.5683),
    ("Bodø, Norge", 67.2804, 14.4049),
    ("Ålesund, Norge", 62.4722, 6.1495),
    ("Kristiansand, Norge", 58.1599, 8.0182),
    ("Fredrikstad, Norge", 59.2181, 10.9298),
    ("Drammen, Norge", 59.7441, 10.2045),
    ("Lillehammer, Norge", 61.1153, 10.4662),
    ("Røros, Norge", 62.5743, 11.3842),
    ("Stockholm, Sverige", 59.3293, 18.0686),
    ("Göteborg, Sverige", 57.7089, 11.9746),
    ("København, Danmark", 55.6761, 12.5683),
    ("Reykjavik, Island", 64.1466, -21.9426),
    ("London, Storbritannia", 51.5072, -0.1276),
    ("Paris, Frankrike", 48.8566, 2.3522),
    ("Berlin, Tyskland", 52.5200, 13.4050),
    ("Roma, Italia", 41.9028, 12.4964),
    ("Barcelona, Spania", 41.3874, 2.1686),
    ("New York, USA", 40.7128, -74.0060),
    ("Tokyo, Japan", 35.6762, 139.6503),
];

fn is_leap(y: i64) -> bool {
    (y % 4 == 0 && y % 100 != 0) || y % 400 == 0
}

fn days_from_civil(y: i64, m: u32, d: u32) -> i64 {
    let y = y - if m <= 2 { 1 } else { 0 };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = m as i64;
    let d = d as i64;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

/// Parser ISO-8601 (`YYYY-MM-DDTHH:MM:SS[Z|±HH:MM]`) til Unix-sekunder (UTC).
pub fn parse_iso8601_utc(raw: &str) -> Option<i64> {
    let s = raw.trim();
    if s.len() < 19 {
        return None;
    }
    let y: i64 = s.get(0..4)?.parse().ok()?;
    let mo: u32 = s.get(5..7)?.parse().ok()?;
    let d: u32 = s.get(8..10)?.parse().ok()?;
    let h: i64 = s.get(11..13)?.parse().ok()?;
    let mi: i64 = s.get(14..16)?.parse().ok()?;
    let sec: i64 = s.get(17..19)?.parse().ok()?;
    if !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || sec > 60 {
        return None;
    }
    let max_d = match mo {
        2 if is_leap(y) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    };
    if d > max_d {
        return None;
    }
    let base = days_from_civil(y, mo, d) * 86_400 + h * 3_600 + mi * 60 + sec;
    let rest = &s[19..];
    // Hopp over eventuelle fraksjonssekunder (.123)
    let tz = rest.trim_start_matches(|c: char| c == '.' || c.is_ascii_digit());
    let offset_sec = if tz.is_empty() || tz.starts_with('Z') || tz.starts_with('z') {
        0
    } else if (tz.starts_with('+') || tz.starts_with('-')) && tz.len() >= 6 {
        let sign = if tz.starts_with('+') { 1 } else { -1 };
        let th: i64 = tz.get(1..3)?.parse().ok()?;
        let tm: i64 = tz.get(4..6)?.parse().ok()?;
        sign * (th * 3_600 + tm * 60)
    } else {
        0
    };
    Some(base - offset_sec)
}

fn extract_attr(tag: &str, attr: &str) -> Option<String> {
    for quote in ['"', '\''] {
        let needle = format!("{attr}={quote}");
        if let Some(i) = tag.find(&needle) {
            let start = i + needle.len();
            if let Some(end) = tag[start..].find(quote) {
                return Some(tag[start..start + end].to_string());
            }
        }
    }
    None
}

pub fn parse_gpx_points(xml: &str) -> Vec<GpxPoint> {
    let mut out = Vec::new();
    for tag_name in ["trkpt", "rtept", "wpt"] {
        let open = format!("<{tag_name}");
        let close = format!("</{tag_name}>");
        let mut cursor = 0;
        while let Some(rel) = xml[cursor..].find(&open) {
            let start = cursor + rel;
            let after = start + open.len();
            let next_ch = xml.as_bytes().get(after).copied();
            if !matches!(next_ch, Some(b' ') | Some(b'\t') | Some(b'\n') | Some(b'\r')) {
                cursor = after;
                continue;
            }
            let Some(gt_rel) = xml[after..].find('>') else {
                break;
            };
            let gt = after + gt_rel;
            let header = &xml[start..=gt];
            let (lat, lon) = match (
                extract_attr(header, "lat").and_then(|s| s.parse::<f64>().ok()),
                extract_attr(header, "lon").and_then(|s| s.parse::<f64>().ok()),
            ) {
                (Some(la), Some(lo))
                    if la.is_finite()
                        && lo.is_finite()
                        && (-90.0..=90.0).contains(&la)
                        && (-180.0..=180.0).contains(&lo) =>
                {
                    (la, lo)
                }
                _ => {
                    cursor = gt + 1;
                    continue;
                }
            };

            let mut timestamp = None;
            let self_closed = xml.as_bytes().get(gt.saturating_sub(1)) == Some(&b'/');
            if !self_closed {
                if let Some(end_rel) = xml[gt + 1..].find(&close) {
                    let body = &xml[gt + 1..gt + 1 + end_rel];
                    if let Some(ts) = body.find("<time>") {
                        let tstart = ts + 6;
                        if let Some(tend) = body[tstart..].find("</time>") {
                            timestamp = parse_iso8601_utc(&body[tstart..tstart + tend]);
                        }
                    }
                    cursor = gt + 1 + end_rel + close.len();
                } else {
                    cursor = gt + 1;
                }
            } else {
                cursor = gt + 1;
            }
            out.push(GpxPoint { lat, lon, timestamp });
        }
    }
    out.sort_by_key(|p| p.timestamp.unwrap_or(i64::MAX));
    out
}

/// Lineær tidsinterpolering mot GPX-spor innen `max_gap_sec`.
pub fn match_time_to_track(
    timed_points: &[(i64, f64, f64)],
    photo_ts: i64,
    max_gap_sec: i64,
) -> Option<(f64, f64)> {
    if timed_points.is_empty() {
        return None;
    }
    let idx = timed_points.partition_point(|p| p.0 < photo_ts);
    if idx < timed_points.len() && timed_points[idx].0 == photo_ts {
        return Some((timed_points[idx].1, timed_points[idx].2));
    }
    if idx == 0 {
        let (t, lat, lon) = timed_points[0];
        return ((t - photo_ts).abs() <= max_gap_sec).then_some((lat, lon));
    }
    if idx == timed_points.len() {
        let (t, lat, lon) = timed_points[idx - 1];
        return ((photo_ts - t).abs() <= max_gap_sec).then_some((lat, lon));
    }
    let (t0, lat0, lon0) = timed_points[idx - 1];
    let (t1, lat1, lon1) = timed_points[idx];
    let d0 = (photo_ts - t0).abs();
    let d1 = (t1 - photo_ts).abs();
    if d0 > max_gap_sec && d1 > max_gap_sec {
        return None;
    }
    if t1 > t0 && (t1 - t0) <= max_gap_sec * 2 {
        let frac = (photo_ts - t0) as f64 / (t1 - t0) as f64;
        Some((lat0 + (lat1 - lat0) * frac, lon0 + (lon1 - lon0) * frac))
    } else if d0 <= d1 {
        Some((lat0, lon0))
    } else {
        Some((lat1, lon1))
    }
}

fn downsample_track(points: &[GpxPoint], max_points: usize) -> Vec<[f64; 2]> {
    if points.is_empty() {
        return Vec::new();
    }
    if points.len() <= max_points {
        return points.iter().map(|p| [p.lat, p.lon]).collect();
    }
    let step = points.len() as f64 / max_points as f64;
    let mut out = Vec::with_capacity(max_points);
    for i in 0..max_points {
        let idx = ((i as f64 * step).floor() as usize).min(points.len() - 1);
        out.push([points[idx].lat, points[idx].lon]);
    }
    out
}

fn url_encode(input: &str) -> String {
    let mut out = String::with_capacity(input.len() * 2);
    for b in input.bytes() {
        if b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~') {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

fn haversine_km(lat1: f64, lon1: f64, lat2: f64, lon2: f64) -> f64 {
    let r = 6371.0_f64;
    let dlat = (lat2 - lat1).to_radians();
    let dlon = (lon2 - lon1).to_radians();
    let a = (dlat * 0.5).sin().powi(2)
        + lat1.to_radians().cos() * lat2.to_radians().cos() * (dlon * 0.5).sin().powi(2);
    r * 2.0 * a.sqrt().atan2((1.0 - a).sqrt())
}

fn nearest_offline_place(lat: f64, lon: f64) -> GeocodeHit {
    let mut best = OFFLINE_PLACES[0];
    let mut best_d = f64::INFINITY;
    for &item in OFFLINE_PLACES {
        let d = haversine_km(lat, lon, item.1, item.2);
        if d < best_d {
            best_d = d;
            best = item;
        }
    }
    GeocodeHit {
        display_name: format!("~{} ({:.0} km)", best.0, best_d),
        lat: best.1,
        lon: best.2,
        offline: true,
    }
}

fn fetch_nominatim_json(url: &str) -> Result<String, String> {
    if !url.starts_with("https://nominatim.openstreetmap.org/") {
        return Err("Avvist URL utenfor Nominatim.".into());
    }
    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("curl.exe");
        c.creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = Command::new("curl");
    cmd.args([
        "--silent",
        "--show-error",
        "--fail",
        "--proto",
        "=https",
        "--max-time",
        "10",
        "--max-filesize",
        "262144",
        "-H",
        "User-Agent: Skimre/0.3 (https://github.com/knutsandvik-dev/kornrom)",
        url,
    ]);
    let out = cmd.output().map_err(|e| format!("Kunne ikke kjøre curl: {e}"))?;
    if !out.status.success() {
        return Err("Nominatim-oppslag feilet.".into());
    }
    String::from_utf8(out.stdout).map_err(|e| format!("Ugyldig UTF-8: {e}"))
}

// ---------- Tauri-kommandoer ----------

#[tauri::command]
pub async fn map_import_gpx(
    library: State<'_, LibraryState>,
    path: String,
    max_gap_sec: Option<i64>,
    tz_offset_min: Option<i64>,
    file_ids: Option<Vec<i64>>,
) -> Result<GpxImportResult, String> {
    let gpx_path = Path::new(&path);
    let meta = fs::metadata(gpx_path).map_err(|e| format!("Kunne ikke lese GPX-fil: {e}"))?;
    if meta.len() > MAX_GPX_BYTES {
        return Err("GPX-filen er større enn 10 MB.".into());
    }
    let xml = fs::read_to_string(gpx_path).map_err(|e| format!("Kunne ikke lese GPX-fil: {e}"))?;
    let points = parse_gpx_points(&xml);
    if points.is_empty() {
        return Err("Fant ingen gyldige GPS-punkter i GPX-filen.".into());
    }
    let timed: Vec<(i64, f64, f64)> = points
        .iter()
        .filter_map(|p| p.timestamp.map(|t| (t, p.lat, p.lon)))
        .collect();
    let max_gap = max_gap_sec.unwrap_or(1800).clamp(10, 86_400);
    let tz_shift = tz_offset_min.unwrap_or(0).clamp(-840, 840) * 60;

    let mut matched_photos = 0usize;
    let mut skipped_no_time = 0usize;

    if !timed.is_empty() {
        let conn = library.lock_db();
        let candidates: Vec<(i64, Option<i64>)> = if let Some(ids) = file_ids.filter(|v| !v.is_empty()) {
            let mut out = Vec::new();
            let mut stmt = conn
                .prepare("SELECT id, captured_at FROM files WHERE id = ?1")
                .map_err(|e| e.to_string())?;
            for id in ids {
                if let Ok(row) = stmt.query_row([id], |r| Ok((r.get(0)?, r.get(1)?))) {
                    out.push(row);
                }
            }
            out
        } else {
            let mut stmt = conn
                .prepare("SELECT id, captured_at FROM files WHERE gps_lat IS NULL AND captured_at IS NOT NULL")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<Vec<_>>>()
                .map_err(|e| e.to_string())?;
            rows
        };

        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        {
            let mut upd = tx
                .prepare("UPDATE files SET gps_lat = ?2, gps_lon = ?3 WHERE id = ?1")
                .map_err(|e| e.to_string())?;
            for (fid, cap_opt) in candidates {
                let Some(ts) = cap_opt else {
                    skipped_no_time += 1;
                    continue;
                };
                if let Some((lat, lon)) = match_time_to_track(&timed, ts - tz_shift, max_gap) {
                    upd.execute(params![fid, lat, lon]).map_err(|e| e.to_string())?;
                    matched_photos += 1;
                }
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }

    Ok(GpxImportResult {
        track_points: points.len(),
        matched_photos,
        skipped_no_time,
        track: downsample_track(&points, MAX_TRACK_POINTS_RETURNED),
    })
}

#[tauri::command]
pub async fn map_geocode_search(query: String) -> Result<Vec<GeocodeHit>, String> {
    let q = query.trim().to_string();
    if q.is_empty() {
        return Ok(Vec::new());
    }
    let url = format!(
        "https://nominatim.openstreetmap.org/search?format=jsonv2&limit=5&q={}",
        url_encode(&q)
    );
    let q_lower = q.to_lowercase();
    let res = tauri::async_runtime::spawn_blocking(move || fetch_nominatim_json(&url))
        .await
        .map_err(|e| format!("Stedsøk avbrutt: {e}"))?;

    if let Ok(json) = res {
        if let Ok(items) = serde_json::from_str::<Vec<NominatimSearchItem>>(&json) {
            let hits: Vec<GeocodeHit> = items
                .into_iter()
                .filter_map(|it| {
                    let lat = it.lat.parse::<f64>().ok()?;
                    let lon = it.lon.parse::<f64>().ok()?;
                    if !lat.is_finite() || !lon.is_finite() {
                        return None;
                    }
                    Some(GeocodeHit {
                        display_name: it.display_name,
                        lat,
                        lon,
                        offline: false,
                    })
                })
                .collect();
            if !hits.is_empty() {
                return Ok(hits);
            }
        }
    }

    // Offline fallback på kjente byer og reisemål
    let offline_hits: Vec<GeocodeHit> = OFFLINE_PLACES
        .iter()
        .filter(|(name, _, _)| name.to_lowercase().contains(&q_lower))
        .map(|&(name, lat, lon)| GeocodeHit {
            display_name: name.to_string(),
            lat,
            lon,
            offline: true,
        })
        .collect();
    Ok(offline_hits)
}

#[tauri::command]
pub async fn map_reverse_geocode(lat: f64, lon: f64) -> Result<GeocodeHit, String> {
    if !lat.is_finite() || !lon.is_finite() || !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return Err("Ugyldige GPS-koordinater.".into());
    }
    let url = format!(
        "https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat={lat:.6}&lon={lon:.6}"
    );
    let res = tauri::async_runtime::spawn_blocking(move || fetch_nominatim_json(&url))
        .await
        .map_err(|e| format!("Stedsoppslag avbrutt: {e}"))?;

    if let Ok(json) = res {
        if let Ok(resp) = serde_json::from_str::<NominatimReverseResp>(&json) {
            if let Some(name) = resp.display_name.filter(|s| !s.trim().is_empty()) {
                return Ok(GeocodeHit {
                    display_name: name,
                    lat,
                    lon,
                    offline: false,
                });
            }
        }
    }
    Ok(nearest_offline_place(lat, lon))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_gpx_track_and_iso8601_timestamps() {
        let gpx = r#"<?xml version="1.0" encoding="UTF-8"?>
        <gpx version="1.1">
          <trk><trkseg>
            <trkpt lat="59.9139" lon="10.7522"><time>2026-07-08T10:00:00Z</time></trkpt>
            <trkpt lat="59.9239" lon="10.7622"><time>2026-07-08T10:10:00Z</time></trkpt>
          </trkseg></trk>
        </gpx>"#;

        let pts = parse_gpx_points(gpx);
        assert_eq!(pts.len(), 2);
        assert!((pts[0].lat - 59.9139).abs() < 1e-4);
        assert_eq!(pts[1].timestamp.unwrap() - pts[0].timestamp.unwrap(), 600);
    }

    #[test]
    fn interpolates_photo_coordinates_by_capture_time() {
        let t0 = parse_iso8601_utc("2026-07-08T10:00:00Z").unwrap();
        let t1 = t0 + 600;
        let track = vec![(t0, 60.0, 10.0), (t1, 61.0, 12.0)];

        let mid = match_time_to_track(&track, t0 + 300, 1800).expect("mid match");
        assert!((mid.0 - 60.5).abs() < 1e-6);
        assert!((mid.1 - 11.0).abs() < 1e-6);
    }

    #[test]
    fn rejects_photos_outside_max_gap() {
        let t0 = parse_iso8601_utc("2026-07-08T10:00:00Z").unwrap();
        let track = vec![(t0, 60.0, 10.0)];
        assert!(match_time_to_track(&track, t0 + 7200, 1800).is_none());
        assert!(match_time_to_track(&track, t0 + 60, 1800).is_some());
    }

    #[test]
    fn url_encodes_query_safely() {
        assert_eq!(url_encode("Lofoten, Norge"), "Lofoten%2C%20Norge");
        assert_eq!(url_encode("Ålesund"), "%C3%85lesund");
    }

    #[test]
    fn offline_nearest_city_fallback_works() {
        let hit = nearest_offline_place(59.92, 10.76);
        assert!(hit.display_name.contains("Oslo"));
        assert!(hit.offline);
    }
}
