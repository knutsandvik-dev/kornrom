//! Redigeringer lagres som JSON ved siden av originalen: `IMG_1234.CR3.kornrom.json`.
//! Originalfilen røres ALDRI. Skriving er atomisk (midlertidig fil + rename i samme mappe).
//!
//! Backend validerer bare at innholdet er et JSON-objekt av rimelig størrelse;
//! frontend eier formatet (`{"format":"kornrom-edit","version":1,"settings":{…}}`).

use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use crate::formats;

pub const MAX_SIDECAR_BYTES: usize = 2 * 1024 * 1024; // trinn 23: penselstrøk

#[derive(Debug, thiserror::Error)]
pub enum SidecarError {
    #[error("Redigeringsfilen er for stor ({0} byte)")]
    TooLarge(usize),
    #[error("Ugyldig redigeringsfil: {0}")]
    InvalidJson(String),
    #[error("Kunne ikke {action} {path}: {source}")]
    Io {
        action: &'static str,
        path: PathBuf,
        #[source]
        source: std::io::Error,
    },
}

fn io_err<'a>(action: &'static str, path: &'a Path) -> impl FnOnce(std::io::Error) -> SidecarError + 'a {
    move |source| SidecarError::Io { action, path: path.to_path_buf(), source }
}

pub fn validate(json: &str) -> Result<(), SidecarError> {
    if json.len() > MAX_SIDECAR_BYTES {
        return Err(SidecarError::TooLarge(json.len()));
    }
    let value: serde_json::Value =
        serde_json::from_str(json).map_err(|e| SidecarError::InvalidJson(e.to_string()))?;
    if !value.is_object() {
        return Err(SidecarError::InvalidJson("forventet et JSON-objekt".into()));
    }
    Ok(())
}

/// Leser sidecar for et bilde. `None` hvis den ikke finnes.
pub fn load(image: &Path) -> Result<Option<String>, SidecarError> {
    let path = formats::sidecar_path(image);
    match fs::read_to_string(&path) {
        Ok(json) => {
            validate(&json)?;
            Ok(Some(json))
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(io_err("lese", &path)(e)),
    }
}

/// Skriver sidecar atomisk. Midlertidig fil starter med «.» så filovervåkingen ignorerer den.
pub fn save_raw(image: &Path, json: &str) -> Result<PathBuf, SidecarError> {
    static COUNTER: AtomicU64 = AtomicU64::new(0);
    validate(json)?;
    let target = formats::sidecar_path(image);
    let dir = target.parent().unwrap_or_else(|| Path::new("."));
    let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let n = COUNTER.fetch_add(1, Ordering::Relaxed);
    let tmp = dir.join(format!(".{name}.tmp-{}-{n}", std::process::id()));

    let write = || -> std::io::Result<()> {
        let mut file = fs::File::create(&tmp)?;
        file.write_all(json.as_bytes())?;
        file.write_all(b"\n")?;
        file.sync_all()
    };
    if let Err(e) = write() {
        let _ = fs::remove_file(&tmp);
        return Err(io_err("skrive", &tmp)(e));
    }
    // rename erstatter eksisterende fil atomisk (også på Windows).
    if let Err(e) = fs::rename(&tmp, &target) {
        let _ = fs::remove_file(&tmp);
        return Err(io_err("lagre", &target)(e));
    }
    Ok(target)
}

/// Sletter sidecar (brukes når alle innstillinger er tilbakestilt). Mangler den, er det greit.
pub fn delete_raw(image: &Path) -> Result<(), SidecarError> {
    let path = formats::sidecar_path(image);
    match fs::remove_file(&path) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(io_err("slette", &path)(e)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tmp_image() -> (PathBuf, PathBuf) {
        let dir = std::env::temp_dir().join(format!("kornrom-sidecar-{}-{:?}", std::process::id(), std::thread::current().id()));
        fs::create_dir_all(&dir).expect("tmp");
        let img = dir.join("IMG_0001.CR3");
        fs::write(&img, b"originalen").expect("bilde");
        (dir, img)
    }

    #[test]
    fn roundtrip_and_original_untouched() {
        let (dir, img) = tmp_image();
        assert_eq!(load(&img).expect("les"), None);

        let json = r#"{"format":"kornrom-edit","version":1,"settings":{"exposure":0.5}}"#;
        let path = save(&img, json).expect("lagre");
        assert!(path.ends_with("IMG_0001.CR3.kornrom.json"));
        assert_eq!(load(&img).expect("les").as_deref().map(str::trim), Some(json));
        save(&img, r#"{"version":2}"#).expect("overskriv");
        assert!(load(&img).expect("les").unwrap_or_default().contains("\"version\":2"));

        assert_eq!(fs::read(&img).expect("bilde"), b"originalen", "originalen skal aldri endres");
        let leftovers = fs::read_dir(&dir).expect("dir").filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-")).count();
        assert_eq!(leftovers, 0, "midlertidige filer skal ryddes");

        delete(&img).expect("slett");
        delete(&img).expect("slett igjen er ok");
        assert_eq!(load(&img).expect("les"), None);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_bad_content() {
        assert!(validate("[1,2]").is_err());
        assert!(validate("ikke json").is_err());
        assert!(validate(&format!("{{\"x\":\"{}\"}}", "a".repeat(MAX_SIDECAR_BYTES))).is_err());
        assert!(validate("{}").is_ok());
    }
}

/// Lagrer redigeringer (trinn 11): eksisterende merking (stjerner/flagg/farge) beholdes.
pub fn save(image: &Path, json: &str) -> Result<PathBuf, SidecarError> {
    let _guard = crate::marks::sidecar_lock();
    validate(json)?;
    let merged = crate::marks::merge_marks_into(image, json);
    save_raw(image, merged.as_deref().unwrap_or(json))
}

/// Sletter redigeringer (trinn 11): finnes det merking, blir en fil med bare den igjen.
pub fn delete(image: &Path) -> Result<(), SidecarError> {
    let _guard = crate::marks::sidecar_lock();
    match crate::marks::marks_only_document(image) {
        Some(doc) => save_raw(image, &doc).map(|_| ()),
        None => delete_raw(image),
    }
}
