mod ts_sync;

use atris_core::SubtitleFormat;
use axum::{
    body::{Body, Bytes},
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use flate2::read::GzDecoder;
use futures_util::{future::join_all, stream, StreamExt};
use serde::Deserialize;
use std::{
    collections::{HashMap, VecDeque},
    io::Read,
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering},
        Arc, RwLock,
    },
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::net::TcpListener;
use ts_sync::{
    compute_auto_audio_delta_ticks, decrypt_aes128_cbc_full, decrypt_aes128_cbc_prefix,
    extract_first_ts_timestamps, iv_from_media_sequence, parse_ext_x_key, parse_first_segment,
    parse_master_renditions, shift_mpegts_timestamps, MasterRenditions, ShiftMode, TICKS_PER_MS,
};
use url::{Host, Url};
use uuid::Uuid;

const MAX_REGISTRY_ENTRIES: usize = 256;
const MAX_SEGMENT_SHIFT_PLAN_ENTRIES: usize = 4096;
const MAX_AUX_CACHE_ENTRIES: usize = 1024;
const MAX_SUBTITLE_CACHE_ENTRIES: usize = 16;
const MAX_DISGUISED_MIME_CACHE_ENTRIES: usize = 512;
const SUBTITLE_CACHE_TTL: Duration = Duration::from_secs(5 * 60);
const LIVENESS_CACHE_MS: u64 = 5_000;
const MAX_SNIFFED_HLS_BYTES: usize = 2 * 1024 * 1024;
const MAX_TEXT_ASSET_BYTES: usize = 4 * 1024 * 1024;
const MAX_TS_SHIFT_SEGMENT_BYTES: usize = 64 * 1024 * 1024;
const TS_PROBE_PREFIX_BYTES: usize = 32 * 1024;
const TS_AUTO_PROBE_TIMEOUT: Duration = Duration::from_millis(2_500);
const MAX_MANUAL_AUDIO_SYNC_MS: i64 = 5_000;
const INTERNAL_PLAYLIST_XOR_KEY_HEADER: &str = "x-atris-playlist-xor-key";
const METRICS_LOG_INTERVAL_MS: u64 = 10_000;

#[derive(Default)]
struct ProxyMetrics {
    enabled: AtomicBool,
    stream_requests: AtomicU64,
    asset_requests: AtomicU64,
    hls_playlists: AtomicU64,
    hls_playlist_bytes: AtomicU64,
    media_responses: AtomicU64,
    media_bytes: AtomicU64,
    upstream_errors: AtomicU64,
    last_log_ms: AtomicU64,
}

impl ProxyMetrics {
    fn from_env() -> Self {
        Self {
            enabled: AtomicBool::new(
                std::env::var("ATRIS_PROXY_DEBUG_METRICS").as_deref() == Ok("1"),
            ),
            last_log_ms: AtomicU64::new(now_epoch_ms()),
            ..Self::default()
        }
    }

    fn is_enabled(&self) -> bool {
        self.enabled.load(Ordering::Relaxed)
    }

    #[inline]
    fn record_stream_request(&self) {
        if self.is_enabled() {
            self.stream_requests.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    fn record_asset_request(&self) {
        if self.is_enabled() {
            self.asset_requests.fetch_add(1, Ordering::Relaxed);
        }
    }

    #[inline]
    fn record_hls_playlist(&self, bytes: u64) {
        if self.is_enabled() {
            self.hls_playlists.fetch_add(1, Ordering::Relaxed);
            self.hls_playlist_bytes.fetch_add(bytes, Ordering::Relaxed);
            self.maybe_log_aggregate();
        }
    }

    #[inline]
    fn record_media_response(&self) {
        if self.is_enabled() {
            self.media_responses.fetch_add(1, Ordering::Relaxed);
            self.maybe_log_aggregate();
        }
    }

    #[inline]
    fn record_media_bytes(&self, bytes: u64) {
        if self.is_enabled() {
            self.media_bytes.fetch_add(bytes, Ordering::Relaxed);
        }
    }

    #[inline]
    fn record_upstream_error(&self) {
        if self.is_enabled() {
            self.upstream_errors.fetch_add(1, Ordering::Relaxed);
            self.maybe_log_aggregate();
        }
    }

    fn maybe_log_aggregate(&self) {
        let now = now_epoch_ms();
        let prev = self.last_log_ms.load(Ordering::Relaxed);
        if now.saturating_sub(prev) < METRICS_LOG_INTERVAL_MS {
            return;
        }
        if self
            .last_log_ms
            .compare_exchange(prev, now, Ordering::AcqRel, Ordering::Relaxed)
            .is_ok()
        {
            eprintln!(
                "[atris-proxy] metrics: stream_req={} asset_req={} hls_playlists={} hls_bytes={} media_resp={} media_bytes={} upstream_err={}",
                self.stream_requests.load(Ordering::Relaxed),
                self.asset_requests.load(Ordering::Relaxed),
                self.hls_playlists.load(Ordering::Relaxed),
                self.hls_playlist_bytes.load(Ordering::Relaxed),
                self.media_responses.load(Ordering::Relaxed),
                self.media_bytes.load(Ordering::Relaxed),
                self.upstream_errors.load(Ordering::Relaxed),
            );
        }
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Clone)]
struct RegisteredStream {
    url: String,
    headers: HashMap<String, String>,
    /// `None` = automatic PTS self-heal; `Some(ms)` = explicit manual audio offset in ms.
    audio_sync_override_ms: Option<i64>,
}

#[derive(Clone, Copy)]
struct RenditionShiftDirective {
    shift_ticks: i64,
    mode: ShiftMode,
}

#[derive(Clone, PartialEq, Eq, Hash)]
struct SegmentShiftPlan {
    shift_ticks: i64,
    mode: ShiftMode,
    aes128_key_url: Option<String>,
    explicit_iv: Option<[u8; 16]>,
}

#[derive(Clone)]
struct RegisteredSubtitle {
    url: String,
    inline_content: Option<String>,
    headers: HashMap<String, String>,
    fallback_headers: Option<HashMap<String, String>>,
    fallback_urls: Vec<String>,
    format: SubtitleFormat,
}

struct Registry<T> {
    items: HashMap<String, T>,
    order: VecDeque<String>,
    max_entries: usize,
}

impl<T> Default for Registry<T> {
    fn default() -> Self {
        Self::with_capacity(MAX_REGISTRY_ENTRIES)
    }
}

impl<T> Registry<T> {
    fn with_capacity(max_entries: usize) -> Self {
        Self {
            items: HashMap::new(),
            order: VecDeque::new(),
            max_entries: max_entries.max(1),
        }
    }

    fn insert(&mut self, id: String, value: T) {
        if !self.items.contains_key(&id) {
            self.order.push_back(id.clone());
        }
        self.items.insert(id, value);
        while self.items.len() > self.max_entries {
            if let Some(oldest) = self.order.pop_front() {
                self.items.remove(&oldest);
            } else {
                break;
            }
        }
    }

    fn get(&self, id: &str) -> Option<&T> {
        self.items.get(id)
    }
}

struct CachedSubtitle {
    vtt: Bytes,
    cached_at: Instant,
}

#[derive(Default)]
struct SubtitleCache {
    items: HashMap<String, CachedSubtitle>,
    order: VecDeque<String>,
}

impl SubtitleCache {
    fn get(&mut self, key: &str) -> Option<Bytes> {
        let is_fresh = self
            .items
            .get(key)
            .is_some_and(|entry| entry.cached_at.elapsed() < SUBTITLE_CACHE_TTL);
        if is_fresh {
            return self.items.get(key).map(|entry| entry.vtt.clone());
        }
        if self.items.remove(key).is_some() {
            self.order.retain(|k| k != key);
        }
        None
    }

    fn insert(&mut self, key: String, vtt: Bytes) {
        let now = Instant::now();
        self.items
            .retain(|_, entry| now.duration_since(entry.cached_at) < SUBTITLE_CACHE_TTL);
        self.order.retain(|k| self.items.contains_key(k) && k != &key);
        self.order.push_back(key.clone());
        self.items.insert(
            key,
            CachedSubtitle {
                vtt,
                cached_at: now,
            },
        );
        while self.items.len() > MAX_SUBTITLE_CACHE_ENTRIES {
            if let Some(oldest) = self.order.pop_front() {
                self.items.remove(&oldest);
            } else {
                break;
            }
        }
    }
}

#[derive(Default)]
struct DisguisedMimeCache {
    items: HashMap<String, &'static str>,
    order: VecDeque<String>,
}

impl DisguisedMimeCache {
    fn get(&self, url: &str) -> Option<&'static str> {
        self.items.get(url).copied()
    }

    fn insert(&mut self, url: String, mime: &'static str) {
        if !self.items.contains_key(&url) {
            self.order.push_back(url.clone());
        }
        self.items.insert(url, mime);
        while self.items.len() > MAX_DISGUISED_MIME_CACHE_ENTRIES {
            if let Some(oldest) = self.order.pop_front() {
                self.items.remove(&oldest);
            } else {
                break;
            }
        }
    }
}

fn build_subtitle_cache_key(
    url: &str,
    headers: &HashMap<String, String>,
    fallback_headers: Option<&HashMap<String, String>>,
    fallback_urls: &[String],
    format: &SubtitleFormat,
) -> String {
    let mut parts = Vec::with_capacity(headers.len() + fallback_urls.len() + 4);
    parts.push(format!("{format:?}"));
    parts.push(url.to_string());
    for fb_url in fallback_urls {
        parts.push(format!("u:{fb_url}"));
    }
    let mut primary: Vec<(&str, &str)> = headers
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    primary.sort_unstable();
    for (k, v) in primary {
        parts.push(format!("p:{k}={v}"));
    }
    if let Some(fb) = fallback_headers {
        let mut fallback: Vec<(&str, &str)> =
            fb.iter().map(|(k, v)| (k.as_str(), v.as_str())).collect();
        fallback.sort_unstable();
        for (k, v) in fallback {
            parts.push(format!("f:{k}={v}"));
        }
    }
    parts.join("\0")
}

#[derive(Clone)]
struct ProxyState {
    auth_token: String,
    port: Arc<AtomicU16>,
    client: reqwest::Client,
    media_client: reqwest::Client,
    streams: Arc<RwLock<Registry<RegisteredStream>>>,
    subtitles: Arc<RwLock<Registry<RegisteredSubtitle>>>,
    subtitle_cache: Arc<RwLock<SubtitleCache>>,
    disguised_mime_cache: Arc<RwLock<DisguisedMimeCache>>,
    rendition_shifts: Arc<RwLock<Registry<RenditionShiftDirective>>>,
    segment_shift_plans: Arc<RwLock<Registry<SegmentShiftPlan>>>,
    aes_key_cache: Arc<RwLock<Registry<[u8; 16]>>>,
    auto_sync_cache: Arc<RwLock<Registry<HashMap<String, i64>>>>,
    allow_loopback_upstream: Arc<AtomicBool>,
    metrics: Arc<ProxyMetrics>,
}

#[derive(Clone)]
pub struct StreamProxyServer {
    state: ProxyState,
    shutdown_tx: Arc<RwLock<Option<tokio::sync::watch::Sender<bool>>>>,
    restart_lock: Arc<tokio::sync::Mutex<()>>,
    running: Arc<AtomicBool>,
    last_probe_ms: Arc<AtomicU64>,
}

impl StreamProxyServer {
    fn build_router(state: ProxyState) -> Router {
        Router::new()
            .route("/stream/{id}", get(handle_stream).options(handle_cors_preflight))
            .route(
                "/proxy-asset",
                get(handle_proxy_asset).options(handle_cors_preflight),
            )
            .route(
                "/proxy-asset/{filename}",
                get(handle_proxy_asset).options(handle_cors_preflight),
            )
            .route(
                "/subtitle/{id}",
                get(handle_subtitle).options(handle_cors_preflight),
            )
            .with_state(state)
    }

    pub async fn start() -> Result<Self, String> {
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::limited(8))
            .tcp_nodelay(true)
            .pool_max_idle_per_host(16)
            .build()
            .map_err(|e| format!("Failed to build reqwest client: {e}"))?;

        let media_client = reqwest::Client::builder()
            .no_gzip()
            .no_brotli()
            .no_deflate()
            .connect_timeout(Duration::from_secs(15))
            .read_timeout(Duration::from_secs(30))
            .redirect(reqwest::redirect::Policy::limited(8))
            .tcp_nodelay(true)
            .pool_max_idle_per_host(16)
            .build()
            .map_err(|e| format!("Failed to build media reqwest client: {e}"))?;

        let state = ProxyState {
            auth_token: Uuid::new_v4().to_string(),
            port: Arc::new(AtomicU16::new(0)),
            client,
            media_client,
            streams: Arc::new(RwLock::new(Registry::default())),
            subtitles: Arc::new(RwLock::new(Registry::default())),
            subtitle_cache: Arc::new(RwLock::new(SubtitleCache::default())),
            disguised_mime_cache: Arc::new(RwLock::new(DisguisedMimeCache::default())),
            rendition_shifts: Arc::new(RwLock::new(Registry::with_capacity(MAX_AUX_CACHE_ENTRIES))),
            segment_shift_plans: Arc::new(RwLock::new(Registry::with_capacity(
                MAX_SEGMENT_SHIFT_PLAN_ENTRIES,
            ))),
            aes_key_cache: Arc::new(RwLock::new(Registry::with_capacity(MAX_AUX_CACHE_ENTRIES))),
            auto_sync_cache: Arc::new(RwLock::new(Registry::with_capacity(MAX_AUX_CACHE_ENTRIES))),
            allow_loopback_upstream: Arc::new(AtomicBool::new(false)),
            metrics: Arc::new(ProxyMetrics::from_env()),
        };

        let server = Self {
            state,
            shutdown_tx: Arc::new(RwLock::new(None)),
            restart_lock: Arc::new(tokio::sync::Mutex::new(())),
            running: Arc::new(AtomicBool::new(false)),
            last_probe_ms: Arc::new(AtomicU64::new(0)),
        };
        server.rebind_locked().await?;
        Ok(server)
    }

    #[cfg(test)]
    pub fn set_allow_loopback_upstream(&self, allow: bool) {
        self.state
            .allow_loopback_upstream
            .store(allow, Ordering::Release);
    }

    async fn rebind_locked(&self) -> Result<(), String> {
        if let Ok(mut guard) = self.shutdown_tx.write() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(true);
            }
        }

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed to bind proxy listener: {e}"))?;
        let addr: SocketAddr = listener
            .local_addr()
            .map_err(|e| format!("Failed to read proxy local_addr: {e}"))?;

        self.state.port.store(addr.port(), Ordering::Release);
        self.running.store(true, Ordering::Release);
        self.last_probe_ms.store(now_epoch_ms(), Ordering::Release);

        let app = Self::build_router(self.state.clone());
        let (shutdown_tx, mut shutdown_rx) = tokio::sync::watch::channel(false);
        let running_flag = Arc::clone(&self.running);
        let port_state = Arc::clone(&self.state.port);
        let bound_port = addr.port();

        tokio::spawn(async move {
            let server = axum::serve(listener, app).with_graceful_shutdown(async move {
                let _ = shutdown_rx.changed().await;
            });
            let _ = server.await;
            if port_state.load(Ordering::Acquire) == bound_port {
                running_flag.store(false, Ordering::Release);
            }
        });

        if let Ok(mut guard) = self.shutdown_tx.write() {
            *guard = Some(shutdown_tx);
        }

        Ok(())
    }

    pub fn port(&self) -> u16 {
        self.state.port.load(Ordering::Acquire)
    }

    pub fn base_url(&self) -> String {
        format!("http://127.0.0.1:{}", self.port())
    }

    pub async fn is_alive(&self) -> bool {
        let port = self.port();
        if port == 0 {
            return false;
        }
        let first = tokio::time::timeout(
            Duration::from_millis(350),
            tokio::net::TcpStream::connect(("127.0.0.1", port)),
        )
        .await;
        if matches!(first, Ok(Ok(_))) {
            return true;
        }
        // Retry once after a brief pause so transient iOS wake latency does not
        // falsely trigger a proxy rebind on a new port.
        tokio::time::sleep(Duration::from_millis(120)).await;
        matches!(
            tokio::time::timeout(
                Duration::from_millis(600),
                tokio::net::TcpStream::connect(("127.0.0.1", port)),
            )
            .await,
            Ok(Ok(_))
        )
    }

    fn is_recently_verified(&self) -> bool {
        if self.port() == 0 || !self.running.load(Ordering::Acquire) {
            return false;
        }
        let last = self.last_probe_ms.load(Ordering::Acquire);
        now_epoch_ms().saturating_sub(last) < LIVENESS_CACHE_MS
    }

    pub async fn ensure_alive(&self) -> Result<bool, String> {
        if self.is_recently_verified() {
            return Ok(false);
        }
        let _guard = self.restart_lock.lock().await;
        if self.is_recently_verified() {
            return Ok(false);
        }
        if self.is_alive().await {
            self.running.store(true, Ordering::Release);
            self.last_probe_ms.store(now_epoch_ms(), Ordering::Release);
            return Ok(false);
        }
        self.rebind_locked().await?;
        Ok(true)
    }

    pub async fn ensure_alive_force(&self) -> Result<bool, String> {
        let _guard = self.restart_lock.lock().await;
        if self.is_alive().await {
            self.running.store(true, Ordering::Release);
            self.last_probe_ms.store(now_epoch_ms(), Ordering::Release);
            return Ok(false);
        }
        self.rebind_locked().await?;
        Ok(true)
    }

    pub fn register_stream(&self, url: String, headers: HashMap<String, String>) -> String {
        self.register_stream_with_options(url, headers, None, None)
    }

    pub fn register_stream_with_format(
        &self,
        url: String,
        headers: HashMap<String, String>,
        format: Option<&str>,
    ) -> String {
        self.register_stream_with_options(url, headers, format, None)
    }

    pub fn register_stream_with_options(
        &self,
        url: String,
        headers: HashMap<String, String>,
        format: Option<&str>,
        audio_sync_override_ms: Option<i64>,
    ) -> String {
        let id = Uuid::new_v4().to_string();
        let is_hls = format.is_some_and(|f| f.eq_ignore_ascii_case("hls"))
            || is_hls_response(&url, None);
        let is_mp4 = !is_hls
            && (format.is_some_and(|f| f.eq_ignore_ascii_case("mp4"))
                || Url::parse(&url)
                    .map(|u| u.path().to_ascii_lowercase().ends_with(".mp4"))
                    .unwrap_or_else(|_| {
                        url.split(['?', '#'])
                            .next()
                            .unwrap_or(&url)
                            .to_ascii_lowercase()
                            .ends_with(".mp4")
                    }));
        let clamped_override =
            audio_sync_override_ms.map(|ms| ms.clamp(-MAX_MANUAL_AUDIO_SYNC_MS, MAX_MANUAL_AUDIO_SYNC_MS));
        if let Ok(mut reg) = self.state.streams.write() {
            reg.insert(
                id.clone(),
                RegisteredStream {
                    url,
                    headers,
                    audio_sync_override_ms: clamped_override,
                },
            );
        }
        let suffix = if is_hls {
            ".m3u8"
        } else if is_mp4 {
            ".mp4"
        } else {
            ""
        };
        format!(
            "http://127.0.0.1:{}/stream/{}{}?t={}",
            self.port(),
            id,
            suffix,
            self.state.auth_token
        )
    }

    fn insert_registered_subtitle(&self, entry: RegisteredSubtitle) -> String {
        let id = Uuid::new_v4().to_string();
        if let Ok(mut reg) = self.state.subtitles.write() {
            reg.insert(id.clone(), entry);
        }
        format!(
            "http://127.0.0.1:{}/subtitle/{}.vtt?t={}",
            self.port(),
            id,
            self.state.auth_token
        )
    }

    pub fn register_subtitle(
        &self,
        url: String,
        headers: HashMap<String, String>,
        format: SubtitleFormat,
    ) -> String {
        self.register_subtitle_with_fallback(url, headers, None, format)
    }

    pub fn register_subtitle_with_fallback(
        &self,
        url: String,
        headers: HashMap<String, String>,
        fallback_headers: Option<HashMap<String, String>>,
        format: SubtitleFormat,
    ) -> String {
        self.register_subtitle_with_fallbacks(url, headers, fallback_headers, Vec::new(), format)
    }

    pub fn register_subtitle_with_fallbacks(
        &self,
        url: String,
        headers: HashMap<String, String>,
        fallback_headers: Option<HashMap<String, String>>,
        fallback_urls: Vec<String>,
        format: SubtitleFormat,
    ) -> String {
        self.insert_registered_subtitle(RegisteredSubtitle {
            url,
            inline_content: None,
            headers,
            fallback_headers,
            fallback_urls,
            format,
        })
    }

    pub fn register_inline_subtitle(&self, content: String, format: SubtitleFormat) -> String {
        self.insert_registered_subtitle(RegisteredSubtitle {
            url: String::new(),
            inline_content: Some(content),
            headers: HashMap::new(),
            fallback_headers: None,
            fallback_urls: Vec::new(),
            format,
        })
    }

    pub fn convert_inline_subtitle_vtt(
        content: &str,
        format: SubtitleFormat,
    ) -> Result<String, String> {
        convert_inline_subtitle_vtt(content, format)
    }

    pub async fn fetch_subtitle_vtt(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
        format: SubtitleFormat,
    ) -> Result<String, String> {
        self.fetch_subtitle_vtt_with_fallbacks(url, headers, None, &[], format)
            .await
    }

    pub async fn fetch_subtitle_vtt_with_fallback(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
        fallback_headers: Option<&HashMap<String, String>>,
        format: SubtitleFormat,
    ) -> Result<String, String> {
        self.fetch_subtitle_vtt_with_fallbacks(url, headers, fallback_headers, &[], format)
            .await
    }

    pub async fn fetch_subtitle_vtt_with_fallbacks(
        &self,
        url: &str,
        headers: &HashMap<String, String>,
        fallback_headers: Option<&HashMap<String, String>>,
        fallback_urls: &[String],
        format: SubtitleFormat,
    ) -> Result<String, String> {
        if let Ok(parsed) = Url::parse(url) {
            if parsed.scheme() == "http"
                && matches!(parsed.host_str(), Some("127.0.0.1" | "localhost"))
                && parsed.port() == Some(self.port())
            {
                if let Some(id) = parsed.path().strip_prefix("/subtitle/") {
                    let clean_id = id.strip_suffix(".vtt").unwrap_or(id);
                    let entry = {
                        let reg = self
                            .state
                            .subtitles
                            .read()
                            .map_err(|_| "Registry lock failed".to_string())?;
                        reg.get(clean_id).cloned()
                    };
                    let Some(entry) = entry else {
                        return Err("Subtitle not found".to_string());
                    };
                    if let Some(inline) = entry.inline_content {
                        return convert_inline_subtitle_vtt(&inline, entry.format);
                    }
                    validate_upstream_url(
                        &entry.url,
                        self.state.allow_loopback_upstream.load(Ordering::Acquire),
                    )
                    .map_err(|(_, msg)| msg)?;
                    let effective_fallbacks = if fallback_urls.is_empty() {
                        entry.fallback_urls.as_slice()
                    } else {
                        fallback_urls
                    };
                    return fetch_and_convert_subtitle_upstream(
                        &self.state,
                        &entry.url,
                        &entry.headers,
                        fallback_headers.or(entry.fallback_headers.as_ref()),
                        effective_fallbacks,
                        &entry.format,
                    )
                    .await
                    .map_err(|(_, msg)| msg);
                }
            }
        }

        validate_upstream_url(
            url,
            self.state.allow_loopback_upstream.load(Ordering::Acquire),
        )
        .map_err(|(_, msg)| msg)?;

        fetch_and_convert_subtitle_upstream(
            &self.state,
            url,
            headers,
            fallback_headers,
            fallback_urls,
            &format,
        )
        .await
        .map_err(|(_, msg)| msg)
    }
}

