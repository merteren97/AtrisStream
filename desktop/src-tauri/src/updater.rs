use atris_storage::AtrisStorage;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    cmp::Ordering,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};
use tauri::{AppHandle, Emitter, Manager};
use tokio::io::{AsyncReadExt, AsyncWriteExt};

const MANIFEST_URL: &str =
    "https://github.com/merteren97/AtrisStream/releases/latest/download/update-manifest.json";
const GITHUB_LATEST_API_URL: &str =
    "https://api.github.com/repos/merteren97/AtrisStream/releases/latest";

pub const UPDATE_PROGRESS_EVENT: &str = "app-update-progress";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAsset {
    pub file_name: String,
    pub url: String,
    #[serde(default)]
    pub sha256: String,
    #[serde(default)]
    pub size: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub version_code: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub signing_cert_sha256: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManifestAssets {
    #[serde(default)]
    pub android_tv: Option<UpdateAsset>,
    #[serde(default)]
    pub android_mobile_apk: Option<UpdateAsset>,
    #[serde(default)]
    pub android_mobile_aab: Option<UpdateAsset>,
    #[serde(default)]
    pub ios_unsigned_ipa: Option<UpdateAsset>,
    #[serde(default)]
    pub windows_x64_nsis: Option<UpdateAsset>,
    #[serde(default)]
    pub windows_x64_msi: Option<UpdateAsset>,
    #[serde(default)]
    pub macos_arm64: Option<UpdateAsset>,
    #[serde(default)]
    pub macos_x64: Option<UpdateAsset>,
    #[serde(default)]
    pub linux_x64_app_image: Option<UpdateAsset>,
    #[serde(default)]
    pub linux_x64_deb: Option<UpdateAsset>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct UpdateManifest {
    pub schema_version: u32,
    pub version: String,
    pub tag: String,
    #[serde(default)]
    pub published_at: String,
    #[serde(default)]
    pub release_notes: String,
    #[serde(default)]
    pub release_url: String,
    pub assets: UpdateManifestAssets,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCheckResult {
    pub current_version: String,
    pub latest_version: String,
    pub tag: String,
    pub update_available: bool,
    pub published_at: String,
    pub release_notes: String,
    pub release_url: String,
    pub desktop_asset: Option<UpdateAsset>,
    pub android_tv_asset: Option<UpdateAsset>,
    pub mobile_asset: Option<UpdateAsset>,
    pub altstore_source_url: Option<String>,
    pub source: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateProgressEvent {
    pub stage: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: Option<f64>,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallOutcome {
    pub installer_launched: bool,
    pub file_path: String,
    pub sha256_verified: bool,
    pub message: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum PreId {
    Numeric(u64),
    AlphaNum(String),
}

impl Ord for PreId {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self, other) {
            (PreId::Numeric(a), PreId::Numeric(b)) => a.cmp(b),
            (PreId::Numeric(_), PreId::AlphaNum(_)) => Ordering::Less,
            (PreId::AlphaNum(_), PreId::Numeric(_)) => Ordering::Greater,
            (PreId::AlphaNum(a), PreId::AlphaNum(b)) => a.cmp(b),
        }
    }
}

impl PartialOrd for PreId {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SemVer {
    pub major: u64,
    pub minor: u64,
    pub patch: u64,
    pub pre: Vec<PreId>,
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        match (self.major, self.minor, self.patch).cmp(&(other.major, other.minor, other.patch)) {
            Ordering::Equal => {}
            ord => return ord,
        }

        match (self.pre.is_empty(), other.pre.is_empty()) {
            (true, true) => Ordering::Equal,
            (true, false) => Ordering::Greater,
            (false, true) => Ordering::Less,
            (false, false) => {
                for (a, b) in self.pre.iter().zip(other.pre.iter()) {
                    match a.cmp(b) {
                        Ordering::Equal => continue,
                        ord => return ord,
                    }
                }
                self.pre.len().cmp(&other.pre.len())
            }
        }
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

/// Parses a SemVer string with optional leading `v`/`V`, optional `-prerelease`, and optional `+build`.
pub fn parse_semver(input: &str) -> Result<SemVer, String> {
    let trimmed = input.trim();
    let no_v = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);

    let without_build = no_v.split('+').next().unwrap_or(no_v);
    let (core, pre_str) = match without_build.split_once('-') {
        Some((c, p)) => {
            if p.is_empty() {
                return Err(format!("Empty prerelease tag in version '{input}'"));
            }
            (c, Some(p))
        }
        None => (without_build, None),
    };

    let parts: Vec<&str> = core.split('.').collect();
    if parts.len() != 3 {
        return Err(format!(
            "Invalid SemVer '{input}': expected major.minor.patch"
        ));
    }

    let major = parts[0]
        .parse::<u64>()
        .map_err(|_| format!("Invalid major version in '{input}'"))?;
    let minor = parts[1]
        .parse::<u64>()
        .map_err(|_| format!("Invalid minor version in '{input}'"))?;
    let patch = parts[2]
        .parse::<u64>()
        .map_err(|_| format!("Invalid patch version in '{input}'"))?;

    let mut pre = Vec::new();
    if let Some(p) = pre_str {
        for seg in p.split('.') {
            if seg.is_empty() {
                return Err(format!("Empty prerelease segment in '{input}'"));
            }
            if seg.bytes().all(|b| b.is_ascii_digit()) {
                let num = seg
                    .parse::<u64>()
                    .map_err(|_| format!("Invalid numeric prerelease '{seg}' in '{input}'"))?;
                pre.push(PreId::Numeric(num));
            } else {
                pre.push(PreId::AlphaNum(seg.to_string()));
            }
        }
    }

    Ok(SemVer {
        major,
        minor,
        patch,
        pre,
    })
}

/// Returns true when `candidate` is strictly newer than `current` according to SemVer 2.0.0.
pub fn is_newer_version(candidate: &str, current: &str) -> Result<bool, String> {
    let cand = parse_semver(candidate)?;
    let curr = parse_semver(current)?;
    Ok(cand > curr)
}

#[derive(Debug, Deserialize)]
struct GitHubReleaseDto {
    tag_name: String,
    #[serde(default)]
    body: Option<String>,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAssetDto>,
}

#[derive(Debug, Deserialize)]
struct GitHubAssetDto {
    name: String,
    browser_download_url: String,
    #[serde(default)]
    size: u64,
    #[serde(default)]
    digest: Option<String>,
}

fn build_client(current_version: &str, timeout: Duration) -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .user_agent(format!("AtrisStream-Desktop/{current_version}"))
        .connect_timeout(Duration::from_secs(8))
        .timeout(timeout)
        .build()
        .map_err(|e| format!("Failed to initialize HTTP client: {e}"))
}

pub fn parse_manifest_json(json_str: &str) -> Result<UpdateManifest, String> {
    serde_json::from_str::<UpdateManifest>(json_str)
        .map_err(|e| format!("Invalid update-manifest.json: {e}"))
}

pub fn parse_github_release_fallback(json_str: &str) -> Result<UpdateManifest, String> {
    let dto: GitHubReleaseDto = serde_json::from_str(json_str)
        .map_err(|e| format!("Invalid GitHub Release API payload: {e}"))?;

    let tag = dto.tag_name.trim().to_string();
    let version = tag.strip_prefix('v').unwrap_or(&tag).to_string();
    let mut assets = UpdateManifestAssets::default();

    for gh_asset in dto.assets {
        let lower = gh_asset.name.to_ascii_lowercase();
        let sha256 = gh_asset
            .digest
            .as_deref()
            .and_then(|d| d.strip_prefix("sha256:"))
            .unwrap_or("")
            .trim()
            .to_ascii_lowercase();

        let item = UpdateAsset {
            file_name: gh_asset.name.clone(),
            url: gh_asset.browser_download_url,
            sha256,
            size: gh_asset.size,
            version_code: None,
            signing_cert_sha256: None,
        };

        if lower.ends_with(".apk") {
            if lower.contains("androidmobile")
                || lower.contains("android-mobile")
                || lower.contains("android_mobile")
            {
                assets.android_mobile_apk = Some(item);
            } else {
                assets.android_tv = Some(item);
            }
        } else if lower.ends_with(".aab") {
            assets.android_mobile_aab = Some(item);
        } else if lower.ends_with(".ipa") {
            assets.ios_unsigned_ipa = Some(item);
        } else if lower.ends_with(".exe") {
            assets.windows_x64_nsis = Some(item);
        } else if lower.ends_with(".msi") {
            assets.windows_x64_msi = Some(item);
        } else if lower.ends_with(".dmg") {
            if lower.contains("aarch64") || lower.contains("arm64") {
                assets.macos_arm64 = Some(item);
            } else {
                assets.macos_x64 = Some(item);
            }
        } else if lower.ends_with(".appimage") {
            assets.linux_x64_app_image = Some(item);
        } else if lower.ends_with(".deb") {
            assets.linux_x64_deb = Some(item);
        }
    }

    Ok(UpdateManifest {
        schema_version: 1,
        version,
        tag,
        published_at: dto.published_at.unwrap_or_default(),
        release_notes: dto.body.unwrap_or_default(),
        release_url: dto.html_url.unwrap_or_default(),
        assets,
    })
}

pub fn select_desktop_asset_for(
    assets: &UpdateManifestAssets,
    os: &str,
    arch: &str,
) -> Option<UpdateAsset> {
    match os {
        "windows" => assets
            .windows_x64_nsis
            .clone()
            .or_else(|| assets.windows_x64_msi.clone()),
        "macos" => {
            if arch == "aarch64" {
                assets
                    .macos_arm64
                    .clone()
                    .or_else(|| assets.macos_x64.clone())
            } else {
                assets
                    .macos_x64
                    .clone()
                    .or_else(|| assets.macos_arm64.clone())
            }
        }
        "linux" => assets
            .linux_x64_app_image
            .clone()
            .or_else(|| assets.linux_x64_deb.clone()),
        _ => None,
    }
}

pub fn select_mobile_asset_for(
    assets: &UpdateManifestAssets,
    os: &str,
) -> Option<UpdateAsset> {
    match os {
        "android" => assets.android_mobile_apk.clone(),
        "ios" => assets.ios_unsigned_ipa.clone(),
        _ => None,
    }
}

pub fn build_altstore_source_url(tag: &str, ios_ipa: Option<&UpdateAsset>) -> Option<String> {
    let trimmed_tag = tag.trim();
    if ios_ipa.is_some() && !trimmed_tag.is_empty() {
        Some(format!(
            "https://github.com/merteren97/AtrisStream/releases/download/{trimmed_tag}/altstore-source.json"
        ))
    } else {
        None
    }
}

pub async fn check_for_updates(current_version: &str) -> Result<UpdateCheckResult, String> {
    let client = build_client(current_version, Duration::from_secs(15))?;

    let (manifest, source) = match client.get(MANIFEST_URL).send().await {
        Ok(resp) if resp.status().is_success() => {
            let text = resp
                .text()
                .await
                .map_err(|e| format!("Failed to read update-manifest.json: {e}"))?;
            match parse_manifest_json(&text) {
                Ok(m) => (m, "manifest".to_string()),
                Err(_) => fetch_github_fallback(&client).await?,
            }
        }
        _ => fetch_github_fallback(&client).await?,
    };

    let update_available = is_newer_version(&manifest.version, current_version).unwrap_or(false);
    let desktop_asset = select_desktop_asset_for(
        &manifest.assets,
        std::env::consts::OS,
        std::env::consts::ARCH,
    );
    let mobile_asset = select_mobile_asset_for(&manifest.assets, std::env::consts::OS);
    let altstore_source_url =
        build_altstore_source_url(&manifest.tag, manifest.assets.ios_unsigned_ipa.as_ref());

    Ok(UpdateCheckResult {
        current_version: current_version.to_string(),
        latest_version: manifest.version,
        tag: manifest.tag,
        update_available,
        published_at: manifest.published_at,
        release_notes: manifest.release_notes,
        release_url: manifest.release_url,
        desktop_asset,
        android_tv_asset: manifest.assets.android_tv,
        mobile_asset,
        altstore_source_url,
        source,
    })
}

async fn fetch_github_fallback(client: &reqwest::Client) -> Result<(UpdateManifest, String), String> {
    let resp = client
        .get(GITHUB_LATEST_API_URL)
        .header("Accept", "application/vnd.github+json")
        .send()
        .await
        .map_err(|e| format!("Failed to check GitHub releases: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "GitHub Releases API returned HTTP {}",
            resp.status()
        ));
    }

    let text = resp
        .text()
        .await
        .map_err(|e| format!("Failed to read GitHub Releases API response: {e}"))?;
    let manifest = parse_github_release_fallback(&text)?;
    Ok((manifest, "github_api".to_string()))
}

fn sanitize_file_name(name: &str) -> String {
    let base = Path::new(name)
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("AtrisStream-Update.bin");
    let cleaned: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    if cleaned.is_empty() {
        "AtrisStream-Update.bin".to_string()
    } else {
        cleaned
    }
}

pub fn validate_download_url(raw_url: &str) -> Result<reqwest::Url, String> {
    let parsed = reqwest::Url::parse(raw_url.trim())
        .map_err(|e| format!("Invalid update download URL: {e}"))?;
    if parsed.scheme() != "https" {
        return Err(format!(
            "Refusing insecure update download URL scheme '{}': HTTPS is required",
            parsed.scheme()
        ));
    }
    let host = parsed
        .host_str()
        .unwrap_or("")
        .to_ascii_lowercase();
    let allowed = host == "github.com"
        || host == "objects.githubusercontent.com"
        || host == "release-assets.githubusercontent.com"
        || host.ends_with(".githubusercontent.com");
    if !allowed {
        return Err(format!(
            "Refusing update download from untrusted host '{host}'"
        ));
    }
    Ok(parsed)
}

pub fn compute_sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    hex::encode(hasher.finalize())
}

pub fn verify_sha256_hex(actual_hex: &str, expected_hex: &str) -> Result<(), String> {
    let expected = expected_hex.trim().to_ascii_lowercase();
    if expected.is_empty() {
        return Ok(());
    }
    let actual = actual_hex.trim().to_ascii_lowercase();
    if actual != expected {
        return Err(format!(
            "SHA-256 verification failed: expected {expected}, got {actual}"
        ));
    }
    Ok(())
}

pub fn verify_required_sha256_hex(actual_hex: &str, expected_hex: &str) -> Result<(), String> {
    if expected_hex.trim().is_empty() {
        return Err("SHA-256 verification failed: expected checksum is missing".to_string());
    }
    verify_sha256_hex(actual_hex, expected_hex)
}

async fn file_sha256_hex(path: &Path) -> Result<String, String> {
    let mut file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("Failed to open file for SHA-256 check: {e}"))?;
    let mut hasher = Sha256::new();
    // Heap-allocate the read buffer so the async state machine stays tiny and
    // never triggers STATUS_STACK_OVERFLOW (0xc00000fd) on Windows MSVC UI/worker stacks.
    let mut buf = vec![0u8; 65536];
    loop {
        let n = file
            .read(&mut buf)
            .await
            .map_err(|e| format!("Failed to read file for SHA-256 check: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hex::encode(hasher.finalize()))
}

fn emit_progress(
    app_handle: &AppHandle,
    target: &str,
    stage: &str,
    downloaded_bytes: u64,
    total_bytes: Option<u64>,
    message: impl Into<String>,
) {
    let percent = total_bytes
        .filter(|&t| t > 0)
        .map(|t| ((downloaded_bytes as f64 / t as f64) * 100.0).min(100.0));
    let _ = app_handle.emit(
        UPDATE_PROGRESS_EVENT,
        UpdateProgressEvent {
            stage: stage.to_string(),
            downloaded_bytes,
            total_bytes,
            percent,
            message: message.into(),
            target: Some(target.to_string()),
        },
    );
}

async fn download_and_verify_asset(
    app_handle: &AppHandle,
    asset: &UpdateAsset,
    current_version: &str,
    target: &str,
) -> Result<(PathBuf, bool, String), String> {
    let validated_url = validate_download_url(&asset.url)?;
    if asset.sha256.trim().is_empty() {
        return Err("SHA-256 verification failed: expected checksum is missing".to_string());
    }
    let cache_dir = app_handle
        .path()
        .app_cache_dir()
        .map_err(|e| format!("Failed to resolve app cache directory: {e}"))?;
    let updates_dir = cache_dir.join("updates");
    tokio::fs::create_dir_all(&updates_dir)
        .await
        .map_err(|e| format!("Failed to create updates cache directory: {e}"))?;

    let safe_name = sanitize_file_name(&asset.file_name);
    let dest_path = updates_dir.join(&safe_name);

    // Reuse cached file if it already exists and passes required SHA-256 verification.
    if dest_path.exists() {
        if let Ok(existing_sha) = Box::pin(file_sha256_hex(&dest_path)).await {
            if verify_required_sha256_hex(&existing_sha, &asset.sha256).is_ok() {
                return Ok((dest_path, true, existing_sha));
            }
        }
    }

    let part_path = updates_dir.join(format!("{safe_name}.part"));
    let _ = tokio::fs::remove_file(&part_path).await;

    let client = build_client(current_version, Duration::from_secs(600))?;
    let mut resp = client
        .get(validated_url)
        .send()
        .await
        .map_err(|e| format!("Failed to download update asset: {e}"))?;

    if !resp.status().is_success() {
        return Err(format!(
            "Update download failed with HTTP {}",
            resp.status()
        ));
    }

    let total_bytes = resp
        .content_length()
        .or_else(|| (asset.size > 0).then_some(asset.size));

    let mut file = tokio::fs::File::create(&part_path)
        .await
        .map_err(|e| format!("Failed to create temporary update file: {e}"))?;

    let mut hasher = Sha256::new();
    let mut downloaded: u64 = 0;
    let mut last_emit = Instant::now()
        .checked_sub(Duration::from_secs(1))
        .unwrap_or_else(Instant::now);

    emit_progress(
        app_handle,
        target,
        "downloading",
        0,
        total_bytes,
        format!("Downloading {safe_name}..."),
    );

    while let Some(chunk) = resp
        .chunk()
        .await
        .map_err(|e| format!("Download stream interrupted: {e}"))?
    {
        if let Err(e) = file.write_all(&chunk).await {
            let _ = tokio::fs::remove_file(&part_path).await;
            return Err(format!("Failed to write update file: {e}"));
        }
        hasher.update(&chunk);
        downloaded = downloaded.saturating_add(chunk.len() as u64);

        if last_emit.elapsed() >= Duration::from_millis(120) {
            emit_progress(
                app_handle,
                target,
                "downloading",
                downloaded,
                total_bytes,
                format!("Downloading {safe_name}..."),
            );
            last_emit = Instant::now();
        }
    }

    file.flush()
        .await
        .map_err(|e| format!("Failed to flush update file: {e}"))?;
    drop(file);

    emit_progress(
        app_handle,
        target,
        "verifying",
        downloaded,
        total_bytes,
        "Verifying SHA-256 checksum...",
    );

    let computed_sha = hex::encode(hasher.finalize());
    if let Err(err) = verify_required_sha256_hex(&computed_sha, &asset.sha256) {
        let _ = tokio::fs::remove_file(&part_path).await;
        emit_progress(app_handle, target, "error", downloaded, total_bytes, err.clone());
        return Err(err);
    }

    if dest_path.exists() {
        let _ = tokio::fs::remove_file(&dest_path).await;
    }
    tokio::fs::rename(&part_path, &dest_path)
        .await
        .map_err(|e| format!("Failed to finalize downloaded update file: {e}"))?;

    Ok((dest_path, true, computed_sha))
}

pub async fn download_and_install_update(
    app_handle: AppHandle,
    asset: UpdateAsset,
    target_version: String,
) -> Result<UpdateInstallOutcome, String> {
    let current_version = app_handle.package_info().version.to_string();
    let (dest_path, sha256_verified, _) =
        Box::pin(download_and_verify_asset(&app_handle, &asset, &current_version, "desktop"))
            .await?;

    emit_progress(
        &app_handle,
        "desktop",
        "installing",
        asset.size,
        Some(asset.size),
        format!("Installing v{target_version} automatically..."),
    );

    let launched = launch_installer(&dest_path)?;

    emit_progress(
        &app_handle,
        "desktop",
        "done",
        asset.size,
        Some(asset.size),
        "Silent update scheduled, restarting...",
    );

    if launched {
        let handle = app_handle.clone();
        tauri::async_runtime::spawn(async move {
            tokio::time::sleep(Duration::from_millis(450)).await;
            if let Some(state) = handle.try_state::<crate::state::AppState>() {
                let _ = state.mpv.stop();
            }
            handle.exit(0);
        });
    }

    Ok(UpdateInstallOutcome {
        installer_launched: launched,
        file_path: dest_path.to_string_lossy().to_string(),
        sha256_verified,
        message: if launched {
            "Update is installing automatically in the background and AtrisStream will relaunch when ready.".to_string()
        } else {
            "Update downloaded; open the installer to complete.".to_string()
        },
    })
}

#[cfg(target_os = "windows")]
fn ps_single_quote(s: &str) -> String {
    format!("'{}'", s.replace('\'', "''"))
}

#[cfg(target_os = "windows")]
fn build_windows_silent_updater_script(
    pid: u32,
    installer_path: &Path,
    app_exe_path: Option<&Path>,
    is_msi: bool,
) -> String {
    let installer_q = ps_single_quote(&installer_path.to_string_lossy());
    let app_exe_q = app_exe_path
        .map(|p| ps_single_quote(&p.to_string_lossy()))
        .unwrap_or_else(|| "''".to_string());

    let install_block = if is_msi {
        format!(
            "$proc = Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', {installer_q}, '/passive', '/norestart', 'REINSTALLMODE=amus') -Wait -PassThru\n\
             if (-not $proc -or $proc.ExitCode -ne 0) {{\n\
               Start-Process -FilePath 'msiexec.exe' -ArgumentList @('/i', {installer_q}) -Wait\n\
             }}"
        )
    } else {
        format!(
            "$installed = $false\n\
             try {{\n\
               $proc = Start-Process -FilePath {installer_q} -ArgumentList '/S' -Wait -PassThru -ErrorAction Stop\n\
               if ($proc -and $proc.ExitCode -eq 0) {{ $installed = $true }}\n\
             }} catch {{\n\
               try {{\n\
                 $proc = Start-Process -FilePath {installer_q} -ArgumentList '/S' -Verb RunAs -Wait -PassThru -ErrorAction Stop\n\
                 if ($proc -and $proc.ExitCode -eq 0) {{ $installed = $true }}\n\
               }} catch {{}}\n\
             }}\n\
             if (-not $installed) {{\n\
               Start-Process -FilePath {installer_q} -Wait\n\
             }}"
        )
    };

    format!(
        "$ErrorActionPreference = 'SilentlyContinue'\n\
         $targetPid = {pid}\n\
         try {{ Wait-Process -Id $targetPid -Timeout 30 -ErrorAction SilentlyContinue }} catch {{}}\n\
         Start-Sleep -Milliseconds 450\n\
         {install_block}\n\
         $appExe = {app_exe_q}\n\
         if ($appExe -and (Test-Path -LiteralPath $appExe)) {{\n\
           Start-Sleep -Milliseconds 350\n\
           Start-Process -FilePath $appExe\n\
         }}\n\
         Remove-Item -LiteralPath $PSCommandPath -Force -ErrorAction SilentlyContinue\n"
    )
}

fn launch_installer(path: &Path) -> Result<bool, String> {
    let lower = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();

    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        const DETACHED_PROCESS: u32 = 0x0000_0008;

        let is_msi = lower.ends_with(".msi");
        let pid = std::process::id();
        let current_exe = std::env::current_exe().ok();
        let script_dir = path
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(std::env::temp_dir);
        let script_path = script_dir.join(format!("atris-apply-update-{pid}.ps1"));
        let script_body =
            build_windows_silent_updater_script(pid, path, current_exe.as_deref(), is_msi);

        if std::fs::write(&script_path, script_body).is_ok() {
            let spawned = std::process::Command::new("powershell.exe")
                .args([
                    "-NoProfile",
                    "-NonInteractive",
                    "-WindowStyle",
                    "Hidden",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                ])
                .arg(&script_path)
                .creation_flags(CREATE_NO_WINDOW | DETACHED_PROCESS)
                .spawn();

            if spawned.is_ok() {
                return Ok(true);
            }
            let _ = std::fs::remove_file(&script_path);
        }

        // Fallback if PowerShell helper cannot be spawned: run silent installer directly.
        if is_msi {
            std::process::Command::new("msiexec")
                .args(["/i"])
                .arg(path)
                .args(["/passive", "/norestart", "REINSTALLMODE=amus"])
                .spawn()
                .map_err(|e| format!("Failed to launch MSI installer: {e}"))?;
        } else {
            match std::process::Command::new(path).arg("/S").spawn() {
                Ok(_) => {}
                Err(err) if err.raw_os_error() == Some(740) => {
                    use std::ffi::OsStr;
                    use std::os::windows::ffi::OsStrExt;
                    use windows_sys::Win32::UI::Shell::ShellExecuteW;
                    use windows_sys::Win32::UI::WindowsAndMessaging::SW_HIDE;

                    let op: Vec<u16> = OsStr::new("runas").encode_wide().chain(Some(0)).collect();
                    let target: Vec<u16> = path.as_os_str().encode_wide().chain(Some(0)).collect();
                    let params: Vec<u16> = OsStr::new("/S").encode_wide().chain(Some(0)).collect();
                    let res = unsafe {
                        ShellExecuteW(
                            std::ptr::null_mut(),
                            op.as_ptr(),
                            target.as_ptr(),
                            params.as_ptr(),
                            std::ptr::null(),
                            SW_HIDE,
                        )
                    };
                    if (res as isize) <= 32 {
                        return Err(format!(
                            "Failed to launch elevated installer (ShellExecuteW code {})",
                            res as isize
                        ));
                    }
                }
                Err(err) => return Err(format!("Failed to launch installer: {err}")),
            }
        }
        return Ok(true);
    }

    #[cfg(target_os = "macos")]
    {
        let _ = lower;
        std::process::Command::new("open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open DMG installer: {e}"))?;
        return Ok(false);
    }

    #[cfg(target_os = "linux")]
    {
        if lower.ends_with(".appimage") {
            use std::os::unix::fs::PermissionsExt;
            if let Ok(meta) = std::fs::metadata(path) {
                let mut perms = meta.permissions();
                perms.set_mode(0o755);
                let _ = std::fs::set_permissions(path, perms);
            }
            // If currently running from an AppImage, replace it atomically in place and relaunch!
            if let Ok(current_appimage) = std::env::var("APPIMAGE") {
                let target_path = PathBuf::from(&current_appimage);
                if let Some(parent) = target_path.parent() {
                    let staging = parent.join(".atrisstream-update.AppImage.tmp");
                    if std::fs::copy(path, &staging).is_ok() {
                        if let Ok(meta) = std::fs::metadata(&staging) {
                            let mut perms = meta.permissions();
                            perms.set_mode(0o755);
                            let _ = std::fs::set_permissions(&staging, perms);
                        }
                        if std::fs::rename(&staging, &target_path).is_ok() {
                            std::process::Command::new(&target_path)
                                .spawn()
                                .map_err(|e| format!("Failed to relaunch updated AppImage: {e}"))?;
                            return Ok(true);
                        }
                        let _ = std::fs::remove_file(&staging);
                    }
                }
            }
            std::process::Command::new(path)
                .spawn()
                .map_err(|e| format!("Failed to launch AppImage: {e}"))?;
            return Ok(true);
        }
        std::process::Command::new("xdg-open")
            .arg(path)
            .spawn()
            .map_err(|e| format!("Failed to open package installer: {e}"))?;
        return Ok(false);
    }

    #[cfg(not(any(target_os = "windows", target_os = "macos", target_os = "linux")))]
    {
        let _ = (path, lower);
        Err("Use the direct APK / AltStore download link to update on mobile devices.".to_string())
    }
}

fn tv_migration_guide(reason: &str) -> String {
    format!(
        "{reason}\n\
         1. Run \"Sync Now\" on Desktop to back up your sources, watchlist, and progress.\n\
         2. Uninstall the old AtrisStream app completely on your TV (do NOT check \"Keep app data\").\n\
         3. Install the new APK on your TV, then re-pair with the 6-digit PIN and Sync from Desktop."
    )
}

pub fn validate_tv_push_compatibility(
    tv_info: &atris_sync::TvInfoResponse,
    android_asset: &UpdateAsset,
    _target_version: &str,
) -> Result<(), String> {
    if tv_info.package_id.as_deref() == Some("com.atrishub.atrisstream.debug") {
        return Err(
            "TV is running a debug build (com.atrishub.atrisstream.debug) and cannot be updated with a release APK."
                .to_string(),
        );
    }

    let tv_ver = parse_semver(&tv_info.version)
        .map_err(|e| format!("Invalid TV version '{}': {e}", tv_info.version))?;
    let legacy_cutoff = parse_semver("0.1.6").expect("valid cutoff semver");
    if tv_ver <= legacy_cutoff {
        return Err(tv_migration_guide(&format!(
            "TV is running v{}, which used temporary CI signing keys and cannot be upgraded in place:",
            tv_info.version
        )));
    }

    if let (Some(expected_cert), Some(installed_cert)) = (
        android_asset
            .signing_cert_sha256
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
        tv_info
            .signing_cert_sha256
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty()),
    ) {
        if !expected_cert.eq_ignore_ascii_case(installed_cert) {
            return Err(tv_migration_guide(
                "TV app signing certificate does not match this release APK:",
            ));
        }
    }

    if let Some(next_vc) = android_asset.version_code {
        if next_vc < tv_info.version_code {
            return Err(format!(
                "Cannot push TV update: target versionCode ({next_vc}) is lower than installed versionCode ({}).",
                tv_info.version_code
            ));
        }
    }

    Ok(())
}

pub async fn push_android_update_to_tv(
    app_handle: AppHandle,
    storage: &AtrisStorage,
    device_id: &str,
    android_asset: UpdateAsset,
    target_version: String,
) -> Result<String, String> {
    let device = storage
        .get_paired_device(device_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Paired TV device not found".to_string())?;

    let tv_info = atris_sync::fetch_tv_info(&device).await?;
    validate_tv_push_compatibility(&tv_info, &android_asset, &target_version)?;

    let current_version = app_handle.package_info().version.to_string();
    let (apk_path, _, _) =
        Box::pin(download_and_verify_asset(&app_handle, &android_asset, &current_version, "tv"))
            .await?;

    emit_progress(
        &app_handle,
        "tv",
        "pushing_tv",
        android_asset.size,
        Some(android_asset.size),
        format!("Sending APK v{target_version} to {}...", device.name),
    );

    let effective_sha = android_asset.sha256.trim().to_ascii_lowercase();

    let result = Box::pin(atris_sync::push_apk_update_to_tv(
        &device,
        &apk_path,
        &target_version,
        android_asset.version_code,
        &effective_sha,
    ))
    .await;

    match &result {
        Ok(msg) => emit_progress(
            &app_handle,
            "tv",
            "done",
            android_asset.size,
            Some(android_asset.size),
            msg.clone(),
        ),
        Err(err) => emit_progress(
            &app_handle,
            "tv",
            "error",
            android_asset.size,
            Some(android_asset.size),
            err.clone(),
        ),
    }

    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn semver_parsing_and_ordering() {
        assert!(is_newer_version("0.2.0", "0.1.2").unwrap());
        assert!(is_newer_version("v0.2.0", "0.1.2").unwrap());
        assert!(!is_newer_version("v0.1.2", "0.1.2").unwrap());
        assert!(!is_newer_version("0.1.1", "0.1.2").unwrap());
        assert!(is_newer_version("1.0.0", "1.0.0-rc.1").unwrap());
        assert!(!is_newer_version("1.0.0-beta.2", "1.0.0").unwrap());
        assert!(is_newer_version("1.0.0-rc.1", "1.0.0-beta.9").unwrap());
        assert!(is_newer_version("1.0.0-alpha.10", "1.0.0-alpha.2").unwrap());
        assert!(parse_semver("invalid").is_err());
        assert!(parse_semver("1.0.0-").is_err());
    }

    #[test]
    fn manifest_json_parsing_and_platform_selection() {
        let raw = r#"{
          "schemaVersion": 1,
          "version": "0.2.0",
          "tag": "v0.2.0",
          "publishedAt": "2026-11-28T18:00:00Z",
          "releaseNotes": "Auto update support",
          "releaseUrl": "https://github.com/merteren97/AtrisStream/releases/tag/v0.2.0",
          "assets": {
            "androidTv": { "fileName": "AtrisStream-AndroidTV-v0.2.0.apk", "url": "https://example.com/app.apk", "sha256": "abc123", "size": 1000, "versionCode": 42 },
            "windowsX64Nsis": { "fileName": "AtrisStream_0.2.0_x64-setup.exe", "url": "https://example.com/setup.exe", "sha256": "def456", "size": 2000 },
            "windowsX64Msi": { "fileName": "AtrisStream_0.2.0_x64_en-US.msi", "url": "https://example.com/setup.msi", "sha256": "ghi789", "size": 2500 },
            "macosArm64": { "fileName": "AtrisStream_0.2.0_aarch64.dmg", "url": "https://example.com/arm.dmg", "sha256": "111", "size": 3000 },
            "linuxX64AppImage": { "fileName": "AtrisStream_0.2.0_amd64.AppImage", "url": "https://example.com/app.AppImage", "sha256": "222", "size": 4000 }
          }
        }"#;

        let manifest = parse_manifest_json(raw).expect("manifest should parse");
        assert_eq!(manifest.version, "0.2.0");
        assert_eq!(manifest.assets.android_tv.as_ref().unwrap().version_code, Some(42));

        let win = select_desktop_asset_for(&manifest.assets, "windows", "x86_64").unwrap();
        assert_eq!(win.file_name, "AtrisStream_0.2.0_x64-setup.exe");

        let mac = select_desktop_asset_for(&manifest.assets, "macos", "aarch64").unwrap();
        assert_eq!(mac.file_name, "AtrisStream_0.2.0_aarch64.dmg");

        let linux = select_desktop_asset_for(&manifest.assets, "linux", "x86_64").unwrap();
        assert_eq!(linux.file_name, "AtrisStream_0.2.0_amd64.AppImage");
    }

    #[test]
    fn github_release_fallback_parsing() {
        let raw = r#"{
          "tag_name": "v0.1.2",
          "body": "Initial release",
          "published_at": "2026-11-20T10:00:00Z",
          "html_url": "https://github.com/merteren97/AtrisStream/releases/tag/v0.1.2",
          "assets": [
            { "name": "AtrisStream-AndroidTV-v0.1.2.apk", "browser_download_url": "https://dl/tv.apk", "size": 1234, "digest": "sha256:AABBCC" },
            { "name": "AtrisStream_0.1.2_x64-setup.exe", "browser_download_url": "https://dl/win.exe", "size": 5678 }
          ]
        }"#;

        let manifest = parse_github_release_fallback(raw).expect("fallback should parse");
        assert_eq!(manifest.version, "0.1.2");
        assert_eq!(manifest.tag, "v0.1.2");
        assert_eq!(manifest.assets.android_tv.as_ref().unwrap().sha256, "aabbcc");
        assert_eq!(manifest.assets.windows_x64_nsis.as_ref().unwrap().file_name, "AtrisStream_0.1.2_x64-setup.exe");
    }

    #[test]
    fn sha256_verification() {
        let digest = compute_sha256_hex(b"atrisstream");
        assert_eq!(digest.len(), 64);
        assert!(verify_sha256_hex(&digest, &digest.to_uppercase()).is_ok());
        assert!(verify_sha256_hex(&digest, "").is_ok());
        assert!(verify_sha256_hex(&digest, "0000").is_err());
    }

    #[test]
    fn download_url_validation() {
        assert!(validate_download_url(
            "https://github.com/merteren97/AtrisStream/releases/download/v0.2.0/app.exe"
        )
        .is_ok());
        assert!(validate_download_url(
            "https://objects.githubusercontent.com/github-production-release-asset/123"
        )
        .is_ok());
        assert!(validate_download_url(
            "https://release-assets.githubusercontent.com/some-asset"
        )
        .is_ok());
        assert!(validate_download_url(
            "http://github.com/merteren97/AtrisStream/releases/download/v0.2.0/app.exe"
        )
        .is_err());
        assert!(validate_download_url("https://evil.example.com/app.exe").is_err());
        assert!(validate_download_url("https://notgithub.com/app.exe").is_err());
        assert!(validate_download_url("file:///C:/temp/app.exe").is_err());
    }

    #[tokio::test]
    async fn file_sha256_hex_uses_heap_buffer_and_keeps_future_small() {
        let path = std::env::temp_dir().join(format!(
            "atris_updater_sha_test_{}.bin",
            std::process::id()
        ));
        let payload = b"atrisstream-updater-stack-safety-check";
        tokio::fs::write(&path, payload).await.unwrap();

        let fut = file_sha256_hex(&path);
        let fut_size = std::mem::size_of_val(&fut);
        assert!(
            fut_size <= 4096,
            "file_sha256_hex future grew too large ({fut_size} bytes); keep read buffer on heap to avoid Windows 0xc00000fd stack overflow"
        );

        let actual = fut.await.expect("sha256 should succeed");
        let _ = tokio::fs::remove_file(&path).await;
        assert_eq!(actual, compute_sha256_hex(payload));
    }

    #[test]
    fn required_sha256_rejects_empty_expected() {
        let digest = compute_sha256_hex(b"atrisstream");
        assert!(verify_required_sha256_hex(&digest, "").is_err());
        assert!(verify_required_sha256_hex(&digest, &digest).is_ok());
    }

    #[test]
    fn update_asset_signing_cert_sha256_backward_compatibility() {
        let without_cert = r#"{
            "fileName": "AtrisStream-AndroidTV-v0.1.6.apk",
            "url": "https://github.com/merteren97/AtrisStream/releases/download/v0.1.6/app.apk",
            "sha256": "abc123",
            "size": 1000,
            "versionCode": 8
        }"#;
        let parsed_old: UpdateAsset = serde_json::from_str(without_cert).unwrap();
        assert_eq!(parsed_old.signing_cert_sha256, None);

        let with_cert = r#"{
            "fileName": "AtrisStream-AndroidTV-v0.1.7.apk",
            "url": "https://github.com/merteren97/AtrisStream/releases/download/v0.1.7/app.apk",
            "sha256": "def456",
            "size": 2000,
            "versionCode": 107900,
            "signingCertSha256": "daa29c07470f2f45dd343c648604376301faf0f01d2265d9fc8d1b1c7b7de5d6"
        }"#;
        let parsed_new: UpdateAsset = serde_json::from_str(with_cert).unwrap();
        assert_eq!(
            parsed_new.signing_cert_sha256.as_deref(),
            Some("daa29c07470f2f45dd343c648604376301faf0f01d2265d9fc8d1b1c7b7de5d6")
        );
    }

    #[test]
    fn tv_push_compatibility_checks() {
        let base_asset = UpdateAsset {
            file_name: "AtrisStream-AndroidTV-v0.1.7.apk".to_string(),
            url: "https://github.com/merteren97/AtrisStream/releases/download/v0.1.7/app.apk"
                .to_string(),
            sha256: "abc".to_string(),
            size: 1000,
            version_code: Some(107900),
            signing_cert_sha256: Some(
                "daa29c07470f2f45dd343c648604376301faf0f01d2265d9fc8d1b1c7b7de5d6".to_string(),
            ),
        };

        let make_info = |version: &str,
                         version_code: u64,
                         package_id: Option<&str>,
                         cert: Option<&str>| atris_sync::TvInfoResponse {
            app: "AtrisStream".to_string(),
            version: version.to_string(),
            device_name: "Living Room TV".to_string(),
            protocol: 1,
            version_code,
            package_id: package_id.map(str::to_string),
            signing_cert_sha256: cert.map(str::to_string),
        };

        // 1. Legacy v0.1.6 rejected with migration guide
        let legacy_err = validate_tv_push_compatibility(
            &make_info("0.1.6", 8, None, None),
            &base_asset,
            "0.1.7",
        )
        .unwrap_err();
        assert!(legacy_err.contains("Sync Now"));
        assert!(legacy_err.contains("Uninstall"));

        // 2. v0.1.10 (SemVer > 0.1.6) must NOT be falsely rejected as <= "0.1.6"
        let asset_0_1_11 = UpdateAsset {
            version_code: Some(110900),
            ..base_asset.clone()
        };
        assert!(validate_tv_push_compatibility(
            &make_info(
                "0.1.10",
                110900,
                Some("com.atrishub.atrisstream"),
                Some("DAA29C07470F2F45DD343C648604376301FAF0F01D2265D9FC8D1B1C7B7DE5D6"),
            ),
            &asset_0_1_11,
            "0.1.11",
        )
        .is_ok());

        // 3. .debug package rejected
        let debug_err = validate_tv_push_compatibility(
            &make_info("0.1.7", 107900, Some("com.atrishub.atrisstream.debug"), None),
            &base_asset,
            "0.1.7",
        )
        .unwrap_err();
        assert!(debug_err.contains("com.atrishub.atrisstream.debug"));

        // 4. Cert mismatch rejected with migration guide
        let cert_err = validate_tv_push_compatibility(
            &make_info(
                "0.1.7",
                107900,
                Some("com.atrishub.atrisstream"),
                Some("0000000000000000000000000000000000000000000000000000000000000000"),
            ),
            &base_asset,
            "0.1.7",
        )
        .unwrap_err();
        assert!(cert_err.contains("signing certificate"));
        assert!(cert_err.contains("Uninstall"));

        // 5. Downgrade rejected
        let downgrade_err = validate_tv_push_compatibility(
            &make_info(
                "0.1.8",
                108900,
                Some("com.atrishub.atrisstream"),
                Some("daa29c07470f2f45dd343c648604376301faf0f01d2265d9fc8d1b1c7b7de5d6"),
            ),
            &base_asset,
            "0.1.7",
        )
        .unwrap_err();
        assert!(downgrade_err.contains("lower than installed versionCode"));
    }

    #[test]
    fn mobile_assets_and_altstore_source_url_parsing() {
        let manifest_json = r#"{
          "schemaVersion": 1,
          "version": "0.3.0",
          "tag": "v0.3.0",
          "assets": {
            "androidTv": { "fileName": "AtrisStream-AndroidTV-v0.3.0.apk", "url": "https://dl/tv.apk", "sha256": "111", "size": 100 },
            "androidMobileApk": { "fileName": "AtrisStream-AndroidMobile-v0.3.0.apk", "url": "https://dl/mobile.apk", "sha256": "222", "size": 200 },
            "androidMobileAab": { "fileName": "AtrisStream-AndroidMobile-v0.3.0.aab", "url": "https://dl/mobile.aab", "sha256": "333", "size": 300 },
            "iosUnsignedIpa": { "fileName": "AtrisStream-iOS-Unsigned-v0.3.0.ipa", "url": "https://dl/app.ipa", "sha256": "444", "size": 400 }
          }
        }"#;

        let manifest = parse_manifest_json(manifest_json).expect("manifest should parse");
        assert_eq!(
            manifest.assets.android_tv.as_ref().unwrap().file_name,
            "AtrisStream-AndroidTV-v0.3.0.apk"
        );
        assert_eq!(
            manifest.assets.android_mobile_apk.as_ref().unwrap().file_name,
            "AtrisStream-AndroidMobile-v0.3.0.apk"
        );
        assert_eq!(
            manifest.assets.android_mobile_aab.as_ref().unwrap().file_name,
            "AtrisStream-AndroidMobile-v0.3.0.aab"
        );
        assert_eq!(
            manifest.assets.ios_unsigned_ipa.as_ref().unwrap().file_name,
            "AtrisStream-iOS-Unsigned-v0.3.0.ipa"
        );

        assert_eq!(
            select_mobile_asset_for(&manifest.assets, "android")
                .unwrap()
                .file_name,
            "AtrisStream-AndroidMobile-v0.3.0.apk"
        );
        assert_eq!(
            select_mobile_asset_for(&manifest.assets, "ios")
                .unwrap()
                .file_name,
            "AtrisStream-iOS-Unsigned-v0.3.0.ipa"
        );
        assert!(select_mobile_asset_for(&manifest.assets, "windows").is_none());

        assert_eq!(
            build_altstore_source_url(
                &manifest.tag,
                manifest.assets.ios_unsigned_ipa.as_ref()
            )
            .as_deref(),
            Some("https://github.com/merteren97/AtrisStream/releases/download/v0.3.0/altstore-source.json")
        );
        assert_eq!(build_altstore_source_url(&manifest.tag, None), None);

        let gh_json = r#"{
          "tag_name": "v0.3.0",
          "assets": [
            { "name": "AtrisStream-AndroidTV-v0.3.0.apk", "browser_download_url": "https://dl/tv.apk", "size": 100 },
            { "name": "AtrisStream-AndroidMobile-v0.3.0.apk", "browser_download_url": "https://dl/mobile.apk", "size": 200 },
            { "name": "AtrisStream-AndroidMobile-v0.3.0.aab", "browser_download_url": "https://dl/mobile.aab", "size": 300 },
            { "name": "AtrisStream-iOS-Unsigned-v0.3.0.ipa", "browser_download_url": "https://dl/app.ipa", "size": 400 }
          ]
        }"#;
        let gh_manifest = parse_github_release_fallback(gh_json).expect("gh fallback should parse");
        assert_eq!(
            gh_manifest.assets.android_tv.as_ref().unwrap().file_name,
            "AtrisStream-AndroidTV-v0.3.0.apk"
        );
        assert_eq!(
            gh_manifest
                .assets
                .android_mobile_apk
                .as_ref()
                .unwrap()
                .file_name,
            "AtrisStream-AndroidMobile-v0.3.0.apk"
        );
        assert_eq!(
            gh_manifest
                .assets
                .android_mobile_aab
                .as_ref()
                .unwrap()
                .file_name,
            "AtrisStream-AndroidMobile-v0.3.0.aab"
        );
        assert_eq!(
            gh_manifest
                .assets
                .ios_unsigned_ipa
                .as_ref()
                .unwrap()
                .file_name,
            "AtrisStream-iOS-Unsigned-v0.3.0.ipa"
        );
    }
}
