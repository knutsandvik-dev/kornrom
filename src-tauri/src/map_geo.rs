//! GPS-EXIF-uttrekk, SQLite-migrering V7 og kommandoer for Kart-modulen.

use std::fs::File;
use std::io::BufReader;
use std::path::Path;

use rayon::prelude::*;
use rusqlite::params;
use serde::Serialize;
use tauri::State;

use crate::library::{db, LibraryState};

pub fn migrate_v7(conn: &rusqlite::Connection) -> rusqlite::Result<()> {
    let mut stmt = conn.prepare("PRAGMA table_info(files)")?;
    let cols: Vec<String> = stmt
        .query_map([], |r| r.get::<_, String>(1))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let has_lat = cols.iter().any(|c| c == "gps_lat");
    let has_lon = cols.iter().any(|c| c == "gps_lon");
    drop(stmt);

    let tx = conn.unchecked_transaction()?;
    if !has_lat {
        tx.execute_batch("ALTER TABLE files ADD COLUMN gps_lat REAL;")?;
    }
    if !has_lon {
        tx.execute_batch("ALTER TABLE files ADD COLUMN gps_lon REAL;")?;
    }
    tx.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_files_gps ON files(gps_lat, gps_lon) WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL;
         PRAGMA user_version = 7;",
    )?;
    tx.commit()?;
    Ok(())
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapPhotoPoint {
    pub id: i64,
    pub file_name: String,
    pub lat: f64,
    pub lon: f64,
    pub captured_at: Option<i64>,
    pub rating: i64,
    pub camera: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapStats {
    pub total_files: i64,
    pub geotagged_files: i64,
    pub missing_files: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MapScanResult {
    pub scanned: usize,
    pub found: usize,
    pub geotagged_total: i64,
    pub remaining: i64,
}

fn dms_to_decimal(deg: f64, min: f64, sec: f64, ref_char: char) -> Option<f64> {
    if !deg.is_finite() || !min.is_finite() || !sec.is_finite() {
        return None;
    }
    let sign = match ref_char.to_ascii_uppercase() {
        'S' | 'W' => -1.0,
        'N' | 'E' => 1.0,
        _ => return None,
    };
    let val = sign * (deg + min / 60.0 + sec / 3600.0);
    if !val.is_finite() {
        return None;
    }
    Some(val)
}

fn validate_lat_lon(lat: f64, lon: f64) -> Result<(f64, f64), String> {
    if !lat.is_finite() || !lon.is_finite() {
        return Err("Ugyldige GPS-koordinater.".into());
    }
    if !(-90.0..=90.0).contains(&lat) || !(-180.0..=180.0).contains(&lon) {
        return Err("Breddegrad må være -90…90 og lengdegrad -180…180.".into());
    }
    Ok((lat, lon))
}

fn rational_pair_to_dms(field: &exif::Field) -> Option<(f64, f64, f64)> {
    match &field.value {
        exif::Value::Rational(vals) if vals.len() >= 3 => {
            let to_f = |r: &exif::Rational| -> Option<f64> {
                if r.denom == 0 {
                    None
                } else {
                    Some(r.num as f64 / r.denom as f64)
                }
            };
            Some((to_f(&vals[0])?, to_f(&vals[1])?, to_f(&vals[2])?))
        }
        _ => None,
    }
}

fn ascii_first_char(field: &exif::Field) -> Option<char> {
    match &field.value {
        exif::Value::Ascii(vals) => {
            let s = String::from_utf8_lossy(vals.first()?).trim_matches('\0').trim().to_string();
            s.chars().next()
        }
        _ => None,
    }
}

pub fn parse_exif_gps(data: &exif::Exif) -> Option<(f64, f64)> {
    let lat_f = data.get_field(exif::Tag::GPSLatitude, exif::In::PRIMARY)?;
    let lat_ref_f = data.get_field(exif::Tag::GPSLatitudeRef, exif::In::PRIMARY)?;
    let lon_f = data.get_field(exif::Tag::GPSLongitude, exif::In::PRIMARY)?;
    let lon_ref_f = data.get_field(exif::Tag::GPSLongitudeRef, exif::In::PRIMARY)?;

    let (ld, lm, ls) = rational_pair_to_dms(lat_f)?;
    let (od, om, os) = rational_pair_to_dms(lon_f)?;
    let lat = dms_to_decimal(ld, lm, ls, ascii_first_char(lat_ref_f)?)?;
    let lon = dms_to_decimal(od, om, os, ascii_first_char(lon_ref_f)?)?;
    let (lat, lon) = validate_lat_lon(lat, lon).ok()?;
    // Hopp over (0, 0) «Null Island» fra defekte kamera-tagger
    if lat.abs() < 1e-6 && lon.abs() < 1e-6 {
        return None;
    }
    Some((lat, lon))
}

pub fn read_gps_from_path(path: &Path) -> Option<(f64, f64)> {
    let file = File::open(path).ok()?;
    let mut reader = BufReader::new(file);
    let data = exif::Reader::new().read_from_container(&mut reader).ok()?;
    parse_exif_gps(&data)
}

fn query_stats(conn: &rusqlite::Connection) -> Result<MapStats, String> {
    let total_files: i64 = conn
        .query_row("SELECT COUNT(*) FROM files", [], |r| r.get(0))
        .map_err(|e| e.to_string())?;
    let geotagged_files: i64 = conn
        .query_row(
            "SELECT COUNT(*) FROM files WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL",
            [],
            |r| r.get(0),
        )
        .map_err(|e| e.to_string())?;
    Ok(MapStats {
        total_files,
        geotagged_files,
        missing_files: (total_files - geotagged_files).max(0),
    })
}

#[tauri::command]
pub async fn map_stats(library: State<'_, LibraryState>) -> Result<MapStats, String> {
    let conn = library.lock_db();
    query_stats(&conn)
}

#[tauri::command]
pub async fn map_list_points(
    library: State<'_, LibraryState>,
) -> Result<Vec<MapPhotoPoint>, String> {
    let conn = library.lock_db();
    let mut stmt = conn
        .prepare(
            "SELECT id, file_name, gps_lat, gps_lon, captured_at, rating, camera
             FROM files
             WHERE gps_lat IS NOT NULL AND gps_lon IS NOT NULL
             ORDER BY COALESCE(captured_at, mtime) DESC
             LIMIT 20000",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok(MapPhotoPoint {
                id: r.get(0)?,
                file_name: r.get(1)?,
                lat: r.get(2)?,
                lon: r.get(3)?,
                captured_at: r.get(4)?,
                rating: r.get(5)?,
                camera: r.get(6)?,
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn map_scan_exif_gps(
    library: State<'_, LibraryState>,
    limit: Option<usize>,
) -> Result<MapScanResult, String> {
    let batch_limit = limit.unwrap_or(600).clamp(1, 5000);
    let targets: Vec<(i64, std::path::PathBuf)> = {
        let conn = library.lock_db();
        let mut stmt = conn
            .prepare(
                "SELECT f.id, r.path, f.rel_path
                 FROM files f
                 JOIN library_roots r ON r.id = f.root_id
                 WHERE f.gps_lat IS NULL
                 LIMIT ?1",
            )
            .map_err(|e| e.to_string())?;
        let mut out = Vec::new();
        let rows = stmt
            .query_map([batch_limit as i64], |r| {
                let id: i64 = r.get(0)?;
                let root: String = r.get(1)?;
                let rel: String = r.get(2)?;
                Ok((id, root, rel))
            })
            .map_err(|e| e.to_string())?;
        for row in rows {
            let (id, root, rel) = row.map_err(|e| e.to_string())?;
            let path = db::join_rel(Path::new(&root), &rel);
            out.push((id, path));
        }
        out
    };

    let scanned = targets.len();
    let hits: Vec<(i64, f64, f64)> = tauri::async_runtime::spawn_blocking(move || {
        targets
            .into_par_iter()
            .filter_map(|(id, path)| read_gps_from_path(&path).map(|(lat, lon)| (id, lat, lon)))
            .collect()
    })
    .await
    .map_err(|e| format!("GPS-skanning avbrutt: {e}"))?;

    let found = hits.len();
    let conn = library.lock_db();
    if !hits.is_empty() {
        let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
        {
            let mut stmt = tx
                .prepare("UPDATE files SET gps_lat = ?2, gps_lon = ?3 WHERE id = ?1")
                .map_err(|e| e.to_string())?;
            for (id, lat, lon) in hits {
                stmt.execute(params![id, lat, lon]).map_err(|e| e.to_string())?;
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
    }
    let stats = query_stats(&conn)?;
    Ok(MapScanResult {
        scanned,
        found,
        geotagged_total: stats.geotagged_files,
        remaining: stats.missing_files,
    })
}

#[tauri::command]
pub async fn set_file_gps(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
    lat: f64,
    lon: f64,
) -> Result<usize, String> {
    let (lat, lon) = validate_lat_lon(lat, lon)?;
    if file_ids.is_empty() {
        return Ok(0);
    }
    let conn = library.lock_db();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut updated = 0usize;
    {
        let mut stmt = tx
            .prepare("UPDATE files SET gps_lat = ?2, gps_lon = ?3 WHERE id = ?1")
            .map_err(|e| e.to_string())?;
        for id in file_ids {
            updated += stmt.execute(params![id, lat, lon]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(updated)
}

#[tauri::command]
pub async fn clear_file_gps(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
) -> Result<usize, String> {
    if file_ids.is_empty() {
        return Ok(0);
    }
    let conn = library.lock_db();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut updated = 0usize;
    {
        let mut stmt = tx
            .prepare("UPDATE files SET gps_lat = NULL, gps_lon = NULL WHERE id = ?1")
            .map_err(|e| e.to_string())?;
        for id in file_ids {
            updated += stmt.execute([id]).map_err(|e| e.to_string())?;
        }
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(updated)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_dms_to_decimal_degrees() {
        // Oslo: ~59.9139° N, 10.7522° E
        let lat = dms_to_decimal(59.0, 54.0, 50.04, 'N').unwrap();
        let lon = dms_to_decimal(10.0, 45.0, 7.92, 'E').unwrap();
        assert!((lat - 59.9139).abs() < 1e-4);
        assert!((lon - 10.7522).abs() < 1e-4);

        let south = dms_to_decimal(33.0, 52.0, 0.0, 'S').unwrap();
        let west = dms_to_decimal(118.0, 14.0, 0.0, 'W').unwrap();
        assert!(south < 0.0);
        assert!(west < 0.0);
        assert!(dms_to_decimal(10.0, 0.0, 0.0, 'X').is_none());
    }

    #[test]
    fn validates_lat_lon_bounds() {
        assert!(validate_lat_lon(59.9, 10.7).is_ok());
        assert!(validate_lat_lon(-90.0, 180.0).is_ok());
        assert!(validate_lat_lon(91.0, 10.0).is_err());
        assert!(validate_lat_lon(10.0, -181.0).is_err());
        assert!(validate_lat_lon(f64::NAN, 10.0).is_err());
    }
}
