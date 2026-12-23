//! Background catalog backup on startup. Does not block the UI.
use std::{path::{Path, PathBuf}, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::{Duration, SystemTime, UNIX_EPOCH}};
use rusqlite::{backup::{Backup, StepResult}, Connection, OpenFlags};

const KEEP: usize = 14;
const INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

fn copies(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files: Vec<(SystemTime, PathBuf)> = std::fs::read_dir(dir).map_err(|e| e.to_string())?
        .filter_map(Result::ok)
        .filter_map(|e| {
            let p = e.path();
            if !p.is_file() { return None; }
            let ok = p.file_name().and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with("katalog-auto-") && n.ends_with(".sqlite"));
            if !ok { return None; }
            let mtime = e.metadata().and_then(|m| m.modified()).unwrap_or(UNIX_EPOCH);
            Some((mtime, p))
        })
        .collect();
    files.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| b.1.file_name().cmp(&a.1.file_name())));
    Ok(files.into_iter().map(|(_, p)| p).collect())
}

fn run(source: &Path, dir: &Path, keep: usize, cancel: &AtomicBool) -> Result<String, String> {
    if cancel.load(Ordering::Relaxed) { return Err("Backup avbrutt ved avslutning".into()); }
    if !source.is_file() { return Err("Katalogdatabase mangler".into()); }
    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let files = copies(dir)?;
    if let Some(newest) = files.first() {
        if let Ok(age) = std::fs::metadata(newest).and_then(|m| m.modified())
            .and_then(|t| SystemTime::now().duration_since(t)
                .map_err(std::io::Error::other)) {
            if age < INTERVAL { return Ok("Backup hoppet over (under 24 timer)".into()); }
        }
    }
    let micros = SystemTime::now().duration_since(UNIX_EPOCH).map_err(|e| e.to_string())?.as_micros();
    let tmp = dir.join(format!(".kornrom-backup-{micros}.tmp"));
    let target = dir.join(format!("katalog-auto-{micros}.sqlite"));
    let result = (|| -> Result<(), String> {
        let src = Connection::open_with_flags(source, OpenFlags::SQLITE_OPEN_READ_ONLY)
            .map_err(|e| e.to_string())?;
        src.busy_timeout(Duration::from_secs(2)).map_err(|e| e.to_string())?;
        let mut dst = Connection::open(&tmp).map_err(|e| e.to_string())?;
        dst.busy_timeout(Duration::from_secs(2)).map_err(|e| e.to_string())?;
        {
            let backup = Backup::new(&src, &mut dst).map_err(|e| e.to_string())?;
            loop {
                if cancel.load(Ordering::Relaxed) {
                    return Err("Backup avbrutt ved avslutning".into());
                }
                match backup.step(100) {
                    Ok(StepResult::Done) => break,
                    Ok(StepResult::More | _) => std::thread::sleep(Duration::from_millis(20)),
                    Err(e) => return Err(e.to_string()),
                }
            }
        }
        if cancel.load(Ordering::Relaxed) {
            return Err("Backup avbrutt ved avslutning".into());
        }
        // Standalone backup should use DELETE journal mode so read-only checks work without -shm.
        let _: String = dst.query_row("PRAGMA journal_mode = DELETE", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        super::backup_restore::check_sqlite_integrity(&dst)?;
        drop(dst);
        drop(src);
        std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
        super::backup_restore::sync_parent_dir(&target)?;
        Ok(())
    })();
    if result.is_err() { let _ = std::fs::remove_file(&tmp); }
    result?;
    for old in copies(dir)?.into_iter().skip(keep.max(1)) {
        if let Err(e) = std::fs::remove_file(&old) { eprintln!("Kornrom backup: kunne ikke rydde {}: {e}", old.display()); }
    }
    Ok(format!("Backup opprettet: {}", target.display()))
}

/// Owns the automatic-backup thread until its SQLite connections are closed.
/// Timeout retains the handle; no thread is forcibly terminated.
pub struct BackupWorkerState {
    handle: std::sync::Mutex<Option<std::thread::JoinHandle<()>>>,
    cancel: Arc<AtomicBool>,
}

impl BackupWorkerState {
    pub fn request_cancel(&self) {
        self.cancel.store(true, Ordering::SeqCst);
    }

    pub fn wait_for_exit(&self, timeout: Duration) -> Result<(), String> {
        let deadline = std::time::Instant::now() + timeout;
        loop {
            let mut guard = self.handle.lock().map_err(|_| "backup handle lock poisoned".to_string())?;
            match guard.as_ref() {
                None => return Ok(()),
                Some(handle) if handle.is_finished() => {
                    let handle = guard.take().expect("finished handle exists");
                    return handle.join().map_err(|_| "backup thread panicked".to_string());
                }
                Some(_) => {}
            }
            drop(guard);
            if std::time::Instant::now() >= deadline {
                return Err("automatic backup shutdown timeout; restore must remain disabled".into());
            }
            std::thread::sleep(Duration::from_millis(10));
        }
    }
}

pub fn spawn(source: PathBuf, backup_dir: PathBuf) -> std::io::Result<BackupWorkerState> {
    spawn_with_keep(source, backup_dir, KEEP)
}

pub fn spawn_with_keep(source: PathBuf, backup_dir: PathBuf, keep: usize) -> std::io::Result<BackupWorkerState> {
    let cancel = Arc::new(AtomicBool::new(false));
    let worker_cancel = Arc::clone(&cancel);
    let handle = std::thread::Builder::new().name("kornrom-catalog-backup".into())
        .spawn(move || match run(&source, &backup_dir, keep, &worker_cancel) {
            Ok(msg) => println!("Kornrom backup: {msg}"),
            Err(err) => eprintln!("Kornrom backup: {err}"),
        })?;
    Ok(BackupWorkerState { handle: std::sync::Mutex::new(Some(handle)), cancel })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn backup_creates_valid_database_and_skips_recent() {
        let dir = std::env::temp_dir().join(format!("kr-e2-{}-{}", std::process::id(),
            SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("catalog.sqlite");
        let src = Connection::open(&source).unwrap();
        src.execute_batch("CREATE TABLE example(id INTEGER); INSERT INTO example VALUES(42);").unwrap();
        drop(src);
        let dest = dir.join("backup");
        assert!(run(&source,&dest,KEEP,&AtomicBool::new(false)).unwrap().contains("opprettet"));
        assert!(run(&source,&dest,KEEP,&AtomicBool::new(false)).unwrap().contains("hoppet over"));
        let saved = copies(&dest).unwrap();
        assert_eq!(saved.len(),1);
        let check = Connection::open(&saved[0]).unwrap();
        assert_eq!(check.query_row("SELECT id FROM example", [], |r|r.get::<_,i64>(0)).unwrap(),42);
        drop(check);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}

#[cfg(test)]
mod e7_backup_shutdown_tests {
    use super::*;
    fn state(handle: std::thread::JoinHandle<()>) -> BackupWorkerState {
        BackupWorkerState {
            handle: std::sync::Mutex::new(Some(handle)),
            cancel: Arc::new(AtomicBool::new(false)),
        }
    }
    #[test]
    fn e7_backup_shutdown_joins_completed_thread() {
        let worker = state(std::thread::spawn(|| {}));
        worker.wait_for_exit(Duration::from_secs(2)).unwrap();
        worker.wait_for_exit(Duration::ZERO).unwrap();
    }
    #[test]
    fn e7_backup_shutdown_timeout_preserves_handle_for_later_join() {
        let worker = state(std::thread::spawn(|| std::thread::sleep(Duration::from_millis(80))));
        assert!(worker.wait_for_exit(Duration::ZERO).is_err());
        assert!(worker.handle.lock().unwrap().is_some());
        worker.wait_for_exit(Duration::from_secs(2)).unwrap();
    }
    #[test]
    fn e7_backup_shutdown_panicked_thread_fails_closed() {
        let worker = state(std::thread::spawn(|| panic!("injected backup worker failure")));
        assert!(worker.wait_for_exit(Duration::from_secs(2)).is_err());
    }
}
#[cfg(test)]
mod e7_backup_worker_integration_tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn e7_backup_worker_real_sqlite_backup_completes_before_ack() {
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let dir = std::env::temp_dir().join(format!("kornrom-e7-backup-worker-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let source = dir.join("disposable.sqlite");
        let backup_dir = dir.join("backups");
        {
            let conn = Connection::open(&source).unwrap();
            conn.execute_batch("CREATE TABLE evidence(id INTEGER); INSERT INTO evidence VALUES(42);").unwrap();
        }
        let worker = spawn(source.clone(), backup_dir.clone()).unwrap();
        worker.wait_for_exit(Duration::from_secs(15)).unwrap();
        let saved = copies(&backup_dir).unwrap();
        assert_eq!(saved.len(), 1);
        let conn = Connection::open_with_flags(&saved[0], OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        let value: i64 = conn.query_row("SELECT id FROM evidence", [], |r| r.get(0)).unwrap();
        let integrity: String = conn.query_row("PRAGMA integrity_check", [], |r| r.get(0)).unwrap();
        assert_eq!(value, 42);
        assert_eq!(integrity, "ok");
        drop(conn);
        let original = Connection::open_with_flags(&source, OpenFlags::SQLITE_OPEN_READ_ONLY).unwrap();
        assert_eq!(original.query_row("SELECT id FROM evidence", [], |r| r.get::<_, i64>(0)).unwrap(), 42);
        drop(original);
        std::fs::remove_dir_all(dir).unwrap();
    }
}