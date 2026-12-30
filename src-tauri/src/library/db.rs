//! SQLite-katalog. Stier lagres relativt til rotmappen med `/` som skilletegn på alle plattformer.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;

use crate::formats::{self, FileKind};
use crate::thumbs::ImageMeta;

const SCHEMA_V1: &str = r#"
BEGIN;
CREATE TABLE IF NOT EXISTS library_roots (
    id                 INTEGER PRIMARY KEY,
    path               TEXT    NOT NULL UNIQUE,
    include_subfolders INTEGER NOT NULL DEFAULT 1,
    added_at           INTEGER NOT NULL,
    last_scan_at       INTEGER
);
CREATE TABLE IF NOT EXISTS files (
    id          INTEGER PRIMARY KEY,
    root_id     INTEGER NOT NULL REFERENCES library_roots(id) ON DELETE CASCADE,
    rel_path    TEXT    NOT NULL,
    file_name   TEXT    NOT NULL,
    folder      TEXT    NOT NULL,
    ext         TEXT    NOT NULL,
    size        INTEGER NOT NULL,
    mtime       INTEGER NOT NULL,
    width       INTEGER,
    height      INTEGER,
    captured_at INTEGER,
    camera      TEXT,
    lens        TEXT,
    has_edit    INTEGER NOT NULL DEFAULT 0,
    thumb_state INTEGER NOT NULL DEFAULT 0, -- 0 = mangler, 1 = ok, 2 = feilet
    UNIQUE(root_id, rel_path)
);
CREATE INDEX IF NOT EXISTS idx_files_folder   ON files(root_id, folder);
CREATE INDEX IF NOT EXISTS idx_files_captured ON files(root_id, captured_at);
CREATE INDEX IF NOT EXISTS idx_files_thumb    ON files(root_id, thumb_state);
CREATE TABLE IF NOT EXISTS settings (
    key   TEXT PRIMARY KEY,
    value TEXT NOT NULL
);
PRAGMA user_version = 1;
COMMIT;
"#;

/// Highest catalog schema version understood by this build (`PRAGMA user_version`).
pub const LATEST_SCHEMA_VERSION: i64 = 11;

fn newer_schema_error(version: i64) -> rusqlite::Error {
    rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CANTOPEN),
        Some(format!(
            "Katalogen er opprettet av en nyere versjon av Skimre (skjemaversjon {version}, \
             denne versjonen støtter opptil {LATEST_SCHEMA_VERSION}). Oppdater Skimre for å åpne katalogen; \
             ingen endringer er gjort."
        )),
    )
}

fn is_file_backed(path: &Path) -> bool {
    let s = path.as_os_str();
    !s.is_empty() && s != ":memory:" && !path.to_string_lossy().starts_with("file::memory:")
}

/// `<db_path>.pre-v{LATEST_SCHEMA_VERSION}.bak`
pub fn pre_migration_backup_path(db_path: &Path) -> PathBuf {
    let mut s = db_path.as_os_str().to_owned();
    s.push(format!(".pre-v{LATEST_SCHEMA_VERSION}.bak"));
    PathBuf::from(s)
}

/// WAL-safe pre-migration snapshot via the SQLite Online Backup API (includes committed WAL frames).
/// Never overwrites an earlier snapshot: if `<db>.pre-v11.bak` exists, a timestamped sibling is used.
fn snapshot_before_migration(conn: &Connection, db_path: &Path) -> rusqlite::Result<PathBuf> {
    use rusqlite::backup::Backup;

    let io_fail = |e: std::io::Error| {
        rusqlite::Error::SqliteFailure(
            rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_IOERR),
            Some(format!("Kunne ikke ta sikkerhetskopi av katalogen før oppgradering: {e}")),
        )
    };

    let mut dest = pre_migration_backup_path(db_path);
    if std::fs::symlink_metadata(&dest).is_ok() {
        let mut s = db_path.as_os_str().to_owned();
        s.push(format!(".pre-v{LATEST_SCHEMA_VERSION}-{}.bak", now_unix()));
        dest = PathBuf::from(s);
    }
    let dir = match dest.parent() {
        Some(p) if !p.as_os_str().is_empty() => p.to_path_buf(),
        _ => PathBuf::from("."),
    };
    let prefix = format!(
        ".{}",
        dest.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
    );
    let (file, tmp) = crate::fs_atomic::create_unique_temp(&dir, &prefix, None).map_err(io_fail)?;
    drop(file);

    let result = (|| -> rusqlite::Result<()> {
        let mut dst = Connection::open(&tmp)?;
        {
            let backup = Backup::new(conn, &mut dst)?;
            backup.run_to_completion(256, Duration::from_millis(25), None)?;
        }
        // Standalone snapshot must not depend on a -wal sidecar.
        let _: String = dst.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))?;
        let check: String = dst.query_row("PRAGMA quick_check", [], |r| r.get(0))?;
        if check != "ok" {
            return Err(rusqlite::Error::SqliteFailure(
                rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
                Some(format!("Sikkerhetskopien før oppgradering feilet kontroll: {check}")),
            ));
        }
        drop(dst);
        if std::fs::symlink_metadata(&dest).is_ok() {
            return Err(io_fail(std::io::Error::new(
                std::io::ErrorKind::AlreadyExists,
                format!("{} finnes allerede", dest.display()),
            )));
        }
        std::fs::rename(&tmp, &dest).map_err(io_fail)?;
        let _ = crate::fs_atomic::sync_parent_dir(&dest);
        Ok(())
    })();

    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        let _ = std::fs::remove_file(format!("{}-journal", tmp.display()));
        return Err(e);
    }
    Ok(dest)
}

