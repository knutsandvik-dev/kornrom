//! Filovervåking av rotmapper (notify + debounce) og overvåking av frakoblede disker.
//!
//! Endringer samles i 1,5 s og sendes som `Job::Sync` til arbeidertråden, som oppdaterer
//! katalogen målrettet. En egen tråd sjekker hvert 5. sekund om rotmappene er tilgjengelige.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use notify_debouncer_mini::notify::{RecommendedWatcher, RecursiveMode};
use notify_debouncer_mini::{new_debouncer, DebounceEventResult, Debouncer};
use tauri::{AppHandle, Emitter, Manager, Runtime};

use super::scan::{has_ignored_component, to_slash, Job, LibraryChanged, EVENT_CHANGED};
use super::{db, LibraryState};
use crate::formats;

const DEBOUNCE: Duration = Duration::from_millis(1500);
const MONITOR_INTERVAL: Duration = Duration::from_secs(5);

type WatchedRoots = Arc<Mutex<HashMap<i64, PathBuf>>>;

pub struct RootWatcher {
    debouncer: Option<Debouncer<RecommendedWatcher>>,
    roots: WatchedRoots,
}

impl RootWatcher {
    pub fn new(jobs: Sender<Job>) -> Self {
        let roots: WatchedRoots = Arc::new(Mutex::new(HashMap::new()));
        let roots_cb = Arc::clone(&roots);
        let debouncer = new_debouncer(DEBOUNCE, move |result: DebounceEventResult| match result {
            Ok(events) => {
                let paths: Vec<PathBuf> = events.into_iter().map(|e| e.path).collect();
                let snapshot = roots_cb.lock().map(|m| m.clone()).unwrap_or_default();
                for (root_id, paths) in group_by_root(&snapshot, paths) {
                    if roots_cb.lock().map(|roots| roots.is_empty()).unwrap_or(true) { break; }
                    // Feiler bare hvis appen avsluttes.
                    let _ = jobs.send(Job::Sync { root_id, paths });
                }
            }
            Err(e) => eprintln!("Filovervåking: {e:?}"),
        });
        let debouncer = match debouncer {
            Ok(d) => Some(d),
            Err(e) => {
                eprintln!("Filovervåking er ikke tilgjengelig: {e}");
                None
            }
        };
        Self { debouncer, roots }
    }

    /// Starter (eller starter på nytt) overvåking av en rotmappe.
    pub fn watch(&mut self, root: &db::RootRow) {
        self.unwatch(root.id);
        let Some(debouncer) = self.debouncer.as_mut() else { return };
        let mode = if root.include_subfolders { RecursiveMode::Recursive } else { RecursiveMode::NonRecursive };
        match debouncer.watcher().watch(&root.path, mode) {
            Ok(()) => {
                if let Ok(mut roots) = self.roots.lock() {
                    roots.insert(root.id, root.path.clone());
                }
            }
            Err(e) => eprintln!(
                "Kunne ikke overvåke {}: {e}\n  (Linux: mange mapper? Øk grensen med \
                 `echo fs.inotify.max_user_watches=524288 | sudo tee /etc/sysctl.d/90-inotify.conf && sudo sysctl --system`)",
                root.path.display()
            ),
        }
    }

    pub fn unwatch(&mut self, root_id: i64) {
        let removed = self.roots.lock().ok().and_then(|mut roots| roots.remove(&root_id));
        if let (Some(path), Some(debouncer)) = (removed, self.debouncer.as_mut()) {
            // Feiler når disken allerede er borte – det er greit.
            let _ = debouncer.watcher().unwatch(&path);
        }
    }

    pub fn stop_all(&mut self) {
        if let Ok(mut roots) = self.roots.lock() { roots.clear(); }
        self.debouncer.take();
    }

    pub fn is_watching(&self, root_id: i64) -> bool {
        self.roots.lock().map(|r| r.contains_key(&root_id)).unwrap_or(false)
    }
}

/// Fordeler endrede stier på rotmapper og filtrerer bort det som ikke er relevant.
fn group_by_root(roots: &HashMap<i64, PathBuf>, paths: Vec<PathBuf>) -> HashMap<i64, Vec<PathBuf>> {
    let mut out: HashMap<i64, Vec<PathBuf>> = HashMap::new();
    for path in paths {
        let Some((root_id, root_path)) = roots
            .iter()
            .filter(|(_, root)| path.starts_with(root))
            .max_by_key(|(_, root)| root.components().count())
        else {
            continue;
        };
        if is_relevant(root_path, &path) {
            out.entry(*root_id).or_default().push(path);
        }
    }
    out
}

fn is_relevant(root: &Path, path: &Path) -> bool {
    let Some(rel) = path.strip_prefix(root).ok().and_then(to_slash) else { return false };
    if rel.is_empty() || has_ignored_component(&rel) {
        return false;
    }
    if rel.ends_with(formats::SIDECAR_SUFFIX) || formats::kind_for_path(path).is_some() {
        return true;
    }
    // Ukjent filtype: bare interessant hvis det er (eller var) en mappe.
    !path.is_file()
}

/// Tråd som oppdager når rotmapper (eksterne disker, NAS) kobles fra eller til.
/// Owns the online monitor thread and allows bounded shutdown confirmation.
/// This does not close LibraryState's main SQLite connection.
pub struct OnlineMonitor {
    stop: std::sync::mpsc::Sender<()>,
    exited: std::sync::Mutex<std::sync::mpsc::Receiver<()>>,
    thread: std::sync::Mutex<Option<std::thread::JoinHandle<()>>>,
}

