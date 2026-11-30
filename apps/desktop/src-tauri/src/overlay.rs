use crate::state::{is_physical_point_in_overlay, OverlayGeometry, SharedState};
use tauri::{AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, Position, Size, WebviewWindow};

/// Picks the monitor currently containing the cursor, falling back to the primary monitor.
fn pick_target_monitor(app: &AppHandle) -> Option<Monitor> {
    let cursor = app.cursor_position().ok();
    if let (Some(pos), Ok(monitors)) = (cursor, app.available_monitors()) {
        for monitor in monitors {
            let mpos = monitor.position();
            let msize = monitor.size();
            let geom = OverlayGeometry {
                origin_x: mpos.x,
                origin_y: mpos.y,
                width: msize.width,
                height: msize.height,
                scale_factor: monitor.scale_factor(),
            };
            if is_physical_point_in_overlay(pos.x, pos.y, &geom) {
                return Some(monitor);
            }
        }
    }
    app.primary_monitor().ok().flatten()
}

/// Configures the main window as a full-monitor transparent click-through overlay (including taskbar).
pub fn setup_fullscreen_overlay(app: &AppHandle, state: &SharedState) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };

    if let Some(monitor) = pick_target_monitor(app) {
        apply_monitor_geometry(&window, &monitor, state);
    }

    // Start in click-through mode so underlying desktop windows remain immediately usable.
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_always_on_top(true);
    let _ = window.set_skip_taskbar(true);
}

pub fn apply_monitor_geometry(window: &WebviewWindow, monitor: &Monitor, state: &SharedState) {
    let pos = monitor.position();
    let size = monitor.size();
    let scale_factor = monitor.scale_factor();

    let next = OverlayGeometry {
        origin_x: pos.x,
        origin_y: pos.y,
        width: size.width,
        height: size.height,
        scale_factor,
    };

    // Guard against redundant set_position/set_size calls that could re-trigger Resized events.
    if state.overlay_geometry() == next {
        return;
    }

    let _ = window.set_position(Position::Physical(PhysicalPosition::new(pos.x, pos.y)));
    let _ = window.set_size(Size::Physical(PhysicalSize::new(size.width, size.height)));
    state.set_overlay_geometry(next);
}

/// Refreshes cached overlay geometry after DPI scale factor changes.
pub fn refresh_overlay_geometry(window: &WebviewWindow, state: &SharedState) {
    if let Ok(Some(monitor)) = window.current_monitor() {
        apply_monitor_geometry(window, &monitor, state);
    }
}
