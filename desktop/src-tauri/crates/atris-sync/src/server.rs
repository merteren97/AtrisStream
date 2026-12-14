use atris_core::{SyncPayload, SyncSummary};
use atris_storage::AtrisStorage;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use mdns_sd::{ServiceDaemon, ServiceInfo};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    future::Future,
    net::{IpAddr, Ipv4Addr, SocketAddr, UdpSocket},
    pin::Pin,
    sync::{Arc, Mutex, RwLock},
    time::{Duration, Instant},
};
use tokio::net::TcpListener;
use uuid::Uuid;

use crate::SERVICE_TYPE;

pub const DEFAULT_SYNC_PORT: u16 = 8787;
const PAIR_MAX_FAILED_ATTEMPTS: usize = 5;
const PAIR_RATE_LIMIT_WINDOW: Duration = Duration::from_secs(60);

pub type AddSourceCallback =
    Arc<dyn Fn(String) -> Pin<Box<dyn Future<Output = Result<(), String>> + Send>> + Send + Sync>;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalSyncServerInfo {
    pub running: bool,
    pub device_name: String,
    pub host: String,
    pub hosts: Vec<String>,
    pub port: u16,
    pub pin: String,
    pub version: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceSyncOutcome {
    pub device_id: String,
    pub device_name: String,
    pub ok: bool,
    pub summary: Option<SyncSummary>,
    pub error: Option<String>,
}

#[derive(Clone)]
struct SyncServerState {
    storage: Arc<AtrisStorage>,
    device_name: String,
    version: String,
    platform: String,
    port: u16,
    pin: Arc<RwLock<String>>,
    allowed_tokens: Arc<RwLock<HashSet<String>>>,
    pair_failed_attempts: Arc<Mutex<Vec<Instant>>>,
    on_add_source: Option<AddSourceCallback>,
}

#[derive(Clone)]
pub struct LocalSyncServer {
    state: SyncServerState,
    hosts: Vec<String>,
    shutdown_tx: Arc<RwLock<Option<tokio::sync::watch::Sender<bool>>>>,
    mdns: Arc<RwLock<Option<(ServiceDaemon, String)>>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct InfoResponse {
    device_name: String,
    version: String,
    platform: String,
    port: u16,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest {
    pin: String,
    #[serde(default)]
    device_name: Option<String>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairResponse {
    token: String,
    device_name: String,
    platform: String,
}

#[derive(Deserialize)]
struct AddSourceRequest {
    url: String,
}

#[derive(Serialize)]
struct ErrorBody {
    error: String,
}

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(ErrorBody { error: msg.into() })).into_response()
}

fn generate_pin() -> String {
    let bytes = Uuid::new_v4().into_bytes();
    let val = u32::from_le_bytes([bytes[0], bytes[1], bytes[2], bytes[3]]);
    let pin = 100_000 + (val % 900_000);
    format!("{pin:06}")
}

fn primary_udp_ipv4() -> Option<Ipv4Addr> {
    let socket = UdpSocket::bind("0.0.0.0:0").ok()?;
    socket.connect("8.8.8.8:80").ok()?;
    match socket.local_addr().ok()?.ip() {
        IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_unspecified() && !v4.is_link_local() => {
            Some(v4)
        }
        _ => None,
    }
}

pub fn collect_local_ipv4_addresses() -> Vec<String> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();

    if let Some(primary) = primary_udp_ipv4() {
        let s = primary.to_string();
        if seen.insert(s.clone()) {
            result.push(s);
        }
    }

    if let Ok(ifaces) = if_addrs::get_if_addrs() {
        for iface in ifaces {
            if let if_addrs::IfAddr::V4(v4) = iface.addr {
                let ip = v4.ip;
                if !ip.is_loopback() && !ip.is_unspecified() && !ip.is_link_local() {
                    let s = ip.to_string();
                    if seen.insert(s.clone()) {
                        result.push(s);
                    }
                }
            }
        }
    }

    result
}

fn start_mdns_advertisement(
    device_name: &str,
    version: &str,
    platform: &str,
    port: u16,
) -> Option<(ServiceDaemon, String)> {
    let daemon = ServiceDaemon::new().ok()?;
    let sanitized_host: String = device_name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '-' })
        .collect();
    let host_label = sanitized_host.trim_matches('-');
    let host_name = if host_label.is_empty() {
        "atrisstream.local.".to_string()
    } else {
        format!("{host_label}.local.")
    };

    let instance_name = format!("{device_name}-{port}");
    let props = [
        ("deviceName", device_name),
        ("version", version),
        ("platform", platform),
    ];

    let service_info = ServiceInfo::new(
        SERVICE_TYPE,
        &instance_name,
        &host_name,
        "",
        port,
        &props[..],
    )
    .ok()?
    .enable_addr_auto();

    let fullname = service_info.get_fullname().to_string();
    if daemon.register(service_info).is_err() {
        let _ = daemon.shutdown();
        return None;
    }

    Some((daemon, fullname))
}

