//! Unified Rust `f32` physics-based negative conversion engine (Fase 2 — Fysikk v2).
//!
//! Mirrors `src/negative/negativePhysics.ts` line-for-line in mathematical formula so
//! preview, single export, and full-resolution 16-bit batch TIFF produce matching results
//! without 8-bit roundtrips or uninterpolated LUT quantization.

use rayon::prelude::*;
use serde::Deserialize;

const D_MAX: f32 = 4.0;
const NEG_INV_LN10: f32 = -std::f32::consts::LOG10_E;
const LOG_SPAN: f32 = 0.96;
const MID_TARGET_LIN: f32 = 0.18;
const BLACK_TOE: f32 = 0.008;
const SHOULDER: f32 = 0.70;
const SHOULDER_SPAN: f32 = 1.0 - SHOULDER;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FlatFieldGrid {
    pub width: usize,
    pub height: usize,
    pub rgb: Vec<f32>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NeutralPointPair {
    pub dark_linear: [f32; 3],
    pub light_linear: [f32; 3],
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
}

#[inline]
pub fn srgb_to_linear(v: f32) -> f32 {
    let c = v.clamp(0.0, 1.0);
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

#[inline]
pub fn linear_to_srgb(v: f32) -> f32 {
    let c = v.clamp(0.0, 1.0);
    if c <= 0.0031308 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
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
        out[c] = (top * (1.0 - ty) + bot * ty).max(0.25);
    }
    out
}

fn solve_two_point_neutral(
    pair: &NeutralPointPair,
    inv_base: [f32; 3],
    unmix: [f32; 9],
) -> Option<([f32; 3], [f32; 3])> {
    let to_a = |rgb: [f32; 3]| -> [f32; 3] {
        let r = ((rgb[0] * inv_base[0]).max(1e-5).ln() * NEG_INV_LN10).clamp(0.0, D_MAX);
        let g = ((rgb[1] * inv_base[1]).max(1e-5).ln() * NEG_INV_LN10).clamp(0.0, D_MAX);
        let b = ((rgb[2] * inv_base[2]).max(1e-5).ln() * NEG_INV_LN10).clamp(0.0, D_MAX);
        [
            (unmix[0] * r + unmix[1] * g + unmix[2] * b).max(0.0),
            (unmix[3] * r + unmix[4] * g + unmix[5] * b).max(0.0),
            (unmix[6] * r + unmix[7] * g + unmix[8] * b).max(0.0),
        ]
    };
    let d1 = to_a(pair.dark_linear);
    let d2 = to_a(pair.light_linear);
    let ref1 = 0.2126 * d1[0] + 0.7152 * d1[1] + 0.0722 * d1[2];
    let ref2 = 0.2126 * d2[0] + 0.7152 * d2[1] + 0.0722 * d2[2];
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

fn estimate_auto_linear_base(input: &[u16], w: u32, h: u32) -> Option<[f32; 3]> {
    let n_px = (w as usize).checked_mul(h as usize)?;
    if n_px < 16 { return None; }
    let step = ((n_px as f32 / 12_000.0).sqrt().floor() as u32).max(1);
    let mut rs = Vec::new();
    let mut gs = Vec::new();
    let mut bs = Vec::new();
    let mut y = 0u32;
    while y < h {
        let mut x = 0u32;
        while x < w {
            let k = (y as usize * w as usize + x as usize) * 3;
            let rv = input[k] as f32 / 65535.0;
            let gv = input[k + 1] as f32 / 65535.0;
            let bv = input[k + 2] as f32 / 65535.0;
            if rv > 1e-4 && gv > 1e-4 && bv > 1e-4 {
                rs.push(rv);
                gs.push(gv);
                bs.push(bv);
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

    let mut base_lin = params.film_base_linear;
    if is_unmeasured_base(base_lin) {
        if let Some(auto) = estimate_auto_linear_base(input, w, h) {
            base_lin = auto;
        }
    }
    let inv_base = [
        1.0 / (65535.0 * base_lin[0].max(1e-4)),
        1.0 / (65535.0 * base_lin[1].max(1e-4)),
        1.0 / (65535.0 * base_lin[2].max(1e-4)),
    ];
    let unmix = build_unmix_matrix(params.unmix_strength, params.stock_unmix_matrix);
    let neutral_fit = params
        .neutral_pair
        .as_ref()
        .and_then(|pair| solve_two_point_neutral(pair, inv_base.map(|v| v * 65535.0), unmix));
    let requested_bal = if neutral_fit.is_some() { 0.0 } else { params.channel_balance.clamp(0.0, 1.0) };
    let ev = if params.exposure.is_finite() { params.exposure.clamp(-4.0, 4.0) } else { 0.0 };
    let gamma = if params.gamma.is_finite() { params.gamma.clamp(0.4, 2.5) } else { 1.0 };
    let inv_gamma = 1.0 / gamma;
    let lin_gain = 2.0_f32.powf(ev);
    let ff_ref = params.flat_field.as_ref();
    let w_denom = (w.saturating_sub(1)).max(1) as f32;
    let h_denom = (h.saturating_sub(1)).max(1) as f32;

    let read_analytical = |x: u32, y: u32, rgb: &[u16]| -> [f32; 3] {
        let ff = ff_ref
            .map(|g| sample_flat_field(g, x as f32 / w_denom, y as f32 / h_denom))
            .unwrap_or([1.0, 1.0, 1.0]);
        let r = (((rgb[0] as f32 / ff[0]) * inv_base[0]).max(1e-5).ln() * NEG_INV_LN10).clamp(0.0, D_MAX);
        let g = (((rgb[1] as f32 / ff[1]) * inv_base[1]).max(1e-5).ln() * NEG_INV_LN10).clamp(0.0, D_MAX);
        let b = (((rgb[2] as f32 / ff[2]) * inv_base[2]).max(1e-5).ln() * NEG_INV_LN10).clamp(0.0, D_MAX);
        let mut a = [
            (unmix[0] * r + unmix[1] * g + unmix[2] * b).max(0.0),
            (unmix[3] * r + unmix[4] * g + unmix[5] * b).max(0.0),
            (unmix[6] * r + unmix[7] * g + unmix[8] * b).max(0.0),
        ];
        if let Some((slope, offset)) = neutral_fit {
            for c in 0..3 {
                a[c] = (slope[c] * a[c] + offset[c]).max(0.0);
            }
        }
        a
    };

    // Pass 1: subsample density distribution for robust black/white anchor points.
    let step = ((n_px as f32 / 18_000.0).sqrt().floor() as u32).max(1);
    let mut ds: [Vec<f32>; 3] = [Vec::new(), Vec::new(), Vec::new()];
    let mut dluma: Vec<f32> = Vec::new();
    let mut y = 0u32;
    while y < h {
        let mut x = 0u32;
        while x < w {
            let idx = (y as usize * w as usize + x as usize) * 3;
            let a = read_analytical(x, y, &input[idx..idx + 3]);
            ds[0].push(a[0]);
            ds[1].push(a[1]);
            ds[2].push(a[2]);
            dluma.push(0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]);
            x += step;
        }
        y += step;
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
    let bal = if neutral_fit.is_some() {
        0.0
    } else if floor_spread > 0.25 {
        requested_bal.max(((floor_spread - 0.25) / 0.30).clamp(0.0, 1.0) * 0.92)
    } else {
        requested_bal
    };
    let lo_c = [0, 1, 2].map(|c| shared_lo + bal * (raw_lo_c[c] - shared_lo));
    let hi_c = [0, 1, 2].map(|c| (shared_hi + bal * (robust_hi(&ds[c]) - shared_hi)).max(lo_c[c] + 0.08));
    let inv_span = [0, 1, 2].map(|c| 1.0 / (hi_c[c] - lo_c[c]).max(0.08));

    let ten_span_minus_1 = 10.0_f32.powf(LOG_SPAN) - 1.0;
    let inv_span_den = 1.0 / ten_span_minus_1;
    let mid_raw = (10.0_f32.powf(0.5 * LOG_SPAN) - 1.0) * inv_span_den;
    let anchor_pow = MID_TARGET_LIN.ln() / mid_raw.ln();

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
                for c in 0..3 {
                    let norm_d = ((a[c] - lo_c[c]) * inv_span[c]).clamp(0.0, 1.35);
                    let scene = ((10.0_f32.powf(norm_d * LOG_SPAN) - 1.0) * inv_span_den).max(0.0) * lin_gain;
                    let anchored = if scene <= 0.0 { 0.0 } else { scene.powf(anchor_pow) };
                    let rolled = if anchored <= SHOULDER {
                        anchored
                    } else {
                        SHOULDER + SHOULDER_SPAN * (1.0 - (-(anchored - SHOULDER) / SHOULDER_SPAN).exp())
                    };
                    let lifted = (BLACK_TOE + (1.0 - BLACK_TOE) * rolled).clamp(0.0, 1.0);
                    let gamma_lin = lifted.powf(inv_gamma);
                    dst_row[o + c] = (linear_to_srgb(gamma_lin) * 65535.0).round().clamp(0.0, 65535.0) as u16;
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
        };
        let out = process_physics_rgb16(&buf, w, h, &params).unwrap();
        let left_lum = (out[0] as u32 + out[1] as u32 + out[2] as u32) / 3;
        let right = (w - 1) as usize * 3;
        let right_lum = (out[right] as u32 + out[right + 1] as u32 + out[right + 2] as u32) / 3;
        assert!(left_lum > 50_000, "left_lum={left_lum}");
        assert!(right_lum > 3_500 && right_lum < 10_000, "right_lum={right_lum}");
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
        };
        let out = process_physics_rgb16(&buf, w, h, &params).unwrap();
        let c1 = 16 * 3;
        let c2 = 46 * 3;
        assert!(out[c1].abs_diff(out[c1 + 1]) <= 900);
        assert!(out[c1 + 2].abs_diff(out[c1 + 1]) <= 900);
        assert!(out[c2].abs_diff(out[c2 + 1]) <= 900);
        assert!(out[c2 + 2].abs_diff(out[c2 + 1]) <= 900);
    }
}
