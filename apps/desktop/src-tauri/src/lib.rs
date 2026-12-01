mod hittest;
mod input;
mod overlay;
mod permissions;
mod shortcut;
mod state;
mod storage;
mod tray;

use input::GlobalClickManager;
use state::{PlatformCapabilities, Rect, SharedState, StoredPreferences, SummonMode};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::Duration;
use storage::DataPaths;
use tauri::{AppHandle, Emitter, Manager, State, WindowEvent};
use tauri_plugin_store::StoreExt;
use tray::TrayHandles;

const STORE_KEY: &str = "preferences";

struct RuntimeHandles {
    click_manager: Mutex<Option<GlobalClickManager>>,
    hittest_thread: Mutex<Option<JoinHandle<()>>>,
}

impl RuntimeHandles {
    fn stop_background_workers(&self, state: &SharedState) {
        state.request_shutdown();
        if let Ok(mut guard) = self.click_manager.lock() {
            if let Some(mut mgr) = guard.take() {
                mgr.stop();
            }
        }
        if let Ok(mut guard) = self.hittest_thread.lock() {
            if let Some(handle) = guard.take() {
                let _ = handle.join();
            }
        }
    }
}

#[tauri::command]
fn set_hit_regions(
    app: AppHandle,
    rects: Vec<Rect>,
    state: State<'_, Arc<SharedState>>,
    handles: State<'_, RuntimeHandles>,
) {
    let was_menu_open = state.is_menu_open();
    let now_menu_open = rects.len() > 1;
    state.set_hit_regions(rects);

    // Bug fix: on macOS, focus the overlay immediately when the settings menu opens so hover
    // states, buttons, sliders, and Esc dismissal work on the very first interaction.
    // Also refresh dynamic OS capabilities (e.g. "Click wallpaper to reveal desktop") on menu open.
    #[cfg(target_os = "macos")]
    if !was_menu_open && now_menu_open {
        overlay::focus_overlay_window(&app);
        let global_click = handles
            .click_manager
            .lock()
            .ok()
            .and_then(|g| g.as_ref().map(GlobalClickManager::is_active))
            .unwrap_or(false);
        let caps = build_platform_capabilities(global_click);
        let _ = app.emit("capabilities-changed", &caps);
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (app, was_menu_open, now_menu_open, handles);
    }
}

#[tauri::command]
fn sync_settings(
    roam_enabled: bool,
    summon_mode: SummonMode,
    scale: f64,
    state: State<'_, Arc<SharedState>>,
    handles: State<'_, RuntimeHandles>,
    tray_handles: State<'_, TrayHandles>,
) {
    let global_click_active = handles
        .click_manager
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(GlobalClickManager::is_active))
        .unwrap_or(false);
    let effective_summon =
        if !global_click_active && permissions::requires_accessibility_permission() {
            SummonMode::Disabled
        } else {
            summon_mode
        };

    state.set_roam_enabled(roam_enabled);
    state.set_summon_mode(effective_summon);
    state.set_scale(scale);
    tray_handles.sync(roam_enabled, effective_summon);
}

pub fn build_platform_capabilities(global_click_active: bool) -> PlatformCapabilities {
    #[cfg(target_os = "macos")]
    let modifier_key_label = "Option".to_string();
    #[cfg(not(target_os = "macos"))]
    let modifier_key_label = "Alt".to_string();

    PlatformCapabilities {
        exit: true,
        modifier_summon: global_click_active,
        global_click: global_click_active,
        accessibility_permission_required: !global_click_active
            && permissions::requires_accessibility_permission(),
        accessibility_settings_path: permissions::accessibility_settings_path(),
        click_wallpaper_reveals_desktop: permissions::is_click_wallpaper_reveals_desktop_enabled(),
        modifier_key_label,
        summon_shortcut_label: shortcut::SUMMON_SHORTCUT_LABEL.to_string(),
    }
}

/// Checks OS Accessibility permission and activates the global click hook if newly granted.
pub fn try_activate_global_click(app: &AppHandle) -> PlatformCapabilities {
    let state = app.state::<Arc<SharedState>>();
    let handles = app.state::<RuntimeHandles>();
    let active = handles
        .click_manager
        .lock()
        .ok()
        .and_then(|mut guard| {
            guard
                .as_mut()
                .map(|mgr| mgr.try_activate(app.clone(), Arc::clone(&state)))
        })
        .unwrap_or(false);

    build_platform_capabilities(active)
}

#[tauri::command]
fn get_platform_capabilities(handles: State<'_, RuntimeHandles>) -> PlatformCapabilities {
    let global_click = handles
        .click_manager
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(GlobalClickManager::is_active))
        .unwrap_or(false);

    build_platform_capabilities(global_click)
}

#[tauri::command]
fn open_accessibility_settings() -> Result<(), String> {
    permissions::open_accessibility_settings()
}

#[tauri::command]
fn recheck_accessibility_permission(app: AppHandle) -> PlatformCapabilities {
    let caps = try_activate_global_click(&app);
    let _ = app.emit("capabilities-changed", &caps);
    caps
}

