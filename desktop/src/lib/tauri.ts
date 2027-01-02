import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { mockApi } from "./mockApi";
import { isIOSRuntime, isMobileOS } from "./platform";
import type {
  AddScheduleAnimeResult,
  AnimeScheduleItem,
  AnimeScheduleResponse,
  AnimeSeason,
  AppPreferences,
  BrowseFilter,
  BrowsePreset,
  CloudAuthResult,
  CloudSyncResult,
  CloudSyncStatus,
  DeviceSyncOutcome,
  DiscoveredDevice,
  Episode,
  ExternalIds,
  ExternalSubtitleQuery,
  HomeSection,
  InstalledSource,
  LocalSyncServerInfo,
  MediaCard,
  MediaDetails,
  MediaSourceLink,
  MediaType,
  MpvPlaybackState,
  MpvSubtitleError,
  PagedResult,
  PairedDevice,
  PlayerCapabilities,
  ProxyStatus,
  SourceHealthResult,
  SourceRepositoryView,
  SourceSearchResult,
  SourceSwitchCandidate,
  SourceSwitchResult,
  StreamResult,
  SubtitleAppearance,
  SubtitleFormat,
  SubtitleTrack,
  SyncSummary,
  UpdateAsset,
  UpdateCheckResult,
  UpdateInstallOutcome,
  UpdateProgressEvent,
  WatchlistItem,
  WatchProgress,
} from "../types/models";

