//! Lokal AI-ansiktsdeteksjon (ren Rust Haar-kaskade + integralbilde) og
//! lokal likhetsgjenkjenning (64-dim belysningsnormalisert deskriptor + kosinuslikhet).
//! Ingen nettverkskall uten at brukeren eksplisitt ber om nedlasting av åpen OpenCV-XML-modell.

use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::Duration;

use image::GrayImage;

pub const HAAR_MODEL_FILE: &str = "haarcascade_frontalface_default.xml";
pub const HAAR_MODEL_URL: &str =
    "https://raw.githubusercontent.com/opencv/opencv/4.10.0/data/haarcascades/haarcascade_frontalface_default.xml";
const MIN_MODEL_BYTES: usize = 128;
const MAX_MODEL_BYTES: u64 = 2 * 1024 * 1024;
const MAX_DETECT_DIM: u32 = 900;

#[derive(Debug, Clone)]
struct HaarRect {
    x: i32,
    y: i32,
    w: i32,
    h: i32,
    weight: f32,
}

#[derive(Debug, Clone)]
struct HaarFeature {
    rects: Vec<HaarRect>,
}

#[derive(Debug, Clone)]
struct WeakClassifier {
    feature_idx: usize,
    threshold: f32,
    left_val: f32,
    right_val: f32,
}

#[derive(Debug, Clone)]
struct HaarStage {
    threshold: f32,
    weak: Vec<WeakClassifier>,
}

#[derive(Debug, Clone)]
pub struct HaarCascade {
    pub width: i32,
    pub height: i32,
    features: Vec<HaarFeature>,
    stages: Vec<HaarStage>,
}

#[derive(Debug, Clone)]
pub struct DetectedFace {
    /// Normalisert sentrum (0..1) iht. MWG-RS.
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub confidence: f64,
    pub descriptor: Vec<f32>,
    /// Valgfrie 5 ansiktspunkter (normalisert 0..1): [h.øye, v.øye, nese, h.munn, v.munn].
    pub landmarks: Option<[[f32; 2]; 5]>,
    /// Skarphetsmål (Laplacian-varians). Brukes kun i minne for filtrering av uklare treff.
    pub sharpness: f32,
}

fn validate_model_url(url: &str) -> Result<(), String> {
    if url != HAAR_MODEL_URL {
        return Err("Ukjent modell-URL avvist.".into());
    }
    Ok(())
}

pub fn validate_haar_xml(xml: &str) -> Result<(), String> {
    let trimmed = xml.trim();
    if trimmed.len() < MIN_MODEL_BYTES || xml.len() as u64 > MAX_MODEL_BYTES {
        return Err("Ugyldig størrelse på OpenCV Haar-kaskade XML.".into());
    }
    let Some(open_idx) = trimmed.find("<opencv_storage") else {
        return Err("Nedlastet fil mangler <opencv_storage>-rot.".into());
    };
    let after_open = open_idx + "<opencv_storage".len();
    if !matches!(
        trimmed.as_bytes().get(after_open).copied(),
        Some(b'>') | Some(b' ') | Some(b'\t') | Some(b'\r') | Some(b'\n')
    ) {
        return Err("Ugyldig <opencv_storage>-tagg i Haar-kaskade.".into());
    }
    let Some(close_idx) = trimmed.rfind("</opencv_storage>") else {
        return Err(" trunkert OpenCV Haar-kaskade (mangler </opencv_storage>).".trim().into());
    };
    if open_idx >= close_idx || !trimmed.contains("BOOST") {
        return Err("Nedlastet fil er ikke en gyldig OpenCV Haar-kaskade.".into());
    }
    Ok(())
}

pub fn haar_model_path(models_dir: &Path) -> PathBuf {
    models_dir.join(HAAR_MODEL_FILE)
}

