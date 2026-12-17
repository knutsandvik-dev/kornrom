//! UI-22 stage 1. Source read-only; destination write-only, never overwrites.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};
use walkdir::WalkDir;

const MAX_FILES: usize = 100_000;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportCandidate {
    pub relative_path: String,
    pub size: u64,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyRequest {
    pub relative_path: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CopyOutcome {
    pub relative_path: String,
    pub copied: bool,
    pub message: String,
}

fn safe_relative(value: &str) -> Result<PathBuf, String> {
    let path = Path::new(value);
    if path.as_os_str().is_empty() || !path.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err("Ugyldig relativ filsti".into());
    }
    Ok(path.to_path_buf())
}

fn sha256(path: &Path) -> Result<[u8; 32], String> {
    let mut file = File::open(path).map_err(|e| e.to_string())?;
    let mut hasher = Sha256::new();
    let mut buffer = [0u8; 128 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 { break; }
        hasher.update(&buffer[..count]);
    }
    Ok(hasher.finalize().into())
}

#[tauri::command]
pub async fn scan_import_source(source: String) -> Result<Vec<ImportCandidate>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let root = fs::canonicalize(&source).map_err(|e| e.to_string())?;
        if !root.is_dir() { return Err("Kilden er ikke en mappe".into()); }
        let mut files = Vec::new();
        for entry in WalkDir::new(&root).follow_links(false).into_iter() {
            let entry = entry.map_err(|e| e.to_string())?;
            if !entry.file_type().is_file() { continue; }
            let path = entry.path();
            if crate::formats::kind_for_path(path).is_none() { continue; }
            let relative = path.strip_prefix(&root).map_err(|e| e.to_string())?;
            files.push(ImportCandidate {
                relative_path: relative.to_string_lossy().replace('\\', "/"),
                size: entry.metadata().map_err(|e| e.to_string())?.len(),
            });
            if files.len() > MAX_FILES { return Err("For mange filer i én import".into()); }
        }
        files.sort_by(|a,b| a.relative_path.cmp(&b.relative_path));
        Ok(files)
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn copy_import_files(
    source: String,
    destination: String,
    files: Vec<CopyRequest>,
) -> Result<Vec<CopyOutcome>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        if files.len() > MAX_FILES { return Err("For mange filer".into()); }
        let source_root = fs::canonicalize(&source).map_err(|e| e.to_string())?;
        if !source_root.is_dir() { return Err("Ugyldig kilde".into()); }
        fs::create_dir_all(&destination).map_err(|e| e.to_string())?;
        let dest_root = fs::canonicalize(&destination).map_err(|e| e.to_string())?;
        if dest_root.starts_with(&source_root) || source_root.starts_with(&dest_root) {
            return Err("Kilde og mål kan ikke være samme eller overlappende mappe".into());
        }
        let mut outcomes = Vec::new();
        for item in files {
            let rel = safe_relative(&item.relative_path)?;
            let from = source_root.join(&rel);
            let canonical = fs::canonicalize(&from).map_err(|e| e.to_string())?;
            if !canonical.starts_with(&source_root) || !canonical.is_file()
                || crate::formats::kind_for_path(&canonical).is_none() {
                return Err(format!("Ugyldig bildefil: {}", item.relative_path));
            }
            let to = dest_root.join(&rel);
            let parent = to.parent().ok_or("Mangler målmappe")?;
            fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            let parent_real = fs::canonicalize(parent).map_err(|e| e.to_string())?;
            if !parent_real.starts_with(&dest_root) { return Err("Utrygg målmappe".into()); }
            let mut output = match OpenOptions::new().write(true).create_new(true).open(&to) {
                Ok(f) => f,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    outcomes.push(CopyOutcome {relative_path:item.relative_path, copied:false, message:"Finnes allerede, ikke overskrevet".into()});
                    continue;
                }
                Err(e) => return Err(e.to_string()),
            };
            let result = (|| -> Result<(), String> {
                let mut input = File::open(&canonical).map_err(|e| e.to_string())?;
                std::io::copy(&mut input, &mut output).map_err(|e| e.to_string())?;
                output.flush().map_err(|e| e.to_string())?;
                output.sync_all().map_err(|e| e.to_string())?;
                drop(output);
                if sha256(&canonical)? != sha256(&to)? { return Err("SHA-256 avvik".into()); }
                Ok(())
            })();
            if let Err(error) = result {
                let _ = fs::remove_file(&to);
                return Err(format!("Importfeil for {}: {error}", item.relative_path));
            }
            outcomes.push(CopyOutcome {relative_path:item.relative_path, copied:true, message:"Kopiert og SHA-256-verifisert".into()});
        }
        Ok(outcomes)
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_unsafe_paths() {
        assert!(safe_relative("../photo.cr3").is_err());
        assert!(safe_relative("/photo.cr3").is_err());
        assert!(safe_relative("DCIM/IMG_001.CR3").is_ok());
    }

    #[test]
    fn copies_verifies_and_never_overwrites() {
        use std::time::{SystemTime, UNIX_EPOCH};
        let nonce = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let base = std::env::temp_dir().join(format!("kornrom-ui22-copy-{}-{nonce}", std::process::id()));
        let src = base.join("source");
        let dst = base.join("destination");
        fs::create_dir_all(src.join("DCIM")).unwrap();
        fs::create_dir_all(&dst).unwrap();
        let original = src.join("DCIM").join("TEST_0001.CR2");
        let bytes = b"Kornrom UI22 synthetic test bytes";
        fs::write(&original, bytes).unwrap();
        let request = || vec![CopyRequest { relative_path: "DCIM/TEST_0001.CR2".into() }];
        let call = || tauri::async_runtime::block_on(copy_import_files(
            src.to_string_lossy().into_owned(),
            dst.to_string_lossy().into_owned(),
            request(),
        ));
        let first = call().expect("first import should succeed");
        assert_eq!(first.len(), 1);
        assert!(first[0].copied);
        let copy = dst.join("DCIM").join("TEST_0001.CR2");
        assert_eq!(fs::read(&copy).unwrap(), bytes);
        assert_eq!(sha256(&original).unwrap(), sha256(&copy).unwrap());
        let second = call().expect("duplicate import should succeed without writing");
        assert_eq!(second.len(), 1);
        assert!(!second[0].copied);
        assert_eq!(fs::read(&copy).unwrap(), bytes);
        assert_eq!(fs::read(&original).unwrap(), bytes);
        fs::remove_dir_all(&base).unwrap();
    }
}
