import { scheduleLinks } from "./scheduleMatch";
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
  HomeSection,
  InstalledSource,
  LocalSyncServerInfo,
  MediaCard,
  MediaDetails,
  MediaSourceLink,
  MediaType,
  MpvPlaybackState,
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
  SubtitleFormat,
  SubtitleTrack,
  SyncSummary,
  UpdateCheckResult,
  WatchlistItem,
  WatchProgress,
} from "../types/models";

function makePosterSvg(
  title: string,
  accentA: string,
  accentB: string,
  tag: string
): string {
  const safeTitle = title
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .slice(0, 28);
  const safeTag = tag.replace(/&/g, "&amp;");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="600" viewBox="0 0 400 600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${accentA}"/>
      <stop offset="55%" stop-color="#141923"/>
      <stop offset="100%" stop-color="${accentB}"/>
    </linearGradient>
    <radialGradient id="glow" cx="75%" cy="22%" r="55%">
      <stop offset="0%" stop-color="${accentA}" stop-opacity="0.5"/>
      <stop offset="100%" stop-color="#0B0E14" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="400" height="600" fill="url(#bg)"/>
  <rect width="400" height="600" fill="url(#glow)"/>
  <circle cx="310" cy="130" r="110" fill="${accentA}" fill-opacity="0.14"/>
  <circle cx="70" cy="430" r="140" fill="${accentB}" fill-opacity="0.16"/>
  <rect x="28" y="34" width="96" height="28" rx="14" fill="#0B0E14" fill-opacity="0.65"/>
  <text x="76" y="53" text-anchor="middle" font-family="system-ui,sans-serif" font-size="12" font-weight="700" fill="#38BDF8">${safeTag}</text>
  <rect x="0" y="420" width="400" height="180" fill="#0B0E14" fill-opacity="0.55"/>
  <text x="28" y="510" font-family="system-ui,sans-serif" font-size="26" font-weight="800" fill="#F8FAFC">${safeTitle}</text>
  <rect x="28" y="530" width="84" height="4" rx="2" fill="#38BDF8"/>
</svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

function futureEpochSec(daysOffset: number, hour: number, minute: number): number {
  const d = new Date();
  d.setDate(d.getDate() + daysOffset);
  d.setHours(hour, minute, 0, 0);
  if (d.getTime() <= Date.now() + 5 * 60 * 1000) {
    d.setDate(d.getDate() + 7);
  }
  return Math.floor(d.getTime() / 1000);
}

// ---------- In-memory state ----------

let mockPrefs: AppPreferences = {
  playerEngine: "webview",
  hardwareDecoding: true,
  preferredQuality: "1080p",
  preferredSubtitleLang: "tr",
  preferredAudioLang: "",
  autoPlayNext: true,
  ambientVideo: false,
  playerLayout: "center",
  rememberLastSubtitleLang: true,
  language: "tr",
  subtitleAppearance: {
    fontSizeSp: 20,
    textColorArgb: 0xffffffff,
    backgroundColorArgb: 0x80000000,
    edgeType: 1,
    verticalOffsetPct: 8,
  },
  primaryMovieSourceId: null,
  primaryTvSourceId: null,
  primaryAnimeSourceId: null,
  trackSeriesNewEpisodes: true,
  categoryOrder: null,
  defaultCategory: null,
  hasSeenCategoryOrderHint: false,
};

const mockSources: InstalledSource[] = [
  {
    id: "builtin_movy_sx",
    name: "Movy.sx (TR)",
    version: "1.4.0",
    baseUrl: "https://movy.sx",
    driverType: "BUILTIN",
    enabled: true,
    isBuiltIn: true,
    supportedTypes: ["MOVIE", "TV"],
    languages: ["tr", "en"],
    addedAt: Date.now() - 86400_000 * 30,
    status: "stable",
  },
  {
    id: "builtin_hdfilm",
    name: "HDFilm (TR)",
    version: "1.2.0",
    baseUrl: "https://hdfilm.example",
    driverType: "BUILTIN",
    enabled: true,
    isBuiltIn: true,
    supportedTypes: ["MOVIE", "TV"],
    languages: ["tr"],
    addedAt: Date.now() - 86400_000 * 20,
    status: "stable",
  },
  {
    id: "builtin_reanime",
    name: "ReAnime",
    version: "2.1.0",
    baseUrl: "https://reanime.example",
    driverType: "BUILTIN",
    enabled: true,
    isBuiltIn: true,
    supportedTypes: ["ANIME"],
    languages: ["tr", "ja"],
    addedAt: Date.now() - 86400_000 * 25,
    status: "stable",
  },
  {
    id: "builtin_animex",
    name: "AnimeX",
    version: "1.8.0",
    baseUrl: "https://animex.example",
    driverType: "BUILTIN",
    enabled: true,
    isBuiltIn: true,
    supportedTypes: ["ANIME"],
    languages: ["tr", "en", "ja"],
    addedAt: Date.now() - 86400_000 * 15,
    status: "stable",
  },
];

const mockPresets: Record<string, BrowsePreset[]> = {
  "builtin_movy_sx:MOVIE": [
    { id: "popular", label: "En Popüler", labelKey: "popular", mediaTypes: ["MOVIE"], isDefault: true },
    { id: "latest", label: "En Son Çıkan", labelKey: "latest", mediaTypes: ["MOVIE"] },
    { id: "trending", label: "Trend", labelKey: "trending", mediaTypes: ["MOVIE"] },
    { id: "top_rated", label: "En Yüksek Puanlı", labelKey: "top_rated", mediaTypes: ["MOVIE"] },
  ],
  "builtin_movy_sx:TV": [
    { id: "popular", label: "En Popüler", labelKey: "popular", mediaTypes: ["TV"], isDefault: true },
    { id: "recent", label: "Son Yayınlananlar", labelKey: "recent", mediaTypes: ["TV"] },
    { id: "trending", label: "Trend", labelKey: "trending", mediaTypes: ["TV"] },
    { id: "top_rated", label: "En Yüksek Puanlı", labelKey: "top_rated", mediaTypes: ["TV"] },
  ],
  "builtin_hdfilm:MOVIE": [
    { id: "trending", label: "Trend", labelKey: "trending", mediaTypes: ["MOVIE"], isDefault: true },
    { id: "popular", label: "En Popüler", labelKey: "popular", mediaTypes: ["MOVIE"] },
    { id: "latest", label: "En Son Çıkan", labelKey: "latest", mediaTypes: ["MOVIE"] },
  ],
  "builtin_hdfilm:TV": [
    { id: "popular", label: "En Popüler", labelKey: "popular", mediaTypes: ["TV"], isDefault: true },
    { id: "latest", label: "En Son Çıkan", labelKey: "latest", mediaTypes: ["TV"] },
  ],
  "builtin_reanime:ANIME": [
    { id: "airing", label: "Yayında", labelKey: "airing", mediaTypes: ["ANIME"], isDefault: true },
    { id: "popular", label: "En Popüler", labelKey: "popular", mediaTypes: ["ANIME"] },
    { id: "recent", label: "Son Yayınlananlar", labelKey: "recent", mediaTypes: ["ANIME"] },
    { id: "top_rated", label: "En Yüksek Puanlı", labelKey: "top_rated", mediaTypes: ["ANIME"] },
  ],
  "builtin_animex:ANIME": [
    { id: "latest", label: "En Son Çıkan", labelKey: "latest", mediaTypes: ["ANIME"], isDefault: true },
    { id: "popular", label: "En Popüler", labelKey: "popular", mediaTypes: ["ANIME"] },
    { id: "trending", label: "Trend", labelKey: "trending", mediaTypes: ["ANIME"] },
  ],
};

// Catalog cards
const posterDune = makePosterSvg("Dune: Part Two", "#9A3412", "#1E293B", "MOVIE");
const posterInterstellar = makePosterSvg("Interstellar", "#1D4ED8", "#0F172A", "MOVIE");
const posterOppenheimer = makePosterSvg("Oppenheimer", "#B45309", "#18181B", "MOVIE");
const posterBladeRunner = makePosterSvg("Blade Runner 2049", "#0369A1", "#312E81", "MOVIE");
const posterSeverance = makePosterSvg("Severance", "#0F766E", "#0F172A", "SERIES");
const posterShogun = makePosterSvg("Shogun", "#991B1B", "#1E1B4B", "SERIES");
const posterFallout = makePosterSvg("Fallout", "#A16207", "#0F172A", "SERIES");
const posterAndor = makePosterSvg("Andor", "#374151", "#0C4A6E", "SERIES");

const posterSoloLeveling = makePosterSvg("Solo Leveling", "#2563EB", "#312E81", "ANIME");
const posterFrieren = makePosterSvg("Frieren: Beyond Journey", "#0EA5E9", "#1E293B", "ANIME");
const posterDandadan = makePosterSvg("Dandadan", "#DB2777", "#1E1B4B", "ANIME");
const posterJjk = makePosterSvg("Jujutsu Kaisen", "#7C3AED", "#0F172A", "ANIME");
const posterApothecary = makePosterSvg("The Apothecary Diaries", "#059669", "#1E293B", "ANIME");
const posterSakamoto = makePosterSvg("Sakamoto Days", "#EA580C", "#0F172A", "ANIME");
const posterKaiju = makePosterSvg("Kaiju No. 8", "#0891B2", "#172554", "ANIME");
const posterBlueBox = makePosterSvg("Blue Box", "#0284C7", "#1E3A8A", "ANIME");

const movieCardsMovy: MediaCard[] = [
  { id: "mov-dune-2", sourceId: "builtin_movy_sx", title: "Dune: Part Two", posterUrl: posterDune, type: "MOVIE", year: 2024, rating: 8.6 },
  { id: "mov-interstellar", sourceId: "builtin_movy_sx", title: "Interstellar", posterUrl: posterInterstellar, type: "MOVIE", year: 2014, rating: 8.7 },
  { id: "mov-oppenheimer", sourceId: "builtin_movy_sx", title: "Oppenheimer", posterUrl: posterOppenheimer, type: "MOVIE", year: 2023, rating: 8.4 },
  { id: "mov-br2049", sourceId: "builtin_movy_sx", title: "Blade Runner 2049", posterUrl: posterBladeRunner, type: "MOVIE", year: 2017, rating: 8.0 },
];

const movieCardsHdfilm: MediaCard[] = [
  { id: "hdf-dune-2", sourceId: "builtin_hdfilm", title: "Dune: Part Two", posterUrl: posterDune, type: "MOVIE", year: 2024, rating: 8.6 },
  { id: "hdf-interstellar", sourceId: "builtin_hdfilm", title: "Interstellar", posterUrl: posterInterstellar, type: "MOVIE", year: 2014, rating: 8.7 },
  { id: "hdf-oppenheimer", sourceId: "builtin_hdfilm", title: "Oppenheimer", posterUrl: posterOppenheimer, type: "MOVIE", year: 2023, rating: 8.4 },
];

const tvCardsMovy: MediaCard[] = [
  { id: "tv-severance", sourceId: "builtin_movy_sx", title: "Severance", posterUrl: posterSeverance, type: "TV", year: 2022, rating: 8.7 },
  { id: "tv-shogun", sourceId: "builtin_movy_sx", title: "Shogun", posterUrl: posterShogun, type: "TV", year: 2024, rating: 8.7 },
  { id: "tv-fallout", sourceId: "builtin_movy_sx", title: "Fallout", posterUrl: posterFallout, type: "TV", year: 2024, rating: 8.4 },
  { id: "tv-andor", sourceId: "builtin_movy_sx", title: "Andor", posterUrl: posterAndor, type: "TV", year: 2022, rating: 8.5 },
];

const tvCardsHdfilm: MediaCard[] = [
  { id: "hdf-severance", sourceId: "builtin_hdfilm", title: "Severance", posterUrl: posterSeverance, type: "TV", year: 2022, rating: 8.7 },
  { id: "hdf-shogun", sourceId: "builtin_hdfilm", title: "Shogun", posterUrl: posterShogun, type: "TV", year: 2024, rating: 8.7 },
  { id: "hdf-fallout", sourceId: "builtin_hdfilm", title: "Fallout", posterUrl: posterFallout, type: "TV", year: 2024, rating: 8.4 },
];

const animeCardsReanime: MediaCard[] = [
  { id: "re-solo-leveling", sourceId: "builtin_reanime", title: "Solo Leveling", posterUrl: posterSoloLeveling, type: "ANIME", year: 2025, rating: 8.7 },
  { id: "re-dandadan", sourceId: "builtin_reanime", title: "Dandadan", posterUrl: posterDandadan, type: "ANIME", year: 2024, rating: 8.6 },
  { id: "re-apothecary", sourceId: "builtin_reanime", title: "The Apothecary Diaries", posterUrl: posterApothecary, type: "ANIME", year: 2025, rating: 8.9 },
  { id: "re-jjk", sourceId: "builtin_reanime", title: "Jujutsu Kaisen", posterUrl: posterJjk, type: "ANIME", year: 2023, rating: 8.7 },
  { id: "re-sakamoto", sourceId: "builtin_reanime", title: "Sakamoto Days", posterUrl: posterSakamoto, type: "ANIME", year: 2025, rating: 8.2 },
  { id: "re-kaiju8", sourceId: "builtin_reanime", title: "Kaiju No. 8", posterUrl: posterKaiju, type: "ANIME", year: 2024, rating: 8.3 },
];

const animeCardsAnimex: MediaCard[] = [
  { id: "ax-solo-leveling", sourceId: "builtin_animex", title: "Ore dake Level Up na Ken (Solo Leveling)", posterUrl: posterSoloLeveling, type: "ANIME", year: 2025, rating: 8.7 },
  { id: "ax-frieren", sourceId: "builtin_animex", title: "Sousou no Frieren", posterUrl: posterFrieren, type: "ANIME", year: 2024, rating: 9.2 },
  { id: "ax-dandadan", sourceId: "builtin_animex", title: "Dandadan", posterUrl: posterDandadan, type: "ANIME", year: 2024, rating: 8.6 },
  { id: "ax-apothecary", sourceId: "builtin_animex", title: "Kusuriya no Hitorigoto", posterUrl: posterApothecary, type: "ANIME", year: 2025, rating: 8.9 },
  { id: "ax-sakamoto", sourceId: "builtin_animex", title: "Sakamoto Days", posterUrl: posterSakamoto, type: "ANIME", year: 2025, rating: 8.2 },
  { id: "ax-blue-box", sourceId: "builtin_animex", title: "Ao no Hako (Blue Box)", posterUrl: posterBlueBox, type: "ANIME", year: 2024, rating: 8.4 },
];

function makeEpisodes(count: number, seasonNumber = 1, prefix = "Bölüm"): Episode[] {
  return Array.from({ length: count }, (_, i) => ({
    id: `s${seasonNumber}e${i + 1}`,
    seasonNumber,
    episodeNumber: i + 1,
    title: `${prefix} ${i + 1}`,
    overview: `Sezon ${seasonNumber}, Bölüm ${i + 1} — yüksek gerilimli hikâye devam ediyor.`,
    runtimeMinutes: 24,
    isReleased: true,
  }));
}

const detailsStore: Record<string, MediaDetails> = {
  "builtin_reanime:re-solo-leveling": {
    id: "re-solo-leveling",
    sourceId: "builtin_reanime",
    title: "Solo Leveling",
    type: "ANIME",
    description: "Dünyanın en zayıf avcısı Sung Jinwoo, gizemli bir çift zindandan sağ çıktıktan sonra yalnızca kendisinin görebildiği Seviye Atlama Sistemini açar.",
    posterUrl: posterSoloLeveling,
    backdropUrl: posterSoloLeveling,
    year: 2025,
    rating: 8.7,
    genres: ["Aksiyon", "Fantastik", "Macera"],
    cast: ["Taito Ban", "Reina Ueda"],
    runtimeMinutes: 24,
    seasons: [{ seasonNumber: 1, name: "Sezon 1", episodeCount: 12, episodes: makeEpisodes(12, 1, "Bölüm") }],
    externalIds: { anilistId: 151807, malId: 52299 },
    altTitles: ["Ore dake Level Up na Ken", "Solo Leveling", "Na Honjaman Level Up"],
  },
  "builtin_animex:ax-solo-leveling": {
    id: "ax-solo-leveling",
    sourceId: "builtin_animex",
    title: "Ore dake Level Up na Ken (Solo Leveling)",
    type: "ANIME",
    description: "Sung Jinwoo, ölümcül zindanlarda seviye atlayarak gölge ordusunun hükümdarına dönüşür. AnimeX kaynağından yüksek kaliteli yayın.",
    posterUrl: posterSoloLeveling,
    backdropUrl: posterSoloLeveling,
    year: 2025,
    rating: 8.7,
    genres: ["Aksiyon", "Fantastik", "Macera"],
    cast: ["Taito Ban", "Reina Ueda"],
    runtimeMinutes: 24,
    seasons: [{ seasonNumber: 1, name: "Sezon 1", episodeCount: 12, episodes: makeEpisodes(12, 1, "Bölüm") }],
    externalIds: { anilistId: 151807, malId: 52299 },
    altTitles: ["Solo Leveling", "Ore dake Level Up na Ken"],
  },
  "builtin_animex:ax-frieren": {
    id: "ax-frieren",
    sourceId: "builtin_animex",
    title: "Sousou no Frieren",
    type: "ANIME",
    description: "Şeytan Kral'ı yendikten sonra uzun ömürlü elf büyücü Frieren, insanları daha iyi anlamak için yeni bir yolculuğa çıkar.",
    posterUrl: posterFrieren,
    backdropUrl: posterFrieren,
    year: 2024,
    rating: 9.2,
    genres: ["Fantastik", "Dram", "Macera"],
    cast: ["Atsumi Tanezaki", "Kana Ichinose"],
    runtimeMinutes: 24,
    seasons: [{ seasonNumber: 1, name: "Sezon 1", episodeCount: 28, episodes: makeEpisodes(12, 1, "Bölüm") }],
    externalIds: { anilistId: 154587, malId: 52991 },
    altTitles: ["Frieren: Beyond Journey's End", "Sousou no Frieren"],
  },
  "builtin_movy_sx:tv-severance": {
    id: "tv-severance",
    sourceId: "builtin_movy_sx",
    title: "Severance",
    type: "TV",
    description: "Lumon Industries çalışanları iş ve özel yaşam anılarını cerrahi olarak ayıran bir prosedürden geçer; ancak şirket sırları açığa çıkmaya başlar.",
    posterUrl: posterSeverance,
    backdropUrl: posterSeverance,
    year: 2022,
    rating: 8.7,
    genres: ["Bilim Kurgu", "Gerilim", "Dram"],
    cast: ["Adam Scott", "Britt Lower", "Zach Cherry"],
    runtimeMinutes: 48,
    seasons: [
      { seasonNumber: 1, name: "Sezon 1", episodeCount: 9, episodes: makeEpisodes(9, 1, "Bölüm") },
      { seasonNumber: 2, name: "Sezon 2", episodeCount: 10, episodes: makeEpisodes(10, 2, "Bölüm") },
    ],
    externalIds: { tmdbId: 95396, imdbId: "tt11280740" },
    altTitles: ["Severance"],
  },
  "builtin_hdfilm:hdf-severance": {
    id: "hdf-severance",
    sourceId: "builtin_hdfilm",
    title: "Severance",
    type: "TV",
    description: "Lumon Industries çalışanlarının iş ve özel hayat anılarının ayrıldığı distopik psikolojik gerilim. HDFilm kaynağı.",
    posterUrl: posterSeverance,
    backdropUrl: posterSeverance,
    year: 2022,
    rating: 8.7,
    genres: ["Bilim Kurgu", "Gerilim", "Dram"],
    cast: ["Adam Scott", "Britt Lower"],
    runtimeMinutes: 48,
    seasons: [
      { seasonNumber: 1, name: "Sezon 1", episodeCount: 9, episodes: makeEpisodes(9, 1, "Bölüm") },
      { seasonNumber: 2, name: "Sezon 2", episodeCount: 10, episodes: makeEpisodes(10, 2, "Bölüm") },
    ],
    externalIds: { tmdbId: 95396, imdbId: "tt11280740" },
    altTitles: ["Severance"],
  },
};

function getOrBuildDetails(sourceId: string, mediaId: string, mediaType: MediaType): MediaDetails {
  const key = `${sourceId}:${mediaId}`;
  if (detailsStore[key]) return detailsStore[key];
  const allCards = [
    ...movieCardsMovy,
    ...movieCardsHdfilm,
    ...tvCardsMovy,
    ...tvCardsHdfilm,
    ...animeCardsReanime,
    ...animeCardsAnimex,
  ];
  const found = allCards.find((c) => c.sourceId === sourceId && c.id === mediaId);
  return {
    id: mediaId,
    sourceId,
    title: found?.title ?? mediaId,
    type: found?.type ?? mediaType,
    description: `${found?.title ?? mediaId} için örnek özet açıklaması. AtrisStream ile kesintisiz izleyin.`,
    posterUrl: found?.posterUrl ?? posterSoloLeveling,
    backdropUrl: found?.posterUrl ?? posterSoloLeveling,
    year: found?.year ?? 2025,
    rating: found?.rating ?? 8.4,
    genres: mediaType === "ANIME" ? ["Aksiyon", "Fantastik"] : ["Dram", "Bilim Kurgu"],
    cast: [],
    runtimeMinutes: mediaType === "MOVIE" ? 132 : 24,
    seasons:
      mediaType === "MOVIE"
        ? []
        : [{ seasonNumber: 1, name: "Sezon 1", episodeCount: 10, episodes: makeEpisodes(10, 1, "Bölüm") }],
    altTitles: found ? [found.title] : [],
  };
}

let mockProgress: WatchProgress[] = [
  // Solo Leveling on ReAnime: S1E1..S1E4 completed, S1E5 in-progress
  ...[1, 2, 3, 4].map((ep) => ({
    mediaId: "re-solo-leveling",
    sourceId: "builtin_reanime",
    type: "ANIME" as MediaType,
    title: "Solo Leveling",
    posterUrl: posterSoloLeveling,
    seasonNumber: 1,
    episodeNumber: ep,
    positionMs: 1440_000,
    durationMs: 1440_000,
    updatedAt: Date.now() - (6 - ep) * 3600_000,
    isCompleted: true,
    canonicalId: "canon:anilist:151807",
  })),
  {
    mediaId: "re-solo-leveling",
    sourceId: "builtin_reanime",
    type: "ANIME",
    title: "Solo Leveling",
    posterUrl: posterSoloLeveling,
    seasonNumber: 1,
    episodeNumber: 5,
    positionMs: 780_000,
    durationMs: 1440_000,
    updatedAt: Date.now() - 1800_000,
    isCompleted: false,
    canonicalId: "canon:anilist:151807",
  },
  // Severance on Movy.sx: S1E1..S1E3 completed
  ...[1, 2, 3].map((ep) => ({
    mediaId: "tv-severance",
    sourceId: "builtin_movy_sx",
    type: "TV" as MediaType,
    title: "Severance",
    posterUrl: posterSeverance,
    seasonNumber: 1,
    episodeNumber: ep,
    positionMs: 2880_000,
    durationMs: 2880_000,
    updatedAt: Date.now() - (10 - ep) * 3600_000,
    isCompleted: true,
    canonicalId: "canon:tmdb:95396",
  })),
];

let mockSourceLinks: MediaSourceLink[] = [
  {
    sourceId: "builtin_reanime",
    mediaId: "re-solo-leveling",
    canonicalId: "canon:anilist:151807",
    mediaType: "ANIME",
    sourceTitle: "Solo Leveling",
    matchKind: "exact_id",
    episodeOffset: 0,
    linkedAt: Date.now() - 86400_000 * 5,
  },
];

let mockWatchlist: WatchlistItem[] = [
  {
    mediaId: "re-solo-leveling",
    sourceId: "builtin_reanime",
    type: "ANIME",
    title: "Solo Leveling",
    posterUrl: posterSoloLeveling,
    year: 2025,
    rating: 8.7,
    addedAt: Date.now() - 86400_000 * 6,
    lastWatchedSeason: 1,
    lastWatchedEpisode: 4,
    knownEpisodeCount: 12,
    latestAvailableSeason: 1,
    latestAvailableEpisode: 12,
    latestEpisodeCount: 12,
    unwatchedAheadCount: 8,
    hasNewEpisode: true,
    lastCheckedAt: Date.now(),
    canonicalId: "canon:anilist:151807",
    externalIds: { anilistId: 151807, malId: 52299 },
    nextAiringAt: futureEpochSec(1, 19, 30),
    nextAiringEpisode: 13,
  },
  {
    mediaId: "pending-frieren-s2",
    sourceId: "schedule_pending",
    type: "ANIME",
    title: "Frieren: Beyond Journey's End S2",
    posterUrl: posterFrieren,
    year: 2026,
    rating: 9.2,
    addedAt: Date.now() - 86400_000 * 2,
    knownEpisodeCount: 0,
    hasNewEpisode: false,
    lastCheckedAt: Date.now(),
    canonicalId: "canon:anilist:154587",
    externalIds: { anilistId: 154587, malId: 52991 },
    nextAiringAt: futureEpochSec(2, 18, 0),
    nextAiringEpisode: 1,
  },
  {
    mediaId: "tv-severance",
    sourceId: "builtin_movy_sx",
    type: "TV",
    title: "Severance",
    posterUrl: posterSeverance,
    year: 2022,
    rating: 8.7,
    addedAt: Date.now() - 86400_000 * 4,
    lastWatchedSeason: 1,
    lastWatchedEpisode: 3,
    knownEpisodeCount: 19,
    hasNewEpisode: false,
    lastCheckedAt: Date.now(),
    canonicalId: "canon:tmdb:95396",
    externalIds: { tmdbId: 95396, imdbId: "tt11280740" },
  },
];

const baseScheduleItems: Omit<AnimeScheduleItem, "isInWatchlist" | "linkedSourceId" | "linkedMediaId">[] = [
  {
    id: "sched-solo-leveling",
    title: "Solo Leveling Season 2",
    englishTitle: "Solo Leveling",
    romajiTitle: "Ore dake Level Up na Ken",
    altTitles: ["Solo Leveling", "Ore dake Level Up na Ken"],
    posterUrl: posterSoloLeveling,
    format: "TV",
    season: "SPRING",
    seasonYear: 2026,
    episodes: 13,
    nextAiringEpisode: 13,
    nextAiringAt: futureEpochSec(0, 21, 0),
    rating: 8.7,
    popularity: 240000,
    studios: ["A-1 Pictures"],
    genres: ["Action", "Fantasy"],
    description: "Sung Jinwoo yeni kapılarda gölge ordusunu genişletmeye devam ediyor.",
    externalIds: { anilistId: 151807, malId: 52299, livechartId: 11201 },
    providerSource: "livechart",
  },
  {
    id: "sched-apothecary",
    title: "The Apothecary Diaries",
    englishTitle: "The Apothecary Diaries",
    romajiTitle: "Kusuriya no Hitorigoto",
    altTitles: ["Kusuriya no Hitorigoto", "The Apothecary Diaries"],
    posterUrl: posterApothecary,
    format: "TV",
    season: "SPRING",
    seasonYear: 2026,
    episodes: 24,
    nextAiringEpisode: 9,
    nextAiringAt: futureEpochSec(0, 18, 30),
    rating: 8.9,
    popularity: 195000,
    studios: ["OLM", "TOHO animation"],
    genres: ["Mystery", "Drama"],
    description: "Maomao, imparatorluk sarayındaki yeni zehir ve entrika vakalarını çözmeye devam eder.",
    externalIds: { anilistId: 161645, malId: 54492, livechartId: 11420 },
    providerSource: "livechart",
  },
  {
    id: "sched-sakamoto",
    title: "Sakamoto Days",
    englishTitle: "Sakamoto Days",
    romajiTitle: "SAKAMOTO DAYS",
    altTitles: ["Sakamoto Days"],
    posterUrl: posterSakamoto,
    format: "TV",
    season: "SPRING",
    seasonYear: 2026,
    episodes: 12,
    nextAiringEpisode: 8,
    nextAiringAt: futureEpochSec(1, 17, 45),
    rating: 8.2,
    popularity: 165000,
    studios: ["TMS Entertainment"],
    genres: ["Action", "Comedy"],
    description: "Efsanevi eski suikastçı Taro Sakamoto, ailesini ve marketini korumak için yeniden sahaya iner.",
    externalIds: { anilistId: 177709, malId: 58939, livechartId: 12055 },
    providerSource: "livechart",
  },
  {
    id: "sched-frieren",
    title: "Frieren: Beyond Journey's End S2",
    englishTitle: "Frieren: Beyond Journey's End",
    romajiTitle: "Sousou no Frieren",
    altTitles: ["Sousou no Frieren", "Frieren"],
    posterUrl: posterFrieren,
    format: "TV",
    season: "SPRING",
    seasonYear: 2026,
    episodes: 24,
    nextAiringEpisode: 1,
    nextAiringAt: futureEpochSec(2, 18, 0),
    rating: 9.2,
    popularity: 310000,
    studios: ["Madhouse"],
    genres: ["Adventure", "Fantasy", "Drama"],
    description: "Frieren, Fern ve Stark kuzeye doğru yolculuklarını sürdürüyor.",
    externalIds: { anilistId: 154587, malId: 52991, livechartId: 11888 },
    providerSource: "livechart",
  },
  {
    id: "sched-dandadan",
    title: "Dandadan",
    englishTitle: "Dandadan",
    romajiTitle: "DAN DA DAN",
    altTitles: ["Dandadan"],
    posterUrl: posterDandadan,
    format: "TV",
    season: "SPRING",
    seasonYear: 2026,
    episodes: 12,
    nextAiringEpisode: 6,
    nextAiringAt: futureEpochSec(3, 20, 0),
    rating: 8.6,
    popularity: 215000,
    studios: ["Science SARU"],
    genres: ["Action", "Sci-Fi", "Supernatural"],
    description: "Momo ve Okarun uzaylılar ve ruhlarla dolu çılgın maceralarına devam ediyor.",
    externalIds: { anilistId: 171018, malId: 57334, livechartId: 11902 },
    providerSource: "livechart",
  },
  {
    id: "sched-kaiju8",
    title: "Kaiju No. 8: Mission Recon",
    englishTitle: "Kaiju No. 8",
    romajiTitle: "Kaijuu 8-gou",
    altTitles: ["Kaiju No. 8", "Kaijuu 8-gou"],
    posterUrl: posterKaiju,
    format: "MOVIE",
    season: "SPRING",
    seasonYear: 2026,
    episodes: 1,
    nextAiringEpisode: 1,
    nextAiringAt: futureEpochSec(4, 19, 0),
    rating: 8.3,
    popularity: 142000,
    studios: ["Production I.G"],
    genres: ["Action", "Sci-Fi"],
    description: "Savunma Gücü'nün özel operasyonunu konu alan sinema filmi.",
    externalIds: { anilistId: 178754, malId: 59177, livechartId: 12110 },
    providerSource: "livechart",
  },
  {
    id: "sched-bluebox",
    title: "Blue Box",
    englishTitle: "Blue Box",
    romajiTitle: "Ao no Hako",
    altTitles: ["Blue Box", "Ao no Hako"],
    posterUrl: posterBlueBox,
    format: "TV",
    season: "SPRING",
    seasonYear: 2026,
    episodes: 25,
    nextAiringEpisode: 19,
    nextAiringAt: futureEpochSec(5, 16, 30),
    rating: 8.4,
    popularity: 132000,
    studios: ["Telecom Animation Film"],
    genres: ["Romance", "Sports"],
    description: "Taiki ve Chinatsu ulusal turnuva hayalleri peşinde koşarken duyguları derinleşiyor.",
    externalIds: { anilistId: 170942, malId: 57181, livechartId: 11844 },
    providerSource: "livechart",
  },
  {
    id: "sched-jjk-ova",
    title: "Jujutsu Kaisen: Hidden Inventory OVA",
    englishTitle: "Jujutsu Kaisen",
    romajiTitle: "Jujutsu Kaisen",
    altTitles: ["Jujutsu Kaisen"],
    posterUrl: posterJjk,
    format: "OVA",
    season: "SPRING",
    seasonYear: 2026,
    episodes: 2,
    nextAiringEpisode: 1,
    nextAiringAt: futureEpochSec(6, 22, 0),
    rating: 8.7,
    popularity: 280000,
    studios: ["MAPPA"],
    genres: ["Action", "Supernatural"],
    description: "Gojo ve Geto'nun geçmişine odaklanan özel OVA bölümü.",
    externalIds: { anilistId: 145064, malId: 51009, livechartId: 12200 },
    providerSource: "livechart",
  },
];

function hydrateScheduleItems(): AnimeScheduleItem[] {
  const entries = baseScheduleItems.map(item => ({ ...item, isInWatchlist: false }));
  const links = scheduleLinks(mockWatchlist, entries);
  return entries.map((item) => {
    const matchedWl = Array.from(links).find(([, entry]) => entry === item)?.[0];
    return {
      ...item,
      isInWatchlist: Boolean(matchedWl),
      linkedSourceId:
        matchedWl && matchedWl.sourceId !== "schedule_pending"
          ? matchedWl.sourceId
          : null,
      linkedMediaId:
        matchedWl && matchedWl.sourceId !== "schedule_pending"
          ? matchedWl.mediaId
          : null,
    };
  });
}

function getAllCardsForType(mediaType: MediaType): MediaCard[] {
  if (mediaType === "MOVIE") return [...movieCardsMovy, ...movieCardsHdfilm];
  if (mediaType === "TV") return [...tvCardsMovy, ...tvCardsHdfilm];
  if (mediaType === "ANIME") return [...animeCardsReanime, ...animeCardsAnimex];
  return [];
}

function getSourceName(sourceId: string): string {
  return mockSources.find((s) => s.id === sourceId)?.name ?? sourceId;
}

export const mockApi = {
  getSources: async (): Promise<InstalledSource[]> => [...mockSources],
  addSourceFromUrl: async (_url: string): Promise<InstalledSource[]> => [...mockSources],
  setSourceEnabled: async (id: string, enabled: boolean): Promise<void> => {
    const s = mockSources.find((x) => x.id === id);
    if (s) s.enabled = enabled;
  },
  removeSource: async (_id: string): Promise<boolean> => false,
  testSource: async (_id: string): Promise<SourceHealthResult> => ({
    ok: true,
    latencyMs: 112,
    itemCount: 24,
  }),

  getSourceRepositories: async (): Promise<SourceRepositoryView[]> => [],
  addSourceRepository: async (_url: string): Promise<SourceRepositoryView> => {
    throw new Error("Mock mode");
  },
  refreshSourceRepository: async (_url: string): Promise<SourceRepositoryView> => {
    throw new Error("Mock mode");
  },
  refreshAllSourceRepositories: async (): Promise<SourceRepositoryView[]> => [],
  removeSourceRepository: async (): Promise<boolean> => false,
  installSourceFromRepo: async (): Promise<InstalledSource> => mockSources[0],
  updateSourceFromRepo: async (): Promise<InstalledSource> => mockSources[0],
  updateAllSourcesFromRepo: async (): Promise<InstalledSource[]> => [],
  openExternalUrl: async (url: string): Promise<void> => {
    window.open(url, "_blank", "noopener,noreferrer");
  },

  getHome: async (): Promise<HomeSection[]> => [
    { title: "Trend Filmler", items: movieCardsMovy },
    { title: "Popüler Diziler", items: tvCardsMovy },
    { title: "Öne Çıkan Animeler", items: animeCardsReanime },
  ],

  getBrowsePresets: async (
    sourceId: string,
    mediaType: MediaType
  ): Promise<BrowsePreset[]> => {
    return (
      mockPresets[`${sourceId}:${mediaType}`] ?? [
        { id: "popular", label: "En Popüler", labelKey: "popular", mediaTypes: [mediaType], isDefault: true },
        { id: "latest", label: "En Son Çıkan", labelKey: "latest", mediaTypes: [mediaType] },
      ]
    );
  },

  browseMedia: async (
    sourceId: string,
    mediaType: MediaType,
    page: number,
    filter?: BrowseFilter | null
  ): Promise<PagedResult<MediaCard>> => {
    let list: MediaCard[] = [];
    if (mediaType === "MOVIE") {
      list = sourceId === "builtin_hdfilm" ? [...movieCardsHdfilm] : [...movieCardsMovy];
    } else if (mediaType === "TV") {
      list = sourceId === "builtin_hdfilm" ? [...tvCardsHdfilm] : [...tvCardsMovy];
    } else if (mediaType === "ANIME") {
      list = sourceId === "builtin_animex" ? [...animeCardsAnimex] : [...animeCardsReanime];
    }

    const preset = filter?.presetId;
    if (preset === "latest" || preset === "recent") {
      list = [...list].reverse();
    } else if (preset === "top_rated") {
      list = [...list].sort((a, b) => (b.rating ?? 0) - (a.rating ?? 0));
    } else if (preset === "trending") {
      list = [...list.slice(1), ...list.slice(0, 1)];
    }

    return { items: list, page, hasNextPage: false };
  },

  searchMedia: async (
    query: string,
    page: number,
    sourceId?: string | null
  ): Promise<SourceSearchResult[]> => {
    const q = query.trim().toLowerCase();
    const all = [
      ...movieCardsMovy,
      ...movieCardsHdfilm,
      ...tvCardsMovy,
      ...tvCardsHdfilm,
      ...animeCardsReanime,
      ...animeCardsAnimex,
    ];
    const filtered = all.filter(
      (c) =>
        (!sourceId || c.sourceId === sourceId) &&
        c.title.toLowerCase().includes(q)
    );
    const bySource = new Map<string, MediaCard[]>();
    for (const c of filtered) {
      const arr = bySource.get(c.sourceId) ?? [];
      arr.push(c);
      bySource.set(c.sourceId, arr);
    }
    return Array.from(bySource.entries()).map(([sid, items]) => ({
      sourceId: sid,
      sourceName: getSourceName(sid),
      result: { items, page, hasNextPage: false },
    }));
  },

  getDetails: async (
    sourceId: string,
    mediaId: string,
    mediaType: MediaType
  ): Promise<MediaDetails> => getOrBuildDetails(sourceId, mediaId, mediaType),

  getEpisodes: async (
    sourceId: string,
    mediaId: string,
    season: number
  ): Promise<Episode[]> => {
    const d = detailsStore[`${sourceId}:${mediaId}`];
    const s = d?.seasons.find((x) => x.seasonNumber === season);
    return s?.episodes ?? makeEpisodes(10, season);
  },

  getStreams: async (): Promise<StreamResult> => ({ streams: [], subtitles: [] }),

  getContinueWatching: async (limit = 20): Promise<WatchProgress[]> =>
    mockProgress
      .filter((p) => !p.isCompleted)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit),

  getLatestProgress: async (
    sourceId: string,
    mediaId: string
  ): Promise<WatchProgress | null> => {
    const list = mockProgress
      .filter((p) => p.sourceId === sourceId && p.mediaId === mediaId)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return list[0] ?? null;
  },

  getAllProgress: async (
    sourceId: string,
    mediaId: string
  ): Promise<WatchProgress[]> =>
    mockProgress.filter((p) => p.sourceId === sourceId && p.mediaId === mediaId),

  saveWatchProgress: async (progress: WatchProgress): Promise<void> => {
    mockProgress = mockProgress.filter(
      (p) =>
        !(
          p.sourceId === progress.sourceId &&
          p.mediaId === progress.mediaId &&
          p.seasonNumber === progress.seasonNumber &&
          p.episodeNumber === progress.episodeNumber
        )
    );
    mockProgress.push(progress);
  },

  markWatchProgressCompleted: async (
    sourceId: string,
    mediaId: string,
    seasonNumber?: number | null,
    episodeNumber?: number | null
  ): Promise<void> => {
    for (const p of mockProgress) {
      if (
        p.sourceId === sourceId &&
        p.mediaId === mediaId &&
        (seasonNumber == null || p.seasonNumber === seasonNumber) &&
        (episodeNumber == null || p.episodeNumber === episodeNumber)
      ) {
        p.isCompleted = true;
      }
    }
  },

  deleteWatchProgress: async (
    sourceId: string,
    mediaId: string,
    seasonNumber?: number | null,
    episodeNumber?: number | null
  ): Promise<void> => {
    mockProgress = mockProgress.filter(
      (p) =>
        !(
          p.sourceId === sourceId &&
          p.mediaId === mediaId &&
          (seasonNumber == null || p.seasonNumber === seasonNumber) &&
          (episodeNumber == null || p.episodeNumber === episodeNumber)
        )
    );
  },

  removeFromContinueWatching: async (
    sourceId: string,
    mediaId: string
  ): Promise<void> => {
    const canonicalId =
      mockSourceLinks.find(
        (l) => l.sourceId === sourceId && l.mediaId === mediaId
      )?.canonicalId ??
      mockProgress.find(
        (p) => p.sourceId === sourceId && p.mediaId === mediaId && p.canonicalId
      )?.canonicalId ??
      null;
    mockProgress = mockProgress.filter(
      (p) =>
        p.isCompleted ||
        !(
          (p.sourceId === sourceId && p.mediaId === mediaId) ||
          (canonicalId != null && p.canonicalId === canonicalId)
        )
    );
  },

  setEpisodeCompleted: async (params: {
    sourceId: string;
    mediaId: string;
    mediaType: MediaType;
    title: string;
    posterUrl?: string | null;
    seasonNumber?: number | null;
    episodeNumber?: number | null;
    completed: boolean;
  }): Promise<void> => {
    mockProgress = mockProgress.filter(
      (p) =>
        !(
          p.sourceId === params.sourceId &&
          p.mediaId === params.mediaId &&
          p.seasonNumber === (params.seasonNumber ?? null) &&
          p.episodeNumber === (params.episodeNumber ?? null)
        )
    );
    if (params.completed) {
      mockProgress.push({
        mediaId: params.mediaId,
        sourceId: params.sourceId,
        type: params.mediaType,
        title: params.title,
        posterUrl: params.posterUrl,
        seasonNumber: params.seasonNumber ?? null,
        episodeNumber: params.episodeNumber ?? null,
        positionMs: 1440_000,
        durationMs: 1440_000,
        updatedAt: Date.now(),
        isCompleted: true,
      });
    }
  },

  // Source switching & canonical links
  searchSourceSwitchCandidates: async (
    mediaType: MediaType,
    query: string,
    targetSourceId?: string | null,
    excludeSourceId?: string | null,
    externalIds?: ExternalIds | null
  ): Promise<SourceSwitchCandidate[]> => {
    const q = query.trim().toLowerCase();
    const pool = getAllCardsForType(mediaType).filter((c) => {
      if (targetSourceId && c.sourceId !== targetSourceId) return false;
      if (excludeSourceId && c.sourceId === excludeSourceId) return false;
      return true;
    });

    const scored: SourceSwitchCandidate[] = [];
    for (const card of pool) {
      const titleLower = card.title.toLowerCase();
      const details = detailsStore[`${card.sourceId}:${card.id}`];
      const exactId = Boolean(
        (externalIds?.anilistId && details?.externalIds?.anilistId === externalIds.anilistId) ||
          (externalIds?.tmdbId && details?.externalIds?.tmdbId === externalIds.tmdbId)
      );
      const qWords = q.split(/\s+/).filter((w) => w.length > 1);
      const wordHits = qWords.filter((w) => titleLower.includes(w)).length;
      const altHit = details?.altTitles?.some((a) =>
        a.toLowerCase().includes(q) || q.includes(a.toLowerCase())
      );

      if (!q || exactId || titleLower.includes(q) || altHit || wordHits > 0) {
        const score = exactId
          ? 1.0
          : titleLower === q
            ? 0.96
            : altHit
              ? 0.92
              : qWords.length > 0
                ? Math.min(0.9, 0.55 + (wordHits / qWords.length) * 0.35)
                : 0.7;
        scored.push({
          card,
          sourceName: getSourceName(card.sourceId),
          matchScore: score,
          isExactIdMatch: exactId,
        });
      }
    }
    return scored.sort((a, b) => b.matchScore - a.matchScore);
  },

  switchMediaSource: async (params: {
    fromSourceId: string;
    fromMediaId: string;
    toSourceId: string;
    toMediaId: string;
    mediaType: MediaType;
    toTitle: string;
    toPosterUrl?: string | null;
    externalIds?: ExternalIds | null;
  }): Promise<SourceSwitchResult> => {
    const existingLink = mockSourceLinks.find(
      (l) => l.sourceId === params.fromSourceId && l.mediaId === params.fromMediaId
    );
    const canonicalId =
      existingLink?.canonicalId ??
      (params.externalIds?.anilistId
        ? `canon:anilist:${params.externalIds.anilistId}`
        : `canon:${params.mediaType.toLowerCase()}:${params.fromMediaId}`);

    // Migrate progress entries to target source/media
    let migrated = 0;
    const newProgress: WatchProgress[] = [];
    for (const p of mockProgress) {
      if (p.sourceId === params.fromSourceId && p.mediaId === params.fromMediaId) {
        migrated += 1;
        newProgress.push({
          ...p,
          sourceId: params.toSourceId,
          mediaId: params.toMediaId,
          title: params.toTitle,
          posterUrl: params.toPosterUrl ?? p.posterUrl,
          canonicalId,
        });
      } else {
        newProgress.push(p);
      }
    }
    mockProgress = newProgress;

    // Update watchlist entry if present
    let watchlistUpdated = false;
    mockWatchlist = mockWatchlist.map((w) => {
      if (w.sourceId === params.fromSourceId && w.mediaId === params.fromMediaId) {
        watchlistUpdated = true;
        return {
          ...w,
          sourceId: params.toSourceId,
          mediaId: params.toMediaId,
          title: params.toTitle,
          posterUrl: params.toPosterUrl ?? w.posterUrl,
          canonicalId,
        };
      }
      return w;
    });

    // Record both source links
    const ensureLink = (sourceId: string, mediaId: string, sourceTitle: string) => {
      if (!mockSourceLinks.some((l) => l.sourceId === sourceId && l.mediaId === mediaId)) {
        mockSourceLinks.push({
          sourceId,
          mediaId,
          canonicalId,
          mediaType: params.mediaType,
          sourceTitle,
          matchKind: "manual_switch",
          episodeOffset: 0,
          linkedAt: Date.now(),
        });
      }
    };
    if (params.fromSourceId !== "schedule_pending") {
      ensureLink(params.fromSourceId, params.fromMediaId, params.toTitle);
    }
    ensureLink(params.toSourceId, params.toMediaId, params.toTitle);

    return {
      canonicalId,
      newSourceId: params.toSourceId,
      newMediaId: params.toMediaId,
      migratedProgressCount: migrated,
      watchlistUpdated,
    };
  },

  getMediaSourceLinks: async (
    sourceId: string,
    mediaId: string
  ): Promise<MediaSourceLink[]> => {
    const self = mockSourceLinks.find(
      (l) => l.sourceId === sourceId && l.mediaId === mediaId
    );
    if (!self) return [];
    return mockSourceLinks.filter((l) => l.canonicalId === self.canonicalId);
  },

  // Anime Schedule
  getSeasonalAnime: async (
    season: AnimeSeason,
    year: number
  ): Promise<AnimeScheduleResponse> => ({
    items: hydrateScheduleItems().map((it) => ({
      ...it,
      season,
      seasonYear: year,
    })),
    season,
    seasonYear: year,
    providerUsed: "livechart",
    cachedAt: Date.now(),
  }),

  getWeeklyAnimeSchedule: async (): Promise<AnimeScheduleResponse> => ({
    items: hydrateScheduleItems(),
    providerUsed: "livechart",
    cachedAt: Date.now(),
  }),

  addScheduleAnimeToWatchlist: async (
    item: AnimeScheduleItem,
    preferredSourceId?: string | null,
    forcePending?: boolean
  ): Promise<AddScheduleAnimeResult> => {
    if (forcePending) {
      const pendingId = `pending-${item.id}`;
      if (!mockWatchlist.some((w) => w.mediaId === pendingId)) {
        mockWatchlist.unshift({
          mediaId: pendingId,
          sourceId: "schedule_pending",
          type: "ANIME",
          title: item.title,
          posterUrl: item.posterUrl,
          year: item.seasonYear,
          rating: item.rating,
          addedAt: Date.now(),
          knownEpisodeCount: 0,
          hasNewEpisode: false,
          externalIds: item.externalIds,
          nextAiringAt: item.nextAiringAt,
          nextAiringEpisode: item.nextAiringEpisode,
        });
      }
      return {
        status: "SAVED_PENDING",
        canonicalId: `canon:schedule:${item.id}`,
        candidates: [],
      };
    }

    const candidates = await mockApi.searchSourceSwitchCandidates(
      "ANIME",
      item.englishTitle || item.title,
      preferredSourceId ?? null,
      null,
      item.externalIds
    );

    // For demo: auto-match if top candidate is strong and not "Sakamoto Days" / "Blue Box"
    // so both auto-match toast and Source Match Sheet can be exercised cleanly
    const forceManualSheet = item.id === "sched-sakamoto" || item.id === "sched-bluebox";
    const top = candidates[0];
    if (top && !forceManualSheet && top.matchScore >= 0.85) {
      const exists = mockWatchlist.some(
        (w) => w.sourceId === top.card.sourceId && w.mediaId === top.card.id
      );
      if (!exists) {
        mockWatchlist.unshift({
          mediaId: top.card.id,
          sourceId: top.card.sourceId,
          type: "ANIME",
          title: top.card.title,
          posterUrl: top.card.posterUrl ?? item.posterUrl,
          year: top.card.year ?? item.seasonYear,
          rating: top.card.rating ?? item.rating,
          addedAt: Date.now(),
          knownEpisodeCount: 0,
          hasNewEpisode: false,
          externalIds: item.externalIds,
          nextAiringAt: item.nextAiringAt,
          nextAiringEpisode: item.nextAiringEpisode,
        });
      }
      return {
        status: "MATCHED",
        canonicalId: `canon:schedule:${item.id}`,
        matchedSourceId: top.card.sourceId,
        matchedMediaId: top.card.id,
        matchedSourceName: top.sourceName,
        matchedTitle: top.card.title,
        candidates,
      };
    }

    return {
      status: "NEEDS_SELECTION",
      canonicalId: `canon:schedule:${item.id}`,
      candidates,
    };
  },

  linkScheduleAnimeCandidate: async (
    item: AnimeScheduleItem,
    sourceId: string,
    mediaId: string,
    title: string,
    posterUrl?: string | null
  ): Promise<AddScheduleAnimeResult> => {
    const exists = mockWatchlist.some(
      (w) => w.sourceId === sourceId && w.mediaId === mediaId
    );
    if (!exists) {
      mockWatchlist.unshift({
        mediaId,
        sourceId,
        type: "ANIME",
        title,
        posterUrl: posterUrl ?? item.posterUrl,
        year: item.seasonYear,
        rating: item.rating,
        addedAt: Date.now(),
        knownEpisodeCount: 0,
        hasNewEpisode: false,
        externalIds: item.externalIds,
        nextAiringAt: item.nextAiringAt,
        nextAiringEpisode: item.nextAiringEpisode,
      });
    }
    return {
      status: "MATCHED",
      canonicalId: `canon:schedule:${item.id}`,
      matchedSourceId: sourceId,
      matchedMediaId: mediaId,
      matchedSourceName: getSourceName(sourceId),
      matchedTitle: title,
      candidates: [],
    };
  },

  // Watchlist
  getWatchlist: async (): Promise<WatchlistItem[]> => [...mockWatchlist],
  isSavedToWatchlist: async (sourceId: string, mediaId: string): Promise<boolean> =>
    mockWatchlist.some((w) => w.sourceId === sourceId && w.mediaId === mediaId),
  toggleWatchlist: async (item: WatchlistItem): Promise<boolean> => {
    const idx = mockWatchlist.findIndex(
      (w) => w.sourceId === item.sourceId && w.mediaId === item.mediaId
    );
    if (idx >= 0) {
      mockWatchlist.splice(idx, 1);
      return false;
    }
    mockWatchlist.unshift(item);
    return true;
  },
  refreshWatchlistEpisodes: async (): Promise<WatchlistItem[]> => [...mockWatchlist],

  // Preferences
  getPreferences: async (): Promise<AppPreferences> => ({ ...mockPrefs }),
  savePreferences: async (prefs: AppPreferences): Promise<void> => {
    mockPrefs = { ...prefs };
  },

  // Player / Sync / Update stubs for browser preview
  getPlayerCapabilities: async (): Promise<PlayerCapabilities> => ({
    libmpvAvailable: false,
  }),
  proxyEnsureAlive: async (): Promise<ProxyStatus> => ({
    alive: false,
    restarted: false,
    port: 0,
    baseUrl: "",
  }),
  registerProxyStream: async (url: string): Promise<string> => url,
  registerProxySubtitle: async (url: string): Promise<string> => url,
  fetchSubtitleVtt: async (url: string): Promise<string> => {
    const res = await fetch(url);
    if (!res.ok) {
      throw new Error(`Subtitle fetch failed (${res.status})`);
    }
    return res.text();
  },
  convertInlineSubtitleVtt: async (content: string): Promise<string> => content,
  searchExternalSubtitles: async (): Promise<SubtitleTrack[]> => [],
  registerInlineSubtitle: async (
    content: string,
    _format: SubtitleFormat
  ): Promise<string> =>
    URL.createObjectURL(new Blob([content], { type: "text/vtt" })),
  mpvLoad: async (): Promise<void> => {},
  mpvSetPaused: async (): Promise<void> => {},
  mpvSeek: async (): Promise<void> => {},
  mpvSetVolume: async (): Promise<void> => {},
  mpvSetSpeed: async (): Promise<void> => {},
  mpvSelectSubtitle: async (): Promise<void> => {},
  mpvSelectAudio: async (): Promise<void> => {},
  mpvAddSubtitle: async (): Promise<void> => {},
  mpvSetSubDelay: async (): Promise<void> => {},
  mpvSetAudioDelay: async (): Promise<void> => {},
  setSystemVolume: async (): Promise<boolean> => false,
  getSystemVolume: async (): Promise<number | null> => null,
  mpvStop: async (): Promise<void> => {},
  mpvSetViewport: async (): Promise<void> => {},
  mpvGetState: async (): Promise<MpvPlaybackState> => ({
    active: false,
    paused: true,
    positionMs: 0,
    durationMs: 0,
    volume: 100,
    speed: 1,
    buffering: false,
    eofReached: false,
  }),
  discoverTvDevices: async (): Promise<DiscoveredDevice[]> => [],
  pairTvDevice: async (): Promise<PairedDevice> => {
    throw new Error("Mock mode");
  },
  getPairedDevices: async (): Promise<PairedDevice[]> => [],
  removePairedDevice: async (): Promise<void> => {},
  syncWithTv: async (): Promise<SyncSummary> => ({
    pushedSources: 0,
    pulledSources: 0,
    mergedProgress: 0,
    mergedWatchlist: 0,
  }),
  sendSourceUrlToTv: async (): Promise<string> => "ok",
  getSyncServerInfo: async (): Promise<LocalSyncServerInfo> => ({
    running: false,
    deviceName: "Browser Preview",
    host: "127.0.0.1",
    hosts: ["127.0.0.1"],
    port: 8787,
    pin: "000000",
    version: "1.0.0",
  }),
  startSyncServer: async (): Promise<LocalSyncServerInfo> => ({
    running: true,
    deviceName: "Browser Preview",
    host: "127.0.0.1",
    hosts: ["127.0.0.1"],
    port: 8787,
    pin: "123456",
    version: "1.0.0",
  }),
  stopSyncServer: async (): Promise<void> => {},
  regenerateSyncPin: async (): Promise<LocalSyncServerInfo> => ({
    running: false,
    deviceName: "Browser Preview",
    host: "127.0.0.1",
    hosts: ["127.0.0.1"],
    port: 8787,
    pin: "123456",
    version: "1.0.0",
  }),
  syncAllPairedDevices: async (): Promise<DeviceSyncOutcome[]> => [],
  exportBackupJson: async (): Promise<string> => "{}",
  importBackupJson: async (): Promise<SyncSummary> => ({
    pushedSources: 0,
    pulledSources: 0,
    mergedProgress: 0,
    mergedWatchlist: 0,
  }),
  cloudSyncStatus: async (): Promise<CloudSyncStatus> => ({
    signedIn: false,
    email: null,
    userId: null,
    lastSyncedAt: null,
    lastError: null,
  }),
  cloudSignUp: async (email: string, _password: string): Promise<CloudAuthResult> => ({
    status: {
      signedIn: false,
      email,
      userId: null,
      lastSyncedAt: null,
      lastError: null,
    },
    emailConfirmationRequired: true,
  }),
  cloudSignIn: async (email: string, _password: string): Promise<CloudAuthResult> => ({
    status: {
      signedIn: true,
      email,
      userId: "mock-user-id",
      lastSyncedAt: Date.now(),
      lastError: null,
    },
    emailConfirmationRequired: false,
  }),
  cloudSignOut: async (): Promise<CloudSyncStatus> => ({
    signedIn: false,
    email: null,
    userId: null,
    lastSyncedAt: null,
    lastError: null,
  }),
  cloudSyncNow: async (): Promise<CloudSyncResult> => {
    const now = Date.now();
    return {
      pushedCount: 0,
      pulledCount: 0,
      serverTimeMs: now,
      status: {
        signedIn: true,
        email: "demo@atrisstream.local",
        userId: "mock-user-id",
        lastSyncedAt: now,
        lastError: null,
      },
    };
  },
  cloudApproveDeviceCode: async (_code: string): Promise<boolean> => true,
  checkForUpdates: async (): Promise<UpdateCheckResult> => ({
    currentVersion: "1.0.0",
    latestVersion: "1.0.0",
    tag: "v1.0.0",
    updateAvailable: false,
    publishedAt: new Date().toISOString(),
    releaseNotes: "",
    releaseUrl: "",
    source: "mock",
  }),
};