pub fn download_haar_model(models_dir: &Path) -> Result<PathBuf, String> {
    validate_model_url(HAAR_MODEL_URL)?;
    fs::create_dir_all(models_dir).map_err(|e| format!("Kunne ikke opprette modellmappe: {e}"))?;

    let downloaded = crate::net::https_get_bytes(
        HAAR_MODEL_URL,
        &[("User-Agent", "Skimre")],
        Duration::from_secs(30),
        3,
        MAX_MODEL_BYTES,
    )
    .map_err(|e| format!("Nedlasting av lokal ansiktsmodell feilet: {e}"))?;
    if downloaded.len() < MIN_MODEL_BYTES || downloaded.len() as u64 > MAX_MODEL_BYTES {
        return Err("Modellfilen har ugyldig størrelse (må være mellom 128 B og 2 MB).".into());
    }
    let text = String::from_utf8(downloaded).map_err(|e| format!("Ugyldig UTF-8 i modellfil: {e}"))?;
    validate_haar_xml(&text)?;
    // Verifiser at parseren forstår modellen før den lagres.
    let _ = HaarCascade::parse_xml(&text)?;

    let target = haar_model_path(models_dir);
    let tmp = models_dir.join(format!("{HAAR_MODEL_FILE}.tmp"));
    let write_res = (|| -> std::io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
        fs::rename(&tmp, &target)?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Kunne ikke lagre modellfil: {e}"));
    }
    Ok(target)
}

fn tag_value<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let open = format!("<{tag}>");
    let close = format!("</{tag}>");
    let s = xml.find(&open)? + open.len();
    let e = xml[s..].find(&close)?;
    Some(xml[s..s + e].trim())
}

fn collect_underscore_blocks(xml: &str) -> Vec<&str> {
    let mut out = Vec::new();
    let mut cursor = 0;
    while let Some(rel) = xml[cursor..].find("<_>") {
        let start = cursor + rel + 3;
        let mut depth = 1usize;
        let mut scan = start;
        let mut end_pos = None;
        while scan < xml.len() && depth > 0 {
            let next_open = xml[scan..].find("<_>").map(|i| scan + i);
            let next_close = xml[scan..].find("</_>").map(|i| scan + i);
            match (next_open, next_close) {
                (Some(o), Some(c)) if o < c => {
                    depth += 1;
                    scan = o + 3;
                }
                (_, Some(c)) => {
                    depth -= 1;
                    if depth == 0 {
                        end_pos = Some(c);
                    }
                    scan = c + 4;
                }
                _ => break,
            }
        }
        if let Some(end) = end_pos {
            out.push(&xml[start..end]);
            cursor = end + 4;
        } else {
            break;
        }
    }
    out
}

impl HaarCascade {
    pub fn load_from_path(path: &Path) -> Result<Self, String> {
        let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese modellfil: {e}"))?;
        if (meta.len() as usize) < MIN_MODEL_BYTES || meta.len() > MAX_MODEL_BYTES {
            return Err("Modellfilen har ugyldig størrelse.".into());
        }
        let xml = fs::read_to_string(path).map_err(|e| format!("Kunne ikke lese modellfil: {e}"))?;
        Self::parse_xml(&xml)
    }

    pub fn parse_xml(xml: &str) -> Result<Self, String> {
        validate_haar_xml(xml)?;
        let width: i32 = tag_value(xml, "width")
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| "Mangler <width> i Haar-kaskade.".to_string())?;
        let height: i32 = tag_value(xml, "height")
            .and_then(|s| s.parse().ok())
            .ok_or_else(|| "Mangler <height> i Haar-kaskade.".to_string())?;
        if width <= 0 || height <= 0 || width > 128 || height > 128 {
            return Err("Ugyldig vindustørrelse i Haar-kaskade.".into());
        }

        let feat_sec = tag_value(xml, "features")
            .ok_or_else(|| "Mangler <features> i Haar-kaskade.".to_string())?;
        let mut features = Vec::new();
        for fblk in collect_underscore_blocks(feat_sec) {
            let rects_sec = tag_value(fblk, "rects").unwrap_or("");
            let mut rects = Vec::new();
            for rblk in collect_underscore_blocks(rects_sec) {
                let parts: Vec<&str> = rblk.split_whitespace().collect();
                if parts.len() >= 5 {
                    if let (Ok(x), Ok(y), Ok(w), Ok(h), Ok(weight)) = (
                        parts[0].parse::<i32>(),
                        parts[1].parse::<i32>(),
                        parts[2].parse::<i32>(),
                        parts[3].parse::<i32>(),
                        parts[4].parse::<f32>(),
                    ) {
                        rects.push(HaarRect { x, y, w, h, weight });
                    }
                }
            }
            features.push(HaarFeature { rects });
        }

