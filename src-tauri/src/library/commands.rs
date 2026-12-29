//! Tauri-kommandoer for biblioteket. Frontend sender kun ID-er – unntatt mappestiene
//! brukeren selv har valgt i den native mappevelgeren.

use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::time::Duration;

use serde::Serialize;
use tauri::State;

use super::scan::Job;
use super::{db, LibraryState};
use crate::thumbs;

/// Nøkkel i settings-tabellen for visningsvalg (valgt mappe, sortering …).
const UI_STATE_KEY: &str = "ui_state";
const UI_STATE_MAX_BYTES: usize = 16 * 1024;

type CmdResult<T> = Result<T, String>;

fn db_err(e: rusqlite::Error) -> String {
    format!("Databasefeil: {e}")
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedRoot {
    pub path: String,
    pub reason: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AddRootsResult {
    pub added: Vec<db::RootInfo>,
    pub skipped: Vec<SkippedRoot>,
}

#[tauri::command]
pub async fn library_overview(state: State<'_, LibraryState>) -> CmdResult<Vec<db::RootInfo>> {
    let mut roots = {
        let conn = state.lock_db();
        db::list_roots_unlocked_info(&conn).map_err(db_err)?
    };
    // Perform filesystem online checks outside the SQLite mutex so a slow/offline NAS never blocks the DB.
    tauri::async_runtime::spawn_blocking(move || {
        for r in &mut roots {
            r.online = Path::new(&r.path).is_dir();
        }
        roots
    })
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn list_folders(state: State<'_, LibraryState>, root_id: i64) -> CmdResult<Vec<db::FolderInfo>> {
    let conn = state.lock_db();
    db::list_folders(&conn, root_id).map_err(db_err)
}

#[tauri::command]
pub async fn list_files(
    state: State<'_, LibraryState>,
    root_id: i64,
    folder: String,
    recursive: bool,
    sort: String,
) -> CmdResult<Vec<db::FileEntry>> {
    let sort = db::SortMode::parse(&sort).ok_or_else(|| format!("Ukjent sortering: {sort}"))?;
    let conn = state.lock_db();
    db::list_files(&conn, root_id, &folder, recursive, sort).map_err(db_err)
}

#[tauri::command]
pub async fn add_library_roots(state: State<'_, LibraryState>, paths: Vec<String>) -> CmdResult<AddRootsResult> {
    let mut skipped = Vec::new();
    let mut new_ids = Vec::new();
    let added = {
        let conn = state.lock_db();
        let mut existing: Vec<PathBuf> = db::list_roots(&conn)
            .map_err(db_err)?
            .into_iter()
            .map(|r| PathBuf::from(r.path))
            .collect();

        for raw in paths {
            match validate_root(&raw, &existing) {
                Ok((canonical, as_str)) => {
                    let id = db::insert_root(&conn, &as_str).map_err(db_err)?;
                    existing.push(canonical);
                    new_ids.push(id);
                }
                Err(reason) => skipped.push(SkippedRoot { path: raw, reason }),
            }
        }
        db::list_roots(&conn)
            .map_err(db_err)?
            .into_iter()
            .filter(|r| new_ids.contains(&r.id))
            .collect::<Vec<_>>()
    };

    for id in &new_ids {
        let root = {
            let conn = state.lock_db();
            db::get_root(&conn, *id).map_err(db_err)?
        };
        if let Some(root) = root {
            state.watch_root(&root);
        }
        if !state.queue_job(Job::Scan(*id)) {
            return Err("Skannetråden kjører ikke – start appen på nytt".into());
        }
    }
    Ok(AddRootsResult { added, skipped })
}

#[tauri::command]
pub async fn rescan_root(state: State<'_, LibraryState>, root_id: i64) -> CmdResult<()> {
    let root = load_root(&state, root_id)?;
    if !root.path.is_dir() {
        return Err(format!("«{}» er frakoblet", db::root_name(&root.path)));
    }
    state.watch_root(&root);
    if state.queue_job(Job::Scan(root_id)) {
        Ok(())
    } else {
        Err("Skannetråden kjører ikke – start appen på nytt".into())
    }
}

/// Fjerner en rotmappe fra biblioteket. Sletter KUN katalogoppføringer og miniatyrer – aldri bildefiler.
#[tauri::command]
pub async fn remove_library_root(state: State<'_, LibraryState>, root_id: i64) -> CmdResult<()> {
    load_root(&state, root_id)?;
    stop_scan_of(&state, root_id).await;
    state.unwatch_root(root_id);

    let files = {
        let conn = state.lock_db();
        db::delete_root(&conn, root_id).map_err(db_err)?
    };
    let cache_dir = state.cache_dir.clone();
    std::thread::spawn(move || thumbs::remove_cached(&cache_dir, &files));
    Ok(())
}

#[tauri::command]
pub async fn set_root_subfolders(state: State<'_, LibraryState>, root_id: i64, include: bool) -> CmdResult<()> {
    load_root(&state, root_id)?;
    stop_scan_of(&state, root_id).await;
    let removed = {
        let conn = state.lock_db();
        db::set_include_subfolders(&conn, root_id, include).map_err(db_err)?
    };
    let cache_dir = state.cache_dir.clone();
    std::thread::spawn(move || thumbs::remove_cached(&cache_dir, &removed));

    let root = load_root(&state, root_id)?;
    if root.path.is_dir() {
        state.watch_root(&root); // ny modus (rekursiv / ikke rekursiv)
        state.queue_job(Job::Scan(root_id));
    }
    Ok(())
}

/// Åpner rotmappen i systemets filbehandler.
#[tauri::command]
pub async fn reveal_root(state: State<'_, LibraryState>, root_id: i64) -> CmdResult<()> {
    let root = load_root(&state, root_id)?;
    if !root.path.is_dir() {
        return Err(format!("«{}» er frakoblet", db::root_name(&root.path)));
    }
    open_in_file_manager(&root.path).map_err(|e| format!("Kunne ikke åpne filbehandler: {e}"))
}

/// Åpner en undermappe (katalog) i systemets filbehandler.
#[tauri::command]
pub async fn reveal_folder(state: State<'_, LibraryState>, root_id: i64, folder: String) -> CmdResult<()> {
    let root = load_root(&state, root_id)?;
    if !root.path.is_dir() {
        return Err(format!("«{}» er frakoblet", db::root_name(&root.path)));
    }
    let root_canon = simplify(std::fs::canonicalize(&root.path).map_err(|e| format!("Kunne ikke åpne filbehandler: {e}"))?);
    let clean = folder.trim().replace('\\', "/");
    let target = if clean.is_empty() {
        root_canon.clone()
    } else {
        let rel = Path::new(&clean);
        if !rel.components().all(|c| matches!(c, std::path::Component::Normal(_))) {
            return Err("Ugyldig mappesti".into());
        }
        simplify(std::fs::canonicalize(root_canon.join(rel)).map_err(|e| format!("Mappen finnes ikke: {e}"))?)
    };
    if !target.starts_with(&root_canon) || !target.is_dir() {
        return Err("Ugyldig mappesti".into());
    }
    open_in_file_manager(&target).map_err(|e| format!("Kunne ikke åpne filbehandler: {e}"))
}

/// Åpner og (der OS støtter det) markerer et bilde i systemets filbehandler.
#[tauri::command]
pub async fn reveal_file(state: State<'_, LibraryState>, file_id: i64) -> CmdResult<()> {
    let loc = {
        let conn = state.lock_db();
        db::file_location(&conn, file_id)
            .map_err(db_err)?
            .ok_or_else(|| "Bildet finnes ikke i biblioteket".to_string())?
    };
    reveal_file_in_manager(&loc.abs_path).map_err(|e| format!("Kunne ikke åpne filbehandler: {e}"))
}

#[tauri::command]
pub async fn get_ui_state(state: State<'_, LibraryState>) -> CmdResult<Option<String>> {
    let conn = state.lock_db();
    db::get_setting(&conn, UI_STATE_KEY).map_err(db_err)
}

#[tauri::command]
pub async fn set_ui_state(state: State<'_, LibraryState>, json: String) -> CmdResult<()> {
    if json.len() > UI_STATE_MAX_BYTES {
        return Err("Visningsvalg er for store".into());
    }
    serde_json::from_str::<serde_json::Value>(&json).map_err(|e| format!("Ugyldig JSON: {e}"))?;
    let conn = state.lock_db();
    db::set_setting(&conn, UI_STATE_KEY, &json).map_err(db_err)
}

// ---------- Hjelpere ----------

fn load_root(state: &LibraryState, root_id: i64) -> CmdResult<db::RootRow> {
    let conn = state.lock_db();
    db::get_root(&conn, root_id)
        .map_err(db_err)?
        .ok_or_else(|| "Mappen finnes ikke i biblioteket".to_string())
}

/// Avbryter skanning av en bestemt rotmappe og venter (maks 3 s) til arbeidertråden har sluppet den.
async fn stop_scan_of(state: &LibraryState, root_id: i64) {
    let control = &state.scan_control;
    if control.current_root.load(Ordering::SeqCst) != root_id {
        return;
    }
    control.cancel.store(true, Ordering::SeqCst);
    for _ in 0..60 {
        if control.current_root.load(Ordering::SeqCst) != root_id {
            return;
        }
        tauri::async_runtime::spawn_blocking(|| std::thread::sleep(Duration::from_millis(50)))
            .await
            .ok();
    }
}

pub(crate) fn open_in_file_manager(path: &Path) -> std::io::Result<()> {
    let canonical = simplify(std::fs::canonicalize(path)?);
    if !canonical.is_dir() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Ikke en mappe",
        ));
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let _ = canonical;
        return Err(CmdError::io(
            "Mappeåpning støttes bare på datamaskin.",
            "Plattformbegrensning",
        ));
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let program = if cfg!(target_os = "windows") {
            "explorer"
        } else if cfg!(target_os = "macos") {
            "open"
        } else {
            "xdg-open"
        };
        let mut child = std::process::Command::new(program).arg(&canonical).spawn()?;
        // Unngå «zombie»-prosesser: vent på at hjelpeprogrammet avslutter, i bakgrunnen.
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }
}

