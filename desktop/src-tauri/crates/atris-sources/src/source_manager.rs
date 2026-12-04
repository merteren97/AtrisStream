use crate::animex::{self, AnimeXProvider};
use crate::http::HttpClient;
use crate::js_plugin::JsPluginProvider;
use crate::json_manifest::JsonManifestProvider;
use crate::movy::{self, MovyProvider};
use crate::provider::{MediaProvider, SourceError};
use crate::reanime::{self, ReAnimeProvider};
use atris_core::{
    Episode, HomeSection, InstalledSource, MediaCard, MediaDetails, MediaType, PagedResult,
    ProviderManifest, RepoCatalogSource, RepoSourceInstallState, SourceDriverType,
    SourceHealthResult, SourceRepository, SourceRepositoryView, SourceSearchResult, StreamResult,
};
use atris_storage::AtrisStorage;
use serde::Deserialize;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tokio::sync::RwLock;

pub const MAX_REPO_INDEX_BYTES: usize = 2 * 1024 * 1024;
pub const MAX_PLUGIN_BYTES: usize = 512 * 1024;

struct CachedProvider {
    config_key: String,
    provider: Arc<dyn MediaProvider>,
}

pub struct SourceManager {
    storage: Arc<AtrisStorage>,
    http: HttpClient,
    cache: RwLock<HashMap<String, CachedProvider>>,
}

impl SourceManager {
    pub fn new(storage: Arc<AtrisStorage>) -> Self {
        Self {
            storage,
            http: HttpClient::new(),
            cache: RwLock::new(HashMap::new()),
        }
    }

    pub async fn initialize(&self) -> Result<(), SourceError> {
        let builtins = [
            InstalledSource {
                id: movy::SOURCE_ID.to_string(),
                name: "Movy.sx (TR)".to_string(),
                version: "1.0.0".to_string(),
                base_url: movy::SITE_URL.to_string(),
                manifest_url: None,
                driver_type: SourceDriverType::BUILTIN,
                enabled: true,
                is_built_in: true,
                supported_types: vec![MediaType::MOVIE, MediaType::TV, MediaType::ANIME],
                languages: vec!["tr".to_string(), "en".to_string()],
                raw_config: None,
                added_at: now_ms(),
                repo_url: None,
                sha256: None,
                status: None,
                playback_mode: None,
            },
            InstalledSource {
                id: reanime::SOURCE_ID.to_string(),
                name: "ReAnime (Anime)".to_string(),
                version: "1.0.0".to_string(),
                base_url: reanime::SITE_URL.to_string(),
                manifest_url: None,
                driver_type: SourceDriverType::BUILTIN,
                enabled: true,
                is_built_in: true,
                supported_types: vec![MediaType::ANIME],
                languages: vec!["en".to_string(), "ja".to_string()],
                raw_config: None,
                added_at: now_ms(),
                repo_url: None,
                sha256: None,
                status: None,
                playback_mode: None,
            },
            InstalledSource {
                id: animex::SOURCE_ID.to_string(),
                name: "AnimeX (Anime)".to_string(),
                version: "1.0.0".to_string(),
                base_url: animex::SITE_URL.to_string(),
                manifest_url: None,
                driver_type: SourceDriverType::BUILTIN,
                enabled: true,
                is_built_in: true,
                supported_types: vec![MediaType::ANIME],
                languages: vec!["en".to_string(), "ja".to_string()],
                raw_config: None,
                added_at: now_ms(),
                repo_url: None,
                sha256: None,
                status: None,
                playback_mode: None,
            },
        ];

        for builtin in builtins {
            if self.storage.get_source_by_id(&builtin.id)?.is_none() {
                self.storage.upsert_source(&builtin)?;
            }
        }
        Ok(())
    }

    async fn get_provider(&self, source_id: &str) -> Result<Arc<dyn MediaProvider>, SourceError> {
        if let Some(src) = self.storage.get_source_by_id(source_id)? {
            return self.build_provider(&src).await;
        }
        if matches!(
            source_id,
            movy::SOURCE_ID | reanime::SOURCE_ID | animex::SOURCE_ID
        ) {
            let mut cache = self.cache.write().await;
            if let Some(cached) = cache.get(source_id) {
                return Ok(Arc::clone(&cached.provider));
            }
            let provider: Arc<dyn MediaProvider> = match source_id {
                movy::SOURCE_ID => Arc::new(MovyProvider::new(self.http.clone())),
                reanime::SOURCE_ID => Arc::new(ReAnimeProvider::new(self.http.clone())),
                animex::SOURCE_ID => Arc::new(AnimeXProvider::new(self.http.clone())),
                _ => unreachable!(),
            };
            cache.insert(
                source_id.to_string(),
                CachedProvider {
                    config_key: "builtin".to_string(),
                    provider: Arc::clone(&provider),
                },
            );
            return Ok(provider);
        }
        Err(SourceError::NotFound(source_id.to_string()))
    }

