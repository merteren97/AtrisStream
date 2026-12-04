import type { MediaType, WatchlistItem } from "../types/models";

/**
 * Formats an episode tag localized by language and media type.
 * - TV or multi-season (> 1): `S3 B5` (TR) / `S3 E5` (EN)
 * - Single-season / flat ANIME (season == 1 or null): `B5` (TR) / `E5` (EN)
 */
export function formatEpisodeTag(
  season: number | null | undefined,
  episode: number | null | undefined,
  mediaType: MediaType,
  language: string
): string | null {
  if (!episode || episode <= 0) return null;
  const epPrefix = language === "en" ? "E" : "B";
  if (mediaType === "TV" || (season != null && season > 1)) {
    return `S${season ?? 1} ${epPrefix}${episode}`;
  }
  return `${epPrefix}${episode}`;
}

/**
 * Formats the new-episode badge for Watchlist and Home cards.
 */
export function formatNewEpisodeBadge(
  item: WatchlistItem,
  badgeLabel: string,
  language: string
): string | null {
  if (!item.hasNewEpisode) return null;
  const tag = formatEpisodeTag(
    item.latestAvailableSeason,
    item.latestAvailableEpisode,
    item.type,
    language
  );
  if (tag && (item.unwatchedAheadCount ?? 0) > 1) {
    return `${badgeLabel} · ${tag} (+${item.unwatchedAheadCount! - 1})`;
  }
  if (tag) {
    return `${badgeLabel} · ${tag}`;
  }
  return badgeLabel;
}

/**
 * Formats the watched progress subtitle for Watchlist and Home cards.
 */
export function formatWatchedSubtitle(
  item: WatchlistItem,
  watchedLabel: string,
  language: string
): string | null {
  const tag = formatEpisodeTag(
    item.lastWatchedSeason,
    item.lastWatchedEpisode,
    item.type,
    language
  );
  return tag ? `${tag} ${watchedLabel}` : null;
}
