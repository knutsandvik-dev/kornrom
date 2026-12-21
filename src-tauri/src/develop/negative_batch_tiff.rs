//! v4.4: Full-resolution 16-bit TIFF, one file per invocation for progress/cancel.
//! No original files are modified. This is still an approximate color transform.
use serde::{Deserialize, Serialize};
use tauri::State;
use image::{ImageBuffer, Rgb, imageops};
use crate::library::{db, LibraryState};
use crate::raw::{self, DecodeOptions};
use super::negative_tiff16;

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NegativeBatchItem {
    file_id: i64,
    film_base: [u8; 3],
    rgb_midtones: [f32; 3],
    #[serde(default)] exposure: f32,
    #[serde(default = "default_gamma")] gamma: f32,
    #[serde(default)] auto_balance: f32,
    #[serde(default)] quarter_turns: i32,
    #[serde(default)] mirror_x: bool,
    #[serde(default)] mirror_y: bool,
    #[serde(default)] straighten: f32,
    #[serde(default)] crop: Option<CropRect>,
}
fn default_gamma() -> f32 { 1.0 }
#[derive(Debug, Deserialize)]
pub struct CropRect { x: f32, y: f32, w: f32, h: f32 }
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NegativeBatchResult { pub file_id: i64, pub path: Option<String>, pub error: Option<String>, pub skipped: bool }


fn srgb_to_linear(v: f32) -> f32 {
    let c = v.clamp(0.0, 1.0);
    if c <= 0.04045 { c / 12.92 } else { ((c + 0.055) / 1.055).powf(2.4) }
}

fn linear_to_srgb(v: f32) -> f32 {
    let c = v.clamp(0.0, 1.0);
    if c <= 0.0031308 { c * 12.92 } else { 1.055 * c.powf(1.0 / 2.4) - 0.055 }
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
    let mut dst = ImageBuffer::from_pixel(dst_w, dst_h, Rgb([0u16; 3]));
    for y in 0..dst_h {
        for x in 0..dst_w {
            let dx = x as f32 - dcx;
            let dy = y as f32 - dcy;
            let sx = cos * dx + sin * dy + scx;
            let sy = -sin * dx + cos * dy + scy;
            if sx < 0.0 || sy < 0.0 || sx > (sw - 1) as f32 || sy > (sh - 1) as f32 { continue; }
            let x0 = sx.floor() as u32; let y0 = sy.floor() as u32;
            let x1 = (x0 + 1).min(sw - 1); let y1 = (y0 + 1).min(sh - 1);
            let fx = sx - x0 as f32; let fy = sy - y0 as f32;
            let p00 = src.get_pixel(x0, y0); let p10 = src.get_pixel(x1, y0);
            let p01 = src.get_pixel(x0, y1); let p11 = src.get_pixel(x1, y1);
            let mut out = [0u16; 3];
            for c in 0..3 {
                let top = p00[c] as f32 * (1.0 - fx) + p10[c] as f32 * fx;
                let bottom = p01[c] as f32 * (1.0 - fx) + p11[c] as f32 * fx;
                out[c] = (top * (1.0 - fy) + bottom * fy).round().clamp(0.0, 65535.0) as u16;
            }
            dst.put_pixel(x, y, Rgb(out));
        }
    }
    if expand_canvas {
        return dst;
    }
    // No explicit crop: trim black corner triangles conservatively.
    let a = theta.abs();
    let shrink = (a.sin().abs() * (sw.max(sh) as f32)).ceil() as u32;
    let margin_x = shrink.min(sw.saturating_sub(1) / 3);
    let margin_y = shrink.min(sh.saturating_sub(1) / 3);
    let crop_w = sw.saturating_sub(2 * margin_x).max(1);
    let crop_h = sh.saturating_sub(2 * margin_y).max(1);
    imageops::crop_imm(&dst, margin_x, margin_y, crop_w, crop_h).to_image()
}

