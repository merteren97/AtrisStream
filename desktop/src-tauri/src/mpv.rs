use crate::mpv_embed::MpvEmbedHost;
use atris_core::{SubtitleAppearance, SubtitleTrack};
use libloading::Library;
use serde::{Deserialize, Serialize};
use std::{
    collections::HashMap,
    ffi::{c_char, c_double, c_int, c_void, CStr, CString},
    path::PathBuf,
    ptr,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread::{self, JoinHandle},
    time::{Duration, Instant},
};
use tauri::{Emitter, Manager, WebviewWindow};

const MPV_FORMAT_STRING: c_int = 1;
const MPV_FORMAT_FLAG: c_int = 3;
const MPV_FORMAT_INT64: c_int = 4;
const MPV_FORMAT_DOUBLE: c_int = 5;
const MPV_FORMAT_NODE: c_int = 6;
const MPV_FORMAT_NODE_ARRAY: c_int = 7;
const MPV_FORMAT_NODE_MAP: c_int = 8;

const MPV_EVENT_NONE: c_int = 0;
const MPV_EVENT_SHUTDOWN: c_int = 1;
const MPV_EVENT_END_FILE: c_int = 7;
const MPV_EVENT_COMMAND_REPLY: c_int = 5;
const SUBTITLE_REPLY: u64 = 1;
const MPV_EVENT_FILE_LOADED: c_int = 8;
const MPV_EVENT_PROPERTY_CHANGE: c_int = 22;

const MPV_END_FILE_REASON_EOF: c_int = 0;
const MPV_END_FILE_REASON_ERROR: c_int = 4;

const AMBIENT_REPLY: u64 = 2;
const MPV_FORMAT_BYTE_ARRAY: c_int = 9;

#[repr(C)]
struct MpvByteArray {
    data: *const u8,
    size: usize,
}

#[derive(Clone, Serialize)]
struct EdgeSample {
    aspect: f64,
    colors: Vec<u8>,
}

// The command reply owns the node and all its children until the next wait_event.
// Extract a small palette here. No frame crosses IPC or gets written to disk.
unsafe fn ambient_sample(event: &MpvEvent) -> Option<EdgeSample> {
    if event.error < 0 || event.event_id != MPV_EVENT_COMMAND_REPLY
        || event.reply_userdata != AMBIENT_REPLY {
        return None;
    }
    // mpv_event_command's first field is its mpv_node result.
    let result = event.data.cast::<MpvNode>().as_ref()?;
    if result.format != MPV_FORMAT_NODE_MAP { return None; }
    let map = result.u.list.as_ref()?;
    if !(1..=32).contains(&map.num) || map.keys.is_null() || map.values.is_null() {
        return None;
    }
    let (mut w, mut h, mut stride) = (0, 0, 0);
    let mut bytes = None;
    let mut bgr = false;
    for i in 0..map.num as usize {
        let key = *map.keys.add(i);
        if key.is_null() { return None; }
        let value = &*map.values.add(i);
        match (CStr::from_ptr(key).to_bytes(), value.format) {
            (b"w", MPV_FORMAT_INT64) => w = usize::try_from(value.u.int64).ok()?,
            (b"h", MPV_FORMAT_INT64) => h = usize::try_from(value.u.int64).ok()?,
            (b"stride", MPV_FORMAT_INT64) => stride = usize::try_from(value.u.int64).ok()?,
            (b"format", MPV_FORMAT_STRING) if !value.u.string.is_null() => {
                bgr = CStr::from_ptr(value.u.string).to_bytes() == b"bgr0";
            }
            (b"data", MPV_FORMAT_BYTE_ARRAY) => bytes = value.u.bytes.as_ref(),
            _ => {}
        }
    }
    let bytes = bytes?;
    if !bgr || bytes.data.is_null() || !(1..=32768).contains(&w) || !(1..=32768).contains(&h)
        || stride < w * 4 || stride.checked_mul(h)? > bytes.size || bytes.size > isize::MAX as usize {
        return None;
    }
    let pixels = std::slice::from_raw_parts(bytes.data, bytes.size);
    let mut colors = Vec::with_capacity(36);
    for edge in 0..4 {
        for band in 0..3 {
            let mut sum = [0u32; 3];
            for j in 0..12 {
                let along = band * 4 + j % 4;
                let across = if edge % 2 == 0 { j / 4 } else { 11 - j / 4 };
                let (x, y) = if edge < 2 { (across, along) } else { (along, across) };
                let index = ((2*y + 1)*h/24)*stride + ((2*x + 1)*w/24)*4;
                for channel in 0..3 {
                    sum[channel] += pixels[index + 2 - channel] as u32;
                }
            }
            colors.extend(sum.map(|v| (v / 12) as u8));
        }
    }
    Some(EdgeSample { aspect: w as f64 / h as f64, colors })
}

#[repr(C)]
struct MpvHandle {
    _private: [u8; 0],
}

#[repr(C)]
struct MpvEvent {
    event_id: c_int,
    error: c_int,
    reply_userdata: u64,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventProperty {
    name: *const c_char,
    format: c_int,
    data: *mut c_void,
}

#[repr(C)]
struct MpvEventEndFile {
    reason: c_int,
    error: c_int,
}

#[repr(C)]
union MpvNodeValue {
    bytes: *mut MpvByteArray,
    string: *mut c_char,
    flag: c_int,
    int64: i64,
    double: c_double,
    list: *mut MpvNodeList,
}

#[repr(C)]
struct MpvNode {
    u: MpvNodeValue,
    format: c_int,
}

#[repr(C)]
struct MpvNodeList {
    num: c_int,
    values: *mut MpvNode,
    keys: *mut *mut c_char,
}

#[derive(Clone, Copy)]
struct MpvHandlePtr(*mut MpvHandle);
unsafe impl Send for MpvHandlePtr {}
unsafe impl Sync for MpvHandlePtr {}

type FnMpvCreate = unsafe extern "C" fn() -> *mut MpvHandle;
type FnMpvSetOptionString =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int;
type FnMpvSetOption =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int;
type FnMpvInitialize = unsafe extern "C" fn(*mut MpvHandle) -> c_int;
type FnMpvCommandAsync = unsafe extern "C" fn(*mut MpvHandle, u64, *const *const c_char) -> c_int;
type FnMpvCommand = unsafe extern "C" fn(*mut MpvHandle, *const *const c_char) -> c_int;
type FnMpvSetPropertyString =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, *const c_char) -> c_int;
type FnMpvGetProperty =
    unsafe extern "C" fn(*mut MpvHandle, *const c_char, c_int, *mut c_void) -> c_int;
type FnMpvObserveProperty =
    unsafe extern "C" fn(*mut MpvHandle, u64, *const c_char, c_int) -> c_int;
type FnMpvWaitEvent = unsafe extern "C" fn(*mut MpvHandle, c_double) -> *mut MpvEvent;
type FnMpvTerminateDestroy = unsafe extern "C" fn(*mut MpvHandle);