    async fn build_provider(
        &self,
        source: &InstalledSource,
    ) -> Result<Arc<dyn MediaProvider>, SourceError> {
        let key = format!(
            "{:?}:{}:{}",
            source.driver_type,
            source.version,
            source.raw_config.as_deref().unwrap_or("")
        );
        {
            let cache = self.cache.read().await;
            if let Some(cached) = cache.get(&source.id) {
                if cached.config_key == key {
                    return Ok(Arc::clone(&cached.provider));
                }
            }
        }

        let created: Arc<dyn MediaProvider> = match source.driver_type {
            SourceDriverType::BUILTIN => match source.id.as_str() {
                movy::SOURCE_ID => Arc::new(MovyProvider::new(self.http.clone())),
                reanime::SOURCE_ID => Arc::new(ReAnimeProvider::new(self.http.clone())),
                animex::SOURCE_ID => Arc::new(AnimeXProvider::new(self.http.clone())),
                _ => return Err(SourceError::NotFound(source.id.clone())),
            },
            SourceDriverType::JSON_MANIFEST => {
                let raw = source
                    .raw_config
                    .as_deref()
                    .ok_or_else(|| SourceError::InvalidArgument("Missing raw_config".to_string()))?;
                let cfg = JsonManifestProvider::parse_config(raw)?;
                Arc::new(JsonManifestProvider::from_http(cfg, self.http.clone()))
            }
            SourceDriverType::JS_PLUGIN => {
                let raw = source
                    .raw_config
                    .as_deref()
                    .ok_or_else(|| SourceError::InvalidArgument("Missing raw_config".to_string()))?;
                let manifest = ProviderManifest {
                    id: source.id.clone(),
                    name: source.name.clone(),
                    version: source.version.clone(),
                    base_url: source.base_url.clone(),
                    supported_types: source.supported_types.clone(),
                    languages: source.languages.clone(),
                };
                Arc::new(JsPluginProvider::new(
                    manifest,
                    raw.to_string(),
                    self.http.clone(),
                ))
            }
        };

        self.cache.write().await.insert(
            source.id.clone(),
            CachedProvider {
                config_key: key,
                provider: Arc::clone(&created),
            },
        );
        Ok(created)
    }

    pub async fn get_home(&self, source_id: &str) -> Result<Vec<HomeSection>, SourceError> {
        let provider = self.get_provider(source_id).await?;
        provider.get_home().await
    }

    pub async fn browse(
        &self,
        source_id: &str,
        media_type: MediaType,
        page: u32,
    ) -> Result<PagedResult<MediaCard>, SourceError> {
        let provider = self.get_provider(source_id).await?;
        provider.browse(media_type, page).await
    }

    pub async fn search(
        &self,
        query: &str,
        page: u32,
        source_id: Option<&str>,
    ) -> Result<Vec<SourceSearchResult>, SourceError> {
        let targets: Vec<InstalledSource> = match source_id {
            Some(id) => self
                .storage
                .get_source_by_id(id)?
                .into_iter()
                .collect(),
            None => self.storage.get_enabled_sources()?,
        };

        let mut results = Vec::new();
        for src in targets {
            let Ok(provider) = self.build_provider(&src).await else {
                continue;
            };
            if let Ok(paged) = provider.search(query, page).await {
                results.push(SourceSearchResult {
                    source_id: src.id,
                    source_name: src.name,
                    result: paged,
                });
            }
        }
        Ok(results)
    }

    pub async fn get_details(
        &self,
        source_id: &str,
        media_id: &str,
        media_type: MediaType,
    ) -> Result<MediaDetails, SourceError> {
        let provider = self.get_provider(source_id).await?;
        provider.get_details(media_id, media_type).await
    }

    pub async fn get_episodes(
        &self,
        source_id: &str,
        media_id: &str,
        season: i32,
    ) -> Result<Vec<Episode>, SourceError> {
        let provider = self.get_provider(source_id).await?;
        provider.get_episodes(media_id, season).await
    }

    pub async fn get_streams(
        &self,
        source_id: &str,
        media_id: &str,
        media_type: MediaType,
        season: Option<i32>,
        episode: Option<i32>,
    ) -> Result<StreamResult, SourceError> {
        let provider = self.get_provider(source_id).await?;
        provider
            .get_streams(media_id, media_type, season, episode)
            .await
    }

    pub async fn add_source_from_url(&self, url: &str) -> Result<Vec<InstalledSource>, SourceError> {
        let trimmed = url.trim();
        validate_remote_source_url(trimmed)?;
        let empty_headers = HashMap::new();
        let content = self
            .http
            .get_text_with_limit(trimmed, &empty_headers, MAX_REPO_INDEX_BYTES)
            .await?;
        if detect_source_kind(trimmed, &content) != DetectedSourceKind::RepoIndex
            && content.len() > MAX_PLUGIN_BYTES
        {
            return Err(SourceError::Network(format!(
                "Plugin size ({} bytes) exceeds limit of {MAX_PLUGIN_BYTES} bytes for {trimmed}",
                content.len()
            )));
        }
        let parsed = self
            .parse_sources_from_content(trimmed, &content, now_ms())
            .await?;
        if parsed.is_empty() {
            return Err(SourceError::InvalidArgument(format!(
                "No valid sources found at {trimmed}"
            )));
        }
        for src in &parsed {
            self.storage.upsert_source(src)?;
            self.cache.write().await.remove(&src.id);
        }
        Ok(parsed)
    }

