import { findWatchlistMatchForScheduleItem } from "./animeMatch";
import { httpPostText } from "./httpClient";
import { ServiceStorage } from "./storage";
import {
  AnimeScheduleItem,
  AnimeScheduleResponse,
  AnimeSeason,
} from "./types";

const ANILIST_GRAPHQL_URL = "https://graphql.anilist.co";

interface AnilistMediaNode {
  id: number;
  idMal?: number | null;
  format?: string | null;
  season?: AnimeSeason | null;
  seasonYear?: number | null;
  episodes?: number | null;
  averageScore?: number | null;
  popularity?: number | null;
  description?: string | null;
  genres?: string[];
  synonyms?: string[];
  title?: {
    romaji?: string | null;
    english?: string | null;
    native?: string | null;
    userPreferred?: string | null;
  };
  coverImage?: { large?: string | null; extraLarge?: string | null } | null;
  bannerImage?: string | null;
  studios?: { nodes?: Array<{ name?: string | null }> } | null;
  nextAiringEpisode?: {
    episode?: number | null;
    airingAt?: number | null;
  } | null;
}

function stripHtmlTags(raw?: string | null): string | null {
  if (!raw) return null;
  return raw.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() || null;
}

function mapMediaNode(
  node: AnilistMediaNode,
  storage: ServiceStorage,
  overrideAiringAt?: number | null,
  overrideAiringEp?: number | null
): AnimeScheduleItem {
  const english = node.title?.english || null;
  const romaji = node.title?.romaji || null;
  const native = node.title?.native || null;
  const title = english || romaji || node.title?.userPreferred || native || `AniList #${node.id}`;
  const altSet = new Set<string>();
  if (english) altSet.add(english);
  if (romaji) altSet.add(romaji);
  if (native) altSet.add(native);
  (node.synonyms || []).forEach((s) => {
    if (s && s.trim()) altSet.add(s.trim());
  });

  const watchlist = storage.getWatchlist();
  const linked = findWatchlistMatchForScheduleItem(watchlist, {
    id: `anilist:${node.id}`,
    anilistId: node.id,
    malId: node.idMal ?? null,
    title,
    englishTitle: english,
    romajiTitle: romaji,
    nativeTitle: native,
    altTitles: Array.from(altSet),
    seasonYear: node.seasonYear ?? null,
    format: node.format || null,
  });

  const nextAiringEpisode = overrideAiringEp ?? node.nextAiringEpisode?.episode ?? null;
  const nextAiringAt =
    overrideAiringAt != null
      ? overrideAiringAt * 1000
      : node.nextAiringEpisode?.airingAt != null
      ? node.nextAiringEpisode.airingAt * 1000
      : null;

  if (
    linked &&
    nextAiringEpisode != null &&
    nextAiringAt != null && nextAiringAt > Date.now() &&
    (!linked.nextAiringAt || linked.nextAiringAt <= Date.now() || nextAiringAt <= linked.nextAiringAt) &&
    (linked.nextAiringEpisode !== nextAiringEpisode || linked.nextAiringAt !== nextAiringAt)
  ) {
    storage.upsertWatchlistItem({
      ...linked,
      nextAiringEpisode,
      nextAiringAt,
      externalIds: linked.externalIds || {
        anilistId: node.id,
        malId: node.idMal ?? null,
      },
    });
  }

  return {
    id: `anilist:${node.id}`,
    title,
    englishTitle: english,
    romajiTitle: romaji,
    nativeTitle: native,
    altTitles: Array.from(altSet),
    posterUrl: node.coverImage?.extraLarge || node.coverImage?.large || null,
    bannerUrl: node.bannerImage || null,
    format: node.format || null,
    season: node.season || null,
    seasonYear: node.seasonYear ?? null,
    episodes: node.episodes ?? null,
    nextAiringEpisode,
    nextAiringAt,
    rating: node.averageScore != null ? Math.round((node.averageScore / 10) * 10) / 10 : null,
    popularity: node.popularity ?? null,
    studios: (node.studios?.nodes || [])
      .map((s) => (s.name || "").trim())
      .filter(Boolean),
    genres: Array.isArray(node.genres) ? node.genres : [],
    description: stripHtmlTags(node.description),
    externalIds: {
      anilistId: node.id,
      malId: node.idMal ?? null,
    },
    providerSource: "anilist",
    isInWatchlist: Boolean(linked),
    linkedSourceId: linked?.sourceId || null,
    linkedMediaId: linked?.mediaId || null,
  };
}

export async function fetchSeasonalAnime(
  storage: ServiceStorage,
  season: AnimeSeason,
  year: number
): Promise<AnimeScheduleResponse> {
  const query = `
    query ($season: MediaSeason, $seasonYear: Int) {
      Page(page: 1, perPage: 40) {
        media(season: $season, seasonYear: $seasonYear, type: ANIME, sort: POPULARITY_DESC, isAdult: false) {
          id idMal format season seasonYear episodes averageScore popularity description genres synonyms
          title { romaji english native userPreferred }
          coverImage { large extraLarge }
          bannerImage
          studios(isMain: true) { nodes { name } }
          nextAiringEpisode { episode airingAt }
        }
      }
    }
  `;
  const raw = await httpPostText(
    ANILIST_GRAPHQL_URL,
    JSON.stringify({ query, variables: { season, seasonYear: year } }),
    "application/json",
    { Accept: "application/json" }
  );
  const parsed = JSON.parse(raw) as {
    data?: { Page?: { media?: AnilistMediaNode[] } };
  };
  const nodes = parsed.data?.Page?.media || [];
  return {
    items: nodes.map((n) => mapMediaNode(n, storage)),
    season,
    seasonYear: year,
    providerUsed: "anilist",
    cachedAt: Date.now(),
  };
}

export async function fetchWeeklyAnimeSchedule(
  storage: ServiceStorage
): Promise<AnimeScheduleResponse> {
  const nowSec = Math.floor(Date.now() / 1000);
  const startSec = nowSec - 12 * 3600;
  const endSec = nowSec + 7 * 24 * 3600;
  const query = `
    query ($start: Int, $end: Int) {
      Page(page: 1, perPage: 50) {
        airingSchedules(airingAt_greater: $start, airingAt_lesser: $end, sort: TIME) {
          airingAt
          episode
          media {
            id idMal format season seasonYear episodes averageScore popularity description genres synonyms isAdult
            title { romaji english native userPreferred }
            coverImage { large extraLarge }
            bannerImage
            studios(isMain: true) { nodes { name } }
          }
        }
      }
    }
  `;
  const raw = await httpPostText(
    ANILIST_GRAPHQL_URL,
    JSON.stringify({ query, variables: { start: startSec, end: endSec } }),
    "application/json",
    { Accept: "application/json" }
  );
  const parsed = JSON.parse(raw) as {
    data?: {
      Page?: {
        airingSchedules?: Array<{
          airingAt: number;
          episode: number;
          media?: AnilistMediaNode & { isAdult?: boolean };
        }>;
      };
    };
  };
  const schedules = parsed.data?.Page?.airingSchedules || [];
  const items: AnimeScheduleItem[] = [];
  for (let i = 0; i < schedules.length; i += 1) {
    const s = schedules[i];
    if (!s.media || s.media.isAdult) continue;
    items.push(mapMediaNode(s.media, storage, s.airingAt, s.episode));
  }
  return {
    items,
    season: null,
    seasonYear: null,
    providerUsed: "anilist",
    cachedAt: Date.now(),
  };
}
