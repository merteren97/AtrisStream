export type MediaType = "MOVIE" | "TV" | "ANIME" | "LIVE";
export type StreamFormat = "HLS" | "DASH" | "MP4" | "UNKNOWN";
export type SubtitleFormat = "VTT" | "SRT" | "ASS";
export type SourceDriverType = "BUILTIN" | "JSON_MANIFEST" | "JS_PLUGIN";
export type PlayerEngine = "libmpv" | "webview";

export interface MediaCard {
  id: string;
  sourceId: string;
  title: string;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  type: MediaType;
  year?: number | null;
  rating?: number | null;
  subtitle?: string | null;
}

export interface HomeSection {
  title: string;
  items: MediaCard[];
}

export interface PagedResult<T> {
  items: T[];
  page: number;
  hasNextPage: boolean;
}

export interface Episode {
  id: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  overview?: string | null;
  thumbnailUrl?: string | null;
  runtimeMinutes?: number | null;
  isReleased?: boolean;
}

export interface Season {
  seasonNumber: number;
  name: string;
  episodeCount?: number | null;
  posterUrl?: string | null;
  episodes: Episode[];
}

export interface BrowsePreset {
  id: string;
  label: string;
  labelKey?: string | null;
  mediaTypes: MediaType[];
  isDefault?: boolean;
}

export interface BrowseFilter {
  presetId?: string | null;
  genre?: string | null;
  year?: number | null;
  status?: string | null;
}

export interface ExternalIds {
  anilistId?: number | null;
  malId?: number | null;
  tmdbId?: number | null;
  imdbId?: string | null;
  livechartId?: number | null;
}

export interface MediaDetails {
  id: string;
  sourceId: string;
  title: string;
  type: MediaType;
  description?: string | null;
  posterUrl?: string | null;
  backdropUrl?: string | null;
  year?: number | null;
  rating?: number | null;
  genres: string[];
  cast: string[];
  runtimeMinutes?: number | null;
  seasons: Season[];
  browserPlaybackUrl?: string | null;
  externalIds?: ExternalIds | null;
  altTitles?: string[];
}

export interface StreamSource {
  url: string;
  quality: string;
  format: StreamFormat;
  serverName: string;
  audioLang?: string | null;
  headers: Record<string, string>;
}

export interface SubtitleTrack {
  url: string;
  language: string;
  label: string;
  format: SubtitleFormat;
  headers: Record<string, string>;
  isExternal: boolean;
  fallbackUrls?: string[];
}

export interface ExternalSubtitleQuery {
  title: string;
  mediaType: MediaType;
  season?: number | null;
  episode?: number | null;
  anilistId?: number | null;
  imdbId?: string | null;
  lang?: string | null;
}

export interface StreamResult {
  streams: StreamSource[];
  subtitles: SubtitleTrack[];
}

export interface InstalledSource {
  id: string;
  name: string;
  version: string;
  baseUrl: string;
  manifestUrl?: string | null;
  driverType: SourceDriverType;
  enabled: boolean;
  isBuiltIn: boolean;
  supportedTypes: MediaType[];
  languages: string[];
  rawConfig?: string | null;
  addedAt: number;
  repoUrl?: string | null;
  sha256?: string | null;
  status?: string | null;
  playbackMode?: string | null;
}

export interface SourceRepository {
  url: string;
  name: string;
  description?: string | null;
  homepage?: string | null;
  version?: string | null;
  addedAt: number;
  lastSyncedAt: number;
  lastError?: string | null;
}

export type RepoSourceInstallState =
  | "notInstalled"
  | "installed"
  | "updateAvailable";

export interface RepoCatalogSource {
  id: string;
  name: string;
  description?: string | null;
  version: string;
  driverType: SourceDriverType;
  manifestUrl: string;
  iconUrl?: string | null;
  supportedTypes: MediaType[];
  languages: string[];
  status?: string | null;
  playbackMode?: string | null;
  minAppVersion?: string | null;
  sha256?: string | null;
  installState: RepoSourceInstallState;
  installedVersion?: string | null;
  enabled?: boolean | null;
}

