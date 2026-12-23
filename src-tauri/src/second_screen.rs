//! Dual-monitor (secondary display) window management and live preview state.
//!
//! Creates and manages an optional `"secondary"` WebviewWindow targeting `secondary.html`.
//! Window placement and fullscreen run in Rust so capabilities stay minimal.

use std::sync::Mutex;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Emitter, Manager, Runtime, WebviewUrl, WebviewWindowBuilder};

pub const SECONDARY_LABEL: &str = "secondary";
pub const EVENT_STATE: &str = "second-screen:state";
pub const EVENT_UPDATE: &str = "second-screen:update";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MonitorInfo {
    pub index: usize,
    pub name: String,
    pub width: u32,
    pub height: u32,
    pub x: i32,
    pub y: i32,
    pub scale_factor: f64,
    pub primary: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SecondScreenStatus {
    pub open: bool,
    pub monitor_index: Option<usize>,
    pub fullscreen: bool,
    pub monitors: Vec<MonitorInfo>,
}

#[derive(Default)]
struct Inner {
    open: bool,
    monitor_index: Option<usize>,
    fullscreen: bool,
    snapshot: Option<Value>,
}

#[derive(Default)]
pub struct SecondScreenState {
    inner: Mutex<Inner>,
}

impl SecondScreenState {
    pub fn mark_closed<R: Runtime>(&self, app: &AppHandle<R>) {
        let monitors = collect_monitors(app);
        let payload = {
            let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            g.open = false;
            g.fullscreen = false;
            SecondScreenStatus {
                open: false,
                monitor_index: g.monitor_index,
                fullscreen: false,
                monitors,
            }
        };
        let _ = app.emit_to("main", EVENT_STATE, payload);
    }

    fn status<R: Runtime>(&self, app: &AppHandle<R>) -> SecondScreenStatus {
        let open = app.get_webview_window(SECONDARY_LABEL).is_some();
        let monitors = collect_monitors(app);
        let mut g = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.open = open;
        if !open {
            g.fullscreen = false;
        }
        SecondScreenStatus {
            open,
            monitor_index: g.monitor_index,
            fullscreen: g.fullscreen,
            monitors,
        }
    }
}

fn collect_monitors<R: Runtime>(app: &AppHandle<R>) -> Vec<MonitorInfo> {
    let primary_pos = app.primary_monitor().ok().flatten().map(|m| *m.position());
    let primary_size = app.primary_monitor().ok().flatten().map(|m| *m.size());
    let Ok(list) = app.available_monitors() else {
        return Vec::new();
    };
    list.into_iter()
        .enumerate()
        .map(|(index, m)| {
            let pos = *m.position();
            let size = *m.size();
            let is_primary = primary_pos == Some(pos) && primary_size == Some(size);
            let name = m
                .name()
                .map(|s| s.to_string())
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| format!("Monitor {}", index + 1));
            MonitorInfo {
                index,
                name,
                width: size.width,
                height: size.height,
                x: pos.x,
                y: pos.y,
                scale_factor: m.scale_factor(),
                primary: is_primary,
            }
        })
        .collect()
}

fn pick_default_monitor(monitors: &[MonitorInfo], preferred: Option<usize>) -> Option<usize> {
    if let Some(i) = preferred {
        if i < monitors.len() {
            return Some(i);
        }
    }
    if let Some(non_primary) = monitors.iter().find(|m| !m.primary) {
        return Some(non_primary.index);
    }
    if monitors.is_empty() {
        None
    } else {
        Some(0)
    }
}

fn place_on_monitor<R: Runtime>(
    app: &AppHandle<R>,
    win: &tauri::WebviewWindow<R>,
    monitor_index: usize,
    fullscreen: bool,
) -> Result<(), String> {
    let monitors = app.available_monitors().map_err(|e| e.to_string())?;
    let Some(target) = monitors.get(monitor_index) else {
        return Err("Fant ikke valgt skjerm".to_string());
    };
    if win.is_fullscreen().unwrap_or(false) {
        let _ = win.set_fullscreen(false);
    }
    let pos = *target.position();
    let size = *target.size();
    let _ = win.set_position(pos);
    if fullscreen {
        let _ = win.set_size(size);
        let _ = win.set_fullscreen(true);
    } else {
        let scale = target.scale_factor().max(1.0);
        let w = ((size.width as f64 / scale) * 0.85).round().clamp(640.0, 2560.0);
        let h = ((size.height as f64 / scale) * 0.85).round().clamp(420.0, 1600.0);
        let _ = win.set_size(tauri::LogicalSize::new(w, h));
        let cx = pos.x + ((size.width as f64 - w * scale) * 0.5).round() as i32;
        let cy = pos.y + ((size.height as f64 - h * scale) * 0.5).round() as i32;
        let _ = win.set_position(tauri::PhysicalPosition::new(cx, cy));
    }
    Ok(())
}

#[tauri::command]
pub fn get_second_screen_info<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, SecondScreenState>,
) -> SecondScreenStatus {
    state.status(&app)
}

