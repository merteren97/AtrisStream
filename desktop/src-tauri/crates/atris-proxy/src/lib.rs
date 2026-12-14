use atris_core::SubtitleFormat;
use axum::{
    body::Body,
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::get,
    Router,
};
use futures_util::{stream, StreamExt};
use serde::Deserialize;
use std::{
    collections::{HashMap, VecDeque},
    net::SocketAddr,
    sync::{
        atomic::{AtomicBool, AtomicU16, AtomicU64, Ordering},
        Arc, RwLock,
    },
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::net::TcpListener;
use url::{Host, Url};
use uuid::Uuid;

const MAX_REGISTRY_ENTRIES: usize = 256;
const LIVENESS_CACHE_MS: u64 = 5_000;
const MAX_SNIFFED_HLS_BYTES: usize = 2 * 1024 * 1024;
const MAX_TEXT_ASSET_BYTES: usize = 4 * 1024 * 1024;
const INTERNAL_PLAYLIST_XOR_KEY_HEADER: &str = "x-atris-playlist-xor-key";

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
}

#[derive(Clone)]
struct RegisteredSubtitle {
    url: String,
    inline_content: Option<String>,
    headers: HashMap<String, String>,
    format: SubtitleFormat,
}

struct Registry<T> {
    items: HashMap<String, T>,
    order: VecDeque<String>,
}

impl<T> Default for Registry<T> {
    fn default() -> Self {
        Self {
            items: HashMap::new(),
            order: VecDeque::new(),
        }
    }
}