pub fn open(path: &Path) -> rusqlite::Result<Connection> {
    let conn = Connection::open(path)?;
    conn.busy_timeout(Duration::from_secs(10))?;
    // Read the schema version BEFORE any journal-mode change, migration or index DDL so a catalog
    // written by a newer Skimre is rejected with zero mutations.
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version > LATEST_SCHEMA_VERSION {
        return Err(newer_schema_error(version));
    }
    if version > 0 && version < LATEST_SCHEMA_VERSION && is_file_backed(path) {
        let snap = snapshot_before_migration(&conn, path)?;
        eprintln!(
            "[kornrom] Katalog v{version} oppgraderes til v{LATEST_SCHEMA_VERSION}; sikkerhetskopi: {}",
            snap.display()
        );
    }
    let _mode: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0))?;
    // Tuned for large 100k+ photo Lightroom catalogs: 64 MB page cache, in-memory temp tables, 256 MB mmap.
    conn.execute_batch(
        "PRAGMA foreign_keys = ON;
         PRAGMA synchronous = NORMAL;
         PRAGMA cache_size = -64000;
         PRAGMA temp_store = MEMORY;
         PRAGMA mmap_size = 268435456;",
    )?;
    migrate(&conn)?;
    // Idempotent fast lookup index for large-catalog search and .lrcat matching.
    if let Err(e) = conn.execute_batch(
        "CREATE INDEX IF NOT EXISTS idx_files_name ON files(file_name COLLATE NOCASE);
         CREATE INDEX IF NOT EXISTS idx_file_keywords_fid ON file_keywords(file_id);",
    ) {
        eprintln!("[db] index warning: {e}");
    }
    Ok(conn)
}

fn migrate(conn: &Connection) -> rusqlite::Result<()> {
    let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0))?;
    if version < 1 {
        conn.execute_batch(SCHEMA_V1)?;
    }
    if version < 2 {
        conn.execute_batch(SCHEMA_V2)?;
    }
    if version < 3 {
        conn.execute_batch(crate::organize::SCHEMA_V3)?;
    }
    if version < 4 {
        conn.execute_batch("BEGIN; CREATE TABLE IF NOT EXISTS ui23_metadata (file_id INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE, title TEXT NOT NULL DEFAULT '', description TEXT NOT NULL DEFAULT '', photographer TEXT NOT NULL DEFAULT '', copyright TEXT NOT NULL DEFAULT ''); PRAGMA user_version = 4; COMMIT;")?;
    }
    if version < 5 {
        conn.execute_batch(crate::film_rolls::SCHEMA_V5)?;
    }
    if version < 6 {
        conn.execute_batch(crate::virtual_copies::SCHEMA_V6)?;
    }
    if version < 7 {
        crate::map_geo::migrate_v7(conn)?;
    }
    if version < 8 {
        crate::faces::migrate_v8(conn)?;
    }
    if version < 9 {
        crate::faces::ensure_descriptor_column(conn)?;
    }
    if version < 10 {
        conn.execute_batch(&format!(
            "BEGIN; {} {} {} PRAGMA user_version = 10; COMMIT;",
            crate::layout_store::SCHEMA_V10_LAYOUT,
            crate::culling::SCHEMA_V10_CULLING,
            crate::organize::SCHEMA_V10_SMART,
        ))?;
    }
    if version < 11 {
        // v11: negative export history (formerly migrated ad hoc after open). Idempotent even when
        // `negative_export_history::migrate` already ran on a v10 catalog.
        let tx = conn.unchecked_transaction()?;
        crate::develop::negative_export_history::migrate(&tx)?;
        tx.execute_batch("PRAGMA user_version = 11;")?;
        tx.commit()?;
    }
    Ok(())
}

fn now_unix() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| i64::try_from(d.as_secs()).unwrap_or(0))
        .unwrap_or(0)
}

pub fn root_name(path: &Path) -> String {
    path.file_name()
        .map(|n| n.to_string_lossy().into_owned())
        .unwrap_or_else(|| path.to_string_lossy().into_owned())
}

// ---------- Typer ----------

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RootInfo {
    pub id: i64,
    pub path: String,
    pub name: String,
    pub include_subfolders: bool,
    pub online: bool,
    pub file_count: i64,
}

