//! Fargeprofiler (3D-LUT, .cube) og brukerens egne presets.
//!
//! LUT-er brukeren importerer kopieres til `<app-data>/luts/` etter validering. Frontend refererer
//! dem bare med filnavn; backend avviser alt som ligner en sti, så bare filer i denne mappen kan leses.
//! Egne presets lagres som JSON i katalogens `settings`-tabell.

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use tauri::{AppHandle, Manager, State};

use crate::library::{db, LibraryState};

pub const USER_PRESETS_KEY: &str = "user_presets";
const MAX_PRESETS_BYTES: usize = 256 * 1024;
const MAX_SETTING_BYTES: usize = 512 * 1024;
const ALLOWED_CATALOG_KEYS: &[&str] = &[
    "negative_user_presets",
    "negative_reference_profile",
    "export_profiles",
    "workspace_left_width",
    "workspace_inspector_width",
    "workspace_panel_visibility",
    "editor_mode",
    "proofing_bg",
    "filmstrip_visible",
    "filmstrip_height",
    "workflow_open",
];

fn validate_catalog_key(key: &str) -> Result<(), String> {
    if ALLOWED_CATALOG_KEYS.contains(&key) {
        Ok(())
    } else {
        Err("Ukjent eller ikke-tillatt kataloginnstilling".into())
    }
}
const MAX_LUT_BYTES: u64 = 16 * 1024 * 1024;
const MIN_LUT_SIZE: u32 = 2;
const MAX_LUT_SIZE: u32 = 65;
const MAX_NAME_CHARS: usize = 60;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LutInfo {
    pub id: String,
    pub name: String,
}

// ---------- Validering ----------

/// Sjekker at teksten er en gyldig 3D-LUT i .cube-format. Returnerer størrelsen (N i N³).
pub fn validate_cube(text: &str) -> Result<u32, String> {
    let mut size: Option<u32> = None;
    let mut rows: u64 = 0;
    for (n, raw) in text.lines().enumerate() {
        let line = raw.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        let mut parts = line.split_whitespace();
        let head = parts.next().unwrap_or("");
        let starts_alpha = head.chars().next().is_some_and(|c| c.is_ascii_alphabetic() || c == '_');
        if starts_alpha {
            match head.to_ascii_uppercase().as_str() {
                "LUT_3D_SIZE" => {
                    let v: u32 = parts
                        .next()
                        .and_then(|s| s.parse().ok())
                        .ok_or_else(|| "Ugyldig LUT_3D_SIZE".to_string())?;
                    if !(MIN_LUT_SIZE..=MAX_LUT_SIZE).contains(&v) {
                        return Err(format!("LUT_3D_SIZE {v} støttes ikke ({MIN_LUT_SIZE}–{MAX_LUT_SIZE})"));
                    }
                    size = Some(v);
                }
                "LUT_1D_SIZE" => return Err("1D-LUT støttes ikke – bruk en 3D-LUT".into()),
                "LUT_3D_INPUT_RANGE" => return Err("LUT_3D_INPUT_RANGE støttes ikke".into()),
                "DOMAIN_MIN" | "DOMAIN_MAX" => {
                    let expect = if head.eq_ignore_ascii_case("DOMAIN_MIN") { 0.0 } else { 1.0 };
                    let ok = parts.take(3).all(|v| v.parse::<f64>().is_ok_and(|x| (x - expect).abs() < 1e-6));
                    if !ok {
                        return Err(format!("{head} støttes bare som 0–1"));
                    }
                }
                _ => {} // TITLE og ukjente nøkkelord
            }
            continue;
        }
        let values: Vec<f64> = line.split_whitespace().take(3).filter_map(|v| v.parse().ok()).collect();
        if values.len() != 3 || values.iter().any(|v| !v.is_finite()) {
            return Err(format!("Linje {}: forventet tre tall", n + 1));
        }
        rows += 1;
    }
    let size = size.ok_or_else(|| "Mangler LUT_3D_SIZE – er dette en 3D-LUT?".to_string())?;
    let expected = u64::from(size).pow(3);
    if rows != expected {
        return Err(format!("Feil antall rader: {rows}, forventet {expected}"));
    }
    Ok(size)
}

