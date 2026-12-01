/// Parses the major version number from a macOS product version string (e.g. `"27.2.1"` -> `27`).
// Bug fix: gate macOS-only helpers behind `any(target_os = "macos", test)` so Windows
// `cargo clippy --all-targets -- -D warnings` does not fail with `dead_code` while keeping unit tests cross-platform.
#[cfg(any(target_os = "macos", test))]
pub fn parse_macos_major_version(version: &str) -> Option<u32> {
    version.trim().split('.').next()?.parse::<u32>().ok()
}

/// Returns the localized Chinese macOS System Settings path for the Accessibility /
/// Device Control permission page according to macOS major version.
#[cfg(any(target_os = "macos", test))]
pub fn accessibility_settings_path_for_major(major: u32) -> &'static str {
    if major >= 27 {
        "系统设置 → 隐私与安全 → 设备控制和数据访问"
    } else {
        "系统设置 → 隐私与安全性 → 辅助功能"
    }
}

/// Evaluates whether macOS "Click wallpaper to reveal desktop" is currently active.
/// On macOS 14+, `EnableStandardClickToShowDesktop` defaults to `true` ("Always") when absent;
/// when `false` ("Only in Stage Manager"), it only triggers if Stage Manager (`GloballyEnabled`) is on.
#[cfg(any(target_os = "macos", test))]
pub fn compute_click_wallpaper_reveals_desktop(
    major_version: u32,
    enable_standard_click: Option<bool>,
    stage_manager_enabled: Option<bool>,
) -> bool {
    if major_version < 14 {
        return false;
    }
    match enable_standard_click {
        Some(false) => stage_manager_enabled.unwrap_or(false),
        Some(true) | None => true,
    }
}

#[cfg(target_os = "macos")]
fn macos_major_version() -> u32 {
    use std::ffi::{c_char, c_int, c_void};
    use std::ptr;

    extern "C" {
        fn sysctlbyname(
            name: *const c_char,
            oldp: *mut c_void,
            oldlenp: *mut usize,
            newp: *mut c_void,
            newlen: usize,
        ) -> c_int;
    }

    let mut buf = [0u8; 64];
    let mut len = buf.len();
    let name = b"kern.osproductversion\0";
    // SAFETY: `sysctlbyname` writes a NUL-terminated ASCII version string into `buf` bounded by `len`.
    let rc = unsafe {
        sysctlbyname(
            name.as_ptr().cast::<c_char>(),
            buf.as_mut_ptr().cast::<c_void>(),
            &mut len,
            ptr::null_mut(),
            0,
        )
    };
    if rc == 0 && len > 0 {
        let end = buf[..len.min(buf.len())]
            .iter()
            .position(|&b| b == 0)
            .unwrap_or(len.min(buf.len()));
        if let Ok(s) = std::str::from_utf8(&buf[..end]) {
            if let Some(major) = parse_macos_major_version(s) {
                return major;
            }
        }
    }
    15
}

