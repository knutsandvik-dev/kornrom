//! Ren-Rust ONNX-ansiktsdeteksjon med OpenCV Zoo YuNet (`face_detection_yunet_2023mar.onnx`).
//! Ingen C++/DLL-avhengighet og ingen skyopplasting. Nedlasting skjer kun når brukeren ber om det.

use std::borrow::Cow;
use std::fs::{self, File};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;

use image::{imageops::FilterType, DynamicImage, RgbImage};
use sha2::{Digest, Sha256};
use tract_onnx::prelude::*;

use crate::faces_ai::{compute_face_descriptor, DetectedFace};

pub const YUNET_MODEL_FILE: &str = "face_detection_yunet_2023mar.onnx";
pub const YUNET_MODEL_URL: &str =
    "https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx";
pub const YUNET_SHA256: &str =
    "8f2383e4dd3cfbb4553ea8718107fc0423210dc964f9f4280604804ed2552fa4";
pub const SFACE_MODEL_FILE: &str = "face_recognition_sface_2021dec.onnx";
pub const SFACE_MODEL_URL: &str =
    "https://huggingface.co/opencv/face_recognition_sface/resolve/main/face_recognition_sface_2021dec.onnx";
pub const SFACE_SHA256: &str =
    "0ba9fbfa01b5270c96627c4ef784da859931e02f04419c829e83484087c34e79";

fn sha256_hex(bytes: &[u8]) -> String {
    let digest = Sha256::digest(bytes);
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write;
        let _ = write!(&mut out, "{b:02x}");
    }
    out
}

fn verify_file_sha256(path: &Path, expected: &str) -> Result<(), String> {
    let bytes = fs::read(path).map_err(|e| format!("Kunne ikke lese modell for sjekksum: {e}"))?;
    let actual = sha256_hex(&bytes);
    if actual != expected {
        return Err("SHA-256-sjekksum samsvarer ikke — nedlastet modell avvist.".into());
    }
    Ok(())
}
const MAX_ONNX_BYTES: u64 = 10 * 1024 * 1024;
const MAX_SFACE_BYTES: u64 = 50 * 1024 * 1024;
/// YuNet (`face_detection_yunet_2023mar.onnx`) er eksportert med statisk 640×640-graf.
const INPUT_SIZE: usize = 640;
/// SFace (`face_recognition_sface_2021dec.onnx`) tar inn 112×112 BGR og returnerer 128-dim embedding.
const SFACE_INPUT_SIZE: usize = 112;

type OnnxPlan = std::sync::Arc<TypedRunnableModel>;

pub struct YuNetDetector {
    plan: OnnxPlan,
    output_names: Vec<String>,
}

pub struct SFaceEmbedder {
    plan: OnnxPlan,
}

fn validate_yunet_url(url: &str) -> Result<(), String> {
    if url != YUNET_MODEL_URL {
        return Err("Ukjent ONNX-modell-URL avvist.".into());
    }
    Ok(())
}

fn validate_sface_url(url: &str) -> Result<(), String> {
    if url != SFACE_MODEL_URL {
        return Err("Ukjent SFace-modell-URL avvist.".into());
    }
    Ok(())
}

pub fn yunet_model_path(models_dir: &Path) -> PathBuf {
    models_dir.join(YUNET_MODEL_FILE)
}

pub fn sface_model_path(models_dir: &Path) -> PathBuf {
    models_dir.join(SFACE_MODEL_FILE)
}

pub fn find_sface_model(models_dir: &Path) -> Option<PathBuf> {
    let preferred = sface_model_path(models_dir);
    if preferred.is_file() {
        return Some(preferred);
    }
    None
}

pub fn find_onnx_model(models_dir: &Path) -> Option<PathBuf> {
    let preferred = yunet_model_path(models_dir);
    if preferred.is_file() {
        return Some(preferred);
    }
    let entries = fs::read_dir(models_dir).ok()?;
    for entry in entries.flatten() {
        let p = entry.path();
        let is_sface = p
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.eq_ignore_ascii_case(SFACE_MODEL_FILE) || n.to_ascii_lowercase().contains("sface"));
        if is_sface {
            continue;
        }
        if p.extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("onnx"))
        {
            return Some(p);
        }
    }
    None
}

