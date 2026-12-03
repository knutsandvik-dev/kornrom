#!/usr/bin/env python3
"""Integrate nonblocking Rust SQLite backups into Kornrom startup."""
from pathlib import Path
import shutil,sys
root=Path(__file__).resolve().parent.parent
lib=root/'src-tauri/src/lib.rs'
module=root/'src-tauri/src/library/mod.rs'
backup=root/'src-tauri/src/library/auto_backup.rs'
try: a=lib.read_text(encoding='utf-8'); b=module.read_text(encoding='utf-8')
except Exception as e:sys.exit(f'AVBRUTT: {e}')
if 'auto_backup::spawn' in a:
 print('v4.7E-2 er allerede installert');sys.exit(0)
if a.count('            app.manage(state);')!=1 or b.count('pub mod auto_backup;')>1:
 sys.exit('AVBRUTT: Uventet prosjektstruktur. Ingen filer endret.')
if 'features = ["bundled", "backup"]' not in (root/'src-tauri/Cargo.toml').read_text(encoding='utf-8'):
 sys.exit('AVBRUTT: Aktiver backup-feature i Cargo.toml forst. Ingen filer endret.')
code='''//! Background catalog backup on startup. Does not block the UI.
use std::{path::{Path, PathBuf}, time::{Duration, SystemTime, UNIX_EPOCH}};
use rusqlite::{backup::Backup, Connection, OpenFlags};

const KEEP: usize = 14;
const INTERVAL: Duration = Duration::from_secs(24 * 60 * 60);

fn copies(dir: &Path) -> Result<Vec<PathBuf>, String> {
    let mut files: Vec<PathBuf> = std::fs::read_dir(dir).map_err(|e| e.to_string())?
        .filter_map(Result::ok).map(|e| e.path())
        .filter(|p| p.is_file() && p.file_name().and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("katalog-auto-") && n.ends_with(".sqlite")))
        .collect();
    files.sort_by(|a,b| b.file_name().cmp(&a.file_name()));
    Ok(files)
}

fn run(source: &Path, dir: &Path) -> Result<String, String> {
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
        let mut dst = Connection::open(&tmp).map_err(|e| e.to_string())?;
        {
            let backup = Backup::new(&src, &mut dst).map_err(|e| e.to_string())?;
            backup.run_to_completion(100, Duration::from_millis(50), None)
                .map_err(|e| e.to_string())?;
        }
        let integrity: String = dst.query_row("PRAGMA integrity_check", [], |r| r.get(0))
            .map_err(|e| e.to_string())?;
        if integrity != "ok" { return Err(format!("SQLite-integritet: {integrity}")); }
        drop(dst);
        drop(src);
        std::fs::rename(&tmp, &target).map_err(|e| e.to_string())?;
        Ok(())
    })();
    if result.is_err() { let _ = std::fs::remove_file(&tmp); }
    result?;
    for old in copies(dir)?.into_iter().skip(KEEP) {
        if let Err(e) = std::fs::remove_file(&old) { eprintln!("Kornrom backup: kunne ikke rydde {}: {e}", old.display()); }
    }
    Ok(format!("Backup opprettet: {}", target.display()))
}

pub fn spawn(source: PathBuf, backup_dir: PathBuf) {
    let _ = std::thread::Builder::new().name("kornrom-catalog-backup".into())
        .spawn(move || match run(&source, &backup_dir) {
            Ok(msg) => println!("Kornrom backup: {msg}"),
            Err(err) => eprintln!("Kornrom backup: {err}"),
        });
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
        assert!(run(&source,&dest).unwrap().contains("opprettet"));
        assert!(run(&source,&dest).unwrap().contains("hoppet over"));
        let saved = copies(&dest).unwrap();
        assert_eq!(saved.len(),1);
        let check = Connection::open(&saved[0]).unwrap();
        assert_eq!(check.query_row("SELECT id FROM example", [], |r|r.get::<_,i64>(0)).unwrap(),42);
        drop(check);
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
'''
a=a.replace('            app.manage(state);','''            app.manage(state);
            // Backup runs after the catalog is initialized, without blocking startup.
            let source = app.path().app_data_dir()?.join("katalog.sqlite");
            let backups = app.path().document_dir()?.join("Kornrom-backup").join("automatisk");
            library::auto_backup::spawn(source, backups);''',1)
if 'pub mod auto_backup;' not in b:b='pub mod auto_backup;\n'+b
for p in [lib,module]:
 bk=p.with_name(p.name+'.for-v47e2')
 if not bk.exists():shutil.copy2(p,bk)
lib.write_text(a,encoding='utf-8');module.write_text(b,encoding='utf-8');backup.write_text(code,encoding='utf-8')
print('Integrert Rust-katalogbackup ved oppstart i bakgrunnstrad')