pub(crate) fn reveal_file_in_manager(path: &Path) -> std::io::Result<()> {
    let canonical = simplify(std::fs::canonicalize(path)?);
    if canonical.is_dir() {
        return open_in_file_manager(&canonical);
    }
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let _ = canonical;
        return Err(std::io::Error::new(
            std::io::ErrorKind::Unsupported,
            "Filbehandler støttes bare på datamaskin.",
        ));
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        #[cfg(target_os = "windows")]
        let mut child = std::process::Command::new("explorer")
            .arg(format!("/select,{}", canonical.display()))
            .spawn()?;
        #[cfg(target_os = "macos")]
        let mut child = std::process::Command::new("open")
            .arg("-R")
            .arg(&canonical)
            .spawn()?;
        #[cfg(not(any(target_os = "windows", target_os = "macos")))]
        let mut child = {
            let parent = canonical.parent().ok_or_else(|| {
                std::io::Error::new(std::io::ErrorKind::NotFound, "Mangler foreldremappe")
            })?;
            std::process::Command::new("xdg-open").arg(parent).spawn()?
        };
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }
}

fn validate_feedback_mailto(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.len() > 4096 {
        return Err("E-postlenken er for lang.".into());
    }
    if trimmed
        .chars()
        .any(|c| matches!(c, '\0' | '\r' | '\n' | '"' | '|' | '<' | '>' | '^'))
    {
        return Err("Ugyldige tegn i e-postlenken.".into());
    }
    if !trimmed.starts_with("mailto:knut@sandvik.bz") {
        return Err("Ugyldig mottaker for tilbakemelding.".into());
    }
    let after = &trimmed["mailto:knut@sandvik.bz".len()..];
    if !after.is_empty() && !after.starts_with('?') {
        return Err("Ugyldig mottaker for tilbakemelding.".into());
    }
    Ok(trimmed)
}