impl LocalSyncServer {
    pub async fn start(
        storage: Arc<AtrisStorage>,
        device_name: String,
        version: String,
        on_add_source: Option<AddSourceCallback>,
    ) -> Result<Self, String> {
        let listener = match TcpListener::bind(("0.0.0.0", DEFAULT_SYNC_PORT)).await {
            Ok(l) => l,
            Err(_) => TcpListener::bind(("0.0.0.0", 0))
                .await
                .map_err(|e| format!("Failed to bind local sync server: {e}"))?,
        };
        Self::start_with_listener(listener, storage, device_name, version, on_add_source, true)
            .await
    }

    pub async fn start_with_listener(
        listener: TcpListener,
        storage: Arc<AtrisStorage>,
        device_name: String,
        version: String,
        on_add_source: Option<AddSourceCallback>,
        enable_mdns: bool,
    ) -> Result<Self, String> {
        let addr: SocketAddr = listener
            .local_addr()
            .map_err(|e| format!("Failed to read sync server local addr: {e}"))?;
        let port = addr.port();
        let platform = std::env::consts::OS.to_string();
        let hosts = collect_local_ipv4_addresses();
        let pin = generate_pin();

        let mdns = if enable_mdns {
            start_mdns_advertisement(&device_name, &version, &platform, port)
        } else {
            None
        };

        let persisted_tokens: HashSet<String> = storage
            .get_sync_server_tokens()
            .unwrap_or_default()
            .into_iter()
            .collect();

        let state = SyncServerState {
            storage,
            device_name,
            version,
            platform,
            port,
            pin: Arc::new(RwLock::new(pin)),
            allowed_tokens: Arc::new(RwLock::new(persisted_tokens)),
            pair_failed_attempts: Arc::new(Mutex::new(Vec::new())),
            on_add_source,
        };

        let router = Self::build_router(state.clone());
        let (shutdown_tx, mut shutdown_rx) = tokio::sync::watch::channel(false);

        tokio::spawn(async move {
            let server = axum::serve(listener, router).with_graceful_shutdown(async move {
                while !*shutdown_rx.borrow() {
                    if shutdown_rx.changed().await.is_err() {
                        break;
                    }
                }
            });
            if let Err(err) = server.await {
                eprintln!("LocalSyncServer stopped with error: {err}");
            }
        });

        Ok(Self {
            state,
            hosts,
            shutdown_tx: Arc::new(RwLock::new(Some(shutdown_tx))),
            mdns: Arc::new(RwLock::new(mdns)),
        })
    }

    fn build_router(state: SyncServerState) -> Router {
        Router::new()
            .route("/api/v1/info", get(handle_info))
            .route("/api/v1/pair", post(handle_pair))
            .route("/api/v1/sync", post(handle_sync))
            .route("/add", post(handle_add))
            .with_state(state)
    }

    pub fn info(&self) -> LocalSyncServerInfo {
        let pin = self
            .state
            .pin
            .read()
            .map(|g| g.clone())
            .unwrap_or_default();
        let host = self
            .hosts
            .first()
            .cloned()
            .unwrap_or_else(|| "127.0.0.1".to_string());
        LocalSyncServerInfo {
            running: true,
            device_name: self.state.device_name.clone(),
            host,
            hosts: self.hosts.clone(),
            port: self.state.port,
            pin,
            version: self.state.version.clone(),
        }
    }

    pub fn regenerate_pin(&self) -> LocalSyncServerInfo {
        let new_pin = generate_pin();
        if let Ok(mut guard) = self.state.pin.write() {
            *guard = new_pin;
        }
        self.info()
    }

    pub fn port(&self) -> u16 {
        self.state.port
    }

    pub fn pin(&self) -> String {
        self.state
            .pin
            .read()
            .map(|g| g.clone())
            .unwrap_or_default()
    }