        let stages_sec = tag_value(xml, "stages")
            .ok_or_else(|| "Mangler <stages> i Haar-kaskade.".to_string())?;
        let mut stages = Vec::new();
        for sblk in collect_underscore_blocks(stages_sec) {
            let threshold: f32 = match tag_value(sblk, "stageThreshold").and_then(|s| s.parse().ok()) {
                Some(t) => t,
                None => continue,
            };
            let weak_sec = tag_value(sblk, "weakClassifiers").unwrap_or("");
            let mut weak = Vec::new();
            for wblk in collect_underscore_blocks(weak_sec) {
                let Some(nodes_str) = tag_value(wblk, "internalNodes") else { continue };
                let Some(leaves_str) = tag_value(wblk, "leafValues") else { continue };
                let nparts: Vec<&str> = nodes_str.split_whitespace().collect();
                let lparts: Vec<&str> = leaves_str.split_whitespace().collect();
                if nparts.len() < 4 || lparts.len() < 2 {
                    continue;
                }
                let (Ok(feature_idx), Ok(w_thr), Ok(left_val), Ok(right_val)) = (
                    nparts[2].parse::<usize>(),
                    nparts[3].parse::<f32>(),
                    lparts[0].parse::<f32>(),
                    lparts[1].parse::<f32>(),
                ) else {
                    continue;
                };
                if feature_idx >= features.len() {
                    continue;
                }
                weak.push(WeakClassifier {
                    feature_idx,
                    threshold: w_thr,
                    left_val,
                    right_val,
                });
            }
            if !weak.is_empty() {
                stages.push(HaarStage { threshold, weak });
            }
        }

