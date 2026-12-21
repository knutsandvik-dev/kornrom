//! Read-only diagnostics for catalog restore operations.

use std::path::Path;
use super::backup_restore::{read_restore_phase, validate_backup, RestorePhase};

#[derive(Debug)]
pub struct RestoreDiagnostics {
    pub phase: Option<RestorePhase>,
    pub active_valid: bool,
    pub backup_valid: bool,
    pub prepared_valid: bool,
    pub sidecars_present: bool,
}

pub fn inspect_restore(
    state_file: &Path,
    active: &Path,
    backup: &Path,
    prepared: &Path,
) -> RestoreDiagnostics {
    let phase = read_restore_phase(state_file).ok();

    let sidecars_present = ["-wal", "-shm", "-journal"]
        .iter()
        .any(|suffix| {
            std::path::PathBuf::from(
                format!("{}{}", active.display(), suffix)
            ).exists()
        });

    RestoreDiagnostics {
        phase,
        active_valid: validate_backup(active).is_ok(),
        backup_valid: validate_backup(backup).is_ok(),
        prepared_valid: validate_backup(prepared).is_ok(),
        sidecars_present,
    }
}


#[cfg(test)]
mod tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn diagnoses_restore_files() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-diagnostics-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let state = root.join("restore-state.txt");
        let active = root.join("katalog.sqlite");
        let backup = root.join("backup.sqlite");
        let prepared = root.join("prepared.sqlite");

        std::fs::write(&state, b"prepared").unwrap();

        for path in [&active, &backup, &prepared] {
            let db = Connection::open(path).unwrap();
            db.execute_batch("CREATE TABLE photos(id INTEGER);").unwrap();
        }

        let result = inspect_restore(
            &state, &active, &backup, &prepared
        );

        assert_eq!(result.phase, Some(RestorePhase::Prepared));
        assert!(result.active_valid);
        assert!(result.backup_valid);
        assert!(result.prepared_valid);
        assert!(!result.sidecars_present);

        // Simulate a corrupt prepared database.
        std::fs::write(&prepared, b"invalid sqlite").unwrap();

        let result = inspect_restore(
            &state, &active, &backup, &prepared
        );

        assert!(!result.prepared_valid);
        assert!(result.active_valid);

        // Simulate an existing WAL sidecar.
        let wal = root.join("katalog.sqlite-wal");
        std::fs::write(&wal, b"test").unwrap();

        let result = inspect_restore(
            &state, &active, &backup, &prepared
        );

        assert!(result.sidecars_present);

        std::fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn missing_restore_files_are_reported() {
        let root = std::env::temp_dir().join(format!(
            "kornrom-diagnostics-missing-{}",
            std::process::id()
        ));

        let result = inspect_restore(
            &root.join("state.txt"),
            &root.join("active.sqlite"),
            &root.join("backup.sqlite"),
            &root.join("prepared.sqlite"),
        );

        assert!(result.phase.is_none());
        assert!(!result.active_valid);
        assert!(!result.backup_valid);
        assert!(!result.prepared_valid);
    }
}


#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DatabaseStatus {
    Valid,
    Missing,
    Corrupt,
    Error(String),
}

pub fn inspect_database(path: &Path) -> DatabaseStatus {
    if !path.exists() {
        return DatabaseStatus::Missing;
    }

    if !path.is_file() {
        return DatabaseStatus::Error(
            "Stien peker ikke til en databasefil".into()
        );
    }

    match validate_backup(path) {
        Ok(()) => DatabaseStatus::Valid,
        Err(error) => {
            if error.contains("not a database")
                || error.contains("malformed")
                || error.contains("SQLite-integritet")
            {
                DatabaseStatus::Corrupt
            } else {
                DatabaseStatus::Error(error)
            }
        }
    }
}


#[cfg(test)]
mod status_tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn classifies_database_status() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-status-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let valid = root.join("valid.sqlite");
        let corrupt = root.join("corrupt.sqlite");
        let missing = root.join("missing.sqlite");

        let db = Connection::open(&valid).unwrap();
        db.execute_batch("CREATE TABLE photos(id INTEGER);").unwrap();
        drop(db);

        std::fs::write(&corrupt, b"not a sqlite database").unwrap();

        assert_eq!(inspect_database(&valid), DatabaseStatus::Valid);
        assert_eq!(inspect_database(&missing), DatabaseStatus::Missing);
        assert_eq!(inspect_database(&corrupt), DatabaseStatus::Corrupt);

        std::fs::remove_dir_all(root).unwrap();
    }
}


#[cfg(test)]
mod directory_status_tests {
    use super::*;

    #[test]
    fn handles_directory_instead_of_database() {
        let root = std::env::temp_dir();

        assert!(matches!(
            inspect_database(&root),
            DatabaseStatus::Error(_)
        ));
    }
}


