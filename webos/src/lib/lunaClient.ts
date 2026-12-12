import {
  AnimeScheduleResponse,
  AnimeSeason,
  AppPreferences,
  BrowseFilter,
  BrowsePreset,
  DeviceSyncOutcome,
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
  PagedResult,
  PairedDevice,
  SourceHealthResult,
  SourceRepositoryView,
  SourceSearchResult,
  SourceSwitchCandidate,
  SourceSwitchResult,
  StreamResult,
  SubtitleFormat,
  SubtitleTrack,
  SyncSummary,
  WatchlistItem,
  WatchProgress,
} from "../types";

interface WebOsBridge {
  platformBack?: () => void;
  service?: {
    request: (
      uri: string,
      opts: {
        method: string;
        parameters?: Record<string, unknown>;
        onSuccess?: (res: { returnValue?: boolean; result?: unknown; errorText?: string }) => void;
        onFailure?: (err: { errorText?: string }) => void;
      }
    ) => void;
  };
}

const SERVICE_URI = "luna://com.atrishub.atrisstream.webos.service";
const DEV_RPC_BASE =
  (import.meta as unknown as { env?: Record<string, string> }).env?.VITE_WEBOS_RPC_URL ||
  "http://127.0.0.1:8789";

function getWebOsBridge(): WebOsBridge | undefined {
  return (window as unknown as { webOS?: WebOsBridge }).webOS;
}

export function platformExit(): void {
  const bridge = getWebOsBridge();
  if (bridge && typeof bridge.platformBack === "function") {
    bridge.platformBack();
    return;
  }
  window.close();
}

