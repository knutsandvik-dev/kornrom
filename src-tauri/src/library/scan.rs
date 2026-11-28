//! Bakgrunnsskanning av rotmapper og forhåndsgenerering av miniatyrer.
//!
//! Én skannetråd tar jobber (rotmappe-ID-er) fra en kø. Miniatyrer lages i en egen rayon-pool
//! (CPU-kjerner − 1) i små biter, slik at avbryt reagerer raskt.

use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::mpsc::{self, Receiver, Sender};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, UNIX_EPOCH};

use rayon::prelude::*;
use serde::Serialize;
use tauri::{AppHandle, Emitter, Runtime};
use walkdir::{DirEntry, WalkDir};

use super::{db, lock, ScanControl};
use crate::{formats, thumbs};

const BATCH_SIZE: usize = 500;
const THUMB_CHUNK: usize = 24;
const EMIT_INTERVAL: Duration = Duration::from_millis(200);
const CHANGED_INTERVAL: Duration = Duration::from_millis(1500);
/// Systemmapper som aldri skal skannes (sammenlignes uten hensyn til store/små bokstaver).
const IGNORED_DIRS: &[&str] = &[
    "$recycle.bin",
    "system volume information",
    "@eadir",
    "#recycle",
    "lost+found",
    "node_modules",
];

pub const EVENT_PROGRESS: &str = "scan-progress";
pub const EVENT_CHANGED: &str = "library-changed";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub root_id: i64,
    pub root_name: String,
    /// queued | scanning | thumbnails | done | cancelled | error
    pub phase: &'static str,
    pub current_folder: String,
    pub found: u64,
    pub thumbs_done: u64,
    pub thumbs_total: u64,
    pub message: Option<String>,
}

