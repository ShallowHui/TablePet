use crate::state::{
    hit_test_with_hysteresis, is_near_pet, is_physical_point_in_overlay, physical_to_logical,
    SharedState,
};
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
                if let Ok(pos) = app.cursor_position() {
                    let geom = state.overlay_geometry();
                    let in_overlay = is_physical_point_in_overlay(pos.x, pos.y, &geom);
                    let (lx, ly) = physical_to_logical(pos.x, pos.y, &geom);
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