    pub fn get_source_repositories(&self) -> Result<Vec<SourceRepositoryView>, SourceError> {
        let repos = self.storage.get_source_repositories()?;
        let installed = self.storage.get_all_sources()?;
        let installed_map: HashMap<String, InstalledSource> =
            installed.into_iter().map(|s| (s.id.clone(), s)).collect();

        let mut views = Vec::with_capacity(repos.len());
        for (repo, cached_index_json) in repos {
            views.push(build_repository_view(
                repo,
                cached_index_json.as_deref(),
                &installed_map,
            ));
        }
        Ok(views)
    }

    pub async fn add_source_repository(
        &self,
        url: &str,
    ) -> Result<SourceRepositoryView, SourceError> {
        let trimmed = url.trim();
        validate_remote_source_url(trimmed)?;

        let existing = self.storage.get_source_repository_by_url(trimmed)?;
        let empty_headers = HashMap::new();
        let content = self
            .http
            .get_text_with_limit(trimmed, &empty_headers, MAX_REPO_INDEX_BYTES)
            .await?;
        let dto = parse_repo_index(&content)?;

        let now = now_ms();
        let repo = SourceRepository {
            url: trimmed.to_string(),
            name: dto
                .name
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string)
                .unwrap_or_else(|| derive_repo_name(trimmed)),
            description: dto
                .description
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            homepage: dto
                .homepage
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            version: dto
                .version
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToString::to_string),
            added_at: existing.map(|(r, _)| r.added_at).unwrap_or(now),
            last_synced_at: now,
            last_error: None,
        };

        self.storage
            .upsert_source_repository(&repo, Some(&content))?;
        let installed_map: HashMap<String, InstalledSource> = self
            .storage
            .get_all_sources()?
            .into_iter()
            .map(|s| (s.id.clone(), s))
            .collect();
        Ok(build_repository_view(repo, Some(&content), &installed_map))
    }

    pub async fn refresh_source_repository(
        &self,
        url: &str,
    ) -> Result<SourceRepositoryView, SourceError> {
        let trimmed = url.trim();
        validate_remote_source_url(trimmed)?;
        let (mut repo, existing_cached) = self
            .storage
            .get_source_repository_by_url(trimmed)?
            .ok_or_else(|| SourceError::NotFound(format!("Repository not found: {trimmed}")))?;

        let empty_headers = HashMap::new();
        let fetch_res = self
            .http
            .get_text_with_limit(trimmed, &empty_headers, MAX_REPO_INDEX_BYTES)
            .await;

        let cached_to_use: Option<String>;
        match fetch_res {
            Ok(content) => match parse_repo_index(&content) {
                Ok(dto) => {
                    if let Some(name) = dto
                        .name
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                    {
                        repo.name = name.to_string();
                    }
                    repo.description = dto
                        .description
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    repo.homepage = dto
                        .homepage
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    repo.version = dto
                        .version
                        .as_deref()
                        .map(str::trim)
                        .filter(|s| !s.is_empty())
                        .map(ToString::to_string);
                    repo.last_synced_at = now_ms();
                    repo.last_error = None;
                    self.storage
                        .upsert_source_repository(&repo, Some(&content))?;
                    cached_to_use = Some(content);
                }
                Err(parse_err) => {
                    repo.last_error = Some(parse_err.to_string());
                    self.storage
                        .upsert_source_repository(&repo, existing_cached.as_deref())?;
                    cached_to_use = existing_cached;
                }
            },
            Err(net_err) => {
                repo.last_error = Some(net_err.to_string());
                self.storage
                    .upsert_source_repository(&repo, existing_cached.as_deref())?;
                cached_to_use = existing_cached;
            }
        }

        let installed_map: HashMap<String, InstalledSource> = self
            .storage
            .get_all_sources()?
            .into_iter()
            .map(|s| (s.id.clone(), s))
            .collect();
        Ok(build_repository_view(
            repo,
            cached_to_use.as_deref(),
            &installed_map,
        ))
    }

    pub async fn refresh_all_source_repositories(
        &self,
    ) -> Result<Vec<SourceRepositoryView>, SourceError> {
        let repos = self.storage.get_source_repositories()?;
        let mut views = Vec::with_capacity(repos.len());
        for (repo, _) in repos {
            views.push(self.refresh_source_repository(&repo.url).await?);
        }
        Ok(views)
    }

    pub async fn remove_source_repository(
        &self,
        url: &str,
        remove_installed_sources: bool,
    ) -> Result<bool, SourceError> {
        let trimmed = url.trim();
        if remove_installed_sources {
            let matching_ids: Vec<String> = self
                .storage
                .get_all_sources()?
                .into_iter()
                .filter(|s| !s.is_built_in && s.repo_url.as_deref() == Some(trimmed))
                .map(|s| s.id)
                .collect();
            self.storage.delete_sources_by_repo_url(trimmed)?;
            let mut cache = self.cache.write().await;
            for id in matching_ids {
                cache.remove(&id);
            }
        }
        Ok(self.storage.delete_source_repository(trimmed)?)
    }

    pub async fn install_source_from_repo(
        &self,
        repo_url: &str,
        source_id: &str,
    ) -> Result<InstalledSource, SourceError> {
        let trimmed_repo = repo_url.trim();
        validate_remote_source_url(trimmed_repo)?;

        let mut entry_opt = self
            .storage
            .get_source_repository_by_url(trimmed_repo)?
            .and_then(|(_, cached)| cached)
            .and_then(|json| parse_repo_index(&json).ok())
            .and_then(|dto| find_repo_entry(&dto, source_id));

        if entry_opt.is_none() {
            let refreshed = self.refresh_source_repository(trimmed_repo).await?;
            if let Some(err) = refreshed.repository.last_error {
                return Err(SourceError::Network(err));
            }
            entry_opt = self
                .storage
                .get_source_repository_by_url(trimmed_repo)?
                .and_then(|(_, cached)| cached)
                .and_then(|json| parse_repo_index(&json).ok())
                .and_then(|dto| find_repo_entry(&dto, source_id));
        }

        let entry = entry_opt.ok_or_else(|| {
            SourceError::NotFound(format!(
                "Source '{source_id}' not found in repository {trimmed_repo}"
            ))
        })?;

        self.install_repo_entry(trimmed_repo, source_id, &entry).await
    }

    pub async fn update_all_sources_from_repo(
        &self,
        repo_url: &str,
    ) -> Result<Vec<InstalledSource>, SourceError> {
        let trimmed_repo = repo_url.trim();
        let view = self.refresh_source_repository(trimmed_repo).await?;
        if let Some(err) = view.repository.last_error {
            return Err(SourceError::Network(err));
        }

        let mut updated = Vec::new();
        for cat in view.sources {
            if cat.install_state == RepoSourceInstallState::UpdateAvailable {
                let installed = self
                    .install_source_from_repo(trimmed_repo, &cat.id)
                    .await?;
                updated.push(installed);
            }
        }
        Ok(updated)
    }

    async fn install_repo_entry(
        &self,
        repo_url: &str,
        expected_source_id: &str,
        entry: &RepoEntryDto,
    ) -> Result<InstalledSource, SourceError> {
        let manifest_url = entry
            .manifest_url
            .as_deref()
            .or(entry.script_url.as_deref())
            .or(entry.url.as_deref())
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                SourceError::InvalidArgument(format!(
                    "Repository entry '{expected_source_id}' is missing manifestUrl"
                ))
            })?;

        validate_remote_source_url(manifest_url)?;

        let empty_headers = HashMap::new();
        let content = self
            .http
            .get_text_with_limit(manifest_url, &empty_headers, MAX_PLUGIN_BYTES)
            .await?;

        if let Some(expected_hash) = entry
            .sha256
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            verify_sha256(&content, expected_hash)?;
        }

        let now = now_ms();
        let mut parsed = self
            .parse_single_plugin_from_content(manifest_url, &content, now)
            .await?;

        if parsed.id != expected_source_id {
            return Err(SourceError::InvalidArgument(format!(
                "Manifest id '{}' does not match requested source '{expected_source_id}'",
                parsed.id
            )));
        }

        if let Some(existing) = self.storage.get_source_by_id(&parsed.id)? {
            if existing.is_built_in {
                return Err(SourceError::InvalidArgument(format!(
                    "Cannot overwrite built-in source '{}'",
                    parsed.id
                )));
            }
            parsed.enabled = existing.enabled;
        }

        parsed.repo_url = Some(repo_url.to_string());
        parsed.sha256 = entry
            .sha256
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        parsed.status = entry
            .status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);
        parsed.playback_mode = entry
            .playback_mode
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string);

        self.storage.upsert_source(&parsed)?;
        self.cache.write().await.remove(&parsed.id);
        Ok(parsed)
    }

    async fn parse_single_plugin_from_content(
        &self,
        url: &str,
        content: &str,
        added_at: i64,
    ) -> Result<InstalledSource, SourceError> {
        match detect_source_kind(url, content) {
            DetectedSourceKind::RepoIndex => Err(SourceError::InvalidArgument(
                "Expected single plugin manifest, got repository index".to_string(),
            )),
            DetectedSourceKind::JsonManifest => {
                let config = JsonManifestProvider::parse_config(content)?;
                let supported_types = parse_media_types(&config.supported_types);
                let languages = if config.languages.is_empty() {
                    vec!["en".to_string()]
                } else {
                    config.languages
                };
                Ok(InstalledSource {
                    id: config.id,
                    name: config.name,
                    version: config.version,
                    base_url: config.base_url,
                    manifest_url: Some(url.to_string()),
                    driver_type: SourceDriverType::JSON_MANIFEST,
                    enabled: true,
                    is_built_in: false,
                    supported_types,
                    languages,
                    raw_config: Some(content.to_string()),
                    added_at,
                    repo_url: None,
                    sha256: None,
                    status: None,
                    playback_mode: None,
                })
            }
            DetectedSourceKind::JsPlugin => {
                let trimmed = content.trim();
                let (script_url, script_content) = if trimmed.starts_with('{') {
                    let obj: Value = serde_json::from_str(trimmed)?;
                    let s_url = obj
                        .get("scriptUrl")
                        .or_else(|| obj.get("manifestUrl"))
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            SourceError::InvalidArgument(
                                "JS plugin manifest missing scriptUrl".to_string(),
                            )
                        })?
                        .trim()
                        .to_string();
                    validate_remote_source_url(&s_url)?;
                    let s_content = self
                        .http
                        .get_text_with_limit(&s_url, &HashMap::new(), MAX_PLUGIN_BYTES)
                        .await?;
                    (s_url, s_content)
                } else {
                    (url.to_string(), content.to_string())
                };
                let manifest = JsPluginProvider::extract_manifest(&script_content, &script_url);
                Ok(InstalledSource {
                    id: manifest.id,
                    name: manifest.name,
                    version: manifest.version,
                    base_url: manifest.base_url,
                    manifest_url: Some(script_url),
                    driver_type: SourceDriverType::JS_PLUGIN,
                    enabled: true,
                    is_built_in: false,
                    supported_types: manifest.supported_types,
                    languages: manifest.languages,
                    raw_config: Some(script_content),
                    added_at,
                    repo_url: None,
                    sha256: None,
                    status: None,
                    playback_mode: None,
                })
            }
        }
    }

    fn parse_sources_from_content<'a>(
        &'a self,
        url: &'a str,
        content: &'a str,
        added_at: i64,
    ) -> std::pin::Pin<
        Box<dyn std::future::Future<Output = Result<Vec<InstalledSource>, SourceError>> + Send + 'a>,
    > {
        Box::pin(async move {
            match detect_source_kind(url, content) {
                DetectedSourceKind::RepoIndex => {
                    let repo_dto = parse_repo_index(content)?;
                    let repo_record = SourceRepository {
                        url: url.to_string(),
                        name: repo_dto
                            .name
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                            .map(ToString::to_string)
                            .unwrap_or_else(|| derive_repo_name(url)),
                        description: repo_dto.description.clone(),
                        homepage: repo_dto.homepage.clone(),
                        version: repo_dto.version.clone(),
                        added_at,
                        last_synced_at: added_at,
                        last_error: None,
                    };
                    self.storage
                        .upsert_source_repository(&repo_record, Some(content))?;

                    let mut installed = Vec::new();
                    let empty_headers = HashMap::new();
                    for entry in repo_dto.sources {
                        let Some(child_url) = entry
                            .manifest_url
                            .as_deref()
                            .or(entry.script_url.as_deref())
                            .or(entry.url.as_deref())
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        else {
                            continue;
                        };
                        validate_remote_source_url(child_url)?;
                        let child_content = self
                            .http
                            .get_text_with_limit(child_url, &empty_headers, MAX_PLUGIN_BYTES)
                            .await?;
                        if let Some(expected_hash) = entry
                            .sha256
                            .as_deref()
                            .map(str::trim)
                            .filter(|s| !s.is_empty())
                        {
                            verify_sha256(&child_content, expected_hash)?;
                        }
                        let mut child = self
                            .parse_single_plugin_from_content(child_url, &child_content, added_at)
                            .await?;
                        child.repo_url = Some(url.to_string());
                        child.sha256 = entry.sha256.clone();
                        child.status = entry.status.clone();
                        child.playback_mode = entry.playback_mode.clone();
                        installed.push(child);
                    }
                    Ok(installed)
                }
                DetectedSourceKind::JsonManifest | DetectedSourceKind::JsPlugin => {
                    Ok(vec![
                        self.parse_single_plugin_from_content(url, content, added_at)
                            .await?,
                    ])
                }
            }
        })
    }

    pub async fn set_source_enabled(&self, id: &str, enabled: bool) -> Result<(), SourceError> {
        self.storage.set_source_enabled(id, enabled)?;
        if !enabled {
            self.cache.write().await.remove(id);
        }
        Ok(())
    }

    pub async fn remove_source(&self, id: &str) -> Result<bool, SourceError> {
        let Some(existing) = self.storage.get_source_by_id(id)? else {
            return Ok(false);
        };
        if existing.is_built_in {
            return Ok(false);
        }
        self.storage.delete_source(id)?;
        self.cache.write().await.remove(id);
        Ok(true)
    }

    pub async fn test_source(&self, id: &str) -> SourceHealthResult {
        let Ok(provider) = self.get_provider(id).await else {
            return SourceHealthResult {
                ok: false,
                latency_ms: 0,
                item_count: 0,
                error: Some(format!("Source not found: {id}")),
            };
        };
        let start = Instant::now();
        match provider.get_home().await {
            Ok(sections) => {
                let count: usize = sections.iter().map(|s| s.items.len()).sum();
                SourceHealthResult {
                    ok: true,
                    latency_ms: start.elapsed().as_millis() as u64,
                    item_count: count,
                    error: None,
                }
            }
            Err(err) => SourceHealthResult {
                ok: false,
                latency_ms: start.elapsed().as_millis() as u64,
                item_count: 0,
                error: Some(err.to_string()),
            },
        }
    }
}