#[cfg(target_os = "macos")]
fn read_macos_pref_bool(domain: &str, key: &str) -> Option<bool> {
    use std::ffi::c_void;
    use std::ptr;

    type CFTypeRef = *const c_void;
    type CFStringRef = *const c_void;
    type CFTypeID = usize;

    const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
    const K_CF_NUMBER_SINT64_TYPE: isize = 4;

    #[link(name = "CoreFoundation", kind = "framework")]
    extern "C" {
        fn CFStringCreateWithBytes(
            alloc: CFTypeRef,
            bytes: *const u8,
            num_bytes: isize,
            encoding: u32,
            is_external_representation: bool,
        ) -> CFStringRef;
        fn CFPreferencesAppSynchronize(application_id: CFStringRef) -> bool;
        fn CFPreferencesCopyAppValue(key: CFStringRef, application_id: CFStringRef) -> CFTypeRef;
        fn CFGetTypeID(cf: CFTypeRef) -> CFTypeID;
        fn CFBooleanGetTypeID() -> CFTypeID;
        fn CFBooleanGetValue(boolean: CFTypeRef) -> bool;
        fn CFNumberGetTypeID() -> CFTypeID;
        fn CFNumberGetValue(number: CFTypeRef, the_type: isize, value_ptr: *mut c_void) -> bool;
        fn CFRelease(cf: CFTypeRef);
    }

    // SAFETY: Creates temporary CFStrings, reads a read-only preference value from `CFPreferences`,
    // and releases every created/copied CF object before returning.
    unsafe {
        let cf_domain = CFStringCreateWithBytes(
            ptr::null(),
            domain.as_ptr(),
            domain.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
            false,
        );
        let cf_key = CFStringCreateWithBytes(
            ptr::null(),
            key.as_ptr(),
            key.len() as isize,
            K_CF_STRING_ENCODING_UTF8,
            false,
        );
        if cf_domain.is_null() || cf_key.is_null() {
            if !cf_domain.is_null() {
                CFRelease(cf_domain);
            }
            if !cf_key.is_null() {
                CFRelease(cf_key);
            }
            return None;
        }

        let _ = CFPreferencesAppSynchronize(cf_domain);
        let val = CFPreferencesCopyAppValue(cf_key, cf_domain);
        CFRelease(cf_key);
        CFRelease(cf_domain);

        if val.is_null() {
            return None;
        }

        let type_id = CFGetTypeID(val);
        let result = if type_id == CFBooleanGetTypeID() {
            Some(CFBooleanGetValue(val))
        } else if type_id == CFNumberGetTypeID() {
            let mut num: i64 = 0;
            if CFNumberGetValue(val, K_CF_NUMBER_SINT64_TYPE, (&mut num as *mut i64).cast()) {
                Some(num != 0)
            } else {
                None
            }
        } else {
            None
        };
        CFRelease(val);
        result
    }
}

/// Returns the current macOS System Settings path for Accessibility / Device Control permission.
pub fn accessibility_settings_path() -> String {
    #[cfg(target_os = "macos")]
    {
        accessibility_settings_path_for_major(macos_major_version()).to_string()
    }
    #[cfg(not(target_os = "macos"))]
    {
        String::new()
    }
}

