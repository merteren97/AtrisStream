use raw_window_handle::{HasWindowHandle, RawWindowHandle};
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc,
};
use tauri::{AppHandle, Manager, WebviewWindow};

#[cfg(target_os = "windows")]
mod platform {
    use super::*;
    use std::sync::Once;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
    use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, CreateSolidBrush};
    use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows_sys::Win32::System::Threading::GetCurrentThreadId;
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, GetClientRect, GetWindowThreadProcessId,
        IsIconic, IsWindowVisible, PostMessageW, RegisterClassExW, SetWindowPos, ShowWindow,
        CS_HREDRAW, CS_OWNDC, CS_VREDRAW, HTTRANSPARENT, MA_NOACTIVATE, SWP_NOACTIVATE,
        SWP_SHOWWINDOW, SW_HIDE, WM_ACTIVATE, WM_CLOSE, WM_DPICHANGED, WM_MOUSEACTIVATE, WM_MOVE,
        WM_NCHITTEST, WM_SHOWWINDOW, WM_SIZE, WM_WINDOWPOSCHANGED, WNDCLASSEXW, WS_DISABLED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT, WS_POPUP,
    };

    const HOST_CLASS_NAME: &[u16] = &[
        b'A' as u16,
        b't' as u16,
        b'r' as u16,
        b'i' as u16,
        b's' as u16,
        b'M' as u16,
        b'p' as u16,
        b'v' as u16,
        b'H' as u16,
        b'o' as u16,
        b's' as u16,
        b't' as u16,
        0,
    ];

    const SUBCLASS_ID: usize = 0x4154_5249;
    static REGISTER_CLASS: Once = Once::new();

    struct SubclassState {
        video_hwnd: isize,
        top_inset_bits: Arc<AtomicU64>,
        scale_factor_bits: Arc<AtomicU64>,
    }

    unsafe extern "system" fn host_wndproc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
    ) -> LRESULT {
        match msg {
            WM_NCHITTEST => HTTRANSPARENT as LRESULT,
            WM_MOUSEACTIVATE => MA_NOACTIVATE as LRESULT,
            _ => DefWindowProcW(hwnd, msg, wparam, lparam),
        }
    }

    unsafe extern "system" fn tauri_subclass_proc(
        hwnd: HWND,
        umsg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _uidsubclass: usize,
        dwrefdata: usize,
    ) -> LRESULT {
        let res = DefSubclassProc(hwnd, umsg, wparam, lparam);
        if dwrefdata != 0 {
            let state = &*(dwrefdata as *const SubclassState);
            match umsg {
                WM_DPICHANGED => {
                    let new_dpi = (wparam & 0xFFFF) as f64;
                    if new_dpi > 0.0 {
                        state
                            .scale_factor_bits
                            .store((new_dpi / 96.0).to_bits(), Ordering::Relaxed);
                    }
                    sync_video_window_bounds(
                        hwnd,
                        state.video_hwnd as HWND,
                        f64::from_bits(state.scale_factor_bits.load(Ordering::Relaxed)),
                        f64::from_bits(state.top_inset_bits.load(Ordering::Relaxed)),
                    );
                }
                WM_WINDOWPOSCHANGED | WM_MOVE | WM_SIZE | WM_SHOWWINDOW | WM_ACTIVATE => {
                    sync_video_window_bounds(
                        hwnd,
                        state.video_hwnd as HWND,
                        f64::from_bits(state.scale_factor_bits.load(Ordering::Relaxed)),
                        f64::from_bits(state.top_inset_bits.load(Ordering::Relaxed)),
                    );
                }
                _ => {}
            }
        }
        res
    }

    fn ensure_class_registered() {
        REGISTER_CLASS.call_once(|| unsafe {
            let hinstance = GetModuleHandleW(std::ptr::null());
            // COLORREF 0x00BBGGRR for #0B0E14
            let bg_brush = CreateSolidBrush(0x0014_0E0B);
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                style: CS_OWNDC | CS_HREDRAW | CS_VREDRAW,
                lpfnWndProc: Some(host_wndproc),
                cbClsExtra: 0,
                cbWndExtra: 0,
                hInstance: hinstance,
                hIcon: std::ptr::null_mut(),
                hCursor: std::ptr::null_mut(),
                hbrBackground: bg_brush,
                lpszMenuName: std::ptr::null(),
                lpszClassName: HOST_CLASS_NAME.as_ptr(),
                hIconSm: std::ptr::null_mut(),
            };
            RegisterClassExW(&wc);
        });
    }

    fn run_on_window_thread<F, R>(
        app_handle: &AppHandle,
        tauri_hwnd: isize,
        f: F,
    ) -> Result<R, String>
    where
        F: FnOnce() -> Result<R, String> + Send + 'static,
        R: Send + 'static,
    {
        let owner_tid =
            unsafe { GetWindowThreadProcessId(tauri_hwnd as HWND, std::ptr::null_mut()) };
        let current_tid = unsafe { GetCurrentThreadId() };
        if owner_tid != 0 && owner_tid == current_tid {
            return f();
        }

        let (tx, rx) = std::sync::mpsc::sync_channel(1);
        app_handle
            .run_on_main_thread(move || {
                let _ = tx.send(f());
            })
            .map_err(|e| format!("Failed to dispatch to main UI thread: {e}"))?;

        rx.recv()
            .map_err(|e| format!("Main UI thread dropped embed response: {e}"))?
    }

    unsafe fn sync_video_window_bounds(
        tauri_hwnd: HWND,
        video_hwnd: HWND,
        scale_factor: f64,
        top_inset_logical: f64,
    ) {
        if tauri_hwnd.is_null() || video_hwnd.is_null() {
            return;
        }
        if IsIconic(tauri_hwnd) != 0 || IsWindowVisible(tauri_hwnd) == 0 {
            ShowWindow(video_hwnd, SW_HIDE);
            return;
        }

        let mut rc = RECT {
            left: 0,
            top: 0,
            right: 0,
            bottom: 0,
        };
        if GetClientRect(tauri_hwnd, &mut rc) == 0 {
            return;
        }

        let mut pt = POINT {
            x: rc.left,
            y: rc.top,
        };
        if ClientToScreen(tauri_hwnd, &mut pt) == 0 {
            return;
        }

        let client_w = (rc.right - rc.left).max(1);
        let client_h = (rc.bottom - rc.top).max(1);
        let top_px = (top_inset_logical.max(0.0) * scale_factor.max(1.0)).round() as i32;
        let clamped_top = top_px.clamp(0, client_h.saturating_sub(1));
        let x = pt.x;
        let y = pt.y + clamped_top;
        let w = client_w;
        let h = (client_h - clamped_top).max(1);

        SetWindowPos(
            video_hwnd,
            tauri_hwnd,
            x,
            y,
            w,
            h,
            SWP_NOACTIVATE | SWP_SHOWWINDOW,
        );
    }

    pub struct PlatformHost {
        app_handle: AppHandle,
        tauri_hwnd: isize,
        video_hwnd: isize,
        subclass_state_ptr: usize,
        top_inset_bits: Arc<AtomicU64>,
        scale_factor_bits: Arc<AtomicU64>,
        detached: AtomicBool,
    }

    impl PlatformHost {
        pub fn attach(window: &WebviewWindow, top_inset_logical: f64) -> Result<Self, String> {
            let handle = window
                .window_handle()
                .map_err(|e| format!("Failed to acquire window handle: {e}"))?;

            let tauri_hwnd = match handle.as_raw() {
                RawWindowHandle::Win32(win32) => win32.hwnd.get(),
                _ => return Err("Expected Win32 window handle on Windows".to_string()),
            };

            let scale_factor = window.scale_factor().unwrap_or(1.0);
            let app_handle = window.app_handle().clone();
            let top_inset_bits = Arc::new(AtomicU64::new(top_inset_logical.to_bits()));
            let scale_factor_bits = Arc::new(AtomicU64::new(scale_factor.to_bits()));
            let sub_top = top_inset_bits.clone();
            let sub_scale = scale_factor_bits.clone();

            let (video_hwnd, subclass_state_ptr) =
                run_on_window_thread(&app_handle, tauri_hwnd, move || {
                    ensure_class_registered();
                    let hinstance = unsafe { GetModuleHandleW(std::ptr::null()) };
                    // Unowned borderless popup behind tauri_hwnd for native DWM compositing
                    let hwnd = unsafe {
                        CreateWindowExW(
                            WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT,
                            HOST_CLASS_NAME.as_ptr(),
                            std::ptr::null(),
                            WS_POPUP | WS_DISABLED,
                            0,
                            0,
                            1,
                            1,
                            std::ptr::null_mut(),
                            std::ptr::null_mut(),
                            hinstance,
                            std::ptr::null_mut(),
                        )
                    };
                    if hwnd.is_null() {
                        return Err("CreateWindowExW failed for libmpv host surface".to_string());
                    }

                    let state = Box::new(SubclassState {
                        video_hwnd: hwnd as isize,
                        top_inset_bits: sub_top,
                        scale_factor_bits: sub_scale,
                    });
                    let state_ptr = Box::into_raw(state) as usize;

                    let ok = unsafe {
                        SetWindowSubclass(
                            tauri_hwnd as HWND,
                            Some(tauri_subclass_proc),
                            SUBCLASS_ID,
                            state_ptr,
                        )
                    };
                    if ok == 0 {
                        unsafe {
                            drop(Box::from_raw(state_ptr as *mut SubclassState));
                            let _ = DestroyWindow(hwnd);
                        }
                        return Err("SetWindowSubclass failed for libmpv host tracking".to_string());
                    }

                    unsafe {
                        sync_video_window_bounds(
                            tauri_hwnd as HWND,
                            hwnd,
                            scale_factor,
                            top_inset_logical,
                        );
                    }

                    Ok((hwnd as isize, state_ptr))
                })?;

            Ok(Self {
                app_handle,
                tauri_hwnd,
                video_hwnd,
                subclass_state_ptr,
                top_inset_bits,
                scale_factor_bits,
                detached: AtomicBool::new(false),
            })
        }

        pub fn wid(&self) -> i64 {
            self.video_hwnd as i64
        }

        pub fn set_top_inset(&self, top_inset_logical: f64, scale_factor: Option<f64>) {
            self.top_inset_bits
                .store(top_inset_logical.to_bits(), Ordering::Relaxed);
            if let Some(sf) = scale_factor {
                self.scale_factor_bits.store(sf.to_bits(), Ordering::Relaxed);
            }
            self.apply_resize();
        }

        pub fn on_window_updated(&self, scale_factor: Option<f64>) {
            if let Some(sf) = scale_factor {
                self.scale_factor_bits.store(sf.to_bits(), Ordering::Relaxed);
            }
            self.apply_resize();
        }

        pub fn apply_resize(&self) {
            if self.detached.load(Ordering::Acquire) {
                return;
            }
            let tauri_hwnd = self.tauri_hwnd;
            let video_hwnd = self.video_hwnd;
            let scale_factor = f64::from_bits(self.scale_factor_bits.load(Ordering::Relaxed));
            let top_inset = f64::from_bits(self.top_inset_bits.load(Ordering::Relaxed));

            let _ = run_on_window_thread(&self.app_handle, tauri_hwnd, move || {
                unsafe {
                    sync_video_window_bounds(
                        tauri_hwnd as HWND,
                        video_hwnd as HWND,
                        scale_factor,
                        top_inset,
                    );
                }
                Ok(())
            });
        }

        pub fn detach(&self) {
            if self.detached.swap(true, Ordering::AcqRel) {
                return;
            }
            let tauri_hwnd = self.tauri_hwnd;
            let video_hwnd = self.video_hwnd;
            let state_ptr = self.subclass_state_ptr;
            if video_hwnd == 0 {
                return;
            }

            let cleanup = move || unsafe {
                let _ = RemoveWindowSubclass(
                    tauri_hwnd as HWND,
                    Some(tauri_subclass_proc),
                    SUBCLASS_ID,
                );
                if state_ptr != 0 {
                    drop(Box::from_raw(state_ptr as *mut SubclassState));
                }
                let _ = DestroyWindow(video_hwnd as HWND);
            };

            let owner_tid =
                unsafe { GetWindowThreadProcessId(tauri_hwnd as HWND, std::ptr::null_mut()) };
            let current_tid = unsafe { GetCurrentThreadId() };
            if owner_tid != 0 && owner_tid == current_tid {
                cleanup();
            } else if self.app_handle.run_on_main_thread(cleanup).is_err() {
                unsafe {
                    let _ = PostMessageW(video_hwnd as HWND, WM_CLOSE, 0, 0);
                }
            }
        }
    }

    impl Drop for PlatformHost {
        fn drop(&mut self) {
            self.detach();
        }
    }
}