pub fn download_yunet_model(models_dir: &Path) -> Result<PathBuf, String> {
    validate_yunet_url(YUNET_MODEL_URL)?;
    fs::create_dir_all(models_dir).map_err(|e| format!("Kunne ikke opprette modellmappe: {e}"))?;

    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("curl.exe");
        c.creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = Command::new("curl");

    cmd.args([
        "--silent",
        "--show-error",
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--max-redirs",
        "5",
        "--max-time",
        "45",
        "--max-filesize",
        "10485760",
        "-H",
        "User-Agent: Skimre",
        YUNET_MODEL_URL,
    ]);

    let out = cmd
        .output()
        .map_err(|e| format!("Kunne ikke kjøre curl: {e}"))?;
    if !out.status.success() {
        return Err("Nedlasting av YuNet ONNX-modell feilet.".into());
    }
    if out.stdout.is_empty() || out.stdout.len() as u64 > MAX_ONNX_BYTES {
        return Err("Ugyldig størrelse på nedlastet ONNX-modell.".into());
    }
    if sha256_hex(&out.stdout) != YUNET_SHA256 {
        return Err("SHA-256-sjekksum for YuNet samsvarer ikke — nedlastingen ble avvist.".into());
    }

    let target = yunet_model_path(models_dir);
    let tmp = models_dir.join(format!("{YUNET_MODEL_FILE}.tmp"));
    let write_res = (|| -> std::io::Result<()> {
        let mut f = File::create(&tmp)?;
        f.write_all(&out.stdout)?;
        f.sync_all()?;
        Ok(())
    })();
    if let Err(e) = write_res {
        let _ = fs::remove_file(&tmp);
        return Err(format!("Kunne ikke lagre ONNX-modell: {e}"));
    }

    // Verifiser at modellen laster rent i tract-onnx før atomisk rename.
    if let Err(e) = YuNetDetector::load_from_path(&tmp) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("ONNX-modell kunne ikke valideres: {e}"));
    }

    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Kunne ikke flytte ONNX-modell på plass: {e}")
    })?;
    Ok(target)
}

pub fn download_sface_model(models_dir: &Path) -> Result<PathBuf, String> {
    validate_sface_url(SFACE_MODEL_URL)?;
    fs::create_dir_all(models_dir).map_err(|e| format!("Kunne ikke opprette modellmappe: {e}"))?;

    let target = sface_model_path(models_dir);
    let tmp = models_dir.join(format!("{SFACE_MODEL_FILE}.tmp"));
    let _ = fs::remove_file(&tmp);

    #[cfg(target_os = "windows")]
    let mut cmd = {
        use std::os::windows::process::CommandExt;
        let mut c = Command::new("curl.exe");
        c.creation_flags(0x0800_0000);
        c
    };
    #[cfg(not(target_os = "windows"))]
    let mut cmd = Command::new("curl");

    cmd.args([
        "--silent",
        "--show-error",
        "--fail",
        "--location",
        "--proto",
        "=https",
        "--max-redirs",
        "6",
        "--max-time",
        "180",
        "--max-filesize",
        "52428800",
        "-H",
        "User-Agent: Skimre",
        "-o",
    ])
    .arg(&tmp)
    .arg(SFACE_MODEL_URL);

    let out = cmd
        .output()
        .map_err(|e| format!("Kunne ikke kjøre curl: {e}"))?;
    if !out.status.success() {
        let _ = fs::remove_file(&tmp);
        return Err("Nedlasting av SFace ONNX-modell feilet.".into());
    }
    let meta = fs::metadata(&tmp).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Kunne ikke lese nedlastet SFace-modell: {e}")
    })?;
    if meta.len() < 1024 || meta.len() > MAX_SFACE_BYTES {
        let _ = fs::remove_file(&tmp);
        return Err("Ugyldig størrelse på nedlastet SFace-modell.".into());
    }
    if let Err(e) = verify_file_sha256(&tmp, SFACE_SHA256) {
        let _ = fs::remove_file(&tmp);
        return Err(e);
    }
    if let Err(e) = SFaceEmbedder::load_from_path(&tmp) {
        let _ = fs::remove_file(&tmp);
        return Err(format!("SFace-modell kunne ikke valideres: {e}"));
    }
    fs::rename(&tmp, &target).map_err(|e| {
        let _ = fs::remove_file(&tmp);
        format!("Kunne ikke flytte SFace-modell på plass: {e}")
    })?;
    Ok(target)
}

