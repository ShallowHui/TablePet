use crate::state::{SharedState, SummonMode};
use serde::Serialize;
use std::sync::Arc;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem, Submenu};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Wry};

const ID_OPEN_MENU: &str = "open_menu";
const ID_TOGGLE_ROAM: &str = "toggle_roam";
const ID_SUMMON_GLOBAL: &str = "summon_global";
const ID_SUMMON_MODIFIER: &str = "summon_modifier";
const ID_SUMMON_DISABLED: &str = "summon_disabled";
const ID_QUIT: &str = "quit";

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct SettingsPatchPayload {
    #[serde(skip_serializing_if = "Option::is_none")]
    roam_enabled: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    summon_mode: Option<SummonMode>,
}

#[derive(Debug, Clone, Copy, Serialize)]
#[serde(rename_all = "camelCase")]
struct AccessibilityNeededPayload {
    requested_mode: SummonMode,
}

#[cfg(target_os = "macos")]
const MODIFIER_SUMMON_MENU_LABEL: &str = "仅 Option + 点击召唤";
#[cfg(not(target_os = "macos"))]
const MODIFIER_SUMMON_MENU_LABEL: &str = "仅 Alt + 点击召唤";

/// Holds checkable tray menu items so frontend setting updates stay in sync with tray checkmarks.
pub struct TrayHandles {
    roam_item: CheckMenuItem<Wry>,
    summon_global: CheckMenuItem<Wry>,
    summon_modifier: CheckMenuItem<Wry>,
    summon_disabled: CheckMenuItem<Wry>,
}

impl TrayHandles {
    pub fn sync(&self, roam_enabled: bool, summon_mode: SummonMode) {
        let _ = self.roam_item.set_checked(roam_enabled);
        let _ = self
            .summon_global
            .set_checked(summon_mode == SummonMode::GlobalClick);
        let _ = self
            .summon_modifier
            .set_checked(summon_mode == SummonMode::ModifierClick);
        let _ = self
            .summon_disabled
            .set_checked(summon_mode == SummonMode::Disabled);
    }
}

pub fn setup_tray(app: &AppHandle, state: Arc<SharedState>) -> tauri::Result<TrayHandles> {
    let open_item = MenuItem::with_id(app, ID_OPEN_MENU, "打开设置", true, None::<&str>)?;
    let sep_top = PredefinedMenuItem::separator(app)?;

    let roam_item =
        CheckMenuItem::with_id(app, ID_TOGGLE_ROAM, "自由漫游", true, state.roam_enabled(), None::<&str>)?;

    let mode = state.summon_mode();
    let summon_global = CheckMenuItem::with_id(
        app,
        ID_SUMMON_GLOBAL,
        "点击跟随（单击慢走 / 双击快跑）",
        true,
        mode == SummonMode::GlobalClick,
        None::<&str>,
    )?;
    let summon_modifier = CheckMenuItem::with_id(
        app,
        ID_SUMMON_MODIFIER,
        MODIFIER_SUMMON_MENU_LABEL,
        true,
        mode == SummonMode::ModifierClick,
        None::<&str>,
    )?;
    let summon_disabled = CheckMenuItem::with_id(
        app,
        ID_SUMMON_DISABLED,
        "关闭点击召唤",
        true,
        mode == SummonMode::Disabled,
        None::<&str>,
    )?;

    let summon_submenu = Submenu::with_items(
        app,
        "点击召唤模式",
        true,
        &[&summon_global, &summon_modifier, &summon_disabled],
    )?;

    let sep_bottom = PredefinedMenuItem::separator(app)?;
    let quit_item = MenuItem::with_id(app, ID_QUIT, "退出桌宠", true, None::<&str>)?;

    let menu = Menu::with_items(
        app,
        &[
            &open_item,
            &sep_top,
            &roam_item,
            &summon_submenu,
            &sep_bottom,
            &quit_item,
        ],
    )?;

    let handles = TrayHandles {
        roam_item: roam_item.clone(),
        summon_global: summon_global.clone(),
        summon_modifier: summon_modifier.clone(),
        summon_disabled: summon_disabled.clone(),
    };

    // macOS Menu Bar icons conventionally open their dropdown menu on left click;
    // Windows opens the floating glass card on left click and tray menu on right click.
    let show_menu_on_left = cfg!(target_os = "macos");

    let mut builder = TrayIconBuilder::with_id("tablepet-tray")
        .tooltip("TablePet — DeepSeek 大肥鱼")
        .menu(&menu)
        .show_menu_on_left_click(show_menu_on_left);

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }

    let state_for_menu = Arc::clone(&state);
    let roam_clone = roam_item.clone();
    let sg_clone = summon_global.clone();
    let sm_clone = summon_modifier.clone();
    let sd_clone = summon_disabled.clone();

    builder
        .on_menu_event(move |app_handle, event| match event.id.as_ref() {
            ID_OPEN_MENU => {
                crate::overlay::focus_overlay_window(app_handle);
                let _ = app_handle.emit("open-menu", ());
            }
            ID_TOGGLE_ROAM => {
                let next = !state_for_menu.roam_enabled();
                state_for_menu.set_roam_enabled(next);
                let _ = roam_clone.set_checked(next);
                let _ = app_handle.emit(
                    "settings-changed",
                    SettingsPatchPayload {
                        roam_enabled: Some(next),
                        summon_mode: None,
                    },
                );
            }
            ID_SUMMON_GLOBAL | ID_SUMMON_MODIFIER | ID_SUMMON_DISABLED => {
                let next_mode = match event.id.as_ref() {
                    ID_SUMMON_GLOBAL => SummonMode::GlobalClick,
                    ID_SUMMON_MODIFIER => SummonMode::ModifierClick,
                    _ => SummonMode::Disabled,
                };

                if next_mode != SummonMode::Disabled {
                    let caps = crate::try_activate_global_click(app_handle);
                    if !caps.global_click && caps.accessibility_permission_required {
                        let current_mode = state_for_menu.summon_mode();
                        let _ = sg_clone.set_checked(current_mode == SummonMode::GlobalClick);
                        let _ = sm_clone.set_checked(current_mode == SummonMode::ModifierClick);
                        let _ = sd_clone.set_checked(current_mode == SummonMode::Disabled);
                        crate::overlay::focus_overlay_window(app_handle);
                        let _ = app_handle.emit(
                            "accessibility-permission-needed",
                            AccessibilityNeededPayload {
                                requested_mode: next_mode,
                            },
                        );
                        return;
                    }
                    let _ = app_handle.emit("capabilities-changed", &caps);
                }

                state_for_menu.set_summon_mode(next_mode);
                let _ = sg_clone.set_checked(next_mode == SummonMode::GlobalClick);
                let _ = sm_clone.set_checked(next_mode == SummonMode::ModifierClick);
                let _ = sd_clone.set_checked(next_mode == SummonMode::Disabled);
                let _ = app_handle.emit(
                    "settings-changed",
                    SettingsPatchPayload {
                        roam_enabled: None,
                        summon_mode: Some(next_mode),
                    },
                );
            }
            ID_QUIT => {
                crate::request_graceful_quit(app_handle);
            }
            _ => {}
        })
        .on_tray_icon_event(move |tray, event| {
            if !show_menu_on_left {
                if let TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                } = event
                {
                    let app_handle = tray.app_handle();
                    crate::overlay::ensure_overlay_visible(app_handle);
                    let _ = app_handle.emit("open-menu", ());
                }
            }
        })
        .build(app)?;

    Ok(handles)
}