        if features.is_empty() || stages.is_empty() {
            return Err("Haar-kaskaden inneholder ingen gyldige stadier.".into());
        }
        Ok(Self {
            width,
            height,
            features,
            stages,
        })
    }

    pub fn detect(&self, gray: &GrayImage) -> Vec<DetectedFace> {
        let orig_w = gray.width();
        let orig_h = gray.height();
        if orig_w < 32 || orig_h < 32 {
            return Vec::new();
        }

        // Skaler ned for rask deteksjon på alle plattformer.
        let max_side = orig_w.max(orig_h);
        let work = if max_side > MAX_DETECT_DIM {
            let ratio = MAX_DETECT_DIM as f32 / max_side as f32;
            let nw = (orig_w as f32 * ratio).round().max(32.0) as u32;
            let nh = (orig_h as f32 * ratio).round().max(32.0) as u32;
            image::imageops::resize(gray, nw, nh, image::imageops::FilterType::Triangle)
        } else {
            gray.clone()
        };

        let w = work.width() as usize;
        let h = work.height() as usize;
        let stride = w + 1;
        let (sat, sqsat) = build_integral_images(&work);

        let mut raw_hits: Vec<(f32, f32, f32, f32, f32)> = Vec::new();
        let min_win = 24.0_f32.max(self.width.min(self.height) as f32);
        let max_win = (w.min(h) as f32) * 0.94;
        let mut scale = min_win / self.width as f32;

        while (self.width as f32 * scale) <= max_win && (self.height as f32 * scale) <= max_win {
            let win_w = (self.width as f32 * scale).round() as usize;
            let win_h = (self.height as f32 * scale).round() as usize;
            if win_w <= 4 || win_h <= 4 || win_w >= w || win_h >= h {
                break;
            }
            // Precompute exact scaled rectangles & zero-mean compensated weight per scale.
            let scaled_feats: Vec<Vec<(usize, usize, usize, usize, f32)>> = self
                .features
                .iter()
                .map(|feat| {
                    let mut v: Vec<(usize, usize, usize, usize, f32)> = feat
                        .rects
                        .iter()
                        .map(|r| {
                            let rx = (r.x as f32 * scale).round() as usize;
                            let ry = (r.y as f32 * scale).round() as usize;
                            let rw = (r.w as f32 * scale).round().max(1.0) as usize;
                            let rh = (r.h as f32 * scale).round().max(1.0) as usize;
                            (rx, ry, rw, rh, r.weight)
                        })
                        .collect();
                    // Compensate rect[0] weight so scaled sum(area * weight) == 0 (matches OpenCV).
                    if v.len() >= 2 {
                        let sum_rest: f32 = v[1..].iter().map(|r| (r.2 * r.3) as f32 * r.4).sum();
                        let a0 = (v[0].2 * v[0].3) as f32;
                        if a0 > 0.0 {
                            v[0].4 = -sum_rest / a0;
                        }
                    }
                    v
                })
                .collect();

            let step = ((win_w as f32) * 0.05).round().max(2.0) as usize;
            // OpenCV computes variance on the inner (win_w - 2) × (win_h - 2) window.
            let vw = win_w - 2;
            let vh = win_h - 2;
            let area = (vw * vh) as f64;
            let inv_area = 1.0 / area;
            let mut y = 0usize;
            while y + win_h < h {
                let mut x = 0usize;
                while x + win_w < w {
                    let sum = rect_sum_u64(&sat, stride, x + 1, y + 1, vw, vh) as f64;
                    let sqsum = rect_sum_f64(&sqsat, stride, x + 1, y + 1, vw, vh);
                    let mean = sum * inv_area;
                    let var = (sqsum * inv_area) - mean * mean;
                    if var > 40.0 {
                        let std_dev = var.sqrt() as f32;
                        let norm = (area as f32) * std_dev;
                        if let Some(margin) = self.eval_window_scaled(&sat, stride, x, y, &scaled_feats, norm) {
                            raw_hits.push((x as f32, y as f32, win_w as f32, win_h as f32, margin));
                        }
                    }
                    x += step;
                }
                y += step;
            }
            scale *= 1.09;
        }

        let grouped = group_detections(&raw_hits, 3);
        grouped
            .into_iter()
            .map(|(x, y, bw, bh, score)| {
                let cx = ((x + bw * 0.5) / w as f32).clamp(0.0, 1.0) as f64;
                let cy = ((y + bh * 0.5) / h as f32).clamp(0.0, 1.0) as f64;
                let nw = (bw / w as f32).clamp(0.02, 1.0) as f64;
                let nh = (bh / h as f32).clamp(0.02, 1.0) as f64;
                let descriptor = compute_face_descriptor(gray, cx, cy, nw, nh);
                DetectedFace {
                    x: cx,
                    y: cy,
                    w: nw,
                    h: nh,
                    confidence: (score as f64).clamp(0.1, 0.99),
                    descriptor,
                    landmarks: None,
                    sharpness: 0.0,
                }
            })
            .collect()
    }

    #[inline]
    fn eval_window_scaled(
        &self,
        sat: &[u64],
        stride: usize,
        ox: usize,
        oy: usize,
        scaled_feats: &[Vec<(usize, usize, usize, usize, f32)>],
        norm: f32,
    ) -> Option<f32> {
        let mut total_margin = 0.0_f32;
        for stage in &self.stages {
            let mut sum = 0.0_f32;
            for wc in &stage.weak {
                let mut fsum = 0.0_f32;
                for &(rx, ry, rw, rh, weight) in &scaled_feats[wc.feature_idx] {
                    fsum += rect_sum_u64(sat, stride, ox + rx, oy + ry, rw, rh) as f32 * weight;
                }
                if fsum < wc.threshold * norm {
                    sum += wc.left_val;
                } else {
                    sum += wc.right_val;
                }
            }
            if sum < stage.threshold {
                return None;
            }
            total_margin += sum - stage.threshold;
        }
        let conf = 0.5 + (total_margin / (self.stages.len() as f32 * 4.0)).clamp(0.0, 0.48);
        Some(conf)
    }
}

fn build_integral_images(gray: &GrayImage) -> (Vec<u64>, Vec<f64>) {
    let w = gray.width() as usize;
    let h = gray.height() as usize;
    let stride = w + 1;
    let mut sat = vec![0u64; (w + 1) * (h + 1)];
    let mut sqsat = vec![0f64; (w + 1) * (h + 1)];
    for y in 0..h {
        let mut row_sum = 0u64;
        let mut row_sq = 0f64;
        let row_off = (y + 1) * stride;
        let prev_off = y * stride;
        for x in 0..w {
            let v = gray.get_pixel(x as u32, y as u32)[0] as u64;
            row_sum += v;
            row_sq += (v * v) as f64;
            sat[row_off + x + 1] = sat[prev_off + x + 1] + row_sum;
            sqsat[row_off + x + 1] = sqsat[prev_off + x + 1] + row_sq;
        }
    }
    (sat, sqsat)
}

#[inline]
fn rect_sum_u64(sat: &[u64], stride: usize, x: usize, y: usize, w: usize, h: usize) -> u64 {
    let x1 = x + w;
    let y1 = y + h;
    sat[y1 * stride + x1] + sat[y * stride + x] - sat[y * stride + x1] - sat[y1 * stride + x]
}

