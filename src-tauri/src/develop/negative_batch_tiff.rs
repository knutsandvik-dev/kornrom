//! v4.4: Full-resolution 16-bit TIFF, one file per invocation for progress/cancel.
//! No original files are modified. This is still an approximate color transform.
use serde::{Deserialize, Serialize};
use tauri::State;
use image::{ImageBuffer, Rgb, imageops};
use rayon::prelude::*;
use crate::library::{db, LibraryState};
use crate::raw::{self, DecodeOptions, WhiteBalanceMode};
use super::{negative_engine, negative_tiff16};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NegativeBatchItem {
    file_id: i64,
    film_base: [u8; 3],
    #[serde(default)] film_base_linear: Option<[f32; 3]>,
    rgb_midtones: [f32; 3],
    #[serde(default)] exposure: f32,
    #[serde(default = "default_gamma")] gamma: f32,
    #[serde(default)] auto_balance: f32,
    #[serde(default)] quarter_turns: i32,
    #[serde(default)] mirror_x: bool,
    #[serde(default)] mirror_y: bool,
    #[serde(default)] straighten: f32,
    #[serde(default)] crop: Option<CropRect>,
    /// Optional Fase 2 engine selector (`"physics"` runs unified Rust `f32` `negative_engine`).
    #[serde(default)] engine: Option<String>,
    #[serde(default)] unmix_strength: Option<f32>,
    #[serde(default)] stock_unmix_matrix: Option<[f32; 9]>,
    #[serde(default)] channel_balance: Option<f32>,
    #[serde(default)] flat_field: Option<negative_engine::FlatFieldGrid>,
    #[serde(default)] neutral_pair: Option<negative_engine::NeutralPointPair>,
    #[serde(default)] inv_d_log_e: Option<negative_engine::InvDLogECurves>,
    #[serde(default)] locked_anchors: Option<negative_engine::LockedDensityAnchors>,
    #[serde(default)] shades_of_gray_strength: Option<f32>,
    #[serde(default)] color_checker_matrix: Option<[f32; 9]>,
    #[serde(default)] zone_strength: Option<f32>,
    #[serde(default)] zone_grid: Option<String>,
    #[serde(default)] region: Option<[f32; 4]>,
    #[serde(default)] base_source: Option<String>,
    #[serde(default)] decode_space: Option<String>,
    #[serde(default)] output_color: Option<String>,
    #[serde(default)] engine_version: Option<u32>,
}
fn default_gamma() -> f32 { 1.0 }
#[derive(Debug, Deserialize)]
pub struct CropRect { x: f32, y: f32, w: f32, h: f32 }
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NegativeBatchResult {
    pub file_id: i64,
    pub path: Option<String>,
    pub error: Option<String>,
    pub skipped: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
}


