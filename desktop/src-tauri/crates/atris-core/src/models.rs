use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum MediaType {
    MOVIE,
    TV,
    ANIME,
    LIVE,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Default)]
pub enum StreamFormat {
    HLS,
    DASH,
    MP4,
    #[default]
    UNKNOWN,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum SubtitleFormat {
    #[serde(alias = "vtt", alias = "Vtt", alias = "webvtt", alias = "WEBVTT")]
    VTT,
    #[serde(alias = "srt", alias = "Srt", alias = "subrip", alias = "SUBRIP")]
    SRT,
    #[serde(alias = "ass", alias = "Ass", alias = "ssa", alias = "SSA")]
    ASS,
}

#[allow(non_camel_case_types)]
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum SourceDriverType {
    BUILTIN,
    JSON_MANIFEST,
    JS_PLUGIN,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash, Default)]
#[serde(rename_all = "lowercase")]
pub enum PlayerEngine {
    #[default]
    Libmpv,
    Webview,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
pub enum AnimeSeason {
    WINTER,
    SPRING,
    SUMMER,
    FALL,
}

impl AnimeSeason {
    pub fn as_str(&self) -> &'static str {
        match self {
            AnimeSeason::WINTER => "WINTER",
            AnimeSeason::SPRING => "SPRING",
            AnimeSeason::SUMMER => "SUMMER",
            AnimeSeason::FALL => "FALL",
        }
    }