impl OnlineMonitor {
    pub fn stop_and_wait(&self, timeout: Duration) -> Result<(), String> {
        let _ = self.stop.send(());
        self.exited.lock().map_err(|e| e.to_string())?
            .recv_timeout(timeout).map_err(|e| format!("Online monitor did not stop: {e}"))?;
        if let Some(handle) = self.thread.lock().map_err(|e| e.to_string())?.take() {
            handle.join().map_err(|_| "Online monitor panicked".to_string())?;
        }
        Ok(())
    }
}
pub fn spawn_monitor<R: Runtime>(app: AppHandle<R>) -> std::io::Result<OnlineMonitor> {
    let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
    let (exited_tx, exited_rx) = std::sync::mpsc::channel::<()>();
    let spawned = std::thread::Builder::new().name("kornrom-online".into()).spawn(move || {
        let mut known: HashMap<i64, bool> = HashMap::new();
        loop {
            match stop_rx.recv_timeout(MONITOR_INTERVAL) {
                Ok(()) | Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {}
            }
            let Some(state) = app.try_state::<LibraryState>() else { continue };
            if state.scan_control.shutdown.load(std::sync::atomic::Ordering::SeqCst) { break; }
            let roots = {
                let conn = state.lock_db();
                db::all_roots(&conn).unwrap_or_default()
            };
            known.retain(|id, _| roots.iter().any(|r| r.id == *id));

            for root in &roots {
                if state.scan_control.shutdown.load(std::sync::atomic::Ordering::SeqCst) { break; }
                let online = root.path.is_dir();
                let was = known.insert(root.id, online);
                let changed = matches!(was, Some(w) if w != online);
                let watching = state.watcher_is_watching(root.id);

                if was.is_none() {
                    // Første observasjon: start overvåking hvis den mangler (ett forsøk).
                    if online && !watching {
                        state.watch_root(root);
                    }
                    continue;
                }
                if !changed {
                    continue;
                }
                if online {
                    println!("Kornrom: {} er tilgjengelig igjen – skanner", root.path.display());
                    state.watch_root(root);
                    state.queue_job(Job::Scan(root.id));
                } else {
                    println!("Kornrom: {} er frakoblet", root.path.display());
                    state.unwatch_root(root.id);
                }
                let _ = app.emit(EVENT_CHANGED, LibraryChanged { root_id: root.id });
        }
    }
    let _ = exited_tx.send(());
    })?;
    Ok(OnlineMonitor {
        stop: stop_tx,
        exited: std::sync::Mutex::new(exited_rx),
        thread: std::sync::Mutex::new(Some(spawned)),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn groups_to_longest_root_and_filters() {
        let dir = std::env::temp_dir().join(format!("kornrom-watch-{}", std::process::id()));
        let a = dir.join("a");
        let b = dir.join("b");
        std::fs::create_dir_all(&a).expect("a");
        std::fs::create_dir_all(&b).expect("b");
        std::fs::write(a.join("notat.txt"), "x").expect("txt");
        let roots = HashMap::from([(1, a.clone()), (2, b.clone())]);

        let grouped = group_by_root(
            &roots,
            vec![
                a.join("IMG_1.CR3"),
                a.join("notat.txt"),             // eksisterende fil med ukjent type → ignoreres
                a.join(".cache").join("x.jpg"),  // skjult mappe → ignoreres
                b.join("ferie"),                 // mappe (slettet/ny) → tas med
                b.join("IMG_2.JPG.kornrom.json"), // sidecar → tas med
                dir.join("utenfor.jpg"),         // ikke i noen rot → ignoreres
            ],
        );
        assert_eq!(grouped.get(&1).map(Vec::len), Some(1));
        assert_eq!(grouped.get(&2).map(Vec::len), Some(2));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn e7_monitor_stop_and_wait_joins_real_thread() {
        let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
        let (exited_tx, exited_rx) = std::sync::mpsc::channel::<()>();
        let joined = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
        let joined_worker = std::sync::Arc::clone(&joined);
        let handle = std::thread::spawn(move || {
            let _ = stop_rx.recv_timeout(Duration::from_secs(2));
            joined_worker.store(true, std::sync::atomic::Ordering::SeqCst);
            let _ = exited_tx.send(());
        });
        let monitor = OnlineMonitor {
            stop: stop_tx,
            exited: std::sync::Mutex::new(exited_rx),
            thread: std::sync::Mutex::new(Some(handle)),
        };
        monitor.stop_and_wait(Duration::from_secs(2)).unwrap();
        assert!(joined.load(std::sync::atomic::Ordering::SeqCst));
        assert!(monitor.thread.lock().unwrap().is_none());
    }

    #[test]
    fn e7_monitor_stop_and_wait_fails_on_missing_ack() {
        let (stop_tx, _stop_rx) = std::sync::mpsc::channel::<()>();
        let (exited_tx, exited_rx) = std::sync::mpsc::channel::<()>();
        let handle = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            drop(exited_tx);
        });
        let monitor = OnlineMonitor {
            stop: stop_tx,
            exited: std::sync::Mutex::new(exited_rx),
            thread: std::sync::Mutex::new(Some(handle)),
        };
        assert!(monitor.stop_and_wait(Duration::from_millis(5)).is_err());
        // Test cleanup: never leave a detached worker behind.
        monitor.thread.lock().unwrap().take().unwrap().join().unwrap();
    }
}