impl ScanProgress {
    fn new(root_id: i64) -> Self {
        Self {
            root_id,
            root_name: String::new(),
            phase: "queued",
            current_folder: String::new(),
            found: 0,
            thumbs_done: 0,
            thumbs_total: 0,
            message: None,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LibraryChanged {
    pub root_id: i64,
}

#[derive(Debug, thiserror::Error)]
enum ScanError {
    #[error("Databasefeil: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Mappen finnes ikke i biblioteket")]
    UnknownRoot,
    #[error("Mappen er ikke tilgjengelig: {0}")]
    Offline(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Outcome {
    Completed,
    Cancelled,
}

struct Worker<R: Runtime> {
    app: AppHandle<R>,
    db_path: PathBuf,
    cache_dir: PathBuf,
    control: Arc<ScanControl>,
    pool: rayon::ThreadPool,
}

pub fn spawn_worker<R: Runtime>(
    app: AppHandle<R>,
    db_path: PathBuf,
    cache_dir: PathBuf,
    control: Arc<ScanControl>,
    threads: usize,
) -> std::io::Result<Sender<i64>> {
    let (tx, rx) = mpsc::channel();
    let pool = rayon::ThreadPoolBuilder::new()
        .num_threads(threads)
        .thread_name(|i| format!("kornrom-thumb-bg-{i}"))
        .build()
        .map_err(|e| std::io::Error::other(e.to_string()))?;
    let worker = Worker { app, db_path, cache_dir, control, pool };
    std::thread::Builder::new()
        .name("kornrom-scan".into())
        .spawn(move || worker.run(rx))?;
    Ok(tx)
}

impl<R: Runtime> Worker<R> {
    fn run(self, rx: Receiver<i64>) {
        while let Ok(root_id) = rx.recv() {
            self.control.running.store(true, Ordering::SeqCst);
            let mut progress = ScanProgress::new(root_id);
            match self.scan_root(root_id, &mut progress) {
                Ok(Outcome::Completed) => progress.phase = "done",
                Ok(Outcome::Cancelled) => progress.phase = "cancelled",
                Err(e) => {
                    progress.phase = "error";
                    progress.message = Some(e.to_string());
                }
            }
            self.emit_progress(&progress);
            self.emit_changed(root_id);

            // Avbryt gjelder også jobber som står i kø.
            if self.control.cancel.swap(false, Ordering::SeqCst) {
                while rx.try_recv().is_ok() {}
            }
            self.control.running.store(false, Ordering::SeqCst);
        }
    }

    fn cancelled(&self) -> bool {
        self.control.cancel.load(Ordering::Relaxed)
    }

    fn emit_progress(&self, progress: &ScanProgress) {
        if let Err(e) = self.app.emit(EVENT_PROGRESS, progress) {
            eprintln!("Kunne ikke sende {EVENT_PROGRESS}: {e}");
        }
    }

    fn emit_changed(&self, root_id: i64) {
        if let Err(e) = self.app.emit(EVENT_CHANGED, LibraryChanged { root_id }) {
            eprintln!("Kunne ikke sende {EVENT_CHANGED}: {e}");
        }
    }

    fn scan_root(&self, root_id: i64, progress: &mut ScanProgress) -> Result<Outcome, ScanError> {
        let mut conn = db::open(&self.db_path)?;
        let root = db::get_root(&conn, root_id)?.ok_or(ScanError::UnknownRoot)?;
        progress.root_name = db::root_name(&root.path);
        if !root.path.is_dir() {
            return Err(ScanError::Offline(root.path.display().to_string()));
        }

        progress.phase = "scanning";
        self.emit_progress(progress);
        if self.walk(&mut conn, &root, progress)? == Outcome::Cancelled {
            return Ok(Outcome::Cancelled);
        }
        db::touch_root_scanned(&conn, root_id)?;
        self.emit_changed(root_id);

        let pending = db::pending_thumbs(&conn, root_id)?;
        progress.phase = "thumbnails";
        progress.thumbs_total = pending.len() as u64;
        progress.thumbs_done = 0;
        self.emit_progress(progress);
        self.generate_thumbs(conn, &pending, progress)
    }

    fn walk(
        &self,
        conn: &mut rusqlite::Connection,
        root: &db::RootRow,
        progress: &mut ScanProgress,
    ) -> Result<Outcome, ScanError> {
        let mut walker = WalkDir::new(&root.path).follow_links(false);
        if !root.include_subfolders {
            walker = walker.max_depth(1);
        }
        let mut batch: Vec<db::ScannedFile> = Vec::with_capacity(BATCH_SIZE);
        let mut last_emit = Instant::now();
        let mut last_changed = Instant::now();

        for entry in walker.into_iter().filter_entry(|e| e.depth() == 0 || !is_ignored(e)) {
            if self.cancelled() {
                if !batch.is_empty() {
                    db::upsert_files(conn, root.id, &batch)?;
                }
                return Ok(Outcome::Cancelled);
            }
            // Mapper uten lesetilgang o.l. hoppes over i stillhet.
            let Ok(entry) = entry else { continue };
            if !entry.file_type().is_file() {
                continue;
            }
            let Some(file) = scanned_file(&root.path, &entry) else { continue };

            progress.found += 1;
            if last_emit.elapsed() >= EMIT_INTERVAL {
                progress.current_folder = file.folder.clone();
                self.emit_progress(progress);
                last_emit = Instant::now();
            }
            batch.push(file);

            if batch.len() >= BATCH_SIZE {
                db::upsert_files(conn, root.id, &batch)?;
                batch.clear();
                if last_changed.elapsed() >= CHANGED_INTERVAL {
                    self.emit_changed(root.id);
                    last_changed = Instant::now();
                }
            }
        }
        if !batch.is_empty() {
            db::upsert_files(conn, root.id, &batch)?;
        }
        progress.current_folder.clear();
        self.emit_progress(progress);
        Ok(Outcome::Completed)
    }

    fn generate_thumbs(
        &self,
        conn: rusqlite::Connection,
        pending: &[db::FileLocation],
        progress: &mut ScanProgress,
    ) -> Result<Outcome, ScanError> {
        let conn = Mutex::new(conn);
        let done = AtomicUsize::new(0);
        let cache_dir = &self.cache_dir;
        let control = &self.control;
        let mut last_emit = Instant::now();

        for chunk in pending.chunks(THUMB_CHUNK) {
            if self.cancelled() {
                return Ok(Outcome::Cancelled);
            }
            self.pool.install(|| {
                chunk.par_iter().for_each(|loc| {
                    if control.cancel.load(Ordering::Relaxed) {
                        return;
                    }
                    let result = thumbs::ensure(cache_dir, &loc.abs_path, loc.size, loc.mtime, loc.kind);
                    let c = lock(&conn);
                    let update = match result {
                        Ok(ensured) => db::set_thumb_ok(&c, loc.id, ensured.meta.as_ref()),
                        Err(e) => {
                            eprintln!("Miniatyr feilet for {}: {e}", loc.abs_path.display());
                            db::set_thumb_failed(&c, loc.id)
                        }
                    };
                    if let Err(e) = update {
                        eprintln!("Kunne ikke oppdatere katalogen: {e}");
                    }
                    done.fetch_add(1, Ordering::Relaxed);
                });
            });
            progress.thumbs_done = done.load(Ordering::Relaxed) as u64;
            if last_emit.elapsed() >= EMIT_INTERVAL {
                self.emit_progress(progress);
                last_emit = Instant::now();
            }
        }
        progress.thumbs_done = done.load(Ordering::Relaxed) as u64;
        Ok(if self.cancelled() { Outcome::Cancelled } else { Outcome::Completed })
    }
}

fn is_ignored(entry: &DirEntry) -> bool {
    let name = entry.file_name().to_string_lossy();
    if name.starts_with('.') {
        return true; // skjulte filer/mapper, inkl. macOS «._IMG_0001.JPG»
    }
    entry.file_type().is_dir() && IGNORED_DIRS.iter().any(|d| name.eq_ignore_ascii_case(d))
}

fn scanned_file(root: &Path, entry: &DirEntry) -> Option<db::ScannedFile> {
    let path = entry.path();
    let ext = formats::ext_lower(path)?;
    formats::kind_for_ext(&ext)?;
    let rel = path.strip_prefix(root).ok()?;
    let rel_path = to_slash(rel)?;
    let (folder, file_name) = match rel_path.rsplit_once('/') {
        Some((folder, name)) => (folder.to_string(), name.to_string()),
        None => (String::new(), rel_path.clone()),
    };
    let md = entry.metadata().ok()?;
    let mtime = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(0));
    Some(db::ScannedFile {
        rel_path,
        file_name,
        folder,
        ext,
        size: i64::try_from(md.len()).unwrap_or(i64::MAX),
        mtime,
        has_edit: formats::sidecar_path(path).is_file(),
    })
}

/// Relativ sti → «a/b/c.jpg». `None` for stier med tegn som ikke er gyldig UTF-8.
fn to_slash(rel: &Path) -> Option<String> {
    let mut parts = Vec::new();
    for component in rel.components() {
        match component {
            Component::Normal(s) => parts.push(s.to_str()?),
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::to_slash;
    use std::path::Path;

    #[test]
    fn slash_paths() {
        let p = Path::new("2024").join("ferie").join("a.jpg");
        assert_eq!(to_slash(&p).as_deref(), Some("2024/ferie/a.jpg"));
        assert_eq!(to_slash(Path::new("a.jpg")).as_deref(), Some("a.jpg"));
    }
}
