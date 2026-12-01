use crate::state::{is_physical_point_in_overlay, OverlayGeometry, SharedState};
use std::path::Path;
use tauri::{
    AppHandle, Manager, Monitor, PhysicalPosition, PhysicalSize, Position, Size, WebviewUrl,
    WebviewWindow, WebviewWindowBuilder,
};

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

#[cfg(target_os = "macos")]
fn apply_macos_overlay_collection_behavior(window: &WebviewWindow) {
    use objc2_app_kit::{NSWindow, NSWindowCollectionBehavior};

    // Bug fix: set `Stationary` + `IgnoresCycle` + `FullScreenAuxiliary` alongside `CanJoinAllSpaces`
    // and `setHidesOnDeactivate(false)` so macOS Show Desktop ("点按墙纸以显示桌面") and
    // Mission Control never push the pet off-screen or flicker on deactivation.
    let win_clone = window.clone();
    let _ = window.run_on_main_thread(move || {
        if let Ok(ns_win_ptr) = win_clone.ns_window() {
            // SAFETY: `ns_window()` yields a valid AppKit `NSWindow` pointer on the main thread.
            let ns_win: &NSWindow = unsafe { &*ns_win_ptr.cast() };
            ns_win.setHidesOnDeactivate(false);
            let behavior = ns_win.collectionBehavior()
                | NSWindowCollectionBehavior::CanJoinAllSpaces
                | NSWindowCollectionBehavior::Stationary
                | NSWindowCollectionBehavior::IgnoresCycle
                | NSWindowCollectionBehavior::FullScreenAuxiliary;
            ns_win.setCollectionBehavior(behavior);
        }
    });
}

/// Configures OS-level app behavior for a background overlay (hides macOS Dock icon and
/// prevents macOS App Nap from throttling animation timers during Space / Show Desktop transitions).
pub fn configure_app_for_overlay(app: &mut tauri::App) {
    #[cfg(target_os = "macos")]
    {
        use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

        app.set_activation_policy(tauri::ActivationPolicy::Accessory);

        // Bug fix: Accessory apps on macOS can be throttled by App Nap during Show Desktop /
        // deactivation transitions, causing brief animation stutters. Begin a UserInitiated
        // activity that disables App Nap while still allowing idle system sleep.
        let reason = NSString::from_str("TablePet smooth desktop overlay animation");
        let activity = NSProcessInfo::processInfo().beginActivityWithOptions_reason(
            NSActivityOptions::UserInitiatedAllowingIdleSystemSleep,
            &reason,
        );
        // Keep the activity assertion alive for the entire process lifetime.
        std::mem::forget(activity);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = app;
    }
}

/// Creates and configures the main window as a transparent click-through overlay over the monitor's
/// work area (excluding taskbar/Dock). On Windows, stores WebView2 user data inside
/// `webview_data_dir` (install-directory portable storage, avoiding C: drive user-profile bloat).
pub fn create_overlay_window(
    app: &AppHandle,
    state: &SharedState,
    webview_data_dir: &Path,
) -> tauri::Result<WebviewWindow> {
    #[allow(unused_mut)]
    let mut builder = WebviewWindowBuilder::new(app, "main", WebviewUrl::default())
        .title("TablePet — DeepSeek 大肥鱼")
        .inner_size(1280.0, 720.0)
        .resizable(false)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .shadow(false)
        .visible(false)
        .focused(false);

    // Bug fix: disable Chromium's native window occlusion tracker on Windows so a transparent
    // click-through always-on-top overlay is never falsely marked occluded and suspended.
    #[cfg(target_os = "windows")]
    {
        builder = builder
            .data_directory(webview_data_dir.to_path_buf())
            .additional_browser_args("--disable-features=CalculateNativeWinOcclusion");
    }

    #[cfg(not(target_os = "windows"))]
    {
        let _ = webview_data_dir;
    }

    // Bug fix: enable `accept_first_mouse(true)` on macOS so clicking the pet or settings menu
    // while another app is active immediately triggers interaction/buttons on the first click
    // instead of being swallowed by AppKit just to focus the window.
    #[cfg(target_os = "macos")]
    {
        builder = builder
            .accept_first_mouse(true)
            .visible_on_all_workspaces(true);
    }

    let window = builder.build()?;

    if let Some(monitor) = pick_target_monitor(app) {
        apply_monitor_geometry(&window, &monitor, state);
    }

    // Start in click-through mode so underlying desktop windows remain immediately usable.
    let _ = window.set_ignore_cursor_events(true);
    let _ = window.set_always_on_top(true);
    let _ = window.set_skip_taskbar(true);

    #[cfg(target_os = "macos")]
    {
        let _ = window.set_visible_on_all_workspaces(true);
        apply_macos_overlay_collection_behavior(&window);
    }

    Ok(window)
}

