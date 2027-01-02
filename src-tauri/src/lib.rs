use serde::{Deserialize, Serialize};
use tauri::Manager;

pub mod app_config;
pub mod fs_atomic;
pub mod net;
pub mod decode;
pub mod contact_sheet;
pub mod develop;
pub mod edited_thumbs;
pub mod export;
pub mod formats;
pub mod heif;
pub mod library;
pub mod lightroom;
pub mod lightroom_lrcat;
pub mod organize;
pub mod film_rolls;
pub mod virtual_copies;
pub mod search;
pub mod marks;
pub mod photo_import;
pub mod ui23_metadata;
pub mod xmp_sync;
pub mod dam;
pub mod presets;
pub mod raw;
pub mod print_pdf;
pub mod print_photo;
pub mod qr_code;
pub mod second_screen;
pub mod thumbs;
pub mod timeutil;
pub mod update_check;
pub mod telemetry;
pub mod lensfun;
pub mod map_geo;
pub mod map_gpx;
pub mod faces;
pub mod faces_ai;
pub mod faces_onnx;
pub mod seg_onnx;
pub mod ort_ai;
pub mod layout_store;
pub mod culling;
pub mod film_edge;

/// Enkel info om appen – brukes som røyktest for IPC.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AppInfo {
    name: &'static str,
    version: &'static str,
    build_sha: &'static str,
    build_date: &'static str,
    os: &'static str,
    arch: &'static str,
    libraw: String,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: "SKIMRE",
        version: env!("CARGO_PKG_VERSION"),
        build_sha: env!("SKIMRE_BUILD_SHA"),
        build_date: env!("SKIMRE_BUILD_DATE"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        libraw: {
            let n = raw::libraw_threads();
            format!("{} · {} {}", raw::libraw_version(), n, if n == 1 { "tråd" } else { "tråder" })
        },
    }
}

// Diagnostic log is only written in debug builds to avoid predictable shared /tmp files in release.
#[cfg(debug_assertions)]
fn e7_shutdown_diagnostic(message: &str) {
    use std::io::Write;
    let path = std::env::temp_dir().join(format!("kornrom-e7-shutdown-{}.log", std::process::id()));
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).append(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.mode(0o600);
    }
    if let Ok(mut file) = opts.open(path) {
        let _ = writeln!(file, "{:?} pid={} {}", std::time::SystemTime::now(), std::process::id(), message);
    }
}

#[cfg(not(debug_assertions))]
fn e7_shutdown_diagnostic(_message: &str) {}

/// Blocks native GTK/WebKitGTK touchpad pinch-to-zoom from scaling the entire UI on Linux,
/// locks zoom_level to 1.0, and forwards relative pinch factor to the active photo canvas.
#[cfg(target_os = "linux")]
fn install_linux_pinch_guard(app: &tauri::AppHandle) {
    use gtk::prelude::WidgetExt;
    use webkit2gtk::WebViewExt;
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.with_webview(|wv| {
            let inner = wv.inner();
            inner.set_zoom_level(1.0);
            inner.connect_zoom_level_notify(|view| {
                if (view.zoom_level() - 1.0).abs() > 0.001 {
                    view.set_zoom_level(1.0);
                }
            });
            let last_scale = std::rc::Rc::new(std::cell::Cell::new(1.0_f64));
            let last_clone = last_scale.clone();
            inner.connect_event(move |view, ev| {
                if ev.event_type() == gtk::gdk::EventType::TouchpadPinch {
                    if let Some(pinch) = ev.downcast_ref::<gtk::gdk::EventTouchpadPinch>() {
                        match pinch.as_ref().phase {
                            0 => last_clone.set(1.0), // BEGIN
                            1 => {
                                // UPDATE: compute incremental ratio
                                let scale = pinch.scale();
                                let prev = last_clone.get();
                                if scale.is_finite() && prev.is_finite() && scale > 0.0 && prev > 0.0 {
                                    let ratio = (scale / prev).clamp(0.7, 1.4);
                                    last_clone.set(scale);
                                    if ratio.is_finite() && (ratio - 1.0).abs() > 0.001 {
                                        let js = format!(
                                            "window.dispatchEvent(new CustomEvent('kornrom:pinch-zoom', {{ detail: {{ factor: {ratio:.5} }} }}));"
                                        );
                                        view.evaluate_javascript(&js, None, None, None::<&gtk::gio::Cancellable>, |_| {});
                                    }
                                }
                            }
                            _ => last_clone.set(1.0),
                        }
                    }
                    return gtk::glib::Propagation::Stop;
                }
                gtk::glib::Propagation::Proceed
            });
        });
    }
}
const DEMO_NEGATIVE_BYTES: &[u8] = include_bytes!("../assets/demo-akerselva-negative.jpg");

