//! Read-only importer for Adobe Lightroom Classic catalogs (`.lrcat`, SQLite).
//!
//! Always copies the chosen `.lrcat` to a temporary file before opening with
//! `SQLITE_OPEN_READ_ONLY`, so the original catalog is never locked or modified.
//! Matches images to LUMORA's catalog by case-insensitive filename (and prefers
//! matching parent folder when multiple images share a filename).
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OpenFlags};
use serde::Serialize;
use tauri::State;

use crate::library::LibraryState;
use crate::marks;
use crate::organize::{normalize_keyword, normalize_name};

const MAX_LRCAT_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GiB safety limit

#[derive(Debug, Default)]
struct LrcatEntry {
    file_name: String,
    folder_hint: String,
    leaf_folder: String,
    is_virtual_copy: bool,
    pick: i64,
    rating: Option<i64>,
    label: Option<String>,
    keywords: Vec<String>,
    collections: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LrcatScanSummary {
    pub catalog_images: usize,
    pub matched_images: usize,
    pub with_flags: usize,
    pub with_ratings: usize,
    pub with_labels: usize,
    pub with_keywords: usize,
    pub collections_count: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LrcatImportResult {
    pub matched_images: usize,
    pub flags_updated: usize,
    pub marks_updated: usize,
    pub keywords_added: usize,
    pub collections_created: usize,
    pub collection_links_added: usize,
}

fn map_lr_label(raw: &str) -> Option<String> {
    match raw.trim().to_ascii_lowercase().as_str() {
        "red" | "rød" | "rod" => Some("red".into()),
        "yellow" | "gul" => Some("yellow".into()),
        "green" | "grønn" | "gronn" => Some("green".into()),
        "blue" | "blå" | "bla" => Some("blue".into()),
        "purple" | "magenta" | "lilla" => Some("purple".into()),
        _ => None,
    }
}

struct TempCatalogGuard(PathBuf);
impl Drop for TempCatalogGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
        let wal = PathBuf::from(format!("{}-wal", self.0.display()));
        let shm = PathBuf::from(format!("{}-shm", self.0.display()));
        let _ = fs::remove_file(wal);
        let _ = fs::remove_file(shm);
    }
}

fn copy_to_temp(src: &Path) -> Result<(PathBuf, bool), String> {
    let meta = fs::metadata(src).map_err(|e| format!("Fant ikke .lrcat-filen: {e}"))?;
    if !meta.is_file() {
        return Err("Valgt sti er ikke en fil.".into());
    }
    if meta.len() > MAX_LRCAT_BYTES {
        return Err("Katalogen er større enn 2 GB (sikkerhetsgrense).".into());
    }
    let mut reader = fs::File::open(src).map_err(|e| format!("Kunne ikke åpne .lrcat-filen: {e}"))?;
    let wal_src = PathBuf::from(format!("{}-wal", src.display()));
    let has_wal_src = fs::metadata(&wal_src).is_ok_and(|m| m.is_file() && m.len() > 0 && m.len() <= MAX_LRCAT_BYTES / 2);
    let pid = std::process::id();
    for attempt in 0..8_u32 {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let tmp = std::env::temp_dir().join(format!("lumora-lrcat-ro-{pid}-{nanos}-{attempt}.sqlite"));
        let mut opts = fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }
        match opts.open(&tmp) {
            Ok(mut writer) => {
                if let Err(e) = std::io::copy(&mut reader, &mut writer) {
                    let _ = fs::remove_file(&tmp);
                    return Err(format!("Kunne ikke lage midlertidig kopi av .lrcat: {e}"));
                }
                let mut copied_wal = false;
                if has_wal_src {
                    let tmp_wal = PathBuf::from(format!("{}-wal", tmp.display()));
                    if let Ok(mut wal_r) = fs::File::open(&wal_src) {
                        let mut wal_opts = fs::OpenOptions::new();
                        wal_opts.write(true).create_new(true);
                        #[cfg(unix)]
                        {
                            use std::os::unix::fs::OpenOptionsExt;
                            wal_opts.mode(0o600);
                        }
                        if let Ok(mut wal_w) = wal_opts.open(&tmp_wal) {
                            if std::io::copy(&mut wal_r, &mut wal_w).is_ok() {
                                copied_wal = true;
                            } else {
                                let _ = fs::remove_file(&tmp_wal);
                            }
                        }
                    }
                }
                return Ok((tmp, copied_wal));
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(format!("Kunne ikke opprette midlertidig kopi av .lrcat: {e}")),
        }
    }
    Err("Kunne ikke opprette unik midlertidig fil for .lrcat.".into())
}