impl SFaceEmbedder {
    pub fn load_from_path(path: &Path) -> Result<Self, String> {
        let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese SFace-fil: {e}"))?;
        if meta.len() > MAX_SFACE_BYTES {
            return Err("SFace-filen er større enn maksgrensen (50 MB).".into());
        }
        let mut model = tract_onnx::onnx()
            .model_for_path(path)
            .map_err(|e| format!("SFace ONNX-parse feilet: {e}"))?;
        model
            .set_input_fact(
                0,
                InferenceFact::dt_shape(f32::datum_type(), tvec!(1, 3, SFACE_INPUT_SIZE, SFACE_INPUT_SIZE)),
            )
            .map_err(|e| format!("Kunne ikke sette SFace input-shape: {e}"))?;
        let plan = model
            .into_optimized()
            .map_err(|e| format!("SFace ONNX-optimering feilet: {e}"))?
            .into_runnable()
            .map_err(|e| format!("SFace ONNX-plan feilet: {e}"))?;
        Ok(Self { plan })
    }

    /// Beregner 128-dim L2-normalisert SFace-embedding etter 5-punkt similarity-alignment
    /// (tilsvarende OpenCV `FaceRecognizerSF.alignCrop` mot kanonisk 112×112-ansiktsmal).
    pub fn embed_aligned(&self, img: &DynamicImage, landmarks_norm: &[[f32; 2]; 5]) -> Option<Vec<f32>> {
        let rgb: Cow<'_, RgbImage> = match img.as_rgb8() {
            Some(r) => Cow::Borrowed(r),
            None => Cow::Owned(img.to_rgb8()),
        };
        let iw = rgb.width() as f32;
        let ih = rgb.height() as f32;
        if iw < 16.0 || ih < 16.0 {
            return None;
        }
        let src_pts: [[f32; 2]; 5] = [
            [landmarks_norm[0][0] * iw, landmarks_norm[0][1] * ih],
            [landmarks_norm[1][0] * iw, landmarks_norm[1][1] * ih],
            [landmarks_norm[2][0] * iw, landmarks_norm[2][1] * ih],
            [landmarks_norm[3][0] * iw, landmarks_norm[3][1] * ih],
            [landmarks_norm[4][0] * iw, landmarks_norm[4][1] * ih],
        ];
        let aligned = align_face_112(&rgb, &src_pts)?;
        self.embed_112_rgb(&aligned)
    }

    pub fn embed_crop(&self, img: &DynamicImage, cx: f64, cy: f64, nw: f64, nh: f64) -> Option<Vec<f32>> {
        let rgb: Cow<'_, RgbImage> = match img.as_rgb8() {
            Some(r) => Cow::Borrowed(r),
            None => Cow::Owned(img.to_rgb8()),
        };
        let iw = rgb.width() as f64;
        let ih = rgb.height() as f64;
        if iw < 16.0 || ih < 16.0 {
            return None;
        }
        let x0 = ((cx - nw * 0.5) * iw).floor().clamp(0.0, iw - 2.0) as u32;
        let y0 = ((cy - nh * 0.5) * ih).floor().clamp(0.0, ih - 2.0) as u32;
        let cw = (nw * iw).round().max(2.0).min(iw - x0 as f64) as u32;
        let ch = (nh * ih).round().max(2.0).min(ih - y0 as f64) as u32;
        let crop = image::imageops::crop_imm(&*rgb, x0, y0, cw, ch).to_image();
        let resized = image::imageops::resize(
            &crop,
            SFACE_INPUT_SIZE as u32,
            SFACE_INPUT_SIZE as u32,
            FilterType::Triangle,
        );
        self.embed_112_rgb(&resized)
    }

    fn embed_112_rgb(&self, resized: &RgbImage) -> Option<Vec<f32>> {
        // NCHW BGR f32 i [0..255] iht. OpenCV Zoo SFace.
        let plane = SFACE_INPUT_SIZE * SFACE_INPUT_SIZE;
        let mut data = vec![0.0_f32; 3 * plane];
        let (b_plane, rest) = data.split_at_mut(plane);
        let (g_plane, r_plane) = rest.split_at_mut(plane);
        for (i, px) in resized.as_raw().chunks_exact(3).enumerate() {
            b_plane[i] = px[2] as f32;
            g_plane[i] = px[1] as f32;
            r_plane[i] = px[0] as f32;
        }
        let input: Tensor =
            tract_ndarray::Array4::from_shape_vec((1, 3, SFACE_INPUT_SIZE, SFACE_INPUT_SIZE), data)
                .ok()?
                .into();
        let outputs = self.plan.run(tvec!(input.into())).ok()?;
        let out_t = outputs.first()?;
        let view = out_t.to_plain_array_view::<f32>().ok()?;
        let mut vec: Vec<f32> = view.iter().copied().collect();
        if vec.len() != 128 {
            return None;
        }
        let norm = vec.iter().map(|v| v * v).sum::<f32>().sqrt();
        if norm <= 1e-6 || !norm.is_finite() {
            return None;
        }
        for v in &mut vec {
            *v /= norm;
        }
        Some(vec)
    }
}

