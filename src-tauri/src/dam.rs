//! DAM-verktøy: masse-omdøping, duplikatsøk, katalogeksport, flere kataloger,
//! hot folder, offline-synk, video-katalog og statisk nettgalleri.

use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use tauri::{AppHandle, Emitter, Manager, State};

use crate::formats::{self, FileKind};
use crate::fs_atomic::write_atomic;
use crate::library::{db, LibraryState};

fn now_secs() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs() as i64).unwrap_or(0)
}

/// Dato/tid (UTC-«veggklokke») → (år, mnd, dag, t, min, sek).
fn civil(secs: i64) -> (i64, u32, u32, u32, u32, u32) {
    let days = secs.div_euclid(86_400);
    let rem = secs.rem_euclid(86_400);
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let y = yoe + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = if m <= 2 { y + 1 } else { y };
    (y, m, d, (rem / 3600) as u32, ((rem % 3600) / 60) as u32, (rem % 60) as u32)
}

fn safe_component(s: &str) -> String {
    let cleaned: String = s
        .chars()
        .map(|c| if c.is_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '_' })
        .collect();
    let trimmed = cleaned.trim_matches(|c| c == '.' || c == '_').to_string();
    if trimmed.is_empty() { "bilde".into() } else { trimmed.chars().take(120).collect() }
}

// ---------------------------------------------------------------------------
// 1) Masse-omdøping
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenamePlanItem {
    pub id: i64,
    pub old_name: String,
    pub new_name: String,
    pub conflict: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameResult {
    pub plan: Vec<RenamePlanItem>,
    pub renamed: usize,
    pub errors: Vec<String>,
}

/// Bygger nytt filnavn (uten endelse) fra mal. Tokens:
/// `{name}` `{YYYY}` `{YY}` `{MM}` `{DD}` `{hh}` `{mm}` `{ss}` `{camera}` `{seq}` `{seq:N}` `{folder}`.
pub fn render_rename_template(
    template: &str,
    stem: &str,
    when: i64,
    camera: &str,
    folder: &str,
    seq: usize,
) -> String {
    let (y, mo, d, h, mi, s) = civil(when);
    let mut out = String::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        let Some(close) = rest[open..].find('}') else {
            out.push_str(&rest[open..]);
            rest = "";
            break;
        };
        let token = &rest[open + 1..open + close];
        let rendered = match token {
            "name" => stem.to_string(),
            "YYYY" => format!("{y:04}"),
            "YY" => format!("{:02}", y.rem_euclid(100)),
            "MM" => format!("{mo:02}"),
            "DD" => format!("{d:02}"),
            "hh" => format!("{h:02}"),
            "mm" => format!("{mi:02}"),
            "ss" => format!("{s:02}"),
            "camera" => camera.replace(' ', "-"),
            "folder" => folder.rsplit('/').next().unwrap_or("").to_string(),
            "seq" => format!("{seq:03}"),
            t if t.starts_with("seq:") => {
                let width = t[4..].parse::<usize>().unwrap_or(3).clamp(1, 8);
                format!("{seq:0width$}")
            }
            other => format!("{{{other}}}"),
        };
        out.push_str(&rendered);
        rest = &rest[open + close + 1..];
    }
    out.push_str(rest);
    safe_component(&out)
}

#[tauri::command]
pub async fn batch_rename_files(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
    template: String,
    start: usize,
    apply: bool,
) -> Result<RenameResult, String> {
    if template.trim().is_empty() || template.len() > 200 {
        return Err("Ugyldig navnemal.".into());
    }
    if file_ids.len() > 20_000 {
        return Err("For mange bilder på én gang.".into());
    }
    let conn = library.lock_db();
    let mut plan = Vec::new();
    let mut rows: Vec<(i64, PathBuf, String, PathBuf)> = Vec::new();
    let mut claimed: std::collections::HashSet<(i64, String)> = std::collections::HashSet::new();
    for (i, fid) in file_ids.iter().enumerate() {
        let row: Option<(String, String, String, i64, Option<i64>, Option<String>, String, i64)> = conn
            .query_row(
                "SELECT f.rel_path, f.file_name, f.folder, f.mtime, f.captured_at, f.camera, r.path, f.root_id
                 FROM files f JOIN library_roots r ON r.id = f.root_id WHERE f.id = ?1",
                [fid],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?, r.get(6)?, r.get(7)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some((rel, name, folder, mtime, captured, camera, root_path, root_id)) = row else { continue };
        let p = Path::new(&name);
        let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let ext = p.extension().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
        let base = render_rename_template(
            &template,
            &stem,
            captured.unwrap_or(mtime),
            camera.as_deref().unwrap_or(""),
            &folder,
            start + i,
        );
        let new_name = if ext.is_empty() { base } else { format!("{base}.{ext}") };
        let new_rel = if folder.is_empty() { new_name.clone() } else { format!("{folder}/{new_name}") };
        let old_abs = Path::new(&root_path).join(&rel);
        let new_abs = Path::new(&root_path).join(&new_rel);
        let key = (root_id, new_rel.to_lowercase());
        let conflict = new_name != name && (new_abs.exists() || claimed.contains(&key));
        claimed.insert(key);
        plan.push(RenamePlanItem { id: *fid, old_name: name.clone(), new_name, conflict });
        rows.push((*fid, old_abs, folder, new_abs));
    }
    if !apply {
        return Ok(RenameResult { plan, renamed: 0, errors: Vec::new() });
    }

    let mut renamed = 0usize;
    let mut errors = Vec::new();
    for (item, (fid, old_abs, folder, new_abs)) in plan.iter().zip(rows.iter()) {
        if item.conflict || item.old_name == item.new_name {
            if item.conflict {
                errors.push(format!("{}: {} finnes allerede", item.old_name, item.new_name));
            }
            continue;
        }
        if let Err(e) = fs::rename(old_abs, new_abs) {
            errors.push(format!("{}: {e}", item.old_name));
            continue;
        }
        // Flytt Skimre-sidecar og XMP slik at redigeringer/metadata følger filen.
        let old_side = formats::sidecar_path(old_abs);
        if old_side.is_file() {
            let _ = fs::rename(&old_side, formats::sidecar_path(new_abs));
        }
        let kind = formats::kind_for_path(new_abs).unwrap_or(FileKind::Raster);
        let old_xmp = crate::xmp_sync::xmp_path_for(old_abs, kind);
        if old_xmp.is_file() {
            let _ = fs::rename(&old_xmp, crate::xmp_sync::xmp_path_for(new_abs, kind));
        }
        let new_rel = if folder.is_empty() { item.new_name.clone() } else { format!("{folder}/{}", item.new_name) };
        if let Err(e) = conn.execute(
            "UPDATE files SET rel_path = ?2, file_name = ?3 WHERE id = ?1",
            params![fid, new_rel, item.new_name],
        ) {
            // Rull tilbake filsystemet hvis katalogen ikke kunne oppdateres.
            let _ = fs::rename(new_abs, old_abs);
            errors.push(format!("{}: {e}", item.old_name));
            continue;
        }
        renamed += 1;
    }
    Ok(RenameResult { plan, renamed, errors })
}

// ---------------------------------------------------------------------------
// 2) Duplikatsøk (eksakt SHA-256 + visuelt likt via dHash på miniatyrer)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    pub kind: String, // "exact" | "similar"
    pub file_ids: Vec<i64>,
    pub distance: u32,
}

