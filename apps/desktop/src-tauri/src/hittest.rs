use crate::state::{hit_test_with_hysteresis, is_near_pet, OverlayGeometry, SharedState};
#[cfg(target_os = "macos")]
use crate::state::{is_logical_point_in_overlay, screen_logical_to_overlay_logical};
#[cfg(not(target_os = "macos"))]
use crate::state::{is_physical_point_in_overlay, physical_to_logical};
use serde::Serialize;
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;
use tauri::{AppHandle, Emitter, Manager};

const POLL_INTERVAL: Duration = Duration::from_millis(16); // ~60Hz
const ENTER_PAD_PX: f64 = 6.0;
const LEAVE_PAD_PX: f64 = 12.0;
const GAZE_PROXIMITY_PX: f64 = 420.0;
const CURSOR_EPSILON_PX: f64 = 1.5;

#[derive(Debug, Clone, Copy, Serialize)]
struct CursorMovePayload {
    x: f64,
    y: f64,
}

/// Queries the current cursor position in overlay-relative logical coordinates.
/// Bug fix: on macOS, Tauri's `app.cursor_position()` dispatches synchronously to the AppKit main
/// thread 60 times per second, competing with WKWebView/WindowServer during Show Desktop transitions
/// and causing brief stutters. Querying `CGEventCreate(NULL)` + `CGEventGetLocation` runs entirely
/// off the main thread with zero Accessibility permission required.
#[cfg(target_os = "macos")]
fn sample_cursor_in_overlay(_app: &AppHandle, geom: &OverlayGeometry) -> Option<(bool, f64, f64)> {
    use std::ffi::c_void;
    use std::ptr;

    #[repr(C)]
    #[derive(Debug, Clone, Copy)]
    struct CGPoint {
        x: f64,
        y: f64,
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGEventCreate(source: *const c_void) -> *mut c_void;
        fn CGEventGetLocation(event: *mut c_void) -> CGPoint;
    }
    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFRelease(cf: *const c_void);
    }

    // SAFETY: `CGEventCreate(NULL)` returns a newly allocated null CGEvent containing the current
    // global cursor location in Quartz points, which we immediately release after reading.
    let loc = unsafe {
        let ev = CGEventCreate(ptr::null());
        if ev.is_null() {
            return None;
        }
        let pt = CGEventGetLocation(ev);
        CFRelease(ev.cast());
        pt
    };

    let (lx, ly) = screen_logical_to_overlay_logical(loc.x, loc.y, geom);
    let in_overlay = is_logical_point_in_overlay(lx, ly, geom);
    Some((in_overlay, lx, ly))
}

#[cfg(not(target_os = "macos"))]
fn sample_cursor_in_overlay(app: &AppHandle, geom: &OverlayGeometry) -> Option<(bool, f64, f64)> {
    let pos = app.cursor_position().ok()?;
    let in_overlay = is_physical_point_in_overlay(pos.x, pos.y, geom);
    let (lx, ly) = physical_to_logical(pos.x, pos.y, geom);
    Some((in_overlay, lx, ly))
}

/// Spawns the background 60Hz cursor poller that drives dynamic click-through toggling
/// and forwards nearby cursor coordinates for gaze tracking.
pub fn start_hittest_thread(app: AppHandle, state: Arc<SharedState>) -> JoinHandle<()> {
    thread::Builder::new()
        .name("tablepet-hittest".to_string())
        .spawn(move || {
            let mut currently_inside = false;
            let mut last_sent_cursor: Option<(f64, f64)> = None;
            let mut was_near_pet = false;

            while !state.is_shutdown() {
                let geom = state.overlay_geometry();
                if let Some((in_overlay, lx, ly)) = sample_cursor_in_overlay(&app, &geom) {
                    let rects = state.hit_regions();

                    let next_inside = if in_overlay {
                        hit_test_with_hysteresis(
                            lx,
                            ly,
                            &rects,
                            currently_inside,
                            ENTER_PAD_PX,
                            LEAVE_PAD_PX,
                        )
                    } else {
                        false
                    };

                    if next_inside != currently_inside {
                        currently_inside = next_inside;
                        if let Some(window) = app.get_webview_window("main") {
                            let _ = window.set_ignore_cursor_events(!currently_inside);
                            // Bug fix: on macOS, when the cursor enters an open settings menu,
                            // focus the overlay immediately so hover states and controls respond
                            // without requiring a preliminary focus click.
                            #[cfg(target_os = "macos")]
                            if currently_inside && state.is_menu_open() {
                                let _ = window.set_focus();
                            }
                        }
                    }

                    // Push cursor position while hovering or within gaze radius (plus one transition frame on exit).
                    let near = in_overlay
                        && (currently_inside || is_near_pet(lx, ly, &rects, GAZE_PROXIMITY_PX));
                    let moved_enough = match last_sent_cursor {
                        Some((px, py)) => {
                            (lx - px).abs() >= CURSOR_EPSILON_PX
                                || (ly - py).abs() >= CURSOR_EPSILON_PX
                        }
                        None => true,
                    };

                    if (near && moved_enough) || (!near && was_near_pet) {
                        last_sent_cursor = Some((lx, ly));
                        let _ = app.emit("cursor-move", CursorMovePayload { x: lx, y: ly });
                    }
                    was_near_pet = near;
                }

                thread::sleep(POLL_INTERVAL);
            }
        })
        .expect("failed to spawn hittest polling thread")
}