/// Kanoniske 5-punkt-koordinater for ArcFace/SFace 112×112-ansiktsalignment.
const SFACE_REF_PTS: [[f32; 2]; 5] = [
    [38.2946, 51.6963], // høyre øye (sett fra kameraet: venstre i bildet)
    [73.5318, 51.5014], // venstre øye
    [56.0252, 71.7366], // nesetipp
    [41.5493, 92.3655], // høyre munnvik
    [70.7299, 92.2041], // venstre munnvik
];

/// Beregner 2D similarity-transform (s*R, t) fra `dst` (112×112) tilbake til `src` (bildekoordinater)
/// og bilineær-sampler et rettet 112×112 RGB-utsnitt.
fn align_face_112(rgb: &RgbImage, src: &[[f32; 2]; 5]) -> Option<RgbImage> {
    let mut mx = 0.0_f64;
    let mut my = 0.0_f64;
    let mut rx = 0.0_f64;
    let mut ry = 0.0_f64;
    for i in 0..5 {
        mx += src[i][0] as f64;
        my += src[i][1] as f64;
        rx += SFACE_REF_PTS[i][0] as f64;
        ry += SFACE_REF_PTS[i][1] as f64;
    }
    mx /= 5.0;
    my /= 5.0;
    rx /= 5.0;
    ry /= 5.0;

    // Løs invers transform: ref -> src, for enkel backward-warping uten hull.
    let mut var_r = 0.0_f64;
    let mut sum_dot = 0.0_f64;
    let mut sum_cross = 0.0_f64;
    for i in 0..5 {
        let dx = SFACE_REF_PTS[i][0] as f64 - rx;
        let dy = SFACE_REF_PTS[i][1] as f64 - ry;
        let sx = src[i][0] as f64 - mx;
        let sy = src[i][1] as f64 - my;
        var_r += dx * dx + dy * dy;
        sum_dot += dx * sx + dy * sy;
        sum_cross += dx * sy - dy * sx;
    }
    if var_r < 1e-6 {
        return None;
    }
    let a = sum_dot / var_r;
    let b = sum_cross / var_r;
    let scale = (a * a + b * b).sqrt();
    if !scale.is_finite() || scale < 0.05 || scale > 100.0 {
        return None;
    }
    let tx = mx - (a * rx - b * ry);
    let ty = my - (b * rx + a * ry);

    let w = rgb.width() as i32;
    let h = rgb.height() as i32;
    let mut out = RgbImage::new(SFACE_INPUT_SIZE as u32, SFACE_INPUT_SIZE as u32);
    for y in 0..SFACE_INPUT_SIZE {
        let yf = y as f64;
        for x in 0..SFACE_INPUT_SIZE {
            let xf = x as f64;
            let sx = a * xf - b * yf + tx;
            let sy = b * xf + a * yf + ty;
            let x0 = sx.floor() as i32;
            let y0 = sy.floor() as i32;
            let fx = (sx - x0 as f64) as f32;
            let fy = (sy - y0 as f64) as f32;
            let sample = |ix: i32, iy: i32| -> [f32; 3] {
                let cx = ix.clamp(0, w - 1) as u32;
                let cy = iy.clamp(0, h - 1) as u32;
                let p = rgb.get_pixel(cx, cy).0;
                [p[0] as f32, p[1] as f32, p[2] as f32]
            };
            let p00 = sample(x0, y0);
            let p10 = sample(x0 + 1, y0);
            let p01 = sample(x0, y0 + 1);
            let p11 = sample(x0 + 1, y0 + 1);
            let mut px = [0u8; 3];
            for c in 0..3 {
                let top = p00[c] * (1.0 - fx) + p10[c] * fx;
                let bot = p01[c] * (1.0 - fx) + p11[c] * fx;
                px[c] = (top * (1.0 - fy) + bot * fy).round().clamp(0.0, 255.0) as u8;
            }
            out.put_pixel(x as u32, y as u32, image::Rgb(px));
        }
    }
    Some(out)
}

