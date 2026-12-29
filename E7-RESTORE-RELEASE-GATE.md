# Skimre / Kornrom E7 – Release Gate (`PRODUCTION_RESTORE_ENABLED = false`)

This release ships with **production catalog restore explicitly disabled**
(`pub const PRODUCTION_RESTORE_ENABLED: bool = false;` in
`src-tauri/src/library/restore_workflow_command.rs`).

## Included
- Accessible read-only restore status, audit, and preview commands (`get_restore_status`, `get_restore_audit`, `preview_catalog_restore`, `get_restore_workflow`).
- Explicit release-gate unit tests asserting `!PRODUCTION_RESTORE_ENABLED`, confirming that queueing (`queue_catalog_restore`), startup staging (`prepare_queued`), and startup replacement (`execute_prepared_on_startup`) are all blocked when disabled.
- Parameterized swap-engine tests (`enabled: bool`) exercising isolated staging, canonicalized `backup_dir`, safety snapshot creation, and rollback in disposable temp directories without enabling the production gate.
- Startup data-loss safeguard on `StartupDecision::ManualReview` (restores missing `katalog.sqlite` from a validated `katalog-restore-moved.sqlite` while retaining the forensic copy, preventing silent empty-DB creation) and blocking `PRAGMA wal_checkpoint(TRUNCATE)` inspection on exit.

## Deliberately Disabled in Production Builds
- Queueing a catalog restore (`queue_catalog_restore` returns an error while `!PRODUCTION_RESTORE_ENABLED`).
- Staging a queued restore at startup (`prepare_queued` is skipped in `run_on_startup_in` while `!PRODUCTION_RESTORE_ENABLED`).
- Executing a prepared catalog swap at startup (`execute_prepared_on_startup` returns `Ok(false)` while `!PRODUCTION_RESTORE_ENABLED`).
- Automatic application restart.

## Required Before Enabling `PRODUCTION_RESTORE_ENABLED`
1. Complete cross-platform power-loss and crash testing across every persistent state transition (`Queued` -> `Prepared` -> `Replacing` -> `Completed` / `Failed`).
2. Verify Windows exclusive file-handle and OneDrive / cloud-backed folder behavior under load.
3. Run isolated end-to-end acceptance tests against realistic large catalogs on Linux, macOS, and Windows.
4. Obtain explicit release sign-off to flip `PRODUCTION_RESTORE_ENABLED`.

## Validation
- `npm run build`
- `cd src-tauri && cargo test --lib`
- Confirm `production_restore_release_gate_is_disabled` and `disabled_production_gate_blocks_queued_staging_and_prepared_swap` pass.