#[derive(Debug, Clone)]
pub struct RootRow {
    pub id: i64,
    pub path: PathBuf,
    pub include_subfolders: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderInfo {
    pub folder: String,
    pub count: i64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    pub id: i64,
    pub file_name: String,
    pub folder: String,
    pub mtime: i64,
    pub captured_at: Option<i64>,
    pub width: Option<i64>,
    pub height: Option<i64>,
    pub camera: Option<String>,
    pub has_edit: bool,
    /// Trinn 11: 0–5 stjerner, flagg (1 valgt, −1 forkastet), fargeetikett.
    pub rating: i64,
    pub flag: i64,
    pub label: String,
    /// Trinn 24: nøkkelord (sortert).
    pub keywords: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct ScannedFile {
    pub rel_path: String,
    pub file_name: String,
    pub folder: String,
    pub ext: String,
    pub size: i64,
    pub mtime: i64,
    pub has_edit: bool,
    /// Merking fra sidecar-filen. `None` = ingen i sidecar → katalogens verdi beholdes.
    pub marks: Option<crate::marks::Marks>,
}

#[derive(Debug, Clone)]
pub struct FileLocation {
    pub id: i64,
    pub abs_path: PathBuf,
    pub size: i64,
    pub mtime: i64,
    pub kind: FileKind,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SortMode {
    Date,
    Name,
}

impl SortMode {
    pub fn parse(s: &str) -> Option<Self> {
        match s {
            "date" => Some(Self::Date),
            "name" => Some(Self::Name),
            _ => None,
        }
    }
}

// ---------- Rotmapper ----------

pub fn list_roots_unlocked_info(conn: &Connection) -> rusqlite::Result<Vec<RootInfo>> {
    let mut stmt = conn.prepare(
        "SELECT r.id, r.path, r.include_subfolders,
                (SELECT COUNT(*) FROM files f WHERE f.root_id = r.id)
         FROM library_roots r
         ORDER BY r.path COLLATE NOCASE",
    )?;
    let rows = stmt.query_map([], |row| {
        let path: String = row.get(1)?;
        let p = Path::new(&path);
        Ok(RootInfo {
            id: row.get(0)?,
            name: root_name(p),
            online: false,
            include_subfolders: row.get::<_, i64>(2)? != 0,
            file_count: row.get(3)?,
            path,
        })
    })?;
    rows.collect()
}

pub fn list_roots(conn: &Connection) -> rusqlite::Result<Vec<RootInfo>> {
    let mut roots = list_roots_unlocked_info(conn)?;
    for r in &mut roots {
        r.online = Path::new(&r.path).is_dir();
    }
    Ok(roots)
}

pub fn insert_root(conn: &Connection, path: &str) -> rusqlite::Result<i64> {
    conn.execute(
        "INSERT INTO library_roots (path, include_subfolders, added_at) VALUES (?1, 1, ?2)",
        params![path, now_unix()],
    )?;
    Ok(conn.last_insert_rowid())
}

pub fn get_root(conn: &Connection, id: i64) -> rusqlite::Result<Option<RootRow>> {
    conn.query_row(
        "SELECT id, path, include_subfolders FROM library_roots WHERE id = ?1",
        [id],
        |row| {
            Ok(RootRow {
                id: row.get(0)?,
                path: PathBuf::from(row.get::<_, String>(1)?),
                include_subfolders: row.get::<_, i64>(2)? != 0,
            })
        },
    )
    .optional()
}

pub fn touch_root_scanned(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    conn.execute("UPDATE library_roots SET last_scan_at = ?2 WHERE id = ?1", params![id, now_unix()])?;
    Ok(())
}

// ---------- Mapper og filer ----------

pub fn list_folders(conn: &Connection, root_id: i64) -> rusqlite::Result<Vec<FolderInfo>> {
    let mut stmt = conn.prepare(
        "SELECT folder, COUNT(*) FROM files WHERE root_id = ?1 GROUP BY folder ORDER BY folder COLLATE NOCASE",
    )?;
    let rows = stmt.query_map([root_id], |row| Ok(FolderInfo { folder: row.get(0)?, count: row.get(1)? }))?;
    rows.collect()
}

pub fn list_files(
    conn: &Connection,
    root_id: i64,
    folder: &str,
    recursive: bool,
    sort: SortMode,
) -> rusqlite::Result<Vec<FileEntry>> {
    let order = match sort {
        SortMode::Date => "COALESCE(captured_at, mtime) DESC, file_name COLLATE NOCASE",
        SortMode::Name => "file_name COLLATE NOCASE, folder COLLATE NOCASE",
    };
    let (filter, with_folder) = match (recursive, folder.is_empty()) {
        (true, true) => ("", false),
        (true, false) => ("AND (folder = ?2 OR substr(folder, 1, length(?2) + 1) = ?2 || '/')", true),
        (false, _) => ("AND folder = ?2", true),
    };
    let sql = format!(
        "SELECT id, file_name, folder, mtime, captured_at, width, height, camera, has_edit, rating, flag, label,
                (SELECT group_concat(keyword, char(31)) FROM file_keywords k WHERE k.file_id = files.id)
         FROM files WHERE root_id = ?1 {filter} ORDER BY {order}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let map = |row: &rusqlite::Row<'_>| -> rusqlite::Result<FileEntry> {
        Ok(FileEntry {
            id: row.get(0)?,
            file_name: row.get(1)?,
            folder: row.get(2)?,
            mtime: row.get(3)?,
            captured_at: row.get(4)?,
            width: row.get(5)?,
            height: row.get(6)?,
            camera: row.get(7)?,
            has_edit: row.get::<_, i64>(8)? != 0,
            rating: row.get(9)?,
            flag: row.get(10)?,
            label: row.get(11)?,
            keywords: crate::organize::split_keywords(row.get(12)?),
        })
    };
    let rows = if with_folder {
        stmt.query_map(params![root_id, folder], map)?.collect()
    } else {
        stmt.query_map(params![root_id], map)?.collect()
    };
    rows
}

/// Legger inn nye filer og oppdaterer endrede (størrelse/mtime) i én transaksjon.
/// Endrede filer får `thumb_state = 0`, så miniatyren lages på nytt.
pub fn upsert_files(conn: &mut Connection, root_id: i64, files: &[ScannedFile]) -> rusqlite::Result<()> {
    let tx = conn.transaction()?;
    {
        let mut stmt = tx.prepare_cached(
            "INSERT INTO files (root_id, rel_path, file_name, folder, ext, size, mtime, has_edit, thumb_state, rating, flag, label)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 0, ?10, ?11, ?12)
             ON CONFLICT(root_id, rel_path) DO UPDATE SET
                 has_edit    = excluded.has_edit,
                 rating      = CASE WHEN ?9 THEN excluded.rating ELSE files.rating END,
                 flag        = CASE WHEN ?9 THEN excluded.flag ELSE files.flag END,
                 label       = CASE WHEN ?9 THEN excluded.label ELSE files.label END,
                 thumb_state = CASE WHEN files.size != excluded.size OR files.mtime != excluded.mtime
                                    THEN 0 ELSE files.thumb_state END,
                 size        = excluded.size,
                 mtime       = excluded.mtime",
        )?;
        for f in files {
            let m = f.marks.clone().unwrap_or_default();
            stmt.execute(params![
                root_id, f.rel_path, f.file_name, f.folder, f.ext, f.size, f.mtime, f.has_edit,
                f.marks.is_some(), m.rating, m.flag, m.label
            ])?;
        }
    }
    tx.commit()
}

pub fn join_rel(root: &Path, rel: &str) -> PathBuf {
    let mut abs_path = root.to_path_buf();
    for part in rel.split('/') {
        if part.is_empty() || part == "." || part == ".." {
            continue;
        }
        abs_path.push(part);
    }
    abs_path
}

fn make_location(id: i64, root: String, rel: String, size: i64, mtime: i64, ext: String) -> Option<FileLocation> {
    let kind = formats::kind_for_ext(&ext)?;
    let abs_path = join_rel(Path::new(&root), &rel);
    Some(FileLocation { id, abs_path, size, mtime, kind })
}

pub fn file_location(conn: &Connection, id: i64) -> rusqlite::Result<Option<FileLocation>> {
    let row = conn
        .query_row(
            "SELECT f.id, r.path, f.rel_path, f.size, f.mtime, f.ext
             FROM files f JOIN library_roots r ON r.id = f.root_id WHERE f.id = ?1",
            [id],
            |r| {
                Ok((
                    r.get::<_, i64>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, String>(2)?,
                    r.get::<_, i64>(3)?,
                    r.get::<_, i64>(4)?,
                    r.get::<_, String>(5)?,
                ))
            },
        )
        .optional()?;
    Ok(row.and_then(|(id, root, rel, size, mtime, ext)| make_location(id, root, rel, size, mtime, ext)))
}

pub fn file_locations(conn: &Connection, ids: &[i64]) -> rusqlite::Result<Vec<FileLocation>> {
    if ids.is_empty() {
        return Ok(Vec::new());
    }
    const CHUNK_SIZE: usize = 500;
    let mut out = Vec::with_capacity(ids.len());
    for chunk in ids.chunks(CHUNK_SIZE) {
        let placeholders = vec!["?"; chunk.len()].join(",");
        let sql = format!(
            "SELECT f.id, r.path, f.rel_path, f.size, f.mtime, f.ext
             FROM files f JOIN library_roots r ON r.id = f.root_id
             WHERE f.id IN ({placeholders})"
        );
        let mut stmt = conn.prepare(&sql)?;
        let rows = stmt.query_map(rusqlite::params_from_iter(chunk.iter()), |r| {
            Ok(make_location(
                r.get(0)?,
                r.get(1)?,
                r.get(2)?,
                r.get(3)?,
                r.get(4)?,
                r.get(5)?,
            ))
        })?;
        for row in rows {
            if let Some(loc) = row? {
                out.push(loc);
            }
        }
    }
    Ok(out)
}

/// Filer i en rotmappe som mangler miniatyr, nyeste først.
pub fn pending_thumbs(conn: &Connection, root_id: i64) -> rusqlite::Result<Vec<FileLocation>> {
    let mut stmt = conn.prepare(
        "SELECT f.id, r.path, f.rel_path, f.size, f.mtime, f.ext
         FROM files f JOIN library_roots r ON r.id = f.root_id
         WHERE f.root_id = ?1 AND f.thumb_state = 0
         ORDER BY COALESCE(f.captured_at, f.mtime) DESC",
    )?;
    let rows = stmt.query_map([root_id], |r| -> rusqlite::Result<Option<FileLocation>> {
        Ok(make_location(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        if let Some(loc) = row? {
            out.push(loc);
        }
    }
    Ok(out)
}

pub fn set_thumb_ok(conn: &Connection, id: i64, meta: Option<&ImageMeta>) -> rusqlite::Result<()> {
    match meta {
        Some(m) => conn.execute(
            "UPDATE files SET thumb_state = 1, width = ?2, height = ?3,
                    captured_at = COALESCE(?4, captured_at), camera = ?5, lens = ?6,
                    gps_lat = COALESCE(?7, gps_lat), gps_lon = COALESCE(?8, gps_lon)
             WHERE id = ?1",
            params![id, m.width, m.height, m.captured_at, m.camera, m.lens, m.gps_lat, m.gps_lon],
        )?,
        None => conn.execute("UPDATE files SET thumb_state = 1 WHERE id = ?1", [id])?,
    };
    Ok(())
}

pub fn set_thumb_failed(conn: &Connection, id: i64) -> rusqlite::Result<()> {
    conn.execute("UPDATE files SET thumb_state = 2 WHERE id = ?1", [id])?;
    Ok(())
}

// ---------- Trinn 3b: vedlikehold ----------

/// Henter fil-lokasjoner med et vilkårlig WHERE-filter (brukes før sletting, for å rydde miniatyrer).
fn locations<P: rusqlite::Params>(conn: &Connection, where_sql: &str, params: P) -> rusqlite::Result<Vec<FileLocation>> {
    let sql = format!(
        "SELECT f.id, r.path, f.rel_path, f.size, f.mtime, f.ext
         FROM files f JOIN library_roots r ON r.id = f.root_id WHERE {where_sql}"
    );
    let mut stmt = conn.prepare(&sql)?;
    let rows = stmt.query_map(params, |r| -> rusqlite::Result<Option<FileLocation>> {
        Ok(make_location(r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?, r.get(5)?))
    })?;
    let mut out = Vec::new();
    for row in rows {
        if let Some(loc) = row? {
            out.push(loc);
        }
    }
    Ok(out)
}

pub fn all_roots(conn: &Connection) -> rusqlite::Result<Vec<RootRow>> {
    let mut stmt = conn.prepare("SELECT id, path, include_subfolders FROM library_roots ORDER BY id")?;
    let rows = stmt.query_map([], |row| {
        Ok(RootRow {
            id: row.get(0)?,
            path: PathBuf::from(row.get::<_, String>(1)?),
            include_subfolders: row.get::<_, i64>(2)? != 0,
        })
    })?;
    rows.collect()
}

/// Fjerner rotmappen og alle katalogoppføringer (ON DELETE CASCADE). Filer på disk røres ikke.
/// Returnerer filene som var registrert, slik at miniatyrene kan slettes.
pub fn delete_root(conn: &Connection, root_id: i64) -> rusqlite::Result<Vec<FileLocation>> {
    let tx = conn.unchecked_transaction()?;
    let files = locations(&tx, "f.root_id = ?1", [root_id])?;
    tx.execute("DELETE FROM library_roots WHERE id = ?1", [root_id])?;
    tx.commit()?;
    Ok(files)
}

/// Slår undermapper av/på. Når de slås av, fjernes oppføringer i undermapper (returneres for opprydding).
pub fn set_include_subfolders(conn: &Connection, root_id: i64, include: bool) -> rusqlite::Result<Vec<FileLocation>> {
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE library_roots SET include_subfolders = ?2 WHERE id = ?1",
        params![root_id, include],
    )?;
    if include {
        tx.commit()?;
        return Ok(Vec::new());
    }
    let removed = locations(&tx, "f.root_id = ?1 AND f.folder != ''", [root_id])?;
    tx.execute("DELETE FROM files WHERE root_id = ?1 AND folder != ''", [root_id])?;
    tx.commit()?;
    Ok(removed)
}

/// Filer i en mappe inkludert undermapper (`folder` = "" betyr hele rotmappen).
pub fn locations_under(conn: &Connection, root_id: i64, folder: &str) -> rusqlite::Result<Vec<FileLocation>> {
    if folder.is_empty() {
        return locations(conn, "f.root_id = ?1", [root_id]);
    }
    locations(
        conn,
        "f.root_id = ?1 AND (f.folder = ?2 OR substr(f.folder, 1, length(?2) + 1) = ?2 || '/')",
        params![root_id, folder],
    )
}

pub fn location_by_rel(conn: &Connection, root_id: i64, rel: &str) -> rusqlite::Result<Option<FileLocation>> {
    Ok(locations(conn, "f.root_id = ?1 AND f.rel_path = ?2", params![root_id, rel])?.into_iter().next())
}

/// Sletter katalogoppføringer med gitte ID-er.
pub fn delete_files(conn: &mut Connection, ids: &[i64]) -> rusqlite::Result<()> {
    if ids.is_empty() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    {
        let mut stmt = tx.prepare_cached("DELETE FROM files WHERE id = ?1")?;
        for id in ids {
            stmt.execute([id])?;
        }
    }
    tx.commit()
}

pub fn set_has_edit(conn: &Connection, root_id: i64, rel: &str, has_edit: bool) -> rusqlite::Result<bool> {
    let n = conn.execute(
        "UPDATE files SET has_edit = ?3 WHERE root_id = ?1 AND rel_path = ?2",
        params![root_id, rel, has_edit],
    )?;
    Ok(n > 0)
}

pub fn get_setting(conn: &Connection, key: &str) -> rusqlite::Result<Option<String>> {
    conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |r| r.get(0)).optional()
}

pub fn set_setting(conn: &Connection, key: &str, value: &str) -> rusqlite::Result<()> {
    conn.execute(
        "INSERT INTO settings (key, value) VALUES (?1, ?2)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value",
        params![key, value],
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn file(rel: &str, mtime: i64) -> ScannedFile {
        let (folder, name) = rel.rsplit_once('/').unwrap_or(("", rel));
        ScannedFile {
            rel_path: rel.into(),
            file_name: name.into(),
            folder: folder.into(),
            ext: "jpg".into(),
            size: 10,
            mtime,
            has_edit: false,
            marks: None,
        }
    }

    fn setup() -> (Connection, i64) {
        let mut conn = open(Path::new(":memory:")).expect("åpne");
        let root = insert_root(&conn, "/bilder").expect("rot");
        let files = vec![
            file("a.jpg", 1),
            file("2024/b.jpg", 2),
            file("2024/ferie/c.jpg", 3),
            file("2024-annet/d.jpg", 4),
        ];
        upsert_files(&mut conn, root, &files).expect("upsert");
        (conn, root)
    }

    #[test]
    fn folder_filters() {
        let (conn, root) = setup();
        let names = |folder: &str, rec: bool| -> Vec<String> {
            list_files(&conn, root, folder, rec, SortMode::Name)
                .expect("list")
                .into_iter()
                .map(|f| f.file_name)
                .collect()
        };
        assert_eq!(names("", true), ["a.jpg", "b.jpg", "c.jpg", "d.jpg"]);
        assert_eq!(names("", false), ["a.jpg"]);
        // «2024» skal ikke ta med «2024-annet».
        assert_eq!(names("2024", true), ["b.jpg", "c.jpg"]);
        assert_eq!(names("2024", false), ["b.jpg"]);
    }

    #[test]
    fn upsert_is_incremental() {
        let (mut conn, root) = setup();
        let id = list_files(&conn, root, "", false, SortMode::Name).expect("list")[0].id;
        set_thumb_ok(&conn, id, None).expect("ok");
        upsert_files(&mut conn, root, &[file("a.jpg", 1)]).expect("uendret");
        assert!(pending_thumbs(&conn, root).expect("p").iter().all(|l| l.id != id));
        upsert_files(&mut conn, root, &[file("a.jpg", 99)]).expect("endret");
        assert!(pending_thumbs(&conn, root).expect("p").iter().any(|l| l.id == id));
        assert_eq!(list_roots(&conn).expect("roots")[0].file_count, 4);
    }

    #[test]
    fn folders_are_grouped() {
        let (conn, root) = setup();
        let folders = list_folders(&conn, root).expect("folders");
        let names: Vec<_> = folders.iter().map(|f| f.folder.as_str()).collect();
        assert_eq!(names, ["", "2024", "2024-annet", "2024/ferie"]);
    }
    #[test]
    fn subfolders_and_delete() {
        let (mut conn, root) = setup();
        let removed = set_include_subfolders(&conn, root, false).expect("av");
        assert_eq!(removed.len(), 3);
        assert_eq!(list_roots(&conn).expect("r")[0].file_count, 1);
        assert!(!all_roots(&conn).expect("r")[0].include_subfolders);

        upsert_files(&mut conn, root, &[file("x/y.jpg", 1)]).expect("upsert");
        assert_eq!(locations_under(&conn, root, "x").expect("under").len(), 1);
        let gone = location_by_rel(&conn, root, "x/y.jpg").expect("rel").expect("finnes");
        delete_files(&mut conn, &[gone.id]).expect("slett");
        assert!(location_by_rel(&conn, root, "x/y.jpg").expect("rel").is_none());

        assert!(set_has_edit(&conn, root, "a.jpg", true).expect("edit"));
        let files = delete_root(&conn, root).expect("fjern rot");
        assert_eq!(files.len(), 1);
        assert!(list_roots(&conn).expect("r").is_empty());
        assert!(locations_under(&conn, root, "").expect("k").is_empty(), "cascade skal slette filer");
    }

    #[test]
    fn ui23_migrates_v3_and_preserves_catalog() {
        let path = std::env::temp_dir().join(format!(
            "kornrom-ui23-migration-{}-{}.sqlite",
            std::process::id(),
            now_unix()
        ));
        assert!(!path.exists(), "Testfil finnes allerede");
        let image_id;
        {
            let mut conn = open(&path).expect("opprett testkatalog");
            let root = insert_root(&conn, "/ui23-test").expect("rot");
            upsert_files(&mut conn, root, &[file("test.jpg", 42)]).expect("bilde");
            image_id = list_files(&conn, root, "", true, SortMode::Name).expect("liste")[0].id;
            crate::organize::change_keywords(&mut conn, &[image_id], &["Arkiv".into()], &[])
                .expect("nøkkelord");
            conn.execute_batch("DROP TABLE ui23_metadata; PRAGMA user_version = 3;")
                .expect("simuler eldre katalog");
        }
        {
            let conn = open(&path).expect("migrer versjon 3 til 4");
            let version: i64 = conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
            assert!(version >= 4, "forventet user_version >= 4 etter migrering, fikk {version}");
            let (name, count): (String, i64) = conn.query_row(
                "SELECT file_name, (SELECT COUNT(*) FROM file_keywords WHERE file_id = files.id) FROM files WHERE id = ?1",
                [image_id], |r| Ok((r.get(0)?, r.get(1)?))
            ).expect("bilde og nøkkelord bevart");
            assert_eq!(name, "test.jpg");
            assert_eq!(count, 1);
            conn.execute("INSERT INTO ui23_metadata (file_id,title,description) VALUES (?1,?2,?3)",
                rusqlite::params![image_id, "Tittel", "Beskrivelse"]).expect("lagre metadata");
            let title: String = conn.query_row("SELECT title FROM ui23_metadata WHERE file_id=?1",
                [image_id], |r| r.get(0)).expect("les metadata");
            assert_eq!(title, "Tittel");
            conn.execute("DELETE FROM files WHERE id=?1", [image_id]).expect("slett katalogoppføring");
            let count: i64 = conn.query_row("SELECT COUNT(*) FROM ui23_metadata WHERE file_id=?1",
                [image_id], |r| r.get(0)).unwrap();
            assert_eq!(count, 0, "metadata må slettes med katalogoppføringen");
        }
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(path.with_extension("sqlite-wal"));
        let _ = std::fs::remove_file(path.with_extension("sqlite-shm"));
    }

    #[test]
    fn settings_roundtrip() {
        let (conn, _) = setup();
        assert_eq!(get_setting(&conn, "ui").expect("get"), None);
        set_setting(&conn, "ui", "{\"a\":1}").expect("set");
        set_setting(&conn, "ui", "{\"a\":2}").expect("set");
        assert_eq!(get_setting(&conn, "ui").expect("get").as_deref(), Some("{\"a\":2}"));
    }

    fn temp_db(label: &str) -> PathBuf {
        let nanos = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("kornrom-db-{label}-{}-{nanos}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir.join("katalog.sqlite")
    }

    fn user_version(conn: &Connection) -> i64 {
        conn.query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap()
    }

    #[test]
    fn fresh_catalog_reaches_latest_schema_with_export_history_and_no_snapshot() {
        let mem = open(Path::new(":memory:")).unwrap();
        assert_eq!(user_version(&mem), LATEST_SCHEMA_VERSION);
        let n: i64 = mem
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name IN ('negative_export_runs','negative_export_items')", [], |r| r.get(0))
            .unwrap();
        assert_eq!(n, 2);

        let path = temp_db("fresh");
        let conn = open(&path).unwrap();
        assert_eq!(user_version(&conn), LATEST_SCHEMA_VERSION);
        drop(conn);
        assert!(!pre_migration_backup_path(&path).exists(), "fresh catalog (v0) must not be snapshotted");
        // Re-opening an up-to-date catalog takes no snapshot either.
        drop(open(&path).unwrap());
        assert!(!pre_migration_backup_path(&path).exists());
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn rejects_newer_user_version_99_with_zero_mutations() {
        let path = temp_db("v99");
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch("CREATE TABLE future_only(x INTEGER); INSERT INTO future_only VALUES (7); PRAGMA user_version = 99;")
                .unwrap();
        }
        let before = std::fs::read(&path).unwrap();

        let err = open(&path).expect_err("newer catalog must be rejected");
        let msg = err.to_string();
        assert!(msg.contains("nyere versjon av Skimre"), "unexpected error: {msg}");
        assert!(msg.contains("99"), "error should name the schema version: {msg}");

        // Byte-identical main file, no WAL/SHM sidecars, no snapshot, no schema/index DDL.
        assert_eq!(std::fs::read(&path).unwrap(), before, "catalog bytes must be untouched");
        assert!(!PathBuf::from(format!("{}-wal", path.display())).exists());
        assert!(!pre_migration_backup_path(&path).exists());
        let c = Connection::open(&path).unwrap();
        assert_eq!(user_version(&c), 99);
        let mode: String = c.query_row("PRAGMA journal_mode", [], |r| r.get(0)).unwrap();
        assert_eq!(mode.to_ascii_lowercase(), "delete");
        let tables: i64 = c.query_row("SELECT COUNT(*) FROM sqlite_master", [], |r| r.get(0)).unwrap();
        assert_eq!(tables, 1, "no tables or indexes may be created");
        drop(c);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn takes_wal_safe_pre_v11_snapshot_before_migrating() {
        let path = temp_db("snapshot");
        let root;
        {
            let mut conn = open(&path).unwrap();
            root = insert_root(&conn, "/snap").unwrap();
            upsert_files(&mut conn, root, &[file("a.jpg", 1)]).unwrap();
            // Simulate a v10 catalog from before negative export history was folded into db.rs.
            conn.execute_batch(
                "DROP TABLE negative_export_items; DROP TABLE negative_export_runs; PRAGMA user_version = 10;",
            )
            .unwrap();
        }
        // Keep committed-but-uncheckpointed frames in the -wal file while the upgrade runs.
        let holder = Connection::open(&path).unwrap();
        holder.execute_batch("PRAGMA wal_autocheckpoint = 0;").unwrap();
        upsert_files(&mut Connection::open(&path).unwrap(), root, &[file("wal-only.jpg", 2)]).unwrap();

        let conn = open(&path).expect("v10 -> v11 upgrade");
        assert_eq!(user_version(&conn), LATEST_SCHEMA_VERSION);
        let has_runs: i64 = conn
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name='negative_export_runs'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(has_runs, 1);

        let bak = pre_migration_backup_path(&path);
        assert!(bak.ends_with("katalog.sqlite.pre-v11.bak"));
        assert!(bak.is_file(), "pre-v11 snapshot must exist");
        assert!(!PathBuf::from(format!("{}-wal", bak.display())).exists(), "snapshot must be standalone");
        let snap = Connection::open(&bak).unwrap();
        assert_eq!(user_version(&snap), 10, "snapshot must capture the pre-migration schema");
        let names: Vec<String> = snap
            .prepare("SELECT file_name FROM files ORDER BY file_name")
            .unwrap()
            .query_map([], |r| r.get(0))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(names, ["a.jpg", "wal-only.jpg"], "snapshot must include committed WAL frames");
        let snap_runs: i64 = snap
            .query_row("SELECT COUNT(*) FROM sqlite_master WHERE name='negative_export_runs'", [], |r| r.get(0))
            .unwrap();
        assert_eq!(snap_runs, 0);
        let leftovers = std::fs::read_dir(path.parent().unwrap())
            .unwrap()
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .count();
        assert_eq!(leftovers, 0);
        drop(snap);
        drop(conn);
        drop(holder);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn v10_to_v11_is_idempotent_when_export_history_already_migrated() {
        use crate::develop::negative_export_history as neh;
        let path = temp_db("idempotent");
        let run;
        {
            let conn = open(&path).unwrap();
            // Legacy builds ran negative_export_history::migrate after db::open on v10 catalogs.
            neh::migrate(&conn).unwrap();
            run = neh::begin(&conn, 100, "tiff16", "{}").unwrap();
            neh::record(&conn, run, &neh::ExportItem {
                source_path: "a.ARW".into(), output_path: Some("a.tiff".into()), status: "saved".into(),
                error: None, width: Some(10), height: Some(10), bit_depth: Some(16),
            }).unwrap();
            neh::finish(&conn, run, 101, "completed").unwrap();
            conn.execute_batch("PRAGMA user_version = 10;").unwrap();
        }
        let conn = open(&path).expect("idempotent v10 -> v11");
        assert_eq!(user_version(&conn), LATEST_SCHEMA_VERSION);
        assert_eq!(neh::items(&conn, run).unwrap().len(), 1, "existing history must be preserved");
        neh::migrate(&conn).expect("standalone helper stays a no-op");
        assert_eq!(user_version(&conn), LATEST_SCHEMA_VERSION);
        drop(conn);

        // Legacy v10 table without identity columns gets them added inside the v11 transaction.
        {
            let c = Connection::open(&path).unwrap();
            c.execute_batch(
                "DROP TABLE negative_export_items;
                 CREATE TABLE negative_export_items (
                   id INTEGER PRIMARY KEY, run_id INTEGER NOT NULL REFERENCES negative_export_runs(id) ON DELETE CASCADE,
                   source_path TEXT NOT NULL, output_path TEXT,
                   status TEXT NOT NULL CHECK(status IN ('saved','skipped','failed')),
                   error TEXT, width INTEGER, height INTEGER, bit_depth INTEGER);
                 PRAGMA user_version = 10;",
            )
            .unwrap();
        }
        let conn = open(&path).expect("legacy columns upgrade");
        assert_eq!(user_version(&conn), LATEST_SCHEMA_VERSION);
        let cols: Vec<String> = conn
            .prepare("PRAGMA table_info(negative_export_items)")
            .unwrap()
            .query_map([], |r| r.get(1))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert!(cols.iter().any(|c| c == "settings_sha256"));
        assert!(cols.iter().any(|c| c == "source_file_id"));
        drop(conn);
        let _ = std::fs::remove_dir_all(path.parent().unwrap());
    }

    #[test]
    fn file_locations_batches_across_chunks() {
        let mut conn = open(Path::new(":memory:")).expect("open");
        let root = insert_root(&conn, "/batch").expect("root");
        let scanned: Vec<ScannedFile> = (0..1005)
            .map(|i| file(&format!("f_{i:04}.jpg"), i as i64))
            .collect();
        upsert_files(&mut conn, root, &scanned).expect("upsert");

        let mut all_ids: Vec<i64> = list_files(&conn, root, "", true, SortMode::Name)
            .expect("list")
            .into_iter()
            .map(|f| f.id)
            .collect();
        assert_eq!(all_ids.len(), 1005);

        assert!(file_locations(&conn, &[]).expect("empty").is_empty());

        // Include non-existent IDs across chunk boundaries (> 500 per chunk).
        all_ids.push(999_999);
        all_ids.insert(0, -1);
        let locs = file_locations(&conn, &all_ids).expect("batched");
        assert_eq!(locs.len(), 1005);
        let mut got_ids: Vec<i64> = locs.iter().map(|l| l.id).collect();
        got_ids.sort_unstable();
        let mut expected_ids = all_ids[1..1006].to_vec();
        expected_ids.sort_unstable();
        assert_eq!(got_ids, expected_ids);
    }
}

/// Trinn 11: stjerner, flagg og fargeetikett.
const SCHEMA_V2: &str = r#"
BEGIN;
ALTER TABLE files ADD COLUMN rating INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN flag   INTEGER NOT NULL DEFAULT 0;
ALTER TABLE files ADD COLUMN label  TEXT    NOT NULL DEFAULT '';
PRAGMA user_version = 2;
COMMIT;
"#;