struct MpvApi {
    _lib: Library,
    mpv_create: FnMpvCreate,
    mpv_set_option_string: FnMpvSetOptionString,
    mpv_set_option: FnMpvSetOption,
    mpv_initialize: FnMpvInitialize,
    mpv_command: FnMpvCommand,
    mpv_command_async: FnMpvCommandAsync,
    mpv_set_property_string: FnMpvSetPropertyString,
    mpv_get_property: FnMpvGetProperty,
    mpv_observe_property: FnMpvObserveProperty,
    mpv_wait_event: FnMpvWaitEvent,
    mpv_terminate_destroy: FnMpvTerminateDestroy,
}

unsafe impl Send for MpvApi {}
unsafe impl Sync for MpvApi {}

impl MpvApi {
    fn load(path: &str) -> Result<Self, String> {
        unsafe {
            let lib = Library::new(path)
                .map_err(|e| format!("Failed to load libmpv from '{path}': {e}"))?;

            let mpv_create = *lib
                .get::<FnMpvCreate>(b"mpv_create\0")
                .map_err(|e| format!("Missing mpv_create: {e}"))?;
            let mpv_set_option_string = *lib
                .get::<FnMpvSetOptionString>(b"mpv_set_option_string\0")
                .map_err(|e| format!("Missing mpv_set_option_string: {e}"))?;
            let mpv_set_option = *lib
                .get::<FnMpvSetOption>(b"mpv_set_option\0")
                .map_err(|e| format!("Missing mpv_set_option: {e}"))?;
            let mpv_initialize = *lib
                .get::<FnMpvInitialize>(b"mpv_initialize\0")
                .map_err(|e| format!("Missing mpv_initialize: {e}"))?;
            let mpv_command_async = *lib
                .get::<FnMpvCommandAsync>(b"mpv_command_async\0")
                .map_err(|e| format!("Missing mpv_command_async: {e}"))?;
            let mpv_command = *lib
                .get::<FnMpvCommand>(b"mpv_command\0")
                .map_err(|e| format!("Missing mpv_command: {e}"))?;
            let mpv_set_property_string = *lib
                .get::<FnMpvSetPropertyString>(b"mpv_set_property_string\0")
                .map_err(|e| format!("Missing mpv_set_property_string: {e}"))?;
            let mpv_get_property = *lib
                .get::<FnMpvGetProperty>(b"mpv_get_property\0")
                .map_err(|e| format!("Missing mpv_get_property: {e}"))?;
            let mpv_observe_property = *lib
                .get::<FnMpvObserveProperty>(b"mpv_observe_property\0")
                .map_err(|e| format!("Missing mpv_observe_property: {e}"))?;
            let mpv_wait_event = *lib
                .get::<FnMpvWaitEvent>(b"mpv_wait_event\0")
                .map_err(|e| format!("Missing mpv_wait_event: {e}"))?;
            let mpv_terminate_destroy = *lib
                .get::<FnMpvTerminateDestroy>(b"mpv_terminate_destroy\0")
                .map_err(|e| format!("Missing mpv_terminate_destroy: {e}"))?;

            Ok(Self {
                _lib: lib,
                mpv_create,
                mpv_set_option_string,
                mpv_set_option,
                mpv_initialize,
                mpv_command,
                mpv_command_async,
                mpv_set_property_string,
                mpv_get_property,
                mpv_observe_property,
                mpv_wait_event,
                mpv_terminate_destroy,
            })
        }
    }