/// Diagnostic assessment only. Never performs recovery actions.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RecoveryAssessment {
    Ready,
    Interrupted,
    Completed,
    ManualReview,
}

pub fn assess_restore(
    diagnostics: &RestoreDiagnostics,
) -> RecoveryAssessment {
    // Sidecars require manual inspection before any file replacement.
    if diagnostics.sidecars_present {
        return RecoveryAssessment::ManualReview;
    }

    match diagnostics.phase {
        Some(RestorePhase::Prepared)
            if diagnostics.active_valid
                && diagnostics.backup_valid
                && diagnostics.prepared_valid =>
        {
            RecoveryAssessment::Ready
        }

        Some(RestorePhase::Replacing) =>
            RecoveryAssessment::Interrupted,

        Some(RestorePhase::Completed)
            if diagnostics.active_valid =>
        {
            RecoveryAssessment::Completed
        }

        _ => RecoveryAssessment::ManualReview,
    }
}


#[cfg(test)]
mod assessment_tests {
    use super::*;

    #[test]
    fn assesses_restore_states() {
        let mut d = RestoreDiagnostics {
            phase: Some(RestorePhase::Prepared),
            active_valid: true,
            backup_valid: true,
            prepared_valid: true,
            sidecars_present: false,
        };

        assert_eq!(assess_restore(&d), RecoveryAssessment::Ready);

        d.phase = Some(RestorePhase::Replacing);
        assert_eq!(assess_restore(&d), RecoveryAssessment::Interrupted);

        d.phase = Some(RestorePhase::Completed);
        assert_eq!(assess_restore(&d), RecoveryAssessment::Completed);

        d.phase = Some(RestorePhase::Failed);
        assert_eq!(assess_restore(&d), RecoveryAssessment::ManualReview);

        d.phase = Some(RestorePhase::Prepared);
        d.sidecars_present = true;
        assert_eq!(assess_restore(&d), RecoveryAssessment::ManualReview);

        d.sidecars_present = false;
        d.prepared_valid = false;
        assert_eq!(assess_restore(&d), RecoveryAssessment::ManualReview);

        d.phase = None;
        assert_eq!(assess_restore(&d), RecoveryAssessment::ManualReview);
    }
}


/// Inspect restore files and return a diagnostic assessment.
/// This function never modifies database files.
pub fn diagnose_restore(
    state_file: &Path,
    active: &Path,
    backup: &Path,
    prepared: &Path,
) -> (RestoreDiagnostics, RecoveryAssessment) {
    let diagnostics = inspect_restore(
        state_file,
        active,
        backup,
        prepared,
    );

    let assessment = assess_restore(&diagnostics);

    (diagnostics, assessment)
}


#[cfg(test)]
mod integration_tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn diagnoses_restore_end_to_end() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-diagnose-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let state = root.join("restore-state.txt");
        let active = root.join("katalog.sqlite");
        let backup = root.join("backup.sqlite");
        let prepared = root.join("prepared.sqlite");

        std::fs::write(&state, b"prepared").unwrap();

        for path in [&active, &backup, &prepared] {
            let db = Connection::open(path).unwrap();
            db.execute_batch(
                "CREATE TABLE photos(id INTEGER);"
            ).unwrap();
            drop(db);
        }

        // All files valid: ready for further inspection.
        let (diagnostics, assessment) =
            diagnose_restore(&state, &active, &backup, &prepared);

        assert_eq!(
            diagnostics.phase,
            Some(RestorePhase::Prepared)
        );
        assert!(diagnostics.active_valid);
        assert!(diagnostics.backup_valid);
        assert!(diagnostics.prepared_valid);
        assert_eq!(assessment, RecoveryAssessment::Ready);

        // Simulate interrupted replacement.
        std::fs::write(&state, b"replacing").unwrap();

        let (_, assessment) =
            diagnose_restore(&state, &active, &backup, &prepared);

        assert_eq!(assessment, RecoveryAssessment::Interrupted);

        // Missing prepared database requires manual review.
        std::fs::remove_file(&prepared).unwrap();
        std::fs::write(&state, b"prepared").unwrap();

        let (_, assessment) =
            diagnose_restore(&state, &active, &backup, &prepared);

        assert_eq!(assessment, RecoveryAssessment::ManualReview);

        std::fs::remove_dir_all(root).unwrap();
    }
}