#[derive(Deserialize)]
struct TokenQuery {
    t: Option<String>,
}

#[derive(Deserialize)]
struct AssetQuery {
    u: Option<String>,
    #[serde(rename = "ref")]
    ref_id: Option<String>,
    t: Option<String>,
    ts: Option<String>,
    sp: Option<String>,
    sq: Option<u64>,
}

fn unauthorized_response() -> Response {
    cors_error_response(StatusCode::UNAUTHORIZED, "Unauthorized")
}

fn cors_error_response(status: StatusCode, msg: impl Into<String>) -> Response {
    cors_headers(Response::builder().status(status))
        .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
        .body(Body::from(msg.into()))
        .unwrap_or_else(|_| status.into_response())
}

async fn handle_cors_preflight() -> Response {
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
        .header(header::ACCESS_CONTROL_MAX_AGE, "86400")
        .body(Body::empty())
        .unwrap_or_else(|_| StatusCode::NO_CONTENT.into_response())
}

fn cors_headers(mut builder: axum::http::response::Builder) -> axum::http::response::Builder {
    builder = builder
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*");
    builder
}

fn build_upstream_headers(
    custom_headers: &HashMap<String, String>,
    incoming: &HeaderMap,
) -> reqwest::header::HeaderMap {
    build_upstream_headers_with_opts(custom_headers, incoming, true, false)
}

fn build_upstream_headers_with_opts(
    custom_headers: &HashMap<String, String>,
    incoming: &HeaderMap,
    forward_range: bool,
    force_identity_encoding: bool,
) -> reqwest::header::HeaderMap {
    let mut out = reqwest::header::HeaderMap::new();
    for (k, v) in custom_headers {
        if k.to_ascii_lowercase().starts_with("x-atris-") {
            continue;
        }
        if let (Ok(name), Ok(val)) = (
            reqwest::header::HeaderName::from_bytes(k.as_bytes()),
            reqwest::header::HeaderValue::from_str(v),
        ) {
            out.insert(name, val);
        }
    }
    if forward_range {
        if let Some(range) = incoming.get(header::RANGE) {
            if let Ok(val) = reqwest::header::HeaderValue::from_bytes(range.as_bytes()) {
                out.insert(reqwest::header::RANGE, val);
            }
        }
    }
    if force_identity_encoding {
        out.insert(
            reqwest::header::ACCEPT_ENCODING,
            reqwest::header::HeaderValue::from_static("identity"),
        );
    }
    if !out.contains_key(reqwest::header::USER_AGENT) {
        out.insert(
            reqwest::header::USER_AGENT,
            reqwest::header::HeaderValue::from_static(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            ),
        );
    }
    if !out.contains_key(reqwest::header::ACCEPT_LANGUAGE) {
        out.insert(
            reqwest::header::ACCEPT_LANGUAGE,
            reqwest::header::HeaderValue::from_static("en-US,en;q=0.9"),
        );
    }
    if !out.contains_key(reqwest::header::ACCEPT) {
        out.insert(
            reqwest::header::ACCEPT,
            reqwest::header::HeaderValue::from_static("*/*"),
        );
    }
    out
}

fn is_hls_response(url: &str, content_type: Option<&str>) -> bool {
    if let Some(ct) = content_type {
        let lower = ct.to_ascii_lowercase();
        if lower.contains("mpegurl") || lower.contains("m3u8") {
            return true;
        }
    }
    Url::parse(url)
        .map(|u| u.path().to_ascii_lowercase().ends_with(".m3u8"))
        .unwrap_or_else(|_| url.to_ascii_lowercase().contains(".m3u8"))
}

async fn handle_stream(
    method: Method,
    State(state): State<ProxyState>,
    Path(id): Path<String>,
    Query(query): Query<TokenQuery>,
    incoming_headers: HeaderMap,
) -> Response {
    if query.t.as_deref() != Some(state.auth_token.as_str()) {
        return unauthorized_response();
    }

    let clean_id = id
        .strip_suffix(".m3u8")
        .or_else(|| id.strip_suffix(".mp4"))
        .unwrap_or(&id);
    let entry = {
        let Ok(reg) = state.streams.read() else {
            return cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Registry lock failed");
        };
        reg.get(clean_id).cloned()
    };

    let Some(entry) = entry else {
        return cors_error_response(StatusCode::NOT_FOUND, "Stream not found");
    };

    state.metrics.record_stream_request();
    proxy_media_url(
        &state,
        method,
        &entry.url,
        &entry.headers,
        clean_id,
        &incoming_headers,
        None,
    )
    .await
}

async fn handle_proxy_asset(
    method: Method,
    State(state): State<ProxyState>,
    Query(query): Query<AssetQuery>,
    incoming_headers: HeaderMap,
) -> Response {
    if query.t.as_deref() != Some(state.auth_token.as_str()) {
        return unauthorized_response();
    }

    let Some(encoded_url) = query.u else {
        return cors_error_response(StatusCode::BAD_REQUEST, "Missing u parameter");
    };

    let Some(target_url) = base64url_decode_str(&encoded_url) else {
        return cors_error_response(StatusCode::BAD_REQUEST, "Invalid base64url");
    };

    let ref_id = query.ref_id.unwrap_or_default();
    let custom_headers = if !ref_id.is_empty() {
        state
            .streams
            .read()
            .ok()
            .and_then(|reg| reg.get(&ref_id).map(|s| s.headers.clone()))
            .unwrap_or_default()
    } else {
        HashMap::new()
    };

    state.metrics.record_asset_request();

    if let Some(plan_id) = query.sp.as_deref() {
        let plan = state
            .segment_shift_plans
            .read()
            .ok()
            .and_then(|reg| reg.get(plan_id).cloned());
        if let Some(plan) = plan {
            return proxy_shifted_ts_segment(
                &state,
                method,
                &target_url,
                &custom_headers,
                &plan,
                query.sq.unwrap_or(0),
                &incoming_headers,
            )
            .await;
        }
    }

    let rendition_shift = query.ts.as_deref().and_then(|dir_id| {
        state
            .rendition_shifts
            .read()
            .ok()
            .and_then(|reg| reg.get(dir_id).copied())
    });

    proxy_media_url(
        &state,
        method,
        &target_url,
        &custom_headers,
        &ref_id,
        &incoming_headers,
        rendition_shift,
    )
    .await
}

fn validate_upstream_url(
    target_url: &str,
    allow_loopback: bool,
) -> Result<Url, (StatusCode, String)> {
    let parsed = Url::parse(target_url)
        .map_err(|_| (StatusCode::BAD_REQUEST, "Invalid target URL".to_string()))?;
    match parsed.scheme() {
        "http" | "https" => {}
        scheme => {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("Unsupported URL scheme: {scheme}"),
            ))
        }
    }
    let Some(host) = parsed.host() else {
        return Err((StatusCode::BAD_REQUEST, "Target URL missing host".to_string()));
    };
    let is_ipv4_blocked = |ip: std::net::Ipv4Addr| -> bool {
        ip.is_unspecified() || ip.is_link_local() || (!allow_loopback && ip.is_loopback())
    };
    let blocked = match host {
        Host::Domain(domain) => {
            let lower = domain.trim_end_matches('.').to_ascii_lowercase();
            !allow_loopback && (lower == "localhost" || lower.ends_with(".localhost"))
        }
        Host::Ipv4(ip) => is_ipv4_blocked(ip),
        Host::Ipv6(ip) => {
            let is_link_local_v6 = (ip.segments()[0] & 0xffc0) == 0xfe80;
            let is_mapped_blocked = ip.to_ipv4_mapped().is_some_and(is_ipv4_blocked);
            ip.is_unspecified()
                || is_link_local_v6
                || (!allow_loopback && ip.is_loopback())
                || is_mapped_blocked
        }
    };
    if blocked {
        return Err((
            StatusCode::FORBIDDEN,
            "Upstream host is not allowed".to_string(),
        ));
    }
    Ok(parsed)
}

fn maybe_gunzip_bytes(
    buf: Vec<u8>,
    max_bytes: usize,
    label: &str,
) -> Result<Vec<u8>, (StatusCode, String)> {
    if !buf.starts_with(&[0x1F, 0x8B]) {
        return Ok(buf);
    }
    let decoder = GzDecoder::new(&buf[..]);
    let mut limited = decoder.take((max_bytes + 1) as u64);
    let mut out = Vec::new();
    limited.read_to_end(&mut out).map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("Failed to gunzip {label}: {e}"),
        )
    })?;
    if out.len() > max_bytes {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("{label} exceeds {max_bytes} byte limit"),
        ));
    }
    Ok(out)
}

fn decode_text_bytes_with_charset(buf: Vec<u8>, content_type: Option<&str>) -> String {
    if let Some(rest) = buf.strip_prefix(&[0xEF, 0xBB, 0xBF]) {
        return String::from_utf8_lossy(rest).into_owned();
    }
    if let Some(rest) = buf.strip_prefix(&[0xFF, 0xFE]) {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| u16::from_le_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    if let Some(rest) = buf.strip_prefix(&[0xFE, 0xFF]) {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| u16::from_be_bytes([c[0], c[1]]))
            .collect();
        return String::from_utf16_lossy(&units);
    }
    match String::from_utf8(buf) {
        Ok(s) => s,
        Err(err) => {
            let bytes = err.as_bytes();
            let ct_lower = content_type.unwrap_or("").to_ascii_lowercase();
            let is_win1254_ct =
                ct_lower.contains("windows-1254") || ct_lower.contains("iso-8859-9");
            let has_turkish_bytes = bytes
                .iter()
                .any(|&b| matches!(b, 0xD0 | 0xDD | 0xDE | 0xF0 | 0xFD | 0xFE));
            if is_win1254_ct || has_turkish_bytes {
                decode_windows_1254(bytes)
            } else {
                decode_windows_1252(bytes)
            }
        }
    }
}

#[cfg(test)]
fn decode_text_bytes(buf: Vec<u8>) -> String {
    decode_text_bytes_with_charset(buf, None)
}

fn decode_windows_1252_byte(b: u8) -> char {
    const WIN1252_80_9F: [char; 32] = [
        '\u{20AC}', '\u{FFFD}', '\u{201A}', '\u{0192}', '\u{201E}', '\u{2026}', '\u{2020}', '\u{2021}',
        '\u{02C6}', '\u{2030}', '\u{0160}', '\u{2039}', '\u{0152}', '\u{FFFD}', '\u{017D}', '\u{FFFD}',
        '\u{FFFD}', '\u{2018}', '\u{2019}', '\u{201C}', '\u{201D}', '\u{2022}', '\u{2013}', '\u{2014}',
        '\u{02DC}', '\u{2122}', '\u{0161}', '\u{203A}', '\u{0153}', '\u{FFFD}', '\u{017E}', '\u{0178}',
    ];
    match b {
        0x00..=0x7F => b as char,
        0x80..=0x9F => WIN1252_80_9F[(b - 0x80) as usize],
        0xA0..=0xFF => char::from(b),
    }
}

fn decode_windows_1252(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        out.push(decode_windows_1252_byte(b));
    }
    out
}

fn decode_windows_1254(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len());
    for &b in bytes {
        let ch = match b {
            0xD0 => '\u{011E}', // Ğ
            0xDD => '\u{0130}', // İ
            0xDE => '\u{015E}', // Ş
            0xF0 => '\u{011F}', // ğ
            0xFD => '\u{0131}', // ı
            0xFE => '\u{015F}', // ş
            _ => decode_windows_1252_byte(b),
        };
        out.push(ch);
    }
    out
}

async fn read_text_with_limit_err(
    mut resp: reqwest::Response,
    max_bytes: usize,
    label: &str,
) -> Result<String, (StatusCode, String)> {
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("{label} exceeds {max_bytes} byte limit"),
            ));
        }
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("Failed to read {label}: {e}"),
        )
    })? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("{label} exceeds {max_bytes} byte limit"),
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    let raw_bytes = maybe_gunzip_bytes(buf, max_bytes, label)?;
    Ok(decode_text_bytes_with_charset(
        raw_bytes,
        content_type.as_deref(),
    ))
}

async fn read_text_with_limit(
    resp: reqwest::Response,
    max_bytes: usize,
    label: &str,
) -> Result<String, Response> {
    read_text_with_limit_err(resp, max_bytes, label)
        .await
        .map_err(|(status, msg)| cors_error_response(status, msg))
}

