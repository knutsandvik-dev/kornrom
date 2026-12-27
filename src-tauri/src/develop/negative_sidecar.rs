//! Separate, versioned negative settings sidecar; does not modify existing edit sidecars.
use tauri::State;
use crate::library::{db, LibraryState};
use serde_json::Value;
use std::{path::{Path, PathBuf},fs};

fn sidecar_path(original: &Path) -> Result<PathBuf,String> {
    let name=original.file_name().ok_or("Ugyldig filnavn")?.to_string_lossy();
    Ok(original.with_file_name(format!("{name}.kornrom-negative.json")))
}
fn locate(library:&LibraryState,id:i64)->Result<PathBuf,String>{
    let conn=library.lock_db();
    db::file_location(&conn,id).map_err(|e|e.to_string())?
      .map(|f|f.abs_path).ok_or_else(||"Bildet finnes ikke i katalogen".into())
}
fn validate(json:&str)->Result<String,String>{
    if json.len()>262_144 {return Err("Negativinnstillinger er for store (maks 256 KB)".into());}
    let value:Value=serde_json::from_str(json).map_err(|e|format!("Ugyldig JSON: {e}"))?;
    let obj=value.as_object().ok_or("Forventet JSON-objekt")?;
    if obj.get("version").and_then(Value::as_u64)!=Some(1){return Err("Ukjent sidecar-versjon".into());}
    let settings=obj.get("settings").and_then(Value::as_object).ok_or("Mangler settings")?;
    for field in ["filmBase","rgbMidtones","exposure","gamma","autoBalance"] {
        if !settings.contains_key(field){return Err(format!("Mangler {field}"));}
    }
    Ok(json.to_owned())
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
    tauri::async_runtime::spawn_blocking(move||{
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
    }).await.map_err(|e|e.to_string())?
}
