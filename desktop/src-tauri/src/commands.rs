use crate::{
    mpv::{MpvPlaybackState, PlayerCapabilities},
    state::AppState,
    updater::{UpdateAsset, UpdateCheckResult, UpdateInstallOutcome},
};
use atris_core::{
    AddScheduleAnimeResult, AnimeScheduleItem, AnimeScheduleResponse, AnimeSeason, AppPreferences,
    BrowseFilter, BrowsePreset, CloudAuthResult, CloudSyncResult, CloudSyncStatus,
    DiscoveredDevice, Episode, ExternalIds, HomeSection, InstalledSource, MediaCard, MediaDetails,
    MediaSourceLink, MediaType, PagedResult, PairedDevice, SourceHealthResult,
    SourceRepositoryView, SourceSearchResult, SourceSwitchCandidate, SourceSwitchResult,
    StreamResult, SubtitleAppearance, SubtitleFormat, SubtitleTrack, SyncPayload, SyncSummary,
    WatchProgress, WatchProgressPolicy, WatchlistItem, WatchlistTrackingPolicy,
};
use atris_sync::{CloudSyncClient, DeviceSyncOutcome, LocalSyncServerInfo};
use std::{
    collections::{HashMap, HashSet},
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tauri::{AppHandle, State};
use tokio::{sync::Semaphore, task::JoinSet};

fn now_millis() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[tauri::command]
pub async fn get_sources(state: State<'_, AppState>) -> Result<Vec<InstalledSource>, String> {
    state.storage.get_all_sources().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_source_from_url(
    state: State<'_, AppState>,
    url: String,
) -> Result<Vec<InstalledSource>, String> {
    state
        .sources
        .add_source_from_url(&url)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_source_enabled(
    state: State<'_, AppState>,
    id: String,
    enabled: bool,
) -> Result<(), String> {
    state
        .sources
        .set_source_enabled(&id, enabled)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_source(state: State<'_, AppState>, id: String) -> Result<bool, String> {
    state
        .sources
        .remove_source(&id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn test_source(
    state: State<'_, AppState>,
    id: String,
) -> Result<SourceHealthResult, String> {
    Ok(state.sources.test_source(&id).await)
}

fn parse_home_category(raw: &str) -> Option<MediaType> {
    match raw.trim().to_ascii_uppercase().as_str() {
        "MOVIE" => Some(MediaType::MOVIE),
        "TV" => Some(MediaType::TV),
        "ANIME" => Some(MediaType::ANIME),
        _ => None,
    }
}

fn build_home_candidate_source_ids(
    enabled_sources: &[InstalledSource],
    prefs: &AppPreferences,
) -> Vec<String> {
    let enabled_ids: HashSet<&str> = enabled_sources.iter().map(|s| s.id.as_str()).collect();
    let mut candidates = Vec::with_capacity(enabled_sources.len());
    let mut seen = HashSet::with_capacity(enabled_sources.len());

    let mut push_if_enabled = |id: &str| {
        let trimmed = id.trim();
        if !trimmed.is_empty() && enabled_ids.contains(trimmed) && seen.insert(trimmed.to_string()) {
            candidates.push(trimmed.to_string());
        }
    };

    if let Some(id) = prefs.primary_movie_source_id.as_deref() {
        push_if_enabled(id);
    }

    let ordered_categories: Vec<MediaType> = prefs
        .category_order
        .as_deref()
        .map(|list| list.iter().filter_map(|raw| parse_home_category(raw)).collect())
        .filter(|list: &Vec<MediaType>| !list.is_empty())
        .unwrap_or_else(|| vec![MediaType::MOVIE, MediaType::TV, MediaType::ANIME]);

    for category in ordered_categories {
        let primary_id = match category {
            MediaType::MOVIE => prefs.primary_movie_source_id.as_deref(),
            MediaType::TV => prefs.primary_tv_source_id.as_deref(),
            MediaType::ANIME => prefs.primary_anime_source_id.as_deref(),
            MediaType::LIVE => None,
        };
        if let Some(id) = primary_id {
            push_if_enabled(id);
        }
        for source in enabled_sources {
            if source.supported_types.contains(&category) {
                push_if_enabled(&source.id);
            }
        }
    }

    for source in enabled_sources {
        push_if_enabled(&source.id);
    }

    candidates
}

#[tauri::command]
pub async fn get_home(
    state: State<'_, AppState>,
    source_id: Option<String>,
) -> Result<Vec<HomeSection>, String> {
    if let Some(id) = source_id.filter(|s| !s.trim().is_empty()) {
        return state
            .sources
            .get_home(&id)
            .await
            .map_err(|e| e.to_string());
    }

    let enabled_sources = state
        .storage
        .get_enabled_sources()
        .unwrap_or_default();
    let prefs = state.storage.get_preferences().unwrap_or_default();
    let candidates = build_home_candidate_source_ids(&enabled_sources, &prefs);
    if candidates.is_empty() {
        return Err("No enabled sources installed".to_string());
    }

    let mut last_err: Option<String> = None;
    for id in candidates {
        match state.sources.get_home(&id).await {
            Ok(sections) => {
                if sections.iter().any(|section| !section.items.is_empty()) {
                    return Ok(sections);
                }
            }
            Err(err) => {
                last_err = Some(err.to_string());
            }
        }
    }

    match last_err {
        Some(err) => Err(err),
        None => Ok(Vec::new()),
    }
}

#[tauri::command]
pub async fn get_browse_presets(
    state: State<'_, AppState>,
    source_id: String,
    media_type: MediaType,
) -> Result<Vec<BrowsePreset>, String> {
    state
        .sources
        .get_browse_presets(&source_id, media_type)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn browse_media(
    state: State<'_, AppState>,
    source_id: String,
    media_type: MediaType,
    page: u32,
    filter: Option<BrowseFilter>,
) -> Result<PagedResult<MediaCard>, String> {
    state
        .sources
        .browse(&source_id, media_type, page, filter)
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn search_source_switch_candidates(
    state: State<'_, AppState>,
    current_source_id: Option<String>,
    media_id: Option<String>,
    media_type: MediaType,
    title: String,
    alt_titles: Option<Vec<String>>,
    year: Option<i32>,
    external_ids: Option<ExternalIds>,
    target_source_id: Option<String>,
) -> Result<Vec<SourceSwitchCandidate>, String> {
    state
        .sources
        .search_source_switch_candidates(
            current_source_id.as_deref().unwrap_or(""),
            media_id.as_deref().unwrap_or(""),
            media_type,
            &title,
            alt_titles.unwrap_or_default(),
            year,
            external_ids,
            target_source_id.as_deref(),
        )
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn switch_media_source(
    state: State<'_, AppState>,
    old_source_id: String,
    old_media_id: String,
    new_source_id: String,
    new_media_id: String,
    media_type: MediaType,
    title: String,
    poster_url: Option<String>,
    year: Option<i32>,
    external_ids: Option<ExternalIds>,
    alt_titles: Option<Vec<String>>,
) -> Result<SourceSwitchResult, String> {
    state
        .storage
        .switch_media_source(
            &old_source_id,
            &old_media_id,
            &new_source_id,
            &new_media_id,
            media_type,
            &title,
            poster_url.as_deref(),
            year,
            external_ids.as_ref(),
            &alt_titles.unwrap_or_default(),
        )
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_media_source_links(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
) -> Result<Vec<MediaSourceLink>, String> {
    state
        .storage
        .get_media_source_links(&source_id, &media_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_seasonal_anime(
    state: State<'_, AppState>,
    season: AnimeSeason,
    year: i32,
    force_refresh: Option<bool>,
) -> Result<AnimeScheduleResponse, String> {
    state
        .sources
        .get_seasonal_anime(season, year, force_refresh.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_weekly_anime_schedule(
    state: State<'_, AppState>,
    force_refresh: Option<bool>,
) -> Result<AnimeScheduleResponse, String> {
    state
        .sources
        .get_weekly_anime_schedule(force_refresh.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_schedule_anime_to_watchlist(
    state: State<'_, AppState>,
    item: AnimeScheduleItem,
    preferred_source_id: Option<String>,
    force_pending: Option<bool>,
) -> Result<AddScheduleAnimeResult, String> {
    state
        .sources
        .add_schedule_anime_to_watchlist(item, preferred_source_id, force_pending)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn link_schedule_anime_candidate(
    state: State<'_, AppState>,
    item: AnimeScheduleItem,
    source_id: String,
    media_id: String,
    matched_title: Option<String>,
    title: Option<String>,
) -> Result<AddScheduleAnimeResult, String> {
    let resolved_title = matched_title.or(title);
    state
        .sources
        .link_schedule_anime_candidate(item, source_id, media_id, resolved_title)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn search_media(
    state: State<'_, AppState>,
    query: String,
    page: u32,
    source_id: Option<String>,
) -> Result<Vec<SourceSearchResult>, String> {
    state
        .sources
        .search(&query, page, source_id.as_deref())
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_details(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
    media_type: MediaType,
) -> Result<MediaDetails, String> {
    state
        .sources
        .get_details(&source_id, &media_id, media_type)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_episodes(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
    season: i32,
) -> Result<Vec<Episode>, String> {
    state
        .sources
        .get_episodes(&source_id, &media_id, season)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_streams(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
    media_type: MediaType,
    season: Option<i32>,
    episode: Option<i32>,
) -> Result<StreamResult, String> {
    state
        .sources
        .get_streams(&source_id, &media_id, media_type, season, episode)
        .await
        .map_err(|e| e.to_string())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn search_external_subtitles(
    state: State<'_, AppState>,
    title: String,
    media_type: MediaType,
    season: Option<i32>,
    episode: Option<i32>,
    anilist_id: Option<i64>,
    imdb_id: Option<String>,
    lang: Option<String>,
) -> Result<Vec<SubtitleTrack>, String> {
    let query = atris_sources::ExternalSubtitleQuery {
        title,
        media_type,
        season,
        episode,
        anilist_id,
        imdb_id,
        lang,
    };
    state
        .sources
        .search_external_subtitles(query)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_continue_watching(
    state: State<'_, AppState>,
    limit: Option<u32>,
) -> Result<Vec<WatchProgress>, String> {
    state
        .storage
        .get_continue_watching(limit.unwrap_or(20))
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_latest_progress(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
) -> Result<Option<WatchProgress>, String> {
    state
        .storage
        .get_latest_progress_for_media(&source_id, &media_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_all_progress(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
) -> Result<Vec<WatchProgress>, String> {
    state
        .storage
        .get_all_progress_for_media(&source_id, &media_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_watch_progress(
    state: State<'_, AppState>,
    mut progress: WatchProgress,
    is_ended: Option<bool>,
) -> Result<(), String> {
    if progress.r#type == MediaType::LIVE {
        return Ok(());
    }

    let ended = is_ended.unwrap_or(false);
    let completed = WatchProgressPolicy::is_playback_completed(
        progress.position_ms,
        progress.duration_ms,
        ended,
    );

    if !completed && progress.position_ms < WatchProgressPolicy::MIN_RESUME_POSITION_MS {
        return Ok(());
    }

    progress.is_completed = completed;
    if progress.updated_at <= 0 {
        progress.updated_at = now_millis();
    }

    let storage = Arc::clone(&state.storage);
    tokio::task::spawn_blocking(move || storage.upsert_watch_progress(&progress))
        .await
        .map_err(|e| format!("save_watch_progress task failed: {e}"))?
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn mark_watch_progress_completed(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
    season_number: Option<i32>,
    episode_number: Option<i32>,
) -> Result<(), String> {
    state
        .storage
        .mark_watch_progress_completed(&source_id, &media_id, season_number, episode_number)
        .map_err(|e| e.to_string())?;
    refresh_watchlist_item_if_uncached(&state, &source_id, &media_id).await;
    Ok(())
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn set_episode_completed(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
    media_type: MediaType,
    title: String,
    poster_url: Option<String>,
    season_number: Option<i32>,
    episode_number: Option<i32>,
    completed: bool,
    released_count: Option<i32>,
) -> Result<(), String> {
    state
        .storage
        .set_episode_completed(
            &source_id,
            &media_id,
            media_type,
            &title,
            poster_url.as_deref(),
            season_number,
            episode_number,
            completed,
            released_count,
        )
        .map_err(|e| e.to_string())?;
    refresh_watchlist_item_if_uncached(&state, &source_id, &media_id).await;
    Ok(())
}

#[tauri::command]
pub async fn delete_watch_progress(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
    season_number: Option<i32>,
    episode_number: Option<i32>,
) -> Result<(), String> {
    state
        .storage
        .delete_watch_progress(&source_id, &media_id, season_number, episode_number)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_from_continue_watching(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
) -> Result<(), String> {
    state
        .storage
        .remove_from_continue_watching(&source_id, &media_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn get_watchlist(state: State<'_, AppState>) -> Result<Vec<WatchlistItem>, String> {
    let items = state.storage.get_watchlist().map_err(|e| e.to_string())?;
    Ok(WatchlistTrackingPolicy::sort_watchlist_with_priority(&items))
}

#[tauri::command]
pub async fn is_saved_to_watchlist(
    state: State<'_, AppState>,
    source_id: String,
    media_id: String,
) -> Result<bool, String> {
    state
        .storage
        .is_saved_to_watchlist(&source_id, &media_id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn toggle_watchlist(
    state: State<'_, AppState>,
    mut item: WatchlistItem,
) -> Result<bool, String> {
    let exists = state
        .storage
        .is_saved_to_watchlist(&item.source_id, &item.media_id)
        .map_err(|e| e.to_string())?;

    if exists {
        state
            .storage
            .remove_from_watchlist(&item.source_id, &item.media_id)
            .map_err(|e| e.to_string())?;
        Ok(false)
    } else {
        if item.added_at <= 0 {
            item.added_at = now_millis();
        }
        let mut cached_pairs: Option<Vec<(i32, i32)>> = None;
        if item.known_episode_count == 0
            && matches!(item.r#type, MediaType::ANIME | MediaType::TV)
        {
            let progress = state
                .storage
                .get_all_progress_for_media(&item.source_id, &item.media_id)
                .unwrap_or_default();
            let anchor = WatchlistTrackingPolicy::highest_completed_episode(&progress).or_else(|| {
                item.last_watched_episode
                    .map(|e| (item.last_watched_season.unwrap_or(1), e))
            });
            if let Ok(episodes) = fetch_relevant_episodes_for_watchlist(
                &state.sources,
                &item.source_id,
                &item.media_id,
                item.r#type,
                anchor.map(|a| a.0),
                anchor.map(|a| a.1),
            )
            .await
            {
                item = WatchlistTrackingPolicy::evaluate_watchlist_update(
                    &item,
                    &episodes,
                    &progress,
                    now_millis(),
                );
                let pairs = WatchlistTrackingPolicy::normalize_released_episodes(&episodes);
                if !pairs.is_empty() {
                    cached_pairs = Some(pairs);
                }
            }
        }
        state
            .storage
            .upsert_watchlist_item(&item)
            .map_err(|e| e.to_string())?;
        if let Some(pairs) = cached_pairs {
            let _ = state.storage.save_watchlist_cached_episodes(
                &item.source_id,
                &item.media_id,
                &pairs,
            );
        }
        Ok(true)
    }
}

#[tauri::command]
pub async fn refresh_watchlist_episodes(
    state: State<'_, AppState>,
) -> Result<Vec<WatchlistItem>, String> {
    let prefs = state.storage.get_preferences().unwrap_or_default();
    let items = state.storage.get_watchlist().map_err(|e| e.to_string())?;
    let semaphore = Arc::new(Semaphore::new(3));
    let mut set = JoinSet::new();

    for item in items {
        let should_check = item.r#type == MediaType::ANIME
            || (item.r#type == MediaType::TV && prefs.track_series_new_episodes);
        if !should_check {
            continue;
        }
        let sem = Arc::clone(&semaphore);
        let sources = Arc::clone(&state.sources);
        let storage = Arc::clone(&state.storage);
        set.spawn(async move {
            let Ok(_permit) = sem.acquire_owned().await else {
                return;
            };
            let progress = storage
                .get_all_progress_for_media(&item.source_id, &item.media_id)
                .unwrap_or_default();
            let anchor = WatchlistTrackingPolicy::highest_completed_episode(&progress).or_else(|| {
                item.last_watched_episode
                    .map(|e| (item.last_watched_season.unwrap_or(1), e))
            });
            if let Ok(episodes) = fetch_relevant_episodes_for_watchlist(
                &sources,
                &item.source_id,
                &item.media_id,
                item.r#type,
                anchor.map(|a| a.0),
                anchor.map(|a| a.1),
            )
            .await
            {
                let updated = WatchlistTrackingPolicy::evaluate_watchlist_update(
                    &item,
                    &episodes,
                    &progress,
                    now_millis(),
                );
                let _ = storage.upsert_watchlist_item(&updated);
                let pairs = WatchlistTrackingPolicy::normalize_released_episodes(&episodes);
                let _ = storage.save_watchlist_cached_episodes(
                    &item.source_id,
                    &item.media_id,
                    &pairs,
                );
            }
        });
    }

    while set.join_next().await.is_some() {}

    let refreshed = state.storage.get_watchlist().map_err(|e| e.to_string())?;
    Ok(WatchlistTrackingPolicy::sort_watchlist_with_priority(
        &refreshed,
    ))
}

async fn refresh_watchlist_item_if_uncached(
    state: &AppState,
    source_id: &str,
    media_id: &str,
) {
    let Ok(Some(item)) = state.storage.get_watchlist_item(source_id, media_id) else {
        return;
    };
    if !matches!(item.r#type, MediaType::ANIME | MediaType::TV) {
        return;
    }
    let cached = state
        .storage
        .get_watchlist_cached_episodes(source_id, media_id)
        .ok()
        .flatten();
    let has_cache = cached.as_ref().is_some_and(|v| !v.is_empty());
    let needs_rollover_check = !item.has_new_episode
        && item.last_watched_season.is_some()
        && cached.as_ref().is_some_and(|pairs| {
            let ws = item.last_watched_season.unwrap_or(1);
            !pairs.iter().any(|(s, _)| *s > ws)
        });
    if has_cache && !needs_rollover_check {
        return;
    }
    let progress = state
        .storage
        .get_all_progress_for_media(source_id, media_id)
        .unwrap_or_default();
    let anchor = WatchlistTrackingPolicy::highest_completed_episode(&progress).or_else(|| {
        item.last_watched_episode
            .map(|e| (item.last_watched_season.unwrap_or(1), e))
    });
    if let Ok(episodes) = fetch_relevant_episodes_for_watchlist(
        &state.sources,
        source_id,
        media_id,
        item.r#type,
        anchor.map(|a| a.0),
        anchor.map(|a| a.1),
    )
    .await
    {
        let updated = WatchlistTrackingPolicy::evaluate_watchlist_update(
            &item,
            &episodes,
            &progress,
            now_millis(),
        );
        let _ = state.storage.upsert_watchlist_item(&updated);
        let pairs = WatchlistTrackingPolicy::normalize_released_episodes(&episodes);
        let _ = state
            .storage
            .save_watchlist_cached_episodes(source_id, media_id, &pairs);
    }
}

async fn get_season_episodes_strict(
    sources: &atris_sources::SourceManager,
    source_id: &str,
    media_id: &str,
    season: &atris_core::models::Season,
) -> Result<Vec<Episode>, String> {
    if !season.episodes.is_empty() {
        return Ok(season.episodes.clone());
    }
    sources
        .get_episodes(source_id, media_id, season.season_number)
        .await
        .map_err(|e| e.to_string())
}

async fn fetch_relevant_episodes_for_watchlist(
    sources: &atris_sources::SourceManager,
    source_id: &str,
    media_id: &str,
    media_type: MediaType,
    anchor_season: Option<i32>,
    anchor_episode: Option<i32>,
) -> Result<Vec<Episode>, String> {
    let details = sources
        .get_details(source_id, media_id, media_type)
        .await
        .map_err(|e| e.to_string())?;

    let mut seasons: Vec<_> = details
        .seasons
        .into_iter()
        .filter(|s| s.season_number > 0)
        .collect();
    seasons.sort_by_key(|s| s.season_number);

    if seasons.is_empty() {
        return sources
            .get_episodes(source_id, media_id, 1)
            .await
            .map_err(|e| e.to_string());
    }

    let mut episodes = Vec::new();
    match anchor_season.filter(|&ws| ws > 0) {
        Some(ws) => {
            if let Some(idx) = seasons.iter().position(|s| s.season_number == ws) {
                let s_eps =
                    get_season_episodes_strict(sources, source_id, media_id, &seasons[idx])
                        .await?;
                let has_next_in_same_season = s_eps.iter().any(|ep| {
                    ep.is_released
                        && ep.season_number == ws
                        && ep.episode_number > anchor_episode.unwrap_or(0)
                });
                episodes.extend(s_eps);
                if !has_next_in_same_season && idx + 1 < seasons.len() {
                    let next_eps = get_season_episodes_strict(
                        sources,
                        source_id,
                        media_id,
                        &seasons[idx + 1],
                    )
                    .await?;
                    episodes.extend(next_eps);
                }
            } else if let Some(next_season) = seasons.iter().find(|s| s.season_number > ws) {
                let next_eps =
                    get_season_episodes_strict(sources, source_id, media_id, next_season).await?;
                episodes.extend(next_eps);
            }
        }
        None => {
            let first_eps =
                get_season_episodes_strict(sources, source_id, media_id, &seasons[0]).await?;
            episodes.extend(first_eps);
        }
    }

    Ok(episodes)
}

#[tauri::command]
pub async fn get_preferences(state: State<'_, AppState>) -> Result<AppPreferences, String> {
    state.storage.get_preferences().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn save_preferences(
    state: State<'_, AppState>,
    prefs: AppPreferences,
) -> Result<(), String> {
    state
        .storage
        .save_preferences(&prefs)
        .map_err(|e| e.to_string())?;
    state.mpv.set_ambient(prefs.ambient_video);
    Ok(())
}

#[tauri::command]
pub async fn get_player_capabilities(
    state: State<'_, AppState>,
) -> Result<PlayerCapabilities, String> {
    Ok(crate::mpv::MpvController::probe(state.proxy.port()))
}

#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProxyStatus {
    pub alive: bool,
    pub restarted: bool,
    pub port: u16,
    pub base_url: String,
}

#[tauri::command]
pub async fn proxy_ensure_alive(state: State<'_, AppState>) -> Result<ProxyStatus, String> {
    let restarted = state.proxy.ensure_alive_force().await?;
    let port = state.proxy.port();
    let base_url = state.proxy.base_url();
    Ok(ProxyStatus {
        alive: port != 0,
        restarted,
        port,
        base_url,
    })
}

#[tauri::command]
pub async fn register_proxy_stream(
    state: State<'_, AppState>,
    url: String,
    headers: Option<HashMap<String, String>>,
    format: Option<String>,
    audio_sync_ms: Option<i64>,
) -> Result<String, String> {
    state.proxy.ensure_alive().await?;
    Ok(state.proxy.register_stream_with_options(
        url,
        headers.unwrap_or_default(),
        format.as_deref(),
        audio_sync_ms,
    ))
}

#[tauri::command]
pub async fn register_proxy_subtitle(
    state: State<'_, AppState>,
    url: String,
    headers: Option<HashMap<String, String>>,
    fallback_headers: Option<HashMap<String, String>>,
    fallback_urls: Option<Vec<String>>,
    format: SubtitleFormat,
) -> Result<String, String> {
    state.proxy.ensure_alive().await?;
    Ok(state.proxy.register_subtitle_with_fallbacks(
        url,
        headers.unwrap_or_default(),
        fallback_headers,
        fallback_urls.unwrap_or_default(),
        format,
    ))
}

#[tauri::command]
pub async fn register_inline_subtitle(
    state: State<'_, AppState>,
    content: String,
    format: SubtitleFormat,
) -> Result<String, String> {
    state.proxy.ensure_alive().await?;
    Ok(state.proxy.register_inline_subtitle(content, format))
}

#[tauri::command]
pub async fn fetch_subtitle_vtt(
    state: State<'_, AppState>,
    url: String,
    headers: Option<HashMap<String, String>>,
    fallback_headers: Option<HashMap<String, String>>,
    fallback_urls: Option<Vec<String>>,
    format: SubtitleFormat,
) -> Result<String, String> {
    let lower = url.trim().to_ascii_lowercase();
    if lower.starts_with("http://127.0.0.1:") || lower.starts_with("http://localhost:") {
        state.proxy.ensure_alive().await?;
    }
    let fb_urls = fallback_urls.unwrap_or_default();
    state
        .proxy
        .fetch_subtitle_vtt_with_fallbacks(
            &url,
            &headers.unwrap_or_default(),
            fallback_headers.as_ref(),
            &fb_urls,
            format,
        )
        .await
}

#[tauri::command]
pub async fn convert_inline_subtitle_vtt(
    content: String,
    format: SubtitleFormat,
) -> Result<String, String> {
    atris_proxy::StreamProxyServer::convert_inline_subtitle_vtt(&content, format)
}

fn is_http_url(url: &str) -> bool {
    url.trim()
        .get(..4)
        .is_some_and(|prefix| prefix.eq_ignore_ascii_case("http"))
}

fn is_local_subtitle_url(url: &str) -> bool {
    let lower = url.trim().to_ascii_lowercase();
    lower.starts_with("http://127.0.0.1:")
        || lower.starts_with("http://localhost:")
        || lower.starts_with("memory://")
        || lower.starts_with("blob:")
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn mpv_load(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    url: String,
    headers: Option<HashMap<String, String>>,
    resume_position_ms: Option<i64>,
    subtitles: Option<Vec<SubtitleTrack>>,
    subtitle_appearance: Option<SubtitleAppearance>,
    top_inset_logical: Option<f64>,
) -> Result<(), String> {
    let prefs = state.storage.get_preferences().unwrap_or_default();
    state.mpv.set_ambient(prefs.ambient_video);
    let appearance = subtitle_appearance.unwrap_or(prefs.subtitle_appearance);
    let mpv = Arc::clone(&state.mpv);
    let headers = headers.unwrap_or_default();
    let mut subtitles = subtitles.unwrap_or_default();
    let needs_proxy = subtitles
        .iter()
        .any(|s| !is_local_subtitle_url(&s.url) && is_http_url(&s.url));
    if needs_proxy {
        state.proxy.ensure_alive().await?;
        let fallback = if headers.is_empty() {
            None
        } else {
            Some(headers.clone())
        };
        for sub in &mut subtitles {
            if !is_local_subtitle_url(&sub.url) && is_http_url(&sub.url) {
                sub.url = state.proxy.register_subtitle_with_fallbacks(
                    sub.url.clone(),
                    sub.headers.clone(),
                    fallback.clone(),
                    sub.fallback_urls.clone(),
                    sub.format.clone(),
                );
                sub.headers.clear();
                sub.fallback_urls.clear();
            }
        }
    }
    let top_inset = top_inset_logical.unwrap_or(36.0);
    let hw_dec = prefs.hardware_decoding;
    tokio::task::spawn_blocking(move || {
        mpv.load(
            window,
            top_inset,
            url,
            headers,
            resume_position_ms,
            subtitles,
            appearance,
            hw_dec,
        )
    })
    .await
    .map_err(|e| format!("mpv_load task failed: {e}"))?
}

#[tauri::command]
pub async fn mpv_set_viewport(
    window: tauri::WebviewWindow,
    state: State<'_, AppState>,
    top_inset_logical: f64,
) -> Result<(), String> {
    state
        .mpv
        .resize_viewport(top_inset_logical, window.scale_factor().ok());
    Ok(())
}

#[tauri::command]
pub async fn mpv_set_paused(state: State<'_, AppState>, paused: bool) -> Result<(), String> {
    state.mpv.set_paused(paused)
}

#[tauri::command]
pub async fn mpv_seek(state: State<'_, AppState>, position_ms: i64) -> Result<(), String> {
    state.mpv.seek(position_ms)
}

#[tauri::command]
pub async fn mpv_set_volume(state: State<'_, AppState>, volume: f64) -> Result<(), String> {
    state.mpv.set_volume(volume)
}

#[tauri::command]
pub async fn mpv_set_speed(state: State<'_, AppState>, speed: f64) -> Result<(), String> {
    state.mpv.set_speed(speed)
}

#[tauri::command]
pub async fn mpv_select_subtitle(
    state: State<'_, AppState>,
    track_id: Option<i64>,
) -> Result<(), String> {
    state
        .mpv
        .select_subtitle(track_id.map(|id| id.to_string()))
}

#[tauri::command]
pub async fn mpv_select_audio(
    state: State<'_, AppState>,
    track_id: Option<i64>,
) -> Result<(), String> {
    state
        .mpv
        .select_audio(track_id.map(|id| id.to_string()))
}

#[allow(clippy::too_many_arguments)]
#[tauri::command]
pub async fn mpv_add_subtitle(
    state: State<'_, AppState>,
    url: String,
    headers: Option<HashMap<String, String>>,
    fallback_headers: Option<HashMap<String, String>>,
    fallback_urls: Option<Vec<String>>,
    format: Option<SubtitleFormat>,
    label: Option<String>,
    lang: Option<String>,
) -> Result<(), String> {
    let resolved_url = if !is_local_subtitle_url(&url) && is_http_url(&url) {
        state.proxy.ensure_alive().await?;
        state.proxy.register_subtitle_with_fallbacks(
            url,
            headers.unwrap_or_default(),
            fallback_headers,
            fallback_urls.unwrap_or_default(),
            format.unwrap_or(SubtitleFormat::VTT),
        )
    } else {
        url
    };
    state
        .mpv
        .add_subtitle(&resolved_url, label.as_deref(), lang.as_deref())
}

#[tauri::command]
pub async fn mpv_set_sub_delay(
    state: State<'_, AppState>,
    delay_secs: f64,
) -> Result<(), String> {
    state.mpv.set_sub_delay(delay_secs)
}

#[tauri::command]
pub async fn mpv_set_audio_delay(
    state: State<'_, AppState>,
    delay_secs: f64,
) -> Result<(), String> {
    state.mpv.set_audio_delay(delay_secs)
}

#[tauri::command]
pub fn mpv_update_subtitle_appearance(
    state: State<'_, AppState>,
    appearance: SubtitleAppearance,
) -> Result<(), String> {
    state.mpv.update_subtitle_appearance(&appearance)
}

#[cfg(target_os = "ios")]
static IOS_ORIENTATION_CB: std::sync::atomic::AtomicPtr<std::ffi::c_void> =
    std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

#[cfg(target_os = "ios")]
static IOS_ICON_CB: std::sync::atomic::AtomicPtr<std::ffi::c_void> =
    std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

#[cfg(target_os = "ios")]
static IOS_OPEN_URL_CB: std::sync::atomic::AtomicPtr<std::ffi::c_void> =
    std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

#[cfg(target_os = "ios")]
static IOS_SET_VOLUME_CB: std::sync::atomic::AtomicPtr<std::ffi::c_void> =
    std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

#[cfg(target_os = "ios")]
static IOS_GET_VOLUME_CB: std::sync::atomic::AtomicPtr<std::ffi::c_void> =
    std::sync::atomic::AtomicPtr::new(std::ptr::null_mut());

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn atris_register_orientation_callback(cb: extern "C" fn(i32)) {
    IOS_ORIENTATION_CB.store(
        cb as *mut std::ffi::c_void,
        std::sync::atomic::Ordering::Release,
    );
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn atris_register_icon_callback(cb: extern "C" fn(i32)) {
    IOS_ICON_CB.store(
        cb as *mut std::ffi::c_void,
        std::sync::atomic::Ordering::Release,
    );
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn atris_register_open_url_callback(
    cb: extern "C" fn(*const std::ffi::c_char),
) {
    IOS_OPEN_URL_CB.store(
        cb as *mut std::ffi::c_void,
        std::sync::atomic::Ordering::Release,
    );
}

#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn atris_register_volume_callbacks(
    set_cb: extern "C" fn(f32),
    get_cb: extern "C" fn() -> f32,
) {
    IOS_SET_VOLUME_CB.store(
        set_cb as *mut std::ffi::c_void,
        std::sync::atomic::Ordering::Release,
    );
    IOS_GET_VOLUME_CB.store(
        get_cb as *mut std::ffi::c_void,
        std::sync::atomic::Ordering::Release,
    );
}

#[tauri::command]
pub fn set_app_theme_icon(app: tauri::AppHandle, theme: String) -> Result<(), String> {
    let normalized = theme.trim().to_ascii_lowercase();

    #[cfg(not(any(target_os = "android", target_os = "ios")))]
    {
        use tauri::Manager;
        let png_bytes: &'static [u8] = match normalized.as_str() {
            "crimson" => include_bytes!("../icons/themes/crimson.png"),
            "violet" => include_bytes!("../icons/themes/violet.png"),
            "coral" => include_bytes!("../icons/themes/coral.png"),
            "emerald" => include_bytes!("../icons/themes/emerald.png"),
            "gold" => include_bytes!("../icons/themes/gold.png"),
            _ => include_bytes!("../icons/themes/cyan.png"),
        };
        if let Some(window) = app.get_webview_window("main") {
            let image = tauri::image::Image::from_bytes(png_bytes)
                .map_err(|e| format!("Failed to decode theme icon: {e}"))?;
            window
                .set_icon(image)
                .map_err(|e| format!("Failed to set window icon: {e}"))?;
        }
        return Ok(());
    }

    #[cfg(target_os = "ios")]
    {
        let _ = app;
        let code = match normalized.as_str() {
            "crimson" => 1,
            "violet" => 2,
            "coral" => 3,
            "emerald" => 4,
            "gold" => 5,
            _ => 0,
        };
        let ptr = IOS_ICON_CB.load(std::sync::atomic::Ordering::Acquire);
        if !ptr.is_null() {
            let cb: extern "C" fn(i32) = unsafe { std::mem::transmute(ptr) };
            cb(code);
        }
        return Ok(());
    }

    #[cfg(target_os = "android")]
    {
        let _ = (app, normalized);
        Ok(())
    }
}

#[tauri::command]
pub fn set_orientation_mode(mode: String) -> Result<(), String> {
    #[cfg(target_os = "ios")]
    {
        let code = match mode.trim() {
            "portrait" => 0,
            "player_auto" => 1,
            "landscape" => 2,
            other => return Err(format!("Unsupported orientation mode: {other}")),
        };
        let ptr = IOS_ORIENTATION_CB.load(std::sync::atomic::Ordering::Acquire);
        if !ptr.is_null() {
            let cb: extern "C" fn(i32) = unsafe { std::mem::transmute(ptr) };
            cb(code);
        }
        return Ok(());
    }

    #[cfg(not(target_os = "ios"))]
    {
        let _ = mode;
        Ok(())
    }
}

#[tauri::command]
pub fn set_system_volume(volume: f32) -> Result<bool, String> {
    let clamped = if volume.is_finite() {
        volume.clamp(0.0, 1.0)
    } else {
        1.0
    };

    #[cfg(target_os = "ios")]
    {
        let ptr = IOS_SET_VOLUME_CB.load(std::sync::atomic::Ordering::Acquire);
        if !ptr.is_null() {
            let cb: extern "C" fn(f32) = unsafe { std::mem::transmute(ptr) };
            cb(clamped);
            return Ok(true);
        }
        return Ok(false);
    }

    #[cfg(not(target_os = "ios"))]
    {
        let _ = clamped;
        Ok(false)
    }
}

#[tauri::command]
pub fn get_system_volume() -> Result<Option<f32>, String> {
    #[cfg(target_os = "ios")]
    {
        let ptr = IOS_GET_VOLUME_CB.load(std::sync::atomic::Ordering::Acquire);
        if !ptr.is_null() {
            let cb: extern "C" fn() -> f32 = unsafe { std::mem::transmute(ptr) };
            let vol = cb();
            if vol.is_finite() && (0.0..=1.0).contains(&vol) {
                return Ok(Some(vol));
            }
        }
        return Ok(None);
    }

    #[cfg(not(target_os = "ios"))]
    {
        Ok(None)
    }
}

#[tauri::command]
pub async fn mpv_stop(state: State<'_, AppState>) -> Result<(), String> {
    let mpv = Arc::clone(&state.mpv);
    tokio::task::spawn_blocking(move || mpv.stop())
        .await
        .map_err(|e| format!("mpv_stop task failed: {e}"))?
}

#[tauri::command]
pub async fn mpv_get_state(state: State<'_, AppState>) -> Result<MpvPlaybackState, String> {
    Ok(state.mpv.get_state())
}

#[tauri::command]
pub async fn discover_tv_devices() -> Result<Vec<DiscoveredDevice>, String> {
    Ok(atris_sync::discover_tv_devices(2000).await)
}

#[tauri::command]
pub async fn pair_tv_device(
    state: State<'_, AppState>,
    host: String,
    port: u16,
    pin: String,
) -> Result<PairedDevice, String> {
    let desktop_name = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "AtrisStream Desktop".to_string());
    let device = atris_sync::pair_tv_device(&host, port, &pin, &desktop_name).await?;
    state
        .storage
        .upsert_paired_device(&device)
        .map_err(|e| e.to_string())?;
    Ok(device)
}

#[tauri::command]
pub async fn get_paired_devices(state: State<'_, AppState>) -> Result<Vec<PairedDevice>, String> {
    state.storage.get_paired_devices().map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_paired_device(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state
        .storage
        .remove_paired_device(&id)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn sync_with_tv(
    state: State<'_, AppState>,
    device_id: String,
) -> Result<SyncSummary, String> {
    let device = state
        .storage
        .get_paired_device(&device_id)
        .map_err(|e| e.to_string())?
        .ok_or_else(|| "Paired TV device not found".to_string())?;
    atris_sync::sync_with_device(&state.storage, &device).await
}

#[tauri::command]
pub async fn send_source_url_to_tv(
    host: String,
    port: u16,
    url: String,
) -> Result<String, String> {
    atris_sync::send_source_url_to_tv(&host, port, &url).await
}

#[tauri::command]
pub async fn cloud_sync_status(state: State<'_, AppState>) -> Result<CloudSyncStatus, String> {
    CloudSyncClient::status(&state.storage)
}

#[tauri::command]
pub async fn cloud_sign_up(
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<CloudAuthResult, String> {
    let client = CloudSyncClient::new()?;
    client.sign_up(&state.storage, &email, &password).await
}

#[tauri::command]
pub async fn cloud_sign_in(
    state: State<'_, AppState>,
    email: String,
    password: String,
) -> Result<CloudAuthResult, String> {
    let client = CloudSyncClient::new()?;
    client.sign_in(&state.storage, &email, &password).await
}

#[tauri::command]
pub async fn cloud_sign_out(state: State<'_, AppState>) -> Result<CloudSyncStatus, String> {
    let client = CloudSyncClient::new()?;
    client.sign_out(&state.storage).await
}

#[tauri::command]
pub async fn cloud_sync_now(state: State<'_, AppState>) -> Result<CloudSyncResult, String> {
    let client = CloudSyncClient::new()?;
    let result = client.sync_now(&state.storage).await?;
    if result.pulled_count > 0 {
        // Hydrate raw_config for any JS/JSON source whose metadata was pulled from cloud
        // (or previously wiped) so SourceManager never fails with "Missing raw_config".
        if let Ok(all_sources) = state.storage.get_all_sources() {
            for src in all_sources {
                if src.is_built_in || src.raw_config.as_deref().is_some_and(|r| !r.trim().is_empty()) {
                    continue;
                }
                if let Some(manifest_url) = src.manifest_url.as_deref().filter(|u| !u.trim().is_empty()) {
                    let _ = state.sources.add_source_from_url(manifest_url).await;
                }
            }
        }
        let _ = state.sources.initialize().await;
    }
    Ok(result)
}

#[tauri::command]
pub async fn cloud_approve_device_code(
    state: State<'_, AppState>,
    code: String,
) -> Result<bool, String> {
    let client = CloudSyncClient::new()?;
    client.approve_device_code(&state.storage, &code).await
}

fn resolve_local_device_name() -> String {
    std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "AtrisStream".to_string())
}

#[tauri::command]
pub async fn get_sync_server_info(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<LocalSyncServerInfo, String> {
    let guard = state.sync_server.lock().await;
    if let Some(ref server) = *guard {
        return Ok(server.info());
    }

    Ok(LocalSyncServerInfo {
        running: false,
        device_name: resolve_local_device_name(),
        host: String::new(),
        hosts: Vec::new(),
        port: 0,
        pin: String::new(),
        version: app_handle.package_info().version.to_string(),
    })
}

#[tauri::command]
pub async fn start_sync_server(
    app_handle: AppHandle,
    state: State<'_, AppState>,
) -> Result<LocalSyncServerInfo, String> {
    let mut guard = state.sync_server.lock().await;
    if let Some(ref server) = *guard {
        return Ok(server.info());
    }

    let sources_for_sync = Arc::clone(&state.sources);
    let on_add_source: atris_sync::AddSourceCallback = Arc::new(move |url: String| {
        let sources = Arc::clone(&sources_for_sync);
        Box::pin(async move {
            sources
                .add_source_from_url(&url)
                .await
                .map(|_| ())
                .map_err(|e| e.to_string())
        })
    });

    let server = atris_sync::LocalSyncServer::start(
        Arc::clone(&state.storage),
        resolve_local_device_name(),
        app_handle.package_info().version.to_string(),
        Some(on_add_source),
    )
    .await
    .map_err(|e| format!("Failed to start local sync server: {e}"))?;
    let info = server.info();
    *guard = Some(server);
    Ok(info)
}

#[tauri::command]
pub async fn stop_sync_server(state: State<'_, AppState>) -> Result<(), String> {
    let mut guard = state.sync_server.lock().await;
    if let Some(server) = guard.take() {
        server.shutdown();
    }
    Ok(())
}

#[tauri::command]
pub async fn regenerate_sync_pin(
    state: State<'_, AppState>,
) -> Result<LocalSyncServerInfo, String> {
    let guard = state.sync_server.lock().await;
    guard
        .as_ref()
        .map(|server| server.regenerate_pin())
        .ok_or_else(|| "Local sync server is not running".to_string())
}

#[tauri::command]
pub async fn sync_all_paired_devices(
    state: State<'_, AppState>,
) -> Result<Vec<DeviceSyncOutcome>, String> {
    let devices = state
        .storage
        .get_paired_devices()
        .map_err(|e| e.to_string())?;
    if devices.is_empty() {
        return Ok(Vec::new());
    }

    let mut join_set = JoinSet::new();
    for (idx, device) in devices.into_iter().enumerate() {
        let storage = Arc::clone(&state.storage);
        join_set.spawn(async move {
            let device_id = device.id.clone();
            let device_name = device.name.clone();
            let res = tokio::time::timeout(
                Duration::from_secs(6),
                atris_sync::sync_with_device(&storage, &device),
            )
            .await;

            let outcome = match res {
                Ok(Ok(summary)) => DeviceSyncOutcome {
                    device_id,
                    device_name,
                    ok: true,
                    summary: Some(summary),
                    error: None,
                },
                Ok(Err(err)) => DeviceSyncOutcome {
                    device_id,
                    device_name,
                    ok: false,
                    summary: None,
                    error: Some(err),
                },
                Err(_) => DeviceSyncOutcome {
                    device_id,
                    device_name,
                    ok: false,
                    summary: None,
                    error: Some("Device sync timed out".to_string()),
                },
            };
            (idx, outcome)
        });
    }

    let mut indexed = Vec::new();
    while let Some(joined) = join_set.join_next().await {
        if let Ok(item) = joined {
            indexed.push(item);
        }
    }
    indexed.sort_by_key(|(idx, _)| *idx);
    Ok(indexed.into_iter().map(|(_, outcome)| outcome).collect())
}

#[tauri::command]
pub async fn export_backup_json(state: State<'_, AppState>) -> Result<String, String> {
    let payload = state
        .storage
        .export_sync_payload()
        .map_err(|e| e.to_string())?;
    serde_json::to_string_pretty(&payload)
        .map_err(|e| format!("Failed to serialize backup JSON: {e}"))
}

#[tauri::command]
pub async fn import_backup_json(
    state: State<'_, AppState>,
    json: String,
) -> Result<SyncSummary, String> {
    let payload: SyncPayload =
        serde_json::from_str(&json).map_err(|e| format!("Invalid backup JSON: {e}"))?;
    state
        .storage
        .merge_sync_payload(&payload)
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn check_for_updates(app_handle: AppHandle) -> Result<UpdateCheckResult, String> {
    let current_version = app_handle.package_info().version.to_string();
    crate::updater::check_for_updates(&current_version).await
}

#[tauri::command]
pub async fn download_and_install_update(
    app_handle: AppHandle,
    asset: UpdateAsset,
    target_version: String,
) -> Result<UpdateInstallOutcome, String> {
    // Spawn on Tokio worker pool so WebView2's UI thread never constructs the updater future on its stack.
    tauri::async_runtime::spawn(async move {
        crate::updater::download_and_install_update(app_handle, asset, target_version).await
    })
    .await
    .map_err(|e| format!("Update task failed unexpectedly: {e}"))?
}

#[tauri::command]
pub async fn push_update_to_tv(
    app_handle: AppHandle,
    state: State<'_, AppState>,
    device_id: String,
    android_asset: UpdateAsset,
    target_version: String,
) -> Result<String, String> {
    let storage = Arc::clone(&state.storage);
    tauri::async_runtime::spawn(async move {
        crate::updater::push_android_update_to_tv(
            app_handle,
            &storage,
            &device_id,
            android_asset,
            target_version,
        )
        .await
    })
    .await
    .map_err(|e| format!("TV update push task failed unexpectedly: {e}"))?
}

#[tauri::command]
pub async fn get_source_repositories(
    state: State<'_, AppState>,
) -> Result<Vec<SourceRepositoryView>, String> {
    state
        .sources
        .get_source_repositories()
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn add_source_repository(
    state: State<'_, AppState>,
    url: String,
) -> Result<SourceRepositoryView, String> {
    state
        .sources
        .add_source_repository(&url)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn refresh_source_repository(
    state: State<'_, AppState>,
    url: String,
) -> Result<SourceRepositoryView, String> {
    state
        .sources
        .refresh_source_repository(&url)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn refresh_all_source_repositories(
    state: State<'_, AppState>,
) -> Result<Vec<SourceRepositoryView>, String> {
    state
        .sources
        .refresh_all_source_repositories()
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn remove_source_repository(
    state: State<'_, AppState>,
    url: String,
    remove_installed_sources: Option<bool>,
) -> Result<bool, String> {
    state
        .sources
        .remove_source_repository(&url, remove_installed_sources.unwrap_or(false))
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn install_source_from_repo(
    state: State<'_, AppState>,
    repo_url: String,
    source_id: String,
) -> Result<InstalledSource, String> {
    state
        .sources
        .install_source_from_repo(&repo_url, &source_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_source_from_repo(
    state: State<'_, AppState>,
    repo_url: String,
    source_id: String,
) -> Result<InstalledSource, String> {
    state
        .sources
        .install_source_from_repo(&repo_url, &source_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_all_sources_from_repo(
    state: State<'_, AppState>,
    repo_url: String,
) -> Result<Vec<InstalledSource>, String> {
    state
        .sources
        .update_all_sources_from_repo(&repo_url)
        .await
        .map_err(|e| e.to_string())
}

fn validate_external_https_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Invalid external URL: contains whitespace or control characters".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("Invalid external URL: {e}"))?;
    if parsed.scheme() != "https" {
        return Err(format!(
            "External URL must use https:// scheme, got '{}'",
            parsed.scheme()
        ));
    }
    if parsed.host_str().map(str::is_empty).unwrap_or(true) {
        return Err("External URL must have a non-empty host".to_string());
    }
    Ok(parsed.to_string())
}

#[allow(dead_code)]
fn validate_ios_external_url(url: &str) -> Result<String, String> {
    let trimmed = url.trim();
    if trimmed.is_empty() || trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("Invalid external URL: contains whitespace or control characters".to_string());
    }
    let parsed = reqwest::Url::parse(trimmed)
        .map_err(|e| format!("Invalid external URL: {e}"))?;
    match parsed.scheme() {
        "https" | "http" | "livecontainer" | "sidestore" | "altstore" => Ok(parsed.to_string()),
        other => Err(format!("Unsupported iOS external URL scheme '{other}'")),
    }
}

#[tauri::command]
pub async fn open_external_url(url: String) -> Result<(), String> {
    #[cfg(target_os = "ios")]
    {
        let validated = validate_ios_external_url(&url)?;
        let ptr = IOS_OPEN_URL_CB.load(std::sync::atomic::Ordering::Acquire);
        if ptr.is_null() {
            return Err("iOS native URL opener bridge is not registered".to_string());
        }
        let c_url = std::ffi::CString::new(validated)
            .map_err(|e| format!("Invalid URL string for iOS bridge: {e}"))?;
        let cb: extern "C" fn(*const std::ffi::c_char) = unsafe { std::mem::transmute(ptr) };
        cb(c_url.as_ptr());
        return Ok(());
    }

    #[cfg(not(target_os = "ios"))]
    let validated = validate_external_https_url(&url)?;

    #[cfg(target_os = "windows")]
    {
        use std::ffi::OsStr;
        use std::os::windows::ffi::OsStrExt;
        use windows_sys::Win32::UI::Shell::ShellExecuteW;
        use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

        let op: Vec<u16> = OsStr::new("open").encode_wide().chain(Some(0)).collect();
        let target: Vec<u16> = OsStr::new(&validated).encode_wide().chain(Some(0)).collect();
        let res = unsafe {
            ShellExecuteW(
                std::ptr::null_mut(),
                op.as_ptr(),
                target.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if (res as isize) <= 32 {
            return Err(format!("Failed to open external URL (ShellExecuteW code {})", res as isize));
        }
        return Ok(());
    }

    #[cfg(target_os = "macos")]
    {
        std::process::Command::new("open")
            .arg(&validated)
            .spawn()
            .map_err(|e| format!("Failed to open external URL: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "linux")]
    {
        std::process::Command::new("xdg-open")
            .arg(&validated)
            .spawn()
            .map_err(|e| format!("Failed to open external URL: {e}"))?;
        return Ok(());
    }

    #[cfg(target_os = "android")]
    {
        let _ = validated;
        Err("External URL opening is handled via WebView on mobile".to_string())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        build_home_candidate_source_ids, validate_external_https_url, validate_ios_external_url,
    };
    use atris_core::{AppPreferences, InstalledSource, MediaType, SourceDriverType};

    fn make_source(id: &str, supported_types: Vec<MediaType>) -> InstalledSource {
        InstalledSource {
            id: id.to_string(),
            name: id.to_string(),
            version: "1.0.0".to_string(),
            base_url: "https://example.com".to_string(),
            manifest_url: None,
            driver_type: SourceDriverType::JSON_MANIFEST,
            enabled: true,
            is_built_in: false,
            supported_types,
            languages: vec!["en".to_string()],
            raw_config: None,
            added_at: 0,
            repo_url: None,
            sha256: None,
            status: None,
            playback_mode: None,
        }
    }

    #[test]
    fn external_url_validator_allows_https_only() {
        assert!(validate_external_https_url("https://example.com/watch?v=1").is_ok());
        assert!(validate_external_https_url("http://example.com/watch").is_err());
        assert!(validate_external_https_url("file:///C:/Windows/System32/calc.exe").is_err());
        assert!(validate_external_https_url("javascript:alert(1)").is_err());
        assert!(validate_external_https_url("https://example.com/a\nb").is_err());
        assert!(validate_external_https_url("https://example.com/a b").is_err());
        assert!(validate_ios_external_url("livecontainer://install?url=https%3A%2F%2Fexample.com%2Fapp.ipa").is_ok());
        assert!(validate_ios_external_url("livecontainer://source?url=https%3A%2F%2Fexample.com%2Faltstore-source.json").is_ok());
        assert!(validate_ios_external_url("sidestore://source?url=https%3A%2F%2Fexample.com%2Faltstore-source.json").is_ok());
        assert!(validate_ios_external_url("javascript:alert(1)").is_err());
        assert!(validate_ios_external_url("file:///etc/passwd").is_err());
    }

    #[test]
    fn home_candidates_prioritize_primary_category_order_and_deduplicate() {
        let sources = vec![
            make_source("live-only", vec![MediaType::LIVE]),
            make_source("anime-a", vec![MediaType::ANIME]),
            make_source("tv-a", vec![MediaType::TV, MediaType::MOVIE]),
            make_source("movie-primary", vec![MediaType::MOVIE]),
            make_source("anime-primary", vec![MediaType::ANIME]),
        ];
        let mut prefs = AppPreferences::default();
        prefs.primary_movie_source_id = Some("movie-primary".to_string());
        prefs.primary_tv_source_id = Some("disabled-tv".to_string());
        prefs.primary_anime_source_id = Some("anime-primary".to_string());
        prefs.category_order = Some(vec![
            "ANIME".to_string(),
            "TV".to_string(),
            "MOVIE".to_string(),
        ]);

        let candidates = build_home_candidate_source_ids(&sources, &prefs);
        assert_eq!(
            candidates,
            vec![
                "movie-primary",
                "anime-primary",
                "anime-a",
                "tv-a",
                "live-only",
            ]
        );
    }
}