/// Human-readable recommendation. Never performs recovery actions.
pub fn recovery_recommendation(
    assessment: RecoveryAssessment,
) -> &'static str {
    match assessment {
        RecoveryAssessment::Ready =>
            "Databasene er klargjort. Kontroller at Kornrom er avsluttet før videre behandling.",

        RecoveryAssessment::Interrupted =>
            "Gjenopprettingen kan ha blitt avbrutt. Kontroller databasefilene og sikkerhetskopien manuelt.",

        RecoveryAssessment::Completed =>
            "Gjenopprettingen ser fullført ut. Kontroller katalogen før normal bruk.",

        RecoveryAssessment::ManualReview =>
            "Manuell kontroll er nødvendig. Ingen databasefiler skal erstattes automatisk.",
    }
}


#[cfg(test)]
mod recommendation_tests {
    use super::*;

    #[test]
    fn recovery_recommendations_are_available() {
        for assessment in [
            RecoveryAssessment::Ready,
            RecoveryAssessment::Interrupted,
            RecoveryAssessment::Completed,
            RecoveryAssessment::ManualReview,
        ] {
            let recommendation = recovery_recommendation(assessment);

            assert!(!recommendation.is_empty());
            assert!(recommendation.len() > 20);
        }

        assert!(
            recovery_recommendation(RecoveryAssessment::Interrupted)
                .contains("avbrutt")
        );

        assert!(
            recovery_recommendation(RecoveryAssessment::ManualReview)
                .contains("Manuell kontroll")
        );
    }
}


/// Generate a read-only diagnostic report.
/// Never modifies catalog or backup files.
pub fn restore_diagnostic_report(
    state_file: &Path,
    active: &Path,
    backup: &Path,
    prepared: &Path,
) -> String {
    let (diagnostics, assessment) =
        diagnose_restore(state_file, active, backup, prepared);

    let phase = match diagnostics.phase {
        Some(value) => value.as_str(),
        None => "unknown",
    };

    let status = |path: &Path| -> String {
        match inspect_database(path) {
            DatabaseStatus::Valid => "Gyldig".into(),
            DatabaseStatus::Missing => "Mangler".into(),
            DatabaseStatus::Corrupt => "Korrupt".into(),
            DatabaseStatus::Error(error) => {
                format!("Feil: {error}")
            }
        }
    };

    let assessment_text = match assessment {
        RecoveryAssessment::Ready => "Ready",
        RecoveryAssessment::Interrupted => "Interrupted",
        RecoveryAssessment::Completed => "Completed",
        RecoveryAssessment::ManualReview => "ManualReview",
    };

    format!(
        "Kornrom - gjenopprettingsdiagnostikk\n\
         Tilstand: {phase}\n\
         Aktiv katalog: {}\n\
         Sikkerhetskopi: {}\n\
         Forberedt database: {}\n\
         SQLite-sidefiler: {}\n\
         Vurdering: {assessment_text}\n\
         Anbefaling: {}",
        status(active),
        status(backup),
        status(prepared),
        if diagnostics.sidecars_present {
            "Funnet"
        } else {
            "Ikke funnet"
        },
        recovery_recommendation(assessment),
    )
}

#[cfg(test)]
mod report_tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn generates_restore_diagnostic_report() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-report-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let state = root.join("restore-state.txt");
        let active = root.join("katalog.sqlite");
        let backup = root.join("backup.sqlite");
        let prepared = root.join("prepared.sqlite");

        std::fs::write(&state, b"prepared").unwrap();

        for path in [&active, &backup, &prepared] {
            let db = Connection::open(path).unwrap();
            db.execute_batch("CREATE TABLE photos(id INTEGER);").unwrap();
            drop(db);
        }

        let report = restore_diagnostic_report(
            &state, &active, &backup, &prepared
        );

        assert!(report.contains("Tilstand: prepared"));
        assert!(report.contains("Aktiv katalog: Gyldig"));
        assert!(report.contains("Sikkerhetskopi: Gyldig"));
        assert!(report.contains("Forberedt database: Gyldig"));
        assert!(report.contains("Vurdering: Ready"));
        assert!(report.contains("Anbefaling:"));

        std::fs::remove_dir_all(root).unwrap();
    }
}




#[cfg(test)]
mod catalog_protection_tests {
    use super::*;

    #[test]
    fn assesses_catalog_protection() {
        let mut d = RestoreDiagnostics {
            phase: Some(RestorePhase::Prepared),
            active_valid: true,
            backup_valid: true,
            prepared_valid: true,
            sidecars_present: false,
        };

        assert_eq!(
            assess_catalog_protection(&d),
            CatalogProtection::PreserveBeforeProceeding
        );

        d.phase = Some(RestorePhase::Replacing);
        assert_eq!(
            assess_catalog_protection(&d),
            CatalogProtection::ManualReview
        );

        d.phase = Some(RestorePhase::Completed);
        assert_eq!(
            assess_catalog_protection(&d),
            CatalogProtection::NoActionRequired
        );

        d.phase = Some(RestorePhase::Prepared);
        d.sidecars_present = true;
        assert_eq!(
            assess_catalog_protection(&d),
            CatalogProtection::ManualReview
        );

        d.sidecars_present = false;
        d.active_valid = false;
        assert_eq!(
            assess_catalog_protection(&d),
            CatalogProtection::ManualReview
        );
    }
}

