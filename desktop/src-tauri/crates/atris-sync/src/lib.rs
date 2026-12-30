use atris_core::{DiscoveredDevice, PairedDevice, SyncPayload, SyncSummary};
use atris_storage::AtrisStorage;
use mdns_sd::{ServiceDaemon, ServiceEvent};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    net::IpAddr,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

pub mod cloud;
pub mod server;
pub use cloud::{CloudSyncClient, SUPABASE_ANON_KEY, SUPABASE_URL};
pub use server::{AddSourceCallback, DeviceSyncOutcome, LocalSyncServer, LocalSyncServerInfo};

const SERVICE_TYPE: &str = "_atrisstream._tcp.local.";

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn build_http_client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(5))
        .timeout(Duration::from_secs(15))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))
}

pub async fn discover_tv_devices(timeout_ms: u64) -> Vec<DiscoveredDevice> {
    let clamped_ms = timeout_ms.clamp(300, 10_000);
    tokio::task::spawn_blocking(move || discover_tv_devices_blocking(clamped_ms))
        .await
        .unwrap_or_default()
}

fn discover_tv_devices_blocking(timeout_ms: u64) -> Vec<DiscoveredDevice> {
    let Ok(daemon) = ServiceDaemon::new() else {
        return Vec::new();
    };
    let Ok(rx) = daemon.browse(SERVICE_TYPE) else {
        let _ = daemon.shutdown();
        return Vec::new();
    };

    let deadline = Instant::now() + Duration::from_millis(timeout_ms);
    let mut seen: HashSet<(String, u16)> = HashSet::new();
    let mut devices = Vec::new();

    while Instant::now() < deadline {
        let remaining = deadline.saturating_duration_since(Instant::now());
        let wait = remaining.min(Duration::from_millis(150));
        match rx.recv_timeout(wait) {
            Ok(ServiceEvent::ServiceResolved(info)) => {
                let port = info.get_port();
                let host = info
                    .get_addresses()
                    .iter()
                    .find_map(|addr| match addr {
                        IpAddr::V4(v4) if !v4.is_loopback() => Some(v4.to_string()),
                        _ => None,
                    })
                    .or_else(|| {
                        info.get_addresses()
                            .iter()
                            .find_map(|addr| match addr {
                                IpAddr::V4(v4) => Some(v4.to_string()),
                                _ => None,
                            })
                    })
                    .unwrap_or_else(|| info.get_hostname().trim_end_matches('.').to_string());

                if host.is_empty() || port == 0 {
                    continue;
                }

                if seen.insert((host.clone(), port)) {
                    let raw_name = info
                        .get_fullname()
                        .split('.')
                        .next()
                        .unwrap_or("AtrisStream TV")
                        .trim();
                    let name = info
                        .get_property_val_str("deviceName")
                        .filter(|s| !s.is_empty())
                        .unwrap_or(raw_name)
                        .to_string();
                    let version = info
                        .get_property_val_str("version")
                        .unwrap_or("0.1.0")
                        .to_string();
                    let platform = info
                        .get_property_val_str("platform")
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(String::from);

                    devices.push(DiscoveredDevice {
                        name,
                        host,
                        port,
                        version,
                        platform,
                    });
                }
            }
            Ok(_) => {}
            Err(flume_err) => {
                let _ = flume_err;
                // recv_timeout elapsed; continue until deadline
            }
        }
    }

    let _ = daemon.stop_browse(SERVICE_TYPE);
    let _ = daemon.shutdown();
    devices
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PairRequest<'a> {
    pin: &'a str,
    device_name: &'a str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct PairResponse {
    token: String,
    #[serde(default)]
    device_name: Option<String>,
    #[serde(default)]
    platform: Option<String>,
}

#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase")]
struct RemoteInfoProbe {
    #[serde(default)]
    platform: Option<String>,
    #[serde(default)]
    version_code: u64,
    #[serde(default)]
    package_id: Option<String>,
}

fn infer_platform_from_probe(probe: &RemoteInfoProbe) -> Option<String> {
    if let Some(p) = probe
        .platform
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(p.to_string());
    }
    if let Some(pkg) = probe
        .package_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let lower = pkg.to_ascii_lowercase();
        if lower.contains(".mobile") {
            return Some("android".to_string());
        }
        if lower.contains("atrisstream") {
            return Some("android_tv".to_string());
        }
    }
    if probe.version_code > 0 {
        return Some("android_tv".to_string());
    }
    None
}

fn fallback_device_name(host: &str, platform: Option<&str>) -> String {
    match platform.map(|s| s.to_ascii_lowercase()).as_deref() {
        Some("android" | "mobile" | "ios") => format!("Mobile ({host})"),
        Some("windows" | "macos" | "linux" | "desktop") => format!("Desktop ({host})"),
        _ => format!("Android TV ({host})"),
    }
}