/// Geometrisk sannsynlighetssjekk på YuNet sine 5 ansiktspunkter – fjerner falske treff i trær/stein/gress.
fn landmarks_are_plausible(x0: f32, y0: f32, bw: f32, bh: f32, kps: &[[f32; 2]; 5]) -> bool {
    if bw <= 1.0 || bh <= 1.0 {
        return false;
    }
    let mx = bw * 0.25;
    let my = bh * 0.25;
    for p in kps {
        if !p[0].is_finite() || !p[1].is_finite() {
            return false;
        }
        if p[0] < x0 - mx || p[0] > x0 + bw + mx || p[1] < y0 - my || p[1] > y0 + bh + my {
            return false;
        }
    }
    let eye_dx = kps[1][0] - kps[0][0];
    let eye_dy = kps[1][1] - kps[0][1];
    let eye_dist = (eye_dx * eye_dx + eye_dy * eye_dy).sqrt();
    if eye_dist < bw * 0.14 || eye_dist > bw * 0.88 {
        return false;
    }
    // Gjennomsnittlig øyelinje over nese, nese over munn (romslig margin for hodehelning).
    let eye_y = (kps[0][1] + kps[1][1]) * 0.5;
    let nose_y = kps[2][1];
    let mouth_y = (kps[3][1] + kps[4][1]) * 0.5;
    if nose_y <= eye_y - bh * 0.05 || mouth_y <= nose_y - bh * 0.05 {
        return false;
    }
    if (mouth_y - eye_y) < bh * 0.16 {
        return false;
    }
    true
}

/// Varians til 3×3 Laplacian over gråskalautsnittet – fanger opp svært uklare bakgrunnsansikter.
pub fn sharpness_laplacian(gray: &image::GrayImage) -> f32 {
    let w = gray.width() as usize;
    let h = gray.height() as usize;
    if w < 4 || h < 4 {
        return 0.0;
    }
    let raw = gray.as_raw();
    let mut sum = 0.0_f64;
    let mut sq = 0.0_f64;
    let mut count = 0usize;
    for y in 1..(h - 1) {
        let row = y * w;
        for x in 1..(w - 1) {
            let c = raw[row + x] as f64;
            let lap = raw[row - w + x] as f64
                + raw[row + w + x] as f64
                + raw[row + x - 1] as f64
                + raw[row + x + 1] as f64
                - 4.0 * c;
            sum += lap;
            sq += lap * lap;
            count += 1;
        }
    }
    if count == 0 {
        return 0.0;
    }
    let mean = sum / count as f64;
    ((sq / count as f64) - mean * mean).max(0.0) as f32
}

