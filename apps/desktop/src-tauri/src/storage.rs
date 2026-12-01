use std::fs;
use std::path::{Path, PathBuf};

/// Resolved local storage locations for the desktop app.
#[derive(Debug, Clone)]
pub struct DataPaths {
    pub store_file: PathBuf,
    pub webview_dir: PathBuf,
}

fn ensure_writable_dir(dir: &Path) -> bool {
    if fs::create_dir_all(dir).is_err() {
        return false;
    }
    let probe = dir.join(".tablepet-write-probe");
    match fs::OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(true)
        .open(&probe)
    {
        Ok(_) => {
            let _ = fs::remove_file(&probe);
            true
        }
        Err(_) => false,
    }
}

/// Prefers `<install_dir>/data/` so both `tablepet.json` and WebView2 cache stay beside the
/// executable instead of consuming C: drive user profile space. Falls back to `fallback_dir`
/// when the installation directory is read-only (e.g. Program Files without elevation).
/// On non-Windows platforms (macOS WKWebView), the `webview2` directory is not created on disk.
pub fn resolve_data_paths(exe_dir: Option<&Path>, fallback_dir: &Path) -> DataPaths {
    if let Some(dir) = exe_dir {
        let portable_dir = dir.join("data");
        if ensure_writable_dir(&portable_dir) {
            let webview_dir = portable_dir.join("webview2");
            #[cfg(target_os = "windows")]
            let _ = fs::create_dir_all(&webview_dir);
            return DataPaths {
                store_file: portable_dir.join("tablepet.json"),
                webview_dir,
            };
        }
    }

    let _ = fs::create_dir_all(fallback_dir);
    let webview_dir = fallback_dir.join("webview2");
    #[cfg(target_os = "windows")]
    let _ = fs::create_dir_all(&webview_dir);
    DataPaths {
        store_file: fallback_dir.join("tablepet.json"),
        webview_dir,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0);
        let dir = std::env::temp_dir().join(format!("{}_{}_{}", prefix, std::process::id(), nanos));
        fs::create_dir_all(&dir).expect("create temp test dir");
        dir
    }

    #[test]
    fn uses_install_data_subdir_when_executable_dir_is_writable() {
        let exe_dir = make_temp_dir("tablepet_exe");
        let fallback_dir = make_temp_dir("tablepet_fallback");

        let paths = resolve_data_paths(Some(&exe_dir), &fallback_dir);
        assert_eq!(paths.store_file, exe_dir.join("data").join("tablepet.json"));
        assert_eq!(paths.webview_dir, exe_dir.join("data").join("webview2"));

        let _ = fs::remove_dir_all(&exe_dir);
        let _ = fs::remove_dir_all(&fallback_dir);
    }

    #[test]
    fn falls_back_when_executable_dir_is_missing() {
        let fallback_dir = make_temp_dir("tablepet_fallback_only");

        let paths = resolve_data_paths(None, &fallback_dir);
        assert_eq!(paths.store_file, fallback_dir.join("tablepet.json"));
        assert_eq!(paths.webview_dir, fallback_dir.join("webview2"));
        #[cfg(not(target_os = "windows"))]
        assert!(!paths.webview_dir.exists());

        let _ = fs::remove_dir_all(&fallback_dir);
    }
}