async fn proxy_media_url(
    state: &ProxyState,
    method: Method,
    target_url: &str,
    custom_headers: &HashMap<String, String>,
    ref_id: &str,
    incoming_headers: &HeaderMap,
    rendition_shift: Option<RenditionShiftDirective>,
) -> Response {
    if let Err((status, msg)) = validate_upstream_url(
        target_url,
        state.allow_loopback_upstream.load(Ordering::Acquire),
    ) {
        return cors_error_response(status, msg);
    }

    let is_head = method == Method::HEAD;
    let is_m3u8_url = is_hls_response(target_url, None);
    let use_media_client = !is_m3u8_url;
    let forward_range = !is_m3u8_url;
    let client_sent_range = forward_range && incoming_headers.get(header::RANGE).is_some();

    let req_headers = build_upstream_headers_with_opts(
        custom_headers,
        incoming_headers,
        forward_range,
        use_media_client,
    );
    let client = if use_media_client {
        &state.media_client
    } else {
        &state.client
    };
    let upstream_method = if is_head {
        reqwest::Method::HEAD
    } else {
        reqwest::Method::GET
    };

    let resp = match client
        .request(upstream_method, target_url)
        .headers(req_headers)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            state.metrics.record_upstream_error();
            return cors_error_response(StatusCode::BAD_GATEWAY, format!("Upstream error: {e}"));
        }
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let final_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_length = resp.content_length();

    let is_hls_target = status.is_success()
        && status != StatusCode::PARTIAL_CONTENT
        && is_hls_response(&final_url, content_type.as_deref());

    if is_hls_target {
        if is_head {
            return cors_headers(Response::builder().status(status))
                .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")
                .header(header::CACHE_CONTROL, "no-store")
                .body(Body::empty())
                .unwrap_or_else(|_| {
                    cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
                });
        }
        let playlist_text = match read_text_with_limit(resp, MAX_TEXT_ASSET_BYTES, "M3U8").await {
            Ok(t) => t,
            Err(err_resp) => {
                state.metrics.record_upstream_error();
                return err_resp;
            }
        };

        return build_rewritten_hls_response(
            state,
            &playlist_text,
            custom_headers,
            &final_url,
            ref_id,
            rendition_shift,
        )
        .await;
    }

    let is_vtt_asset = Url::parse(&final_url)
        .ok()
        .map(|u| {
            let p = u.path().to_ascii_lowercase();
            p.ends_with(".vtt") || p.ends_with(".webvtt")
        })
        .unwrap_or_else(|| {
            let lower = final_url
                .split('?')
                .next()
                .unwrap_or(&final_url)
                .to_ascii_lowercase();
            lower.ends_with(".vtt") || lower.ends_with(".webvtt")
        });
    let force_vtt_content_type = is_vtt_asset
        && match content_type.as_deref() {
            None => true,
            Some(ct) => {
                let lower = ct.trim().to_ascii_lowercase();
                lower.starts_with("text/plain") || lower.starts_with("application/octet-stream")
            }
        };

    // Disguised HLS segments (e.g. FlixCloud / Vumeto `*.png`/`*.jpg` served as `image/*`)
    // may be either MPEG-TS (`0x47`) or fMP4 (`ftyp`/`styp`/`moof`/`moov`/`sidx`).
    // Peek the first chunk to emit the accurate video Content-Type without buffering.
    // For 206 Partial Content, only sniff magic bytes when Content-Range starts at byte 0;
    // mid-segment ranges fall back to normalized `video/mp2t`.
    let is_disguised_image_media = status.is_success()
        && !is_vtt_asset
        && !is_head
        && content_type
            .as_deref()
            .is_some_and(|ct| ct.trim().to_ascii_lowercase().starts_with("image/"))
        && (status != StatusCode::PARTIAL_CONTENT
            || resp
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok())
                .is_some_and(|cr| cr.trim().to_ascii_lowercase().starts_with("bytes 0-")));

    let mut builder = cors_headers(Response::builder().status(status));
    if force_vtt_content_type {
        builder = builder.header(header::CONTENT_TYPE, "text/vtt; charset=utf-8");
    }
    for header_name in [
        reqwest::header::CONTENT_TYPE,
        reqwest::header::CONTENT_RANGE,
        reqwest::header::ACCEPT_RANGES,
        reqwest::header::CONTENT_LENGTH,
    ] {
        if let Some(val) = resp.headers().get(&header_name) {
            if header_name == reqwest::header::CONTENT_TYPE {
                if force_vtt_content_type || is_disguised_image_media {
                    continue;
                }
                if let Ok(ct_str) = val.to_str() {
                    let normalized = if ct_str.trim().to_ascii_lowercase().starts_with("image/") {
                        state
                            .disguised_mime_cache
                            .read()
                            .ok()
                            .and_then(|cache| {
                                cache.get(&final_url).or_else(|| cache.get(target_url))
                            })
                            .unwrap_or_else(|| normalize_media_content_type(ct_str))
                    } else {
                        normalize_media_content_type(ct_str)
                    };
                    if let Ok(ax_val) = HeaderValue::from_str(normalized) {
                        builder = builder.header(header::CONTENT_TYPE, ax_val);
                    }
                    continue;
                }
            }
            if let (Ok(ax_name), Ok(ax_val)) = (
                HeaderName::from_bytes(header_name.as_str().as_bytes()),
                HeaderValue::from_bytes(val.as_bytes()),
            ) {
                builder = builder.header(ax_name, ax_val);
            }
        }
    }

    if status == StatusCode::OK
        && !client_sent_range
        && content_length.is_some()
        && resp.headers().get(reqwest::header::ACCEPT_RANGES).is_none()
    {
        builder = builder.header(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }

    if is_head {
        return builder
            .body(Body::empty())
            .unwrap_or_else(|_| {
                cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
            });
    }

    if is_disguised_image_media {
        let mut upstream = resp.bytes_stream();
        match upstream.next().await {
            Some(Ok(first_chunk)) => {
                let sniffed_opt = sniff_disguised_media_content_type(&first_chunk);
                if let Some(detected) = sniffed_opt {
                    if let Ok(mut cache) = state.disguised_mime_cache.write() {
                        cache.insert(final_url.clone(), detected);
                        if final_url != target_url {
                            cache.insert(target_url.to_string(), detected);
                        }
                    }
                }
                let sniffed_ct = sniffed_opt.unwrap_or("video/mp2t");
                builder = builder.header(header::CONTENT_TYPE, sniffed_ct);
                state.metrics.record_media_response();
                let chained = stream::once(async move { Ok::<_, reqwest::Error>(first_chunk) })
                    .chain(upstream);
                return build_streamed_media_response(builder, chained, &state.metrics);
            }
            Some(Err(e)) => {
                state.metrics.record_upstream_error();
                return cors_error_response(
                    StatusCode::BAD_GATEWAY,
                    format!("Upstream stream error: {e}"),
                );
            }
            None => {
                builder = builder.header(header::CONTENT_TYPE, "video/mp2t");
                state.metrics.record_media_response();
                return builder.body(Body::empty()).unwrap_or_else(|_| {
                    cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
                });
            }
        }
    }

    // Some providers (e.g. TRAnimeİzle `/w/<token>` and `/w/<token>/v0`) serve HLS
    // playlists with `Content-Type: application/octet-stream` and no `.m3u8` suffix.
    // Peek the first chunk and rewrite as HLS when it starts with `#EXTM3U`, while
    // passing real binary video segments straight through without buffering.
    let should_sniff_hls = status.is_success()
        && status != StatusCode::PARTIAL_CONTENT
        && !is_vtt_asset
        && should_sniff_hls_payload(content_type.as_deref(), content_length);

    if should_sniff_hls {
        let mut upstream = resp.bytes_stream();
        match upstream.next().await {
            Some(Ok(first_chunk)) if looks_like_hls_magic(&first_chunk) => {
                let mut buf = Vec::with_capacity(
                    content_length
                        .map(|n| (n as usize).min(MAX_SNIFFED_HLS_BYTES))
                        .unwrap_or_else(|| first_chunk.len().max(4096)),
                );
                buf.extend_from_slice(&first_chunk);
                let mut exceeded = buf.len() > MAX_SNIFFED_HLS_BYTES;
                while !exceeded {
                    match upstream.next().await {
                        Some(Ok(chunk)) => {
                            if buf.len().saturating_add(chunk.len()) > MAX_SNIFFED_HLS_BYTES {
                                exceeded = true;
                                break;
                            }
                            buf.extend_from_slice(&chunk);
                        }
                        Some(Err(e)) => {
                            state.metrics.record_upstream_error();
                            return cors_error_response(
                                StatusCode::BAD_GATEWAY,
                                format!("Failed to read M3U8: {e}"),
                            );
                        }
                        None => break,
                    }
                }
                if !exceeded {
                    if let Ok(playlist_text) = String::from_utf8(buf) {
                        return build_rewritten_hls_response(
                            state,
                            &playlist_text,
                            custom_headers,
                            &final_url,
                            ref_id,
                            rendition_shift,
                        )
                        .await;
                    }
                }
                state.metrics.record_upstream_error();
                return cors_error_response(
                    StatusCode::BAD_GATEWAY,
                    "Invalid disguised HLS playlist",
                );
            }
            Some(Ok(first_chunk)) => {
                state.metrics.record_media_response();
                let chained = stream::once(async move { Ok::<_, reqwest::Error>(first_chunk) })
                    .chain(upstream);
                return build_streamed_media_response(builder, chained, &state.metrics);
            }
            Some(Err(e)) => {
                state.metrics.record_upstream_error();
                return cors_error_response(
                    StatusCode::BAD_GATEWAY,
                    format!("Upstream stream error: {e}"),
                );
            }
            None => {
                state.metrics.record_media_response();
                return builder.body(Body::empty()).unwrap_or_else(|_| {
                    cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
                });
            }
        }
    }

    state.metrics.record_media_response();
    build_streamed_media_response(builder, resp.bytes_stream(), &state.metrics)
}

fn build_streamed_media_response<S, B>(
    builder: axum::http::response::Builder,
    upstream: S,
    metrics: &Arc<ProxyMetrics>,
) -> Response
where
    S: futures_util::Stream<Item = Result<B, reqwest::Error>> + Send + 'static,
    B: AsRef<[u8]> + Into<axum::body::Bytes> + Send + 'static,
{
    let body = if metrics.is_enabled() {
        let metrics = Arc::clone(metrics);
        Body::from_stream(upstream.map(move |item| {
            match &item {
                Ok(chunk) => metrics.record_media_bytes(chunk.as_ref().len() as u64),
                Err(_) => metrics.record_upstream_error(),
            }
            item
        }))
    } else {
        Body::from_stream(upstream)
    };
    builder
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

async fn fetch_aes128_key_cached(
    state: &ProxyState,
    key_url: &str,
    custom_headers: &HashMap<String, String>,
) -> Result<[u8; 16], String> {
    if let Ok(cache) = state.aes_key_cache.read() {
        if let Some(&key) = cache.get(key_url) {
            return Ok(key);
        }
    }
    validate_upstream_url(
        key_url,
        state.allow_loopback_upstream.load(Ordering::Acquire),
    )
    .map_err(|(_, msg)| msg)?;

    let empty = HeaderMap::new();
    let req_headers = build_upstream_headers_with_opts(custom_headers, &empty, false, true);
    let resp = state
        .media_client
        .get(key_url)
        .headers(req_headers)
        .send()
        .await
        .map_err(|e| format!("AES key fetch failed: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("AES key HTTP {}", resp.status().as_u16()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("AES key read failed: {e}"))?;
    if bytes.len() != 16 {
        return Err(format!("AES key length {} != 16", bytes.len()));
    }
    let mut key = [0u8; 16];
    key.copy_from_slice(&bytes);
    if let Ok(mut cache) = state.aes_key_cache.write() {
        cache.insert(key_url.to_string(), key);
    }
    Ok(key)
}

async fn fetch_playlist_text_for_probe(
    state: &ProxyState,
    url: &str,
    custom_headers: &HashMap<String, String>,
) -> Option<(String, String)> {
    validate_upstream_url(url, state.allow_loopback_upstream.load(Ordering::Acquire)).ok()?;
    let empty = HeaderMap::new();
    let req_headers = build_upstream_headers_with_opts(custom_headers, &empty, false, false);
    let resp = state.client.get(url).headers(req_headers).send().await.ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let final_url = resp.url().to_string();
    let raw = read_text_with_limit_err(resp, MAX_TEXT_ASSET_BYTES, "M3U8-probe")
        .await
        .ok()?;
    Some((final_url, maybe_decrypt_hls_playlist(&raw, custom_headers)))
}

async fn fetch_segment_prefix_for_probe(
    state: &ProxyState,
    seg_url: &str,
    custom_headers: &HashMap<String, String>,
) -> Option<Vec<u8>> {
    validate_upstream_url(
        seg_url,
        state.allow_loopback_upstream.load(Ordering::Acquire),
    )
    .ok()?;
    let empty = HeaderMap::new();
    let req_headers = build_upstream_headers_with_opts(custom_headers, &empty, false, true);
    let resp = state
        .media_client
        .get(seg_url)
        .headers(req_headers)
        .send()
        .await
        .ok()?;
    if !resp.status().is_success() {
        return None;
    }
    let mut stream = resp.bytes_stream();
    let mut buf = Vec::with_capacity(TS_PROBE_PREFIX_BYTES);
    while let Some(item) = stream.next().await {
        let chunk = item.ok()?;
        let remaining = TS_PROBE_PREFIX_BYTES.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        let take = chunk.len().min(remaining);
        buf.extend_from_slice(&chunk[..take]);
        if buf.len() >= TS_PROBE_PREFIX_BYTES {
            break;
        }
    }
    if buf.is_empty() {
        None
    } else {
        Some(buf)
    }
}

async fn probe_rendition_first_timestamps(
    state: &ProxyState,
    playlist_url: &str,
    custom_headers: &HashMap<String, String>,
) -> Option<ts_sync::TsFirstTimestamps> {
    let (final_url, text) = fetch_playlist_text_for_probe(state, playlist_url, custom_headers).await?;
    let seg = parse_first_segment(&text, &final_url)?;
    if seg.has_init_map || seg.has_unsupported_drm {
        return None;
    }
    let prefix = fetch_segment_prefix_for_probe(state, &seg.url, custom_headers).await?;
    let ts_bytes = if let Some(key_spec) = seg.key {
        if key_spec.method == "AES-128" {
            let key_url = key_spec.uri?;
            let key = fetch_aes128_key_cached(state, &key_url, custom_headers)
                .await
                .ok()?;
            let iv = key_spec
                .iv
                .unwrap_or_else(|| iv_from_media_sequence(seg.media_sequence));
            decrypt_aes128_cbc_prefix(&prefix, &key, &iv).ok()?
        } else {
            return None;
        }
    } else {
        prefix
    };
    extract_first_ts_timestamps(&ts_bytes)
}

async fn probe_master_audio_offsets(
    state: &ProxyState,
    master: &MasterRenditions,
    custom_headers: &HashMap<String, String>,
) -> HashMap<String, i64> {
    let Some(video_url) = master.video_variants.first() else {
        return HashMap::new();
    };
    if master.audio_renditions.is_empty() {
        return HashMap::new();
    }

    let video_fut = probe_rendition_first_timestamps(state, video_url, custom_headers);
    let audio_futs = master
        .audio_renditions
        .iter()
        .take(6)
        .map(|url| async move {
            let ts = probe_rendition_first_timestamps(state, url, custom_headers).await;
            (url.clone(), ts)
        });

    let (video_ts, audio_results) = tokio::join!(video_fut, join_all(audio_futs));
    let Some(video_ref) = video_ts.and_then(|t| t.video_reference()) else {
        return HashMap::new();
    };

    let mut offsets = HashMap::new();
    for (audio_url, audio_ts) in audio_results {
        if let Some(audio_ref) = audio_ts.and_then(|t| t.audio_reference()) {
            let delta = compute_auto_audio_delta_ticks(video_ref, audio_ref);
            if delta != 0 {
                offsets.insert(audio_url, delta);
            }
        }
    }
    offsets
}

async fn proxy_shifted_ts_segment(
    state: &ProxyState,
    method: Method,
    target_url: &str,
    custom_headers: &HashMap<String, String>,
    plan: &SegmentShiftPlan,
    media_seq: u64,
    incoming_headers: &HeaderMap,
) -> Response {
    if let Err((status, msg)) = validate_upstream_url(
        target_url,
        state.allow_loopback_upstream.load(Ordering::Acquire),
    ) {
        return cors_error_response(status, msg);
    }

    let is_head = method == Method::HEAD;
    let empty_incoming = HeaderMap::new();
    let req_headers =
        build_upstream_headers_with_opts(custom_headers, &empty_incoming, false, true);
    let resp = match state
        .media_client
        .get(target_url)
        .headers(req_headers)
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            state.metrics.record_upstream_error();
            return cors_error_response(StatusCode::BAD_GATEWAY, format!("Upstream error: {e}"));
        }
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    if !status.is_success() {
        state.metrics.record_upstream_error();
        return cors_error_response(status, format!("Segment upstream HTTP {}", status.as_u16()));
    }

    if let Some(len) = resp.content_length() {
        if len as usize > MAX_TS_SHIFT_SEGMENT_BYTES {
            return cors_error_response(
                StatusCode::PAYLOAD_TOO_LARGE,
                "Segment exceeds shift buffer limit",
            );
        }
    }

    let mut raw = Vec::new();
    let mut stream = resp.bytes_stream();
    while let Some(item) = stream.next().await {
        match item {
            Ok(chunk) => {
                if raw.len().saturating_add(chunk.len()) > MAX_TS_SHIFT_SEGMENT_BYTES {
                    return cors_error_response(
                        StatusCode::PAYLOAD_TOO_LARGE,
                        "Segment exceeds shift buffer limit",
                    );
                }
                raw.extend_from_slice(&chunk);
            }
            Err(e) => {
                state.metrics.record_upstream_error();
                return cors_error_response(
                    StatusCode::BAD_GATEWAY,
                    format!("Upstream segment error: {e}"),
                );
            }
        }
    }

    let mut out_bytes = if let Some(key_url) = plan.aes128_key_url.as_deref() {
        match fetch_aes128_key_cached(state, key_url, custom_headers).await {
            Ok(key) => {
                let iv = plan
                    .explicit_iv
                    .unwrap_or_else(|| iv_from_media_sequence(media_seq));
                match decrypt_aes128_cbc_full(&raw, &key, &iv) {
                    Ok(plain) => plain,
                    Err(e) => {
                        state.metrics.record_upstream_error();
                        return cors_error_response(StatusCode::BAD_GATEWAY, e);
                    }
                }
            }
            Err(e) => {
                state.metrics.record_upstream_error();
                return cors_error_response(StatusCode::BAD_GATEWAY, e);
            }
        }
    } else {
        raw
    };

    shift_mpegts_timestamps(&mut out_bytes, plan.shift_ticks, plan.mode);
    let payload = Bytes::from(out_bytes);
    let total = payload.len();
    state.metrics.record_media_response();
    state.metrics.record_media_bytes(total as u64);

    if let Some(range_val) = incoming_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
    {
        if let Some((start, end)) = parse_byte_range(range_val, total) {
            let slice = payload.slice(start..=end);
            let len = slice.len();
            return cors_headers(Response::builder().status(StatusCode::PARTIAL_CONTENT))
                .header(header::CONTENT_TYPE, "video/mp2t")
                .header(header::ACCEPT_RANGES, "bytes")
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{total}"),
                )
                .header(header::CONTENT_LENGTH, len.to_string())
                .body(if is_head {
                    Body::empty()
                } else {
                    Body::from(slice)
                })
                .unwrap_or_else(|_| {
                    cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
                });
        }
        return cors_headers(Response::builder().status(StatusCode::RANGE_NOT_SATISFIABLE))
            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
            .body(Body::empty())
            .unwrap_or_else(|_| {
                cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
            });
    }

    cors_headers(Response::builder().status(StatusCode::OK))
        .header(header::CONTENT_TYPE, "video/mp2t")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, total.to_string())
        .body(if is_head {
            Body::empty()
        } else {
            Body::from(payload)
        })
        .unwrap_or_else(|_| {
            cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
        })
}

