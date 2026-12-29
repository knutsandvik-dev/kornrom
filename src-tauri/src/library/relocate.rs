//! Safe folder relink, move, and automatic relocation of moved images.
//!
//! Preserves all database-only data (`file_keywords`, `collection_files`, `film_roll_files`,
//! `ui23_metadata`, `virtual_copies`, `rating`, `flag`, `label`) by updating `library_roots.path`
//! or `files.(root_id, rel_path, folder)` in-place inside a SQLite transaction instead of deleting
//! and re-inserting rows.
use std::collections::HashMap;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection};
use serde::Serialize;
use sha2::{Digest, Sha256};
use tauri::State;
use walkdir::WalkDir;

use crate::formats;
use crate::library::LibraryState;

const SIDECAR_EXTS: &[&str] = &[".kornrom.json", ".kornrom-negative.json", ".xmp", ".XMP"];
const MAX_SCAN_FILES: usize = 250_000;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderOpResult {
    pub updated_files: usize,
    pub moved_sidecars: usize,
    pub new_root_id: i64,
    pub new_folder: String,
    pub skipped: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelocatePreview {
    pub missing_count: usize,
    pub matched_count: usize,
    pub ambiguous_count: usize,
    pub samples: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RelocateApplyResult {
    pub updated_files: usize,
    pub skipped_conflicts: usize,
    pub new_root_id: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingFolderInfo {
    pub root_id: i64,
    pub folder: String,
    pub missing_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingSummary {
    pub total_missing: usize,
    pub folders: Vec<MissingFolderInfo>,
}

fn to_slash(path: &Path) -> Result<String, String> {
    let mut parts = Vec::new();
    for c in path.components() {
        let s = c.as_os_str().to_str().ok_or("Filstien inneholder ugyldig UTF-8")?;
        parts.push(s);
    }
    Ok(parts.join("/"))
}

fn split_rel(rel: &str) -> (String, String) {
    match rel.rsplit_once('/') {
        Some((dir, name)) => (dir.to_string(), name.to_string()),
        None => (String::new(), rel.to_string()),
    }
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

/// Finds an existing root containing `target` (longest match), or inserts `target` as a new root.
fn ensure_root_for(conn: &Connection, target: &Path) -> Result<(i64, PathBuf), String> {
    let canonical = fs::canonicalize(target).map_err(|e| format!("Ugyldig målmappe: {e}"))?;
    if !canonical.is_dir() {
        return Err("Målstien er ikke en mappe.".into());
    }
    let mut best: Option<(i64, PathBuf)> = None;
    {
        let mut stmt = conn
            .prepare("SELECT id, path FROM library_roots")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)))
            .map_err(|e| e.to_string())?;
        for (id, p_str) in rows.flatten() {
            let rp = PathBuf::from(&p_str);
            if canonical.starts_with(&rp) {
                let replace = best
                    .as_ref()
                    .is_none_or(|(_, prev)| rp.as_os_str().len() > prev.as_os_str().len());
                if replace {
                    best = Some((id, rp));
                }
            }
        }
    }
    if let Some(hit) = best {
        return Ok(hit);
    }
    let path_str = canonical.to_string_lossy().into_owned();
    conn.execute(
        "INSERT INTO library_roots (path, include_subfolders, added_at) VALUES (?1, 1, ?2)",
        params![path_str, now_unix()],
    )
    .map_err(|e| format!("Kunne ikke registrere ny rotmappe: {e}"))?;
    Ok((conn.last_insert_rowid(), canonical))
}

fn sha256_file(path: &Path) -> Result<[u8; 32], String> {
    let mut file = File::open(path).map_err(|e| format!("Kunne ikke åpne {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 128 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("Lesefeil under SHA-256: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().into())
}

fn cross_device_move(from: &Path, to: &Path) -> Result<(), String> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(format!("Målfilen finnes allerede: {}", to.display()));
    }
    let parent = match to.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    let file_name = to
        .file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .filter(|n| !n.is_empty())
        .ok_or_else(|| "Målsti mangler filnavn".to_string())?;
    let prefix = if file_name.starts_with('.') {
        file_name
    } else {
        format!(".{file_name}")
    };
    let (mut tmp_file, tmp_path) = crate::fs_atomic::create_unique_temp(parent, &prefix, None)
        .map_err(|e| format!("Kunne ikke opprette midlertidig fil: {e}"))?;

    let copy_res = (|| -> Result<[u8; 32], String> {
        let mut src = File::open(from).map_err(|e| format!("Kunne ikke åpne kildefil: {e}"))?;
        let mut hasher = Sha256::new();
        let mut buf = [0u8; 128 * 1024];
        loop {
            let n = src.read(&mut buf).map_err(|e| format!("Lesefeil under kopiering: {e}"))?;
            if n == 0 {
                break;
            }
            hasher.update(&buf[..n]);
            tmp_file.write_all(&buf[..n]).map_err(|e| format!("Kopiering feilet: {e}"))?;
        }
        tmp_file.flush().map_err(|e| format!("Kopiering feilet: {e}"))?;
        tmp_file.sync_all().map_err(|e| format!("Synkronisering feilet: {e}"))?;
        Ok(hasher.finalize().into())
    })();
    drop(tmp_file);

    let src_digest = match copy_res {
        Ok(digest) => digest,
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(e);
        }
    };

    let dst_digest = match sha256_file(&tmp_path) {
        Ok(digest) => digest,
        Err(e) => {
            let _ = fs::remove_file(&tmp_path);
            return Err(e);
        }
    };
    if dst_digest != src_digest {
        let _ = fs::remove_file(&tmp_path);
        return Err("SHA-256-avvik etter kopiering – originalen ble beholdt.".into());
    }

    if fs::symlink_metadata(to).is_ok() {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Målfilen finnes allerede: {}", to.display()));
    }
    if let Err(e) = fs::rename(&tmp_path, to) {
        let _ = fs::remove_file(&tmp_path);
        return Err(format!("Kunne ikke flytte midlertidig fil til mål: {e}"));
    }
    if let Err(e) = crate::fs_atomic::sync_parent_dir(to) {
        let _ = fs::remove_file(to);
        return Err(format!("Kunne ikke synkronisere målmappe: {e}"));
    }
    fs::remove_file(from).map_err(|e| format!("Kunne ikke fjerne kildefil etter kopiering: {e}"))?;
    let _ = crate::fs_atomic::sync_parent_dir(from);
    Ok(())
}