    fn set_option_str(&self, ctx: *mut MpvHandle, name: &str, value: &str) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let c_val = CString::new(value).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.mpv_set_option_string)(ctx, c_name.as_ptr(), c_val.as_ptr()) };
        if rc < 0 {
            return Err(format!("mpv_set_option_string({name}) failed with {rc}"));
        }
        Ok(())
    }

    fn set_option_i64(&self, ctx: *mut MpvHandle, name: &str, mut value: i64) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let rc = unsafe {
            (self.mpv_set_option)(
                ctx,
                c_name.as_ptr(),
                MPV_FORMAT_INT64,
                (&mut value as *mut i64).cast::<c_void>(),
            )
        };
        if rc < 0 {
            return Err(format!("mpv_set_option({name}) failed with {rc}"));
        }
        Ok(())
    }

    fn set_option_string_list(
        &self,
        ctx: *mut MpvHandle,
        name: &str,
        items: &[String],
    ) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let c_items: Vec<CString> = items
            .iter()
            .map(|item| CString::new(item.as_str()).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?;
        let mut nodes: Vec<MpvNode> = c_items
            .iter()
            .map(|c| MpvNode {
                u: MpvNodeValue {
                    string: c.as_ptr() as *mut c_char,
                },
                format: MPV_FORMAT_STRING,
            })
            .collect();
        let mut list = MpvNodeList {
            num: nodes.len() as c_int,
            values: nodes.as_mut_ptr(),
            keys: ptr::null_mut(),
        };
        let mut root = MpvNode {
            u: MpvNodeValue { list: &mut list },
            format: MPV_FORMAT_NODE_ARRAY,
        };
        let rc = unsafe {
            (self.mpv_set_option)(
                ctx,
                c_name.as_ptr(),
                MPV_FORMAT_NODE,
                (&mut root as *mut MpvNode).cast::<c_void>(),
            )
        };
        if rc < 0 {
            return Err(format!("mpv_set_option({name}) failed with {rc}"));
        }
        Ok(())
    }

    fn set_property_str(&self, ctx: *mut MpvHandle, name: &str, value: &str) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let c_val = CString::new(value).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.mpv_set_property_string)(ctx, c_name.as_ptr(), c_val.as_ptr()) };
        if rc < 0 {
            return Err(format!("mpv_set_property_string({name}) failed with {rc}"));
        }
        Ok(())
    }

    fn get_property_f64(&self, ctx: *mut MpvHandle, name: &str) -> Option<f64> {
        let c_name = CString::new(name).ok()?;
        let mut val: c_double = 0.0;
        let rc = unsafe {
            (self.mpv_get_property)(
                ctx,
                c_name.as_ptr(),
                MPV_FORMAT_DOUBLE,
                (&mut val as *mut c_double).cast::<c_void>(),
            )
        };
        if rc >= 0 && val.is_finite() {
            Some(val)
        } else {
            None
        }
    }

    fn observe_property(
        &self,
        ctx: *mut MpvHandle,
        name: &str,
        format: c_int,
    ) -> Result<(), String> {
        let c_name = CString::new(name).map_err(|e| e.to_string())?;
        let rc = unsafe { (self.mpv_observe_property)(ctx, 0, c_name.as_ptr(), format) };
        if rc < 0 {
            return Err(format!("mpv_observe_property({name}) failed with {rc}"));
        }
        Ok(())
    }

    fn command(&self, ctx: *mut MpvHandle, args: &[&str]) -> Result<(), String> {
        self.dispatch(ctx, args, None)
    }

    fn dispatch(
        &self,
        ctx: *mut MpvHandle,
        args: &[&str],
        reply: Option<u64>,
    ) -> Result<(), String> {
        let c_strings: Vec<CString> = args
            .iter()
            .map(|a| CString::new(*a).map_err(|e| e.to_string()))
            .collect::<Result<Vec<_>, _>>()?;
        let mut ptrs: Vec<*const c_char> = c_strings.iter().map(|s| s.as_ptr()).collect();
        ptrs.push(ptr::null());
        let rc = unsafe {
            match reply {
                Some(id) => (self.mpv_command_async)(ctx, id, ptrs.as_ptr()),
                None => (self.mpv_command)(ctx, ptrs.as_ptr()),
            }
        };
        if rc < 0 {
            return Err(format!("mpv_command({args:?}) failed with {rc}"));
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlayerCapabilities {
    pub libmpv_available: bool,
    pub libmpv_path: Option<String>,
    pub install_hint: Option<String>,
    pub webview_proxy_port: u16,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MpvAudioTrack {
    pub id: i64,
    pub title: Option<String>,
    pub lang: Option<String>,
    pub selected: bool,
    #[serde(default)]
    pub original: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MpvSubtitleTrack {
    pub id: i64,
    pub title: Option<String>,
    pub lang: Option<String>,
    pub selected: bool,
    #[serde(default)]
    pub external: bool,
    #[serde(default)]
    pub external_filename: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvSubtitleError {
    pub url: String,
    pub label: String,
    pub code: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MpvPlaybackState {
    pub active: bool,
    pub paused: bool,
    pub buffering: bool,
    pub position_ms: i64,
    pub duration_ms: i64,
    pub volume: f64,
    pub speed: f64,
    pub eof_reached: bool,
    pub error: Option<String>,
    #[serde(default)]
    pub audio_tracks: Vec<MpvAudioTrack>,
    #[serde(default)]
    pub sub_tracks: Vec<MpvSubtitleTrack>,
}

impl Default for MpvPlaybackState {
    fn default() -> Self {
        Self {
            active: false,
            paused: false,
            buffering: false,
            position_ms: 0,
            duration_ms: 0,
            volume: 100.0,
            speed: 1.0,
            eof_reached: false,
            error: None,
            audio_tracks: Vec::new(),
            sub_tracks: Vec::new(),
        }
    }
}

struct ActiveSession {
    api: Arc<MpvApi>,
    handle: MpvHandlePtr,
    embed_host: MpvEmbedHost,
    stop_flag: Arc<AtomicBool>,
    event_thread: Option<JoinHandle<()>>,
}

pub struct MpvController {
    ambient: Arc<AtomicBool>,
    session: Mutex<Option<ActiveSession>>,
    state: Arc<Mutex<MpvPlaybackState>>,
}

impl Default for MpvController {
    fn default() -> Self {
        Self::new()
    }
}

impl MpvController {
    pub fn new() -> Self {
        Self {
            ambient: Arc::new(AtomicBool::new(false)),
            session: Mutex::new(None),
            state: Arc::new(Mutex::new(MpvPlaybackState::default())),
        }
    }

    pub fn set_ambient(&self, enabled: bool) {
        self.ambient.store(enabled, Ordering::Relaxed);
    }

    pub fn probe(webview_proxy_port: u16) -> PlayerCapabilities {
        if let Some((path, _lib)) = find_and_load_libmpv() {
            PlayerCapabilities {
                libmpv_available: true,
                libmpv_path: Some(path),
                install_hint: None,
                webview_proxy_port,
            }
        } else {
            PlayerCapabilities {
                libmpv_available: false,
                libmpv_path: None,
                install_hint: Some(platform_install_hint().to_string()),
                webview_proxy_port,
            }
        }
    }

    #[allow(clippy::too_many_arguments)]
    pub fn load(
        &self,
        window: WebviewWindow,
        top_inset_logical: f64,
        url: String,
        headers: HashMap<String, String>,
        resume_position_ms: Option<i64>,
        subtitles: Vec<SubtitleTrack>,
        subtitle_appearance: SubtitleAppearance,
        hardware_decoding: bool,
    ) -> Result<(), String> {
        let _ = self.stop();

        let (_path, api) = find_and_load_libmpv()
            .ok_or_else(|| format!("libmpv is not installed. {}", platform_install_hint()))?;
        let api = Arc::new(api);

        let embed_host = MpvEmbedHost::attach(&window, top_inset_logical)?;
        let wid = embed_host.wid();
        let app_handle = window.app_handle().clone();

        let ctx = unsafe { (api.mpv_create)() };
        if ctx.is_null() {
            embed_host.detach();
            return Err("mpv_create() returned null".to_string());
        }

        let init_res = (|| -> Result<(), String> {
            for (opt_name, opt_val) in build_embed_options(hardware_decoding) {
                api.set_option_str(ctx, opt_name, opt_val)?;
            }
            api.set_option_i64(ctx, "wid", wid)?;

            let formatted_headers = format_http_headers(&headers);
            if !formatted_headers.is_empty() {
                let _ = api.set_option_string_list(ctx, "http-header-fields", &formatted_headers);
            }
            // Keep allowed_extensions=ALL because upstream HLS providers (vumeto/bingr/flixcloud/etc.)
            // serve disguised media segments with image or arbitrary/obfuscated extensions (.png, .jpg,
            // .webp, .ico, .txt, extensionless CDN paths). Best-effort so older libmpv builds never fail init.
            let _ = api.set_option_str(ctx, "demuxer-lavf-o", "allowed_extensions=ALL");

            if let Some(pos_ms) = resume_position_ms.filter(|&ms| ms > 0) {
                let start_sec = format!("+{:.3}", pos_ms as f64 / 1000.0);
                let _ = api.set_option_str(ctx, "start", &start_sec);
            }

            for (name, val) in subtitle_appearance_properties(&subtitle_appearance) {
                let _ = api.set_option_str(ctx, name, &val);
            }

            let rc = unsafe { (api.mpv_initialize)(ctx) };
            if rc < 0 {
                return Err(format!("mpv_initialize() failed with {rc}"));
            }

            api.observe_property(ctx, "time-pos", MPV_FORMAT_DOUBLE)?;
            api.observe_property(ctx, "duration", MPV_FORMAT_DOUBLE)?;
            api.observe_property(ctx, "pause", MPV_FORMAT_FLAG)?;
            api.observe_property(ctx, "paused-for-cache", MPV_FORMAT_FLAG)?;
            api.observe_property(ctx, "volume", MPV_FORMAT_DOUBLE)?;
            api.observe_property(ctx, "speed", MPV_FORMAT_DOUBLE)?;
            api.observe_property(ctx, "track-list", MPV_FORMAT_NODE)?;

            Ok(())
        })();

        if let Err(err) = init_res {
            unsafe { (api.mpv_terminate_destroy)(ctx) };
            embed_host.detach();
            return Err(err);
        }

        if let Ok(mut st) = self.state.lock() {
            *st = MpvPlaybackState {
                active: true,
                paused: false,
                buffering: true,
                position_ms: resume_position_ms.unwrap_or(0),
                duration_ms: 0,
                volume: 100.0,
                speed: 1.0,
                eof_reached: false,
                error: None,
                audio_tracks: Vec::new(),
                sub_tracks: Vec::new(),
            };
            let _ = app_handle.emit("mpv-state", st.clone());
        }

        let stop_flag = Arc::new(AtomicBool::new(false));
        let thread_stop = stop_flag.clone();
        let ambient = self.ambient.clone();
        let thread_api = api.clone();
        let thread_state = self.state.clone();
        let handle_ptr = MpvHandlePtr(ctx);
        let mut pending_subtitles = subtitles.into_iter();

        const MAX_TIMING_RECOVERY_ATTEMPTS: u8 = 15;
        const TIMING_RECOVERY_INTERVAL: Duration = Duration::from_millis(200);

        let join_handle = thread::spawn(move || {
            let handle_ptr = handle_ptr;
            let ctx_ptr = handle_ptr.0;
            let mut file_loaded = false;
            let mut ambient_pending = false;
            let mut last_sample = None;
            let mut failures = 0;
            let mut last_check = Instant::now();
            let mut seen_time_pos = false;
            let mut seen_duration = false;
            let mut recovery_attempts: u8 = 0;
            let mut last_recovery_at = Instant::now();
            let mut in_flight_sub: Option<(String, String)> = None;
            // One outstanding command preserves track order without blocking timing events.
            let mut add_next_subtitle = |slot: &mut Option<(String, String)>| {
                for sub in pending_subtitles.by_ref() {
                    let args = ["sub-add", &sub.url, "auto", &sub.label, &sub.language];
                    if thread_api
                        .dispatch(ctx_ptr, &args, Some(SUBTITLE_REPLY))
                        .is_ok()
                    {
                        *slot = Some((sub.url, sub.label));
                        break;
                    }
                    let _ = app_handle.emit(
                        "mpv-subtitle-error",
                        MpvSubtitleError {
                            url: sub.url,
                            label: sub.label,
                            code: -1,
                        },
                    );
                }
            };

            while !thread_stop.load(Ordering::Relaxed) {
                let event_ptr = unsafe { (thread_api.mpv_wait_event)(ctx_ptr, 0.2) };
                if event_ptr.is_null() {
                    continue;
                }
                let ev = unsafe { &*event_ptr };
                match ev.event_id {
                    MPV_EVENT_NONE => {}
                    MPV_EVENT_SHUTDOWN => {
                        if let Ok(mut st) = thread_state.lock() {
                            st.active = false;
                            let _ = app_handle.emit("mpv-state", st.clone());
                        }
                        break;
                    }
                    MPV_EVENT_FILE_LOADED => {
                        file_loaded = true;
                        recovery_attempts = 0;
                        last_recovery_at = Instant::now();

                        if let Ok(mut st) = thread_state.lock() {
                            recover_missing_timing(
                                &thread_api,
                                ctx_ptr,
                                &mut st,
                                &mut seen_time_pos,
                                &mut seen_duration,
                            );
                            st.active = true;
                            st.buffering = false;
                            let _ = app_handle.emit("mpv-state", st.clone());
                        }

                        add_next_subtitle(&mut in_flight_sub);
                    }
                    MPV_EVENT_COMMAND_REPLY
                        if file_loaded && ev.reply_userdata == SUBTITLE_REPLY =>
                    {
                        if let Some((url, label)) = in_flight_sub.take() {
                            if ev.error < 0 {
                                let _ = app_handle.emit(
                                    "mpv-subtitle-error",
                                    MpvSubtitleError {
                                        url,
                                        label,
                                        code: ev.error,
                                    },
                                );
                            }
                        }
                        add_next_subtitle(&mut in_flight_sub);
                    }
                    MPV_EVENT_COMMAND_REPLY if ev.reply_userdata == AMBIENT_REPLY => {
                        ambient_pending = false;
                        if file_loaded && ambient.load(Ordering::Relaxed) {
                            let sample = unsafe { ambient_sample(ev) };
                            if sample.is_none() { last_sample = None; }
                            failures = if sample.is_some() { 0 } else { failures + 1 };
                            let _ = app_handle.emit("mpv-ambient", sample);
                        }
                    }
                    MPV_EVENT_END_FILE => {
                        file_loaded = false;
                        let (eof, err_msg) = if !ev.data.is_null() {
                            let end = unsafe { &*ev.data.cast::<MpvEventEndFile>() };
                            let is_eof = end.reason == MPV_END_FILE_REASON_EOF;
                            let err = if end.reason == MPV_END_FILE_REASON_ERROR {
                                Some(format!("mpv playback error (code {})", end.error))
                            } else {
                                None
                            };
                            (is_eof, err)
                        } else {
                            (false, None)
                        };
                        if let Ok(mut st) = thread_state.lock() {
                            st.active = false;
                            st.buffering = false;
                            st.eof_reached = eof;
                            if err_msg.is_some() {
                                st.error = err_msg;
                            }
                            let _ = app_handle.emit("mpv-state", st.clone());
                        }
                    }
                    MPV_EVENT_PROPERTY_CHANGE if !ev.data.is_null() => {
                        let prop = unsafe { &*ev.data.cast::<MpvEventProperty>() };
                        if !prop.name.is_null() && !prop.data.is_null() {
                            let name = unsafe { CStr::from_ptr(prop.name) }.to_string_lossy();
                            let mut changed = false;
                            if let Ok(mut st) = thread_state.lock() {
                                match (name.as_ref(), prop.format) {
                                    ("time-pos", MPV_FORMAT_DOUBLE) => {
                                        let val = unsafe { *prop.data.cast::<f64>() };
                                        if val.is_finite() {
                                            let first_time_pos = !seen_time_pos;
                                            seen_time_pos = true;
                                            let ms = seconds_to_ms(val);
                                            if (first_time_pos && ms != st.position_ms)
                                                || (ms - st.position_ms).abs() >= 250
                                            {
                                                st.position_ms = ms;
                                                changed = true;
                                            }
                                        }
                                    }
                                    ("duration", MPV_FORMAT_DOUBLE) => {
                                        let val = unsafe { *prop.data.cast::<f64>() };
                                        if val.is_finite() && val > 0.0 {
                                            seen_duration = true;
                                            let ms = seconds_to_ms(val);
                                            if st.duration_ms != ms {
                                                st.duration_ms = ms;
                                                changed = true;
                                            }
                                        }
                                    }
                                    ("pause", MPV_FORMAT_FLAG) => {
                                        let val = unsafe { *prop.data.cast::<c_int>() };
                                        st.paused = val != 0;
                                        changed = true;
                                    }
                                    ("paused-for-cache", MPV_FORMAT_FLAG) => {
                                        let val = unsafe { *prop.data.cast::<c_int>() };
                                        st.buffering = val != 0;
                                        changed = true;
                                    }
                                    ("volume", MPV_FORMAT_DOUBLE) => {
                                        st.volume = unsafe { *prop.data.cast::<f64>() };
                                        changed = true;
                                    }
                                    ("speed", MPV_FORMAT_DOUBLE) => {
                                        st.speed = unsafe { *prop.data.cast::<f64>() };
                                        changed = true;
                                    }
                                    ("track-list", MPV_FORMAT_NODE) => {
                                        let node = unsafe { &*prop.data.cast::<MpvNode>() };
                                        let (audio_tracks, sub_tracks) =
                                            unsafe { parse_tracks_from_node(node) };
                                        if st.audio_tracks != audio_tracks {
                                            st.audio_tracks = audio_tracks;
                                            changed = true;
                                        }
                                        if st.sub_tracks != sub_tracks {
                                            st.sub_tracks = sub_tracks;
                                            changed = true;
                                        }
                                    }
                                    _ => {}
                                }
                                if changed {
                                    let _ = app_handle.emit("mpv-state", st.clone());
                                }
                            }
                        }
                    }
                    _ => {}
                }

                // At most one async frame read in flight. Skip full-frame, paused
                // and unchanged pictures; retry transient decoder startup failures.
                if !ambient.load(Ordering::Relaxed) {
                    failures = 0;
                    last_sample = None;
                } else if file_loaded && !ambient_pending && failures < 3 &&
                    last_check.elapsed() >= Duration::from_millis(1500) {
                    last_check = Instant::now();
                    let position = thread_state.lock().ok().map(|s| s.position_ms);
                    let aspect = thread_api.get_property_f64(ctx_ptr, "video-params/aspect");
                    let width = thread_api.get_property_f64(ctx_ptr, "osd-width");
                    let height = thread_api.get_property_f64(ctx_ptr, "osd-height");
                    let fills = matches!((width,height,aspect), (Some(w),Some(h),Some(a))
                        if h > 0.0 && (w-h*a).abs() < 2.0);
                    let key = (position, width, height);
                    if !fills && last_sample != Some(key) {
                        ambient_pending = thread_api.dispatch(ctx_ptr,
                            &["screenshot-raw", "video"], Some(AMBIENT_REPLY)).is_ok();
                        if ambient_pending {
                            last_sample = Some(key);
                        } else {
                            failures += 1;
                            let _ = app_handle.emit("mpv-ambient", Option::<EdgeSample>::None);
                        }
                    }
                }

                if file_loaded
                    && (!seen_time_pos || !seen_duration)
                    && recovery_attempts < MAX_TIMING_RECOVERY_ATTEMPTS
                    && last_recovery_at.elapsed() >= TIMING_RECOVERY_INTERVAL
                {
                    recovery_attempts += 1;
                    last_recovery_at = Instant::now();
                    if let Ok(mut st) = thread_state.lock() {
                        if recover_missing_timing(
                            &thread_api,
                            ctx_ptr,
                            &mut st,
                            &mut seen_time_pos,
                            &mut seen_duration,
                        ) {
                            let _ = app_handle.emit("mpv-state", st.clone());
                        }
                    }
                }
            }
        });

        // Register ActiveSession BEFORE loadfile so stop()/resize_viewport() work during slow loads
        {
            let mut guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
            *guard = Some(ActiveSession {
                api: api.clone(),
                handle: handle_ptr,
                embed_host,
                stop_flag,
                event_thread: Some(join_handle),
            });
        }

        if let Err(err) = api.command(ctx, &["loadfile", &url, "replace"]) {
            let _ = self.stop();
            return Err(err);
        }

        Ok(())
    }

    pub fn resize_viewport(&self, top_inset_logical: f64, scale_factor: Option<f64>) {
        let host = self
            .session
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|s| s.embed_host.clone()));
        if let Some(host) = host {
            host.set_viewport(top_inset_logical, scale_factor);
        }
    }

    #[cfg(test)]
    pub fn on_window_resized(&self) {
        self.on_window_updated(None);
    }

    pub fn on_window_updated(&self, scale_factor: Option<f64>) {
        let host = self
            .session
            .lock()
            .ok()
            .and_then(|guard| guard.as_ref().map(|s| s.embed_host.clone()));
        if let Some(host) = host {
            host.on_window_updated(scale_factor);
        }
    }

    pub fn set_paused(&self, paused: bool) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        sess.api
            .set_property_str(sess.handle.0, "pause", if paused { "yes" } else { "no" })
    }

    pub fn seek(&self, position_ms: i64) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        let secs = format!("{:.3}", position_ms.max(0) as f64 / 1000.0);
        sess.api.command(sess.handle.0, &["seek", &secs, "absolute"])
    }

    pub fn set_volume(&self, volume: f64) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        let clamped = volume.clamp(0.0, 100.0);
        sess.api
            .set_property_str(sess.handle.0, "volume", &format!("{clamped:.1}"))
    }

    pub fn set_speed(&self, speed: f64) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        let clamped = speed.clamp(0.25, 4.0);
        sess.api
            .set_property_str(sess.handle.0, "speed", &format!("{clamped:.2}"))
    }

    pub fn select_subtitle(&self, track_id: Option<String>) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        let val = track_id.unwrap_or_else(|| "no".to_string());
        sess.api.set_property_str(sess.handle.0, "sid", &val)
    }

    pub fn select_audio(&self, track_id: Option<String>) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        let val = track_id.unwrap_or_else(|| "auto".to_string());
        sess.api.set_property_str(sess.handle.0, "aid", &val)
    }

    pub fn add_subtitle(
        &self,
        url: &str,
        label: Option<&str>,
        lang: Option<&str>,
    ) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        match (label, lang) {
            (Some(title), Some(l)) => {
                sess.api
                    .command(sess.handle.0, &["sub-add", url, "auto", title, l])
            }
            (Some(title), None) => sess.api.command(sess.handle.0, &["sub-add", url, "auto", title]),
            _ => sess.api.command(sess.handle.0, &["sub-add", url, "auto"]),
        }
    }

    pub fn set_sub_delay(&self, delay_secs: f64) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        let clamped = if delay_secs.is_finite() {
            delay_secs.clamp(-120.0, 120.0)
        } else {
            0.0
        };
        sess.api
            .set_property_str(sess.handle.0, "sub-delay", &format!("{clamped:.2}"))
    }

    pub fn set_audio_delay(&self, delay_secs: f64) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        let clamped = if delay_secs.is_finite() {
            delay_secs.clamp(-5.0, 5.0)
        } else {
            0.0
        };
        sess.api
            .set_property_str(sess.handle.0, "audio-delay", &format!("{clamped:.3}"))
    }

    pub fn update_subtitle_appearance(&self, appearance: &SubtitleAppearance) -> Result<(), String> {
        let guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
        let sess = guard.as_ref().ok_or("No active mpv session")?;
        for (name, val) in subtitle_appearance_properties(appearance) {
            sess.api.set_property_str(sess.handle.0, name, &val)?;
        }
        Ok(())
    }

    pub fn stop(&self) -> Result<(), String> {
        let mut sess_opt = {
            let mut guard = self.session.lock().map_err(|_| "Session lock poisoned")?;
            guard.take()
        };

        if let Some(ref mut sess) = sess_opt {
            sess.stop_flag.store(true, Ordering::Release);
            let _ = sess.api.command(sess.handle.0, &["quit"]);
            if let Some(jh) = sess.event_thread.take() {
                let _ = jh.join();
            }
            unsafe {
                (sess.api.mpv_terminate_destroy)(sess.handle.0);
            }
            sess.embed_host.detach();
        }

        if let Ok(mut st) = self.state.lock() {
            st.active = false;
            st.buffering = false;
        }
        Ok(())
    }

    pub fn get_state(&self) -> MpvPlaybackState {
        self.state
            .lock()
            .map(|s| s.clone())
            .unwrap_or_default()
    }
}