/// Gyldig LUT-ID = et rent filnavn som slutter på .cube (ingen stier, ikke skjult).
pub fn is_valid_lut_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 120
        && id.to_ascii_lowercase().ends_with(".cube")
        && !id.starts_with('.')
        && !id.contains(['/', '\\', ':'])
        && !id.contains("..")
        && !id.chars().any(char::is_control)
}

/// Lager et trygt filnavn (uten endelse) fra et vilkårlig navn.
pub fn sanitize_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| if c.is_alphanumeric() || matches!(c, ' ' | '-' | '_' | '(' | ')') { c } else { '_' })
        .collect();
    let trimmed: String = cleaned.trim().trim_matches('_').chars().take(MAX_NAME_CHARS).collect();
    if trimmed.is_empty() {
        "LUT".to_string()
    } else {
        trimmed
    }
}

fn lut_name(id: &str) -> String {
    Path::new(id).file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| id.to_string())
}

fn luts_dir(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("Finner ikke appens datamappe: {e}"))?
        .join("luts");
    fs::create_dir_all(&dir).map_err(|e| format!("Kunne ikke opprette {}: {e}", dir.display()))?;
    Ok(dir)
}

fn read_limited(path: &Path) -> Result<String, String> {
    let meta = fs::metadata(path).map_err(|e| format!("Kunne ikke lese {}: {e}", path.display()))?;
    if meta.len() > MAX_LUT_BYTES {
        return Err(format!("Filen er for stor ({} MB, maks 16 MB)", meta.len() / 1_048_576));
    }
    let bytes = fs::read(path).map_err(|e| format!("Kunne ikke lese {}: {e}", path.display()))?;
    // Noen verktøy skriver Latin-1 i TITLE – tall og nøkkelord er uansett ASCII.
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

// HaldCLUT_LEVEL12_V1: nivå 2–12. Nivå >8 resamples til 65³.
// Hald-piksler: R raskest, deretter G og B. Bruker trilineær interpolering.
fn hald_png_to_cube(source: &Path) -> Result<String, String> {
    let len = fs::metadata(source).map_err(|e| e.to_string())?.len();
    if len > 64 * 1024 * 1024 {
        return Err("HaldCLUT PNG er for stor (maks 64 MB)".into());
    }
    let (w, h) = image::image_dimensions(source)
        .map_err(|e| format!("Ugyldig PNG: {e}"))?;
    if w != h { return Err("HaldCLUT må være kvadratisk".into()); }
    let level = (2u32..=12).find(|v| v.pow(3) == w)
        .ok_or_else(|| "Ugyldig HaldCLUT-størrelse (nivå 2–12)".to_string())?;
    let input_size = level * level;
    let output_size = input_size.min(MAX_LUT_SIZE);
    let image = image::open(source)
        .map_err(|e| format!("Kunne ikke dekode HaldCLUT: {e}"))?.to_rgb8();
    let bytes = image.as_raw();
    let mut cube = String::with_capacity((output_size as usize).pow(3) * 30 + 180);
    cube.push_str(&format!("# HaldCLUT_LEVEL12_V1: {}\nLUT_3D_SIZE {}\n", source.display(), output_size));
    let last = (input_size - 1) as f64;
    let scale = last / (output_size - 1) as f64;
    for b in 0..output_size {
        for g in 0..output_size {
            for r in 0..output_size {
                let coords = [r as f64 * scale, g as f64 * scale, b as f64 * scale];
                let lo = coords.map(|v| (v.floor() as u32).min(input_size - 2));
                let frac = [coords[0] - lo[0] as f64,
                            coords[1] - lo[1] as f64,
                            coords[2] - lo[2] as f64];
                let mut result = [0.0f64; 3];
                for bz in 0..2u32 {
                    for gy in 0..2u32 {
                        for rx in 0..2u32 {
                            let weight = (if rx == 1 { frac[0] } else { 1.0 - frac[0] })
                                * (if gy == 1 { frac[1] } else { 1.0 - frac[1] })
                                * (if bz == 1 { frac[2] } else { 1.0 - frac[2] });
                            let index = (((lo[2] + bz) as usize * input_size as usize
                                + (lo[1] + gy) as usize) * input_size as usize
                                + (lo[0] + rx) as usize) * 3;
                            for ch in 0..3 { result[ch] += weight * bytes[index + ch] as f64 / 255.0; }
                        }
                    }
                }
                cube.push_str(&format!("{:.6} {:.6} {:.6}\n", result[0], result[1], result[2]));
            }
        }
    }
    Ok(cube)
}

/// Kopierer en validert LUT til mappen. Samme innhold som en eksisterende fil gjenbrukes.
pub fn import_into(dir: &Path, source: &Path) -> Result<LutInfo, String> {
    if !source.is_file() {
        return Err("Filen finnes ikke".into());
    }
    // HaldCLUT_IMPORT_V3
    let text = if source.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("png")) {
        hald_png_to_cube(source)?
    } else {
        read_limited(source)?
    };
    validate_cube(&text)?;
    let stem = sanitize_name(&source.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default());

    for n in 1..=999 {
        let id = if n == 1 { format!("{stem}.cube") } else { format!("{stem} ({n}).cube") };
        let target = dir.join(&id);
        if target.exists() {
            if fs::read_to_string(&target).is_ok_and(|existing| existing == text) {
                return Ok(LutInfo { name: lut_name(&id), id });
            }
            continue;
        }
        static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let tmp = dir.join(format!(".{id}.tmp-{}-{seq}", std::process::id()));
        fs::write(&tmp, text.as_bytes()).map_err(|e| format!("Kunne ikke lagre LUT: {e}"))?;
        if let Err(e) = fs::rename(&tmp, &target) {
            let _ = fs::remove_file(&tmp);
            return Err(format!("Kunne ikke lagre LUT: {e}"));
        }
        return Ok(LutInfo { name: lut_name(&id), id });
    }
    Err("For mange LUT-er med samme navn".into())
}

