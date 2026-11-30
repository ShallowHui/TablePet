use crate::state::{physical_to_logical, SharedState};
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Emitter};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

const DEFAULT_SUMMON_SHORTCUT: &str = "Ctrl+Alt+P";

#[derive(Debug, Clone, Copy, Serialize)]
struct SummonShortcutPayload {
    x: f64,
    y: f64,
}

/// Registers the global summon shortcut (`Ctrl+Alt+P` on Windows) to call the pet to the cursor.
pub fn setup_global_shortcut(app: &AppHandle, state: Arc<SharedState>) {
    let result = app
        .global_shortcut()
        .on_shortcut(DEFAULT_SUMMON_SHORTCUT, move |app_handle, _shortcut, event| {
            if event.state != ShortcutState::Pressed {
                return;
            }

            let geom = state.overlay_geometry();
            let (lx, ly) = match app_handle.cursor_position() {
                Ok(pos) => physical_to_logical(pos.x, pos.y, &geom),
                Err(_) => (geom.logical_width() * 0.5, geom.logical_height() * 0.5),
            };

            let clamped_x = lx.clamp(24.0, (geom.logical_width() - 24.0).max(24.0));
            let clamped_y = ly.clamp(24.0, (geom.logical_height() - 24.0).max(24.0));

            crate::overlay::ensure_overlay_visible(app_handle);
            let _ = app_handle.emit(
                "summon-shortcut",
                SummonShortcutPayload {
                    x: clamped_x,
                    y: clamped_y,
                },
            );
        });

    if let Err(err) = result {
        eprintln!(
            "[TablePet] Failed to register global shortcut {}: {}",
            DEFAULT_SUMMON_SHORTCUT, err
        );
    }
}