impl Drop for MpvController {
    fn drop(&mut self) {
        let _ = self.stop();
    }
}

fn seconds_to_ms(val: f64) -> i64 {
    (val * 1000.0).round().max(0.0) as i64
}

fn recover_missing_timing(
    api: &MpvApi,
    ctx: *mut MpvHandle,
    st: &mut MpvPlaybackState,
    seen_time_pos: &mut bool,
    seen_duration: &mut bool,
) -> bool {
    let mut changed = false;
    if !*seen_time_pos {
        if let Some(val) = api.get_property_f64(ctx, "time-pos") {
            *seen_time_pos = true;
            let ms = seconds_to_ms(val);
            if st.position_ms != ms {
                st.position_ms = ms;
                changed = true;
            }
        }
    }
    if !*seen_duration {
        if let Some(val) = api.get_property_f64(ctx, "duration") {
            if val > 0.0 {
                *seen_duration = true;
                let ms = seconds_to_ms(val);
                if st.duration_ms != ms {
                    st.duration_ms = ms;
                    changed = true;
                }
            }
        }
    }
    changed
}

fn candidate_lib_paths() -> Vec<String> {
    let mut paths = Vec::new();
    let exe_dir: Option<PathBuf> = std::env::current_exe()
        .ok()
        .and_then(|p| p.parent().map(|d| d.to_path_buf()));

    #[cfg(target_os = "windows")]
    let names = ["lib/libmpv-2.dll", "libmpv-2.dll", "mpv-2.dll"];
    #[cfg(target_os = "macos")]
    let names = [
        "lib/libmpv.2.dylib",
        "/opt/homebrew/lib/libmpv.2.dylib",
        "/usr/local/lib/libmpv.2.dylib",
        "libmpv.2.dylib",
    ];
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    let names = ["lib/libmpv.so.2", "libmpv.so.2", "libmpv.so"];

    if let Some(dir) = exe_dir {
        for name in &names {
            if !name.starts_with('/') {
                let joined = dir.join(name);
                if joined.exists() {
                    paths.push(joined.to_string_lossy().to_string());
                }
            }
        }
    }
    #[cfg(all(debug_assertions, target_os = "windows"))]
    paths.push(concat!(env!("CARGO_MANIFEST_DIR"), "/lib/libmpv-2.dll").to_string());

    for name in names {
        paths.push(name.to_string());
    }
    paths
}