impl YuNetDetector {
    pub fn load_from_path(path: &Path) -> Result<Self, String> {
        let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese ONNX-fil: {e}"))?;
        if meta.len() > MAX_ONNX_BYTES {
            return Err("ONNX-filen er større enn maksgrensen (10 MB).".into());
        }
        let mut model = tract_onnx::onnx()
            .model_for_path(path)
            .map_err(|e| format!("ONNX-parse feilet: {e}"))?;
        model
            .set_input_fact(0, InferenceFact::dt_shape(f32::datum_type(), tvec!(1, 3, INPUT_SIZE, INPUT_SIZE)))
            .map_err(|e| format!("Kunne ikke sette ONNX input-shape: {e}"))?;
        let output_names: Vec<String> = model
            .outputs
            .iter()
            .map(|&o| {
                model
                    .outlet_label(o)
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| model.node(o.node).name.clone())
            })
            .collect();
        let plan = model
            .into_optimized()
            .map_err(|e| format!("ONNX-optimering feilet: {e}"))?
            .into_runnable()
            .map_err(|e| format!("ONNX-plan feilet: {e}"))?;
        Ok(Self { plan, output_names })
    }

    pub fn detect(&self, img: &DynamicImage, score_thresh: f32, nms_thresh: f32) -> Vec<DetectedFace> {
        let rgb: Cow<'_, RgbImage> = match img.as_rgb8() {
            Some(r) => Cow::Borrowed(r),
            None => Cow::Owned(img.to_rgb8()),
        };
        let orig_w = rgb.width() as f32;
        let orig_h = rgb.height() as f32;
        if orig_w < 16.0 || orig_h < 16.0 {
            return Vec::new();
        }

        // Letterbox til INPUT_SIZE×INPUT_SIZE med bevart aspektforhold.
        let s = (INPUT_SIZE as f32 / orig_w).min(INPUT_SIZE as f32 / orig_h);
        let nw = (orig_w * s).round().clamp(1.0, INPUT_SIZE as f32) as u32;
        let nh = (orig_h * s).round().clamp(1.0, INPUT_SIZE as f32) as u32;
        let pad_x = ((INPUT_SIZE as u32).saturating_sub(nw)) / 2;
        let pad_y = ((INPUT_SIZE as u32).saturating_sub(nh)) / 2;

        // Bruk Triangle på vanlige bilder/miniatyrer, Nearest på enorme ubufrede originaler (mye raskere).
        let filter = if orig_w.max(orig_h) > 1600.0 {
            FilterType::Nearest
        } else {
            FilterType::Triangle
        };
        let resized = image::imageops::resize(&*rgb, nw, nh, filter);
        let mut canvas = RgbImage::new(INPUT_SIZE as u32, INPUT_SIZE as u32);
        image::imageops::replace(&mut canvas, &resized, pad_x as i64, pad_y as i64);

        // NCHW BGR f32 i [0..255] iht. OpenCV YuNet (direkte rå-buffer, unngår get_pixel).
        let plane = INPUT_SIZE * INPUT_SIZE;
        let mut data = vec![0.0_f32; 3 * plane];
        let (b_plane, rest) = data.split_at_mut(plane);
        let (g_plane, r_plane) = rest.split_at_mut(plane);
        for (i, px) in canvas.as_raw().chunks_exact(3).enumerate() {
            b_plane[i] = px[2] as f32; // B
            g_plane[i] = px[1] as f32; // G
            r_plane[i] = px[0] as f32; // R
        }

        let input: Tensor = tract_ndarray::Array4::from_shape_vec((1, 3, INPUT_SIZE, INPUT_SIZE), data)
            .expect("valid input tensor shape")
            .into();

        let Ok(outputs) = self.plan.run(tvec!(input.into())) else {
            return Vec::new();
        };

        // Slå opp output-indeks etter kantnavn (`cls_8`, `obj_8`, `bbox_8`), med fallback
        // til OpenCV YuNet standard rekkefølge [cls8,16,32, obj8,16,32, bbox8,16,32, kps8,16,32].
        let find_out = |target: &str, fallback_idx: usize| -> Option<&Tensor> {
            let idx = self
                .output_names
                .iter()
                .position(|n| n == target)
                .unwrap_or(fallback_idx);
            outputs.get(idx).map(|t| &**t)
        };

        let mut raw_boxes: Vec<(f32, f32, f32, f32, f32, Option<[[f32; 2]; 5]>)> = Vec::new();
        for (si, stride) in [8usize, 16, 32].into_iter().enumerate() {
            let (Some(cls_t), Some(obj_t), Some(bbox_t)) = (
                find_out(&format!("cls_{stride}"), si),
                find_out(&format!("obj_{stride}"), 3 + si),
                find_out(&format!("bbox_{stride}"), 6 + si),
            ) else {
                continue;
            };
            let kps_slice = find_out(&format!("kps_{stride}"), 9 + si)
                .and_then(|t| t.to_plain_array_view::<f32>().ok())
                .and_then(|v| v.as_slice().map(|s| s.to_vec()));
            let (Ok(cls_v), Ok(obj_v), Ok(bbox_v)) = (
                cls_t.to_plain_array_view::<f32>(),
                obj_t.to_plain_array_view::<f32>(),
                bbox_t.to_plain_array_view::<f32>(),
            ) else {
                continue;
            };
            let (Some(cls), Some(obj), Some(bbox)) = (
                cls_v.as_slice(),
                obj_v.as_slice(),
                bbox_v.as_slice(),
            ) else {
                continue;
            };
            let cols = INPUT_SIZE / stride;
            let rows = INPUT_SIZE / stride;
            let total = rows * cols;
            if cls.len() < total || obj.len() < total || bbox.len() < total * 4 {
                continue;
            }
            for r in 0..rows {
                for c in 0..cols {
                    let i = r * cols + c;
                    let cs = cls[i].clamp(0.0, 1.0);
                    let os = obj[i].clamp(0.0, 1.0);
                    let score = (cs * os).sqrt();
                    if score < score_thresh {
                        continue;
                    }
                    let b = i * 4;
                    let cx = (c as f32 + bbox[b]) * stride as f32;
                    let cy = (r as f32 + bbox[b + 1]) * stride as f32;
                    let bw = bbox[b + 2].clamp(-6.0, 6.0).exp() * stride as f32;
                    let bh = bbox[b + 3].clamp(-6.0, 6.0).exp() * stride as f32;
                    let x0 = cx - bw * 0.5;
                    let y0 = cy - bh * 0.5;
                    let kps = kps_slice.as_ref().and_then(|ks| {
                        let base = i * 10;
                        if ks.len() < base + 10 {
                            return None;
                        }
                        let mut pts = [[0.0_f32; 2]; 5];
                        for k in 0..5 {
                            pts[k][0] = (c as f32 + ks[base + k * 2]) * stride as f32;
                            pts[k][1] = (r as f32 + ks[base + k * 2 + 1]) * stride as f32;
                        }
                        Some(pts)
                    });
                    if let Some(ref pts) = kps {
                        if !landmarks_are_plausible(x0, y0, bw, bh, pts) {
                            continue;
                        }
                    }
                    raw_boxes.push((x0, y0, bw, bh, score, kps));
                }
            }
        }

        let kept = nms_with_kps(&mut raw_boxes, nms_thresh);
        if kept.is_empty() {
            return Vec::new();
        }
        // Konverter kun utsnitt av hvert funnet ansikt til gråskala (0 ms når 0 ansikter).
        let min_face_px = if orig_w.max(orig_h) <= 600.0 { 18.0 } else { 24.0 };
        kept.into_iter()
            .filter_map(|(x0, y0, bw, bh, score, kps_canvas)| {
                // Av-letterbox tilbake til normaliserte [0..1] bildekoordinater.
                let ox0 = (x0 - pad_x as f32) / s;
                let oy0 = (y0 - pad_y as f32) / s;
                let obw = bw / s;
                let obh = bh / s;
                let cx = ((ox0 + obw * 0.5) / orig_w).clamp(0.0, 1.0) as f64;
                let cy = ((oy0 + obh * 0.5) / orig_h).clamp(0.0, 1.0) as f64;
                let nw = (obw / orig_w).clamp(0.015, 1.0) as f64;
                let nh = (obh / orig_h).clamp(0.015, 1.0) as f64;
                if nw * (orig_w as f64) < min_face_px || nh * (orig_h as f64) < min_face_px {
                    return None;
                }
                let aspect = (obw / obh.max(1e-3)) as f64;
                if !(0.45..=2.2).contains(&aspect) {
                    return None;
                }
                let crop_x = ((cx - nw * 0.5) * orig_w as f64).floor().clamp(0.0, orig_w as f64 - 2.0) as u32;
                let crop_y = ((cy - nh * 0.5) * orig_h as f64).floor().clamp(0.0, orig_h as f64 - 2.0) as u32;
                let crop_w = (nw * orig_w as f64).round().max(2.0).min(orig_w as f64 - crop_x as f64) as u32;
                let crop_h = (nh * orig_h as f64).round().max(2.0).min(orig_h as f64 - crop_y as f64) as u32;
                let crop_rgb = image::imageops::crop_imm(&*rgb, crop_x, crop_y, crop_w, crop_h).to_image();
                let crop_gray = DynamicImage::ImageRgb8(crop_rgb).to_luma8();
                let sharpness = sharpness_laplacian(&crop_gray);
                // Hopp over ekstremt uklare bakgrunnsansikter med mindre selvtilliten er svært høy.
                if sharpness < 18.0 && score < 0.96 {
                    return None;
                }
                let landmarks = kps_canvas.map(|pts| {
                    let mut out_pts = [[0.0_f32; 2]; 5];
                    for k in 0..5 {
                        out_pts[k][0] = (((pts[k][0] - pad_x as f32) / s) / orig_w).clamp(0.0, 1.0);
                        out_pts[k][1] = (((pts[k][1] - pad_y as f32) / s) / orig_h).clamp(0.0, 1.0);
                    }
                    out_pts
                });
                let descriptor = compute_face_descriptor(&crop_gray, 0.5, 0.5, 1.0, 1.0);
                Some(DetectedFace {
                    x: cx,
                    y: cy,
                    w: nw,
                    h: nh,
                    confidence: score as f64,
                    descriptor,
                    landmarks,
                    sharpness,
                })
            })
            .collect()
    }
}

