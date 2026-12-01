use crate::state::{
    hit_test_with_hysteresis, is_logical_point_in_overlay, is_physical_point_in_overlay,
    physical_to_logical, screen_logical_to_overlay_logical, should_emit_summon, SharedState,
};
use serde::Serialize;
use std::sync::{mpsc, Arc};
use std::thread::{self, JoinHandle};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "windows")]
mod windows;

#[allow(dead_code)]
#[derive(Debug, Clone, Copy)]
pub enum ClickCoords {
    /// Physical screen pixels relative to primary monitor top-left (Windows `WH_MOUSE_LL`).
    Physical { x: f64, y: f64 },
    /// Global display logical points relative to primary monitor top-left (macOS `CGEventGetLocation`).
    Logical { x: f64, y: f64 },
}

#[derive(Debug, Clone, Copy)]
pub struct RawClickEvent {
    pub coords: ClickCoords,
    pub alt_pressed: bool,
    pub timestamp_ms: u64,
}

#[allow(dead_code)]
#[derive(Debug, Clone, Copy)]
pub enum ClickSourceEvent {
    Click(RawClickEvent),
    /// Emitted when the OS revokes global click permission at runtime (macOS Accessibility).
    Revoked,
}

#[derive(Debug, Clone, Copy, Serialize)]
struct GlobalClickPayload {
    x: f64,
    y: f64,
    t: u64,
    modifier: bool,
}

/// Cross-platform abstraction for OS-level global click hooks.
pub trait GlobalClickSource: Send {
    fn is_alive(&self) -> bool {
        true
    }
    fn stop(&mut self);
}

pub struct GlobalClickManager {
    source: Option<Box<dyn GlobalClickSource>>,
    dispatcher: Option<JoinHandle<()>>,
}

impl GlobalClickManager {
    pub fn start(app: AppHandle, state: Arc<SharedState>) -> Self {
        let (tx, rx) = mpsc::channel::<ClickSourceEvent>();

        let source = start_platform_source(tx);
        let dispatcher = if source.is_some() {
            Some(spawn_click_dispatcher(app, state, rx))
        } else {
            None
        };

        Self { source, dispatcher }
    }

    pub fn is_active(&self) -> bool {
        // Bug fix: check live status rather than `source.is_some()` so runtime macOS permission
        // revocation is immediately reflected in capabilities and allows clean reactivation later.
        self.source.as_ref().is_some_and(|src| src.is_alive())
    }

    /// Attempts to start the platform global click source if it was previously inactive
    /// (for example, after the user grants macOS Accessibility permission at runtime).
    pub fn try_activate(&mut self, app: AppHandle, state: Arc<SharedState>) -> bool {
        if self.is_active() {
            return true;
        }
        // Clean up any previously revoked/exited source & dispatcher before spawning a new one.
        self.stop();

        let (tx, rx) = mpsc::channel::<ClickSourceEvent>();
        let source = start_platform_source(tx);
        if source.is_some() {
            self.source = source;
            self.dispatcher = Some(spawn_click_dispatcher(app, state, rx));
            true
        } else {
            false
        }
    }

    pub fn stop(&mut self) {
        if let Some(mut src) = self.source.take() {
            src.stop();
        }
        if let Some(handle) = self.dispatcher.take() {
            let _ = handle.join();
        }
    }
}

impl Drop for GlobalClickManager {
    fn drop(&mut self) {
        self.stop();
    }
}

fn spawn_click_dispatcher(
    app: AppHandle,
    state: Arc<SharedState>,
    rx: mpsc::Receiver<ClickSourceEvent>,
) -> JoinHandle<()> {
    thread::Builder::new()
        .name("tablepet-click-dispatch".to_string())
        .spawn(move || {
            while let Ok(event) = rx.recv() {
                if state.is_shutdown() {
                    break;
                }

                let raw = match event {
                    ClickSourceEvent::Click(raw) => raw,
                    ClickSourceEvent::Revoked => {
                        crate::on_global_click_revoked(&app);
                        break;
                    }
                };

                let geom = state.overlay_geometry();
                let (lx, ly) = match raw.coords {
                    ClickCoords::Physical { x, y } => {
                        if !is_physical_point_in_overlay(x, y, &geom) {
                            continue;
                        }
                        physical_to_logical(x, y, &geom)
                    }
                    ClickCoords::Logical { x, y } => {
                        let (lx, ly) = screen_logical_to_overlay_logical(x, y, &geom);
                        if !is_logical_point_in_overlay(lx, ly, &geom) {
                            continue;
                        }
                        (lx, ly)
                    }
                };
                let rects = state.hit_regions();
                let in_hit_region = hit_test_with_hysteresis(lx, ly, &rects, false, 0.0, 0.0);

                if in_hit_region {
                    continue;
                }

                // Dismiss an open context menu whenever the user clicks outside the pet/menu rects.
                if state.is_menu_open() {
                    let _ = app.emit("outside-click", ());
                    continue;
                }

                if should_emit_summon(state.summon_mode(), raw.alt_pressed, false) {
                    let _ = app.emit(
                        "global-click",
                        GlobalClickPayload {
                            x: lx,
                            y: ly,
                            t: raw.timestamp_ms,
                            modifier: raw.alt_pressed,
                        },
                    );
                }
            }
        })
        .expect("failed to spawn click dispatcher thread")
}

#[cfg(target_os = "windows")]
fn start_platform_source(
    tx: mpsc::Sender<ClickSourceEvent>,
) -> Option<Box<dyn GlobalClickSource>> {
    windows::WindowsClickHook::start(tx).map(|h| Box::new(h) as Box<dyn GlobalClickSource>)
}

#[cfg(target_os = "macos")]
fn start_platform_source(
    tx: mpsc::Sender<ClickSourceEvent>,
) -> Option<Box<dyn GlobalClickSource>> {
    macos::MacOsClickTap::start(tx).map(|h| Box::new(h) as Box<dyn GlobalClickSource>)
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn start_platform_source(
    _tx: mpsc::Sender<ClickSourceEvent>,
) -> Option<Box<dyn GlobalClickSource>> {
    None
}