fn find_and_load_libmpv() -> Option<(String, MpvApi)> {
    for candidate in candidate_lib_paths() {
        if let Ok(api) = MpvApi::load(&candidate) {
            return Some((candidate, api));
        }
    }
    None
}

fn platform_install_hint() -> &'static str {
    #[cfg(target_os = "windows")]
    {
        "Run desktop/scripts/setup-libmpv.ps1 or place libmpv-2.dll in desktop/src-tauri/lib/."
    }
    #[cfg(target_os = "macos")]
    {
        "Install with `brew install mpv` (or run desktop/scripts/setup-libmpv.sh)."
    }
    #[cfg(all(not(target_os = "windows"), not(target_os = "macos")))]
    {
        "Install libmpv2 (`sudo apt install libmpv-dev` or `libmpv2`) to enable native playback."
    }
}

fn build_embed_options(hardware_decoding: bool) -> Vec<(&'static str, &'static str)> {
    let mut opts = vec![
        ("hwdec", if hardware_decoding { "auto-safe" } else { "no" }),
        ("demuxer-max-bytes", "64MiB"),
        ("cache", "yes"),
        ("keep-open", "no"),
        ("osc", "no"),
        ("osd-bar", "no"),
        ("border", "no"),
        ("window-dragging", "no"),
        ("input-default-bindings", "no"),
        ("input-vo-keyboard", "no"),
        ("cursor-autohide", "no"),
        ("force-window", "no"),
        ("background-color", "#000000"),
    ];
    #[cfg(target_os = "windows")]
    opts.push(("vo", "gpu"));
    opts
}

