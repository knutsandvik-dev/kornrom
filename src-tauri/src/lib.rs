use serde::Serialize;

/// Enkel info om appen – brukes som røyktest for IPC i trinn 1.
#[derive(Debug, Serialize)]
struct AppInfo {
    name: &'static str,
    version: &'static str,
    os: &'static str,
    arch: &'static str,
}

#[tauri::command]
fn app_info() -> AppInfo {
    AppInfo {
        name: "Kornrom",
        version: env!("CARGO_PKG_VERSION"),
        os: std::env::consts::OS,
        arch: std::env::consts::ARCH,
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let result = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![app_info])
        .run(tauri::generate_context!());

    if let Err(err) = result {
        eprintln!("Kornrom kunne ikke starte: {err}");
        std::process::exit(1);
    }
}
