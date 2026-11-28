#[cfg(target_os = "windows")]
pub fn configure_native_webview(window: &tauri::WebviewWindow) {
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller2, ICoreWebView2Settings3, ICoreWebView2Settings5,
        ICoreWebView2Settings6, COREWEBVIEW2_COLOR,
    };
    use windows::core::Interface;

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