fn format_http_headers(headers: &HashMap<String, String>) -> Vec<String> {
    let mut pairs: Vec<(&String, &String)> = headers.iter().collect();
    pairs.sort_by(|a, b| a.0.cmp(b.0));
    pairs
        .into_iter()
        .filter_map(|(k, v)| {
            let clean_k = k.replace(['\r', '\n'], "").trim().to_string();
            let clean_v = v.replace(['\r', '\n'], "").trim().to_string();
            if clean_k.is_empty() {
                None
            } else {
                Some(format!("{clean_k}: {clean_v}"))
            }
        })
        .collect()
}

fn argb_to_mpv_hex(argb: i64) -> String {
    let val = argb as u32;
    format!("#{val:08X}")
}

fn subtitle_appearance_properties(appearance: &SubtitleAppearance) -> Vec<(&'static str, String)> {
    let font_size = if appearance.font_size_sp.is_finite() {
        (appearance.font_size_sp * 2.2).clamp(18.0, 96.0)
    } else {
        44.0
    };
    let offset_pct = if appearance.vertical_offset_pct.is_finite() {
        appearance.vertical_offset_pct.clamp(0.0, 35.0)
    } else {
        8.0
    };
    let sub_pos = (100.0 - offset_pct).round();
    let (border_size, shadow_offset) = match appearance.edge_type {
        0 => ("0", "0"),
        1 => ("2", "0"),
        2 => ("0", "2"),
        _ => ("2", "2"),
    };

    vec![
        ("sub-font-size", format!("{font_size:.0}")),
        ("sub-color", argb_to_mpv_hex(appearance.text_color_argb)),
        (
            "sub-back-color",
            argb_to_mpv_hex(appearance.background_color_argb),
        ),
        ("sub-pos", format!("{sub_pos:.0}")),
        ("sub-border-size", border_size.to_string()),
        ("sub-shadow-offset", shadow_offset.to_string()),
    ]
}