/// Returns true on macOS when "Click wallpaper to reveal desktop" is currently active.
pub fn is_click_wallpaper_reveals_desktop_enabled() -> bool {
    #[cfg(target_os = "macos")]
    {
        let major = macos_major_version();
        let enable_standard =
            read_macos_pref_bool("com.apple.WindowManager", "EnableStandardClickToShowDesktop");
        let stage_manager = read_macos_pref_bool("com.apple.WindowManager", "GloballyEnabled");
        compute_click_wallpaper_reveals_desktop(major, enable_standard, stage_manager)
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Checks whether this process has OS permission to observe global mouse clicks.
/// On macOS, queries `AXIsProcessTrusted()` passively (never triggers a system prompt).
/// On other platforms, returns `true`.
// Bug fix: gate behind `any(target_os = "macos", test)` so non-macOS library builds do not emit `dead_code`.
#[cfg(any(target_os = "macos", test))]
pub fn is_accessibility_trusted() -> bool {
    #[cfg(target_os = "macos")]
    {
        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" {
            fn AXIsProcessTrusted() -> bool;
        }
        // SAFETY: `AXIsProcessTrusted` is a pure read-only CoreServices/ApplicationServices call.
        unsafe { AXIsProcessTrusted() }
    }
    #[cfg(not(target_os = "macos"))]
    {
        true
    }
}

/// Returns true when the platform gates global click listening behind an ungranted permission.
pub fn requires_accessibility_permission() -> bool {
    #[cfg(target_os = "macos")]
    {
        !is_accessibility_trusted()
    }
    #[cfg(not(target_os = "macos"))]
    {
        false
    }
}

/// Opens macOS System Settings directly to Privacy & Security -> Accessibility.
/// Only invoked when the user explicitly clicks the guide button after opting into click summon.
/// Bug fix: also calls `AXIsProcessTrustedWithOptions({ kAXTrustedCheckOptionPrompt: true })`
/// on explicit user request so macOS TCC automatically registers the currently running app bundle
/// into the Accessibility list with its current signature/path.
pub fn open_accessibility_settings() -> Result<(), String> {
    #[cfg(target_os = "macos")]
    {
        use std::ffi::c_void;
        use std::ptr;

        type CFTypeRef = *const c_void;
        type CFDictionaryRef = *const c_void;
        type CFStringRef = *const c_void;

        #[link(name = "ApplicationServices", kind = "framework")]
        extern "C" {
            static kAXTrustedCheckOptionPrompt: CFStringRef;
            fn AXIsProcessTrustedWithOptions(options: CFDictionaryRef) -> bool;
        }
        #[link(name = "CoreFoundation", kind = "framework")]
        extern "C" {
            static kCFBooleanTrue: CFTypeRef;
            static kCFTypeDictionaryKeyCallBacks: c_void;
            static kCFTypeDictionaryValueCallBacks: c_void;
            fn CFDictionaryCreate(
                allocator: CFTypeRef,
                keys: *const CFTypeRef,
                values: *const CFTypeRef,
                num_values: isize,
                key_callbacks: *const c_void,
                value_callbacks: *const c_void,
            ) -> CFDictionaryRef;
            fn CFRelease(cf: CFTypeRef);
        }

        // SAFETY: Creates a 1-entry CFDictionary `{ kAXTrustedCheckOptionPrompt: kCFBooleanTrue }`,
        // passes it to `AXIsProcessTrustedWithOptions`, and immediately releases the dictionary.
        unsafe {
            let keys = [kAXTrustedCheckOptionPrompt];
            let values = [kCFBooleanTrue];
            let opts = CFDictionaryCreate(
                ptr::null(),
                keys.as_ptr(),
                values.as_ptr(),
                1,
                &kCFTypeDictionaryKeyCallBacks,
                &kCFTypeDictionaryValueCallBacks,
            );
            if !opts.is_null() {
                let _ = AXIsProcessTrustedWithOptions(opts);
                CFRelease(opts);
            }
        }

        const ACCESSIBILITY_PREFS_URL: &str =
            "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility";
        std::process::Command::new("open")
            .arg(ACCESSIBILITY_PREFS_URL)
            .spawn()
            .map(|_| ())
            .map_err(|err| format!("failed to open macOS Accessibility settings: {}", err))
    }
    #[cfg(not(target_os = "macos"))]
    {
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn requires_permission_is_inverse_of_trusted_on_macos() {
        #[cfg(target_os = "macos")]
        {
            assert_eq!(
                requires_accessibility_permission(),
                !is_accessibility_trusted()
            );
        }
        #[cfg(not(target_os = "macos"))]
        {
            assert!(is_accessibility_trusted());
            assert!(!requires_accessibility_permission());
        }
    }

    #[test]
    fn resolves_accessibility_settings_path_by_macos_major_version() {
        assert_eq!(parse_macos_major_version("27.2.1"), Some(27));
        assert_eq!(parse_macos_major_version("15.4"), Some(15));
        assert_eq!(
            accessibility_settings_path_for_major(27),
            "系统设置 → 隐私与安全 → 设备控制和数据访问"
        );
        assert_eq!(
            accessibility_settings_path_for_major(15),
            "系统设置 → 隐私与安全性 → 辅助功能"
        );
    }

    #[test]
    fn evaluates_click_wallpaper_reveals_desktop_preferences() {
        // Pre-Sonoma macOS did not have Click Wallpaper to Reveal Desktop
        assert!(!compute_click_wallpaper_reveals_desktop(13, None, None));
        // macOS 14+ defaults to Always when unset
        assert!(compute_click_wallpaper_reveals_desktop(15, None, None));
        assert!(compute_click_wallpaper_reveals_desktop(27, Some(true), Some(false)));
        // "Only in Stage Manager" -> inactive when Stage Manager is off, active when on
        assert!(!compute_click_wallpaper_reveals_desktop(27, Some(false), None));
        assert!(!compute_click_wallpaper_reveals_desktop(27, Some(false), Some(false)));
        assert!(compute_click_wallpaper_reveals_desktop(27, Some(false), Some(true)));
    }
}