fn table_exists(conn: &Connection, name: &str) -> bool {
    conn.query_row(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?1",
        [name],
        |_| Ok(()),
    )
    .is_ok()
}

fn has_column(conn: &Connection, table: &str, column: &str) -> bool {
    let sql = format!("PRAGMA table_info({table})");
    let Ok(mut stmt) = conn.prepare(&sql) else {
        return false;
    };
    let Ok(rows) = stmt.query_map([], |r| r.get::<_, String>(1)) else {
        return false;
    };
    let found = rows.flatten().any(|c| c.eq_ignore_ascii_case(column));
    found
}

fn normalize_folder_hint(raw: &str) -> String {
    let replaced = raw.replace('\\', "/");
    let parts: Vec<&str> = replaced
        .split('/')
        .map(str::trim)
        .filter(|s| !s.is_empty() && *s != ".")
        .collect();
    parts.join("/").to_ascii_lowercase()
}

fn combine_root_and_path(root: &str, path_from_root: &str) -> String {
    let r = normalize_folder_hint(root);
    let p = normalize_folder_hint(path_from_root);
    match (r.is_empty(), p.is_empty()) {
        (true, true) => String::new(),
        (false, true) => r,
        (true, false) => p,
        (false, false) => format!("{r}/{p}"),
    }
}

fn leaf_segment(path_hint: &str) -> String {
    path_hint
        .rsplit('/')
        .next()
        .unwrap_or("")
        .to_string()
}

fn common_trailing_segments(a: &str, b: &str) -> usize {
    if a.is_empty() || b.is_empty() {
        return 0;
    }
    a.rsplit('/')
        .zip(b.rsplit('/'))
        .take_while(|(sa, sb)| sa == sb)
        .count()
}

