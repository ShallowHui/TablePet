use super::{ClickCoords, ClickSourceEvent, GlobalClickSource, RawClickEvent};
use std::ffi::c_void;
use std::ptr;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{mpsc, Arc, Mutex, Once};
use std::thread::{self, JoinHandle};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

type CFMachPortRef = *mut c_void;
type CFRunLoopSourceRef = *mut c_void;
type CFRunLoopRef = *mut c_void;
type CFStringRef = *const c_void;
type CFNotificationCenterRef = *mut c_void;
type CGEventTapProxy = *mut c_void;
type CGEventRef = *mut c_void;

type CGEventTapCallBack = unsafe extern "C" fn(
    proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef;

type CFNotificationCallback = unsafe extern "C" fn(
    center: CFNotificationCenterRef,
    observer: *mut c_void,
    name: CFStringRef,
    object: *const c_void,
    user_info: *const c_void,
);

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
const K_CF_STRING_ENCODING_UTF8: u32 = 0x0800_0100;
const K_CF_NOTIFICATION_SUSPENSION_BEHAVIOR_DELIVER_IMMEDIATELY: isize = 4;

/// Heartbeat interval for re-validating Accessibility trust and mach port health while the tap runs.
const RUN_LOOP_SLICE_SECS: f64 = 0.2;
/// Brief cooldown after `com.apple.accessibility.api` while NO event tap is installed, allowing
/// `tccd` to flush revocation state before deciding whether to recreate the tap.
const REVERIFY_WAIT_MS: u64 = 250;
const REVERIFY_STEP_MS: u64 = 25;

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
    fn CGEventTapIsEnabled(tap: CFMachPortRef) -> bool;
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
    fn CFMachPortIsValid(port: CFMachPortRef) -> bool;
    fn CFMachPortInvalidate(port: CFMachPortRef);
    fn CFRunLoopGetCurrent() -> CFRunLoopRef;
    fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopRemoveSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopRunInMode(
        mode: CFStringRef,
        seconds: f64,
        return_after_source_handled: bool,
    ) -> i32;
    fn CFRunLoopStop(rl: CFRunLoopRef);
    fn CFRetain(cf: *const c_void) -> *const c_void;
    fn CFRelease(cf: *const c_void);
    fn CFStringCreateWithBytes(
        alloc: *const c_void,
        bytes: *const u8,
        num_bytes: isize,
        encoding: u32,
        is_external_representation: bool,
    ) -> CFStringRef;
    fn CFNotificationCenterGetDistributedCenter() -> CFNotificationCenterRef;
    fn CFNotificationCenterAddObserver(
        center: CFNotificationCenterRef,
        observer: *const c_void,
        call_back: CFNotificationCallback,
        name: CFStringRef,
        object: *const c_void,
        suspension_behavior: isize,
    );
    static kCFRunLoopCommonModes: CFStringRef;
    static kCFRunLoopDefaultMode: CFStringRef;
}

/// Process-lifetime distributed notification observer state.
/// Bug fix: revoking Accessibility permission while an active `kCGEventTapOptionDefault` tap is
/// attached causes macOS WindowServer to stall/freeze system-wide mouse input until the tap is
/// disabled and invalidated. Observing `com.apple.accessibility.api` on the main run loop wakes
/// the tap thread immediately via thread-safe `CFRunLoopStop` so the tap is torn down at once.
static ACCESSIBILITY_OBSERVER_ONCE: Once = Once::new();
static ACCESSIBILITY_OBSERVER_TOKEN: u8 = 0;
static ACCESSIBILITY_NOTIFICATION_EPOCH: AtomicU64 = AtomicU64::new(0);
static ACTIVE_TAP_RUN_LOOP: Mutex<Option<usize>> = Mutex::new(None);

unsafe extern "C" fn accessibility_changed_callback(
    _center: CFNotificationCenterRef,
    _observer: *mut c_void,
    _name: CFStringRef,
    _object: *const c_void,
    _user_info: *const c_void,
) {
    ACCESSIBILITY_NOTIFICATION_EPOCH.fetch_add(1, Ordering::SeqCst);
    if let Ok(guard) = ACTIVE_TAP_RUN_LOOP.lock() {
        if let Some(rl_addr) = *guard {
            CFRunLoopStop(rl_addr as CFRunLoopRef);
        }
    }
}

