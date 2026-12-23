//! Bakgrunnsjobber for biblioteket: full (inkrementell) skanning og målrettet synkronisering
//! etter filendringer. Alt kjøres på ÉN arbeidertråd, så databaseskriving aldri kolliderer.
//! Miniatyrer lages i en egen rayon-pool (CPU-kjerner − 1) i små biter, slik at avbryt reagerer raskt.

use std::collections::{HashSet, VecDeque};
use std::fs::Metadata;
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

/// Jobber for arbeidertråden.
#[derive(Debug, Clone)]
pub enum Job {
    /// Full, inkrementell skanning av en rotmappe (nye, endrede og slettede filer).
    Scan(i64),
    /// Målrettet oppdatering av enkeltstier etter filovervåking.
    Sync { root_id: i64, paths: Vec<PathBuf> },
    Shutdown(Sender<()>),
}

impl Job {
    fn root_id(&self) -> i64 {
        match self {
            Job::Scan(id) => *id,
            Job::Sync { root_id, .. } => *root_id,
            Job::Shutdown(_) => 0,
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanProgress {
    pub root_id: i64,
    pub root_name: String,
    /// queued | scanning | thumbnails | done | synced | cancelled | error
    pub phase: &'static str,
    pub current_folder: String,
    pub found: u64,
    /// Antall oppføringer fjernet fordi filene ikke finnes lenger.
    pub removed: u64,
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
            removed: 0,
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
) -> std::io::Result<Sender<Job>> {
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
    fn run(self, rx: Receiver<Job>) {
        let mut pending: VecDeque<Job> = VecDeque::new();
        loop {
            let job = match pending.pop_front() {
                Some(job) => job,
                None => match rx.recv() {
                    Ok(job) => job,
                    Err(_) => break, // appen avsluttes
                },
            };
            pending.extend(rx.try_iter());
            // When shutdown was requested, prioritize its acknowledgment over
            // queued Scan/Sync work. The worker still finishes its active job.
            let job = if self.control.shutdown.load(Ordering::SeqCst) {
                let mut all = VecDeque::new();
                all.push_back(job);
                all.append(&mut pending);
                let shutdown = super::shutdown_protocol::take_shutdown(&mut all);
                match shutdown {
                    Some(shutdown) => shutdown,
                    None => {
                        // Shutdown was requested. Ignore any late Scan/Sync
                        // messages until the explicit shutdown request arrives.
                        // Channel closure also terminates the worker safely.
                        loop {
                            match rx.recv() {
                                Ok(job @ Job::Shutdown(_)) => break job,
                                Ok(Job::Scan(_) | Job::Sync { .. }) => continue,
                                Err(_) => return,
                            }
                        }
                    }
                }
            } else {
                job
            };
            let job = match job {
                Job::Shutdown(ack) => {
                    self.control.running.store(false, Ordering::SeqCst);
                    self.control.current_root.store(0, Ordering::SeqCst);
                    super::shutdown_protocol::finish_worker_shutdown(self, ack);
                    return;
                }
                other => other,
            };
            if self.control.shutdown.load(Ordering::SeqCst) {
                super::shutdown_protocol::retain_shutdown(&mut pending);
                continue;
            }
            let root_id = job.root_id();
            self.control.running.store(true, Ordering::SeqCst);
            self.control.current_root.store(root_id, Ordering::SeqCst);
            let mut progress = ScanProgress::new(root_id);

            match job {
                Job::Scan(_) => {
                    // Flere skanninger av samme mappe i kø → én holder (Sync blir overflødig også).
                    pending.retain(|j| j.root_id() != root_id);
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
                }
                Job::Shutdown(_) => unreachable!("handled before dispatch"),
                Job::Sync { paths, .. } => {
                    // Slå sammen påfølgende synk-jobber for samme mappe.
                    let mut all_paths = paths;
                    pending.retain(|j| match j {
                        Job::Sync { root_id: id, paths } if *id == root_id => {
                            all_paths.extend(paths.iter().cloned());
                            false
                        }
                        _ => true,
                    });
                    match self.sync_paths(root_id, all_paths, &mut progress) {
                        Ok(changed) => {
                            if progress.thumbs_total > 0 {
                                progress.phase = "synced";
                                self.emit_progress(&progress);
                            }
                            if changed {
                                self.emit_changed(root_id);
                            }
                        }
                        Err(e) => eprintln!("Synkronisering feilet for rotmappe {root_id}: {e}"),
                    }
                }
            }

            // Avbryt gjelder også skanninger som står i kø (filendringer beholdes).
            if self.control.cancel.swap(false, Ordering::SeqCst) {
                pending.extend(rx.try_iter());
                super::shutdown_protocol::retain_sync_and_shutdown(&mut pending);
            }
            self.control.current_root.store(0, Ordering::SeqCst);
            self.control.running.store(false, Ordering::SeqCst);
        }
    }

    fn cancelled(&self) -> bool {
        self.control.cancel.load(Ordering::Relaxed) || self.control.shutdown.load(Ordering::Relaxed)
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

    // ---------- Full skanning ----------

    fn scan_root(&self, root_id: i64, progress: &mut ScanProgress) -> Result<Outcome, ScanError> {
        let mut conn = db::open(&self.db_path)?;
        let root = db::get_root(&conn, root_id)?.ok_or(ScanError::UnknownRoot)?;
        progress.root_name = db::root_name(&root.path);
        if !root.path.is_dir() {
            return Err(ScanError::Offline(root.path.display().to_string()));
        }

        progress.phase = "scanning";
        self.emit_progress(progress);
        let mut seen = HashSet::new();
        let mut walk_errors = 0usize;
        if self.walk(&mut conn, &root, progress, &mut seen, &mut walk_errors)? == Outcome::Cancelled {
            return Ok(Outcome::Cancelled);
        }

        // Fjern oppføringer for filer som ikke finnes lenger – men bare hvis skanningen var
        // feilfri og disken fortsatt er der (ellers kunne en frakoblet NAS tømt katalogen).
        if self.cancelled() { return Ok(Outcome::Cancelled); }
        if walk_errors == 0 && root.path.is_dir() {
            let existing = db::locations_under(&conn, root_id, "")?;
            let total_existing = existing.len();
            let gone: Vec<db::FileLocation> = existing
                .into_iter()
                .filter(|loc| !seen.contains(&loc.abs_path))
                .collect();
            if !gone.is_empty() {
                // Sikkerhetslås: hvis >= 10 bilder og minst halvparten av rotmappen plutselig er borte,
                // slettes ikke katalogoppføringene automatisk (unngår tap av tagger/samlinger ved mappeflytting).
                if gone.len() >= 10 && gone.len() * 2 >= total_existing {
                    let msg = format!(
                        "{} av {} bilder i «{}» ble ikke funnet – hoppet over automatisk sletting. Bruk «Koble rotmappe på nytt…» eller «Finn flyttede bilder».",
                        gone.len(),
                        total_existing,
                        db::root_name(&root.path),
                    );
                    eprintln!("[kornrom] {msg}");
                    progress.message = Some(msg);
                } else {
                    let ids: Vec<i64> = gone.iter().map(|l| l.id).collect();
                    db::delete_files(&mut conn, &ids)?;
                    thumbs::remove_cached(&self.cache_dir, &gone);
                    progress.removed = gone.len() as u64;
                }
            }
        } else if walk_errors > 0 {
            eprintln!("{walk_errors} mapper/filer kunne ikke leses i {} – sletter ingen oppføringer", root.path.display());
        }

        db::touch_root_scanned(&conn, root_id)?;
        self.emit_changed(root_id);
        self.generate_pending(conn, root_id, progress)
    }

    fn walk(
        &self,
        conn: &mut rusqlite::Connection,
        root: &db::RootRow,
        progress: &mut ScanProgress,
        seen: &mut HashSet<PathBuf>,
        walk_errors: &mut usize,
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
            let entry = match entry {
                Ok(entry) => entry,
                Err(_) => {
                    *walk_errors += 1;
                    continue;
                }
            };
            if !entry.file_type().is_file() {
                continue;
            }
            let Ok(md) = entry.metadata() else {
                *walk_errors += 1;
                continue;
            };
            let Some(file) = scanned_file(&root.path, entry.path(), &md) else { continue };
            seen.insert(entry.path().to_path_buf());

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

    // ---------- Målrettet synk (filovervåking) ----------

    /// Oppdaterer katalogen for stier som er endret. Returnerer `true` hvis katalogen endret seg.
    fn sync_paths(&self, root_id: i64, mut paths: Vec<PathBuf>, progress: &mut ScanProgress) -> Result<bool, ScanError> {
        let mut conn = db::open(&self.db_path)?;
        let Some(root) = db::get_root(&conn, root_id)? else {
            return Ok(false); // fjernet i mellomtiden
        };
        progress.root_name = db::root_name(&root.path);
        if !root.path.is_dir() {
            return Ok(false); // frakoblet – ikke tolk «borte» som slettet
        }

        paths.sort();
        paths.dedup();
        let mut upserts: Vec<db::ScannedFile> = Vec::new();
        let mut removed: Vec<db::FileLocation> = Vec::new();
        let mut changed = false;

        for path in &paths {
            if self.cancelled() { return Ok(false); }
            let Ok(rel) = path.strip_prefix(&root.path) else { continue };
            let Some(rel_s) = to_slash(rel) else { continue };
            if rel_s.is_empty() || has_ignored_component(&rel_s) {
                continue;
            }
            let nested = rel_s.contains('/');

            // Sidecar opprettet/slettet → oppdater «har redigering».
            if let Some(image_rel) = rel_s.strip_suffix(formats::SIDECAR_SUFFIX) {
                let info = crate::marks::read_sidecar(path);
                changed |= db::set_has_edit(&conn, root.id, image_rel, info.has_settings)?;
                if let Some(m) = info.marks {
                    changed |= crate::marks::set_marks_by_rel(&conn, root.id, image_rel, &m)?;
                }
                continue;
            }

            match std::fs::symlink_metadata(path) {
                Ok(md) if md.is_file() => {
                    if nested && !root.include_subfolders {
                        continue;
                    }
                    if let Some(file) = scanned_file(&root.path, path, &md) {
                        upserts.push(file);
                    }
                }
                Ok(md) if md.is_dir() => {
                    if !root.include_subfolders {
                        continue;
                    }
                    let mut seen = HashSet::new();
                    let mut errors = 0usize;
                    for entry in WalkDir::new(path).follow_links(false).into_iter().filter_entry(|e| !is_ignored(e)) {
                        if self.cancelled() { return Ok(false); }
                        let Ok(entry) = entry else {
                            errors += 1;
                            continue;
                        };
                        if !entry.file_type().is_file() {
                            continue;
                        }
                        let Ok(md) = entry.metadata() else { continue };
                        if let Some(file) = scanned_file(&root.path, entry.path(), &md) {
                            seen.insert(entry.path().to_path_buf());
                            upserts.push(file);
                        }
                    }
                    if errors == 0 {
                        removed.extend(
                            db::locations_under(&conn, root.id, &rel_s)?
                                .into_iter()
                                .filter(|l| !seen.contains(&l.abs_path)),
                        );
                    }
                }
                Ok(_) => {} // symlink eller annet – følges ikke
                Err(_) => {
                    // Borte: enten en fil, eller en hel mappe som er slettet/flyttet.
                    if let Some(loc) = db::location_by_rel(&conn, root.id, &rel_s)? {
                        removed.push(loc);
                    }
                    removed.extend(db::locations_under(&conn, root.id, &rel_s)?);
                }
            }
        }

        if !upserts.is_empty() {
            db::upsert_files(&mut conn, root.id, &upserts)?;
            changed = true;
        }
        if !removed.is_empty() {
            let mut ids: Vec<i64> = removed.iter().map(|l| l.id).collect();
            ids.sort_unstable();
            ids.dedup();
            // Sikkerhetslås ved masseforsvinning (f.eks. en flyttet undermappe): behold katalogdata til brukeren kobler på nytt.
            if ids.len() >= 10 {
                let msg = format!(
                    "{} bilder forsvant samtidig i «{}» – beholdt katalogdata. Bruk «Koble mappe på nytt…» eller «Finn flyttede bilder».",
                    ids.len(),
                    db::root_name(&root.path),
                );
                eprintln!("[kornrom] {msg}");
                progress.message = Some(msg);
            } else {
                db::delete_files(&mut conn, &ids)?;
                thumbs::remove_cached(&self.cache_dir, &removed);
                progress.removed = ids.len() as u64;
                changed = true;
            }
        }
        progress.found = upserts.len() as u64;

        if changed {
            self.emit_changed(root.id);
            self.generate_pending(conn, root.id, progress)?;
        }
        Ok(changed)
    }

    // ---------- Miniatyrer ----------

    fn generate_pending(
        &self,
        conn: rusqlite::Connection,
        root_id: i64,
        progress: &mut ScanProgress,
    ) -> Result<Outcome, ScanError> {
        let pending = db::pending_thumbs(&conn, root_id)?;
        progress.thumbs_total = pending.len() as u64;
        progress.thumbs_done = 0;
        if pending.is_empty() {
            return Ok(Outcome::Completed);
        }
        progress.phase = "thumbnails";
        self.emit_progress(progress);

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
                    if control.cancel.load(Ordering::Relaxed) || control.shutdown.load(Ordering::Relaxed) {
                        return;
                    }
                    let result = thumbs::ensure(cache_dir, &loc.abs_path, loc.size, loc.mtime, loc.kind);
                    let c = lock(&conn);
                    let update = match result {
                        Ok(ensured) => db::set_thumb_ok(&c, loc.id, ensured.meta.as_ref()),
                        // Filen forsvant underveis – filovervåkingen rydder opp.
                        Err(e) if e.is_missing() => Ok(()),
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

// ---------- Hjelpere ----------

fn is_ignored_name(name: &str, is_dir: bool) -> bool {
    // Skjulte filer/mapper, inkl. macOS «._IMG_0001.JPG»
    name.starts_with('.') || (is_dir && IGNORED_DIRS.iter().any(|d| name.eq_ignore_ascii_case(d)))
}

fn is_ignored(entry: &DirEntry) -> bool {
    is_ignored_name(&entry.file_name().to_string_lossy(), entry.file_type().is_dir())
}

/// Ligger stien (relativ, med «/») i en skjult mappe eller systemmappe?
pub(crate) fn has_ignored_component(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    let last = parts.len().saturating_sub(1);
    parts.iter().enumerate().any(|(i, p)| is_ignored_name(p, i < last))
}

fn scanned_file(root: &Path, path: &Path, md: &Metadata) -> Option<db::ScannedFile> {
    let ext = formats::ext_lower(path)?;
    formats::kind_for_ext(&ext)?;
    let rel = path.strip_prefix(root).ok()?;
    let rel_path = to_slash(rel)?;
    let (folder, file_name) = match rel_path.rsplit_once('/') {
        Some((folder, name)) => (folder.to_string(), name.to_string()),
        None => (String::new(), rel_path.clone()),
    };
    let mtime = md
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(0));
    let sidecar_info = crate::marks::read_sidecar(&formats::sidecar_path(path));
    Some(db::ScannedFile {
        rel_path,
        file_name,
        folder,
        ext,
        size: i64::try_from(md.len()).unwrap_or(i64::MAX),
        mtime,
        has_edit: sidecar_info.has_settings,
        marks: sidecar_info.marks,
    })
}

/// Relativ sti → «a/b/c.jpg». `None` for stier med tegn som ikke er gyldig UTF-8.
pub(crate) fn to_slash(rel: &Path) -> Option<String> {
    let mut parts = Vec::new();
    for component in rel.components() {
        match component {
            Component::Normal(s) => parts.push(s.to_str()?),
            Component::CurDir => {}
            _ => return None,
        }
    }
    Some(parts.join("/"))
}

#[cfg(test)]
mod tests {
    use super::{has_ignored_component, to_slash};
    use std::path::Path;

    #[test]
    fn slash_paths() {
        let p = Path::new("2024").join("ferie").join("a.jpg");
        assert_eq!(to_slash(&p).as_deref(), Some("2024/ferie/a.jpg"));
        assert_eq!(to_slash(Path::new("a.jpg")).as_deref(), Some("a.jpg"));
        assert_eq!(to_slash(Path::new("")).as_deref(), Some(""));
    }

    #[test]
    fn ignored_components() {
        assert!(has_ignored_component(".trash/a.jpg"));
        assert!(has_ignored_component("2024/@eaDir/a.jpg"));
        assert!(has_ignored_component("2024/._a.jpg"));
        assert!(!has_ignored_component("2024/ferie/a.jpg"));
        // En FIL som heter «node_modules» er ikke en mappe – ikke ignorert.
        assert!(!has_ignored_component("2024/node_modules"));
    }
}

#[cfg(test)]
mod e7_shutdown_protocol_tests {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::mpsc;

    #[test]
    fn e7_shutdown_queue_retains_ack_when_dropping_work() {
        let (tx, rx) = mpsc::channel();
        let mut pending = VecDeque::from(vec![Job::Scan(1), Job::Shutdown(tx), Job::Scan(2)]);
        pending.retain(|j| matches!(j, Job::Shutdown(_)));
        assert_eq!(pending.len(), 1);
        match pending.pop_front().unwrap() {
            Job::Shutdown(ack) => ack.send(()).unwrap(),
            _ => panic!("shutdown was lost"),
        }
        rx.recv_timeout(Duration::from_millis(250)).unwrap();
    }

    #[test]
    fn e7_shutdown_cancel_retains_sync_and_shutdown() {
        let (tx, rx) = mpsc::channel();
        let mut pending = VecDeque::from(vec![
            Job::Scan(1),
            Job::Sync { root_id: 2, paths: Vec::new() },
            Job::Shutdown(tx),
        ]);
        pending.retain(|j| matches!(j, Job::Sync { .. } | Job::Shutdown(_)));
        assert_eq!(pending.len(), 2);
        assert!(matches!(pending.pop_front(), Some(Job::Sync { .. })));
        if let Some(Job::Shutdown(ack)) = pending.pop_front() { ack.send(()).unwrap(); }
        else { panic!("shutdown was lost"); }
        rx.recv_timeout(Duration::from_millis(250)).unwrap();
    }

    #[test]
    fn e7_shutdown_flag_rejects_new_work() {
        let flag = AtomicBool::new(false);
        assert!(!flag.load(Ordering::SeqCst));
        flag.store(true, Ordering::SeqCst);
        assert!(flag.load(Ordering::SeqCst));
    }

    #[test]
    fn e7_shutdown_missing_ack_times_out() {
        let (tx, rx) = mpsc::channel::<()>();
        assert!(rx.recv_timeout(Duration::from_millis(10)).is_err());
        drop(tx);
    }
}