#[inline]
fn rect_sum_f64(sat: &[f64], stride: usize, x: usize, y: usize, w: usize, h: usize) -> f64 {
    let x1 = x + w;
    let y1 = y + h;
    sat[y1 * stride + x1] + sat[y * stride + x] - sat[y * stride + x1] - sat[y1 * stride + x]
}

fn iou(a: &(f32, f32, f32, f32, f32), b: &(f32, f32, f32, f32, f32)) -> f32 {
    let ax1 = a.0 + a.2;
    let ay1 = a.1 + a.3;
    let bx1 = b.0 + b.2;
    let by1 = b.1 + b.3;
    let ix0 = a.0.max(b.0);
    let iy0 = a.1.max(b.1);
    let ix1 = ax1.min(bx1);
    let iy1 = ay1.min(by1);
    let iw = (ix1 - ix0).max(0.0);
    let ih = (iy1 - iy0).max(0.0);
    let inter = iw * ih;
    let union = a.2 * a.3 + b.2 * b.3 - inter;
    if union <= 0.0 {
        0.0
    } else {
        inter / union
    }
}

fn group_detections(hits: &[(f32, f32, f32, f32, f32)], min_neighbors: usize) -> Vec<(f32, f32, f32, f32, f32)> {
    let mut used = vec![false; hits.len()];
    let mut groups: Vec<(f32, f32, f32, f32, f32)> = Vec::new();
    for i in 0..hits.len() {
        if used[i] {
            continue;
        }
        used[i] = true;
        let mut sx = hits[i].0;
        let mut sy = hits[i].1;
        let mut sw = hits[i].2;
        let mut sh = hits[i].3;
        let mut max_conf = hits[i].4;
        let mut count = 1usize;
        for j in (i + 1)..hits.len() {
            if used[j] {
                continue;
            }
            if iou(&hits[i], &hits[j]) >= 0.30 {
                used[j] = true;
                sx += hits[j].0;
                sy += hits[j].1;
                sw += hits[j].2;
                sh += hits[j].3;
                max_conf = max_conf.max(hits[j].4);
                count += 1;
            }
        }
        if count >= min_neighbors {
            let n = count as f32;
            groups.push((sx / n, sy / n, sw / n, sh / n, max_conf));
        }
    }
    groups.sort_by(|a, b| b.4.partial_cmp(&a.4).unwrap_or(std::cmp::Ordering::Equal));
    groups
}

/// Beregner en kompakt, belysningsnormalisert 64-dim deskriptor (8×8 z-score + L2-norm).
pub fn compute_face_descriptor(gray: &GrayImage, cx: f64, cy: f64, nw: f64, nh: f64) -> Vec<f32> {
    let img_w = gray.width() as f64;
    let img_h = gray.height() as f64;
    if img_w < 8.0 || img_h < 8.0 {
        return Vec::new();
    }
    let x0 = ((cx - nw * 0.5) * img_w).floor().clamp(0.0, img_w - 2.0) as u32;
    let y0 = ((cy - nh * 0.5) * img_h).floor().clamp(0.0, img_h - 2.0) as u32;
    let cw = (nw * img_w).round().max(2.0).min(img_w - x0 as f64) as u32;
    let ch = (nh * img_h).round().max(2.0).min(img_h - y0 as f64) as u32;
    let crop = image::imageops::crop_imm(gray, x0, y0, cw, ch).to_image();
    let small = image::imageops::resize(&crop, 8, 8, image::imageops::FilterType::Triangle);

    let mut vec: Vec<f32> = small.pixels().map(|p| p[0] as f32 / 255.0).collect();
    let mean = vec.iter().sum::<f32>() / vec.len() as f32;
    for v in &mut vec {
        *v -= mean;
    }
    let norm = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
    if norm > 1e-6 {
        for v in &mut vec {
            *v /= norm;
        }
    }
    vec
}

pub fn cosine_similarity(a: &[f32], b: &[f32]) -> f32 {
    if a.len() != b.len() || a.is_empty() {
        return 0.0;
    }
    let mut dot = 0.0_f32;
    let mut na = 0.0_f32;
    let mut nb = 0.0_f32;
    for (x, y) in a.iter().zip(b.iter()) {
        dot += x * y;
        na += x * x;
        nb += y * y;
    }
    let denom = (na * nb).sqrt();
    if denom <= 1e-6 {
        0.0
    } else {
        (dot / denom).clamp(0.0, 1.0)
    }
}

