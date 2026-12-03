# Kornrom E7 Complete - release gate

This phase is a staged safety and UX release, NOT production catalog restore.

## Included
- Accessible read-only restore preview dialog.
- Backend test confirming that queued requests do not enable production replacement.
- Existing diagnostics and startup checks remain unchanged.

## Deliberately disabled
- No Tauri command that queues a new restore from the UI.
- No automatic application restart.
- No production catalog replacement or automatic rollback.

## Required before enabling production restore
1. Consolidate preparation, replacement and recovery into one audited engine.
2. Validate SQLite WAL handling, exclusive access, and shutdown sequencing.
3. Test power loss at each persistent state transition.
4. Test Windows filesystem behavior and OneDrive/offline backups.
5. Run isolated end-to-end tests and manual acceptance against a disposable copy.
6. Review and explicitly approve the production feature gate.

## Validation
- npm.cmd run build
- cargo test --lib
- In Tauri dev: Library > Backups > Check restore; dialog must open.
- Confirm no restore or restart action is available.