fn ensure_accessibility_observer_registered() {
    ACCESSIBILITY_OBSERVER_ONCE.call_once(|| {
        const NAME: &str = "com.apple.accessibility.api";
        // SAFETY: Registers a process-lifetime observer with a static non-null token on the
        // system distributed notification center, releasing the temporary CFString immediately.
        unsafe {
            let center = CFNotificationCenterGetDistributedCenter();
            if center.is_null() {
                return;
            }
            let cf_name = CFStringCreateWithBytes(
                ptr::null(),
                NAME.as_ptr(),
                NAME.len() as isize,
                K_CF_STRING_ENCODING_UTF8,
                false,
            );
            if cf_name.is_null() {
                return;
            }
            CFNotificationCenterAddObserver(
                center,
                (&ACCESSIBILITY_OBSERVER_TOKEN as *const u8).cast::<c_void>(),
                accessibility_changed_callback,
                cf_name,
                ptr::null(),
                K_CF_NOTIFICATION_SUSPENSION_BEHAVIOR_DELIVER_IMMEDIATELY,
            );
            CFRelease(cf_name);
        }
    });
}

struct TapContext {
    tx: mpsc::Sender<ClickSourceEvent>,
    tap_port: CFMachPortRef,
    run_loop: CFRunLoopRef,
    revoked: AtomicBool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum TapLoopExit {
    Stopped,
    ReverifyNeeded,
    Revoked,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

unsafe fn create_tap_port(ctx_ptr: *mut TapContext) -> CFMachPortRef {
    let mask = 1u64 << K_CG_EVENT_LEFT_MOUSE_DOWN;
    // Bug fix: on macOS 10.15+, `kCGEventTapOptionListenOnly` requires Input Monitoring
    // permission (`kTCCServiceListenEvent`) and returns NULL when only Accessibility
    // (`kTCCServiceAccessibility`) is granted. Use `kCGEventTapOptionDefault` first
    // (which works with Accessibility alone while our callback returns `event` untouched),
    // falling back to `ListenOnly` if needed.
    let tap = CGEventTapCreate(
        K_CG_SESSION_EVENT_TAP,
        K_CG_HEAD_INSERT_EVENT_TAP,
        K_CG_EVENT_TAP_OPTION_DEFAULT,
        mask,
        event_tap_callback,
        ctx_ptr.cast::<c_void>(),
    );
    if !tap.is_null() {
        return tap;
    }
    CGEventTapCreate(
        K_CG_SESSION_EVENT_TAP,
        K_CG_HEAD_INSERT_EVENT_TAP,
        K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
        mask,
        event_tap_callback,
        ctx_ptr.cast::<c_void>(),
    )
}

unsafe fn teardown_tap_port(rl: CFRunLoopRef, source: CFRunLoopSourceRef, tap: CFMachPortRef) {
    if !tap.is_null() && CFMachPortIsValid(tap) {
        CGEventTapEnable(tap, false);
        CFMachPortInvalidate(tap);
    }
    if !source.is_null() {
        CFRunLoopRemoveSource(rl, source, kCFRunLoopCommonModes);
        CFRelease(source);
    }
    if !tap.is_null() {
        CFRelease(tap);
    }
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

    // Bug fix: never re-enable the tap on `kCGEventTapDisabledByUserInput` (which macOS emits when
    // TCC revokes permission or the system forcibly disables the tap). Re-enabling an unauthorized
    // active tap blocks WindowServer's mouse event pipeline and freezes the entire desktop.
    if event_type == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT {
        ctx.revoked.store(true, Ordering::Release);
        if !ctx.tap_port.is_null() && CFMachPortIsValid(ctx.tap_port) {
            CGEventTapEnable(ctx.tap_port, false);
            CFMachPortInvalidate(ctx.tap_port);
        }
        if !ctx.run_loop.is_null() {
            CFRunLoopStop(ctx.run_loop);
        }
        return event;
    }

    if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT {
        // Bug fix: only re-enable after a transient timeout if Accessibility trust and the mach
        // port are both still valid; otherwise tear down immediately to avoid freezing desktop input.
        if !ctx.tap_port.is_null()
            && CFMachPortIsValid(ctx.tap_port)
            && crate::permissions::is_accessibility_trusted()
        {
            CGEventTapEnable(ctx.tap_port, true);
        } else {
            ctx.revoked.store(true, Ordering::Release);
            if !ctx.tap_port.is_null() && CFMachPortIsValid(ctx.tap_port) {
                CGEventTapEnable(ctx.tap_port, false);
                CFMachPortInvalidate(ctx.tap_port);
            }
            if !ctx.run_loop.is_null() {
                CFRunLoopStop(ctx.run_loop);
            }
        }
        return event;
    }

    if event_type == K_CG_EVENT_LEFT_MOUSE_DOWN && !event.is_null() {
        let loc = CGEventGetLocation(event);
        let flags = CGEventGetFlags(event);
        let alt_pressed = (flags & K_CG_EVENT_FLAG_MASK_ALTERNATE) != 0;

        let _ = ctx.tx.send(ClickSourceEvent::Click(RawClickEvent {
            coords: ClickCoords::Logical { x: loc.x, y: loc.y },
            alt_pressed,
            timestamp_ms: now_ms(),
        }));
    }

    event
}

fn sleep_interruptible(stop_flag: &AtomicBool, total_ms: u64) -> bool {
    let mut elapsed = 0;
    while elapsed < total_ms {
        if stop_flag.load(Ordering::Acquire) {
            return true;
        }
        let step = REVERIFY_STEP_MS.min(total_ms - elapsed);
        thread::sleep(Duration::from_millis(step));
        elapsed += step;
    }
    stop_flag.load(Ordering::Acquire)
}

pub struct MacOsClickTap {
    run_loop: usize,
    stop_flag: Arc<AtomicBool>,
    alive: Arc<AtomicBool>,
    handle: Option<JoinHandle<()>>,
}

impl MacOsClickTap {
    /// Starts a guarded `CGEventTap` for left mouse clicks on macOS.
    /// Returns `None` immediately without prompting if Accessibility permission has not been granted.
    pub fn start(tx: mpsc::Sender<ClickSourceEvent>) -> Option<Self> {
        if !crate::permissions::is_accessibility_trusted() {
            return None;
        }

        ensure_accessibility_observer_registered();

        let (ready_tx, ready_rx) = mpsc::sync_channel::<Option<usize>>(1);
        let stop_flag = Arc::new(AtomicBool::new(false));
        let alive = Arc::new(AtomicBool::new(true));
        let stop_for_thread = Arc::clone(&stop_flag);
        let alive_for_thread = Arc::clone(&alive);

        let handle = thread::Builder::new()
            .name("tablepet-macos-event-tap".to_string())
            .spawn(move || {
                // SAFETY: `ctx_ptr`, `tap`, `source`, and `rl` are owned by this thread and torn
                // down strictly before freeing `ctx_ptr` or clearing `ACTIVE_TAP_RUN_LOOP`.
                unsafe {
                    let rl = CFRunLoopGetCurrent();
                    let ctx_ptr = Box::into_raw(Box::new(TapContext {
                        tx,
                        tap_port: ptr::null_mut(),
                        run_loop: rl,
                        revoked: AtomicBool::new(false),
                    }));

                    let mut tap = create_tap_port(ctx_ptr);
                    if tap.is_null() {
                        eprintln!(
                            "[TablePet] CGEventTapCreate returned null even though AXIsProcessTrusted() was true"
                        );
                        alive_for_thread.store(false, Ordering::Release);
                        drop(Box::from_raw(ctx_ptr));
                        let _ = ready_tx.send(None);
                        return;
                    }

                    let mut source = CFMachPortCreateRunLoopSource(ptr::null(), tap, 0);
                    if source.is_null() {
                        teardown_tap_port(rl, ptr::null_mut(), tap);
                        alive_for_thread.store(false, Ordering::Release);
                        drop(Box::from_raw(ctx_ptr));
                        let _ = ready_tx.send(None);
                        return;
                    }

                    // Retain one reference for `MacOsClickTap::stop` so cross-thread stop is always valid.
                    CFRetain(rl as *const c_void);
                    if let Ok(mut guard) = ACTIVE_TAP_RUN_LOOP.lock() {
                        *guard = Some(rl as usize);
                    }

                    let mut observed_epoch =
                        ACCESSIBILITY_NOTIFICATION_EPOCH.load(Ordering::SeqCst);
                    let _ = ready_tx.send(Some(rl as usize));

                    let mut revoked = false;
                    loop {
                        (*ctx_ptr).tap_port = tap;
                        (*ctx_ptr).revoked.store(false, Ordering::Release);
                        CFRunLoopAddSource(rl, source, kCFRunLoopCommonModes);
                        CGEventTapEnable(tap, true);

                        // Bug fix: run the CFRunLoop in short 200ms slices instead of blocking
                        // indefinitely in `CFRunLoopRun()`, so runtime TCC revocation is caught
                        // immediately via `com.apple.accessibility.api` AND within <=200ms via
                        // `AXIsProcessTrusted()` / `CFMachPortIsValid()` / `CGEventTapIsEnabled()`.
                        let exit_reason = loop {
                            if stop_for_thread.load(Ordering::Acquire) {
                                break TapLoopExit::Stopped;
                            }

                            CFRunLoopRunInMode(kCFRunLoopDefaultMode, RUN_LOOP_SLICE_SECS, false);

                            if stop_for_thread.load(Ordering::Acquire) {
                                break TapLoopExit::Stopped;
                            }
                            if (*ctx_ptr).revoked.load(Ordering::Acquire) {
                                break TapLoopExit::Revoked;
                            }

                            let current_epoch =
                                ACCESSIBILITY_NOTIFICATION_EPOCH.load(Ordering::SeqCst);
                            if current_epoch != observed_epoch {
                                break TapLoopExit::ReverifyNeeded;
                            }

                            if !crate::permissions::is_accessibility_trusted()
                                || !CFMachPortIsValid(tap)
                                || !CGEventTapIsEnabled(tap)
                            {
                                break TapLoopExit::Revoked;
                            }
                        };

                        // Always disable, detach, and invalidate the active tap BEFORE waiting or
                        // checking anything else so WindowServer's input pipeline is never blocked.
                        (*ctx_ptr).tap_port = ptr::null_mut();
                        teardown_tap_port(rl, source, tap);

                        match exit_reason {
                            TapLoopExit::Stopped => break,
                            TapLoopExit::Revoked => {
                                revoked = true;
                                break;
                            }
                            TapLoopExit::ReverifyNeeded => {
                                // While NO event tap is installed, wait briefly for `tccd` to finish
                                // updating TCC state; only recreate the tap if still trusted AND
                                // `CGEventTapCreate` succeeds against live TCC.
                                if sleep_interruptible(&stop_for_thread, REVERIFY_WAIT_MS) {
                                    break;
                                }
                                observed_epoch =
                                    ACCESSIBILITY_NOTIFICATION_EPOCH.load(Ordering::SeqCst);

                                if !crate::permissions::is_accessibility_trusted() {
                                    revoked = true;
                                    break;
                                }

                                tap = create_tap_port(ctx_ptr);
                                if tap.is_null() {
                                    revoked = true;
                                    break;
                                }
                                source = CFMachPortCreateRunLoopSource(ptr::null(), tap, 0);
                                if source.is_null() {
                                    teardown_tap_port(rl, ptr::null_mut(), tap);
                                    revoked = true;
                                    break;
                                }
                            }
                        }
                    }

                    if let Ok(mut guard) = ACTIVE_TAP_RUN_LOOP.lock() {
                        if *guard == Some(rl as usize) {
                            *guard = None;
                        }
                    }

                    alive_for_thread.store(false, Ordering::Release);
                    if revoked && !stop_for_thread.load(Ordering::Acquire) {
                        let _ = (*ctx_ptr).tx.send(ClickSourceEvent::Revoked);
                    }
                    drop(Box::from_raw(ctx_ptr));
                }
            })
            .ok()?;

        match ready_rx.recv() {
            Ok(Some(run_loop)) => Some(Self {
                run_loop,
                stop_flag,
                alive,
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
    fn is_alive(&self) -> bool {
        self.alive.load(Ordering::Acquire)
    }

    fn stop(&mut self) {
        self.stop_flag.store(true, Ordering::Release);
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
        self.alive.store(false, Ordering::Release);
    }
}

impl Drop for MacOsClickTap {
    fn drop(&mut self) {
        self.stop();
    }
}