#[tauri::command]
fn load_preferences(
    app: AppHandle,
    paths: State<'_, DataPaths>,
) -> Result<Option<StoredPreferences>, String> {
    let store = app.store(&paths.store_file).map_err(|e| e.to_string())?;
    let Some(raw) = store.get(STORE_KEY) else {
        return Ok(None);
    };
    match serde_json::from_value::<StoredPreferences>(raw) {
        Ok(prefs) => Ok(Some(prefs.sanitized())),
        Err(err) => {
            eprintln!("[TablePet] Ignoring invalid stored preferences: {}", err);
            Ok(None)
        }
    }
}

#[tauri::command]
fn save_preferences(
    data: StoredPreferences,
    app: AppHandle,
    paths: State<'_, DataPaths>,
) -> Result<(), String> {
    let clean = data.sanitized();
    let value = serde_json::to_value(clean).map_err(|e| e.to_string())?;
    let store = app.store(&paths.store_file).map_err(|e| e.to_string())?;
    store.set(STORE_KEY, value);
    store.save().map_err(|e| e.to_string())
}

#[tauri::command]
fn show_overlay(app: AppHandle) {
    if let Some(window) = app.get_webview_window("main") {
        overlay::show_overlay_window(&window);
    }
}

/// Immediate quit invoked by the frontend after it has already persisted preferences.
#[tauri::command]
fn quit(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    handles: State<'_, RuntimeHandles>,
) {
    let _ = state.begin_quit();
    handles.stop_background_workers(&state);
    app.exit(0);
}

/// Frontend acknowledgement that preferences have been saved following a tray-initiated quit.
#[tauri::command]
fn confirm_quit(
    app: AppHandle,
    state: State<'_, Arc<SharedState>>,
    handles: State<'_, RuntimeHandles>,
) {
    handles.stop_background_workers(&state);
    app.exit(0);
}

/// Stops native input hooks, asks the frontend to flush preferences, and exits cleanly.
pub fn request_graceful_quit(app: &AppHandle) {
    let state = app.state::<Arc<SharedState>>();
    if !state.begin_quit() {
        return;
    }

    let handles = app.state::<RuntimeHandles>();
    handles.stop_background_workers(&state);

    let _ = app.emit("before-quit", ());

    // Fallback watchdog ensures the process always exits even if WebView fails to reply.
    let app_clone = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_millis(500));
        app_clone.exit(0);
    });
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared_state = Arc::new(SharedState::default());

    tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            overlay::ensure_overlay_visible(app);
            let _ = app.emit("open-menu", ());
        }))
        .plugin(tauri_plugin_store::Builder::new().build())
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(Arc::clone(&shared_state))
        .invoke_handler(tauri::generate_handler![
            set_hit_regions,
            sync_settings,
            get_platform_capabilities,
            open_accessibility_settings,
            recheck_accessibility_permission,
            load_preferences,
            save_preferences,
            show_overlay,
            quit,
            confirm_quit
        ])
        .setup(move |app| {
            overlay::configure_app_for_overlay(app);

            let handle = app.handle().clone();

            #[cfg(target_os = "windows")]
            let exe_path = std::env::current_exe().ok();
            #[cfg(target_os = "windows")]
            let exe_dir = exe_path.as_deref().and_then(std::path::Path::parent);
            #[cfg(not(target_os = "windows"))]
            let exe_dir: Option<&std::path::Path> = None;

            let fallback_dir = app
                .path()
                .app_local_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("TablePet"));
            let data_paths = storage::resolve_data_paths(exe_dir, &fallback_dir);

            overlay::create_overlay_window(&handle, &shared_state, &data_paths.webview_dir)?;
            app.manage(data_paths);

            let click_manager = GlobalClickManager::start(handle.clone(), Arc::clone(&shared_state));
            // When global click hook cannot start (e.g. macOS without Accessibility permission),
            // keep effective state degraded to disabled until the user grants permission.
            if !click_manager.is_active() && permissions::requires_accessibility_permission() {
                shared_state.set_summon_mode(SummonMode::Disabled);
            }

            let tray_handles = tray::setup_tray(&handle, Arc::clone(&shared_state))?;
            app.manage(tray_handles);

            let hittest_thread = hittest::start_hittest_thread(handle.clone(), Arc::clone(&shared_state));

            app.manage(RuntimeHandles {
                click_manager: Mutex::new(Some(click_manager)),
                hittest_thread: Mutex::new(Some(hittest_thread)),
            });

            shortcut::setup_global_shortcut(&handle, Arc::clone(&shared_state));

            Ok(())
        })
        .on_window_event(|window, event| match event {
            WindowEvent::ScaleFactorChanged { .. } if window.label() == "main" => {
                if let Some(webview) = window.app_handle().get_webview_window("main") {
                    let state = window.app_handle().state::<Arc<SharedState>>();
                    overlay::refresh_overlay_geometry(&webview, &state);
                }
            }
            WindowEvent::Destroyed if window.label() == "main" => {
                let state = window.app_handle().state::<Arc<SharedState>>();
                let handles = window.app_handle().state::<RuntimeHandles>();
                handles.stop_background_workers(&state);
            }
            _ => {}
        })
        .run(tauri::generate_context!())
        .expect("error while running TablePet desktop application");
}
