//! Utvelgelse (culling): Laplacian skarphetsscore, 64-bit perceptual dHash,
//! duplikatsøk og automatisk burst-/seriegruppering.

use std::path::Path;
use std::time::{SystemTime, UNIX_EPOCH};

use image::{imageops::FilterType, DynamicImage, GrayImage};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use tauri::State;

use crate::faces_onnx::sharpness_laplacian;
use crate::library::{db, LibraryState};

const MAX_BATCH: usize = 2000;

pub const SCHEMA_V10_CULLING: &str = r#"
CREATE TABLE IF NOT EXISTS file_culling (
    file_id    INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
    sharpness  REAL    NOT NULL DEFAULT 0,
    dhash      INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL
);
"#;

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// 64-bit difference hash (dHash): 9×8 gråskala, sammenligner nabopiksler horisontalt.
pub fn compute_dhash(img: &DynamicImage) -> u64 {
    let small: GrayImage = img
        .resize_exact(9, 8, FilterType::Triangle)
        .to_luma8();
    let mut hash = 0u64;
    let mut bit = 0u32;
    for y in 0..8 {
        for x in 0..8 {
            let left = small.get_pixel(x, y)[0];
            let right = small.get_pixel(x + 1, y)[0];
            if left > right {
                hash |= 1u64 << bit;
            }
            bit += 1;
        }
    }
    hash
}

/// Konverterer rå Laplacian-varians til intuitiv skarphetsscore 0–100.
pub fn normalize_sharpness(raw_laplacian: f32) -> f32 {
    if !raw_laplacian.is_finite() || raw_laplacian <= 0.0 {
        return 0.0;
    }
    // Log-skala: ~20 = uskarp, ~150 = ok, ~600 = skarp, ~2000+ = svært skarp.
    let score = (raw_laplacian + 1.0).ln() / (2200.0_f32 + 1.0).ln() * 100.0;
    (score.clamp(0.0, 100.0) * 10.0).round() / 10.0
}