fn process_rgb(input: &[u16], w: u32, h: u32, s: &NegativeBatchItem) -> Result<(u32,u32,Vec<u16>),String> {
    let expected = (w as usize).checked_mul(h as usize).and_then(|v| v.checked_mul(3)).ok_or("Image size overflow")?;
    if input.len() != expected { return Err("Invalid RGB buffer".into()); }
    let exp = if s.exposure.is_finite() { s.exposure.clamp(-5.0,5.0) } else {0.0};
    let gamma = if s.gamma.is_finite() { s.gamma.clamp(0.1,5.0) } else {1.0};
    let balance = if s.auto_balance.is_finite() { (s.auto_balance/100.0).clamp(0.0,1.0) } else {0.0};
    // Frontend film_base is sRGB-encoded (0..255); linearize before dividing linear RAW values.
    let base = s.film_base.map(|v| srgb_to_linear((v.max(1) as f32) / 255.0).max(1e-6));
    // v45b_luminance_quantiles: match PNG order: invert -> shared luminance
    // percentiles -> exposure/gamma -> per-channel auto balance -> RGB midtones.
    // Single f32 working buffer mutated in place to avoid holding 2x full-res f32 buffers at once.
    let mut pixels = Vec::with_capacity(input.len());
    let mut lum_hist = [0u32; 256];
    for rgb in input.chunks_exact(3) {
        let mut v = [0f32; 3];
        for c in 0..3 {
            v[c] = (1.0 - (rgb[c] as f32 / 65535.0) / base[c]).clamp(0.0, 1.0);
            pixels.push(v[c]);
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
    let inv_range = 1.0 / (hi - lo);
    let exp_mul = 2.0_f32.powf(exp);
    let inv_gamma = 1.0 / gamma;
    for v in &mut pixels {
        let normalized = ((*v - lo) * inv_range).clamp(0.0, 1.0);
        let exposed = (normalized * exp_mul).clamp(0.0, 1.0);
        // Encode to sRGB before gamma/auto-balance/midtones to match the preview color space.
        *v = linear_to_srgb(exposed).powf(inv_gamma);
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
    let ranges = [0, 1, 2].map(|c| (highlights[c] - shadows[c]).max(24.0 / 255.0));
    let mid_exps = [0, 1, 2].map(|c| {
        let mid = s.rgb_midtones[c];
        let clamped = if mid.is_finite() { mid.clamp(-1.0, 1.0) } else { 0.0 };
        2.0_f32.powf(-clamped)
    });
    let mut result = Vec::with_capacity(input.len());
    for p in pixels.chunks_exact(3) {
        for c in 0..3 {
            let normalized = ((p[c] - shadows[c]) / ranges[c]).clamp(0.0, 1.0);
            let mixed = p[c] * (1.0 - balance) + normalized * balance;
            result.push((mixed.powf(mid_exps[c]) * 65535.0).round() as u16);
        }
    }
    drop(pixels);
    let mut img=ImageBuffer::<Rgb<u16>,Vec<u16>>::from_raw(w,h,result).ok_or("Invalid image")?;
    match s.quarter_turns.rem_euclid(4) {
        1 => img=imageops::rotate90(&img), 2 => img=imageops::rotate180(&img),
        3 => img=imageops::rotate270(&img), _=>{}
    }
    if s.mirror_x { img=imageops::flip_horizontal(&img); }
    if s.mirror_y { img=imageops::flip_vertical(&img); }
    if !s.straighten.is_finite() { return Err("Ugyldig opprettingsvinkel".into()); }
    if s.straighten.abs() > 0.05 {
        img = rotate_rgb16_bilinear(&img, s.straighten.clamp(-8.0, 8.0), s.crop.is_some());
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

fn convert_one(path:&std::path::Path, item:&NegativeBatchItem, existing:&str)->Result<(String,bool),String>{
    let ext=path.extension().and_then(|e|e.to_str()).unwrap_or("").to_ascii_lowercase();
    if !crate::formats::RAW_EXTENSIONS.contains(&ext.as_str()){return Err(format!("Ustøttet RAW: {ext}"));}
    if !path.is_file(){return Err("Originalen er ikke tilgjengelig".into());}
    let stem=path.file_stem().and_then(|s|s.to_str()).ok_or("Ugyldig filnavn")?;
    let dir=path.parent().ok_or("Mangler bildemappe")?;
    let first=dir.join(format!("{stem}-positiv.tiff"));
    if existing=="skip" && first.exists(){return Ok((first.to_string_lossy().into_owned(),true));}
    // KR_PROFILE_V47C4: wall-clock timings and estimated live buffer sizes.
    let profile_start = std::time::Instant::now();
    let img=raw::decode_file(path,&DecodeOptions::default()).map_err(|e|e.to_string())?;
    let decode_ms = profile_start.elapsed().as_millis();
    let raw_mib = (img.data.len() * std::mem::size_of::<u16>()) as f64 / 1_048_576.0;
    let process_start = std::time::Instant::now();
    let (w,h,rgb)=process_rgb(&img.data,img.width,img.height,item)?;
    let process_ms = process_start.elapsed().as_millis();
    let output_mib = (rgb.len() * std::mem::size_of::<u16>()) as f64 / 1_048_576.0;
    if std::env::var_os("KORNROM_PROFILE_TIFF").is_some() {
    eprintln!("KR_PROFILE_V47C4 decode_ms={decode_ms} process_ms={process_ms} raw_mib={raw_mib:.1} output_mib={output_mib:.1} dims={w}x{h}");
    }
    // v47c3: release decoded RAW buffer before TIFF encoder duplicates/output allocations.
    drop(img);
    for n in 0..1000 {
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
            Ok(())=>return Ok((out.to_string_lossy().into_owned(),false)),
            Err(e) if e.contains("already exists")=>continue,
            Err(e)=>return Err(e),
        }
    }
    Err("For mange kopier".into())
}

#[tauri::command]
pub async fn export_negative_batch_tiff(library:State<'_,LibraryState>,items:Vec<NegativeBatchItem>,existing:Option<String>)->Result<Vec<NegativeBatchResult>,String>{
    if items.is_empty()||items.len()>100 {return Err("Velg 1–100 bilder".into());}
    let mode=existing.unwrap_or_else(||"copy".into());
    if mode!="skip"&&mode!="copy" {return Err("Ugyldig filvalg".into());}
    let resolved={
        let conn=library.lock_db();
        items.into_iter().map(|item| {
            let path=db::file_location(&conn,item.file_id).map_err(|e|e.to_string())?
                .ok_or("Bildet finnes ikke")?.abs_path;
            Ok::<_,String>((item,path))
        }).collect::<Result<Vec<_>,_>>()?
    };
    tauri::async_runtime::spawn_blocking(move||{
        resolved.into_iter().map(|(item,path)|{
            match convert_one(&path,&item,&mode){
                Ok((path,skipped))=>NegativeBatchResult{file_id:item.file_id,path:Some(path),error:None,skipped},
                Err(error)=>NegativeBatchResult{file_id:item.file_id,path:None,error:Some(error),skipped:false},
            }
        }).collect()
    }).await.map_err(|e|e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    // v4.7B-3: test the real process_rgb and 16-bit TIFF writer with synthetic data.
    fn v47b3_item() -> NegativeBatchItem {
        NegativeBatchItem { file_id: 1, film_base: [255; 3], rgb_midtones: [0.0; 3],
            exposure: 0.0, gamma: 1.0, auto_balance: 0.0, quarter_turns: 0,
            mirror_x: false, mirror_y: false, straighten: 0.0, crop: None }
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
        let item=NegativeBatchItem{file_id:1,film_base:[255;3],rgb_midtones:[0.;3],exposure:0.,gamma:1.,auto_balance:0.,quarter_turns:1,mirror_x:false,mirror_y:false,straighten:0.,crop:None};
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
}