pub fn list_in(dir: &Path) -> Result<Vec<LutInfo>, String> {
    let entries = fs::read_dir(dir).map_err(|e| format!("Kunne ikke lese {}: {e}", dir.display()))?;
    let mut out: Vec<LutInfo> = entries
        .filter_map(Result::ok)
        .filter(|e| e.file_type().is_ok_and(|t| t.is_file()))
        .filter_map(|e| e.file_name().to_str().map(str::to_string))
        .filter(|id| is_valid_lut_id(id))
        .map(|id| LutInfo { name: lut_name(&id), id })
        .collect();
    out.sort_by_key(|l| l.name.to_lowercase());
    Ok(out)
}

// ---------- Kommandoer ----------

#[tauri::command]
pub async fn list_luts(app: AppHandle) -> Result<Vec<LutInfo>, String> {
    list_in(&luts_dir(&app)?)
}

/// `path` kommer fra den native fildialogen (brukerens eget valg). Filen valideres og kopieres.
#[tauri::command]
pub async fn import_lut(app: AppHandle, path: String) -> Result<LutInfo, String> {
    let dir = luts_dir(&app)?;
    let source = PathBuf::from(path);
    tauri::async_runtime::spawn_blocking(move || import_into(&dir, &source))
        .await
        .map_err(|e| format!("Import avbrutt: {e}"))?
}

#[tauri::command]
pub async fn load_lut(app: AppHandle, id: String) -> Result<String, String> {
    if !is_valid_lut_id(&id) {
        return Err("Ugyldig LUT-navn".into());
    }
    let path = luts_dir(&app)?.join(&id);
    if !path.is_file() {
        return Err(format!("«{}» finnes ikke lenger", lut_name(&id)));
    }
    read_limited(&path)
}

#[tauri::command]
pub async fn load_user_presets(library: State<'_, LibraryState>) -> Result<Option<String>, String> {
    let conn = library.lock_db();
    db::get_setting(&conn, USER_PRESETS_KEY).map_err(|e| format!("Databasefeil: {e}"))
}

#[tauri::command]
pub async fn save_user_presets(library: State<'_, LibraryState>, json: String) -> Result<(), String> {
    if json.len() > MAX_PRESETS_BYTES {
        return Err("For mange eller for store presets".into());
    }
    let value: serde_json::Value = serde_json::from_str(&json).map_err(|e| format!("Ugyldig JSON: {e}"))?;
    if !value.get("presets").is_some_and(serde_json::Value::is_array) {
        return Err("Ugyldig presetformat".into());
    }
    let conn = library.lock_db();
    db::set_setting(&conn, USER_PRESETS_KEY, &json).map_err(|e| format!("Databasefeil: {e}"))
}

#[tauri::command]
pub async fn load_catalog_setting(library: State<'_, LibraryState>, key: String) -> Result<Option<String>, String> {
    validate_catalog_key(&key)?;
    let conn = library.lock_db();
    db::get_setting(&conn, &key).map_err(|e| format!("Databasefeil: {e}"))
}