fn srgb_to_linear(v: f32) -> f32 {
    let c = v.clamp(0.0, 1.0);
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

fn linear_to_srgb(v: f32) -> f32 {
    let c = v.clamp(0.0, 1.0);
    if c <= 0.0031308 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
}

/// Exact largest aspect-preserving axis-aligned rectangle `(x, y, w, h)` inscribed inside a rotated `sw x sh` image.
/// Matches `computeInscribedRect` in `src/negative/negativeV2.ts` in dimensions so preview and uncropped batch TIFF agree.
/// Returns coordinates centered inside the unexpanded `sw x sh` destination canvas with zero black corners.
pub fn compute_inscribed_rect(sw: u32, sh: u32, angle_deg: f32) -> (u32, u32, u32, u32) {
    if sw == 0 || sh == 0 {
        return (0, 0, sw, sh);
    }
    let abs_deg = if angle_deg.is_finite() { angle_deg.abs() } else { 0.0 };
    if abs_deg <= 1e-6 {
        return (0, 0, sw, sh);
    }
    let theta = abs_deg.to_radians();
    let (s, c) = theta.sin_cos();
    let (s, c) = (s.abs(), c.abs());
    let w = sw as f32;
    let h = sh as f32;
    let k = (w / (w * c + h * s)).min(h / (w * s + h * c));
    let mut cw = (w * k).floor().clamp(1.0, w) as u32;
    let mut ch = (h * k).floor().clamp(1.0, h) as u32;
    if (sw - cw) % 2 != 0 && cw > 1 { cw -= 1; }
    if (sh - ch) % 2 != 0 && ch > 1 { ch -= 1; }
    let x = (sw - cw) / 2;
    let y = (sh - ch) / 2;
    (x, y, cw, ch)
}

/// Rotate a 16-bit RGB image around its center using bilinear sampling without quantizing to 8-bit.
/// When `expand_canvas` is true, output dimensions expand identically to frontend `drawGeometry()`
/// so crop coordinates expressed relative to the expanded canvas match pixel-for-pixel.
fn rotate_rgb16_bilinear(
    src: &ImageBuffer<Rgb<u16>, Vec<u16>>, degrees: f32, expand_canvas: bool,
) -> ImageBuffer<Rgb<u16>, Vec<u16>> {
    let (sw, sh) = src.dimensions();
    if sw == 0 || sh == 0 { return src.clone(); }
    let theta = degrees.to_radians();
    let (sin, cos) = theta.sin_cos();
    let (dst_w, dst_h) = if expand_canvas {
        let ew = (sw as f32 * cos.abs() + sh as f32 * sin.abs()).ceil().max(1.0) as u32;
        let eh = (sw as f32 * sin.abs() + sh as f32 * cos.abs()).ceil().max(1.0) as u32;
        (ew, eh)
    } else {
        (sw, sh)
    };
    let scx = (sw as f32 - 1.0) * 0.5;
    let scy = (sh as f32 - 1.0) * 0.5;
    let dcx = (dst_w as f32 - 1.0) * 0.5;
    let dcy = (dst_h as f32 - 1.0) * 0.5;
    let mut dst_buf = vec![0u16; (dst_w as usize) * (dst_h as usize) * 3];
    let src_raw = src.as_raw();
    let sw_us = sw as usize;
    let max_sx = (sw - 1) as f32;
    let max_sy = (sh - 1) as f32;
    let row_stride = dst_w as usize * 3;
    dst_buf.par_chunks_mut(row_stride).enumerate().for_each(|(y, row)| {
        let dy = y as f32 - dcy;
        let sin_dy = sin * dy + scx;
        let cos_dy = cos * dy + scy;
        for x in 0..dst_w {
            let dx = x as f32 - dcx;
            let sx = cos * dx + sin_dy;
            let sy = -sin * dx + cos_dy;
            if sx < 0.0 || sy < 0.0 || sx > max_sx || sy > max_sy { continue; }
            let x0 = sx.floor() as usize; let y0 = sy.floor() as usize;
            let x1 = (x0 + 1).min(sw_us - 1); let y1 = (y0 + 1).min(sh as usize - 1);
            let fx = sx - x0 as f32; let fy = sy - y0 as f32;
            let ifx = 1.0 - fx; let ify = 1.0 - fy;
            let i00 = (y0 * sw_us + x0) * 3;
            let i10 = (y0 * sw_us + x1) * 3;
            let i01 = (y1 * sw_us + x0) * 3;
            let i11 = (y1 * sw_us + x1) * 3;
            let o = x as usize * 3;
            for c in 0..3 {
                let top = src_raw[i00 + c] as f32 * ifx + src_raw[i10 + c] as f32 * fx;
                let bottom = src_raw[i01 + c] as f32 * ifx + src_raw[i11 + c] as f32 * fx;
                row[o + c] = (top * ify + bottom * fy).round().clamp(0.0, 65535.0) as u16;
            }
        }
    });
    let dst = ImageBuffer::<Rgb<u16>, Vec<u16>>::from_raw(dst_w, dst_h, dst_buf).expect("valid rotated buffer");
    if expand_canvas {
        return dst;
    }
    // No explicit crop: trim black corner triangles using exact maximum inscribed rectangle.
    let (x, y, crop_w, crop_h) = compute_inscribed_rect(sw, sh, degrees);
    imageops::crop_imm(&dst, x, y, crop_w, crop_h).to_image()
}

fn decode_options_for_item(s: &NegativeBatchItem) -> Result<DecodeOptions, String> {
    let white_balance = match s.decode_space.as_deref() {
        None | Some("srgb-cam") => WhiteBalanceMode::Camera,
        Some("raw-neutral") => WhiteBalanceMode::Neutral,
        Some(ds) => return Err(format!("Ugyldig decodeSpace: {ds}")),
    };
    let output_color = match s.output_color.as_deref() {
        None | Some("srgb") => raw::OutputColor::Srgb,
        Some("rec2020") => raw::OutputColor::Rec2020,
        Some(oc) => return Err(format!("Ugyldig outputColor: {oc}")),
    };
    Ok(DecodeOptions {
        white_balance,
        output_color,
        ..DecodeOptions::default()
    })
}

fn process_rgb(input: &[u16], w: u32, h: u32, s: &NegativeBatchItem) -> Result<(u32,u32,Vec<u16>),String> {
    let _ = decode_options_for_item(s)?;
    let _engine_version = s.engine_version;
    let expected = (w as usize).checked_mul(h as usize).and_then(|v| v.checked_mul(3)).ok_or("Image size overflow")?;
    if input.len() != expected { return Err("Invalid RGB buffer".into()); }
    let exp = if s.exposure.is_finite() { s.exposure.clamp(-5.0,5.0) } else {0.0};
    let gamma = if s.gamma.is_finite() { s.gamma.clamp(0.1,5.0) } else {1.0};
    let balance = if s.auto_balance.is_finite() { (s.auto_balance/100.0).clamp(0.0,1.0) } else {0.0};
    // Prefer full-precision linear film_base_linear when provided; otherwise linearize 8-bit sRGB film_base.
    let base = match s.film_base_linear {
        Some(bl) if bl.iter().all(|v| v.is_finite() && *v > 0.0) => bl.map(|v| v.max(1e-6)),
        _ => s.film_base.map(|v| srgb_to_linear((v.max(1) as f32) / 255.0).max(1e-6)),
    };
    let result = if s.engine.as_deref() == Some("physics") {
        let params = negative_engine::PhysicsParams {
            film_base_linear: base,
            exposure: exp,
            gamma,
            unmix_strength: s.unmix_strength.unwrap_or(0.38),
            stock_unmix_matrix: s.stock_unmix_matrix,
            channel_balance: s.channel_balance.unwrap_or(0.55),
            flat_field: s.flat_field.clone(),
            neutral_pair: s.neutral_pair.clone(),
            inv_d_log_e: s.inv_d_log_e.clone(),
            locked_anchors: s.locked_anchors.clone(),
            shades_of_gray_strength: s.shades_of_gray_strength.unwrap_or(0.0),
            color_checker_matrix: s.color_checker_matrix,
            zone_strength: s.zone_strength.unwrap_or(0.0),
            zone_grid: s.zone_grid.clone(),
            base_source: s.base_source.clone(),
            output_color: s.output_color.clone(),
            rgb_midtones: if s.rgb_midtones.iter().all(|v| v.is_finite()) {
                Some(s.rgb_midtones)
            } else {
                None
            },
            region: s.region.filter(|r| r.iter().all(|v| v.is_finite())),
        };
        negative_engine::process_physics_rgb16(input, w, h, &params)?
    } else {
        // v45b_luminance_quantiles: match PNG order: invert -> shared luminance
        // percentiles -> exposure/gamma -> per-channel auto balance -> RGB midtones.
        let inv_base = base.map(|b| 1.0 / (65535.0 * b));
        let mut pixels = vec![0f32; input.len()];
        let use_rec2020 = s.output_color.as_deref() == Some("rec2020");
        let (lum_hist, ()) = pixels.par_chunks_mut(3 * 4096).zip(input.par_chunks(3 * 4096))
            .fold(
                || ([0u32; 256], ()),
                |(mut h, ()), (dst_chunk, src_chunk)| {
                    for (d, rgb) in dst_chunk.chunks_exact_mut(3).zip(src_chunk.chunks_exact(3)) {
                        let raw_v = [
                            (1.0 - rgb[0] as f32 * inv_base[0]).clamp(0.0, 1.0),
                            (1.0 - rgb[1] as f32 * inv_base[1]).clamp(0.0, 1.0),
                            (1.0 - rgb[2] as f32 * inv_base[2]).clamp(0.0, 1.0),
                        ];
                        let [v0, v1, v2] = if use_rec2020 {
                            negative_engine::rec2020_linear_to_srgb_soft_gamut(raw_v).map(|c| c.clamp(0.0, 1.0))
                        } else {
                            raw_v
                        };
                        d[0] = v0; d[1] = v1; d[2] = v2;
                        let luminance = 0.2126 * v0 + 0.7152 * v1 + 0.0722 * v2;
                        let bin = (luminance * 255.0).floor().clamp(0.0, 255.0) as usize;
                        h[bin] += 1;
                    }
                    (h, ())
                },
            )
            .reduce(
                || ([0u32; 256], ()),
                |(mut a, ()), (b, ())| {
                    for i in 0..256 { a[i] += b[i]; }
                    (a, ())
                },
            );
        let total = (input.len() / 3) as u32;
        let percentile = |fraction: f32| -> f32 {
            let target = ((total as f32 * fraction).ceil() as u32).max(1);
            let mut n = 0u32;
            for (i, value) in lum_hist.iter().enumerate() {
                n += value;
                if n >= target { return i as f32 / 255.0; }
            }
            1.0
        };
        let lo = percentile(0.01);
        let hi = percentile(0.99).max(lo + 0.05);
        let inv_range = 1.0 / (hi - lo);
        let exp_mul = 2.0_f32.powf(exp);
        let inv_gamma = 1.0 / gamma;
        // Beregn gamma i lineært lys FØR sRGB OETF — uten uinterpolert 4096-LUT som ga 207–827 u16-hopp i skygger!
        pixels.par_chunks_mut(3 * 4096).for_each(|chunk| {
            for v in chunk {
                let norm = ((*v - lo) * inv_range).clamp(0.0, 1.0);
                let exposed = (norm * exp_mul).clamp(0.0, 1.0).powf(inv_gamma);
                *v = linear_to_srgb(exposed);
            }
        });
        let mut hist = [[0u32; 256]; 3];
        let step = ((w as usize * h as usize) / 120_000).max(1);
        for p in pixels.chunks_exact(3).step_by(step) {
            for c in 0..3 {
                hist[c][(p[c] * 255.0).round().clamp(0.0, 255.0) as usize] += 1;
            }
        }
        let mut shadows = [0f32; 3];
        let mut highlights = [1f32; 3];
        for c in 0..3 {
            let total: u32 = hist[c].iter().sum();
            let quantile = |fraction: f32| -> f32 {
                let target = ((total as f32 * fraction).ceil() as u32).max(1);
                let mut n = 0u32;
                for (i, value) in hist[c].iter().enumerate() {
                    n += value;
                    if n >= target { return i as f32 / 255.0; }
                }
                1.0
            };
            shadows[c] = quantile(0.01);
            highlights[c] = quantile(0.99);
        }
        let ranges = [0, 1, 2].map(|c| (highlights[c] - shadows[c]).max(24.0 / 255.0));
        let mid_exps = [0, 1, 2].map(|c| {
            let mid = s.rgb_midtones[c];
            let clamped = if mid.is_finite() { mid.clamp(-1.0, 1.0) } else { 0.0 };
            2.0_f32.powf(-clamped)
        });
        let inv_ranges = ranges.map(|r| 1.0 / r);
        let one_minus_bal = 1.0 - balance;
        let mut out_legacy = vec![0u16; input.len()];
        out_legacy.par_chunks_mut(3 * 4096).zip(pixels.par_chunks(3 * 4096)).for_each(|(dst_chunk, src_chunk)| {
            for (d, p) in dst_chunk.chunks_exact_mut(3).zip(src_chunk.chunks_exact(3)) {
                for c in 0..3 {
                    let normalized = ((p[c] - shadows[c]) * inv_ranges[c]).clamp(0.0, 1.0);
                    let mixed = (p[c] * one_minus_bal + normalized * balance).clamp(0.0, 1.0);
                    let val = if (mid_exps[c] - 1.0).abs() < 1e-6 { mixed } else { mixed.powf(mid_exps[c]) };
                    d[c] = (val.clamp(0.0, 1.0) * 65535.0).round() as u16;
                }
            }
        });
        out_legacy
    };
    let mut img=ImageBuffer::<Rgb<u16>,Vec<u16>>::from_raw(w,h,result).ok_or("Invalid image")?;
    match s.quarter_turns.rem_euclid(4) {
        1 => img=imageops::rotate90(&img), 2 => img=imageops::rotate180(&img),
        3 => img=imageops::rotate270(&img), _=>{}
    }
    if s.mirror_x { img=imageops::flip_horizontal(&img); }
    if s.mirror_y { img=imageops::flip_vertical(&img); }
    if !s.straighten.is_finite() { return Err("Ugyldig opprettingsvinkel".into()); }
    if s.straighten.abs() > 0.05 {
        img = rotate_rgb16_bilinear(&img, s.straighten.clamp(-45.0, 45.0), s.crop.is_some());
    }
    if let Some(c)=&s.crop {
        if [c.x,c.y,c.w,c.h].iter().any(|v|!v.is_finite()) {return Err("Ugyldig utsnitt".into());}
        let x=(c.x.clamp(0.0,1.0)*img.width() as f32).floor() as u32;
        let y=(c.y.clamp(0.0,1.0)*img.height() as f32).floor() as u32;
        let cw=(c.w.clamp(0.02,1.0)*img.width() as f32).round() as u32;
        let ch=(c.h.clamp(0.02,1.0)*img.height() as f32).round() as u32;
        let cw=cw.min(img.width().saturating_sub(x)); let ch=ch.min(img.height().saturating_sub(y));
        if cw==0||ch==0 {return Err("Tomt utsnitt".into());}
        img=imageops::crop_imm(&img,x,y,cw,ch).to_image();
    }
    let (width,height)=img.dimensions();
    Ok((width,height,img.into_raw()))
}

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

static BATCH_RUNNING: AtomicBool = AtomicBool::new(false);
static BATCH_CANCEL: AtomicBool = AtomicBool::new(false);
static BATCH_JOB_GEN: AtomicU64 = AtomicU64::new(0);
static ACTIVE_JOB_CANCEL: Mutex<Option<Arc<AtomicBool>>> = Mutex::new(None);

struct BatchRunGuard {
    cancel_flag: Arc<AtomicBool>,
    gen: u64,
}

impl BatchRunGuard {
    fn acquire() -> Result<Self, String> {
        if BATCH_RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_err()
        {
            return Err("En annen batch-eksport kjører allerede".into());
        }
        let gen = BATCH_JOB_GEN.fetch_add(1, Ordering::SeqCst) + 1;
        BATCH_CANCEL.store(false, Ordering::SeqCst);
        let cancel_flag = Arc::new(AtomicBool::new(false));
        if let Ok(mut slot) = ACTIVE_JOB_CANCEL.lock() {
            *slot = Some(Arc::clone(&cancel_flag));
        }
        Ok(Self { cancel_flag, gen })
    }

    fn cancel_token(&self) -> Arc<AtomicBool> {
        Arc::clone(&self.cancel_flag)
    }

    fn is_cancelled(&self) -> bool {
        self.cancel_flag.load(Ordering::SeqCst)
            || BATCH_CANCEL.load(Ordering::SeqCst)
            || BATCH_JOB_GEN.load(Ordering::SeqCst) != self.gen
    }
}

impl Drop for BatchRunGuard {
    fn drop(&mut self) {
        if let Ok(mut slot) = ACTIVE_JOB_CANCEL.lock() {
            *slot = None;
        }
        BATCH_CANCEL.store(false, Ordering::SeqCst);
        BATCH_RUNNING.store(false, Ordering::SeqCst);
    }
}

fn check_cancelled(cancel: &AtomicBool, job_gen: Option<u64>) -> Result<(), String> {
    let gen_mismatch = job_gen.is_some_and(|g| BATCH_JOB_GEN.load(Ordering::SeqCst) != g);
    if cancel.load(Ordering::SeqCst) || BATCH_CANCEL.load(Ordering::SeqCst) || gen_mismatch {
        Err("Avbrutt av bruker".into())
    } else {
        Ok(())
    }
}

fn convert_one(
    path: &std::path::Path,
    item: &NegativeBatchItem,
    existing: &str,
    cancel: &AtomicBool,
    job_gen: Option<u64>,
) -> Result<(String, bool, Option<u32>, Option<u32>), String> {
    check_cancelled(cancel, job_gen)?;
    let ext=path.extension().and_then(|e|e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !crate::formats::RAW_EXTENSIONS.contains(&ext.as_str()){return Err(format!("Ustøttet RAW: {ext}"));}
    if !path.is_file(){return Err("Originalen er ikke tilgjengelig".into());}
    let stem=path.file_stem().and_then(|s|s.to_str()).ok_or("Ugyldig filnavn")?;
    let dir=path.parent().ok_or("Mangler bildemappe")?;
    let first=dir.join(format!("{stem}-positiv.tiff"));
    if existing=="skip" && first.exists(){return Ok((first.to_string_lossy().into_owned(),true,None,None));}
    // KR_PROFILE_V47C4: wall-clock timings and estimated live buffer sizes.
    let decode_opts = decode_options_for_item(item)?;
    let profile_start = std::time::Instant::now();
    let img=raw::decode_file(path,&decode_opts).map_err(|e|e.to_string())?;
    check_cancelled(cancel, job_gen)?;
    let decode_ms = profile_start.elapsed().as_millis();
    let raw_mib = (img.data.len() * std::mem::size_of::<u16>()) as f64 / 1_048_576.0;
    let process_start = std::time::Instant::now();
    let (w,h,rgb)=process_rgb(&img.data,img.width,img.height,item)?;
    check_cancelled(cancel, job_gen)?;
    let process_ms = process_start.elapsed().as_millis();
    let output_mib = (rgb.len() * std::mem::size_of::<u16>()) as f64 / 1_048_576.0;
    if std::env::var_os("KORNROM_PROFILE_TIFF").is_some() {
    eprintln!("KR_PROFILE_V47C4 decode_ms={decode_ms} process_ms={process_ms} raw_mib={raw_mib:.1} output_mib={output_mib:.1} dims={w}x{h}");
    }
    // v47c3: release decoded RAW buffer before TIFF encoder duplicates/output allocations.
    drop(img);
    for n in 0..1000 {
        check_cancelled(cancel, job_gen)?;
        let suffix=if n==0 {String::new()}else{format!("-{n}")};
        let out=dir.join(format!("{stem}-positiv{suffix}.tiff"));
        if out.exists(){continue;}
        let write_start = std::time::Instant::now();
        // v47c5: transfer ownership; no full-size RGB clone.
        let write_result = negative_tiff16::write_tiff16_new(&out,w,h,&rgb);
        if std::env::var_os("KORNROM_PROFILE_TIFF").is_some() {
        eprintln!("KR_PROFILE_V47C4 write_ms={} borrowed_rgb_mib={output_mib:.1}", write_start.elapsed().as_millis());
        }
        match write_result {
            Ok(())=>return Ok((out.to_string_lossy().into_owned(),false,Some(w),Some(h))),
            Err(e) if e.contains("already exists")=>continue,
            Err(e)=>return Err(e),
        }
    }
    Err("For mange kopier".into())
}

fn cancelled_result(file_id: i64) -> NegativeBatchResult {
    NegativeBatchResult {
        file_id,
        path: None,
        error: Some("Avbrutt av bruker".into()),
        skipped: true,
        width: None,
        height: None,
    }
}

fn run_negative_batch_with<F>(
    resolved: Vec<(NegativeBatchItem, std::path::PathBuf)>,
    mode: &str,
    guard: &BatchRunGuard,
    mut convert_fn: F,
) -> Vec<NegativeBatchResult>
where
    F: FnMut(&std::path::Path, &NegativeBatchItem, &str, &AtomicBool, Option<u64>) -> Result<(String, bool, Option<u32>, Option<u32>), String>,
{
    let cancel_token = guard.cancel_token();
    let mut results = Vec::with_capacity(resolved.len());
    let mut iter = resolved.into_iter();
    while let Some((item, path)) = iter.next() {
        if guard.is_cancelled() {
            results.push(cancelled_result(item.file_id));
            for (rem, _) in iter {
                results.push(cancelled_result(rem.file_id));
            }
            break;
        }
        match convert_fn(&path, &item, mode, &cancel_token, Some(guard.gen)) {
            Ok((path, skipped, width, height)) => results.push(NegativeBatchResult {
                file_id: item.file_id,
                path: Some(path),
                error: None,
                skipped,
                width,
                height,
            }),
            Err(error) => {
                let is_cancel = error == "Avbrutt av bruker" || guard.is_cancelled();
                results.push(NegativeBatchResult {
                    file_id: item.file_id,
                    path: None,
                    error: Some(error),
                    skipped: is_cancel,
                    width: None,
                    height: None,
                });
                if is_cancel {
                    for (rem, _) in iter {
                        results.push(cancelled_result(rem.file_id));
                    }
                    break;
                }
            }
        }
    }
    results
}

#[tauri::command]
pub fn cancel_negative_batch_tiff() {
    BATCH_CANCEL.store(true, Ordering::SeqCst);
    if let Ok(slot) = ACTIVE_JOB_CANCEL.lock() {
        if let Some(flag) = slot.as_ref() {
            flag.store(true, Ordering::SeqCst);
        }
    }
}

#[tauri::command]
pub async fn export_negative_batch_tiff(library:State<'_,LibraryState>,items:Vec<NegativeBatchItem>,existing:Option<String>)->Result<Vec<NegativeBatchResult>,String>{
    if items.is_empty()||items.len()>100 {return Err("Velg 1–100 bilder".into());}
    let mode=existing.unwrap_or_else(||"copy".into());
    if mode!="skip"&&mode!="copy" {return Err("Ugyldig filvalg".into());}
    let guard = BatchRunGuard::acquire()?;
    let resolved={
        let conn=library.lock_db();
        items.into_iter().map(|item| {
            let path=db::file_location(&conn,item.file_id).map_err(|e|e.to_string())?
                .ok_or("Bildet finnes ikke")?.abs_path;
            Ok::<_,String>((item,path))
        }).collect::<Result<Vec<_>,_>>()?
    };
    tauri::async_runtime::spawn_blocking(move||{
        run_negative_batch_with(resolved, &mode, &guard, convert_one)
    }).await.map_err(|e|e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    // v4.7B-3: test the real process_rgb and 16-bit TIFF writer with synthetic data.
    fn v47b3_item() -> NegativeBatchItem {
        NegativeBatchItem { file_id: 1, film_base: [255; 3], film_base_linear: None, rgb_midtones: [0.0; 3],
            exposure: 0.0, gamma: 1.0, auto_balance: 0.0, quarter_turns: 0,
            mirror_x: false, mirror_y: false, straighten: 0.0, crop: None,
            engine: None, unmix_strength: None, stock_unmix_matrix: None,
            channel_balance: None, flat_field: None, neutral_pair: None,
            inv_d_log_e: None, locked_anchors: None, shades_of_gray_strength: None, color_checker_matrix: None, zone_strength: None,
            zone_grid: None, region: None, base_source: None, decode_space: None, output_color: None, engine_version: None }
    }

    #[test]
    fn v47b3_rgb16_roundtrip() {
        // Test actual 16-bit TIFF encoding and decoding without any camera files.
        let item = v47b3_item();
        let pixels: Vec<u16> = vec![0, 32768, 65535, 65535, 32768, 0,
                                    10000, 20000, 30000, 40000, 50000, 60000];
        let (w, h, rgb) = process_rgb(&pixels, 2, 2, &item).unwrap();
        assert_eq!((w, h, rgb.len()), (2, 2, 12));
        let name = format!("kornrom-v47b3-{}-{}.tiff", std::process::id(),
                           std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos());
        let path = std::env::temp_dir().join(name);
        super::negative_tiff16::write_tiff16_new(&path, w, h, &rgb).unwrap();
        let decoded = image::open(&path).unwrap().to_rgb16();
        std::fs::remove_file(&path).unwrap();
        assert_eq!(decoded.dimensions(), (w, h));
        assert_eq!(decoded.into_raw(), rgb);
    }

    #[test]
    fn v47b3_invalid_buffer_rejected() {
        let item = v47b3_item();
        assert!(process_rgb(&[0, 1, 2], 2, 2, &item).is_err());
        assert!(process_rgb(&[], u32::MAX, u32::MAX, &item).is_err());
    }

    #[test]
    fn v47b3_geometry_preserves_16bit() {
        let mut item = v47b3_item();
        item.quarter_turns = 1;
        item.mirror_x = true;
        item.crop = Some(CropRect { x: 0.0, y: 0.0, w: 1.0, h: 0.5 });
        let (w, h, rgb) = process_rgb(&[0, 20000, 50000, 65535, 30000, 10000,
                                        5000, 10000, 20000, 40000, 50000, 60000], 2, 2, &item).unwrap();
        assert_eq!((w, h), (2, 1));
        assert_eq!(rgb.len(), 6);
    }

    #[test] fn converts_and_rotates() {
        let mut item = v47b3_item();
        item.quarter_turns = 1;
        let (w,h,buf)=process_rgb(&[0,32768,65535,65535,0,0],2,1,&item).unwrap();
        assert_eq!((w,h,buf.len()),(1,2,6));
    }

    #[test]
    fn film_base_linearizes_srgb_and_straighten_expands_for_crop() {
        // sRGB 0.5 corresponds to ~0.214 linear, not 0.5 linear.
        assert!((srgb_to_linear(128.0 / 255.0) - 0.21586).abs() < 0.005);
        assert!((linear_to_srgb(srgb_to_linear(0.5)) - 0.5).abs() < 0.001);

        let src = ImageBuffer::<Rgb<u16>, Vec<u16>>::from_pixel(100, 60, Rgb([32768; 3]));
        let expanded = rotate_rgb16_bilinear(&src, 5.0, true);
        assert!(expanded.width() > 100 && expanded.height() > 60);
        let cropped = rotate_rgb16_bilinear(&src, 5.0, false);
        assert!(cropped.width() < 100 && cropped.height() < 60);
    }

    #[test]
    fn inscribed_rect_avoids_overcrop_and_handles_45_deg() {
        // 3:2 frame at 8 deg: aspect-preserving inscribed rect keeps ~80x48 (old buggy code shrank height to 35 px).
        let (x, y, cw, ch) = compute_inscribed_rect(100, 60, 8.0);
        assert_eq!((x, y), ((100 - cw) / 2, (60 - ch) / 2));
        assert!(cw >= 80 && cw <= 82, "cw={cw}");
        assert!(ch >= 48 && ch <= 50, "ch={ch}");
        // Verify rotated corners of inscribed rect stay inside the source image (zero black corners).
        let src = ImageBuffer::<Rgb<u16>, Vec<u16>>::from_pixel(100, 60, Rgb([40000; 3]));
        let rot = rotate_rgb16_bilinear(&src, 8.0, false);
        assert_eq!(rot.dimensions(), (cw, ch));
        assert!(rot.pixels().all(|p| p.0[0] > 39000));
        // 45 deg edge case (preserves 3:2 aspect cleanly: ~52x30).
        let (_, _, w45, h45) = compute_inscribed_rect(100, 60, 45.0);
        assert!(w45 >= 51 && w45 <= 53 && h45 >= 30 && h45 <= 32, "45deg={w45}x{h45}");
        let rot45 = rotate_rgb16_bilinear(&src, 45.0, false);
        assert_eq!(rot45.dimensions(), (w45, h45));
        assert!(rot45.pixels().all(|p| p.0[0] > 39000));
    }

    #[test]
    fn batch_cancel_stops_before_processing() {
        let cancel = AtomicBool::new(true);
        let res = convert_one(std::path::Path::new("missing.ARW"), &v47b3_item(), "copy", &cancel, None);
        assert_eq!(res.unwrap_err(), "Avbrutt av bruker");
    }

    #[test]
    fn single_flight_guard_and_mid_batch_cancel_stop() {
        static TEST_GLOBAL_LOCK: Mutex<()> = Mutex::new(());
        let _lock = TEST_GLOBAL_LOCK.lock().unwrap_or_else(|e| e.into_inner());

        // 1. Single-flight guard rejects concurrent acquisition without clearing cancel flag.
        let guard = BatchRunGuard::acquire().expect("first guard acquires");
        assert!(BATCH_RUNNING.load(Ordering::SeqCst));
        cancel_negative_batch_tiff();
        assert!(guard.is_cancelled());

        let second = BatchRunGuard::acquire();
        match second {
            Ok(_) => panic!("second concurrent batch must be rejected"),
            Err(err) => assert_eq!(err, "En annen batch-eksport kjører allerede"),
        }
        assert!(guard.is_cancelled(), "rejected second call must not reset cancel flag");

        drop(guard);
        assert!(!BATCH_RUNNING.load(Ordering::SeqCst));
        assert!(!BATCH_CANCEL.load(Ordering::SeqCst));

        // 2. Mid-batch cancel stops further items immediately and returns clean cancel status.
        let guard2 = BatchRunGuard::acquire().expect("guard re-acquires after drop");
        assert!(!guard2.is_cancelled());

        let items: Vec<(NegativeBatchItem, std::path::PathBuf)> = (1..=4)
            .map(|id| {
                let mut it = v47b3_item();
                it.file_id = id;
                (it, std::path::PathBuf::from(format!("file_{id}.ARW")))
            })
            .collect();

        let mut invoked_ids = Vec::new();
        let results = run_negative_batch_with(items, "copy", &guard2, |_path, item, _mode, cancel, job_gen| {
            invoked_ids.push(item.file_id);
            check_cancelled(cancel, job_gen)?;
            if item.file_id == 1 {
                // Simulate cancel arriving after item 1 completes.
                cancel_negative_batch_tiff();
                return Ok((format!("out_{}.tiff", item.file_id), false, Some(10), Some(10)));
            }
            Ok((format!("out_{}.tiff", item.file_id), false, Some(10), Some(10)))
        });

        assert_eq!(invoked_ids, vec![1], "items 2..=4 must not be processed once cancelled");
        assert_eq!(results.len(), 4);
        assert_eq!(results[0].file_id, 1);
        assert!(results[0].path.is_some());
        assert!(results[0].error.is_none());
        assert!(!results[0].skipped);

        for (idx, r) in results[1..].iter().enumerate() {
            assert_eq!(r.file_id, (idx + 2) as i64);
            assert!(r.path.is_none());
            assert_eq!(r.error.as_deref(), Some("Avbrutt av bruker"));
            assert!(r.skipped);
        }
        drop(guard2);
    }

    #[test]
    fn film_base_linear_overrides_8bit_base_in_batch_item() {
        let mut item = v47b3_item();
        item.film_base = [10, 10, 10]; // would blow out if used
        item.film_base_linear = Some([1.0, 1.0, 1.0]);
        let (_, _, rgb) = process_rgb(&[0, 0, 0, 65535, 65535, 65535], 2, 1, &item).unwrap();
        assert_eq!(rgb.len(), 6);
    }

    #[test]
    fn physics_batch_wires_zone_grid_8x6_region_rgb_midtones_and_base_source() {
        let w = 64u32;
        let h = 48u32;
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let t = x as f32 / (w - 1) as f32;
                let k = (y * w + x) as usize * 3;
                buf[k] = ((0.04 + t * 0.62) * 65535.0) as u16;
                buf[k + 1] = ((0.04 + t * 0.60) * 65535.0) as u16;
                buf[k + 2] = ((0.04 + t * 0.58) * 65535.0) as u16;
            }
        }
        let mut item = v47b3_item();
        item.engine = Some("physics".into());
        item.film_base_linear = Some([0.92, 0.91, 0.90]);
        item.base_source = Some("sampled".into());
        item.zone_strength = Some(0.6);
        item.zone_grid = Some("8x6".into());
        item.region = Some([0.1, 0.1, 0.8, 0.8]);
        item.rgb_midtones = [0.15, 0.0, -0.10];
        let (ow, oh, out) = process_rgb(&buf, w, h, &item).unwrap();
        assert_eq!((ow, oh, out.len()), (w, h, buf.len()));
        // Midtone pixel should reflect non-zero red/blue shift relative to neutral green.
        let mid = ((h / 2) * w + (w / 2)) as usize * 3;
        assert!(out[mid] > out[mid + 2], "expected red > blue after midtone shift: {:?}", &out[mid..mid + 3]);
    }

    #[test]
    fn decode_space_maps_raw_neutral_to_neutral_white_balance() {
        let mut item = v47b3_item();
        assert_eq!(decode_options_for_item(&item).unwrap().white_balance, WhiteBalanceMode::Camera);

        item.decode_space = Some("srgb-cam".into());
        assert_eq!(decode_options_for_item(&item).unwrap().white_balance, WhiteBalanceMode::Camera);

        item.decode_space = Some("raw-neutral".into());
        let opts = decode_options_for_item(&item).unwrap();
        assert_eq!(opts.white_balance, WhiteBalanceMode::Neutral);
        assert!(!opts.half_size);

        item.decode_space = Some("unknown-space".into());
        assert!(decode_options_for_item(&item).is_err());
    }

    #[test]
    fn output_color_maps_rec2020_to_decode_options_and_rejects_invalid() {
        let mut item = v47b3_item();
        assert_eq!(decode_options_for_item(&item).unwrap().output_color, raw::OutputColor::Srgb);

        item.output_color = Some("srgb".into());
        assert_eq!(decode_options_for_item(&item).unwrap().output_color, raw::OutputColor::Srgb);

        item.output_color = Some("rec2020".into());
        assert_eq!(decode_options_for_item(&item).unwrap().output_color, raw::OutputColor::Rec2020);

        item.output_color = Some("adobergb".into());
        assert!(decode_options_for_item(&item).is_err());

        let json = r#"{"fileId":7,"filmBase":[200,150,100],"rgbMidtones":[0,0,0],"outputColor":"rec2020"}"#;
        let parsed: NegativeBatchItem = serde_json::from_str(json).unwrap();
        assert_eq!(parsed.output_color.as_deref(), Some("rec2020"));
        assert_eq!(decode_options_for_item(&parsed).unwrap().output_color, raw::OutputColor::Rec2020);
    }

    #[test]
    fn physics_batch_with_rec2020_produces_valid_16bit_srgb_output() {
        let w = 32u32;
        let h = 16u32;
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let t = x as f32 / (w - 1) as f32;
                let k = (y * w + x) as usize * 3;
                buf[k] = ((0.08 + t * 0.72) * 65535.0) as u16;
                buf[k + 1] = ((0.04 + t * 0.50) * 65535.0) as u16;
                buf[k + 2] = ((0.02 + t * 0.28) * 65535.0) as u16;
            }
        }
        let mut item = v47b3_item();
        item.engine = Some("physics".into());
        item.film_base_linear = Some([0.80, 0.54, 0.30]);
        item.base_source = Some("sampled".into());
        item.output_color = Some("rec2020".into());

        let (ow, oh, out_rec2020) = process_rgb(&buf, w, h, &item).unwrap();
        assert_eq!((ow, oh, out_rec2020.len()), (w, h, buf.len()));
        // Neutral ratio point (t=1 -> buf == base) stays dark and neutral.
        let last = (w as usize - 1) * 3;
        assert!(out_rec2020[last].abs_diff(out_rec2020[last + 1]) <= 200);
        assert!(out_rec2020[last + 2].abs_diff(out_rec2020[last + 1]) <= 200);
        assert!(out_rec2020[1] > out_rec2020[last + 1] + 20_000);
    }
}