fn read_lrcat_entries(db_path: &Path) -> Result<Vec<LrcatEntry>, String> {
    let conn = Connection::open_with_flags(db_path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .map_err(|e| format!("Kunne ikke åpne Lightroom-katalogen: {e}"))?;
    if !table_exists(&conn, "Adobe_images") || !table_exists(&conn, "AgLibraryFile") {
        return Err("Dette ser ikke ut som en gyldig Lightroom Classic-katalog (.lrcat).".into());
    }

    let has_folder = table_exists(&conn, "AgLibraryFolder");
    let has_root_folder = has_folder
        && table_exists(&conn, "AgLibraryRootFolder")
        && has_column(&conn, "AgLibraryFolder", "rootFolder")
        && has_column(&conn, "AgLibraryRootFolder", "absolutePath");
    let has_copy_name = has_column(&conn, "Adobe_images", "copyName");

    let copy_expr = if has_copy_name {
        "CASE WHEN ai.copyName IS NOT NULL AND TRIM(ai.copyName) != '' THEN 1 ELSE 0 END"
    } else {
        "0"
    };

    let sql = if has_root_folder {
        format!(
            "SELECT ai.id_local, af.idx_filename, COALESCE(rf.absolutePath, ''), COALESCE(fol.pathFromRoot, ''), ai.pick, ai.rating, COALESCE(ai.colorLabels, ''), {copy_expr} AS is_vc \
             FROM Adobe_images ai \
             JOIN AgLibraryFile af ON af.id_local = ai.rootFile \
             LEFT JOIN AgLibraryFolder fol ON fol.id_local = af.folder \
             LEFT JOIN AgLibraryRootFolder rf ON rf.id_local = fol.rootFolder \
             ORDER BY is_vc ASC, ai.id_local ASC"
        )
    } else if has_folder {
        format!(
            "SELECT ai.id_local, af.idx_filename, '', COALESCE(fol.pathFromRoot, ''), ai.pick, ai.rating, COALESCE(ai.colorLabels, ''), {copy_expr} AS is_vc \
             FROM Adobe_images ai \
             JOIN AgLibraryFile af ON af.id_local = ai.rootFile \
             LEFT JOIN AgLibraryFolder fol ON fol.id_local = af.folder \
             ORDER BY is_vc ASC, ai.id_local ASC"
        )
    } else {
        format!(
            "SELECT ai.id_local, af.idx_filename, '', '', ai.pick, ai.rating, COALESCE(ai.colorLabels, ''), {copy_expr} AS is_vc \
             FROM Adobe_images ai \
             JOIN AgLibraryFile af ON af.id_local = ai.rootFile \
             ORDER BY is_vc ASC, ai.id_local ASC"
        )
    };

    // Fallback if idx_filename column doesn't exist in older/custom schemas: use originalFilename.
    let mut entries: Vec<LrcatEntry> = Vec::new();
    let mut idx_by_id: HashMap<i64, usize> = HashMap::new();
    let alt_sql = sql.replace("af.idx_filename", "af.originalFilename");
    let mut stmt = conn.prepare(&sql).or_else(|_| conn.prepare(&alt_sql)).map_err(|e| {
        format!("Kunne ikke lese bildetabellen i .lrcat: {e}")
    })?;

    let rows = stmt
        .query_map([], |r| {
            let id: i64 = r.get(0)?;
            let fname: String = r.get(1)?;
            let root_path: String = r.get(2)?;
            let folder: String = r.get(3)?;
            let pick_raw: f64 = r.get::<_, Option<f64>>(4)?.unwrap_or(0.0);
            let rating_raw: Option<f64> = r.get(5)?;
            let label_raw: String = r.get(6)?;
            let is_vc: i64 = r.get(7)?;
            Ok((id, fname, root_path, folder, pick_raw, rating_raw, label_raw, is_vc != 0))
        })
        .map_err(|e| e.to_string())?;

    for row in rows.flatten() {
        let (id, fname, root_path, folder, pick_raw, rating_raw, label_raw, is_virtual_copy) = row;
        if fname.trim().is_empty() {
            continue;
        }
        let pick = if pick_raw > 0.5 {
            1
        } else if pick_raw < -0.5 {
            -1
        } else {
            0
        };
        let rating = rating_raw
            .map(|v| v.round() as i64)
            .filter(|&v| (1..=5).contains(&v));
        let label = map_lr_label(&label_raw);
        let folder_hint = combine_root_and_path(&root_path, &folder);
        let leaf_folder = leaf_segment(&folder_hint);
        let pos = entries.len();
        entries.push(LrcatEntry {
            file_name: fname.trim().to_string(),
            folder_hint,
            leaf_folder,
            is_virtual_copy,
            pick,
            rating,
            label,
            keywords: Vec::new(),
            collections: Vec::new(),
        });
        idx_by_id.insert(id, pos);
    }

    // Keywords (AgLibraryKeywordImage + AgLibraryKeyword)
    if table_exists(&conn, "AgLibraryKeywordImage") && table_exists(&conn, "AgLibraryKeyword") {
        if let Ok(mut kstmt) = conn.prepare(
            "SELECT ki.image, k.name FROM AgLibraryKeywordImage ki \
             JOIN AgLibraryKeyword k ON k.id_local = ki.tag \
             WHERE k.name IS NOT NULL AND TRIM(k.name) != ''",
        ) {
            if let Ok(krows) = kstmt.query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?))) {
                for (img_id, kw_raw) in krows.flatten() {
                    if let (Some(&pos), Some(kw)) = (idx_by_id.get(&img_id), normalize_keyword(&kw_raw)) {
                        entries[pos].keywords.push(kw);
                    }
                }
            }
        }
    }

    // Collections (AgLibraryCollectionImage + AgLibraryCollection)
    if table_exists(&conn, "AgLibraryCollectionImage") && table_exists(&conn, "AgLibraryCollection") {
        if let Ok(mut cstmt) = conn.prepare(
            "SELECT ci.image, c.name, COALESCE(c.creationId, '') FROM AgLibraryCollectionImage ci \
             JOIN AgLibraryCollection c ON c.id_local = ci.collection \
             WHERE c.name IS NOT NULL AND TRIM(c.name) != ''",
        ) {
            if let Ok(crows) = cstmt.query_map([], |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                ))
            }) {
                for (img_id, name_raw, creation_id) in crows.flatten() {
                    // Skip Lightroom internal smart/publish/quick pseudo-collections.
                    let cid = creation_id.to_ascii_lowercase();
                    if cid.contains("smart") || cid.contains("publish") || cid.contains("temporary") {
                        continue;
                    }
                    if let (Some(&pos), Some(col_name)) = (idx_by_id.get(&img_id), normalize_name(&name_raw)) {
                        entries[pos].collections.push(col_name);
                    }
                }
            }
        }
    }

    Ok(entries)
}