pub fn validate_remote_source_url(url: &str) -> Result<(), SourceError> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(SourceError::InvalidArgument(format!(
            "Invalid source URL: {url}"
        )));
    }
    if let Some(rest) = trimmed.strip_prefix("https://") {
        let host = rest.split('/').next().unwrap_or("");
        if host.is_empty() || host.starts_with('.') {
            return Err(SourceError::InvalidArgument(format!(
                "Invalid HTTPS host in URL: {url}"
            )));
        }
        return Ok(());
    }
    if let Some(rest) = trimmed.strip_prefix("http://") {
        let host_port = rest.split('/').next().unwrap_or("");
        let host = host_port.split(':').next().unwrap_or("");
        if matches!(host, "localhost" | "127.0.0.1") {
            return Ok(());
        }
    }
    Err(SourceError::InvalidArgument(format!(
        "URL must use https:// (or http://localhost / http://127.0.0.1 for local dev): {url}"
    )))
}

pub fn compare_semver(a: &str, b: &str) -> Ordering {
    let parse = |s: &str| -> (u64, u64, u64) {
        let core = s
            .trim()
            .trim_start_matches(['v', 'V'])
            .split(['-', '+'])
            .next()
            .unwrap_or("");
        let mut parts = core.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
        (
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
            parts.next().unwrap_or(0),
        )
    };
    parse(a).cmp(&parse(b))
}