fn move_file_safe(from: &Path, to: &Path) -> Result<(), String> {
    if fs::symlink_metadata(to).is_ok() {
        return Err(format!("Målfilen finnes allerede: {}", to.display()));
    }
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    match fs::rename(from, to) {
        Ok(()) => {
            let _ = crate::fs_atomic::sync_parent_dir(to);
            Ok(())
        }
        Err(_) => cross_device_move(from, to),
    }
}

fn sidecar_candidates(img_path: &Path) -> Vec<(PathBuf, String)> {
    let mut out = Vec::new();
    let base = img_path.as_os_str().to_string_lossy();
    for suffix in SIDECAR_EXTS {
        let p = PathBuf::from(format!("{base}{suffix}"));
        if p.is_file() {
            out.push((p, (*suffix).to_string()));
        }
    }
    // Also support Adobe stem-replaced `IMG_001.xmp`.
    let stem_xmp = img_path.with_extension("xmp");
    if stem_xmp.is_file() && !out.iter().any(|(p, _)| p == &stem_xmp) {
        out.push((stem_xmp, "__STEM_XMP__".into()));
    }
    out
}

fn relink_root_inner(conn: &Connection, root_id: i64, new_path: &Path) -> Result<usize, String> {
    let canonical = fs::canonicalize(new_path).map_err(|e| format!("Ugyldig mappe: {e}"))?;
    if !canonical.is_dir() {
        return Err("Valgt sti er ikke en mappe.".into());
    }
    let path_str = canonical.to_string_lossy().into_owned();
    let conflict: Option<i64> = conn
        .query_row(
            "SELECT id FROM library_roots WHERE path = ?1 AND id != ?2",
            params![path_str, root_id],
            |r| r.get(0),
        )
        .ok();
    if conflict.is_some() {
        return Err("Denne mappen er allerede registrert som en annen rotmappe i biblioteket.".into());
    }
    let updated = conn
        .execute(
            "UPDATE library_roots SET path = ?1 WHERE id = ?2",
            params![path_str, root_id],
        )
        .map_err(|e| format!("Kunne ikke oppdatere rotmappen: {e}"))?;
    if updated == 0 {
        return Err("Ukjent rotmappe.".into());
    }
    let count: i64 = conn
        .query_row("SELECT count(*) FROM files WHERE root_id = ?1", [root_id], |r| r.get(0))
        .unwrap_or(0);
    Ok(count.max(0) as usize)
}