const GITHUB_ISSUES_NEW_URL: &str = "https://github.com/knutsandvik-dev/kornrom/issues/new";

fn validate_feedback_github_url(raw: &str) -> Result<&str, String> {
    let trimmed = raw.trim();
    if trimmed.len() > 4096 {
        return Err("GitHub-lenken er for lang.".into());
    }
    if trimmed
        .chars()
        .any(|c| c.is_control() || matches!(c, '"' | '|' | '<' | '>' | '^'))
    {
        return Err("Ugyldige tegn i GitHub-lenken.".into());
    }
    if !trimmed.starts_with(GITHUB_ISSUES_NEW_URL) {
        return Err("Ugyldig mål for GitHub Issue.".into());
    }
    let after = &trimmed[GITHUB_ISSUES_NEW_URL.len()..];
    if !after.is_empty() && !after.starts_with('?') {
        return Err("Ugyldig mål for GitHub Issue.".into());
    }
    Ok(trimmed)
}

pub(crate) fn open_external_url(url: &str, err_label: &str) -> CmdResult<()> {
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let _ = (url, err_label);
        return Err("Ekstern URL-åpning støttes bare på datamaskin.".into());
    }
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    {
        let mut cmd = if cfg!(target_os = "windows") {
            let mut c = std::process::Command::new("rundll32");
            c.arg("url.dll,FileProtocolHandler").arg(url);
            c
        } else if cfg!(target_os = "macos") {
            let mut c = std::process::Command::new("open");
            c.arg(url);
            c
        } else {
            let mut c = std::process::Command::new("xdg-open");
            c.arg(url);
            c
        };
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Kunne ikke åpne {err_label}: {e}"))?;
        std::thread::spawn(move || {
            let _ = child.wait();
        });
        Ok(())
    }
}