export interface SourceRepositoryView {
  repository: SourceRepository;
  sources: RepoCatalogSource[];
  updateCount: number;
}

export interface SourceHealthResult {
  ok: boolean;
  latencyMs: number;
  itemCount: number;
  error?: string | null;
}

export interface SourceSearchResult {
  sourceId: string;
  sourceName: string;
  result: PagedResult<MediaCard>;
}

export interface WatchProgress {
  mediaId: string;
  sourceId: string;
  type: MediaType;
  title: string;
  posterUrl?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  positionMs: number;
  durationMs: number;
  updatedAt: number;
  isCompleted: boolean;
  canonicalId?: string | null;
}

export interface WatchlistItem {
  mediaId: string;
  sourceId: string;
  type: MediaType;
  title: string;
  posterUrl?: string | null;
  year?: number | null;
  rating?: number | null;
  addedAt: number;
  lastWatchedSeason?: number | null;
  lastWatchedEpisode?: number | null;
  knownEpisodeCount?: number;
  latestAvailableSeason?: number | null;
  latestAvailableEpisode?: number | null;
  latestEpisodeCount?: number;
  unwatchedAheadCount?: number;
  hasNewEpisode?: boolean;
  lastCheckedAt?: number;
  canonicalId?: string | null;
  externalIds?: ExternalIds | null;
  nextAiringAt?: number | null;
  nextAiringEpisode?: number | null;
}

export interface MediaSourceLink {
  sourceId: string;
  mediaId: string;
  canonicalId: string;
  mediaType: MediaType;
  sourceTitle?: string | null;
  matchKind: string;
  episodeOffset: number;
  linkedAt: number;
}

export interface SourceSwitchCandidate {
  card: MediaCard;
  sourceName: string;
  matchScore: number;
  isExactIdMatch: boolean;
}

export interface SourceSwitchResult {
  canonicalId: string;
  newSourceId: string;
  newMediaId: string;
  migratedProgressCount: number;
  watchlistUpdated: boolean;
}

export type AnimeSeason = "WINTER" | "SPRING" | "SUMMER" | "FALL";

export interface AnimeScheduleItem {
  id: string;
  title: string;
  englishTitle?: string | null;
  romajiTitle?: string | null;
  nativeTitle?: string | null;
  altTitles: string[];
  posterUrl?: string | null;
  bannerUrl?: string | null;
  format?: string | null;
  season?: AnimeSeason | null;
  seasonYear?: number | null;
  episodes?: number | null;
  nextAiringEpisode?: number | null;
  nextAiringAt?: number | null;
  rating?: number | null;
  popularity?: number | null;
  studios: string[];
  genres: string[];
  description?: string | null;
  externalIds: ExternalIds;
  providerSource: string;
  isInWatchlist: boolean;
  linkedSourceId?: string | null;
  linkedMediaId?: string | null;
}

export interface AnimeScheduleResponse {
  items: AnimeScheduleItem[];
  season?: AnimeSeason | null;
  seasonYear?: number | null;
  providerUsed: string;
  cachedAt: number;
}

export interface AddScheduleAnimeResult {
  status: "MATCHED" | "LINKED" | "NEEDS_SELECTION" | "SAVED_PENDING";
  canonicalId?: string | null;
  matchedSourceId?: string | null;
  matchedMediaId?: string | null;
  matchedSourceName?: string | null;
  matchedTitle?: string | null;
  candidates: SourceSwitchCandidate[];
}

export interface SubtitleAppearance {
  fontSizeSp: number;
  textColorArgb: number;
  backgroundColorArgb: number;
  edgeType: number;
  verticalOffsetPct?: number;
}

export type CategoryType = "MOVIE" | "TV" | "ANIME";
export type DefaultCategory = "HOME" | CategoryType;

