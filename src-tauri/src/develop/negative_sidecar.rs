//! Separate, versioned negative settings sidecar; does not modify existing edit sidecars.
use tauri::State;
use crate::library::{db, LibraryState};
use serde_json::Value;
use std::{path::{Path, PathBuf},fs};

pub(crate) fn sidecar_path(original: &Path) -> Result<PathBuf,String> {
    let name=original.file_name().ok_or("Ugyldig filnavn")?.to_string_lossy();
    Ok(original.with_file_name(format!("{name}.kornrom-negative.json")))
}
fn locate(library:&LibraryState,id:i64)->Result<PathBuf,String>{
    let conn=library.lock_db();
    db::file_location(&conn,id).map_err(|e|e.to_string())?
      .map(|f|f.abs_path).ok_or_else(||"Bildet finnes ikke i katalogen".into())
}
fn validate_optional_finite_array<const N: usize>(settings: &serde_json::Map<String, Value>, key: &str) -> Result<(), String> {
    let Some(val) = settings.get(key) else { return Ok(()); };
    if val.is_null() { return Ok(()); }
    let arr = val.as_array().ok_or_else(|| format!("Ugyldig {key}: forventet tabell"))?;
    if arr.len() != N || !arr.iter().all(|v| v.as_f64().is_some_and(f64::is_finite)) {
        return Err(format!("Ugyldig {key}: forventet {N} endelige tall"));
    }
    Ok(())
}
fn validate_optional_number(settings: &serde_json::Map<String, Value>, key: &str) -> Result<(), String> {
    let Some(val) = settings.get(key) else { return Ok(()); };
    if val.is_null() { return Ok(()); }
    if !val.as_f64().is_some_and(f64::is_finite) {
        return Err(format!("Ugyldig {key}: forventet endelig tall"));
    }
    Ok(())
}
pub fn validate(json:&str)->Result<String,String>{
    if json.len()>262_144 {return Err("Negativinnstillinger er for store (maks 256 KB)".into());}
    let value:Value=serde_json::from_str(json).map_err(|e|format!("Ugyldig JSON: {e}"))?;
    let obj=value.as_object().ok_or("Forventet JSON-objekt")?;
    let version = obj.get("version").and_then(Value::as_u64);
    if !matches!(version, Some(1 | 2)) {return Err("Ukjent sidecar-versjon".into());}
    let settings=obj.get("settings").and_then(Value::as_object).ok_or("Mangler settings")?;
    for field in ["filmBase","rgbMidtones","exposure","gamma","autoBalance"] {
        if !settings.contains_key(field){return Err(format!("Mangler {field}"));}
    }
    // Validate optional v2 physics/reproducibility fields when present.
    validate_optional_finite_array::<3>(settings, "filmBaseLinear")?;
    validate_optional_finite_array::<4>(settings, "region")?;
    validate_optional_finite_array::<9>(settings, "colorCheckerMatrix")?;
    validate_optional_number(settings, "unmixStrength")?;
    validate_optional_number(settings, "shadesOfGrayStrength")?;
    validate_optional_number(settings, "zoneStrength")?;
    if let Some(grid) = settings.get("zoneGrid").filter(|v| !v.is_null()) {
        if !matches!(grid.as_str(), Some("5x4" | "8x6")) {
            return Err("Ugyldig zoneGrid: forventet '5x4' eller '8x6'".into());
        }
    }
    if let Some(bs) = settings.get("baseSource").filter(|v| !v.is_null()) {
        if !matches!(bs.as_str(), Some("sampled" | "auto" | "none")) {
            return Err("Ugyldig baseSource".into());
        }
    }
    if let Some(ds) = settings.get("decodeSpace").filter(|v| !v.is_null()) {
        if !matches!(ds.as_str(), Some("srgb-cam" | "raw-neutral")) {
            return Err("Ugyldig decodeSpace".into());
        }
    }
    Ok(json.to_owned())
}
fn write_atomic_text(path: &Path, text: &str) -> Result<(), String> {
    static TMP_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = TMP_SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let pid = std::process::id();
    let file_name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "negative".into());
    let tmp = path.with_file_name(format!(".{file_name}.tmp-{pid}-{seq}"));
    use std::io::Write;
    let mut file=fs::OpenOptions::new().write(true).create_new(true).open(&tmp)
        .map_err(|e|format!("Kunne ikke opprette midlertidig fil: {e}"))?;
    let result=(|| -> Result<(),String> {
        file.write_all(text.as_bytes()).map_err(|e|e.to_string())?;
        file.sync_all().map_err(|e|e.to_string())?;
        drop(file);
        #[cfg(unix)]
        {
            fs::rename(&tmp,&path).map_err(|e|format!("Kunne ikke erstatte sidecar: {e}"))?;
        }
        #[cfg(not(unix))]
        {
            // Keep old sidecar if replacing fails; Windows rename cannot overwrite.
            let backup = path.with_file_name(format!(".{file_name}.bak-{pid}-{seq}"));
            if path.exists() {
                fs::rename(&path,&backup).map_err(|e|e.to_string())?;
                if let Err(e)=fs::rename(&tmp,&path) {
                    let _=fs::rename(&backup,&path);
                    return Err(format!("Kunne ikke erstatte sidecar: {e}"));
                }
                let _=fs::remove_file(backup);
            } else {
                fs::rename(&tmp,&path).map_err(|e|e.to_string())?;
            }
        }
        Ok(())
    })();
    if result.is_err(){let _=fs::remove_file(tmp);}
    result
}
#[tauri::command]
pub async fn load_negative_sidecar(library:State<'_,LibraryState>,file_id:i64)->Result<Option<String>,String>{
    let original=locate(&library,file_id)?;
    let path=sidecar_path(&original)?;
    tauri::async_runtime::spawn_blocking(move||match fs::read_to_string(path){
        Ok(text)=>validate(&text).map(Some),
        Err(e) if e.kind()==std::io::ErrorKind::NotFound=>Ok(None),
        Err(e)=>Err(format!("Kunne ikke lese negativinnstillinger: {e}")),
    }).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn save_negative_sidecar(library:State<'_,LibraryState>,file_id:i64,json:String)->Result<(),String>{
    let text=validate(&json)?;
    let original=locate(&library,file_id)?;
    if !original.is_file(){return Err("Originalbildet er ikke tilgjengelig".into());}
    let path=sidecar_path(&original)?;
    tauri::async_runtime::spawn_blocking(move|| write_atomic_text(&path, &text)).await.map_err(|e|e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    fn valid_v1() -> &'static str {
        r#"{"version":1,"settings":{"filmBase":[220,145,98],"rgbMidtones":[0,0,0],"exposure":0.2,"gamma":1.0,"autoBalance":35}}"#
    }

    fn valid_v2() -> &'static str {
        r#"{"version":2,"settings":{"filmBase":[220,145,98],"filmBaseLinear":[0.71,0.28,0.12],"rgbMidtones":[0,0,0],"exposure":0.2,"gamma":1.0,"autoBalance":0,"unmixStrength":0.42,"shadesOfGrayStrength":0.2,"zoneStrength":0.5,"zoneGrid":"8x6","region":[0.05,0.05,0.9,0.9],"baseSource":"sampled","decodeSpace":"srgb-cam","engineVersion":2}}"#
    }

    #[test]
    fn accepts_v1_and_v2_sidecars() {
        assert!(validate(valid_v1()).is_ok());
        assert!(validate(valid_v2()).is_ok());
    }

    #[test]
    fn rejects_invalid_version_json_missing_fields_and_oversized() {
        assert!(validate("{not json").is_err());
        assert!(validate("[]").is_err());
        assert!(validate(r#"{"version":3,"settings":{"filmBase":[1,1,1],"rgbMidtones":[0,0,0],"exposure":0,"gamma":1,"autoBalance":0}}"#).is_err());
        assert!(validate(r#"{"version":1,"settings":{"filmBase":[1,1,1]}}"#).is_err());
        let big = format!(r#"{{"version":2,"settings":{{"filmBase":[1,1,1],"rgbMidtones":[0,0,0],"exposure":0,"gamma":1,"autoBalance":0,"pad":"{}"}}}}"#, "x".repeat(262_144));
        assert!(validate(&big).is_err());
    }

    #[test]
    fn rejects_malformed_optional_v2_fields() {
        let bad_grid = r#"{"version":2,"settings":{"filmBase":[220,145,98],"rgbMidtones":[0,0,0],"exposure":0,"gamma":1,"autoBalance":0,"zoneGrid":"10x10"}}"#;
        assert!(validate(bad_grid).is_err());
        let bad_base_lin = r#"{"version":2,"settings":{"filmBase":[220,145,98],"filmBaseLinear":[0.5,0.5],"rgbMidtones":[0,0,0],"exposure":0,"gamma":1,"autoBalance":0}}"#;
        assert!(validate(bad_base_lin).is_err());
        let bad_source = r#"{"version":2,"settings":{"filmBase":[220,145,98],"rgbMidtones":[0,0,0],"exposure":0,"gamma":1,"autoBalance":0,"baseSource":"guessed"}}"#;
        assert!(validate(bad_source).is_err());
        let bad_space = r#"{"version":2,"settings":{"filmBase":[220,145,98],"rgbMidtones":[0,0,0],"exposure":0,"gamma":1,"autoBalance":0,"decodeSpace":"adobe-rgb"}}"#;
        assert!(validate(bad_space).is_err());
    }

    #[test]
    fn atomic_write_roundtrip_and_replace_preserves_old_on_invalid_input() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("kornrom-sidecar-test-{}-{stamp}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let path = sidecar_path(&dir.join("frame.ARW")).unwrap();

        write_atomic_text(&path, valid_v1()).unwrap();
        assert_eq!(validate(&fs::read_to_string(&path).unwrap()).unwrap(), valid_v1());

        // Invalid payload is rejected before touching disk, preserving existing v1 sidecar.
        assert!(validate("{corrupt").is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), valid_v1());

        // Replacing with v2 succeeds atomically and leaves no leftover temp files.
        write_atomic_text(&path, valid_v2()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), valid_v2());
        let entries: Vec<_> = fs::read_dir(&dir).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        assert_eq!(entries, vec!["frame.ARW.kornrom-negative.json".to_string()]);
        let _ = fs::remove_dir_all(&dir);
    }
}