/// Diagnostic assessment of catalog protection.
/// Does not modify any database files.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CatalogProtection {
    PreserveBeforeProceeding,
    ManualReview,
    NoActionRequired,
}

pub fn assess_catalog_protection(
    diagnostics: &RestoreDiagnostics,
) -> CatalogProtection {
    if diagnostics.sidecars_present {
        return CatalogProtection::ManualReview;
    }

    match diagnostics.phase {
        Some(RestorePhase::Prepared)
            if diagnostics.active_valid =>
        {
            CatalogProtection::PreserveBeforeProceeding
        }

        Some(RestorePhase::Replacing) =>
            CatalogProtection::ManualReview,

        Some(RestorePhase::Completed)
            if diagnostics.active_valid =>
        {
            CatalogProtection::NoActionRequired
        }

        _ => CatalogProtection::ManualReview,
    }
}

#[cfg(test)]
mod interrupted_recovery_tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn interrupted_restore_requires_manual_review() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-interrupted-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let state = root.join("restore-state.txt");
        let active = root.join("katalog.sqlite");
        let backup = root.join("backup.sqlite");
        let prepared = root.join("prepared.sqlite");

        for (path, value) in [
            (&active, 99),
            (&backup, 42),
            (&prepared, 42),
        ] {
            let db = Connection::open(path).unwrap();
            db.execute_batch(&format!(
                "CREATE TABLE photos(id INTEGER);
                 INSERT INTO photos VALUES({value});"
            )).unwrap();
            drop(db);
        }

        std::fs::write(&state, b"replacing").unwrap();

        let (diagnostics, assessment) =
            diagnose_restore(&state, &active, &backup, &prepared);

        assert_eq!(
            diagnostics.phase,
            Some(RestorePhase::Replacing)
        );

        assert_eq!(
            assessment,
            RecoveryAssessment::Interrupted
        );

        assert_eq!(
            assess_catalog_protection(&diagnostics),
            CatalogProtection::ManualReview
        );

        // Verify that the original catalog remains unchanged.
        let db = Connection::open(&active).unwrap();

        let value: i64 = db.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(value, 99);
        drop(db);

        // Diagnostic operations must not change the state.
        assert_eq!(
            std::fs::read_to_string(&state).unwrap(),
            "replacing"
        );

        std::fs::remove_dir_all(root).unwrap();
    }
}

#[cfg(test)]
mod interrupted_swap_tests {
    use super::*;
    use rusqlite::Connection;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn detects_interrupted_swap_with_missing_catalog() {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();

        let root = std::env::temp_dir().join(format!(
            "kornrom-interrupted-swap-{}-{stamp}",
            std::process::id()
        ));

        std::fs::create_dir_all(&root).unwrap();

        let state = root.join("restore-state.txt");
        let active = root.join("katalog.sqlite");
        let original = root.join("original.sqlite");
        let backup = root.join("backup.sqlite");
        let prepared = root.join("prepared.sqlite");

        // Create disposable databases with different values.
        for (path, value) in [
            (&active, 99),
            (&backup, 42),
            (&prepared, 42),
        ] {
            let db = Connection::open(path).unwrap();
            db.execute_batch(&format!(
                "CREATE TABLE photos(id INTEGER);
                 INSERT INTO photos VALUES({value});"
            )).unwrap();
            drop(db);
        }

        // Simulate interruption after moving the active database.
        std::fs::write(&state, b"replacing").unwrap();
        std::fs::rename(&active, &original).unwrap();

        assert!(!active.exists());
        assert!(original.exists());

        let (diagnostics, assessment) =
            diagnose_restore(&state, &active, &backup, &prepared);

        assert_eq!(
            diagnostics.phase,
            Some(RestorePhase::Replacing)
        );
        assert!(!diagnostics.active_valid);

        assert_eq!(
            assessment,
            RecoveryAssessment::Interrupted
        );

        assert_eq!(
            assess_catalog_protection(&diagnostics),
            CatalogProtection::ManualReview
        );

        // Verify that the original data remain intact.
        let db = Connection::open(&original).unwrap();
        let value: i64 = db.query_row(
            "SELECT id FROM photos",
            [],
            |row| row.get(0),
        ).unwrap();

        assert_eq!(value, 99);
        drop(db);

        // Diagnostics must not recreate the missing catalog.
        assert!(!active.exists());

        std::fs::remove_dir_all(root).unwrap();
    }
}