#[derive(Deserialize)]
struct ApiErrorResponse {
    error: Option<String>,
}

pub async fn pair_tv_device(
    host: &str,
    port: u16,
    pin: &str,
    desktop_name: &str,
) -> Result<PairedDevice, String> {
    let client = build_http_client()?;
    let url = format!("http://{host}:{port}/api/v1/pair");
    let body = PairRequest {
        pin: pin.trim(),
        device_name: desktop_name,
    };

    let resp = client
        .post(&url)
        .json(&body)
        .send()
        .await
        .map_err(|e| format!("Failed to reach TV at {host}:{port}: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let msg = resp
            .json::<ApiErrorResponse>()
            .await
            .ok()
            .and_then(|e| e.error)
            .unwrap_or_else(|| format!("Pairing failed with HTTP {status}"));
        return Err(msg);
    }

    let parsed: PairResponse = resp
        .json()
        .await
        .map_err(|e| format!("Invalid pairing response from device: {e}"))?;

    let mut platform = parsed
        .platform
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    if platform.is_none() {
        let info_url = format!("http://{host}:{port}/api/v1/info");
        if let Ok(info_resp) = client.get(&info_url).send().await {
            if info_resp.status().is_success() {
                if let Ok(probe) = info_resp.json::<RemoteInfoProbe>().await {
                    platform = infer_platform_from_probe(&probe);
                }
            }
        }
    }

    let name = parsed
        .device_name
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| fallback_device_name(host, platform.as_deref()));

    Ok(PairedDevice {
        id: Uuid::new_v4().to_string(),
        name,
        host: host.to_string(),
        port,
        token: parsed.token,
        last_synced_at: None,
        platform,
    })
}

pub async fn sync_with_device(
    storage: &AtrisStorage,
    device: &PairedDevice,
) -> Result<SyncSummary, String> {
    let local_payload = storage
        .export_sync_payload()
        .map_err(|e| format!("Failed to export local sync payload: {e}"))?;

    let client = build_http_client()?;
    let url = format!("http://{}:{}/api/v1/sync", device.host, device.port);

    let resp = client
        .post(&url)
        .header("X-Atris-Token", &device.token)
        .json(&local_payload)
        .send()
        .await
        .map_err(|e| format!("Failed to sync with TV: {e}"))?;

    let status = resp.status();
    if !status.is_success() {
        let body = resp.text().await.unwrap_or_default();
        let trimmed = body.trim();
        let remote_msg = serde_json::from_str::<ApiErrorResponse>(trimmed)
            .ok()
            .and_then(|e| e.error)
            .filter(|s| !s.trim().is_empty())
            .or_else(|| (!trimmed.is_empty()).then(|| trimmed.to_string()));
        return Err(match remote_msg {
            Some(msg) => format!(
                "Sync failed ({} - HTTP {}): {}",
                device.name,
                status.as_u16(),
                msg
            ),
            None => format!("Sync failed ({} - HTTP {})", device.name, status.as_u16()),
        });
    }

    let body = resp
        .bytes()
        .await
        .map_err(|e| format!("Invalid sync payload from {}: {e}", device.name))?;
    let remote_payload = parse_sync_payload(&body).map_err(|e| {
        format!(
            "Invalid sync payload from {} ({:?}, line {}, column {})",
            device.name,
            e.classify(),
            e.line(),
            e.column()
        )
    })?;

    let summary = storage
        .merge_sync_payload(&remote_payload)
        .map_err(|e| format!("Failed to merge TV sync payload: {e}"))?;

    let mut updated_device = device.clone();
    updated_device.last_synced_at = Some(now_millis());
    storage
        .upsert_paired_device(&updated_device)
        .map_err(|e| format!("Failed to update paired device timestamp: {e}"))?;

    Ok(summary)
}

#[derive(Serialize)]
struct AddUrlRequest<'a> {
    url: &'a str,
}

pub async fn send_source_url_to_tv(host: &str, port: u16, url: &str) -> Result<String, String> {
    let client = build_http_client()?;
    let endpoint = format!("http://{host}:{port}/add");
    let resp = client
        .post(&endpoint)
        .json(&AddUrlRequest { url: url.trim() })
        .send()
        .await
        .map_err(|e| format!("Failed to send URL to TV: {e}"))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(if text.trim().is_empty() {
            format!("TV returned HTTP {status}")
        } else {
            text
        });
    }

    Ok(if text.trim().is_empty() {
        "OK".to_string()
    } else {
        text
    })
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct TvInfoResponse {
    pub app: String,
    pub version: String,
    #[serde(default)]
    pub device_name: String,
    #[serde(default)]
    pub protocol: u32,
    #[serde(default)]
    pub version_code: u64,
    #[serde(default)]
    pub package_id: Option<String>,
    #[serde(default)]
    pub signing_cert_sha256: Option<String>,
}