export interface AppPreferences {
  playerEngine: PlayerEngine;
  hardwareDecoding: boolean;
  preferredQuality: string;
  preferredSubtitleLang: string;
  preferredAudioLang: string;
  autoPlayNext: boolean;
  playerLayout: "center" | "dock" | "rail";
  ambientVideo: boolean;
  rememberLastSubtitleLang?: boolean;
  accentTheme?: string;
  language: "tr" | "en";
  subtitleAppearance: SubtitleAppearance;
  primaryMovieSourceId?: string | null;
  primaryTvSourceId?: string | null;
  primaryAnimeSourceId?: string | null;
  trackSeriesNewEpisodes?: boolean;
  categoryOrder?: CategoryType[] | null;
  defaultCategory?: DefaultCategory | null;
  hasSeenCategoryOrderHint?: boolean;
  manualAudioSync?: boolean;
  audioSyncOffsetMs?: number;
}

export interface PlayerCapabilities {
  libmpvAvailable: boolean;
  libmpvVersion?: string | null;
  installHint?: string | null;
  libmpvPath?: string | null;
  webviewProxyPort?: number;
}

export interface ProxyStatus {
  alive: boolean;
  restarted: boolean;
  port: number;
  baseUrl: string;
}

export interface MpvAudioTrack {
  original?: boolean;
  id: number;
  title?: string | null;
  lang?: string | null;
  selected: boolean;
}

export interface MpvSubtitleTrack {
  id: number;
  title?: string | null;
  lang?: string | null;
  selected: boolean;
  external?: boolean;
  externalFilename?: string | null;
}

export interface MpvSubtitleError {
  url: string;
  label: string;
  code: number;
}

export interface MpvPlaybackState {
  active?: boolean;
  paused: boolean;
  positionMs: number;
  durationMs: number;
  volume: number;
  speed: number;
  buffering: boolean;
  eofReached: boolean;
  activeSubtitleId?: number | null;
  audioTracks?: MpvAudioTrack[];
  subTracks?: MpvSubtitleTrack[];
  error?: string | null;
}

export interface DiscoveredDevice {
  name: string;
  host: string;
  port: number;
  version: string;
  platform?: string | null;
}

export interface PairedDevice {
  id: string;
  name: string;
  host: string;
  port: number;
  token: string;
  lastSyncedAt?: number | null;
  platform?: string | null;
}

export interface SyncSummary {
  pushedSources: number;
  pulledSources: number;
  mergedProgress: number;
  mergedWatchlist: number;
}

export interface LocalSyncServerInfo {
  running: boolean;
  deviceName: string;
  host: string;
  hosts: string[];
  port: number;
  pin: string;
  version: string;
}

export interface DeviceSyncOutcome {
  deviceId: string;
  deviceName: string;
  ok: boolean;
  summary?: SyncSummary | null;
  error?: string | null;
}

export interface PlayerSession {
  sourceId: string;
  mediaId: string;
  mediaType: MediaType;
  title: string;
  posterUrl?: string | null;
  seasonNumber?: number | null;
  episodeNumber?: number | null;
  episodeTitle?: string | null;
  resumePositionMs: number;
  episodes?: Episode[];
  seasons?: Season[];
}

export interface UpdateAsset {
  fileName: string;
  url: string;
  sha256: string;
  size: number;
  versionCode?: number | null;
  signingCertSha256?: string | null;
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  tag: string;
  updateAvailable: boolean;
  publishedAt: string;
  releaseNotes: string;
  releaseUrl: string;
  desktopAsset?: UpdateAsset | null;
  androidTvAsset?: UpdateAsset | null;
  mobileAsset?: UpdateAsset | null;
  iosUnsignedIpa?: UpdateAsset | null;
  altstoreSourceUrl?: string | null;
  source: string;
}

export interface UpdateProgressEvent {
  stage: string;
  downloadedBytes: number;
  totalBytes?: number | null;
  percent?: number | null;
  message: string;
  target?: "desktop" | "tv" | string | null;
}

export interface UpdateInstallOutcome {
  installerLaunched: boolean;
  filePath: string;
  sha256Verified: boolean;
  message: string;
}

export interface CloudSyncStatus {
  signedIn: boolean;
  email?: string | null;
  userId?: string | null;
  lastSyncedAt?: number | null;
  lastError?: string | null;
}

export interface CloudAuthResult {
  status: CloudSyncStatus;
  emailConfirmationRequired: boolean;
}

export interface CloudSyncResult {
  pushedCount: number;
  pulledCount: number;
  serverTimeMs: number;
  status: CloudSyncStatus;
}