    pub fn shutdown(&self) {
        if let Ok(mut guard) = self.shutdown_tx.write() {
            if let Some(tx) = guard.take() {
                let _ = tx.send(true);
            }
        }
        if let Ok(mut mdns_guard) = self.mdns.write() {
            if let Some((daemon, fullname)) = mdns_guard.take() {
                let _ = daemon.unregister(&fullname);
                let _ = daemon.shutdown();
            }
        }
    }
}

async fn handle_info(State(state): State<SyncServerState>) -> Json<InfoResponse> {
    Json(InfoResponse {
        device_name: state.device_name,
        version: state.version,
        platform: state.platform,
        port: state.port,
    })
}

fn is_authorized(state: &SyncServerState, headers: &HeaderMap) -> bool {
    let token = headers
        .get("X-Atris-Token")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .unwrap_or("");

    state
        .allowed_tokens
        .read()
        .map(|tokens| !token.is_empty() && tokens.contains(token))
        .unwrap_or(false)
}

async fn handle_pair(
    State(state): State<SyncServerState>,
    Json(req): Json<PairRequest>,
) -> Response {
    let now = Instant::now();
    if let Ok(mut attempts) = state.pair_failed_attempts.lock() {
        attempts.retain(|t| now.duration_since(*t) < PAIR_RATE_LIMIT_WINDOW);
        if attempts.len() >= PAIR_MAX_FAILED_ATTEMPTS {
            return json_error(
                StatusCode::TOO_MANY_REQUESTS,
                "Too many failed pairing attempts; please wait before retrying",
            );
        }
    }

    let expected_pin = match state.pin.read() {
        Ok(g) => g.clone(),
        Err(_) => return json_error(StatusCode::INTERNAL_SERVER_ERROR, "PIN state unavailable"),
    };

    if req.pin.trim() != expected_pin {
        if let Ok(mut attempts) = state.pair_failed_attempts.lock() {
            attempts.push(now);
        }
        return json_error(StatusCode::UNAUTHORIZED, "Invalid PIN");
    }

    if let Ok(mut attempts) = state.pair_failed_attempts.lock() {
        attempts.clear();
    }

    let peer_name = req.device_name;
    let token = Uuid::new_v4().to_string();
    match state.allowed_tokens.write() {
        Ok(mut tokens) => {
            tokens.insert(token.clone());
        }
        Err(_) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Token registry unavailable",
            )
        }
    }
    if let Err(err) = state
        .storage
        .add_sync_server_token(&token, peer_name.as_deref())
    {
        eprintln!("Failed to persist sync server token: {err}");
    }

    (
        StatusCode::OK,
        Json(PairResponse {
            token,
            device_name: state.device_name,
            platform: state.platform,
        }),
    )
        .into_response()
}

async fn handle_sync(
    State(state): State<SyncServerState>,
    headers: HeaderMap,
    Json(remote_payload): Json<SyncPayload>,
) -> Response {
    if !is_authorized(&state, &headers) {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or missing sync token");
    }

    if let Err(err) = state.storage.merge_sync_payload(&remote_payload) {
        return json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to merge sync payload: {err}"),
        );
    }

    match state.storage.export_sync_payload() {
        Ok(local_payload) => (StatusCode::OK, Json(local_payload)).into_response(),
        Err(err) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to export sync payload: {err}"),
        ),
    }
}