unsafe fn parse_tracks_from_node(node: &MpvNode) -> (Vec<MpvAudioTrack>, Vec<MpvSubtitleTrack>) {
    if node.format != MPV_FORMAT_NODE_ARRAY || node.u.list.is_null() {
        return (Vec::new(), Vec::new());
    }
    let list = &*node.u.list;
    if list.num <= 0 || list.values.is_null() {
        return (Vec::new(), Vec::new());
    }

    let mut audio_tracks = Vec::new();
    let mut sub_tracks = Vec::new();
    let count = list.num as usize;
    for i in 0..count {
        let item = &*list.values.add(i);
        if item.format != MPV_FORMAT_NODE_MAP || item.u.list.is_null() {
            continue;
        }
        let map = &*item.u.list;
        if map.num <= 0 || map.keys.is_null() || map.values.is_null() {
            continue;
        }

        let mut track_type: Option<String> = None;
        let mut id: Option<i64> = None;
        let mut title: Option<String> = None;
        let mut lang: Option<String> = None;
        let mut selected = false;
        let mut original = false;
        let mut external = false;
        let mut external_filename: Option<String> = None;

        let map_count = map.num as usize;
        for j in 0..map_count {
            let key_ptr = *map.keys.add(j);
            if key_ptr.is_null() {
                continue;
            }
            let key = CStr::from_ptr(key_ptr).to_string_lossy();
            let val = &*map.values.add(j);
            match key.as_ref() {
                "type" if val.format == MPV_FORMAT_STRING && !val.u.string.is_null() => {
                    track_type = Some(CStr::from_ptr(val.u.string).to_string_lossy().into_owned());
                }
                "id" if val.format == MPV_FORMAT_INT64 => {
                    id = Some(val.u.int64);
                }
                "title" if val.format == MPV_FORMAT_STRING && !val.u.string.is_null() => {
                    let s = CStr::from_ptr(val.u.string).to_string_lossy().into_owned();
                    if !s.trim().is_empty() {
                        title = Some(s);
                    }
                }
                "lang" if val.format == MPV_FORMAT_STRING && !val.u.string.is_null() => {
                    let s = CStr::from_ptr(val.u.string).to_string_lossy().into_owned();
                    if !s.trim().is_empty() {
                        lang = Some(s);
                    }
                }
                "original" if val.format == MPV_FORMAT_FLAG => {
                    original = val.u.flag != 0;
                }
                "selected" if val.format == MPV_FORMAT_FLAG => {
                    selected = val.u.flag != 0;
                }
                "external" if val.format == MPV_FORMAT_FLAG => {
                    external = val.u.flag != 0;
                }
                "external-filename" if val.format == MPV_FORMAT_STRING && !val.u.string.is_null() => {
                    let s = CStr::from_ptr(val.u.string).to_string_lossy().into_owned();
                    if !s.trim().is_empty() {
                        external_filename = Some(s);
                    }
                }
                _ => {}
            }
        }

        match track_type.as_deref() {
            Some("audio") => {
                if let Some(track_id) = id {
                    audio_tracks.push(MpvAudioTrack {
                        id: track_id,
                        title,
                        lang,
                        selected,
                        original,
                    });
                }
            }
            Some("sub") => {
                if let Some(track_id) = id {
                    sub_tracks.push(MpvSubtitleTrack {
                        id: track_id,
                        title,
                        lang,
                        selected,
                        external,
                        external_filename,
                    });
                }
            }
            _ => {}
        }
    }
    (audio_tracks, sub_tracks)
}