#[derive(Default)]
struct ExternalNegativeState {
    pending: std::sync::Mutex<Option<String>>,
    allowed: std::sync::Mutex<Option<String>>,
}

fn parse_open_negative_arg<I: IntoIterator<Item = String>>(args: I) -> Option<String> {
    let list: Vec<String> = args.into_iter().skip(1).collect();
    let mut i = 0;
    while i < list.len() {
        let cur = &list[i];
        if cur == "--open-negative" {
            if let Some(next) = list.get(i + 1) {
                if !next.trim().is_empty() {
                    return Some(next.clone());
                }
            }
            i += 2;
            continue;
        }
        if let Some(rest) = cur.strip_prefix("--open-negative=") {
            if !rest.trim().is_empty() {
                return Some(rest.to_string());
            }
        } else if !cur.starts_with('-') {
            let p = std::path::Path::new(cur);
            if p.is_file() {
                return Some(cur.clone());
            }
        }
        i += 1;
    }
    None
}

#[tauri::command]
fn load_demo_negative() -> tauri::ipc::Response {
    tauri::ipc::Response::new(DEMO_NEGATIVE_BYTES.to_vec())
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestSampleMeta {
    pub id: String,
    pub category: String,
    pub recommended_mode: String,
    pub file: String,
    pub title_nb: String,
    pub title_en: String,
    pub process: String,
    pub author: String,
    pub license: String,
    pub source_url: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
}

fn is_valid_test_sample_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 64
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_')
}

fn resolve_test_samples_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join("assets").join("test-samples");
        if bundled.join("manifest.json").is_file() {
            return Ok(bundled);
        }
    }
    let dev = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("assets")
        .join("test-samples");
    if dev.join("manifest.json").is_file() {
        return Ok(dev);
    }
    Err("Test samples directory not found.".to_string())
}

fn load_test_sample_manifest_from_dir(dir: &std::path::Path) -> Result<Vec<TestSampleMeta>, String> {
    let manifest_path = dir.join("manifest.json");
    let raw = std::fs::read_to_string(&manifest_path)
        .map_err(|e| format!("Failed to read test samples manifest: {e}"))?;
    serde_json::from_str::<Vec<TestSampleMeta>>(&raw)
        .map_err(|e| format!("Invalid test samples manifest: {e}"))
}

fn read_test_sample_bytes_from_dir(dir: &std::path::Path, id: &str) -> Result<Vec<u8>, String> {
    if !is_valid_test_sample_id(id) {
        return Err("Invalid test sample id.".to_string());
    }
    let entries = load_test_sample_manifest_from_dir(dir)?;
    let entry = entries
        .into_iter()
        .find(|item| item.id == id)
        .ok_or_else(|| format!("Unknown test sample id: {id}"))?;
    if entry.file.is_empty()
        || entry.file.contains('/')
        || entry.file.contains('\\')
        || entry.file.contains("..")
    {
        return Err("Invalid test sample file entry.".to_string());
    }
    std::fs::read(dir.join(&entry.file))
        .map_err(|e| format!("Could not read test sample file: {e}"))
}