#[tauri::command]
pub async fn save_catalog_setting(library: State<'_, LibraryState>, key: String, json: String) -> Result<(), String> {
    validate_catalog_key(&key)?;
    if json.len() > MAX_SETTING_BYTES {
        return Err("Innstillingen er for stor til å lagres i katalogen".into());
    }
    let _: serde_json::Value = serde_json::from_str(&json).map_err(|e| format!("Ugyldig JSON: {e}"))?;
    let conn = library.lock_db();
    db::set_setting(&conn, &key, &json).map_err(|e| format!("Databasefeil: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cube(size: u32) -> String {
        let mut s = format!("TITLE \"Test æøå\"\n# kommentar\nLUT_3D_SIZE {size}\nDOMAIN_MIN 0 0 0\nDOMAIN_MAX 1.0 1.0 1.0\n");
        let n = size.pow(3);
        for i in 0..n {
            let v = f64::from(i) / f64::from(n);
            s.push_str(&format!("{v:.6} {v:.6} {v:.6}\n"));
        }
        s
    }

    #[test]
    fn validates_cube_files() {
        assert_eq!(validate_cube(&cube(2)), Ok(2));
        assert_eq!(validate_cube(&cube(17)), Ok(17));
        assert!(validate_cube("LUT_1D_SIZE 1024\n").is_err());
        assert!(validate_cube("LUT_3D_SIZE 2\n0 0 0\n").is_err());
        assert!(validate_cube("LUT_3D_SIZE 99\n").is_err());
        assert!(validate_cube("0 0 0\n").is_err());
        assert!(validate_cube(&cube(2).replace("DOMAIN_MAX 1.0 1.0 1.0", "DOMAIN_MAX 4 4 4")).is_err());
        assert!(validate_cube(&cube(2).replacen("0.000000 0.000000 0.000000", "0 x 0", 1)).is_err());
    }

    #[test]
    fn ids_and_names() {
        assert!(is_valid_lut_id("Min film.cube"));
        assert!(is_valid_lut_id("Kodak (2).CUBE"));
        assert!(!is_valid_lut_id("../hemmelig.cube"));
        assert!(!is_valid_lut_id("a/b.cube"));
        assert!(!is_valid_lut_id(".skjult.cube"));
        assert!(!is_valid_lut_id("C:x.cube"));
        assert!(!is_valid_lut_id("bilde.jpg"));
        assert_eq!(sanitize_name("Min/film: v2"), "Min_film_ v2");
        assert_eq!(sanitize_name("Fjell og fjord"), "Fjell og fjord");
        assert_eq!(sanitize_name("///"), "LUT");
    }

    #[test]
    fn import_copies_and_dedupes() {
        let base = std::env::temp_dir().join(format!("kornrom-luts-{}", std::process::id()));
        let dir = base.join("luts");
        fs::create_dir_all(&dir).expect("mappe");
        let src = base.join("Min film.cube");
        fs::write(&src, cube(2)).expect("skriv");

        let a = import_into(&dir, &src).expect("import");
        assert_eq!(a.id, "Min film.cube");
        let again = import_into(&dir, &src).expect("samme fil igjen");
        assert_eq!(again.id, a.id, "samme innhold skal gjenbrukes");

        fs::write(&src, cube(3)).expect("ny versjon");
        let b = import_into(&dir, &src).expect("annet innhold");
        assert_eq!(b.id, "Min film (2).cube");

        let bad = base.join("feil.cube");
        fs::write(&bad, "LUT_3D_SIZE 2\n").expect("skriv");
        assert!(import_into(&dir, &bad).is_err());

        let list = list_in(&dir).expect("liste");
        assert_eq!(list.len(), 2);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn validates_catalog_setting_allowlist() {
        assert!(validate_catalog_key("negative_user_presets").is_ok());
        assert!(validate_catalog_key("negative_reference_profile").is_ok());
        assert!(validate_catalog_key("export_profiles").is_ok());
        assert!(validate_catalog_key("workspace_panel_visibility").is_ok());
        assert!(validate_catalog_key("editor_mode").is_ok());
        assert!(validate_catalog_key("proofing_bg").is_ok());
        assert!(validate_catalog_key("user_presets").is_err());
        assert!(validate_catalog_key("../evil").is_err());
    }
}