pub async fn fetch_tv_info(device: &PairedDevice) -> Result<TvInfoResponse, String> {
    let client = build_http_client()?;
    let url = format!("http://{}:{}/api/v1/info", device.host, device.port);
    let resp = client
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("Failed to reach TV ({}) at {}:{}: {e}", device.name, device.host, device.port))?;

    let status = resp.status();
    if !status.is_success() {
        let msg = resp
            .json::<ApiErrorResponse>()
            .await
            .ok()
            .and_then(|e| e.error)
            .unwrap_or_else(|| format!("TV info check failed with HTTP {status}"));
        return Err(msg);
    }

    resp.json::<TvInfoResponse>()
        .await
        .map_err(|e| format!("Invalid /api/v1/info payload from TV ({}): {e}", device.name))
}

pub async fn push_apk_update_to_tv(
    device: &PairedDevice,
    apk_path: &std::path::Path,
    version: &str,
    version_code: Option<u64>,
    sha256: &str,
) -> Result<String, String> {
    let apk_bytes = tokio::fs::read(apk_path)
        .await
        .map_err(|e| format!("Failed to read APK file {}: {e}", apk_path.display()))?;

    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(120))
        .build()
        .map_err(|e| format!("Failed to create HTTP client: {e}"))?;

    let url = format!("http://{}:{}/api/v1/update/apk", device.host, device.port);
    let mut req = client
        .post(&url)
        .header("X-Atris-Token", &device.token)
        .header("X-Atris-Version", version.trim())
        .header("Content-Type", "application/vnd.android.package-archive");

    if let Some(vc) = version_code {
        req = req.header("X-Atris-Version-Code", vc.to_string());
    }
    if !sha256.trim().is_empty() {
        req = req.header("X-Atris-Sha256", sha256.trim());
    }

    let resp = req
        .body(apk_bytes)
        .send()
        .await
        .map_err(|e| format!("Failed to send APK update to TV ({}): {e}", device.name))?;

    let status = resp.status();
    let text = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        if let Ok(err_body) = serde_json::from_str::<ApiErrorResponse>(&text) {
            if let Some(msg) = err_body.error {
                return Err(if status == reqwest::StatusCode::CONFLICT {
                    format!("TV update conflict (HTTP 409): {msg}")
                } else {
                    msg
                });
            }
        }
        return Err(if text.trim().is_empty() {
            if status == reqwest::StatusCode::CONFLICT {
                "TV rejected APK update due to package/signing conflict (HTTP 409).".to_string()
            } else {
                format!("TV rejected APK update with HTTP {status}")
            }
        } else {
            text
        });
    }

    Ok(if text.trim().is_empty() {
        format!("APK v{version} sent to {}", device.name)
    } else {
        text
    })
}