#[tauri::command]
fn list_bundled_test_samples(app: tauri::AppHandle) -> Result<Vec<TestSampleMeta>, String> {
    let dir = resolve_test_samples_dir(&app)?;
    load_test_sample_manifest_from_dir(&dir)
}

#[tauri::command]
fn load_bundled_test_sample(app: tauri::AppHandle, id: String) -> Result<tauri::ipc::Response, String> {
    let dir = resolve_test_samples_dir(&app)?;
    let bytes = read_test_sample_bytes_from_dir(&dir, &id)?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn take_pending_open_negative(state: tauri::State<'_, ExternalNegativeState>) -> Option<String> {
    state.pending.lock().ok().and_then(|mut g| g.take())
}

const MAX_EXTERNAL_NEGATIVE_BYTES: u64 = 256 * 1024 * 1024;

fn is_supported_external_negative_path(path: &std::path::Path) -> bool {
    // The external-negative flow hands bytes to the webview as a raster Blob (JPEG/PNG/WebP/TIFF),
    // so only raster image extensions are accepted here.
    formats::ext_lower(path).is_some_and(|ext| formats::RASTER_EXTENSIONS.contains(&ext.as_str()))
}

fn read_authorized_external_negative(path: &str, allowed: Option<&str>) -> Result<Vec<u8>, String> {
    if allowed != Some(path) {
        return Err("External file path was not authorized by launch arguments.".to_string());
    }
    let p = std::path::Path::new(path);
    if !is_supported_external_negative_path(p) {
        return Err("Unsupported image file extension for external negative.".to_string());
    }
    let meta = std::fs::metadata(p).map_err(|e| format!("Could not inspect file metadata: {e}"))?;
    if !meta.is_file() {
        return Err("External negative path is not a regular file.".to_string());
    }
    if meta.len() > MAX_EXTERNAL_NEGATIVE_BYTES {
        return Err(format!(
            "External negative file exceeds maximum size ({} bytes > {} bytes).",
            meta.len(),
            MAX_EXTERNAL_NEGATIVE_BYTES
        ));
    }
    use std::io::Read;
    let file = std::fs::File::open(p).map_err(|e| format!("Could not open file: {e}"))?;
    let fd_meta = file
        .metadata()
        .map_err(|e| format!("Could not inspect open file metadata: {e}"))?;
    if !fd_meta.is_file() {
        return Err("External negative path is not a regular file.".to_string());
    }
    if fd_meta.len() > MAX_EXTERNAL_NEGATIVE_BYTES {
        return Err(format!(
            "External negative file exceeds maximum size ({} bytes > {} bytes).",
            fd_meta.len(),
            MAX_EXTERNAL_NEGATIVE_BYTES
        ));
    }
    let cap = usize::try_from(fd_meta.len())
        .map_err(|_| "External negative file is too large for memory.".to_string())?;
    let mut bytes = Vec::with_capacity(cap);
    file.take(MAX_EXTERNAL_NEGATIVE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("Could not read file: {e}"))?;
    if bytes.len() as u64 > MAX_EXTERNAL_NEGATIVE_BYTES {
        return Err("External negative file grew past 256 MiB limit while reading.".to_string());
    }
    Ok(bytes)
}

#[tauri::command]
fn read_external_negative_file(
    path: String,
    state: tauri::State<'_, ExternalNegativeState>,
) -> Result<tauri::ipc::Response, String> {
    let allowed = state
        .allowed
        .lock()
        .map_err(|_| "Internal lock error".to_string())?
        .clone();
    let bytes = read_authorized_external_negative(&path, allowed.as_deref())?;
    Ok(tauri::ipc::Response::new(bytes))
}

fn checkpoint_wal_truncate(conn: &rusqlite::Connection) -> rusqlite::Result<(i64, i64, i64)> {
    conn.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |r| {
        Ok((r.get::<_, i64>(0)?, r.get::<_, i64>(1)?, r.get::<_, i64>(2)?))
    })
}