#[cfg(test)]
unsafe fn parse_audio_tracks_from_node(node: &MpvNode) -> Vec<MpvAudioTrack> {
    parse_tracks_from_node(node).0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "requires local libmpv and a seekable ATRIS_TEST_MEDIA file longer than 2s"]
    fn native_timing_after_load() {
        let path = std::env::var("ATRIS_TEST_MEDIA").unwrap();
        let (_, api) = find_and_load_libmpv().expect("libmpv");
        let ctx = unsafe { (api.mpv_create)() };
        assert!(!ctx.is_null());
        for (name, value) in [("vo", "null"), ("ao", "null"), ("pause", "yes"), ("start", "+1")] {
            api.set_option_str(ctx, name, value).unwrap();
        }
        assert_eq!(unsafe { (api.mpv_initialize)(ctx) }, 0);
        api.observe_property(ctx, "duration", MPV_FORMAT_DOUBLE).unwrap();
        api.observe_property(ctx, "time-pos", MPV_FORMAT_DOUBLE).unwrap();
        api.command(ctx, &["loadfile", &path]).unwrap();
        let mut state = MpvPlaybackState::default();
        let (mut pos, mut dur, mut loaded, mut replied) = (false, false, false, false);
        let start = Instant::now();
        while start.elapsed() < Duration::from_secs(5) {
            let ev = unsafe { &*(api.mpv_wait_event)(ctx, 0.1) };
            if ev.event_id == MPV_EVENT_FILE_LOADED {
                loaded = true;
                api.dispatch(ctx, &["sub-add", "memory://WEBVTT\n\n00:00.000 --> 00:02.000\nHi\n", "auto"],
                    Some(SUBTITLE_REPLY)).unwrap();
            } else if ev.event_id == MPV_EVENT_COMMAND_REPLY && ev.reply_userdata == SUBTITLE_REPLY {
                replied = ev.error >= 0;
            }
            if loaded {
                recover_missing_timing(&api, ctx, &mut state, &mut pos, &mut dur);
            }
            if pos && dur && replied {
                break;
            }
        }
        unsafe { (api.mpv_terminate_destroy)(ctx) };
        assert!(loaded && replied, "file loaded={loaded}, subtitle reply={replied}");
        assert!(state.duration_ms > 2000);
        assert!((state.position_ms - 1000).abs() < 250, "position {}", state.position_ms);
    }

    #[test]
    #[ignore = "requires local libmpv and an ATRIS_TEST_MEDIA video"]
    fn native_ambient_palette() {
        let path = std::env::var("ATRIS_TEST_MEDIA").unwrap();
        let (_, api) = find_and_load_libmpv().expect("libmpv");
        let ctx = unsafe { (api.mpv_create)() };
        assert!(!ctx.is_null());
        for (name, value) in [("vo", "null"), ("ao", "null"), ("pause", "yes")] {
            api.set_option_str(ctx, name, value).unwrap();
        }
        assert_eq!(unsafe { (api.mpv_initialize)(ctx) }, 0);
        api.command(ctx, &["loadfile", &path]).unwrap();
        let start = Instant::now();
        let mut palette = None;
        while start.elapsed() < Duration::from_secs(6) {
            let ev = unsafe { &*(api.mpv_wait_event)(ctx, 0.1) };
            if ev.event_id == 21 { // MPV_EVENT_PLAYBACK_RESTART
                api.dispatch(ctx, &["screenshot-raw", "video"], Some(AMBIENT_REPLY)).unwrap();
            } else if ev.event_id == MPV_EVENT_COMMAND_REPLY && ev.reply_userdata == AMBIENT_REPLY {
                palette = unsafe { ambient_sample(ev) };
                break;
            }
        }
        unsafe { (api.mpv_terminate_destroy)(ctx) };
        let palette = palette.expect("expected edge colors from video");
        assert_eq!(palette.colors.len(), 36);
        assert!(palette.aspect.is_finite() && palette.aspect > 0.0);
    }

    #[test]
    fn seconds_to_ms_clamps_negative_and_rounds() {
        assert_eq!(seconds_to_ms(0.0), 0);
        assert_eq!(seconds_to_ms(-5.0), 0);
        assert_eq!(seconds_to_ms(12.3456), 12346);
    }

    #[test]
    fn embed_options_disable_standalone_ui_and_force_window() {
        let opts = build_embed_options(true);
        assert!(opts.contains(&("hwdec", "auto-safe")));
        assert!(opts.contains(&("osc", "no")));
        assert!(opts.contains(&("osd-bar", "no")));
        assert!(opts.contains(&("border", "no")));
        assert!(opts.contains(&("window-dragging", "no")));
        assert!(opts.contains(&("input-default-bindings", "no")));
        assert!(opts.contains(&("input-vo-keyboard", "no")));
        assert!(opts.contains(&("cursor-autohide", "no")));
        assert!(opts.contains(&("force-window", "no")));
        assert!(opts.contains(&("background-color", "#000000")));

        let sw_opts = build_embed_options(false);
        assert!(sw_opts.contains(&("hwdec", "no")));
    }

    #[test]
    fn format_http_headers_strips_newlines_and_sorts() {
        let mut headers = HashMap::new();
        headers.insert("User-Agent".to_string(), "Atris\r\nStream".to_string());
        headers.insert("Referer".to_string(), "https://example.com".to_string());
        let formatted = format_http_headers(&headers);
        assert_eq!(
            formatted,
            vec![
                "Referer: https://example.com".to_string(),
                "User-Agent: AtrisStream".to_string()
            ]
        );
    }

    #[test]
    fn argb_to_mpv_hex_formats_correctly() {
        assert_eq!(argb_to_mpv_hex(0xFFFFFFFFu32 as i64), "#FFFFFFFF");
        assert_eq!(argb_to_mpv_hex(0x80000000u32 as i64), "#80000000");
    }

    #[test]
    fn subtitle_appearance_properties_maps_all_fields() {
        let appearance = SubtitleAppearance {
            font_size_sp: 25.0,
            text_color_argb: 0xFFFFFFFF,
            background_color_argb: 0x80000000,
            edge_type: 2,
            vertical_offset_pct: 12.0,
        };
        let props = subtitle_appearance_properties(&appearance);
        assert!(props.contains(&("sub-font-size", "55".to_string())));
        assert!(props.contains(&("sub-color", "#FFFFFFFF".to_string())));
        assert!(props.contains(&("sub-back-color", "#80000000".to_string())));
        assert!(props.contains(&("sub-pos", "88".to_string())));
        assert!(props.contains(&("sub-border-size", "0".to_string())));
        assert!(props.contains(&("sub-shadow-offset", "2".to_string())));

        let clamped = SubtitleAppearance {
            vertical_offset_pct: 90.0,
            edge_type: 0,
            ..appearance
        };
        let clamped_props = subtitle_appearance_properties(&clamped);
        assert!(clamped_props.contains(&("sub-pos", "65".to_string())));
        assert!(clamped_props.contains(&("sub-border-size", "0".to_string())));
        assert!(clamped_props.contains(&("sub-shadow-offset", "0".to_string())));
    }

    #[test]
    fn controller_stop_when_idle_succeeds() {
        let ctrl = MpvController::new();
        assert!(!ctrl.get_state().active);
        assert!(ctrl.stop().is_ok());
        ctrl.resize_viewport(36.0, Some(1.0));
        ctrl.on_window_resized();
    }

    #[test]
    fn parse_audio_tracks_from_node_extracts_audio_entries_safely() {
        let k_type = CString::new("type").unwrap();
        let k_id = CString::new("id").unwrap();
        let k_title = CString::new("title").unwrap();
        let k_lang = CString::new("lang").unwrap();
        let k_selected = CString::new("selected").unwrap();

        let v_audio = CString::new("audio").unwrap();
        let v_video = CString::new("video").unwrap();
        let v_title = CString::new("Japanese 2.0").unwrap();
        let v_lang = CString::new("jpn").unwrap();

        let mut audio_keys = [
            k_type.as_ptr().cast_mut(),
            k_id.as_ptr().cast_mut(),
            k_title.as_ptr().cast_mut(),
            k_lang.as_ptr().cast_mut(),
            k_selected.as_ptr().cast_mut(),
        ];
        let mut audio_vals = [
            MpvNode {
                u: MpvNodeValue {
                    string: v_audio.as_ptr().cast_mut(),
                },
                format: MPV_FORMAT_STRING,
            },
            MpvNode {
                u: MpvNodeValue { int64: 2 },
                format: MPV_FORMAT_INT64,
            },
            MpvNode {
                u: MpvNodeValue {
                    string: v_title.as_ptr().cast_mut(),
                },
                format: MPV_FORMAT_STRING,
            },
            MpvNode {
                u: MpvNodeValue {
                    string: v_lang.as_ptr().cast_mut(),
                },
                format: MPV_FORMAT_STRING,
            },
            MpvNode {
                u: MpvNodeValue { flag: 1 },
                format: MPV_FORMAT_FLAG,
            },
        ];
        let mut audio_map = MpvNodeList {
            num: 5,
            values: audio_vals.as_mut_ptr(),
            keys: audio_keys.as_mut_ptr(),
        };

        let mut video_keys = [k_type.as_ptr().cast_mut(), k_id.as_ptr().cast_mut()];
        let mut video_vals = [
            MpvNode {
                u: MpvNodeValue {
                    string: v_video.as_ptr().cast_mut(),
                },
                format: MPV_FORMAT_STRING,
            },
            MpvNode {
                u: MpvNodeValue { int64: 1 },
                format: MPV_FORMAT_INT64,
            },
        ];
        let mut video_map = MpvNodeList {
            num: 2,
            values: video_vals.as_mut_ptr(),
            keys: video_keys.as_mut_ptr(),
        };

        let mut items = [
            MpvNode {
                u: MpvNodeValue {
                    list: &mut video_map,
                },
                format: MPV_FORMAT_NODE_MAP,
            },
            MpvNode {
                u: MpvNodeValue {
                    list: &mut audio_map,
                },
                format: MPV_FORMAT_NODE_MAP,
            },
        ];
        let mut root_list = MpvNodeList {
            num: 2,
            values: items.as_mut_ptr(),
            keys: ptr::null_mut(),
        };
        let root = MpvNode {
            u: MpvNodeValue {
                list: &mut root_list,
            },
            format: MPV_FORMAT_NODE_ARRAY,
        };

        let parsed = unsafe { parse_audio_tracks_from_node(&root) };
        assert_eq!(
            parsed,
            vec![MpvAudioTrack {
                id: 2,
                title: Some("Japanese 2.0".to_string()),
                lang: Some("jpn".to_string()),
                selected: true,
                original: false,
            }]
        );

        let null_root = MpvNode {
            u: MpvNodeValue {
                list: ptr::null_mut(),
            },
            format: MPV_FORMAT_NODE_ARRAY,
        };
        assert!(unsafe { parse_audio_tracks_from_node(&null_root) }.is_empty());
    }
}