#[tauri::command]
pub async fn open_feedback_mailto(url: String) -> CmdResult<()> {
    let validated = validate_feedback_mailto(&url)?;
    open_external_url(validated, "e-postklienten")
}

#[tauri::command]
pub async fn open_feedback_github_issue(url: String) -> CmdResult<()> {
    let validated = validate_feedback_github_url(&url)?;
    open_external_url(validated, "nettleseren")
}

#[tauri::command]
pub async fn cancel_scan(state: State<'_, LibraryState>) -> CmdResult<bool> {
    let control = &state.scan_control;
    if control.running.load(Ordering::SeqCst) {
        control.cancel.store(true, Ordering::SeqCst);
        Ok(true)
    } else {
        Ok(false)
    }
}

/// Sjekker at stien er en mappe og ikke overlapper med eksisterende rotmapper.
fn validate_root(raw: &str, existing: &[PathBuf]) -> Result<(PathBuf, String), String> {
    let canonical = std::fs::canonicalize(raw).map_err(|e| format!("Finner ikke mappen ({e})"))?;
    let canonical = simplify(canonical);
    if !canonical.is_dir() {
        return Err("Er ikke en mappe".into());
    }
    let as_str = canonical
        .to_str()
        .ok_or_else(|| "Stien inneholder tegn som ikke støttes".to_string())?
        .to_string();
    for ex in existing {
        if &canonical == ex {
            return Err("Mappen er allerede i biblioteket".into());
        }
        if canonical.starts_with(ex) {
            return Err(format!("Ligger allerede inne i «{}»", db::root_name(ex)));
        }
        if ex.starts_with(&canonical) {
            return Err(format!(
                "Inneholder «{}», som allerede er i biblioteket",
                db::root_name(ex)
            ));
        }
    }
    Ok((canonical, as_str))
}

/// Windows: `\\?\C:\Bilder` → `C:\Bilder` (canonicalize gir «verbatim»-stier).
fn simplify(path: PathBuf) -> PathBuf {
    if cfg!(windows) {
        if let Some(rest) = path.to_str().and_then(|s| s.strip_prefix(r"\\?\")) {
            if rest.as_bytes().get(1) == Some(&b':') {
                return Path::new(rest).to_path_buf();
            }
        }
    }
    path
}

#[cfg(test)]
mod tests {
    use super::validate_root;

    #[test]
    fn rejects_overlap_and_duplicates() {
        let base = std::env::temp_dir().join(format!("kornrom-roots-{}", std::process::id()));
        let child = base.join("barn");
        std::fs::create_dir_all(&child).expect("mapper");
        let base_canon = std::fs::canonicalize(&base).expect("canon");

        let existing = vec![super::simplify(base_canon.clone())];
        assert!(validate_root(base.to_str().expect("utf8"), &existing).is_err());
        assert!(validate_root(child.to_str().expect("utf8"), &existing).is_err());
        assert!(validate_root(base.to_str().expect("utf8"), &[]).is_ok());
        assert!(validate_root("/finnes/ikke/kornrom", &[]).is_err());
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn validates_feedback_mailto_strictly() {
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz").is_ok());
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz?subject=Test&body=Hei").is_ok());
        assert!(super::validate_feedback_mailto("mailto:other@example.com").is_err());
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz.evil.com").is_err());
        assert!(super::validate_feedback_mailto("https://example.com").is_err());
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz?subject=a\nb").is_err());
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz?subject=a\"b").is_err());
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz?subject=a|b").is_err());
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz?subject=a<b").is_err());
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz?subject=a>b").is_err());
        assert!(super::validate_feedback_mailto("mailto:knut@sandvik.bz?subject=a^b").is_err());
    }

    #[test]
    fn validates_feedback_github_url_strictly() {
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new").is_ok());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new?title=Test&labels=bug&body=Hei").is_ok());
        assert!(super::validate_feedback_github_url("https://github.com/other/repo/issues/new").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new.evil").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new/extra").is_err());
        assert!(super::validate_feedback_github_url("http://github.com/knutsandvik-dev/kornrom/issues/new").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new?title=a\nb").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new?title=a\tb").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new?title=a\"b").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new?title=a|b").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new?title=a<b").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new?title=a>b").is_err());
        assert!(super::validate_feedback_github_url("https://github.com/knutsandvik-dev/kornrom/issues/new?title=a^b").is_err());
        let too_long = format!(
            "https://github.com/knutsandvik-dev/kornrom/issues/new?body={}",
            "a".repeat(4100)
        );
        assert!(super::validate_feedback_github_url(&too_long).is_err());
    }
}
