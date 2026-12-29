//! Crash-safe, symlink-resistant atomic file writes (`SEC-02`, `REL-07`, `REL-08`).
//!
//! Every temporary file is opened exclusively via `OpenOptions::create_new(true)` (`O_CREAT | O_EXCL`
//! on Unix, `CREATE_NEW` on Windows) with a unique `pid + nanos + seq` nonce and bounded retry on
//! `ErrorKind::AlreadyExists`, flushed with `sync_all()`, atomically renamed into place (with
//! bounded Windows sharing-violation retry), followed by parent-directory metadata sync on Unix.

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

static TEMP_SEQ: AtomicU64 = AtomicU64::new(0);
const MAX_TEMP_ATTEMPTS: usize = 64;

fn next_nonce() -> String {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    let seq = TEMP_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{pid}-{nanos}-{seq}")
}

fn open_exclusive(path: &Path, unix_mode: Option<u32>) -> io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    if let Some(mode) = unix_mode {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(mode);
    }
    #[cfg(not(unix))]
    let _ = unix_mode;

    let file = opts.open(path)?;

    #[cfg(unix)]
    if let Some(mode) = unix_mode {
        use std::os::unix::fs::PermissionsExt;
        if let Err(err) = file.set_permissions(fs::Permissions::from_mode(mode)) {
            drop(file);
            let _ = fs::remove_file(path);
            return Err(err);
        }
    }
    Ok(file)
}

fn create_unique_temp_with<F>(
    dir: &Path,
    prefix: &str,
    unix_mode: Option<u32>,
    mut nonce_fn: F,
) -> io::Result<(File, PathBuf)>
where
    F: FnMut() -> String,
{
    let clean_prefix = if prefix.is_empty() { ".tmp" } else { prefix };
    let mut last_err = None;
    for _ in 0..MAX_TEMP_ATTEMPTS {
        let nonce = nonce_fn();
        let candidate = dir.join(format!("{clean_prefix}.tmp-{nonce}"));
        match open_exclusive(&candidate, unix_mode) {
            Ok(file) => return Ok((file, candidate)),
            Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
                last_err = Some(err);
            }
            Err(err) => return Err(err),
        }
    }
    Err(last_err.unwrap_or_else(|| {
        io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Kunne ikke opprette unik midlertidig fil etter gjentatte forsøk",
        )
    }))
}

/// Exclusively creates a unique temporary file in `dir` named `<prefix>.tmp-<pid>-<nanos>-<seq>`.
/// Never follows pre-planted symlinks and retries automatically if a stale `.tmp` collides.
pub fn create_unique_temp(
    dir: &Path,
    prefix: &str,
    unix_mode: Option<u32>,
) -> io::Result<(File, PathBuf)> {
    create_unique_temp_with(dir, prefix, unix_mode, next_nonce)
}

/// Flushes parent directory metadata so file renames/creations are crash-durable on POSIX.
/// Shares the exact POSIX `fsync(parent_dir)` semantics used by `library::backup_restore`.
pub fn sync_parent_dir(path: &Path) -> io::Result<()> {
    #[cfg(unix)]
    {
        let parent = match path.parent() {
            Some(p) if !p.as_os_str().is_empty() => p,
            _ => Path::new("."),
        };
        let dir = File::open(parent)?;
        dir.sync_all()?;
    }
    #[cfg(not(unix))]
    {
        let _ = path;
    }
    Ok(())
}

fn target_dir_and_hidden_prefix(target: &Path) -> io::Result<(&Path, String)> {
    let file_name = target
        .file_name()
        .and_then(|n| n.to_str().map(str::to_owned).or_else(|| Some(n.to_string_lossy().into_owned())))
        .filter(|n| !n.is_empty())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidInput, "Målsti mangler filnavn"))?;
    let dir = match target.parent() {
        Some(p) if !p.as_os_str().is_empty() => p,
        _ => Path::new("."),
    };
    let prefix = if file_name.starts_with('.') {
        file_name
    } else {
        format!(".{file_name}")
    };
    Ok((dir, prefix))
}

fn rename_with_retry(from: &Path, to: &Path) -> io::Result<()> {
    #[cfg(windows)]
    {
        const BACKOFF_MS: [u64; 5] = [10, 20, 40, 80, 120];
        let mut attempt = 0usize;
        loop {
            match fs::rename(from, to) {
                Ok(()) => return Ok(()),
                Err(err) => {
                    let is_transient = err.kind() == io::ErrorKind::PermissionDenied
                        || matches!(err.raw_os_error(), Some(5 | 32));
                    if !is_transient || attempt >= BACKOFF_MS.len() {
                        return Err(err);
                    }
                    std::thread::sleep(std::time::Duration::from_millis(BACKOFF_MS[attempt]));
                    attempt += 1;
                }
            }
        }
    }
    #[cfg(not(windows))]
    {
        fs::rename(from, to)
    }
}