fn load_lrcat_safely(path: &Path) -> Result<Vec<LrcatEntry>, String> {
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .unwrap_or_default();
    if ext != "lrcat" && ext != "sqlite" {
        return Err("Velg en Lightroom-katalogfil (.lrcat).".into());
    }
    let (tmp, copied_wal) = copy_to_temp(path)?;
    let _guard = TempCatalogGuard(tmp.clone());
    if copied_wal {
        // Fold copied WAL frames strictly inside our temporary copy so the original catalog is untouched.
        if let Ok(rw_conn) = Connection::open(&tmp) {
            let _ = rw_conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);");
        }
    }
    read_lrcat_entries(&tmp)
}

type LumoraFileRef = (i64, String, String, PathBuf);

fn build_lumora_index(
    conn: &Connection,
) -> Result<HashMap<String, Vec<LumoraFileRef>>, String> {
    let mut map: HashMap<String, Vec<LumoraFileRef>> = HashMap::new();
    let mut stmt = conn
        .prepare("SELECT f.id, r.path, f.rel_path FROM files f JOIN library_roots r ON r.id = f.root_id")
        .map_err(|e| e.to_string())?;
    let rows = stmt
        .query_map([], |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))
        .map_err(|e| e.to_string())?;
    for (id, root, rel) in rows.flatten() {
        let abs = Path::new(&root).join(&rel);
        let Some(fname) = abs.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let abs_parent_hint = abs
            .parent()
            .map(|p| normalize_folder_hint(&p.to_string_lossy()))
            .unwrap_or_default();
        let leaf = leaf_segment(&abs_parent_hint);
        map.entry(fname.to_ascii_lowercase())
            .or_default()
            .push((id, abs_parent_hint, leaf, abs));
    }
    Ok(map)
}

