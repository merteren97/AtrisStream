#[cfg(target_os = "windows")]
mod frameless_nc_guard {
    use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass, SetWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        IsIconic, WM_NCACTIVATE, WM_NCCALCSIZE, WM_NCDESTROY, WM_NCPAINT,
    };

    const SUBCLASS_ID: usize = 0x4154_524E;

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
            // DefWindowProcW (lParam = -1) not to repaint the legacy Win32/Win7
            // non-client caption strip when focus changes or another monitor is clicked.
            WM_NCACTIVATE => {
                let nc_lparam = if IsIconic(hwnd) != 0 { lparam } else { -1 };
                DefSubclassProc(hwnd, WM_NCACTIVATE, wparam, nc_lparam)
            }
            // Suppress legacy GDI non-client caption/frame painting on undecorated windows.
            WM_NCPAINT => 0,
            // Ensure wParam == 0 keeps client rect == window rect on undecorated windows.
            WM_NCCALCSIZE if wparam == 0 => 0,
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
                SetWindowSubclass(
                    hwnd.0 as HWND,
                    Some(frameless_nc_subclass_proc),
                    SUBCLASS_ID,
                    0,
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