/// Atomically writes `bytes` to `target`, replacing any existing regular file at `target`.
/// Guarantees temp-file cleanup on any write, sync, or rename error.
pub fn write_atomic(target: &Path, bytes: &[u8], unix_mode: Option<u32>) -> io::Result<()> {
    let (dir, prefix) = target_dir_and_hidden_prefix(target)?;
    let (mut file, tmp_path) = create_unique_temp(dir, &prefix, unix_mode)?;

    let write_res = (|| -> io::Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    drop(file);

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    if let Err(err) = rename_with_retry(&tmp_path, target) {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    let _ = sync_parent_dir(target);
    Ok(())
}

/// Atomically writes `bytes` to `target` ONLY if `target` does not already exist.
/// Returns `ErrorKind::AlreadyExists` without overwriting `target` if it exists (including symlinks).
pub fn write_atomic_new(target: &Path, bytes: &[u8], unix_mode: Option<u32>) -> io::Result<()> {
    if fs::symlink_metadata(target).is_ok() {
        return Err(io::Error::new(
            io::ErrorKind::AlreadyExists,
            "Målfilen finnes allerede",
        ));
    }
    let (dir, prefix) = target_dir_and_hidden_prefix(target)?;
    let (mut file, tmp_path) = create_unique_temp(dir, &prefix, unix_mode)?;

    let write_res = (|| -> io::Result<()> {
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    drop(file);

    if let Err(err) = write_res {
        let _ = fs::remove_file(&tmp_path);
        return Err(err);
    }

    match fs::hard_link(&tmp_path, target) {
        Ok(()) => {
            let _ = fs::remove_file(&tmp_path);
            let _ = sync_parent_dir(target);
            Ok(())
        }
        Err(err) if err.kind() == io::ErrorKind::AlreadyExists => {
            let _ = fs::remove_file(&tmp_path);
            Err(err)
        }
        Err(_) => {
            // Fallback for filesystems that disallow hard links (e.g. FAT32/exFAT).
            if fs::symlink_metadata(target).is_ok() {
                let _ = fs::remove_file(&tmp_path);
                return Err(io::Error::new(
                    io::ErrorKind::AlreadyExists,
                    "Målfilen finnes allerede",
                ));
            }
            if let Err(rename_err) = rename_with_retry(&tmp_path, target) {
                let _ = fs::remove_file(&tmp_path);
                return Err(rename_err);
            }
            let _ = sync_parent_dir(target);
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn test_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("kr-fs-atomic-{label}-{}", next_nonce()));
        fs::create_dir_all(&dir).expect("create test dir");
        dir
    }

    fn count_tmp_files(dir: &Path) -> usize {
        fs::read_dir(dir)
            .expect("read_dir")
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp-"))
            .count()
    }

    #[test]
    fn normal_create_overwrite_and_write_atomic_new() {
        let dir = test_dir("overwrite");
        let target = dir.join("config.json");

        write_atomic(&target, b"first", None).expect("initial write");
        assert_eq!(fs::read(&target).unwrap(), b"first");
        assert_eq!(count_tmp_files(&dir), 0);

        write_atomic(&target, b"second-payload", None).expect("overwrite");
        assert_eq!(fs::read(&target).unwrap(), b"second-payload");
        assert_eq!(count_tmp_files(&dir), 0);

        // write_atomic_new refuses to overwrite existing target and leaves zero .tmp files.
        let err = write_atomic_new(&target, b"clobber", None).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::AlreadyExists);
        assert_eq!(fs::read(&target).unwrap(), b"second-payload");
        assert_eq!(count_tmp_files(&dir), 0);

        let fresh = dir.join("fresh.cube");
        write_atomic_new(&fresh, b"lut-data", None).expect("write_atomic_new fresh");
        assert_eq!(fs::read(&fresh).unwrap(), b"lut-data");
        assert_eq!(count_tmp_files(&dir), 0);

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn survives_pre_existing_tmp_collisions() {
        let dir = test_dir("collision");
        let pid = std::process::id();
        // Pre-plant legacy predictable .tmp paths AND deterministic colliding nonces.
        fs::write(dir.join(".item.json.tmp-fixed-0"), b"stale0").unwrap();
        fs::write(dir.join(".item.json.tmp-fixed-1"), b"stale1").unwrap();
        fs::write(dir.join(format!(".item.json.tmp-{pid}-0")), b"legacy-stale").unwrap();

        let mut step = 0usize;
        let (mut f, created_path) = create_unique_temp_with(&dir, ".item.json", None, || {
            let n = format!("fixed-{step}");
            step += 1;
            n
        })
        .expect("should retry past colliding .tmp nonces");
        f.write_all(b"winner").unwrap();
        drop(f);

        assert_eq!(step, 3, "expected 2 collisions before succeeding on fixed-2");
        assert!(created_path.ends_with(".item.json.tmp-fixed-2"));
        assert_eq!(fs::read(&created_path).unwrap(), b"winner");
        // Pre-existing stale files were not overwritten during collision retry.
        assert_eq!(fs::read(dir.join(".item.json.tmp-fixed-0")).unwrap(), b"stale0");
        assert_eq!(fs::read(dir.join(".item.json.tmp-fixed-1")).unwrap(), b"stale1");

        let target = dir.join("item.json");
        write_atomic(&target, b"clean-atomic", None).expect("write_atomic succeeds");
        assert_eq!(fs::read(&target).unwrap(), b"clean-atomic");

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn refuses_pre_planted_symlinks_without_touching_target() {
        use std::os::unix::fs::symlink;

        let dir = test_dir("symlink");
        let victim = dir.join("victim.txt");
        fs::write(&victim, b"precious-user-data").unwrap();

        // 1. Pre-plant live AND dangling symlinks on exact colliding candidate temp paths.
        symlink(&victim, dir.join(".sec.json.tmp-atk-0")).unwrap();
        symlink(dir.join("nonexistent-target"), dir.join(".sec.json.tmp-atk-1")).unwrap();

        // Direct open_exclusive on a symlink (live or dangling) MUST fail with AlreadyExists.
        assert_eq!(
            open_exclusive(&dir.join(".sec.json.tmp-atk-0"), Some(0o600)).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(
            open_exclusive(&dir.join(".sec.json.tmp-atk-1"), Some(0o600)).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );

        // create_unique_temp_with skips pre-planted symlinks safely and leaves victim untouched.
        let mut idx = 0usize;
        let (mut f, chosen) = create_unique_temp_with(&dir, ".sec.json", Some(0o600), || {
            let s = format!("atk-{idx}");
            idx += 1;
            s
        })
        .expect("skips pre-planted symlinks");
        f.write_all(b"safe").unwrap();
        drop(f);
        assert!(chosen.ends_with(".sec.json.tmp-atk-2"));
        assert_eq!(fs::read(&victim).unwrap(), b"precious-user-data");
        fs::remove_file(&chosen).unwrap();

        // 2. Also pre-plant legacy predictable .tmp names and verify write_atomic + write_atomic_new.
        let pid = std::process::id();
        symlink(&victim, dir.join("config.json.tmp")).unwrap();
        symlink(&victim, dir.join(format!("config.json.tmp-{pid}"))).unwrap();
        symlink(&victim, dir.join(format!(".config.json.tmp-{pid}-0"))).unwrap();

        let target = dir.join("config.json");
        write_atomic(&target, b"{\"ok\":true}", Some(0o600)).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"{\"ok\":true}");
        assert_eq!(fs::read(&victim).unwrap(), b"precious-user-data");

        // write_atomic_new refuses if target itself is a pre-planted symlink.
        let sym_target = dir.join("planted.cube");
        symlink(&victim, &sym_target).unwrap();
        assert_eq!(
            write_atomic_new(&sym_target, b"evil", None).unwrap_err().kind(),
            io::ErrorKind::AlreadyExists
        );
        assert_eq!(fs::read(&victim).unwrap(), b"precious-user-data");

        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn enforces_unix_0o600_mode_even_when_replacing_permissive_file() {
        use std::os::unix::fs::PermissionsExt;

        let dir = test_dir("mode600");
        let target = dir.join("config.json");

        // Start with an overly permissive 0o644 file on disk.
        fs::write(&target, b"old").unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o644)).unwrap();
        assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o644);

        write_atomic(&target, b"{\"secret\":\"masked\"}", Some(0o600)).unwrap();
        let mode = fs::metadata(&target).unwrap().permissions().mode() & 0o777;
        assert_eq!(mode, 0o600, "expected mode 0o600, got {mode:04o}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn leaves_no_leftover_tmp_on_failure() {
        let dir = test_dir("cleanup");
        // Renaming a regular temp file over an existing directory fails deterministically after write+sync.
        let target_is_dir = dir.join("occupied_by_dir");
        fs::create_dir_all(&target_is_dir).unwrap();

        let res = write_atomic(&target_is_dir, b"should-clean-up", None);
        assert!(res.is_err(), "expected failure when target is a directory");
        assert_eq!(count_tmp_files(&dir), 0, "temporary file must be removed on failure");

        let _ = fs::remove_dir_all(&dir);
    }
}
