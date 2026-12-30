//! Lager forhåndsvisninger med minnecache og «én om gangen per bilde»:
//! ber visningen om et bilde som allerede lages (f.eks. av forhåndslasting), venter den på
//! samme resultat i stedet for å dekode én gang til. Tidsbruken skrives til terminalen.

use std::collections::VecDeque;
use std::panic::{catch_unwind, AssertUnwindSafe};
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex, MutexGuard};
use std::time::Instant;

use super::preview::{downscale, encode_rgba16f, PreviewKey, FLAG_RAW};
use crate::decode::{self, DecodeHints};
use crate::formats::FileKind;

/// Maks antall bufrede forhåndsvisninger.
// NEGATIVLAB8K-PREFETCH2: current + 2 ahead + 2 back + slack. About 42 MB each at 2800 px (~300 MB).
const CACHE_ENTRIES: usize = 7;
/// Maks samlet minnebudsjett for forhåndsvisningscachen (320 MiB), slik at 4K-zoom
/// (~90 MB hver) ikke presser RSS forbi ~750 MB. Minst én entry beholdes alltid.
const MAX_CACHE_BYTES: usize = 320 * 1024 * 1024;

type Shared = Arc<Vec<u8>>;
type Outcome = Result<Shared, String>;
type Slot = Arc<(Mutex<Option<Outcome>>, Condvar)>;

struct Inner {
    cache: Mutex<VecDeque<(PreviewKey, Shared)>>,
    inflight: Mutex<Vec<(PreviewKey, Slot)>>,
    max_entries: usize,
    max_bytes: usize,
}

impl Default for Inner {
    fn default() -> Self {
        Self {
            cache: Mutex::new(VecDeque::new()),
            inflight: Mutex::new(Vec::new()),
            max_entries: CACHE_ENTRIES,
            max_bytes: MAX_CACHE_BYTES,
        }
    }
}

#[derive(Clone, Default)]
pub struct PreviewLoader {
    inner: Arc<Inner>,
}

fn insert_cache(
    cache: &mut VecDeque<(PreviewKey, Shared)>,
    key: PreviewKey,
    bytes: Shared,
    max_entries: usize,
    max_bytes: usize,
) {
    cache.retain(|(k, _)| *k != key);
    cache.push_front((key, bytes));
    let entry_cap = max_entries.max(1);
    while cache.len() > entry_cap {
        cache.pop_back();
    }
    let mut total_bytes: usize = cache.iter().map(|(_, b)| b.len()).sum();
    while cache.len() > 1 && total_bytes > max_bytes {
        if let Some((_, evicted)) = cache.pop_back() {
            total_bytes = total_bytes.saturating_sub(evicted.len());
        }
    }
}

fn lock<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

enum Role {
    Builder(Slot),
    Waiter(Slot),
    Done(Shared),
}

impl PreviewLoader {
    /// Rask sjekk uten å blokkere på pågående arbeid.
    pub fn cached(&self, key: &PreviewKey) -> Option<Shared> {
        let mut cache = lock(&self.inner.cache);
        let i = cache.iter().position(|(k, _)| k == key)?;
        let entry = cache.remove(i)?;
        let bytes = Arc::clone(&entry.1);
        cache.push_front(entry);
        Some(bytes)
    }