fn iou_xywh(a: &(f32, f32, f32, f32, f32), b: &(f32, f32, f32, f32, f32)) -> f32 {
    let ix0 = a.0.max(b.0);
    let iy0 = a.1.max(b.1);
    let ix1 = (a.0 + a.2).min(b.0 + b.2);
    let iy1 = (a.1 + a.3).min(b.1 + b.3);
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

#[cfg(test)]
fn nms(boxes: &mut Vec<(f32, f32, f32, f32, f32)>, thresh: f32) -> Vec<(f32, f32, f32, f32, f32)> {
    boxes.sort_by(|a, b| b.4.partial_cmp(&a.4).unwrap_or(std::cmp::Ordering::Equal));
    let mut keep: Vec<(f32, f32, f32, f32, f32)> = Vec::new();
    for &cand in boxes.iter() {
        if keep.iter().all(|k| iou_xywh(k, &cand) < thresh) {
            keep.push(cand);
        }
    }
    keep
}

type RawFaceBox = (f32, f32, f32, f32, f32, Option<[[f32; 2]; 5]>);

fn nms_with_kps(boxes: &mut Vec<RawFaceBox>, thresh: f32) -> Vec<RawFaceBox> {
    boxes.sort_by(|a, b| b.4.partial_cmp(&a.4).unwrap_or(std::cmp::Ordering::Equal));
    let mut keep: Vec<RawFaceBox> = Vec::new();
    for &cand in boxes.iter() {
        let ca = (cand.0, cand.1, cand.2, cand.3, cand.4);
        if keep
            .iter()
            .all(|k| iou_xywh(&(k.0, k.1, k.2, k.3, k.4), &ca) < thresh)
        {
            keep.push(cand);
        }
    }
    keep
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validates_yunet_url_allowlist() {
        assert!(validate_yunet_url(YUNET_MODEL_URL).is_ok());
        assert!(validate_yunet_url("https://evil.example/yunet.onnx").is_err());
        assert!(validate_sface_url(SFACE_MODEL_URL).is_ok());
        assert!(validate_sface_url("https://evil.example/sface.onnx").is_err());
        assert_eq!(
            sha256_hex(b"Skimre"),
            "db950de94b748c8e90ea3bfefa160b357130bca30bcf587ac8b704a8cb978e7d"
        );
    }

    #[test]
    fn validates_landmark_geometry_and_alignment() {
        let good = [
            [38.0, 51.0],
            [74.0, 51.0],
            [56.0, 72.0],
            [42.0, 92.0],
            [70.0, 92.0],
        ];
        assert!(landmarks_are_plausible(10.0, 15.0, 95.0, 105.0, &good));
        // Falsk geometri: munn over øyne (typisk støy i trær/stein).
        let bad = [
            [38.0, 80.0],
            [74.0, 80.0],
            [56.0, 60.0],
            [42.0, 30.0],
            [70.0, 30.0],
        ];
        assert!(!landmarks_are_plausible(10.0, 15.0, 95.0, 105.0, &bad));
        // Alignment på gyldig bilde gir 112×112 RGB.
        let img = RgbImage::new(160, 160);
        let aligned = align_face_112(&img, &good).expect("align 112");
        assert_eq!(aligned.dimensions(), (112, 112));
        // Uniformt bilde har 0 skarphet, sjakkmønster har høy skarphet.
        let flat = image::GrayImage::new(32, 32);
        assert!(sharpness_laplacian(&flat) < 1e-3);
        let mut sharp = image::GrayImage::new(32, 32);
        for y in 0..32 {
            for x in 0..32 {
                sharp.put_pixel(x, y, image::Luma([if (x + y) % 2 == 0 { 0 } else { 255 }]));
            }
        }
        assert!(sharpness_laplacian(&sharp) > 1000.0);
    }

    #[test]
    fn find_onnx_model_ignores_sface() {
        let dir = std::env::temp_dir().join(format!("skimre-onnx-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let sface = dir.join(SFACE_MODEL_FILE);
        fs::write(&sface, b"dummy").unwrap();
        assert!(find_sface_model(&dir).is_some());
        assert!(find_onnx_model(&dir).is_none());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn nms_keeps_highest_scoring_box() {
        let mut boxes = vec![
            (10.0, 10.0, 50.0, 50.0, 0.72),
            (12.0, 11.0, 50.0, 50.0, 0.94),
            (150.0, 120.0, 40.0, 40.0, 0.81),
        ];
        let kept = nms(&mut boxes, 0.30);
        assert_eq!(kept.len(), 2);
        assert!((kept[0].4 - 0.94).abs() < 1e-6);
        assert!((kept[1].4 - 0.81).abs() < 1e-6);
    }

    #[test]
    fn loads_and_runs_real_yunet_model_if_present() {
        let p = Path::new("/home/knutsandvik/.gemini/antigravity/brain/57220e2c-849f-45bb-8cb3-a3bdf1c15300/scratch/yunet.onnx");
        if !p.is_file() {
            return;
        }
        let det = YuNetDetector::load_from_path(p).expect("load real YuNet ONNX");
        assert_eq!(det.output_names.len(), 12, "outputs: {:?}", det.output_names);
        let blank = DynamicImage::ImageRgb8(RgbImage::new(640, 480));
        let hits = det.detect(&blank, 0.85, 0.3);
        assert!(hits.is_empty(), "blank image should have 0 faces");
        let sample = Path::new("/home/knutsandvik/.gemini/antigravity/brain/57220e2c-849f-45bb-8cb3-a3bdf1c15300/.user_uploaded/media_1798196878719_0b3693c3.jpg");
        if sample.is_file() {
            let img = image::open(sample).expect("open sample");
            let hits = det.detect(&img, 0.85, 0.3);
            assert!(hits.is_empty(), "landscape photo should have 0 false positives, got {}", hits.len());
        }
    }
}