pub fn hamming_u64(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

pub fn analyze_image(img: &DynamicImage) -> (f32, u64) {
    let dhash = compute_dhash(img);
    let max_dim = 512u32;
    let gray = if img.width().max(img.height()) > max_dim {
        img.resize(max_dim, max_dim, FilterType::Triangle).to_luma8()
    } else {
        img.to_luma8()
    };
    let score = normalize_sharpness(sharpness_laplacian(&gray));
    (score, dhash)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CullingScore {
    pub file_id: i64,
    pub sharpness: f32,
    pub dhash_hex: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub file_ids: Vec<i64>,
    pub max_distance: u32,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BurstGroup {
    pub file_ids: Vec<i64>,
    pub span_seconds: i64,
    pub sharpest_id: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CullingAnalysisResult {
    pub scores: Vec<CullingScore>,
    pub duplicates: Vec<DuplicateGroup>,
    pub bursts: Vec<BurstGroup>,
    pub analyzed_now: usize,
}

fn store_score(conn: &Connection, file_id: i64, sharpness: f32, dhash: u64) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO file_culling (file_id, sharpness, dhash, updated_at)
         VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT(file_id) DO UPDATE SET
           sharpness = excluded.sharpness,
           dhash = excluded.dhash,
           updated_at = excluded.updated_at",
        params![file_id, sharpness as f64, dhash as i64, now_unix()],
    )?;
    Ok(())
}

/// Finner duplikatgrupper (connected components innen `max_hamming`).
pub fn group_duplicates(items: &[(i64, u64)], max_hamming: u32) -> Vec<DuplicateGroup> {
    let n = items.len();
    if n < 2 {
        return Vec::new();
    }
    let mut parent: Vec<usize> = (0..n).collect();
    let find = |parent: &mut [usize], mut x: usize| {
        while parent[x] != x {
            parent[x] = parent[parent[x]];
            x = parent[x];
        }
        x
    };
    let mut pair_max = vec![0u32; n];
    for i in 0..n {
        for j in (i + 1)..n {
            let d = hamming_u64(items[i].1, items[j].1);
            if d <= max_hamming {
                let ra = find(&mut parent, i);
                let rb = find(&mut parent, j);
                if ra != rb {
                    parent[rb] = ra;
                    pair_max[ra] = pair_max[ra].max(pair_max[rb]).max(d);
                } else {
                    pair_max[ra] = pair_max[ra].max(d);
                }
            }
        }
    }
    let mut groups: std::collections::HashMap<usize, Vec<i64>> = std::collections::HashMap::new();
    for i in 0..n {
        let r = find(&mut parent, i);
        groups.entry(r).or_default().push(items[i].0);
    }
    let mut out: Vec<DuplicateGroup> = groups
        .into_iter()
        .filter(|(_, ids)| ids.len() >= 2)
        .map(|(r, file_ids)| DuplicateGroup {
            file_ids,
            max_distance: pair_max[r],
        })
        .collect();
    out.sort_by(|a, b| b.file_ids.len().cmp(&a.file_ids.len()));
    out
}

/// Grupperer bilder tatt innen `burst_secs` fra forrige bilde i serien.
pub fn group_bursts(items: &[(i64, i64, f32)], burst_secs: i64) -> Vec<BurstGroup> {
    if items.len() < 2 || burst_secs <= 0 {
        return Vec::new();
    }
    let mut sorted = items.to_vec();
    sorted.sort_by_key(|x| (x.1, x.0));
    let mut out = Vec::new();
    let mut cur: Vec<(i64, i64, f32)> = vec![sorted[0]];
    for &item in &sorted[1..] {
        let prev = *cur.last().unwrap();
        if (item.1 - prev.1).abs() <= burst_secs {
            cur.push(item);
        } else {
            if cur.len() >= 2 {
                let span = cur.last().unwrap().1 - cur.first().unwrap().1;
                let sharpest = cur
                    .iter()
                    .max_by(|a, b| a.2.total_cmp(&b.2))
                    .map(|x| x.0)
                    .unwrap_or(cur[0].0);
                out.push(BurstGroup {
                    file_ids: cur.iter().map(|x| x.0).collect(),
                    span_seconds: span,
                    sharpest_id: sharpest,
                });
            }
            cur = vec![item];
        }
    }
    if cur.len() >= 2 {
        let span = cur.last().unwrap().1 - cur.first().unwrap().1;
        let sharpest = cur
            .iter()
            .max_by(|a, b| a.2.total_cmp(&b.2))
            .map(|x| x.0)
            .unwrap_or(cur[0].0);
        out.push(BurstGroup {
            file_ids: cur.iter().map(|x| x.0).collect(),
            span_seconds: span,
            sharpest_id: sharpest,
        });
    }
    out
}

#[tauri::command]
pub async fn culling_analyze_files(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
    burst_secs: Option<i64>,
    max_hamming: Option<u32>,
) -> Result<CullingAnalysisResult, String> {
    let ids: Vec<i64> = file_ids.into_iter().take(MAX_BATCH).collect();
    if ids.is_empty() {
        return Ok(CullingAnalysisResult {
            scores: Vec::new(),
            duplicates: Vec::new(),
            bursts: Vec::new(),
            analyzed_now: 0,
        });
    }
    let burst_window = burst_secs.unwrap_or(2).clamp(1, 30);
    let hamming_limit = max_hamming.unwrap_or(6).clamp(0, 16);
    let cache_dir = library.cache_dir.clone();

    struct Pending {
        file_id: i64,
        path: std::path::PathBuf,
        size: i64,
        mtime: i64,
        captured_at: Option<i64>,
    }

    let mut cached_scores: Vec<(i64, f32, u64, Option<i64>)> = Vec::new();
    let mut pending: Vec<Pending> = Vec::new();

    {
        let conn = library.lock_db();
        for id in ids {
            let row: Option<(String, String, i64, i64, Option<i64>, Option<f64>, Option<i64>)> = conn
                .query_row(
                    "SELECT r.path, f.rel_path, f.size, f.mtime, f.captured_at, c.sharpness, c.dhash
                     FROM files f
                     JOIN library_roots r ON r.id = f.root_id
                     LEFT JOIN file_culling c ON c.file_id = f.id
                     WHERE f.id = ?1",
                    [id],
                    |r| {
                        Ok((
                            r.get(0)?,
                            r.get(1)?,
                            r.get(2)?,
                            r.get(3)?,
                            r.get(4)?,
                            r.get(5)?,
                            r.get(6)?,
                        ))
                    },
                )
                .optional()
                .map_err(|e| format!("Databasefeil: {e}"))?;
            let Some((root, rel, size, mtime, captured_at, sharp, dhash)) = row else {
                continue;
            };
            if let (Some(s), Some(h)) = (sharp, dhash) {
                cached_scores.push((id, s as f32, h as u64, captured_at));
            } else {
                pending.push(Pending {
                    file_id: id,
                    path: db::join_rel(Path::new(&root), &rel),
                    size,
                    mtime,
                    captured_at,
                });
            }
        }
    }

    let computed = tauri::async_runtime::spawn_blocking(move || {
        use rayon::prelude::*;
        pending
            .into_par_iter()
            .filter_map(|p| {
                let thumb = crate::thumbs::cache_path(&cache_dir, &p.path, p.size, p.mtime);
                let img = if thumb.is_file() {
                    image::open(&thumb).ok()
                } else {
                    image::open(&p.path).ok()
                }?;
                let (sharp, dhash) = analyze_image(&img);
                Some((p.file_id, sharp, dhash, p.captured_at))
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| format!("Culling-analyse avbrutt: {e}"))?;

    let analyzed_now = computed.len();
    if !computed.is_empty() {
        let conn = library.lock_db();
        for &(fid, sharp, dhash, _) in &computed {
            let _ = store_score(&conn, fid, sharp, dhash);
        }
    }

    cached_scores.extend(computed);
    let scores: Vec<CullingScore> = cached_scores
        .iter()
        .map(|&(file_id, sharpness, dhash, _)| CullingScore {
            file_id,
            sharpness,
            dhash_hex: format!("{dhash:016x}"),
        })
        .collect();
    let dup_input: Vec<(i64, u64)> = cached_scores.iter().map(|&(id, _, h, _)| (id, h)).collect();
    let burst_input: Vec<(i64, i64, f32)> = cached_scores
        .iter()
        .filter_map(|&(id, sharp, _, cap)| cap.map(|ts| (id, ts, sharp)))
        .collect();

    Ok(CullingAnalysisResult {
        scores,
        duplicates: group_duplicates(&dup_input, hamming_limit),
        bursts: group_bursts(&burst_input, burst_window),
        analyzed_now,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::{Luma, Rgb, RgbImage};

    #[test]
    fn dhash_and_sharpness_behave_sensibly() {
        let mut grad = RgbImage::new(64, 64);
        let mut sharp = RgbImage::new(64, 64);
        for y in 0..64 {
            for x in 0..64 {
                grad.put_pixel(x, y, Rgb([(x * 4) as u8, (x * 4) as u8, (x * 4) as u8]));
                let v = if ((x / 2) + (y / 2)) % 2 == 0 { 0 } else { 255 };
                sharp.put_pixel(x, y, Rgb([v, v, v]));
            }
        }
        let img_grad = DynamicImage::ImageRgb8(grad);
        let img_sharp = DynamicImage::ImageRgb8(sharp);
        let (s_grad, h_grad) = analyze_image(&img_grad);
        let (s_sharp, h_sharp) = analyze_image(&img_sharp);
        assert!(s_sharp > s_grad);
        assert_eq!(hamming_u64(h_grad, h_grad), 0);
        assert!(hamming_u64(h_grad, h_sharp) > 0);
        let _ = Luma([0u8]);
    }

    #[test]
    fn groups_bursts_and_duplicates() {
        let dups = group_duplicates(&[(1, 0b1010), (2, 0b1011), (3, 0xFFFF_0000)], 2);
        assert_eq!(dups.len(), 1);
        assert_eq!(dups[0].file_ids, vec![1, 2]);

        let bursts = group_bursts(&[(10, 1000, 40.0), (11, 1001, 88.5), (12, 1003, 55.0), (13, 1020, 70.0)], 2);
        assert_eq!(bursts.len(), 1);
        assert_eq!(bursts[0].file_ids, vec![10, 11, 12]);
        assert_eq!(bursts[0].sharpest_id, 11);
    }
}