fn collect_subfolder_files(
    conn: &Connection,
    root_id: i64,
    folder: &str,
) -> Result<Vec<(i64, String)>, String> {
    let folder = folder.trim_matches('/');
    let mut rows = Vec::new();
    let sql = if folder.is_empty() {
        "SELECT id, rel_path FROM files WHERE root_id = ?1"
    } else {
        "SELECT id, rel_path FROM files WHERE root_id = ?1 AND (folder = ?2 OR folder LIKE ?3)"
    };
    let mut stmt = conn.prepare(sql).map_err(|e| e.to_string())?;
    let mut map_row = |r: &rusqlite::Row<'_>| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?));
    let iter = if folder.is_empty() {
        stmt.query_map([root_id], &mut map_row)
    } else {
        let prefix = format!("{folder}/%");
        stmt.query_map(params![root_id, folder, prefix], &mut map_row)
    }
    .map_err(|e| e.to_string())?;
    for item in iter {
        rows.push(item.map_err(|e| e.to_string())?);
    }
    Ok(rows)
}

fn relink_subfolder_inner(
    conn: &mut Connection,
    root_id: i64,
    old_folder: &str,
    new_dir: &Path,
) -> Result<FolderOpResult, String> {
    let clean_old = old_folder.trim_matches('/');
    if clean_old.is_empty() {
        return Err("Bruk «Koble rotmappe på nytt…» for rotmappen.".into());
    }
    let files = collect_subfolder_files(conn, root_id, clean_old)?;
    if files.is_empty() {
        return Err("Ingen bilder registrert i denne mappen.".into());
    }
    let new_canon = fs::canonicalize(new_dir).map_err(|e| format!("Ugyldig mappe: {e}"))?;
    let (new_root_id, new_root_path) = ensure_root_for(conn, &new_canon)?;
    let new_folder_rel = new_canon
        .strip_prefix(&new_root_path)
        .map_err(|e| e.to_string())?;
    let new_folder_str = to_slash(new_folder_rel)?;

    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut updated_files = 0usize;
    let mut skipped = Vec::new();
    for (file_id, old_rel) in files {
        let suffix = old_rel
            .strip_prefix(clean_old)
            .and_then(|s| s.strip_prefix('/'))
            .unwrap_or(&old_rel);
        let new_rel = if new_folder_str.is_empty() {
            suffix.to_string()
        } else {
            format!("{new_folder_str}/{suffix}")
        };
        let (folder_part, name_part) = split_rel(&new_rel);
        let exists: bool = tx
            .query_row(
                "SELECT 1 FROM files WHERE root_id = ?1 AND rel_path = ?2 AND id != ?3",
                params![new_root_id, new_rel, file_id],
                |_| Ok(true),
            )
            .unwrap_or(false);
        if exists {
            skipped.push(old_rel);
            continue;
        }
        tx.execute(
            "UPDATE files SET root_id = ?1, rel_path = ?2, folder = ?3, file_name = ?4 WHERE id = ?5",
            params![new_root_id, new_rel, folder_part, name_part, file_id],
        )
        .map_err(|e| format!("Databasefeil under omkobling: {e}"))?;
        updated_files += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(FolderOpResult {
        updated_files,
        moved_sidecars: 0,
        new_root_id,
        new_folder: new_folder_str,
        skipped,
    })
}

fn move_folder_inner(
    conn: &mut Connection,
    root_id: i64,
    old_folder: &str,
    target_parent_dir: &Path,
) -> Result<FolderOpResult, String> {
    let clean_old = old_folder.trim_matches('/');
    if clean_old.is_empty() {
        return Err("Kan ikke flytte selve rotmappen herfra – velg en undermappe.".into());
    }
    let old_root_str: String = conn
        .query_row("SELECT path FROM library_roots WHERE id = ?1", [root_id], |r| r.get(0))
        .map_err(|_| "Ukjent rotmappe.".to_string())?;
    let old_root = PathBuf::from(&old_root_str);
    let src_dir = old_root.join(clean_old);
    if !src_dir.is_dir() {
        return Err("Kildemappen finnes ikke på disk – bruk «Koble mappe på nytt…» hvis den allerede er flyttet.".into());
    }
    let folder_name = src_dir
        .file_name()
        .ok_or("Ugyldig mappenavn.")?
        .to_os_string();
    fs::create_dir_all(target_parent_dir).map_err(|e| format!("Kunne ikke opprette målmappe: {e}"))?;
    let parent_canon = fs::canonicalize(target_parent_dir).map_err(|e| e.to_string())?;
    let dst_dir = parent_canon.join(&folder_name);
    let src_canon = fs::canonicalize(&src_dir).map_err(|e| e.to_string())?;
    if dst_dir == src_canon {
        return Err("Kilde- og målmappe er den samme.".into());
    }
    if dst_dir.starts_with(&src_canon) {
        return Err("Kan ikke flytte en mappe inn i seg selv.".into());
    }

    let files = collect_subfolder_files(conn, root_id, clean_old)?;
    if files.is_empty() {
        return Err("Ingen registrerte bilder i denne mappen.".into());
    }

    let (new_root_id, new_root_path) = ensure_root_for(conn, &parent_canon)?;
    let new_folder_rel = dst_dir
        .strip_prefix(&new_root_path)
        .map_err(|e| e.to_string())?;
    let new_folder_str = to_slash(new_folder_rel)?;

    let mut moved_pairs: Vec<(i64, String)> = Vec::new();
    let mut moved_disk_paths: Vec<(PathBuf, PathBuf)> = Vec::new();
    let mut moved_sidecars = 0usize;
    let mut skipped = Vec::new();

    for (file_id, old_rel) in files {
        let suffix = old_rel
            .strip_prefix(clean_old)
            .and_then(|s| s.strip_prefix('/'))
            .unwrap_or(&old_rel);
        let from_img = old_root.join(&old_rel);
        let to_img = dst_dir.join(suffix);
        if !from_img.is_file() {
            skipped.push(format!("{old_rel}: mangler på disk"));
            continue;
        }
        // Verifiser at kilden ikke er en symlink som peker utenfor kildemappen.
        match fs::canonicalize(&from_img) {
            Ok(from_canon) if from_canon.starts_with(&src_canon) => {}
            _ => {
                skipped.push(format!("{old_rel}: peker utenfor kildemappen"));
                continue;
            }
        }
        if to_img.exists() {
            skipped.push(format!("{old_rel}: målfil finnes allerede"));
            continue;
        }
        let sidecars = sidecar_candidates(&from_img);
        if let Err(err) = move_file_safe(&from_img, &to_img) {
            skipped.push(format!("{old_rel}: {err}"));
            continue;
        }
        moved_disk_paths.push((from_img.clone(), to_img.clone()));
        for (sc_from, tag) in sidecars {
            let sc_to = if tag == "__STEM_XMP__" {
                to_img.with_extension("xmp")
            } else {
                PathBuf::from(format!("{}{tag}", to_img.as_os_str().to_string_lossy()))
            };
            match move_file_safe(&sc_from, &sc_to) {
                Ok(()) => {
                    moved_sidecars += 1;
                    moved_disk_paths.push((sc_from, sc_to));
                }
                Err(err) => {
                    let sc_name = sc_from
                        .file_name()
                        .map(|n| n.to_string_lossy().into_owned())
                        .unwrap_or_else(|| sc_from.display().to_string());
                    skipped.push(format!("sidecar {sc_name}: {err}"));
                }
            }
        }
        let new_rel = if new_folder_str.is_empty() {
            suffix.to_string()
        } else {
            format!("{new_folder_str}/{suffix}")
        };
        moved_pairs.push((file_id, new_rel));
    }

    let db_res = (|| -> Result<usize, String> {
        let tx = conn.transaction().map_err(|e| format!("Kunne ikke starte databasetransaksjon: {e}"))?;
        let mut updated_files = 0usize;
        for (file_id, new_rel) in &moved_pairs {
            let (folder_part, name_part) = split_rel(new_rel);
            tx.execute(
                "UPDATE files SET root_id = ?1, rel_path = ?2, folder = ?3, file_name = ?4 WHERE id = ?5",
                params![new_root_id, new_rel, folder_part, name_part, file_id],
            )
            .map_err(|e| format!("Databasefeil etter flytting: {e}"))?;
            updated_files += 1;
        }
        tx.commit().map_err(|e| format!("Kunne ikke lagre databaseendringer: {e}"))?;
        Ok(updated_files)
    })();
    let updated_files = match db_res {
        Ok(n) => n,
        Err(db_err) => {
            if moved_disk_paths.is_empty() {
                return Err(db_err);
            }
            let mut rollback_failures = 0usize;
            for (orig_from, moved_to) in moved_disk_paths.iter().rev() {
                if move_file_safe(moved_to, orig_from).is_err() {
                    rollback_failures += 1;
                }
            }
            if rollback_failures == 0 {
                let _ = fs::remove_dir(&dst_dir);
                return Err(format!(
                    "{db_err}. Flyttede filer ({}) ble rullet tilbake på disk.",
                    moved_disk_paths.len()
                ));
            }
            return Err(format!(
                "{db_err}. Tilstanden på disk er endret: {} filer ble flyttet og {rollback_failures} kunne ikke rulles tilbake.",
                moved_disk_paths.len()
            ));
        }
    };

    // Clean up empty source directory (harmless if non-empty).
    let _ = fs::remove_dir(&src_dir);

    Ok(FolderOpResult {
        updated_files,
        moved_sidecars,
        new_root_id,
        new_folder: new_folder_str,
        skipped,
    })
}

struct MissingEntry {
    id: i64,
    file_name_lower: String,
    size: u64,
}

fn collect_missing_files(conn: &Connection) -> Result<Vec<MissingEntry>, String> {
    let mut stmt = conn
        .prepare("SELECT f.id, r.path, f.rel_path, f.file_name, f.size FROM files f JOIN library_roots r ON r.id = f.root_id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })
        .map_err(|e| e.to_string())?;
    let mut out = Vec::new();
    for (id, root, rel, fname, size) in rows.flatten() {
        let abs = Path::new(&root).join(&rel);
        if !abs.is_file() {
            out.push(MissingEntry {
                id,
                file_name_lower: fname.to_ascii_lowercase(),
                size: size.max(0) as u64,
            });
        }
    }
    Ok(out)
}

fn index_disk_candidates(search_dir: &Path) -> Result<HashMap<(String, u64), Vec<PathBuf>>, String> {
    let canon = fs::canonicalize(search_dir).map_err(|e| format!("Ugyldig mappe: {e}"))?;
    if !canon.is_dir() {
        return Err("Valgt sti er ikke en mappe.".into());
    }
    let mut map: HashMap<(String, u64), Vec<PathBuf>> = HashMap::new();
    let mut seen = 0usize;
    for entry in WalkDir::new(&canon).follow_links(false).into_iter().flatten() {
        if !entry.file_type().is_file() {
            continue;
        }
        let path = entry.path();
        if formats::kind_for_path(path).is_none() {
            continue;
        }
        seen += 1;
        if seen > MAX_SCAN_FILES {
            break;
        }
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Ok(meta) = entry.metadata() else { continue };
        map.entry((fname.to_ascii_lowercase(), meta.len()))
            .or_default()
            .push(path.to_path_buf());
    }
    Ok(map)
}

fn plan_relocations(conn: &Connection, search_dir: &Path) -> Result<(RelocatePreview, Vec<(i64, PathBuf)>), String> {
    let missing = collect_missing_files(conn)?;
    if missing.is_empty() {
        return Ok((
            RelocatePreview {
                missing_count: 0,
                matched_count: 0,
                ambiguous_count: 0,
                samples: Vec::new(),
            },
            Vec::new(),
        ));
    }
    let disk = index_disk_candidates(search_dir)?;
    let mut matched = Vec::new();
    let mut ambiguous = 0usize;
    let mut samples = Vec::new();
    for m in &missing {
        let Some(cands) = disk.get(&(m.file_name_lower.clone(), m.size)) else {
            continue;
        };
        if cands.len() == 1 {
            if samples.len() < 5 {
                samples.push(cands[0].display().to_string());
            }
            matched.push((m.id, cands[0].clone()));
        } else {
            ambiguous += 1;
        }
    }
    Ok((
        RelocatePreview {
            missing_count: missing.len(),
            matched_count: matched.len(),
            ambiguous_count: ambiguous,
            samples,
        },
        matched,
    ))
}

// ---------- Tauri commands ----------

#[tauri::command]
pub async fn relink_root_folder(
    library: State<'_, LibraryState>,
    root_id: i64,
    new_path: String,
) -> Result<usize, String> {
    let conn = library.lock_db();
    relink_root_inner(&conn, root_id, Path::new(&new_path))
}

#[tauri::command]
pub async fn relink_subfolder(
    library: State<'_, LibraryState>,
    root_id: i64,
    old_folder: String,
    new_dir: String,
) -> Result<FolderOpResult, String> {
    let mut conn = library.lock_db();
    relink_subfolder_inner(&mut conn, root_id, &old_folder, Path::new(&new_dir))
}

#[tauri::command]
pub async fn move_folder(
    library: State<'_, LibraryState>,
    root_id: i64,
    old_folder: String,
    target_parent_dir: String,
) -> Result<FolderOpResult, String> {
    let mut conn = library.lock_db();
    move_folder_inner(&mut conn, root_id, &old_folder, Path::new(&target_parent_dir))
}

#[tauri::command]
pub async fn scan_relocated_files(
    library: State<'_, LibraryState>,
    search_dir: String,
) -> Result<RelocatePreview, String> {
    let conn = library.lock_db();
    let (preview, _) = plan_relocations(&conn, Path::new(&search_dir))?;
    Ok(preview)
}

#[tauri::command]
pub async fn apply_relocated_files(
    library: State<'_, LibraryState>,
    search_dir: String,
) -> Result<RelocateApplyResult, String> {
    let mut conn = library.lock_db();
    let search_path = Path::new(&search_dir);
    let (_preview, matches) = plan_relocations(&conn, search_path)?;
    if matches.is_empty() {
        return Err("Fant ingen entydige treff å oppdatere.".into());
    }
    let (new_root_id, new_root_path) = ensure_root_for(&conn, search_path)?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    let mut updated_files = 0usize;
    let mut skipped_conflicts = 0usize;
    for (file_id, new_abs) in matches {
        let Ok(rel) = new_abs.strip_prefix(&new_root_path) else {
            skipped_conflicts += 1;
            continue;
        };
        let Ok(rel_str) = to_slash(rel) else {
            skipped_conflicts += 1;
            continue;
        };
        let exists: bool = tx
            .query_row(
                "SELECT 1 FROM files WHERE root_id = ?1 AND rel_path = ?2 AND id != ?3",
                params![new_root_id, rel_str, file_id],
                |_| Ok(true),
            )
            .unwrap_or(false);
        if exists {
            skipped_conflicts += 1;
            continue;
        }
        let (folder_part, name_part) = split_rel(&rel_str);
        tx.execute(
            "UPDATE files SET root_id = ?1, rel_path = ?2, folder = ?3, file_name = ?4 WHERE id = ?5",
            params![new_root_id, rel_str, folder_part, name_part, file_id],
        )
        .map_err(|e| e.to_string())?;
        updated_files += 1;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(RelocateApplyResult {
        updated_files,
        skipped_conflicts,
        new_root_id,
    })
}

fn collect_missing_summary_inner(entries: Vec<(i64, String, PathBuf)>) -> MissingSummary {
    let mut counts: HashMap<(i64, String), usize> = HashMap::new();
    let mut total_missing = 0usize;
    for (root_id, folder, abs_path) in entries {
        if abs_path.is_file() {
            continue;
        }
        total_missing += 1;
        // Count on the root itself too.
        *counts.entry((root_id, String::new())).or_insert(0) += 1;
        // Count on every ancestor folder so collapsed branches also show `!`.
        let mut cur = folder.trim_matches('/').to_string();
        while !cur.is_empty() {
            *counts.entry((root_id, cur.clone())).or_insert(0) += 1;
            cur = match cur.rsplit_once('/') {
                Some((parent, _)) => parent.to_string(),
                None => String::new(),
            };
        }
    }
    let mut folders: Vec<MissingFolderInfo> = counts
        .into_iter()
        .map(|((root_id, folder), missing_count)| MissingFolderInfo {
            root_id,
            folder,
            missing_count,
        })
        .collect();
    folders.sort_by(|a, b| a.root_id.cmp(&b.root_id).then_with(|| a.folder.cmp(&b.folder)));
    MissingSummary {
        total_missing,
        folders,
    }
}

#[tauri::command]
pub async fn get_missing_summary(library: State<'_, LibraryState>) -> Result<MissingSummary, String> {
    let entries: Vec<(i64, String, PathBuf)> = {
        let conn = library.lock_db();
        let mut stmt = conn
            .prepare("SELECT f.root_id, f.folder, r.path, f.rel_path FROM files f JOIN library_roots r ON r.id = f.root_id")
            .map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| {
                let root_id: i64 = r.get(0)?;
                let folder: String = r.get(1)?;
                let root_path: String = r.get(2)?;
                let rel_path: String = r.get(3)?;
                Ok((root_id, folder, Path::new(&root_path).join(rel_path)))
            })
            .map_err(|e| e.to_string())?;
        rows.flatten().collect()
    };
    tauri::async_runtime::spawn_blocking(move || collect_missing_summary_inner(entries))
        .await
        .map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::db;

    fn temp_dir(label: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let d = std::env::temp_dir().join(format!("kr-reloc-{label}-{}-{nanos}", std::process::id()));
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn move_folder_moves_image_and_sidecar_and_preserves_keywords() {
        let base = temp_dir("move");
        let root_2024 = base.join("2024");
        let src_sub = root_2024.join("Tur");
        let root_2025 = base.join("2025");
        fs::create_dir_all(&src_sub).unwrap();
        fs::create_dir_all(&root_2025).unwrap();
        let img = src_sub.join("IMG_001.JPG");
        let sc = src_sub.join("IMG_001.JPG.kornrom.json");
        fs::write(&img, b"fake-jpeg-bytes").unwrap();
        fs::write(&sc, br#"{"format":"kornrom-edit","version":1,"settings":{}}"#).unwrap();

        let mut conn = db::open(&base.join("katalog.sqlite")).unwrap();
        conn.execute(
            "INSERT INTO library_roots (id, path, include_subfolders, added_at) VALUES (1, ?1, 1, 0)",
            [root_2024.to_string_lossy().into_owned()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO files (id, root_id, rel_path, file_name, folder, ext, size, mtime) VALUES (10, 1, 'Tur/IMG_001.JPG', 'IMG_001.JPG', 'Tur', 'jpg', 15, 0)",
            [],
        )
        .unwrap();
        conn.execute("INSERT INTO file_keywords (file_id, keyword) VALUES (10, 'Sommer')", [])
            .unwrap();

        let res = move_folder_inner(&mut conn, 1, "Tur", &root_2025).unwrap();
        assert_eq!(res.updated_files, 1);
        assert_eq!(res.moved_sidecars, 1);
        assert!(root_2025.join("Tur/IMG_001.JPG").is_file());
        assert!(root_2025.join("Tur/IMG_001.JPG.kornrom.json").is_file());
        assert!(!img.exists());

        let kw: String = conn
            .query_row("SELECT keyword FROM file_keywords WHERE file_id = 10", [], |r| r.get(0))
            .unwrap();
        assert_eq!(kw, "Sommer");
        let rel: String = conn
            .query_row("SELECT rel_path FROM files WHERE id = 10", [], |r| r.get(0))
            .unwrap();
        assert_eq!(rel, "Tur/IMG_001.JPG");

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn find_relocated_matches_missing_by_name_and_size() {
        let base = temp_dir("find");
        let old_root = base.join("old");
        let new_root = base.join("new/2025/Tur");
        fs::create_dir_all(&old_root).unwrap();
        fs::create_dir_all(&new_root).unwrap();
        fs::write(new_root.join("DSCF0100.RAF"), b"1234567890").unwrap();

        let conn = db::open(&base.join("katalog.sqlite")).unwrap();
        conn.execute(
            "INSERT INTO library_roots (id, path, include_subfolders, added_at) VALUES (1, ?1, 1, 0)",
            [old_root.to_string_lossy().into_owned()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO files (id, root_id, rel_path, file_name, folder, ext, size, mtime) VALUES (20, 1, 'Tur/DSCF0100.RAF', 'DSCF0100.RAF', 'Tur', 'raf', 10, 0)",
            [],
        )
        .unwrap();

        let (preview, matches) = plan_relocations(&conn, &base.join("new")).unwrap();
        assert_eq!(preview.missing_count, 1);
        assert_eq!(preview.matched_count, 1);
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].0, 20);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn sidecar_failure_is_recorded_in_skipped() {
        let base = temp_dir("sidecar-fail");
        let root_2024 = base.join("2024");
        let src_sub = root_2024.join("Tur");
        let root_2025 = base.join("2025");
        let dst_sub = root_2025.join("Tur");
        fs::create_dir_all(&src_sub).unwrap();
        fs::create_dir_all(&dst_sub).unwrap();
        let img = src_sub.join("IMG_001.JPG");
        let sc = src_sub.join("IMG_001.JPG.kornrom.json");
        fs::write(&img, b"fake-jpeg-bytes").unwrap();
        fs::write(&sc, br#"{"format":"kornrom-edit","version":1,"settings":{}}"#).unwrap();
        // Plant an existing conflicting sidecar at destination so sidecar move fails.
        fs::write(dst_sub.join("IMG_001.JPG.kornrom.json"), b"existing-sidecar").unwrap();

        let mut conn = db::open(&base.join("katalog.sqlite")).unwrap();
        conn.execute(
            "INSERT INTO library_roots (id, path, include_subfolders, added_at) VALUES (1, ?1, 1, 0)",
            [root_2024.to_string_lossy().into_owned()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO files (id, root_id, rel_path, file_name, folder, ext, size, mtime) VALUES (10, 1, 'Tur/IMG_001.JPG', 'IMG_001.JPG', 'Tur', 'jpg', 15, 0)",
            [],
        )
        .unwrap();

        let res = move_folder_inner(&mut conn, 1, "Tur", &root_2025).unwrap();
        assert_eq!(res.updated_files, 1);
        assert_eq!(res.moved_sidecars, 0);
        assert!(sc.is_file(), "source sidecar must remain on failure");
        assert!(
            res.skipped.iter().any(|s| s.contains("IMG_001.JPG.kornrom.json")),
            "expected sidecar failure in skipped, got {:?}",
            res.skipped
        );

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn cross_device_move_verifies_sha256_and_cleans_temp() {
        let base = temp_dir("xdev");
        let src_dir = base.join("src");
        let dst_dir = base.join("dst");
        fs::create_dir_all(&src_dir).unwrap();
        fs::create_dir_all(&dst_dir).unwrap();

        let payload: Vec<u8> = (0..(300 * 1024)).map(|i| (i % 251) as u8).collect();
        let src = src_dir.join("RAW_0001.DNG");
        let dst = dst_dir.join("RAW_0001.DNG");
        fs::write(&src, &payload).unwrap();

        let expected_hash = sha256_file(&src).unwrap();
        cross_device_move(&src, &dst).expect("cross_device_move should succeed");

        assert!(!src.exists(), "source must be removed after verified copy");
        assert_eq!(fs::read(&dst).unwrap(), payload);
        assert_eq!(sha256_file(&dst).unwrap(), expected_hash);
        let leftovers = fs::read_dir(&dst_dir)
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .count();
        assert_eq!(leftovers, 0);

        // Must refuse to overwrite existing destination.
        let src2 = src_dir.join("RAW_0002.DNG");
        fs::write(&src2, b"different").unwrap();
        let err = cross_device_move(&src2, &dst).unwrap_err();
        assert!(err.contains("finnes allerede"));
        assert!(src2.is_file());
        assert_eq!(fs::read(&dst).unwrap(), payload);

        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn db_failure_after_move_rolls_back_disk_files() {
        let base = temp_dir("rollback");
        let root_2024 = base.join("2024");
        let src_sub = root_2024.join("Tur");
        let root_2025 = base.join("2025");
        fs::create_dir_all(&src_sub).unwrap();
        fs::create_dir_all(&root_2025).unwrap();
        let img = src_sub.join("IMG_001.JPG");
        let sc = src_sub.join("IMG_001.JPG.xmp");
        fs::write(&img, b"img-bytes").unwrap();
        fs::write(&sc, b"<xmp/>").unwrap();

        let mut conn = db::open(&base.join("katalog.sqlite")).unwrap();
        conn.execute(
            "INSERT INTO library_roots (id, path, include_subfolders, added_at) VALUES (1, ?1, 1, 0)",
            [root_2024.to_string_lossy().into_owned()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO library_roots (id, path, include_subfolders, added_at) VALUES (2, ?1, 1, 0)",
            [root_2025.to_string_lossy().into_owned()],
        )
        .unwrap();
        conn.execute(
            "INSERT INTO files (id, root_id, rel_path, file_name, folder, ext, size, mtime) VALUES (10, 1, 'Tur/IMG_001.JPG', 'IMG_001.JPG', 'Tur', 'jpg', 9, 0)",
            [],
        )
        .unwrap();
        // Conflicting DB row at target (root_id=2, rel_path='Tur/IMG_001.JPG') triggers UNIQUE error after move.
        conn.execute(
            "INSERT INTO files (id, root_id, rel_path, file_name, folder, ext, size, mtime) VALUES (11, 2, 'Tur/IMG_001.JPG', 'IMG_001.JPG', 'Tur', 'jpg', 9, 0)",
            [],
        )
        .unwrap();

        let err = move_folder_inner(&mut conn, 1, "Tur", &root_2025).unwrap_err();
        assert!(err.contains("rullet tilbake"), "unexpected error: {err}");
        assert!(img.is_file(), "image must be rolled back to source");
        assert!(sc.is_file(), "sidecar must be rolled back to source");
        assert!(!root_2025.join("Tur/IMG_001.JPG").exists());
        assert!(!root_2025.join("Tur/IMG_001.JPG.xmp").exists());

        let _ = fs::remove_dir_all(&base);
    }
}