async fn handle_add(
    State(state): State<SyncServerState>,
    headers: HeaderMap,
    Json(req): Json<AddSourceRequest>,
) -> Response {
    if !is_authorized(&state, &headers) {
        return json_error(StatusCode::UNAUTHORIZED, "Invalid or missing sync token");
    }
    let url = req.url.trim().to_string();
    if url.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Source URL is empty");
    }

    if let Some(ref callback) = state.on_add_source {
        match callback(url.clone()).await {
            Ok(()) => (
                StatusCode::OK,
                Json(serde_json::json!({ "ok": true, "url": url })),
            )
                .into_response(),
            Err(err) => json_error(StatusCode::BAD_REQUEST, err),
        }
    } else {
        (
            StatusCode::OK,
            Json(serde_json::json!({ "ok": true, "url": url })),
        )
            .into_response()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use atris_core::{MediaType, WatchProgress};

    async fn spawn_test_server() -> (LocalSyncServer, Arc<AtrisStorage>, std::path::PathBuf) {
        let db_path = std::env::temp_dir().join(format!(
            "atris_sync_server_test_{}.db",
            Uuid::new_v4()
        ));
        let storage = Arc::new(AtrisStorage::open(&db_path).expect("open temp storage"));
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .expect("bind ephemeral port");
        let server = LocalSyncServer::start_with_listener(
            listener,
            Arc::clone(&storage),
            "Test Desktop".to_string(),
            "0.2.0".to_string(),
            None,
            false,
        )
        .await
        .expect("start LocalSyncServer");
        (server, storage, db_path)
    }

    #[tokio::test]
    async fn info_pair_and_bidirectional_sync() {
        let (server, server_storage, server_db_path) = spawn_test_server().await;
        let client_db_path = std::env::temp_dir().join(format!(
            "atris_sync_client_test_{}.db",
            Uuid::new_v4()
        ));
        let client_storage = AtrisStorage::open(&client_db_path).expect("open client storage");

        let client = reqwest::Client::new();
        let base = format!("http://127.0.0.1:{}", server.port());

        // 1. GET /api/v1/info
        let info_resp = client
            .get(format!("{base}/api/v1/info"))
            .send()
            .await
            .expect("info request");
        assert_eq!(info_resp.status(), StatusCode::OK);
        let info_json: serde_json::Value = info_resp.json().await.expect("info json");
        assert_eq!(info_json["deviceName"], "Test Desktop");
        assert_eq!(info_json["version"], "0.2.0");
        assert_eq!(info_json["port"], server.port());
        assert_eq!(info_json["platform"], std::env::consts::OS);

        // 2. POST /api/v1/pair with wrong PIN -> 401
        let bad_pair = client
            .post(format!("{base}/api/v1/pair"))
            .json(&serde_json::json!({ "pin": "000000", "deviceName": "Phone" }))
            .send()
            .await
            .expect("bad pair request");
        assert_eq!(bad_pair.status(), StatusCode::UNAUTHORIZED);

        // 3. POST /api/v1/pair with right PIN -> 200 + token
        let pin = server.pin();
        assert_eq!(pin.len(), 6);
        let good_pair = client
            .post(format!("{base}/api/v1/pair"))
            .json(&serde_json::json!({ "pin": pin, "deviceName": "Phone" }))
            .send()
            .await
            .expect("good pair request");
        assert_eq!(good_pair.status(), StatusCode::OK);
        let pair_json: serde_json::Value = good_pair.json().await.expect("pair json");
        let token = pair_json["token"].as_str().expect("token string");
        assert!(!token.is_empty());
        assert_eq!(pair_json["deviceName"], "Test Desktop");

        // 4. POST /api/v1/sync without valid token -> 401
        let unauth_sync = client
            .post(format!("{base}/api/v1/sync"))
            .header("X-Atris-Token", "wrong-token")
            .json(&SyncPayload::default())
            .send()
            .await
            .expect("unauth sync");
        assert_eq!(unauth_sync.status(), StatusCode::UNAUTHORIZED);

        // 5. Bidirectional sync: client has item A, server has item B
        client_storage
            .upsert_watch_progress(&WatchProgress {
                source_id: "src1".to_string(),
                media_id: "movie-a".to_string(),
                title: "Client Movie".to_string(),
                poster_url: None,
                r#type: MediaType::MOVIE,
                season_number: None,
                episode_number: None,
                position_ms: 120_000,
                duration_ms: 3_600_000,
                is_completed: false,
                updated_at: 1000,
                canonical_id: None,
            })
            .expect("insert client progress");

        server_storage
            .upsert_watch_progress(&WatchProgress {
                source_id: "src1".to_string(),
                media_id: "movie-b".to_string(),
                title: "Server Movie".to_string(),
                poster_url: None,
                r#type: MediaType::MOVIE,
                season_number: None,
                episode_number: None,
                position_ms: 240_000,
                duration_ms: 3_600_000,
                is_completed: false,
                updated_at: 2000,
                canonical_id: None,
            })
            .expect("insert server progress");

        let client_payload = client_storage.export_sync_payload().expect("export client");
        let sync_resp = client
            .post(format!("{base}/api/v1/sync"))
            .header("X-Atris-Token", token)
            .json(&client_payload)
            .send()
            .await
            .expect("sync request");
        assert_eq!(sync_resp.status(), StatusCode::OK);
        let returned_payload: SyncPayload = sync_resp.json().await.expect("parse sync payload");

        // Server should now have both movie-a and movie-b
        assert!(returned_payload
            .watch_progress
            .iter()
            .any(|p| p.media_id == "movie-a"));
        assert!(returned_payload
            .watch_progress
            .iter()
            .any(|p| p.media_id == "movie-b"));

        // Client merges returned payload and now has movie-b as well
        client_storage
            .merge_sync_payload(&returned_payload)
            .expect("merge into client");
        let client_after = client_storage.export_sync_payload().expect("export after");
        assert!(client_after
            .watch_progress
            .iter()
            .any(|p| p.media_id == "movie-b"));

        // 6. Regenerate PIN invalidates old PIN for new pairings
        let old_pin = server.pin();
        let new_info = server.regenerate_pin();
        assert_eq!(new_info.pin.len(), 6);
        assert!(new_info.running);
        if new_info.pin != old_pin {
            let stale_pair = client
                .post(format!("{base}/api/v1/pair"))
                .json(&serde_json::json!({ "pin": old_pin }))
                .send()
                .await
                .expect("stale pair");
            assert_eq!(stale_pair.status(), StatusCode::UNAUTHORIZED);
        }

        // 7. POST /add requires valid X-Atris-Token
        let unauth_add = client
            .post(format!("{base}/add"))
            .json(&serde_json::json!({ "url": "https://example.com/source.json" }))
            .send()
            .await
            .expect("unauth add request");
        assert_eq!(unauth_add.status(), StatusCode::UNAUTHORIZED);

        let add_resp = client
            .post(format!("{base}/add"))
            .header("X-Atris-Token", token)
            .json(&serde_json::json!({ "url": "https://example.com/source.json" }))
            .send()
            .await
            .expect("add request");
        assert_eq!(add_resp.status(), StatusCode::OK);

        server.shutdown();
        let _ = std::fs::remove_file(server_db_path);
        let _ = std::fs::remove_file(client_db_path);
    }

    #[tokio::test]
    async fn pair_rate_limits_after_five_failed_attempts() {
        let (server, _storage, db_path) = spawn_test_server().await;
        let base = format!("http://127.0.0.1:{}", server.port());
        let client = reqwest::Client::new();

        for _ in 0..PAIR_MAX_FAILED_ATTEMPTS {
            let resp = client
                .post(format!("{base}/api/v1/pair"))
                .json(&serde_json::json!({ "pin": "000000" }))
                .send()
                .await
                .expect("failed pair attempt");
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        }

        let throttled = client
            .post(format!("{base}/api/v1/pair"))
            .json(&serde_json::json!({ "pin": server.pin() }))
            .send()
            .await
            .expect("rate-limited pair attempt");
        assert_eq!(throttled.status(), StatusCode::TOO_MANY_REQUESTS);

        server.shutdown();
        let _ = std::fs::remove_file(db_path);
    }

    #[tokio::test]
    async fn persisted_sync_server_tokens_survive_restart() {
        let db_path = std::env::temp_dir().join(format!(
            "atris_sync_restart_test_{}.db",
            Uuid::new_v4()
        ));
        let client = reqwest::Client::new();

        // 1. Start server #1 and pair a peer
        let token = {
            let storage = Arc::new(AtrisStorage::open(&db_path).expect("open db #1"));
            let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind #1");
            let server = LocalSyncServer::start_with_listener(
                listener,
                storage,
                "Desktop #1".to_string(),
                "0.2.3".to_string(),
                None,
                false,
            )
            .await
            .expect("start server #1");

            let base = format!("http://127.0.0.1:{}", server.port());
            let pair_resp = client
                .post(format!("{base}/api/v1/pair"))
                .json(&serde_json::json!({ "pin": server.pin(), "deviceName": "Pixel Phone" }))
                .send()
                .await
                .expect("pair request");
            assert_eq!(pair_resp.status(), StatusCode::OK);
            let pair_json: serde_json::Value = pair_resp.json().await.expect("pair json");
            assert_eq!(pair_json["platform"], std::env::consts::OS);
            let tok = pair_json["token"].as_str().expect("token").to_string();
            server.shutdown();
            tok
        };

        // 2. Restart server #2 with the same DB — previously issued token must still be authorized
        {
            let storage = Arc::new(AtrisStorage::open(&db_path).expect("open db #2"));
            let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind #2");
            let server = LocalSyncServer::start_with_listener(
                listener,
                storage,
                "Desktop #1".to_string(),
                "0.2.3".to_string(),
                None,
                false,
            )
            .await
            .expect("start server #2");

            let base = format!("http://127.0.0.1:{}", server.port());
            let sync_resp = client
                .post(format!("{base}/api/v1/sync"))
                .header("X-Atris-Token", token)
                .json(&SyncPayload::default())
                .send()
                .await
                .expect("sync after restart");
            assert_eq!(sync_resp.status(), StatusCode::OK);
            server.shutdown();
        }

        let _ = std::fs::remove_file(db_path);
    }
}
