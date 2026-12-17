import { AnimeScheduleItem, ExternalIds, WatchlistItem } from "./types";

export interface AnimeMatchCandidate {
  id: string;
  anilistId: number;
  malId?: number | null;
  title: string;
  englishTitle?: string | null;
  romajiTitle?: string | null;
  nativeTitle?: string | null;
  altTitles?: string[];
  seasonYear?: number | null;
  format?: string | null;
}

const SEASON_PATTERNS: Array<{ re: RegExp; key: (m: RegExpMatchArray) => string }> = [
  { re: /\b(\d+)(?:st|nd|rd|th)\s+season\b/i, key: (m) => `season:${m[1]}` },
  { re: /\bseason\s+(\d+)\b/i, key: (m) => `season:${m[1]}` },
  { re: /\bs(\d+)\b/i, key: (m) => `season:${m[1]}` },
  { re: /\bpart\s+(\d+)\b/i, key: (m) => `part:${m[1]}` },
  { re: /\bcour\s+(\d+)\b/i, key: (m) => `cour:${m[1]}` },
  { re: /\bfinal\s+season\b/i, key: () => "season:final" },
  { re: /\b(ii|iii|iv|v|vi)\b$/i, key: (m) => `roman:${m[1].toLowerCase()}` },
  { re: /(?:\s|:)([2-9])$/, key: (m) => `season:${m[1]}` },
];

const ROMAN_TO_NUM: Record<string, string> = {
  ii: "2",
  iii: "3",
  iv: "4",
  v: "5",
  vi: "6",
};

export function normalizeAnimeTitle(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['’`":;,.!?()[\]{}\-–—/\\+~*]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractSeasonMarker(raw: string): { baseTitle: string; seasonKey: string | null } {
  let working = raw.trim();
  let seasonKey: string | null = null;

  for (let i = 0; i < SEASON_PATTERNS.length; i += 1) {
    const { re, key } = SEASON_PATTERNS[i];
    const match = working.match(re);
    if (match) {
      let resolved = key(match);
      if (resolved.startsWith("roman:")) {
        const roman = resolved.slice("roman:".length);
        resolved = `season:${ROMAN_TO_NUM[roman] || roman}`;
      }
      seasonKey = resolved;
      working = working.replace(re, " ").trim();
      break;
    }
  }

  return {
    baseTitle: normalizeAnimeTitle(working),
    seasonKey,
  };
}

function getCandidateTitles(candidate: AnimeMatchCandidate): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  const push = (val?: string | null) => {
    if (!val) return;
    const trimmed = val.trim();
    if (!trimmed || seen.has(trimmed)) return;
    seen.add(trimmed);
    out.push(trimmed);
  };
  push(candidate.title);
  push(candidate.englishTitle);
  push(candidate.romajiTitle);
  push(candidate.nativeTitle);
  if (Array.isArray(candidate.altTitles)) {
    for (let i = 0; i < candidate.altTitles.length; i += 1) {
      push(candidate.altTitles[i]);
    }
  }
  return out;
}

function hasExplicitIdConflict(ext: ExternalIds | null | undefined, candidate: AnimeMatchCandidate): boolean {
  if (!ext) return false;
  if (typeof ext.anilistId === "number" && ext.anilistId > 0 && ext.anilistId !== candidate.anilistId) {
    return true;
  }
  if (
    typeof ext.malId === "number" &&
    ext.malId > 0 &&
    typeof candidate.malId === "number" &&
    candidate.malId > 0 &&
    ext.malId !== candidate.malId
  ) {
    return true;
  }
  return false;
}

export function isExactAnimeIdMatch(
  watchlistItem: WatchlistItem,
  candidate: AnimeMatchCandidate
): boolean {
  if (watchlistItem.sourceId === "anilist" && watchlistItem.mediaId === `anilist:${candidate.anilistId}`) {
    return true;
  }
  const ext = watchlistItem.externalIds;
  if (!ext) return false;
  if (typeof ext.anilistId === "number" && ext.anilistId === candidate.anilistId) {
    return true;
  }
  if (
    typeof ext.malId === "number" &&
    typeof candidate.malId === "number" &&
    candidate.malId > 0 &&
    ext.malId === candidate.malId
  ) {
    return true;
  }
  return false;
}

