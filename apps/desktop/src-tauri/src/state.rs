use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::RwLock;
#[cfg(any(target_os = "macos", test))]
use std::time::{Duration, Instant};

/// Logical pixel rectangle relative to the overlay window top-left.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SummonMode {
    #[default]
    GlobalClick,
    ModifierClick,
    Disabled,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlatformCapabilities {
    pub exit: bool,
    pub modifier_summon: bool,
    pub global_click: bool,
    pub accessibility_permission_required: bool,
    pub accessibility_settings_path: String,
    pub click_wallpaper_reveals_desktop: bool,
    pub modifier_key_label: String,
    pub summon_shortcut_label: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AnchorRatio {
    pub x_ratio: f64,
    pub y_ratio: f64,
}

/// Strictly typed user preference schema persisted in `data/tablepet.json`.
/// Rejects unknown fields and clamps numeric ranges on the Rust side as defense-in-depth.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StoredPreferences {
    pub scale: f64,
    pub roam_enabled: bool,
    pub summon_mode: SummonMode,
    pub last_anchor: AnchorRatio,
}

impl StoredPreferences {
    pub fn sanitized(self) -> Self {
        let scale = if self.scale.is_finite() {
            (self.scale.clamp(0.7, 1.4) * 100.0).round() / 100.0
        } else {
            1.0
        };
        let x_ratio = if self.last_anchor.x_ratio.is_finite() {
            self.last_anchor.x_ratio.clamp(0.05, 0.95)
        } else {
            0.78
        };
        let y_ratio = if self.last_anchor.y_ratio.is_finite() {
            self.last_anchor.y_ratio.clamp(0.1, 0.95)
        } else {
            0.82
        };

        Self {
            scale,
            roam_enabled: self.roam_enabled,
            summon_mode: self.summon_mode,
            last_anchor: AnchorRatio { x_ratio, y_ratio },
        }
    }
}

/// Physical monitor geometry backing the full-screen overlay window.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct OverlayGeometry {
    pub origin_x: i32,
    pub origin_y: i32,
    pub width: u32,
    pub height: u32,
    pub scale_factor: f64,
}

impl Default for OverlayGeometry {
    fn default() -> Self {
        Self {
            origin_x: 0,
            origin_y: 0,
            width: 1920,
            height: 1080,
            scale_factor: 1.0,
        }
    }
}

impl OverlayGeometry {
    pub fn logical_width(&self) -> f64 {
        let sf = self.scale_factor.max(0.5);
        f64::from(self.width) / sf
    }

    pub fn logical_height(&self) -> f64 {
        let sf = self.scale_factor.max(0.5);
        f64::from(self.height) / sf
    }
}

/// Thread-safe shared state accessed by IPC commands, hit-test polling, input hook, and tray.
pub struct SharedState {
    hit_regions: RwLock<Vec<Rect>>,
    overlay_geom: RwLock<OverlayGeometry>,
    summon_mode: RwLock<SummonMode>,
    roam_enabled: AtomicBool,
    scale: RwLock<f64>,
    shutdown: AtomicBool,
    quit_in_progress: AtomicBool,
    #[cfg(any(target_os = "macos", test))]
    blur_dismiss_suppressed_until: RwLock<Option<Instant>>,
}

impl Default for SharedState {
    fn default() -> Self {
        Self {
            hit_regions: RwLock::new(Vec::new()),
            overlay_geom: RwLock::new(OverlayGeometry::default()),
            summon_mode: RwLock::new(SummonMode::GlobalClick),
            roam_enabled: AtomicBool::new(true),
            scale: RwLock::new(1.0),
            shutdown: AtomicBool::new(false),
            quit_in_progress: AtomicBool::new(false),
            #[cfg(any(target_os = "macos", test))]
            blur_dismiss_suppressed_until: RwLock::new(None),
        }
    }
}

impl SharedState {
    pub fn set_hit_regions(&self, rects: Vec<Rect>) {
        if let Ok(mut guard) = self.hit_regions.write() {
            *guard = rects;
        }
    }