    /// Blokkerende – kalles fra `spawn_blocking`. Henter fra cache, venter på pågående, eller lager.
    pub fn get_or_build(&self, key: PreviewKey, path: &Path, kind: FileKind) -> Outcome {
        let role = {
            let mut inflight = lock(&self.inner.inflight);
            if let Some((_, slot)) = inflight.iter().find(|(k, _)| *k == key) {
                Role::Waiter(Arc::clone(slot))
            } else if let Some(bytes) = self.cached(&key) {
                Role::Done(bytes)
            } else {
                let slot: Slot = Arc::new((Mutex::new(None), Condvar::new()));
                inflight.push((key, Arc::clone(&slot)));
                Role::Builder(slot)
            }
        };

        match role {
            Role::Done(bytes) => Ok(bytes),
            Role::Waiter(slot) => {
                let (m, cv) = &*slot;
                let mut guard = lock(m);
                loop {
                    if let Some(result) = guard.as_ref() {
                        return result.clone();
                    }
                    guard = cv.wait(guard).unwrap_or_else(|p| p.into_inner());
                }
            }
            Role::Builder(slot) => {
                let result: Outcome = catch_unwind(AssertUnwindSafe(|| build(path, kind, key.max, key.raw_highlight, key.raw_white_balance, key.raw_output_color)))
                    .unwrap_or_else(|_| Err("Intern feil under dekoding".to_string()))
                    .map(Arc::new);
                {
                    let mut inflight = lock(&self.inner.inflight);
                    if let Ok(bytes) = &result {
                        let mut cache = lock(&self.inner.cache);
                        insert_cache(
                            &mut cache,
                            key,
                            Arc::clone(bytes),
                            self.inner.max_entries,
                            self.inner.max_bytes,
                        );
                    }
                    inflight.retain(|(k, _)| *k != key);
                }
                let (m, cv) = &*slot;
                *lock(m) = Some(result.clone());
                cv.notify_all();
                result
            }
        }
    }
}

fn ms(a: Instant, b: Instant) -> u128 {
    b.duration_since(a).as_millis()
}

