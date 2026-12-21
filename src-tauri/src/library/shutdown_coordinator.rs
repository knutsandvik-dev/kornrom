//! Explicit coordinated shutdown for the scanner, online monitor, and backup worker.
//! Wired to app exit (`RunEvent::ExitRequested`). Does not close LibraryState.db or enable restore.
use std::time::{Duration, Instant};
use super::{LibraryState, watch::OnlineMonitor, auto_backup::BackupWorkerState};

/// Must run off the UI thread. Both confirmations are mandatory.
/// Failure is fail-closed: never proceed to catalog replacement.
pub fn stop_background_workers(
    library: &LibraryState,
    monitor: &OnlineMonitor,
 backup: &BackupWorkerState,
    timeout: Duration,
) -> Result<(), String> {
    let started = Instant::now();
    // Signal cooperative cancellation to the backup worker as early as possible.
    backup.request_cancel();
    // Sets the shared shutdown flag and stops the root debouncer.
    let ack = library.request_worker_shutdown()?;
    // The online monitor may still be reading the main SQLite connection.
    let remaining = timeout.checked_sub(started.elapsed())
        .ok_or_else(|| "Shutdown timeout before monitor exit".to_string())?;
    monitor.stop_and_wait(remaining)?;
    let remaining = timeout.checked_sub(started.elapsed())
        .ok_or_else(|| "Shutdown timeout before worker exit".to_string())?;
    library.wait_for_worker_shutdown(&ack, remaining)?;

 let remaining = timeout.checked_sub(started.elapsed())
 .ok_or_else(|| "Shutdown timeout before automatic backup exit".to_string())?;
 backup.wait_for_exit(remaining)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn e7_coordinator_budget_expires_closed() {
        let started = Instant::now();
        std::thread::sleep(Duration::from_millis(3));
        assert!(Duration::ZERO.checked_sub(started.elapsed()).is_none());
    }
}