async fn build_rewritten_hls_response(
    state: &ProxyState,
    playlist_text: &str,
    custom_headers: &HashMap<String, String>,
    final_url: &str,
    ref_id: &str,
    rendition_shift: Option<RenditionShiftDirective>,
) -> Response {
    let proxy_port = state.port.load(Ordering::Acquire);
    let auth_token = &state.auth_token;
    let decrypted_text = maybe_decrypt_hls_playlist(playlist_text, custom_headers);

    let audio_sync_override_ms = if !ref_id.is_empty() {
        state
            .streams
            .read()
            .ok()
            .and_then(|reg| reg.get(ref_id).and_then(|s| s.audio_sync_override_ms))
    } else {
        None
    };

    let is_master = decrypted_text.contains("#EXT-X-STREAM-INF:")
        || decrypted_text.contains("#EXT-X-MEDIA:");
    let is_media = decrypted_text.contains("#EXTINF:");

    let rewritten = if is_master && rendition_shift.is_none() {
        let master = parse_master_renditions(&decrypted_text, final_url);
        let mut rendition_directives: HashMap<String, String> = HashMap::new();

        if !master.audio_renditions.is_empty() {
            match audio_sync_override_ms {
                None => {
                    // Auto Self-Heal mode: probe seg[0] PTS/DTS (cached per stream+master)
                    let cache_key = format!("{ref_id}\0{final_url}");
                    let offsets = if let Some(hit) = state
                        .auto_sync_cache
                        .read()
                        .ok()
                        .and_then(|c| c.get(&cache_key).cloned())
                    {
                        hit
                    } else {
                        let probed = tokio::time::timeout(
                            TS_AUTO_PROBE_TIMEOUT,
                            probe_master_audio_offsets(state, &master, custom_headers),
                        )
                        .await
                        .unwrap_or_default();
                        if let Ok(mut c) = state.auto_sync_cache.write() {
                            c.insert(cache_key, probed.clone());
                        }
                        probed
                    };
                    if let Ok(mut reg) = state.rendition_shifts.write() {
                        for (audio_url, delta_ticks) in offsets {
                            if delta_ticks != 0 {
                                let id = Uuid::new_v4().simple().to_string();
                                reg.insert(
                                    id.clone(),
                                    RenditionShiftDirective {
                                        shift_ticks: delta_ticks,
                                        mode: ShiftMode::AllStreams,
                                    },
                                );
                                rendition_directives.insert(audio_url, id);
                            }
                        }
                    }
                }
                Some(manual_ms) if manual_ms > 0 => {
                    if let Ok(mut reg) = state.rendition_shifts.write() {
                        let id = Uuid::new_v4().simple().to_string();
                        reg.insert(
                            id.clone(),
                            RenditionShiftDirective {
                                shift_ticks: manual_ms * TICKS_PER_MS,
                                mode: ShiftMode::AllStreams,
                            },
                        );
                        for audio_url in &master.audio_renditions {
                            rendition_directives.insert(audio_url.clone(), id.clone());
                        }
                    }
                }
                Some(manual_ms) if manual_ms < 0 => {
                    // Negative audio offset = shift video forward (zero underflow!)
                    if let Ok(mut reg) = state.rendition_shifts.write() {
                        let id = Uuid::new_v4().simple().to_string();
                        reg.insert(
                            id.clone(),
                            RenditionShiftDirective {
                                shift_ticks: (-manual_ms) * TICKS_PER_MS,
                                mode: ShiftMode::AllStreams,
                            },
                        );
                        for video_url in &master.video_variants {
                            rendition_directives.insert(video_url.clone(), id.clone());
                        }
                    }
                }
                Some(_) => {}
            }
        } else if let Some(manual_ms) = audio_sync_override_ms {
            if manual_ms != 0 && !master.video_variants.is_empty() {
                let directive = if manual_ms > 0 {
                    RenditionShiftDirective {
                        shift_ticks: manual_ms * TICKS_PER_MS,
                        mode: ShiftMode::AudioOnlyInMuxed,
                    }
                } else {
                    RenditionShiftDirective {
                        shift_ticks: (-manual_ms) * TICKS_PER_MS,
                        mode: ShiftMode::VideoOnlyInMuxed,
                    }
                };
                if let Ok(mut reg) = state.rendition_shifts.write() {
                    let id = Uuid::new_v4().simple().to_string();
                    reg.insert(id.clone(), directive);
                    for video_url in &master.video_variants {
                        rendition_directives.insert(video_url.clone(), id.clone());
                    }
                }
            }
        }

        if rendition_directives.is_empty() {
            rewrite_m3u8_playlist(&decrypted_text, final_url, proxy_port, ref_id, auth_token)
        } else {
            rewrite_master_playlist_with_directives(
                &decrypted_text,
                final_url,
                proxy_port,
                ref_id,
                auth_token,
                &rendition_directives,
            )
        }
    } else if is_media {
        let effective_directive = rendition_shift.or_else(|| {
            let manual_ms = audio_sync_override_ms?;
            if manual_ms == 0 {
                return None;
            }
            if manual_ms > 0 {
                Some(RenditionShiftDirective {
                    shift_ticks: manual_ms * TICKS_PER_MS,
                    mode: ShiftMode::AudioOnlyInMuxed,
                })
            } else {
                Some(RenditionShiftDirective {
                    shift_ticks: (-manual_ms) * TICKS_PER_MS,
                    mode: ShiftMode::VideoOnlyInMuxed,
                })
            }
        });

        let has_fmp4_or_drm = decrypted_text.contains("#EXT-X-MAP:")
            || decrypted_text.contains("METHOD=SAMPLE-AES");

        if let Some(dir) = effective_directive.filter(|d| d.shift_ticks != 0 && !has_fmp4_or_drm) {
            rewrite_media_playlist_with_shift(
                state,
                &decrypted_text,
                final_url,
                proxy_port,
                ref_id,
                auth_token,
                dir,
            )
        } else {
            rewrite_m3u8_playlist(&decrypted_text, final_url, proxy_port, ref_id, auth_token)
        }
    } else {
        rewrite_m3u8_playlist(&decrypted_text, final_url, proxy_port, ref_id, auth_token)
    };

    state.metrics.record_hls_playlist(rewritten.len() as u64);

    let builder = cors_headers(Response::builder().status(StatusCode::OK))
        .header(
            header::CONTENT_TYPE,
            "application/vnd.apple.mpegurl; charset=utf-8",
        )
        .header(header::CACHE_CONTROL, "no-store");
    builder
        .body(Body::from(rewritten))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn sniff_disguised_media_content_type(bytes: &[u8]) -> Option<&'static str> {
    if bytes.len() >= 8 && matches!(&bytes[4..8], b"ftyp" | b"styp" | b"moof" | b"moov" | b"sidx") {
        Some("video/mp4")
    } else if bytes.first() == Some(&0x47) {
        Some("video/mp2t")
    } else {
        None
    }
}

fn normalize_media_content_type(content_type: &str) -> &str {
    // Disguised HLS segments (e.g. FlixCloud `seg-*.png` served as `image/png`) are rejected
    // by iOS AVPlayer / CoreMedia unless normalized to `video/mp2t`.
    if content_type.trim().to_ascii_lowercase().starts_with("image/") {
        "video/mp2t"
    } else {
        content_type
    }
}

fn should_sniff_hls_payload(content_type: Option<&str>, content_length: Option<u64>) -> bool {
    if let Some(len) = content_length {
        if len as usize > MAX_SNIFFED_HLS_BYTES {
            return false;
        }
    }
    match content_type {
        None => true,
        Some(ct) => {
            let lower = ct.to_ascii_lowercase();
            !(lower.starts_with("video/")
                || lower.starts_with("audio/")
                || lower.starts_with("image/"))
        }
    }
}

fn looks_like_hls_magic(bytes: &[u8]) -> bool {
    let slice = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    let trimmed = slice
        .iter()
        .position(|b| !b.is_ascii_whitespace())
        .map(|idx| &slice[idx..])
        .unwrap_or(&[]);
    trimmed.starts_with(b"#EXTM3U")
}

pub fn looks_like_non_subtitle_payload(raw: &str) -> bool {
    let trimmed = raw.trim_start_matches('\u{feff}').trim();
    if trimmed.is_empty() {
        return true;
    }
    let prefix: String = trimmed.chars().take(512).collect();
    let lower = prefix.to_ascii_lowercase();
    let has_subtitle_markers = trimmed.contains("-->")
        || trimmed.contains("Dialogue:")
        || lower.starts_with("webvtt");
    if lower.starts_with("<!doctype html")
        || lower.starts_with("<html")
        || lower.starts_with("<head")
        || lower.starts_with("<body")
        || (!has_subtitle_markers
            && (lower.contains("<!doctype html") || lower.contains("<html")))
    {
        return true;
    }
    if lower.starts_with("<?xml") || lower.starts_with("<error") {
        return true;
    }
    if trimmed.starts_with('{') && (trimmed.ends_with('}') || lower.contains("\":")) {
        return true;
    }
    if trimmed.starts_with('[')
        && (trimmed.ends_with(']') || lower.starts_with("[{"))
        && !lower.contains("[script info]")
        && !lower.contains("[events]")
    {
        return true;
    }
    false
}

pub fn has_playable_vtt_cues(vtt: &str) -> bool {
    for line in vtt.lines() {
        if let Some((left, right)) = line.split_once("-->") {
            let start_tok = left.trim();
            let end_tok = right.trim().split_whitespace().next().unwrap_or("");
            if normalize_vtt_timestamp_token(start_tok).is_some()
                && normalize_vtt_timestamp_token(end_tok).is_some()
            {
                return true;
            }
        }
    }
    false
}

pub fn convert_inline_subtitle_vtt(
    content: &str,
    format: SubtitleFormat,
) -> Result<String, String> {
    if looks_like_non_subtitle_payload(content) {
        return Err("Subtitle source returned invalid or empty subtitle content".to_string());
    }
    let vtt = subtitle_to_vtt(content, &format);
    if !has_playable_vtt_cues(&vtt) {
        return Err("Subtitle source returned invalid or empty subtitle content".to_string());
    }
    Ok(vtt)
}

async fn try_fetch_and_convert_subtitle_once(
    state: &ProxyState,
    url: &str,
    headers: &HashMap<String, String>,
    format: &SubtitleFormat,
) -> Result<String, (StatusCode, String)> {
    let empty_incoming = HeaderMap::new();
    let req_headers = build_upstream_headers(headers, &empty_incoming);
    let resp = match tokio::time::timeout(
        Duration::from_secs(20),
        state.client.get(url).headers(req_headers).send(),
    )
    .await
    {
        Ok(Ok(r)) => r,
        Ok(Err(e)) => return Err((StatusCode::BAD_GATEWAY, format!("Upstream error: {e}"))),
        Err(_) => {
            return Err((
                StatusCode::GATEWAY_TIMEOUT,
                "Subtitle upstream timed out".to_string(),
            ))
        }
    };

    if !resp.status().is_success() {
        let code = resp.status().as_u16();
        let host = Url::parse(url)
            .ok()
            .and_then(|u| u.host_str().map(str::to_string))
            .unwrap_or_else(|| "upstream".to_string());
        return Err((
            StatusCode::from_u16(code).unwrap_or(StatusCode::BAD_GATEWAY),
            format!("Subtitle fetch failed (HTTP {code} · {host})"),
        ));
    }

    let raw = match tokio::time::timeout(
        Duration::from_secs(20),
        read_text_with_limit_err(resp, MAX_TEXT_ASSET_BYTES, "subtitle"),
    )
    .await
    {
        Ok(Ok(t)) => t,
        Ok(Err(err)) => return Err(err),
        Err(_) => {
            return Err((
                StatusCode::GATEWAY_TIMEOUT,
                "Subtitle body timed out".to_string(),
            ))
        }
    };

    if looks_like_non_subtitle_payload(&raw) {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Subtitle source returned invalid or empty subtitle content".to_string(),
        ));
    }

    let vtt = subtitle_to_vtt(&raw, format);
    if !has_playable_vtt_cues(&vtt) {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Subtitle source returned invalid or empty subtitle content".to_string(),
        ));
    }

    Ok(vtt)
}

fn sanitize_public_headers(headers: &HashMap<String, String>) -> HashMap<String, String> {
    headers
        .iter()
        .filter(|(k, v)| !k.to_ascii_lowercase().starts_with("x-atris-") && !v.trim().is_empty())
        .map(|(k, v)| (k.clone(), v.clone()))
        .collect()
}

fn find_header_ci<'a>(headers: &'a HashMap<String, String>, name: &str) -> Option<&'a str> {
    headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(name))
        .map(|(_, v)| v.as_str())
}

fn build_subtitle_header_attempts(
    primary: &HashMap<String, String>,
    fallback: Option<&HashMap<String, String>>,
) -> Vec<HashMap<String, String>> {
    let mut attempts: Vec<HashMap<String, String>> = Vec::new();
    let push_unique = |list: &mut Vec<HashMap<String, String>>, candidate: HashMap<String, String>| {
        if !list.iter().any(|existing| existing == &candidate) {
            list.push(candidate);
        }
    };

    let clean_primary = sanitize_public_headers(primary);
    push_unique(&mut attempts, clean_primary.clone());

    let clean_fb = fallback.map(sanitize_public_headers).unwrap_or_default();
    if !clean_fb.is_empty() {
        let mut merged = clean_fb.clone();
        for (k, v) in &clean_primary {
            merged.insert(k.clone(), v.clone());
        }
        push_unique(&mut attempts, merged);
        push_unique(&mut attempts, clean_fb.clone());
    }

    // Try headerless retry promptly when primary headers are rejected by third-party CDNs
    push_unique(&mut attempts, HashMap::new());

    if let Some(referer) = find_header_ci(&clean_fb, "referer")
        .or_else(|| find_header_ci(&clean_primary, "referer"))
    {
        let mut ref_only = HashMap::new();
        ref_only.insert("Referer".to_string(), referer.to_string());
        push_unique(&mut attempts, ref_only);
    }

    attempts
}

async fn fetch_and_convert_subtitle_cached_bytes(
    state: &ProxyState,
    url: &str,
    headers: &HashMap<String, String>,
    fallback_headers: Option<&HashMap<String, String>>,
    fallback_urls: &[String],
    format: &SubtitleFormat,
) -> Result<Bytes, (StatusCode, String)> {
    let cache_key = build_subtitle_cache_key(url, headers, fallback_headers, fallback_urls, format);
    if let Ok(mut cache) = state.subtitle_cache.write() {
        if let Some(hit) = cache.get(&cache_key) {
            return Ok(hit);
        }
    }

    let mut candidate_urls: Vec<&str> = Vec::with_capacity(1 + fallback_urls.len());
    if !url.trim().is_empty() {
        candidate_urls.push(url);
    }
    for fb in fallback_urls {
        let trimmed = fb.trim();
        if !trimmed.is_empty() && !candidate_urls.contains(&trimmed) {
            candidate_urls.push(trimmed);
        }
    }

    let allow_loopback = state.allow_loopback_upstream.load(Ordering::Acquire);
    let attempts = build_subtitle_header_attempts(headers, fallback_headers);
    let mut primary_err: Option<(StatusCode, String)> = None;
    let mut all_timeouts = true;

    for candidate_url in candidate_urls {
        if let Err((status, msg)) = validate_upstream_url(candidate_url, allow_loopback) {
            all_timeouts = false;
            if primary_err.is_none() {
                primary_err = Some((status, msg));
            }
            continue;
        }
        for candidate_headers in &attempts {
            match try_fetch_and_convert_subtitle_once(
                state,
                candidate_url,
                candidate_headers,
                format,
            )
            .await
            {
                Ok(vtt) => {
                    let bytes = Bytes::from(vtt);
                    if let Ok(mut cache) = state.subtitle_cache.write() {
                        cache.insert(cache_key, bytes.clone());
                    }
                    return Ok(bytes);
                }
                Err((status, msg)) => {
                    if status != StatusCode::GATEWAY_TIMEOUT {
                        all_timeouts = false;
                    }
                    if primary_err.is_none() {
                        primary_err = Some((status, msg));
                    }
                }
            }
        }
    }

    let (status, msg) = primary_err
        .unwrap_or_else(|| (StatusCode::BAD_GATEWAY, "Subtitle fetch failed".to_string()));
    if all_timeouts {
        Err((StatusCode::GATEWAY_TIMEOUT, msg))
    } else {
        Err((status, msg))
    }
}