fn match_entry<'a>(
    entry: &LrcatEntry,
    index: &'a HashMap<String, Vec<LumoraFileRef>>,
) -> Option<&'a LumoraFileRef> {
    let cands = index.get(&entry.file_name.to_ascii_lowercase())?;
    if !entry.folder_hint.is_empty() {
        if cands.len() == 1 {
            let cand = &cands[0];
            if cand.1.is_empty() || common_trailing_segments(&entry.folder_hint, &cand.1) >= 1 {
                return Some(cand);
            }
            return None;
        }
        // Multiple candidates with identical filename: pick the unique best trailing folder-segment match.
        let mut best_score = 0usize;
        let mut best_idx: Option<usize> = None;
        let mut tied = false;
        for (i, (_, p, _, _)) in cands.iter().enumerate() {
            let score = common_trailing_segments(&entry.folder_hint, p);
            if score > best_score {
                best_score = score;
                best_idx = Some(i);
                tied = false;
            } else if score == best_score && score > 0 {
                tied = true;
            }
        }
        if best_score >= 1 && !tied {
            return best_idx.map(|i| &cands[i]);
        }
        return None;
    }
    if cands.len() == 1 {
        return Some(&cands[0]);
    }
    None
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn scan_lightroom_lrcat(
    library: State<'_, LibraryState>,
    path: String,
) -> Result<LrcatScanSummary, String> {
    let entries = tauri::async_runtime::spawn_blocking(move || load_lrcat_safely(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())??;

    let conn = library.lock_db();
    let index = build_lumora_index(&conn)?;
    let mut summary = LrcatScanSummary {
        catalog_images: entries.len(),
        matched_images: 0,
        with_flags: 0,
        with_ratings: 0,
        with_labels: 0,
        with_keywords: 0,
        collections_count: 0,
    };
    let mut col_names = HashSet::new();
    let mut matched_ids = HashSet::new();
    for e in &entries {
        let Some((file_id, _p, _leaf, _abs)) = match_entry(e, &index) else {
            continue;
        };
        if !matched_ids.insert(*file_id) {
            continue;
        }
        summary.matched_images += 1;
        if e.pick != 0 {
            summary.with_flags += 1;
        }
        if e.rating.is_some() {
            summary.with_ratings += 1;
        }
        if e.label.is_some() {
            summary.with_labels += 1;
        }
        if !e.keywords.is_empty() {
            summary.with_keywords += 1;
        }
        for c in &e.collections {
            col_names.insert(c.to_lowercase());
        }
    }
    summary.collections_count = col_names.len();
    Ok(summary)
}

#[tauri::command]
pub async fn import_lightroom_lrcat(
    library: State<'_, LibraryState>,
    path: String,
    import_flags: bool,
    import_collections: bool,
    import_keywords: bool,
) -> Result<LrcatImportResult, String> {
    if !import_flags && !import_collections && !import_keywords {
        return Err("Velg minst flagg/merker, samlinger eller nøkkelord.".into());
    }
    let entries = tauri::async_runtime::spawn_blocking(move || load_lrcat_safely(Path::new(&path)))
        .await
        .map_err(|e| e.to_string())??;

    let conn = library.lock_db();
    let index = build_lumora_index(&conn)?;
    let tx = conn.unchecked_transaction().map_err(|e| format!("Kunne ikke starte transaksjon: {e}"))?;
    let mut res = LrcatImportResult {
        matched_images: 0,
        flags_updated: 0,
        marks_updated: 0,
        keywords_added: 0,
        collections_created: 0,
        collection_links_added: 0,
    };
    let ts = now_unix();
    let mut col_cache: HashMap<String, i64> = HashMap::new();

    let mut matched_ids = HashSet::new();
    for e in entries {
        let Some((file_id, _hint, _leaf, abs_path)) = match_entry(&e, &index) else {
            continue;
        };
        if matched_ids.insert(*file_id) {
            res.matched_images += 1;
        }

        if import_flags && !e.is_virtual_copy && (e.pick != 0 || e.rating.is_some() || e.label.is_some()) {
            if let Ok(cur) = marks::get_marks(&conn, *file_id) {
                let mut next = cur.unwrap_or_default();
                let mut changed = false;
                if e.pick != 0 && next.flag == 0 {
                    next.flag = e.pick;
                    res.flags_updated += 1;
                    changed = true;
                }
                if let Some(r) = e.rating {
                    if next.rating == 0 {
                        next.rating = r;
                        changed = true;
                    }
                }
                if let Some(ref lbl) = e.label {
                    if next.label.is_empty() {
                        next.label = lbl.clone();
                        changed = true;
                    }
                }
                if changed {
                    let next = next.sanitized();
                    if marks::set_marks(&conn, *file_id, &next).is_ok() {
                        let _ = marks::write_marks(abs_path, &next);
                        res.marks_updated += 1;
                    }
                }
            }
        }

        if import_keywords {
            for kw in &e.keywords {
                if let Ok(n) = conn.execute(
                    "INSERT OR IGNORE INTO file_keywords (file_id, keyword) VALUES (?1, ?2)",
                    params![file_id, kw],
                ) {
                    if n > 0 {
                        res.keywords_added += 1;
                    }
                }
            }
        }

        if import_collections {
            for col_name in &e.collections {
                let key = col_name.to_lowercase();
                let col_id = if let Some(&id) = col_cache.get(&key) {
                    id
                } else {
                    let existing: Option<i64> = conn
                        .query_row(
                            "SELECT id FROM collections WHERE name = ?1 COLLATE NOCASE",
                            [col_name],
                            |r| r.get(0),
                        )
                        .ok();
                    let id = if let Some(id) = existing {
                        id
                    } else {
                        conn.execute(
                            "INSERT INTO collections (name, created_at) VALUES (?1, ?2)",
                            params![col_name, ts],
                        )
                        .map_err(|err| format!("Kunne ikke opprette samling «{col_name}»: {err}"))?;
                        res.collections_created += 1;
                        conn.last_insert_rowid()
                    };
                    col_cache.insert(key, id);
                    id
                };
                if let Ok(n) = conn.execute(
                    "INSERT OR IGNORE INTO collection_files (collection_id, file_id, added_at) VALUES (?1, ?2, ?3)",
                    params![col_id, file_id, ts],
                ) {
                    if n > 0 {
                        res.collection_links_added += 1;
                    }
                }
            }
        }
    }

    tx.commit().map_err(|e| format!("Kunne ikke lagre Lightroom-import: {e}"))?;
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_synthetic_lrcat_flags_ratings_labels_keywords_and_collections() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp = std::env::temp_dir().join(format!("kr-lrcat-test-{}-{nanos}.lrcat", std::process::id()));
        {
            let conn = Connection::open(&tmp).unwrap();
            conn.execute_batch(
                "CREATE TABLE AgLibraryFolder (id_local INTEGER PRIMARY KEY, pathFromRoot TEXT);
                 CREATE TABLE AgLibraryFile (id_local INTEGER PRIMARY KEY, idx_filename TEXT, folder INTEGER);
                 CREATE TABLE Adobe_images (id_local INTEGER PRIMARY KEY, rootFile INTEGER, pick REAL, rating REAL, colorLabels TEXT);
                 CREATE TABLE AgLibraryKeyword (id_local INTEGER PRIMARY KEY, name TEXT);
                 CREATE TABLE AgLibraryKeywordImage (image INTEGER, tag INTEGER);
                 CREATE TABLE AgLibraryCollection (id_local INTEGER PRIMARY KEY, name TEXT, creationId TEXT);
                 CREATE TABLE AgLibraryCollectionImage (image INTEGER, collection INTEGER);
                 INSERT INTO AgLibraryFolder VALUES (1, '2026/Lofoten');
                 INSERT INTO AgLibraryFile VALUES (10, 'DSCF0001.RAF', 1);
                 INSERT INTO AgLibraryFile VALUES (11, 'DSCF0002.RAF', 1);
                 INSERT INTO Adobe_images VALUES (100, 10, 1.0, 5.0, 'Green');
                 INSERT INTO Adobe_images VALUES (101, 11, -1.0, 0.0, 'Red');
                 INSERT INTO AgLibraryKeyword VALUES (200, 'Analog');
                 INSERT INTO AgLibraryKeywordImage VALUES (100, 200);
                 INSERT INTO AgLibraryCollection VALUES (300, 'Favoritter', 'com.adobe.ag.library.collection');
                 INSERT INTO AgLibraryCollection VALUES (301, 'Skjult smart', 'com.adobe.ag.library.smart_collection');
                 INSERT INTO AgLibraryCollectionImage VALUES (100, 300);
                 INSERT INTO AgLibraryCollectionImage VALUES (100, 301);",
            )
            .unwrap();
        }

        let entries = load_lrcat_safely(&tmp).unwrap();
        let _ = fs::remove_file(&tmp);
        assert_eq!(entries.len(), 2);
        let a = entries.iter().find(|e| e.file_name == "DSCF0001.RAF").unwrap();
        assert_eq!(a.pick, 1);
        assert_eq!(a.rating, Some(5));
        assert_eq!(a.label.as_deref(), Some("green"));
        assert_eq!(a.keywords, vec!["Analog"]);
        assert_eq!(a.collections, vec!["Favoritter"]);
        let b = entries.iter().find(|e| e.file_name == "DSCF0002.RAF").unwrap();
        assert_eq!(b.pick, -1);
        assert_eq!(b.rating, None);
        assert_eq!(b.label.as_deref(), Some("red"));
    }

    #[test]
    fn joins_root_folder_prevents_false_cross_folder_match_and_prefers_master_copy() {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let tmp = std::env::temp_dir().join(format!("kr-lrcat-edge-{}-{nanos}.lrcat", std::process::id()));
        {
            let conn = Connection::open(&tmp).unwrap();
            conn.execute_batch(
                "CREATE TABLE AgLibraryRootFolder (id_local INTEGER PRIMARY KEY, absolutePath TEXT);
                 CREATE TABLE AgLibraryFolder (id_local INTEGER PRIMARY KEY, rootFolder INTEGER, pathFromRoot TEXT);
                 CREATE TABLE AgLibraryFile (id_local INTEGER PRIMARY KEY, idx_filename TEXT, folder INTEGER);
                 CREATE TABLE Adobe_images (id_local INTEGER PRIMARY KEY, rootFile INTEGER, copyName TEXT, pick REAL, rating REAL, colorLabels TEXT);
                 INSERT INTO AgLibraryRootFolder VALUES (1, '/home/knut/Bilder/2026/Lofoten');
                 INSERT INTO AgLibraryFolder VALUES (10, 1, '');
                 INSERT INTO AgLibraryFile VALUES (100, 'IMG_0001.CR2', 10);
                 INSERT INTO Adobe_images VALUES (200, 100, 'Copy 1', -1.0, 1.0, 'Red');
                 INSERT INTO Adobe_images VALUES (201, 100, NULL, 1.0, 5.0, 'Green');",
            )
            .unwrap();
        }
        let entries = load_lrcat_safely(&tmp).unwrap();
        let _ = fs::remove_file(&tmp);
        assert_eq!(entries.len(), 2);
        // Master row (copyName = NULL) must be ordered before virtual copy even with higher id_local.
        assert!(!entries[0].is_virtual_copy);
        assert_eq!(entries[0].rating, Some(5));
        assert!(entries[1].is_virtual_copy);
        assert_eq!(entries[0].folder_hint, "home/knut/bilder/2026/lofoten");
        assert_eq!(entries[0].leaf_folder, "lofoten");

        // Verify matching against Skimre index
        let mut index: HashMap<String, Vec<LumoraFileRef>> = HashMap::new();
        index.insert(
            "img_0001.cr2".into(),
            vec![(1, "other/2025/fest".into(), "fest".into(), PathBuf::from("/other/2025/fest/IMG_0001.CR2"))],
        );
        assert!(match_entry(&entries[0], &index).is_none(), "single filename in different folder must not false-match");

        // Segment-boundary check: '12026/lofoten' vs '2026/lofoten'
        index.insert(
            "img_0001.cr2".into(),
            vec![
                (1, "disk/12026/lofoten".into(), "lofoten".into(), PathBuf::from("/disk/12026/lofoten/IMG_0001.CR2")),
                (2, "mnt/bilder/2026/lofoten".into(), "lofoten".into(), PathBuf::from("/mnt/bilder/2026/lofoten/IMG_0001.CR2")),
            ],
        );
        let hit = match_entry(&entries[0], &index).expect("exact segment suffix match");
        assert_eq!(hit.0, 2);
    }
}
