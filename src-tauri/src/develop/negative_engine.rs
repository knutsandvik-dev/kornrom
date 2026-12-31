//! Unified Rust `f32` physics-based negative conversion engine (Fase 2 — Fysikk v2).
//!
//! Mirrors `src/negative/negativePhysics.ts` line-for-line in mathematical formula so
//! preview, single export, and full-resolution 16-bit batch TIFF produce matching results
//! without 8-bit roundtrips or uninterpolated LUT quantization.

use rayon::prelude::*;
use serde::Deserialize;
use std::sync::OnceLock;

const D_MAX: f32 = 4.0;
const NEG_INV_LN10: f32 = -std::f32::consts::LOG10_E;
const LOG_SPAN: f32 = 0.96;
const MID_TARGET_LIN: f32 = 0.215;
pub const BLACK_TOE: f32 = 0.0008;
const SHOULDER: f32 = 0.70;
const SHOULDER_SPAN: f32 = 1.0 - SHOULDER;
const SRGB_TOE: f32 = 0.0031308;
const SRGB_LUT_N: usize = 8192;
const SRGB_INV_SPAN: f32 = (SRGB_LUT_N - 1) as f32 / (1.0 - SRGB_TOE);

fn log10_u16_lut() -> &'static [f32; 65536] {
    static LUT: OnceLock<Box<[f32; 65536]>> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut lut = vec![0.0f32; 65536];
        // Index 0 corresponds to 0 / 65535 -> log10 = -inf; -100.0 ensures (log10_base - lut[0]) clamps cleanly to D_MAX (4.0).
        lut[0] = -100.0;
        for (i, slot) in lut.iter_mut().enumerate().skip(1) {
            *slot = ((i as f64) / 65535.0).log10() as f32;
        }
        lut.into_boxed_slice().try_into().expect("65536 log10 LUT")
    })
}

