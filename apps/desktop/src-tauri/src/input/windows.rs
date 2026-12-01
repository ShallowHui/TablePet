use super::{ClickCoords, ClickSourceEvent, GlobalClickSource, RawClickEvent};
use std::sync::{mpsc, Mutex, OnceLock};
use std::thread::{self, JoinHandle};
use std::time::{SystemTime, UNIX_EPOCH};
use windows::Win32::Foundation::{HINSTANCE, HWND, LPARAM, LRESULT, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_MENU};
use windows::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetMessageW, PostThreadMessageW, SetWindowsHookExW,
    TranslateMessage, UnhookWindowsHookEx, HHOOK, MSG, MSLLHOOKSTRUCT, WH_MOUSE_LL, WM_LBUTTONDOWN,
    WM_QUIT,
};

/// Global channel endpoint read by the Win32 low-level hook callback.
/// Callback only performs an O(1) try_lock + channel send so Windows never drops the hook.
static HOOK_SENDER: OnceLock<Mutex<Option<mpsc::Sender<ClickSourceEvent>>>> = OnceLock::new();

fn sender_slot() -> &'static Mutex<Option<mpsc::Sender<ClickSourceEvent>>> {
    HOOK_SENDER.get_or_init(|| Mutex::new(None))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

unsafe extern "system" fn low_level_mouse_proc(
    code: i32,
    wparam: WPARAM,
    lparam: LPARAM,
) -> LRESULT {
    if code >= 0 && wparam.0 as u32 == WM_LBUTTONDOWN {
        let info = *(lparam.0 as *const MSLLHOOKSTRUCT);
        let alt_pressed = (GetAsyncKeyState(i32::from(VK_MENU.0)) as u16 & 0x8000) != 0;

        if let Ok(guard) = sender_slot().try_lock() {
            if let Some(tx) = guard.as_ref() {
                let _ = tx.send(ClickSourceEvent::Click(RawClickEvent {
                    coords: ClickCoords::Physical {
                        x: f64::from(info.pt.x),
                        y: f64::from(info.pt.y),
                    },
                    alt_pressed,
                    timestamp_ms: now_ms(),
                }));
            }
        }
    }

    CallNextHookEx(HHOOK::default(), code, wparam, lparam)
}

pub struct WindowsClickHook {
    thread_id: u32,
    handle: Option<JoinHandle<()>>,
}

impl WindowsClickHook {
    pub fn start(tx: mpsc::Sender<ClickSourceEvent>) -> Option<Self> {
        if let Ok(mut guard) = sender_slot().lock() {
            *guard = Some(tx);
        }

        let (ready_tx, ready_rx) = mpsc::sync_channel::<Option<u32>>(1);

        let handle = thread::Builder::new()
            .name("tablepet-win-mouse-hook".to_string())
            .spawn(move || {
                // SAFETY: SetWindowsHookExW installs a WH_MOUSE_LL hook whose callback only
                // forwards mouse-down coordinates over an mpsc channel, and UnhookWindowsHookEx
                // removes it before the thread exits.
                unsafe {
                    let hook = match SetWindowsHookExW(
                        WH_MOUSE_LL,
                        Some(low_level_mouse_proc),
                        HINSTANCE::default(),
                        0,
                    ) {
                        Ok(h) => h,
                        Err(_) => {
                            let _ = ready_tx.send(None);
                            return;
                        }
                    };

                    let tid = GetCurrentThreadId();
                    let _ = ready_tx.send(Some(tid));

                    let mut msg = MSG::default();
                    while GetMessageW(&mut msg, HWND::default(), 0, 0).as_bool() {
                        let _ = TranslateMessage(&msg);
                        DispatchMessageW(&msg);
                    }

                    let _ = UnhookWindowsHookEx(hook);
                }
            })
            .ok()?;

        match ready_rx.recv() {
            Ok(Some(thread_id)) => Some(Self {
                thread_id,
                handle: Some(handle),
            }),
            _ => {
                if let Ok(mut guard) = sender_slot().lock() {
                    *guard = None;
                }
                let _ = handle.join();
                None
            }
        }
    }
}

impl GlobalClickSource for WindowsClickHook {
    fn stop(&mut self) {
        if let Ok(mut guard) = sender_slot().lock() {
            *guard = None;
        }
        if self.thread_id != 0 {
            // SAFETY: Posting WM_QUIT to our dedicated hook thread breaks its GetMessageW loop.
            unsafe {
                let _ = PostThreadMessageW(self.thread_id, WM_QUIT, WPARAM(0), LPARAM(0));
            }
            self.thread_id = 0;
        }
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}
