use crate::state::{
    hit_test_with_hysteresis, is_physical_point_in_overlay, physical_to_logical,
    should_emit_summon, SharedState,
};
use serde::Serialize;
use std::sync::{mpsc, Arc};
use std::thread::{self, JoinHandle};
use tauri::{AppHandle, Emitter};

#[cfg(target_os = "windows")]
mod windows;

#[derive(Debug, Clone, Copy)]
pub struct RawClickEvent {
    pub phys_x: i32,
    pub phys_y: i32,
    pub alt_pressed: bool,
    pub timestamp_ms: u64,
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
    fn stop(&mut self);
}

pub struct GlobalClickManager {
    source: Option<Box<dyn GlobalClickSource>>,
    dispatcher: Option<JoinHandle<()>>,
}

impl GlobalClickManager {
    pub fn start(app: AppHandle, state: Arc<SharedState>) -> Self {
        let (tx, rx) = mpsc::channel::<RawClickEvent>();

        let source = start_platform_source(tx);
        let dispatcher = if source.is_some() {
            Some(spawn_click_dispatcher(app, state, rx))
        } else {
            None
        };

        Self { source, dispatcher }
    }

    pub fn is_active(&self) -> bool {
        self.source.is_some()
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
    rx: mpsc::Receiver<RawClickEvent>,
) -> JoinHandle<()> {
    thread::Builder::new()
        .name("tablepet-click-dispatch".to_string())
        .spawn(move || {
            while let Ok(raw) = rx.recv() {
                if state.is_shutdown() {
                    break;
                }

                let geom = state.overlay_geometry();
                let px = f64::from(raw.phys_x);
                let py = f64::from(raw.phys_y);
                if !is_physical_point_in_overlay(px, py, &geom) {
                    continue;
                }

                let (lx, ly) = physical_to_logical(px, py, &geom);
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
fn start_platform_source(tx: mpsc::Sender<RawClickEvent>) -> Option<Box<dyn GlobalClickSource>> {
    windows::WindowsClickHook::start(tx).map(|h| Box::new(h) as Box<dyn GlobalClickSource>)
}

#[cfg(not(target_os = "windows"))]
fn start_platform_source(_tx: mpsc::Sender<RawClickEvent>) -> Option<Box<dyn GlobalClickSource>> {
    // Phase 4b will wire macOS AXIsProcessTrusted + CGEventTap here.
    None
}