pub fn find_haar_model(models_dir: &Path) -> Option<PathBuf> {
    let default = haar_model_path(models_dir);
    if default.is_file() {
        return Some(default);
    }
    let entries = fs::read_dir(models_dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        if p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("xml"))
        {
            return Some(p);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_opencv_modern_haar_xml() {
        let xml = r#"
        <opencv_storage>
        <cascade>
          <stageType>BOOST</stageType>
          <width>24</width>
          <height>24</height>
          <stages>
            <_>
              <stageThreshold>-0.5</stageThreshold>
              <weakClassifiers>
                <_>
                  <internalNodes>0 -1 0 0.01</internalNodes>
                  <leafValues>-0.8 0.9</leafValues>
                </_>
              </weakClassifiers>
            </_>
          </stages>
          <features>
            <_>
              <rects>
                <_>4 4 16 8 -1.</_>
                <_>4 12 16 8 1.</_>
              </rects>
            </_>
          </features>
        </cascade>
        </opencv_storage>"#;

        let c = HaarCascade::parse_xml(xml).expect("parse haar xml");
        assert_eq!(c.width, 24);
        assert_eq!(c.height, 24);
        assert_eq!(c.features.len(), 1);
        assert_eq!(c.stages.len(), 1);
        assert_eq!(c.features[0].rects.len(), 2);
    }

    #[test]
    fn computes_integral_image_and_nms() {
        let mut img = GrayImage::new(10, 10);
        for p in img.pixels_mut() {
            *p = image::Luma([3u8]);
        }
        let (sat, sqsat) = build_integral_images(&img);
        assert_eq!(rect_sum_u64(&sat, 11, 2, 2, 4, 4), 4 * 4 * 3);
        assert!((rect_sum_f64(&sqsat, 11, 2, 2, 4, 4) - (4 * 4 * 9) as f64).abs() < 1e-6);

        let hits = vec![
            (10.0, 10.0, 40.0, 40.0, 0.7),
            (12.0, 11.0, 40.0, 40.0, 0.85),
            (100.0, 100.0, 30.0, 30.0, 0.6), // enkelttreff filtreres av min_neighbors=2
        ];
        let grouped = group_detections(&hits, 2);
        assert_eq!(grouped.len(), 1);
        assert!((grouped[0].4 - 0.85).abs() < 1e-6);
    }

    #[test]
    fn descriptor_cosine_similarity_ranks_matching_person_first() {
        let mut img_a = GrayImage::new(32, 32);
        let mut img_b = GrayImage::new(32, 32);
        for y in 0..32 {
            for x in 0..32 {
                // img_a: lyst topp, mørk bunn
                img_a.put_pixel(x, y, image::Luma([(if y < 16 { 200 } else { 40 }) as u8]));
                // img_b: motsatt mønster
                img_b.put_pixel(x, y, image::Luma([(if y < 16 { 40 } else { 200 }) as u8]));
            }
        }
        let da = compute_face_descriptor(&img_a, 0.5, 0.5, 1.0, 1.0);
        let db = compute_face_descriptor(&img_b, 0.5, 0.5, 1.0, 1.0);
        assert_eq!(da.len(), 64);
        assert!(cosine_similarity(&da, &da) > 0.99);
        assert!(cosine_similarity(&da, &db) < 0.1);
    }

    #[test]
    fn validates_haar_download_url_allowlist() {
        assert!(validate_model_url(HAAR_MODEL_URL).is_ok());
        assert!(validate_model_url("https://evil.example/model.xml").is_err());
    }

    #[test]
    fn rejects_empty_truncated_oversized_or_non_opencv_haar_xml() {
        assert!(validate_haar_xml("").is_err());
        assert!(validate_haar_xml("<opencv_storage>BOOST</opencv_storage>").is_err()); // below MIN_MODEL_BYTES
        let truncated = format!(
            "<opencv_storage><cascade><stageType>BOOST</stageType>{}",
            " ".repeat(200)
        );
        assert!(validate_haar_xml(&truncated).is_err());
        let wrong_root = format!(
            "<lensdatabase version=\"2\">BOOST{}</lensdatabase>",
            " ".repeat(200)
        );
        assert!(validate_haar_xml(&wrong_root).is_err());
        let oversized = format!(
            "<opencv_storage>BOOST{}</opencv_storage>",
            "a".repeat(MAX_MODEL_BYTES as usize)
        );
        assert!(validate_haar_xml(&oversized).is_err());
    }
}