async fn fetch_and_convert_subtitle_upstream(
    state: &ProxyState,
    url: &str,
    headers: &HashMap<String, String>,
    fallback_headers: Option<&HashMap<String, String>>,
    fallback_urls: &[String],
    format: &SubtitleFormat,
) -> Result<String, (StatusCode, String)> {
    let bytes = fetch_and_convert_subtitle_cached_bytes(
        state,
        url,
        headers,
        fallback_headers,
        fallback_urls,
        format,
    )
    .await?;
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

pub fn subtitle_to_vtt(raw: &str, format: &SubtitleFormat) -> String {
    let trimmed = raw.trim_start_matches('\u{feff}').trim_start();
    if trimmed.starts_with("WEBVTT") {
        let normalized = trimmed.replace("\r\n", "\n").replace('\r', "\n");
        let mut out = String::with_capacity(normalized.len());
        for line in normalized.split('\n') {
            if !out.is_empty() {
                out.push('\n');
            }
            if line.contains("-->") {
                out.push_str(&convert_srt_timestamp_line(line.trim()));
            } else {
                out.push_str(&strip_srt_ass_overrides(line));
            }
        }
        if normalized.ends_with('\n') && !out.ends_with('\n') {
            out.push('\n');
        }
        return out;
    }
    if matches!(format, SubtitleFormat::ASS)
        || trimmed.contains("[Script Info]")
        || trimmed.contains("[Events]")
        || trimmed
            .lines()
            .any(|l| l.trim_start().starts_with("Dialogue:"))
    {
        return ass_to_vtt(raw);
    }
    if matches!(format, SubtitleFormat::SRT) || trimmed.contains("-->") {
        return srt_to_vtt(raw);
    }
    format!("WEBVTT\n\n{}", trimmed.replace("\r\n", "\n").replace('\r', "\n"))
}

fn parse_byte_range(range_header: &str, total: usize) -> Option<(usize, usize)> {
    let spec = range_header.trim().strip_prefix("bytes=")?;
    if spec.contains(',') {
        return None;
    }
    let (start_s, end_s) = spec.split_once('-')?;
    if total == 0 {
        return None;
    }
    if start_s.is_empty() {
        let suffix: usize = end_s.trim().parse().ok()?;
        if suffix == 0 {
            return None;
        }
        let start = total.saturating_sub(suffix);
        return Some((start, total - 1));
    }
    let start: usize = start_s.trim().parse().ok()?;
    if start >= total {
        return None;
    }
    let end = if end_s.trim().is_empty() {
        total - 1
    } else {
        let parsed_end: usize = end_s.trim().parse().ok()?;
        if parsed_end < start {
            return None;
        }
        parsed_end.min(total - 1)
    };
    Some((start, end))
}

async fn handle_subtitle(
    method: Method,
    State(state): State<ProxyState>,
    Path(id): Path<String>,
    Query(query): Query<TokenQuery>,
    incoming_headers: HeaderMap,
) -> Response {
    if query.t.as_deref() != Some(state.auth_token.as_str()) {
        return unauthorized_response();
    }

    let clean_id = id.strip_suffix(".vtt").unwrap_or(&id);
    let entry = {
        let Ok(reg) = state.subtitles.read() else {
            return cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Registry lock failed");
        };
        reg.get(clean_id).cloned()
    };

    let Some(entry) = entry else {
        return cors_error_response(StatusCode::NOT_FOUND, "Subtitle not found");
    };

    let is_head = method == Method::HEAD;

    let vtt_bytes = if let Some(inline) = entry.inline_content {
        match convert_inline_subtitle_vtt(&inline, entry.format) {
            Ok(v) => Bytes::from(v),
            Err(msg) => return cors_error_response(StatusCode::BAD_GATEWAY, msg),
        }
    } else {
        if let Err((status, msg)) = validate_upstream_url(
            &entry.url,
            state.allow_loopback_upstream.load(Ordering::Acquire),
        ) {
            return cors_error_response(status, msg);
        }
        let cache_key = build_subtitle_cache_key(
            &entry.url,
            &entry.headers,
            entry.fallback_headers.as_ref(),
            &entry.fallback_urls,
            &entry.format,
        );
        let cached = state
            .subtitle_cache
            .write()
            .ok()
            .and_then(|mut cache| cache.get(&cache_key));
        if let Some(hit) = cached {
            hit
        } else {
            // For both GET and HEAD cache misses, reuse build_subtitle_header_attempts
            // via fetch_and_convert_subtitle_cached_bytes so HEAD matches GET, populates
            // the cache, and returns exact converted Content-Length / Range headers.
            match fetch_and_convert_subtitle_cached_bytes(
                &state,
                &entry.url,
                &entry.headers,
                entry.fallback_headers.as_ref(),
                &entry.fallback_urls,
                &entry.format,
            )
            .await
            {
                Ok(v) => v,
                Err((status, msg)) => return cors_error_response(status, msg),
            }
        }
    };

    let total = vtt_bytes.len();
    if let Some(range_val) = incoming_headers
        .get(header::RANGE)
        .and_then(|v| v.to_str().ok())
    {
        if let Some((start, end)) = parse_byte_range(range_val, total) {
            let slice = vtt_bytes.slice(start..=end);
            let len = slice.len();
            return cors_headers(Response::builder().status(StatusCode::PARTIAL_CONTENT))
                .header(header::CONTENT_TYPE, "text/vtt; charset=utf-8")
                .header(header::CACHE_CONTROL, "no-store")
                .header(header::ACCEPT_RANGES, "bytes")
                .header(
                    header::CONTENT_RANGE,
                    format!("bytes {start}-{end}/{total}"),
                )
                .header(header::CONTENT_LENGTH, len.to_string())
                .body(if is_head {
                    Body::empty()
                } else {
                    Body::from(slice)
                })
                .unwrap_or_else(|_| {
                    cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
                });
        }
        return cors_headers(Response::builder().status(StatusCode::RANGE_NOT_SATISFIABLE))
            .header(header::CONTENT_RANGE, format!("bytes */{total}"))
            .body(Body::empty())
            .unwrap_or_else(|_| {
                cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
            });
    }

    cors_headers(Response::builder().status(StatusCode::OK))
        .header(header::CONTENT_TYPE, "text/vtt; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store")
        .header(header::ACCEPT_RANGES, "bytes")
        .header(header::CONTENT_LENGTH, total.to_string())
        .body(if is_head {
            Body::empty()
        } else {
            Body::from(vtt_bytes)
        })
        .unwrap_or_else(|_| {
            cors_error_response(StatusCode::INTERNAL_SERVER_ERROR, "Response build error")
        })
}

fn normalize_stream_inf_bandwidth(line: &str) -> String {
    if !line.starts_with("#EXT-X-STREAM-INF:") || !line.contains("RESOLUTION=") {
        return line.to_string();
    }
    let needle = "BANDWIDTH=";
    let mut search_from = 0;
    while let Some(rel_idx) = line[search_from..].find(needle) {
        let idx = search_from + rel_idx;
        let valid_boundary = idx == 0
            || matches!(
                line.as_bytes()[idx - 1],
                b':' | b',' | b' ' | b'\t'
            );
        let value_start = idx + needle.len();
        if valid_boundary {
            let digits_len = line[value_start..]
                .bytes()
                .take_while(|b| b.is_ascii_digit())
                .count();
            if digits_len > 0 {
                if let Ok(bw) = line[value_start..value_start + digits_len].parse::<u64>() {
                    if bw > 0 && bw < 20_000 {
                        let mut out = String::with_capacity(line.len() + 3);
                        out.push_str(&line[..value_start]);
                        out.push_str(&(bw * 1000).to_string());
                        out.push_str(&line[value_start + digits_len..]);
                        return out;
                    }
                }
            }
            return line.to_string();
        }
        search_from = value_start;
    }
    line.to_string()
}

pub fn rewrite_m3u8_playlist(
    playlist: &str,
    base_url: &str,
    proxy_port: u16,
    ref_id: &str,
    auth_token: &str,
) -> String {
    let base = Url::parse(base_url).ok();
    let mut out = String::with_capacity(playlist.len() + 256);

    for raw_line in playlist.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            out.push('\n');
            continue;
        }

        if line.starts_with('#') {
            let normalized_tag = normalize_stream_inf_bandwidth(line);
            let rewritten_tag = rewrite_m3u8_uri_attributes(
                &normalized_tag,
                base.as_ref(),
                proxy_port,
                ref_id,
                auth_token,
            );
            out.push_str(&rewritten_tag);
            out.push('\n');
        } else {
            let resolved = resolve_url(base.as_ref(), line.trim());
            let proxied = make_proxy_asset_url(&resolved, proxy_port, ref_id, auth_token);
            out.push_str(&proxied);
            out.push('\n');
        }
    }

    out
}

fn rewrite_master_playlist_with_directives(
    playlist: &str,
    base_url: &str,
    proxy_port: u16,
    ref_id: &str,
    auth_token: &str,
    directives: &HashMap<String, String>,
) -> String {
    let base = Url::parse(base_url).ok();
    let mut out = String::with_capacity(playlist.len() + 256);

    for raw_line in playlist.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            out.push('\n');
            continue;
        }
        if line.starts_with('#') {
            let normalized_tag = normalize_stream_inf_bandwidth(line);
            let rewritten_tag = rewrite_m3u8_uri_attributes_with_directives(
                &normalized_tag,
                base.as_ref(),
                proxy_port,
                ref_id,
                auth_token,
                Some(directives),
            );
            out.push_str(&rewritten_tag);
            out.push('\n');
        } else {
            let resolved = resolve_url(base.as_ref(), line.trim());
            let mut proxied = make_proxy_asset_url(&resolved, proxy_port, ref_id, auth_token);
            if let Some(dir_id) = directives.get(&resolved) {
                proxied.push_str("&ts=");
                proxied.push_str(dir_id);
            }
            out.push_str(&proxied);
            out.push('\n');
        }
    }

    out
}

fn rewrite_media_playlist_with_shift(
    state: &ProxyState,
    playlist: &str,
    base_url: &str,
    proxy_port: u16,
    ref_id: &str,
    auth_token: &str,
    directive: RenditionShiftDirective,
) -> String {
    let base = Url::parse(base_url).ok();
    let mut out = String::with_capacity(playlist.len() + 256);
    let mut media_seq: u64 = 0;

    let mut dedup_plans: HashMap<SegmentShiftPlan, String> = HashMap::new();
    let mut register_plan =
        |aes128_key_url: Option<String>, explicit_iv: Option<[u8; 16]>| -> String {
            let plan = SegmentShiftPlan {
                shift_ticks: directive.shift_ticks,
                mode: directive.mode,
                aes128_key_url,
                explicit_iv,
            };
            if let Some(existing_id) = dedup_plans.get(&plan) {
                return existing_id.clone();
            }
            let id = Uuid::new_v4().simple().to_string();
            if let Ok(mut reg) = state.segment_shift_plans.write() {
                reg.insert(id.clone(), plan.clone());
            }
            dedup_plans.insert(plan, id.clone());
            id
        };

    let mut active_plan_id = register_plan(None, None);

    for raw_line in playlist.lines() {
        let line = raw_line.trim_end_matches('\r');
        if line.is_empty() {
            out.push('\n');
            continue;
        }
        if line.starts_with('#') {
            if let Some(seq_str) = line.strip_prefix("#EXT-X-MEDIA-SEQUENCE:") {
                media_seq = seq_str.trim().parse::<u64>().unwrap_or(0);
            } else if line.starts_with("#EXT-X-KEY:") {
                if let Some(spec) = parse_ext_x_key(line, base.as_ref()) {
                    if spec.method == "AES-128" && spec.uri.is_some() {
                        // Strip #EXT-X-KEY from the local rewritten playlist since atris-proxy
                        // decrypts, shifts MPEG-TS timestamps, and serves clean TS over loopback.
                        active_plan_id = register_plan(spec.uri, spec.iv);
                        continue;
                    } else if spec.method == "NONE" {
                        active_plan_id = register_plan(None, None);
                    }
                }
            }
            let normalized_tag = normalize_stream_inf_bandwidth(line);
            let rewritten_tag = rewrite_m3u8_uri_attributes(
                &normalized_tag,
                base.as_ref(),
                proxy_port,
                ref_id,
                auth_token,
            );
            out.push_str(&rewritten_tag);
            out.push('\n');
        } else {
            let resolved = resolve_url(base.as_ref(), line.trim());
            let mut proxied = make_proxy_asset_url(&resolved, proxy_port, ref_id, auth_token);
            proxied.push_str("&sp=");
            proxied.push_str(&active_plan_id);
            proxied.push_str("&sq=");
            proxied.push_str(&media_seq.to_string());
            media_seq = media_seq.saturating_add(1);
            out.push_str(&proxied);
            out.push('\n');
        }
    }

    out
}

fn rewrite_m3u8_uri_attributes(
    line: &str,
    base: Option<&Url>,
    proxy_port: u16,
    ref_id: &str,
    auth_token: &str,
) -> String {
    rewrite_m3u8_uri_attributes_with_directives(line, base, proxy_port, ref_id, auth_token, None)
}

fn rewrite_m3u8_uri_attributes_with_directives(
    line: &str,
    base: Option<&Url>,
    proxy_port: u16,
    ref_id: &str,
    auth_token: &str,
    directives: Option<&HashMap<String, String>>,
) -> String {
    let mut result = String::with_capacity(line.len() + 64);
    let mut rest = line;

    while let Some(idx) = rest.find("URI=\"") {
        let prefix_end = idx + 5;
        result.push_str(&rest[..prefix_end]);
        let after_quote = &rest[prefix_end..];
        if let Some(end_quote) = after_quote.find('"') {
            let uri_val = &after_quote[..end_quote];
            let resolved = resolve_url(base, uri_val);
            let mut proxied = make_proxy_asset_url(&resolved, proxy_port, ref_id, auth_token);
            if let Some(dir_id) = directives.and_then(|d| d.get(&resolved)) {
                proxied.push_str("&ts=");
                proxied.push_str(dir_id);
            }
            result.push_str(&proxied);
            result.push('"');
            rest = &after_quote[end_quote + 1..];
        } else {
            result.push_str(after_quote);
            rest = "";
            break;
        }
    }
    result.push_str(rest);
    result
}

fn resolve_url(base: Option<&Url>, target: &str) -> String {
    if let Some(b) = base {
        if let Ok(joined) = b.join(target) {
            return joined.to_string();
        }
    }
    target.to_string()
}

fn infer_proxy_asset_hint(target_url: &str) -> &'static str {
    let without_query = target_url.split(['?', '#']).next().unwrap_or(target_url);
    let path = match without_query.find("://") {
        Some(idx) => match without_query[idx + 3..].find('/') {
            Some(slash) => &without_query[idx + 3 + slash..],
            None => "",
        },
        None => without_query,
    };
    let path_bytes = path.as_bytes();
    let has_ext = |ext: &[u8]| {
        path_bytes.len() >= ext.len()
            && path_bytes[path_bytes.len() - ext.len()..].eq_ignore_ascii_case(ext)
    };
    if has_ext(b".m3u8") {
        "/playlist.m3u8"
    } else if has_ext(b".mp4") {
        "/init.mp4"
    } else if has_ext(b".m4s") {
        "/segment.m4s"
    } else if has_ext(b".m4a") {
        "/audio.m4a"
    } else if has_ext(b".vtt") {
        "/subtitle.vtt"
    } else if has_ext(b".key") || has_ext(b".bin") {
        "/key.bin"
    } else if has_ext(b".ts")
        || has_ext(b".png")
        || has_ext(b".jpg")
        || has_ext(b".jpeg")
        || has_ext(b".webp")
    {
        "/segment.ts"
    } else {
        ""
    }
}

fn make_proxy_asset_url(target_url: &str, port: u16, ref_id: &str, token: &str) -> String {
    let encoded = base64url_encode(target_url.as_bytes());
    let hint = infer_proxy_asset_hint(target_url);
    format!("http://127.0.0.1:{port}/proxy-asset{hint}?u={encoded}&ref={ref_id}&t={token}")
}

pub fn srt_to_vtt(srt: &str) -> String {
    let normalized = srt
        .trim_start_matches('\u{feff}')
        .replace("\r\n", "\n")
        .replace('\r', "\n");
    let mut out = String::from("WEBVTT\n\n");
    let mut in_cue = false;
    let lines: Vec<&str> = normalized.lines().collect();
    let mut i = 0;

    while i < lines.len() {
        let line = lines[i];
        let trimmed = line.trim();

        if trimmed.is_empty() {
            if in_cue {
                out.push('\n');
                in_cue = false;
            }
            i += 1;
            continue;
        }

        // Strip standalone numeric SRT sequence lines before a timestamp line
        if !trimmed.is_empty()
            && trimmed.chars().all(|c| c.is_ascii_digit())
            && lines.get(i + 1).is_some_and(|next| next.contains("-->"))
        {
            if in_cue {
                out.push('\n');
                in_cue = false;
            }
            i += 1;
            continue;
        }

        if line.contains("-->") {
            if in_cue {
                out.push('\n');
            }
            let converted = convert_srt_timestamp_line(trimmed);
            out.push_str(&converted);
            out.push('\n');
            in_cue = true;
        } else {
            let cleaned = strip_srt_ass_overrides(line);
            if !cleaned.trim().is_empty() {
                out.push_str(&cleaned);
                out.push('\n');
                in_cue = true;
            }
        }
        i += 1;
    }

    if in_cue {
        out.push('\n');
    }

    out
}

fn strip_srt_ass_overrides(input: &str) -> String {
    if !input.contains("{\\") {
        return input.to_string();
    }
    let mut out = String::with_capacity(input.len());
    let mut rest = input;
    while let Some(start) = rest.find("{\\") {
        out.push_str(&rest[..start]);
        if let Some(end_rel) = rest[start..].find('}') {
            rest = &rest[start + end_rel + 1..];
        } else {
            out.push_str(&rest[start..]);
            rest = "";
            break;
        }
    }
    out.push_str(rest);
    out
}

fn normalize_vtt_timestamp_token(token: &str) -> Option<String> {
    let normalized = token.trim().replace(',', ".");
    let (hms_str, ms_raw) = match normalized.split_once('.') {
        Some((t, ms)) => (t.to_string(), ms.to_string()),
        None => {
            let parts: Vec<&str> = normalized.split(':').collect();
            if parts.len() == 4 {
                (
                    format!("{}:{}:{}", parts[0].trim(), parts[1].trim(), parts[2].trim()),
                    parts[3].trim().to_string(),
                )
            } else {
                (normalized.clone(), "000".to_string())
            }
        }
    };
    let parts: Vec<&str> = hms_str.split(':').collect();
    let (h, m, s) = match parts.as_slice() {
        [mm, ss] => (
            0u32,
            mm.trim().parse::<u32>().ok()?,
            ss.trim().parse::<u32>().ok()?,
        ),
        [hh, mm, ss] => (
            hh.trim().parse::<u32>().ok()?,
            mm.trim().parse::<u32>().ok()?,
            ss.trim().parse::<u32>().ok()?,
        ),
        _ => return None,
    };
    let digits: String = ms_raw.chars().take_while(|c| c.is_ascii_digit()).collect();
    if digits.is_empty() {
        return None;
    }
    let ms = match digits.len() {
        1 => format!("{digits}00"),
        2 => format!("{digits}0"),
        _ => digits[..3].to_string(),
    };
    Some(format!("{h:02}:{m:02}:{s:02}.{ms}"))
}

fn convert_srt_timestamp_line(line: &str) -> String {
    let Some((left, right)) = line.split_once("-->") else {
        return line.to_string();
    };
    let start_tok = left.trim();
    let right_trimmed = right.trim();
    let mut right_parts = right_trimmed.splitn(2, char::is_whitespace);
    let end_tok = right_parts.next().unwrap_or("");
    let rest = right_parts.next().map(str::trim).unwrap_or("");

    if let (Some(start), Some(end)) = (
        normalize_vtt_timestamp_token(start_tok),
        normalize_vtt_timestamp_token(end_tok),
    ) {
        if rest.is_empty() {
            format!("{start} --> {end}")
        } else {
            format!("{start} --> {end} {rest}")
        }
    } else {
        let mut out = String::with_capacity(line.len());
        let chars: Vec<char> = line.chars().collect();
        for i in 0..chars.len() {
            if chars[i] == ','
                && i > 0
                && chars[i - 1].is_ascii_digit()
                && i + 1 < chars.len()
                && chars[i + 1].is_ascii_digit()
            {
                out.push('.');
            } else {
                out.push(chars[i]);
            }
        }
        out
    }
}

pub fn ass_to_vtt(ass: &str) -> String {
    let normalized = ass.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace('\r', "\n");
    let mut out = String::from("WEBVTT\n\n");

    let mut start_idx = 1usize;
    let mut end_idx = 2usize;
    let mut text_idx = 9usize;
    let mut total_fields = 10usize;
    let mut in_events = false;

    for raw_line in normalized.lines() {
        let line = raw_line.trim();
        if line.starts_with('[') && line.ends_with(']') {
            in_events = line.eq_ignore_ascii_case("[Events]");
            continue;
        }
        if !in_events && !line.starts_with("Dialogue:") {
            continue;
        }
        if let Some(fmt) = line.strip_prefix("Format:") {
            let cols: Vec<&str> = fmt.split(',').map(|s| s.trim()).collect();
            if !cols.is_empty() {
                total_fields = cols.len();
                for (idx, col) in cols.iter().enumerate() {
                    if col.eq_ignore_ascii_case("Start") {
                        start_idx = idx;
                    } else if col.eq_ignore_ascii_case("End") {
                        end_idx = idx;
                    } else if col.eq_ignore_ascii_case("Text") {
                        text_idx = idx;
                    }
                }
            }
            continue;
        }

        if let Some(payload) = line.strip_prefix("Dialogue:") {
            let fields: Vec<&str> = payload.trim_start().splitn(total_fields, ',').collect();
            if fields.len() <= text_idx {
                continue;
            }
            let start = format_ass_timestamp(fields[start_idx].trim());
            let end = format_ass_timestamp(fields[end_idx].trim());
            let text = strip_ass_tags(fields[text_idx].trim())
                .replace("\\N", "\n")
                .replace("\\n", "\n")
                .replace("\\h", " ");
            let text = text.trim();
            if text.is_empty() {
                continue;
            }
            out.push_str(&format!("{start} --> {end}\n{text}\n\n"));
        }
    }

    out
}

fn format_ass_timestamp(ts: &str) -> String {
    // ASS format: H:MM:SS.cc -> VTT: HH:MM:SS.cc0
    let parts: Vec<&str> = ts.split(':').collect();
    if parts.len() == 3 {
        let h: u32 = parts[0].parse().unwrap_or(0);
        let m: u32 = parts[1].parse().unwrap_or(0);
        let sec_parts: Vec<&str> = parts[2].split('.').collect();
        let s: u32 = sec_parts.first().and_then(|v| v.parse().ok()).unwrap_or(0);
        let cs = sec_parts.get(1).copied().unwrap_or("00");
        let ms = if cs.len() == 2 {
            format!("{cs}0")
        } else if cs.len() == 1 {
            format!("{cs}00")
        } else {
            cs.chars().take(3).collect()
        };
        return format!("{h:02}:{m:02}:{s:02}.{ms}");
    }
    ts.to_string()
}

fn strip_ass_tags(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut in_braces = false;
    for ch in input.chars() {
        match ch {
            '{' => in_braces = true,
            '}' => in_braces = false,
            _ if !in_braces => out.push(ch),
            _ => {}
        }
    }
    out
}