/// Computes overlay geometry from the monitor's work area (excluding taskbar).
/// Bug fix: using full monitor bounds triggered Windows Focus Assist (Do Not Disturb) fullscreen
/// detection and caused taskbar clicks to summon the pet. When auto-hide taskbar makes work_area
/// equal to full monitor size on Windows, subtract 1 physical pixel from height as a safeguard.
pub fn compute_overlay_geometry(
    monitor_w: u32,
    monitor_h: u32,
    work_x: i32,
    work_y: i32,
    work_w: u32,
    work_h: u32,
    scale_factor: f64,
) -> OverlayGeometry {
    #[cfg(target_os = "windows")]
    let adjusted_h = if work_w >= monitor_w && work_h >= monitor_h {
        work_h.saturating_sub(1)
    } else {
        work_h
    };
    #[cfg(not(target_os = "windows"))]
    let adjusted_h = {
        let _ = (monitor_w, monitor_h);
        work_h
    };

    OverlayGeometry {
        origin_x: work_x,
        origin_y: work_y,
        width: work_w,
        height: adjusted_h,
        scale_factor,
    }
}

pub fn apply_monitor_geometry(window: &WebviewWindow, monitor: &Monitor, state: &SharedState) {
    let full_size = monitor.size();
    let work = monitor.work_area();
    let scale_factor = monitor.scale_factor();

    let next = compute_overlay_geometry(
        full_size.width,
        full_size.height,
        work.position.x,
        work.position.y,
        work.size.width,
        work.size.height,
        scale_factor,
    );

    // Guard against redundant set_position/set_size calls that could re-trigger Resized events.
    if state.overlay_geometry() == next {
        return;
    }

    let _ = window.set_position(Position::Physical(PhysicalPosition::new(
        next.origin_x,
        next.origin_y,
    )));
    let _ = window.set_size(Size::Physical(PhysicalSize::new(next.width, next.height)));
    state.set_overlay_geometry(next);
}

/// Shows and restores the overlay window using Tauri's official `window.show()`.
/// Bug fix: bypassing `window.show()` with raw Win32 `ShowWindow(SW_SHOWNOACTIVATE)` left wry's
/// WebView2 controller in `IsVisible = FALSE`, causing WebView2 to suspend/hide the entire surface
/// a few seconds after launch. Because `.focused(false)` is set on the builder and the window uses
/// the work area (excluding taskbar), `window.show()` reveals WebView2 cleanly without triggering
/// Windows Focus Assist / Do Not Disturb.
pub fn show_overlay_window(window: &WebviewWindow) {
    if window.is_minimized().unwrap_or(false) {
        let _ = window.unminimize();
    }
    let _ = window.show();
    let _ = window.set_always_on_top(true);
    #[cfg(target_os = "macos")]
    {
        let _ = window.set_visible_on_all_workspaces(true);
        apply_macos_overlay_collection_behavior(window);
    }
}

/// Ensures the overlay window is visible and topmost (e.g. recovering after Win+D).
pub fn ensure_overlay_visible(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        show_overlay_window(&window);
    }
}

/// Brings the overlay window to focus so an open settings card receives immediate hover and Esc key events.
pub fn focus_overlay_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        show_overlay_window(&window);
        let _ = window.set_focus();
    }
}

/// Refreshes cached overlay geometry after DPI scale factor changes.
pub fn refresh_overlay_geometry(window: &WebviewWindow, state: &SharedState) {
    if let Ok(Some(monitor)) = window.current_monitor() {
        apply_monitor_geometry(window, &monitor, state);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn uses_work_area_when_taskbar_is_visible() {
        let geom = compute_overlay_geometry(1920, 1080, 0, 0, 1920, 1032, 1.0);
        assert_eq!(geom.origin_x, 0);
        assert_eq!(geom.origin_y, 0);
        assert_eq!(geom.width, 1920);
        assert_eq!(geom.height, 1032);
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn subtracts_one_pixel_when_work_area_equals_full_monitor_on_windows() {
        let geom = compute_overlay_geometry(1920, 1080, 0, 0, 1920, 1080, 1.25);
        assert_eq!(geom.width, 1920);
        assert_eq!(geom.height, 1079);
    }
}