fn parse_sync_payload(bytes: &[u8]) -> Result<SyncPayload, serde_json::Error> {
    let original = match serde_json::from_slice(bytes) {
        Ok(payload) => return Ok(payload),
        Err(err) if err.is_data() => err,
        Err(err) => return Err(err),
    };

    // Older TVs emit unused aliases as null. Serde treats these as duplicate fields.
    // Keep conflicting non-null values invalid, and never strip type/title from watch data.
    let mut value: serde_json::Value = serde_json::from_slice(bytes)?;
    let mut changed = false;
    for (collection, title) in [
        ("canonicalMedia", "primaryTitle"),
        ("mediaSourceLinks", "sourceTitle"),
    ] {
        let Some(items) = value.get_mut(collection).and_then(|v| v.as_array_mut()) else {
            continue;
        };
        for item in items.iter_mut().filter_map(|v| v.as_object_mut()) {
            for (field, alias) in [("mediaType", "type"), (title, "title")] {
                if item.contains_key(field) && item.get(alias).is_some_and(|v| v.is_null()) {
                    item.remove(alias);
                    changed = true;
                }
            }
        }
    }
    if !changed {
        return Err(original);
    }
    serde_json::from_value(value)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tv_info_response_deserializes_legacy_and_extended_payloads() {
        let legacy_json = r#"{
            "app": "AtrisStream",
            "version": "0.1.6",
            "deviceName": "Living Room TV",
            "protocol": 1,
            "versionCode": 8
        }"#;
        let legacy: TvInfoResponse =
            serde_json::from_str(legacy_json).expect("legacy v0.1.6 /api/v1/info should parse");
        assert_eq!(legacy.version, "0.1.6");
        assert_eq!(legacy.version_code, 8);
        assert_eq!(legacy.package_id, None);
        assert_eq!(legacy.signing_cert_sha256, None);

        let extended_json = r#"{
            "app": "AtrisStream",
            "version": "0.1.7",
            "deviceName": "Living Room TV",
            "protocol": 1,
            "versionCode": 107900,
            "packageId": "com.atrishub.atrisstream",
            "signingCertSha256": "daa29c07470f2f45dd343c648604376301faf0f01d2265d9fc8d1b1c7b7de5d6"
        }"#;
        let extended: TvInfoResponse =
            serde_json::from_str(extended_json).expect("extended /api/v1/info should parse");
        assert_eq!(extended.version, "0.1.7");
        assert_eq!(extended.version_code, 107900);
        assert_eq!(
            extended.package_id.as_deref(),
            Some("com.atrishub.atrisstream")
        );
        assert_eq!(
            extended.signing_cert_sha256.as_deref(),
            Some("daa29c07470f2f45dd343c648604376301faf0f01d2265d9fc8d1b1c7b7de5d6")
        );
    }

    #[test]
    fn sync_payload_parses_legacy_null_aliases_in_both_arrays_and_preserves_other_records() {
        let json = r#"{
            "sources": [
                {
                    "id": "src-1",
                    "name": "Example Source",
                    "version": "1.0.0",
                    "driverType": "JS_PLUGIN",
                    "isBuiltIn": false,
                    "baseUrl": "https://example.com",
                    "supportedTypes": ["ANIME"],
                    "enabled": true,
                    "repoUrl": null,
                    "addedAt": 0
                }
            ],
            "canonicalMedia": [
                {
                    "canonicalId": "canon-1",
                    "mediaType": "ANIME",
                    "type": null,
                    "primaryTitle": "Frieren",
                    "title": null,
                    "altTitles": ["Sousou no Frieren"],
                    "updatedAt": 1700000000
                }
            ],
            "mediaSourceLinks": [
                {
                    "sourceId": "src-1",
                    "mediaId": "m-1",
                    "canonicalId": "canon-1",
                    "mediaType": "ANIME",
                    "type": null,
                    "sourceTitle": "Frieren (Sub)",
                    "title": null,
                    "matchKind": "exact",
                    "episodeOffset": 0,
                    "linkedAt": 1700000001
                }
            ]
        }"#;

        let payload = parse_sync_payload(json.as_bytes())
            .expect("legacy null type/title aliases alongside primary keys should parse");

        assert_eq!(payload.sources.len(), 1);
        assert_eq!(payload.sources[0].id, "src-1");

        assert_eq!(payload.canonical_media.len(), 1);
        assert_eq!(payload.canonical_media[0].canonical_id, "canon-1");
        assert_eq!(
            payload.canonical_media[0].media_type,
            atris_core::MediaType::ANIME
        );
        assert_eq!(payload.canonical_media[0].primary_title, "Frieren");

        assert_eq!(payload.media_source_links.len(), 1);
        assert_eq!(payload.media_source_links[0].source_id, "src-1");
        assert_eq!(
            payload.media_source_links[0].media_type,
            atris_core::MediaType::ANIME
        );
        assert_eq!(payload.media_source_links[0].source_title, "Frieren (Sub)");
    }

    #[test]
    fn sync_payload_rejects_invalid_data_and_non_null_or_unpaired_aliases() {
        let non_null_conflicting_alias = r#"{
            "canonicalMedia": [
                {
                    "canonicalId": "canon-1",
                    "mediaType": "ANIME",
                    "type": "MOVIE",
                    "primaryTitle": "Frieren"
                }
            ]
        }"#;
        assert!(parse_sync_payload(non_null_conflicting_alias.as_bytes()).is_err());

        let null_type_without_media_type = r#"{
            "canonicalMedia": [
                {
                    "canonicalId": "canon-1",
                    "type": null,
                    "primaryTitle": "Frieren"
                }
            ]
        }"#;
        assert!(parse_sync_payload(null_type_without_media_type.as_bytes()).is_err());

        let null_media_type_with_null_alias = r#"{
            "canonicalMedia": [
                {
                    "canonicalId": "canon-1",
                    "mediaType": null,
                    "type": null,
                    "primaryTitle": "Frieren"
                }
            ]
        }"#;
        assert!(parse_sync_payload(null_media_type_with_null_alias.as_bytes()).is_err());

        let null_title_without_source_title = r#"{
            "mediaSourceLinks": [
                {
                    "sourceId": "src-1",
                    "mediaId": "m-1",
                    "canonicalId": "canon-1",
                    "mediaType": "ANIME",
                    "title": null
                }
            ]
        }"#;
        assert!(parse_sync_payload(null_title_without_source_title.as_bytes()).is_err());

        let malformed_json = r#"{"canonicalMedia": [{"canonicalId": "#;
        assert!(parse_sync_payload(malformed_json.as_bytes()).is_err());
    }
}
