//! Bildebibliotek: rotmapper, skanning og SQLite-katalog.

pub mod commands;
pub mod db;
pub mod scan;

use std::path::PathBuf;
use std::sync::atomic::AtomicBool;
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex, MutexGuard};

use rusqlite::Connection;
use tauri::{AppHandle, Manager, Runtime};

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

/// Delt status mellom kommandoer og skannetråden.
#[derive(Debug, Default)]
pub struct ScanControl {
    pub cancel: AtomicBool,
    pub running: AtomicBool,
}

pub struct LibraryState {
    /// Tilkobling for kommandoer og miniatyrprotokollen (korte operasjoner).
    pub db: Arc<Mutex<Connection>>,
    pub cache_dir: PathBuf,
    /// Liten pool for miniatyrer som vises på skjermen nå (prioriteres foran bakgrunnsjobben).
    pub interactive_pool: rayon::ThreadPool,
    pub scan_control: Arc<ScanControl>,
    scan_tx: Sender<i64>,
}

impl LibraryState {
    pub fn init<R: Runtime>(app: &AppHandle<R>) -> Result<Self, LibraryError> {
        let data_dir = app.path().app_data_dir()?;
        let cache_dir = app.path().app_cache_dir()?;
        std::fs::create_dir_all(&data_dir)?;
        std::fs::create_dir_all(&cache_dir)?;

        let db_path = data_dir.join("katalog.sqlite");
        let conn = db::open(&db_path)?;

        let cores = std::thread::available_parallelism().map(|n| n.get()).unwrap_or(4);
        let interactive_pool = rayon::ThreadPoolBuilder::new()
            .num_threads(2)
            .thread_name(|i| format!("kornrom-thumb-ui-{i}"))
            .build()?;
        let background_threads = cores.saturating_sub(1).max(1);

        let scan_control = Arc::new(ScanControl::default());
        let scan_tx = scan::spawn_worker(
            app.clone(),
            db_path,
            cache_dir.clone(),
            Arc::clone(&scan_control),
            background_threads,
        )?;

        println!("Kornrom: katalog i {}, cache i {}", data_dir.display(), cache_dir.display());
        Ok(Self { db: Arc::new(Mutex::new(conn)), cache_dir, interactive_pool, scan_control, scan_tx })
    }

    pub fn lock_db(&self) -> MutexGuard<'_, Connection> {
        lock(&self.db)
    }

    /// Legger en rotmappe i skannekøen. `false` hvis skannetråden har stoppet.
    pub fn queue_scan(&self, root_id: i64) -> bool {
        self.scan_tx.send(root_id).is_ok()
    }
}

/// Låser en tilkobling; en «forgiftet» mutex (panikk i annen tråd) brukes likevel.
pub fn lock(m: &Mutex<Connection>) -> MutexGuard<'_, Connection> {
    m.lock().unwrap_or_else(|poisoned| poisoned.into_inner())
}