#[cfg(test)]
mod launch_tests {
    use super::*;

    #[test]
    fn parses_open_negative_flag_forms() {
        assert_eq!(
            parse_open_negative_arg(["skimre", "--open-negative", "/tmp/neg.jpg"].into_iter().map(String::from)),
            Some("/tmp/neg.jpg".to_string())
        );
        assert_eq!(
            parse_open_negative_arg(["skimre", "--open-negative=/tmp/neg.png"].into_iter().map(String::from)),
            Some("/tmp/neg.png".to_string())
        );
        assert_eq!(
            parse_open_negative_arg(["skimre", "--unrelated"].into_iter().map(String::from)),
            None
        );
    }

    #[test]
    fn wal_checkpoint_truncate_reports_busy_log_and_checkpointed() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path = std::env::temp_dir().join(format!("skimre-wal-ckpt-{}-{stamp}.sqlite", std::process::id()));
        let conn = rusqlite::Connection::open(&path).unwrap();
        let _: String = conn.query_row("PRAGMA journal_mode = WAL", [], |r| r.get(0)).unwrap();
        conn.execute_batch("CREATE TABLE t(id INTEGER); INSERT INTO t VALUES (1);").unwrap();
        let (busy, log, checkpointed) = checkpoint_wal_truncate(&conn).unwrap();
        assert_eq!(busy, 0);
        assert!(log >= 0);
        assert_eq!(checkpointed, log);
        drop(conn);
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(format!("{}-wal", path.display()));
        let _ = std::fs::remove_file(format!("{}-shm", path.display()));
    }

    #[test]
    fn bundled_test_samples_manifest_and_reader_validate_ids() {
        let dir = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("assets")
            .join("test-samples");
        let list = load_test_sample_manifest_from_dir(&dir).unwrap();
        assert_eq!(list.len(), 24);
        assert!(read_test_sample_bytes_from_dir(&dir, "../Cargo.toml").is_err());
        assert!(read_test_sample_bytes_from_dir(&dir, "nonexistent_id").is_err());
        let first = read_test_sample_bytes_from_dir(&dir, &list[0].id).unwrap();
        assert!(!first.is_empty());
    }

    #[test]
    fn external_negative_enforces_auth_extension_and_size_cap() {
        let stamp = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!("skimre-ext-neg-{}-{stamp}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();

        let ok_img = dir.join("scan.tif");
        std::fs::write(&ok_img, b"II*\0fake-tiff").unwrap();
        let ok_str = ok_img.to_string_lossy().into_owned();

        // Unauthorized path is rejected.
        assert!(read_authorized_external_negative(&ok_str, None).is_err());
        assert!(read_authorized_external_negative(&ok_str, Some("/tmp/other.tif")).is_err());

        // Authorized supported image within cap succeeds.
        assert_eq!(
            read_authorized_external_negative(&ok_str, Some(&ok_str)).unwrap(),
            b"II*\0fake-tiff"
        );

        // Unsupported extensions (and extensionless paths) are rejected even if authorized.
        for bad_name in ["secret.txt", "katalog.sqlite", "config.json", "passwd", "raw.CR3"] {
            let bad = dir.join(bad_name);
            std::fs::write(&bad, b"secret").unwrap();
            let bad_str = bad.to_string_lossy().into_owned();
            let err = read_authorized_external_negative(&bad_str, Some(&bad_str)).unwrap_err();
            assert!(err.contains("extension"), "expected extension rejection for {bad_name}, got {err}");
        }

        // Directory with an image-looking suffix is rejected.
        let fake_dir = dir.join("folder.jpg");
        std::fs::create_dir_all(&fake_dir).unwrap();
        let fake_dir_str = fake_dir.to_string_lossy().into_owned();
        assert!(read_authorized_external_negative(&fake_dir_str, Some(&fake_dir_str)).is_err());

        // Sparse file > 256 MiB is rejected by metadata check before reading into memory.
        let huge = dir.join("oversized.png");
        let f = std::fs::File::create(&huge).unwrap();
        f.set_len(MAX_EXTERNAL_NEGATIVE_BYTES + 1).unwrap();
        drop(f);
        let huge_str = huge.to_string_lossy().into_owned();
        let err = read_authorized_external_negative(&huge_str, Some(&huge_str)).unwrap_err();
        assert!(err.contains("maximum size"), "expected size cap error, got {err}");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let initial_negative = parse_open_negative_arg(std::env::args());
    let ext_neg_state = ExternalNegativeState {
        pending: std::sync::Mutex::new(initial_negative.clone()),
        allowed: std::sync::Mutex::new(initial_negative),
    };
    let result = tauri::Builder::default()
        .manage(ext_neg_state)
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            // v4.7E-7-4: check and prepare queued restore before the catalog is opened.
            let restore_data_dir = app.path().app_data_dir()?;
            let default_doc_dir = app.path().document_dir()?;
            let backups = app_config::resolve_backup_dir_from(&restore_data_dir, &default_doc_dir);
            let backup_keep = app_config::load_from_dir(&restore_data_dir).auto_backup_keep;
            let restore_decision = library::startup_restore::run_on_startup_in(&restore_data_dir, &backups);
            if let library::startup_restore::StartupDecision::ManualReview(ref reason) = restore_decision {
                eprintln!(
                    "[kornrom] ADVARSEL: gjenoppretting krever manuell kontroll ved oppstart: {reason}"
                );
                match library::startup_restore::recover_missing_active_on_manual_review(&restore_data_dir) {
                    Ok(true) => {
                        eprintln!(
                            "[kornrom] Gjenopprettet manglende katalog.sqlite fra katalog-restore-moved.sqlite (forensisk kopi beholdt)"
                        );
                    }
                    Ok(false) => {}
                    Err(err) => {
                        eprintln!(
                            "[kornrom] KRITISK: kunne ikke gjenopprette manglende katalog.sqlite etter avbrutt bytte: {err}"
                        );
                        return Err(std::io::Error::other(format!(
                            "Avbrutt katalogbytte krever manuell kontroll og kunne ikke gjenopprettes automatisk: {err}"
                        ))
                        .into());
                    }
                }
            }
            eprintln!("[kornrom] E7 P2 restore diagnostic: {}", library::startup_restore::diagnose_after_startup(&restore_data_dir));
            let state = library::LibraryState::init(app.handle())?;
            app.manage(state);
            // Backup runs after the catalog is initialized, without blocking startup.
            let source = crate::dam::active_catalog_path(&app.path().app_data_dir()?);
            app.manage(library::auto_backup::spawn_with_keep(source, backups, backup_keep)?);
            app.manage(develop::loader::PreviewLoader::default());
            app.manage(second_screen::SecondScreenState::default());
            app.manage(dam::HotFolderState::default());
            app.manage(library::watch::spawn_monitor(app.handle().clone())?);
            #[cfg(target_os = "linux")]
            install_linux_pinch_guard(app.handle());
            Ok(())
        })
        .on_window_event(|window, event| match event {
            tauri::WindowEvent::Destroyed if window.label() == second_screen::SECONDARY_LABEL => {
                let app = window.app_handle();
                if let Some(state) = app.try_state::<second_screen::SecondScreenState>() {
                    state.mark_closed(app);
                }
            }
            tauri::WindowEvent::CloseRequested { .. } if window.label() == "main" => {
                if let Some(sec) = window.app_handle().get_webview_window(second_screen::SECONDARY_LABEL) {
                    let _ = sec.close();
                }
            }
            _ => {}
        })
        .register_asynchronous_uri_scheme_protocol("thumb", |ctx, request, responder| {
            thumbs::protocol::handle(ctx.app_handle(), request, responder);
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            load_demo_negative,
            list_bundled_test_samples,
            load_bundled_test_sample,
            take_pending_open_negative,
            read_external_negative_file,
            print_pdf::export_print_layout_pdf,
            print_pdf::print_layout_direct,
            print_pdf::layout_pdf_with_pixels,
            xmp_sync::export_xmp_sidecars,
            xmp_sync::import_xmp_sidecars,
            xmp_sync::batch_save_metadata,
            dam::batch_rename_files,
            dam::find_duplicates,
            dam::export_as_catalog,
            dam::list_catalogs,
            dam::create_catalog,
            dam::switch_catalog,
            dam::start_hot_folder,
            dam::stop_hot_folder,
            dam::hot_folder_status,
            dam::sync_offline_sidecars,
            dam::scan_videos,
            dam::list_videos,
            dam::set_video_meta,
            dam::read_video_bytes,
            dam::open_video_external,
            dam::write_web_gallery,
            dam::prepare_gallery_dir,
            dam::list_gallery_images,
            dam::book_export_prepare,
            dam::book_export_finalize,
            print_photo::list_printers,
            print_photo::print_photo_direct,
            print_pdf::save_layout_project,
            print_pdf::load_layout_project,
            library::commands::open_feedback_mailto,
            library::commands::open_feedback_github_issue,
            update_check::check_for_updates,
            update_check::open_release_url,
            update_check::open_docs_url,
            update_check::get_release_downloads,
            telemetry::send_anonymous_ping,
            telemetry::maybe_send_daily_ping,
            telemetry::get_usage_stats,
            lensfun::lensfun_status,
            lensfun::lensfun_update_db,
            lensfun::lensfun_match_lens,
            lensfun::lensfun_search_lenses,
            map_geo::map_stats,
            map_geo::map_list_points,
            map_geo::map_scan_exif_gps,
            map_geo::set_file_gps,
            map_geo::clear_file_gps,
            map_gpx::map_import_gpx,
            map_gpx::map_geocode_search,
            map_gpx::map_reverse_geocode,
            faces::faces_stats,
            faces::faces_list_people,
            faces::faces_list_regions,
            faces::faces_list_files_for_person,
            faces::faces_scan_xmp,
            faces::faces_add_region,
            faces::faces_assign_region,
            faces::faces_delete_region,
            faces::faces_clear_unassigned_ai,
            faces::faces_cleanup_low_quality,
            faces::faces_cluster_unassigned,
            faces::faces_rename_person,
            faces::faces_merge_people,
            faces::faces_delete_person,
            faces::faces_export_xmp,
            faces::faces_ai_status,
            faces::faces_download_haar_model,
            faces::faces_download_yunet_model,
            faces::faces_download_sface_model,
            faces::faces_detect_local,
            faces::faces_suggest_matches,
            seg_onnx::seg_status,
            seg_onnx::seg_download_model,
            seg_onnx::seg_download_hd_model,
            seg_onnx::seg_compute_subject_mask,
            seg_onnx::seg_clear_mask_cache,
            ort_ai::ort_status,
            ort_ai::ort_download_skywater,
            ort_ai::ort_download_treenet,
            ort_ai::ort_compute_semantic_mask,
            layout_store::list_layout_projects,
            layout_store::save_layout_project_db,
            layout_store::load_layout_project_db,
            layout_store::delete_layout_project_db,
            culling::culling_analyze_files,
            organize::list_smart_collections,
            organize::create_smart_collection,
            organize::delete_smart_collection,
            app_config::get_app_config,
            app_config::save_app_config,
            app_config::open_data_folder,
            app_config::run_catalog_quick_check,
            lightroom::import_lightroom_presets,
            lightroom::scan_lightroom_xmp,
            lightroom::import_lightroom_xmp,
            lightroom_lrcat::scan_lightroom_lrcat,
            lightroom_lrcat::import_lightroom_lrcat,
            library::relocate::relink_root_folder,
            library::relocate::relink_subfolder,
            library::relocate::move_folder,
            library::relocate::scan_relocated_files,
            library::relocate::apply_relocated_files,
            library::relocate::get_missing_summary,
            ui23_metadata::get_photo_info,
            ui23_metadata::save_photo_metadata,
        photo_import::scan_import_source,
        photo_import::detect_import_sources,
        photo_import::copy_import_files,
        photo_import::cancel_import,
        photo_import::check_import_duplicates,
        photo_import::import_preview_thumb,
            library::commands::library_overview,
        library::backup_list::list_catalog_backups,
        library::manual_backup::create_manual_catalog_backup,
        library::manual_backup::export_catalog_backup,
        library::manual_backup::open_backup_folder,
        library::manual_backup::delete_manual_catalog_backup,
        library::manual_backup::queue_catalog_restore,
        library::restore_status_command::get_restore_status,
        library::restore_preview_command::preview_catalog_restore,
        library::restore_workflow_command::get_restore_workflow,
        library::restore_audit_command::get_restore_audit,
        library::restore_cancel_command::cancel_pending_catalog_restore,
            library::commands::list_folders,
            library::commands::list_files,
            library::commands::add_library_roots,
            library::commands::cancel_scan,
            library::commands::rescan_root,
            library::commands::remove_library_root,
            library::commands::set_root_subfolders,
            library::commands::reveal_root,
            library::commands::reveal_folder,
            library::commands::reveal_file,
            library::commands::get_ui_state,
            library::commands::set_ui_state,
            edited_thumbs::save_edited_thumb,
            edited_thumbs::missing_edited_thumbs,
            marks::set_file_marks,
            organize::get_all_keywords,
            organize::set_file_keywords,
            organize::get_file_film_meta,
            organize::add_keywords_by_paths,
            film_edge::read_film_edge_text,
            organize::list_collections_cmd,
            organize::create_collection,
            organize::rename_collection,
            organize::delete_collection,
            organize::collection_add,
            organize::collection_remove,
            organize::list_collection_files,
            film_rolls::list_film_rolls,
            film_rolls::create_film_roll,
            film_rolls::update_film_roll,
            film_rolls::delete_film_roll,
            film_rolls::film_roll_add,
            film_rolls::film_roll_add_by_paths,
            film_rolls::film_roll_remove,
            film_rolls::list_film_roll_files,
            contact_sheet::export_film_roll_contact_sheet,
            virtual_copies::list_virtual_copies,
            virtual_copies::list_all_virtual_copies,
            virtual_copies::create_virtual_copy,
            virtual_copies::create_virtual_copies_bulk,
            virtual_copies::update_virtual_copy,
            virtual_copies::rename_virtual_copy,
            virtual_copies::delete_virtual_copy,
            search::list_all_files,
            develop::commands::load_preview,
            develop::commands::prefetch_preview,
            develop::commands::load_quick_preview,
            develop::commands::load_edits,
            develop::commands::save_edits,
            develop::commands::delete_edits,
            presets::list_luts,
            presets::import_lut,
            presets::load_lut,
            presets::load_user_presets,
            presets::save_user_presets,
            presets::load_catalog_setting,
            presets::save_catalog_setting,
            develop::commands::load_export_source,
            develop::negative_save::save_negative_copy,
            develop::negative_save::register_negative_copy,
            develop::negative_batch_tiff::export_negative_batch_tiff,
            develop::negative_batch_tiff::cancel_negative_batch_tiff,
              develop::negative_history_commands::negative_history_begin,
              develop::negative_history_commands::negative_history_record,
              develop::negative_history_commands::negative_history_finish,
              develop::negative_history_commands::negative_history_list,
              develop::negative_history_commands::negative_history_items,
            develop::negative_sidecar::load_negative_sidecar,
            develop::negative_sidecar::save_negative_sidecar,
            export::export_write,
            export::get_export_options,
            export::set_export_options,
            second_screen::get_second_screen_info,
            second_screen::open_second_screen,
            second_screen::close_second_screen,
            second_screen::toggle_second_screen,
            second_screen::move_second_screen,
            second_screen::set_second_screen_fullscreen,
            second_screen::update_second_screen,
            second_screen::get_second_screen_snapshot,
        ])
        .build(tauri::generate_context!());

    match result {
        Ok(app) => {
            let started = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let completed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            let failed = std::sync::Arc::new(std::sync::atomic::AtomicBool::new(false));
            app.run(move |app_handle, event| {
                if let tauri::RunEvent::ExitRequested { api, .. } = event {
                    e7_shutdown_diagnostic("ExitRequested received");
                    if completed.load(std::sync::atomic::Ordering::SeqCst) {
                        e7_shutdown_diagnostic("Shutdown completed; allowing exit");
                        return;
                    }
                    if failed.load(std::sync::atomic::Ordering::SeqCst) {
                        e7_shutdown_diagnostic("Prior shutdown failed/timed out; allowing exit");
                        return;
                    }
                    api.prevent_exit();
                    if started.swap(true, std::sync::atomic::Ordering::SeqCst) { return; }
                    let handle = app_handle.clone();
                    let completed_worker = completed.clone();
                    let failed_worker = failed.clone();
                    e7_shutdown_diagnostic("shutdown worker spawned");
                    std::thread::spawn(move || {
                        e7_shutdown_diagnostic("shutdown worker entered");
                        let library = handle.state::<library::LibraryState>();
                        let monitor = handle.state::<library::watch::OnlineMonitor>();
                        let backup = handle.state::<library::auto_backup::BackupWorkerState>();
                        let result = library::shutdown_coordinator::stop_background_workers(
                            &library, &monitor, &backup, std::time::Duration::from_secs(15)
                        );
                        match result {
                            Ok(()) => {
                                // Flush committed WAL frames so next-startup restore sees a clean catalog.
                                {
                                    let conn = library.lock_db();
                                    match checkpoint_wal_truncate(&conn) {
                                        Ok((busy, log, checkpointed)) => {
                                            e7_shutdown_diagnostic(&format!(
                                                "wal_checkpoint(TRUNCATE) busy={busy} log={log} checkpointed={checkpointed}"
                                            ));
                                            if busy != 0 || log < 0 || checkpointed < log {
                                                eprintln!(
                                                    "[kornrom] ADVARSEL: PRAGMA wal_checkpoint(TRUNCATE) ufullstendig ved avslutning (busy={busy}, log={log}, checkpointed={checkpointed})"
                                                );
                                            }
                                        }
                                        Err(e) => {
                                            e7_shutdown_diagnostic(&format!("wal_checkpoint(TRUNCATE) failed: {e}"));
                                            eprintln!(
                                                "[kornrom] ADVARSEL: PRAGMA wal_checkpoint(TRUNCATE) feilet ved avslutning: {e}"
                                            );
                                        }
                                    }
                                }
                                e7_shutdown_diagnostic("background workers confirmed; requesting exit");
                                completed_worker.store(true, std::sync::atomic::Ordering::SeqCst);
                                handle.exit(0)
                            },
                            Err(e) => {
                                e7_shutdown_diagnostic(&format!("shutdown failed: {e}"));
                                eprintln!("SKIMRE shutdown feilet, ingen katalogutskifting: {e}");
                                failed_worker.store(true, std::sync::atomic::Ordering::SeqCst);
                            },
                        }
                    });
                }
            });
        }
        Err(err) => {
            eprintln!("SKIMRE kunne ikke starte: {err}");
            std::process::exit(1);
        }
    }
}