fn sha256_file(path: &Path) -> Option<String> {
    let mut f = fs::File::open(path).ok()?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 1 << 20];
    loop {
        let n = f.read(&mut buf).ok()?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Some(format!("{:x}", hasher.finalize()))
}

/// 64-bit differansehash (9×8 gråtoner).
pub fn dhash(img: &image::DynamicImage) -> u64 {
    let small = img.resize_exact(9, 8, image::imageops::FilterType::Triangle).to_luma8();
    let mut h = 0u64;
    for y in 0..8 {
        for x in 0..8 {
            let a = small.get_pixel(x, y)[0];
            let b = small.get_pixel(x + 1, y)[0];
            h = (h << 1) | u64::from(a > b);
        }
    }
    h
}

#[tauri::command]
pub async fn find_duplicates(
    library: State<'_, LibraryState>,
    include_similar: bool,
    max_distance: u32,
) -> Result<Vec<DuplicateGroup>, String> {
    let (locs, cache_dir) = {
        let conn = library.lock_db();
        let mut stmt = conn.prepare("SELECT id FROM files").map_err(|e| e.to_string())?;
        let ids: Vec<i64> = stmt
            .query_map([], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())?;
        (db::file_locations(&conn, &ids).map_err(|e| e.to_string())?, library.cache_dir.clone())
    };
    let max_distance = max_distance.min(16);
    tauri::async_runtime::spawn_blocking(move || {
        let mut groups = Vec::new();
        // Eksakt: grupper på størrelse først, hash bare kandidater.
        let mut by_size: HashMap<i64, Vec<&db::FileLocation>> = HashMap::new();
        for l in &locs {
            by_size.entry(l.size).or_default().push(l);
        }
        let mut exact_ids = std::collections::HashSet::new();
        for (_, same) in by_size.into_iter().filter(|(s, v)| *s > 0 && v.len() > 1) {
            let mut by_hash: HashMap<String, Vec<i64>> = HashMap::new();
            for l in same {
                if let Some(h) = sha256_file(&l.abs_path) {
                    by_hash.entry(h).or_default().push(l.id);
                }
            }
            for (_, ids) in by_hash.into_iter().filter(|(_, v)| v.len() > 1) {
                exact_ids.extend(ids.iter().copied());
                groups.push(DuplicateGroup { kind: "exact".into(), file_ids: ids, distance: 0 });
            }
        }
        if include_similar {
            let mut hashes: Vec<(i64, u64)> = Vec::new();
            for l in &locs {
                if exact_ids.contains(&l.id) {
                    continue;
                }
                let path = crate::thumbs::cache_path(&cache_dir, &l.abs_path, l.size, l.mtime);
                let img = image::open(&path).ok().or_else(|| {
                    crate::thumbs::ensure(&cache_dir, &l.abs_path, l.size, l.mtime, l.kind)
                        .ok()
                        .and_then(|e| image::load_from_memory(&e.jpeg).ok())
                });
                if let Some(img) = img {
                    hashes.push((l.id, dhash(&img)));
                }
            }
            let mut used = vec![false; hashes.len()];
            for i in 0..hashes.len() {
                if used[i] {
                    continue;
                }
                let mut grp = vec![hashes[i].0];
                let mut worst = 0;
                for j in (i + 1)..hashes.len() {
                    if used[j] {
                        continue;
                    }
                    let d = (hashes[i].1 ^ hashes[j].1).count_ones();
                    if d <= max_distance {
                        used[j] = true;
                        grp.push(hashes[j].0);
                        worst = worst.max(d);
                    }
                }
                if grp.len() > 1 {
                    used[i] = true;
                    groups.push(DuplicateGroup { kind: "similar".into(), file_ids: grp, distance: worst });
                }
            }
        }
        Ok(groups)
    })
    .await
    .map_err(|e| format!("Duplikatsøk avbrutt: {e}"))?
}

