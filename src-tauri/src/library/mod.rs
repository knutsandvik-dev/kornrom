//! Bildebibliotek: rotmapper, skanning, filovervåking og SQLite-katalog.

pub mod auto_backup;
pub mod backup_list;
pub mod backup_restore;
pub mod manual_backup;
pub mod restore_diagnostics;
pub mod restore_status_command;
pub mod restore_preview_command;
pub mod restore_workflow_command;
pub mod startup_restore;
mod restore_execution_gate;
pub mod commands;
pub mod db;
pub mod relocate;
pub mod scan;
pub mod watch;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicI64};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;
use tauri::{AppHandle, Manager, Runtime};

use scan::Job;
use watch::RootWatcher;

#[derive(Debug, thiserror::Error)]
pub enum LibraryError {
    #[error("Tauri-feil: {0}")]
    Tauri(#[from] tauri::Error),
    #[error("I/O-feil: {0}")]
    Io(#[from] std::io::Error),
    #[error("Databasefeil: {0}")]
    Db(#[from] rusqlite::Error),
    #[error("Kunne ikke starte trådpool: {0}")]
    Pool(#[from] rayon::ThreadPoolBuildError),
}

/// Delt status mellom kommandoer og arbeidertråden.
#[derive(Debug, Default)]
pub struct ScanControl {
    pub cancel: AtomicBool,
    pub shutdown: AtomicBool,
    pub running: AtomicBool,
    /// Rotmappen som behandles nå (0 = ingen).
    pub current_root: AtomicI64,
}

pub struct LibraryState {
    /// Tilkobling for kommandoer og miniatyrprotokollen (korte operasjoner).
    pub db: Arc<Mutex<Connection>>,
    pub cache_dir: PathBuf,
    /// Liten pool for miniatyrer som vises på skjermen nå (prioriteres foran bakgrunnsjobben).
    pub interactive_pool: rayon::ThreadPool,
    pub scan_control: Arc<ScanControl>,
    jobs: Sender<Job>,
    watcher: Mutex<RootWatcher>,
}

impl LibraryState {
    pub fn init<R: Runtime>(app: &AppHandle<R>) -> Result<Self, LibraryError> {
        let data_dir = app.path().app_data_dir()?;
        let cache_dir = app.path().app_cache_dir()?;
        std::fs::create_dir_all(&data_dir)?;
        std::fs::create_dir_all(&cache_dir)?;

        let db_path = data_dir.join("katalog.sqlite");
        let conn = db::open(&db_path)?;
        crate::develop::negative_export_history::migrate(&conn)?;

        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        let interactive_pool = rayon::ThreadPoolBuilder::new()
            .num_threads(2)
            .thread_name(|i| format!("kornrom-thumb-ui-{i}"))
            .build()?;
        let background_threads = cores.saturating_sub(1).max(1);

        let scan_control = Arc::new(ScanControl::default());
        let jobs = scan::spawn_worker(
            app.clone(),
            db_path,
            cache_dir.clone(),
            Arc::clone(&scan_control),
            background_threads,
        )?;
        let watcher = RootWatcher::new(jobs.clone());

        println!("Kornrom: katalog i {}, cache i {}", data_dir.display(), cache_dir.display());
        let roots = db::all_roots(&conn)?;
        let state = Self {
            db: Arc::new(Mutex::new(conn)),
            cache_dir,
            interactive_pool,
            scan_control,
            jobs,
            watcher: Mutex::new(watcher),
        };

        // Fang opp endringer gjort mens appen var lukket, og start overvåking.
        for root in roots.iter().filter(|r| r.path.is_dir()) {
            state.watch_root(root);
            state.queue_job(Job::Scan(root.id));
        }
        Ok(state)
    }

    pub fn lock_db(&self) -> MutexGuard<'_, Connection> {
        lock(&self.db)
    }

    /// Legger en jobb i køen. `false` hvis arbeidertråden har stoppet.
    pub fn queue_job(&self, job: Job) -> bool {
        if self.scan_control.shutdown.load(std::sync::atomic::Ordering::SeqCst) { return false; }
        self.jobs.send(job).is_ok()
    }

    pub fn watch_root(&self, root: &db::RootRow) {
        self.lock_watcher().watch(root);
    }

    pub fn unwatch_root(&self, root_id: i64) {
        self.lock_watcher().unwatch(root_id);
    }

    pub fn watcher_is_watching(&self, root_id: i64) -> bool {
        self.lock_watcher().is_watching(root_id)
    }

    /// Request worker exit. Await the acknowledgment off the UI thread.
    /// Does not close the main SQLite connection or enable catalog replacement.
    pub fn request_worker_shutdown(&self) -> Result<std::sync::mpsc::Receiver<()>, String> {
        if self.scan_control.shutdown.swap(true, std::sync::atomic::Ordering::SeqCst) {
            return Err("Shutdown already requested".into());
        }
        self.scan_control.cancel.store(true, std::sync::atomic::Ordering::SeqCst);
        self.lock_watcher().stop_all();
        let (tx, rx) = std::sync::mpsc::channel();
        self.jobs.send(Job::Shutdown(tx)).map_err(|e| e.to_string())?;
        Ok(rx)
    }

    /// Waits for worker exit acknowledgment. Timeout MUST block catalog replacement.
    /// This method alone does not close the main LibraryState SQLite connection.
    pub fn wait_for_worker_shutdown(
        &self,
        ack: &std::sync::mpsc::Receiver<()>,
        timeout: std::time::Duration,
    ) -> Result<(), String> {
        shutdown_protocol::wait_for_ack(ack, timeout)
    }
    /// Stops accepting new scan jobs and waits for worker-owned resources to drop.
    /// Must be called off the UI thread. Does NOT close LibraryState.db.
    /// A timeout is a hard failure and must never permit catalog replacement.
    pub fn shutdown_worker_with_timeout(&self, timeout: std::time::Duration) -> Result<(), String> {
        let ack = self.request_worker_shutdown()?;
        self.wait_for_worker_shutdown(&ack, timeout)
    }
    fn lock_watcher(&self) -> MutexGuard<'_, RootWatcher> {
        self.watcher.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
    }
}

/// Låser en tilkobling; en «forgiftet» mutex (panikk i annen tråd) brukes likevel.
pub fn lock(m: &Mutex<Connection>) -> MutexGuard<'_, Connection> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
pub mod restore_swap_lab;
#[cfg(test)]
mod restore_engine_tests;
pub mod restore_engine;
pub mod restore_recovery_plan;
pub mod restore_audit_command;
pub mod restore_cancel_command;
#[cfg(test)]
mod restore_recovery_lab;
#[cfg(test)]
mod restore_e2e_tests;
mod shutdown_protocol;

pub(crate) mod shutdown_coordinator;