const isTauriRuntime = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export const api = {
  // Sources
  getSources: () =>
    isTauriRuntime()
      ? invoke<InstalledSource[]>("get_sources")
      : mockApi.getSources(),
  addSourceFromUrl: (url: string) =>
    isTauriRuntime()
      ? invoke<InstalledSource[]>("add_source_from_url", { url })
      : mockApi.addSourceFromUrl(url),
  setSourceEnabled: (id: string, enabled: boolean) =>
    isTauriRuntime()
      ? invoke<void>("set_source_enabled", { id, enabled })
      : mockApi.setSourceEnabled(id, enabled),
  removeSource: (id: string) =>
    isTauriRuntime()
      ? invoke<boolean>("remove_source", { id })
      : mockApi.removeSource(id),
  testSource: (id: string) =>
    isTauriRuntime()
      ? invoke<SourceHealthResult>("test_source", { id })
      : mockApi.testSource(id),

  // Source Repositories & External URL
  getSourceRepositories: () =>
    isTauriRuntime()
      ? invoke<SourceRepositoryView[]>("get_source_repositories")
      : mockApi.getSourceRepositories(),
  addSourceRepository: (url: string) =>
    isTauriRuntime()
      ? invoke<SourceRepositoryView>("add_source_repository", { url })
      : mockApi.addSourceRepository(url),
  refreshSourceRepository: (url: string) =>
    isTauriRuntime()
      ? invoke<SourceRepositoryView>("refresh_source_repository", { url })
      : mockApi.refreshSourceRepository(url),
  refreshAllSourceRepositories: () =>
    isTauriRuntime()
      ? invoke<SourceRepositoryView[]>("refresh_all_source_repositories")
      : mockApi.refreshAllSourceRepositories(),
  removeSourceRepository: (url: string, removeInstalledSources: boolean) =>
    isTauriRuntime()
      ? invoke<boolean>("remove_source_repository", {
          url,
          removeInstalledSources,
        })
      : mockApi.removeSourceRepository(),
  installSourceFromRepo: (repoUrl: string, sourceId: string) =>
    isTauriRuntime()
      ? invoke<InstalledSource>("install_source_from_repo", {
          repoUrl,
          sourceId,
        })
      : mockApi.installSourceFromRepo(),
  updateSourceFromRepo: (repoUrl: string, sourceId: string) =>
    isTauriRuntime()
      ? invoke<InstalledSource>("update_source_from_repo", {
          repoUrl,
          sourceId,
        })
      : mockApi.updateSourceFromRepo(),
  updateAllSourcesFromRepo: (repoUrl: string) =>
    isTauriRuntime()
      ? invoke<InstalledSource[]>("update_all_sources_from_repo", { repoUrl })
      : mockApi.updateAllSourcesFromRepo(),
  openExternalUrl: async (url: string): Promise<void> => {
    const trimmed = url.trim();
    if (!trimmed) return;
    if (!isTauriRuntime()) {
      await mockApi.openExternalUrl(trimmed);
      return;
    }
    if (isMobileOS()) {
      const lower = trimmed.toLowerCase();
      if (isIOSRuntime()) {
        try {
          await invoke<void>("open_external_url", { url: trimmed });
          return;
        } catch {
          // Fallback to WebView navigation if native bridge is unavailable
        }
      }
      const androidBridge = (
        window as unknown as {
          __atrisAndroid?: { openExternalUrl?: (url: string) => void };
        }
      ).__atrisAndroid;
      if (
        androidBridge &&
        typeof androidBridge.openExternalUrl === "function" &&
        (lower.startsWith("https://") || lower.startsWith("http://"))
      ) {
        androidBridge.openExternalUrl(trimmed);
        return;
      }
      if (
        lower.startsWith("altstore://") ||
        lower.startsWith("sidestore://") ||
        lower.startsWith("livecontainer://")
      ) {
        window.location.href = trimmed;
        return;
      }
      if (lower.startsWith("https://") || lower.startsWith("http://")) {
        const opened = window.open(trimmed, "_blank", "noopener,noreferrer");
        if (!opened) {
          window.location.href = trimmed;
        }
        return;
      }
      throw new Error(`Unsupported mobile URL scheme: ${trimmed}`);
    }
    await invoke<void>("open_external_url", { url: trimmed });
  },

  // Media Catalog
  getHome: (sourceId?: string) =>
    isTauriRuntime()
      ? invoke<HomeSection[]>("get_home", { sourceId: sourceId ?? null })
      : mockApi.getHome(),
  getBrowsePresets: (sourceId: string, mediaType: MediaType) =>
    isTauriRuntime()
      ? invoke<BrowsePreset[]>("get_browse_presets", { sourceId, mediaType })
      : mockApi.getBrowsePresets(sourceId, mediaType),
  browseMedia: (
    sourceId: string,
    mediaType: MediaType,
    page: number,
    filter?: BrowseFilter | null
  ) =>
    isTauriRuntime()
      ? invoke<PagedResult<MediaCard>>("browse_media", {
          sourceId,
          mediaType,
          page,
          filter: filter ?? null,
        })
      : mockApi.browseMedia(sourceId, mediaType, page, filter),
  searchMedia: (query: string, page: number, sourceId?: string | null) =>
    isTauriRuntime()
      ? invoke<SourceSearchResult[]>("search_media", {
          query,
          page,
          sourceId: sourceId ?? null,
        })
      : mockApi.searchMedia(query, page, sourceId),
  getDetails: (sourceId: string, mediaId: string, mediaType: MediaType) =>
    isTauriRuntime()
      ? invoke<MediaDetails>("get_details", { sourceId, mediaId, mediaType })
      : mockApi.getDetails(sourceId, mediaId, mediaType),
  getEpisodes: (sourceId: string, mediaId: string, season: number) =>
    isTauriRuntime()
      ? invoke<Episode[]>("get_episodes", { sourceId, mediaId, season })
      : mockApi.getEpisodes(sourceId, mediaId, season),
  getStreams: (
    sourceId: string,
    mediaId: string,
    mediaType: MediaType,
    season?: number | null,
    episode?: number | null
  ) =>
    isTauriRuntime()
      ? invoke<StreamResult>("get_streams", {
          sourceId,
          mediaId,
          mediaType,
          season: season ?? null,
          episode: episode ?? null,
        })
      : mockApi.getStreams(),

  // Source Switching & Canonical Links
  searchSourceSwitchCandidates: (
    mediaType: MediaType,
    query: string,
    targetSourceId?: string | null,
    excludeSourceId?: string | null,
    externalIds?: ExternalIds | null,
    mediaId?: string | null,
    altTitles?: string[] | null
  ) =>
    isTauriRuntime()
      ? invoke<SourceSwitchCandidate[]>("search_source_switch_candidates", {
          currentSourceId: excludeSourceId ?? "",
          mediaId: mediaId ?? "",
          mediaType,
          title: query,
          altTitles: altTitles ?? null,
          year: null,
          externalIds: externalIds ?? null,
          targetSourceId: targetSourceId ?? null,
        })
      : mockApi.searchSourceSwitchCandidates(
          mediaType,
          query,
          targetSourceId,
          excludeSourceId,
          externalIds
        ),
  switchMediaSource: (params: {
    fromSourceId: string;
    fromMediaId: string;
    toSourceId: string;
    toMediaId: string;
    mediaType: MediaType;
    toTitle: string;
    toPosterUrl?: string | null;
    externalIds?: ExternalIds | null;
  }) =>
    isTauriRuntime()
      ? invoke<SourceSwitchResult>("switch_media_source", {
          oldSourceId: params.fromSourceId,
          oldMediaId: params.fromMediaId,
          newSourceId: params.toSourceId,
          newMediaId: params.toMediaId,
          mediaType: params.mediaType,
          title: params.toTitle,
          posterUrl: params.toPosterUrl ?? null,
          year: null,
          externalIds: params.externalIds ?? null,
          altTitles: null,
        })
      : mockApi.switchMediaSource(params),
  getMediaSourceLinks: (sourceId: string, mediaId: string) =>
    isTauriRuntime()
      ? invoke<MediaSourceLink[]>("get_media_source_links", {
          sourceId,
          mediaId,
        })
      : mockApi.getMediaSourceLinks(sourceId, mediaId),

  // Anime Schedule & Seasonal Catalog
  getSeasonalAnime: (
    season: AnimeSeason,
    year: number,
    forceRefresh?: boolean
  ) =>
    isTauriRuntime()
      ? invoke<AnimeScheduleResponse>("get_seasonal_anime", {
          season,
          year,
          forceRefresh: forceRefresh ?? false,
        })
      : mockApi.getSeasonalAnime(season, year),
  getWeeklyAnimeSchedule: (forceRefresh?: boolean) =>
    isTauriRuntime()
      ? invoke<AnimeScheduleResponse>("get_weekly_anime_schedule", {
          forceRefresh: forceRefresh ?? false,
        })
      : mockApi.getWeeklyAnimeSchedule(),
  addScheduleAnimeToWatchlist: (
    item: AnimeScheduleItem,
    preferredSourceId?: string | null,
    forcePending?: boolean
  ) =>
    isTauriRuntime()
      ? invoke<AddScheduleAnimeResult>("add_schedule_anime_to_watchlist", {
          item,
          preferredSourceId: preferredSourceId ?? null,
          forcePending: forcePending ?? false,
        })
      : mockApi.addScheduleAnimeToWatchlist(item, preferredSourceId, forcePending),
  linkScheduleAnimeCandidate: (
    item: AnimeScheduleItem,
    sourceId: string,
    mediaId: string,
    title: string,
    posterUrl?: string | null
  ) =>
    isTauriRuntime()
      ? invoke<AddScheduleAnimeResult>("link_schedule_anime_candidate", {
          item,
          sourceId,
          mediaId,
          title,
          posterUrl: posterUrl ?? null,
        })
      : mockApi.linkScheduleAnimeCandidate(item, sourceId, mediaId, title, posterUrl),

  // Watch Progress
  getContinueWatching: (limit = 20) =>
    isTauriRuntime()
      ? invoke<WatchProgress[]>("get_continue_watching", { limit })
      : mockApi.getContinueWatching(limit),
  getLatestProgress: (sourceId: string, mediaId: string) =>
    isTauriRuntime()
      ? invoke<WatchProgress | null>("get_latest_progress", { sourceId, mediaId })
      : mockApi.getLatestProgress(sourceId, mediaId),
  getAllProgress: (sourceId: string, mediaId: string) =>
    isTauriRuntime()
      ? invoke<WatchProgress[]>("get_all_progress", { sourceId, mediaId })
      : mockApi.getAllProgress(sourceId, mediaId),
  saveWatchProgress: (progress: WatchProgress, isEnded = false) =>
    isTauriRuntime()
      ? invoke<void>("save_watch_progress", { progress, isEnded })
      : mockApi.saveWatchProgress(progress),
  markWatchProgressCompleted: (
    sourceId: string,
    mediaId: string,
    seasonNumber?: number | null,
    episodeNumber?: number | null
  ) =>
    isTauriRuntime()
      ? invoke<void>("mark_watch_progress_completed", {
          sourceId,
          mediaId,
          seasonNumber: seasonNumber ?? null,
          episodeNumber: episodeNumber ?? null,
        })
      : mockApi.markWatchProgressCompleted(
          sourceId,
          mediaId,
          seasonNumber,
          episodeNumber
        ),
  deleteWatchProgress: (
    sourceId: string,
    mediaId: string,
    seasonNumber?: number | null,
    episodeNumber?: number | null
  ) =>
    isTauriRuntime()
      ? invoke<void>("delete_watch_progress", {
          sourceId,
          mediaId,
          seasonNumber: seasonNumber ?? null,
          episodeNumber: episodeNumber ?? null,
        })
      : mockApi.deleteWatchProgress(
          sourceId,
          mediaId,
          seasonNumber,
          episodeNumber
        ),
  removeFromContinueWatching: (sourceId: string, mediaId: string) =>
    isTauriRuntime()
      ? invoke<void>("remove_from_continue_watching", { sourceId, mediaId })
      : mockApi.removeFromContinueWatching(sourceId, mediaId),
  setEpisodeCompleted: (params: {
    sourceId: string;
    mediaId: string;
    mediaType: MediaType;
    title: string;
    posterUrl?: string | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    completed: boolean;
    releasedCount?: number | null;
  }) =>
    isTauriRuntime()
      ? invoke<void>("set_episode_completed", {
          sourceId: params.sourceId,
          mediaId: params.mediaId,
          mediaType: params.mediaType,
          title: params.title,
          posterUrl: params.posterUrl ?? null,
          seasonNumber: params.seasonNumber ?? null,
          episodeNumber: params.episodeNumber ?? null,
          completed: params.completed,
          releasedCount: params.releasedCount ?? null,
        })
      : mockApi.setEpisodeCompleted(params),

  // Watchlist
  getWatchlist: () =>
    isTauriRuntime()
      ? invoke<WatchlistItem[]>("get_watchlist")
      : mockApi.getWatchlist(),
  isSavedToWatchlist: (sourceId: string, mediaId: string) =>
    isTauriRuntime()
      ? invoke<boolean>("is_saved_to_watchlist", { sourceId, mediaId })
      : mockApi.isSavedToWatchlist(sourceId, mediaId),
  toggleWatchlist: (item: WatchlistItem) =>
    isTauriRuntime()
      ? invoke<boolean>("toggle_watchlist", { item })
      : mockApi.toggleWatchlist(item),
  refreshWatchlistEpisodes: () =>
    isTauriRuntime()
      ? invoke<WatchlistItem[]>("refresh_watchlist_episodes")
      : mockApi.refreshWatchlistEpisodes(),

  // Preferences
  getPreferences: () =>
    isTauriRuntime()
      ? invoke<AppPreferences>("get_preferences")
      : mockApi.getPreferences(),
  savePreferences: (prefs: AppPreferences) =>
    isTauriRuntime()
      ? invoke<void>("save_preferences", { prefs })
      : mockApi.savePreferences(prefs),

  // Player Capabilities & Proxy
  getPlayerCapabilities: () =>
    isTauriRuntime()
      ? invoke<PlayerCapabilities>("get_player_capabilities")
      : mockApi.getPlayerCapabilities(),
  proxyEnsureAlive: () =>
    isTauriRuntime()
      ? invoke<ProxyStatus>("proxy_ensure_alive")
      : mockApi.proxyEnsureAlive(),
  registerProxyStream: (
    url: string,
    headers: Record<string, string>,
    format?: string,
    audioSyncMs?: number | null
  ) =>
    isTauriRuntime()
      ? invoke<string>("register_proxy_stream", {
          url,
          headers,
          format: format ?? null,
          audioSyncMs: audioSyncMs ?? null,
        })
      : mockApi.registerProxyStream(url),
  registerProxySubtitle: (
    url: string,
    headers: Record<string, string>,
    format: SubtitleFormat,
    fallbackHeaders?: Record<string, string> | null,
    fallbackUrls?: string[] | null
  ) =>
    isTauriRuntime()
      ? invoke<string>("register_proxy_subtitle", {
          url,
          headers,
          fallbackHeaders: fallbackHeaders ?? null,
          fallbackUrls: fallbackUrls ?? null,
          format,
        })
      : mockApi.registerProxySubtitle(url),
  fetchSubtitleVtt: (
    url: string,
    headers: Record<string, string>,
    format: SubtitleFormat,
    fallbackHeaders?: Record<string, string> | null,
    fallbackUrls?: string[] | null
  ) =>
    isTauriRuntime()
      ? invoke<string>("fetch_subtitle_vtt", {
          url,
          headers,
          fallbackHeaders: fallbackHeaders ?? null,
          fallbackUrls: fallbackUrls ?? null,
          format,
        })
      : mockApi.fetchSubtitleVtt(url),
  convertInlineSubtitleVtt: (content: string, format: SubtitleFormat) =>
    isTauriRuntime()
      ? invoke<string>("convert_inline_subtitle_vtt", { content, format })
      : mockApi.convertInlineSubtitleVtt(content),
  searchExternalSubtitles: (query: ExternalSubtitleQuery) =>
    isTauriRuntime()
      ? invoke<SubtitleTrack[]>("search_external_subtitles", { ...query })
      : mockApi.searchExternalSubtitles(),
  registerInlineSubtitle: (content: string, format: SubtitleFormat) =>
    isTauriRuntime()
      ? invoke<string>("register_inline_subtitle", { content, format })
      : mockApi.registerInlineSubtitle(content, format),

  // libmpv Controls
  mpvLoad: (params: {
    url: string;
    headers: Record<string, string>;
    resumePositionMs: number;
    subtitles: SubtitleTrack[];
    subtitleAppearance: SubtitleAppearance;
    topInsetLogical?: number;
  }) =>
    isTauriRuntime()
      ? invoke<void>("mpv_load", params)
      : mockApi.mpvLoad(),
  mpvSetPaused: (paused: boolean) =>
    isTauriRuntime()
      ? invoke<void>("mpv_set_paused", { paused })
      : mockApi.mpvSetPaused(),
  mpvSeek: (positionMs: number) =>
    isTauriRuntime()
      ? invoke<void>("mpv_seek", { positionMs })
      : mockApi.mpvSeek(),
  mpvSetVolume: (volume: number) =>
    isTauriRuntime()
      ? invoke<void>("mpv_set_volume", { volume })
      : mockApi.mpvSetVolume(),
  mpvSetSpeed: (speed: number) =>
    isTauriRuntime()
      ? invoke<void>("mpv_set_speed", { speed })
      : mockApi.mpvSetSpeed(),
  mpvSelectSubtitle: (trackId: number | null) =>
    isTauriRuntime()
      ? invoke<void>("mpv_select_subtitle", { trackId })
      : mockApi.mpvSelectSubtitle(),
  mpvSelectAudio: (trackId: number | null) =>
    isTauriRuntime()
      ? invoke<void>("mpv_select_audio", { trackId })
      : mockApi.mpvSelectAudio(),
  mpvAddSubtitle: (
    url: string,
    headers: Record<string, string>,
    options?: {
      fallbackHeaders?: Record<string, string> | null;
      fallbackUrls?: string[] | null;
      format?: SubtitleFormat;
      label?: string;
      lang?: string;
    }
  ) =>
    isTauriRuntime()
      ? invoke<void>("mpv_add_subtitle", {
          url,
          headers,
          fallbackHeaders: options?.fallbackHeaders ?? null,
          fallbackUrls: options?.fallbackUrls ?? null,
          format: options?.format ?? null,
          label: options?.label ?? null,
          lang: options?.lang ?? null,
        })
      : mockApi.mpvAddSubtitle(),
  mpvSetSubDelay: (delaySecs: number) =>
    isTauriRuntime()
      ? invoke<void>("mpv_set_sub_delay", { delaySecs })
      : mockApi.mpvSetSubDelay(),
  mpvSetAudioDelay: (delaySecs: number) =>
    isTauriRuntime()
      ? invoke<void>("mpv_set_audio_delay", { delaySecs })
      : mockApi.mpvSetAudioDelay(),
  setSystemVolume: (volume: number) =>
    isTauriRuntime()
      ? invoke<boolean>("set_system_volume", { volume })
      : mockApi.setSystemVolume(),
  getSystemVolume: () =>
    isTauriRuntime()
      ? invoke<number | null>("get_system_volume")
      : mockApi.getSystemVolume(),
  mpvUpdateSubtitleAppearance: (appearance: SubtitleAppearance) =>
    isTauriRuntime()
      ? invoke<void>("mpv_update_subtitle_appearance", { appearance })
      : Promise.resolve(),
  mpvStop: () =>
    isTauriRuntime() ? invoke<void>("mpv_stop") : mockApi.mpvStop(),
  mpvSetViewport: (topInsetLogical: number) =>
    isTauriRuntime()
      ? invoke<void>("mpv_set_viewport", { topInsetLogical })
      : mockApi.mpvSetViewport(),
  mpvGetState: () =>
    isTauriRuntime()
      ? invoke<MpvPlaybackState>("mpv_get_state")
      : mockApi.mpvGetState(),
  onMpvState: (handler: (state: MpvPlaybackState) => void): Promise<UnlistenFn> =>
    isTauriRuntime()
      ? listen<MpvPlaybackState>("mpv-state", (event) => handler(event.payload))
      : Promise.resolve(() => {}),
  onMpvSubtitleError: (
    handler: (err: MpvSubtitleError) => void
  ): Promise<UnlistenFn> =>
    isTauriRuntime()
      ? listen<MpvSubtitleError>("mpv-subtitle-error", (event) =>
          handler(event.payload)
        )
      : Promise.resolve(() => {}),

  // LAN Device Sync & Backup
  discoverTvDevices: () =>
    isTauriRuntime()
      ? invoke<DiscoveredDevice[]>("discover_tv_devices")
      : mockApi.discoverTvDevices(),
  pairTvDevice: (host: string, port: number, pin: string) =>
    isTauriRuntime()
      ? invoke<PairedDevice>("pair_tv_device", { host, port, pin })
      : mockApi.pairTvDevice(),
  getPairedDevices: () =>
    isTauriRuntime()
      ? invoke<PairedDevice[]>("get_paired_devices")
      : mockApi.getPairedDevices(),
  removePairedDevice: (id: string) =>
    isTauriRuntime()
      ? invoke<void>("remove_paired_device", { id })
      : mockApi.removePairedDevice(),
  syncWithTv: (deviceId: string) =>
    isTauriRuntime()
      ? invoke<SyncSummary>("sync_with_tv", { deviceId })
      : mockApi.syncWithTv(),
  sendSourceUrlToTv: (host: string, port: number, url: string) =>
    isTauriRuntime()
      ? invoke<string>("send_source_url_to_tv", { host, port, url })
      : mockApi.sendSourceUrlToTv(),
  getSyncServerInfo: () =>
    isTauriRuntime()
      ? invoke<LocalSyncServerInfo>("get_sync_server_info")
      : mockApi.getSyncServerInfo(),
  startSyncServer: () =>
    isTauriRuntime()
      ? invoke<LocalSyncServerInfo>("start_sync_server")
      : mockApi.startSyncServer(),
  stopSyncServer: () =>
    isTauriRuntime()
      ? invoke<void>("stop_sync_server")
      : mockApi.stopSyncServer(),
  regenerateSyncPin: () =>
    isTauriRuntime()
      ? invoke<LocalSyncServerInfo>("regenerate_sync_pin")
      : mockApi.regenerateSyncPin(),
  syncAllPairedDevices: () =>
    isTauriRuntime()
      ? invoke<DeviceSyncOutcome[]>("sync_all_paired_devices")
      : mockApi.syncAllPairedDevices(),
  exportBackupJson: () =>
    isTauriRuntime()
      ? invoke<string>("export_backup_json")
      : mockApi.exportBackupJson(),
  importBackupJson: (json: string) =>
    isTauriRuntime()
      ? invoke<SyncSummary>("import_backup_json", { json })
      : mockApi.importBackupJson(),

  // Cloud Sync (Supabase - Optional)
  cloudSyncStatus: () =>
    isTauriRuntime()
      ? invoke<CloudSyncStatus>("cloud_sync_status")
      : mockApi.cloudSyncStatus(),
  cloudSignUp: (email: string, password: string) =>
    isTauriRuntime()
      ? invoke<CloudAuthResult>("cloud_sign_up", { email, password })
      : mockApi.cloudSignUp(email, password),
  cloudSignIn: (email: string, password: string) =>
    isTauriRuntime()
      ? invoke<CloudAuthResult>("cloud_sign_in", { email, password })
      : mockApi.cloudSignIn(email, password),
  cloudSignOut: () =>
    isTauriRuntime()
      ? invoke<CloudSyncStatus>("cloud_sign_out")
      : mockApi.cloudSignOut(),
  cloudSyncNow: () =>
    isTauriRuntime()
      ? invoke<CloudSyncResult>("cloud_sync_now")
      : mockApi.cloudSyncNow(),
  cloudApproveDeviceCode: (code: string) =>
    isTauriRuntime()
      ? invoke<boolean>("cloud_approve_device_code", { code })
      : mockApi.cloudApproveDeviceCode(code),

  // Auto-Updater & LAN TV APK Relay
  checkForUpdates: () =>
    isTauriRuntime()
      ? invoke<UpdateCheckResult>("check_for_updates")
      : mockApi.checkForUpdates(),
  downloadAndInstallUpdate: (asset: UpdateAsset, targetVersion: string) =>
    isTauriRuntime()
      ? invoke<UpdateInstallOutcome>("download_and_install_update", {
          asset,
          targetVersion,
        })
      : Promise.reject(
          new Error("Desktop updater is only available inside the Tauri app.")
        ),
  pushUpdateToTv: (
    deviceId: string,
    androidAsset: UpdateAsset,
    targetVersion: string
  ) =>
    isTauriRuntime()
      ? invoke<string>("push_update_to_tv", {
          deviceId,
          androidAsset,
          targetVersion,
        })
      : Promise.reject(
          new Error("Desktop updater is only available inside the Tauri app.")
        ),
  onUpdateProgress: (
    handler: (event: UpdateProgressEvent) => void
  ): Promise<UnlistenFn> =>
    isTauriRuntime()
      ? listen<UpdateProgressEvent>("app-update-progress", (event) =>
          handler(event.payload)
        )
      : Promise.resolve(() => {}),
};