    pub fn hit_regions(&self) -> Vec<Rect> {
        self.hit_regions
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    /// True when the frontend context menu rect is reported alongside the pet rect.
    pub fn is_menu_open(&self) -> bool {
        self.hit_regions.read().map(|g| g.len() > 1).unwrap_or(false)
    }

    pub fn set_overlay_geometry(&self, geom: OverlayGeometry) {
        if let Ok(mut guard) = self.overlay_geom.write() {
            *guard = geom;
        }
    }

    pub fn overlay_geometry(&self) -> OverlayGeometry {
        self.overlay_geom
            .read()
            .map(|g| *g)
            .unwrap_or_default()
    }

    pub fn set_summon_mode(&self, mode: SummonMode) {
        if let Ok(mut guard) = self.summon_mode.write() {
            *guard = mode;
        }
    }

    pub fn summon_mode(&self) -> SummonMode {
        self.summon_mode
            .read()
            .map(|g| *g)
            .unwrap_or(SummonMode::GlobalClick)
    }

    pub fn set_roam_enabled(&self, enabled: bool) {
        self.roam_enabled.store(enabled, Ordering::Relaxed);
    }

    pub fn roam_enabled(&self) -> bool {
        self.roam_enabled.load(Ordering::Relaxed)
    }

    pub fn set_scale(&self, scale: f64) {
        if let Ok(mut guard) = self.scale.write() {
            *guard = scale.clamp(0.7, 1.4);
        }
    }

    pub fn request_shutdown(&self) {
        self.shutdown.store(true, Ordering::SeqCst);
    }

    pub fn is_shutdown(&self) -> bool {
        self.shutdown.load(Ordering::SeqCst)
    }

    /// Atomically marks quit in progress; returns false if already quitting.
    pub fn begin_quit(&self) -> bool {
        !self.quit_in_progress.swap(true, Ordering::SeqCst)
    }

    /// Temporarily suppresses blur-triggered menu dismissal (e.g. right after launching macOS
    /// System Settings from the permission guide so the guide card stays visible).
    #[cfg(any(target_os = "macos", test))]
    pub fn suppress_blur_dismiss_for(&self, duration: Duration) {
        if let Ok(mut guard) = self.blur_dismiss_suppressed_until.write() {
            *guard = Instant::now().checked_add(duration);
        }
    }

    #[cfg(any(target_os = "macos", test))]
    pub fn should_ignore_blur_dismiss(&self) -> bool {
        self.blur_dismiss_suppressed_until
            .read()
            .ok()
            .and_then(|g| *g)
            .is_some_and(|deadline| Instant::now() < deadline)
    }
}

/// Converts a physical screen coordinate to logical coordinates relative to the overlay window.
pub fn physical_to_logical(phys_x: f64, phys_y: f64, geom: &OverlayGeometry) -> (f64, f64) {
    let sf = geom.scale_factor.max(0.5);
    let lx = (phys_x - f64::from(geom.origin_x)) / sf;
    let ly = (phys_y - f64::from(geom.origin_y)) / sf;
    (lx, ly)
}

/// Converts global logical screen coordinates (e.g. macOS `CGEventGetLocation` points)
/// to logical coordinates relative to the overlay window top-left.
pub fn screen_logical_to_overlay_logical(
    screen_x: f64,
    screen_y: f64,
    geom: &OverlayGeometry,
) -> (f64, f64) {
    let sf = geom.scale_factor.max(0.5);
    let origin_lx = f64::from(geom.origin_x) / sf;
    let origin_ly = f64::from(geom.origin_y) / sf;
    (screen_x - origin_lx, screen_y - origin_ly)
}

/// Returns true if a physical point lies within the overlay monitor's bounds.
pub fn is_physical_point_in_overlay(phys_x: f64, phys_y: f64, geom: &OverlayGeometry) -> bool {
    let min_x = f64::from(geom.origin_x);
    let min_y = f64::from(geom.origin_y);
    let max_x = min_x + f64::from(geom.width);
    let max_y = min_y + f64::from(geom.height);
    phys_x >= min_x && phys_x < max_x && phys_y >= min_y && phys_y < max_y
}

/// Returns true if a logical point relative to the overlay top-left lies within its bounds.
pub fn is_logical_point_in_overlay(lx: f64, ly: f64, geom: &OverlayGeometry) -> bool {
    lx >= 0.0 && lx < geom.logical_width() && ly >= 0.0 && ly < geom.logical_height()
}

/// Checks whether `(x, y)` lies inside `rect` inflated by `padding` logical pixels on each side.
pub fn point_in_rect(x: f64, y: f64, rect: &Rect, padding: f64) -> bool {
    if rect.w <= 0.0 || rect.h <= 0.0 {
        return false;
    }
    x >= rect.x - padding
        && x <= rect.x + rect.w + padding
        && y >= rect.y - padding
        && y <= rect.y + rect.h + padding
}

/// Evaluates hit regions with enter/leave hysteresis to prevent boundary flicker
/// and pre-enable pointer capture slightly before the cursor reaches the pet silhouette.
pub fn hit_test_with_hysteresis(
    x: f64,
    y: f64,
    rects: &[Rect],
    currently_inside: bool,
    enter_pad: f64,
    leave_pad: f64,
) -> bool {
    let pad = if currently_inside {
        leave_pad
    } else {
        enter_pad
    };
    rects.iter().any(|r| point_in_rect(x, y, r, pad))
}

/// Returns true if `(x, y)` is within `radius` pixels of the primary pet rect (for gaze tracking).
pub fn is_near_pet(x: f64, y: f64, rects: &[Rect], radius: f64) -> bool {
    rects.first().is_some_and(|pet| point_in_rect(x, y, pet, radius))
}

/// Determines whether a global click outside interactive hit regions should summon the pet.
pub fn should_emit_summon(mode: SummonMode, alt_pressed: bool, in_hit_region: bool) -> bool {
    if in_hit_region {
        return false;
    }
    match mode {
        SummonMode::GlobalClick => true,
        SummonMode::ModifierClick => alt_pressed,
        SummonMode::Disabled => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn converts_physical_to_logical_with_dpi_and_negative_monitor_origin() {
        let geom = OverlayGeometry {
            origin_x: -1920,
            origin_y: 120,
            width: 1920,
            height: 1080,
            scale_factor: 1.5,
        };
        let (lx, ly) = physical_to_logical(-1620.0, 420.0, &geom);
        assert!((lx - 200.0).abs() < 1e-6);
        assert!((ly - 200.0).abs() < 1e-6);
        assert!(is_physical_point_in_overlay(-1620.0, 420.0, &geom));
        assert!(!is_physical_point_in_overlay(10.0, 420.0, &geom));
    }

    #[test]
    fn converts_macos_screen_logical_points_with_retina_and_menubar_offset() {
        let geom = OverlayGeometry {
            origin_x: 0,
            origin_y: 74, // 37pt menu bar at 2x Retina
            width: 3024,
            height: 1890,
            scale_factor: 2.0,
        };
        // Click inside work area at (500pt, 437pt) -> (500, 400) overlay logical
        let (lx, ly) = screen_logical_to_overlay_logical(500.0, 437.0, &geom);
        assert!((lx - 500.0).abs() < 1e-6);
        assert!((ly - 400.0).abs() < 1e-6);
        assert!(is_logical_point_in_overlay(lx, ly, &geom));

        // Click on macOS Menu Bar at (500pt, 18pt) -> negative y, outside overlay
        let (mb_x, mb_y) = screen_logical_to_overlay_logical(500.0, 18.0, &geom);
        assert!(!is_logical_point_in_overlay(mb_x, mb_y, &geom));

        // Click on Dock below work area -> outside overlay
        let (dk_x, dk_y) = screen_logical_to_overlay_logical(500.0, 990.0, &geom);
        assert!(!is_logical_point_in_overlay(dk_x, dk_y, &geom));
    }

    #[test]
    fn hit_test_applies_enter_and_leave_hysteresis() {
        let rects = vec![Rect {
            x: 100.0,
            y: 100.0,
            w: 80.0,
            h: 120.0,
        }];
        // Outside enter pad (6px -> left edge 94)
        assert!(!hit_test_with_hysteresis(92.0, 150.0, &rects, false, 6.0, 12.0));
        // Inside enter pad -> switches to inside
        assert!(hit_test_with_hysteresis(95.0, 150.0, &rects, false, 6.0, 12.0));
        // Still inside leave pad (12px -> left edge 88) when currently inside
        assert!(hit_test_with_hysteresis(90.0, 150.0, &rects, true, 6.0, 12.0));
        // Past leave pad -> switches back to outside
        assert!(!hit_test_with_hysteresis(87.0, 150.0, &rects, true, 6.0, 12.0));
    }

    #[test]
    fn summon_filter_respects_mode_modifier_and_hit_regions() {
        assert!(should_emit_summon(SummonMode::GlobalClick, false, false));
        assert!(should_emit_summon(SummonMode::GlobalClick, true, false));
        assert!(!should_emit_summon(SummonMode::GlobalClick, false, true));

        assert!(!should_emit_summon(SummonMode::ModifierClick, false, false));
        assert!(should_emit_summon(SummonMode::ModifierClick, true, false));
        assert!(!should_emit_summon(SummonMode::ModifierClick, true, true));

        assert!(!should_emit_summon(SummonMode::Disabled, false, false));
        assert!(!should_emit_summon(SummonMode::Disabled, true, false));
    }

    #[test]
    fn ignores_degenerate_rects() {
        let empty = Rect {
            x: 10.0,
            y: 10.0,
            w: 0.0,
            h: 100.0,
        };
        assert!(!point_in_rect(10.0, 50.0, &empty, 6.0));
    }

    #[test]
    fn sanitizes_preferences_and_rejects_unknown_fields() {
        let dirty = StoredPreferences {
            scale: 9.9,
            roam_enabled: false,
            summon_mode: SummonMode::ModifierClick,
            last_anchor: AnchorRatio {
                x_ratio: f64::NAN,
                y_ratio: -2.0,
            },
        };
        let clean = dirty.sanitized();
        assert_eq!(clean.scale, 1.4);
        assert!(!clean.roam_enabled);
        assert_eq!(clean.summon_mode, SummonMode::ModifierClick);
        assert!((clean.last_anchor.x_ratio - 0.78).abs() < 1e-6);
        assert!((clean.last_anchor.y_ratio - 0.1).abs() < 1e-6);

        let with_extra = r#"{"scale":1.0,"roamEnabled":true,"summonMode":"global_click","lastAnchor":{"xRatio":0.5,"yRatio":0.5},"unexpected":123}"#;
        assert!(serde_json::from_str::<StoredPreferences>(with_extra).is_err());
    }

    #[test]
    fn blur_dismiss_suppression_respects_duration() {
        let state = SharedState::default();
        assert!(!state.should_ignore_blur_dismiss());
        state.suppress_blur_dismiss_for(Duration::from_secs(5));
        assert!(state.should_ignore_blur_dismiss());
        state.suppress_blur_dismiss_for(Duration::from_secs(0));
        assert!(!state.should_ignore_blur_dismiss());
    }
}