const B64URL_ALPHABET: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";

pub fn base64url_encode(input: &[u8]) -> String {
    let mut out = String::with_capacity((input.len() * 4 + 2) / 3);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;

        out.push(B64URL_ALPHABET[((triple >> 18) & 0x3F) as usize] as char);
        out.push(B64URL_ALPHABET[((triple >> 12) & 0x3F) as usize] as char);
        if chunk.len() > 1 {
            out.push(B64URL_ALPHABET[((triple >> 6) & 0x3F) as usize] as char);
        }
        if chunk.len() > 2 {
            out.push(B64URL_ALPHABET[(triple & 0x3F) as usize] as char);
        }
    }
    out
}

pub fn base64url_decode_str(input: &str) -> Option<String> {
    let bytes = base64url_decode(input)?;
    String::from_utf8(bytes).ok()
}

fn decode_base64_stripping_whitespace(input: &str) -> Option<Vec<u8>> {
    let no_ws: String = input.chars().filter(|c| !c.is_ascii_whitespace()).collect();
    if no_ws.is_empty() {
        return None;
    }
    base64url_decode(&no_ws)
}

fn maybe_decrypt_hls_playlist(
    playlist_text: &str,
    custom_headers: &HashMap<String, String>,
) -> String {
    if playlist_text.trim_start().starts_with("#EXTM3U") {
        return playlist_text.to_string();
    }
    let Some(key_b64) = custom_headers
        .iter()
        .find(|(k, _)| k.eq_ignore_ascii_case(INTERNAL_PLAYLIST_XOR_KEY_HEADER))
        .map(|(_, v)| v.as_str())
    else {
        return playlist_text.to_string();
    };
    let Some(key) = decode_base64_stripping_whitespace(key_b64) else {
        return playlist_text.to_string();
    };
    if key.is_empty() {
        return playlist_text.to_string();
    }
    let Some(mut cipher_bytes) = decode_base64_stripping_whitespace(playlist_text) else {
        return playlist_text.to_string();
    };
    for (i, b) in cipher_bytes.iter_mut().enumerate() {
        *b ^= key[i % key.len()];
    }
    match String::from_utf8(cipher_bytes) {
        Ok(plain) if plain.trim_start().starts_with("#EXTM3U") => plain,
        _ => playlist_text.to_string(),
    }
}

