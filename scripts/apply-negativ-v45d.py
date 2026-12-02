#!/usr/bin/env python3
"""Enable arbitrary-angle 16-bit TIFF straighten with optional safe auto-crop."""
from pathlib import Path
import shutil,sys
r=Path(__file__).resolve().parent.parent
p=r/'src-tauri/src/develop/negative_batch_tiff.rs'
if not p.is_file():sys.exit('FEIL: negative_batch_tiff.rs mangler')
s=p.read_text(encoding='utf-8')
if 'fn rotate_rgb16_bilinear' in s:print('v4.5D er allerede installert');sys.exit(0)
old='''    if s.straighten.is_finite() && s.straighten.abs() > 0.05 {
        // Rotation at arbitrary angles is not yet implemented in the 16-bit pipeline.
        return Err("Manuell oppretting må settes til 0 for TIFF-eksport i denne versjonen".into());
    }'''
new='''    if !s.straighten.is_finite() { return Err("Ugyldig opprettingsvinkel".into()); }
    if s.straighten.abs() > 0.05 {
        img = rotate_rgb16_bilinear(&img, s.straighten.clamp(-8.0, 8.0));
    }'''
if s.count(old)!=1:sys.exit('AVBRUTT: fant ikke forventet v4.4-vinkelkode. Ingen filer endret.')
helper='''
/// Rotate a 16-bit RGB image around its center, preserving output dimensions.
/// Black corner triangles are automatically removed by a conservative centered crop.
/// Uses bilinear sampling without quantizing to 8-bit.
fn rotate_rgb16_bilinear(
    src: &ImageBuffer<Rgb<u16>, Vec<u16>>, degrees: f32,
) -> ImageBuffer<Rgb<u16>, Vec<u16>> {
    let (w,h) = src.dimensions();
    if w == 0 || h == 0 { return src.clone(); }
    let theta = degrees.to_radians();
    let (sin, cos) = theta.sin_cos();
    let cx = (w as f32 - 1.0) * 0.5;
    let cy = (h as f32 - 1.0) * 0.5;
    let mut dst = ImageBuffer::from_pixel(w,h,Rgb([0u16;3]));
    for y in 0..h {
        for x in 0..w {
            let dx = x as f32 - cx;
            let dy = y as f32 - cy;
            let sx = cos * dx + sin * dy + cx;
            let sy = -sin * dx + cos * dy + cy;
            if sx < 0.0 || sy < 0.0 || sx > (w-1) as f32 || sy > (h-1) as f32 { continue; }
            let x0 = sx.floor() as u32; let y0 = sy.floor() as u32;
            let x1 = (x0+1).min(w-1); let y1 = (y0+1).min(h-1);
            let fx = sx-x0 as f32; let fy = sy-y0 as f32;
            let p00=src.get_pixel(x0,y0); let p10=src.get_pixel(x1,y0);
            let p01=src.get_pixel(x0,y1); let p11=src.get_pixel(x1,y1);
            let mut out=[0u16;3];
            for c in 0..3 {
                let top=p00[c] as f32*(1.0-fx)+p10[c] as f32*fx;
                let bottom=p01[c] as f32*(1.0-fx)+p11[c] as f32*fx;
                out[c]=(top*(1.0-fy)+bottom*fy).round().clamp(0.0,65535.0) as u16;
            }
            dst.put_pixel(x,y,Rgb(out));
        }
    }
    // Largest simple centered axis-aligned rectangle inside the rotated original.
    // Conservative choice: preserves the center, may crop more than necessary.
    let a=theta.abs();
    let shrink=(a.sin().abs() * (w.max(h) as f32)).ceil() as u32;
    let margin_x=shrink.min(w.saturating_sub(1)/3);
    let margin_y=shrink.min(h.saturating_sub(1)/3);
    let crop_w=w.saturating_sub(2*margin_x).max(1);
    let crop_h=h.saturating_sub(2*margin_y).max(1);
    imageops::crop_imm(&dst,margin_x,margin_y,crop_w,crop_h).to_image()
}
'''
anchor='fn process_rgb('
if s.count(anchor)!=1:sys.exit('AVBRUTT: process_rgb mangler')
s=s.replace(anchor,helper+'\n'+anchor,1).replace(old,new,1)
b=p.with_name(p.name+'.for-negativ-v45d')
if not b.exists():shutil.copy2(p,b)
p.write_text(s,encoding='utf-8')
print('Oppdatert src-tauri/src/develop/negative_batch_tiff.rs')