impl<T> Registry<T> {
    fn insert(&mut self, id: String, value: T) {
        if !self.items.contains_key(&id) {
            self.order.push_back(id.clone());
        }
        self.items.insert(id, value);
        while self.items.len() > MAX_REGISTRY_ENTRIES {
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

#[derive(Clone)]
struct ProxyState {
    auth_token: String,
    port: Arc<AtomicU16>,
    client: reqwest::Client,
    streams: Arc<RwLock<Registry<RegisteredStream>>>,
    subtitles: Arc<RwLock<Registry<RegisteredSubtitle>>>,
    allow_loopback_upstream: Arc<AtomicBool>,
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
            .redirect(reqwest::redirect::Policy::limited(8))
            .build()
            .map_err(|e| format!("Failed to build reqwest client: {e}"))?;

        let state = ProxyState {
            auth_token: Uuid::new_v4().to_string(),
            port: Arc::new(AtomicU16::new(0)),
            client,
            streams: Arc::new(RwLock::new(Registry::default())),
            subtitles: Arc::new(RwLock::new(Registry::default())),
            allow_loopback_upstream: Arc::new(AtomicBool::new(false)),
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
        matches!(
            tokio::time::timeout(
                Duration::from_millis(250),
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
        self.register_stream_with_format(url, headers, None)
    }

    pub fn register_stream_with_format(
        &self,
        url: String,
        headers: HashMap<String, String>,
        format: Option<&str>,
    ) -> String {
        let id = Uuid::new_v4().to_string();
        let is_hls = format.is_some_and(|f| f.eq_ignore_ascii_case("hls"))
            || is_hls_response(&url, None);
        if let Ok(mut reg) = self.state.streams.write() {
            reg.insert(id.clone(), RegisteredStream { url, headers });
        }
        let suffix = if is_hls { ".m3u8" } else { "" };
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
            "http://127.0.0.1:{}/subtitle/{}?t={}",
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
        self.insert_registered_subtitle(RegisteredSubtitle {
            url,
            inline_content: None,
            headers,
            format,
        })
    }

    pub fn register_inline_subtitle(&self, content: String, format: SubtitleFormat) -> String {
        self.insert_registered_subtitle(RegisteredSubtitle {
            url: String::new(),
            inline_content: Some(content),
            headers: HashMap::new(),
            format,
        })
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
}

fn unauthorized_response() -> Response {
    (StatusCode::UNAUTHORIZED, "Unauthorized").into_response()
}

async fn handle_cors_preflight() -> Response {
    Response::builder()
        .status(StatusCode::NO_CONTENT)
        .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
        .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, HEAD, OPTIONS")
        .header(header::ACCESS_CONTROL_ALLOW_HEADERS, "*")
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
    if let Some(range) = incoming.get(header::RANGE) {
        if let Ok(val) = reqwest::header::HeaderValue::from_bytes(range.as_bytes()) {
            out.insert(reqwest::header::RANGE, val);
        }
    }
    if !out.contains_key(reqwest::header::USER_AGENT) {
        out.insert(
            reqwest::header::USER_AGENT,
            reqwest::header::HeaderValue::from_static(
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36",
            ),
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
    State(state): State<ProxyState>,
    Path(id): Path<String>,
    Query(query): Query<TokenQuery>,
    incoming_headers: HeaderMap,
) -> Response {
    if query.t.as_deref() != Some(state.auth_token.as_str()) {
        return unauthorized_response();
    }

    let clean_id = id.strip_suffix(".m3u8").unwrap_or(&id);
    let entry = {
        let Ok(reg) = state.streams.read() else {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Registry lock failed").into_response();
        };
        reg.get(clean_id).cloned()
    };

    let Some(entry) = entry else {
        return (StatusCode::NOT_FOUND, "Stream not found").into_response();
    };

    proxy_media_url(&state, &entry.url, &entry.headers, clean_id, &incoming_headers).await
}

async fn handle_proxy_asset(
    State(state): State<ProxyState>,
    Query(query): Query<AssetQuery>,
    incoming_headers: HeaderMap,
) -> Response {
    if query.t.as_deref() != Some(state.auth_token.as_str()) {
        return unauthorized_response();
    }

    let Some(encoded_url) = query.u else {
        return (StatusCode::BAD_REQUEST, "Missing u parameter").into_response();
    };

    let Some(target_url) = base64url_decode_str(&encoded_url) else {
        return (StatusCode::BAD_REQUEST, "Invalid base64url").into_response();
    };

    if let Err((status, msg)) = validate_upstream_url(
        &target_url,
        state.allow_loopback_upstream.load(Ordering::Acquire),
    ) {
        return (status, msg).into_response();
    }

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

    proxy_media_url(&state, &target_url, &custom_headers, &ref_id, &incoming_headers).await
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

async fn read_text_with_limit(
    mut resp: reqwest::Response,
    max_bytes: usize,
    label: &str,
) -> Result<String, Response> {
    if let Some(len) = resp.content_length() {
        if len > max_bytes as u64 {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("{label} exceeds {max_bytes} byte limit"),
            )
                .into_response());
        }
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| {
        (StatusCode::BAD_GATEWAY, format!("Failed to read {label}: {e}")).into_response()
    })? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err((
                StatusCode::PAYLOAD_TOO_LARGE,
                format!("{label} exceeds {max_bytes} byte limit"),
            )
                .into_response());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8(buf)
        .unwrap_or_else(|e| String::from_utf8_lossy(e.as_bytes()).into_owned()))
}

async fn proxy_media_url(
    state: &ProxyState,
    target_url: &str,
    custom_headers: &HashMap<String, String>,
    ref_id: &str,
    incoming_headers: &HeaderMap,
) -> Response {
    if let Err((status, msg)) = validate_upstream_url(
        target_url,
        state.allow_loopback_upstream.load(Ordering::Acquire),
    ) {
        return (status, msg).into_response();
    }
    let req_headers = build_upstream_headers(custom_headers, incoming_headers);
    let resp = match state.client.get(target_url).headers(req_headers).send().await {
        Ok(r) => r,
        Err(e) => return (StatusCode::BAD_GATEWAY, format!("Upstream error: {e}")).into_response(),
    };

    let status = StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::OK);
    let final_url = resp.url().to_string();
    let content_type = resp
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string());
    let content_length = resp.content_length();

    if status.is_success() && is_hls_response(&final_url, content_type.as_deref()) {
        let playlist_text = match read_text_with_limit(resp, MAX_TEXT_ASSET_BYTES, "M3U8").await {
            Ok(t) => t,
            Err(err_resp) => return err_resp,
        };

        return build_rewritten_hls_response(
            &playlist_text,
            custom_headers,
            &final_url,
            state.port.load(Ordering::Acquire),
            ref_id,
            &state.auth_token,
        );
    }

    let mut builder = cors_headers(Response::builder().status(status));
    for header_name in [
        reqwest::header::CONTENT_TYPE,
        reqwest::header::CONTENT_RANGE,
        reqwest::header::ACCEPT_RANGES,
        reqwest::header::CONTENT_LENGTH,
    ] {
        if let Some(val) = resp.headers().get(&header_name) {
            if header_name == reqwest::header::CONTENT_TYPE {
                if let Ok(ct_str) = val.to_str() {
                    let normalized = normalize_media_content_type(ct_str);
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
        && content_length.is_some()
        && resp.headers().get(reqwest::header::ACCEPT_RANGES).is_none()
    {
        builder = builder.header(header::ACCEPT_RANGES, HeaderValue::from_static("bytes"));
    }

    // Some providers (e.g. TRAnimeİzle `/w/<token>` and `/w/<token>/v0`) serve HLS
    // playlists with `Content-Type: application/octet-stream` and no `.m3u8` suffix.
    // Peek the first chunk and rewrite as HLS when it starts with `#EXTM3U`, while
    // passing real binary video segments straight through without buffering.
    let should_sniff_hls = status.is_success()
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
                            return (StatusCode::BAD_GATEWAY, format!("Failed to read M3U8: {e}"))
                                .into_response();
                        }
                        None => break,
                    }
                }
                if !exceeded {
                    if let Ok(playlist_text) = String::from_utf8(buf) {
                        return build_rewritten_hls_response(
                            &playlist_text,
                            custom_headers,
                            &final_url,
                            state.port.load(Ordering::Acquire),
                            ref_id,
                            &state.auth_token,
                        );
                    }
                }
                return (StatusCode::BAD_GATEWAY, "Invalid disguised HLS playlist").into_response();
            }
            Some(Ok(first_chunk)) => {
                let chained = stream::once(async move { Ok::<_, reqwest::Error>(first_chunk) })
                    .chain(upstream);
                return builder
                    .body(Body::from_stream(chained))
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
            Some(Err(e)) => {
                return (StatusCode::BAD_GATEWAY, format!("Upstream stream error: {e}"))
                    .into_response();
            }
            None => {
                return builder
                    .body(Body::empty())
                    .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response());
            }
        }
    }

    let body = Body::from_stream(resp.bytes_stream());
    builder
        .body(body)
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
}

fn build_rewritten_hls_response(
    playlist_text: &str,
    custom_headers: &HashMap<String, String>,
    final_url: &str,
    proxy_port: u16,
    ref_id: &str,
    auth_token: &str,
) -> Response {
    let decrypted_text = maybe_decrypt_hls_playlist(playlist_text, custom_headers);
    let rewritten = rewrite_m3u8_playlist(
        &decrypted_text,
        final_url,
        proxy_port,
        ref_id,
        auth_token,
    );

    let builder = cors_headers(Response::builder().status(StatusCode::OK))
        .header(header::CONTENT_TYPE, "application/vnd.apple.mpegurl; charset=utf-8")
        .header(header::CACHE_CONTROL, "no-store");
    builder
        .body(Body::from(rewritten))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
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

async fn handle_subtitle(
    State(state): State<ProxyState>,
    Path(id): Path<String>,
    Query(query): Query<TokenQuery>,
    incoming_headers: HeaderMap,
) -> Response {
    if query.t.as_deref() != Some(state.auth_token.as_str()) {
        return unauthorized_response();
    }

    let entry = {
        let Ok(reg) = state.subtitles.read() else {
            return (StatusCode::INTERNAL_SERVER_ERROR, "Registry lock failed").into_response();
        };
        reg.get(&id).cloned()
    };

    let Some(entry) = entry else {
        return (StatusCode::NOT_FOUND, "Subtitle not found").into_response();
    };

    let raw = if let Some(inline) = entry.inline_content {
        inline
    } else {
        let req_headers = build_upstream_headers(&entry.headers, &incoming_headers);
        let resp = match state.client.get(&entry.url).headers(req_headers).send().await {
            Ok(r) => r,
            Err(e) => return (StatusCode::BAD_GATEWAY, format!("Upstream error: {e}")).into_response(),
        };

        if !resp.status().is_success() {
            return (
                StatusCode::from_u16(resp.status().as_u16()).unwrap_or(StatusCode::BAD_GATEWAY),
                "Subtitle fetch failed",
            )
                .into_response();
        }

        match read_text_with_limit(resp, MAX_TEXT_ASSET_BYTES, "subtitle").await {
            Ok(t) => t,
            Err(err_resp) => return err_resp,
        }
    };

    let vtt = match entry.format {
        SubtitleFormat::VTT => {
            let trimmed = raw.trim_start_matches('\u{feff}');
            if trimmed.starts_with("WEBVTT") {
                trimmed.to_string()
            } else {
                format!("WEBVTT\n\n{trimmed}")
            }
        }
        SubtitleFormat::SRT => srt_to_vtt(&raw),
        SubtitleFormat::ASS => ass_to_vtt(&raw),
    };

    cors_headers(Response::builder().status(StatusCode::OK))
        .header(header::CONTENT_TYPE, "text/vtt; charset=utf-8")
        .body(Body::from(vtt))
        .unwrap_or_else(|_| StatusCode::INTERNAL_SERVER_ERROR.into_response())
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
            let rewritten_tag = rewrite_m3u8_uri_attributes(line, base.as_ref(), proxy_port, ref_id, auth_token);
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

fn rewrite_m3u8_uri_attributes(
    line: &str,
    base: Option<&Url>,
    proxy_port: u16,
    ref_id: &str,
    auth_token: &str,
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
            let proxied = make_proxy_asset_url(&resolved, proxy_port, ref_id, auth_token);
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

fn make_proxy_asset_url(target_url: &str, port: u16, ref_id: &str, token: &str) -> String {
    let encoded = base64url_encode(target_url.as_bytes());
    let path_lower = Url::parse(target_url)
        .map(|u| u.path().to_ascii_lowercase())
        .unwrap_or_else(|_| target_url.to_ascii_lowercase());
    let hint = if path_lower.ends_with(".m3u8") {
        "/playlist.m3u8"
    } else if path_lower.ends_with(".mp4") {
        "/init.mp4"
    } else if path_lower.ends_with(".m4s") {
        "/segment.m4s"
    } else if path_lower.ends_with(".m4a") {
        "/audio.m4a"
    } else if path_lower.ends_with(".vtt") {
        "/subtitle.vtt"
    } else if path_lower.ends_with(".key") || path_lower.ends_with(".bin") {
        "/key.bin"
    } else if path_lower.ends_with(".ts")
        || path_lower.ends_with(".png")
        || path_lower.ends_with(".jpg")
        || path_lower.ends_with(".jpeg")
        || path_lower.ends_with(".webp")
    {
        "/segment.ts"
    } else {
        ""
    };
    format!(
        "http://127.0.0.1:{port}/proxy-asset{hint}?u={encoded}&ref={ref_id}&t={token}"
    )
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
            out.push_str(line);
            out.push('\n');
            in_cue = true;
        }
        i += 1;
    }

    if in_cue {
        out.push('\n');
    }

    out
}

fn convert_srt_timestamp_line(line: &str) -> String {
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
}