async function callService<T>(
  method: string,
  parameters: Record<string, unknown> = {}
): Promise<T> {
  const bridge = getWebOsBridge();
  if (bridge && bridge.service && typeof bridge.service.request === "function") {
    return new Promise<T>((resolve, reject) => {
      bridge.service!.request(SERVICE_URI, {
        method,
        parameters,
        onSuccess: (res) => {
          if (res && res.returnValue === false) {
            reject(new Error(res.errorText || `Luna error in ${method}`));
          } else {
            resolve((res?.result ?? res) as T);
          }
        },
        onFailure: (err) => {
          reject(new Error(err?.errorText || `Luna failure in ${method}`));
        },
      });
    });
  }

  const resp = await fetch(`${DEV_RPC_BASE}/rpc/${encodeURIComponent(method)}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(parameters),
  });
  const payload = (await resp.json()) as {
    returnValue?: boolean;
    result?: T;
    errorText?: string;
  };
  if (!payload.returnValue) {
    throw new Error(payload.errorText || `RPC error in ${method}`);
  }
  return payload.result as T;
}

export const tvApi = {
  ping: () => callService<{ ok: boolean; version: string; proxyPort: number }>("ping"),
  getSources: () => callService<InstalledSource[]>("getSources"),
  addSourceFromUrl: (url: string) => callService<InstalledSource[]>("addSourceFromUrl", { url }),
  setSourceEnabled: (id: string, enabled: boolean) =>
    callService<boolean>("setSourceEnabled", { id, enabled }),
  removeSource: (id: string) => callService<boolean>("removeSource", { id }),
  testSource: (id: string) => callService<SourceHealthResult>("testSource", { id }),
  getSourceRepositories: () => callService<SourceRepositoryView[]>("getSourceRepositories"),
  addSourceRepository: (url: string) =>
    callService<SourceRepositoryView>("addSourceRepository", { url }),
  refreshSourceRepository: (url: string) =>
    callService<SourceRepositoryView>("refreshSourceRepository", { url }),
  refreshAllSourceRepositories: () =>
    callService<SourceRepositoryView[]>("refreshAllSourceRepositories"),
  removeSourceRepository: (url: string, removeInstalledSources: boolean) =>
    callService<boolean>("removeSourceRepository", { url, removeInstalledSources }),
  installSourceFromRepo: (repoUrl: string, sourceId: string) =>
    callService<InstalledSource>("installSourceFromRepo", { repoUrl, sourceId }),
  updateAllSourcesFromRepo: (repoUrl: string) =>
    callService<InstalledSource[]>("updateAllSourcesFromRepo", { repoUrl }),

  getHome: (sourceId?: string | null) =>
    callService<HomeSection[]>("getHome", { sourceId: sourceId ?? null }),
  getBrowsePresets: (sourceId: string, mediaType: MediaType) =>
    callService<BrowsePreset[]>("getBrowsePresets", { sourceId, mediaType }),
  browseMedia: (
    sourceId: string,
    mediaType: MediaType,
    page = 1,
    filter?: BrowseFilter | null
  ) =>
    callService<PagedResult<MediaCard>>("browseMedia", {
      sourceId,
      mediaType,
      page,
      filter: filter ?? null,
    }),
  searchMedia: (query: string, page = 1, sourceId?: string | null) =>
    callService<SourceSearchResult[]>("searchMedia", {
      query,
      page,
      sourceId: sourceId ?? null,
    }),
  getDetails: (sourceId: string, mediaId: string, mediaType: MediaType) =>
    callService<MediaDetails>("getDetails", { sourceId, mediaId, mediaType }),
  getEpisodes: (sourceId: string, mediaId: string, season: number) =>
    callService<Episode[]>("getEpisodes", { sourceId, mediaId, season }),
  getStreams: (
    sourceId: string,
    mediaId: string,
    mediaType: MediaType,
    season?: number | null,
    episode?: number | null
  ) =>
    callService<StreamResult>("getStreams", {
      sourceId,
      mediaId,
      mediaType,
      season: season ?? null,
      episode: episode ?? null,
    }),

  searchSourceSwitchCandidates: (params: {
    currentSourceId: string;
    mediaType: MediaType;
    title: string;
    targetSourceId?: string | null;
  }) => callService<SourceSwitchCandidate[]>("searchSourceSwitchCandidates", params),
  switchMediaSource: (params: {
    fromSourceId: string;
    fromMediaId: string;
    toSourceId: string;
    toMediaId: string;
    mediaType: MediaType;
    toTitle: string;
    toPosterUrl?: string | null;
    externalIds?: ExternalIds | null;
  }) => callService<SourceSwitchResult>("switchMediaSource", params),
  getMediaSourceLinks: (sourceId: string, mediaId: string) =>
    callService<MediaSourceLink[]>("getMediaSourceLinks", { sourceId, mediaId }),

  getSeasonalAnime: (season: AnimeSeason, year: number) =>
    callService<AnimeScheduleResponse>("getSeasonalAnime", { season, year }),
  getWeeklyAnimeSchedule: () =>
    callService<AnimeScheduleResponse>("getWeeklyAnimeSchedule"),

  getContinueWatching: (limit = 20) =>
    callService<WatchProgress[]>("getContinueWatching", { limit }),
  getLatestProgress: (sourceId: string, mediaId: string) =>
    callService<WatchProgress | null>("getLatestProgress", { sourceId, mediaId }),
  getAllProgress: (sourceId: string, mediaId: string) =>
    callService<WatchProgress[]>("getAllProgress", { sourceId, mediaId }),
  saveWatchProgress: (progress: WatchProgress) =>
    callService<boolean>("saveWatchProgress", { progress }),
  markWatchProgressCompleted: (
    sourceId: string,
    mediaId: string,
    seasonNumber?: number | null,
    episodeNumber?: number | null
  ) =>
    callService<boolean>("markWatchProgressCompleted", {
      sourceId,
      mediaId,
      seasonNumber: seasonNumber ?? null,
      episodeNumber: episodeNumber ?? null,
    }),
  setEpisodeCompleted: (params: {
    sourceId: string;
    mediaId: string;
    mediaType: MediaType;
    title: string;
    posterUrl?: string | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    completed: boolean;
  }) => callService<boolean>("setEpisodeCompleted", params),
  deleteWatchProgress: (
    sourceId: string,
    mediaId: string,
    seasonNumber?: number | null,
    episodeNumber?: number | null
  ) =>
    callService<boolean>("deleteWatchProgress", {
      sourceId,
      mediaId,
      seasonNumber: seasonNumber ?? null,
      episodeNumber: episodeNumber ?? null,
    }),

  getWatchlist: () => callService<WatchlistItem[]>("getWatchlist"),
  isSavedToWatchlist: (sourceId: string, mediaId: string) =>
    callService<boolean>("isSavedToWatchlist", { sourceId, mediaId }),
  toggleWatchlist: (item: WatchlistItem) => callService<boolean>("toggleWatchlist", { item }),
  refreshWatchlistEpisodes: () => callService<WatchlistItem[]>("refreshWatchlistEpisodes"),

  getPreferences: () => callService<AppPreferences>("getPreferences"),
  savePreferences: (prefs: Partial<AppPreferences>) =>
    callService<AppPreferences>("savePreferences", { prefs }),

  registerProxyStream: (url: string, headers: Record<string, string>) =>
    callService<string>("registerProxyStream", { url, headers }),
  registerProxySubtitle: (url: string, headers: Record<string, string>, format: SubtitleFormat) =>
    callService<string>("registerProxySubtitle", { url, headers, format }),
  searchExternalSubtitles: (query: ExternalSubtitleQuery) =>
    callService<SubtitleTrack[]>("searchExternalSubtitles", { ...query }),

  getSyncServerInfo: () => callService<LocalSyncServerInfo>("getSyncServerInfo"),
  regenerateSyncPin: () => callService<LocalSyncServerInfo>("regenerateSyncPin"),
  getPairedDevices: () => callService<PairedDevice[]>("getPairedDevices"),
  pairDevice: (host: string, port: number, pin: string) =>
    callService<PairedDevice>("pairDevice", { host, port, pin }),
  removePairedDevice: (id: string) => callService<boolean>("removePairedDevice", { id }),
  syncWithDevice: (deviceId: string) =>
    callService<SyncSummary>("syncWithDevice", { deviceId }),
  syncAllPairedDevices: () => callService<DeviceSyncOutcome[]>("syncAllPairedDevices"),
};
