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

fn process_rgb(input: &[u16], w: u32, h: u32, s: &NegativeBatchItem) -> Result<(u32,u32,Vec<u16>),String> {
    let expected = (w as usize).checked_mul(h as usize).and_then(|v| v.checked_mul(3)).ok_or("Image size overflow")?;
    if input.len() != expected { return Err("Invalid RGB buffer".into()); }
    let exp = if s.exposure.is_finite() { s.exposure.clamp(-5.0,5.0) } else {0.0};
    let gamma = if s.gamma.is_finite() { s.gamma.clamp(0.1,5.0) } else {1.0};
    let balance = if s.auto_balance.is_finite() { (s.auto_balance/100.0).clamp(0.0,1.0) } else {0.0};
    let base = s.film_base.map(|v| (v.max(1) as f32)/255.0);
    // v45b_luminance_quantiles: match PNG order: invert -> shared luminance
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
    let mut img=ImageBuffer::<Rgb<u16>,Vec<u16>>::from_raw(w,h,result).ok_or("Invalid image")?;
    match s.quarter_turns.rem_euclid(4) {
        1 => img=imageops::rotate90(&img), 2 => img=imageops::rotate180(&img),
        3 => img=imageops::rotate270(&img), _=>{}
    }
    if s.mirror_x { img=imageops::flip_horizontal(&img); }
    if s.mirror_y { img=imageops::flip_vertical(&img); }
    if s.straighten.is_finite() && s.straighten.abs() > 0.05 {
        // Rotation at arbitrary angles is not yet implemented in the 16-bit pipeline.
        return Err("Manuell oppretting må settes til 0 for TIFF-eksport i denne versjonen".into());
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
    if !["arw","cr2","cr3","raf","dng"].contains(&ext.as_str()){return Err(format!("Ustøttet RAW: {ext}"));}
    if !path.is_file(){return Err("Originalen er ikke tilgjengelig".into());}
    let stem=path.file_stem().and_then(|s|s.to_str()).ok_or("Ugyldig filnavn")?;
    let dir=path.parent().ok_or("Mangler bildemappe")?;
    let first=dir.join(format!("{stem}-positiv.tiff"));
    if existing=="skip" && first.exists(){return Ok((first.to_string_lossy().into_owned(),true));}
    let img=raw::decode_file(path,&DecodeOptions::default()).map_err(|e|e.to_string())?;
    let (w,h,rgb)=process_rgb(&img.data,img.width,img.height,item)?;
    for n in 0..1000 {
        let suffix=if n==0 {String::new()}else{format!("-{n}")};
        let out=dir.join(format!("{stem}-positiv{suffix}.tiff"));
        if out.exists(){continue;}
        match negative_tiff16::write_tiff16_new(&out,w,h,rgb.clone()) {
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
    #[test] fn converts_and_rotates() {
        let item=NegativeBatchItem{file_id:1,film_base:[255;3],rgb_midtones:[0.;3],exposure:0.,gamma:1.,auto_balance:0.,quarter_turns:1,mirror_x:false,mirror_y:false,straighten:0.,crop:None};
        let (w,h,buf)=process_rgb(&[0,32768,65535,65535,0,0],2,1,&item).unwrap();
        assert_eq!((w,h,buf.len()),(1,2,6));
    }
}