fn build(
    path: &Path,
    kind: FileKind,
    max: u32,
    raw_highlight: i32,
    raw_white_balance: i32,
    raw_output_color: i32,
) -> Result<Vec<u8>, String> {
    let t0 = Instant::now();
    let img = decode::decode(
        path,
        kind,
        &DecodeHints {
            target_long_side: Some(max),
            raw_highlight,
            raw_white_balance,
            raw_output_color,
        },
    )
    .map_err(|e| format!("Kunne ikke åpne {}: {e}", path.display()))?;
    let (sw, sh) = (img.width, img.height);
    let t1 = Instant::now();
    let small = downscale(img, max).map_err(|e| e.to_string())?;
    let t2 = Instant::now();
    let flags = if kind == FileKind::Raw { FLAG_RAW } else { 0 };
    let bytes = encode_rgba16f(&small, flags);
    let t3 = Instant::now();
    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    println!(
        "Kornrom: {name}: dekoding {} ms ({sw}×{sh}), skalering {} ms, f16 {} ms → {}×{} (totalt {} ms)",
        ms(t0, t1),
        ms(t1, t2),
        ms(t2, t3),
        small.width,
        small.height,
        ms(t0, t3)
    );
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn png(dir: &Path, name: &str) -> std::path::PathBuf {
        let p = dir.join(name);
        image::RgbImage::from_pixel(64, 32, image::Rgb([90, 120, 200])).save(&p).expect("png");
        p
    }

    #[test]
    fn builds_once_for_concurrent_requests() {
        let dir = std::env::temp_dir().join(format!("kornrom-loader-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("tmp");
        let path = png(&dir, "a.png");
        let loader = PreviewLoader::default();
        let key = PreviewKey { file_id: 1, size: 1, mtime: 1, max: 2560, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 };

        let results: Vec<Outcome> = std::thread::scope(|s| {
            let handles: Vec<_> = (0..4).map(|_| s.spawn(|| loader.get_or_build(key, &path, FileKind::Raster))).collect();
            handles.into_iter().map(|h| h.join().expect("tråd")).collect()
        });
        let first = results[0].as_ref().expect("ok");
        for r in &results {
            assert!(Arc::ptr_eq(first, r.as_ref().expect("ok")), "alle skal få samme buffer");
        }
        assert_eq!(&first[0..4], b"KRP1");
        assert!(loader.cached(&key).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn errors_are_not_cached() {
        let loader = PreviewLoader::default();
        let key = PreviewKey { file_id: 2, size: 1, mtime: 1, max: 2560, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 };
        assert!(loader.get_or_build(key, Path::new("finnes/ikke.png"), FileKind::Raster).is_err());
        assert!(loader.cached(&key).is_none());
    }

    #[test]
    fn cache_is_bounded() {
        let dir = std::env::temp_dir().join(format!("kornrom-loader-b-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("tmp");
        let path = png(&dir, "b.png");
        let loader = PreviewLoader::default();
        let built = AtomicUsize::new(0);
        for id in 0..8 {
            let key = PreviewKey { file_id: id, size: 1, mtime: 1, max: 256, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 };
            loader.get_or_build(key, &path, FileKind::Raster).expect("ok");
            built.fetch_add(1, Ordering::Relaxed);
        }
        assert!(loader.cached(&PreviewKey { file_id: 0, size: 1, mtime: 1, max: 256, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 }).is_none());
        assert!(loader.cached(&PreviewKey { file_id: 7, size: 1, mtime: 1, max: 256, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 }).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn cache_evicts_by_byte_budget() {
        let dir = std::env::temp_dir().join(format!("kornrom-loader-bytes-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("tmp");
        let path = png(&dir, "c.png");
        // 64x32 RGBA16F KRP1 entry = 16 + 64*32*8 = 16_400 bytes.
        // Budget 35_000 bytes holds 2 entries (32_800), evicts oldest on 3rd (49_200 > 35_000).
        let loader = PreviewLoader {
            inner: Arc::new(Inner {
                max_entries: CACHE_ENTRIES,
                max_bytes: 35_000,
                ..Inner::default()
            }),
        };
        let key = |file_id| PreviewKey { file_id, size: 1, mtime: 1, max: 256, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 };
        let b0 = loader.get_or_build(key(0), &path, FileKind::Raster).expect("ok");
        assert_eq!(b0.len(), 16_400);
        loader.get_or_build(key(1), &path, FileKind::Raster).expect("ok");
        // Cache now holds [key(1), key(0)] (32_800 <= 35_000). Inserting key(2) evicts LRU key(0).
        loader.get_or_build(key(2), &path, FileKind::Raster).expect("ok");
        assert!(loader.cached(&key(0)).is_none(), "eldste skal kastes når bytebudsjettet overskrides");
        assert!(loader.cached(&key(1)).is_some());
        assert!(loader.cached(&key(2)).is_some());

        // Even if budget is smaller than a single entry, at least 1 entry stays cached.
        let tiny_loader = PreviewLoader {
            inner: Arc::new(Inner {
                max_entries: CACHE_ENTRIES,
                max_bytes: 1_024,
                ..Inner::default()
            }),
        };
        tiny_loader.get_or_build(key(10), &path, FileKind::Raster).expect("ok");
        assert!(tiny_loader.cached(&key(10)).is_some(), "minst én entry skal beholdes selv over budsjett");
        tiny_loader.get_or_build(key(11), &path, FileKind::Raster).expect("ok");
        assert!(tiny_loader.cached(&key(10)).is_none());
        assert!(tiny_loader.cached(&key(11)).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn loader_isolates_srgb_and_rec2020_keys() {
        let dir = std::env::temp_dir().join(format!("kornrom-loader-oc-{}", std::process::id()));
        std::fs::create_dir_all(&dir).expect("tmp");
        let path = png(&dir, "oc.png");
        let loader = PreviewLoader::default();
        let srgb_key = PreviewKey { file_id: 99, size: 1, mtime: 1, max: 256, raw_highlight: 0, raw_white_balance: 0, raw_output_color: 0 };
        let rec2020_key = PreviewKey { raw_output_color: 1, ..srgb_key };

        let buf_srgb = loader.get_or_build(srgb_key, &path, FileKind::Raster).expect("srgb");
        assert!(loader.cached(&srgb_key).is_some());
        assert!(loader.cached(&rec2020_key).is_none(), "Rec2020 must not hit Srgb cache entry");

        let buf_rec2020 = loader.get_or_build(rec2020_key, &path, FileKind::Raster).expect("rec2020");
        assert!(!Arc::ptr_eq(&buf_srgb, &buf_rec2020));
        assert!(loader.cached(&srgb_key).is_some());
        assert!(loader.cached(&rec2020_key).is_some());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
