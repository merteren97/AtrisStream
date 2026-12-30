#[cfg(target_os = "windows")]
mod frameless_nc_guard {
    use core::ffi::c_void;
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_USE_IMMERSIVE_DARK_MODE,
    };
    use windows_sys::Win32::Graphics::Gdi::{
        GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTONEAREST,
    };
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IsIconic, IsZoomed, SetWindowPos, NCCALCSIZE_PARAMS, SWP_FRAMECHANGED, SWP_NOACTIVATE,
        SWP_NOMOVE, SWP_NOOWNERZORDER, SWP_NOSIZE, SWP_NOZORDER, WM_NCACTIVATE, WM_NCCALCSIZE,
        WM_NCDESTROY,
    };

    const SUBCLASS_ID: usize = 0x4154_524E;
    // COLORREF is 0x00BBGGRR — matches #111318 dark app surface
    const DARK_BORDER_COLORREF: u32 = 0x0018_1311;

    unsafe extern "system" fn frameless_nc_subclass_proc(
        hwnd: HWND,
        umsg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        uidsubclass: usize,
        _dwrefdata: usize,
    ) -> LRESULT {
        match umsg {
            // Keep tao's internal active/focus tracking intact while telling
            // DefWindowProcW (lParam = -1) not to repaint the legacy Win32
            // non-client caption strip when focus changes.
            WM_NCACTIVATE => {
                let nc_lparam = if IsIconic(hwnd) != 0 { lparam } else { -1 };
                DefSubclassProc(hwnd, WM_NCACTIVATE, wparam, nc_lparam)
            }
            // Make client area fill 100% of the undecorated window rect (no 7px white
            // left/right/bottom non-client border), while clamping maximized bounds to
            // the monitor work area so maximized windows don't bleed onto adjacent displays.
            WM_NCCALCSIZE => {
                if wparam != 0 && lparam != 0 && IsZoomed(hwnd) != 0 {
                    let params = &mut *(lparam as *mut NCCALCSIZE_PARAMS);
                    let monitor = MonitorFromWindow(hwnd, MONITOR_DEFAULTTONEAREST);
                    if !monitor.is_null() {
                        let mut mi: MONITORINFO = core::mem::zeroed();
                        mi.cbSize = core::mem::size_of::<MONITORINFO>() as u32;
                        if GetMonitorInfoW(monitor, &mut mi) != 0 {
                            params.rgrc[0] = mi.rcWork;
                        }
                    }
                }
                0
            }
            WM_NCDESTROY => {
                RemoveWindowSubclass(hwnd, Some(frameless_nc_subclass_proc), uidsubclass);
                DefSubclassProc(hwnd, umsg, wparam, lparam)
            }
            _ => DefSubclassProc(hwnd, umsg, wparam, lparam),
        }
    }

    pub fn install(window: &tauri::WebviewWindow) {
        if let Ok(hwnd) = window.hwnd() {
            unsafe {
                let raw_hwnd = hwnd.0 as HWND;
                let dark: i32 = 1;
                let _ = DwmSetWindowAttribute(
                    raw_hwnd,
                    DWMWA_USE_IMMERSIVE_DARK_MODE as u32,
                    &dark as *const i32 as *const c_void,
                    core::mem::size_of::<i32>() as u32,
                );
                let border_color = DARK_BORDER_COLORREF;
                let _ = DwmSetWindowAttribute(
                    raw_hwnd,
                    DWMWA_BORDER_COLOR as u32,
                    &border_color as *const u32 as *const c_void,
                    core::mem::size_of::<u32>() as u32,
                );
                SetWindowSubclass(
                    raw_hwnd,
                    Some(frameless_nc_subclass_proc),
                    SUBCLASS_ID,
                    0,
                );
                // Recompute the non-client frame immediately so zero-border layout takes effect.
                SetWindowPos(
                    raw_hwnd,
                    core::ptr::null_mut(),
                    0,
                    0,
                    0,
                    0,
                    SWP_FRAMECHANGED
                        | SWP_NOMOVE
                        | SWP_NOSIZE
                        | SWP_NOZORDER
                        | SWP_NOOWNERZORDER
                        | SWP_NOACTIVATE,
                );
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub fn configure_native_webview(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller2, ICoreWebView2Settings3, ICoreWebView2Settings5,
        ICoreWebView2Settings6, COREWEBVIEW2_COLOR,
    };
    use windows::core::Interface;

    frameless_nc_guard::install(window);

    let _ = window.with_webview(|webview| unsafe {
        let controller = webview.controller();

        if let Ok(controller2) = controller.cast::<ICoreWebView2Controller2>() {
            let _ = controller2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                A: 0,
                R: 0,
                G: 0,
                B: 0,
            });
        }

        if let Ok(core) = controller.CoreWebView2() {
            if let Ok(settings) = core.Settings() {
                let _ = settings.SetAreDefaultContextMenusEnabled(false);
                let _ = settings.SetIsZoomControlEnabled(false);
                let _ = settings.SetIsStatusBarEnabled(false);
                let _ = settings.SetIsBuiltInErrorPageEnabled(false);
                let _ = settings.SetAreDevToolsEnabled(cfg!(debug_assertions));

                if let Ok(settings3) = settings.cast::<ICoreWebView2Settings3>() {
                    let _ = settings3.SetAreBrowserAcceleratorKeysEnabled(false);
                }
                if let Ok(settings5) = settings.cast::<ICoreWebView2Settings5>() {
                    let _ = settings5.SetIsPinchZoomEnabled(false);
                }
                if let Ok(settings6) = settings.cast::<ICoreWebView2Settings6>() {
                    let _ = settings6.SetIsSwipeNavigationEnabled(false);
                }
            }
        }
    });
}

#[cfg(not(target_os = "windows"))]
pub fn configure_native_webview(_window: &tauri::WebviewWindow) {}