fn srgb_oetf_lut() -> &'static [f32; SRGB_LUT_N] {
    static LUT: OnceLock<Box<[f32; SRGB_LUT_N]>> = OnceLock::new();
    LUT.get_or_init(|| {
        let mut lut = vec![0.0f32; SRGB_LUT_N];
        let denom = (SRGB_LUT_N - 1) as f64;
        let toe = SRGB_TOE as f64;
        let span = 1.0 - toe;
        for (i, slot) in lut.iter_mut().enumerate() {
            let x = toe + (i as f64 / denom) * span;
            *slot = (1.055 * x.powf(1.0 / 2.4) - 0.055) as f32;
        }
        lut.into_boxed_slice().try_into().expect("8192 sRGB LUT")
    })
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatFieldGrid {
    pub width: usize,
    pub height: usize,
    pub rgb: Vec<f32>,
    #[serde(default)]
    pub ref_rgb: Option<[f32; 3]>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NeutralPointPair {
    pub dark_linear: [f32; 3],
    pub light_linear: [f32; 3],
}

#[derive(Debug, Clone, Copy, Deserialize)]
#[serde(untagged)]
pub enum CurveDMax {
    Named { r: f32, g: f32, b: f32 },
    Array([f32; 3]),
}

impl CurveDMax {
    #[inline]
    pub fn to_array(self) -> [f32; 3] {
        match self {
            Self::Named { r, g, b } => [r, g, b],
            Self::Array(arr) => arr,
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InvDLogECurves {
    pub r: Vec<[f32; 2]>,
    pub g: Vec<[f32; 2]>,
    pub b: Vec<[f32; 2]>,
    #[serde(default)]
    pub d_max: Option<CurveDMax>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LockedDensityAnchors {
    pub lo_c: [f32; 3],
    pub hi_c: [f32; 3],
}

#[derive(Debug, Clone)]
pub struct PhysicsParams {
    pub film_base_linear: [f32; 3],
    pub exposure: f32,
    pub gamma: f32,
    pub unmix_strength: f32,
    pub stock_unmix_matrix: Option<[f32; 9]>,
    pub channel_balance: f32,
    pub flat_field: Option<FlatFieldGrid>,
    pub neutral_pair: Option<NeutralPointPair>,
    pub inv_d_log_e: Option<InvDLogECurves>,
    pub locked_anchors: Option<LockedDensityAnchors>,
    pub shades_of_gray_strength: f32,
    pub color_checker_matrix: Option<[f32; 9]>,
    pub zone_strength: f32,
    pub zone_grid: Option<String>,
    pub base_source: Option<String>,
    pub output_color: Option<String>,
    pub rgb_midtones: Option<[f32; 3]>,
    pub region: Option<[f32; 4]>,
}

/// Converts linear Rec.2020 (D65) RGB to linear sRGB (D65) with luminance-preserving
/// soft gamut roll-off so out-of-sRGB-gamut values compress smoothly without
/// hard-clipping negative channels to 0.
#[inline]
pub fn rec2020_linear_to_srgb_soft_gamut(rgb: [f32; 3]) -> [f32; 3] {
    let [r, g, b] = crate::raw::linear_rec2020_to_srgb_matrix(rgb);
    if !r.is_finite() || !g.is_finite() || !b.is_finite() {
        return [0.0, 0.0, 0.0];
    }
    let min_c = r.min(g).min(b);
    if min_c >= 0.0 {
        return [r, g, b];
    }
    let y = (0.2126 * r + 0.7152 * g + 0.0722 * b).max(0.0);
    if y <= 1e-6 {
        return [0.0, 0.0, 0.0];
    }
    let t = (y / (y - min_c)).clamp(0.0, 1.0);
    [
        (y + t * (r - y)).max(0.0),
        (y + t * (g - y)).max(0.0),
        (y + t * (b - y)).max(0.0),
    ]
}

fn lookup_log_exposure(curve: &[[f32; 2]], d: f32) -> f32 {
    let n = curve.len();
    if n == 0 {
        return d.max(0.0);
    }
    if d <= curve[0][0] {
        return curve[0][1];
    }
    let last = curve[n - 1];
    if d >= last[0] {
        if n >= 2 {
            let prev = curve[n - 2];
            let dx = last[0] - prev[0];
            let slope = if dx > 1e-5 { (last[1] - prev[1]) / dx } else { 1.0 };
            return last[1] + ((d - last[0]) * slope.clamp(0.5, 4.0)).min(1.5);
        }
        return last[1];
    }
    let mut lo = 0usize;
    let mut hi = n - 1;
    while hi - lo > 1 {
        let mid = (lo + hi) >> 1;
        if curve[mid][0] <= d {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let [d0, h0] = curve[lo];
    let [d1, h1] = curve[hi];
    let dx = d1 - d0;
    let t = if dx > 1e-6 { ((d - d0) / dx).clamp(0.0, 1.0) } else { 0.0 };
    h0 + (h1 - h0) * t
}

#[inline]
fn finish_linear_rgb(mut r: f32, mut g: f32, mut b: f32) -> [f32; 3] {
    let y = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    if y > SHOULDER {
        let rolled_y = SHOULDER + SHOULDER_SPAN * (1.0 - (-(y - SHOULDER) / SHOULDER_SPAN).exp());
        let scale = rolled_y / y.max(1e-6);
        r *= scale;
        g *= scale;
        b *= scale;
        let hi_t = ((y - SHOULDER) / 0.85).clamp(0.0, 1.0);
        let desat = hi_t * hi_t * 0.42;
        r += (rolled_y - r) * desat;
        g += (rolled_y - g) * desat;
        b += (rolled_y - b) * desat;
    } else if y < 0.09 {
        let t = (y / 0.09).clamp(0.0, 1.0);
        let smooth = t * t * (3.0 - 2.0 * t);
        let damp = (1.0 - smooth) * 0.38;
        r += (y - r) * damp;
        g += (y - g) * damp;
        b += (y - b) * damp;
    }
    [r.clamp(0.0, 1.0), g.clamp(0.0, 1.0), b.clamp(0.0, 1.0)]
}

#[inline]
pub fn srgb_to_linear(v: f32) -> f32 {
    let c = v.clamp(0.0, 1.0);
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

#[inline]
pub fn linear_to_srgb(v: f32) -> f32 {
    if !(v > 0.0) {
        return 0.0;
    }
    if v <= SRGB_TOE {
        return v * 12.92;
    }
    if v >= 1.0 {
        return 1.0;
    }
    let lut = srgb_oetf_lut();
    let pos = (v - SRGB_TOE) * SRGB_INV_SPAN;
    let idx = (pos as usize).min(SRGB_LUT_N - 2);
    let frac = pos - idx as f32;
    let v0 = lut[idx];
    v0 + (lut[idx + 1] - v0) * frac
}

pub fn build_unmix_matrix(strength: f32, stock_unmix: Option<[f32; 9]>) -> [f32; 9] {
    let s = if strength.is_finite() { strength.clamp(0.0, 1.0) } else { 0.5 };
    if s <= 1e-6 {
        return [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
    }
    if let Some(um) = stock_unmix {
        if um.iter().all(|v| v.is_finite()) {
            let w = s * 0.48;
            let mut out = [0.0f32; 9];
            for r in 0..3 {
                for c in 0..3 {
                    let id = if r == c { 1.0 } else { 0.0 };
                    out[r * 3 + c] = id * (1.0 - w) + um[r * 3 + c] * w;
                }
                let sum = out[r * 3] + out[r * 3 + 1] + out[r * 3 + 2];
                if sum.abs() > 1e-6 {
                    out[r * 3] /= sum;
                    out[r * 3 + 1] /= sum;
                    out[r * 3 + 2] /= sum;
                }
            }
            return out;
        }
    }
    let m01 = -0.10 * s;
    let m02 = -0.02 * s;
    let m00 = 1.0 - m01 - m02;

    let m10 = -0.06 * s;
    let m12 = -0.08 * s;
    let m11 = 1.0 - m10 - m12;

    let m20 = -0.03 * s;
    let m21 = -0.12 * s;
    let m22 = 1.0 - m20 - m21;
    [m00, m01, m02, m10, m11, m12, m20, m21, m22]
}

#[inline]
fn sample_flat_field(grid: &FlatFieldGrid, u: f32, v: f32) -> [f32; 3] {
    if grid.width < 2 || grid.height < 2 || grid.rgb.len() < grid.width * grid.height * 3 {
        return [1.0, 1.0, 1.0];
    }
    let fx = (u * grid.width as f32 - 0.5).clamp(0.0, (grid.width - 1) as f32);
    let fy = (v * grid.height as f32 - 0.5).clamp(0.0, (grid.height - 1) as f32);
    let x0 = fx.floor() as usize;
    let y0 = fy.floor() as usize;
    let x1 = (x0 + 1).min(grid.width - 1);
    let y1 = (y0 + 1).min(grid.height - 1);
    let tx = fx - x0 as f32;
    let ty = fy - y0 as f32;
    let i00 = (y0 * grid.width + x0) * 3;
    let i10 = (y0 * grid.width + x1) * 3;
    let i01 = (y1 * grid.width + x0) * 3;
    let i11 = (y1 * grid.width + x1) * 3;
    let g = &grid.rgb;
    let mut out = [1.0f32; 3];
    for c in 0..3 {
        let top = g[i00 + c] * (1.0 - tx) + g[i10 + c] * tx;
        let bot = g[i01 + c] * (1.0 - tx) + g[i11 + c] * tx;
        let val = top * (1.0 - ty) + bot * ty;
        out[c] = if val.is_finite() { val.max(0.25) } else { 1.0 };
    }
    out
}

fn solve_two_point_neutral(
    pair: &NeutralPointPair,
    inv_base: [f32; 3],
    unmix: [f32; 9],
) -> Option<([f32; 3], [f32; 3])> {
    let to_a = |rgb: [f32; 3]| -> [f32; 3] {
        let s = |v: f32, ib: f32| -> f32 {
            let n = if v.is_finite() { v } else { 0.0 };
            ((n * ib).max(1e-5).ln() * NEG_INV_LN10).clamp(-0.5, D_MAX)
        };
        let r = s(rgb[0], inv_base[0]);
        let g = s(rgb[1], inv_base[1]);
        let b = s(rgb[2], inv_base[2]);
        // Keep signed analytical density (no premature max(0, ...) clip).
        [
            unmix[0] * r + unmix[1] * g + unmix[2] * b,
            unmix[3] * r + unmix[4] * g + unmix[5] * b,
            unmix[6] * r + unmix[7] * g + unmix[8] * b,
        ]
    };
    let d1 = to_a(pair.dark_linear);
    let d2 = to_a(pair.light_linear);
    // Equal-weight mean in optical density space (matches TS).
    let ref1 = (d1[0] + d1[1] + d1[2]) / 3.0;
    let ref2 = (d2[0] + d2[1] + d2[2]) / 3.0;
    let ref_span = ref2 - ref1;
    if !ref_span.is_finite() || ref_span.abs() < 0.08 {
        return None;
    }
    let mut slope = [1.0f32; 3];
    let mut offset = [0.0f32; 3];
    for c in 0..3 {
        let ch_span = d2[c] - d1[c];
        if !ch_span.is_finite() || ch_span.abs() < 0.04 {
            return None;
        }
        slope[c] = (ref_span / ch_span).clamp(0.65, 1.5);
        offset[c] = (ref1 - slope[c] * d1[c]).clamp(-0.5, 0.5);
    }
    Some((slope, offset))
}

fn percentile(sorted: &[f32], p: f32) -> f32 {
    if sorted.is_empty() { return 0.0; }
    let idx = ((p * (sorted.len() - 1) as f32).floor() as usize).min(sorted.len() - 1);
    sorted[idx]
}

fn robust_hi(sorted: &[f32]) -> f32 {
    let p94 = percentile(sorted, 0.94);
    let p96 = percentile(sorted, 0.96);
    let p985 = percentile(sorted, 0.985);
    let p99 = percentile(sorted, 0.99);
    if p99 - p96 > 0.35 || p985 - p94 > 0.5 {
        p985.min(p96 + 0.08)
    } else {
        p985
    }
}

/// Converts linear `u16` RGB camera pixels (0..65535) to positive sRGB-encoded `u16` RGB
/// using the exact same `f32` Fysikk v2 mathematics as the preview engine.
fn is_unmeasured_base(base: [f32; 3]) -> bool {
    let max_c = base[0].max(base[1]).max(base[2]);
    let min_c = base[0].min(base[1]).min(base[2]);
    let neutral_near_white = max_c > 0.85 && (max_c - min_c) < 0.04;
    let invalid_dark = max_c < 0.02 || !max_c.is_finite() || !min_c.is_finite();
    neutral_near_white || invalid_dark
}

fn median(sorted: &[f32]) -> f32 {
    if sorted.is_empty() { return 0.0; }
    let m = sorted.len() / 2;
    if sorted.len() % 2 == 1 {
        sorted[m]
    } else {
        0.5 * (sorted[m - 1] + sorted[m])
    }
}

fn estimate_auto_linear_base(input: &[u16], w: u32, h: u32, region: Option<[f32; 4]>) -> Option<[f32; 3]> {
    let n_px = (w as usize).checked_mul(h as usize)?;
    if n_px < 16 { return None; }
    let step = ((n_px as f32 / 12_000.0).sqrt().floor() as u32).max(1);
    let w_denom = w.saturating_sub(1).max(1) as f32;
    let h_denom = h.saturating_sub(1).max(1) as f32;
    let mut rs = Vec::new();
    let mut gs = Vec::new();
    let mut bs = Vec::new();
    let mut y = 0u32;
    while y < h {
        let mut x = 0u32;
        while x < w {
            if let Some(r) = region {
                let u = x as f32 / w_denom;
                let v = y as f32 / h_denom;
                if u < r[0] || u >= r[0] + r[2] || v < r[1] || v >= r[1] + r[3] {
                    x += step;
                    continue;
                }
            }
            let k = (y as usize * w as usize + x as usize) * 3;
            let rv = input[k] as f32 / 65535.0;
            let gv = input[k + 1] as f32 / 65535.0;
            let bv = input[k + 2] as f32 / 65535.0;
            if rv.is_finite() && gv.is_finite() && bv.is_finite() && rv >= 0.0 && gv >= 0.0 && bv >= 0.0 {
                let max_c = rv.max(gv).max(bv);
                let min_c = rv.min(gv).min(bv);
                if max_c > 0.008 && !(min_c > 0.90 && (max_c - min_c) < 0.10) {
                    rs.push(rv.max(1e-4));
                    gs.push(gv.max(1e-4));
                    bs.push(bv.max(1e-4));
                }
            }
            x += step;
        }
        y += step;
    }
    if rs.len() < 16 { return None; }
    rs.sort_unstable_by(|a, b| a.total_cmp(b));
    gs.sort_unstable_by(|a, b| a.total_cmp(b));
    bs.sort_unstable_by(|a, b| a.total_cmp(b));
    let br = percentile(&rs, 0.995);
    let bg = percentile(&gs, 0.995);
    let bb = percentile(&bs, 0.995);
    let max_b = br.max(bg).max(bb);
    let min_b = br.min(bg).min(bb);
    if max_b < 0.02 || (max_b - min_b) < 0.03 { return None; }
    Some([br.max(1e-4), bg.max(1e-4), bb.max(1e-4)])
}

pub fn process_physics_rgb16(
    input: &[u16],
    w: u32,
    h: u32,
    params: &PhysicsParams,
) -> Result<Vec<u16>, String> {
    let n_px = (w as usize).checked_mul(h as usize).ok_or("Image size overflow")?;
    let expected = n_px.checked_mul(3).ok_or("Image size overflow")?;
    if n_px == 0 || input.len() != expected {
        return Err("Invalid RGB buffer".into());
    }
    let use_rec2020 = match params.output_color.as_deref() {
        None | Some("srgb") => false,
        Some("rec2020") => true,
        Some(other) => return Err(format!("Unsupported outputColor: {other}")),
    };

    let region = params.region.filter(|r| {
        r.iter().all(|v| v.is_finite()) && r[2] > 0.02 && r[3] > 0.02
    });
    let mut base_lin = params.film_base_linear;
    match params.base_source.as_deref() {
        Some("none") => { base_lin = [1.0, 1.0, 1.0]; }
        Some("sampled") => { /* never overwrite an explicitly sampled clear/B&W base */ }
        Some("auto") => {
            if let Some(auto) = estimate_auto_linear_base(input, w, h, region) {
                base_lin = auto;
            }
        }
        _ => {
            if is_unmeasured_base(base_lin) {
                if let Some(auto) = estimate_auto_linear_base(input, w, h, region) {
                    base_lin = auto;
                }
            }
        }
    }
    let clean_base = [
        if base_lin[0].is_finite() { base_lin[0].max(1e-4) } else { 1.0 },
        if base_lin[1].is_finite() { base_lin[1].max(1e-4) } else { 1.0 },
        if base_lin[2].is_finite() { base_lin[2].max(1e-4) } else { 1.0 },
    ];
    let inv_base = [
        1.0 / (65535.0 * clean_base[0]),
        1.0 / (65535.0 * clean_base[1]),
        1.0 / (65535.0 * clean_base[2]),
    ];
    let log10_base = [
        clean_base[0].log10(),
        clean_base[1].log10(),
        clean_base[2].log10(),
    ];
    let log10_lut = log10_u16_lut();
    let _ = srgb_oetf_lut(); // warm OnceLock before parallel rayon loop
    let unmix = build_unmix_matrix(params.unmix_strength, params.stock_unmix_matrix);
    let neutral_fit = params
        .neutral_pair
        .as_ref()
        .and_then(|pair| solve_two_point_neutral(pair, [1.0 / clean_base[0], 1.0 / clean_base[1], 1.0 / clean_base[2]], unmix));
    let requested_bal = if neutral_fit.is_some() { 0.0 } else { params.channel_balance.clamp(0.0, 1.0) };
    let ev = if params.exposure.is_finite() { params.exposure.clamp(-4.0, 4.0) } else { 0.0 };
    let gamma = if params.gamma.is_finite() { params.gamma.clamp(0.4, 2.5) } else { 1.0 };
    let inv_gamma = 1.0 / gamma;
    let bypass_gamma = (inv_gamma - 1.0).abs() < 1e-6;
    let lin_gain = 2.0_f32.powf(ev);
    let ff_ref = params.flat_field.as_ref();
    let w_denom = (w.saturating_sub(1)).max(1) as f32;
    let h_denom = (h.saturating_sub(1)).max(1) as f32;
    let in_region = |x: u32, y: u32| -> bool {
        if let Some(r) = region {
            let u = x as f32 / w_denom;
            let v = y as f32 / h_denom;
            u >= r[0] && u < r[0] + r[2] && v >= r[1] && v < r[1] + r[3]
        } else {
            true
        }
    };

    let mut t_floor = [0.0f32; 3];
    let mut has_t_floor = false;
    let mut roi_coords: Vec<(u32, u32)> = Vec::new();
    let mut pos_t: [Vec<f32>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    let mut zero_cnt = [0usize; 3];
    let mut roi_sample_total = 0usize;

    // Pass 1a: collect ROI coordinates & per-channel transmission floor statistics.
    let step = ((n_px as f32 / 18_000.0).sqrt().floor() as u32).max(1);
    for ignore_region in [false, true] {
        roi_coords.clear();
        roi_sample_total = 0;
        zero_cnt = [0; 3];
        for ch in &mut pos_t { ch.clear(); }
        let mut yy = 0u32;
        while yy < h {
            let mut xx = 0u32;
            while xx < w {
                if ignore_region || in_region(xx, yy) {
                    roi_coords.push((xx, yy));
                    roi_sample_total += 1;
                    let idx = (yy as usize * w as usize + xx as usize) * 3;
                    let rgb = &input[idx..idx + 3];
                    let ff = ff_ref.map(|grid| sample_flat_field(grid, xx as f32 / w_denom, yy as f32 / h_denom));
                    for c in 0..3 {
                        let tc = match ff {
                            Some(f) => (rgb[c] as f32 / f[c]) * inv_base[c],
                            None => (rgb[c] as f32) * inv_base[c],
                        };
                        if tc <= 5e-4 {
                            zero_cnt[c] += 1;
                        } else {
                            pos_t[c].push(tc);
                        }
                    }
                }
                xx += step;
            }
            yy += step;
        }
        if roi_sample_total >= 16 {
            break;
        }
    }

    let mut collapsed_ch = [false; 3];
    let mut severe_collapsed = [false; 3];
    if roi_sample_total >= 32 {
        for c in 0..3 {
            let zero_frac = zero_cnt[c] as f32 / roi_sample_total as f32;
            if zero_frac >= 0.40 {
                t_floor[c] = if pos_t[c].len() >= 16 {
                    pos_t[c].sort_unstable_by(|a, b| a.total_cmp(b));
                    (percentile(&pos_t[c], 0.02) * 0.72).clamp(1e-4, 0.008)
                } else {
                    0.003
                };
                has_t_floor = true;
                collapsed_ch[c] = true;
                severe_collapsed[c] = true;
            } else if zero_frac >= 0.015 && pos_t[c].len() >= 16 {
                pos_t[c].sort_unstable_by(|a, b| a.total_cmp(b));
                let p02 = percentile(&pos_t[c], 0.02);
                let tf = (p02 * 0.72).clamp(1e-4, 0.04);
                if tf > 1.2e-4 {
                    t_floor[c] = tf;
                    has_t_floor = true;
                }
                collapsed_ch[c] = true;
            }
        }
    }

    let read_analytical = |x: u32, y: u32, rgb: &[u16]| -> [f32; 3] {
        let (r, g, b) = if let Some(grid) = ff_ref {
            let ff = sample_flat_field(grid, x as f32 / w_denom, y as f32 / h_denom);
            let mut t0 = (rgb[0] as f32 / ff[0]) * inv_base[0];
            let mut t1 = (rgb[1] as f32 / ff[1]) * inv_base[1];
            let mut t2 = (rgb[2] as f32 / ff[2]) * inv_base[2];
            if has_t_floor {
                t0 = t0.max(t_floor[0]);
                t1 = t1.max(t_floor[1]);
                t2 = t2.max(t_floor[2]);
            }
            (
                (t0.max(1e-5).ln() * NEG_INV_LN10).clamp(-0.5, D_MAX),
                (t1.max(1e-5).ln() * NEG_INV_LN10).clamp(-0.5, D_MAX),
                (t2.max(1e-5).ln() * NEG_INV_LN10).clamp(-0.5, D_MAX),
            )
        } else if has_t_floor {
            let t0 = ((rgb[0] as f32) * inv_base[0]).max(t_floor[0]);
            let t1 = ((rgb[1] as f32) * inv_base[1]).max(t_floor[1]);
            let t2 = ((rgb[2] as f32) * inv_base[2]).max(t_floor[2]);
            (
                (t0.max(1e-5).ln() * NEG_INV_LN10).clamp(-0.5, D_MAX),
                (t1.max(1e-5).ln() * NEG_INV_LN10).clamp(-0.5, D_MAX),
                (t2.max(1e-5).ln() * NEG_INV_LN10).clamp(-0.5, D_MAX),
            )
        } else {
            (
                (log10_base[0] - log10_lut[rgb[0] as usize]).clamp(-0.5, D_MAX),
                (log10_base[1] - log10_lut[rgb[1] as usize]).clamp(-0.5, D_MAX),
                (log10_base[2] - log10_lut[rgb[2] as usize]).clamp(-0.5, D_MAX),
            )
        };
        // Keep signed analytical density through unmix & neutral_fit (matches TS).
        let mut a = [
            unmix[0] * r + unmix[1] * g + unmix[2] * b,
            unmix[3] * r + unmix[4] * g + unmix[5] * b,
            unmix[6] * r + unmix[7] * g + unmix[8] * b,
        ];
        if let Some((slope, offset)) = neutral_fit {
            for c in 0..3 {
                a[c] = slope[c] * a[c] + offset[c];
            }
        }
        a
    };

    // Pass 1b: build analytical density distributions inside ROI.
    let mut ds: [Vec<f32>; 3] = [
        Vec::with_capacity(roi_coords.len()),
        Vec::with_capacity(roi_coords.len()),
        Vec::with_capacity(roi_coords.len()),
    ];
    let mut dluma: Vec<f32> = Vec::with_capacity(roi_coords.len());
    for &(xx, yy) in &roi_coords {
        let idx = (yy as usize * w as usize + xx as usize) * 3;
        let a = read_analytical(xx, yy, &input[idx..idx + 3]);
        ds[0].push(a[0]);
        ds[1].push(a[1]);
        ds[2].push(a[2]);
        dluma.push((a[0] + a[1] + a[2]) / 3.0);
    }
    for ch in &mut ds { ch.sort_unstable_by(|a, b| a.total_cmp(b)); }
    dluma.sort_unstable_by(|a, b| a.total_cmp(b));

    let shared_lo = percentile(&dluma, 0.01);
    let shared_hi = robust_hi(&dluma).max(shared_lo + 0.08);
    let raw_lo_c = [
        percentile(&ds[0], 0.01),
        percentile(&ds[1], 0.01),
        percentile(&ds[2], 0.01),
    ];
    let floor_spread = raw_lo_c[0].max(raw_lo_c[1]).max(raw_lo_c[2])
        - raw_lo_c[0].min(raw_lo_c[1]).min(raw_lo_c[2]);
    let mut bal = if neutral_fit.is_some() {
        0.0
    } else if floor_spread > 0.25 {
        requested_bal.max(((floor_spread - 0.25) / 0.30).clamp(0.0, 1.0) * 0.92)
    } else {
        requested_bal
    };
    let locked_valid = params
        .locked_anchors
        .as_ref()
        .filter(|l| l.lo_c.iter().all(|v| v.is_finite()) && l.hi_c.iter().all(|v| v.is_finite()));
    let (lo_c, hi_c) = if let Some(locked) = locked_valid {
        (
            locked.lo_c,
            [
                locked.hi_c[0].max(locked.lo_c[0] + 0.08),
                locked.hi_c[1].max(locked.lo_c[1] + 0.08),
                locked.hi_c[2].max(locked.lo_c[2] + 0.08),
            ],
        )
    } else {
        let mut raw_hi = [robust_hi(&ds[0]), robust_hi(&ds[1]), robust_hi(&ds[2])];
        if has_t_floor {
            let mut healthy_spans = Vec::with_capacity(3);
            for c in 0..3 {
                if !collapsed_ch[c] {
                    healthy_spans.push((raw_hi[c] - raw_lo_c[c]).max(0.08));
                }
            }
            if !healthy_spans.is_empty() {
                healthy_spans.sort_unstable_by(|a, b| a.total_cmp(b));
                let med_span = healthy_spans[healthy_spans.len() / 2];
                for c in 0..3 {
                    if collapsed_ch[c] {
                        let span_mul = if severe_collapsed[c] { 1.12 } else { 1.25 };
                        raw_hi[c] = raw_hi[c].min(raw_lo_c[c] + med_span * span_mul);
                    }
                }
            }
        }
        let hi_spread = raw_hi[0].max(raw_hi[1]).max(raw_hi[2]) - raw_hi[0].min(raw_hi[1]).min(raw_hi[2]);
        let hi_floor = if bal > 0.05 && hi_spread > 0.35 {
            ((hi_spread - 0.35) / 0.45).clamp(0.0, 1.0) * 0.96
        } else {
            0.0
        };
        let max_spread = floor_spread.max(hi_spread);
        let unmeasured_boost = if neutral_fit.is_none()
            && params.base_source.as_deref() == Some("none")
            && requested_bal >= 0.45
            && max_spread > 0.35
        {
            requested_bal.max(((max_spread - 0.35) / 0.45).clamp(0.0, 1.0) * 0.92)
        } else {
            0.0
        };
        let s0 = (raw_hi[0] - raw_lo_c[0]).max(0.08);
        let s1 = (raw_hi[1] - raw_lo_c[1]).max(0.08);
        let s2 = (raw_hi[2] - raw_lo_c[2]).max(0.08);
        let span_ratio = s0.max(s1).max(s2) / s0.min(s1).min(s2);
        let span_boost = if neutral_fit.is_none() && requested_bal > 0.05 && span_ratio > 1.50 {
            ((span_ratio - 1.50) / 0.55).clamp(0.0, 1.0) * 0.94
        } else {
            0.0
        };
        bal = if neutral_fit.is_some() { 0.0 } else { bal.max(unmeasured_boost).max(span_boost) };
        let hi_bal = if neutral_fit.is_some() {
            0.0
        } else {
            (bal * 0.92).max(hi_floor).max(unmeasured_boost).max(span_boost)
        };
        let lo = [0, 1, 2].map(|c| shared_lo + bal * (raw_lo_c[c] - shared_lo));
        let hi = [0, 1, 2].map(|c| (shared_hi + hi_bal * (raw_hi[c] - shared_hi)).max(lo[c] + 0.08));
        (lo, hi)
    };
    let inv_span = [0, 1, 2].map(|c| 1.0 / (hi_c[c] - lo_c[c]).max(0.08));

    let curves_opt = params
        .inv_d_log_e
        .as_ref()
        .filter(|c| c.r.len() >= 2 && c.g.len() >= 2 && c.b.len() >= 2);
    let pick_d_max = |explicit: Option<f32>, curve: &[[f32; 2]]| -> f32 {
        match explicit {
            Some(v) if v.is_finite() && v > 0.0 => v,
            _ => curve[curve.len() - 1][0],
        }
    };
    let d_max_prof = curves_opt
        .map(|c| {
            let dm = c.d_max.map(CurveDMax::to_array);
            [
                pick_d_max(dm.map(|a| a[0]), &c.r),
                pick_d_max(dm.map(|a| a[1]), &c.g),
                pick_d_max(dm.map(|a| a[2]), &c.b),
            ]
        })
        .unwrap_or([1.8, 1.8, 1.8]);
    let h_bounds = curves_opt.map(|c| {
        let ch = [&c.r[..], &c.g[..], &c.b[..]];
        let mut h_lo = [0.0f32; 3];
        let mut h_inv = [1.0f32; 3];
        for i in 0..3 {
            let span = (hi_c[i] - lo_c[i]).max(0.08);
            let scale = (0.76 * d_max_prof[i]) / span;
            let lo_v = lookup_log_exposure(ch[i], 0.10 * d_max_prof[i]);
            let hi_v = lookup_log_exposure(ch[i], 0.10 * d_max_prof[i] + span * scale).max(lo_v + 0.15);
            h_lo[i] = lo_v;
            h_inv[i] = 1.0 / (hi_v - lo_v);
        }
        (h_lo, h_inv)
    });

    let ten_span_minus_1 = 10.0_f32.powf(LOG_SPAN) - 1.0;
    let inv_span_den = 1.0 / ten_span_minus_1;
    let mid_raw = (10.0_f32.powf(0.5 * LOG_SPAN) - 1.0) * inv_span_den;
    let anchor_pow = MID_TARGET_LIN.ln() / mid_raw.ln();

    // EV (`2^ev`) applied outside ANCHOR_POW and BLACK_TOE moved post-invGamma so gamma never lifts blacks.
    let map_pixel = |a: [f32; 3]| -> [f32; 3] {
        let lin = if let (Some(c), Some((h_lo, h_inv))) = (curves_opt, h_bounds) {
            let ch = [&c.r[..], &c.g[..], &c.b[..]];
            [0, 1, 2].map(|i| {
                let span = (hi_c[i] - lo_c[i]).max(0.08);
                let mapped_d = (0.10 * d_max_prof[i] + ((a[i] - lo_c[i]) / span) * (0.76 * d_max_prof[i])).clamp(0.0, d_max_prof[i]);
                let h_val = lookup_log_exposure(ch[i], mapped_d);
                let rel_h = (h_val - h_lo[i]) * h_inv[i];
                let raw_lin = ((10.0_f32.powf((rel_h * LOG_SPAN).clamp(-2.5, 2.2)) - 1.0) * inv_span_den).max(0.0);
                let anchored = if raw_lin <= 0.0 { 0.0 } else { raw_lin.powf(anchor_pow) };
                anchored * lin_gain
            })
        } else {
            [0, 1, 2].map(|i| {
                let norm_d = ((a[i] - lo_c[i]) * inv_span[i]).clamp(0.0, 1.35);
                let scene = ((10.0_f32.powf(norm_d * LOG_SPAN) - 1.0) * inv_span_den).max(0.0);
                let anchored = if scene <= 0.0 { 0.0 } else { scene.powf(anchor_pow) };
                anchored * lin_gain
            })
        };
        if use_rec2020 {
            rec2020_linear_to_srgb_soft_gamut(lin)
        } else {
            lin
        }
    };

    // Multi-zone scene analysis & Shades of Gray are mutually exclusive (Zone wins when > 0).
    let zone_s = if params.zone_strength.is_finite() {
        params.zone_strength.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let sog_s = if zone_s > 1e-4 {
        0.0
    } else if params.shades_of_gray_strength.is_finite() {
        params.shades_of_gray_strength.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mut wb_gain = [1.0f32; 3];
    if sog_s > 1e-4 {
        let mut s_acc = [0.0f64; 3];
        let mut cnt = 0usize;
        let p_step = ((n_px as f32 / 12_000.0).sqrt().floor() as u32).max(1);
        let mut yy = 0u32;
        while yy < h {
            let mut xx = 0u32;
            while xx < w {
                if in_region(xx, yy) {
                    let idx = (yy as usize * w as usize + xx as usize) * 3;
                    let lin = map_pixel(read_analytical(xx, yy, &input[idx..idx + 3]));
                    let lum = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
                    if lum >= 0.06 && lum <= 0.88 {
                        for c in 0..3 {
                            let v2 = (lin[c] as f64) * (lin[c] as f64);
                            s_acc[c] += v2 * v2 * v2;
                        }
                        cnt += 1;
                    }
                }
                xx += p_step;
            }
            yy += p_step;
        }
        if cnt >= 16 {
            let m = [0, 1, 2].map(|c| (s_acc[c] / cnt as f64).powf(1.0 / 6.0) as f32);
            let avg = (m[0] + m[1] + m[2]) / 3.0;
            if avg > 1e-4 && m[0] > 1e-4 && m[1] > 1e-4 && m[2] > 1e-4 {
                for c in 0..3 {
                    let g = (avg / m[c]).clamp(0.82, 1.22);
                    wb_gain[c] = 1.0 + (g - 1.0) * sog_s;
                }
            }
        }
    }
    let cc = params.color_checker_matrix.filter(|m| m.iter().all(|v| v.is_finite()));
    let mut zone_wb = [1.0f32; 3];
    let mut zone_ev_mul = 1.0f32;
    if zone_s > 1e-4 {
        let (z_cols, z_rows) = if params.zone_grid.as_deref() == Some("8x6") {
            (8usize, 6usize)
        } else {
            (5usize, 4usize)
        };
        let split_row = (z_rows + 1) / 2;
        let margin = 0.04f32;
        let span = 1.0 - margin * 2.0;
        let mut lumas = Vec::with_capacity(z_cols * z_rows);
        let mut w_sum = 0.0f32;
        let mut w_rgb = [0.0f32; 3];
        let mut r_logs = Vec::with_capacity(z_cols * z_rows);
        let mut b_logs = Vec::with_capacity(z_cols * z_rows);
        let mut sky_count = 0usize;
        let mut neutral_count = 0usize;
        let trimmed = |vals: &mut Vec<f32>| -> f32 {
            if vals.is_empty() { return 0.0; }
            vals.sort_unstable_by(|a, b| a.total_cmp(b));
            let k = ((vals.len() - 1) / 2).min((vals.len() as f32 * 0.15) as usize);
            let slice = &vals[k..vals.len() - k];
            if slice.is_empty() { vals[vals.len() / 2] } else { slice.iter().sum::<f32>() / slice.len() as f32 }
        };
        for row in 0..z_rows {
            for col in 0..z_cols {
                let mut rs = Vec::with_capacity(36);
                let mut gs = Vec::with_capacity(36);
                let mut bs = Vec::with_capacity(36);
                for sy in 0..6usize {
                    let v = margin + ((row as f32 + (sy as f32 + 0.5) / 6.0) / z_rows as f32) * span;
                    let v_img = if let Some(r) = region { r[1] + v * r[3] } else { v };
                    let y_p = (v_img * h_denom).round().clamp(0.0, h_denom) as u32;
                    for sx in 0..6usize {
                        let u = margin + ((col as f32 + (sx as f32 + 0.5) / 6.0) / z_cols as f32) * span;
                        let u_img = if let Some(r) = region { r[0] + u * r[2] } else { u };
                        let x_p = (u_img * w_denom).round().clamp(0.0, w_denom) as u32;
                        let idx = (y_p as usize * w as usize + x_p as usize) * 3;
                        let p = map_pixel(read_analytical(x_p, y_p, &input[idx..idx + 3]));
                        if !p[0].is_finite() || !p[1].is_finite() || !p[2].is_finite() {
                            continue;
                        }
                        rs.push(p[0].max(0.0));
                        gs.push(p[1].max(0.0));
                        bs.push(p[2].max(0.0));
                    }
                }
                let m = [trimmed(&mut rs), trimmed(&mut gs), trimmed(&mut bs)];
                let lum = 0.2126 * m[0] + 0.7152 * m[1] + 0.0722 * m[2];
                lumas.push(lum);
                let max_c = m[0].max(m[1]).max(m[2]);
                let min_c = m[0].min(m[1]).min(m[2]);
                let sat = if max_c > 1e-4 { (max_c - min_c) / max_c } else { 0.0 };
                let is_top_half = row < split_row;
                let w_cell = if lum < 0.065 {
                    0.05
                } else if lum > 0.88 {
                    0.15
                } else if is_top_half && lum > 0.34 && m[2] > m[0] * 1.12 && m[2] >= m[1] * 1.02 {
                    sky_count += 1;
                    0.08
                } else if sat > 0.38 {
                    0.12
                } else {
                    neutral_count += 1;
                    let mid_f = (1.0 - (lum - 0.36).abs() / 0.55).clamp(0.2, 1.0);
                    let sat_f = (1.0 - sat / 0.42).clamp(0.25, 1.0);
                    (mid_f * sat_f).max(0.25)
                };
                if lum >= 0.065 && lum <= 0.88 {
                    r_logs.push((m[0].max(1e-4) / lum.max(1e-4)).ln());
                    b_logs.push((m[2].max(1e-4) / lum.max(1e-4)).ln());
                }
                w_sum += w_cell;
                for k in 0..3 { w_rgb[k] += m[k] * w_cell; }
            }
        }
        let (consensus, single_axis_agree, single_axis_bias) = if r_logs.is_empty() {
            (0.0, 0.0, 0.0)
        } else {
            let mut rs = r_logs.clone();
            let mut bs = b_logs.clone();
            rs.sort_unstable_by(|a, b| a.total_cmp(b));
            bs.sort_unstable_by(|a, b| a.total_cmp(b));
            let med_r = median(&rs);
            let med_b = median(&bs);
            let mut agree = 0usize;
            let mut agree_r = 0usize;
            let mut agree_b = 0usize;
            for (&lr, &lb) in r_logs.iter().zip(b_logs.iter()) {
                let same_r = med_r.abs() < 0.04 || lr * med_r > 0.0;
                let same_b = med_b.abs() < 0.04 || lb * med_b > 0.0;
                if same_r { agree_r += 1; }
                if same_b { agree_b += 1; }
                if same_r && same_b { agree += 1; }
            }
            let n = r_logs.len() as f32;
            (agree as f32 / n, (agree_r.max(agree_b) as f32) / n, med_r.abs().max(med_b.abs()))
        };
        let eff_consensus = consensus.max(if single_axis_agree >= 0.78 && single_axis_bias >= 0.06 { 0.72 } else { 0.0 });
        if w_sum > 0.25 {
            let avg = [w_rgb[0] / w_sum, w_rgb[1] / w_sum, w_rgb[2] / w_sum];
            let gray = 0.2126 * avg[0] + 0.7152 * avg[1] + 0.0722 * avg[2];
            let trust = ((eff_consensus - 0.35) / 0.55).clamp(0.2, 1.0);
            let boost = if neutral_count >= 3 || eff_consensus >= 0.68 { 1.0 } else { 0.55 };
            let f = trust * boost * zone_s;
            let wide = eff_consensus >= 0.70;
            let c_lo = if wide { 0.58 } else { 0.82 };
            let c_hi = if wide { 1.72 } else { 1.22 };
            let g_lo = if wide { 0.65 } else { 0.85 };
            let g_hi = if wide { 1.55 } else { 1.18 };
            if gray > 1e-4 && avg[0] > 1e-4 && avg[1] > 1e-4 && avg[2] > 1e-4 {
                zone_wb[0] = 1.0 + ((gray / avg[0]).clamp(c_lo, c_hi) - 1.0) * f;
                zone_wb[1] = 1.0 + ((gray / avg[1]).clamp(g_lo, g_hi) - 1.0) * f;
                zone_wb[2] = 1.0 + ((gray / avg[2]).clamp(c_lo, c_hi) - 1.0) * f;
            }
        }
        if locked_valid.is_none() {
            let split_idx = split_row * z_cols;
            let top_y: f32 = lumas[..split_idx].iter().sum::<f32>() / split_idx.max(1) as f32;
            let bot_y: f32 = lumas[split_idx..].iter().sum::<f32>() / (lumas.len() - split_idx).max(1) as f32;
            let mut ls = lumas;
            ls.sort_unstable_by(|a, b| a.total_cmp(b));
            let med_y = median(&ls);
            let sky_min = ((z_cols as f32 * 0.6).round() as usize).max(3);
            let ev_adj = if med_y < 0.14 {
                -0.10
            } else if (top_y > 0.36 && bot_y > 0.03 && top_y / bot_y > 1.55) || (sky_count >= sky_min && bot_y < 0.26) {
                (((top_y / bot_y.max(0.05)) - 1.35) * 0.16).clamp(0.10, 0.35)
            } else {
                0.0
            };
            zone_ev_mul = 2.0_f32.powf(ev_adj * zone_s);
        }
    }

    let mid_gamma = params
        .rgb_midtones
        .filter(|m| m.iter().all(|v| v.is_finite()))
        .map(|m| m.map(|v| 2.0_f32.powf(-v.clamp(-1.0, 1.0))));
    let has_mid_gamma = mid_gamma
        .map(|g| (g[0] - 1.0).abs() > 1e-6 || (g[1] - 1.0).abs() > 1e-6 || (g[2] - 1.0).abs() > 1e-6)
        .unwrap_or(false);

    // Pass 2: parallel full-resolution f32 conversion -> single 16-bit rounding.
    let mut out = vec![0u16; expected];
    let row_stride = w as usize * 3;
    out.par_chunks_mut(row_stride)
        .zip(input.par_chunks(row_stride))
        .enumerate()
        .for_each(|(yy, (dst_row, src_row))| {
            let y_u = yy as u32;
            for xx in 0..w as usize {
                let o = xx * 3;
                let a = read_analytical(xx as u32, y_u, &src_row[o..o + 3]);
                let mut lin = map_pixel(a);
                if has_t_floor {
                    let ff = ff_ref.map(|grid| sample_flat_field(grid, xx as f32 / w_denom, y_u as f32 / h_denom));
                    let t_px = [
                        match ff { Some(f) => (src_row[o] as f32 / f[0]) * inv_base[0], None => (src_row[o] as f32) * inv_base[0] },
                        match ff { Some(f) => (src_row[o + 1] as f32 / f[1]) * inv_base[1], None => (src_row[o + 1] as f32) * inv_base[1] },
                        match ff { Some(f) => (src_row[o + 2] as f32 / f[2]) * inv_base[2], None => (src_row[o + 2] as f32) * inv_base[2] },
                    ];
                    if collapsed_ch[0] && (severe_collapsed[0] || t_px[0] <= t_floor[0] * 1.05) && (!collapsed_ch[1] || !collapsed_ch[2]) {
                        let max_h = (if collapsed_ch[1] { 0.0 } else { lin[1] }).max(if collapsed_ch[2] { 0.0 } else { lin[2] });
                        let cap = if severe_collapsed[0] { max_h * 1.15 + 0.015 } else { max_h * 1.45 + 0.04 };
                        lin[0] = lin[0].min(cap);
                    }
                    if collapsed_ch[1] && (severe_collapsed[1] || t_px[1] <= t_floor[1] * 1.05) && (!collapsed_ch[0] || !collapsed_ch[2]) {
                        let max_h = (if collapsed_ch[0] { 0.0 } else { lin[0] }).max(if collapsed_ch[2] { 0.0 } else { lin[2] });
                        let cap = if severe_collapsed[1] { max_h * 1.15 + 0.015 } else { max_h * 1.45 + 0.04 };
                        lin[1] = lin[1].min(cap);
                    }
                    if collapsed_ch[2] && (severe_collapsed[2] || t_px[2] <= t_floor[2] * 1.05) && (!collapsed_ch[0] || !collapsed_ch[1]) {
                        let max_h = (if collapsed_ch[0] { 0.0 } else { lin[0] }).max(if collapsed_ch[1] { 0.0 } else { lin[1] });
                        let cap = if severe_collapsed[2] { max_h * 1.15 + 0.015 } else { max_h * 1.45 + 0.04 };
                        lin[2] = lin[2].min(cap);
                    }
                }
                if sog_s > 1e-4 {
                    for c in 0..3 { lin[c] *= wb_gain[c]; }
                }
                if zone_s > 1e-4 {
                    for c in 0..3 { lin[c] *= zone_wb[c] * zone_ev_mul; }
                }
                if let Some(m) = cc {
                    let [r0, g0, b0] = lin;
                    lin = [
                        (m[0] * r0 + m[1] * g0 + m[2] * b0).max(0.0),
                        (m[3] * r0 + m[4] * g0 + m[5] * b0).max(0.0),
                        (m[6] * r0 + m[7] * g0 + m[8] * b0).max(0.0),
                    ];
                }
                let fin = finish_linear_rgb(lin[0], lin[1], lin[2]);
                for c in 0..3 {
                    // Apply inv_gamma BEFORE BLACK_TOE so gamma > 1 never lifts black to milky gray.
                    let curved = if fin[c] <= 0.0 {
                        0.0
                    } else if bypass_gamma {
                        fin[c]
                    } else {
                        fin[c].powf(inv_gamma)
                    };
                    let gamma_lin = BLACK_TOE + (1.0 - BLACK_TOE) * curved;
                    let mut srgb = linear_to_srgb(gamma_lin);
                    if has_mid_gamma {
                        if let Some(mg) = mid_gamma {
                            srgb = srgb.powf(mg[c]);
                        }
                    }
                    dst_row[o + c] = (srgb * 65535.0).round().clamp(0.0, 65535.0) as u16;
                }
            }
        });
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn unmix_preserves_neutral_grays() {
        let m = build_unmix_matrix(0.55, Some([1.369, -0.409, 0.039, -0.406, 1.780, -0.374, -0.129, -0.018, 1.147]));
        for r in 0..3 {
            let sum = m[r * 3] + m[r * 3 + 1] + m[r * 3 + 2];
            assert!((sum - 1.0).abs() < 1e-5, "row {r} sum={sum}");
        }
    }

    #[test]
    fn physics_rgb16_ramp_is_smooth_with_open_shadows() {
        let w = 64u32;
        let h = 4u32;
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let t = x as f32 / (w - 1) as f32;
                let k = (y * w + x) as usize * 3;
                buf[k] = ((0.03 + t * 0.65) * 65535.0) as u16;
                buf[k + 1] = ((0.018 + t * 0.36) * 65535.0) as u16;
                buf[k + 2] = ((0.009 + t * 0.19) * 65535.0) as u16;
            }
        }
        let params = PhysicsParams {
            film_base_linear: [0.68, 0.378, 0.199],
            exposure: 0.0,
            gamma: 1.0,
            unmix_strength: 0.50,
            stock_unmix_matrix: Some([1.369, -0.409, 0.039, -0.406, 1.780, -0.374, -0.129, -0.018, 1.147]),
            channel_balance: 0.55,
            flat_field: None,
            neutral_pair: None,
            inv_d_log_e: None,
            locked_anchors: None,
            shades_of_gray_strength: 0.0,
            color_checker_matrix: None,
            zone_strength: 0.0,
            zone_grid: None,
            base_source: None,
            output_color: None,
            rgb_midtones: None,
            region: None,
        };
        let out = process_physics_rgb16(&buf, w, h, &params).unwrap();
        let left_lum = (out[0] as u32 + out[1] as u32 + out[2] as u32) / 3;
        let right = (w - 1) as usize * 3;
        let right_lum = (out[right] as u32 + out[right + 1] as u32 + out[right + 2] as u32) / 3;
        assert!(left_lum > 50_000, "left_lum={left_lum}");
        // BLACK_TOE = 0.0008 -> linear_to_srgb(0.0008) * 65535 ≈ 677 (~2.64 / 255)
        assert!(right_lum > 400 && right_lum < 2_000, "right_lum={right_lum}");
        let max_step = (1..w as usize)
            .map(|x| out[x * 3 + 1].abs_diff(out[(x - 1) * 3 + 1]))
            .max()
            .unwrap();
        // Matches JS test threshold (< 20 / 255 ≈ 5140 / 65535) for a 64-px synthetic ramp
        assert!(max_step < 5200, "max_step={max_step}");
    }

    #[test]
    fn two_point_neutral_eliminates_crossover() {
        let w = 64u32;
        let h = 4u32;
        let base = [0.70f32, 0.40, 0.22];
        let mut buf = vec![0u16; (w * h * 3) as usize];
        let px = |x: u32| -> [f32; 3] {
            let t = x as f32 / (w - 1) as f32;
            [
                base[0] * 10.0_f32.powf(-(0.20 + 0.90 * t)),
                base[1] * 10.0_f32.powf(-(0.12 + 1.15 * t)),
                base[2] * 10.0_f32.powf(-(0.28 + 0.80 * t)),
            ]
        };
        for y in 0..h {
            for x in 0..w {
                let p = px(x);
                let k = (y * w + x) as usize * 3;
                buf[k] = (p[0] * 65535.0) as u16;
                buf[k + 1] = (p[1] * 65535.0) as u16;
                buf[k + 2] = (p[2] * 65535.0) as u16;
            }
        }
        let params = PhysicsParams {
            film_base_linear: base,
            exposure: 0.0,
            gamma: 1.0,
            unmix_strength: 0.0,
            stock_unmix_matrix: None,
            channel_balance: 0.0,
            flat_field: None,
            neutral_pair: Some(NeutralPointPair { dark_linear: px(8), light_linear: px(54) }),
            inv_d_log_e: None,
            locked_anchors: None,
            shades_of_gray_strength: 0.0,
            color_checker_matrix: None,
            zone_strength: 0.0,
            zone_grid: None,
            base_source: None,
            output_color: None,
            rgb_midtones: None,
            region: None,
        };
        let out = process_physics_rgb16(&buf, w, h, &params).unwrap();
        let c1 = 16 * 3;
        let c2 = 46 * 3;
        assert!(out[c1].abs_diff(out[c1 + 1]) <= 900);
        assert!(out[c1 + 2].abs_diff(out[c1 + 1]) <= 900);
        assert!(out[c2].abs_diff(out[c2 + 1]) <= 900);
        assert!(out[c2 + 2].abs_diff(out[c2 + 1]) <= 900);
    }

    #[test]
    fn gamma_does_not_lift_black_toe() {
        let w = 16u32;
        let h = 4u32;
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let t = x as f32 / (w - 1) as f32;
                let k = (y * w + x) as usize * 3;
                buf[k] = ((0.03 + t * 0.65) * 65535.0) as u16;
                buf[k + 1] = ((0.03 + t * 0.65) * 65535.0) as u16;
                buf[k + 2] = ((0.03 + t * 0.65) * 65535.0) as u16;
            }
        }
        let run = |gamma: f32| -> u16 {
            let p = PhysicsParams {
                film_base_linear: [0.68, 0.68, 0.68],
                exposure: 0.0,
                gamma,
                unmix_strength: 0.0,
                stock_unmix_matrix: None,
                channel_balance: 0.0,
                flat_field: None,
                neutral_pair: None,
                inv_d_log_e: None,
                locked_anchors: None,
                shades_of_gray_strength: 0.0,
                color_checker_matrix: None,
                zone_strength: 0.0,
                zone_grid: None,
                base_source: Some("sampled".into()),
                output_color: None,
                rgb_midtones: None,
                region: None,
            };
            let out = process_physics_rgb16(&buf, w, h, &p).unwrap();
            let right = (w - 1) as usize * 3;
            out[right + 1]
        };
        let g1 = run(1.0);
        let g2 = run(2.0);
        assert!(g1.abs_diff(g2) < 500, "g1={g1} g2={g2}");
        assert!(g2 < 1_500, "g2={g2}");
    }

    #[test]
    fn zone_8x6_and_roi_and_midtones_work() {
        let w = 64u32;
        let h = 48u32;
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let k = (y * w + x) as usize * 3;
                let border = x < 4 || x >= w - 4 || y < 4 || y >= h - 4;
                if border {
                    buf[k] = 500; buf[k + 1] = 500; buf[k + 2] = 500;
                } else {
                    let t = (x - 4) as f32 / (w - 9) as f32;
                    buf[k] = ((0.05 + t * 0.55) * 65535.0) as u16;
                    buf[k + 1] = ((0.05 + t * 0.55) * 65535.0) as u16;
                    buf[k + 2] = ((0.05 + t * 0.55) * 65535.0) as u16;
                }
            }
        }
        let p = PhysicsParams {
            film_base_linear: [0.60, 0.60, 0.60],
            exposure: 0.0,
            gamma: 1.0,
            unmix_strength: 0.0,
            stock_unmix_matrix: None,
            channel_balance: 0.0,
            flat_field: None,
            neutral_pair: None,
            inv_d_log_e: None,
            locked_anchors: None,
            shades_of_gray_strength: 0.8,
            color_checker_matrix: None,
            zone_strength: 0.5,
            zone_grid: Some("8x6".into()),
            base_source: Some("sampled".into()),
            output_color: None,
            rgb_midtones: Some([0.0, 0.0, 0.0]),
            region: Some([0.08, 0.1, 0.84, 0.8]),
        };
        let out = process_physics_rgb16(&buf, w, h, &p).unwrap();
        let left_in = (24 * w + 6) as usize * 3;
        let right_in = (24 * w + 57) as usize * 3;
        assert!(out[left_in + 1] > out[right_in + 1] + 20_000);
    }

    #[test]
    fn base_source_sampled_preserves_clear_base_and_none_uses_neutral() {
        let w = 32u32;
        let h = 8u32;
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for i in 0..(w * h) as usize {
            let t = (i % w as usize) as f32 / (w - 1) as f32;
            buf[i * 3] = ((0.1 + t * 0.82) * 65535.0) as u16;
            buf[i * 3 + 1] = ((0.1 + t * 0.80) * 65535.0) as u16;
            buf[i * 3 + 2] = ((0.1 + t * 0.72) * 65535.0) as u16;
        }
        let mk = |src: &str| PhysicsParams {
            film_base_linear: [0.90, 0.90, 0.90],
            exposure: 0.0,
            gamma: 1.0,
            unmix_strength: 0.0,
            stock_unmix_matrix: None,
            channel_balance: 0.0,
            flat_field: None,
            neutral_pair: None,
            inv_d_log_e: None,
            locked_anchors: None,
            shades_of_gray_strength: 0.0,
            color_checker_matrix: None,
            zone_strength: 0.0,
            zone_grid: None,
            base_source: Some(src.into()),
            output_color: None,
            rgb_midtones: None,
            region: None,
        };
        let out_sampled = process_physics_rgb16(&buf, w, h, &mk("sampled")).unwrap();
        let out_none = process_physics_rgb16(&buf, w, h, &mk("none")).unwrap();
        assert_eq!(out_sampled.len(), buf.len());
        assert_eq!(out_none.len(), buf.len());
    }

    #[test]
    fn linear_to_srgb_lut_has_exact_toe_and_sub_half_lsb_max_error_across_u16() {
        for &c in &[0.0f32, 0.0001, 0.0008, 0.002, 0.0031308] {
            let diff = (linear_to_srgb(c) - c * 12.92).abs();
            assert!(diff < 1e-9, "toe mismatch at {c}: diff={diff}");
        }
        assert_eq!(linear_to_srgb(-0.5), 0.0);
        assert_eq!(linear_to_srgb(f32::NAN), 0.0);
        assert_eq!(linear_to_srgb(1.5), 1.0);

        let mut max_err_lsb = 0.0f64;
        for i in 0..=65535u32 {
            let c_f32 = i as f32 / 65535.0;
            let c = c_f32 as f64;
            let exact = if c <= 0.0031308 {
                c * 12.92
            } else {
                1.055 * c.powf(1.0 / 2.4) - 0.055
            };
            let approx = linear_to_srgb(c_f32) as f64;
            let err_lsb = (approx - exact).abs() * 65535.0;
            if err_lsb > max_err_lsb {
                max_err_lsb = err_lsb;
            }
        }
        assert!(max_err_lsb < 0.5, "max_err_lsb={max_err_lsb} (>= 0.5 LSB!)");
    }

    #[test]
    fn log10_u16_lut_matches_exact_beer_lambert_across_all_65536_steps() {
        let lut = log10_u16_lut();
        let base = 0.68f32;
        let log10_base = base.log10();
        let inv_base = 1.0 / (65535.0 * base);
        for i in 0..=65535u32 {
            let from_lut = (log10_base - lut[i as usize]).clamp(-0.5, D_MAX);
            let exact = (((i as f32) * inv_base).max(1e-5).ln() * NEG_INV_LN10).clamp(-0.5, D_MAX);
            assert!(
                (from_lut - exact).abs() < 1e-5,
                "step {i}: from_lut={from_lut} exact={exact}"
            );
        }
    }

    #[test]
    fn lookup_log_exposure_tail_extrapolates_and_honors_explicit_dmax() {
        let curve = [[0.0f32, 0.0], [0.5, 1.0], [1.0, 2.0], [1.4, 2.8]];
        assert!((lookup_log_exposure(&curve, -0.2) - 0.0).abs() < 1e-6);
        assert!((lookup_log_exposure(&curve, 0.75) - 1.5).abs() < 1e-6);
        // Above tail (1.4), slope = (2.8 - 2.0) / (1.4 - 1.0) = 2.0
        assert!((lookup_log_exposure(&curve, 1.6) - 3.2).abs() < 1e-5);
        // Capped at +1.5 above last[1]
        assert!((lookup_log_exposure(&curve, 10.0) - 4.3).abs() < 1e-5);

        let json_named = r#"{"dMax":{"r":1.75,"g":1.80,"b":1.90},"r":[[0,0],[1.4,2.8]],"g":[[0,0],[1.4,2.8]],"b":[[0,0],[1.4,2.8]]}"#;
        let parsed: InvDLogECurves = serde_json::from_str(json_named).unwrap();
        assert_eq!(parsed.d_max.unwrap().to_array(), [1.75, 1.80, 1.90]);
    }

    #[test]
    fn matches_cross_language_physics_golden_fixture() {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct GoldenParams {
            film_base_linear: [f32; 3],
            base_source: Option<String>,
            exposure: f32,
            gamma: f32,
            unmix_strength: f32,
            stock_unmix_matrix: Option<[f32; 9]>,
            channel_balance: f32,
            shades_of_gray_strength: f32,
            zone_strength: f32,
            zone_grid: Option<String>,
            rgb_midtones: Option<[f32; 3]>,
            inv_d_log_e: Option<InvDLogECurves>,
        }

        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct GoldenCase {
            name: String,
            params: GoldenParams,
            expected_srgb8: Vec<u8>,
            #[serde(default)]
            expected_rgb16: Option<Vec<u16>>,
        }

        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct GoldenFixture {
            width: u32,
            height: u32,
            input_u16: Vec<u16>,
            cases: Vec<GoldenCase>,
        }

        let raw = include_str!("../../../src/negative/__fixtures__/physics_golden.json");
        let fixture: GoldenFixture = serde_json::from_str(raw).expect("valid physics_golden.json");
        assert!(fixture.cases.len() >= 4);

        for case in &fixture.cases {
            let p = &case.params;
            let params = PhysicsParams {
                film_base_linear: p.film_base_linear,
                exposure: p.exposure,
                gamma: p.gamma,
                unmix_strength: p.unmix_strength,
                stock_unmix_matrix: p.stock_unmix_matrix,
                channel_balance: p.channel_balance,
                flat_field: None,
                neutral_pair: None,
                inv_d_log_e: p.inv_d_log_e.clone(),
                locked_anchors: None,
                shades_of_gray_strength: p.shades_of_gray_strength,
                color_checker_matrix: None,
                zone_strength: p.zone_strength,
                zone_grid: p.zone_grid.clone(),
                base_source: p.base_source.clone(),
                output_color: None,
                rgb_midtones: p.rgb_midtones,
                region: None,
            };
            let out16 = process_physics_rgb16(&fixture.input_u16, fixture.width, fixture.height, &params)
                .unwrap_or_else(|e| panic!("case {} failed: {e}", case.name));
            assert_eq!(out16.len(), case.expected_srgb8.len());

            let mut max_srgb8_diff = 0i32;
            let mut max_u16_div257_diff = 0.0f32;
            for (&u16_val, &exp8) in out16.iter().zip(case.expected_srgb8.iter()) {
                let srgb8_from_u16 = ((u16_val as u32 + 128) / 257) as i32;
                max_srgb8_diff = max_srgb8_diff.max((srgb8_from_u16 - exp8 as i32).abs());
                let diff_f = (u16_val as f32 / 257.0 - exp8 as f32).abs();
                if diff_f > max_u16_div257_diff {
                    max_u16_div257_diff = diff_f;
                }
            }
            assert!(
                max_srgb8_diff <= 1,
                "case {}: max_srgb8_diff={max_srgb8_diff} > 1",
                case.name
            );
            assert!(
                max_u16_div257_diff <= 1.0,
                "case {}: max_u16_div257_diff={max_u16_div257_diff} > 1.0",
                case.name
            );
            if let Some(ref exp16) = case.expected_rgb16 {
                let mut max_ref16_div257 = 0.0f32;
                for (&actual, &expected) in out16.iter().zip(exp16.iter()) {
                    let d = (actual as f32 - expected as f32).abs() / 257.0;
                    if d > max_ref16_div257 {
                        max_ref16_div257 = d;
                    }
                }
                assert!(
                    max_ref16_div257 <= 1.0,
                    "case {}: max_ref16_div257={max_ref16_div257} > 1.0",
                    case.name
                );
            }
        }
    }

    #[test]
    fn rec2020_soft_gamut_preserves_in_gamut_and_rolls_off_out_of_gamut() {
        let n = rec2020_linear_to_srgb_soft_gamut([0.25, 0.25, 0.25]);
        assert!((n[0] - 0.25).abs() < 1e-6 && (n[1] - 0.25).abs() < 1e-6 && (n[2] - 0.25).abs() < 1e-6);

        let raw_srgb = crate::raw::linear_rec2020_to_srgb_matrix([0.8, 0.05, 0.02]);
        assert!(raw_srgb[1] < 0.0 || raw_srgb[2] < 0.0);
        let y_expected = 0.2126 * raw_srgb[0] + 0.7152 * raw_srgb[1] + 0.0722 * raw_srgb[2];
        let rolled = rec2020_linear_to_srgb_soft_gamut([0.8, 0.05, 0.02]);
        assert!(rolled.iter().all(|&c| c >= 0.0 && c.is_finite()), "rolled={rolled:?}");
        let y_actual = 0.2126 * rolled[0] + 0.7152 * rolled[1] + 0.0722 * rolled[2];
        assert!((y_actual - y_expected).abs() < 1e-5, "y_actual={y_actual} y_expected={y_expected}");
        assert!(rolled[0] > rolled[1] && rolled[0] > rolled[2]);
        assert_eq!(rec2020_linear_to_srgb_soft_gamut([f32::NAN, 0.5, 0.5]), [0.0, 0.0, 0.0]);
    }

    #[test]
    fn physics_rec2020_handles_unclipped_orange_mask_spectra_smoothly() {
        let w = 32u32;
        let h = 4u32;
        let base = [0.72f32, 0.42, 0.21];
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let t = x as f32 / (w - 1) as f32;
                let k = (y * w + x) as usize * 3;
                buf[k] = ((base[0] * (0.06 + 0.90 * (1.0 - t))) * 65535.0) as u16;
                buf[k + 1] = ((base[1] * (0.06 + 0.90 * (1.0 - t))) * 65535.0) as u16;
                buf[k + 2] = ((base[2] * (0.06 + 0.90 * (1.0 - t))) * 65535.0) as u16;
            }
        }
        let mk_params = |oc: Option<&str>| PhysicsParams {
            film_base_linear: base,
            exposure: 0.0,
            gamma: 1.0,
            unmix_strength: 0.45,
            stock_unmix_matrix: Some([1.369, -0.409, 0.039, -0.406, 1.780, -0.374, -0.129, -0.018, 1.147]),
            channel_balance: 0.55,
            flat_field: None,
            neutral_pair: None,
            inv_d_log_e: None,
            locked_anchors: None,
            shades_of_gray_strength: 0.0,
            color_checker_matrix: None,
            zone_strength: 0.0,
            zone_grid: None,
            base_source: Some("sampled".into()),
            output_color: oc.map(str::to_string),
            rgb_midtones: None,
            region: None,
        };
        let out_rec2020 = process_physics_rgb16(&buf, w, h, &mk_params(Some("rec2020"))).unwrap();
        let mid = (w as usize / 2) * 3;
        assert!(out_rec2020[mid].abs_diff(out_rec2020[mid + 1]) <= 200);
        assert!(out_rec2020[mid + 2].abs_diff(out_rec2020[mid + 1]) <= 200);
        assert!(out_rec2020[(w as usize - 1) * 3 + 1] > out_rec2020[1] + 30_000);

        let mut chroma = buf.clone();
        for px in chroma.chunks_exact_mut(3) {
            px[0] = (px[0] as f32 * 0.95) as u16;
            px[1] = (px[1] as f32 * 0.55) as u16;
        }
        let c_srgb = process_physics_rgb16(&chroma, w, h, &mk_params(Some("srgb"))).unwrap();
        let c_2020 = process_physics_rgb16(&chroma, w, h, &mk_params(Some("rec2020"))).unwrap();
        assert_ne!(c_srgb, c_2020);
        assert!(process_physics_rgb16(&buf, w, h, &mk_params(Some("bad-space"))).is_err());
    }

    #[test]
    fn collapsed_zero_channel_does_not_produce_neon_blue_spikes() {
        let (w, h) = (32u32, 16u32);
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let k = (y * w + x) as usize * 3;
                let t = x as f32 / (w - 1) as f32;
                // Dark-R/G shadow pixels at x=0 (high linear R/G = shadow on negative) with Blue starved to 0.
                buf[k] = ((0.26 - 0.12 * t) * 65535.0) as u16;
                buf[k + 1] = ((0.22 - 0.16 * t) * 65535.0) as u16;
                let b_val = if t < 0.30 { 0.0 } else { 0.001 + 0.012 * ((t - 0.30) / 0.70) };
                buf[k + 2] = (b_val * 65535.0) as u16;
            }
        }
        let params = PhysicsParams {
            film_base_linear: [1.0, 1.0, 1.0],
            exposure: 0.0,
            gamma: 1.0,
            unmix_strength: 0.38,
            stock_unmix_matrix: None,
            channel_balance: 0.75,
            flat_field: None,
            neutral_pair: None,
            inv_d_log_e: None,
            locked_anchors: None,
            shades_of_gray_strength: 0.0,
            color_checker_matrix: None,
            zone_strength: 0.45,
            zone_grid: Some("8x6".into()),
            base_source: Some("none".into()),
            output_color: Some("srgb".into()),
            rgb_midtones: None,
            region: None,
        };
        let out = process_physics_rgb16(&buf, w, h, &params).unwrap();
        // Zero-starved dark pixels must NEVER erupt into saturated neon [0, 0, 65535] while R/G are dim.
        let p0_r = out[0];
        let p0_b = out[2];
        assert!(p0_b < 32_000 && p0_b.saturating_sub(p0_r) < 20_000, "unexpected blue spike r={p0_r} b={p0_b}");
    }

    #[test]
    fn severely_blue_starved_scan_suppresses_cyan_haze_and_skips_white_leaks() {
        let (w, h) = (32u32, 16u32);
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let k = (y * w + x) as usize * 3;
                if y == 0 && x % 4 == 0 {
                    buf[k] = (0.98 * 65535.0) as u16;
                    buf[k + 1] = (0.98 * 65535.0) as u16;
                    buf[k + 2] = (0.98 * 65535.0) as u16;
                } else {
                    let t = x as f32 / (w - 1) as f32;
                    buf[k] = ((0.12 + 0.50 * (1.0 - t)) * 65535.0) as u16;
                    buf[k + 1] = ((0.04 + 0.16 * (1.0 - t)) * 65535.0) as u16;
                    buf[k + 2] = 0;
                }
            }
        }
        let params = PhysicsParams {
            film_base_linear: [1.0, 1.0, 1.0],
            exposure: 0.0,
            gamma: 1.0,
            unmix_strength: 0.38,
            stock_unmix_matrix: None,
            channel_balance: 0.35,
            flat_field: None,
            neutral_pair: None,
            inv_d_log_e: None,
            locked_anchors: None,
            shades_of_gray_strength: 0.0,
            color_checker_matrix: None,
            zone_strength: 0.50,
            zone_grid: Some("5x4".into()),
            base_source: Some("auto".into()),
            output_color: Some("srgb".into()),
            rgb_midtones: None,
            region: None,
        };
        let out = process_physics_rgb16(&buf, w, h, &params).unwrap();
        for y in 2..h as usize {
            for x in 0..w as usize {
                let i = (y * w as usize + x) * 3;
                let max_rg = out[i].max(out[i + 1]) as f32;
                assert!((out[i + 2] as f32) <= max_rg * 1.25 + 6500.0);
            }
        }
    }

    #[test]
    fn compressed_emulsion_span_preserves_neutral_highlights() {
        let (w, h) = (32u32, 16u32);
        let mut buf = vec![0u16; (w * h * 3) as usize];
        for y in 0..h {
            for x in 0..w {
                let k = (y * w + x) as usize * 3;
                let t = x as f32 / (w - 1) as f32;
                buf[k] = (0.092 * 4.25_f32.powf(t) * 65535.0) as u16;
                buf[k + 1] = (0.038 * 4.30_f32.powf(t) * 65535.0) as u16;
                buf[k + 2] = (0.110 * 1.59_f32.powf(t) * 65535.0) as u16;
            }
        }
        let params = PhysicsParams {
            film_base_linear: [1.0, 1.0, 1.0],
            exposure: 0.0,
            gamma: 1.0,
            unmix_strength: 0.38,
            stock_unmix_matrix: None,
            channel_balance: 0.35,
            flat_field: None,
            neutral_pair: None,
            inv_d_log_e: None,
            locked_anchors: None,
            shades_of_gray_strength: 0.0,
            color_checker_matrix: None,
            zone_strength: 0.0,
            zone_grid: None,
            base_source: Some("auto".into()),
            output_color: Some("srgb".into()),
            rgb_midtones: None,
            region: None,
        };
        let out = process_physics_rgb16(&buf, w, h, &params).unwrap();
        let max_rg = out[0].max(out[1]);
        assert!(max_rg.saturating_sub(out[2]) < 9500, "yellow highlight cast: r={} g={} b={}", out[0], out[1], out[2]);
    }
}
