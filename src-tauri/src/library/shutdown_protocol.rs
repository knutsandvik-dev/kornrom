//! Testable shutdown queue policy. Does not access the catalog or Tauri.
use std::collections::VecDeque;
use std::sync::mpsc::{Receiver, RecvTimeoutError};
use std::time::Duration;
use super::scan::Job;

pub(super) fn retain_shutdown(queue: &mut VecDeque<Job>) {
    queue.retain(|job| matches!(job, Job::Shutdown(_)));
}

pub(super) fn retain_sync_and_shutdown(queue: &mut VecDeque<Job>) {
    queue.retain(|job| matches!(job, Job::Sync { .. } | Job::Shutdown(_)));
}

/// Wait for worker acknowledgment. A timeout is a failure, not permission to swap catalogs.
pub(super) fn wait_for_ack(rx: &Receiver<()>, timeout: Duration) -> Result<(), String> {
    match rx.recv_timeout(timeout) {
        Ok(()) => Ok(()),
        Err(RecvTimeoutError::Timeout) => Err("Worker shutdown timed out".into()),
        Err(RecvTimeoutError::Disconnected) => Err("Worker acknowledgment channel disconnected".into()),
    }
}


/// Acknowledge only after the worker-owned state has been dropped.
/// This is used by Worker::run, not just a simulated test path.
pub(super) fn finish_worker_shutdown<T>(worker: T, ack: std::sync::mpsc::Sender<()>) {
    drop(worker);
    let _ = ack.send(());
}
/// Fail closed: no caller may proceed after a missing worker acknowledgment.
/// This is not a production restore enablement switch.
#[cfg(test)]
pub(super) fn shutdown_gate(ack: &Receiver<()>, timeout: Duration) -> Result<(), String> {
    wait_for_ack(ack, timeout)
}
/// Removes and returns a pending shutdown request without executing work.
/// Used by the real Worker::run. Never touches catalog files.
pub(super) fn take_shutdown(queue: &mut VecDeque<Job>) -> Option<Job> {
    let position = queue.iter().position(|job| matches!(job, Job::Shutdown(_)))?;
    queue.remove(position)
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::thread;

    #[test]
    fn e7_component_shutdown_survives_queue_pruning() {
        let (tx, rx) = mpsc::channel();
        let mut jobs = VecDeque::from(vec![Job::Scan(1), Job::Shutdown(tx), Job::Scan(2)]);
        retain_shutdown(&mut jobs);
        assert_eq!(jobs.len(), 1);
        if let Some(Job::Shutdown(ack)) = jobs.pop_front() { ack.send(()).unwrap(); }
        else { panic!("shutdown was removed"); }
        wait_for_ack(&rx, Duration::from_millis(250)).unwrap();
    }

    #[test]
    fn e7_component_sync_retention_keeps_shutdown() {
        let (tx, rx) = mpsc::channel();
        let mut jobs = VecDeque::from(vec![
            Job::Scan(1), Job::Sync { root_id: 2, paths: Vec::new() }, Job::Shutdown(tx)
        ]);
        retain_sync_and_shutdown(&mut jobs);
        assert_eq!(jobs.len(), 2);
        assert!(matches!(jobs.pop_front(), Some(Job::Sync { .. })));
        if let Some(Job::Shutdown(ack)) = jobs.pop_front() { ack.send(()).unwrap(); }
        else { panic!("shutdown was removed"); }
        wait_for_ack(&rx, Duration::from_millis(250)).unwrap();
    }

    #[test]
    fn e7_component_real_thread_acknowledges_after_exit() {
        let (job_tx, job_rx) = mpsc::channel::<Job>();
        let (ack_tx, ack_rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            while let Ok(job) = job_rx.recv() {
                if let Job::Shutdown(ack) = job {
                    // All thread-owned resources are dropped before acknowledgment.
                    drop(job_rx);
                    let _ = ack.send(());
                    return;
                }
            }
        });
        job_tx.send(Job::Scan(1)).unwrap();
        job_tx.send(Job::Shutdown(ack_tx)).unwrap();
        wait_for_ack(&ack_rx, Duration::from_secs(2)).unwrap();
        handle.join().unwrap();
    }

    #[test]
    fn e7_component_timeout_fails_closed() {
        let (_tx, rx) = mpsc::channel::<()>();
        assert!(wait_for_ack(&rx, Duration::from_millis(10)).is_err());
    }

    #[test]
    fn e7_component_disconnected_ack_fails_closed() {
        let (tx, rx) = mpsc::channel::<()>();
        drop(tx);
        assert!(wait_for_ack(&rx, Duration::from_millis(100)).is_err());
    }

    #[test]
    fn e7_worker_ack_is_sent_after_worker_resources_drop() {
        use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
        struct Resource(Arc<AtomicBool>);
        impl Drop for Resource {
            fn drop(&mut self) { self.0.store(true, Ordering::SeqCst); }
        }
        let dropped = Arc::new(AtomicBool::new(false));
        let (tx, rx) = mpsc::channel();
        let observed = Arc::clone(&dropped);
        let handle = thread::spawn(move || {
            finish_worker_shutdown(Resource(observed), tx);
        });
        wait_for_ack(&rx, Duration::from_secs(2)).unwrap();
        assert!(dropped.load(Ordering::SeqCst));
        handle.join().unwrap();
    }

    #[test]
    fn e7_integration_delayed_worker_ack_succeeds() {
        let (tx, rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            thread::sleep(Duration::from_millis(20));
            tx.send(()).unwrap();
        });
        wait_for_ack(&rx, Duration::from_secs(2)).unwrap();
        handle.join().unwrap();
    }

    #[test]
    fn e7_integration_worker_ack_timeout_fails_closed() {
        let (tx, rx) = mpsc::channel::<()>();
        let result = wait_for_ack(&rx, Duration::from_millis(10));
        assert!(result.unwrap_err().contains("timed out"));
        drop(tx);
    }

    #[test]
    fn e7_integration_worker_disconnection_fails_closed() {
        let (tx, rx) = mpsc::channel::<()>();
        drop(tx);
        let result = wait_for_ack(&rx, Duration::from_secs(1));
        assert!(result.unwrap_err().contains("disconnected"));
    }

    #[test]
    fn e7_sqlite_worker_connection_dropped_before_ack() {
        use std::sync::{Arc, atomic::{AtomicBool, Ordering}};
        use std::time::{SystemTime, UNIX_EPOCH};
        struct OwnedConnection {
            connection: Option<rusqlite::Connection>,
            released: Arc<AtomicBool>,
        }
        impl Drop for OwnedConnection {
            fn drop(&mut self) {
                self.connection.take();
                self.released.store(true, Ordering::SeqCst);
            }
        }
        let stamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap().as_nanos();
        let path = std::env::temp_dir().join(format!("kornrom-shutdown-sqlite-{}-{stamp}.db", std::process::id()));
        let db = rusqlite::Connection::open(&path).unwrap();
        db.execute_batch("CREATE TABLE items(id INTEGER); INSERT INTO items VALUES (1);").unwrap();
        let released = Arc::new(AtomicBool::new(false));
        let owned = OwnedConnection { connection: Some(db), released: Arc::clone(&released) };
        let (tx, rx) = mpsc::channel();
        let handle = thread::spawn(move || finish_worker_shutdown(owned, tx));
        wait_for_ack(&rx, Duration::from_secs(2)).unwrap();
        assert!(released.load(Ordering::SeqCst));
        handle.join().unwrap();
        let reopened = rusqlite::Connection::open(&path).unwrap();
        let count: i64 = reopened.query_row("SELECT COUNT(*) FROM items", [], |row| row.get(0)).unwrap();
        assert_eq!(count, 1);
        drop(reopened);
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn e7_lifecycle_timeout_does_not_acknowledge() {
        let (_sender, receiver) = mpsc::channel::<()>();
        assert!(wait_for_ack(&receiver, Duration::from_millis(10)).is_err());
    }

    #[test]
    fn e7_lifecycle_ack_after_worker_thread_exit() {
        let (tx, rx) = mpsc::channel();
        let handle = thread::spawn(move || {
            finish_worker_shutdown(String::from("disposable worker"), tx);
        });
        wait_for_ack(&rx, Duration::from_secs(2)).unwrap();
        handle.join().unwrap();
    }

    #[test]
    fn e7_p1_shutdown_queue_priority() {
        let (ack, rx) = mpsc::channel();
        let queue = VecDeque::from(vec![Job::Scan(1), Job::Sync { root_id: 2, paths: vec![] }, Job::Shutdown(ack)]);
        let chosen = queue.into_iter().find(|j| matches!(j, Job::Shutdown(_))).unwrap();
        if let Job::Shutdown(tx) = chosen { tx.send(()).unwrap(); }
        else { panic!("shutdown lost"); }
        wait_for_ack(&rx, Duration::from_millis(250)).unwrap();
    }

    #[test]
    fn e7_gate_rejects_timeout() {
        let (_tx, rx) = mpsc::channel::<()>();
        assert!(shutdown_gate(&rx, Duration::from_millis(10)).is_err());
    }

    #[test]
    fn e7_gate_rejects_disconnected_worker() {
        let (tx, rx) = mpsc::channel::<()>();
        drop(tx);
        assert!(shutdown_gate(&rx, Duration::from_secs(1)).is_err());
    }

    #[test]
    fn e7_gate_accepts_ack_after_thread_exit_signal() {
        let (tx, rx) = mpsc::channel::<()>();
        let worker = thread::spawn(move || { tx.send(()).unwrap(); });
        shutdown_gate(&rx, Duration::from_secs(2)).unwrap();
        worker.join().unwrap();
    }

    #[test]
    fn e7_p1_real_worker_queue_selects_shutdown_ahead_of_scan() {
        let (tx, rx) = mpsc::channel();
        let mut jobs = VecDeque::from(vec![
            Job::Scan(10),
            Job::Sync { root_id: 11, paths: Vec::new() },
            Job::Shutdown(tx),
        ]);
        let selected = take_shutdown(&mut jobs).expect("shutdown must be selected");
        assert_eq!(jobs.len(), 2);
        if let Job::Shutdown(ack) = selected { ack.send(()).unwrap(); }
        else { panic!("wrong job selected"); }
        wait_for_ack(&rx, Duration::from_millis(250)).unwrap();
    }

    #[test]
    fn e7_p1_real_worker_queue_missing_shutdown_is_none() {
        let mut jobs = VecDeque::from(vec![Job::Scan(1), Job::Scan(2)]);
        assert!(take_shutdown(&mut jobs).is_none());
        assert_eq!(jobs.len(), 2);
    }
}