pub fn base64url_decode(input: &str) -> Option<Vec<u8>> {
    let clean = input.trim_end_matches('=');
    let mut out = Vec::with_capacity(clean.len() * 3 / 4);
    let mut buf: u32 = 0;
    let mut bits: u8 = 0;

    for b in clean.bytes() {
        let val = match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'-' | b'+' => 62,
            b'_' | b'/' => 63,
            _ => return None,
        } as u32;

        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_srt_to_vtt_conversion() {
        let srt = "\u{feff}1\r\n00:00:01,500 --> 00:00:04,200\r\nHello, world!\r\n\r\n2\r\n00:01:02,050 --> 00:01:05,999\r\n42\r\nSecond line\r\n";
        let vtt = srt_to_vtt(srt);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(!vtt.contains('\r'));
        assert_eq!(
            vtt,
            "WEBVTT\n\n00:00:01.500 --> 00:00:04.200\nHello, world!\n\n00:01:02.050 --> 00:01:05.999\n42\nSecond line\n\n"
        );
    }

    #[test]
    fn test_ass_to_vtt_conversion() {
        let ass = "[Script Info]\nTitle: Test\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\nDialogue: 0,0:00:10.50,0:00:13.25,Default,,0,0,0,,{\\an8\\pos(640,50)}Hello\\NWorld!\n";
        let vtt = ass_to_vtt(ass);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:10.500 --> 00:00:13.250\nHello\nWorld!"));
        assert!(!vtt.contains("\\an8"));
    }

    #[test]
    fn test_m3u8_url_rewriting() {
        let m3u8 = "#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI=\"keys/enc.key\"\n#EXTINF:6.0,\nseg_001.ts\nhttps://cdn.example.com/hls/seg_002.ts?q=1\n";
        let rewritten = rewrite_m3u8_playlist(
            m3u8,
            "https://origin.example.com/videos/123/master.m3u8",
            45678,
            "stream-1",
            "tok-abc",
        );

        assert!(rewritten.contains("http://127.0.0.1:45678/proxy-asset/key.bin?u="));
        assert!(rewritten.contains("&ref=stream-1&t=tok-abc"));

        let lines: Vec<&str> = rewritten.lines().collect();
        let key_line = lines[1];
        assert!(key_line.starts_with("#EXT-X-KEY:METHOD=AES-128,URI=\"http://127.0.0.1:45678/proxy-asset/key.bin?u="));
        let u_start = key_line.find("u=").unwrap() + 2;
        let u_end = key_line[u_start..].find('&').unwrap() + u_start;
        let decoded_key = base64url_decode_str(&key_line[u_start..u_end]).unwrap();
        assert_eq!(decoded_key, "https://origin.example.com/videos/123/keys/enc.key");

        let seg1_line = lines[3];
        let u_start1 = seg1_line.find("u=").unwrap() + 2;
        let u_end1 = seg1_line[u_start1..].find('&').unwrap() + u_start1;
        let decoded_seg1 = base64url_decode_str(&seg1_line[u_start1..u_end1]).unwrap();
        assert_eq!(decoded_seg1, "https://origin.example.com/videos/123/seg_001.ts");

        let seg2_line = lines[4];
        let u_start2 = seg2_line.find("u=").unwrap() + 2;
        let u_end2 = seg2_line[u_start2..].find('&').unwrap() + u_start2;
        let decoded_seg2 = base64url_decode_str(&seg2_line[u_start2..u_end2]).unwrap();
        assert_eq!(decoded_seg2, "https://cdn.example.com/hls/seg_002.ts?q=1");
    }

    #[test]
    fn test_base64url_roundtrip() {
        let s = "https://example.com/path?a=1&b=hello%20world";
        let enc = base64url_encode(s.as_bytes());
        assert_eq!(base64url_decode_str(&enc).as_deref(), Some(s));
    }

    #[tokio::test]
    async fn test_proxy_start_is_alive_and_cors_preflight() {
        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        assert!(proxy.port() > 0);
        assert_eq!(proxy.base_url(), format!("http://127.0.0.1:{}", proxy.port()));
        assert!(proxy.is_alive().await);
        assert!(!proxy.ensure_alive().await.expect("ensure_alive"));

        let client = reqwest::Client::new();
        for path in ["/stream/test", "/proxy-asset", "/subtitle/test"] {
            let url = format!("{}{}", proxy.base_url(), path);
            let resp = client
                .request(reqwest::Method::OPTIONS, &url)
                .send()
                .await
                .expect("OPTIONS request succeeds");
            assert_eq!(resp.status(), reqwest::StatusCode::NO_CONTENT);
            assert_eq!(
                resp.headers()
                    .get("access-control-allow-origin")
                    .and_then(|v| v.to_str().ok()),
                Some("*")
            );
            assert_eq!(
                resp.headers()
                    .get("access-control-allow-methods")
                    .and_then(|v| v.to_str().ok()),
                Some("GET, HEAD, OPTIONS")
            );
            assert_eq!(
                resp.headers()
                    .get("access-control-allow-headers")
                    .and_then(|v| v.to_str().ok()),
                Some("*")
            );
        }
    }

    #[tokio::test]
    async fn test_proxy_rebind_preserves_registry() {
        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        let first_url = proxy.register_stream("https://example.com/video.mp4".to_string(), HashMap::new());
        let first_port = proxy.port();

        // Simulate OS killing the listening socket by shutting down the current server
        if let Ok(mut guard) = proxy.shutdown_tx.write() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(true);
            }
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!proxy.is_alive().await);

        let restarted = proxy.ensure_alive().await.expect("proxy restarts");
        assert!(restarted);
        assert!(proxy.is_alive().await);
        assert_ne!(proxy.port(), 0);
        // Registry entries remain intact across rebind
        assert_eq!(
            proxy.state.streams.read().unwrap().items.len(),
            1,
            "registered stream should persist across rebind (first_url={first_url}, first_port={first_port})"
        );
    }

    #[test]
    fn strips_internal_atris_headers_from_upstream_requests() {
        let mut custom = HashMap::new();
        custom.insert("Referer".to_string(), "https://flixcloud.cc/".to_string());
        custom.insert(
            "X-Atris-Playlist-Xor-Key".to_string(),
            "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=".to_string(),
        );
        custom.insert("x-atris-other".to_string(), "secret".to_string());

        let upstream = build_upstream_headers(&custom, &HeaderMap::new());
        assert_eq!(
            upstream.get("referer").and_then(|v| v.to_str().ok()),
            Some("https://flixcloud.cc/")
        );
        assert!(upstream.get("x-atris-playlist-xor-key").is_none());
        assert!(upstream.get("x-atris-other").is_none());
    }

    #[test]
    fn decrypts_xor_encrypted_m3u8_and_rewrites_segments() {
        fn std_b64_encode(bytes: &[u8]) -> String {
            const TABLE: &[u8; 64] =
                b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            let mut out = String::new();
            for chunk in bytes.chunks(3) {
                let b0 = chunk[0] as u32;
                let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
                let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
                let n = (b0 << 16) | (b1 << 8) | b2;
                out.push(TABLE[((n >> 18) & 0x3F) as usize] as char);
                out.push(TABLE[((n >> 12) & 0x3F) as usize] as char);
                out.push(if chunk.len() > 1 {
                    TABLE[((n >> 6) & 0x3F) as usize] as char
                } else {
                    '='
                });
                out.push(if chunk.len() > 2 {
                    TABLE[(n & 0x3F) as usize] as char
                } else {
                    '='
                });
            }
            out
        }

        let plain_m3u8 = "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000\n720p/index.m3u8\n";
        let key: Vec<u8> = (0u8..32u8).map(|i| i.wrapping_mul(5).wrapping_add(11)).collect();
        let xored: Vec<u8> = plain_m3u8
            .as_bytes()
            .iter()
            .enumerate()
            .map(|(i, b)| b ^ key[i % key.len()])
            .collect();
        let encrypted_b64 = std_b64_encode(&xored);
        let wrapped_b64 = format!("  {}\n{}  ", &encrypted_b64[..20], &encrypted_b64[20..]);

        let mut custom = HashMap::new();
        custom.insert("X-Atris-Playlist-Xor-Key".to_string(), std_b64_encode(&key));

        let decrypted = maybe_decrypt_hls_playlist(&wrapped_b64, &custom);
        assert_eq!(decrypted, plain_m3u8);

        let rewritten = rewrite_m3u8_playlist(
            &decrypted,
            "https://fetch.flixcloud.cc/_v7/abc/master.m3u8",
            45678,
            "stream-9",
            "tok-xyz",
        );
        assert!(rewritten.contains("http://127.0.0.1:45678/proxy-asset/playlist.m3u8?u="));
        assert!(rewritten.contains("&ref=stream-9&t=tok-xyz"));
        assert!(make_proxy_asset_url(
            "https://lostdreamland.cc/v1/abc/seg-0.png",
            45678,
            "stream-9",
            "tok-xyz"
        )
        .starts_with("http://127.0.0.1:45678/proxy-asset/segment.ts?u="));
    }

    #[tokio::test]
    async fn register_inline_subtitle_serves_converted_vtt_from_srt() {
        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        let srt = "1\r\n00:00:01,250 --> 00:00:03,750\r\nMerhaba dünya!\r\n";
        let sub_url = proxy.register_inline_subtitle(srt.to_string(), SubtitleFormat::SRT);

        let resp = reqwest::Client::new()
            .get(&sub_url)
            .send()
            .await
            .expect("inline subtitle request succeeds");
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("text/vtt; charset=utf-8")
        );
        let body = resp.text().await.expect("reads vtt body");
        assert!(body.starts_with("WEBVTT\n\n"));
        assert!(body.contains("00:00:01.250 --> 00:00:03.750"));
        assert!(body.contains("Merhaba dünya!"));
    }

    #[test]
    fn build_upstream_headers_forwards_cookie_header() {
        let mut custom = HashMap::new();
        custom.insert("Cookie".to_string(), "sid=abc123; cf_clearance=xyz".to_string());
        custom.insert("Referer".to_string(), "https://example.com/".to_string());

        let upstream = build_upstream_headers(&custom, &HeaderMap::new());
        assert_eq!(
            upstream.get("cookie").and_then(|v| v.to_str().ok()),
            Some("sid=abc123; cf_clearance=xyz")
        );
        assert_eq!(
            upstream.get("referer").and_then(|v| v.to_str().ok()),
            Some("https://example.com/")
        );
    }

    #[test]
    fn sniffs_disguised_octet_stream_hls_playlists() {
        assert!(should_sniff_hls_payload(Some("application/octet-stream"), Some(1024)));
        assert!(should_sniff_hls_payload(None, None));
        assert!(!should_sniff_hls_payload(Some("video/mp2t"), Some(1024)));
        assert!(!should_sniff_hls_payload(Some("application/octet-stream"), Some(5 * 1024 * 1024)));

        assert!(looks_like_hls_magic(b"#EXTM3U\n#EXT-X-VERSION:6\n/w/tok/v0\n"));
        assert!(looks_like_hls_magic(b"\xEF\xBB\xBF  #EXTM3U\n"));
        assert!(!looks_like_hls_magic(&[0x47, 0x40, 0x11, 0x10]));
        assert_eq!(normalize_media_content_type("image/png"), "video/mp2t");
        assert_eq!(normalize_media_content_type("IMAGE/JPEG"), "video/mp2t");
        assert_eq!(normalize_media_content_type("video/mp2t"), "video/mp2t");
    }

    #[tokio::test]
    async fn proxy_rejects_ssrf_schemes_and_private_hosts() {
        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        let client = reqwest::Client::new();

        for bad_url in [
            "file:///etc/passwd",
            "ftp://example.com/a.mp4",
            "http://127.0.0.1:8080/secret",
            "http://localhost:8787/api/v1/info",
            "http://169.254.169.254/latest/meta-data/",
            "http://0.0.0.0:8080/",
            "http://[::1]:8080/",
            "http://[fe80::1]/",
        ] {
            let encoded = base64url_encode(bad_url.as_bytes());
            let req_url = format!(
                "{}/proxy-asset?u={}&t={}",
                proxy.base_url(),
                encoded,
                proxy.state.auth_token
            );
            let resp = client.get(&req_url).send().await.expect("request completes");
            assert!(
                resp.status() == reqwest::StatusCode::FORBIDDEN
                    || resp.status() == reqwest::StatusCode::BAD_REQUEST,
                "expected 400/403 for {bad_url}, got {}",
                resp.status()
            );
        }
    }

    #[tokio::test]
    async fn proxy_caps_oversized_m3u8_and_subtitles() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let oversized_len = MAX_TEXT_ASSET_BYTES + 1024;
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut req_buf = [0u8; 1024];
                    let _ = stream.read(&mut req_buf).await;
                    let req_str = String::from_utf8_lossy(&req_buf);
                    let ct = if req_str.contains("/big.m3u8") {
                        "application/vnd.apple.mpegurl"
                    } else {
                        "text/vtt"
                    };
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: {ct}\r\nContent-Length: {oversized_len}\r\nConnection: close\r\n\r\n"
                    );
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.flush().await;
                    let _ = stream.shutdown().await;
                }
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);
        let client = reqwest::Client::new();

        let m3u8_proxy_url = proxy.register_stream(
            format!("http://{addr}/big.m3u8"),
            HashMap::new(),
        );
        let m3u8_resp = client
            .get(&m3u8_proxy_url)
            .send()
            .await
            .expect("m3u8 request completes");
        assert_eq!(m3u8_resp.status(), reqwest::StatusCode::PAYLOAD_TOO_LARGE);

        let sub_proxy_url = proxy.register_subtitle(
            format!("http://{addr}/big.vtt"),
            HashMap::new(),
            SubtitleFormat::VTT,
        );
        let sub_resp = client
            .get(&sub_proxy_url)
            .send()
            .await
            .expect("subtitle request completes");
        assert_eq!(sub_resp.status(), reqwest::StatusCode::PAYLOAD_TOO_LARGE);

        let _ = server.await;
    }

    #[tokio::test]
    async fn proxy_format_hint_fmp4_urls_and_liveness_cache() {
        let proxy = StreamProxyServer::start().await.expect("proxy starts");

        // Explicit HLS format appends .m3u8 even when upstream path has no extension
        let hls_url = proxy.register_stream_with_format(
            "https://example.com/w/opaque-token".to_string(),
            HashMap::new(),
            Some("HLS"),
        );
        assert!(
            hls_url.contains(".m3u8?t="),
            "expected .m3u8 suffix for HLS format hint, got {hls_url}"
        );

        // Explicit MP4 format appends .mp4 even when upstream path has no extension
        let mp4_url = proxy.register_stream_with_format(
            "https://example.com/prism/opaque-token".to_string(),
            HashMap::new(),
            Some("MP4"),
        );
        assert!(
            mp4_url.contains(".mp4?t="),
            "expected .mp4 suffix for MP4 format hint, got {mp4_url}"
        );
        let mp4_lower_url = proxy.register_stream_with_format(
            "https://example.com/prism/opaque-token-2".to_string(),
            HashMap::new(),
            Some("mp4"),
        );
        assert!(
            mp4_lower_url.contains(".mp4?t="),
            "expected .mp4 suffix for lowercase mp4 format hint, got {mp4_lower_url}"
        );

        // Cached ensure_alive fast-path succeeds without rebinding the port
        let port_before = proxy.port();
        let restarted = proxy.ensure_alive().await.expect("ensure_alive ok");
        assert!(!restarted);
        assert_eq!(proxy.port(), port_before);

        // fMP4 & encryption key URL hints preserved for iOS AVPlayer
        assert!(make_proxy_asset_url("https://cdn.example/init.mp4?x=1", 8080, "r", "t")
            .contains("/proxy-asset/init.mp4?"));
        assert!(make_proxy_asset_url("https://cdn.example/seg-1.m4s", 8080, "r", "t")
            .contains("/proxy-asset/segment.m4s?"));
        assert!(make_proxy_asset_url("https://cdn.example/enc.key", 8080, "r", "t")
            .contains("/proxy-asset/key.bin?"));
    }

    #[tokio::test]
    async fn extensionless_mp4_uses_mp4_suffix_and_identity_encoding() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind mock upstream");
        let upstream_port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.expect("accept upstream");
            let mut buf = vec![0u8; 4096];
            let n = socket.read(&mut buf).await.expect("read request");
            let req = String::from_utf8_lossy(&buf[..n]).to_string();
            let body = b"0123456789abcdef";
            let resp = format!(
                "HTTP/1.1 206 Partial Content\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-3/16\r\nContent-Length: 4\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n"
            );
            socket.write_all(resp.as_bytes()).await.unwrap();
            socket.write_all(&body[0..4]).await.unwrap();
            req
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);
        let proxy_url = proxy.register_stream_with_format(
            format!("http://127.0.0.1:{upstream_port}/prism/video-stream"),
            HashMap::new(),
            Some("mp4"),
        );
        assert!(
            proxy_url.contains(".mp4?t="),
            "expected .mp4 suffix in proxy url, got {proxy_url}"
        );

        let client = reqwest::Client::new();
        let resp = client
            .get(&proxy_url)
            .header(reqwest::header::RANGE, "bytes=0-3")
            .send()
            .await
            .expect("proxy request succeeds");
        assert_eq!(resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(resp.bytes().await.unwrap().as_ref(), b"0123");

        let upstream_req = server.await.expect("upstream task").to_ascii_lowercase();
        assert!(
            upstream_req.contains("accept-encoding: identity"),
            "expected Accept-Encoding: identity on extensionless MP4, got:\n{upstream_req}"
        );
        assert!(
            upstream_req.contains("range: bytes=0-3"),
            "expected Range header forwarded, got:\n{upstream_req}"
        );
    }

    #[test]
    fn srt_normalization_handles_short_hours_ms_ass_tags_and_mislabelled_vtt() {
        let srt = "1\n0:00:01,5 --> 0:00:04,20\n{\\an8}Hello\\Nworld\n\n2\n00:01:02,500-->00:01:05,000 align:center\nLine two\n";
        let vtt = subtitle_to_vtt(srt, &SubtitleFormat::VTT);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.500 --> 00:00:04.200\nHello\\Nworld"));
        assert!(vtt.contains("00:01:02.500 --> 00:01:05.000 align:center\nLine two"));
        assert!(!vtt.contains("{\\an8}"));
    }

    #[test]
    fn decodes_utf16le_and_windows_1252_subtitles() {
        let sample = "1\n00:00:01,000 --> 00:00:02,000\nHello\n";
        let mut utf16 = vec![0xFFu8, 0xFEu8];
        for unit in sample.encode_utf16() {
            utf16.extend_from_slice(&unit.to_le_bytes());
        }
        let decoded = decode_text_bytes(utf16);
        assert_eq!(decoded, sample);

        let win1252 = vec![b'H', b'i', b' ', 0x93, b'o', b'k', 0x94, b'\n'];
        assert_eq!(decode_text_bytes(win1252), "Hi \u{201C}ok\u{201D}\n");
    }

    #[tokio::test]
    async fn subtitle_proxy_appends_vtt_extension_and_retries_without_forbidden_headers() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut req_buf = [0u8; 2048];
                    let n = stream.read(&mut req_buf).await.unwrap_or(0);
                    let req_str = String::from_utf8_lossy(&req_buf[..n]).to_ascii_lowercase();
                    if req_str.contains("origin:") || req_str.contains("referer:") {
                        let resp = "HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\nConnection: close\r\n\r\nforbidden";
                        let _ = stream.write_all(resp.as_bytes()).await;
                    } else {
                        let body = "1\n00:00:01,000 --> 00:00:03,000\nEnglish SRT OK\n";
                        let resp = format!(
                            "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                            body.len(),
                            body
                        );
                        let _ = stream.write_all(resp.as_bytes()).await;
                    }
                    let _ = stream.flush().await;
                    let _ = stream.shutdown().await;
                }
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let mut hdrs = HashMap::new();
        hdrs.insert("Referer".to_string(), "https://flixcloud.cc/".to_string());
        hdrs.insert("Origin".to_string(), "https://flixcloud.cc".to_string());

        let sub_url = proxy.register_subtitle(
            format!("http://{addr}/subs/en-no-ext"),
            hdrs,
            SubtitleFormat::VTT,
        );
        assert!(sub_url.contains(".vtt?t="), "expected .vtt suffix in {sub_url}");

        let resp = reqwest::Client::new().get(&sub_url).send().await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp.headers().get("content-type").and_then(|v| v.to_str().ok()),
            Some("text/vtt; charset=utf-8")
        );
        let text = resp.text().await.unwrap();
        assert!(text.starts_with("WEBVTT\n\n"));
        assert!(text.contains("00:00:01.000 --> 00:00:03.000\nEnglish SRT OK"));

        let _ = server.await;
    }

    #[tokio::test]
    async fn fetch_subtitle_vtt_resolves_remote_srt_and_local_inline_url() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf).await;
                let body = "1\n00:00:02,000 --> 00:00:04,500\nRemote SRT\n";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
                let _ = stream.shutdown().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let remote_vtt = proxy
            .fetch_subtitle_vtt(
                &format!("http://{addr}/sub.srt"),
                &HashMap::new(),
                SubtitleFormat::SRT,
            )
            .await
            .expect("remote srt fetched");
        assert!(remote_vtt.starts_with("WEBVTT\n\n"));
        assert!(remote_vtt.contains("00:00:02.000 --> 00:00:04.500\nRemote SRT"));

        let inline_url = proxy.register_inline_subtitle(
            "1\n00:00:01,000 --> 00:00:02,000\nInline cue\n".to_string(),
            SubtitleFormat::SRT,
        );
        let inline_vtt = proxy
            .fetch_subtitle_vtt(&inline_url, &HashMap::new(), SubtitleFormat::VTT)
            .await
            .expect("local inline url resolved directly");
        assert!(inline_vtt.starts_with("WEBVTT\n\n"));
        assert!(inline_vtt.contains("00:00:01.000 --> 00:00:02.000\nInline cue"));

        let _ = server.await;
    }

    #[tokio::test]
    async fn subtitle_200_html_triggers_headerless_retry_and_returns_502_with_cors_when_still_html() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            for idx in 0..4 {
                if let Ok((mut stream, _)) = listener.accept().await {
                    let mut req_buf = [0u8; 2048];
                    let n = stream.read(&mut req_buf).await.unwrap_or(0);
                    let req_str = String::from_utf8_lossy(&req_buf[..n]).to_ascii_lowercase();
                    let body = if idx < 2 {
                        if req_str.contains("origin:") || req_str.contains("referer:") {
                            "<!DOCTYPE html><html><body>Cloudflare challenge</body></html>"
                        } else {
                            "1\n00:00:01,000 --> 00:00:02,000\nFallback OK\n"
                        }
                    } else {
                        "<html><head><title>404</title></head><body>Not found</body></html>"
                    };
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    let _ = stream.flush().await;
                    let _ = stream.shutdown().await;
                }
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let mut hdrs = HashMap::new();
        hdrs.insert("Referer".to_string(), "https://example.com/".to_string());

        let ok_url = proxy.register_subtitle(
            format!("http://{addr}/retry-ok.srt"),
            hdrs.clone(),
            SubtitleFormat::SRT,
        );
        let ok_resp = reqwest::Client::new().get(&ok_url).send().await.unwrap();
        assert_eq!(ok_resp.status(), reqwest::StatusCode::OK);
        let ok_text = ok_resp.text().await.unwrap();
        assert!(ok_text.contains("00:00:01.000 --> 00:00:02.000\nFallback OK"));

        let bad_url = proxy.register_subtitle(
            format!("http://{addr}/always-html.srt"),
            hdrs,
            SubtitleFormat::SRT,
        );
        let bad_resp = reqwest::Client::new().get(&bad_url).send().await.unwrap();
        assert_eq!(bad_resp.status(), reqwest::StatusCode::BAD_GATEWAY);
        assert_eq!(
            bad_resp
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );

        let _ = server.await;
    }

    #[test]
    fn webvtt_normalizes_comma_and_four_part_timestamps_and_strips_ass_tags() {
        let raw = "WEBVTT\n\n00:00:01,500 --> 00:00:03:250\n{\\an8}Merhaba\n";
        let vtt = subtitle_to_vtt(raw, &SubtitleFormat::VTT);
        assert!(vtt.starts_with("WEBVTT\n\n"));
        assert!(vtt.contains("00:00:01.500 --> 00:00:03.250\nMerhaba"));
        assert!(!vtt.contains("{\\an8}"));
    }

    #[tokio::test]
    async fn subtitle_proxy_decompresses_raw_gzip_without_content_encoding() {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let srt = "1\n00:00:01,000 --> 00:00:02,500\nGzipped SRT\n";
        let mut encoder = GzEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(srt.as_bytes()).unwrap();
        let gz_bytes = encoder.finish().unwrap();

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf).await;
                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/octet-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    gz_bytes.len()
                );
                let _ = stream.write_all(header.as_bytes()).await;
                let _ = stream.write_all(&gz_bytes).await;
                let _ = stream.flush().await;
                let _ = stream.shutdown().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let sub_url = proxy.register_subtitle(
            format!("http://{addr}/sub.srt.gz"),
            HashMap::new(),
            SubtitleFormat::SRT,
        );
        let resp = reqwest::Client::new().get(&sub_url).send().await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        let text = resp.text().await.unwrap();
        assert!(text.contains("00:00:01.000 --> 00:00:02.500\nGzipped SRT"));

        let _ = server.await;
    }

    #[test]
    fn decodes_turkish_windows_1254_subtitles() {
        // "1\n00:00:01,000 --> 00:00:02,000\nŞimdi yağmur yağıyor İĞŞığş\n"
        let mut bytes = b"1\n00:00:01,000 --> 00:00:02,000\n".to_vec();
        bytes.extend_from_slice(&[
            0xDE, b'i', b'm', b'd', b'i', b' ', b'y', b'a', 0xF0, b'm', b'u', b'r', b' ',
            0xDD, 0xD0, 0xDE, 0xFD, 0xF0, 0xFE, b'\n',
        ]);
        let decoded = decode_text_bytes(bytes);
        assert_eq!(
            decoded,
            "1\n00:00:01,000 --> 00:00:02,000\nŞimdi yağmur İĞŞığş\n"
        );
    }

    #[tokio::test]
    async fn subtitle_proxy_supports_byte_range_requests() {
        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        let sub_url = proxy.register_inline_subtitle(
            "1\n00:00:01,000 --> 00:00:02,000\nRange test\n".to_string(),
            SubtitleFormat::SRT,
        );

        let client = reqwest::Client::new();
        let full_resp = client.get(&sub_url).send().await.unwrap();
        assert_eq!(full_resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            full_resp
                .headers()
                .get("accept-ranges")
                .and_then(|v| v.to_str().ok()),
            Some("bytes")
        );

        let range_resp = client
            .get(&sub_url)
            .header(reqwest::header::RANGE, "bytes=0-5")
            .send()
            .await
            .unwrap();
        assert_eq!(range_resp.status(), reqwest::StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            range_resp
                .headers()
                .get("accept-ranges")
                .and_then(|v| v.to_str().ok()),
            Some("bytes")
        );
        let content_range = range_resp
            .headers()
            .get("content-range")
            .and_then(|v| v.to_str().ok())
            .unwrap()
            .to_string();
        assert!(content_range.starts_with("bytes 0-5/"));
        let slice = range_resp.text().await.unwrap();
        assert_eq!(slice, "WEBVTT");
    }

    #[tokio::test]
    async fn proxy_asset_vtt_normalizes_text_plain_to_text_vtt() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            if let Ok((mut stream, _)) = listener.accept().await {
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf).await;
                let body = "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nEmbedded\n";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
                let _ = stream.shutdown().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let stream_url = proxy.register_stream(
            format!("http://{addr}/master.m3u8"),
            HashMap::new(),
        );
        let ref_id = stream_url
            .split("/stream/")
            .nth(1)
            .unwrap()
            .split(".m3u8")
            .next()
            .unwrap();
        let asset_url = make_proxy_asset_url(
            &format!("http://{addr}/segments/subtitle.vtt"),
            proxy.port(),
            ref_id,
            &proxy.state.auth_token,
        );

        let resp = reqwest::Client::new().get(&asset_url).send().await.unwrap();
        assert_eq!(resp.status(), reqwest::StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("text/vtt; charset=utf-8")
        );

        let _ = server.await;
    }

    #[tokio::test]
    async fn fetch_subtitle_vtt_falls_back_to_stream_headers_and_preserves_primary_error() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // 1. First request (empty track headers) -> 403; second request (stream Referer) -> 200 SRT
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut req_buf = [0u8; 4096];
                let n = stream.read(&mut req_buf).await.unwrap_or(0);
                let req_text = String::from_utf8_lossy(&req_buf[..n]).to_ascii_lowercase();
                let resp = if req_text.contains("referer: https://flixcloud.cc/") {
                    let srt = "1\n00:00:01,000 --> 00:00:03,000\nRescued via stream Referer\n";
                    format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        srt.len(),
                        srt
                    )
                } else {
                    "HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\nConnection: close\r\n\r\nForbidden".to_string()
                };
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
            }
            // 2. Primary returns 403, headerless fallback returns 404 -> primary 403 error must be preserved
            for idx in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut req_buf = [0u8; 4096];
                let _ = stream.read(&mut req_buf).await;
                let resp = if idx == 0 {
                    "HTTP/1.1 403 Forbidden\r\nContent-Length: 9\r\nConnection: close\r\n\r\nForbidden"
                } else {
                    "HTTP/1.1 404 Not Found\r\nContent-Length: 9\r\nConnection: close\r\n\r\nNot Found"
                };
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let mut stream_hdrs = HashMap::new();
        stream_hdrs.insert("Referer".to_string(), "https://flixcloud.cc/".to_string());
        stream_hdrs.insert("Origin".to_string(), "https://flixcloud.cc".to_string());

        let vtt = proxy
            .fetch_subtitle_vtt_with_fallback(
                &format!("http://{addr}/sub.srt"),
                &HashMap::new(),
                Some(&stream_hdrs),
                SubtitleFormat::SRT,
            )
            .await
            .expect("should succeed using fallback stream Referer");
        assert!(vtt.contains("Rescued via stream Referer"));

        let mut primary_hdrs = HashMap::new();
        primary_hdrs.insert("Referer".to_string(), "https://flixcloud.cc/".to_string());
        let err = proxy
            .fetch_subtitle_vtt_with_fallback(
                &format!("http://{addr}/dead.srt"),
                &primary_hdrs,
                None,
                SubtitleFormat::SRT,
            )
            .await
            .expect_err("should fail when both attempts fail");
        assert!(
            err.contains("HTTP 403") && err.contains("127.0.0.1"),
            "expected preserved HTTP 403 + host in error, got: {err}"
        );

        let _ = server.await;
    }

    #[test]
    fn infer_proxy_asset_hint_avoids_host_false_positives() {
        assert_eq!(
            infer_proxy_asset_hint("https://cdn.example.ts/live/master.M3U8?token=abc"),
            "/playlist.m3u8"
        );
        assert_eq!(infer_proxy_asset_hint("https://cdn.example.ts"), "");
        assert_eq!(
            infer_proxy_asset_hint("https://cdn.example.com/seg-1.PNG#frag"),
            "/segment.ts"
        );
    }

    #[tokio::test]
    async fn cors_preflight_sets_max_age_and_opt_in_metrics_track_hls_traffic() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let playlist_body = format!(
            "#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\nhttp://{addr}/seg0.ts\n#EXT-X-ENDLIST\n"
        );
        let seg_body = vec![0x47u8; 188 * 2];

        let server = tokio::spawn(async move {
            for idx in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut req_buf = [0u8; 2048];
                let _ = stream.read(&mut req_buf).await;
                if idx == 0 {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: application/vnd.apple.mpegurl\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        playlist_body.len(),
                        playlist_body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else {
                    let header = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: video/mp2t\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        seg_body.len()
                    );
                    let _ = stream.write_all(header.as_bytes()).await;
                    let _ = stream.write_all(&seg_body).await;
                }
                let _ = stream.flush().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);
        let metrics = &proxy.state.metrics;

        let client = reqwest::Client::new();
        let stream_url =
            proxy.register_stream(format!("http://{addr}/master.m3u8"), HashMap::new());
        let preflight = client
            .request(reqwest::Method::OPTIONS, &stream_url)
            .send()
            .await
            .unwrap();
        assert_eq!(preflight.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            preflight
                .headers()
                .get("access-control-max-age")
                .and_then(|v| v.to_str().ok()),
            Some("86400")
        );

        metrics.enabled.store(true, Ordering::Relaxed);
        let m3u8_resp = client.get(&stream_url).send().await.unwrap();
        assert_eq!(m3u8_resp.status(), StatusCode::OK);
        let rewritten = m3u8_resp.text().await.unwrap();
        let seg_url = rewritten
            .lines()
            .find(|l| l.starts_with("http://"))
            .expect("rewritten segment url");
        let seg_bytes = client
            .get(seg_url)
            .send()
            .await
            .unwrap()
            .bytes()
            .await
            .unwrap();
        assert_eq!(seg_bytes.len(), 188 * 2);

        assert_eq!(metrics.stream_requests.load(Ordering::Relaxed), 1);
        assert_eq!(metrics.asset_requests.load(Ordering::Relaxed), 1);
        assert_eq!(metrics.hls_playlists.load(Ordering::Relaxed), 1);
        assert_eq!(
            metrics.hls_playlist_bytes.load(Ordering::Relaxed),
            rewritten.len() as u64
        );
        assert_eq!(metrics.media_responses.load(Ordering::Relaxed), 1);
        assert_eq!(
            metrics.media_bytes.load(Ordering::Relaxed),
            (188 * 2) as u64
        );
        assert_eq!(metrics.upstream_errors.load(Ordering::Relaxed), 0);

        let _ = server.await;
    }

    #[test]
    fn normalizes_bogus_stream_inf_bandwidth_only_when_resolution_present() {
        let playlist = "\
#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=5184,RESOLUTION=1920x1080
1080p/index.m3u8
#EXT-X-STREAM-INF:AVERAGE-BANDWIDTH=2400,BANDWIDTH=2500000,RESOLUTION=1280x720
720p/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=4096
audio/index.m3u8
";
        let rewritten = rewrite_m3u8_playlist(
            playlist,
            "https://origin.example.com/master.m3u8",
            45678,
            "stream-1",
            "tok-abc",
        );
        assert!(rewritten.contains("#EXT-X-STREAM-INF:BANDWIDTH=5184000,RESOLUTION=1920x1080"));
        assert!(rewritten.contains("BANDWIDTH=2500000,RESOLUTION=1280x720"));
        assert!(rewritten.contains("#EXT-X-STREAM-INF:BANDWIDTH=4096"));
    }

    #[tokio::test]
    async fn subtitle_cache_avoids_repeated_upstream_fetch_on_range_requests() {
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let hits = Arc::new(AtomicUsize::new(0));
        let hits_server = Arc::clone(&hits);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                hits_server.fetch_add(1, Ordering::SeqCst);
                let mut req_buf = [0u8; 1024];
                let _ = stream.read(&mut req_buf).await;
                let body = "1\n00:00:01,000 --> 00:00:03,000\nCached sub\n";
                let resp = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    body.len(),
                    body
                );
                let _ = stream.write_all(resp.as_bytes()).await;
                let _ = stream.flush().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let sub_url = proxy.register_subtitle(
            format!("http://{addr}/cached.srt"),
            HashMap::new(),
            SubtitleFormat::SRT,
        );
        let client = reqwest::Client::new();

        let r1 = client
            .get(&sub_url)
            .header(reqwest::header::RANGE, "bytes=0-1")
            .send()
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(r1.text().await.unwrap(), "WE");

        let r2 = client.get(&sub_url).send().await.unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        assert!(r2.text().await.unwrap().contains("Cached sub"));

        assert_eq!(hits.load(Ordering::SeqCst), 1, "upstream should only be fetched once");
        server.abort();
    }

    #[tokio::test]
    async fn proxy_skips_hls_sniff_on_206_and_forwards_head_upstream() {
        use std::sync::Mutex;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let methods = Arc::new(Mutex::new(Vec::<String>::new()));
        let methods_server = Arc::clone(&methods);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut req_buf = [0u8; 2048];
                let n = stream.read(&mut req_buf).await.unwrap_or(0);
                let req_str = String::from_utf8_lossy(&req_buf[..n]);
                let first_line = req_str.lines().next().unwrap_or("");
                let method = first_line.split_whitespace().next().unwrap_or("").to_string();
                methods_server.lock().unwrap().push(method.clone());

                if method == "HEAD" {
                    let resp = "HTTP/1.1 200 OK\r\nContent-Type: video/mp4\r\nContent-Length: 1024\r\nAccept-Ranges: bytes\r\nConnection: close\r\n\r\n";
                    let _ = stream.write_all(resp.as_bytes()).await;
                } else {
                    let body = "#EXTM3U\npartial-bytes";
                    let resp = format!(
                        "HTTP/1.1 206 Partial Content\r\nContent-Type: application/octet-stream\r\nContent-Range: bytes 0-{}/100\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len() - 1,
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                }
                let _ = stream.flush().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let stream_url = proxy.register_stream(
            format!("http://{addr}/opaque-file"),
            HashMap::new(),
        );
        let client = reqwest::Client::new();

        let head_resp = client.head(&stream_url).send().await.unwrap();
        assert_eq!(head_resp.status(), StatusCode::OK);
        assert_eq!(
            head_resp
                .headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );

        let partial_resp = client
            .get(&stream_url)
            .header(reqwest::header::RANGE, "bytes=0-20")
            .send()
            .await
            .unwrap();
        assert_eq!(partial_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            partial_resp
                .headers()
                .get("content-type")
                .and_then(|v| v.to_str().ok()),
            Some("application/octet-stream")
        );
        let body = partial_resp.text().await.unwrap();
        assert_eq!(body, "#EXTM3U\npartial-bytes");

        assert_eq!(*methods.lock().unwrap(), vec!["HEAD", "GET"]);
        let _ = server.await;
    }

    #[test]
    fn sniffs_disguised_fmp4_and_mpegts_media_content_types() {
        assert_eq!(
            sniff_disguised_media_content_type(b"\x00\x00\x00\x18ftypisom"),
            Some("video/mp4")
        );
        assert_eq!(
            sniff_disguised_media_content_type(b"\x00\x00\x00\x18stypmsdh"),
            Some("video/mp4")
        );
        assert_eq!(
            sniff_disguised_media_content_type(b"\x00\x00\x00\x10moof\x00\x00"),
            Some("video/mp4")
        );
        assert_eq!(
            sniff_disguised_media_content_type(b"\x00\x00\x00\x10moov\x00\x00"),
            Some("video/mp4")
        );
        assert_eq!(
            sniff_disguised_media_content_type(b"\x00\x00\x00\x10sidx\x00\x00"),
            Some("video/mp4")
        );
        assert_eq!(
            sniff_disguised_media_content_type(&[0x47, 0x40, 0x11, 0x10]),
            Some("video/mp2t")
        );
        assert_eq!(sniff_disguised_media_content_type(b"\x89PNG\r\n\x1a\n"), None);
    }

    #[tokio::test]
    async fn disguised_image_fmp4_emits_single_content_type_header() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Request 1: full 200 disguised fMP4 segment
            {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                let payload = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2";
                let head = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len()
                );
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(payload).await;
                let _ = stream.flush().await;
            }
            // Request 2: 206 Partial Content starting at non-zero byte offset
            {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                let payload = b"\x00\x00\x00\x18ftypisom";
                let head = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Type: image/png\r\nContent-Range: bytes 10-{}/100\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    10 + payload.len() - 1,
                    payload.len()
                );
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(payload).await;
                let _ = stream.flush().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let stream_url = proxy.register_stream(
            format!("http://{addr}/seg.png"),
            HashMap::new(),
        );
        let client = reqwest::Client::new();

        let full_resp = client.get(&stream_url).send().await.unwrap();
        assert_eq!(full_resp.status(), StatusCode::OK);
        let cts: Vec<&str> = full_resp
            .headers()
            .get_all(reqwest::header::CONTENT_TYPE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .collect();
        assert_eq!(cts, vec!["video/mp4"]);
        let _ = full_resp.bytes().await.unwrap();

        let mid_range_resp = client
            .get(&stream_url)
            .header(reqwest::header::RANGE, "bytes=10-21")
            .send()
            .await
            .unwrap();
        assert_eq!(mid_range_resp.status(), StatusCode::PARTIAL_CONTENT);
        let mid_cts: Vec<&str> = mid_range_resp
            .headers()
            .get_all(reqwest::header::CONTENT_TYPE)
            .iter()
            .filter_map(|v| v.to_str().ok())
            .collect();
        assert_eq!(mid_cts, vec!["video/mp4"]);
        let _ = mid_range_resp.bytes().await.unwrap();

        let _ = server.await;
    }

    #[tokio::test]
    async fn disguised_image_fmp4_caches_mime_for_head_and_mid_range_after_bytes0_sniff() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let server = tokio::spawn(async move {
            // Request 1: bytes 0- 206 disguised fMP4 segment
            {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                let payload = b"\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2";
                let head = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Type: image/jpeg\r\nContent-Range: bytes 0-{}/100\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    payload.len() - 1,
                    payload.len()
                );
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(payload).await;
                let _ = stream.flush().await;
            }
            // Request 2: HEAD on same URL
            {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                let head = "HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: 100\r\nConnection: close\r\n\r\n";
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.flush().await;
            }
            // Request 3: mid-segment 206 on same URL
            {
                let (mut stream, _) = listener.accept().await.unwrap();
                let mut buf = [0u8; 2048];
                let _ = stream.read(&mut buf).await;
                let payload = b"opaque-mid-body";
                let head = format!(
                    "HTTP/1.1 206 Partial Content\r\nContent-Type: image/jpeg\r\nContent-Range: bytes 40-{}/100\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    40 + payload.len() - 1,
                    payload.len()
                );
                let _ = stream.write_all(head.as_bytes()).await;
                let _ = stream.write_all(payload).await;
                let _ = stream.flush().await;
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let stream_url = proxy.register_stream(format!("http://{addr}/seg.jpg"), HashMap::new());
        let client = reqwest::Client::new();

        let first = client
            .get(&stream_url)
            .header(reqwest::header::RANGE, "bytes=0-23")
            .send()
            .await
            .unwrap();
        assert_eq!(first.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            first
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("video/mp4")
        );
        let _ = first.bytes().await.unwrap();

        let head_resp = client.head(&stream_url).send().await.unwrap();
        assert_eq!(head_resp.status(), StatusCode::OK);
        assert_eq!(
            head_resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("video/mp4")
        );

        let mid_resp = client
            .get(&stream_url)
            .header(reqwest::header::RANGE, "bytes=40-54")
            .send()
            .await
            .unwrap();
        assert_eq!(mid_resp.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            mid_resp
                .headers()
                .get(reqwest::header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("video/mp4")
        );
        let _ = mid_resp.bytes().await.unwrap();

        let _ = server.await;
    }

    #[tokio::test]
    async fn fetch_subtitle_vtt_falls_back_to_mirror_url_on_404() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srt = "1\r\n00:00:01,000 --> 00:00:02,000\r\nMirror ok\r\n";
        let expected_vtt = convert_inline_subtitle_vtt(srt, SubtitleFormat::SRT).unwrap();

        let server = tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = [0u8; 2048];
                let n = stream.read(&mut buf).await.unwrap_or(0);
                let req = String::from_utf8_lossy(&buf[..n]);
                if req.starts_with("GET /mirror/sub.srt ") {
                    let resp = format!(
                        "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        srt.len(),
                        srt
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    let _ = stream.flush().await;
                    break;
                } else {
                    let body = r#"{"error":"Item not found"}"#;
                    let resp = format!(
                        "HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                        body.len(),
                        body
                    );
                    let _ = stream.write_all(resp.as_bytes()).await;
                    let _ = stream.flush().await;
                }
            }
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let primary_url = format!("http://{addr}/dead/sub.srt");
        let mirror_url = format!("http://{addr}/mirror/sub.srt");
        let vtt = fetch_and_convert_subtitle_cached_bytes(
            &proxy.state,
            &primary_url,
            &HashMap::new(),
            None,
            &[mirror_url],
            &SubtitleFormat::SRT,
        )
        .await
        .expect("mirror fallback succeeds");
        assert_eq!(String::from_utf8_lossy(&vtt), expected_vtt);

        let _ = server.await;
    }

    #[tokio::test]
    async fn handle_subtitle_head_cache_miss_converts_caches_and_returns_exact_length() {
        use std::sync::atomic::AtomicUsize;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let hits = Arc::new(AtomicUsize::new(0));
        let hits_server = Arc::clone(&hits);
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();

        let srt = "1\r\n00:00:01,000 --> 00:00:02,000\r\nHello world\r\n";
        let expected_vtt = convert_inline_subtitle_vtt(srt, SubtitleFormat::SRT).unwrap();

        let server = tokio::spawn(async move {
            let (mut stream, _) = listener.accept().await.unwrap();
            let mut buf = [0u8; 2048];
            let _ = stream.read(&mut buf).await;
            hits_server.fetch_add(1, Ordering::SeqCst);
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                srt.len(),
                srt
            );
            let _ = stream.write_all(resp.as_bytes()).await;
            let _ = stream.flush().await;
        });

        let proxy = StreamProxyServer::start().await.expect("proxy starts");
        proxy.set_allow_loopback_upstream(true);

        let sub_url = proxy.register_subtitle(
            format!("http://{addr}/sub.srt"),
            HashMap::new(),
            SubtitleFormat::SRT,
        );
        let client = reqwest::Client::new();

        // HEAD on cache miss should fetch via GET, convert, cache, and return exact converted length
        let head_resp = client.head(&sub_url).send().await.unwrap();
        assert_eq!(head_resp.status(), StatusCode::OK);
        assert_eq!(
            head_resp
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()),
            Some(expected_vtt.len().to_string().as_str())
        );

        // Subsequent HEAD with Range should return exact 206 matching converted bytes
        let range_head = client
            .head(&sub_url)
            .header(reqwest::header::RANGE, "bytes=0-5")
            .send()
            .await
            .unwrap();
        assert_eq!(range_head.status(), StatusCode::PARTIAL_CONTENT);
        assert_eq!(
            range_head
                .headers()
                .get(reqwest::header::CONTENT_RANGE)
                .and_then(|v| v.to_str().ok()),
            Some(format!("bytes 0-5/{}", expected_vtt.len()).as_str())
        );
        assert_eq!(
            range_head
                .headers()
                .get(reqwest::header::CONTENT_LENGTH)
                .and_then(|v| v.to_str().ok()),
            Some("6")
        );

        // Subsequent GET should hit cache with no additional upstream request
        let get_resp = client.get(&sub_url).send().await.unwrap();
        assert_eq!(get_resp.status(), StatusCode::OK);
        let body = get_resp.text().await.unwrap();
        assert_eq!(body, expected_vtt);
        assert_eq!(hits.load(Ordering::SeqCst), 1);

        let _ = server.await;
    }

    #[tokio::test]
    async fn auto_pts_self_heal_and_manual_audio_sync_end_to_end() {
        use aes::Aes128;
        use cbc::cipher::{block_padding::Pkcs7, BlockEncryptMut, KeyIvInit};
        use ts_sync::{encode_pcr_base, encode_pes_timestamp, extract_first_ts_timestamps, TS_PACKET_SIZE, TS_SYNC_BYTE};

        type Aes128CbcEnc = cbc::Encryptor<Aes128>;

        let make_pkt = |pid: u16, stream_id: u8, pts: u64, dts: Option<u64>, pcr: Option<u64>| -> [u8; TS_PACKET_SIZE] {
            let mut pkt = [0xFFu8; TS_PACKET_SIZE];
            pkt[0] = TS_SYNC_BYTE;
            pkt[1] = 0x40 | (((pid >> 8) & 0x1F) as u8);
            pkt[2] = (pid & 0xFF) as u8;
            let payload_off = if let Some(pcr_val) = pcr {
                pkt[3] = 0x30;
                pkt[4] = 7;
                pkt[5] = 0x10;
                pkt[6..12].copy_from_slice(&[0, 0, 0, 0, 0x7E, 0x00]);
                encode_pcr_base(&mut pkt[6..12], pcr_val);
                12
            } else {
                pkt[3] = 0x10;
                4
            };
            let pes = &mut pkt[payload_off..];
            pes[0] = 0x00;
            pes[1] = 0x00;
            pes[2] = 0x01;
            pes[3] = stream_id;
            pes[6] = 0x80;
            if let Some(dts_val) = dts {
                pes[7] = 0xC0;
                pes[8] = 10;
                pes[9] = 0x31;
                pes[14] = 0x11;
                encode_pes_timestamp(&mut pes[9..14], pts);
                encode_pes_timestamp(&mut pes[14..19], dts_val);
            } else {
                pes[7] = 0x80;
                pes[8] = 5;
                pes[9] = 0x21;
                encode_pes_timestamp(&mut pes[9..14], pts);
            }
            pkt
        };

        let encrypt_ts = |plain: &[u8], key: &[u8; 16], iv: &[u8; 16]| -> Vec<u8> {
            let mut ct = vec![0u8; plain.len() + 16];
            ct[..plain.len()].copy_from_slice(plain);
            let len = Aes128CbcEnc::new_from_slices(key, iv)
                .unwrap()
                .encrypt_padded_mut::<Pkcs7>(&mut ct, plain.len())
                .unwrap()
                .len();
            ct.truncate(len);
            ct
        };

        let key = [0x42u8; 16];
        let iv = iv_from_media_sequence(0);
        // Reproduce exact One Piece FlixCloud PTS shift: vDTS=1.400s (126000), aPTS=2.356s (212040)
        let video_plain = make_pkt(0x100, 0xE0, 133_470, Some(126_000), Some(120_000)).to_vec();
        let audio_plain = make_pkt(0x101, 0xC0, 212_040, None, Some(203_040)).to_vec();
        let video_ct = Arc::new(encrypt_ts(&video_plain, &key, &iv));
        let audio_ct = Arc::new(encrypt_ts(&audio_plain, &key, &iv));

        let v_ct = Arc::clone(&video_ct);
        let a_ct = Arc::clone(&audio_ct);
        let upstream_app = Router::new()
            .route(
                "/master.m3u8",
                get(|| async {
                    (
                        [(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")],
                        "#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID=\"a\",NAME=\"Japanese\",URI=\"audio.m3u8\"\n#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO=\"a\"\nvideo.m3u8\n",
                    )
                }),
            )
            .route(
                "/video.m3u8",
                get(|| async {
                    (
                        [(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")],
                        "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4.0,\nv0.png\n",
                    )
                }),
            )
            .route(
                "/audio.m3u8",
                get(|| async {
                    (
                        [(header::CONTENT_TYPE, "application/vnd.apple.mpegurl")],
                        "#EXTM3U\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-KEY:METHOD=AES-128,URI=\"key.bin\"\n#EXTINF:4.0,\na0.png\n",
                    )
                }),
            )
            .route(
                "/key.bin",
                get(move || async move { ([(header::CONTENT_TYPE, "application/octet-stream")], key.to_vec()) }),
            )
            .route(
                "/v0.png",
                get(move || {
                    let b = (*v_ct).clone();
                    async move { ([(header::CONTENT_TYPE, "image/png")], b) }
                }),
            )
            .route(
                "/a0.png",
                get(move || {
                    let b = (*a_ct).clone();
                    async move { ([(header::CONTENT_TYPE, "image/png")], b) }
                }),
            );

        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let _upstream_task = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream_app).await;
        });

        let proxy = StreamProxyServer::start().await.unwrap();
        proxy.set_allow_loopback_upstream(true);
        let client = reqwest::Client::new();

        // 1. Auto Self-Heal mode (audio_sync_override_ms = None)
        let auto_url = proxy.register_stream_with_options(
            format!("http://127.0.0.1:{}/master.m3u8", addr.port()),
            HashMap::new(),
            Some("hls"),
            None,
        );
        let master_text = client.get(&auto_url).send().await.unwrap().text().await.unwrap();
        let audio_line = master_text
            .lines()
            .find(|l| l.starts_with("#EXT-X-MEDIA:"))
            .expect("audio media line");
        let audio_proxy_url = audio_line
            .split("URI=\"")
            .nth(1)
            .and_then(|s| s.split('"').next())
            .expect("audio proxy uri");
        assert!(audio_proxy_url.contains("&ts="), "auto mode must tag audio rendition with &ts=");
        let video_proxy_url = master_text
            .lines()
            .find(|l| l.starts_with("http://"))
            .expect("video variant uri");
        assert!(!video_proxy_url.contains("&ts="), "auto mode must NOT touch video rendition");

        let audio_m3u8 = client.get(audio_proxy_url).send().await.unwrap().text().await.unwrap();
        assert!(
            !audio_m3u8.contains("#EXT-X-KEY:"),
            "shifted audio playlist must strip #EXT-X-KEY after proxy decryption"
        );
        let audio_seg_url = audio_m3u8
            .lines()
            .find(|l| l.starts_with("http://"))
            .expect("audio seg url");
        assert!(audio_seg_url.contains("&sp=") && audio_seg_url.contains("&sq=0"));

        let seg_resp = client.get(audio_seg_url).send().await.unwrap();
        assert_eq!(seg_resp.status(), StatusCode::OK);
        assert_eq!(
            seg_resp.headers().get(reqwest::header::CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("video/mp2t")
        );
        let seg_bytes = seg_resp.bytes().await.unwrap();
        let ts = extract_first_ts_timestamps(&seg_bytes).expect("decrypted shifted audio TS");
        assert_eq!(ts.audio_pts, Some(126_000), "audio PTS must now equal video DTS 1.400s!");

        // 2. Manual negative offset (-500ms) shifts video forward by +500ms (zero underflow!)
        let manual_neg_url = proxy.register_stream_with_options(
            format!("http://127.0.0.1:{}/master.m3u8", addr.port()),
            HashMap::new(),
            Some("hls"),
            Some(-500),
        );
        let manual_master = client.get(&manual_neg_url).send().await.unwrap().text().await.unwrap();
        let manual_video_url = manual_master
            .lines()
            .find(|l| l.starts_with("http://"))
            .expect("manual video uri");
        assert!(manual_video_url.contains("&ts="));
        let manual_video_m3u8 = client.get(manual_video_url).send().await.unwrap().text().await.unwrap();
        let manual_vseg_url = manual_video_m3u8
            .lines()
            .find(|l| l.starts_with("http://"))
            .expect("manual vseg url");
        let vseg_bytes = client.get(manual_vseg_url).send().await.unwrap().bytes().await.unwrap();
        let vts = extract_first_ts_timestamps(&vseg_bytes).expect("shifted video TS");
        assert_eq!(vts.video_dts, Some(126_000 + 45_000));

        // 3. Manual 0ms disables auto self-heal (pure passthrough)
        let manual_zero_url = proxy.register_stream_with_options(
            format!("http://127.0.0.1:{}/master.m3u8", addr.port()),
            HashMap::new(),
            Some("hls"),
            Some(0),
        );
        let zero_master = client.get(&manual_zero_url).send().await.unwrap().text().await.unwrap();
        assert!(!zero_master.contains("&ts="));
    }
}