#[cfg(not(target_os = "windows"))]
mod platform {
    use super::*;

    pub struct PlatformHost {
        wid: i64,
    }

    impl PlatformHost {
        pub fn attach(window: &WebviewWindow, _top_inset_logical: f64) -> Result<Self, String> {
            let handle = window
                .window_handle()
                .map_err(|e| format!("Failed to acquire window handle: {e}"))?;

            match handle.as_raw() {
                RawWindowHandle::Xlib(xlib) => Ok(Self {
                    wid: xlib.window as i64,
                }),
                RawWindowHandle::Xcb(xcb) => Ok(Self {
                    wid: xcb.window.get() as i64,
                }),
                RawWindowHandle::Wayland(_) => Err(
                    "Embedded libmpv playback is not supported on Wayland; falling back to WebView player."
                        .to_string(),
                ),
                RawWindowHandle::AppKit(_) => Err(
                    "Embedded libmpv playback is not supported in this macOS WebView; falling back to WebView player."
                        .to_string(),
                ),
                _ => Err(
                    "Embedded libmpv playback is not supported on this display backend."
                        .to_string(),
                ),
            }
        }

        pub fn wid(&self) -> i64 {
            self.wid
        }

        pub fn set_top_inset(&self, _top_inset_logical: f64, _scale_factor: Option<f64>) {}

        pub fn on_window_updated(&self, _scale_factor: Option<f64>) {}

        pub fn apply_resize(&self) {}

        pub fn detach(&self) {}
    }
}

#[derive(Clone)]
pub struct MpvEmbedHost {
    inner: Arc<platform::PlatformHost>,
}

impl MpvEmbedHost {
    pub fn attach(window: &WebviewWindow, top_inset_logical: f64) -> Result<Self, String> {
        let inner = platform::PlatformHost::attach(window, top_inset_logical)?;
        Ok(Self {
            inner: Arc::new(inner),
        })
    }

    pub fn wid(&self) -> i64 {
        self.inner.wid()
    }

    pub fn set_viewport(&self, top_inset_logical: f64, scale_factor: Option<f64>) {
        self.inner.set_top_inset(top_inset_logical, scale_factor);
    }

    pub fn on_window_updated(&self, scale_factor: Option<f64>) {
        self.inner.on_window_updated(scale_factor);
    }

    pub fn resize(&self) {
        self.inner.apply_resize();
    }

    pub fn detach(&self) {
        self.inner.detach();
    }
}