export function isConservativeAnimeMatch(
  watchlistItem: WatchlistItem,
  candidate: AnimeMatchCandidate
): boolean {
  if (watchlistItem.type !== "ANIME") return false;
  if (isExactAnimeIdMatch(watchlistItem, candidate)) return true;
  if (hasExplicitIdConflict(watchlistItem.externalIds, candidate)) return false;

  if (candidate.format === "MUSIC" || candidate.format === "PV") return false;

  if (
    typeof watchlistItem.year === "number" &&
    watchlistItem.year > 0 &&
    typeof candidate.seasonYear === "number" &&
    candidate.seasonYear > 0 &&
    Math.abs(watchlistItem.year - candidate.seasonYear) > 1
  ) {
    return false;
  }

  const wlParsed = extractSeasonMarker(watchlistItem.title);
  if (!wlParsed.baseTitle) return false;

  const titles = getCandidateTitles(candidate);
  for (let i = 0; i < titles.length; i += 1) {
    const candParsed = extractSeasonMarker(titles[i]);
    if (!candParsed.baseTitle) continue;
    if (wlParsed.baseTitle !== candParsed.baseTitle) continue;
    if (wlParsed.seasonKey !== candParsed.seasonKey) continue;
    return true;
  }

  return false;
}

export function findWatchlistMatchForScheduleItem(
  watchlist: WatchlistItem[],
  candidate: AnimeMatchCandidate
): WatchlistItem | undefined {
  // 1. Exact ID match on a provider source first; remember any virtual anilist match
  let exactVirtual: WatchlistItem | undefined;
  for (let i = 0; i < watchlist.length; i += 1) {
    const w = watchlist[i];
    if (w.type !== "ANIME") continue;
    if (isExactAnimeIdMatch(w, candidate)) {
      if (w.sourceId !== "anilist") return w;
      if (!exactVirtual) exactVirtual = w;
    }
  }

  // 2. Conservative title + season + year match (preferring provider source over virtual)
  const providerMatches: WatchlistItem[] = [];
  const virtualMatches: WatchlistItem[] = [];
  for (let i = 0; i < watchlist.length; i += 1) {
    const w = watchlist[i];
    if (isConservativeAnimeMatch(w, candidate)) {
      if (w.sourceId !== "anilist") {
        providerMatches.push(w);
      } else {
        virtualMatches.push(w);
      }
    }
  }
  if (providerMatches.length === 1) return providerMatches[0];
  if (exactVirtual) return exactVirtual;
  if (virtualMatches.length === 1) return virtualMatches[0];
  return undefined;
}

export function findScheduleMatchForWatchlistItem(
  watchlistItem: WatchlistItem,
  scheduleItems: AnimeScheduleItem[]
): AnimeScheduleItem | undefined {
  if (watchlistItem.type !== "ANIME") return undefined;

  const toCandidate = (item: AnimeScheduleItem): AnimeMatchCandidate => ({
    id: item.id,
    anilistId: item.externalIds.anilistId ?? Number(item.id.replace(/^anilist:/, "")) ?? 0,
    malId: item.externalIds.malId ?? null,
    title: item.title,
    englishTitle: item.englishTitle,
    romajiTitle: item.romajiTitle,
    nativeTitle: item.nativeTitle,
    altTitles: item.altTitles,
    seasonYear: item.seasonYear ?? null,
    format: item.format ?? null,
  });

  // 1. Exact ID match
  for (let i = 0; i < scheduleItems.length; i += 1) {
    const item = scheduleItems[i];
    if (isExactAnimeIdMatch(watchlistItem, toCandidate(item))) {
      return item;
    }
  }

  // 2. Conservative match: only return if unambiguous (single unique AniList ID)
  const matched: AnimeScheduleItem[] = [];
  const seenIds = new Set<string>();
  for (let i = 0; i < scheduleItems.length; i += 1) {
    const item = scheduleItems[i];
    if (isConservativeAnimeMatch(watchlistItem, toCandidate(item))) {
      if (!seenIds.has(item.id)) {
        seenIds.add(item.id);
        matched.push(item);
      }
    }
  }

  return matched.length === 1 ? matched[0] : undefined;
}
