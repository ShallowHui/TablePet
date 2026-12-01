use super::{ClickCoords, GlobalClickSource, RawClickEvent};
use std::ffi::c_void;
use std::ptr;
use std::sync::mpsc;
use std::thread::{self, JoinHandle};
use std::time::{SystemTime, UNIX_EPOCH};

type CFMachPortRef = *mut c_void;
type CFRunLoopSourceRef = *mut c_void;
type CFRunLoopRef = *mut c_void;
type CFStringRef = *const c_void;
type CGEventTapProxy = *mut c_void;
type CGEventRef = *mut c_void;

type CGEventTapCallBack = unsafe extern "C" fn(
    proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef;

#[repr(C)]
#[derive(Debug, Clone, Copy)]
struct CGPoint {
    x: f64,
    y: f64,
}

const K_CG_SESSION_EVENT_TAP: u32 = 1;
const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
const K_CG_EVENT_TAP_OPTION_DEFAULT: u32 = 0;
const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;
const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;
const K_CG_EVENT_FLAG_MASK_ALTERNATE: u64 = 0x0008_0000;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events_of_interest: u64,
        callback: CGEventTapCallBack,
        user_info: *mut c_void,
    ) -> CFMachPortRef;
    fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
    fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    fn CGEventGetFlags(event: CGEventRef) -> u64;
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFMachPortCreateRunLoopSource(
        allocator: *const c_void,
        port: CFMachPortRef,
        order: isize,
    ) -> CFRunLoopSourceRef;
    fn CFMachPortInvalidate(port: CFMachPortRef);
    fn CFRunLoopGetCurrent() -> CFRunLoopRef;
    fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopRemoveSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopRun();
    fn CFRunLoopStop(rl: CFRunLoopRef);
    fn CFRetain(cf: *const c_void) -> *const c_void;
    fn CFRelease(cf: *const c_void);
    static kCFRunLoopCommonModes: CFStringRef;
}

struct TapContext {
    tx: mpsc::Sender<RawClickEvent>,
    tap_port: CFMachPortRef,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

unsafe extern "C" fn event_tap_callback(
    _proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef {
    if user_info.is_null() {
        return event;
    }

    let ctx = &*(user_info as *const TapContext);

    if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
        || event_type == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
    {
        if !ctx.tap_port.is_null() {
            CGEventTapEnable(ctx.tap_port, true);
        }
        return event;
    }

    if event_type == K_CG_EVENT_LEFT_MOUSE_DOWN && !event.is_null() {
        let loc = CGEventGetLocation(event);
        let flags = CGEventGetFlags(event);
        let alt_pressed = (flags & K_CG_EVENT_FLAG_MASK_ALTERNATE) != 0;

        let _ = ctx.tx.send(RawClickEvent {
            coords: ClickCoords::Logical { x: loc.x, y: loc.y },
            alt_pressed,
            timestamp_ms: now_ms(),
        });
    }

    event
}

pub struct MacOsClickTap {
    run_loop: usize,
    handle: Option<JoinHandle<()>>,
}

impl MacOsClickTap {
    /// Starts a passive listen-only `CGEventTap` for left mouse clicks on macOS.
    /// Returns `None` immediately without prompting if Accessibility permission has not been granted.
    pub fn start(tx: mpsc::Sender<RawClickEvent>) -> Option<Self> {
        if !crate::permissions::is_accessibility_trusted() {
            return None;
        }

        let (ready_tx, ready_rx) = mpsc::sync_channel::<Option<usize>>(1);

        let handle = thread::Builder::new()
            .name("tablepet-macos-event-tap".to_string())
            .spawn(move || {
                let ctx_ptr = Box::into_raw(Box::new(TapContext {
                    tx,
                    tap_port: ptr::null_mut(),
                }));

                // SAFETY: `ctx_ptr` stays valid for the entire duration of `CFRunLoopRun()` and is
                // only freed after the mach port is invalidated and removed from the run loop.
                unsafe {
                    let mask = 1u64 << K_CG_EVENT_LEFT_MOUSE_DOWN;
                    // Bug fix: on macOS 10.15+, `kCGEventTapOptionListenOnly` requires Input Monitoring
                    // permission (`kTCCServiceListenEvent`) and returns NULL when only Accessibility
                    // (`kTCCServiceAccessibility`) is granted. Use `kCGEventTapOptionDefault` first
                    // (which works with Accessibility alone while our callback returns `event` untouched),
                    // falling back to `ListenOnly` if needed.
                    let mut tap = CGEventTapCreate(
                        K_CG_SESSION_EVENT_TAP,
                        K_CG_HEAD_INSERT_EVENT_TAP,
                        K_CG_EVENT_TAP_OPTION_DEFAULT,
                        mask,
                        event_tap_callback,
                        ctx_ptr as *mut c_void,
                    );
                    if tap.is_null() {
                        tap = CGEventTapCreate(
                            K_CG_SESSION_EVENT_TAP,
                            K_CG_HEAD_INSERT_EVENT_TAP,
                            K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                            mask,
                            event_tap_callback,
                            ctx_ptr as *mut c_void,
                        );
                    }

                    if tap.is_null() {
                        eprintln!(
                            "[TablePet] CGEventTapCreate returned null even though AXIsProcessTrusted() was true"
                        );
                        drop(Box::from_raw(ctx_ptr));
                        let _ = ready_tx.send(None);
                        return;
                    }

                    (*ctx_ptr).tap_port = tap;

                    let source = CFMachPortCreateRunLoopSource(ptr::null(), tap, 0);
                    if source.is_null() {
                        CFMachPortInvalidate(tap);
                        CFRelease(tap);
                        drop(Box::from_raw(ctx_ptr));
                        let _ = ready_tx.send(None);
                        return;
                    }

                    let rl = CFRunLoopGetCurrent();
                    // Retain one reference for `MacOsClickTap::stop` so cross-thread stop is always valid.
                    CFRetain(rl as *const c_void);
                    CFRunLoopAddSource(rl, source, kCFRunLoopCommonModes);
                    CGEventTapEnable(tap, true);

                    let _ = ready_tx.send(Some(rl as usize));

                    CFRunLoopRun();

                    CGEventTapEnable(tap, false);
                    CFRunLoopRemoveSource(rl, source, kCFRunLoopCommonModes);
                    CFMachPortInvalidate(tap);
                    CFRelease(source);
                    CFRelease(tap);
                    drop(Box::from_raw(ctx_ptr));
                }
            })
            .ok()?;

        match ready_rx.recv() {
            Ok(Some(run_loop)) => Some(Self {
                run_loop,
                handle: Some(handle),
            }),
            _ => {
                let _ = handle.join();
                None
            }
        }
    }
}

impl GlobalClickSource for MacOsClickTap {
    fn stop(&mut self) {
        if self.run_loop != 0 {
            let rl = self.run_loop as CFRunLoopRef;
            // SAFETY: `rl` was retained in `start` and is valid until released below after join.
            unsafe {
                CFRunLoopStop(rl);
            }
        }
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
        if self.run_loop != 0 {
            let rl = self.run_loop as *const c_void;
            // SAFETY: Balances the `CFRetain` performed when spawning the run loop thread.
            unsafe {
                CFRelease(rl);
            }
            self.run_loop = 0;
        }
    }
}