#[tauri::command]
pub fn open_second_screen<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, SecondScreenState>,
    monitor_index: Option<usize>,
    fullscreen: Option<bool>,
) -> Result<SecondScreenStatus, String> {
    let monitors = collect_monitors(&app);
    let saved_index = {
        let g = state.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.monitor_index
    };
    let target_idx = pick_default_monitor(&monitors, monitor_index.or(saved_index));
    let use_fullscreen = fullscreen.unwrap_or_else(|| {
        target_idx
            .and_then(|i| monitors.get(i))
            .map(|m| !m.primary)
            .unwrap_or(false)
    });

    if let Some(existing) = app.get_webview_window(SECONDARY_LABEL) {
        if let Some(idx) = target_idx {
            place_on_monitor(&app, &existing, idx, use_fullscreen)?;
            let mut g = state.inner.lock().unwrap_or_else(|p| p.into_inner());
            g.open = true;
            g.monitor_index = Some(idx);
            g.fullscreen = use_fullscreen;
        }
        let _ = existing.show();
        let _ = existing.set_focus();
    } else {
        let win = WebviewWindowBuilder::new(
            &app,
            SECONDARY_LABEL,
            WebviewUrl::App("secondary.html".into()),
        )
        .title("LUMORA — Secondary Display")
        .inner_size(1280.0, 800.0)
        .min_inner_size(480.0, 320.0)
        .visible(false)
        .build()
        .map_err(|e| e.to_string())?;

        if let Some(idx) = target_idx {
            let _ = place_on_monitor(&app, &win, idx, use_fullscreen);
        }
        let _ = win.show();
        let _ = win.set_focus();

        let mut g = state.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.open = true;
        g.monitor_index = target_idx;
        g.fullscreen = use_fullscreen;
    }

    let status = state.status(&app);
    let _ = app.emit_to("main", EVENT_STATE, status.clone());
    Ok(status)
}

#[tauri::command]
pub fn close_second_screen<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, SecondScreenState>,
) -> Result<SecondScreenStatus, String> {
    if let Some(win) = app.get_webview_window(SECONDARY_LABEL) {
        let _ = win.close();
    }
    state.mark_closed(&app);
    Ok(state.status(&app))
}

#[tauri::command]
pub fn toggle_second_screen<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, SecondScreenState>,
    monitor_index: Option<usize>,
) -> Result<SecondScreenStatus, String> {
    if app.get_webview_window(SECONDARY_LABEL).is_some() {
        close_second_screen(app, state)
    } else {
        open_second_screen(app, state, monitor_index, None)
    }
}

#[tauri::command]
pub fn move_second_screen<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, SecondScreenState>,
    monitor_index: usize,
) -> Result<SecondScreenStatus, String> {
    let Some(win) = app.get_webview_window(SECONDARY_LABEL) else {
        return Ok(state.status(&app));
    };
    let fullscreen = {
        let g = state.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.fullscreen
    };
    place_on_monitor(&app, &win, monitor_index, fullscreen)?;
    {
        let mut g = state.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.monitor_index = Some(monitor_index);
    }
    let status = state.status(&app);
    let _ = app.emit_to("main", EVENT_STATE, status.clone());
    let _ = app.emit_to(SECONDARY_LABEL, EVENT_STATE, status.clone());
    Ok(status)
}

#[tauri::command]
pub fn set_second_screen_fullscreen<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, SecondScreenState>,
    fullscreen: bool,
) -> Result<SecondScreenStatus, String> {
    if let Some(win) = app.get_webview_window(SECONDARY_LABEL) {
        win.set_fullscreen(fullscreen).map_err(|e| e.to_string())?;
        let mut g = state.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.fullscreen = fullscreen;
    }
    let status = state.status(&app);
    let _ = app.emit_to("main", EVENT_STATE, status.clone());
    let _ = app.emit_to(SECONDARY_LABEL, EVENT_STATE, status.clone());
    Ok(status)
}

#[tauri::command]
pub fn update_second_screen<R: Runtime>(
    app: AppHandle<R>,
    state: tauri::State<'_, SecondScreenState>,
    payload: Value,
) -> Result<(), String> {
    {
        let mut g = state.inner.lock().unwrap_or_else(|p| p.into_inner());
        g.snapshot = Some(payload.clone());
    }
    if app.get_webview_window(SECONDARY_LABEL).is_some() {
        let _ = app.emit_to(SECONDARY_LABEL, EVENT_UPDATE, payload);
    }
    Ok(())
}

#[tauri::command]
pub fn get_second_screen_snapshot(
    state: tauri::State<'_, SecondScreenState>,
) -> Option<Value> {
    let g = state.inner.lock().unwrap_or_else(|p| p.into_inner());
    g.snapshot.clone()
}

#[cfg(test)]
mod tests {
    use super::{pick_default_monitor, MonitorInfo};

    fn mon(index: usize, primary: bool) -> MonitorInfo {
        MonitorInfo {
            index,
            name: format!("M{index}"),
            width: 1920,
            height: 1080,
            x: (index as i32) * 1920,
            y: 0,
            scale_factor: 1.0,
            primary,
        }
    }

    #[test]
    fn picks_secondary_monitor_by_default() {
        let monitors = vec![mon(0, true), mon(1, false)];
        assert_eq!(pick_default_monitor(&monitors, None), Some(1));
    }

    #[test]
    fn respects_preferred_monitor_when_valid() {
        let monitors = vec![mon(0, true), mon(1, false), mon(2, false)];
        assert_eq!(pick_default_monitor(&monitors, Some(2)), Some(2));
        assert_eq!(pick_default_monitor(&monitors, Some(99)), Some(1));
    }

    #[test]
    fn falls_back_to_single_monitor() {
        let monitors = vec![mon(0, true)];
        assert_eq!(pick_default_monitor(&monitors, None), Some(0));
        assert_eq!(pick_default_monitor(&[], None), None);
    }
}
