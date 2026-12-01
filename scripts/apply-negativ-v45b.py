#!/usr/bin/env python3
"""v4.5B phase 1: align TIFF tone mapping with PNG's luminance quantiles."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
p=r/'src-tauri/src/develop/negative_batch_tiff.rs'
if not p.is_file():sys.exit('FEIL: negative_batch_tiff.rs mangler')
s=p.read_text(encoding='utf-8')
if 'v45b_luminance_quantiles' in s:print('v4.5B er allerede installert');sys.exit(0)
start=s.find('    let mut pixels = Vec::with_capacity(input.len());')
end=s.find('    let mut img=ImageBuffer',start)
if start<0 or end<0 or start>=end or 'let mut hist = [[0u32;256];3];' not in s[start:end]:
 sys.exit('AVBRUTT: Uventet TIFF-motor. Ingen filer endret.')
replacement='''    // v45b_luminance_quantiles: match PNG order: invert -> shared luminance
    // percentiles -> exposure/gamma -> per-channel auto balance -> RGB midtones.
    let mut inverted = Vec::with_capacity(input.len());
    let mut lum_hist = [0u32; 256];
    for rgb in input.chunks_exact(3) {
        let mut v = [0f32; 3];
        for c in 0..3 {
            v[c] = (1.0 - (rgb[c] as f32 / 65535.0) / base[c]).clamp(0.0, 1.0);
            inverted.push(v[c]);
        }
        let luminance = 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2];
        let bin = (luminance * 255.0).floor().clamp(0.0, 255.0) as usize;
        lum_hist[bin] += 1;
    }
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
    let mut pixels = Vec::with_capacity(input.len());
    for &v in &inverted {
        let normalized = ((v - lo) / (hi - lo)).clamp(0.0, 1.0);
        let exposed = (normalized * 2.0_f32.powf(exp)).clamp(0.0, 1.0);
        pixels.push(exposed.powf(1.0 / gamma));
    }
    // Match the existing PNG RGB auto-balance concept: independent 1/99%
    // channel percentiles on the developed image, blending by strength.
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
    let mut result = Vec::with_capacity(input.len());
    for p in pixels.chunks_exact(3) {
        for c in 0..3 {
            let range = (highlights[c] - shadows[c]).max(24.0 / 255.0);
            let normalized = ((p[c] - shadows[c]) / range).clamp(0.0, 1.0);
            let mixed = p[c] * (1.0 - balance) + normalized * balance;
            let mid = s.rgb_midtones[c];
            let mid = if mid.is_finite() { mid.clamp(-1.0, 1.0) } else { 0.0 };
            result.push((mixed.powf(2.0_f32.powf(-mid)) * 65535.0).round() as u16);
        }
    }
'''
new=s[:start]+replacement+s[end:]
b=p.with_name(p.name+'.for-negativ-v45b')
if not b.exists():shutil.copy2(p,b)
p.write_text(new,encoding='utf-8')
print('Oppdatert src-tauri/src/develop/negative_batch_tiff.rs')