pub fn verify_sha256(content: &str, expected_hex: &str) -> Result<(), SourceError> {
    let expected = expected_hex.trim();
    if expected.is_empty() {
        return Err(SourceError::InvalidArgument(
            "Empty SHA-256 expectation".to_string(),
        ));
    }
    let digest = Sha256::digest(content.as_bytes());
    let actual = hex::encode(digest);
    if !actual.eq_ignore_ascii_case(expected) {
        return Err(SourceError::InvalidArgument(format!(
            "SHA-256 integrity check failed: expected {expected}, got {actual}"
        )));
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RepoIndexDto {
    #[serde(default)]
    #[allow(dead_code)]
    schema_version: Option<u32>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    homepage: Option<String>,
    #[serde(default)]
    sources: Vec<RepoEntryDto>,
}

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct RepoEntryDto {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    version: Option<String>,
    #[serde(default)]
    driver_type: Option<String>,
    #[serde(default)]
    manifest_url: Option<String>,
    #[serde(default)]
    script_url: Option<String>,
    #[serde(default)]
    url: Option<String>,
    #[serde(default)]
    icon_url: Option<String>,
    #[serde(default)]
    supported_types: Vec<String>,
    #[serde(default)]
    languages: Vec<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    playback_mode: Option<String>,
    #[serde(default)]
    min_app_version: Option<String>,
    #[serde(default)]
    sha256: Option<String>,
}

fn parse_repo_index(content: &str) -> Result<RepoIndexDto, SourceError> {
    let value: Value = serde_json::from_str(content.trim())?;
    let Some(obj) = value.as_object() else {
        return Err(SourceError::InvalidArgument(
            "Repository index must be a JSON object".to_string(),
        ));
    };
    if !obj.get("sources").is_some_and(|v| v.is_array()) {
        return Err(SourceError::InvalidArgument(
            "Repository index missing 'sources' array".to_string(),
        ));
    }
    Ok(serde_json::from_value(value)?)
}

fn resolve_entry_id(entry: &RepoEntryDto) -> Option<String> {
    if let Some(id) = entry
        .id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return Some(id.to_string());
    }
    let url = entry
        .manifest_url
        .as_deref()
        .or(entry.script_url.as_deref())
        .or(entry.url.as_deref())?;
    let file = url
        .rsplit('/')
        .next()
        .unwrap_or("")
        .split('?')
        .next()
        .unwrap_or("");
    let stem = file
        .strip_suffix(".js")
        .or_else(|| file.strip_suffix(".json"))
        .unwrap_or(file)
        .trim();
    if stem.is_empty() {
        None
    } else {
        Some(stem.to_string())
    }
}

fn find_repo_entry(dto: &RepoIndexDto, source_id: &str) -> Option<RepoEntryDto> {
    dto.sources
        .iter()
        .find(|e| resolve_entry_id(e).as_deref() == Some(source_id))
        .cloned()
}

fn parse_driver_type(raw: Option<&str>, manifest_url: &str) -> SourceDriverType {
    match raw.map(|s| s.trim().to_uppercase()).as_deref() {
        Some("JSON_MANIFEST") => SourceDriverType::JSON_MANIFEST,
        Some("JS_PLUGIN") => SourceDriverType::JS_PLUGIN,
        Some("BUILTIN") => SourceDriverType::BUILTIN,
        _ => {
            let path = manifest_url.split('?').next().unwrap_or("");
            if path.to_ascii_lowercase().ends_with(".json") {
                SourceDriverType::JSON_MANIFEST
            } else {
                SourceDriverType::JS_PLUGIN
            }
        }
    }
}

fn build_repository_view(
    repository: SourceRepository,
    cached_index_json: Option<&str>,
    installed_map: &HashMap<String, InstalledSource>,
) -> SourceRepositoryView {
    let mut sources = Vec::new();
    let mut update_count = 0usize;

    if let Some(raw) = cached_index_json {
        if let Ok(dto) = parse_repo_index(raw) {
            for entry in dto.sources {
                let Some(id) = resolve_entry_id(&entry) else {
                    continue;
                };
                let manifest_url = entry
                    .manifest_url
                    .as_deref()
                    .or(entry.script_url.as_deref())
                    .or(entry.url.as_deref())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if manifest_url.is_empty() {
                    continue;
                }
                let version = entry
                    .version
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or("1.0.0")
                    .to_string();
                let name = entry
                    .name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .unwrap_or(&id)
                    .to_string();
                let driver_type = parse_driver_type(entry.driver_type.as_deref(), &manifest_url);

                let (install_state, installed_version, enabled) =
                    if let Some(inst) = installed_map.get(&id) {
                        if compare_semver(&version, &inst.version) == Ordering::Greater {
                            update_count += 1;
                            (
                                RepoSourceInstallState::UpdateAvailable,
                                Some(inst.version.clone()),
                                Some(inst.enabled),
                            )
                        } else {
                            (
                                RepoSourceInstallState::Installed,
                                Some(inst.version.clone()),
                                Some(inst.enabled),
                            )
                        }
                    } else {
                        (RepoSourceInstallState::NotInstalled, None, None)
                    };

                sources.push(RepoCatalogSource {
                    id,
                    name,
                    description: entry.description,
                    version,
                    driver_type,
                    manifest_url,
                    icon_url: entry.icon_url,
                    supported_types: parse_media_types(&entry.supported_types),
                    languages: if entry.languages.is_empty() {
                        vec!["en".to_string()]
                    } else {
                        entry.languages
                    },
                    status: entry.status,
                    playback_mode: entry.playback_mode,
                    min_app_version: entry.min_app_version,
                    sha256: entry.sha256,
                    install_state,
                    installed_version,
                    enabled,
                });
            }
        }
    }

    SourceRepositoryView {
        repository,
        sources,
        update_count,
    }
}

fn derive_repo_name(url: &str) -> String {
    url.trim_start_matches("https://")
        .trim_start_matches("http://")
        .split('/')
        .next()
        .filter(|s| !s.is_empty())
        .unwrap_or("Custom Repository")
        .to_string()
}

#[derive(Debug, PartialEq, Eq)]
enum DetectedSourceKind {
    RepoIndex,
    JsonManifest,
    JsPlugin,
}

fn detect_source_kind(url: &str, content: &str) -> DetectedSourceKind {
    let trimmed = content.trim();
    if trimmed.starts_with('{') {
        if let Ok(Value::Object(obj)) = serde_json::from_str::<Value>(trimmed) {
            if obj.contains_key("sources") {
                return DetectedSourceKind::RepoIndex;
            }
            let driver_type = obj
                .get("driverType")
                .and_then(|v| v.as_str())
                .map(|s| s.to_uppercase());
            if driver_type.as_deref() == Some("JS_PLUGIN") || obj.contains_key("scriptUrl") {
                return DetectedSourceKind::JsPlugin;
            }
            if driver_type.as_deref() == Some("JSON_MANIFEST")
                || obj.contains_key("selectors")
                || obj.contains_key("endpoints")
            {
                return DetectedSourceKind::JsonManifest;
            }
        }
    }

    let url_path = url.split('?').next().unwrap_or("");
    if url_path.to_ascii_lowercase().ends_with(".js")
        || trimmed.contains("function getHome")
        || trimmed.contains("var manifest")
    {
        return DetectedSourceKind::JsPlugin;
    }

    DetectedSourceKind::JsonManifest
}

fn parse_media_types(raw: &[String]) -> Vec<MediaType> {
    let parsed: Vec<MediaType> = raw
        .iter()
        .filter_map(|t| match t.to_uppercase().as_str() {
            "MOVIE" => Some(MediaType::MOVIE),
            "TV" => Some(MediaType::TV),
            "ANIME" => Some(MediaType::ANIME),
            "LIVE" => Some(MediaType::LIVE),
            _ => None,
        })
        .collect();
    if parsed.is_empty() {
        vec![MediaType::MOVIE, MediaType::TV]
    } else {
        parsed
    }
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn validate_remote_source_url_enforces_https_and_localhost_only() {
        assert!(validate_remote_source_url("https://raw.githubusercontent.com/org/repo/main/repo.json").is_ok());
        assert!(validate_remote_source_url("http://localhost:8080/repo.json").is_ok());
        assert!(validate_remote_source_url("http://127.0.0.1:3000/plugin.js").is_ok());

        assert!(validate_remote_source_url("http://evil.com/repo.json").is_err());
        assert!(validate_remote_source_url("file:///etc/passwd").is_err());
        assert!(validate_remote_source_url("javascript:alert(1)").is_err());
        assert!(validate_remote_source_url("https://").is_err());
        assert!(validate_remote_source_url("https://example.com/a\nb").is_err());
    }

    #[test]
    fn compare_semver_handles_versions_and_prefixes() {
        assert_eq!(compare_semver("0.1.0", "0.2.0"), Ordering::Less);
        assert_eq!(compare_semver("1.10.0", "1.2.0"), Ordering::Greater);
        assert_eq!(compare_semver("v1.0.0", "1.0.0"), Ordering::Equal);
        assert_eq!(compare_semver("1.3.0-beta.1", "1.3.0"), Ordering::Equal);
        assert_eq!(compare_semver("2.0", "1.9.9"), Ordering::Greater);
    }

    #[test]
    fn verify_sha256_accepts_valid_and_rejects_mismatch() {
        let content = "console.log('hello');";
        let expected = hex::encode(Sha256::digest(content.as_bytes()));
        assert!(verify_sha256(content, &expected).is_ok());
        assert!(verify_sha256(content, &expected.to_uppercase()).is_ok());
        assert!(verify_sha256(content, "0000000000000000000000000000000000000000000000000000000000000000").is_err());
    }

    #[test]
    fn parses_v2_and_v1_repo_json_and_builds_catalog_view() {
        let v2_json = r#"{
            "schemaVersion": 2,
            "name": "AtrisStream Community Sources",
            "description": "Official community plugins",
            "version": "1.3.0",
            "homepage": "https://github.com/merteren97/AtrisStream-Sources",
            "sources": [
                {
                    "id": "hdfilmcehennemi",
                    "name": "HDFilmCehennemi",
                    "description": "Turkish movies and series",
                    "version": "1.2.0",
                    "driverType": "JS_PLUGIN",
                    "manifestUrl": "https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/plugins/hdfilmcehennemi.js",
                    "iconUrl": "https://example.com/icon.png",
                    "supportedTypes": ["MOVIE", "TV"],
                    "languages": ["tr"],
                    "status": "stable",
                    "playbackMode": "hybrid",
                    "minAppVersion": "0.1.3",
                    "sha256": "deadbeef"
                }
            ]
        }"#;
        let dto_v2 = parse_repo_index(v2_json).unwrap();
        assert_eq!(dto_v2.schema_version, Some(2));
        assert_eq!(dto_v2.sources.len(), 1);
        assert_eq!(dto_v2.sources[0].playback_mode.as_deref(), Some("hybrid"));

        let repo = SourceRepository {
            url: "https://example.com/repo.json".into(),
            name: dto_v2.name.clone().unwrap(),
            description: dto_v2.description.clone(),
            homepage: dto_v2.homepage.clone(),
            version: dto_v2.version.clone(),
            added_at: 1000,
            last_synced_at: 2000,
            last_error: None,
        };
        let mut installed_map = HashMap::new();
        installed_map.insert(
            "hdfilmcehennemi".to_string(),
            InstalledSource {
                id: "hdfilmcehennemi".into(),
                name: "HDFilmCehennemi".into(),
                version: "1.1.0".into(),
                base_url: "https://hdfilmcehennemi.com".into(),
                manifest_url: Some("https://raw.githubusercontent.com/merteren97/AtrisStream-Sources/main/plugins/hdfilmcehennemi.js".into()),
                driver_type: SourceDriverType::JS_PLUGIN,
                enabled: true,
                is_built_in: false,
                supported_types: vec![MediaType::MOVIE, MediaType::TV],
                languages: vec!["tr".into()],
                raw_config: None,
                added_at: 1000,
                repo_url: Some(repo.url.clone()),
                sha256: None,
                status: None,
                playback_mode: None,
            },
        );
        let view = build_repository_view(repo, Some(v2_json), &installed_map);
        assert_eq!(view.update_count, 1);
        assert_eq!(view.sources[0].install_state, RepoSourceInstallState::UpdateAvailable);
        assert_eq!(view.sources[0].installed_version.as_deref(), Some("1.1.0"));
        assert_eq!(view.sources[0].enabled, Some(true));

        // v1 backward compatibility
        let v1_json = r#"{
            "sources": [
                {
                    "url": "https://example.com/legacy-plugin.js"
                }
            ]
        }"#;
        let dto_v1 = parse_repo_index(v1_json).unwrap();
        assert_eq!(dto_v1.sources.len(), 1);
        assert_eq!(
            resolve_entry_id(&dto_v1.sources[0]).as_deref(),
            Some("legacy-plugin")
        );
    }
}