    pub fn as_lower_str(&self) -> &'static str {
        match self {
            AnimeSeason::WINTER => "winter",
            AnimeSeason::SPRING => "spring",
            AnimeSeason::SUMMER => "summer",
            AnimeSeason::FALL => "fall",
        }
    }

    pub fn from_month(month: u32) -> Self {
        match month {
            1..=3 => AnimeSeason::WINTER,
            4..=6 => AnimeSeason::SPRING,
            7..=9 => AnimeSeason::SUMMER,
            _ => AnimeSeason::FALL,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BrowsePreset {
    pub id: String,
    pub label: String,
    #[serde(default)]
    pub label_key: Option<String>,
    #[serde(default)]
    pub media_types: Vec<MediaType>,
    #[serde(default)]
    pub is_default: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrowseFilter {
    #[serde(default)]
    pub preset_id: Option<String>,
    #[serde(default)]
    pub genre: Option<String>,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub status: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct ExternalIds {
    #[serde(default)]
    pub anilist_id: Option<i64>,
    #[serde(default)]
    pub mal_id: Option<i64>,
    #[serde(default)]
    pub tmdb_id: Option<i64>,
    #[serde(default)]
    pub imdb_id: Option<String>,
    #[serde(default)]
    pub livechart_id: Option<i64>,
}

impl ExternalIds {
    pub fn is_empty(&self) -> bool {
        self.anilist_id.is_none()
            && self.mal_id.is_none()
            && self.tmdb_id.is_none()
            && self
                .imdb_id
                .as_deref()
                .map(|s| s.trim().is_empty())
                .unwrap_or(true)
            && self.livechart_id.is_none()
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaCard {
    pub id: String,
    pub source_id: String,
    pub title: String,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub backdrop_url: Option<String>,
    pub r#type: MediaType,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub rating: Option<f64>,
    #[serde(default)]
    pub subtitle: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct HomeSection {
    pub title: String,
    #[serde(default)]
    pub items: Vec<MediaCard>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", bound(deserialize = "T: Deserialize<'de>"))]
pub struct PagedResult<T> {
    #[serde(default = "Vec::new")]
    pub items: Vec<T>,
    pub page: u32,
    #[serde(default)]
    pub has_next_page: bool,
}

fn default_true() -> bool {
    true
}

fn default_vertical_offset_pct() -> f32 {
    8.0
}

fn default_remember_last_subtitle_lang() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Episode {
    pub id: String,
    pub season_number: i32,
    pub episode_number: i32,
    pub title: String,
    #[serde(default)]
    pub overview: Option<String>,
    #[serde(default)]
    pub thumbnail_url: Option<String>,
    #[serde(default)]
    pub runtime_minutes: Option<i32>,
    #[serde(default = "default_true")]
    pub is_released: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Season {
    pub season_number: i32,
    pub name: String,
    #[serde(default)]
    pub episode_count: Option<i32>,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub episodes: Vec<Episode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaDetails {
    pub id: String,
    pub source_id: String,
    pub title: String,
    pub r#type: MediaType,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub backdrop_url: Option<String>,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub rating: Option<f64>,
    #[serde(default)]
    pub genres: Vec<String>,
    #[serde(default)]
    pub cast: Vec<String>,
    #[serde(default)]
    pub runtime_minutes: Option<i32>,
    #[serde(default)]
    pub seasons: Vec<Season>,
    #[serde(default)]
    pub browser_playback_url: Option<String>,
    #[serde(default)]
    pub external_ids: Option<ExternalIds>,
    #[serde(default)]
    pub alt_titles: Vec<String>,
}

fn default_stream_quality() -> String {
    "Auto".to_string()
}

fn default_stream_format() -> StreamFormat {
    StreamFormat::HLS
}

fn default_server_name() -> String {
    "Default".to_string()
}

fn default_subtitle_format() -> SubtitleFormat {
    SubtitleFormat::VTT
}

fn default_subtitle_language() -> String {
    "und".to_string()
}

fn default_subtitle_label() -> String {
    "Subtitle".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct StreamSource {
    pub url: String,
    #[serde(default = "default_stream_quality")]
    pub quality: String,
    #[serde(default = "default_stream_format")]
    pub format: StreamFormat,
    #[serde(default = "default_server_name")]
    pub server_name: String,
    #[serde(default)]
    pub audio_lang: Option<String>,
    #[serde(default)]
    pub headers: HashMap<String, String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleTrack {
    pub url: String,
    #[serde(default, rename = "fallbackUrls", alias = "fallback_urls")]
    pub fallback_urls: Vec<String>,
    #[serde(default = "default_subtitle_language")]
    pub language: String,
    #[serde(default = "default_subtitle_label")]
    pub label: String,
    #[serde(default = "default_subtitle_format")]
    pub format: SubtitleFormat,
    #[serde(default)]
    pub headers: HashMap<String, String>,
    #[serde(default)]
    pub is_external: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct StreamResult {
    #[serde(default)]
    pub streams: Vec<StreamSource>,
    #[serde(default)]
    pub subtitles: Vec<SubtitleTrack>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ProviderManifest {
    pub id: String,
    pub name: String,
    pub version: String,
    pub base_url: String,
    #[serde(default)]
    pub supported_types: Vec<MediaType>,
    #[serde(default)]
    pub languages: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct InstalledSource {
    pub id: String,
    pub name: String,
    pub version: String,
    pub base_url: String,
    #[serde(default)]
    pub manifest_url: Option<String>,
    pub driver_type: SourceDriverType,
    pub enabled: bool,
    pub is_built_in: bool,
    #[serde(default)]
    pub supported_types: Vec<MediaType>,
    #[serde(default)]
    pub languages: Vec<String>,
    #[serde(default)]
    pub raw_config: Option<String>,
    pub added_at: i64,
    #[serde(default)]
    pub repo_url: Option<String>,
    #[serde(default)]
    pub sha256: Option<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub playback_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceRepository {
    pub url: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub homepage: Option<String>,
    #[serde(default)]
    pub version: Option<String>,
    pub added_at: i64,
    pub last_synced_at: i64,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum RepoSourceInstallState {
    NotInstalled,
    Installed,
    UpdateAvailable,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RepoCatalogSource {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: Option<String>,
    pub version: String,
    pub driver_type: SourceDriverType,
    pub manifest_url: String,
    #[serde(default)]
    pub icon_url: Option<String>,
    #[serde(default)]
    pub supported_types: Vec<MediaType>,
    #[serde(default)]
    pub languages: Vec<String>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub playback_mode: Option<String>,
    #[serde(default)]
    pub min_app_version: Option<String>,
    #[serde(default)]
    pub sha256: Option<String>,
    pub install_state: RepoSourceInstallState,
    #[serde(default)]
    pub installed_version: Option<String>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceRepositoryView {
    pub repository: SourceRepository,
    pub sources: Vec<RepoCatalogSource>,
    pub update_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceHealthResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub item_count: usize,
    #[serde(default)]
    pub error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceSearchResult {
    pub source_id: String,
    pub source_name: String,
    pub result: PagedResult<MediaCard>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchProgress {
    pub media_id: String,
    pub source_id: String,
    pub r#type: MediaType,
    pub title: String,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub season_number: Option<i32>,
    #[serde(default)]
    pub episode_number: Option<i32>,
    pub position_ms: i64,
    pub duration_ms: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub is_completed: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canonical_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WatchlistItem {
    pub media_id: String,
    pub source_id: String,
    pub r#type: MediaType,
    pub title: String,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub year: Option<i32>,
    #[serde(default)]
    pub rating: Option<f64>,
    pub added_at: i64,
    #[serde(default)]
    pub last_watched_season: Option<i32>,
    #[serde(default)]
    pub last_watched_episode: Option<i32>,
    #[serde(default)]
    pub known_episode_count: i32,
    #[serde(default)]
    pub latest_available_season: Option<i32>,
    #[serde(default)]
    pub latest_available_episode: Option<i32>,
    #[serde(default)]
    pub latest_episode_count: i32,
    #[serde(default)]
    pub has_new_episode: bool,
    #[serde(default)]
    pub unwatched_ahead_count: i32,
    #[serde(default)]
    pub last_checked_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub canonical_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub external_ids: Option<ExternalIds>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_airing_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_airing_episode: Option<i32>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CanonicalMedia {
    pub canonical_id: String,
    #[serde(alias = "type")]
    pub media_type: MediaType,
    #[serde(alias = "title")]
    pub primary_title: String,
    #[serde(default)]
    pub alt_titles: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub anilist_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mal_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tmdb_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imdb_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub livechart_id: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poster_url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub year: Option<i32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_source_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub preferred_media_id: Option<String>,
    #[serde(default)]
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MediaSourceLink {
    pub source_id: String,
    pub media_id: String,
    pub canonical_id: String,
    #[serde(alias = "type")]
    pub media_type: MediaType,
    #[serde(default, alias = "title")]
    pub source_title: String,
    #[serde(default)]
    pub match_kind: String,
    #[serde(default)]
    pub episode_offset: i32,
    #[serde(default)]
    pub linked_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceSwitchCandidate {
    pub card: MediaCard,
    pub source_name: String,
    pub match_score: f64,
    #[serde(default)]
    pub is_exact_id_match: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SourceSwitchResult {
    pub canonical_id: String,
    pub new_source_id: String,
    pub new_media_id: String,
    pub migrated_progress_count: usize,
    pub watchlist_updated: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnimeScheduleItem {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub english_title: Option<String>,
    #[serde(default)]
    pub romaji_title: Option<String>,
    #[serde(default)]
    pub native_title: Option<String>,
    #[serde(default)]
    pub alt_titles: Vec<String>,
    #[serde(default)]
    pub poster_url: Option<String>,
    #[serde(default)]
    pub banner_url: Option<String>,
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub season: Option<AnimeSeason>,
    #[serde(default)]
    pub season_year: Option<i32>,
    #[serde(default)]
    pub episodes: Option<i32>,
    #[serde(default)]
    pub next_airing_episode: Option<i32>,
    #[serde(default)]
    pub next_airing_at: Option<i64>,
    #[serde(default)]
    pub rating: Option<f64>,
    #[serde(default)]
    pub popularity: Option<i64>,
    #[serde(default)]
    pub studios: Vec<String>,
    #[serde(default)]
    pub genres: Vec<String>,
    #[serde(default)]
    pub description: Option<String>,
    #[serde(default)]
    pub external_ids: ExternalIds,
    pub provider_source: String,
    #[serde(default)]
    pub is_in_watchlist: bool,
    #[serde(default)]
    pub linked_source_id: Option<String>,
    #[serde(default)]
    pub linked_media_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AnimeScheduleResponse {
    #[serde(default)]
    pub items: Vec<AnimeScheduleItem>,
    #[serde(default)]
    pub season: Option<AnimeSeason>,
    #[serde(default)]
    pub season_year: Option<i32>,
    pub provider_used: String,
    pub cached_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AddScheduleAnimeResult {
    pub status: String,
    #[serde(default)]
    pub canonical_id: Option<String>,
    #[serde(default)]
    pub matched_source_id: Option<String>,
    #[serde(default)]
    pub matched_media_id: Option<String>,
    #[serde(default)]
    pub matched_source_name: Option<String>,
    #[serde(default)]
    pub matched_title: Option<String>,
    #[serde(default)]
    pub candidates: Vec<SourceSwitchCandidate>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SubtitleAppearance {
    pub font_size_sp: f32,
    pub text_color_argb: i64,
    pub background_color_argb: i64,
    pub edge_type: i32,
    #[serde(default = "default_vertical_offset_pct")]
    pub vertical_offset_pct: f32,
}

impl Default for SubtitleAppearance {
    fn default() -> Self {
        Self {
            font_size_sp: 20.0,
            text_color_argb: 0xFFFFFFFF,
            background_color_argb: 0x80000000,
            edge_type: 1,
            vertical_offset_pct: default_vertical_offset_pct(),
        }
    }
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub enum PlayerLayout {
    #[default]
    Center,
    Dock,
    Rail,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppPreferences {
    pub player_engine: PlayerEngine,
    pub hardware_decoding: bool,
    pub preferred_quality: String,
    pub preferred_subtitle_lang: String,
    pub language: String,
    pub subtitle_appearance: SubtitleAppearance,
    #[serde(default)]
    pub primary_movie_source_id: Option<String>,
    #[serde(default)]
    pub primary_tv_source_id: Option<String>,
    #[serde(default)]
    pub primary_anime_source_id: Option<String>,
    #[serde(default = "default_true")]
    pub track_series_new_episodes: bool,
    #[serde(default = "default_remember_last_subtitle_lang")]
    pub remember_last_subtitle_lang: bool,
    #[serde(default)]
    pub preferred_audio_lang: String,
    #[serde(default = "default_true")]
    pub auto_play_next: bool,
    #[serde(default)]
    pub ambient_video: bool,
    #[serde(default)]
    pub player_layout: PlayerLayout,
    #[serde(default = "default_accent_theme")]
    pub accent_theme: String,
    #[serde(default)]
    pub category_order: Option<Vec<String>>,
    #[serde(default)]
    pub default_category: Option<String>,
    #[serde(default)]
    pub has_seen_category_order_hint: bool,
    #[serde(default)]
    pub manual_audio_sync: bool,
    #[serde(default)]
    pub audio_sync_offset_ms: i32,
}

fn default_accent_theme() -> String {
    "cyan".to_string()
}

impl Default for AppPreferences {
    fn default() -> Self {
        Self {
            player_engine: PlayerEngine::Libmpv,
            hardware_decoding: true,
            preferred_quality: "Auto".to_string(),
            preferred_subtitle_lang: "tr".to_string(),
            preferred_audio_lang: String::new(),
            auto_play_next: true,
            ambient_video: false,
            player_layout: PlayerLayout::default(),
            language: "tr".to_string(),
            subtitle_appearance: SubtitleAppearance::default(),
            primary_movie_source_id: None,
            primary_tv_source_id: None,
            primary_anime_source_id: None,
            track_series_new_episodes: true,
            remember_last_subtitle_lang: default_remember_last_subtitle_lang(),
            accent_theme: default_accent_theme(),
            category_order: None,
            default_category: None,
            has_seen_category_order_hint: false,
            manual_audio_sync: false,
            audio_sync_offset_ms: 0,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredDevice {
    pub name: String,
    pub host: String,
    pub port: u16,
    pub version: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PairedDevice {
    pub id: String,
    pub name: String,
    pub host: String,
    pub port: u16,
    pub token: String,
    #[serde(default)]
    pub last_synced_at: Option<i64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub platform: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncPayload {
    #[serde(default)]
    pub sources: Vec<InstalledSource>,
    #[serde(default)]
    pub watch_progress: Vec<WatchProgress>,
    #[serde(default)]
    pub watchlist: Vec<WatchlistItem>,
    #[serde(default)]
    pub repositories: Vec<SourceRepository>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub canonical_media: Vec<CanonicalMedia>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub media_source_links: Vec<MediaSourceLink>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct SyncSummary {
    pub pushed_sources: usize,
    pub pulled_sources: usize,
    pub merged_progress: usize,
    pub merged_watchlist: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncStatus {
    pub signed_in: bool,
    #[serde(default)]
    pub email: Option<String>,
    #[serde(default)]
    pub user_id: Option<String>,
    #[serde(default)]
    pub last_synced_at: Option<i64>,
    #[serde(default)]
    pub last_error: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudAuthResult {
    pub status: CloudSyncStatus,
    #[serde(default)]
    pub email_confirmation_required: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct CloudSyncResult {
    pub pushed_count: usize,
    pub pulled_count: usize,
    pub server_time_ms: i64,
    pub status: CloudSyncStatus,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn media_type_serializes_uppercase() {
        assert_eq!(serde_json::to_string(&MediaType::MOVIE).unwrap(), "\"MOVIE\"");
        assert_eq!(serde_json::to_string(&MediaType::TV).unwrap(), "\"TV\"");
        assert_eq!(serde_json::to_string(&MediaType::ANIME).unwrap(), "\"ANIME\"");
        assert_eq!(serde_json::to_string(&MediaType::LIVE).unwrap(), "\"LIVE\"");
    }

    #[test]
    fn player_engine_serializes_lowercase() {
        assert_eq!(serde_json::to_string(&PlayerEngine::Libmpv).unwrap(), "\"libmpv\"");
        assert_eq!(serde_json::to_string(&PlayerEngine::Webview).unwrap(), "\"webview\"");
        assert_eq!(PlayerEngine::default(), PlayerEngine::Libmpv);
    }

    #[test]
    fn driver_and_formats_serialize_uppercase() {
        assert_eq!(
            serde_json::to_string(&SourceDriverType::JSON_MANIFEST).unwrap(),
            "\"JSON_MANIFEST\""
        );
        assert_eq!(
            serde_json::to_string(&SourceDriverType::JS_PLUGIN).unwrap(),
            "\"JS_PLUGIN\""
        );
        assert_eq!(serde_json::to_string(&StreamFormat::HLS).unwrap(), "\"HLS\"");
        assert_eq!(serde_json::to_string(&SubtitleFormat::VTT).unwrap(), "\"VTT\"");
    }

    #[test]
    fn watch_progress_round_trip() {
        let wp = WatchProgress {
            media_id: "550".into(),
            source_id: "builtin_movy_sx".into(),
            r#type: MediaType::MOVIE,
            title: "Fight Club".into(),
            poster_url: Some("https://example.com/p.jpg".into()),
            season_number: None,
            episode_number: None,
            position_ms: 42_000,
            duration_ms: 120_000,
            updated_at: 1_700_000_000_000,
            is_completed: false,
            canonical_id: None,
        };
        let json = serde_json::to_string(&wp).unwrap();
        assert!(json.contains("\"mediaId\":\"550\""));
        assert!(json.contains("\"type\":\"MOVIE\""));
        let decoded: WatchProgress = serde_json::from_str(&json).unwrap();
        assert_eq!(wp, decoded);
    }

    #[test]
    fn app_preferences_defaults_and_round_trip() {
        let prefs = AppPreferences::default();
        assert_eq!(prefs.player_engine, PlayerEngine::Libmpv);
        assert_eq!(prefs.subtitle_appearance.font_size_sp, 20.0);
        assert_eq!(prefs.subtitle_appearance.text_color_argb, 0xFFFFFFFF);
        assert_eq!(prefs.subtitle_appearance.background_color_argb, 0x80000000);
        assert_eq!(prefs.subtitle_appearance.edge_type, 1);
        assert_eq!(prefs.subtitle_appearance.vertical_offset_pct, 8.0);
        assert!(prefs.track_series_new_episodes);
        assert!(prefs.remember_last_subtitle_lang);
        assert!(prefs.primary_movie_source_id.is_none());
        assert!(prefs.primary_tv_source_id.is_none());
        assert!(prefs.primary_anime_source_id.is_none());
        assert!(prefs.category_order.is_none());
        assert!(prefs.default_category.is_none());
        assert!(!prefs.has_seen_category_order_hint);

        let json = serde_json::to_string(&prefs).unwrap();
        assert!(json.contains("\"categoryOrder\":null"));
        assert!(json.contains("\"defaultCategory\":null"));
        assert!(json.contains("\"hasSeenCategoryOrderHint\":false"));
        let decoded: AppPreferences = serde_json::from_str(&json).unwrap();
        assert_eq!(prefs, decoded);

        // Legacy AppPreferences JSON without trackSeriesNewEpisodes, rememberLastSubtitleLang,
        // or subtitleAppearance.verticalOffsetPct defaults cleanly.
        let legacy_prefs_json = r#"{
            "playerEngine": "libmpv",
            "hardwareDecoding": true,
            "preferredQuality": "Auto",
            "preferredSubtitleLang": "tr",
            "language": "tr",
            "subtitleAppearance": {
                "fontSizeSp": 20.0,
                "textColorArgb": 4294967295,
                "backgroundColorArgb": 2147483648,
                "edgeType": 1
            }
        }"#;
        let decoded_legacy: AppPreferences = serde_json::from_str(legacy_prefs_json).unwrap();
        assert!(decoded_legacy.track_series_new_episodes);
        assert!(decoded_legacy.remember_last_subtitle_lang);
        assert!(decoded_legacy.auto_play_next);
        assert!(!decoded_legacy.ambient_video);
        assert_eq!(decoded_legacy.player_layout, PlayerLayout::Center);
        assert!(decoded_legacy.preferred_audio_lang.is_empty());
        assert_eq!(decoded_legacy.subtitle_appearance.vertical_offset_pct, 8.0);
    }

    #[test]
    fn watchlist_item_backward_compatible_json_defaults_unwatched_ahead_count() {
        let legacy_json = r#"{
            "mediaId": "1396",
            "sourceId": "builtin_movy_sx",
            "type": "TV",
            "title": "Breaking Bad",
            "addedAt": 1000,
            "knownEpisodeCount": 62,
            "hasNewEpisode": false,
            "lastCheckedAt": 2000
        }"#;
        let item: WatchlistItem = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(item.unwatched_ahead_count, 0);
        assert_eq!(item.known_episode_count, 62);
    }

    #[test]
    fn media_details_deserializes_browser_playback_url() {
        let json = r#"{
            "id": "tt1234",
            "sourceId": "test_src",
            "title": "Browser Movie",
            "type": "MOVIE",
            "browserPlaybackUrl": "https://example.com/watch/tt1234"
        }"#;
        let details: MediaDetails = serde_json::from_str(json).unwrap();
        assert_eq!(
            details.browser_playback_url.as_deref(),
            Some("https://example.com/watch/tt1234")
        );

        let legacy_json = r#"{
            "id": "tt1234",
            "sourceId": "test_src",
            "title": "Legacy Movie",
            "type": "MOVIE"
        }"#;
        let legacy: MediaDetails = serde_json::from_str(legacy_json).unwrap();
        assert_eq!(legacy.browser_playback_url, None);
    }

    #[test]
    fn sync_payload_backward_compatible_without_repositories() {
        let legacy_sync_json = r#"{
            "sources": [],
            "watchProgress": [],
            "watchlist": []
        }"#;
        let payload: SyncPayload = serde_json::from_str(legacy_sync_json).unwrap();
        assert!(payload.repositories.is_empty());
        assert!(payload.canonical_media.is_empty());
        assert!(payload.media_source_links.is_empty());
    }

    #[test]
    fn anime_season_and_new_models_serialize_cleanly() {
        assert_eq!(serde_json::to_string(&AnimeSeason::WINTER).unwrap(), "\"WINTER\"");
        assert_eq!(serde_json::to_string(&AnimeSeason::FALL).unwrap(), "\"FALL\"");

        let preset = BrowsePreset {
            id: "trending".into(),
            label: "Trending".into(),
            label_key: Some("browse.preset.trending".into()),
            media_types: vec![MediaType::ANIME],
            is_default: true,
        };
        let json = serde_json::to_string(&preset).unwrap();
        assert!(json.contains("\"labelKey\":\"browse.preset.trending\""));
        assert!(json.contains("\"isDefault\":true"));
        let decoded: BrowsePreset = serde_json::from_str(&json).unwrap();
        assert_eq!(preset, decoded);
    }

    #[test]
    fn sync_payload_skips_empty_and_none_new_fields_on_wire() {
        let payload = SyncPayload {
            sources: Vec::new(),
            watch_progress: vec![WatchProgress {
                media_id: "550".into(),
                source_id: "builtin_movy_sx".into(),
                r#type: MediaType::MOVIE,
                title: "Fight Club".into(),
                poster_url: None,
                season_number: None,
                episode_number: None,
                position_ms: 42_000,
                duration_ms: 120_000,
                updated_at: 1_700_000_000_000,
                is_completed: false,
                canonical_id: None,
            }],
            watchlist: vec![WatchlistItem {
                media_id: "1396".into(),
                source_id: "builtin_movy_sx".into(),
                r#type: MediaType::TV,
                title: "Breaking Bad".into(),
                poster_url: None,
                year: Some(2008),
                rating: Some(9.5),
                added_at: 1_700_000_000_000,
                last_watched_season: None,
                last_watched_episode: None,
                known_episode_count: 0,
                latest_available_season: None,
                latest_available_episode: None,
                latest_episode_count: 0,
                has_new_episode: false,
                unwatched_ahead_count: 0,
                last_checked_at: 0,
                canonical_id: None,
                external_ids: None,
                next_airing_at: None,
                next_airing_episode: None,
            }],
            repositories: Vec::new(),
            canonical_media: Vec::new(),
            media_source_links: Vec::new(),
        };

        let json = serde_json::to_string(&payload).unwrap();
        assert!(!json.contains("canonicalMedia"), "empty canonicalMedia should be omitted: {json}");
        assert!(!json.contains("mediaSourceLinks"), "empty mediaSourceLinks should be omitted: {json}");
        assert!(!json.contains("canonicalId"), "None canonicalId should be omitted: {json}");
        assert!(!json.contains("externalIds"), "None externalIds should be omitted: {json}");
        assert!(!json.contains("nextAiringAt"), "None nextAiringAt should be omitted: {json}");
        assert!(!json.contains("nextAiringEpisode"), "None nextAiringEpisode should be omitted: {json}");

        let decoded: SyncPayload = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, payload);

        let dev = PairedDevice {
            id: "dev-1".into(),
            name: "Living Room TV".into(),
            host: "192.168.1.50".into(),
            port: 8787,
            token: "tok".into(),
            last_synced_at: None,
            platform: None,
        };
        let dev_json = serde_json::to_string(&dev).unwrap();
        assert!(!dev_json.contains("platform"));

        let dev_with_platform = PairedDevice {
            platform: Some("android_tv".into()),
            ..dev
        };
        let dev_plat_json = serde_json::to_string(&dev_with_platform).unwrap();
        assert!(dev_plat_json.contains("\"platform\":\"android_tv\""));
        let decoded_dev: PairedDevice = serde_json::from_str(&dev_plat_json).unwrap();
        assert_eq!(decoded_dev, dev_with_platform);
    }
}