// ---------------------------------------------------------------------------
// 3) Eksporter som katalog (originaler + sidecars + XMP + manifest)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogExportResult {
    pub copied: usize,
    pub errors: Vec<String>,
    pub manifest: String,
}

#[tauri::command]
pub async fn export_as_catalog(
    library: State<'_, LibraryState>,
    file_ids: Vec<i64>,
    dest_dir: String,
) -> Result<CatalogExportResult, String> {
    let dest = PathBuf::from(dest_dir.trim());
    if !dest.is_dir() {
        return Err("Målmappen finnes ikke.".into());
    }
    let mut manifest_items = Vec::new();
    let mut copies = Vec::new();
    {
        let conn = library.lock_db();
        for fid in &file_ids {
            let _ = crate::xmp_sync::write_xmp_for_file(&conn, *fid);
            let Some(loc) = db::file_location(&conn, *fid).map_err(|e| e.to_string())? else { continue };
            let (rel, rating, flag, label): (String, i64, i64, String) = conn
                .query_row("SELECT rel_path, rating, flag, label FROM files WHERE id = ?1", [fid], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .map_err(|e| e.to_string())?;
            let mut kw = conn.prepare("SELECT keyword FROM file_keywords WHERE file_id = ?1").map_err(|e| e.to_string())?;
            let keywords: Vec<String> = kw
                .query_map([fid], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<_>>()
                .map_err(|e| e.to_string())?;
            let mut cs = conn
                .prepare("SELECT c.name FROM collections c JOIN collection_files cf ON cf.collection_id = c.id WHERE cf.file_id = ?1")
                .map_err(|e| e.to_string())?;
            let collections: Vec<String> = cs
                .query_map([fid], |r| r.get(0))
                .map_err(|e| e.to_string())?
                .collect::<rusqlite::Result<_>>()
                .map_err(|e| e.to_string())?;
            manifest_items.push(serde_json::json!({
                "relPath": rel, "rating": rating, "flag": flag, "label": label,
                "keywords": keywords, "collections": collections,
            }));
            copies.push((loc.abs_path.clone(), loc.kind, dest.join(&rel)));
        }
    }
    tauri::async_runtime::spawn_blocking(move || {
        let mut copied = 0;
        let mut errors = Vec::new();
        for (src, kind, target) in copies {
            if let Some(parent) = target.parent() {
                if let Err(e) = fs::create_dir_all(parent) {
                    errors.push(format!("{}: {e}", target.display()));
                    continue;
                }
            }
            if target.exists() {
                errors.push(format!("{} finnes allerede (hoppet over)", target.display()));
                continue;
            }
            if let Err(e) = fs::copy(&src, &target) {
                errors.push(format!("{}: {e}", src.display()));
                continue;
            }
            for (a, b) in [
                (formats::sidecar_path(&src), formats::sidecar_path(&target)),
                (crate::xmp_sync::xmp_path_for(&src, kind), crate::xmp_sync::xmp_path_for(&target, kind)),
            ] {
                if a.is_file() {
                    let _ = fs::copy(&a, &b);
                }
            }
            copied += 1;
        }
        let manifest_path = dest.join("skimre-katalog.json");
        let doc = serde_json::json!({
            "format": "skimre-catalog-export", "version": 1, "exportedAt": now_secs(),
            "items": manifest_items,
        });
        let text = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
        write_atomic(&manifest_path, text.as_bytes(), None).map_err(|e| e.to_string())?;
        Ok(CatalogExportResult { copied, errors, manifest: manifest_path.to_string_lossy().into_owned() })
    })
    .await
    .map_err(|e| format!("Katalogeksport avbrutt: {e}"))?
}

// ---------------------------------------------------------------------------
// 4) Flere kataloger (aktiv katalog lagres i <data>/active_catalog.txt)
// ---------------------------------------------------------------------------

pub const DEFAULT_CATALOG: &str = "katalog.sqlite";
const ACTIVE_CATALOG_FILE: &str = "active_catalog.txt";

fn valid_catalog_file(name: &str) -> bool {
    name == DEFAULT_CATALOG
        || (name.starts_with("katalog-")
            && name.ends_with(".sqlite")
            && name.len() <= 80
            && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.'))
}

/// Filnavn for aktiv katalog i `data_dir` (faller tilbake til standardkatalogen).
pub fn active_catalog_name(data_dir: &Path) -> String {
    fs::read_to_string(data_dir.join(ACTIVE_CATALOG_FILE))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| valid_catalog_file(s))
        .unwrap_or_else(|| DEFAULT_CATALOG.to_string())
}

pub fn active_catalog_path(data_dir: &Path) -> PathBuf {
    data_dir.join(active_catalog_name(data_dir))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CatalogInfo {
    pub file: String,
    pub name: String,
    pub active: bool,
    pub bytes: u64,
}

fn catalog_display_name(file: &str) -> String {
    if file == DEFAULT_CATALOG {
        "Standard".into()
    } else {
        file.trim_start_matches("katalog-").trim_end_matches(".sqlite").replace('_', " ")
    }
}

#[tauri::command]
pub async fn list_catalogs(app: AppHandle) -> Result<Vec<CatalogInfo>, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let active = active_catalog_name(&data_dir);
    let mut out = vec![];
    let mut names = vec![DEFAULT_CATALOG.to_string()];
    if let Ok(rd) = fs::read_dir(&data_dir) {
        for e in rd.flatten() {
            let n = e.file_name().to_string_lossy().into_owned();
            if n != DEFAULT_CATALOG && valid_catalog_file(&n) {
                names.push(n);
            }
        }
    }
    names.sort();
    names.dedup();
    for n in names {
        let bytes = fs::metadata(data_dir.join(&n)).map(|m| m.len()).unwrap_or(0);
        out.push(CatalogInfo { name: catalog_display_name(&n), active: n == active, bytes, file: n });
    }
    Ok(out)
}

#[tauri::command]
pub async fn create_catalog(app: AppHandle, name: String) -> Result<CatalogInfo, String> {
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let slug: String = name
        .trim()
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' { c } else { '_' })
        .take(50)
        .collect();
    let slug = slug.trim_matches('_').to_string();
    if slug.is_empty() {
        return Err("Ugyldig katalognavn.".into());
    }
    let file = format!("katalog-{slug}.sqlite");
    let path = data_dir.join(&file);
    if path.exists() {
        return Err("En katalog med dette navnet finnes allerede.".into());
    }
    // Opprett tom katalog med riktig skjema.
    drop(db::open(&path).map_err(|e| e.to_string())?);
    Ok(CatalogInfo { name: catalog_display_name(&file), active: false, bytes: 0, file })
}

#[tauri::command]
pub async fn switch_catalog(app: AppHandle, file: String) -> Result<(), String> {
    if !valid_catalog_file(&file) {
        return Err("Ugyldig katalog.".into());
    }
    let data_dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    if file != DEFAULT_CATALOG && !data_dir.join(&file).is_file() {
        return Err("Katalogen finnes ikke.".into());
    }
    write_atomic(&data_dir.join(ACTIVE_CATALOG_FILE), file.as_bytes(), None).map_err(|e| e.to_string())?;
    // Start appen på nytt slik at alle tråder og tilkoblinger bruker den nye katalogen.
    app.restart();
}

// ---------------------------------------------------------------------------
// 5) Hot folder / tethered import
// ---------------------------------------------------------------------------

const HOT_FOLDER_KEY: &str = "hot_folder_config";

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HotFolderConfig {
    pub source: String,
    pub dest: String,
    #[serde(default)]
    pub date_subfolder: bool,
    #[serde(default)]
    pub move_files: bool,
}

#[derive(Default)]
pub struct HotFolderState {
    inner: Mutex<Option<(HotFolderConfig, std::sync::Arc<std::sync::atomic::AtomicBool>)>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct HotFolderStatus {
    pub running: bool,
    pub config: Option<HotFolderConfig>,
}

fn hot_folder_target(cfg: &HotFolderConfig, src: &Path) -> Option<PathBuf> {
    let name = src.file_name()?;
    let mut dir = PathBuf::from(&cfg.dest);
    if cfg.date_subfolder {
        let (y, m, d, ..) = civil(now_secs());
        dir = dir.join(format!("{y:04}-{m:02}-{d:02}"));
    }
    Some(dir.join(name))
}

fn is_importable(path: &Path) -> bool {
    path.is_file() && (formats::kind_for_path(path).is_some() || is_video_path(path))
}

/// Kopierer (eller flytter) én stabil fil inn i målmappen. Returnerer målstien.
pub fn hot_folder_ingest(cfg: &HotFolderConfig, src: &Path) -> Option<PathBuf> {
    if !is_importable(src) {
        return None;
    }
    // Vent til filen er ferdigskrevet (samme størrelse to ganger).
    let s1 = fs::metadata(src).ok()?.len();
    std::thread::sleep(Duration::from_millis(400));
    let s2 = fs::metadata(src).ok()?.len();
    if s1 != s2 || s2 == 0 {
        return None;
    }
    let target = hot_folder_target(cfg, src)?;
    if target.exists() {
        return None;
    }
    fs::create_dir_all(target.parent()?).ok()?;
    if cfg.move_files {
        if fs::rename(src, &target).is_err() {
            fs::copy(src, &target).ok()?;
            let _ = fs::remove_file(src);
        }
    } else {
        fs::copy(src, &target).ok()?;
    }
    Some(target)
}

fn spawn_hot_folder(app: AppHandle, cfg: HotFolderConfig, stop: std::sync::Arc<std::sync::atomic::AtomicBool>) {
    std::thread::Builder::new()
        .name("skimre-hot-folder".into())
        .spawn(move || {
            use std::sync::atomic::Ordering;
            let src_dir = PathBuf::from(&cfg.source);
            let mut seen: HashMap<PathBuf, u64> = HashMap::new();
            // Filer som allerede ligger der ved oppstart importeres ikke på nytt.
            if let Ok(rd) = fs::read_dir(&src_dir) {
                for e in rd.flatten() {
                    seen.insert(e.path(), 0);
                }
            }
            while !stop.load(Ordering::SeqCst) {
                if let Ok(rd) = fs::read_dir(&src_dir) {
                    for e in rd.flatten() {
                        let p = e.path();
                        if seen.contains_key(&p) {
                            continue;
                        }
                        if let Some(target) = hot_folder_ingest(&cfg, &p) {
                            seen.insert(p, 1);
                            let _ = app.emit("hot-folder-imported", target.to_string_lossy().to_string());
                        }
                    }
                }
                std::thread::sleep(Duration::from_millis(1500));
            }
        })
        .ok();
}

#[tauri::command]
pub async fn start_hot_folder(
    app: AppHandle,
    library: State<'_, LibraryState>,
    hot: State<'_, HotFolderState>,
    config: HotFolderConfig,
) -> Result<HotFolderStatus, String> {
    if !Path::new(&config.source).is_dir() {
        return Err("Kildemappen finnes ikke.".into());
    }
    if !Path::new(&config.dest).is_dir() {
        return Err("Målmappen finnes ikke.".into());
    }
    if Path::new(&config.source) == Path::new(&config.dest) {
        return Err("Kilde og mål kan ikke være samme mappe.".into());
    }
    {
        let conn = library.lock_db();
        let json = serde_json::to_string(&config).map_err(|e| e.to_string())?;
        db::set_setting(&conn, HOT_FOLDER_KEY, &json).map_err(|e| e.to_string())?;
    }
    let mut guard = hot.inner.lock().unwrap_or_else(|p| p.into_inner());
    if let Some((_, stop)) = guard.take() {
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
    spawn_hot_folder(app, config.clone(), stop.clone());
    *guard = Some((config.clone(), stop));
    Ok(HotFolderStatus { running: true, config: Some(config) })
}

#[tauri::command]
pub async fn stop_hot_folder(library: State<'_, LibraryState>, hot: State<'_, HotFolderState>) -> Result<HotFolderStatus, String> {
    let mut guard = hot.inner.lock().unwrap_or_else(|p| p.into_inner());
    if let Some((_, stop)) = guard.take() {
        stop.store(true, std::sync::atomic::Ordering::SeqCst);
    }
    let conn = library.lock_db();
    let _ = conn.execute("DELETE FROM settings WHERE key = ?1", [HOT_FOLDER_KEY]);
    Ok(HotFolderStatus { running: false, config: None })
}

#[tauri::command]
pub async fn hot_folder_status(
    app: AppHandle,
    library: State<'_, LibraryState>,
    hot: State<'_, HotFolderState>,
    resume: bool,
) -> Result<HotFolderStatus, String> {
    let mut guard = hot.inner.lock().unwrap_or_else(|p| p.into_inner());
    if let Some((cfg, _)) = guard.as_ref() {
        return Ok(HotFolderStatus { running: true, config: Some(cfg.clone()) });
    }
    let saved: Option<HotFolderConfig> = {
        let conn = library.lock_db();
        db::get_setting(&conn, HOT_FOLDER_KEY)
            .ok()
            .flatten()
            .and_then(|s| serde_json::from_str(&s).ok())
    };
    if let (true, Some(cfg)) = (resume, saved.clone()) {
        if Path::new(&cfg.source).is_dir() && Path::new(&cfg.dest).is_dir() {
            let stop = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            spawn_hot_folder(app, cfg.clone(), stop.clone());
            *guard = Some((cfg.clone(), stop));
            return Ok(HotFolderStatus { running: true, config: Some(cfg) });
        }
    }
    Ok(HotFolderStatus { running: false, config: saved })
}

// ---------------------------------------------------------------------------
// 6) Frakoblede disker: skriv ventende sidecars når disken er tilbake
// ---------------------------------------------------------------------------

#[tauri::command]
pub async fn sync_offline_sidecars(library: State<'_, LibraryState>, root_id: i64, write_xmp: bool) -> Result<usize, String> {
    let todo: Vec<(i64, PathBuf, crate::marks::Marks)> = {
        let conn = library.lock_db();
        let mut stmt = conn.prepare("SELECT id FROM files WHERE root_id = ?1").map_err(|e| e.to_string())?;
        let ids: Vec<i64> = stmt
            .query_map([root_id], |r| r.get(0))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<_>>()
            .map_err(|e| e.to_string())?;
        let mut v = Vec::new();
        for id in ids {
            let Some(m) = crate::marks::get_marks(&conn, id).map_err(|e| e.to_string())? else { continue };
            if m.rating == 0 && m.flag == 0 && m.label.is_empty() {
                continue;
            }
            if let Some(loc) = db::file_location(&conn, id).map_err(|e| e.to_string())? {
                if write_xmp {
                    let _ = crate::xmp_sync::write_xmp_for_file(&conn, id);
                }
                v.push((id, loc.abs_path, m));
            }
        }
        v
    };
    let mut written = 0;
    for (_, path, marks) in todo {
        if path.is_file() && crate::marks::write_marks(&path, &marks).is_ok() {
            written += 1;
        }
    }
    Ok(written)
}

// ---------------------------------------------------------------------------
// 7) Video-katalog
// ---------------------------------------------------------------------------

pub const VIDEO_EXTENSIONS: &[&str] = &["mp4", "mov", "m4v", "mts", "m2ts", "avi", "mkv", "webm", "3gp"];

pub fn is_video_path(path: &Path) -> bool {
    formats::ext_lower(path).is_some_and(|e| VIDEO_EXTENSIONS.contains(&e.as_str()))
}

fn ensure_video_table(conn: &Connection) -> rusqlite::Result<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS video_files (
            id        INTEGER PRIMARY KEY,
            root_id   INTEGER NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE,
            rel_path  TEXT NOT NULL,
            file_name TEXT NOT NULL,
            folder    TEXT NOT NULL,
            size      INTEGER NOT NULL,
            mtime     INTEGER NOT NULL,
            rating    INTEGER NOT NULL DEFAULT 0,
            flag      INTEGER NOT NULL DEFAULT 0,
            keywords  TEXT NOT NULL DEFAULT '',
            UNIQUE(root_id, rel_path)
        );",
    )
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VideoEntry {
    pub id: i64,
    pub file_name: String,
    pub folder: String,
    pub root_name: String,
    pub size: i64,
    pub mtime: i64,
    pub rating: i64,
    pub flag: i64,
    pub keywords: String,
    pub online: bool,
}

#[tauri::command]
pub async fn scan_videos(library: State<'_, LibraryState>) -> Result<usize, String> {
    let roots: Vec<(i64, PathBuf)> = {
        let conn = library.lock_db();
        ensure_video_table(&conn).map_err(|e| e.to_string())?;
        let mut stmt = conn.prepare("SELECT id, path FROM library_roots").map_err(|e| e.to_string())?;
        let rows = stmt
            .query_map([], |r| Ok((r.get::<_, i64>(0)?, PathBuf::from(r.get::<_, String>(1)?))))
            .map_err(|e| e.to_string())?
            .collect::<rusqlite::Result<Vec<_>>>()
            .map_err(|e| e.to_string())?;
        rows
    };
    let found = tauri::async_runtime::spawn_blocking(move || {
        let mut out = Vec::new();
        for (rid, root) in roots {
            if !root.is_dir() {
                continue;
            }
            for e in walkdir::WalkDir::new(&root).follow_links(false).into_iter().flatten() {
                let p = e.path();
                if !e.file_type().is_file() || !is_video_path(p) {
                    continue;
                }
                if p.components().any(|c| c.as_os_str().to_string_lossy().starts_with('.')) {
                    continue;
                }
                let Ok(rel) = p.strip_prefix(&root) else { continue };
                let rel_s = rel.to_string_lossy().replace('\\', "/");
                let folder = rel.parent().map(|x| x.to_string_lossy().replace('\\', "/")).unwrap_or_default();
                let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                let meta = e.metadata().ok();
                let size = meta.as_ref().map(|m| m.len() as i64).unwrap_or(0);
                let mtime = meta
                    .and_then(|m| m.modified().ok())
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_secs() as i64)
                    .unwrap_or(0);
                out.push((rid, rel_s, name, folder, size, mtime));
            }
        }
        out
    })
    .await
    .map_err(|e| e.to_string())?;
    let conn = library.lock_db();
    let tx = conn.unchecked_transaction().map_err(|e| e.to_string())?;
    let mut n = 0;
    for (rid, rel, name, folder, size, mtime) in found {
        n += tx
            .execute(
                "INSERT INTO video_files (root_id, rel_path, file_name, folder, size, mtime) VALUES (?1,?2,?3,?4,?5,?6)
                 ON CONFLICT(root_id, rel_path) DO UPDATE SET size = excluded.size, mtime = excluded.mtime",
                params![rid, rel, name, folder, size, mtime],
            )
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())?;
    Ok(n)
}

#[tauri::command]
pub async fn list_videos(library: State<'_, LibraryState>) -> Result<Vec<VideoEntry>, String> {
    let conn = library.lock_db();
    ensure_video_table(&conn).map_err(|e| e.to_string())?;
    let mut stmt = conn
        .prepare(
            "SELECT v.id, v.file_name, v.folder, r.path, v.size, v.mtime, v.rating, v.flag, v.keywords, v.rel_path
             FROM video_files v JOIN library_roots r ON r.id = v.root_id ORDER BY v.mtime DESC",
        )
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| {
            let root: String = r.get(3)?;
            let rel: String = r.get(9)?;
            Ok(VideoEntry {
                id: r.get(0)?,
                file_name: r.get(1)?,
                folder: r.get(2)?,
                root_name: Path::new(&root).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                size: r.get(4)?,
                mtime: r.get(5)?,
                rating: r.get(6)?,
                flag: r.get(7)?,
                keywords: r.get(8)?,
                online: Path::new(&root).join(rel).is_file(),
            })
        })
        .map_err(|e| e.to_string())?
        .collect::<rusqlite::Result<Vec<_>>>()
        .map_err(|e| e.to_string())?;
    Ok(rows)
}

#[tauri::command]
pub async fn set_video_meta(
    library: State<'_, LibraryState>,
    id: i64,
    rating: i64,
    flag: i64,
    keywords: String,
) -> Result<(), String> {
    if !(0..=5).contains(&rating) || !(-1..=1).contains(&flag) || keywords.len() > 2000 {
        return Err("Ugyldige verdier.".into());
    }
    let conn = library.lock_db();
    ensure_video_table(&conn).map_err(|e| e.to_string())?;
    conn.execute(
        "UPDATE video_files SET rating = ?2, flag = ?3, keywords = ?4 WHERE id = ?1",
        params![id, rating, flag, keywords.trim()],
    )
    .map_err(|e| e.to_string())?;
    Ok(())
}

fn video_abs_path(conn: &Connection, id: i64) -> Result<PathBuf, String> {
    let (root, rel): (String, String) = conn
        .query_row(
            "SELECT r.path, v.rel_path FROM video_files v JOIN library_roots r ON r.id = v.root_id WHERE v.id = ?1",
            [id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .map_err(|e| e.to_string())?;
    Ok(Path::new(&root).join(rel))
}

/// Leser en videofil (maks 1,5 GB) for avspilling i appen.
#[tauri::command]
pub async fn read_video_bytes(library: State<'_, LibraryState>, id: i64) -> Result<tauri::ipc::Response, String> {
    let path = {
        let conn = library.lock_db();
        video_abs_path(&conn, id)?
    };
    let len = fs::metadata(&path).map_err(|e| format!("Videoen er ikke tilgjengelig: {e}"))?.len();
    if len > 1_500_000_000 {
        return Err("Videoen er for stor for innebygd avspilling – bruk «Åpne i spiller».".into());
    }
    let bytes = tauri::async_runtime::spawn_blocking(move || fs::read(&path))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
pub async fn open_video_external(library: State<'_, LibraryState>, id: i64) -> Result<(), String> {
    let path = {
        let conn = library.lock_db();
        video_abs_path(&conn, id)?
    };
    #[cfg(target_os = "linux")]
    let r = std::process::Command::new("xdg-open").arg(&path).spawn();
    #[cfg(target_os = "macos")]
    let r = std::process::Command::new("open").arg(&path).spawn();
    #[cfg(target_os = "windows")]
    let r = std::process::Command::new("explorer").arg(&path).spawn();
    r.map(|_| ()).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------------------
// 8) Statisk nettgalleri (index.html + bilder eksportert av frontend)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GalleryItem {
    pub file: String,
    pub title: String,
    #[serde(default)]
    pub caption: String,
}

fn html_escape(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

pub fn build_gallery_html(title: &str, author: &str, items: &[GalleryItem]) -> String {
    let mut figs = String::new();
    for (i, it) in items.iter().enumerate() {
        let f = html_escape(&it.file);
        let t = html_escape(&it.title);
        let c = html_escape(&it.caption);
        figs.push_str(&format!(
            "<figure><a href=\"images/{f}\" data-i=\"{i}\"><img loading=\"lazy\" src=\"images/{f}\" alt=\"{t}\"></a><figcaption>{t}{}</figcaption></figure>\n",
            if c.is_empty() { String::new() } else { format!("<span>{c}</span>") }
        ));
    }
    let title_e = html_escape(title);
    let author_e = html_escape(author);
    format!(
        r#"<!doctype html>
<html lang="no"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{title_e}</title>
<style>
:root{{color-scheme:dark}}body{{margin:0;font-family:system-ui,sans-serif;background:#111113;color:#ece9e2}}
header{{padding:40px 24px 16px;text-align:center}}h1{{margin:0;font-weight:500;letter-spacing:.02em}}
header p{{color:#9b978f;margin:6px 0 0}}main{{columns:320px;column-gap:14px;padding:16px 24px 48px}}
figure{{margin:0 0 14px;break-inside:avoid}}img{{width:100%;display:block;border-radius:3px;cursor:zoom-in}}
figcaption{{font-size:13px;color:#b8b3aa;padding:6px 2px}}figcaption span{{display:block;color:#8a857c}}
#lb{{position:fixed;inset:0;background:rgba(0,0,0,.94);display:none;align-items:center;justify-content:center}}
#lb.on{{display:flex}}#lb img{{max-width:94vw;max-height:90vh;width:auto;cursor:default}}
#lb button{{position:absolute;background:none;border:0;color:#fff;font-size:34px;cursor:pointer;padding:16px}}
#x{{top:8px;right:12px}}#p{{left:8px}}#n{{right:8px}}footer{{text-align:center;color:#6f6b64;font-size:12px;padding:24px}}
</style></head><body>
<header><h1>{title_e}</h1><p>{author_e}</p></header>
<main>
{figs}</main>
<div id="lb"><button id="x" aria-label="Lukk">×</button><button id="p" aria-label="Forrige">‹</button><img alt=""><button id="n" aria-label="Neste">›</button></div>
<footer>Laget med Skimre · skimre.photo</footer>
<script>
const a=[...document.querySelectorAll('main a')],lb=document.getElementById('lb'),im=lb.querySelector('img');let k=0;
function show(i){{k=(i+a.length)%a.length;im.src=a[k].href;lb.classList.add('on')}}
a.forEach((e,i)=>e.addEventListener('click',v=>{{v.preventDefault();show(i)}}));
document.getElementById('x').onclick=()=>lb.classList.remove('on');
document.getElementById('p').onclick=()=>show(k-1);document.getElementById('n').onclick=()=>show(k+1);
document.addEventListener('keydown',e=>{{if(!lb.classList.contains('on'))return;if(e.key==='Escape')lb.classList.remove('on');if(e.key==='ArrowLeft')show(k-1);if(e.key==='ArrowRight')show(k+1)}});
</script></body></html>
"#
    )
}

/// Oppretter `<dir>/images` for galleribildene.
#[tauri::command]
pub async fn prepare_gallery_dir(dir: String) -> Result<String, String> {
    let base = PathBuf::from(dir.trim());
    if !base.is_dir() {
        return Err("Galleri-mappen finnes ikke.".into());
    }
    let images = base.join("images");
    fs::create_dir_all(&images).map_err(|e| e.to_string())?;
    Ok(images.to_string_lossy().into_owned())
}

/// Lister JPEG/WebP/PNG-filer i galleriets bildemappe (sortert).
#[tauri::command]
pub async fn list_gallery_images(dir: String) -> Result<Vec<String>, String> {
    let mut names: Vec<String> = fs::read_dir(PathBuf::from(dir.trim()))
        .map_err(|e| e.to_string())?
        .flatten()
        .filter(|e| e.file_type().map(|t| t.is_file()).unwrap_or(false))
        .map(|e| e.file_name().to_string_lossy().into_owned())
        .filter(|n| {
            let l = n.to_ascii_lowercase();
            !l.starts_with('.') && (l.ends_with(".jpg") || l.ends_with(".jpeg") || l.ends_with(".webp") || l.ends_with(".png"))
        })
        .collect();
    names.sort();
    Ok(names)
}

#[tauri::command]
pub async fn write_web_gallery(dir: String, title: String, author: String, items: Vec<GalleryItem>) -> Result<String, String> {
    let dir = PathBuf::from(dir.trim());
    if !dir.is_dir() {
        return Err("Galleri-mappen finnes ikke.".into());
    }
    if items.iter().any(|i| i.file.contains('/') || i.file.contains('\\') || i.file.contains("..")) {
        return Err("Ugyldig filnavn i galleriet.".into());
    }
    let html = build_gallery_html(title.trim(), author.trim(), &items);
    let index = dir.join("index.html");
    write_atomic(&index, html.as_bytes(), None).map_err(|e| e.to_string())?;
    Ok(index.to_string_lossy().into_owned())
}

// ---------------------------------------------------------------------------
// 9) Bokplan-eksport (lysbord → Scribus / bildemappe i rekkefølge)
// ---------------------------------------------------------------------------

fn safe_file_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 200
        && !name.contains('/')
        && !name.contains('\\')
        && !name.contains("..")
        && !name.starts_with('.')
        && !name.chars().any(|c| c.is_control())
}

/// Oppretter `<dir>/<sub>` og returnerer stien.
#[tauri::command]
pub async fn book_export_prepare(dir: String, sub: String) -> Result<String, String> {
    let base = PathBuf::from(dir.trim());
    if !base.is_dir() {
        return Err("Målmappen finnes ikke.".into());
    }
    if !safe_file_name(&sub) {
        return Err("Ugyldig mappenavn.".into());
    }
    let p = base.join(sub);
    fs::create_dir_all(&p).map_err(|e| e.to_string())?;
    Ok(p.to_string_lossy().into_owned())
}

/// Gir eksporterte bilder ordnede navn og skriver tekstfiler (SLA/JSON/CSV) i samme mappe.
#[tauri::command]
pub async fn book_export_finalize(
    dir: String,
    renames: Vec<(String, String)>,
    texts: Vec<(String, String)>,
) -> Result<usize, String> {
    let base = PathBuf::from(dir.trim());
    if !base.is_dir() {
        return Err("Mappen finnes ikke.".into());
    }
    let mut n = 0;
    for (from, to) in &renames {
        if !safe_file_name(from) || !safe_file_name(to) {
            return Err(format!("Ugyldig filnavn: {from} → {to}"));
        }
        if from == to {
            n += 1;
            continue;
        }
        let target = base.join(to);
        if target.exists() {
            return Err(format!("{to} finnes allerede i mappen."));
        }
        fs::rename(base.join(from), &target).map_err(|e| format!("{from}: {e}"))?;
        n += 1;
    }
    for (name, content) in &texts {
        if !safe_file_name(name) || content.len() > 20 * 1024 * 1024 {
            return Err(format!("Ugyldig fil: {name}"));
        }
        write_atomic(&base.join(name), content.as_bytes(), None).map_err(|e| e.to_string())?;
    }
    Ok(n)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn renders_rename_templates() {
        // 2024-02-29 12:34:56
        let t = 1_709_210_096;
        assert_eq!(render_rename_template("{YYYY}-{MM}-{DD}_{seq}", "IMG_1", t, "", "", 7), "2024-02-29_007");
        assert_eq!(render_rename_template("{name}_{camera}_{seq:5}", "DSC", t, "Canon EOS R5", "a/b", 12), "DSC_Canon-EOS-R5_00012");
        assert_eq!(render_rename_template("../{folder}", "x", t, "", "2024/Tur", 1), "Tur");
    }

    #[test]
    fn dhash_identical_images_match() {
        let img = image::DynamicImage::ImageRgb8(image::RgbImage::from_fn(64, 48, |x, y| image::Rgb([(x * 4) as u8, (y * 5) as u8, 90])));
        let smaller = img.resize(32, 24, image::imageops::FilterType::Triangle);
        assert!((dhash(&img) ^ dhash(&smaller)).count_ones() <= 4);
    }

    #[test]
    fn catalog_names_are_validated() {
        assert!(valid_catalog_file("katalog.sqlite"));
        assert!(valid_catalog_file("katalog-Kunde_A.sqlite"));
        assert!(!valid_catalog_file("../katalog-x.sqlite"));
        assert!(!valid_catalog_file("annet.sqlite"));
    }

    #[test]
    fn gallery_html_escapes_titles() {
        let html = build_gallery_html("Tur <1>", "Knut", &[GalleryItem { file: "a.jpg".into(), title: "A&B".into(), caption: String::new() }]);
        assert!(html.contains("Tur &lt;1&gt;"));
        assert!(html.contains("A&amp;B"));
        assert!(html.contains("images/a.jpg"));
    }
}
